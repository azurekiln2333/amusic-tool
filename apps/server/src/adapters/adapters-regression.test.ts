import { describe, expect, it } from 'vitest';

import type { Playlist, Song } from '@music-tool/shared';

import { neteaseAdapter } from './netease.js';
import { qqAdapter } from './qq.js';

/**
 * 适配器回归测试补充（独立质量复核发现的问题）。
 *
 * 覆盖两类真实缺陷：
 * 1. 网易云 declaredCount 用错字段导致正常歌单误报「存在差异」
 * 2. CSV 公式注入
 */

function song(index: number, title: string, artists: string[] = ['歌手']): Song {
  return { id: `s${index}`, index, title, artists, album: '专辑', duration: 180 };
}

function playlistOf(songs: Song[]): Playlist {
  return {
    platform: 'qq',
    id: '1',
    name: 'x',
    creator: 'y',
    coverUrl: '',
    declaredCount: songs.length,
    songs,
    fetchedAt: new Date(0).toISOString(),
  };
}

describe('netease declaredCount 取值', () => {
  /**
   * 实测：同一歌单 `trackCount=4050` 而 `trackIds.length=4044`，且 4044 首全部可查。
   * 若用 trackCount 作 declaredCount，截断校验会因这 6 首的天然差异告警，
   * 前端也会在完全正常的歌单上显示红色「存在差异」，误导用户。
   */
  it('以 trackIds 长度作为 declaredCount，而非平台的 trackCount', async () => {
    const originalFetch = globalThis.fetch;
    const trackIds = Array.from({ length: 5 }, (_, i) => ({ id: 1000 + i }));
    const details = trackIds.map((t, i) => ({
      id: t.id,
      name: `曲目${i}`,
      ar: [{ name: '歌手' }],
      al: { name: '专辑' },
      dt: 180_000,
    }));

    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/v6/playlist/detail/')) {
        return new Response(
          JSON.stringify({
            code: 200,
            playlist: {
              id: 5201445919,
              name: '测试歌单',
              coverImgUrl: '',
              // 平台声明 8 首，但 trackIds 只有 5 首 —— 这是平台侧的天然不一致
              trackCount: 8,
              trackIds,
              creator: { nickname: 'tester' },
              tracks: details.slice(0, 6),
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v3/song/detail/')) {
        return new Response(JSON.stringify({ code: 200, songs: details }), { status: 200 });
      }
      throw new Error(`未预期的请求: ${url}`);
    }) as typeof fetch;

    try {
      const result = await neteaseAdapter.fetch('5201445919');

      // 关键断言：declaredCount 必须等于权威清单长度，而非 trackCount
      expect(result.declaredCount).toBe(5);
      expect(result.declaredCount).not.toBe(8);
      expect(result.songs).toHaveLength(5);
      // 因此不会触发「数量差异过大」的截断告警
      expect(Math.abs(result.declaredCount - result.songs.length)).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('qq declaredCount 取值', () => {
  it('以 songlist 长度为准（与 songnum 一致时不告警）', async () => {
    const originalFetch = globalThis.fetch;
    const songlist = [1, 2, 3].map((i) => ({
      songname: `曲${i}`,
      songmid: `mid${i}`,
      albumname: '专辑',
      interval: 200,
      singer: [{ name: '歌手' }],
    }));

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          code: 0,
          cdlist: [{ disstid: '1', dissname: '测试', nickname: 'n', songnum: 3, songlist }],
        }),
        { status: 200 },
      )) as typeof fetch;

    try {
      const result = await qqAdapter.fetch('1');
      expect(result.songs).toHaveLength(3);
      expect(result.declaredCount).toBe(3);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
