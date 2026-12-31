import test from 'node:test'
import assert from 'node:assert/strict'
import { acquireText, ocrOutcome } from '../../lib/text-acquisition.mjs'
function sample(over={}) {
  const calls=[]; const take=(k,v)=>{calls.push(k);return v}
  const io={authorized:true, caption:async(a)=>take('caption:'+a,{ok:true,text:'caption'}),
    deliverCaption:(s,a,o)=>take(o.timeline.source),missCaption:()=>take('miss-caption'),
    prepareSpeech:()=>take('budget',{fast:false,legacy:false,ready:true,duration:5,limits:{asrMaxSec:1800,asrMemMB:700},freeMB:999}),
    speechPlan:a=>take(a),speech:async()=>take('engine',{ok:true,chars:10}),
    observeSpeech:()=>{},missSpeech:()=>{},deliverSpeech:(s,o)=>take(o.timeline.source),
    screen:async()=>take('screen',ocrOutcome({ok:true,text:'FRAME',inferred:5,chars:5,loadFail:0,empty:0,total:1})),
    deliverScreen:(s,o)=>take(o.timeline.source),missScreen:()=>{},noText:o=>take(o.timeline.source),...over}
  return acquireText(io).then(()=>calls)
}
test('readable captions stop without model prep; blank is not a credential miss',async()=>{
 assert.deepEqual(await sample(),['caption:false','official-subtitle'])
 let n=0; const res=await sample({caption:async()=>{n++;return {ok:true,text:' \t'}}})
 assert.equal(n,1);assert.deepEqual(res,['miss-caption','budget','run','engine','asr-estimate'])
})
test('failed speech falls through; OCR needs actual lines; image alone never yields text',async()=>{
 const pre={caption:async(a)=>({ok:false,text:''}),speech:async()=>({ok:false})}
 assert.equal((await sample(pre)).at(-1),'frame-ocr')
 for(const screen of [{ok:true,text:'section',inferred:0},{ok:false,text:'noise',inferred:2},null])
   assert.equal((await sample({...pre,screen:async()=>screen && ocrOutcome(screen)})).at(-1),'frames-for-vision')
})
test('errors/cancellation propagate without another provider; authorized retry only after real miss',async()=>{
 const seen=[];const o=await sample({caption:async auth=>{seen.push(auth);return {ok:auth,text:auth?'body':''}}})
 assert.deepEqual(seen,[false,true]);assert.deepEqual(o,['official-subtitle'])
 let expensive=0; await assert.rejects(sample({caption:async()=>{throw Error('cancelled')},screen:()=>{expensive++}}),/cancelled/)
 assert.equal(expensive,0)
})

test('explicit cue facts override incidental text; authorization is separate from identity',async()=>{
 const none=await sample({caption:async()=>({ok:true,text:'unrelated string',cues:[{content:''}]})})
 assert.ok(!none.includes('official-subtitle'));assert.ok(none.includes('budget'))
 const seen=[]
 await sample({caption:async(auth)=>{seen.push(auth);return {ok:false,text:'',retryAuthorized:false}}})
 assert.deepEqual(seen,[false])
})

// Real acquisition and reader, in-process synthetic HTTP responses; no external connection.
import { fetchSubtitle } from '../../lib/bili-api.mjs'
const fixtureCaption = (reply,queries) => async auth=>fetchSubtitle({
  ua:'test', get:async url=>{
    const p=new URL(url).pathname;
    if(p.endsWith('/nav')) return {code:0,data:{wbi_img:{img_url:'https://local/'+'a'.repeat(32)+'.png',sub_url:'https://local/'+'b'.repeat(32)+'.png'}}};
    if(p.endsWith('/v2')) {queries.push(auth);return {code:0,data:{subtitle:{subtitles:[{lan:'zh',subtitle_url:'https://local/'+(auth?'authorized':'anonymous')}]}}}}
    return reply(auth)
  }
},1,22,{})
test('body login error admits only an already authorized lookup; mixed numeric/bodyless cues never invent dialogue', async()=>{
 const calls=[];const c=fixtureCaption(auth=>auth?{body:[{content:'normal'},{content:946},{from:1,to:3}]}:{code:-101},calls)
 let s
 await sample({caption:c,deliverCaption:(v)=>{s=v}})
 assert.deepEqual(calls,[false,true]);assert.equal(s.text,'normal');assert.deepEqual(s.cues.map(x=>x.content),['normal','',''])
 calls.length=0;await sample({authorized:false,caption:c});assert.deepEqual(calls,[false])
})
test('explicit blank cue, missing fields and non-login failure are distinct',async()=>{
 for(const [data,ok] of [[{body:[{content:''}]},true],[{body:[{from:1}]},false],[{code:-503,body:[{content:''}]},false]]) {
  const seen=[];const v=await fixtureCaption(()=>data,seen)(false)
  assert.equal(v.ok,ok);assert.deepEqual(seen,[false]);if(!ok)assert.equal(v.retryAuthorized,false)
 }
})

test('text OCR needs both an execution receipt and actual words',()=>{
 const raw={ok:true,text:'=== a.jpg ===\nWORD',inferred:4,chars:4,loadFail:0,empty:0,total:2};
 for(const [patch,kind,text] of [
  [{},'readable',raw.text],[{loadFail:1},'partial',raw.text],
  [{chars:null},'unknown',''],[{text:'=== a.jpg ===',inferred:0},'unknown',''],
  [{chars:0,inferred:0,empty:2,text:'=== a.jpg ==='},'blank',''],
  [{chars:0,inferred:0,loadFail:2},'failed',''],[{ok:false},'crash',''],
  [{empty:2},'unknown',''],[{chars:0},'unknown','']]){
  const r=ocrOutcome({...raw,...patch});assert.equal(r.kind,kind);assert.equal(r.text,text);
 }
});
