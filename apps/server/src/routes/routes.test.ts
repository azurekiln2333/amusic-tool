import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

import type { Platform, Playlist, Song } from '@music-tool/shared';

import { buildServer } from '../server.js';
import { PlaylistCache } from '../services/cache.js';
import { PlaylistService } from '../services/playlist.js';

/**
 * 路由集成测试。
 *
 * 用 `app.inject()` 走完整 HTTP 管线（序列化 + errorHandler + 路由匹配），
 * 同时注入假抓取实现，确保不打真实网络、结果可复现。
 * 这里验证的是「契约」：状态码、响应体形状、错误码、导出头。
 */

function song(index: number, title: string, artists: string[] = ['歌手']): Song {
  return { id: `s${index}`, index, title, artists, album: `专辑${index}`, duration: 180 + index };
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

/** 组装一个使用假抓取实现的服务 */
function makeService(failures: Map<string, Error> = new Map()): PlaylistService {
  const cache = new PlaylistCache();
  return new PlaylistService({
    cache,
    fetchPlaylist: async (platform, id, onProgress) => {
      const failure = failures.get(`${platform}:${id}`);
      if (failure !== undefined) {
        throw failure;
      }
      // 模拟真实适配器的「边抓边回报」：SSE 测试依赖这个回调
      onProgress?.({ fetched: 0, total: 0, phase: 'meta' });
      if (platform === 'qq') {
        const playlist = makePlaylist('qq', id, 'QQ歌单', ['共同曲', '仅QQ曲', '重复曲', '重复曲']);
        onProgress?.({ fetched: playlist.songs.length, total: playlist.declaredCount, phase: 'tracks' });
        return playlist;
      }
      const playlist = makePlaylist('netease', id, '网易歌单', ['共同曲', '仅网易曲', '重复曲']);
      onProgress?.({ fetched: playlist.songs.length, total: playlist.declaredCount, phase: 'tracks' });
      return playlist;
    },
  });
}

/** 起一个测试用 app 并保证用完关闭 */
async function withApp(
  service: PlaylistService,
  fn: (app: FastifyInstance) => Promise<void>,
): Promise<void> {
  // 关闭限流：这些用例验证的是业务契约，不应受请求配额影响
  const app = await buildServer({ logger: false, service, config: { rateLimitEnabled: false } });
  try {
    await fn(app);
  } finally {
    await app.close();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/playlist/resolve', () => {
  it('QQ 短链解析为 { platform, id }', async () => {
    const service = makeService();
    // 短链需要探测重定向：mock fetch 返回 302
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://i.y.qq.com/n2/m/share/details/taoge.html?id=9792143213' },
          }),
      ),
    );

    await withApp(service, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/playlist/resolve',
        payload: { url: 'https://c6.y.qq.com/base/fcgi-bin/u?__=5vibCrgOqodB' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ platform: 'qq', id: '9792143213' });
    });

    vi.unstubAllGlobals();
  });

  it('网易云长链解析（带 uct2 参数）', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/playlist/resolve',
        payload: { url: 'https://music.163.com/playlist?id=5201445919&uct2=abc' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ platform: 'netease', id: '5201445919' });
    });
  });

  it('无法识别的链接返回 400 UNSUPPORTED_URL', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/playlist/resolve',
        payload: { url: 'https://example.com/not-a-playlist' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'UNSUPPORTED_URL' } });
      expect(/[\u4e00-\u9fff]/.test(res.json().error.message)).toBe(true);
    });
  });

  it('缺少 url 字段返回 400 BAD_REQUEST', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({ method: 'POST', url: '/api/playlist/resolve', payload: {} });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
    });
  });

  it('未知路由返回结构化 404', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/nope' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    });
  });
});

describe('GET /api/playlist/:platform/:id', () => {
  it('返回统一 Playlist 结构', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/playlist/qq/9792143213' });
      expect(res.statusCode).toBe(200);
      const body = res.json() as Playlist;
      expect(body.platform).toBe('qq');
      expect(body.songs).toHaveLength(4);
      expect(body.songs[0]?.title).toBe('共同曲');
    });
  });

  it('非法平台返回 400 BAD_REQUEST', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/playlist/spotify/1' });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
    });
  });

  it('歌单不存在时返回 404 PLAYLIST_NOT_FOUND', async () => {
    const { AppError } = await import('../errors.js');
    const failures = new Map([['qq:404', new AppError('PLAYLIST_NOT_FOUND', '歌单不存在或已被删除，请检查链接是否正确')]]);
    const service = makeService(failures);
    await withApp(service, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/playlist/qq/404' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: { code: 'PLAYLIST_NOT_FOUND' } });
    });
  });
});

describe('GET /api/playlist/:platform/:id/export', () => {
  it('CSV 导出带 BOM 与正确的 Content-Disposition', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/playlist/qq/9792143213/export?format=csv' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(String(res.headers['content-disposition'])).toContain("filename*=UTF-8''");
      expect(res.body.startsWith('\uFEFF')).toBe(true);
      expect(res.body).toContain('序号,曲名,歌手,专辑,时长');
    });
  });

  it('XLSX 导出返回 PK 魔数的二进制', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/playlist/qq/9792143213/export?format=xlsx' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('spreadsheetml');
      expect(res.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
    });
  });

  it('不支持的格式返回 400 BAD_REQUEST', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/playlist/qq/9792143213/export?format=pdf' });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
    });
  });
});

describe('POST /api/compare', () => {
  it('调用 shared compare：一对多消费，重复歌曲不被误判', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare',
        payload: {
          a: { platform: 'qq', id: '1' },
          b: { platform: 'netease', id: '2' },
          mode: 'standard',
        },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        mode: string;
        both: Array<{ a: Song; b: Song }>;
        onlyA: Song[];
        onlyB: Song[];
        stats: Record<string, number>;
      };

      expect(body.mode).toBe('standard');
      // A: 共同曲, 仅QQ曲, 重复曲, 重复曲 | B: 共同曲, 仅网易曲, 重复曲
      expect(body.stats.totalA).toBe(4);
      expect(body.stats.totalB).toBe(3);
      expect(body.stats.both).toBe(2);
      expect(body.stats.onlyA).toBe(2);
      expect(body.stats.onlyB).toBe(1);
      expect(body.stats.coverage).toBeCloseTo(2 / 4);
    });
  });

  it('模式缺省为 standard', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare',
        payload: { a: { platform: 'qq', id: '1' }, b: { platform: 'netease', id: '2' } },
      });
      expect(res.json().mode).toBe('standard');
    });
  });

  it('非法模式返回 400 BAD_REQUEST', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare',
        payload: { a: { platform: 'qq', id: '1' }, b: { platform: 'netease', id: '2' }, mode: 'fuzzy' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
    });
  });

  it('缺少 B 歌单返回 400 BAD_REQUEST', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare',
        payload: { a: { platform: 'qq', id: '1' } },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
    });
  });
});

describe('POST /api/compare/export', () => {
  it('CSV 比对导出带「状态」列', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/compare/export?format=csv',
        payload: { a: { platform: 'qq', id: '1' }, b: { platform: 'netease', id: '2' }, mode: 'standard' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.startsWith('\uFEFF')).toBe(true);
      expect(res.body).toContain('状态,来源,');
      expect(res.body).toContain('交集');
    });
  });
});

describe('GET /api/playlist/:platform/:id/stream (SSE)', () => {
  it('依次推送 progress 与 done 事件', async () => {
    const service = makeService();
    await withApp(service, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/playlist/qq/9792143213/stream' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      // 命中缓存时也会补发一次 progress，保证前端进度条收尾
      expect(res.body).toContain('event: progress');
      expect(res.body).toContain('event: done');
      expect(res.body).toContain('共同曲');
    });
  });

  it('抓取失败时推送 error 事件而非断开连接', async () => {
    const { AppError } = await import('../errors.js');
    const failures = new Map([
      ['netease:bad', new AppError('UPSTREAM_ERROR', '网易云音乐返回了空响应，接口可能已变更，请稍后重试')],
    ]);
    const service = makeService(failures);
    await withApp(service, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/playlist/netease/bad/stream' });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('event: error');
      expect(res.body).toContain('UPSTREAM_ERROR');
    });
  });
});
