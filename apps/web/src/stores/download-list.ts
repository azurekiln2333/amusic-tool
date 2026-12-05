import type { AudioQuality, MusicDownloadKind, MusicDownloadPreference, MusicDownloadTarget } from '@music-tool/shared';
import { isAudioQuality, isMusicDownloadKind } from '@music-tool/shared';

export const MAX_DOWNLOAD_LIST_BYTES = 20 * 1024 * 1024;
export const MAX_DOWNLOAD_LIST_RECORDS = 50_000;
export type DownloadListStatus = 'queued' | 'resolving' | 'ready' | 'downloading' | 'started' | 'error' | 'cancelled';
export interface DownloadOutcome { sourceId: string; requestedQuality?: AudioQuality; detectedFormat?: string }
export interface DownloadListEntry {
  target: MusicDownloadTarget; kind: MusicDownloadKind; preference: MusicDownloadPreference;
  status: DownloadListStatus; createdAt: number; outcome?: DownloadOutcome;
}
/** Decoder accepts v1; every newly generated snapshot is portable v2. */
export interface DownloadListFile { version: 2; records: DownloadListEntry[] }
const statuses = ['queued', 'resolving', 'ready', 'downloading', 'started', 'error', 'cancelled'];
export const DOWNLOAD_LIST_SOURCE_IDS: ReadonlySet<string> = new Set(['auto', ...Array.from({ length: 15 }, (_, i) => `src-${String(i + 1).padStart(2, '0')}`), 'src-exclusive-v6']);
const midKeys = new Set(['strMediaMid', 'mediaMid', 'albummid', 'albumMid']);
const numericIdKeys = new Set(['songid', 'songId', 'albumid', 'albumId']);
function invalid(): never { throw new Error('下载列表格式不合法或超过限制，未导入任何记录'); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return invalid();
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) invalid();
}
function text(value: unknown, max: number, nonempty = false): string {
  if (typeof value !== 'string' || value.length > max || (nonempty && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) return invalid();
  return value;
}
function number(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return invalid();
  return value;
}
function validMetadata(key: string, value: unknown): boolean {
  if (midKeys.has(key)) return typeof value === 'string' && /^[A-Za-z0-9]{1,128}$/.test(value);
  if (numericIdKeys.has(key)) return (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) || (typeof value === 'string' && /^\d{1,20}$/.test(value));
  if (key === 'durationMs') return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  return key === 'unavailable' && typeof value === 'boolean';
}
export function portableTarget(target: MusicDownloadTarget): MusicDownloadTarget {
  const metadata: NonNullable<MusicDownloadTarget['metadata']> = {};
  for (const [key, value] of Object.entries(target.metadata ?? {})) if (validMetadata(key, value)) metadata[key] = value;
  return {
    platform: target.platform, songId: target.songId, title: target.title, artists: [...target.artists], album: target.album, duration: target.duration,
    ...(target.playlistId === undefined ? {} : { playlistId: target.playlistId }), ...(target.side === undefined ? {} : { side: target.side }),
    ...(target.index === undefined ? {} : { index: target.index }), ...(Object.keys(metadata).length ? { metadata } : {}),
  };
}
function targetFrom(value: unknown): MusicDownloadTarget {
  const raw = object(value); keys(raw, ['platform', 'songId', 'title', 'artists', 'album', 'duration', 'playlistId', 'side', 'index', 'metadata']);
  if (raw.platform !== 'qq' && raw.platform !== 'netease') return invalid();
  const songId = text(raw.songId, 128, true);
  if (!(raw.platform === 'qq' ? /^[a-zA-Z0-9]+$/ : /^\d{1,20}$/).test(songId) || !Array.isArray(raw.artists) || raw.artists.length > 16) return invalid();
  const result: MusicDownloadTarget = { platform: raw.platform, songId, title: text(raw.title, 512, true), artists: raw.artists.map((artist: unknown) => text(artist, 256, true)), album: text(raw.album, 512), duration: number(raw.duration, 86400) };
  if (raw.playlistId !== undefined) result.playlistId = text(raw.playlistId, 128, true);
  if (raw.side !== undefined) { if (raw.side !== 'A' && raw.side !== 'B') return invalid(); result.side = raw.side; }
  if (raw.index !== undefined) { result.index = number(raw.index, 100000); if (!Number.isInteger(result.index) || result.index < 1) return invalid(); }
  if (raw.metadata !== undefined) {
    const metadata = object(raw.metadata); if (Object.keys(metadata).length > 24) return invalid();
    const mapped: NonNullable<MusicDownloadTarget['metadata']> = {};
    for (const [key, entry] of Object.entries(metadata)) {
      if (!validMetadata(key, entry)) return invalid();
      if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') mapped[key] = entry; else return invalid();
    }
    result.metadata = mapped;
  }
  return result;
}
/** Strict, non-address outcome schema. Requested quality never implies detected quality. */
export function parseDownloadOutcome(value: unknown): DownloadOutcome {
  const raw = object(value); keys(raw, ['sourceId', 'requestedQuality', 'detectedFormat']);
  const sourceId = text(raw.sourceId, 64, true);
  if (!DOWNLOAD_LIST_SOURCE_IDS.has(sourceId) && sourceId !== 'platform-qq' && sourceId !== 'platform-netease') return invalid();
  const outcome: DownloadOutcome = { sourceId };
  if (raw.requestedQuality !== undefined) { if (!isAudioQuality(raw.requestedQuality)) return invalid(); outcome.requestedQuality = raw.requestedQuality; }
  if (raw.detectedFormat !== undefined) {
    const format = text(raw.detectedFormat, 64, true);
    if (!/^(?:flac|mp3|m4a|aac|ogg|opus|wav|aiff|alac|jpeg|jpg|png|webp|gif|lrc|txt)(?:\/[A-Za-z0-9.-]+){0,3}$/i.test(format)) return invalid();
    outcome.detectedFormat = format;
  }
  return outcome;
}
export function parseDownloadList(value: unknown): DownloadListFile {
  let serialized: string | undefined; try { serialized = JSON.stringify(value); } catch { return invalid(); }
  if (serialized === undefined || new TextEncoder().encode(serialized).byteLength > MAX_DOWNLOAD_LIST_BYTES) return invalid();
  const root = object(value); keys(root, ['version', 'records']);
  if ((root.version !== 1 && root.version !== 2) || !Array.isArray(root.records) || root.records.length > MAX_DOWNLOAD_LIST_RECORDS) return invalid();
  const version = root.version;
  const records = root.records.map((entry: unknown): DownloadListEntry => {
    const raw = object(entry); keys(raw, version === 1 ? ['target', 'kind', 'preference', 'status', 'createdAt'] : ['target', 'kind', 'preference', 'status', 'createdAt', 'outcome']);
    if (!isMusicDownloadKind(raw.kind) || typeof raw.status !== 'string' || !statuses.includes(raw.status)) return invalid();
    const preference = object(raw.preference); keys(preference, ['sourceId', 'quality']);
    if (preference.quality !== 'auto' && !isAudioQuality(preference.quality)) return invalid();
    const sourceId = text(preference.sourceId, 64, true); if (!DOWNLOAD_LIST_SOURCE_IDS.has(sourceId)) return invalid();
    const record: DownloadListEntry = { target: targetFrom(raw.target), kind: raw.kind, preference: { sourceId, quality: preference.quality }, status: raw.status as DownloadListStatus, createdAt: number(raw.createdAt) };
    if (raw.outcome !== undefined) { record.outcome = parseDownloadOutcome(raw.outcome); if (record.kind !== 'audio' && record.outcome.requestedQuality !== undefined) return invalid(); }
    return record;
  });
  return { version: 2, records };
}
