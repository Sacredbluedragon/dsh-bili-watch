import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { withHost } from './host-entry-probe.mjs'
const secret='synthetic-'+randomUUID(), target='never.json'
let timeoutMode=false
const transport=argv=>{
 const fake=new EventEmitter()
 fake.stdout=new PassThrough();fake.stderr=new PassThrough()
 if(timeoutMode)return fake
 queueMicrotask(()=>{
  fake.emit('error',new Error('isolated launch diagnostic '+secret))
  fake.emit('message',{biliWatchExport:{v:1,command:'sub',path:target}})
  fake.emit('close',0)
 })
 return fake
}
await withHost(async({call,tool})=>{
 const bv='BV17x411c7mD'
 for(const entry of ['tool','slash']){
  const {result,calls}=await call(entry,entry==='tool'?{command:'sub',bv,cred:secret,out:target}:'sub '+bv+' --cred '+secret+' --out '+target)
  assert.equal(entry==='tool'?result.ok:result.kind==='success',false)
  assert.equal(calls.length,1)
  assert.ok(!result.text.includes(secret),'known sensitive argv must be masked')
  assert.ok(result.text.includes('[redacted]'),'error diagnosis retained with value masked')
  assert.ok(!result.text.includes('结果已写入'),'late IPC and close cannot change failure')
 }
 // Actual SDK render for ordinary diagnostic, and a controlled hosted child
 // which never returns (no PID) exercises the real host timeout branch.
 const oldTimer=global.setTimeout
 timeoutMode=true
 try{
  global.setTimeout=(fn,ms,...args)=>oldTimer(fn,ms>=1200000?20:ms,...args)
  const args={command:'ocr',bv,format:'json',out:target}
  const {result,calls}=await call('tool',args)
  assert.equal(calls.length,1);assert.equal(result.ok,false);assert.match(result.text,/超时/)
  assert.match(tool.output.render(args,result)[0].text,/^⚠ 本次调用失败/)
 }finally{global.setTimeout=oldTimer;timeoutMode=false}
},{transport})
console.log(JSON.stringify({sdk:true,slash:true,lateIpc:true,closeOverlap:true,knownArgvRedacted:true}))