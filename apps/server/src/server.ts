import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import formbody from '@fastify/formbody';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig, type ServerConfig } from './config.js';
import { isAppError, toErrorResponse } from './errors.js';
import { redactMusicUrl } from './music-log.js';
import { registerCompareRoutes } from './routes/compare.js';
import { registerMusicRoutes, type MusicBackend } from './routes/music.js';
import { registerPlaylistRoutes } from './routes/playlist.js';
import { AudioDownloadService, probeAudio } from './services/audio-download.js';
import { SongAssetService } from './services/song-assets.js';
import { PlaylistCache } from './services/cache.js';
import { PlaylistService } from './services/playlist.js';
import { SourceManager } from './sources/source-manager.js';

/**
 * 服务端组装（implement.md B12）。
 *
 * 关键配置理由：
 * - `requestTimeout` / `socket timeout` 调大：QQ 单歌单响应可达 3.3MB，
 *   默认 4s 超时会在慢网络下直接掐断抓取。
 * - CORS 放开：开发期前端跑在 Vite dev server（另一个端口）。
 * - 统一 errorHandler：保证任何路径下的错误都是 `{error:{code,message}}`（design.md 7）。
 * - 默认只监听 127.0.0.1（见 config.ts），部署时才显式开启对外。
 */

/**
 * 请求超时：网易云 4043 首需 ~21 次串行分批请求，
 * 每批 150ms 延迟 + 网络往返，整体可能超过 30s，因此放宽到 3 分钟。
 */
const REQUEST_TIMEOUT_MS = 180_000;

export interface BuildServerOptions {
  /** 注入 logger（测试时传 false 静默） */
  logger?: boolean;
  /** 注入歌单服务（测试用，避免打真实网络） */
  service?: PlaylistService;
  /** 注入缓存（测试用） */
  cache?: PlaylistCache;
  /** 覆盖配置（测试用；不传则读环境变量） */
  config?: Partial<ServerConfig>;
  /** Injectable music services keep route tests independent of live sources. */
  music?: MusicBackend;
  downloads?: AudioDownloadService;
  assets?: SongAssetService;
}

/** 组装 Fastify 实例（不监听端口，便于测试用 `app.inject`） */
export async function buildServer(options: BuildServerOptions = {}): Promise<FastifyInstance> {
  const config: ServerConfig = { ...loadConfig(), ...options.config };

  const app = Fastify({
    logger: options.logger === false ? false : {
      serializers: {
        req: (request) => ({
          method: request.method,
          url: redactMusicUrl(request.url),
          hostname: request.hostname,
          remoteAddress: request.ip,
        }),
      },
    },
    // 3.3MB 响应无需 bodyLimit 调整（那是请求方向的限制），但要放开超时
    requestTimeout: REQUEST_TIMEOUT_MS,
    // 关闭默认的 4s 连接超时
    keepAliveTimeout: 72_000,
    // 只有明确部署在反向代理后（TRUST_PROXY=1）才信任 XFF，否则可被伪造绕过限流
    trustProxy: config.trustProxy,
  });

  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    // 前端需要读取导出的文件名（filename*）与 SSE，因此暴露必要的头
    exposedHeaders: ['Content-Disposition'],
  });

  /**
   * 表单解析。
   *
   * 导出走浏览器原生下载（`<form method="POST">`），表单只能发 urlencoded，
   * 不注册解析器时 Fastify 会直接抛 415 Unsupported Media Type。
   * 请求体上限调到 256KB：比对导出需携带两个歌单引用与模式，正常仅几百字节。
   */
  await app.register(formbody, { bodyLimit: 262_144 });

  if (config.rateLimitEnabled) {
    /**
     * 全局限流（prd.md「部署与合规约束」）。
     * 目的有二：防止被当作免费 API 滥用；降低对上游平台的压力。
     *
     * 默认 60 次/分钟/IP。注意单张网易云歌单抓取内部会发 ~21 次上游请求，
     * 但那是服务端出站，不计入此处（此处统计的是客户端入站请求）。
     *
     * ⚠️ 不设置 `errorResponseBuilder`：实测该选项会让插件抛出的错误
     * 丢失 `statusCode`（变成 undefined），从而被统一 errorHandler 误判为 500。
     * 统一错误体改由 `errors.ts` 的 `isRateLimitError` 翻译（已单测覆盖）。
     */
    await app.register(rateLimit, {
      max: config.rateLimitMax,
      timeWindow: config.rateLimitWindowMs,
    });
  }

  const cache = options.cache ?? new PlaylistCache({ ttlMs: config.cacheTtlMs, maxEntries: config.cacheMaxEntries });
  const service = options.service ?? new PlaylistService({ cache });

  /**
   * 统一错误处理（design.md 7）。
   * 保证响应体恒为 `{error:{code,message}}`，且 message 是可直接展示的中文。
   */
  app.setErrorHandler((error, request, reply) => {
    const { statusCode, body } = toErrorResponse(error);
    const musicRequest = request.url.startsWith('/api/music/');
    const safeUrl = redactMusicUrl(request.url);

    if (statusCode >= 500) {
      // 5xx 记 error（带 detail 便于排查上游接口变更）
      request.log.error(
        {
          code: body.error.code,
          detail: !musicRequest && isAppError(error) ? error.detail : undefined,
          cause: musicRequest ? undefined : error instanceof Error ? error.stack : String(error),
          url: safeUrl,
        },
        '请求处理失败',
      );
    } else {
      request.log.warn({ code: body.error.code, url: safeUrl }, '请求被拒绝');
    }

    void reply.status(statusCode).send(body);
  });

  const webDist = findWebDist();
  const hasWebBuild = webDist !== null;

  // 统一 404：有前端产物时兼做 SPA 回退，否则纯 JSON 错误
  app.setNotFoundHandler((request, reply) => {
    const isApi = request.url.startsWith('/api/');

    if (!isApi && hasWebBuild && !/\.[a-z0-9]+$/i.test(request.url)) {
      // SPA 回退：交给前端处理非静态资源路径
      void reply.sendFile('index.html');
      return;
    }

    // 静态资源 404 不回退成 HTML（否则会出现「图片变网页」）
    const message = isApi
      ? `接口不存在：${request.method} ${redactMusicUrl(request.url)}`
      : '资源不存在';
    void reply.status(404).send({ error: { code: 'NOT_FOUND', message } });
  });

  // 健康检查：给容器/前端预热用，不涉及业务
  app.get('/api/health', async () => ({ status: 'ok' }));

  await registerPlaylistRoutes(app, { service });
  await registerCompareRoutes(app, { service });

  const music = options.music ?? new SourceManager({
    enabled: config.musicEnabled,
    sourcesDir: config.musicSourcesDir,
    inspect: (input) => probeAudio({
      url: input.url,
      ...(input.headers ? { headers: input.headers } : {}),
      sourceId: 'probe', requestedQuality: '128k',
    }, { ...(input.signal ? { signal: input.signal } : {}), ...(input.expectedDuration ? { expectedDuration: input.expectedDuration } : {}) }),
  });
  const downloads = options.downloads ?? new AudioDownloadService();
  const assets = options.assets ?? new SongAssetService();
  app.addHook('onClose', async () => {
    downloads.close();
    await music.close();
  });
  await registerMusicRoutes(app, { backend: music, downloads, assets, enabled: config.musicEnabled });

  // 单端口部署：若存在前端构建产物，则由本服务一并托管
  if (webDist !== null) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/' });
    app.log.info({ webDist }, '已托管前端构建产物');
  } else {
    app.log.info('未找到前端构建产物，仅提供 API（开发模式正常）');
  }

  return app;
}

/**
 * 定位前端构建产物目录；不存在时返回 null。
 *
 * 两种布局都要支持：
 * 1. 源码树：`apps/server/dist/` 与 `apps/web/dist/` 的相对关系是 `../../web/dist`
 * 2. 发布包：`release/server/` 与 `release/web/` 平级，由 `WEB_DIST` 显式指定
 *
 * 为什么优先读 `WEB_DIST`：发布包结构由打包脚本决定，硬编码相对路径
 * 会在布局调整时静默失效（表现为「页面只有 JSON」），显式指定更可靠。
 */
function findWebDist(): string | null {
  const envDist = process.env.WEB_DIST?.trim();
  if (envDist !== undefined && envDist !== '') {
    const resolved = resolve(envDist);
    return existsSync(join(resolved, 'index.html')) ? resolved : null;
  }

  // 源码树布局：<repo>/apps/server/dist → <repo>/apps/web/dist
  const here = dirname(fileURLToPath(import.meta.url));
  const webDist = resolve(here, '..', '..', 'web', 'dist');
  return existsSync(join(webDist, 'index.html')) ? webDist : null;
}

/**
 * 启动监听。
 *
 * 导出为函数，由入口文件显式调用（而非在本模块做「是否被直接执行」的探测）。
 *
 * 为什么不用 `import.meta.url.endsWith(process.argv[1])` 这种写法：
 * 当初为了「被 import 时不监听」曾用该方式，但它非常脆弱 ——
 * 一旦通过另一个启动脚本 `import('./dist/server.js')` 引入，
 * `process.argv[1]` 指向的是启动脚本而非本文件，判定失败，
 * 服务会**静默不监听**（进程立即退出、零日志），排查成本很高。
 * 现在改为显式调用，行为确定。
 */
export async function start(): Promise<void> {
  const config = loadConfig();
  const app = await buildServer({ config });

  try {
    await app.listen({ port: config.port, host: config.host });
    if (config.host === '127.0.0.1' || config.host === 'localhost') {
      app.log.info(
        '当前仅监听本机（默认）。如需对外提供服务，请设置环境变量 HOST=0.0.0.0',
      );
    }
    if (config.trustProxy) {
      app.log.info('已启用反向代理信任（trustProxy=true），将按 X-Forwarded-For 识别访客 IP');
    }
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}
