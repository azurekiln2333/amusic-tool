/** Prefix-only duration inspection. No network, decoder, or external executable. */
interface Mp3Frame {
  version: number;
  rate: number;
  bitrate: number;
  samples: number;
  length: number;
  mono: boolean;
  crc: boolean;
}

function frameAt(data: Buffer, offset: number): Mp3Frame | undefined {
  if (offset + 4 > data.length) return undefined;
  const word = data.readUInt32BE(offset);
  if ((word >>> 21) !== 0x7ff) return undefined;
  const version = (word >>> 19) & 3;
  // Layer III only; reserved version, free bitrate and reserved emphasis rejected.
  if (version === 1 || ((word >>> 17) & 3) !== 1 || (word & 3) === 2) return undefined;
  const bitrateIndex = (word >>> 12) & 15;
  const rateIndex = (word >>> 10) & 3;
  if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return undefined;
  const rates = [44100, 48000, 32000];
  const base = rates[rateIndex];
  const bitrates = version === 3
    ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const kbps = bitrates[bitrateIndex];
  if (!base || !kbps) return undefined;
  const rate = base / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const bitrate = kbps * 1000;
  const samples = version === 3 ? 1152 : 576;
  return {
    version, rate, bitrate, samples,
    length: Math.floor((version === 3 ? 144 : 72) * bitrate / rate) + ((word >>> 9) & 1),
    mono: ((word >>> 6) & 3) === 3,
    crc: ((word >>> 16) & 1) === 0,
  };
}

/** Skip complete ID3v2 tags, never scan inside artwork for false MPEG syncs. */
function audioOffset(data: Buffer): number | undefined {
  let offset = 0;
  while (data.toString('ascii', offset, offset + 3) === 'ID3') {
    if (offset + 10 > data.length) return undefined;
    const version = data[offset + 3];
    if (version !== 2 && version !== 3 && version !== 4) return undefined;
    const bytes = data.subarray(offset + 6, offset + 10);
    if (bytes.some((byte) => (byte & 0x80) !== 0)) return undefined;
    const size = bytes.reduce((value, byte) => value * 128 + byte, 0);
    const footer = version === 4 && ((data[offset + 5] ?? 0) & 0x10) !== 0 ? 10 : 0;
    offset += 10 + size + footer;
    if (offset > data.length) return undefined;
  }
  return offset;
}

function flacDuration(data: Buffer, offset: number): number | undefined {
  if (data.toString('ascii', offset, offset + 4) !== 'fLaC' || offset + 42 > data.length) return undefined;
  // STREAMINFO must be the first metadata block, exactly 34 bytes.
  if (((data[offset + 4] ?? 0) & 0x7f) !== 0 || data.readUIntBE(offset + 5, 3) !== 34) return undefined;
  const packed = data.readBigUInt64BE(offset + 18);
  const sampleRate = Number(packed >> 44n);
  const samples = Number(packed & ((1n << 36n) - 1n));
  if (sampleRate === 0 || samples === 0) return undefined;
  return samples / sampleRate;
}

/**
 * Return seconds when prefix metadata is sufficient, otherwise undefined.
 * `totalBytes` must be a trusted complete representation length (not a Range
 * response length or the prefix size). CBR results are conservative estimates:
 * a prefix cannot prove that an unobserved tail never changes bitrate.
 */
export function extractAudioDuration(prefix: Buffer, format: string, totalBytes?: number): number | undefined {
  const offset = audioOffset(prefix);
  if (offset === undefined) return undefined;
  const normalized = format.toLowerCase().trim();
  if (normalized === 'flac' || normalized === 'audio/flac' || normalized === 'audio/x-flac') {
    return flacDuration(prefix, offset);
  }
  if (normalized !== 'mp3' && normalized !== 'audio/mpeg') return undefined;
  const first = frameAt(prefix, offset);
  if (!first || offset + first.length > prefix.length) return undefined;
  const sideInfo = first.version === 3 ? (first.mono ? 17 : 32) : (first.mono ? 9 : 17);
  const xingOffset = offset + 4 + (first.crc ? 2 : 0) + sideInfo;
  const frameEnd = offset + first.length;
  const tag = prefix.toString('ascii', xingOffset, xingOffset + 4);
  if (tag === 'Xing' || tag === 'Info') {
    if (xingOffset + 12 > frameEnd || xingOffset + 12 > prefix.length) return undefined;
    if ((prefix.readUInt32BE(xingOffset + 4) & 1) === 0) return undefined;
    const frames = prefix.readUInt32BE(xingOffset + 8);
    return frames > 0 ? frames * first.samples / first.rate : undefined;
  }
  // Fraunhofer VBRI begins 32 bytes after the MPEG header (independent of channels).
  const vbriOffset = offset + 36;
  if (prefix.toString('ascii', vbriOffset, vbriOffset + 4) === 'VBRI') {
    if (vbriOffset + 18 > frameEnd || vbriOffset + 18 > prefix.length) return undefined;
    if (prefix.readUInt16BE(vbriOffset + 4) !== 1) return undefined;
    const frames = prefix.readUInt32BE(vbriOffset + 14);
    return frames > 0 ? frames * first.samples / first.rate : undefined;
  }
  if (!Number.isSafeInteger(totalBytes) || totalBytes === undefined || totalBytes < prefix.length) return undefined;
  let cursor = offset;
  let frameCount = 0;
  while (cursor + 4 <= prefix.length) {
    // A complete file may end in an ID3v1 tag, which is excluded from CBR bytes.
    if (totalBytes === prefix.length && prefix.length - cursor === 128 && prefix.toString('ascii', cursor, cursor + 3) === 'TAG') break;
    const frame = frameAt(prefix, cursor);
    if (!frame || frame.version !== first.version || frame.rate !== first.rate || frame.bitrate !== first.bitrate) return undefined;
    if (cursor + frame.length > prefix.length) break;
    cursor += frame.length;
    frameCount += 1;
  }
  if (frameCount < 12) return undefined;
  // For a fully observed representation, don't estimate through an invalid tail.
  const id3v1 = totalBytes === prefix.length && prefix.length - cursor === 128 && prefix.toString('ascii', cursor, cursor + 3) === 'TAG' ? 128 : 0;
  if (totalBytes === prefix.length && cursor + id3v1 !== prefix.length) return undefined;
  const audioBytes = totalBytes - offset - id3v1;
  return audioBytes > 0 ? audioBytes * 8 / first.bitrate : undefined;
}
