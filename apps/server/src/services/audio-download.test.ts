import { createServer, type Server } from 'node:http';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MusicDownloadTarget } from '@music-tool/shared';

import { outboundStream } from '../sources/outbound.js';
import { AudioDownloadService, audioFilename, detectAudioFormat, probeAudio, type AudioTransport, type ResolvedAudio } from './audio-download.js';

const header = Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(38)]);
const audio = Buffer.concat([header, Buffer.alloc(200_000, 0x12)]);
const target: MusicDownloadTarget = {
  platform: 'qq', songId: '002PVUp13vDrS6', title: '紫藤花', artists: ['S.H.E'], album: 'Forever', duration: 241,
};
let server: Server;
let base = '';
const transport: AudioTransport = (options) => outboundStream({ ...options, addressPolicy: 'any' });
const candidate = (path = '/flac'): ResolvedAudio => ({ url: `${base}${path}`, sourceId: 'src-01', requestedQuality: 'flac' });

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === '/redirect') { response.writeHead(302, { Location: '/flac' }); response.end(); return; }
    if (request.url === '/fake') { response.writeHead(200, { 'Content-Type': 'audio/flac' }); response.end('{"error":"not audio"}'); return; }
    if (request.url === '/text') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end(audio); return; }
    if (request.url === '/empty') { response.writeHead(200, { 'Content-Type': 'audio/flac' }); response.end(); return; }
    if (request.url === '/unknown-length') { response.writeHead(200, { 'Content-Type': 'audio/flac' }); response.write(header); response.end(Buffer.alloc(200_000)); return; }
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': audio.length });
    response.end(audio);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture address missing');
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });

async function consume(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe('asset tickets share lifecycle and capacity',()=>{
 const asset=(bytes=Buffer.from('[00:01]歌词'))=>({kind:'lyrics' as const,bytes,extension:'lrc',contentType:'text/plain; charset=utf-8',sourceId:'platform-qq'});
 it.each(['<html>error</html>','  <svg>bad</svg>','   ','bad\ufffdtext'])('rejects invalid lyrics at the ticket boundary: %s',async text=>{
  const s=new AudioDownloadService();
  await expect(s.issueAsset(target,asset(Buffer.from(text)))).rejects.toMatchObject({code:'INVALID_AUDIO'});s.close();
 });
 it('issues without audio transport and reports exact lifecycle and one-shot consumption',async()=>{
  const s=new AudioDownloadService({transport:async()=>{throw Error('must not fetch audio');}});
  const result=await s.issueAsset(target,asset());expect(result.kind).toBe('lyrics');expect(result.requestedQuality).toBeUndefined();expect(s.status(result.token).state).toBe('pending');
  const transfer=await s.open(result.token);expect(s.status(result.token).state).toBe('streaming');expect((await consume(transfer.stream)).toString()).toBe('[00:01]歌词');expect(s.status(result.token).state).toBe('finished');await expect(s.open(result.token)).rejects.toMatchObject({code:'DOWNLOAD_EXPIRED'});s.close();
 });
 it('shares token capacity with audio and releases resource memory after cancel/expiry',async()=>{
  let now=0;const s=new AudioDownloadService({transport,now:()=>now,maxTokens:1,ttlMs:5,terminalTtlMs:5});const r=await s.issueAsset(target,asset());await expect(s.issue(target,candidate())).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});s.cancel(r.token);expect(s.status(r.token).state).toBe('failed');now=6;expect((await s.issue(target,candidate())).token).toBeTruthy();s.close();
 });
 it('strictly bounds pending asset bytes and clears them after expiry',async()=>{
  let now=0;const s=new AudioDownloadService({now:()=>now,ttlMs:5});const jpg=Buffer.alloc(9*1024*1024);jpg.set([255,216,255]);const cover={kind:'cover' as const,bytes:jpg,extension:'jpg',contentType:'image/jpeg',sourceId:'platform-qq'};
  for(let i=0;i<3;i++)await s.issueAsset(target,cover);
  await expect(s.issueAsset(target,cover)).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});now=6;expect((await s.issueAsset(target,cover)).kind).toBe('cover');s.close();
 });
});

describe('five shared audio/resource stream slots',()=>{
  it('holds five independent streams, refuses sixth, isolates cancel, and retains terminal counters',async()=>{
    const upstreams:Readable[]=[];const signals:AbortSignal[]=[];
    const s=new AudioDownloadService({maxStreams:5,transport:async options=>{
      const probe=Object.keys(options.headers??{}).some(k=>k.toLowerCase()==='range');
      const stream=probe?Readable.from([header]):new Readable({read(){}});
      if(!probe){stream.push(header);upstreams.push(stream);signals.push(options.signal!);}
      return {stream,statusCode:200,headers:{},finalUrl:'https://example.test/audio',abort:()=>stream.destroy()};
    }});
    try{
      const tickets=[];for(let i=0;i<6;i++)tickets.push(await s.issue(target,candidate()));
      const streams=[];for(let i=0;i<5;i++)streams.push(await s.open(tickets[i]!.token));
      expect(upstreams).toHaveLength(5);expect(signals.every(v=>!v.aborted)).toBe(true);
      const counts=Array(5).fill(0) as number[];
      streams.forEach((x,i)=>x.stream.on('data',(b:Buffer)=>{counts[i]=(counts[i]??0)+b.length;}));
      await vi.waitFor(()=>expect(counts).toEqual(Array(5).fill(header.length)));
      await expect(s.open(tickets[5]!.token)).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
      streams[0]!.cancel();expect(signals[0]!.aborted).toBe(true);expect(signals.slice(1).every(v=>!v.aborted)).toBe(true);
      expect(s.status(tickets[0]!.token)).toMatchObject({state:'failed',transferredBytes:header.length});
      const asset=await s.issueAsset(target,{kind:'lyrics',bytes:Buffer.from('[00:00]歌词'),extension:'lrc',contentType:'text/plain',sourceId:'platform-qq'});
      const resource=await s.open(asset.token);expect(s.status(asset.token).state).toBe('streaming');
      await expect(s.open(tickets[5]!.token)).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
      await consume(resource.stream);expect(s.status(asset.token).state).toBe('finished');
      const ended=streams.slice(1).map(x=>new Promise<void>((resolve,reject)=>{x.stream.once('end',resolve);x.stream.once('error',reject);}));
      upstreams.slice(1).forEach(u=>{u.push(Buffer.alloc(123));u.push(null);});await Promise.all(ended);
      for(let i=1;i<5;i++)expect(s.status(tickets[i]!.token)).toMatchObject({state:'finished',transferredBytes:header.length+123});
      const sixth=await s.open(tickets[5]!.token);sixth.cancel();
    }finally{s.close();}
  });
});

describe('default twenty shared audio/resource stream slots', () => {
  it('keeps twenty real streams unsettled, rejects twenty-first without consuming ticket and shares freed capacity with resources', async () => {
    const upstreams: Readable[] = [];
    const signals: AbortSignal[] = [];
    const service = new AudioDownloadService({ transport: async options => {
      const probe = Object.keys(options.headers ?? {}).some(key => key.toLowerCase() === 'range');
      const stream = probe ? Readable.from([header]) : new Readable({ read() {} });
      if (!probe) { stream.push(header); upstreams.push(stream); signals.push(options.signal!); }
      return { stream, statusCode: 200, headers: {}, finalUrl: 'https://example.test/audio', abort: () => stream.destroy() };
    } });
    try {
      const tickets = [];
      for (let index = 0; index < 21; index++) tickets.push(await service.issue(target, candidate()));
      const streams = [];
      for (let index = 0; index < 20; index++) streams.push(await service.open(tickets[index]!.token));
      const counts: number[] = Array(20).fill(0);
      streams.forEach((transfer, index) => transfer.stream.on('data', (chunk: Buffer) => { counts[index] = counts[index]! + chunk.length; }));
      await vi.waitFor(() => expect(counts).toEqual(Array(20).fill(header.length)));
      expect(upstreams).toHaveLength(20);
      expect(streams.every(transfer => !transfer.stream.readableEnded)).toBe(true);
      expect(signals.every(signal => !signal.aborted)).toBe(true);
      await expect(service.open(tickets[20]!.token)).rejects.toMatchObject({ code: 'MUSIC_UNAVAILABLE' });
      expect(service.status(tickets[20]!.token).state).toBe('pending');
      streams[0]!.cancel();
      expect(signals[0]!.aborted).toBe(true);
      expect(signals.slice(1).every(signal => !signal.aborted)).toBe(true);
      expect(service.status(tickets[0]!.token)).toMatchObject({ state: 'failed', transferredBytes: header.length });
      const asset = await service.issueAsset(target, { kind: 'lyrics', bytes: Buffer.from('[00:00]歌词'), extension: 'lrc', contentType: 'text/plain', sourceId: 'platform-qq' });
      const resource = await service.open(asset.token);
      await expect(service.open(tickets[20]!.token)).rejects.toMatchObject({ code: 'MUSIC_UNAVAILABLE' });
      expect(service.status(tickets[20]!.token).state).toBe('pending');
      await consume(resource.stream);
      expect(service.status(asset.token).state).toBe('finished');
      const replacement = await service.open(tickets[20]!.token);
      expect(upstreams).toHaveLength(21);
      replacement.cancel();
      const ended = streams.slice(1).map(transfer => new Promise<void>((resolve, reject) => { transfer.stream.once('end', resolve); transfer.stream.once('error', reject); }));
      upstreams.slice(1, 20).forEach(stream => { stream.push(Buffer.alloc(123)); stream.push(null); });
      await Promise.all(ended);
      for (let index = 1; index < 20; index++) expect(service.status(tickets[index]!.token)).toMatchObject({ state: 'finished', transferredBytes: header.length + 123 });
    } finally { service.close(); }
  });
});

describe('real transfer byte progress',()=>{
  it.each(['','   ',['42'],'NaN','1.5','-1','1e2','9007199254740992'])('does not publish invalid Content-Length %j',async raw=>{
    const s=new AudioDownloadService({transport:async()=>{const stream=Readable.from([header]);return {stream,statusCode:200,headers:{'content-length':raw} as unknown as import('node:http').IncomingHttpHeaders,finalUrl:'https://example.test/audio',abort:()=>stream.destroy()};}});
    const ticket=await s.issue(target,candidate());const x=await s.open(ticket.token);
    expect(s.status(ticket.token).totalBytes).toBeUndefined();await consume(x.stream);
    expect(s.status(ticket.token)).toMatchObject({state:'finished',transferredBytes:header.length});expect(s.status(ticket.token).totalBytes).toBeUndefined();s.close();
  });
  it('accepts valid decimal length with leading zeros and preserves length validation',async()=>{
    const s=new AudioDownloadService({transport:async()=>{const stream=Readable.from([header]);return {stream,statusCode:200,headers:{'content-length':'000'+String(header.length)},finalUrl:'https://example.test/audio',abort:()=>stream.destroy()};}});
    const ticket=await s.issue(target,candidate());const x=await s.open(ticket.token);expect(s.status(ticket.token).totalBytes).toBe(header.length);await consume(x.stream);s.close();
  });
  it.each([true,false])('counts prefix once and monotonically across chunks; known total=%s',async known=>{
    const chunks=[header,Buffer.alloc(70000,1),Buffer.alloc(80000,2),Buffer.alloc(90000,3)];
    const total=chunks.reduce((n,b)=>n+b.length,0);
    const s=new AudioDownloadService({transport:async()=>{
      const stream=Readable.from((async function*(){for(const b of chunks){await new Promise<void>(r=>setImmediate(r));yield b;}})(),{objectMode:false,highWaterMark:1024});
      return {stream,statusCode:200,headers:known?{'content-length':String(total)}:{},finalUrl:'https://example.test/audio',abort:()=>stream.destroy()};
    }});
    const ticket=await s.issue(target,candidate());const x=await s.open(ticket.token);
    expect(s.status(ticket.token).transferredBytes).toBe(0);
    const values:number[]=[];
    x.stream.on('data',()=>{const status=s.status(ticket.token);values.push(status.transferredBytes!);expect(s.status(ticket.token)).toEqual(status);});
    await new Promise<void>((resolve,reject)=>{x.stream.once('end',resolve);x.stream.once('error',reject);});
    const end=s.status(ticket.token);expect(end.state).toBe('finished');expect(end.transferredBytes).toBe(total);
    expect(end.totalBytes).toBe(known?total:undefined);expect(values.length).toBeGreaterThan(1);
    expect(values.every((n,i)=>Number.isSafeInteger(n)&&n>=0&&(i===0||n>=values[i-1]!))).toBe(true);s.close();
  });
  it('retains bytes on cancellation without inventing a total',async()=>{
    let calls=0;
    const s=new AudioDownloadService({transport:async()=>{
      const stream=++calls===1?Readable.from([header]):new Readable({read(){}});
      if(calls>1)stream.push(header);
      return {stream,statusCode:200,headers:{},finalUrl:'https://example.test/audio',abort:()=>stream.destroy()};
    }});
    const ticket=await s.issue(target,candidate());const x=await s.open(ticket.token);
    await new Promise<void>(resolve=>{x.stream.once('data',()=>resolve());});
    const bytes=s.status(ticket.token).transferredBytes;expect(bytes).toBe(header.length);
    s.cancel(ticket.token);expect(s.status(ticket.token)).toMatchObject({state:'failed',transferredBytes:bytes});
    expect(s.status(ticket.token).totalBytes).toBeUndefined();s.close();
  });
  it('keeps progress on truncated failure and knows buffered resource size before reading',async()=>{
    let calls=0;const s=new AudioDownloadService({transport:async()=>{calls++;const stream=Readable.from([header]);return {stream,statusCode:200,headers:calls===1?{}:{'content-length':String(header.length+50)},finalUrl:'https://example.test/audio',abort:()=>stream.destroy()};}});
    const ticket=await s.issue(target,candidate());const x=await s.open(ticket.token);await expect(consume(x.stream)).rejects.toMatchObject({code:'INVALID_AUDIO'});
    expect(s.status(ticket.token)).toMatchObject({state:'failed',transferredBytes:header.length,totalBytes:header.length+50});
    const bytes=Buffer.from('[00:00]歌词');const asset=await s.issueAsset(target,{kind:'lyrics',bytes,extension:'lrc',contentType:'text/plain',sourceId:'platform-qq'});
    expect(s.status(asset.token)).toEqual({state:'pending',transferredBytes:0,totalBytes:bytes.length});
    const stream=await s.open(asset.token);await consume(stream.stream);
    expect(s.status(asset.token)).toEqual({state:'finished',transferredBytes:bytes.length,totalBytes:bytes.length});s.close();
  });
});

describe('audio content verification', () => {
  it.each(['flac', 'mp3'])('rejects a known 35-second preview of a 241-second track (%s)', async (format) => {
    let prefix: Buffer;
    if (format === 'flac') {
      prefix = Buffer.alloc(42);
      prefix.write('fLaC'); prefix[4] = 0x80; prefix.writeUIntBE(34, 5, 3);
      prefix.writeBigUInt64BE((44100n << 44n) | (1n << 41n) | (15n << 36n) | (35n * 44100n), 18);
    } else {
      prefix = Buffer.alloc(417);
      prefix.set([0xff, 0xfb, 0x90, 0]);
      prefix.write('Info', 36); prefix.writeUInt32BE(1, 40); prefix.writeUInt32BE(1341, 44);
    }
    const service = new AudioDownloadService({ transport: async () => {
      const stream = Readable.from([prefix]);
      return { statusCode: 200, headers: {}, stream, finalUrl: 'https://example.test/preview', abort: () => { stream.destroy(); } };
    } });
    try { await expect(service.issue(target, candidate())).rejects.toMatchObject({ code: 'INVALID_AUDIO' }); }
    finally { service.close(); }
  });

  it('detects signatures, not suffixes or requested quality', async () => {
    expect(detectAudioFormat(header)).toBe('flac');
    expect(detectAudioFormat(Buffer.from('a long ordinary text response'))).toBeUndefined();
    expect(await probeAudio(candidate('/redirect'), { transport })).toEqual({ format: 'flac' });
  });
  it.each(['/fake', '/text', '/empty'])('rejects invalid upstream content %s', async (path) => {
    await expect(probeAudio(candidate(path), { transport })).rejects.toMatchObject({ code: 'INVALID_AUDIO' });
  });
  it('never probes loopback using production transport', async () => {
    await expect(probeAudio(candidate())).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
  });
});

describe('download tickets and streams', () => {
  it('reports pending/streaming/finished without consuming the token', async () => {
    const service=new AudioDownloadService({transport});
    const ticket=await service.issue(target,candidate());
    expect(service.status(ticket.token)).toEqual({state:'pending',transferredBytes:0});
    expect(service.status(ticket.token)).toEqual({state:'pending',transferredBytes:0});
    const x=await service.open(ticket.token);
    expect(service.status(ticket.token)).toEqual({state:'streaming',transferredBytes:0,totalBytes:audio.length});
    await consume(x.stream);
    expect(service.status(ticket.token)).toEqual({state:'finished',transferredBytes:audio.length,totalBytes:audio.length});
    x.cancel();
    expect(service.status(ticket.token)).toEqual({state:'finished',transferredBytes:audio.length,totalBytes:audio.length});
    await expect(service.open(ticket.token)).rejects.toMatchObject({code:'DOWNLOAD_EXPIRED'});
    service.close();
  });
  it('cancels pending and active tickets and genuinely aborts upstream',async()=>{
    let calls=0;let aborted=0;let observed:AbortSignal|undefined;
    const service=new AudioDownloadService({transport:async options=>{
      calls++;observed=options.signal;
      const stream=calls<=2?Readable.from([header]):new Readable({read(){}});
      if(calls>2)stream.push(header);
      return {stream,statusCode:200,headers:{},finalUrl:'https://example.test/audio',abort:()=>{aborted++;stream.destroy();}};
    }});
    const pending=await service.issue(target,candidate());
    service.cancel(pending.token);
    expect(service.status(pending.token)).toMatchObject({state:'failed',error:{message:'下载已取消'}});
    await expect(service.open(pending.token)).rejects.toMatchObject({code:'DOWNLOAD_EXPIRED'});
    const ticket=await service.issue(target,candidate());const x=await service.open(ticket.token);
    service.cancel(ticket.token);
    expect(observed?.aborted).toBe(true);expect(x.stream.destroyed).toBe(true);expect(aborted).toBeGreaterThan(0);
    expect(service.status(ticket.token).state).toBe('failed');service.close();
  });
  it('does not expire/evict active streams; expires terminal status and bounds capacity',async()=>{
    let time=0;
    const service=new AudioDownloadService({transport,now:()=>time,ttlMs:10,terminalTtlMs:20,maxTokens:1});
    const ticket=await service.issue(target,candidate());const x=await service.open(ticket.token);
    time=100;
    expect(service.status(ticket.token).state).toBe('streaming');
    await expect(service.issue(target,candidate())).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
    x.cancel();expect(service.status(ticket.token).state).toBe('failed');
    time=121;expect(()=>service.status(ticket.token)).toThrowError();
    const next=await service.issue(target,candidate());expect(next.token).toBeTruthy();service.close();
    expect(()=>service.status(next.token)).toThrowError();
  });
  it('DELETE-style cancellation aborts HTTP while attachment headers are still pending',async()=>{
    let calls=0;let signal:AbortSignal|undefined;
    const service=new AudioDownloadService({transport:async options=>{
      calls++;
      if(calls===1){const stream=Readable.from([header]);return {stream,statusCode:200,headers:{},finalUrl:'https://example.test/audio',abort:()=>stream.destroy()};}
      signal=options.signal;
      return new Promise((_resolve,reject)=>options.signal?.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));
    }});
    const ticket=await service.issue(target,candidate());
    const opening=service.open(ticket.token);const rejected=expect(opening).rejects.toThrow();
    expect(service.status(ticket.token).state).toBe('streaming');service.cancel(ticket.token);
    await rejected;expect(signal?.aborted).toBe(true);expect(service.status(ticket.token).state).toBe('failed');service.close();
  });
  it('shutdown aborts active streams and clears the status table',async()=>{
    const service=new AudioDownloadService({transport});const ticket=await service.issue(target,candidate());
    const x=await service.open(ticket.token);service.close();
    expect(x.stream.destroyed).toBe(true);expect(()=>service.status(ticket.token)).toThrowError();
  });
  it('expired status returns the token-expiry code without consuming pending tickets',async()=>{
    let time=0;const service=new AudioDownloadService({transport,now:()=>time,ttlMs:5});
    const ticket=await service.issue(target,candidate());time=6;
    expect(()=>service.status(ticket.token)).toThrowError(expect.objectContaining({code:'DOWNLOAD_EXPIRED'}));service.close();
  });
  it('records failed state for preflight errors and truncated streams',async()=>{
    let count=0;
    const service=new AudioDownloadService({transport:async()=>{
      count++;const stream=Readable.from(count===1?[header]:[Buffer.from('not valid audio at all')]);
      return {stream,statusCode:200,headers:{},finalUrl:'https://example.test/audio',abort:()=>stream.destroy()};
    }});
    const ticket=await service.issue(target,candidate());
    await expect(service.open(ticket.token)).rejects.toMatchObject({code:'INVALID_AUDIO'});
    expect(service.status(ticket.token)).toMatchObject({state:'failed',error:{code:'INVALID_AUDIO'}});
    expect(JSON.stringify(service.status(ticket.token))).not.toContain('example.test');service.close();
  });

  it('cancels an in-flight ticket probe without issuing a token or consuming capacity', async () => {
    let observed: AbortSignal | undefined;
    let calls = 0;
    const service = new AudioDownloadService({ maxTokens: 1, transport: async (options) => {
      calls += 1;
      if (calls > 1) return transport(options);
      observed = options.signal;
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      });
    } });
    const controller = new AbortController();
    const result = service.issue(target, candidate(), { signal: controller.signal });
    const rejected = expect(result).rejects.toMatchObject({ code: 'INVALID_AUDIO' });
    controller.abort();
    await rejected;
    expect(observed?.aborted).toBe(true);
    expect((await service.issue(target, candidate())).token).toBeTruthy();
    service.close();
  });

  it('streams exact bytes including the validated prefix with native attachment naming', async () => {
    const service = new AudioDownloadService({ transport });
    const result = await service.issue(target, candidate());
    expect(result.downloadPath).toBe(`/api/music/download/${result.token}`);
    expect(result.detectedFormat).toBe('flac');
    expect(JSON.stringify(result)).not.toContain(base);
    const transfer = await service.open(result.token);
    expect(transfer.contentType).toBe('audio/flac');
    expect(transfer.contentDisposition).toContain(encodeURIComponent('紫藤花'));
    expect(await consume(transfer.stream)).toEqual(audio);
    await expect(service.open(result.token)).rejects.toMatchObject({ code: 'DOWNLOAD_EXPIRED' });
    service.close();
  });
  it('claims tickets atomically before asynchronous upstream work', async () => {
    const service = new AudioDownloadService({ transport });
    const ticket = await service.issue(target, candidate());
    const first = service.open(ticket.token);
    await expect(service.open(ticket.token)).rejects.toMatchObject({ code: 'DOWNLOAD_EXPIRED' });
    (await first).cancel();
    service.close();
  });
  it('expires unknown and old tokens and frees capacity after expiry', async () => {
    let time = 0;
    const service = new AudioDownloadService({ transport, now: () => time, ttlMs: 100, maxTokens: 1 });
    const ticket = await service.issue(target, candidate());
    await expect(service.issue(target, candidate())).rejects.toMatchObject({ code: 'MUSIC_UNAVAILABLE' });
    time = 101;
    await expect(service.open(ticket.token)).rejects.toMatchObject({ code: 'DOWNLOAD_EXPIRED' });
    await expect(service.open('unknown')).rejects.toMatchObject({ code: 'DOWNLOAD_EXPIRED' });
    expect((await service.issue(target, candidate())).token).not.toBe(ticket.token);
    service.close();
  });
  it('rejects declared oversized responses before returning an attachment', async () => {
    const service = new AudioDownloadService({ transport, maxBytes: 100 });
    const ticket = await service.issue(target, candidate());
    await expect(service.open(ticket.token)).rejects.toMatchObject({ code: 'INVALID_AUDIO' });
    service.close();
  });
  it('counts bytes when Content-Length is absent', async () => {
    const service = new AudioDownloadService({ transport, maxBytes: 80_000 });
    const ticket = await service.issue(target, candidate('/unknown-length'));
    const transfer = await service.open(ticket.token);
    await expect(consume(transfer.stream)).rejects.toMatchObject({ code: 'INVALID_AUDIO' });
    service.close();
  });
  it('limits simultaneous streams and releases capacity when the client cancels', async () => {
    const service = new AudioDownloadService({ transport, maxStreams: 1 });
    const first = await service.issue(target, candidate());
    const second = await service.issue(target, candidate());
    const transfer = await service.open(first.token);
    await expect(service.open(second.token)).rejects.toMatchObject({ code: 'MUSIC_UNAVAILABLE' });
    transfer.cancel();
    const resumed = await service.open(second.token);
    expect(await consume(resumed.stream)).toEqual(audio);
    service.close();
  });
  it('aborts a blocked transfer on its total deadline', async () => {
    let calls = 0;
    const abort = vi.fn();
    const blockedTransport: AudioTransport = async () => {
      calls += 1;
      const stream = calls === 1 ? Readable.from([header]) : new Readable({ read() {} });
      if (calls > 1) stream.push(header);
      return { stream, statusCode: 200, headers: {}, finalUrl: 'https://example.com/audio', abort: () => { abort(); stream.destroy(); } };
    };
    const service = new AudioDownloadService({ transport: blockedTransport, totalTimeoutMs: 30 });
    const ticket = await service.issue(target, candidate());
    const transfer = await service.open(ticket.token);
    // After attachment headers, cancellation closes the stream rather than appending JSON.
    await expect(consume(transfer.stream)).rejects.toThrow();
    expect(abort).toHaveBeenCalled();
    service.close();
  });
  it('keeps large audio bounded and stops reading while the consumer is idle', async () => {
    let produced = 0;
    const largeTransport: AudioTransport = async () => {
      produced = 0;
      const stream = Readable.from((async function* () {
        yield header;
        for (let index = 0; index < 384; index += 1) {
          produced += 1;
          yield Buffer.alloc(64 * 1024, index % 255);
        }
      })(), { objectMode: false, highWaterMark: 64 * 1024 });
      return { stream, statusCode: 200, headers: {}, finalUrl: 'https://example.test/audio', abort: () => { stream.destroy(); } };
    };
    const service = new AudioDownloadService({ transport: largeTransport });
    const ticket = await service.issue(target, candidate());
    const transfer = await service.open(ticket.token);
    expect(produced).toBeLessThan(4);
    let bytes = 0;
    for await (const chunk of transfer.stream) bytes += Buffer.byteLength(chunk);
    expect(bytes).toBe(header.length + 384 * 64 * 1024);
    expect(produced).toBe(384);
    service.close();
  });
  it('sanitizes attachment paths and controls', () => {
    const filename = audioFilename({ ...target, title: '../a\\b\r\n坏歌', artists: ['../../'] }, 'flac');
    expect(filename).not.toMatch(/[\r\n/\\]/);
    expect(filename).not.toContain('..');
    expect(filename).toMatch(/\.flac$/);
  });
});
