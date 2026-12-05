import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGuestTransport, GuestHttpSemaphore, GuestProcess } from './host.js';
import type { GuestHttpRequest } from './host.js';
import { mergeLimits } from './limits.js';
import { buildResolvePayload } from './resolver.js';
import { extractCapabilities } from './registry.js';
import * as outbound from './outbound.js';

const limits = mergeLimits({ initTimeoutMs: 1000, resolveTimeoutMs: 500 });
afterEach(() => { vi.restoreAllMocks(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

const request: GuestHttpRequest = { requestId: 'test', url: 'https://example.com/audio', options: {} };
const response = { statusCode: 200, headers: {}, body: Buffer.from('fixture'), finalUrl: request.url };

describe('QuickJS child', () => {
  it('keeps synchronous return values alive and also unwraps already fulfilled promises', async () => {
    const guest = await GuestProcess.start({ sourceId: 'sync-result', limits, script: `
      lx.send(lx.EVENT_NAMES.inited, {sources:{tx:{actions:['musicUrl'],qualitys:['128k']}}});
      lx.on(lx.EVENT_NAMES.request, p => {
        const result = {url:'https://example.com/'+p.info.type};
        return p.info.type === 'sync' ? result : Promise.resolve(result);
      });
    ` });
    try {
      expect((await guest.init()).ok).toBe(true);
      for (const type of ['sync', 'promise', 'sync']) {
        expect(await guest.resolve({info:{type}})).toEqual({ok:true,result:{url:'https://example.com/'+type}});
      }
    } finally { guest.close(); }
  });
  it('initializes through timer/pending jobs and serializes resolves', async () => {
    const guest = await GuestProcess.start({ sourceId: 'fixture', limits, script: `
      setTimeout(() => lx.send(lx.EVENT_NAMES.inited, {sources:{tx:{actions:['musicUrl'],qualitys:['flac']}}}), 5);
      lx.on(lx.EVENT_NAMES.request, async p => { await new Promise(r => setTimeout(r, 5)); return {url:'https://example.com/'+p.info.type}; });
    ` });
    try {
      expect((await guest.init()).ok).toBe(true);
      const results = await Promise.all([guest.resolve({info:{type:'flac'}}), guest.resolve({info:{type:'320k'}})]);
      expect(results.map(r => r.ok)).toEqual([true, true]);
      expect(results[0]?.result).toEqual({url:'https://example.com/flac'});
    } finally { guest.close(); }
  }, 10000);
  it('dispatches async HTTP errors outside the operation queue', async () => {
    const guest = await GuestProcess.start({sourceId:'http',limits,script:`
      lx.request('http://127.0.0.1/private', {}, (err) => {
        if (!err) throw Error('expected guard');
        lx.send('inited',{sources:{tx:{actions:['musicUrl'],qualitys:['128k']}}});
      });
      lx.on('request', () => new Promise(resolve => lx.request('http://127.0.0.1/private', {}, err => resolve({url:err?'https://example.com/ok':''}))));
    `});
    try {
      expect((await guest.init()).ok).toBe(true);
      expect((await guest.resolve({})).result).toEqual({url:'https://example.com/ok'});
    } finally {guest.close();}
  });
  it('passes parsed JSON equally to response.body and callback body', async () => {
    const guest=await GuestProcess.start({sourceId:'json',limits,transport:async()=>({statusCode:200,headers:{'content-type':'application/json'},body:'{"code":200}'}),script:`
      lx.request('https://example.com',{},(err,response,body)=>{
        if(err || response.body.code!==200 || body.code!==200)throw Error('JSON bridge failed');
        lx.send('inited',{sources:{tx:{actions:['musicUrl'],qualitys:['128k']}}});
      });
    `});
    try {expect((await guest.init()).ok).toBe(true);}finally{guest.close();}
  });
  it('enforces guest memory limits', async () => {
    const guest=await GuestProcess.start({sourceId:'memory',limits:mergeLimits({guestMemoryLimitBytes:1024*1024,initTimeoutMs:300}),script:'let a=[]; while(true) a.push(new Array(10000).fill(123));'});
    try{expect((await guest.init()).ok).toBe(false);}finally{guest.close();}
  });
  it('interrupts a dead loop', async () => {
    const guest = await GuestProcess.start({sourceId:'loop',limits:mergeLimits({initTimeoutMs:100}),script:'while(true){}'});
    try { expect((await guest.init()).ok).toBe(false); } finally {guest.close();}
  },10000);
  it('settles pending initialization on close, including repeated init callers', async () => {
    const guest = await GuestProcess.start({sourceId:'close',limits,script:'void 0'});
    const pending = guest.init();
    const second = guest.init();
    guest.close(); guest.close();
    expect((await pending).ok).toBe(false);
    expect((await second).ok).toBe(false);
    expect((await guest.init()).ok).toBe(false);
  });

  it.each(['parent-timeout', 'crash', 'close', 'error'] as const)(
    'aborts real guest parent HTTP and settles active/queued callers on %s', async (mode) => {
      const started = deferred<AbortSignal>();
      const semaphore = new GuestHttpSemaphore(1, 1);
      const transport = async (_request: GuestHttpRequest, _limits: typeof limits, signal?: AbortSignal) => {
        const release = await semaphore.acquire(signal);
        try {
          if (!signal) throw new Error('missing signal');
          started.resolve(signal);
          return await new Promise<never>((_resolve, reject) => {
            if (signal.aborted) reject(new Error('cancelled'));
            else signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
          });
        } finally { release(); }
      };
      const guest = await GuestProcess.start({
        sourceId: mode, limits: mergeLimits({ resolveTimeoutMs: 5000 }), transport,
        script: `
          lx.send('inited',{sources:{tx:{actions:['musicUrl'],qualitys:['128k']}}});
          lx.on('request', () => new Promise(resolve => lx.request('https://example.com', {}, () => resolve('done'))));
        `,
      });
      try {
        expect((await guest.init()).ok).toBe(true);
        const pending = guest.resolve({}, mode === 'parent-timeout' ? 10 : 5000);
        const queued = guest.resolve({});
        const signal = await started.promise;
        // Fault injection only: this is still a real forked QuickJS session.
        const child = Reflect.get(guest, 'child') as ChildProcess;
        if (mode === 'crash') child.kill('SIGKILL');
        else if (mode === 'close') guest.close();
        else if (mode === 'error') child.emit('error', new Error('fixture process failure'));
        const result = await pending;
        expect(result.ok).toBe(false);
        if (mode === 'parent-timeout') expect(result.error).toBe('解析超时');
        expect((await queued).ok).toBe(false);
        expect(signal.aborted).toBe(true);
        guest.close(); guest.close();
        expect((await guest.resolve({})).ok).toBe(false);
        const release = await semaphore.acquire();
        release();
      } finally { guest.close(); }
    }, 10000,
  );
});

describe('bounded cancellable HTTP admission', () => {
  it('removes cancelled waiters, bounds the queue and transfers permits without barging', async () => {
    const semaphore = new GuestHttpSemaphore(1, 1);
    const first = await semaphore.acquire();
    const controller = new AbortController();
    const cancelled = semaphore.acquire(controller.signal);
    const rejected = expect(cancelled).rejects.toThrow('cancelled');
    await expect(semaphore.acquire()).rejects.toThrow('capacity');
    controller.abort();
    await rejected;
    const second = semaphore.acquire();
    first(); first();
    const third = semaphore.acquire();
    await expect(semaphore.acquire()).rejects.toThrow('capacity');
    const releaseSecond = await second;
    releaseSecond();
    (await third)();
    const alreadyAborted = new AbortController(); alreadyAborted.abort();
    await expect(semaphore.acquire(alreadyAborted.signal)).rejects.toThrow('cancelled');
    (await semaphore.acquire())();
  });

  it.each([
    [{ timeout: 999999, follow_max: 999 }, 1000, 2],
    [{ timeout: '20', follow_max: '0' }, 20, 0],
    [{ timeout: -1, maxRedirect: -1 }, 1000, 2],
    [{ timeout: 0, maxRedirect: '1' }, 1000, 1],
    [{ timeout: 'Infinity', follow_max: 'bad' }, 1000, 2],
  ] as const)('clamps script options %j to host maxima', async (options, timeoutMs, maxRedirects) => {
    const spy = vi.spyOn(outbound, 'outboundBuffered').mockResolvedValue(response);
    await defaultGuestTransport({ ...request, options }, mergeLimits({ guestHttpTimeoutMs: 1000, guestHttpMaxRedirects: 2 }));
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs, maxRedirects }));
  });

  it('cancels queued default transport before outbound and releases active permits on abort', async () => {
    const spy = vi.spyOn(outbound, 'outboundBuffered').mockImplementation(async (options) => {
      return new Promise<never>((_resolve, reject) => {
        const signal = options.signal;
        if (!signal) throw new Error('missing signal');
        if (signal.aborted) reject(new Error('cancelled'));
        else signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      });
    });
    const controllers = Array.from({ length: 8 }, () => new AbortController());
    const active = controllers.map((controller) => defaultGuestTransport(request, limits, controller.signal).catch(() => 'aborted'));
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(8));
    const queuedController = new AbortController();
    const queued = defaultGuestTransport(request, limits, queuedController.signal);
    const rejected = expect(queued).rejects.toThrow('cancelled');
    queuedController.abort();
    await rejected;
    expect(spy).toHaveBeenCalledTimes(8);
    controllers.forEach((controller) => controller.abort());
    await Promise.all(active);
    spy.mockResolvedValue(response);
    expect((await defaultGuestTransport(request, limits)).body).toBe('fixture');
  });

  it('returns all permits after synchronous failures and response conversion failures', async () => {
    const spy = vi.spyOn(outbound, 'outboundBuffered').mockImplementation(() => { throw new Error('fixture failure'); });
    for (let i = 0; i < 12; i += 1) {
      await expect(defaultGuestTransport(request, limits)).rejects.toThrow('fixture failure');
    }
    spy.mockResolvedValue({ ...response, headers: Object.defineProperty({}, 'broken', { enumerable: true, get() { throw new Error('conversion'); } }) });
    await expect(defaultGuestTransport(request, limits)).rejects.toThrow('conversion');
    spy.mockResolvedValue(response);
    await expect(Promise.all(Array.from({ length: 8 }, () => defaultGuestTransport(request, limits)))).resolves.toHaveLength(8);
  });
});

describe('LX exact protocol', () => {
  it('sends requested quality as info.type and preserves verified ids', () => {
    const p=buildResolvePayload({platform:'qq',songId:'MID',title:'x',artists:[],album:'',duration:1,metadata:{songid:123,strMediaMid:'MEDIA'}},'flac24bit','hires');
    expect(p.action).toBe('musicUrl'); expect(p.info.type).toBe('hires');
    expect(p.info.musicInfo['id']).toBe('MID'); expect(p.info.musicInfo['songId']).toBe(123);
  });
  it('keeps platform capabilities and hires wire alias separate', () => {
    const caps=extractCapabilities({sources:{tx:{actions:['musicUrl'],qualitys:['hires']},wy:{actions:[],qualitys:['128k']}}});
    expect(caps.qq?.wireQualities?.flac24bit).toBe('hires'); expect(caps.netease?.qualities).toEqual(['128k']);
  });
});
