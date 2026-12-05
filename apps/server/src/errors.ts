/**
 * 统一错误契约（design.md 7）。
 *
 * 约定：所有对外暴露的错误都是 `AppError`，`message` 必须是可直接展示给用户的中文，
 * 技术细节（上游原始响应片段、HTTP 状态等）放在 `cause` / `detail` 里供日志排查，
 * 绝不把英文堆栈或平台原始报文直接吐给前端。
 */

/** 错误码枚举（design.md 7 表） */
export type ErrorCode =
  | 'UNSUPPORTED_URL' // 400 链接不匹配任何适配器
  | 'PLAYLIST_NOT_FOUND' // 404 平台返回歌单不存在 / code != 200
  | 'EMPTY_PLAYLIST' // 422 歌单曲目为 0
  | 'UPSTREAM_ERROR' // 502 平台接口非预期响应（含空体）
  | 'UPSTREAM_RATE_LIMITED' // 429 上游平台限流
  | 'RATE_LIMITED' // 429 本服务对客户端的限流
  | 'TRUNCATED_RESULT' // 502 抓取数量与平台声明数量差异过大（>5%）
  | 'BAD_REQUEST' // 400 请求参数本身不合法
  | 'MUSIC_UNAVAILABLE' // 503 当前没有可用的歌曲音源
  | 'DOWNLOAD_EXPIRED' // 410 音频下载令牌失效
  | 'INVALID_AUDIO' // 502 音源返回的内容不是有效音频
  | 'ASSET_NOT_FOUND' // 404 精确歌曲缺少封面或歌词
  | 'INTERNAL_ERROR'; // 500 兜底

/** 错误码 → HTTP 状态码映射 */
const STATUS_BY_CODE: Record<ErrorCode, number> = {
  UNSUPPORTED_URL: 400,
  BAD_REQUEST: 400,
  MUSIC_UNAVAILABLE: 503,
  DOWNLOAD_EXPIRED: 410,
  INVALID_AUDIO: 502,
  ASSET_NOT_FOUND: 404,
  PLAYLIST_NOT_FOUND: 404,
  EMPTY_PLAYLIST: 422,
  UPSTREAM_RATE_LIMITED: 429,
  RATE_LIMITED: 429,
  UPSTREAM_ERROR: 502,
  TRUNCATED_RESULT: 502,
  INTERNAL_ERROR: 500,
};

/** 对外的统一错误响应体 */
export interface ErrorResponse {
  error: {
    code: ErrorCode;
    message: string;
  };
}

/** 业务错误基类：携带错误码，对外只暴露中文 message */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  /** 仅用于服务端日志的诊断细节，不会出现在响应体里 */
  readonly detail?: string;

  constructor(code: ErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = STATUS_BY_CODE[code];
    this.detail = detail;
  }
}

/** 便捷构造器：让调用点读起来像自然语言 */
export const badRequest = (message: string, detail?: string): AppError =>
  new AppError('BAD_REQUEST', message, detail);

/** 本服务对客户端的限流（区别于上游平台限流） */
export const rateLimited = (detail?: string): AppError =>
  new AppError('RATE_LIMITED', '请求过于频繁，请稍后再试', detail);

export const unsupportedUrl = (input: string): AppError =>
  new AppError(
    'UNSUPPORTED_URL',
    '无法识别的链接，请检查是否为 QQ音乐或网易云歌单分享链接',
    `input=${input.slice(0, 200)}`,
  );

export const playlistNotFound = (detail?: string): AppError =>
  new AppError('PLAYLIST_NOT_FOUND', '歌单不存在或已被删除，请检查链接是否正确', detail);

export const emptyPlaylist = (detail?: string): AppError =>
  new AppError('EMPTY_PLAYLIST', '该歌单没有任何曲目，无法进行比对', detail);

export const upstreamError = (message: string, detail?: string): AppError =>
  new AppError('UPSTREAM_ERROR', message, detail);

export const musicUnavailable = (detail?: string): AppError =>
  new AppError('MUSIC_UNAVAILABLE', '当前没有可用音源，请稍后重试或切换音源', detail);

export const downloadExpired = (): AppError =>
  new AppError('DOWNLOAD_EXPIRED', '下载链接已失效，请重新点击歌曲下载');

export const invalidAudio = (detail?: string): AppError =>
  new AppError('INVALID_AUDIO', '音源未返回有效音频，请切换音源后重试', detail);

export const upstreamRateLimited = (detail?: string): AppError =>
  new AppError('UPSTREAM_RATE_LIMITED', '平台请求过于频繁，请稍后重试', detail);

export const truncatedResult = (detail?: string): AppError =>
  new AppError(
    'TRUNCATED_RESULT',
    '抓取到的曲目数量与平台声明数量差异过大，可能是平台接口已变更，请稍后重试',
    detail,
  );

/**
 * 判断任意抛出物是否为 `AppError`。
 * 跨模块/序列化后 `instanceof` 可能失效，因此同时校验关键字段形状。
 */
export function isAppError(value: unknown): value is AppError {
  if (value instanceof AppError) {
    return true;
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { name?: unknown; code?: unknown; statusCode?: unknown };
  return (
    candidate.name === 'AppError' &&
    typeof candidate.code === 'string' &&
    candidate.code in STATUS_BY_CODE &&
    typeof candidate.statusCode === 'number'
  );
}

/**
 * 识别 `@fastify/rate-limit` 抛出的限流错误。
 *
 * 实测：该插件抛的是普通 `Error`，message 为
 * `Rate limit exceeded, retry in <N>`，仅有 `statusCode: 429` 一个自有属性。
 *
 * 为什么不能只判断 `statusCode === 429`：上游平台限流（`UPSTREAM_RATE_LIMITED`）
 * 同为 429，若只按状态码判断，会把上游限流误报为「你请求太快」。
 * 因此这里要求**同时**满足状态码与插件特征（无自定义 `code` + 英文 message 模式）。
 *
 * 注：`AppError` 由 `isAppError` 优先处理，不会走到这里。
 */
function isRateLimitError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as { statusCode?: unknown; code?: unknown; message?: unknown };
  if (candidate.statusCode !== 429) {
    return false;
  }
  if (candidate.code !== undefined) {
    return false;
  }
  return typeof candidate.message === 'string' && /^rate limit exceeded/i.test(candidate.message);
}

/**
 * 识别带 HTTP 状态码的框架级错误（Fastify 原生错误）。
 *
 * 场景：请求体解析失败（415）、参数超长（404）、请求体过大（413）等。
 * 这类错误的 `statusCode` 是准确的，直接沿用即可。
 *
 * 为什么不能统一整成 500：会把「你发的请求不对」（客户端问题）
 * 说成「服务器挂了」（服务端问题），误导用户与排查方向。
 */
function frameworkStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) {
    return null;
  }
  const candidate = error as { statusCode?: unknown };
  const status = candidate.statusCode;
  if (typeof status !== 'number' || !Number.isInteger(status)) {
    return null;
  }
  // 只信客户端错误区间（4xx）；5xx 交给兜底分支，便于统一记录与文案
  if (status < 400 || status >= 500) {
    return null;
  }
  return status;
}

/** 按状态码给出可展示的中文文案 */
function messageForStatus(status: number): string {
  if (status === 404) {
    return '请求的资源不存在';
  }
  if (status === 413) {
    return '请求内容过大';
  }
  if (status === 415) {
    return '不支持的请求格式，请使用 JSON 提交';
  }
  return '请求不合法，请检查参数后重试';
}

/** 把任意异常规范化为 `ErrorResponse` */
export function toErrorResponse(error: unknown): { statusCode: number; body: ErrorResponse } {
  if (isAppError(error)) {
    return {
      statusCode: error.statusCode,
      body: { error: { code: error.code, message: error.message } },
    };
  }
  if (isRateLimitError(error)) {
    return {
      statusCode: STATUS_BY_CODE.RATE_LIMITED,
      body: { error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' } },
    };
  }

  const framework = frameworkStatus(error);
  if (framework !== null) {
    return {
      statusCode: framework,
      body: { error: { code: 'BAD_REQUEST', message: messageForStatus(framework) } },
    };
  }

  return {
    statusCode: STATUS_BY_CODE.INTERNAL_ERROR,
    body: {
      error: { code: 'INTERNAL_ERROR', message: '服务器内部错误，请稍后重试' },
    },
  };
}
