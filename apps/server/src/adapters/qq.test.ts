import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadFixture } from './fixtures.js';
import { qqAdapter } from './qq.js';

/**
 * QQ音乐适配器测试。
 *
 * fixture 是真实响应裁剪版：元信息（歌单名/创建者/songnum=4413）保持真实值，
 * `songlist` 裁到 5 首以控制体积。
 * 因此涉及「数量校验」的用例需要在 fixture 基础上改写 `songnum`，
 * 否则 5 首 vs 4413 会正确地触发 TRUNCATED_RESULT——这本身也被单独断言。
 */

/** 构造一个只返回固定 JSON 的 fetch mock */
function mockJsonResponse(payload: unknown, status = 200): void {
  const body = JSON.stringify(payload);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      return new Response(body, {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
}

/** 构造 302 重定向响应 */
function mockRedirectResponse(location: string): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      return new Response(null, { status: 302, headers: { location } });
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('qqAdapter.canHandle', () => {
  it('识别短链 host', () => {
    expect(qqAdapter.canHandle('https://c6.y.qq.com/base/fcgi-bin/u?__=5vibCrgOqodB')).toBe(true);
  });

  it('识别长链 host', () => {
    expect(qqAdapter.canHandle('https://i.y.qq.com/n2/m/share/details/taoge.html?id=9792143213')).toBe(
      true,
    );
    expect(qqAdapter.canHandle('https://y.qq.com/n/ryqq/playlist/9792143213')).toBe(true);
  });

  it('兜底识别纯数字 ID', () => {
    expect(qqAdapter.canHandle('9792143213')).toBe(true);
  });

  it('拒绝网易云链接与随机字符串', () => {
    expect(qqAdapter.canHandle('https://music.163.com/playlist?id=12345')).toBe(false);
    expect(qqAdapter.canHandle('random string')).toBe(false);
  });
});

describe('qqAdapter.resolveId', () => {
  it('裸数字直接返回', async () => {
    await expect(qqAdapter.resolveId('9792143213')).resolves.toBe('9792143213');
  });

  it('长链 taoge.html?id= 提取 ID', async () => {
    await expect(
      qqAdapter.resolveId('https://i.y.qq.com/n2/m/share/details/taoge.html?id=9792143213'),
    ).resolves.toBe('9792143213');
  });

  it('长链 /playlist/xxx 提取 ID', async () => {
    await expect(
      qqAdapter.resolveId('https://y.qq.com/n/ryqq/playlist/9792143213'),
    ).resolves.toBe('9792143213');
  });

  it('短链通过 302 Location 提取 ID', async () => {
    // 与实测行为一致：Location 指向 i.y.qq.com 分享页并带 id 参数
    mockRedirectResponse(
      'https://i.y.qq.com/n2/m/share/details/taoge.html?ADTAG=ryqq.playlist&id=9792143213&type=0',
    );
    await expect(
      qqAdapter.resolveId('https://c6.y.qq.com/base/fcgi-bin/u?__=5vibCrgOqodB'),
    ).resolves.toBe('9792143213');
  });

  it('无法识别时抛 UNSUPPORTED_URL', async () => {
    await expect(qqAdapter.resolveId('https://example.com/foo')).rejects.toMatchObject({
      code: 'UNSUPPORTED_URL',
    });
  });
});

describe('qqAdapter.fetch 字段映射', () => {
  it('retains verified numeric and media identifiers without replacing songmid', async () => {
    const raw = loadFixture('qq-song-metadata-raw.json');
    mockJsonResponse({ code: 0, cdlist: [{ songnum: 1, songlist: [raw] }] });
    const playlist = await qqAdapter.fetch('9792143213');
    expect(playlist.songs[0]).toMatchObject({
      id: '002PVUp13vDrS6',
      metadata: { songid: 5120347, strMediaMid: '00088GVr0ETThY' },
    });
  });

  it('把平台字段映射为统一 Song 模型且顺序与序号正确', async () => {
    const fixture = loadFixture<{ cdlist: Array<{ songlist: unknown[]; songnum: number }> }>(
      'qq-playlist-raw.json',
    );
    // 让声明数量与 fixture 中曲目数一致，聚焦映射本身
    const cd = fixture.cdlist[0];
    if (cd === undefined) {
      throw new Error('fixture 损坏');
    }
    cd.songnum = cd.songlist.length;
    mockJsonResponse(fixture);

    const playlist = await qqAdapter.fetch('9792143213');

    expect(playlist.platform).toBe('qq');
    expect(playlist.id).toBe('9792143213');
    expect(playlist.name).toBe('新建歌单');
    expect(playlist.creator).toBe('azurekiln');
    expect(playlist.declaredCount).toBe(5);
    expect(playlist.songs).toHaveLength(5);

    const first = playlist.songs[0];
    expect(first).toEqual({
      // 必须是 songmid，不是 songid / mid
      id: '002PVUp13vDrS6',
      index: 1,
      title: '紫藤花',
      artists: ['S.H.E'],
      album: 'Forever 新歌+精选',
      duration: 241,
    });

    // 序号必须从 1 连续递增
    expect(playlist.songs.map((s) => s.index)).toEqual([1, 2, 3, 4, 5]);
    // 多歌手歌手的顺序需保持平台返回顺序
    expect(playlist.songs[1]?.artists).toEqual(['黄霄雲']);
  });

  it('曲目数与 songnum 差异 >5% 时抛 TRUNCATED_RESULT', async () => {
    // fixture 真实值为 songnum=4413 而 songlist 仅 5 首
    const fixture = loadFixture('qq-playlist-raw.json');
    mockJsonResponse(fixture);

    await expect(qqAdapter.fetch('9792143213')).rejects.toMatchObject({
      code: 'TRUNCATED_RESULT',
    });
  });

  it('cdlist 为空时抛 PLAYLIST_NOT_FOUND', async () => {
    mockJsonResponse({ code: 0, subcode: 0, cdlist: [] });
    await expect(qqAdapter.fetch('1')).rejects.toMatchObject({ code: 'PLAYLIST_NOT_FOUND' });
  });

  it('歌单不存在（code:10 + 空 cdlist）时抛 PLAYLIST_NOT_FOUND 而非 UPSTREAM_ERROR', async () => {
    // 实测响应：{"code":10,"subcode":0,"cdnum":0,"cdlist":[],"realcdnum":0}
    mockJsonResponse({ code: 10, subcode: 0, cdnum: 0, cdlist: [], realcdnum: 0 });
    await expect(qqAdapter.fetch('123456789')).rejects.toMatchObject({
      code: 'PLAYLIST_NOT_FOUND',
    });
  });

  it('songlist 为空时抛 EMPTY_PLAYLIST', async () => {
    mockJsonResponse({
      code: 0,
      subcode: 0,
      cdlist: [{ dissname: '空歌单', nickname: 'x', logo: '', songnum: 0, songlist: [] }],
    });
    await expect(qqAdapter.fetch('1')).rejects.toMatchObject({ code: 'EMPTY_PLAYLIST' });
  });

  it('空响应体抛 UPSTREAM_ERROR（而不是下游 TypeError）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 200, headers: { 'content-type': 'application/json' } })),
    );
    await expect(qqAdapter.fetch('9792143213')).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
  });

  it('进度回调按 meta → tracks 阶段上报', async () => {
    const fixture = loadFixture<{ cdlist: Array<{ songlist: unknown[]; songnum: number }> }>(
      'qq-playlist-raw.json',
    );
    const cd = fixture.cdlist[0];
    if (cd === undefined) {
      throw new Error('fixture 损坏');
    }
    cd.songnum = cd.songlist.length;
    mockJsonResponse(fixture);

    const phases: string[] = [];
    await qqAdapter.fetch('9792143213', (p) => phases.push(p.phase));
    expect(phases).toEqual(['meta', 'tracks']);
  });
});
