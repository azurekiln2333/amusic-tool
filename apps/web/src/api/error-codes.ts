/** Frontend mirror of server public error codes; no backend/Node imports. */
export type ApiErrorCode =
  | 'UNSUPPORTED_URL' | 'BAD_REQUEST' | 'PLAYLIST_NOT_FOUND' | 'EMPTY_PLAYLIST'
  | 'RATE_LIMITED' | 'UPSTREAM_RATE_LIMITED' | 'UPSTREAM_ERROR' | 'TRUNCATED_RESULT'
  | 'INTERNAL_ERROR' | 'NOT_FOUND' | 'NETWORK_ERROR'
  | 'MUSIC_UNAVAILABLE' | 'DOWNLOAD_EXPIRED' | 'INVALID_AUDIO' | 'ASSET_NOT_FOUND';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  constructor(code: ApiErrorCode, message: string, status: number) {
    super(message);
    this.name = 'ApiError'; this.code = code; this.status = status;
    this.retryable = code === 'RATE_LIMITED' || code === 'UPSTREAM_RATE_LIMITED' || code === 'UPSTREAM_ERROR' ||
      code === 'INTERNAL_ERROR' || code === 'MUSIC_UNAVAILABLE' || code === 'INVALID_AUDIO';
  }
}
/** Internal resource-cleanup error, independent of the mockable transport module. */
export class PendingDownloadCleanupError extends ApiError {
  readonly token: string;
  constructor(token: string) {
    super('INTERNAL_ERROR', '资源类别与请求不一致且未能确认票据已清理；队列已暂停，请稍后继续以重试清理', 0);
    this.name = 'PendingDownloadCleanupError'; this.token = token;
  }
}
interface ErrorResponseBody { error?: { code?: unknown; message?: unknown } }
export function isErrorResponseBody(value: unknown): value is ErrorResponseBody {
  return typeof value === 'object' && value !== null && 'error' in value;
}
const KNOWN_CODES: readonly ApiErrorCode[] = [
  'UNSUPPORTED_URL', 'BAD_REQUEST', 'PLAYLIST_NOT_FOUND', 'EMPTY_PLAYLIST',
  'RATE_LIMITED', 'UPSTREAM_RATE_LIMITED', 'UPSTREAM_ERROR', 'TRUNCATED_RESULT', 'INTERNAL_ERROR',
  'NOT_FOUND', 'MUSIC_UNAVAILABLE', 'DOWNLOAD_EXPIRED', 'INVALID_AUDIO', 'ASSET_NOT_FOUND',
];
export function toErrorCode(raw: unknown): ApiErrorCode {
  if (typeof raw === 'string' && (KNOWN_CODES as readonly string[]).includes(raw)) return raw as ApiErrorCode;
  return 'INTERNAL_ERROR';
}
