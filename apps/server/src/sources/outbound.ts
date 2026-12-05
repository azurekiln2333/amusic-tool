import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup as dnsLookup } from 'node:dns';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import type { IncomingHttpHeaders, IncomingMessage, ClientRequest } from 'node:http';
import type { Readable } from 'node:stream';

import { upstreamError } from '../errors.js';

/**
 * 有界出站 HTTP 客户端（design.md「自动选源与音质」+「API 与附件流」）。
 *
 * 与 `http.ts` 的 `getJson` 不同，这里解决的是**安全**和**流式**：
 *  1. 只允许 http/https，拒绝 URL 内凭据；
 *  2. 解析目标地址并校验是否为公网地址，拒绝回环/私网/链路本地/ULA/元数据；
 *  3. **把校验过的 IP 钉进连接**（自定义 lookup），保持 Host/SNI 为原主机名，
 *     从而避免“校验后再解析”的 DNS rebinding 绕过；
 *  4. 手动跟随重定向，每一跳都重新校验；
 *  5. 返回可读流并按调用方要求做大小/空闲限制，支持 AbortSignal 取消。
 *
 * `http.ts` 的 `getJson` 仍用于平台歌单抓取（固定主机、JSON），不在此重复。
 */

/** 地址策略：产品路径用 public；测试本地 fixture 才允许 any */
export type AddressPolicy = 'public' | 'any';

export interface OutboundRequestOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  /** 请求体；字符串或二进制。二进制会自动补 content-length */
  body?: string | Uint8Array;
  /** 建立连接 + 收到响应头的超时（毫秒） */
  timeoutMs?: number;
  /** 最大重定向次数 */
  maxRedirects?: number;
  /** 取消信号；客户端断开时由上层触发 */
  signal?: AbortSignal;
  /** 地址策略，默认 public */
  addressPolicy?: AddressPolicy;
  /** 注入 DNS 解析（测试用）；默认 node:dns */
  resolver?: DnsResolver;
}

/** 解析主机名到地址列表 */
export type DnsResolver = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

export interface OutboundResponse {
  statusCode: number;
  headers: IncomingHttpHeaders;
  /** 响应体流（未做整段缓冲） */
  stream: Readable;
  /** 最终 URL（跟随重定向后） */
  finalUrl: string;
  /** 主动中止上游 */
  abort: () => void;
}

/** 出站错误：对外统一为 UPSTREAM_ERROR，detail 供日志排查 */
function guardError(message: string, detail: string): Error {
  return upstreamError(message, detail);
}

// ---------------------------------------------------------------------------
// 地址校验
// ---------------------------------------------------------------------------

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  const [a, b, c, d] = parts as [number, number, number, number];
  return ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
}

/** 判断 IPv4 是否属于公网可路由地址 */
export function isPublicIpv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const value = ipv4ToInt(ip);
  if (value === null) {
    return false;
  }
  const inRange = (base: string, bits: number): boolean => {
    const baseInt = ipv4ToInt(base);
    if (baseInt === null) {
      return false;
    }
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) >>> 0 === (baseInt & mask) >>> 0;
  };

  // 逐个拒绝非公网段（含 RFC 1918、CGNAT、回环、链路本地、保留与组播）
  if (inRange('0.0.0.0', 8)) return false;
  if (inRange('10.0.0.0', 8)) return false;
  if (inRange('100.64.0.0', 10)) return false; // CGNAT
  if (inRange('127.0.0.0', 8)) return false;
  if (inRange('169.254.0.0', 16)) return false; // link-local / 云元数据
  if (inRange('172.16.0.0', 12)) return false;
  if (inRange('192.0.0.0', 24)) return false;
  if (inRange('192.0.2.0', 24)) return false;
  if (inRange('192.88.99.0', 24)) return false;
  if (inRange('192.168.0.0', 16)) return false;
  if (inRange('198.18.0.0', 15)) return false;
  if (inRange('198.51.100.0', 24)) return false;
  if (inRange('203.0.113.0', 24)) return false;
  if (inRange('224.0.0.0', 4)) return false; // multicast
  if (inRange('240.0.0.0', 4)) return false; // reserved
  return true;
}

/** 判断 IPv6 是否属于公网可路由地址（含 IPv4 映射的处理） */
export function isPublicIpv6(ip: string): boolean {
  if (isIP(ip) !== 6 || ip.includes('%')) return false;
  let normalized = ip.toLowerCase();
  const lastColon = normalized.lastIndexOf(':');
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes('.')) {
    const value = ipv4ToInt(tail);
    if (value === null) return false;
    normalized = `${normalized.slice(0, lastColon + 1)}${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const sides = normalized.split('::');
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides[1] ? sides[1].split(':') : [];
  const words = (sides.length === 2 ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right] : left)
    .map((word) => Number.parseInt(word, 16));
  if (words.length !== 8) return false;
  if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
    const upper = words[6] ?? 0;
    const lower = words[7] ?? 0;
    return isPublicIpv4(`${upper >>> 8}.${upper & 255}.${lower >>> 8}.${lower & 255}`);
  }
  const first = words[0] ?? 0;
  const second = words[1] ?? 0;
  // Only global unicast; exclude transition, special-purpose and documentation space.
  if ((first & 0xe000) !== 0x2000) return false;
  if (first === 0x2001 && (second < 0x0200 || second === 0x0db8)) return false;
  if (first === 0x2002 || (first === 0x3fff && second < 0x1000)) return false;
  return true;
}

/** 判断地址字符串是否公网 */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    return isPublicIpv4(ip);
  }
  if (family === 6) {
    return isPublicIpv6(ip);
  }
  return false;
}

// ---------------------------------------------------------------------------
// URL / 主机校验
// ---------------------------------------------------------------------------

/** 校验 URL 基本形状；不满足抛 UPSTREAM_ERROR */
export function assertRequestUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw guardError('音源返回了无法识别的下载地址', `invalid url: ${sanitize(rawUrl)}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw guardError('音源返回了不受支持的下载协议', `protocol=${parsed.protocol}`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw guardError('音源返回的地址包含凭据，已拒绝', `host=${parsed.hostname}`);
  }
  if (parsed.hostname === '') {
    throw guardError('音源返回的地址缺少主机名', 'empty hostname');
  }
  return parsed;
}

/** 去除签名参数后用于日志（不输出完整签名 URL） */
export function sanitize(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    url.search = '';
    url.username = '';
    url.password = '';
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return rawUrl.slice(0, 80);
  }
}

/** 默认 DNS 解析：返回全部地址 */
export const defaultDnsResolver: DnsResolver = (hostname) =>
  new Promise((resolvePromise, rejectPromise) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        rejectPromise(err);
        return;
      }
      resolvePromise(addresses.map((a) => ({ address: a.address, family: a.family })));
    });
  });

/** 与 AbortSignal 竞速：取消时立即拒绝，避免 DNS 阶段无超时 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined, detail: string): Promise<T> {
  if (signal === undefined) {
    return promise;
  }
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = (): void => {
      rejectPromise(guardError('出站请求已取消', detail));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolvePromise(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        rejectPromise(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * 解析并校验目标主机，返回可钉入连接的地址。
 *
 * 若 hostname 本身是 IP 字面量则直接校验，不查 DNS。
 * `signal` 同时覆盖 DNS 阶段（避免解析阻塞时无法取消）。
 */
export async function resolvePinnedAddress(
  hostname: string,
  policy: AddressPolicy,
  resolver: DnsResolver = defaultDnsResolver,
  signal?: AbortSignal,
): Promise<{ address: string; family: number }> {
  hostname = hostname.replace(/^\[|\]$/g, '');
  const literalFamily = isIP(hostname);
  if (literalFamily !== 0) {
    if (policy === 'public' && !isPublicAddress(hostname)) {
      throw guardError('音源指向了非公网地址，已拒绝', `host=${hostname}`);
    }
    return { address: hostname, family: literalFamily };
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await raceAbort(resolver(hostname), signal, `dns ${hostname}`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw guardError('无法解析音源下载地址', `dns ${hostname}: ${reason}`);
  }
  if (addresses.length === 0) {
    throw guardError('无法解析音源下载地址', `dns ${hostname}: no address`);
  }
  if (policy === 'any') {
    const first = addresses[0];
    if (first === undefined) {
      throw guardError('无法解析音源下载地址', `dns ${hostname}: empty`);
    }
    return first;
  }
  const allowed = addresses.find((a) => isPublicAddress(a.address));
  if (allowed === undefined) {
    throw guardError('音源指向了非公网地址，已拒绝', `host=${hostname}, n=${String(addresses.length)}`);
  }
  return allowed;
}

// ---------------------------------------------------------------------------
// 请求
// ---------------------------------------------------------------------------

/** 这些请求头由库管理，禁止脚本覆盖，避免 Host 被改写或注入 hop-by-hop 头 */
const FORBIDDEN_HEADERS = new Set(['host', 'connection', 'content-length', 'transfer-encoding']);

function buildHeaders(input: Record<string, string> | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (input === undefined) {
    return headers;
  }
  for (const [key, value] of Object.entries(input)) {
    if (!FORBIDDEN_HEADERS.has(key.toLowerCase())) {
      headers[key] = value;
    }
  }
  return headers;
}

function toBuffer(body: string | Uint8Array | undefined): Buffer | null {
  if (body === undefined) {
    return null;
  }
  return typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
}

interface HopResult {
  response: IncomingMessage;
  request: ClientRequest;
  finalUrl: string;
}

/**
 * 发起一跳请求（不跟随重定向），地址已校验并钉入。
 */
async function requestOnce(
  url: URL,
  options: OutboundRequestOptions,
  pinned: { address: string; family: number },
): Promise<HopResult> {
  const isHttps = url.protocol === 'https:';
  const headers = buildHeaders(options.headers);
  // Host 显式设置为原主机名（含非默认端口），保证上游按预期路由
  headers.Host = url.host;
  const payload = toBuffer(options.body);
  if (payload !== null) {
    headers['Content-Length'] = String(payload.byteLength);
  }

  const requestFn = isHttps ? httpsRequest : httpRequest;
  const hostname = url.hostname.replace(/^\[|\]$/g, '');

  return new Promise<HopResult>((resolvePromise, rejectPromise) => {
    const req = requestFn(
      {
        protocol: url.protocol,
        hostname,
        port: url.port === '' ? undefined : url.port,
        path: `${url.pathname}${url.search}`,
        method: options.method ?? 'GET',
        headers,
        // SNI 使用原主机名（仅 https 有意义）
        servername: isHttps && isIP(hostname) === 0 ? hostname : undefined,
        signal: options.signal,
        // 关键：把已校验的 IP 钉进连接，Host/SNI 仍为原主机名。
        // Node 24 的 autoSelectFamily 会以 { all: true } 调用 lookup，
        // 此时回调必须返回地址**数组**，否则会得到 “Invalid IP address: undefined”。
        lookup: ((_hostname: string, opts: LookupOptions, callback: (...args: unknown[]) => void): void => {
          if (opts.all === true) {
            callback(null, [{ address: pinned.address, family: pinned.family }]);
          } else {
            callback(null, pinned.address, pinned.family);
          }
        }) as unknown as LookupFunction,
        timeout: options.timeoutMs,
      },
      (res) => {
        resolvePromise({ response: res, request: req, finalUrl: url.toString() });
      },
    );

    if (options.timeoutMs !== undefined) {
      req.setTimeout(options.timeoutMs, () => {
        req.destroy(new Error(`outbound timeout after ${String(options.timeoutMs)}ms`));
      });
    }

    req.on('error', (error) => {
      rejectPromise(guardError('连接音源下载地址失败', `${sanitize(url.toString())}: ${error.message}`));
    });

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/** 跨源重定向时需剔除的敏感头，避免凭据泄漏到第三方主机 */
const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization']);

function stripSensitive(headers: Record<string, string> | undefined): Record<string, string> | undefined {
  if (headers === undefined) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!SENSITIVE_HEADERS.has(key.toLowerCase())) {
      out[key] = value;
    }
  }
  return out;
}

function sameOrigin(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.host === b.host;
}

/**
 * 发起有界出站请求并按需跟随重定向，返回响应流。
 *
 * - 每一跳都重新做 URL 与地址校验，并把校验过的 IP 钉进连接；
 * - 重定向响应体**直接销毁**（不是 resume），避免无限大重定向体；
 * - 跨源重定向剔除 authorization/cookie；
 * - 总超时同时覆盖 DNS 与建连（AbortController 驱动）。
 * 调用方负责消费/销毁 `stream`。
 */
export async function outboundStream(options: OutboundRequestOptions): Promise<OutboundResponse> {
  const policy = options.addressPolicy ?? 'public';
  const maxRedirects = Math.max(0, Math.min(options.maxRedirects ?? 5, 5));
  const timeoutMs = options.timeoutMs ?? 20_000;

  // 统一取消信号：外层 signal + 总超时都触发它（DNS 阶段也受控）
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  const onOuterAbort = (): void => {
    controller.abort();
  };
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener('abort', onOuterAbort, { once: true });
  let handedOff = false;

  try {
    let current = assertRequestUrl(options.url);
    let headers = options.headers;
    // 303 / 302 / 301 会把非 GET/HEAD 改为 GET，这里遵循常见浏览器语义
    let method = options.method ?? 'GET';
    let body = options.body;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (controller.signal.aborted) {
        throw guardError('下载已取消', 'aborted before request');
      }
      const pinned = await resolvePinnedAddress(current.hostname, policy, options.resolver, controller.signal);
      const result = await requestOnce(
        current,
        { ...options, method, body, headers, signal: controller.signal },
        pinned,
      );
      const { response, request } = result;

      const status = response.statusCode ?? 0;
      if (REDIRECT_STATUS.has(status) && typeof response.headers.location === 'string') {
        // 先丢弃重定向体（destroy 而非 resume，避免无限体）
        response.destroy();
        if (hop >= maxRedirects) {
          throw guardError('音源下载地址重定向次数过多', `from=${sanitize(current.toString())}`);
        }
        let next: URL;
        try {
          next = new URL(response.headers.location, current);
        } catch {
          throw guardError('音源返回了无效的重定向地址', `from=${sanitize(current.toString())}`);
        }
        const validated = assertRequestUrl(next.toString());
        if (!sameOrigin(current, validated)) {
          headers = stripSensitive(headers);
        }
        current = validated;
        if (status === 303 || ((status === 301 || status === 302) && method !== 'GET' && method !== 'HEAD')) {
          method = 'GET';
          body = undefined;
        }
        continue;
      }

      const cleanup = (): void => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onOuterAbort);
      };
      handedOff = true;
      clearTimeout(timer);
      response.once('close', cleanup);
      response.once('end', cleanup);
      return {
        statusCode: status,
        headers: response.headers,
        stream: response as Readable,
        finalUrl: current.toString(),
        abort: () => {
          cleanup();
          controller.abort();
          response.destroy();
          request.destroy();
        },
      };
    }

    throw guardError('音源下载地址重定向次数过多', `from=${sanitize(options.url)}`);
  } finally {
    if (!handedOff) {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onOuterAbort);
      controller.abort();
    }
  }
}

/**
 * 有界缓冲读取（用于解析阶段的格式探测）。
 *
 * 读取至多 `maxBytes`；达到上限时**显式结算**，不等 `end`
 * （被 destroy 的流通常只发 `close` 不发 `end`，否则探测会永久挂起）。
 * 同时处理 `close`（含 aborted）与取消信号。
 */
export async function readBounded(
  stream: Readable,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  let settled = false;
  return new Promise<Buffer>((resolvePromise, rejectPromise) => {
    const cleanup = (): void => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('close', onClose);
      stream.off('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error !== undefined) rejectPromise(error);
      else resolvePromise(Buffer.concat(chunks));
    };
    const onData = (chunk: Buffer): void => {
      if (settled) return;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        finish();
        stream.destroy();
        return;
      }
      const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= maxBytes) {
        stream.pause();
        finish();
        stream.destroy();
      }
    };
    const onEnd = (): void => {
      finish();
    };
    const onClose = (): void => {
      finish(stream.readableEnded ? undefined : guardError('音源响应被中断', 'upstream stream closed early'));
    };
    const onError = (error: Error): void => {
      finish(error);
    };
    const onAbort = (): void => {
      stream.destroy();
      finish(guardError('下载已取消', 'aborted while reading'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) { onAbort(); return; }
    if (maxBytes <= 0) {
      finish();
      stream.destroy();
      return;
    }
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('close', onClose);
    stream.on('error', onError);
  });
}

/**
 * 有界缓冲请求（解析阶段使用）。返回状态、头与至多 maxBytes 的体。
 */
export async function outboundBuffered(
  options: OutboundRequestOptions & { maxBytes?: number },
): Promise<{ statusCode: number; headers: IncomingHttpHeaders; body: Buffer; finalUrl: string }> {
  const response = await outboundStream(options);
  try {
    const body = await readBounded(response.stream, options.maxBytes ?? 64 * 1024, options.signal);
    return {
      statusCode: response.statusCode,
      headers: response.headers,
      body,
      finalUrl: response.finalUrl,
    };
  } finally {
    response.abort();
  }
}

/** 兼容导出：dns LookupAddress 类型在部分 TS 版本下需要显式引用，避免未使用告警 */
export type { LookupAddress };
