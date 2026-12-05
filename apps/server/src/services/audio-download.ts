import { MAX_MUSIC_DOWNLOAD_CONCURRENCY } from '@music-tool/shared';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import type { AudioQuality, MusicDownloadTarget, MusicResolveResult, MusicDownloadTransferStatus } from '@music-tool/shared';

import { downloadExpired, invalidAudio, musicUnavailable } from '../errors.js';
import { outboundStream, type OutboundRequestOptions, type OutboundResponse } from '../sources/outbound.js';
import { buildContentDisposition } from './exporter.js';
import { extractAudioDuration } from './audio-metadata.js';
import { imageFormat, validLyrics, type SongAsset } from './song-assets.js';

export interface ResolvedAudio {
  url: string;
  headers?: Record<string, string>;
  sourceId: string;
  requestedQuality: AudioQuality;
}

export type AudioTransport = (options: OutboundRequestOptions) => Promise<OutboundResponse>;
export type AudioFormat = 'flac' | 'mp3' | 'ogg' | 'wav' | 'm4a' | 'aac';

const MIME: Record<AudioFormat, string> = {
  flac: 'audio/flac', mp3: 'audio/mpeg', ogg: 'audio/ogg',
  wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac',
};
const PREFIX_LIMIT = 64 * 1024;

/** Inspect bytes rather than trusting a filename, MIME or requested quality. */
export function detectAudioFormat(bytes: Buffer): AudioFormat | undefined {
  if (bytes.length < 12) return undefined;
  if (bytes.toString('ascii', 0, 4) === 'fLaC') return 'flac';
  if (bytes.toString('ascii', 0, 4) === 'OggS') return 'ogg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && /M4A |M4B |mp42|isom/.test(bytes.toString('ascii', 8, 32))) return 'm4a';
  if (bytes.toString('ascii', 0, 3) === 'ID3' && bytes[3] !== 0xff && bytes[4] !== 0xff) return 'mp3';
  if (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xf6) === 0xf0) return 'aac';
  const second = bytes[1] ?? 0;
  const third = bytes[2] ?? 0;
  if (bytes[0] === 0xff && (second & 0xe0) === 0xe0 && (second & 6) !== 0 &&
      (third & 0xf0) !== 0xf0 && (third & 0xf0) !== 0 && (third & 12) !== 12) return 'mp3';
  return undefined;
}

function checkResponse(response: OutboundResponse): void {
  if (response.statusCode !== 200 && response.statusCode !== 206) throw invalidAudio(`audio status=${response.statusCode}`);
  const type = String(response.headers['content-type'] ?? '').toLowerCase();
  if (/text\/|json|html|xml/.test(type)) throw invalidAudio('non-audio response type');
  const encoding = response.headers['content-encoding'];
  if (encoding && encoding !== 'identity') throw invalidAudio('encoded audio response');
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(invalidAudio('audio request cancelled or timed out'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(invalidAudio('audio request cancelled or timed out')); };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function openAudio(candidate: ResolvedAudio, transport: AudioTransport, signal: AbortSignal, range: boolean) {
  const response = await abortable(transport({
    url: candidate.url,
    headers: { ...candidate.headers, 'Accept-Encoding': 'identity', ...(range ? { Range: 'bytes=0-65535' } : {}) },
    timeoutMs: 30_000,
    maxRedirects: 5,
    signal,
  }), signal);
  try {
    checkResponse(response);
    const iterator = response.stream[Symbol.asyncIterator]();
    const chunks: Buffer[] = [];
    let size = 0;
    while (size < 32) {
      const next = await abortable(iterator.next(), signal);
      if (next.done) break;
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
      chunks.push(chunk);
      size += chunk.length;
      if (size >= PREFIX_LIMIT) break;
    }
    const prefix = Buffer.concat(chunks, size);
    const format = detectAudioFormat(prefix.subarray(0, PREFIX_LIMIT));
    if (!format) throw invalidAudio('audio signature missing');
    return { response, iterator, prefix, format };
  } catch (error) {
    response.abort();
    throw error;
  }
}

function verifyDuration(opened: Awaited<ReturnType<typeof openAudio>>, expectedDuration?: number): void {
  if (!expectedDuration || expectedDuration <= 0) return;
  const range = /^bytes \d+-\d+\/(\d+)$/.exec(String(opened.response.headers['content-range'] ?? ''));
  const length = Number(range?.[1] ?? (opened.response.statusCode === 200 ? opened.response.headers['content-length'] : undefined));
  const duration = extractAudioDuration(opened.prefix.subarray(0, PREFIX_LIMIT), opened.format, Number.isSafeInteger(length) && length > 0 ? length : undefined);
  if (duration !== undefined && duration < expectedDuration * 0.75 && expectedDuration - duration > 10) {
    throw invalidAudio('audio duration indicates a preview rather than the requested track');
  }
}

export async function probeAudio(
  candidate: ResolvedAudio,
  options: { transport?: AudioTransport; signal?: AbortSignal; expectedDuration?: number } = {},
): Promise<{ format: AudioFormat }> {
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const opened = await openAudio(candidate, options.transport ?? outboundStream, signal, true);
    try {
      verifyDuration(opened, options.expectedDuration);
      return { format: opened.format };
    } finally { opened.response.abort(); }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

interface TransferRecord { status: MusicDownloadTransferStatus; expires: number; cancel?: () => void }
interface Ticket { target: MusicDownloadTarget; candidate?: ResolvedAudio; asset?: SongAsset; expires: number }
export interface AudioDownloadOptions {
  transport?: AudioTransport;
  now?: () => number;
  ttlMs?: number;
  maxTokens?: number;
  maxStreams?: number;
  maxBytes?: number;
  totalTimeoutMs?: number;
  /** 终态诊断保留时间（默认一分钟），仍受 maxTokens 总容量约束。 */
  terminalTtlMs?: number;
}
export interface AudioTransfer { stream: Readable; contentType: string; contentDisposition: string; cancel: () => void }

export function audioFilename(target: MusicDownloadTarget, format: AudioFormat): string {
  const stem = `${target.artists.join('、')} - ${target.title}`
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_').replace(/\.\.+/g, '_').trim().slice(0, 160);
  return `${stem || '歌曲'}.${format}`;
}

/** Bounded, short-lived tickets; audio bytes are never stored in the ticket map. */
export class AudioDownloadService {
  private readonly tickets = new Map<string, Ticket>();
  private readonly transfers = new Map<string, TransferRecord>();
  private readonly active = new Set<AbortController>();
  private readonly probes = new Set<AbortController>();
  private pendingAssetBytes=0;
  private readonly transport: AudioTransport;
  private readonly now: () => number;
  private closed = false;

  constructor(private readonly options: AudioDownloadOptions = {}) {
    this.transport = options.transport ?? outboundStream;
    this.now = options.now ?? Date.now;
  }

  async issue(target: MusicDownloadTarget, candidate: ResolvedAudio, options: { signal?: AbortSignal } = {}): Promise<MusicResolveResult> {
    if (this.closed || options.signal?.aborted) throw musicUnavailable();
    this.prune();
    this.reserveCapacity();
    const probe = new AbortController();
    this.probes.add(probe);
    const signal = options.signal ? AbortSignal.any([options.signal, probe.signal]) : probe.signal;
    let detected: { format: AudioFormat };
    try { detected = await probeAudio(candidate, { transport: this.transport, signal, expectedDuration: target.duration }); }
    finally { this.probes.delete(probe); }
    this.prune();
    if (this.closed || signal.aborted) throw musicUnavailable();
    this.reserveCapacity();
    const token = randomBytes(24).toString('base64url');
    const expires = this.now() + (this.options.ttlMs ?? 120_000);
    this.transfers.set(token, {status:{state:'pending',transferredBytes:0},expires});
    this.tickets.set(token, { target: structuredClone(target), candidate: structuredClone(candidate), expires });
    return {
      token, downloadPath: `/api/music/download/${token}`, expiresAt: new Date(expires).toISOString(),
      sourceId: candidate.sourceId, requestedQuality: candidate.requestedQuality, detectedFormat: detected.format,
    };
  }

  async issueAsset(target:MusicDownloadTarget,asset:SongAsset,options:{signal?:AbortSignal}={}):Promise<MusicResolveResult>{
    if(this.closed||options.signal?.aborted)throw musicUnavailable();
    this.prune();this.reserveCapacity();
    const max=asset.kind==='cover'?10*1024*1024:1024*1024;
    if(!asset.bytes.length||asset.bytes.length>max)throw invalidAudio('asset size invalid');
    if(asset.kind==='cover' && imageFormat(asset.bytes)!==asset.extension)throw invalidAudio('asset image signature invalid');
    if(asset.kind==='lyrics' && (!['lrc','txt'].includes(asset.extension)||!validLyrics(asset.bytes.toString('utf8'))))throw invalidAudio('asset lyrics invalid');
    if(this.pendingAssetBytes+asset.bytes.length>32*1024*1024)throw musicUnavailable('asset bytes capacity reached');
    const token=randomBytes(24).toString('base64url');const expires=this.now()+(this.options.ttlMs??120000);
    const extension=asset.kind==='cover'?imageFormat(asset.bytes):(/\[\d{1,3}:\d{2}(?:[.:]\d+)?\]/.test(asset.bytes.toString('utf8'))?'lrc':'txt');
    if(!extension)throw invalidAudio('asset format invalid');
    const contentType=asset.kind==='lyrics'?'text/plain; charset=utf-8':`image/${extension==='jpg'?'jpeg':extension}`;
    this.pendingAssetBytes+=asset.bytes.length;
    this.tickets.set(token,{target:structuredClone(target),asset:{...asset,extension,contentType,bytes:Buffer.from(asset.bytes)},expires});
    this.transfers.set(token,{status:{state:'pending',transferredBytes:0,totalBytes:asset.bytes.length},expires});
    return {kind:asset.kind,token,downloadPath:`/api/music/download/${token}`,expiresAt:new Date(expires).toISOString(),sourceId:asset.sourceId,detectedFormat:extension};
  }

  private deleteTicket(token:string):void{
    const ticket=this.tickets.get(token);if(ticket?.asset)this.pendingAssetBytes-=ticket.asset.bytes.length;
    this.tickets.delete(token);
  }

  status(token: string): MusicDownloadTransferStatus {
    if (this.closed) throw musicUnavailable();
    this.prune();
    const entry=this.transfers.get(token);
    if (!entry) throw downloadExpired();
    return structuredClone(entry.status);
  }

  cancel(token: string): void {
    if (this.closed) throw musicUnavailable();
    this.prune();
    const entry=this.transfers.get(token);
    if (!entry) throw downloadExpired();
    if (entry.status.state==='finished' || entry.status.state==='failed') return;
    this.deleteTicket(token);
    const cancel=entry.cancel;
    this.finish(token,'failed','下载已取消');
    cancel?.();
  }

  private finish(token: string, state: 'finished'|'failed', message='音频传输中断，请重试'): void {
    const entry=this.transfers.get(token);
    if (!entry || entry.status.state==='finished' || entry.status.state==='failed') return;
    entry.status=state==='finished'?{...entry.status,state}:{...entry.status,state,error:{code:'INVALID_AUDIO',message}};
    entry.expires=this.now()+(this.options.terminalTtlMs??60_000);
    entry.cancel=undefined;
  }

  async open(token: string): Promise<AudioTransfer> {
    if (this.closed) throw musicUnavailable();
    this.prune();
    const ticket = this.tickets.get(token);
    if (!ticket) throw downloadExpired();
    if (this.closed || this.active.size >= (this.options.maxStreams ?? MAX_MUSIC_DOWNLOAD_CONCURRENCY)) throw musicUnavailable('audio stream capacity reached');
    this.deleteTicket(token);
    const record=this.transfers.get(token)!;
    record.status={...record.status,state:'streaming'};
    const controller = new AbortController();
    this.active.add(controller);
    const timer = setTimeout(() => controller.abort(), this.options.totalTimeoutMs ?? 20 * 60_000);
    let response: OutboundResponse | undefined;
    let stream: Readable | undefined;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', onAbort);
      controller.abort();
      response?.abort();
      this.active.delete(controller);
    };
    const onAbort = (): void => {
      this.finish(token,'failed');
      response?.abort();
      stream?.destroy();
      cleanup();
    };
    record.cancel=():void=>controller.abort();
    controller.signal.addEventListener('abort', onAbort, { once: true });
    const service=this;
    try {
      if(ticket.asset){
        const asset=ticket.asset;
        const output=Readable.from((async function*(){
          if(controller.signal.aborted) return;
          record.status.transferredBytes=asset.bytes.length;
          yield asset.bytes;
        })(),{objectMode:false});stream=output;
        output.once('end',()=>this.finish(token,'finished'));
        output.once('error',()=>this.finish(token,'failed'));
        output.once('close',()=>{this.finish(token,'failed');cleanup();});
        const stem=audioFilename(ticket.target,'flac').replace(/\.flac$/,'');
        return {stream:output,contentType:asset.contentType,contentDisposition:buildContentDisposition(`${stem}.${asset.extension}`),cancel:()=>{this.finish(token,'failed','下载已取消');output.destroy();cleanup();}};
      }
      if(!ticket.candidate)throw downloadExpired();
      const opened = await openAudio(ticket.candidate, this.transport, controller.signal, false);
      response = opened.response;
      verifyDuration(opened, ticket.target.duration);
      const maxBytes = this.options.maxBytes ?? 512 * 1024 * 1024;
      const rawLength=response.headers['content-length'];
      const length = typeof rawLength==='string' && /^\d+$/.test(rawLength) && Number.isSafeInteger(Number(rawLength))
        ? Number(rawLength) : Number.NaN;
      if (Number.isFinite(length) && length > maxBytes) throw invalidAudio('audio content exceeds size limit');
      if (Number.isSafeInteger(length) && length >= 0) {
        record.status.totalBytes=length;
      }
      if (response.statusCode === 206) {
        const range = /^bytes 0-(\d+)\/(\d+)$/.exec(String(response.headers['content-range']));
        if (!range || Number(range[1]) + 1 !== Number(range[2])) throw invalidAudio('unexpected partial audio response');
      }
      stream = Readable.from((async function* () {
        let bytes = opened.prefix.length;
        try {
          if (bytes > maxBytes) throw invalidAudio('audio content exceeds size limit');
          if(controller.signal.aborted) throw invalidAudio('audio transfer cancelled');
          record.status.transferredBytes=bytes;
          yield opened.prefix;
          while (true) {
            const next = await abortable(opened.iterator.next(), controller.signal);
            if (next.done) break;
            const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
            bytes += chunk.length;
            if (bytes > maxBytes) throw invalidAudio('audio content exceeds size limit');
            if(controller.signal.aborted) throw invalidAudio('audio transfer cancelled');
            record.status.transferredBytes=bytes;
            yield chunk;
          }
          if (Number.isFinite(length) && length > 0 && bytes !== length) throw invalidAudio('audio response truncated');
        } catch(error) {
          service.finish(token,'failed');
          throw error;
        } finally { cleanup(); }
      })(), { objectMode: false, highWaterMark: 64 * 1024 });
      const output = stream;
      output.once('end',()=>this.finish(token,'finished'));
      output.once('error',()=>this.finish(token,'failed'));
      output.once('close',()=>{this.finish(token,'failed');cleanup();});
      return {
        stream: output, contentType: MIME[opened.format],
        contentDisposition: buildContentDisposition(audioFilename(ticket.target, opened.format)),
        cancel: () => {
          // A normal HTTP response close follows the Readable end; never downgrade finished.
          this.finish(token,'failed','下载已取消');
          output.destroy(); cleanup();
        },
      };
    } catch (error) { this.finish(token,'failed'); cleanup(); throw error; }
  }

  close(): void {
    this.closed = true;
    this.tickets.clear();
    this.pendingAssetBytes=0;
    for (const controller of this.active) controller.abort();
    for (const controller of this.probes) controller.abort();
    this.transfers.clear();
  }

  private reserveCapacity(): void {
    // Retain terminal status for its full short TTL so a queue cannot miss completion.
    // Never evict pending/streaming records (or unexpired terminal records) under pressure.
    const max=this.options.maxTokens??256;
    if(this.transfers.size>=max) throw musicUnavailable('audio ticket capacity reached');
  }

  private prune(): void {
    for (const [token,entry] of this.transfers) {
      if(entry.status.state!=='streaming' && entry.expires<=this.now()) {
        this.transfers.delete(token);
        this.deleteTicket(token);
      }
    }
  }
}
