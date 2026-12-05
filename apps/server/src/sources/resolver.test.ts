import { describe,it,expect,vi } from 'vitest';
import { resolveCandidate, AutomaticSourceHealth, SuccessfulSourcePreference } from './resolver.js';
import { mergeLimits } from './limits.js';
import type { SourceRecord } from './registry.js';
const record=(id:string):SourceRecord=>({manifest:{id,relativePath:'',fallbackName:id,fallbackVersion:'1',pausedByDefault:false},filePath:'',script:'',sha256:null,result:{name:id,version:'1',state:'ready',capabilities:{qq:{actions:['musicUrl'],qualities:['flac','320k']}}}});
const target={platform:'qq' as const,songId:'MID',title:'x',artists:[],album:'',duration:1};
describe('bounded automatic health and soft timeout',()=>{
 it('two different failed songs cool a bad source; expiry/manual/isolation/reset are bounded',async()=>{
  const health=new AutomaticSourceHealth();let now=0;const calls:string[]=[];
  const records=[record('src-01'),record('src-02')];for(const r of records)r.result.capabilities.qq!.qualities=['128k'];
  const deps={records,health,limits:mergeLimits(),now:()=>now,inspect:async()=>({format:'mp3'}),resolveOnce:async(r:SourceRecord,_p:unknown,_q:unknown,o?:{onAttempt?:()=>void})=>{o?.onAttempt?.();calls.push(r.manifest.id);return {ok:r.manifest.id==='src-02',result:{url:'https://example.test/audio'}};}};
  for(const songId of ['ONE','TWO','THREE'])await resolveCandidate({...target,songId},{sourceId:'auto',quality:'128k'},deps);
  expect(calls).toEqual(['src-01','src-02','src-01','src-02','src-02']);
  expect(health.cooling('qq','128k','src-01',now)).toBe(true);expect(health.cooling('netease','128k','src-01',now)).toBe(false);expect(health.cooling('qq','flac','src-01',now)).toBe(false);
  calls.length=0;await expect(resolveCandidate({...target,songId:'MANUAL'},{sourceId:'src-01',quality:'128k'},deps)).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});expect(calls).toEqual(['src-01']);
  now=30001;expect(health.cooling('qq','128k','src-01',now)).toBe(false);
  health.success('qq','128k','src-01');health.failure('qq','128k','src-01','AFTER',now);expect(health.cooling('qq','128k','src-01',now)).toBe(false);
 });
 it('repeated same song is not two independent failures; all cooling keeps a bounded probe',async()=>{
  const health=new AutomaticSourceHealth();health.failure('qq','128k','src-01','ONE',0);health.failure('qq','128k','src-01','ONE',0);expect(health.cooling('qq','128k','src-01',0)).toBe(false);
  health.failure('qq','128k','src-01','TWO',0);const r=record('src-01');r.result.capabilities.qq!.qualities=['128k'];let attempts=0;
  const result=await resolveCandidate({...target,songId:'THREE'},{sourceId:'auto',quality:'128k'},{records:[r],health,limits:mergeLimits(),now:()=>0,inspect:async()=>({format:'mp3'}),resolveOnce:async()=>{attempts++;return {ok:true,result:{url:'https://example.test/audio'}};}});
  expect(result.sourceId).toBe('src-01');expect(attempts).toBe(1);expect(health.cooling('qq','128k','src-01',0)).toBe(false);
 });
 it('does not count pure capacity waiting or global deadlines as health failures',async()=>{
  const health=new AutomaticSourceHealth();const r=record('src-01');r.result.capabilities.qq!.qualities=['128k'];
  for(const songId of ['QUEUE1','QUEUE2'])await expect(resolveCandidate({...target,songId},{sourceId:'auto',quality:'128k'},{records:[r],health,limits:mergeLimits(),now:()=>0,inspect:async()=>({format:'mp3'}),resolveOnce:async()=>({ok:false,error:'capacity wait aborted before permit'})})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  expect(health.cooling('qq','128k','src-01',0)).toBe(false);
  for(const songId of ['GLOBAL1','GLOBAL2']){let now=0;await expect(resolveCandidate({...target,songId},{sourceId:'auto',quality:'128k'},{records:[r],health,limits:mergeLimits({totalResolveBudgetMs:10}),now:()=>now,inspect:async()=>({format:'mp3'}),resolveOnce:async(_r,_p,_q,o)=>{o?.onAttempt?.();now=11;return {ok:false};}})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});}
  expect(health.cooling('qq','128k','src-01',0)).toBe(false);
 });
 it('swaps a slow automatic candidate within5s and cancellation does not poison health',async()=>{
  vi.useFakeTimers();try{
   const health=new AutomaticSourceHealth();const records=[record('src-01'),record('src-02')];for(const r of records)r.result.capabilities.qq!.qualities=['128k'];const signals:AbortSignal[]=[];
   const deps={records,health,limits:mergeLimits(),now:Date.now,inspect:async()=>({format:'mp3'}),resolveOnce:async(r:SourceRecord,_p:unknown,_q:unknown,o?:{signal:AbortSignal;onAttempt?:()=>void})=>{o?.onAttempt?.();signals.push(o!.signal);if(r.manifest.id==='src-01')return await new Promise<{ok:boolean;result?:unknown}>(()=>{});return {ok:true,result:{url:'https://example.test/audio'}};}};
   const work=resolveCandidate(target,{sourceId:'auto',quality:'128k'},deps);await vi.advanceTimersByTimeAsync(5001);expect((await work).sourceId).toBe('src-02');expect(signals[0]?.aborted).toBe(true);
   const c=new AbortController();const cancelled=expect(resolveCandidate({...target,songId:'CANCEL'},{sourceId:'auto',quality:'128k'},{...deps,signal:c.signal})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});await Promise.resolve();c.abort();await cancelled;expect(health.cooling('qq','128k','src-01',Date.now())).toBe(false);
  }finally{vi.useRealTimers();}
 });
});

describe('successful source preference',()=>{
 it('retains ordinary quota1 flac fallback when remembered b fails',async()=>{
  const records=[record('a'),record('b'),record('c')];
  for(const withHistory of [false,true]){
   const cache=new SuccessfulSourcePreference();if(withHistory)cache.success('qq','flac','b');const calls:string[]=[];
   const result=await resolveCandidate(target,{sourceId:'auto',quality:'flac'},{records,sourcePreference:cache,limits:mergeLimits({maxCandidates:4}),now:Date.now,inspect:async()=>({format:'flac'}),resolveOnce:async(r,_p,q)=>{calls.push(`${r.manifest.id}:${q}`);return {ok:r.manifest.id==='c',result:{url:'https://example.test/audio'}};}});
   expect(result.sourceId).toBe('c');expect(result.requestedQuality).toBe('flac');expect(calls).toEqual(withHistory?['b:flac','c:flac']:['c:flac']);expect(calls.length).toBeLessThanOrEqual(4);
  }
 });
 it('ignores extra history when tight budget must reserve all lower tiers',async()=>{
  const records=[record('a'),record('b'),record('c')];for(const r of records)r.result.capabilities.qq!.qualities=['flac24bit','flac','320k','128k'];
  const cache=new SuccessfulSourcePreference();cache.success('qq','flac24bit','b');const calls:string[]=[];
  const result=await resolveCandidate(target,{sourceId:'auto',quality:'auto'},{records,sourcePreference:cache,limits:mergeLimits({maxCandidates:4}),now:Date.now,inspect:async()=>({format:'mp3'}),resolveOnce:async(r,_p,q)=>{calls.push(`${r.manifest.id}:${q}`);return {ok:q==='128k'&&r.manifest.id==='c',result:{url:'https://example.test/audio'}};}});
  expect(result.requestedQuality).toBe('128k');expect(calls).toEqual(['c:flac24bit','c:flac','c:320k','c:128k']);
 });
 it.each(['absent','paused','no-action','no-quality'])('deletes matching ineligible history: %s',async mode=>{
  const a=record('a'),c=record('c');if(mode==='paused')a.result.state='paused';if(mode==='no-action')a.result.capabilities.qq!.actions=[];if(mode==='no-quality')a.result.capabilities.qq!.qualities=[];
  const cache=new SuccessfulSourcePreference();cache.success('qq','flac','a');
  await expect(resolveCandidate(target,{sourceId:'auto',quality:'flac'},{records:mode==='absent'?[c]:[a,c],sourcePreference:cache,limits:mergeLimits(),now:Date.now,inspect:async()=>({format:'flac'}),resolveOnce:async()=>({ok:false})})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  expect(cache.get('qq','flac')).toBeUndefined();
 });
 it('old source failure cannot delete a newer concurrent source preference',async()=>{
  const cache=new SuccessfulSourcePreference();cache.success('qq','flac','b');
  await expect(resolveCandidate(target,{sourceId:'auto',quality:'flac'},{records:[record('a'),record('b'),record('c')],sourcePreference:cache,limits:mergeLimits(),now:Date.now,inspect:async()=>({format:'flac'}),resolveOnce:async r=>{if(r.manifest.id==='b')cache.success('qq','flac','new-success');return {ok:false};}})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  expect(cache.get('qq','flac')).toBe('new-success');
 });
 it('reduces later attempts, forgets failed preferred source and falls back',async()=>{
  const cache=new SuccessfulSourcePreference();const calls:string[]=[];let failing=false;
  const deps={records:[record('a'),record('b'),record('c')],sourcePreference:cache,limits:mergeLimits(),now:Date.now,inspect:async()=>({format:'flac'}),resolveOnce:async(r:SourceRecord)=>{calls.push(r.manifest.id);return {ok:r.manifest.id===(failing?'c':'b'),result:{url:'https://example.test/audio'}};}};
  await resolveCandidate(target,{sourceId:'auto',quality:'flac'},deps);expect(calls).toEqual(['a','b']);
  calls.length=0;await resolveCandidate(target,{sourceId:'auto',quality:'flac'},deps);expect(calls).toEqual(['b']);
  failing=true;calls.length=0;const r=await resolveCandidate(target,{sourceId:'auto',quality:'flac'},deps);expect(calls[0]).toBe('b');expect(r.sourceId).toBe('c');expect(cache.get('qq','flac')).toBe('c');
 });
 it('never promotes lower-quality history or changes manual selection',async()=>{
  const cache=new SuccessfulSourcePreference();cache.success('qq','128k','b');cache.success('qq','flac','b');const calls:string[]=[];
  const deps={records:[record('a'),record('b')],sourcePreference:cache,limits:mergeLimits(),now:Date.now,inspect:async()=>({format:'flac'}),resolveOnce:async(r:SourceRecord,_p:unknown,q:string)=>{calls.push(r.manifest.id+':'+q);return {ok:true,result:{url:'https://example.test/audio'}};}};
  await resolveCandidate(target,{sourceId:'auto',quality:'auto'},deps);expect(calls).toEqual(['b:flac']);
  calls.length=0;await resolveCandidate(target,{sourceId:'a',quality:'flac'},deps);expect(calls).toEqual(['a:flac']);expect(cache.get('qq','flac')).toBe('b');
  expect(cache.get('netease','flac')).toBeUndefined();
 });
 it('includes preferred source in a sampled quota and rejects cancelled results',async()=>{
  const cache=new SuccessfulSourcePreference();cache.success('qq','flac','src-7');
  const records=Array.from({length:15},(_,i)=>record('src-'+i));const calls:string[]=[];
  const deps={records,sourcePreference:cache,limits:mergeLimits({maxCandidates:4}),now:Date.now,inspect:async()=>({format:'flac'}),resolveOnce:async(r:SourceRecord)=>{calls.push(r.manifest.id);return {ok:true,result:{url:'https://example.test/audio'}};}};
  await resolveCandidate(target,{sourceId:'auto',quality:'flac'},deps);expect(calls).toEqual(['src-7']);
  const c=new AbortController();c.abort();await expect(resolveCandidate(target,{sourceId:'auto',quality:'flac'},{...deps,signal:c.signal})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});expect(cache.get('qq','flac')).toBe('src-7');
 });
});

describe('quality-first candidate validation',()=>{
 it('rejects inspect success returned after the global clock deadline',async()=>{
  let now=0;let signal:AbortSignal|undefined;
  const r=record('a');r.result.capabilities.qq!.qualities=['128k'];
  await expect(resolveCandidate(target,{sourceId:'auto',quality:'128k'},{records:[r],limits:mergeLimits({totalResolveBudgetMs:10}),now:()=>now,resolveOnce:async()=>({ok:true,result:{url:'https://example.com/audio'}}),inspect:async input=>{signal=input.signal;now=40;return {format:'mp3'};}})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  expect(signal?.aborted).toBe(true);
 });
 it('discards inspect result past the tier deadline and proceeds to a lower tier',async()=>{
  let now=0;const types:string[]=[];const signals:AbortSignal[]=[];
  const r=record('a');r.result.capabilities.qq!.qualities=['flac24bit','128k'];
  const result=await resolveCandidate(target,{sourceId:'auto',quality:'auto'},{records:[r],limits:mergeLimits({totalResolveBudgetMs:100}),now:()=>now,resolveOnce:async(_r,p)=>{types.push((p as {info:{type:string}}).info.type);return {ok:true,result:{url:'https://example.com/audio'}};},inspect:async input=>{signals.push(input.signal!);if(types.length===1){now=30;return {format:'flac'};}return {format:'mp3'};}});
  expect(result.requestedQuality).toBe('128k');expect(types).toEqual(['flac24bit','128k']);expect(signals[0]?.aborted).toBe(true);
 });
 it('does not inspect a resolve result that exhausted the global clock',async()=>{
  let now=0;let inspected=false;
  await expect(resolveCandidate(target,{sourceId:'auto',quality:'320k'},{records:[record('a')],limits:mergeLimits({totalResolveBudgetMs:10}),now:()=>now,resolveOnce:async()=>{now=40;return {ok:true,result:{url:'https://example.com/audio'}};},inspect:async()=>{inspected=true;return {format:'mp3'};}})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
  expect(inspected).toBe(false);
 });
 it('reserves budget/candidate slots for 128k and later registered sources',async()=>{
  const records=Array.from({length:15},(_,i)=>{const r=record('src-'+String(i+1));r.result.capabilities.qq!.qualities=['flac24bit','flac','320k','128k'];return r;});
  const calls:string[]=[];
  const r=await resolveCandidate(target,{sourceId:'auto',quality:'auto'},{records,limits:mergeLimits({maxCandidates:12}),now:Date.now,resolveOnce:async(s,p)=>{const q=(p as {info:{type:string}}).info.type;calls.push(s.manifest.id+':'+q);return q==='128k' && s.manifest.id==='src-15'?{ok:true,result:{url:'https://example.com/ok'}}:{ok:false}},inspect:async()=>({format:'mp3'})});
  expect(r.requestedQuality).toBe('128k');expect(r.sourceId).toBe('src-15');expect(calls.length).toBeLessThanOrEqual(12);
 });
 it('cancels stalled high-tier work and still reaches the last tier',async()=>{
  vi.useFakeTimers();
  try {
   const r=record('a');r.result.capabilities.qq!.qualities=['flac24bit','flac','320k','128k'];
   const signals:AbortSignal[]=[];
   const promise=resolveCandidate(target,{sourceId:'auto',quality:'auto'},{records:[r],limits:mergeLimits({totalResolveBudgetMs:400}),now:Date.now,resolveOnce:async(_s,p,_q,o)=>{signals.push(o!.signal);return (p as {info:{type:string}}).info.type==='128k'?{ok:true,result:{url:'https://example.com/ok'}}:await new Promise(()=>{});},inspect:async()=>({format:'mp3'})});
   await vi.advanceTimersByTimeAsync(301);const result=await promise;
   expect(result.requestedQuality).toBe('128k');expect(signals.slice(0,3).every(s=>s.aborted)).toBe(true);
  }finally{vi.useRealTimers();}
 });
 it('continues after inspection failure and lossy lossless response',async()=>{
  const calls:string[]=[];
  const result=await resolveCandidate(target,{sourceId:'auto',quality:'auto'},{records:[record('a'),record('b'),record('c')],limits:mergeLimits(),now:Date.now,resolveOnce:async(r,p)=>{calls.push(r.manifest.id+':'+(p as {info:{type:string}}).info.type);return {ok:true,result:{url:'https://example.com/'+r.manifest.id}}},inspect:async({url})=>{if(url.endsWith('/a'))throw Error('invalid');return {format:url.endsWith('/b')?'mp3':'flac'}}});
  expect(result.sourceId).toBe('c');expect(calls).toEqual(['a:flac','b:flac','c:flac']);
 });
 it('does not resolve platform lacking musicUrl',async()=>{
  const r=record('a');r.result.capabilities.qq!.actions=[];
  await expect(resolveCandidate(target,{sourceId:'auto',quality:'auto'},{records:[r],limits:mergeLimits(),now:Date.now,resolveOnce:async()=>{throw Error('must not run')},inspect:async()=>({format:'flac'})})).rejects.toMatchObject({code:'MUSIC_UNAVAILABLE'});
 });
});
