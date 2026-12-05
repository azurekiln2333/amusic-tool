import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

import type { Platform, Playlist, Song } from '@music-tool/shared';

import { buildServer } from '../server.js';
import { PlaylistCache } from '../services/cache.js';
import { PlaylistService } from '../services/playlist.js';

/**
 * 比对导出的「真实前端路径」测试。
 *
 * 背景（独立质量复核发现的阻断性缺陷）：
 * 前端用 `<form method="POST" target="_blank">` 触发下载（为了拿到后端设置的文件名
 * 并流式落盘），表单发的是 `application/x-www-form-urlencoded`，
 * 且 JSON 被塞在 `payload` 字段里。
 * 原实现只解析 JSON body 且未注册表单解析器，导致这条路径返回
 * Fastify 原生 415，再被兜底成 500 —— **导出功能实际完全不可用**，
 * 而旧测试只覆盖 JSON body，所以全绿却漏掉了这个缺陷。
 *
 * 本文件专门锁定表单路径，防止回归。
 */

function song(index: number, title: string, artists: string[] = ['歌手']): Song {
  return { id: `s${index}`, index, title, artists, album: `专辑${index}`, duration: 180 };
}

function makePlaylist(platform: Platform, id: string, name: string, titles: string[]): Playlist {
  return {
    platform,
    id,
    name,
    creator: '测试用户',
    coverUrl: '',
    declaredCount: titles.length,
    songs: titles.map((t, i) => song(i + 1, t)),
    fetchedAt: new Date(0).toISOString(),
  };
}

function makeService(): PlaylistService {
  return new PlaylistService({
    cache: new PlaylistCache(),
    fetchPlaylist: async (platform, id) =>
      makePlaylist(platform, id, `${platform}歌单`, ['共同曲', '仅A曲', '仅B曲']),
  });
}

async function withApp(fn: (app: FastifyInstance) => Promise<void>): Promise<void> {
  const app = await buildServer({
    logger: false,
    service: makeService(),
    config: { rateLimitEnabled: false },
  });
  try {
    await fn(app);
  } finally {
    await app.close();
  }
}

const REFS = {
  a: { platform: 'qq', id: '9792143213' },
  b: { platform: 'netease', id: '5201445919' },
  mode: 'standard',
} as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/compare/export 表单路径（前端真实用法）', () => {
  it('urlencoded 表单 + payload 字段返回 CSV 而非 500', async () => {
    await withApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({ payload: JSON.stringify(REFS) }).toString(),
      });

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain('attachment');
      // 含表头与状态列
      expect(res.body).toContain('状态');
      expect(res.body).toContain('交集');
    });
  });

  it('表单路径同样支持 xlsx', async () => {
    await withApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=xlsx',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({ payload: JSON.stringify(REFS) }).toString(),
      });

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('spreadsheetml');
      // XLSX 是 zip，魔数 PK
      expect(res.rawPayload[0]).toBe(0x50);
      expect(res.rawPayload[1]).toBe(0x4b);
    });
  });

  it('JSON body 路径仍然可用（向后兼容）', async () => {
    await withApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv',
        payload: REFS,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('交集');
    });
  });

  it('payload 非法 JSON 时返回 400 而非 500', async () => {
    await withApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({ payload: '{不是合法JSON' }).toString(),
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
    });
  });

  it('payload 缺失 a/b 时返回 400', async () => {
    await withApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({ payload: JSON.stringify({ mode: 'standard' }) }).toString(),
      });

      expect(res.statusCode).toBe(400);
    });
  });
});

describe('框架级错误的错误码映射', () => {
  /**
   * 非 AppError 的 4xx 不应被吞成 500：
   * 把「你发的请求不对」（客户端问题）说成「服务器挂了」（服务端问题）会误导用户。
   */
  it('不支持的 content-type（415）返回 4xx 中文错误而非 500', async () => {
    await withApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare',
        headers: { 'content-type': 'application/xml' },
        payload: '<xml/>',
      });

      // 关键：不是 500
      expect(res.statusCode).toBeLessThan(500);
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      const body = res.json() as { error: { code: string; message: string } };
      expect(body.error.code).not.toBe('INTERNAL_ERROR');
      expect(body.error.message).toMatch(/[\u4e00-\u9fa5]/);
    });
  });
});

// ---------------------------------------------------------------------------
// 分组范围（scope）
// ---------------------------------------------------------------------------

/** 从 Content-Disposition 解析 UTF-8 文件名（filename* 字段） */
function dispositionFilename(disposition: string): string {
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  expect(match).not.toBeNull();
  return decodeURIComponent(match?.[1] ?? '');
}

/**
 * A 侧 3 首 / B 侧 2 首：both=1（共同曲）、onlyA=1（仅A曲）、onlyB=1（仅B曲）。
 * 每个分组都非空，才能验出范围是否真的生效；空分组另用 withApp 的全同化子验。
 */
function makeScopedFetch(): (platform: Platform, id: string) => Promise<Playlist> {
  return async (platform, id) => {
    const titles = platform === 'qq' ? ['共同曲', '仅A曲'] : ['共同曲', '仅B曲'];
    return makePlaylist(platform, id, `${platform}歌单`, titles);
  };
}

async function withScopedApp(
  fn: (app: FastifyInstance, fetchFn: ReturnType<typeof vi.fn>) => Promise<void>,
): Promise<void> {
  const fetchFn = vi.fn(makeScopedFetch());
  const app = await buildServer({
    logger: false,
    service: new PlaylistService({ cache: new PlaylistCache(), fetchPlaylist: fetchFn }),
    config: { rateLimitEnabled: false },
  });
  try {
    await fn(app, fetchFn);
  } finally {
    await app.close();
  }
}

/** 前端真实使用的 urlencoded 表单载荷 */
function formPayload(): string {
  return new URLSearchParams({ payload: JSON.stringify(REFS) }).toString();
}

const FORM_HEADERS = { 'content-type': 'application/x-www-form-urlencoded' } as const;

describe('POST /api/compare/export 分组范围（scope）', () => {
  it('表单 ?scope=onlyA 只导出仅A 组', async () => {
    await withScopedApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv&scope=onlyA',
        headers: FORM_HEADERS,
        payload: formPayload(),
      });

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.body).toContain('仅A有');
      expect(res.body).not.toContain('交集');
      expect(res.body).not.toContain('仅B有');
    });
  });

  it('表单 ?scope=onlyB 走 xlsx 且为合法 zip', async () => {
    await withScopedApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=xlsx&scope=onlyB',
        headers: FORM_HEADERS,
        payload: formPayload(),
      });

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('spreadsheetml');
      expect(res.rawPayload[0]).toBe(0x50);
      expect(res.rawPayload[1]).toBe(0x4b);
    });
  });

  it('省略 scope 默认 all：三组都在', async () => {
    await withScopedApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv',
        headers: FORM_HEADERS,
        payload: formPayload(),
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('交集');
      expect(res.body).toContain('仅A有');
      expect(res.body).toContain('仅B有');
    });
  });

  it('JSON body 路径同样支持 scope', async () => {
    await withScopedApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv&scope=onlyB',
        payload: REFS,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('仅B有');
      expect(res.body).not.toContain('交集');
    });
  });

  it('非法 scope 返回 400，且不触发任何歌单服务调用', async () => {
    await withScopedApp(async (app, fetchFn) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv&scope=zzz',
        headers: FORM_HEADERS,
        payload: formPayload(),
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
      // 校验在抓取之前：歌单服务一次都不该被调用
      expect(fetchFn).not.toHaveBeenCalled();
    });
  });

  it('空串 scope 返回 400（不静默回退为全部）', async () => {
    await withScopedApp(async (app, fetchFn) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv&scope=',
        headers: FORM_HEADERS,
        payload: formPayload(),
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
      expect(fetchFn).not.toHaveBeenCalled();
    });
  });
});

describe('比对导出文件名（scope 后缀）', () => {
  it('all（省略 scope）文件名保持历史无后缀形式', async () => {
    await withScopedApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv',
        headers: FORM_HEADERS,
        payload: formPayload(),
      });

      const filename = dispositionFilename(String(res.headers['content-disposition']));
      expect(filename).toBe('比对-qq歌单-vs-netease歌单.csv');
    });
  });

  it('显式 scope=all 与省略一致', async () => {
    await withScopedApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=xlsx&scope=all',
        headers: FORM_HEADERS,
        payload: formPayload(),
      });

      const filename = dispositionFilename(String(res.headers['content-disposition']));
      expect(filename).toBe('比对-qq歌单-vs-netease歌单.xlsx');
    });
  });

  it('scope=both / onlyA / onlyB 追加可辨认的分组后缀', async () => {
    await withScopedApp(async (app) => {
      const cases: Array<[string, string]> = [
        ['both', '比对-qq歌单-vs-netease歌单-交集.csv'],
        ['onlyA', '比对-qq歌单-vs-netease歌单-仅A.csv'],
        ['onlyB', '比对-qq歌单-vs-netease歌单-仅B.csv'],
      ];
      for (const [scope, expected] of cases) {
        const res = await app.inject({
          method: 'POST',
          url: `/api/compare/export?format=csv&scope=${scope}`,
          headers: FORM_HEADERS,
          payload: formPayload(),
        });
        expect(res.statusCode).toBe(200);
        expect(dispositionFilename(String(res.headers['content-disposition']))).toBe(expected);
      }
    });
  });
});

describe('空分组的 scoped 导出', () => {
  // makeService 的两张歌单曲目完全相同：both=3，onlyA=onlyB=0
  it('请求空分组返回仅表头合法 CSV，不回退为全部数据', async () => {
    await withApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv&scope=onlyA',
        headers: FORM_HEADERS,
        payload: formPayload(),
      });

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      const lines = res.body.replace(/^\uFEFF/, '').trim().split('\r\n');
      // 仅表头
      expect(lines).toHaveLength(1);
      expect(lines[0]).toBe('状态,来源,序号,曲名,歌手,专辑,时长,时长(格式化),平台,歌曲ID');
      // 不得谄入交集数据
      expect(res.body).not.toContain('交集');
    });
  });

  it('空分组的文件名仍带分组后缀', async () => {
    await withApp(async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv&scope=onlyB',
        headers: FORM_HEADERS,
        payload: formPayload(),
      });

      const filename = dispositionFilename(String(res.headers['content-disposition']));
      expect(filename).toBe('比对-qq歌单-vs-netease歌单-仅B.csv');
    });
  });
});
