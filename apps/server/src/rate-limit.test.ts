import { describe, expect, it } from 'vitest';

import { buildServer } from './server.js';
import { PlaylistService } from './services/playlist.js';
import { PlaylistCache } from './services/cache.js';

/**
 * 限流测试（prd.md「部署与合规约束」）。
 *
 * 目的：公开部署后不能被当作免费 API 滥用，同时降低对上游平台的压力。
 * 验证点：窗口内超额返回 429 + 统一错误体 `{error:{code:'RATE_LIMITED'}}`，
 * 且健康检查等轻量端点同样受保护（防止探测绕过）。
 */

/** 最小可用服务：所有抓取直接抛错，确保限流先于业务逻辑生效 */
function makeStubService(): PlaylistService {
  return new PlaylistService({
    cache: new PlaylistCache(),
    fetchPlaylist: async () => {
      throw new Error('不应被调用：本测试只验证限流');
    },
  });
}

describe('全局限流', () => {
  it('超过窗口配额后返回 429 与统一错误体', async () => {
    const app = await buildServer({
      logger: false,
      service: makeStubService(),
      config: { rateLimitEnabled: true, rateLimitMax: 3, rateLimitWindowMs: 60_000 },
    });

    try {
      // 前 3 次放行
      for (let i = 0; i < 3; i += 1) {
        const res = await app.inject({ method: 'GET', url: '/api/health' });
        expect(res.statusCode).toBe(200);
      }

      // 第 4 次被拦
      const blocked = await app.inject({ method: 'GET', url: '/api/health' });
      expect(blocked.statusCode).toBe(429);
      expect(blocked.json()).toEqual({
        error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' },
      });
    } finally {
      await app.close();
    }
  });

  it('关闭限流时不拦截任何请求', async () => {
    const app = await buildServer({
      logger: false,
      service: makeStubService(),
      config: { rateLimitEnabled: false, rateLimitMax: 2, rateLimitWindowMs: 60_000 },
    });

    try {
      for (let i = 0; i < 10; i += 1) {
        const res = await app.inject({ method: 'GET', url: '/api/health' });
        expect(res.statusCode).toBe(200);
      }
    } finally {
      await app.close();
    }
  });

  it('限流响应体与其他错误码保持同一形状（前端可统一处理）', async () => {
    const app = await buildServer({
      logger: false,
      service: makeStubService(),
      config: { rateLimitEnabled: true, rateLimitMax: 1, rateLimitWindowMs: 60_000 },
    });

    try {
      await app.inject({ method: 'GET', url: '/api/health' });
      const blocked = await app.inject({ method: 'GET', url: '/api/health' });

      const body: unknown = blocked.json();
      expect(body).toHaveProperty('error');
      const error = (body as { error: { code: string; message: string } }).error;
      expect(typeof error.code).toBe('string');
      expect(typeof error.message).toBe('string');
      // 中文提示，可直接展示
      expect(error.message).toMatch(/[\u4e00-\u9fa5]/);
    } finally {
      await app.close();
    }
  });
});
