import type { Platform, Playlist } from '@music-tool/shared';

/**
 * 进程内 LRU + TTL 缓存（design.md 8）。
 *
 * 动机：比对需要**同时**持有两张歌单，而网易云单张歌单就要发 ~21 次分批请求。
 * 若前端「预览 → 比对」各抓一次，用户得等两遍。缓存把第二次变成毫秒级。
 *
 * 权衡：MVP 不引入 Redis。服务保持纯无状态（prd.md 「部署与合规约束」），
 * 进程重启即失效是可接受的；目标是降低上游请求量，而非持久化。
 */

export interface CacheOptions {
  /** 存活时间（毫秒），默认 30 分钟 */
  ttlMs?: number;
  /** 最大条目数，默认 20 张歌单 */
  maxEntries?: number;
  /** 注入时钟，便于测试 TTL 而不真的等待 */
  now?: () => number;
}

interface CacheEntry {
  playlist: Playlist;
  /** 写入时间戳（毫秒） */
  storedAt: number;
}

/** 默认 TTL 兜底值：30 分钟。实际值由 config.ts 的 CACHE_TTL_MS 控制，
 * 公开部署默认 2 小时（见 prd.md：延长缓存是最有效的降低上游压力手段）。 */
export const DEFAULT_TTL_MS = 30 * 60 * 1000;
/** 默认容量：20 张歌单（两张 4000 首歌单约几 MB，足够） */
export const DEFAULT_MAX_ENTRIES = 20;

/** 生成缓存键：`${platform}:${id}` */
export function cacheKey(platform: Platform, id: string): string {
  return `${platform}:${id}`;
}

/**
 * LRU 缓存。
 *
 * 利用 JS `Map` 的插入顺序特性实现 LRU：
 * 命中时先 `delete` 再 `set`，把条目移到队尾（最近使用）；
 * 淘汰时取 `keys().next().value`（队首 = 最久未使用）。
 *
 * 本项目是单进程 Node 服务，事件循环单线程，因此无需加锁。
 */
export class PlaylistCache {
  private readonly store = new Map<string, CacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: CacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  /** 读取；过期条目会被顺带清除并视为未命中 */
  get(platform: Platform, id: string): Playlist | undefined {
    const key = cacheKey(platform, id);
    const entry = this.store.get(key);
    if (entry === undefined) {
      return undefined;
    }

    if (this.now() - entry.storedAt > this.ttlMs) {
      this.store.delete(key);
      return undefined;
    }

    // 移到队尾 = 标记为最近使用
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.playlist;
  }

  /** 写入并触发 LRU 淘汰 */
  set(playlist: Playlist): void {
    const key = cacheKey(playlist.platform, playlist.id);
    // 覆盖写入前先删，保证顺序正确
    this.store.delete(key);
    this.store.set(key, { playlist, storedAt: this.now() });

    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next();
      if (oldest.done === true) {
        break;
      }
      this.store.delete(oldest.value);
    }
  }

  /** 当前条目数（测试与诊断用） */
  get size(): number {
    return this.store.size;
  }

  /** 清空（测试用） */
  clear(): void {
    this.store.clear();
  }
}
