import { afterEach, describe, expect, it } from 'vitest';

import { buildServer } from './server.js';
import { PlaylistCache } from './services/cache.js';
import { PlaylistService } from './services/playlist.js';

/**
 * 反向代理（宝塔 Nginx / 云 LB）场景测试。
 *
 * 这是部署到宝塔时最容易踩的坑：
 * 若未启用 `trustProxy`，Fastify 看到的所有请求 IP 都是 Nginx 的
 * （127.0.0.1），于是限流把**全站访客算成同一个人** ——
 * 阈值一到，所有用户一起被 429 拦死，而现象与原因之间毫无关联。
 *
 * 因此必须验证：启用后限流按 `X-Forwarded-For` 的真实 IP 区分配额。
 */

function stubService(): PlaylistService {
  return new PlaylistService({
    cache: new PlaylistCache(),
    fetchPlaylist: async () => {
      throw new Error('本测试只验证限流按 IP 区分');
    },
  });
}

afterEach(() => {
  delete process.env.TRUST_PROXY;
  delete process.env.FORWARDED_PROXY;
});

describe('反向代理下的限流 IP 识别', () => {
  it('trustProxy 开启时，不同 X-Forwarded-For 各自独立计数', async () => {
    const app = await buildServer({
      logger: false,
      service: stubService(),
      config: {
        rateLimitEnabled: true,
        rateLimitMax: 2,
        rateLimitWindowMs: 60_000,
        trustProxy: true,
      },
    });

    try {
      // 访客 A 用满配额
      for (let i = 0; i < 2; i += 1) {
        const res = await app.inject({
          method: 'GET',
          url: '/api/health',
          headers: { 'x-forwarded-for': '203.0.113.7' },
        });
        expect(res.statusCode).toBe(200);
      }
      const aBlocked = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { 'x-forwarded-for': '203.0.113.7' },
      });
      expect(aBlocked.statusCode).toBe(429);

      // 访客 B 是另一个人，应有自己的完整配额
      const bFirst = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { 'x-forwarded-for': '198.51.100.9' },
      });
      expect(bFirst.statusCode).toBe(200);

      // 访客 A 仍未恢复
      const aStillBlocked = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { 'x-forwarded-for': '203.0.113.7' },
      });
      expect(aStillBlocked.statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });

  it('trustProxy 关闭时不采信 XFF（避免客户端伪造头绕过限流）', async () => {
    const app = await buildServer({
      logger: false,
      service: stubService(),
      config: {
        rateLimitEnabled: true,
        rateLimitMax: 2,
        rateLimitWindowMs: 60_000,
        trustProxy: false,
      },
    });

    try {
      // 每次伪造不同的 XFF，但限流应把它们都算成同一个来源（inject 的来源 IP）
      for (let i = 0; i < 2; i += 1) {
        const res = await app.inject({
          method: 'GET',
          url: '/api/health',
          headers: { 'x-forwarded-for': `10.0.0.${i + 1}` },
        });
        expect(res.statusCode).toBe(200);
      }

      const blocked = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { 'x-forwarded-for': '10.0.0.99' },
      });
      // 伪造头没有换来新配额 —— 这正是我们想要的行为
      expect(blocked.statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});
