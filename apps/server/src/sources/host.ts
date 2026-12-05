import { MAX_MUSIC_PARSE_CONCURRENCY } from '@music-tool/shared';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { upstreamError } from '../errors.js';
import type { MusicLimits } from './limits.js';
import { outboundBuffered } from './outbound.js';

/** Guest code runs in a child-owned QuickJS runtime; HTTP stays in the parent. */
export interface GuestHttpRequest {
  requestId: string;
  url: string;
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    timeout?: number | string;
    follow_max?: number | string;
    maxRedirect?: number | string;
  };
}
export interface GuestInitResult {
  ok: boolean;
  sources?: unknown;
  error?: string;
  elapsedMs?: number;
}
export interface GuestResolveResult {
  ok: boolean;
  result?: unknown;
  error?: string;
}
export interface GuestLike {
  init(): Promise<GuestInitResult>;
  resolve(payload: unknown, timeoutMs?: number): Promise<GuestResolveResult>;
  close(): void;
}
export interface GuestProcessOptions {
  sourceId: string;
  script: string;
  limits: MusicLimits;
  env?: Record<string, string>;
  signal?: AbortSignal;
  log?: (message: string) => void;
  transport?: (request: GuestHttpRequest, limits: MusicLimits, signal?: AbortSignal) => Promise<{
    statusCode: number; headers: Record<string, string | string[]>; body: string; bodyBase64?: string;
  }>;
}
export type GuestFactory = (options: GuestProcessOptions) => Promise<GuestLike>;

interface HttpWaiter {
  grant: () => void;
  cancel: () => void;
}

/** Bounded FIFO. A granted permit is transferred directly, never briefly made free. */
export class GuestHttpSemaphore {
  private active = 0;
  private readonly waiters: HttpWaiter[] = [];

  constructor(private readonly max: number, private readonly maxQueued: number) {
    if (!Number.isInteger(max) || max < 1 || !Number.isInteger(maxQueued) || maxQueued < 0) {
      throw new Error('Invalid guest HTTP semaphore limits');
    }
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(new Error('Guest HTTP cancelled'));
    if (this.active < this.max) {
      this.active += 1;
      return Promise.resolve(this.permit());
    }
    if (this.waiters.length >= this.maxQueued) {
      return Promise.reject(new Error('Guest HTTP queue capacity exceeded'));
    }
    return new Promise((resolve, reject) => {
      const removeListener = (): void => signal?.removeEventListener('abort', waiter.cancel);
      const waiter: HttpWaiter = {
        grant: () => {
          removeListener();
          resolve(this.permit());
        },
        cancel: () => {
          const index = this.waiters.indexOf(waiter);
          if (index < 0) return;
          this.waiters.splice(index, 1);
          removeListener();
          reject(new Error('Guest HTTP cancelled'));
        },
      };
      this.waiters.push(waiter);
      signal?.addEventListener('abort', waiter.cancel, { once: true });
    });
  }

  private permit(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) next.grant();
      else this.active -= 1;
    };
  }
}

/** Process-wide limits: eight active and at most 64 queued bridge requests. */
const guestHttpSemaphore = new GuestHttpSemaphore(MAX_MUSIC_PARSE_CONCURRENCY, 64);

function normalizeBody(body: unknown, headers: Record<string, string>): string | Uint8Array | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string' || body instanceof Uint8Array) return body;
  if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json';
  }
  return JSON.stringify(body);
}

/** Script values can reduce host limits, never enlarge them. Zero redirects is valid. */
function boundedNumber(value: unknown, maximum: number, minimum: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= minimum ? Math.min(Math.floor(parsed), maximum) : maximum;
}

export async function defaultGuestTransport(
  request: GuestHttpRequest,
  limits: MusicLimits,
  signal?: AbortSignal,
): Promise<{ statusCode: number; headers: Record<string, string | string[]>; body: string; bodyBase64?: string }> {
  const headers = { ...(request.options.headers ?? {}) };
  const body = normalizeBody(request.options.body, headers);
  const timeoutMs = boundedNumber(request.options.timeout, limits.guestHttpTimeoutMs, 1);
  const maxRedirects = boundedNumber(request.options.follow_max ?? request.options.maxRedirect, limits.guestHttpMaxRedirects, 0);
  // Queue wait counts against the same timeout; cancellation removes a queued waiter.
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  let release: (() => void) | undefined;
  try {
    release = await guestHttpSemaphore.acquire(controller.signal);
    // Cancellation may occur between grant and this continuation.
    if (controller.signal.aborted) throw new Error('Guest HTTP cancelled');
    const response = await outboundBuffered({
      url: request.url,
      method: request.options.method,
      headers,
      body,
      timeoutMs,
      maxRedirects,
      addressPolicy: 'public',
      maxBytes: limits.bridgeResponseMaxBytes,
      signal: controller.signal,
    });
    const flat: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(response.headers)) {
      if (value !== undefined) flat[key] = value;
    }
    return {
      statusCode: response.statusCode, headers: flat,
      body: response.body.toString('utf8'), bodyBase64: response.body.toString('base64'),
    };
  } finally {
    release?.();
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export class GuestProcess implements GuestLike {
  private readonly child: ChildProcess;
  private readonly sourceId: string;
  private readonly script: string;
  private readonly limits: MusicLimits;
  private readonly env: Record<string, string>;
  private readonly transport: NonNullable<GuestProcessOptions['transport']>;
  private readonly log: (message: string) => void;
  private initSettled: ((r: GuestInitResult) => void) | null = null;
  private initPromise: Promise<GuestInitResult> | null = null;
  private resolveWaiter: { requestId: string; settle: (r: GuestResolveResult) => void } | null = null;
  private readySettled: ((ok: boolean) => void) | null = null;
  private readonly activeControllers = new Set<AbortController>();
  private closed = false;
  private resolveQueue: Promise<unknown> = Promise.resolve();

  private constructor(child: ChildProcess, options: GuestProcessOptions) {
    this.child = child;
    this.sourceId = options.sourceId;
    this.script = options.script;
    this.limits = options.limits;
    this.env = options.env ?? {};
    this.transport = options.transport ?? defaultGuestTransport;
    this.log = options.log ?? (() => {});
    this.wire();
  }

  static async start(options: GuestProcessOptions): Promise<GuestProcess> {
    const child = fork(fileURLToPath(new URL('./guest-host.mjs', import.meta.url)), [], {
      execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'advanced',
    });
    const guest = new GuestProcess(child, options);
    child.stdout?.on('data', () => {});
    child.stderr?.on('data', () => options.log?.(`[${options.sourceId}] guest stderr diagnostic`));
    const cancel=():void=>guest.close();
    options.signal?.addEventListener('abort',cancel,{once:true});
    if(options.signal?.aborted)cancel();
    let ready:boolean;
    try {ready=await guest.waitReady(options.limits.guestStartTimeoutMs);}
    finally {options.signal?.removeEventListener('abort',cancel);}
    if (!ready) {
      guest.kill();
      throw upstreamError('音源运行环境启动失败', `guest ${options.sourceId} not ready`);
    }
    return guest;
  }

  private waitReady(timeoutMs: number): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.readySettled = null;
        resolve(false);
      }, timeoutMs);
      this.readySettled = (ok) => {
        clearTimeout(timer);
        this.readySettled = null;
        resolve(ok);
      };
    });
  }

  /** Idempotent across kill, exit, error, close and explicit shutdown. */
  private cleanup(message: string): void {
    this.closed = true;
    for (const controller of this.activeControllers) controller.abort();
    this.activeControllers.clear();
    const init = this.initSettled;
    this.initSettled = null;
    init?.({ ok: false, error: message });
    const waiter = this.resolveWaiter;
    this.resolveWaiter = null;
    waiter?.settle({ ok: false, error: message });
    const ready = this.readySettled;
    this.readySettled = null;
    ready?.(false);
  }

  private wire(): void {
    this.child.on('message', (raw: unknown) => {
      if (this.closed || typeof raw !== 'object' || raw === null) return;
      const message = raw as Record<string, unknown>;
      switch (message['type']) {
        case 'ready': this.readySettled?.(true); break;
        case 'init-result': {
          const settle = this.initSettled;
          this.initSettled = null;
          settle?.({
            ok: message['ok'] === true, sources: message['sources'],
            error: typeof message['error'] === 'string' ? message['error'] : undefined,
            elapsedMs: typeof message['elapsedMs'] === 'number' ? message['elapsedMs'] : undefined,
          });
          break;
        }
        case 'resolve-result': {
          const waiter = this.resolveWaiter;
          if (waiter && waiter.requestId === message['requestId']) {
            const settle = waiter.settle;
            this.resolveWaiter = null;
            settle({ ok: message['ok'] === true, result: message['result'], error: typeof message['error'] === 'string' ? message['error'] : undefined });
          }
          break;
        }
        case 'http-request': void this.handleHttp(message as unknown as GuestHttpRequest); break;
        case 'log': this.log(`[${this.sourceId}] guest diagnostic event`); break;
        case 'fatal': this.kill('音源执行失败'); break;
        default: break;
      }
    });
    this.child.on('exit', (code) => this.cleanup(`音源运行环境已退出（code=${String(code ?? '?')}）`));
    this.child.on('close', () => this.cleanup('音源运行环境已关闭'));
    this.child.on('error', () => {
      this.log(`[${this.sourceId}] child error`);
      this.kill('音源运行环境异常');
    });
    this.child.on('disconnect', () => this.kill('音源通信已断开'));
  }

  private async handleHttp(request: GuestHttpRequest): Promise<void> {
    if (this.closed) return;
    const controller = new AbortController();
    this.activeControllers.add(controller);
    try {
      const response = await this.transport(request, this.limits, controller.signal);
      this.send({ type: 'http-response', requestId: request.requestId, ok: true, ...response });
    } catch (error) {
      this.send({ type: 'http-response', requestId: request.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      this.activeControllers.delete(controller);
    }
  }

  private send(message: Record<string, unknown>): void {
    if (this.closed) return;
    if (!this.child.connected) {
      this.kill('音源通信已断开');
      return;
    }
    try {
      this.child.send(message, (error) => {
        if (error) this.kill('音源通信失败');
      });
    } catch {
      this.kill('音源通信失败');
    }
  }

  init(): Promise<GuestInitResult> {
    if (this.closed) return Promise.resolve({ ok: false, error: '音源会话已关闭' });
    // Multiple callers must not overwrite the pending settlement callback.
    if (this.initPromise) return this.initPromise;
    this.initPromise = new Promise((resolve) => {
      const timer = setTimeout(() => this.kill('初始化超时'), this.limits.initTimeoutMs + 2_000);
      this.initSettled = (result) => {
        clearTimeout(timer);
        this.initSettled = null;
        resolve(result);
      };
      this.send({ type: 'init', sourceId: this.sourceId, script: this.script,
        context: { env: this.env, version: '2.0.0', rawScript: this.script }, limits: this.limits });
    });
    return this.initPromise;
  }

  resolve(payload: unknown, timeoutMs = this.limits.resolveTimeoutMs): Promise<GuestResolveResult> {
    const run = this.resolveQueue.then(() => this.resolveSerial(payload, timeoutMs));
    this.resolveQueue = run.catch(() => undefined);
    return run;
  }

  private resolveSerial(payload: unknown, timeoutMs: number): Promise<GuestResolveResult> {
    if (this.closed) return Promise.resolve({ ok: false, error: '音源会话已关闭' });
    const requestId = `r-${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.kill('解析超时'), timeoutMs + 1_000);
      this.resolveWaiter = { requestId, settle: (result) => { clearTimeout(timer); resolve(result); } };
      this.send({ type: 'resolve', requestId, payload });
    });
  }

  private kill(message = '音源会话已关闭'): void {
    this.cleanup(message);
    try { this.child.kill('SIGKILL'); } catch { /* Already gone. */ }
  }

  close(): void {
    const alreadyClosed = this.closed;
    if (!alreadyClosed) this.send({ type: 'shutdown' });
    // Always clean up, even if exit/error marked the session closed first.
    this.cleanup('音源会话已关闭');
    if (alreadyClosed) {
      try { this.child.kill('SIGKILL'); } catch { /* Already gone. */ }
    } else {
      setTimeout(() => this.kill(), 200).unref();
    }
  }
}

export const realGuestFactory: GuestFactory = (options) => GuestProcess.start(options);

export async function runWithConcurrency<T, R>(
  items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const size = Math.max(1, Math.min(limit, items.length));
  const runners = new Array(size).fill(null).map(async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      const item = items[index];
      if (item !== undefined) results[index] = await worker(item, index);
    }
  });
  await Promise.all(runners);
  return results;
}
