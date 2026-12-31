import test from 'node:test'
import assert from 'node:assert/strict'
import {runCommandJson} from '../../lib/command-json.mjs'
import {ocrJsonTarget} from '../../lib/output-contract.mjs'
import {fixtureDelivery} from './text-delivery-fixture-io.mjs'
test('only explicit JSON representation + JSON suffix select a structured target',()=>{
 for(const [fmt,p,out] of [['JSON','a b.JsOn','a b.JsOn'],['json','a.txt',''],['text','a.json',''],['json','',''],['json','x.json.old',''],['json','a.json/f.txt','']]) assert.equal(ocrJsonTarget(fmt,p),out)
})
test('one command, one complete document, confirmed after write; blank and refused never confirm',async()=>{
 const bv='BV1RT411H7K9', file='目录/画面 2.JSON', text='第2集 BRAVO',v={p:2,pages:2,dur:11,title:'题',owner:'fixture'}
 const run=async(value,io)=>{
  const events=[], opts={format:'JSON'}; let body='',count=0
  const old=process.stdout.write
  process.stdout.write=s=>{body+=s;events.push('stdout');return true}
  try{await runCommandJson({opts,source:'ocr',bv,fn:()=>{count++;opts.result={v,text:value,chars:value.length}},publish:s=>{events.push('publish');io.publishOcrJson(file,s)}})}
  finally{process.stdout.write=old}
  return {body,count,events}
 }
 const io=fixtureDelivery(),a=await run(text,io),b=JSON.parse(a.body)
 assert.deepEqual([a.count,a.events,io.store.writes.length,io.store.notices],[1,['publish','stdout'],1,[{command:'ocr',path:file}]])
 assert.equal(io.store.files[file],a.body)
 assert.deepEqual([b.ok,b.source,b.text,b.chars,b.video.bv,b.video.p],[true,'ocr',text,text.length,bv,2])
 const zero=await run('',io);assert.equal(JSON.parse(zero.body).chars,0);assert.deepEqual(zero.events,['stdout'])
 assert.equal(io.store.files[file],a.body);assert.equal(io.store.notices.length,1)
 const fail=fixtureDelivery({writeArtifact:()=>{throw Error('ENOSPC')}})
 await assert.rejects(run(text,fail),/ENOSPC/);assert.equal(fail.store.notices.length,0);assert.equal(fail.store.cleared,1)
})
