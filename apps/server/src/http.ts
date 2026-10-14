import { upstreamError, upstreamRateLimited } from './errors.js';

/**
 * 统一 HTTP 封装（implement.md B4）。
 *
 * 平台上都是「非官方半公开接口」，因此这里集中处理四件脏活：
 *  1. 超时（默认 30s，大歌单单响应可达 3.3MB）
 *  2. UA / Referer 注入（两个平台都强校验，尤其网易云必须移动端 UA）
 *  3. JSON 解析失败时给出可读错误
 *  4. **空响应体检测** —— 网易云 URL 少写尾部斜杠时会返回 content-length: 0，
 *     若不检测会得到 `undefined` 并在下游炸出难以定位的 TypeError。
 *
 * 另外统一把 429 映射为 `UPSTREAM_RATE_LIMITED`，让前端能显示「平台限流」。
 */

/** 桌面 Chrome UA（QQ音乐需要） */
export const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * iPhone Safari UA。
 * ⚠️ 网易云 `api/v6/playlist/detail/` 用桌面 UA 会返回 `{"msg":"","code":20001}`，
 * 必须伪装成移动端。此常量来自 design.md 4.2 的实测结论。
 */
export const IPHONE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/**
 * 网络/HTTP 层错误码集合。
 * `fetch` 抛出的 TypeError（DNS / 连接失败）与 AbortError（超时）都归入此类。
 */
const RETRYABLE_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/** 默认请求超时（毫秒） */
export const DEFAULT_TIMEOUT_MS = 30_000;

export interface HttpRequestOptions {
  /** 请求头，会与默认 UA 合并 */
  headers?: Record<string, string>;
  /** 超时毫秒数，默认 30s */
  timeoutMs?: number;
  /** 上游平台名，仅用于错误信息措辞与日志 */
  platformName: string;
  /** 允许返回非 2xx 状态（少数平台用 4xx 携带业务 JSON），调用方自行判断 */
  allowNonOk?: boolean;
}

/**
 * 发起一次 GET 请求并解析 JSON。
 *
 * @throws AppError('UPSTREAM_ERROR') 网络失败 / 超时 / 空体 / JSON 解析失败 / 非 2xx
 * @throws AppError('UPSTREAM_RATE_LIMITED') 上游返回 429
 */
export async function getJson<T>(url: string, options: HttpRequestOptions): Promise<T> {
  const { headers, timeoutMs = DEFAULT_TIMEOUT_MS, platformName, allowNonOk = false } = options;

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...headers,
      },
      signal: controller.signal,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const isTimeout = error instanceof Error && error.name === 'AbortError';
    throw upstreamError(
      isTimeout
        ? `${platformName}响应超时，请稍后重试`
        : `无法连接${platformName}，请检查网络后重试`,
      `GET ${url} failed: ${reason}`,
    );
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 429) {
    throw upstreamRateLimited(`GET ${url} → 429`);
  }

  if (!response.ok && !allowNonOk) {
    // 5xx 视为上游故障，4xx 多为接口用法变更（例如少了尾部斜杠 / 参数错误）
    const hint =
      response.status === 403 || response.status === 401
        ? `${platformName}拒绝了本次请求，可能触发了风控，请稍后重试`
        : `${platformName}接口返回异常（HTTP ${response.status}），请稍后重试`;
    throw upstreamError(hint, `GET ${url} → HTTP ${response.status}`);
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw upstreamError(`${platformName}响应读取失败，请稍后重试`, `GET ${url} read failed: ${reason}`);
  }

  // 空体检测：网易云少写尾部斜杠时就是这种症状，必须在解析前拦住
  if (text.trim().length === 0) {
    throw upstreamError(
      `${platformName}返回了空响应，接口可能已变更，请稍后重试`,
      `GET ${url} → empty body (status=${response.status})`,
    );
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw upstreamError(
      `${platformName}返回了无法解析的数据，接口可能已变更，请稍后重试`,
      `GET ${url} → JSON.parse failed, head=${JSON.stringify(text.slice(0, 200))}`,
    );
  }
}

export interface RedirectProbeResult {
  /** 302 目标地址（`Location` 头），无则为 null */
  location: string | null;
  /** 上游返回的 HTTP 状态码 */
  status: number;
}

/**
 * 探测重定向目标而不跟随跳转（QQ 短链解析需要，design.md 4.1）。
 *
 * 用 `redirect: 'manual'` 读取 `Location`；若平台直接 200 返回 HTML
 * 则 location 为 null，由调用方决定是否兜底跟随。
 */
export async function probeRedirect(
  url: string,
  options: Omit<HttpRequestOptions, 'platformName' | 'allowNonOk'> & { platformName: string },
): Promise<RedirectProbeResult> {
  const { headers, timeoutMs = DEFAULT_TIMEOUT_MS, platformName } = options;

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'text/html,application/xhtml+xml,*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        ...headers,
      },
      signal: controller.signal,
    });
    return { location: response.headers.get('location'), status: response.status };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const isTimeout = error instanceof Error && error.name === 'AbortError';
    throw upstreamError(
      isTimeout ? `${platformName}响应超时，请稍后重试` : `无法连接${platformName}，请检查网络后重试`,
      `GET(manual) ${url} failed: ${reason}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** 判断 HTTP 状态码是否值得重试（网易云分批补齐时的退避策略使用） */
export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_HTTP_STATUS.has(status);
}

/** 从 URL 提取 host，解析失败返回空串（`canHandle` 路由用） */
export function extractHost(input: string): string {
  try {
    return new URL(input).hostname.toLowerCase();
  } catch {
    return '';
  }
}
