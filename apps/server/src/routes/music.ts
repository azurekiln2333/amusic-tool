import type { FastifyInstance } from 'fastify';
import { MAX_MUSIC_PARSE_CONCURRENCY } from '@music-tool/shared';
import { isAudioQuality, isMusicDownloadKind } from '@music-tool/shared';
import type { MusicDownloadPreference, MusicDownloadTarget, MusicSourceInfo, MusicSourceMetadata, MusicDownloadKind } from '@music-tool/shared';

import { SongAssetService } from '../services/song-assets.js';
import { badRequest, musicUnavailable } from '../errors.js';
import { getManifestEntry } from '../sources/manifest.js';
import { AudioDownloadService, type ResolvedAudio } from '../services/audio-download.js';

export interface MusicBackend {
  listSources(): Promise<MusicSourceInfo[]>;
  resolve(target: MusicDownloadTarget, preference: MusicDownloadPreference, options?: { signal?: AbortSignal }): Promise<ResolvedAudio>;
  close(): Promise<void> | void;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('下载参数需为对象');
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number, empty = false): string {
  if (typeof value !== 'string' || (!empty && value.trim() === '') || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    throw badRequest('歌曲下载参数不完整或过长');
  }
  return value;
}

function metadata(value: unknown): MusicSourceMetadata {
  const input = record(value);
  if (Object.keys(input).length > 24) throw badRequest('歌曲附加信息过多');
  const result: MusicSourceMetadata = Object.create(null) as MusicSourceMetadata;
  for (const [key, item] of Object.entries(input)) {
    if (!/^[a-zA-Z0-9_]{1,64}$/.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) throw badRequest('歌曲附加信息无效');
    if (item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) result[key] = item;
    else if (typeof item === 'string' && item.length <= 256) result[key] = item;
    else throw badRequest('歌曲附加信息无效');
  }
  return result;
}

export function parseMusicRequest(value: unknown): { target: MusicDownloadTarget; preference: MusicDownloadPreference; kind?: MusicDownloadKind } {
  const body = record(value);
  if(body.kind!==undefined&&!isMusicDownloadKind(body.kind))throw badRequest('下载资源类别无效');
  const input = record(body.target);
  const platform = input.platform;
  if (platform !== 'qq' && platform !== 'netease') throw badRequest('仅支持 QQ 音乐和网易云歌曲下载');
  const songId = text(input.songId, 128);
  if (!(platform === 'qq' ? /^[a-zA-Z0-9]+$/ : /^\d{1,20}$/).test(songId)) throw badRequest('歌曲标识无效，请重新抓取歌单');
  if (!Array.isArray(input.artists) || input.artists.length > 16) throw badRequest('歌曲歌手信息无效');
  if (typeof input.duration !== 'number' || !Number.isFinite(input.duration) || input.duration < 0 || input.duration > 86400) throw badRequest('歌曲时长无效');
  const target: MusicDownloadTarget = {
    platform, songId, title: text(input.title, 512),
    artists: input.artists.map((artist: unknown) => text(artist, 256)),
    album: text(input.album, 512, true), duration: input.duration,
  };
  if (input.playlistId !== undefined) target.playlistId = text(input.playlistId, 128);
  if (input.side !== undefined) {
    if (input.side !== 'A' && input.side !== 'B') throw badRequest('歌曲来源侧别无效');
    target.side = input.side;
  }
  if (input.index !== undefined) {
    if (typeof input.index !== 'number' || !Number.isInteger(input.index) || input.index < 1 || input.index > 100000) throw badRequest('歌曲行号无效');
    target.index = input.index;
  }
  if (input.metadata !== undefined) target.metadata = metadata(input.metadata);
  const preferenceInput = record(body.preference);
  const sourceId = text(preferenceInput.sourceId, 64);
  if (sourceId !== 'auto' && !getManifestEntry(sourceId)) throw badRequest('所选音源不存在，请刷新音源列表');
  const quality = preferenceInput.quality;
  if (quality !== 'auto' && !isAudioQuality(quality)) throw badRequest('所选音质无效');
  return { target, preference: { sourceId, quality }, ...(body.kind===undefined?{}:{kind:body.kind as MusicDownloadKind}) };
}

export async function registerMusicRoutes(
  app: FastifyInstance,
  options: { backend: MusicBackend; downloads: AudioDownloadService; enabled: boolean; assets?: SongAssetService },
): Promise<void> {
  const assets=options.assets??new SongAssetService();
  app.addHook('preClose',async()=>{assets.close();});
  let resolving = 0;
  const active = new Set<AbortController>();
  app.addHook('preClose', async () => {
    for (const controller of active) controller.abort();
  });
  app.get('/api/music/sources', async () => ({ sources: await options.backend.listSources() }));

  app.post('/api/music/resolve', { bodyLimit: 32 * 1024 }, async (request, reply) => {
    const { target, preference, kind='audio' } = parseMusicRequest(request.body);
    if (!options.enabled) throw musicUnavailable('music disabled');
    if (resolving >= MAX_MUSIC_PARSE_CONCURRENCY) throw musicUnavailable('resolve capacity reached');
    resolving += 1;
    const controller = new AbortController();
    active.add(controller);
    const onAbort = (): void => { controller.abort(); };
    const onClose = (): void => { if (!reply.raw.writableFinished) controller.abort(); };
    request.raw.once('aborted', onAbort);
    reply.raw.once('close', onClose);
    if (request.raw.aborted || reply.raw.destroyed) controller.abort();
    try {
      if(kind!=='audio'){
        const asset=await assets.resolve(target,kind,{signal:controller.signal});
        return await options.downloads.issueAsset(target,asset,{signal:controller.signal});
      }
      const candidate = await options.backend.resolve(target, preference, { signal: controller.signal });
      if (controller.signal.aborted) throw musicUnavailable('resolve cancelled');
      return await options.downloads.issue(target, candidate, { signal: controller.signal });
    } finally {
      request.raw.removeListener('aborted', onAbort);
      reply.raw.removeListener('close', onClose);
      active.delete(controller);
      resolving -= 1;
    }
  });

  // Polling an issued ticket must not consume the playlist/resolve request budget.
  app.get<{ Params: { token: string } }>('/api/music/download/:token/status', { config: { rateLimit: false } }, async (request,reply) => {
    if (!options.enabled) throw musicUnavailable('music disabled');
    reply.header('Cache-Control','private, no-store');
    return options.downloads.status(request.params.token);
  });
  app.delete<{ Params: { token: string } }>('/api/music/download/:token', async (request,reply) => {
    if (!options.enabled) throw musicUnavailable('music disabled');
    options.downloads.cancel(request.params.token);
    return reply.code(204).send();
  });

  app.get<{ Params: { token: string } }>('/api/music/download/:token', async (request, reply) => {
    if (!options.enabled) throw musicUnavailable('music disabled');
    const transfer = await options.downloads.open(request.params.token);
    const onClose = (): void => { transfer.cancel(); };
    reply.raw.once('close', onClose);
    if (reply.raw.destroyed) { transfer.cancel(); return reply; }
    reply.header('Content-Type', transfer.contentType);
    reply.header('Content-Disposition', transfer.contentDisposition);
    reply.header('Cache-Control', 'private, no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Accel-Buffering', 'no');
    return reply.send(transfer.stream);
  });
}
