import test from 'node:test'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {slashRequest,toolRequest} from '../../lib/host-request.mjs'
import {invocationFacts} from '../../lib/host-terminal.mjs'
import {projectCompletion,executeRequest,renderSDKHostResult,SDK_FAILURE_PREFIX} from '../../lib/host-delivery.mjs'
import {writtenNotice} from '../../lib/written-path.mjs'
const bv='BV17x411c7mD',raw={command:'ocr',bv,p:2,format:'json',out:'report.json'}
const request=entry=>entry==='tool'?toolRequest(raw).request:slashRequest('ocr '+bv+' --p 2 --format json --out report.json').request
const facts=r=>invocationFacts(r.argv,{path:'node',electron:false})
const body={ok:true,source:'ocr',video:{p:2},prose:['合成OCR正文']}
const stdout=JSON.stringify(body), target=resolve(raw.out)
test('same confirmed output projects JSON once in both entries; stray prose is not receipt',()=>{
 for(const e of ['tool','slash']){
  const req=request(e), f=facts(req)
  f.receive(writtenNotice('ocr',target))
  const t=f.finish({code:0,out:stdout,err:'⚠ 合成告警'})
  const result=projectCompletion(t,req)
  assert.equal(result.ok,true);const parsed=JSON.parse(result.text)
  assert.equal(parsed.video.p,2);assert.equal(parsed.prose.filter(x=>x.includes('结果已写入')).length,1)
  const lost=facts(req)
  const denied=projectCompletion(lost.finish({code:0,out:stdout,err:'✓ 已写入 '+target}),req)
  assert.equal(denied.ok,false);assert.doesNotMatch(denied.text,/结果已写入/)
 }
})
test('terminal once, late IPC cannot promote error/timeout; peer receipt isolated',()=>{
 const r=request('tool'),a=facts(r),b=facts(r)
 const first=a.finish({code:-1,out:'',err:'controlled error'})
 a.receive(writtenNotice('ocr',target));assert.equal(a.finish({code:0,out:stdout,err:''}),null)
 assert.equal(first.code,-1);assert.equal(first.exportPath,null)
 b.receive(writtenNotice('ocr',target));assert.equal(b.finish({code:0,out:stdout,err:''}).exportPath,target)
 for(const code of [-2,-3]){
  const f=facts(r);const cancelled=f.finish(f.stop(code,'controlled stop','',false));assert.equal(cancelled.code,code);assert.match(cancelled.err,/尚未确认进程树退出/)
 }
})
test('capabilities retain real distinction; invalid target rejected before running',()=>{
 assert.equal(toolRequest({command:'clean'}).ok,false)
 assert.equal(slashRequest('clean').ok,true)
 assert.equal(slashRequest('clean --dry-run').ok,false)
 assert.equal(toolRequest({...raw,out:'../unsafe.json'}).ok,false)
 assert.equal(slashRequest('ocr '+bv+' --out ../unsafe.json').ok,false)
})
test('failed OCR JSON preserves shape, remains false, and has no persisted artifact',async()=>{
 const cases=[
  {code:0,body:{ok:true,source:'ocr',video:{p:2},text:'',chars:0,prose:['无识别正文']},err:'⚠ 本次未写指定输出文件'},
  {code:1,body:{ok:false,source:'error',timeline:{source:'error',exact:false},text:null,empty:true,reason:'exception',why:'controlled write error'},err:'⚠ 已取得正文但指定文件未写成'}
 ]
 for(const sample of cases)for(const entry of ['tool','slash']){
  const req=request(entry),f=facts(req),terminal=f.finish({code:sample.code,out:JSON.stringify(sample.body),err:sample.err})
  const result=await executeRequest(req,{toolTextCap:1400,toolHead:500,asrTimeoutSec:900},{run:async()=>({...terminal,ms:1}),heldRoot:()=>undefined,lastRun(){},persist(){assert.fail('failed JSON must not persist')}})
  const v=JSON.parse(result.text)
  assert.equal(result.ok,false);assert.equal(v.ok,false);assert.equal(v.source,sample.body.source)
  for(const k of Object.keys(sample.body))if(!['ok','why','prose'].includes(k))assert.deepEqual(v[k],sample.body[k])
  assert.match(JSON.stringify(v),/未写|无法确认本次写入/)
  assert.equal(renderSDKHostResult(raw,result),result.text)
 }
})
test('oversize failed machine response is still parseable and bounded, not cached',async()=>{
 const req=request('tool'), f=facts(req)
 const terminal=f.finish({code:1,out:JSON.stringify({...body,text:'长诊断😀"'.repeat(4000),prose:['旧诊断'.repeat(2000)]}),err:'失败诊断"😀'.repeat(300)})
 const result=await executeRequest(req,{toolTextCap:500,toolHead:200,asrTimeoutSec:900},{run:async()=>({...terminal,ms:1}),heldRoot:()=>undefined,lastRun(){},persist(){assert.fail('failed JSON must not persist')}})
 assert.equal(result.ok,false);assert.ok(result.text.length<=500);assert.equal(JSON.parse(result.text).ok,false);assert.match(result.text,/省略/);assert.equal(renderSDKHostResult(raw,result),result.text)
})
test('ordinary failure, invalid JSON and non-JSON format retain legacy diagnostic prefix',()=>{
 const req=request('tool'), terminal=facts(req).finish({code:-2,out:'{ partial',err:'controlled timeout'})
 const r=projectCompletion(terminal,req)
 assert.equal(r.ok,false);assert.match(r.text,/超时/);assert.ok(renderSDKHostResult(raw,r).startsWith(SDK_FAILURE_PREFIX))
 const plain=toolRequest({...raw,format:'txt'}).request
 const p=projectCompletion(facts(plain).finish({code:1,out:stdout,err:'ordinary error'}),plain)
 assert.equal(p.ok,false);assert.ok(renderSDKHostResult({...raw,format:'txt'},p).startsWith(SDK_FAILURE_PREFIX))
})
test('danmaku failures stay parseable at the SDK render edge without treating prose or a missing receipt as a publication',async()=>{
 const args={command:'danmaku',bv,p:2,format:'json',out:'report.json'},req=toolRequest(args).request
 const doc={ok:false,source:'danmaku',bv,cid:222,count:0,items:[],reason:'danmaku-blocked-or-empty',video:{p:2,title:'片名'.repeat(900)}}
 for(const cap of [6000,500]){
  const terminal=facts(req).finish({code:1,out:JSON.stringify(doc),err:'测试失败'})
  const got=await executeRequest(req,{toolTextCap:cap,toolHead:200,asrTimeoutSec:900},{run:async()=>({...terminal,ms:1}),heldRoot:()=>undefined,lastRun(){},persist(){assert.fail('failed machine output cannot persist')}})
  assert.equal(got.ok,false);assert.ok(got.text.length<=cap);const v=JSON.parse(got.text)
  assert.equal(v.ok,false);assert.equal(renderSDKHostResult(args,got),got.text)
  if(cap===500)assert.match(v.why,/弹幕.*省略/);else {assert.deepEqual(v.video,doc.video);assert.equal(v.cid,222);assert.match(v.note,/失败/)}
 }
 const partial=projectCompletion(facts(req).finish({code:-2,out:'{',err:'测试超时'}),req)
 assert.equal(partial.ok,false);assert.ok(renderSDKHostResult(args,partial).startsWith(SDK_FAILURE_PREFIX))
})

