import assert from 'node:assert/strict'
import test from 'node:test'
import {heldPresentation,heldNoticeLines,HELD_DIAGNOSTICS_SUFFIX,localFailurePreview} from '../../lib/host-budget.mjs'
import {isHeldArtifactName,HELD_NAME} from '../../lib/held-text.mjs'
const token='R1:subtitle:BV1mK411c7Zs:2:text-wrapped:'+'a'.repeat(64)
const leaf='subtitle.BV1mK411c7Zs.p2.text-wrapped.abcdef.tool.txt'
const file='C:/'+ 'a'.repeat(70)+'/'+leaf
const fence=String.fromCharCode(96).repeat(3)
const body='[source: fixture]\n'+fence+'\n'+('中文🐉\n末句').repeat(120)+'\n'+fence+'\n'
test('large cap preserves complete diagnostics and Unicode preview without sidecar',()=>{
 const n=['⚠ 第一','⚠ 第二','未做画面核对']
 const r=heldPresentation(token,file,body,n,900,220)
 assert.ok(r);assert.equal(r.diagnostics,null);for(const line of n)assert.ok(r.text.includes(line))
 assert.ok([...r.text].length<=900);assert.ok(r.text.includes('[source: fixture]'));assert.ok(!r.text.includes('\ufffd'))
})
test('small cap counts omissions; sidecar has original token and every complete notice, preview is valid',()=>{
 const n=['⚠ '+ '诊'.repeat(100),'⚠ '+ '断'.repeat(100),'⚠ '+ '告'.repeat(90),'未做画面核对']
 const r=heldPresentation(token,file,body,n,500,220)
 assert.ok(r);assert.ok(r.diagnostics);assert.ok(r.diagnostics.includes(token))
 for(const line of n)assert.ok(r.diagnostics.includes(line))
 const shown=n.filter(line=>r.text.includes(line)).length
 assert.ok(r.text.includes('省略 '+(n.length-shown)+' 条'))
 assert.ok([...r.text].length<=500);assert.ok(r.text.includes('[source: fixture]'));assert.ok(!r.text.includes('\ufffd'))
})
test('only complete notices from verified child status; identical probe warning collapses',()=>{
 assert.deepEqual(heldNoticeLines('⚠ A\nprogress\n未做画面核对','⚠ A\n⚠ B'),['⚠ A','未做画面核对','⚠ B'])
})
test('no unverifiable locator when mandatory path or diagnostics hint is too large',()=>{
 assert.equal(heldPresentation(token,'C:/'+ 'a'.repeat(510),body,[],500,220),null)
 assert.equal(heldPresentation(token,'C:/bad\npath',body,[],900,220),null)
})
test('sidecar exact shape recognized only as SHA-bound held artifact, not R1 body',()=>{
 assert.equal(HELD_NAME.test(leaf),true);assert.equal(HELD_NAME.test(leaf+HELD_DIAGNOSTICS_SUFFIX),false)
 assert.equal(isHeldArtifactName(leaf+HELD_DIAGNOSTICS_SUFFIX),true)
 for(const x of ['user.txt.diagnostics.txt',leaf+'.diagnostics.txt.part',leaf+'.diagnostics.txt.txt'])assert.equal(isHeldArtifactName(x),false)
})
test('failed local terminal diagnostic takes precedence within small SDK/ slash caps, no faux JSON/file',()=>{
 const status='（local 失败，退出码 1）'
 const terminal='✗ 本地转写没拿到任何文字（本机缺 asr、ocr）；要看画面加 --ocr（CLI 也可用 --frames 仅抽帧）'
 const warning='[track] ⚠ '+('例子🐉'.repeat(40))
 const stderr=[warning,warning,'环境不可用',terminal].join('\n')
 const body=JSON.stringify({source:'local',text:'',note:'诊断'.repeat(500)})
 for(const total of [500,600])for(const sdkPrefix of [0,35]){
   const r=localFailurePreview({status,stderr,body},total,265,1000,sdkPrefix)
   assert.ok(r);assert.ok(r.startsWith(status+'\n'+terminal));assert.ok(r.includes('部分错误信息省略'));assert.ok(r.includes('未落盘'))
   assert.ok(r.length+sdkPrefix<=total);assert.ok(!r.includes('"source":"local"'));assert.ok(!r.includes('全文已存'));assert.ok(!r.includes('R1:'))
 }
})
test('roomy failed local text remains original exactly, unmarked failures stay on old path',()=>{
 const v={status:'（local 失败，退出码 1）',stderr:'[track] warning\n✗ 失败；要看画面加 --ocr',body:'{"source":"local","text":""}'}
 assert.equal(localFailurePreview(v,1100,265,1000,35),[v.status,v.stderr,v.body].join('\n'))
 assert.equal(localFailurePreview({...v,stderr:'unknown error'},600,265,1000,35),null)
})
test('oversize actual error line retains head/tail, states omission, no unpaired surrogate or false output',()=>{
 const v={status:'（local 失败，退出码 1）',stderr:'✗ '+ '🐉'.repeat(900)+'；末尾行动 --ocr',body:'not material'}
 const r=localFailurePreview(v,500,5,1000,35)
 assert.ok(r);assert.ok(r.includes('…'));assert.ok(r.includes('末尾行动 --ocr'));assert.ok(r.includes('部分错误信息省略'))
 assert.ok(r.length<=465);assert.ok(!Array.from(r).some(c=>{const x=c.codePointAt(0);return x>=0xd800&&x<=0xdfff}))
})