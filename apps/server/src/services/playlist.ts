import type { Platform, Playlist } from '@music-tool/shared';

import type { FetchProgress } from '../adapters/types.js';
import { getAdapterByPlatform } from '../adapters/registry.js';
import type { PlaylistCache } from './cache.js';

/**
 * 歌单抓取服务：把「缓存 → 适配器」的编排逻辑从路由里抽出来，
 * 让 HTTP 路由（含 SSE）只关心传输，不重复实现缓存穿透。
 *
 * 并发去重：同 key 的并发请求共享同一个 in-flight Promise。
 * 动机是比对流程会「先预览再比对」，两个请求几乎同时到达；
 * 没有去重就会对网易云发两遍 ~21 次分批请求，白白触发风控。
 */

export interface PlaylistServiceDeps {
  cache: PlaylistCache;
  /** 可注入的抓取实现，便于测试时不打真实网络 */
  fetchPlaylist?: (
    platform: Platform,
    id: string,
    onProgress?: (progress: FetchProgress) => void,
  ) => Promise<Playlist>;
}

/** 默认抓取实现：走适配器注册表 */
async function defaultFetchPlaylist(
  platform: Platform,
  id: string,
  onProgress?: (progress: FetchProgress) => void,
): Promise<Playlist> {
  const adapter = getAdapterByPlatform(platform);
  return adapter.fetch(id, onProgress);
}

export class PlaylistService {
  private readonly cache: PlaylistCache;
  private readonly fetchImpl: NonNullable<PlaylistServiceDeps['fetchPlaylist']>;
  /** 进行中的抓取，key 同缓存键 */
  private readonly inFlight = new Map<string, Promise<Playlist>>();

  constructor(deps: PlaylistServiceDeps) {
    this.cache = deps.cache;
    this.fetchImpl = deps.fetchPlaylist ?? defaultFetchPlaylist;
  }

  /**
   * 取歌单：命中缓存直接返回，否则抓取并回写缓存。
   * `onProgress` 只在真正发起抓取时收到回调；命中缓存时不会被调用。
   */
  async get(
    platform: Platform,
    id: string,
    onProgress?: (progress: FetchProgress) => void,
  ): Promise<Playlist> {
    const cached = this.cache.get(platform, id);
    if (cached !== undefined) {
      // 命中缓存时补发一次 100% 进度，让 SSE 客户端的进度条能正常收尾
      onProgress?.({ fetched: cached.songs.length, total: cached.songs.length, phase: 'tracks' });
      return cached;
    }

    const key = `${platform}:${id}`;
    const existing = this.inFlight.get(key);
    if (existing !== undefined) {
      // 已有同 key 抓取在进行：复用其结果，但本请求的进度回调不会收到中间态
      const playlist = await existing;
      onProgress?.({ fetched: playlist.songs.length, total: playlist.songs.length, phase: 'tracks' });
      return playlist;
    }

    const task = (async (): Promise<Playlist> => {
      const playlist = await this.fetchImpl(platform, id, onProgress);
      this.cache.set(playlist);
      return playlist;
    })();

    this.inFlight.set(key, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(key);
    }
  }
}
