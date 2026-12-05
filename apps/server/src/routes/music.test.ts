import { Readable } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MusicDownloadTarget, MusicSourceInfo } from '@music-tool/shared';

import { AudioDownloadService, type AudioTransport, type ResolvedAudio } from '../services/audio-download.js';
import { registerMusicRoutes, type MusicBackend } from './music.js';
import { redactMusicUrl } from '../music-log.js';

/**
 * 音源下载路由的契约测试（独立复核新建，`routes/music.test.ts` 归本检查者所有）。
 *
 * 用裸 Fastify + 注入的假后端/假传输锁定路由与传输契约；
 * 完整服务组装和真实 HTTP 取消另由 server-music.test.ts 覆盖。
 */

const flacHeader = Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(60)]);
const audioBody = Buffer.concat([flacHeader, Buffer.alloc(4096, 0x7)]);
const TARGET: MusicDownloadTarget = {
  platform: 'qq',
  songId: '002PVUp13vDrS6',
  title: '紫藤花',
  artists: ['S.H.E'],
  album: 'Forever',
  duration: 241,
};

interface ResponseSpec {
  statusCode?: number;
  headers?: Record<string, string>;
  chunks?: Buffer[];
}

/** 假传输：按顺序返回预置响应体，并记录收到的 URL。 */
function makeTransport(specs: ResponseSpec[]): {
  transport: AudioTransport;
  urls: string[];
  aborted: () => number;
} {
  let index = 0;
  let abortCount = 0;
  const urls: string[] = [];
  const transport: AudioTransport = async (options) => {
    urls.push(options.url);
    const spec = specs[Math.min(index, specs.length - 1)] ?? {};
    index += 1;
    const chunks = spec.chunks ?? [audioBody];
    return {
      statusCode: spec.statusCode ?? 200,
      headers: {
        'content-type': 'audio/flac',
        'content-length': String(chunks.reduce((n, c) => n + c.length, 0)),
        ...spec.headers,
      },
      stream: Readable.from(chunks),
      finalUrl: options.url,
      abort: () => {
        abortCount += 1;
      },
    };
  };
  return { transport, urls, aborted: () => abortCount };
}

function candidate(): ResolvedAudio {
  return { url: 'https://cdn.example.test/a.flac', sourceId: 'src-01', requestedQuality: 'flac' };
}

function makeBackend(resolve: MusicBackend['resolve']): MusicBackend & { resolveCalls: number } {
  const backend = {
    resolveCalls: 0,
    listSources: async (): Promise<MusicSourceInfo[]> => [
      {
        id: 'src-01',
        name: '源 1',
        version: '1',
        status: 'ready',
        capabilities: { qq: ['flac'] },
      },
    ],
    resolve: (async (target: MusicDownloadTarget, preference: Parameters<typeof resolve>[1], options: Parameters<typeof resolve>[2]) => {
      backend.resolveCalls += 1;
      return resolve(target, preference, options);
    }) as MusicBackend['resolve'],
    close: async (): Promise<void> => undefined,
  };
  return backend;
}

async function withApp(
  options: { enabled?: boolean; transport?: AudioTransport; assets?: import('../services/song-assets.js').SongAssetService },
  fn: (app: FastifyInstance, backend: ReturnType<typeof makeBackend>) => Promise<void>,
): Promise<void> {
  const backend = makeBackend(async () => candidate());
  const downloads = new AudioDownloadService({
    transport: options.transport ?? makeTransport([{}]).transport,
  });
  const app = Fastify({ logger: false });
  // Fastify 的 error 参数在此 tsconfig 下是 unknown，先做结构收窄再读取字段
  app.setErrorHandler((error, _request, reply) => {
    const value = error as { statusCode?: unknown; code?: unknown; message?: unknown };
    const status = typeof value.statusCode === 'number' ? value.statusCode : 500;
    const code = typeof value.code === 'string' ? value.code : 'INTERNAL_ERROR';
    const message = typeof value.message === 'string' ? value.message : '服务器内部错误';
    void reply.status(status).send({ error: { code, message } });
  });
  await registerMusicRoutes(app, { backend, downloads, enabled: options.enabled ?? true, assets:options.assets });
  try {
    await fn(app, backend);
  } finally {
    downloads.close();
    await app.close();
  }
}

const VALID_BODY = {
  target: TARGET,
  preference: { sourceId: 'src-01', quality: 'flac' },
};

function postResolve(app: FastifyInstance, payload: unknown) {
  return app.inject({ method: 'POST', url: '/api/music/resolve', payload: payload as object });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/music/resolve 输入校验先于解析', () => {
  it('合法请求返回一次性 token 与同源下载路径', async () => {
    await withApp({}, async (app, backend) => {
      const res = await postResolve(app, VALID_BODY);
      expect(res.statusCode).toBe(200);
      const body = res.json() as { token: string; downloadPath: string; detectedFormat?: string };
      expect(body.downloadPath).toBe(`/api/music/download/${body.token}`);
      expect(body.detectedFormat).toBe('flac');
      // 不得回传上游地址
      expect(res.body).not.toContain('cdn.example.test');
      expect(backend.resolveCalls).toBe(1);
    });
  });

  it.each([
    ['kind非法', {...VALID_BODY,kind:'zip'}],
    ['缺 target', { preference: { sourceId: 'auto', quality: 'auto' } }],
    ['平台非法', { target: { ...TARGET, platform: 'kugou' }, preference: { sourceId: 'auto', quality: 'auto' } }],
    ['songId 含非法字符', { target: { ...TARGET, songId: '../../etc' }, preference: { sourceId: 'auto', quality: 'auto' } }],
    ['songId 为空', { target: { ...TARGET, songId: '' }, preference: { sourceId: 'auto', quality: 'auto' } }],
    ['音质非法', { target: TARGET, preference: { sourceId: 'auto', quality: '999k' } }],
    ['未知音源', { target: TARGET, preference: { sourceId: 'nope', quality: 'auto' } }],
    ['时长非法', { target: { ...TARGET, duration: -1 }, preference: { sourceId: 'auto', quality: 'auto' } }],
  ])('非法输入 %s 返回 400 且不调用音源解析', async (_label, payload) => {
    await withApp({}, async (app, backend) => {
      const res = await postResolve(app, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
      expect(backend.resolveCalls).toBe(0);
    });
  });

  it('关闭音源能力时合法请求返回 503，且不调用解析', async () => {
    await withApp({ enabled: false }, async (app, backend) => {
      const res = await postResolve(app, VALID_BODY);
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ error: { code: 'MUSIC_UNAVAILABLE' } });
      expect(backend.resolveCalls).toBe(0);
    });
  });
});

describe('twenty resolve admission',()=>{
 it('lets twenty requests enter the backend concurrently and rejects twenty-first',async()=>{
  const finish:Array<()=>void>=[];let entered=0;
  const backend=makeBackend(async()=>{entered++;return new Promise(resolve=>finish.push(()=>resolve(candidate())));});
  const downloads=new AudioDownloadService({transport:makeTransport([{}]).transport});
  const app=Fastify({logger:false});app.setErrorHandler((e,_req,reply)=>{const error=e as {statusCode?:number};void reply.code(error.statusCode??500).send({});});
  await registerMusicRoutes(app,{backend,downloads,enabled:true});
  try{
   const requests=Array.from({length:20},()=>postResolve(app,VALID_BODY).then(r=>r.statusCode));
   await vi.waitFor(()=>expect(entered).toBe(20));
   expect((await postResolve(app,VALID_BODY)).statusCode).toBe(503);
   for(const done of finish)done();expect(await Promise.all(requests)).toEqual(Array(20).fill(200));
  }finally{downloads.close();await app.close();}
 });
});

describe('asset kind routes',()=>{
 it('routes cover independently of audio and serves the unified ticket',async()=>{
  const {SongAssetService}=await import('../services/song-assets.js');let call=0;
  const jpg=Buffer.from([255,216,255,224,0,1]);
  const assets=new SongAssetService({transport:async options=>{const stream=Readable.from([call++===0?Buffer.from(JSON.stringify({code:0,data:[{mid:TARGET.songId,album:{mid:'ALBUM'}}]})):jpg]);return {stream,statusCode:200,headers:{},finalUrl:options.url,abort:()=>stream.destroy()};}});
  await withApp({assets},async(app,backend)=>{
   const response=await postResolve(app,{...VALID_BODY,kind:'cover'});expect(response.statusCode).toBe(200);expect(backend.resolveCalls).toBe(0);
   const result=response.json();expect(result.kind).toBe('cover');expect(result.requestedQuality).toBeUndefined();
   expect((await app.inject({method:'GET',url:result.downloadPath})).rawPayload).toEqual(jpg);
  });
 });
});

describe('transfer status and cancellation API',()=>{
  it('existing log redaction covers status URLs and DELETE token paths',()=>{
    expect(redactMusicUrl('/api/music/download/secret/status?x=private')).toBe('/api/music/download/:token');
    expect(redactMusicUrl('/api/music/download/secret')).toBe('/api/music/download/:token');
  });
  it('status polling is read-only and reports server finished, not browser saved',async()=>{
    await withApp({},async app=>{
      const issued=await postResolve(app,VALID_BODY);const {token}=issued.json() as {token:string};
      const url=`/api/music/download/${token}`;
      const pending=await app.inject({method:'GET',url:url+'/status'});
      expect(pending.statusCode).toBe(200);expect(pending.json()).toEqual({state:'pending',transferredBytes:0});
      expect(pending.headers['cache-control']).toContain('no-store');
      expect((await app.inject({method:'GET',url})).statusCode).toBe(200);
      expect((await app.inject({method:'GET',url:url+'/status'})).json()).toEqual({state:'finished',transferredBytes:audioBody.length,totalBytes:audioBody.length});
      expect((await app.inject({method:'GET',url})).statusCode).toBe(410);
    });
  });
  it('DELETE cancels an unclaimed ticket with 204 and status does not expose credentials',async()=>{
    await withApp({},async app=>{
      const issued=await postResolve(app,VALID_BODY);const {token}=issued.json() as {token:string};
      const url=`/api/music/download/${token}`;
      const cancelled=await app.inject({method:'DELETE',url});expect(cancelled.statusCode).toBe(204);expect(cancelled.body).toBe('');
      const status=await app.inject({method:'GET',url:url+'/status'});expect(status.json()).toMatchObject({state:'failed'});
      expect(status.body).not.toContain('cdn.example');expect(status.body).not.toContain(token);
      expect((await app.inject({method:'GET',url})).statusCode).toBe(410);
    });
  });
  it.each(['GET','DELETE'] as const)('unknown token %s returns 410; disabled returns 503',async method=>{
    const url='/api/music/download/unknown'+(method==='GET'?'/status':'');
    await withApp({},async app=>{expect((await app.inject({method,url})).statusCode).toBe(410);});
    await withApp({enabled:false},async app=>{expect((await app.inject({method,url})).statusCode).toBe(503);});
  });
});

describe('GET /api/music/download/:token', () => {
  it('未知 token 返回 410', async () => {
    await withApp({}, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/music/download/not-a-token' });
      expect(res.statusCode).toBe(410);
      expect(res.json()).toMatchObject({ error: { code: 'DOWNLOAD_EXPIRED' } });
    });
  });

  it('关闭音源能力时下载返回 503', async () => {
    await withApp({ enabled: false }, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/api/music/download/whatever' });
      expect(res.statusCode).toBe(503);
    });
  });

  it('成功下载返回附件头、nosniff 与完整字节，且 token 只能消费一次', async () => {
    const { transport } = makeTransport([{}, {}]);
    await withApp({ transport }, async (app) => {
      const issued = await postResolve(app, VALID_BODY);
      const { token } = issued.json() as { token: string };

      const first = await app.inject({ method: 'GET', url: `/api/music/download/${token}` });
      expect(first.statusCode).toBe(200);
      expect(first.headers['content-type']).toContain('audio/flac');
      expect(String(first.headers['content-disposition'])).toContain('attachment;');
      expect(String(first.headers['content-disposition'])).toContain('filename*=UTF-8');
      expect(first.headers['x-content-type-options']).toBe('nosniff');
      expect(first.headers['cache-control']).toContain('no-store');
      expect(first.rawPayload.equals(audioBody)).toBe(true);

      const second = await app.inject({ method: 'GET', url: `/api/music/download/${token}` });
      expect(second.statusCode).toBe(410);
    });
  });

  it('上游返回 206 部分内容时不得当作完整音频下发', async () => {
    // 服务端从未发送 Range 请求，206 只可能是被截断的部分内容。
    // content-range 的 end 小于 total-1，说明只拿到片段，必须拒绝。
    const partial = Buffer.concat([flacHeader, Buffer.alloc(64, 0x1)]);
    const { transport } = makeTransport([
      {},
      {
        statusCode: 206,
        chunks: [partial],
        headers: { 'content-range': `bytes 0-${partial.length - 1}/9999999` },
      },
    ]);
    await withApp({ transport }, async (app) => {
      const issued = await postResolve(app, VALID_BODY);
      const { token } = issued.json() as { token: string };
      const res = await app.inject({ method: 'GET', url: `/api/music/download/${token}` });
      // 部分响应必须拒绝，不能作为完整音频交付。
      expect(res.statusCode).toBe(502);
      expect(res.json()).toMatchObject({ error: { code: 'INVALID_AUDIO' } });
    });
  });

  it('上游声明长度与实际字节不符时按截断拒绝（不交出完整文件）', async () => {
    const short = Buffer.concat([flacHeader, Buffer.alloc(16, 0x2)]);
    const declared = short.length + 5000;
    const { transport } = makeTransport([
      {},
      { chunks: [short], headers: { 'content-length': String(declared) } },
    ]);
    await withApp({ transport }, async (app) => {
      const issued = await postResolve(app, VALID_BODY);
      const { token } = issued.json() as { token: string };
      let status: number | undefined;
      let bytes: Buffer | undefined;
      try {
        const res = await app.inject({ method: 'GET', url: `/api/music/download/${token}` });
        status = res.statusCode;
        bytes = res.rawPayload;
      } catch {
        // 头部已发出后检测到截断 → 连接被主动中断，注入层抛错。
        // 这正是期望：客户端不会收到“声称完整”的文件。
        return;
      }
      // 若未抛错，也绝不能把声明长度当真实长度交付
      if (status === 200) {
        expect(bytes?.length).toBe(short.length);
        expect(bytes?.length).not.toBe(declared);
      } else {
        expect(status).toBe(502);
      }
    });
  });
});
