/**
 * 音源 guest 宿主（子进程入口，普通 ESM JavaScript）。
 *
 * 职责：
 *  1. 在 QuickJS/WASM 中运行用户音源脚本（**不**在 Node 主进程 eval）；
 *  2. 提供 LX 兼容门面：EVENT_NAMES / on / send / request / utils / env / version /
 *     currentScriptInfo / rawScript；
 *  3. 计时器与 pending jobs 驱动（QuickJS 无事件循环，必须显式调度）；
 *  4. 通过 IPC 把出站 HTTP 交给父进程（受信任、有守卫），自己不出网；
 *  5. 内存上限 + 执行中断 + 墙钟超时；结束释放全部 handle。
 *
 * 安全边界：QuickJS 是能力边界（无 fs/process/require、无出网）；
 * 本子进程是崩溃/资源边界（可被父进程 SIGKILL）。
 */

import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import { getQuickJS } from 'quickjs-emscripten';

import { GUEST_PRELUDE } from './guest-prelude.mjs';

// ---------------------------------------------------------------------------
// 宿主纯函数（供 guest 的 crypto / 编码使用；同步、不触网、不碰文件系统）
// ---------------------------------------------------------------------------

const B64 = {
  enc: (l1) => Buffer.from(l1, 'latin1').toString('base64'),
  dec: (b64) => Buffer.from(String(b64), 'base64').toString('latin1'),
};
const HEXT = {
  enc: (l1) => Buffer.from(l1, 'latin1').toString('hex'),
  dec: (hex) => Buffer.from(String(hex), 'hex').toString('latin1'),
};
const UTF8 = {
  enc: (str) => Buffer.from(String(str), 'utf8').toString('latin1'),
  dec: (l1) => Buffer.from(l1, 'latin1').toString('utf8'),
};

function aesDo(encrypt, dataL1, mode, keyL1, ivL1) {
  const key = Buffer.from(keyL1, 'latin1');
  const iv = ivL1 === '' ? null : Buffer.from(ivL1, 'latin1');
  const algo = String(mode).toLowerCase();
  const fn = encrypt ? createCipheriv : createDecipheriv;
  const cipher = iv === null ? fn(algo, key, null) : fn(algo, key, iv);
  return Buffer.concat([cipher.update(Buffer.from(dataL1, 'latin1')), cipher.final()]).toString(
    'latin1',
  );
}

// ---------------------------------------------------------------------------
// 会话
// ---------------------------------------------------------------------------

/** 默认预算；父进程可覆盖 */
export const DEFAULT_GUEST_LIMITS = {
  memoryLimitBytes: 64 * 1024 * 1024,
  stackLimitBytes: 1024 * 1024,
  initTimeoutMs: 15_000,
  resolveTimeoutMs: 8_000,
  bridgeResponseMaxBytes: 2 * 1024 * 1024,
};

class GuestSession {
  constructor(QSModule, limits) {
    this.Q = QSModule;
    this.limits = limits;
    this.rt = this.Q.newRuntime();
    this.rt.setMemoryLimit(limits.memoryLimitBytes);
    this.rt.setMaxStackSize(limits.stackLimitBytes);

    /** 当前操作截止时间；中断处理器据此打断 CPU 死循环 */
    this.deadline = Number.POSITIVE_INFINITY;
    this.rt.setInterruptHandler(() => Date.now() > this.deadline, 100);

    this.vm = this.rt.newContext();

    this.timers = new Map();
    this.timerSeq = 1;
    this.pendingHttp = new Map();
    this.requestHandler = null;
    this.initedPayload = null;
    this.initedSeen = false;
    this.pendingRequests = new Map();
    this.requestSeq = 0;
    this.disposed = false;
    this.logBudget = 200;
  }

  /** 在给定截止时间下执行 guest 代码 */
  withDeadline(ms, fn) {
    const prev = this.deadline;
    this.deadline = Date.now() + ms;
    try {
      return fn();
    } finally {
      this.deadline = prev;
    }
  }

  defineGlobals() {
    const vm = this.vm;
    const set = (name, value) => {
      const handle = typeof value === 'function' ? value : value;
      vm.setProp(vm.global, name, handle);
      handle.dispose();
    };
    const fn = (name, impl) => {
      const h = vm.newFunction(name, impl);
      vm.setProp(vm.global, name, h);
      h.dispose();
    };

    // 同步纯函数桥
    fn('__b64enc', (a) => vm.newString(B64.enc(vm.getString(a))));
    fn('__b64dec', (a) => vm.newString(B64.dec(vm.getString(a))));
    fn('__hexenc', (a) => vm.newString(HEXT.enc(vm.getString(a))));
    fn('__hexdec', (a) => vm.newString(HEXT.dec(vm.getString(a))));
    fn('__utf8enc', (a) => vm.newString(UTF8.enc(vm.getString(a))));
    fn('__utf8dec', (a) => vm.newString(UTF8.dec(vm.getString(a))));
    fn('__md5', (a) => vm.newString(createHash('md5').update(Buffer.from(vm.getString(a), 'latin1')).digest('hex')));
    fn('__sha256', (a) => vm.newString(createHash('sha256').update(Buffer.from(vm.getString(a), 'latin1')).digest('hex')));
    fn('__rand', (a) => vm.newString(randomBytes(vm.getNumber(a)).toString('latin1')));
    fn('__aesEncrypt', (d, mode, k, iv) =>
      vm.newString(aesDo(true, vm.getString(d), vm.getString(mode), vm.getString(k), vm.getString(iv))),
    );
    fn('__aesDecrypt', (d, mode, k, iv) =>
      vm.newString(aesDo(false, vm.getString(d), vm.getString(mode), vm.getString(k), vm.getString(iv))),
    );

    // console（有界，避免混淆脚本刷爆 IPC）
    const log = (level) => (msg) => {
      if (this.logBudget <= 0) return;
      this.logBudget -= 1;
      this.post({ type: 'log', level, message: String(vm.dump(msg)) });
    };
    const consoleObj = vm.newObject();
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
      const h = vm.newFunction(level, log(level));
      vm.setProp(consoleObj, level, h);
      h.dispose();
    }
    vm.setProp(vm.global, 'console', consoleObj);
    consoleObj.dispose();

    // 计时器
    this.defineTimers();
  }

  defineTimers() {
    const vm = this.vm;
    const register = (repeat) => (fnHandle, msHandle, ...argHandles) => {
      const id = this.timerSeq++;
      const ms = Math.max(0, vm.getNumber(msHandle));
      const args = argHandles.map((h) => h.dup());
      this.timers.set(id, {
        fn: fnHandle.dup(),
        args,
        due: Date.now() + ms,
        interval: repeat ? Math.max(1, ms) : null,
      });
      return vm.newNumber(id);
    };
    const clear = (idHandle) => {
      const id = vm.getNumber(idHandle);
      const t = this.timers.get(id);
      if (t) {
        t.fn.dispose();
        for (const a of t.args) a.dispose();
        this.timers.delete(id);
      }
    };
    for (const [name, impl] of [
      ['setTimeout', register(false)],
      ['setInterval', register(true)],
      ['clearTimeout', clear],
      ['clearInterval', clear],
    ]) {
      const h = vm.newFunction(name, impl);
      vm.setProp(vm.global, name, h);
      h.dispose();
    }
  }

  /** 运行到期的计时器（每次最多执行一批，防饿死） */
  runDueTimers() {
    const now = Date.now();
    const due = [];
    for (const [id, t] of this.timers) {
      if (t.due <= now) due.push([id, t]);
    }
    for (const [id, t] of due) {
      if (this.disposed) return;
      if (t.interval === null) this.timers.delete(id);
      else t.due = now + t.interval;
      const res = this.withDeadline(this.limits.resolveTimeoutMs, () =>
        this.vm.callFunction(t.fn, this.vm.undefined, ...t.args),
      );
      if (res.error) res.error.dispose();
      else res.value.dispose();
      if (t.interval === null) {
        t.fn.dispose();
        for (const a of t.args) a.dispose();
      }
    }
  }

  /** 驱动一轮：计时器 + pending jobs */
  pump() {
    this.runDueTimers();
    if (this.disposed) return;
    const state = this.withDeadline(this.limits.resolveTimeoutMs, () => this.rt.executePendingJobs());
    if (state.error) state.error.dispose();
  }

  /** 轮询直到 predicate 为真或超时 */
  async waitUntil(predicate, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (!this.disposed) {
      this.pump();
      if (predicate()) return true;
      if (Date.now() > deadline) return false;
      await new Promise((r) => setTimeout(r, 2));
    }
    return false;
  }

  /** 结算一个 Promise handle（可能跨多轮 IPC） */
  async settle(handle, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (!this.disposed) {
      const st = this.vm.getPromiseState(handle);
      if (st.type === 'fulfilled') return { ok: true, value: st.value };
      if (st.type === 'rejected') return { ok: false, error: st.error };
      if (Date.now() > deadline) return { ok: false, timeout: true };
      this.pump();
      await new Promise((r) => setTimeout(r, 2));
    }
    return { ok: false, timeout: true };
  }

  /** 安装 LX 门面 */
  installLx(context) {
    const vm = this.vm;
    const lx = vm.newObject();

    const eventNames = vm.newObject();
    for (const name of ['request', 'inited', 'updateAlert']) {
      const h = vm.newString(name);
      vm.setProp(eventNames, name, h);
      h.dispose();
    }
    vm.setProp(lx, 'EVENT_NAMES', eventNames);
    eventNames.dispose();

    // lx.on(event, handler)
    const on = vm.newFunction('on', (eventHandle, handlerHandle) => {
      const event = vm.getString(eventHandle);
      if (event === 'request') {
        if (this.requestHandler) this.requestHandler.dispose();
        this.requestHandler = handlerHandle.dup();
      }
      return vm.undefined;
    });
    vm.setProp(lx, 'on', on);
    on.dispose();

    // lx.send(event, data)
    const send = vm.newFunction('send', (eventHandle, dataHandle) => {
      const event = vm.getString(eventHandle);
      if (event === 'inited') {
        this.initedPayload = vm.dump(dataHandle);
        this.initedSeen = true;
      }
      return vm.undefined;
    });
    vm.setProp(lx, 'send', send);
    send.dispose();

    // lx.request(url, options, callback)
    const request = vm.newFunction('request', (urlHandle, optionsHandle, callbackHandle) => {
      const url = vm.getString(urlHandle);
      const options = optionsHandle ? vm.dump(optionsHandle) : {};
      const requestId = `http-${String(++this.requestSeq)}`;
      const deferred = vm.newPromise();
      this.pendingHttp.set(requestId, {
        deferred,
        callback: callbackHandle && vm.typeof(callbackHandle) === 'function' ? callbackHandle.dup() : null,
        options,
      });
      this.post({
        type: 'http-request',
        requestId,
        url,
        options,
      });
      return deferred.handle;
    });
    vm.setProp(lx, 'request', request);
    request.dispose();

    // lx.utils = { buffer, crypto }
    const utils = vm.newObject();
    const bufferHandle = vm.getProp(vm.global, '__Buffer');
    vm.setProp(utils, 'buffer', bufferHandle);
    bufferHandle.dispose();
    const cryptoHandle = vm.getProp(vm.global, '__cryptoImpl');
    vm.setProp(utils, 'crypto', cryptoHandle);
    cryptoHandle.dispose();
    vm.setProp(lx, 'utils', utils);
    utils.dispose();

    // env / version / currentScriptInfo / rawScript
    const envHandle = this.vm.newObject();
    for (const [k, v] of Object.entries(context.env ?? {})) {
      const h = vm.newString(String(v));
      vm.setProp(envHandle, k, h);
      h.dispose();
    }
    vm.setProp(lx, 'env', envHandle);
    envHandle.dispose();

    const versionH = vm.newString(context.version ?? '2.0.0');
    vm.setProp(lx, 'version', versionH);
    versionH.dispose();

    const info = vm.newObject();
    const fields = {
      name: context.name ?? '',
      description: context.description ?? '',
      version: context.version ?? '',
      author: context.author ?? '',
      homepage: context.homepage ?? '',
    };
    for (const [k, v] of Object.entries(fields)) {
      const h = vm.newString(String(v));
      vm.setProp(info, k, h);
      h.dispose();
    }
    const rawH = vm.newString(context.rawScript ?? '');
    vm.setProp(info, 'rawScript', rawH);
    rawH.dispose();
    vm.setProp(lx, 'currentScriptInfo', info);
    info.dispose();

    const rawScriptH = vm.newString(context.rawScript ?? '');
    vm.setProp(lx, 'rawScript', rawScriptH);
    rawScriptH.dispose();

    vm.setProp(vm.global, 'lx', lx);
    lx.dispose();
  }

  /** 父进程回复 HTTP */
  handleHttpResponse(msg) {
    const pending = this.pendingHttp.get(msg.requestId);
    if (!pending) return;
    this.pendingHttp.delete(msg.requestId);
    const vm = this.vm;

    if (msg.ok === false) {
      const errH = vm.newError(String(msg.error ?? 'request failed'));
      if (pending.callback) {
        const res = vm.callFunction(pending.callback, vm.undefined, errH, vm.null, vm.null);
        if (res.error) res.error.dispose();
        else res.value.dispose();
        pending.callback.dispose();
      }
      pending.deferred.reject(errH);
      errH.dispose();
      pending.deferred.dispose();
      return;
    }

    const body = typeof msg.body === 'string' ? msg.body : '';
    const headersObj = vm.newObject();
    for (const [k, v] of Object.entries(msg.headers ?? {})) {
      const h = vm.newString(Array.isArray(v) ? v.join(', ') : String(v));
      vm.setProp(headersObj, k, h);
      h.dispose();
    }
    const statusH = vm.newNumber(Number(msg.statusCode ?? 0));
    const contentType = String(msg.headers?.['content-type'] ?? '');
    let bodyH;
    const binary = pending.options?.encoding === null || pending.options?.responseType === 'arraybuffer';
    if (binary) {
      const evaluated = vm.evalCode(`Buffer.from(${JSON.stringify(msg.bodyBase64 ?? '')}, 'base64')`);
      bodyH = evaluated.error ? vm.newString(body) : evaluated.value;
      evaluated.error?.dispose();
    } else if (/json/i.test(contentType) || pending.options?.json === true) {
      try {
        const parsed = JSON.parse(body);
        const evaluated = vm.evalCode(`(${JSON.stringify(parsed)})`);
        if (evaluated.error) { evaluated.error.dispose(); bodyH = vm.newString(body); }
        else bodyH = evaluated.value;
      } catch { bodyH = vm.newString(body); }
    } else bodyH = vm.newString(body);
    const resp = vm.newObject();
    vm.setProp(resp, 'statusCode', statusH);
    statusH.dispose();
    vm.setProp(resp, 'headers', headersObj);
    headersObj.dispose();
    vm.setProp(resp, 'body', bodyH);

    if (pending.callback) {
      const res = vm.callFunction(pending.callback, vm.undefined, vm.null, resp, bodyH);
      if (res.error) res.error.dispose();
      else res.value.dispose();
      pending.callback.dispose();
    }
    pending.deferred.resolve(resp);
    resp.dispose();
    bodyH.dispose();
    pending.deferred.dispose();
  }

  async init(msg) {
    const { script, context } = msg;
    this.defineGlobals();
    this.withDeadline(this.limits.initTimeoutMs, () => {
      const prelude = this.vm.evalCode(GUEST_PRELUDE);
      if (prelude.error) {
        const detail = this.vm.dump(prelude.error);
        prelude.error.dispose();
        throw new Error(`prelude failed: ${JSON.stringify(detail)}`);
      }
      prelude.value.dispose();
    });

    this.installLx(context ?? {});

    // 恢复 prelude 注入的全局（defineGlobals 覆盖了 console/计时器，prelude 已设置其他）
    const res = this.withDeadline(this.limits.initTimeoutMs, () =>
      this.vm.evalCode(script, 'source.js'),
    );
    if (res.error) {
      const detail = this.vm.dump(res.error);
      res.error.dispose();
      const message = typeof detail === 'object' && detail !== null && 'message' in detail
        ? String(detail.message)
        : JSON.stringify(detail);
      return { ok: false, error: `脚本执行异常：${message}` };
    }
    res.value.dispose();

    const ok = await this.waitUntil(() => this.initedSeen || this.disposed, this.limits.initTimeoutMs);
    if (!ok || this.initedPayload === null) {
      return { ok: false, error: '初始化超时：未收到 inited 事件' };
    }
    return { ok: true, sources: this.initedPayload };
  }

  async resolve(msg) {
    if (!this.requestHandler) {
      return { ok: false, error: '音源未注册 request 处理器' };
    }
    const vm = this.vm;
    const payloadH = vm.evalCode(`(${JSON.stringify(msg.payload)})`);
    if (payloadH.error) {
      payloadH.error.dispose();
      return { ok: false, error: '构造解析参数失败' };
    }
    const call = this.withDeadline(this.limits.resolveTimeoutMs, () =>
      vm.callFunction(this.requestHandler, vm.undefined, payloadH.value),
    );
    payloadH.value.dispose();
    if (call.error) {
      const detail = vm.dump(call.error);
      call.error.dispose();
      return { ok: false, error: `解析调用异常：${JSON.stringify(detail)}` };
    }
    const state = vm.getPromiseState(call.value);
    let resultHandle;
    if (state.type === 'fulfilled') {
      resultHandle = state.value;
      // 非 Promise 的同步返回值与 call.value 是同一个 handle，读出后再释放。
      if (resultHandle !== call.value) call.value.dispose();
    } else {
      const settled = await this.settle(call.value, this.limits.resolveTimeoutMs);
      call.value.dispose();
      if (settled.ok === false) {
        if (settled.error) settled.error.dispose();
        return { ok: false, error: settled.timeout ? '解析超时' : '解析 Promise 被拒绝' };
      }
      resultHandle = settled.value;
    }
    const dumped = vm.dump(resultHandle);
    resultHandle.dispose();
    return { ok: true, result: dumped };
  }

  post(message) {
    if (typeof process.send === 'function') {
      try {
        process.send(message);
      } catch {
        /* IPC 关闭时忽略 */
      }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of this.timers.values()) {
      t.fn.dispose();
      for (const a of t.args) a.dispose();
    }
    this.timers.clear();
    for (const p of this.pendingHttp.values()) {
      p.deferred.dispose();
      p.callback?.dispose();
    }
    this.pendingHttp.clear();
    this.requestHandler?.dispose();
    this.requestHandler = null;
    try {
      this.vm.dispose();
    } catch {
      /* 忽略释放期异常 */
    }
    try {
      this.rt.dispose();
    } catch {
      /* 忽略释放期异常 */
    }
  }
}

// ---------------------------------------------------------------------------
// 主循环
// ---------------------------------------------------------------------------

let quickjsPromise = null;
function loadQuickJS() {
  if (quickjsPromise === null) quickjsPromise = getQuickJS();
  return quickjsPromise;
}

let session = null;
let queue = Promise.resolve();

/** 把父进程发来的 limits 字段映射到 GuestSession 期望的键名 */
function mapLimits(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const num = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    memoryLimitBytes: num(input.memoryLimitBytes ?? input.guestMemoryLimitBytes, DEFAULT_GUEST_LIMITS.memoryLimitBytes),
    stackLimitBytes: num(input.stackLimitBytes ?? input.guestStackLimitBytes, DEFAULT_GUEST_LIMITS.stackLimitBytes),
    initTimeoutMs: num(input.initTimeoutMs, DEFAULT_GUEST_LIMITS.initTimeoutMs),
    resolveTimeoutMs: num(input.resolveTimeoutMs, DEFAULT_GUEST_LIMITS.resolveTimeoutMs),
    bridgeResponseMaxBytes: num(input.bridgeResponseMaxBytes, DEFAULT_GUEST_LIMITS.bridgeResponseMaxBytes),
  };
}

async function handle(msg) {
  if (msg.type === 'init') {
    const Q = await loadQuickJS();
    session?.dispose();
    session = new GuestSession(Q, mapLimits(msg.limits));
    const started = Date.now();
    try {
      const result = await session.init(msg);
      process.send?.({
        type: 'init-result',
        sourceId: msg.sourceId,
        elapsedMs: Date.now() - started,
        ...result,
      });
    } catch (error) {
      process.send?.({
        type: 'init-result',
        sourceId: msg.sourceId,
        elapsedMs: Date.now() - started,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (msg.type === 'http-response') {
    session?.handleHttpResponse(msg);
    return;
  }

  if (msg.type === 'resolve') {
    if (session === null) {
      process.send?.({ type: 'resolve-result', requestId: msg.requestId, ok: false, error: '会话未初始化' });
      return;
    }
    try {
      const result = await session.resolve(msg);
      process.send?.({ type: 'resolve-result', requestId: msg.requestId, ...result });
    } catch (error) {
      process.send?.({
        type: 'resolve-result',
        requestId: msg.requestId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (msg.type === 'shutdown') {
    session?.dispose();
    session = null;
    process.exit(0);
  }
}

process.on('message', (msg) => {
  // http-response / shutdown 必须**立即**处理，不能排进串行队列：
  // init/resolve 会在 await HTTP 回复时让出事件循环，若回复被同一个队列挡住就会死锁。
  if (msg.type === 'http-response') {
    session?.handleHttpResponse(msg);
    return;
  }
  if (msg.type === 'shutdown') {
    session?.dispose();
    session = null;
    process.exit(0);
  }
  queue = queue.then(() => handle(msg)).catch((error) => {
    process.send?.({ type: 'fatal', error: error instanceof Error ? error.message : String(error) });
  });
});

// 父进程退出 / IPC 断开：立即结束，即使有 stall 中的操作
process.on('disconnect', () => {
  session?.dispose();
  process.exit(0);
});

process.on('uncaughtException', (error) => {
  process.send?.({ type: 'fatal', error: error.message });
  process.exit(1);
});

process.send?.({ type: 'ready' });
