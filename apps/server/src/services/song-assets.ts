import { MAX_MUSIC_PARSE_CONCURRENCY } from '@music-tool/shared';
import type { MusicDownloadTarget } from '@music-tool/shared';
import { AppError, musicUnavailable, upstreamError } from '../errors.js';
import { outboundStream } from '../sources/outbound.js';
import type { AudioTransport } from './audio-download.js';

export interface SongAsset {kind:'cover'|'lyrics';bytes:Buffer;contentType:string;extension:string;sourceId:string}
export interface SongAssetOptions {transport?:AudioTransport}
const missing=(kind?:'cover'|'lyrics'):AppError=>new AppError('ASSET_NOT_FOUND',kind==='cover'?'该歌曲暂无可用封面':kind==='lyrics'?'该歌曲暂无可用歌词':'该歌曲暂无可用资源');
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw upstreamError('歌曲资源服务返回无效数据');return v as Record<string,unknown>;}
function child(v:unknown):Record<string,unknown>|undefined{return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:undefined;}
export function validLyrics(text:string):boolean {
 return !!text.trim() && !/^\s*</.test(text) && !text.includes('\ufffd');
}
export function imageFormat(b:Buffer):string|undefined {
 if(b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255)return 'jpg';
 if(b.length>=8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png';
 if(b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'webp';
 if(b.length>=6&&/^GIF8[79]a$/.test(b.toString('ascii',0,6)))return 'gif';
 return undefined;
}
/** Exact original-platform assets, independent of audio resolution. */
export class SongAssetService {
 private closed=false;
 private readonly active=new Set<AbortController>();
 private readonly transport:AudioTransport;
 constructor(options:SongAssetOptions={}){this.transport=options.transport??outboundStream;}
 close():void{this.closed=true;for(const c of this.active)c.abort();this.active.clear();}
 private async fetch(url:string,signal:AbortSignal,max:number,referer:string):Promise<Buffer>{
  if(signal.aborted)throw musicUnavailable();
  const work=this.transport({url,signal,timeoutMs:10000,maxRedirects:4,headers:{Referer:referer,'User-Agent':'Mozilla/5.0','Accept-Encoding':'identity'}});
  void work.then(r=>{if(signal.aborted)r.abort();}).catch(()=>undefined);
  const race=<T>(p:Promise<T>):Promise<T>=>new Promise((resolve,reject)=>{const abort=():void=>reject(musicUnavailable('asset cancelled'));if(signal.aborted){void p.catch(()=>undefined);abort();return;}signal.addEventListener('abort',abort,{once:true});p.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});
  const r=await race(work);const abort=():void=>r.abort();signal.addEventListener('abort',abort,{once:true});
  try{
   if(r.statusCode===404)throw missing();
   if(r.statusCode!==200)throw upstreamError('歌曲资源服务暂时不可用');
   const chunks:Buffer[]=[];let n=0;const iterator=r.stream[Symbol.asyncIterator]();
   const declared=Number(r.headers['content-length']);
   if(Number.isFinite(declared)&&declared>max)throw upstreamError('歌曲资源超过大小限制');
   for(;;){const part=await race(iterator.next());if(part.done)break;const b=Buffer.from(part.value);n+=b.length;if(n>max)throw upstreamError('歌曲资源超过大小限制');chunks.push(b);}
   if(Number.isFinite(declared)&&declared>0&&n!==declared)throw upstreamError('歌曲资源响应被截断');
   return Buffer.concat(chunks,n);
  }finally{signal.removeEventListener('abort',abort);r.abort();}
 }
 async resolve(target:MusicDownloadTarget,kind:'cover'|'lyrics',options:{signal?:AbortSignal}={}):Promise<SongAsset>{
  if(this.closed||options.signal?.aborted||this.active.size>=MAX_MUSIC_PARSE_CONCURRENCY)throw musicUnavailable();
  const controller=new AbortController();this.active.add(controller);
  const signal=options.signal?AbortSignal.any([options.signal,controller.signal]):controller.signal;
  const timer=setTimeout(()=>controller.abort(),30000);
  const qq=target.platform==='qq';const referer=qq?'https://y.qq.com/':'https://music.163.com/';
  const json=async(url:string):Promise<Record<string,unknown>>=>{const bytes=await this.fetch(url,signal,1024*1024,referer);try{return object(JSON.parse(bytes.toString('utf8')));}catch{throw upstreamError('歌曲资源服务返回无效数据');}};
  try{
   let bytes:Buffer;let extension:string;let contentType:string;
   if(kind==='lyrics'){
    const p=await json(qq?`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(target.songId)}&format=json&nobase64=1`:`https://music.163.com/api/song/lyric?id=${encodeURIComponent(target.songId)}&lv=-1&kv=-1&tv=-1&rv=-1`);
    if((qq?p.code!==0:p.code!==200))throw missing(kind);
    const lyric=qq?p.lyric:child(p.lrc)?.lyric;
    if(typeof lyric!=='string'||!validLyrics(lyric)||p.nolyric||p.uncollected)throw missing(kind);
    bytes=Buffer.from(lyric,'utf8');if(bytes.length>1024*1024)throw upstreamError('歌词超过大小限制');
    extension=/\[\d{1,3}:\d{2}(?:[.:]\d+)?\]/.test(lyric)?'lrc':'txt';contentType='text/plain; charset=utf-8';
   }else{
    let url:string;
    if(qq){
      const p=await json(`https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid=${encodeURIComponent(target.songId)}&format=json`);
      const song=child(Array.isArray(p.data)?p.data[0]:undefined);const albumMid=child(song?.album)?.mid;
      if(p.code!==0||song?.mid!==target.songId||typeof albumMid!=='string'||!(/^[a-zA-Z0-9]+$/).test(albumMid))throw missing(kind);
      url=`https://y.gtimg.cn/music/photo_new/T002R800x800M000${albumMid}.jpg`;
    }else{
      const p=await json(`https://music.163.com/api/song/detail/?id=${encodeURIComponent(target.songId)}&ids=${encodeURIComponent(JSON.stringify([target.songId]))}`);
      const song=Array.isArray(p.songs)?p.songs.map(child).find(s=>s&&String(s.id)===target.songId):undefined;
      const pic=child(song?.album)?.picUrl??child(song?.al)?.picUrl;
      if(p.code!==200||typeof pic!=='string'||!pic.trim())throw missing(kind);url=pic.trim();
      const u=new URL(url);if(u.protocol!=='https:'||!/(^|\.)music\.126\.net$/.test(u.hostname)||u.username||u.password)throw missing(kind);
    }
    bytes=await this.fetch(url,signal,10*1024*1024,referer);const format=imageFormat(bytes);if(!format)throw upstreamError('歌曲封面不是有效图片');extension=format;contentType=`image/${format==='jpg'?'jpeg':format}`;
   }
   if(signal.aborted||this.closed)throw musicUnavailable();
   return {kind,bytes,extension,contentType,sourceId:qq?'platform-qq':'platform-netease'};
  }catch(error){if(error instanceof AppError)throw error;throw upstreamError('无法获取歌曲资源，请稍后重试');}
  finally{clearTimeout(timer);controller.abort();this.active.delete(controller);}
 }
}
