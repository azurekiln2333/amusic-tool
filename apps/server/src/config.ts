/**
 * 运行时配置（集中读取环境变量，避免散落的 `process.env` 访问）。
 *
 * 设计原则（见 prd.md「部署与合规约束」）：
 * - 默认只监听 127.0.0.1，必须显式设置 HOST 才对外暴露，
 *   避免本地开发时无意把服务开到公网。
 * - 所有可调项都带合理默认值，零配置即可跑起来。
 */

/** 解析整数环境变量，非法或缺失时回退默认值 */
function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

/**
 * 解析布尔环境变量：仅 "1"/"false" 以外的真值写法为真
 * @param fallback 未设置时的默认值
 */
function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

/**
 * 推测当前是否很可能部署在反向代理（宝塔 Nginx / 云 LB）后面。
 *
 * 依据：常见的代理/容器部署通常会在环境里留下这些痕迹 ——
 * - `FORWARDED_PROXY` / `TRUST_PROXY`：宝塔 Node 项目的常见写法
 * - `PROXY_ENV`：部分面板注入
 * - `NGINX_HOST` / `HOSTNAME` 含 nginx
 *
 * 为什么需要这个推测：忘记设 `TRUST_PROXY=1` 会导致限流把所有访客
 * 都算成 Nginx 的 IP（127.0.0.1），**一到阈值全站用户一起被拦**，
 * 而且这个故障很难从现象定位。让默认值偏向「已部署」更安全，
 * 因为即使是裸跑，提高限流阈值也只是稍宽松，不至于把用户拦死。
 *
 * 反过来的风险（裸跑却相信 XFF）可通过显式 `TRUST_PROXY=0` 关闭，
 * 且已写入 README 的部署须知。
 */
function guessTrustProxy(): boolean {
  const explicit = process.env.FORWARDED_PROXY?.trim();
  if (explicit !== undefined && explicit !== '') {
    return ['1', 'true', 'yes', 'on'].includes(explicit.toLowerCase());
  }

  // 宝塔/面板/容器部署常见特征
  const hints = [process.env.PROXY_ENV, process.env.NGINX_HOST, process.env.HOSTNAME]
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
    .toLowerCase();
  if (hints.includes('nginx') || hints.includes('proxy')) {
    return true;
  }

  return false;
}

export interface ServerConfig {
  port: number;
  /**
   * 监听地址。
   * 默认 `127.0.0.1`（仅本机）；部署时显式设 `HOST=0.0.0.0` 才对外提供服务。
   */
  host: string;
  /** 歌单缓存 TTL（毫秒） */
  cacheTtlMs: number;
  /** 歌单缓存最大条目数 */
  cacheMaxEntries: number;
  /** 是否启用全局限流 */
  rateLimitEnabled: boolean;
  /** 限流窗口内单 IP 最大请求数 */
  rateLimitMax: number;
  /** 限流窗口（毫秒） */
  rateLimitWindowMs: number;
  /**
   * 是否信任反向代理的 `X-Forwarded-For`。
   * 部署在 Nginx / 云 LB 后面时必须开启，否则限流会把所有用户算成同一个 IP。
   * 直接裸跑则必须关闭，否则客户端可伪造 XFF 绕过限流。
   */
  trustProxy: boolean;
  /** 是否启用歌曲音频解析与下载（关闭时不启动音源运行进程） */
  musicEnabled: boolean;
  /** 音源脚本根目录；未指定时由服务按模块位置定位 */
  musicSourcesDir: string | undefined;
}

/** 默认端口（design.md 1） */
export const DEFAULT_PORT = 8787;

/**
 * 缓存 TTL 默认 2 小时。
 * 依据 prd.md：延长缓存是最有效的「降低上游请求量」手段，
 * 同时也是上游接口失效时的缓冲。
 */
export const DEFAULT_CACHE_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * 限流默认值：120 次 / 分钟 / IP。
 *
 * 为什么不是 60：一次完整的用户流程约需
 * 2 次 resolve + 2 次抓取（或 SSE）+ 1 次 compare + 若干次导出，
 * 加上前端重试与刷新，正常用户几分钟内就可能触及 60。
 * 限额太紧会把真实用户拦在外面，而我们真正要防的是脚本刷接口。
 */
export const DEFAULT_RATE_LIMIT_MAX = 120;

/** 限流窗口默认 1 分钟 */
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

export function loadConfig(): ServerConfig {
  return {
    port: intEnv('PORT', DEFAULT_PORT),
    host: process.env.HOST?.trim() || '127.0.0.1',
    cacheTtlMs: intEnv('CACHE_TTL_MS', DEFAULT_CACHE_TTL_MS),
    cacheMaxEntries: intEnv('CACHE_MAX_ENTRIES', 20),
    // 公开部署时默认开启；测试可显式关闭
    rateLimitEnabled: boolEnv('RATE_LIMIT_ENABLED', true),
    rateLimitMax: intEnv('RATE_LIMIT_MAX', DEFAULT_RATE_LIMIT_MAX),
    rateLimitWindowMs: intEnv('RATE_LIMIT_WINDOW_MS', DEFAULT_RATE_LIMIT_WINDOW_MS),
    trustProxy: boolEnv('TRUST_PROXY', guessTrustProxy()),
    musicEnabled: boolEnv('MUSIC_ENABLED', true),
    musicSourcesDir: process.env.SOURCES_DIR?.trim() || undefined,
  };
}
