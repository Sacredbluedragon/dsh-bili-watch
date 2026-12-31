import test from 'node:test'
import assert from 'node:assert/strict'
import {acquireSelectedMedia,retainedVideoPath,acquirePeek} from '../../lib/media-acquisition.mjs'
const a='a'.repeat(64),b='b'.repeat(64),target={bv:'BVfixture',p:2,cid:222,aid:42}
const receipt={...target,ok:true,peekVersion:2,source:'mp4',sourceHash:a}
const req={target,retained:'retained',snapshot:'snapshot',fresh:false}
const state={regular:true,size:1024,mtimeMs:1,ctimeMs:1,ino:1,dev:1}
function fixture(initial={}){
 const disk=new Map(Object.entries(initial)),trace=[],receipts=[receipt]
 let ledger={bytes:1024,sha256:a},busy=false,now=0
 return {disk,trace,receipts,setBusy:v=>busy=v,ports:{
  inspect:path=>disk.has(path)?{...state}:null,basename:p=>p,readLedger:()=>ledger,
  selectedReceipts:()=>receipts,downloadSelected:async(t,p)=>{assert.equal(t.cid,222);trace.push('download');disk.set(p,b)},
  digest:async p=>{trace.push('digest:'+p);return disk.get(p)},
  copyExclusive:(f,t)=>{assert(!disk.has(t));trace.push('copy:'+f+':'+t);disk.set(t,disk.get(f))},
  removeOwnSnapshot:p=>{trace.push('remove:'+p);disk.delete(p)},
  bindPublished:(p,bytes,sha256)=>{trace.push('bind');ledger={bytes,sha256}},
  trySourceLock:(_p,reader)=>{trace.push(reader?'reader':'writer');return busy?null:()=>trace.push('unlock')},
  disposing:()=>false,now:()=>now,sleep:async ms=>{now+=ms},
 }}
}
test('publish only after bytes, publish proof before release; dropped download cannot publish',async()=>{
 const f=fixture();assert.deepEqual(await acquireSelectedMedia(req,f.ports),{hash:b,retained:true,disposition:'published'})
 assert.deepEqual(f.trace,['writer','download','digest:snapshot','copy:snapshot:retained','bind','unlock'])
 const g=fixture();g.ports.downloadSelected=async()=>{throw Error('terminated')}
 await assert.rejects(acquireSelectedMedia(req,g.ports),/terminated/)
 assert(!g.disk.has('retained'));assert.deepEqual(g.trace,['writer','unlock'])
})
test('snapshot, damaged bytes, missing/wrong receipts, fresh leave retained file unchanged',async()=>{
 for(const [initial,receipts,fresh,wanted] of [[a,[receipt],false,'snapshot'],[b,[receipt],false,'private'],[a,[],false,'private'],[a,[{...receipt,cid:333}],false,'private'],[a,[receipt],true,'private']]){
  const f=fixture({retained:initial});f.receipts.splice(0,1,...receipts)
  const r=await acquireSelectedMedia({...req,fresh},f.ports);assert.equal(r.disposition,wanted);assert.equal(r.retained,wanted==='snapshot');assert.equal(f.disk.get('retained'),initial)
  assert.equal(f.trace.filter(x=>x==='download').length,wanted==='snapshot'?0:1)
  if(wanted==='private')assert(f.trace.indexOf('unlock')<f.trace.indexOf('download'))
 }
})
test('read path contingent on current evidence and actual bytes; lock busy does not read',async()=>{
 const f=fixture({retained:a});assert.equal(await retainedVideoPath(f.ports,target,'retained',receipt,false),'retained')
 f.setBusy(true);f.trace.length=0;assert.equal(await retainedVideoPath(f.ports,target,'retained',receipt,false),null);assert.deepEqual(f.trace,['reader'])
 f.setBusy(false);f.trace.length=0;assert.equal(await retainedVideoPath(f.ports,{...target,cid:333},'retained',receipt,false),null);assert.deepEqual(f.trace,[])
 f.disk.set('retained',b);assert.equal(await retainedVideoPath(f.ports,target,'retained',receipt,false),null)
})
test('same source-lock retries remain finite and no fallback download on lock failure',async()=>{
 const f=fixture();f.setBusy(true)
 await assert.rejects(acquireSelectedMedia(req,f.ports),/等不到结果/)
 assert.deepEqual(f.trace,['writer','writer','writer','writer'])
})
test('only single-page eligible; preview failure is not falsely returned as source',async()=>{
 const trace=[],x={file:'peek-01.jpg',second:5,path:'a'},ports={preview:async()=>{trace.push('preview');return [x]},selected:async()=>{trace.push('selected');return {hash:a,observations:[x]}},previewFailed:()=>trace.push('failure')}
 assert.equal((await acquirePeek({p:1,pages:1},ports)).source,'videoshot');assert.deepEqual(trace,['preview'])
 trace.length=0;assert.equal((await acquirePeek({p:1,pages:2},ports)).source,'mp4');assert.deepEqual(trace,['selected'])
 trace.length=0;assert.equal((await acquirePeek({p:2,pages:2},ports)).source,'mp4');assert.deepEqual(trace,['selected'])
 trace.length=0;ports.preview=async()=>{trace.push('preview');throw Error('404')};assert.equal((await acquirePeek({p:1,pages:1},ports)).sourceHash,a);assert.deepEqual(trace,['preview','failure','selected'])
})