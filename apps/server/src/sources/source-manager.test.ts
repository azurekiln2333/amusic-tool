import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {describe,it,expect,vi,afterEach,beforeAll,afterAll} from 'vitest';
import {SOURCE_MANIFEST} from './manifest.js';
import {SourceManager} from './source-manager.js';
import type {GuestFactory} from './host.js';
const target={platform:'qq' as const,songId:'MID',title:'x',artists:[],album:'',duration:1};
let sourcesDir:string;
beforeAll(()=>{
 sourcesDir=mkdtempSync(join(tmpdir(),'music-tool-manager-test-sources-'));
 // Guest behavior is mocked below; these files only satisfy the local registry.
 for(const entry of SOURCE_MANIFEST){
  const path=join(sourcesDir,entry.relativePath);
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,`/* Synthetic test fixture: ${entry.id} */`,'utf8');
 }
});
afterAll(()=>{
 if(!sourcesDir)return;
 expect(dirname(realpathSync(sourcesDir))).toBe(realpathSync(tmpdir()));
 rmSync(sourcesDir,{recursive:true,force:true});
});
describe('absolute deadline and caller cancellation',()=>{
 afterEach(()=>vi.useRealTimers());
 const pref={sourceId:'src-01',quality:'320k' as const};
 const ready={ok:true,sources:{sources:{tx:{actions:['musicUrl'],qualitys:['320k']}}}};
 const never=<T>():Promise<T>=>new Promise(()=>{});
 const tick=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
 it('deadline covers first registry initialization and closes active guests',async()=>{
  vi.useFakeTimers();let closed=0;
  const m=new SourceManager({sourcesDir,limits:{totalResolveBudgetMs:50},guestFactory:async()=>({init:()=>never(),resolve:()=>never(),close:()=>closed++})});
  const result=expect(m.resolve(target,pref)).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  await tick();await vi.advanceTimersByTimeAsync(50);await result;
  expect(closed).toBeGreaterThan(0);await m.close();
 });
 it('cancellation rejects during queue wait without starting another guest',async()=>{
  vi.useFakeTimers();let resolves=0;
  const m=new SourceManager({sourcesDir,guestFactory:async()=>({init:async()=>ready,resolve:()=>{resolves++;return never();},close:()=>{}})});
  await m.ensureInitialized();
  const firstController=new AbortController();
  const first=expect(m.resolve(target,pref,{signal:firstController.signal})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  await tick();
  const secondController=new AbortController();
  const second=expect(m.resolve(target,pref,{signal:secondController.signal})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  secondController.abort();await second;expect(resolves).toBe(1);
  firstController.abort();await first;await m.close();
 });
 it('queue wait consumes the same absolute budget',async()=>{
  vi.useFakeTimers();let resolves=0;
  const queuePref={sourceId:'src-01',quality:'128k' as const};
  const queueReady={ok:true,sources:{sources:{tx:{actions:['musicUrl'],qualitys:['128k']}}}};
  const m=new SourceManager({sourcesDir,limits:{totalResolveBudgetMs:100,maxSourceProcesses:1},guestFactory:async()=>({init:async()=>queueReady,resolve:()=>{resolves++;return never();},close:()=>{}})});
  await m.ensureInitialized();
  const first=expect(m.resolve(target,queuePref)).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  await tick();
  const second=expect(m.resolve(target,queuePref)).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  await vi.advanceTimersByTimeAsync(100);await first;await second;
  expect(resolves).toBe(1);await m.close();
 });
 it('passes cancellation to inspector and rejects even if inspector ignores abort',async()=>{
  vi.useFakeTimers();let inspected:AbortSignal|undefined;
  const m=new SourceManager({sourcesDir,limits:{totalResolveBudgetMs:40},guestFactory:async()=>({init:async()=>ready,resolve:async()=>({ok:true,result:{url:'https://example.com/audio'}}),close:()=>{}}),inspect:input=>{inspected=input.signal;return never();}});
  await m.ensureInitialized();
  const result=expect(m.resolve(target,pref)).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  await tick();expect(inspected?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(40);await result;expect(inspected?.aborted).toBe(true);await m.close();
 });
 it('closes a factory result arriving after caller cancellation',async()=>{
  let complete:((g:Awaited<ReturnType<GuestFactory>>)=>void)|undefined;
  let closed=0;
  const m=new SourceManager({sourcesDir,guestFactory:()=>new Promise(resolve=>{complete=resolve;})});
  const controller=new AbortController();
  const result=expect(m.resolve(target,pref,{signal:controller.signal})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  await tick();controller.abort();await result;
  complete?.({init:async()=>ready,resolve:()=>never(),close:()=>closed++});
  await tick();expect(closed).toBeGreaterThan(0);await m.close();
 });
 it('eviction removes stale activeGuests entries',async()=>{
  const counts:number[]=[];let seq=0;
  const m=new SourceManager({sourcesDir,limits:{maxSourceProcesses:1},guestFactory:async()=>{const index=seq++;counts[index]=0;return {init:async()=>ready,resolve:async()=>({ok:true,result:{url:'https://example.com/audio'}}),close:()=>{counts[index]=(counts[index]??0)+1;}}},inspect:async()=>({format:'mp3'})});
  await m.ensureInitialized();
  const first=seq;
  await m.resolve(target,pref);
  await m.resolve(target,{...pref,sourceId:'src-02'});
  await m.close();
  expect(counts[first]).toBe(1);expect(counts[first+1]).toBe(1);
 });
 it('marks declarations without usable musicUrl/quality as unsupported',async()=>{
  const m=new SourceManager({sourcesDir,guestFactory:async()=>({init:async()=>({ok:true,sources:{sources:{tx:{actions:[],qualitys:['flac']},wy:{actions:['musicUrl'],qualitys:[]}}}}),resolve:()=>never(),close:()=>{}})});
  const infos=await m.listSources();expect(infos.filter(i=>i.status==='ready')).toHaveLength(0);await m.close();
 });
});

describe('ten independent same-source leases',()=>{
 const ready={ok:true,sources:{sources:{tx:{actions:['musicUrl'],qualitys:['128k']}}}};
 const pref={sourceId:'src-01',quality:'128k' as const};
 const tick=async()=>{for(let i=0;i<120;i++)await Promise.resolve();};
 it('twenty same-source leases are active; twenty-first waits and cancellation is isolated',async()=>{
  let active=0,peak=0;const done:Array<()=>void>=[];const closed:number[]=[];let seq=0;
  const m=new SourceManager({sourcesDir,guestFactory:async()=>{const id=seq++;closed[id]=0;let running=false;return {init:async()=>ready,resolve:()=>{running=true;active++;peak=Math.max(peak,active);return new Promise(resolve=>done.push(()=>{if(running){running=false;active--;}resolve({ok:true,result:{url:'https://example.test/audio'}});}));},close:()=>{closed[id]=(closed[id]??0)+1;if(running){running=false;active--;}}};},inspect:async()=>({format:'mp3'})});
  await m.ensureInitialized();const controls=Array.from({length:21},()=>new AbortController());const jobs=controls.map(c=>m.resolve(target,pref,{signal:c.signal}).then(()=>true,()=>false));await tick();expect(active).toBe(20);expect(peak).toBe(20);
  controls[20]!.abort();await tick();expect(active).toBe(20);controls[0]!.abort();await tick();expect(active).toBe(19);
  done.forEach(f=>f());const results=await Promise.all(jobs);expect(results.filter(Boolean)).toHaveLength(19);await m.close();expect(active).toBe(0);expect(closed.every(n=>n===1)).toBe(true);
 });
 it('reaches ten actual blocked resolves; eleventh waits, cancellation isolates and close releases all',async()=>{
  let active=0,peak=0,created=0;const complete:Array<()=>void>=[];let closed=0;
  const m=new SourceManager({sourcesDir,limits:{maxSourceProcesses:10},guestFactory:async()=>{created++;let running=false;let done:(()=>void)|undefined;return {init:async()=>ready,resolve:()=>{running=true;active++;peak=Math.max(peak,active);return new Promise(resolve=>{done=()=>{if(running){running=false;active--;}resolve({ok:true,result:{url:'https://example.com/audio'}});};complete.push(done);});},close:()=>{closed++;if(running){running=false;active--;}done?.();}};},inspect:async()=>({format:'mp3'})});
  await m.ensureInitialized();const before=created;
  const controllers=Array.from({length:11},()=>new AbortController());
  const jobs=controllers.map(c=>m.resolve(target,pref,{signal:c.signal}).then(()=>true,()=>false));
  await tick();expect(active).toBe(10);expect(peak).toBe(10);expect(created-before).toBe(10);
  controllers[10]!.abort();await tick();expect(active).toBe(10);expect(created-before).toBe(10);
  controllers[0]!.abort();await tick();expect(active).toBe(9);
  for(const finish of complete)finish();
  const results=await Promise.all(jobs);expect(results.filter(Boolean)).toHaveLength(9);expect(peak).toBe(10);
  await m.close();expect(active).toBe(0);expect(closed).toBe(created);
 });
 it('closes all active leases and settles capacity waiters on shutdown',async()=>{
  let active=0;const closes:number[]=[];let id=0;
  const m=new SourceManager({sourcesDir,limits:{maxSourceProcesses:10},guestFactory:async()=>{const index=id++;closes[index]=0;let running=false;return {init:async()=>ready,resolve:()=>{running=true;active++;return new Promise(()=>{});},close:()=>{closes[index]=(closes[index]??0)+1;if(running){running=false;active--;}}};}});
  await m.ensureInitialized();const jobs=Array.from({length:11},()=>m.resolve(target,pref).catch(()=>null));await tick();expect(active).toBe(10);
  await m.close();await Promise.all(jobs);expect(active).toBe(0);expect(closes.every(n=>n===1)).toBe(true);
 });
 it('waiting eleventh request times out without cancelling ten owners',async()=>{
  vi.useFakeTimers();
  try{
   let entered=0;
   const m=new SourceManager({sourcesDir,limits:{maxSourceProcesses:10,totalResolveBudgetMs:1000,resolveTimeoutMs:1000},guestFactory:async()=>({init:async()=>ready,resolve:()=>{entered++;return new Promise(()=>{});},close:()=>{}})});
   await m.ensureInitialized();const owners=Array.from({length:10},()=>m.resolve(target,pref).catch(()=>null));await tick();expect(entered).toBe(10);
   // Give only the waiter an already-near deadline through the injected application clock.
   const waiter=m.resolve(target,pref).catch(()=>null);await tick();expect(entered).toBe(10);
   await vi.advanceTimersByTimeAsync(1000);await waiter;await Promise.all(owners);expect(entered).toBe(10);await m.close();
  }finally{vi.useRealTimers();}
 });
 it('immediate retry waits out an aborted initialization generation and starts fresh',async()=>{
  let phase=false,created=0;
  const m=new SourceManager({sourcesDir,guestFactory:async()=>{created++;return {init:()=>phase?Promise.resolve(ready):new Promise(()=>{}),resolve:async()=>({ok:true,result:{url:'https://example.com/audio'}}),close:()=>{}};},inspect:async()=>({format:'mp3'})});
  const c=new AbortController();const first=m.resolve(target,pref,{signal:c.signal}).catch(()=>null);await tick();const before=created;
  phase=true;c.abort();await first;
  expect((await m.resolve(target,pref)).sourceId).toBe('src-01');expect(created).toBeGreaterThan(before);await m.close();
 });
 it('close during aborted generation forbids any retry restart',async()=>{
  let created=0;
  const m=new SourceManager({sourcesDir,guestFactory:async()=>{created++;return {init:()=>new Promise(()=>{}),resolve:()=>new Promise(()=>{}),close:()=>{}};}});
  const c=new AbortController();const first=m.resolve(target,pref,{signal:c.signal}).catch(()=>null);await tick();c.abort();await first;const before=created;
  await m.close();await expect(m.resolve(target,pref)).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});await tick();expect(created).toBe(before);
 });
 it('a cancelled cold-start caller does not abort the other initialization waiters',async()=>{
  const initResolvers:Array<()=>void>=[];let phase=true;let closed=0;
  const m=new SourceManager({sourcesDir,guestFactory:async()=>({init:()=>phase?new Promise(resolve=>initResolvers.push(()=>resolve(ready))):Promise.resolve(ready),resolve:async()=>({ok:true,result:{url:'https://example.com/audio'}}),close:()=>closed++}),inspect:async()=>({format:'mp3'})});
  const a=new AbortController();const first=m.resolve(target,pref,{signal:a.signal}).catch(()=>null);
  const second=m.resolve(target,pref);await tick();a.abort();await first;
  expect(closed).toBe(0);phase=false;for(const finish of initResolvers)finish();
  expect((await second).sourceId).toBe('src-01');await m.close();
 });
});

describe('SourceManager lifecycle',()=>{
 it('lists all 16 and runs same-source requests on distinct leases',async()=>{
  let active=0,max=0,closed=0;
  const factory:GuestFactory=async()=>({init:async()=>({ok:true,sources:{sources:{tx:{actions:['musicUrl'],qualitys:['320k']}}}}),resolve:async()=>{active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,5));active--;return {ok:true,result:{url:'https://example.com/audio'}}},close:()=>{closed++}});
  const m=new SourceManager({sourcesDir,guestFactory:factory,inspect:async()=>({format:'mp3'})});
  try{
   expect(await m.listSources()).toHaveLength(16);
   const r=await Promise.all([m.resolve(target,{sourceId:'src-01',quality:'320k'}),m.resolve(target,{sourceId:'src-01',quality:'320k'})]);
   expect(r).toHaveLength(2);expect(max).toBe(2);
  }finally{await m.close();}
  expect(closed).toBeGreaterThan(0);
  await expect(m.resolve(target,{sourceId:'auto',quality:'auto'})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
 });
 it('disabled manager does not start guests',async()=>{
  const m=new SourceManager({sourcesDir,enabled:false,guestFactory:async()=>{throw Error('should not run')}});
  expect(await m.listSources()).toHaveLength(16);await m.close();
 });
});
