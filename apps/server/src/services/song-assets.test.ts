import {Readable} from 'node:stream';
import {describe,it,expect} from 'vitest';
import {SongAssetService} from './song-assets.js';
import type {AudioTransport} from './audio-download.js';
const target={platform:'qq' as const,songId:'MID',title:'歌',artists:[],album:'',duration:1};
function fake(values:unknown[]):AudioTransport{let i=0;return async options=>{const value=values[i++];const bytes=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value));const stream=Readable.from([bytes]);return {stream,statusCode:200,headers:{},finalUrl:options.url,abort:()=>stream.destroy()};};}
describe('asset twenty-request admission',()=>{
 it('admits twenty blocked resource requests and rejects twenty-first; close cancels all',async()=>{
  const signals:AbortSignal[]=[];
  const s=new SongAssetService({transport:async options=>{signals.push(options.signal!);return new Promise(()=>{});}});
  const requests=Array.from({length:20},()=>s.resolve(target,'lyrics').catch(e=>e));
  expect(signals).toHaveLength(20);
  await expect(s.resolve(target,'lyrics')).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  s.close();await Promise.all(requests);expect(signals.every(s=>s.aborted)).toBe(true);
 });
});

describe('exact platform song assets',()=>{
 it('uses exact QQ mid and verified album mid, not client metadata',async()=>{
  const jpg=Buffer.from([255,216,255,224,1,2]);const urls:string[]=[];const t=fake([{code:0,data:[{mid:'MID',album:{mid:'ALBUM'}}]},jpg]);
  const s=new SongAssetService({transport:options=>{urls.push(options.url);return t(options);}});
  const asset=await s.resolve({...target,metadata:{coverUrl:'http://127.0.0.1/private'}},'cover');expect(asset.bytes).toEqual(jpg);expect(asset.extension).toBe('jpg');expect(urls[1]).toContain('M000ALBUM.jpg');s.close();
 });
 it.each([['[00:01.00]中文','lrc'],['没有时间轴','txt']])('preserves UTF8 lyric %s as %s',async(lyric,ext)=>{
  const s=new SongAssetService({transport:fake([{code:0,lyric}])});const a=await s.resolve(target,'lyrics');expect(a.extension).toBe(ext);expect(a.bytes.toString()).toBe(lyric);s.close();
 });
 it('fetches exact NetEase id and lyric independently of audio',async()=>{
  const s=new SongAssetService({transport:fake([{code:200,lrc:{lyric:'[00:00]原文'}}])});const a=await s.resolve({...target,platform:'netease',songId:'347230'},'lyrics');expect(a.sourceId).toBe('platform-netease');s.close();
 });
 it.each(['','   ',undefined])('maps missing NetEase picUrl %s to ASSET_NOT_FOUND/404',async picUrl=>{
  const s=new SongAssetService({transport:fake([{code:200,songs:[{id:347230,album:{picUrl}}]}])});
  await expect(s.resolve({...target,platform:'netease',songId:'347230'},'cover')).rejects.toMatchObject({code:'ASSET_NOT_FOUND',statusCode:404});s.close();
 });
 it('rejects missing lyrics and wrong song identity',async()=>{
  for(const [kind,value]of [['lyrics',{code:0,lyric:''}],['cover',{code:0,data:[{mid:'OTHER',album:{mid:'X'}}]}]]as const){const s=new SongAssetService({transport:fake([value])});await expect(s.resolve(target,kind)).rejects.toMatchObject({code:'ASSET_NOT_FOUND'});s.close();}
 });
 it('rejects forged images and strict oversize instead of truncating',async()=>{
  for(const bytes of [Buffer.from('<svg>not a cover</svg>'),Buffer.alloc(10*1024*1024+1)]){const s=new SongAssetService({transport:fake([{code:0,data:[{mid:'MID',album:{mid:'ALBUM'}}]},bytes])});await expect(s.resolve(target,'cover')).rejects.toMatchObject({code:'UPSTREAM_ERROR'});s.close();}
 });
 it.each([null,[],42,'broken'])('rejects malformed root JSON %s',async value=>{const s=new SongAssetService({transport:fake([value])});await expect(s.resolve(target,'lyrics')).rejects.toMatchObject({code:'UPSTREAM_ERROR'});s.close();});
 it('rejects truncated declared response and interrupted unknown-length response',async()=>{
  for(const truncated of [true,false]){
   const s=new SongAssetService({transport:async options=>{const stream=truncated?Readable.from([Buffer.from('{}')]):Readable.from((async function*(){yield Buffer.from('{');throw Error('network closed');})());return {stream,statusCode:200,headers:truncated?{'content-length':'100'}:{},finalUrl:options.url,abort:()=>stream.destroy()};}});
   await expect(s.resolve(target,'lyrics')).rejects.toMatchObject({code:'UPSTREAM_ERROR'});s.close();
  }
 });
 it('aborts pending transport on caller cancellation and close',async()=>{
  let observed:AbortSignal|undefined;const s=new SongAssetService({transport:async options=>{observed=options.signal;return new Promise(()=>{});}});const c=new AbortController();const p=expect(s.resolve(target,'lyrics',{signal:c.signal})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});c.abort();await p;expect(observed?.aborted).toBe(true);s.close();await expect(s.resolve(target,'lyrics')).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
 });
});
