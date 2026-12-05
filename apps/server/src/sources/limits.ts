import { MAX_MUSIC_PARSE_CONCURRENCY } from '@music-tool/shared';
/**
 * 音源模块预算/上限（design.md「16 源注册、隔离与可行性门」）。
 *
 * 全部集中在此，便于探测后按实测收紧，并在集成文档中记录默认值理由。
 */
export interface MusicLimits {
  /** 单源初始化墙钟超时 */
  initTimeoutMs: number;
  /** 单次解析（musicUrl）超时 */
  resolveTimeoutMs: number;
  /** 整次 resolve 请求的总预算（跨候选换源/降级） */
  totalResolveBudgetMs: number;
  /** 子进程 ready 等待 */
  guestStartTimeoutMs: number;
  /** guest QuickJS 内存上限 */
  guestMemoryLimitBytes: number;
  /** guest 栈上限 */
  guestStackLimitBytes: number;
  /** guest 单次桥接响应体上限 */
  bridgeResponseMaxBytes: number;
  /** guest 出站 HTTP 默认超时 */
  guestHttpTimeoutMs: number;
  /** guest 出站重定向上限 */
  guestHttpMaxRedirects: number;
  /** 同时运行的源子进程数 */
  maxSourceProcesses: number;
  /** 解析阶段并行候选上限 */
  maxCandidateConcurrency: number;
  /** 解析阶段格式探测前缀上限 */
  inspectPrefixBytes: number;
  /** 一次 resolve 最多尝试的候选数（含降级） */
  maxCandidates: number;
}
export const DEFAULT_MUSIC_LIMITS: MusicLimits = {
  initTimeoutMs: 15000,
  resolveTimeoutMs: 8000,
  totalResolveBudgetMs: 45000,
  guestStartTimeoutMs: 10000,
  guestMemoryLimitBytes: 64 * 1024 * 1024,
  guestStackLimitBytes: 1024 * 1024,
  bridgeResponseMaxBytes: 2 * 1024 * 1024,
  guestHttpTimeoutMs: 20000,
  guestHttpMaxRedirects: 5,
  maxSourceProcesses: MAX_MUSIC_PARSE_CONCURRENCY,
  maxCandidateConcurrency: MAX_MUSIC_PARSE_CONCURRENCY,
  inspectPrefixBytes: 64 * 1024,
  maxCandidates: 12,
};
/** 合并覆盖项 */
export function mergeLimits(overrides?: Partial<MusicLimits>): MusicLimits {
  const limits = { ...DEFAULT_MUSIC_LIMITS, ...overrides };
  limits.maxSourceProcesses = Math.max(1, Math.min(MAX_MUSIC_PARSE_CONCURRENCY, Math.floor(limits.maxSourceProcesses)));
  limits.maxCandidateConcurrency = Math.max(1, Math.min(MAX_MUSIC_PARSE_CONCURRENCY, Math.floor(limits.maxCandidateConcurrency)));
  return limits;
}
