import { describe, expect, it } from 'vitest';

import type { Playlist } from '@music-tool/shared';

import { PlaylistCache } from './cache.js';

/**
 * 缓存测试。
 * 用注入时钟而非真的 sleep，让 TTL 用例瞬时完成且不 flaky。
 */

/** 造一张最小可用歌单 */
function makePlaylist(id: string, platform: 'qq' | 'netease' = 'qq'): Playlist {
  return {
    platform,
    id,
    name: `歌单${id}`,
    creator: 'tester',
    coverUrl: '',
    declaredCount: 0,
    songs: [],
    fetchedAt: new Date(0).toISOString(),
  };
}

describe('PlaylistCache', () => {
  it('set 后 get 命中', () => {
    const cache = new PlaylistCache();
    const playlist = makePlaylist('1');
    cache.set(playlist);
    expect(cache.get('qq', '1')).toBe(playlist);
  });

  it('key 由 platform + id 共同构成，跨平台不串味', () => {
    const cache = new PlaylistCache();
    cache.set(makePlaylist('42', 'qq'));
    expect(cache.get('netease', '42')).toBeUndefined();
    expect(cache.get('qq', '42')).toBeDefined();
  });

  it('超过 TTL 后未命中', () => {
    let now = 0;
    const cache = new PlaylistCache({ ttlMs: 1000, now: () => now });
    cache.set(makePlaylist('1'));
    now = 999;
    expect(cache.get('qq', '1')).toBeDefined();
    now = 1001;
    expect(cache.get('qq', '1')).toBeUndefined();
  });

  it('超过容量上限时淘汰最久未使用条目', () => {
    const cache = new PlaylistCache({ maxEntries: 2 });
    cache.set(makePlaylist('a'));
    cache.set(makePlaylist('b'));
    // 访问 a，使其成为最近使用
    expect(cache.get('qq', 'a')).toBeDefined();
    cache.set(makePlaylist('c'));

    expect(cache.size).toBe(2);
    // b 是最久未使用的，应被淘汰
    expect(cache.get('qq', 'b')).toBeUndefined();
    expect(cache.get('qq', 'a')).toBeDefined();
    expect(cache.get('qq', 'c')).toBeDefined();
  });

  it('覆盖写入同一 key 不增加条目数', () => {
    const cache = new PlaylistCache();
    cache.set(makePlaylist('1'));
    cache.set(makePlaylist('1'));
    expect(cache.size).toBe(1);
  });
});
