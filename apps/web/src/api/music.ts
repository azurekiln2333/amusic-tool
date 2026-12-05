import type {
  MusicDownloadKind, MusicDownloadPreference, MusicDownloadTarget, MusicDownloadTransferStatus,
  MusicResolveResult, MusicSourceListResponse,
} from '@music-tool/shared';
import { ApiError, PendingDownloadCleanupError, isErrorResponseBody, toErrorCode } from './error-codes';

const DOWNLOAD_PATH_PATTERN = /^\/api\/music\/download\/[A-Za-z0-9_-]{32,128}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
type RequestStage = '目录加载' | '歌曲解析' | '下载状态查询' | '下载清理';
export function isSafeDownloadPath(path: unknown): path is string { return typeof path === 'string' && DOWNLOAD_PATH_PATTERN.test(path); }
function tokenPath(token: string): string {
  if (!TOKEN_PATTERN.test(token)) throw new ApiError('BAD_REQUEST', '下载令牌不合法', 0);
  return `/api/music/download/${token}`;
}
export async function fetchMusicSources(): Promise<MusicSourceListResponse> {
  const payload = await requestJson<MusicSourceListResponse>('/api/music/sources', undefined, 90_000, '目录加载');
  if (!payload || !Array.isArray(payload.sources)) throw new ApiError('INTERNAL_ERROR', '音源目录返回了无法解析的数据', 0);
  return payload;
}
export async function resolveMusicDownload(target: MusicDownloadTarget, preference: MusicDownloadPreference, signal?: AbortSignal, kind: MusicDownloadKind = 'audio'): Promise<MusicResolveResult> {
  const result = await requestJson<MusicResolveResult>('/api/music/resolve', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(kind === 'audio' ? { target, preference } : { target, preference, kind }), signal,
  }, 90_000, '歌曲解析');
  if (!result || !isSafeDownloadPath(result.downloadPath) || result.downloadPath !== tokenPath(result.token)) throw new ApiError('INVALID_AUDIO', '服务器返回了不合法的下载地址，已阻止下载', 0);
  if ((result.kind ?? 'audio') !== kind) {
    try { await cancelMusicDownload(result.token); } catch { throw new PendingDownloadCleanupError(result.token); }
    throw new ApiError('INTERNAL_ERROR', '服务器返回的资源类别与请求不一致，已阻止下载', 0);
  }
  return result;
}
function validBytes(value: unknown): boolean { return value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0); }
export async function fetchMusicDownloadStatus(token: string, signal?: AbortSignal): Promise<MusicDownloadTransferStatus> {
  const result = await requestJson<MusicDownloadTransferStatus>(`${tokenPath(token)}/status`, { signal, cache: 'no-store' }, 15_000, '下载状态查询');
  if (!result || !['pending', 'streaming', 'finished', 'failed'].includes(result.state) || !validBytes(result.transferredBytes) || !validBytes(result.totalBytes)) throw new ApiError('INTERNAL_ERROR', '服务器返回了无法识别的传输状态或字节计数', 0);
  return result;
}
export async function cancelMusicDownload(token: string): Promise<void> {
  await withRequest(tokenPath(token), { method: 'DELETE' }, async (response) => {
    if (response.status === 410) return;
    if (!response.ok) throw await parseErrorResponse(response);
  }, 15_000, '下载清理');
}
export function startNativeDownload(downloadPath: string): void {
  if (!isSafeDownloadPath(downloadPath)) throw new ApiError('INVALID_AUDIO', '下载地址不合法，已阻止下载', 0);
  const anchor = document.createElement('a'); anchor.href = downloadPath; anchor.download = ''; anchor.rel = 'noopener'; anchor.style.display = 'none';
  document.body.appendChild(anchor); try { anchor.click(); } finally { anchor.remove(); }
}
async function parseErrorResponse(response: Response, strictObservation = false): Promise<ApiError> {
  // Preserve safety statuses even when a gateway's body isn't the JSON envelope.
  if (response.status === 429) return new ApiError('UPSTREAM_RATE_LIMITED', '请求过于频繁，请稍后继续队列，并重新解析当前项目', 429);
  if (strictObservation && response.status === 410) return new ApiError('DOWNLOAD_EXPIRED', '下载状态已过期或不存在，请重新解析', 410);
  let payload: unknown;
  try { payload = await response.json(); }
  catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    if (strictObservation) return new ApiError('INTERNAL_ERROR', '下载状态查询返回了非 JSON 协议响应，已停止此项等待检查', 0);
    payload = null;
  }
  if (isErrorResponseBody(payload)) {
    const raw = payload.error?.code, message = payload.error?.message;
    const code = toErrorCode(raw);
    if (typeof raw === 'string' && typeof message === 'string' && message.length > 0 && (!strictObservation || code !== 'INTERNAL_ERROR' || raw === 'INTERNAL_ERROR')) return new ApiError(code, message, response.status);
  }
  if (strictObservation) return new ApiError('INTERNAL_ERROR', '下载状态查询错误体不符合协议，已停止此项等待检查', 0);
  if (response.status === 410) return new ApiError('DOWNLOAD_EXPIRED', '下载状态已过期或不存在，请重新解析', 410);
  if (response.status === 503) return new ApiError('MUSIC_UNAVAILABLE', '音源暂时不可用，请稍后重试', 503);
  if (response.status === 404) return new ApiError('NOT_FOUND', '请求的歌曲资源不存在或暂不可用', 404);
  return new ApiError(response.status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST', `请求失败（HTTP ${response.status}）`, response.status);
}
async function withRequest<T>(path: string, init: RequestInit | undefined, consume: (response: Response) => Promise<T>, timeoutMs: number, stage: RequestStage): Promise<T> {
  const controller = new AbortController(), abort = (): void => controller.abort();
  init?.signal?.addEventListener('abort', abort, { once: true }); if (init?.signal?.aborted) controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  try { return await consume(await fetch(path, { ...init, signal: controller.signal })); }
  catch (error) {
    if (init?.signal?.aborted || error instanceof ApiError) throw error;
    throw new ApiError('NETWORK_ERROR', controller.signal.aborted ? `${stage}请求超时（包含等待连接与响应），请稍后重试` : `${stage}暂时无法连接服务，请稍后重试`, 0);
  } finally { clearTimeout(timer); init?.signal?.removeEventListener('abort', abort); }
}
async function requestJson<T>(path: string, init: RequestInit | undefined, timeoutMs: number, stage: RequestStage): Promise<T> {
  return withRequest(path, init, async (response) => {
    if (!response.ok) throw await parseErrorResponse(response, stage === '下载状态查询');
    try { return await response.json() as T; }
    catch (error) {
      if (init?.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
      // Protocol errors have status0 to prevent a misleading 502/503 response
      // status being reused as transient observation evidence.
      throw new ApiError('INTERNAL_ERROR', `${stage}返回了无法解析的数据`, stage === '下载状态查询' ? 0 : response.status);
    }
  }, timeoutMs, stage);
}
