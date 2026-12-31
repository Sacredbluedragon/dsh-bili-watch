import assert from 'node:assert/strict'
import test from 'node:test'
import {explicitSubtitle} from '../../lib/bv-sub.mjs'
const opts={format:'json',out:'x.json',noTime:false,authenticated:false}
const v={aid:1,cid:202,p:2,pages:2,title:'selected',owner:'test',dur:60}
const calls=[]
const source={ok:true,text:'a b',lan:'zh',tries:1,cues:[{from:9,to:10,content:'a'},{from:10,to:12,content:' '},{from:12,to:13,content:'b'}]}
function io(s=source){return {select:async()=>{calls.push('select');return v},announce:vv=>{assert.equal(vv,v);calls.push('announce')},fetch:async vv=>{assert.equal(vv,v);calls.push('fetch');return s},videoMeta:(bv,vv)=>({bv,p:vv.p}),markdown:(c,m)=>{assert.equal(m.p,2);return {text:'md',count:2}}}}
test('one selected view binds request, receiver identity and format',async()=>{
 calls.length=0
 const r=await explicitSubtitle('BVfixture',opts,io())
 assert.deepEqual(calls,['select','announce','fetch'])
 assert.equal(r.kind,'data'); assert.equal(r.target,'x.json');assert.equal(r.annotation,'3 条')
 assert.equal(JSON.parse(r.text).video.p,2)
 assert.equal(JSON.parse(r.text).cues.length,3)
})
test('empty success never has a write target; JSON still identifies the page',async()=>{
 const s={...source,cues:[{from:9,to:10,content:' '}]}
 for(const format of ['json','md','srt','txt']){
  const r=await explicitSubtitle('BVfixture',{...opts,format},io(s))
  assert.equal(r.kind,'empty');assert.equal(Object.hasOwn(r,'target'),false);assert.match(r.notice,/未写/)
  if(format==='json')assert.deepEqual(JSON.parse(r.json),{video:{bv:'BVfixture',p:2},lan:'zh',timeline:{exact:true,source:'official-subtitle'},cues:[],empty:true,reason:'subtitle-track-empty'})
  else assert.equal(r.json,null)
 }
})
test('no track/failure are not empty success; fallback hint retains selected P',async()=>{
 for(const why of ['无字幕轨','上游失败']){
 const r=await explicitSubtitle('BVfixture',opts,io({ok:false,why}))
 assert.equal(r.kind,'failed');assert.match(r.hints.join('\n'),/BVfixture --p 2/);assert.equal(Object.hasOwn(r,'target'),false)
 }
})
test('wire, human text, no-time and Markdown preserve their distinct rules',async()=>{
 const out=async(format,noTime=false)=>explicitSubtitle('BVfixture',{...opts,format,noTime},io())
 const srt=await out('srt');assert.match(srt.text,/00:00:09,000 --> 00:00:10,000/);assert.equal(srt.annotation,'2 条，官方时间戳')
 assert.equal((await out('txt')).text,'a\nb\n')
 assert.equal((await out('md')).text,'md')
 assert.equal((await out('text')).text,'[00:09] a\n[00:12] b\n')
 assert.equal((await out('text',true)).text,'a b')
})

test('reading hints separate absent keyword sample from a real zero and a match', async()=>{
 const {deliverExplicitSubtitle}=await import('../../lib/bv-sub.mjs')
 for(const [total,hit,expected] of [[0,0,'没有可比对的关键词'],[1,0,'关键词重合 0/1（零命中'],[1,1,'关键词重合 1/1（云海）']]){
  const lines=[]
  const r={kind:'read',video:v,sourceText:'云海',text:'云海',tries:1,lan:'zh'}
  deliverExplicitSubtitle('BVfixture',{},r,{say:s=>lines.push(s),error(){},printText(){},credibility:()=>({sp:{rate:null},ks:{total,hit,hits:hit?['云海']:[]}}),readingGuide:()=>({recommendation:'先读正文',frameCheck:{note:'未做画面核对',state:'not-requested',mayCost:false}})})
  assert.ok(lines.some(s=>s.includes(expected)),String(total)+'/'+hit+': '+lines.join('\n'))
  if(total===0)assert.ok(!lines.some(s=>s.includes('零命中')))
 }
})

