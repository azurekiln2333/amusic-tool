import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadFixture } from './fixtures.js';
import { neteaseAdapter } from './netease.js';

/**
 * 网易云适配器测试。
 *
 * 重点覆盖 design.md 4.2 里那些「看起来能跑、实际会炸」的坑：
 * - 单批上限 200（超了平台返回 code:400）
 * - `song/detail` 返回不保序 → 必须按 trackIds 重排
 * - 下架歌曲 → 占位 + missing 收集
 * - URL 尾部斜杠 + 移动 UA（用「请求 URL 断言」锁定，防止后人手滑改掉）
 */

interface MetaFixture {
  code: number;
  playlist: {
    name: string;
    coverImgUrl: string;
    trackCount: number;
    creator: { nickname: string };
    trackIds: Array<{ id: number }>;
  };
}

interface DetailFixture {
  code: number;
  songs: Array<{
    id: number;
    name: string;
    dt: number;
    ar: Array<{ name: string }>;
    al: { name: string };
  }>;
}

/** 记录每次 fetch 的 URL 与 headers，供断言参数正确性 */
interface FetchCall {
  url: string;
  headers: Record<string, string>;
}

/**
 * 按 URL 路由的 fetch mock：
 * - 含 `playlist/detail` → 返回 meta fixture
 * - 含 `song/detail` → 按请求的 id 列表返回对应 songs（可指定返回顺序/缺失）
 */
function installFetchMock(options: {
  meta: MetaFixture;
  detail: DetailFixture;
  /** 打乱返回顺序，模拟平台不保序 */
  shuffleDetail?: boolean;
  /** 不在返回结果里包含的 id（模拟下架） */
  omitIds?: number[];
  /** 记录调用 */
  calls?: FetchCall[];
}): void {
  const { meta, detail, shuffleDetail = false, omitIds = [], calls } = options;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers: Record<string, string> = {};
      const rawHeaders = init?.headers;
      if (rawHeaders !== undefined && !(rawHeaders instanceof Headers) && !Array.isArray(rawHeaders)) {
        for (const [key, value] of Object.entries(rawHeaders)) {
          headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
        }
      }
      calls?.push({ url, headers });

      if (url.includes('playlist/detail')) {
        return new Response(JSON.stringify(meta), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.includes('song/detail')) {
        // 解析请求里的 id 列表
        const questionMark = url.indexOf('?');
        const query = new URLSearchParams(questionMark >= 0 ? url.slice(questionMark + 1) : '');
        const rawC = query.get('c') ?? '[]';
        const requested = (JSON.parse(rawC) as Array<{ id: number }>).map((x) => x.id);

        const byId = new Map(detail.songs.map((s) => [s.id, s]));
        let songs = requested
          .filter((id) => !omitIds.includes(id))
          .map((id) => byId.get(id))
          .filter((s): s is DetailFixture['songs'][number] => s !== undefined);

        if (shuffleDetail) {
          songs = [...songs].reverse();
        }

        return new Response(JSON.stringify({ code: 200, songs }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      return new Response('not found', { status: 404 });
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('neteaseAdapter.canHandle', () => {
  it('识别 music.163.com 链接（含 uct2 多余参数）', () => {
    expect(
      neteaseAdapter.canHandle(
        'https://music.163.com/playlist?id=5201445919&uct2=U2FsdGVkX1+BiVp2kmg6LN26NZx5peCLWPa/j4RsFBU=',
      ),
    ).toBe(true);
  });

  it('识别 #/playlist 形态与裸 ID', () => {
    expect(neteaseAdapter.canHandle('https://music.163.com/#/playlist?id=5201445919')).toBe(true);
    expect(neteaseAdapter.canHandle('5201445919')).toBe(true);
  });

  it('拒绝 QQ 链接', () => {
    expect(neteaseAdapter.canHandle('https://y.qq.com/n/ryqq/playlist/9792143213')).toBe(false);
  });
});

describe('neteaseAdapter.resolveId', () => {
  it('带 uct2 的多余 query 仍能提取 ID', async () => {
    await expect(
      neteaseAdapter.resolveId(
        'https://music.163.com/playlist?id=5201445919&uct2=U2FsdGVkX1+BiVp2kmg6LN26NZx5peCLWPa/j4RsFBU=',
      ),
    ).resolves.toBe('5201445919');
  });

  it('#/playlist?id= 形态提取 ID', async () => {
    await expect(
      neteaseAdapter.resolveId('https://music.163.com/#/playlist?id=5201445919'),
    ).resolves.toBe('5201445919');
  });

  it('无法识别时抛 UNSUPPORTED_URL', async () => {
    await expect(neteaseAdapter.resolveId('https://music.163.com/')).rejects.toMatchObject({
      code: 'UNSUPPORTED_URL',
    });
  });
});

describe('neteaseAdapter.fetch', () => {
  it('两阶段抓取 + 字段映射（dt 毫秒 → 秒）', async () => {
    const meta = loadFixture<MetaFixture>('netease-meta-raw.json');
    const detail = loadFixture<DetailFixture>('netease-detail-raw.json');
    // 只保留前 3 个 trackId，与 detail fixture 对齐
    meta.playlist.trackIds = meta.playlist.trackIds.slice(0, 3);
    meta.playlist.trackCount = 3;
    installFetchMock({ meta, detail });

    const playlist = await neteaseAdapter.fetch('5201445919');

    expect(playlist.platform).toBe('netease');
    expect(playlist.name).toBe('azurekiln喜欢的音乐');
    expect(playlist.creator).toBe('azurekiln');
    expect(playlist.declaredCount).toBe(3);
    expect(playlist.songs).toHaveLength(3);

    const first = playlist.songs[0];
    expect(first).toEqual({
      id: '191560',
      index: 1,
      title: '一事无成',
      artists: ['周柏豪', '郑融'],
      album: 'Continue',
      // 190800ms → 191s（round）
      duration: 191,
    });
  });

  it('阶段 1 请求必须带尾部斜杠与移动端 UA', async () => {
    const meta = loadFixture<MetaFixture>('netease-meta-raw.json');
    const detail = loadFixture<DetailFixture>('netease-detail-raw.json');
    meta.playlist.trackIds = meta.playlist.trackIds.slice(0, 1);
    meta.playlist.trackCount = 1;
    const calls: FetchCall[] = [];
    installFetchMock({ meta, detail, calls });

    await neteaseAdapter.fetch('5201445919');

    const metaCall = calls.find((c) => c.url.includes('playlist/detail'));
    expect(metaCall).toBeDefined();
    // 尾部斜杠是硬性要求：少了返回空体
    expect(metaCall?.url).toContain('/api/v6/playlist/detail/?id=');
    // 移动端 UA 是硬性要求：桌面 UA 返回 code:20001
    expect(metaCall?.headers['user-agent']).toContain('iPhone');
  });

  it('按 trackIds 原顺序重排（song/detail 不保序）', async () => {
    const meta = loadFixture<MetaFixture>('netease-meta-raw.json');
    const detail = loadFixture<DetailFixture>('netease-detail-raw.json');
    const wanted = meta.playlist.trackIds.slice(0, 5).map((t) => t.id);
    meta.playlist.trackIds = wanted.map((id) => ({ id }));
    meta.playlist.trackCount = wanted.length;
    // 让平台返回逆序，验证适配器会重排回 trackIds 顺序
    installFetchMock({ meta, detail, shuffleDetail: true });

    const playlist = await neteaseAdapter.fetch('5201445919');
    expect(playlist.songs.map((s) => s.id)).toEqual(wanted.map(String));
    expect(playlist.songs.map((s) => s.index)).toEqual([1, 2, 3, 4, 5]);
  });

  it('下架歌曲产出占位条目并汇总进 missing', async () => {
    const meta = loadFixture<MetaFixture>('netease-meta-raw.json');
    const detail = loadFixture<DetailFixture>('netease-detail-raw.json');
    const wanted = meta.playlist.trackIds.slice(0, 3).map((t) => t.id);
    meta.playlist.trackIds = wanted.map((id) => ({ id }));
    meta.playlist.trackCount = wanted.length;
    const omitted = wanted[1];
    if (omitted === undefined) {
      throw new Error('fixture 损坏');
    }
    installFetchMock({ meta, detail, omitIds: [omitted] });

    const playlist = await neteaseAdapter.fetch('5201445919');

    // 占位条目仍占位，保证序号与歌单一一对应
    expect(playlist.songs).toHaveLength(3);
    expect(playlist.songs[1]?.title).toBe('[已下架]');
    expect(playlist.songs[1]?.id).toBe(String(omitted));
    expect(playlist.missing).toEqual([String(omitted)]);
  });

  it('曲目数超过单批上限时按 200 分批', async () => {
    // 构造 450 个 trackId（ceil(450/200)=3 批），detail 只备一份用于应答
    const meta = loadFixture<MetaFixture>('netease-meta-raw.json');
    const detail = loadFixture<DetailFixture>('netease-detail-raw.json');
    const ids = Array.from({ length: 450 }, (_, i) => 100000 + i);
    meta.playlist.trackIds = ids.map((id) => ({ id }));
    meta.playlist.trackCount = ids.length;

    // 让 detail 响应包含所有请求的 id（mock 里按请求 id 过滤，所以这里补齐）
    detail.songs = ids.map((id, i) => ({
      id,
      name: `歌曲${i}`,
      dt: 200000,
      ar: [{ name: '歌手' }],
      al: { name: '专辑' },
    }));

    const calls: FetchCall[] = [];
    installFetchMock({ meta, detail, calls });

    const progress: Array<{ fetched: number; total: number }> = [];
    const playlist = await neteaseAdapter.fetch('5201445919', (p) =>
      progress.push({ fetched: p.fetched, total: p.total }),
    );

    const detailCalls = calls.filter((c) => c.url.includes('song/detail'));
    // 450 首 → 3 批（200 + 200 + 50）
    expect(detailCalls).toHaveLength(3);
    expect(playlist.songs).toHaveLength(450);

    // 每批的 id 数不得超过 200（超过平台返回 code:400）
    for (const call of detailCalls) {
      const questionMark = call.url.indexOf('?');
      const query = new URLSearchParams(call.url.slice(questionMark + 1));
      const parsed = JSON.parse(query.get('c') ?? '[]') as unknown[];
      expect(parsed.length).toBeLessThanOrEqual(200);
    }

    // 进度应按批次累加
    expect(progress.at(-1)).toEqual({ fetched: 450, total: 450 });
  });

  it('playlist 为 null 时抛 PLAYLIST_NOT_FOUND', async () => {
    const detail = loadFixture<DetailFixture>('netease-detail-raw.json');
    installFetchMock({
      meta: { code: 200, playlist: { name: '', coverImgUrl: '', trackCount: 0, creator: { nickname: '' }, trackIds: [] } },
      detail,
    });
    // 直接覆盖返回体：playlist 为 null
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ code: 200, playlist: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    await expect(neteaseAdapter.fetch('1')).rejects.toMatchObject({ code: 'PLAYLIST_NOT_FOUND' });
  });

  it('code != 200（如 20001）时抛 UPSTREAM_ERROR 而非静默返回空', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ msg: '', code: 20001 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    await expect(neteaseAdapter.fetch('1')).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
  });

  it('歌单不存在（code:404 + msg:歌单不存在）时抛 PLAYLIST_NOT_FOUND', async () => {
    // 实测响应：{"code":404,"message":"歌单不存在",...,"msg":"歌单不存在"}
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ code: 404, message: '歌单不存在', msg: '歌单不存在', data: null }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    await expect(neteaseAdapter.fetch('999999999999')).rejects.toMatchObject({
      code: 'PLAYLIST_NOT_FOUND',
    });
  });
});
