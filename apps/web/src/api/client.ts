import { ApiError, isErrorResponseBody, toErrorCode } from './error-codes';

/**
 * 后端错误码与 `ApiError` 已抽到 `./error-codes.ts`，
 * 因为音频下载接口（`./music.ts`）需要复用同一套错误码与错误对象；
 * 两处各写一份会导致「后端返回的错误码前端不认识」的静默降级。
 *
 * 为保证既有 import（`@/api/client` 的 `ApiError` / `ApiErrorCode`）不失效，这里原样再导出。
 */
export { ApiError, toErrorCode };
export type { ApiErrorCode } from './error-codes';

/**
 * 统一解析失败响应。
 *
 * 顺序：先尝试读 `{error:{code,message}}`，读不出来（比如代理返回 HTML）
 * 再退回按 HTTP 状态给一段中文兜底文案 —— 保证 UI 永远有可读的提示，
 * 不会出现 `undefined` 或原始英文报文。
 */
async function parseErrorResponse(response: Response): Promise<ApiError> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (isErrorResponseBody(payload)) {
    const code = toErrorCode(payload.error?.code);
    const message = payload.error?.message;
    if (typeof message === 'string' && message.length > 0) {
      return new ApiError(code, message, response.status);
    }
  }

  if (response.status === 404) {
    return new ApiError('NOT_FOUND', '接口不存在，请确认后端服务是否已启动', 404);
  }
  if (response.status >= 500) {
    return new ApiError('INTERNAL_ERROR', '服务暂时不可用，请稍后重试', response.status);
  }
  return new ApiError('BAD_REQUEST', `请求失败（HTTP ${response.status}）`, response.status);
}

/** 把 fetch 抛出的网络异常也收敛成 ApiError，UI 层只处理一种错误类型 */
function toNetworkError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new ApiError(
    'NETWORK_ERROR',
    `无法连接到服务器，请确认后端已启动（${detail}）`,
    0,
  );
}

/** 统一 JSON 请求封装 */
async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    throw toNetworkError(error);
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError('INTERNAL_ERROR', '服务器返回了无法解析的数据', response.status);
  }
}

/** 后端统一 POST JSON */
function postJson<T>(path: string, body: unknown): Promise<T> {
  return requestJson<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// 类型定义（与 @music-tool/shared 保持一致，此处仅用于 HTTP 响应形状）
// ---------------------------------------------------------------------------

import type {
  CompareExportFormat,
  CompareExportScope,
  CompareResult,
  MatchMode,
  Platform,
  Playlist,
} from '@music-tool/shared';

/** `POST /api/playlist/resolve` 的响应 */
export interface ResolveResult {
  platform: Platform;
  id: string;
}

/** SSE `progress` 事件载荷（对应后端 FetchProgress） */
export interface FetchProgress {
  fetched: number;
  total: number;
  phase: 'meta' | 'tracks' | 'hydrating';
}

/** 歌单引用（比对请求体） */
export interface PlaylistRef {
  platform: Platform;
  id: string;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

/** 解析链接 / 裸 ID → 平台 + 规范化歌单 ID */
export function resolvePlaylist(url: string): Promise<ResolveResult> {
  return postJson<ResolveResult>('/api/playlist/resolve', { url });
}

/** 非流式抓取完整歌单（命中后端缓存时秒回） */
export function fetchPlaylist(platform: Platform, id: string): Promise<Playlist> {
  return requestJson<Playlist>(
    `/api/playlist/${encodeURIComponent(platform)}/${encodeURIComponent(id)}`,
  );
}

/** 单歌单导出 URL（浏览器直接下载，不走 fetch） */
export function buildPlaylistExportUrl(
  platform: Platform,
  id: string,
  format: 'csv' | 'xlsx',
): string {
  return `/api/playlist/${encodeURIComponent(platform)}/${encodeURIComponent(id)}/export?format=${format}`;
}

/**
 * 比对结果导出 URL。
 *
 * 注意：后端是 POST，但浏览器下载需要 GET 语义。
 * 做法：用一个隐藏 form 提交 POST（见 `downloadCompareExport`），
 * 因为比对结果依赖两个歌单引用，放 query 会破坏已有的 POST 契约。
 * format 与 scope 走 query（与后端 parseFormat / parseScope 对齐）。
 */
export function buildCompareExportUrl(
  format: CompareExportFormat,
  scope: CompareExportScope = 'all',
): string {
  return `/api/compare/export?format=${format}&scope=${scope}`;
}

/**
 * 触发比对结果下载。
 *
 * 用 `<form method="POST" target="_blank">` 而不是 fetch：
 * 下载需要浏览器原生接管（读 Content-Disposition 文件名、流式落盘），
 * fetch 手工造 Blob 会丢失后端设置的文件名，还会把 1.2MB 结果整个读进内存。
 *
 * 后端为这条路径注册了 formbody 解析，并约定用 `payload` 字段承载 JSON 字符串
 * （表单只能发 urlencoded，无法直接传嵌套对象）。
 */
export function downloadCompareExport(
  a: PlaylistRef,
  b: PlaylistRef,
  mode: MatchMode,
  format: CompareExportFormat,
  scope: CompareExportScope = 'all',
): void {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = buildCompareExportUrl(format, scope);
  form.target = '_blank';
  form.style.display = 'none';

  const input = document.createElement('input');
  input.type = 'hidden';
  input.name = 'payload';
  input.value = JSON.stringify({ a, b, mode });
  form.appendChild(input);

  document.body.appendChild(form);
  form.submit();
  document.body.removeChild(form);
}

// ---------------------------------------------------------------------------
// SSE：抓取进度流
// ---------------------------------------------------------------------------

export interface StreamHandlers {
  /** 收到一次进度回报 */
  onProgress?: (progress: FetchProgress) => void;
  /** 抓取成功，拿到完整歌单 */
  onDone: (playlist: Playlist) => void;
  /** 任意失败（SSE 层的 error 事件 / 网络断开 / 解析失败） */
  onError: (error: ApiError) => void;
}

/** 判断 SSE 事件里的错误载荷形状 */
function isErrorEventPayload(value: unknown): value is { code: string; message: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    'message' in value &&
    typeof (value as { message: unknown }).message === 'string'
  );
}

/** 判断 SSE `progress` 载荷形状 */
function isProgressPayload(value: unknown): value is FetchProgress {
  return (
    typeof value === 'object' &&
    value !== null &&
    'fetched' in value &&
    'total' in value &&
    typeof (value as { fetched: unknown }).fetched === 'number' &&
    typeof (value as { total: unknown }).total === 'number'
  );
}

/**
 * 订阅歌单抓取进度流（design.md 6）。
 *
 * 用原生 `EventSource`（不是 fetch + ReadableStream）：
 * 浏览器内建重连与分帧解析，且后端就是标准 SSE 帧格式，
 * 没必要手写协议解析。
 *
 * @returns 取消订阅函数
 */
export function streamPlaylist(
  platform: Platform,
  id: string,
  handlers: StreamHandlers,
): () => void {
  const url = `/api/playlist/${encodeURIComponent(platform)}/${encodeURIComponent(id)}/stream`;
  const source = new EventSource(url);
  let settled = false;

  /** 收尾：保证 onDone / onError 只触发一次，并关闭连接 */
  const finish = (): void => {
    settled = true;
    source.close();
  };

  source.addEventListener('progress', (event: MessageEvent<string>) => {
    if (settled) {
      return;
    }
    try {
      const payload: unknown = JSON.parse(event.data);
      if (isProgressPayload(payload) && handlers.onProgress) {
        handlers.onProgress(payload);
      }
    } catch {
      // 单帧解析失败不致命：进度只是展示，继续等 done
    }
  });

  source.addEventListener('done', (event: MessageEvent<string>) => {
    if (settled) {
      return;
    }
    try {
      const playlist = JSON.parse(event.data) as Playlist;
      finish();
      handlers.onDone(playlist);
    } catch {
      finish();
      handlers.onError(new ApiError('INTERNAL_ERROR', '歌单数据解析失败，请重试', 200));
    }
  });

  source.addEventListener('error', (event: Event) => {
    if (settled) {
      return;
    }
    // 后端的业务错误是带数据的 MessageEvent；网络断开则是普通 Event
    if (event instanceof MessageEvent && typeof event.data === 'string' && event.data.length > 0) {
      try {
        const payload: unknown = JSON.parse(event.data);
        if (isErrorEventPayload(payload)) {
          finish();
          handlers.onError(new ApiError(toErrorCode(payload.code), payload.message, 0));
          return;
        }
      } catch {
        // 落到下面的兜底
      }
      finish();
      handlers.onError(new ApiError('INTERNAL_ERROR', '抓取过程中发生未知错误', 0));
      return;
    }

    // EventSource 在连接被服务端正常关闭后也会触发 error，
    // 但此时 done 已经先到（settled=true），不会走到这里。
    finish();
    handlers.onError(new ApiError('NETWORK_ERROR', '抓取连接中断，请重试', 0));
  });

  return () => {
    if (!settled) {
      settled = true;
      source.close();
    }
  };
}
