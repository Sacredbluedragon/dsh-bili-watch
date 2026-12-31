import test from 'node:test'
import assert from 'node:assert/strict'
import {runDirectOcr,runAttachedOcr} from '../../lib/bv-ocr-command.mjs'
const batch={dir:'D:/fixture/p2',cached:true,frames:2,view:{p:2,cid:222},files:['01.jpg','02.jpg'],fileHashes:['sha-a','sha-b'],batchManifest:{identity:'fixture'}}
const good={ok:true,text:'画面文字',chars:4,inferred:4,loadFail:0,empty:1,total:2}
const fixture=(raw=good,ready=true)=>{
  const events=[]
  const rt={readiness:()=>ready?{ok:true}:{ok:false,head:'OCR 环境不可用',detail:'缺脚本',hint:'；安装'},
    grab:async(bv,opts)=>{events.push(['grab',bv,opts.p,opts.ffmpeg]);return batch},
    run:async(dir,opts)=>{events.push(['worker',dir,opts]);return raw},
    say:x=>events.push(['say',x]), log:x=>events.push(['log',x]),error:x=>events.push(['error',x]),fail:()=>events.push(['fail']),
    costOf:x=>({...x,bytes:Buffer.byteLength(x.text),estimated:true}),costProse:()=> 'cost',
    textOut:(n,o)=>o||'D:/default/'+n,print:(...a)=>events.push(['print',...a]),warnForeign:(...a)=>events.push(['warn',...a])}
  return {rt,events,of:k=>events.filter(x=>x[0]===k)}
}
test('direct P2, exact members, truthful cost, derived/explicit/single JSON sink',async()=>{
 for(const mode of ['default','explicit','structured']){
   const f=fixture(),opts={p:2,ffmpeg:'my ffmpeg',...(mode==='default'?{}:{out:'D:/my file.json'}),...(mode==='structured'?{structuredTarget:'D:/my file.json'}:{})}
   await runDirectOcr(f.rt,'BV123',opts)
   assert.deepEqual(f.of('grab'),[['grab','BV123',2,'my ffmpeg']])
   assert.deepEqual(f.of('worker'),[['worker',batch.dir,{files:batch.files,batch,fileHashes:batch.fileHashes}]])
   assert.equal(opts.result.v.p,2);assert.equal(opts.result.text,good.text);assert.equal(opts.result.cost.bytes,12)
   if(mode==='structured'){assert.equal(f.of('print').length,0);assert.equal(f.of('warn').length,1)}
   else {const [event]=f.of('print');assert.equal(event[2].textOut,mode==='default'?'D:/default/BV123-ocr-p2.txt':opts.out);assert.equal(event[2].textOutDerived,mode==='default');assert.equal(event[5],2)}
 }
})
test('blank, error, partial, missing readiness keep direct and attachment semantics distinct',async()=>{
 const matrix=[
   ['blank',{...good,text:'',chars:0,inferred:0,empty:2},0,0,0],
   ['unknown',{...good,chars:null},1,0,0],
   ['failed',{...good,text:'',chars:0,inferred:0,loadFail:2,empty:0},1,0,0],
   ['crash',{ok:false,why:'child exited 2'},1,1,0],
   ['partial',{...good,loadFail:1,empty:0},0,0,1]
 ]
 for(const [name,raw,directFail,attachedFail,printed] of matrix){
   const direct=fixture(raw),opts={p:2,out:'old.txt'}
   await runDirectOcr(direct.rt,'BV123',opts)
   assert.equal(direct.of('fail').length,directFail,name);assert.equal(direct.of('print').length,printed,name)
   if(name==='blank') assert.match(direct.of('error')[0][1],/原有文件保持不动/)
   const attached=fixture(raw),frameOpts={p:2,result:{frames:2}}
   await runAttachedOcr(attached.rt,'BV123',batch,frameOpts,batch.fileHashes)
   assert.equal(attached.of('fail').length,attachedFail,name);assert.equal(attached.of('print').length,printed,name)
   assert.equal(frameOpts.result.frames,2)
   if(name!=='crash')assert.equal(frameOpts.result.ocr,printed?good.text:'')
 }
 const direct=fixture(good,false),attached=fixture(good,false)
 await runDirectOcr(direct.rt,'BV123',{})
 await runAttachedOcr(attached.rt,'BV123',batch,{result:{}},batch.fileHashes)
 assert.equal(direct.of('fail').length,1);assert.equal(direct.of('grab').length,0);assert.equal(attached.of('fail').length,0);assert.equal(attached.of('worker').length,0)
})