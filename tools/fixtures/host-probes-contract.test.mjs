import test from 'node:test'
import assert from 'node:assert/strict'
import {ProbeCache,ProbeConfigSignature,PROBE_TTL_MS,IMPORT_FAILURE_TTL_MS,interpretImport,importResult,observeGpu,versionResult} from '../../lib/host-probes.mjs'
const marker=v=>({...v,cached:true})
function fixture(single=false){
 let now=0, launches=[]
 const cache=new ProbeCache(()=>now,marker,single)
 const request=(key='x',fresh=false)=>cache.probe(key,fresh,seq=>new Promise((resolve,reject)=>launches.push({seq,resolve,reject})))
 const start=async()=>{await Promise.resolve()}
 const settle=(i,v,ttl=PROBE_TTL_MS)=>launches[i].resolve({value:{v},ttl})
 return {cache,request,start,settle,launches,advance:d=>now+=d}
}
test('warm poll zero, cold single flight, fresh supersedes old cache, fresh joins and normal waits',async()=>{
 const f=fixture(true)
 const a=f.request(), b=f.request();assert.equal(a,b);await f.start();assert.equal(f.launches.length,1);f.settle(0,'old');await a
 for(let i=0;i<10;i++)assert.deepEqual(await f.request(),{v:'old',cached:true})
 assert.equal(f.launches.length,1)
 const c=f.request('x',true), d=f.request('x',true), e=f.request()
 assert.equal(c,d);assert.equal(c,e);await f.start();assert.equal(f.launches.length,2)
 f.settle(1,'new');assert.deepEqual(await e,{v:'new'})
 assert.deepEqual(await f.request(),{v:'new',cached:true})
})
test('old finishes first, cannot clear newer flight; old finishes last, cannot overwrite',async()=>{
 for(const order of [[0,1],[1,0]]){
  const f=fixture(true)
  const a=f.request();await f.start();f.cache.invalidate()
  const b=f.request();await f.start()
  f.settle(order[0],order[0]?'new':'old');await (order[0]?b:a)
  if(order[0]===0)assert.equal(f.request(),b)
  else assert.deepEqual(await f.request(),{v:'new',cached:true})
  f.settle(order[1],order[1]?'new':'old');await (order[1]?b:a)
  assert.deepEqual(await f.request(),{v:'new',cached:true});assert.equal(f.launches.length,2)
 }
})
test('key A→B→A sequence monotonic; targeted drop also invalidates old flight, other keys preserved',async()=>{
 const f=fixture(true);const a=f.request('a');await f.start();const b=f.request('b');await f.start();const c=f.request('a');await f.start()
 f.settle(0,'oldA');await a;f.settle(1,'oldB');await b;assert.equal(f.request('a'),c);f.settle(2,'newA');await c
 assert.ok(f.launches[2].seq>f.launches[1].seq&&f.launches[1].seq>f.launches[0].seq)
 const g=fixture();const x=g.request('py|1'), y=g.request('py.bak|1');await g.start()
 g.settle(1,'y');await y;assert.equal(g.cache.invalidateWhere(k=>k.startsWith('py|')),1)
 const z=g.request('py|1');await g.start();g.settle(0,'stale');await x;assert.equal(g.request('py|1'),z);g.settle(2,'new');await z
 assert.deepEqual(await g.request('py.bak|1'),{v:'y',cached:true})
})
test('original positive/negative TTL exact boundaries; unknown GPU not cached; rejected probe releases slot',async()=>{
 const f=fixture();const a=f.request();await f.start();f.settle(0,'fail',IMPORT_FAILURE_TTL_MS);await a
 f.advance(29999);assert.equal((await f.request()).cached,true);f.advance(1)
 const b=f.request();await f.start();f.settle(1,'ok');await b;f.advance(299999);assert.equal((await f.request()).cached,true);f.advance(1)
 const c=f.request();await f.start();f.settle(2,'unknown',null);await c
 const d=f.request();await f.start();f.launches[3].reject(Error('IO'));await assert.rejects(d,/IO/)
 const e=f.request();await f.start();assert.equal(f.launches.length,5);f.settle(4,'recovered');await e
 assert.equal(observeGpu({val:{state:'unknown'},confident:false}).ttl,null)
 assert.equal(observeGpu({val:{state:'ready'},confident:true}).ttl,PROBE_TTL_MS)
 assert.equal(observeGpu({val:{state:'ready'}}).ttl,null)
 assert.equal(observeGpu({val:null,confident:true}).ttl,null)
 // C48 historical boundary: an uncertain, malformed or failed fresh observation
 // must not replace the previous trusted cache. Actual GPU adapter converts probe
 // exceptions into an unknown observation with null TTL.
 const gpu=new ProbeCache(()=>0,marker,true)
 const run=(fresh,observation)=>gpu.probe('gpu',fresh,async()=>observeGpu(observation))
 assert.deepEqual(await run(false,{val:{state:'ready'},confident:true}),{state:'ready'})
 for(const observation of [{val:{state:'unknown'},confident:false},{val:{state:'unknown'}},{val:null,confident:true}]){
  await run(true,observation)
  assert.deepEqual(await run(false,{val:{state:'wrong'},confident:true}),{state:'ready',cached:true})
 }
 await assert.rejects(run(true,null))
 assert.deepEqual(await run(false,{val:{state:'wrong'},confident:true}),{state:'ready',cached:true})

 assert.equal(versionResult({ok:false}).ttl,Infinity)
})
test('Python error meanings and external config change detection',()=>{
 for(const [err,status] of [[{code:'ENOENT'},'missing'],[{code:'EACCES'},'not_executable'],[{code:1,stderr:'Trace\nImportError: absent'},'nonzero'],[{killed:true},'timeout'],[{},'error']]){
 const result=interpretImport({ok:false,err},()=> 'timed out');assert.equal(result.status,status);assert.equal(importResult(result).ttl,IMPORT_FAILURE_TTL_MS)
 }
 assert.equal(importResult(interpretImport({ok:true},()=> 'never')).ttl,PROBE_TTL_MS)
 const sig=new ProbeConfigSignature();let n=0
 for(const s of ['a','a','b','a'])sig.observe(s,()=>n++)
 assert.equal(n,2);sig.remember('c');sig.observe('c',()=>n++);assert.equal(n,2)
})