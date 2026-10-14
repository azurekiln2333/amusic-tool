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
