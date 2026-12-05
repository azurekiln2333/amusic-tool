import { existsSync, openSync, closeSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';

import { extractAudioDuration } from './audio-metadata.js';

function mp3Frame(bitrateIndex = 9, version = 3, mono = false, crc = false): Buffer {
  const rate = version === 3 ? 44100 : version === 2 ? 22050 : 11025;
  const kbps = version === 3 ? (bitrateIndex === 9 ? 128 : 160) : 80;
  const length = Math.floor((version === 3 ? 144 : 72) * kbps * 1000 / rate);
  const frame = Buffer.alloc(length);
  frame[0] = 0xff;
  frame[1] = 0xe0 | (version << 3) | 2 | (crc ? 0 : 1);
  frame[2] = bitrateIndex << 4;
  frame[3] = mono ? 0xc0 : 0;
  return frame;
}

function xing(frames: number, tag = 'Xing', version = 3, mono = false, crc = false): Buffer {
  const frame = mp3Frame(9, version, mono, crc);
  const side = version === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17);
  const position = 4 + (crc ? 2 : 0) + side;
  frame.write(tag, position, 'ascii');
  frame.writeUInt32BE(1, position + 4);
  frame.writeUInt32BE(frames, position + 8);
  return frame;
}

function id3(payload: Buffer, footer = false): Buffer {
  const header = Buffer.alloc(10);
  header.write('ID3'); header[3] = footer ? 4 : 3;
  if (footer) header[5] = 0x10;
  let size = payload.length;
  for (let i = 9; i >= 6; i -= 1) { header[i] = size & 0x7f; size >>>= 7; }
  return Buffer.concat([header, payload, ...(footer ? [Buffer.alloc(10)] : [])]);
}

function flac(seconds: number, rate = 44100): Buffer {
  const data = Buffer.alloc(42);
  data.write('fLaC'); data[4] = 0x80; data.writeUIntBE(34, 5, 3);
  data.writeBigUInt64BE((BigInt(rate) << 44n) | (1n << 41n) | (15n << 36n) | BigInt(Math.round(seconds * rate)), 18);
  return data;
}

describe('extractAudioDuration', () => {
  it('distinguishes preview and complete MP3 from Xing/Info frame counts', () => {
    const shortFrames = 1341;
    const fullFrames = 12481;
    const short = extractAudioDuration(xing(shortFrames), 'mp3');
    const full = extractAudioDuration(xing(fullFrames, 'Info'), 'audio/mpeg');
    expect(short).toBeCloseTo(35.0302, 3);
    expect(full).toBeCloseTo(326.0343, 3);
    expect(short).toBeLessThan(326 * 0.2);
  });

  it.each([['Xing', 3, false, false], ['Info', 3, true, true], ['Xing', 2, false, false], ['Info', 0, true, true]] as const)(
    'supports %s version %i mono=%s crc=%s', (tag, version, mono, crc) => {
      const rate = version === 3 ? 44100 : version === 2 ? 22050 : 11025;
      const samples = version === 3 ? 1152 : 576;
      expect(extractAudioDuration(xing(9000, tag, version, mono, crc), 'mp3')).toBe(9000 * samples / rate);
    },
  );

  it('reads VBRI total frames', () => {
    const frame = mp3Frame();
    frame.write('VBRI', 36); frame.writeUInt16BE(1, 40);
    frame.writeUInt32BE(9232, 50);
    expect(extractAudioDuration(frame, 'mp3')).toBeCloseTo(241.1624, 3);
    frame.writeUInt32BE(0, 50);
    expect(extractAudioDuration(frame, 'mp3', 4000000)).toBeUndefined();
  });

  it('skips ID3 including fake MPEG syncs in artwork and v2.4 footer', () => {
    const tag = id3(Buffer.concat([xing(1), Buffer.alloc(200)]), true);
    const data = Buffer.concat([tag, xing(12481)]);
    expect(extractAudioDuration(data, 'mp3')).toBeCloseTo(326.0343, 3);
    expect(extractAudioDuration(tag.subarray(0, 40), 'mp3')).toBeUndefined();
    const malformed = Buffer.from(data); malformed[6] = 0x80;
    expect(extractAudioDuration(malformed, 'mp3')).toBeUndefined();
  });

  it('reads FLAC STREAMINFO sample count, with optional ID3', () => {
    expect(extractAudioDuration(flac(35.03), 'flac')).toBeCloseTo(35.03, 4);
    expect(extractAudioDuration(Buffer.concat([id3(Buffer.alloc(17)), flac(326.034)]), 'audio/flac')).toBeCloseTo(326.034, 4);
    expect(extractAudioDuration(flac(0), 'flac')).toBeUndefined();
    expect(extractAudioDuration(flac(1).subarray(0, 40), 'flac')).toBeUndefined();
    const malformed = flac(1); malformed[7] = 33;
    expect(extractAudioDuration(malformed, 'flac')).toBeUndefined();
  });

  it('estimates CBR only from trusted total length and at least 12 consistent frames', () => {
    const frames = Buffer.concat(Array.from({ length: 15 }, () => mp3Frame()));
    expect(extractAudioDuration(frames, 'mp3')).toBeUndefined();
    expect(extractAudioDuration(frames.subarray(0, 417 * 11), 'mp3', 560000)).toBeUndefined();
    expect(extractAudioDuration(frames, 'mp3', 560000)).toBe(35);
    expect(extractAudioDuration(frames, 'mp3', 5216000)).toBe(326);
    const tag = id3(Buffer.alloc(100));
    expect(extractAudioDuration(Buffer.concat([tag, frames]), 'mp3', 560000 + tag.length)).toBe(35);
    expect(extractAudioDuration(frames, 'mp3', 1)).toBeUndefined();
    expect(extractAudioDuration(frames, 'mp3', Infinity)).toBeUndefined();
    expect(extractAudioDuration(frames, 'mp3', 560000.1)).toBeUndefined();
  });

  it('does not guess unknown VBR or Xing without a total-frame field', () => {
    const varying = Buffer.concat([mp3Frame(), mp3Frame(10), ...Array.from({ length: 15 }, () => mp3Frame())]);
    expect(extractAudioDuration(varying, 'mp3', 5216000)).toBeUndefined();
    const noFrames = xing(100); noFrames.writeUInt32BE(0, 40);
    expect(extractAudioDuration(noFrames, 'mp3', 5216000)).toBeUndefined();
    expect(extractAudioDuration(Buffer.alloc(65536), 'mp3', 5216000)).toBeUndefined();
    expect(extractAudioDuration(xing(100), 'aac')).toBeUndefined();
    expect(extractAudioDuration(Buffer.alloc(0), 'mp3')).toBeUndefined();
  });

  it('excludes an observed ID3v1 trailer and rejects malformed complete tails', () => {
    const frames = Buffer.concat(Array.from({ length: 12 }, () => mp3Frame()));
    const trailer = Buffer.alloc(128); trailer.write('TAG');
    const full = Buffer.concat([frames, trailer]);
    expect(extractAudioDuration(full, 'mp3', full.length)).toBe(frames.length * 8 / 128000);
    const corrupt = Buffer.concat([frames, Buffer.from('truncated')]);
    expect(extractAudioDuration(corrupt, 'mp3', corrupt.length)).toBeUndefined();
  });
});

// Optional local acceptance against Main's actual complete downloads. CI does not
// require these private temporary files and does not request live music services.
const smokeDir = join(tmpdir(), 'music-tool-audio-smoke-20261019');
for (const [filename, expected] of [
  ['netease-src-03.mp3', 35.030],
  ['netease-src-13.mp3', 326.034],
  ['netease-src-14.mp3', 326.034],
  ['netease-src-15.mp3', 326.034],
  ['qq-src-14.mp3', 241.162],
  ['qq-src-15.mp3', 241.162],
] as const) {
  const path = join(smokeDir, filename);
  it.skipIf(!existsSync(path))(`local real prefix: ${filename} is approximately ${expected}s`, () => {
    const size = statSync(path).size;
    const prefix = Buffer.alloc(Math.min(size, 128 * 1024));
    const descriptor = openSync(path, 'r');
    let bytesRead: number;
    try { bytesRead = readSync(descriptor, prefix, 0, prefix.length, 0); }
    finally { closeSync(descriptor); }
    const duration = extractAudioDuration(prefix.subarray(0, bytesRead), 'mp3', size);
    expect(duration).toBeDefined();
    expect(Math.abs((duration ?? 0) - expected)).toBeLessThan(1);
  });
}
