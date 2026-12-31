import assert from 'node:assert/strict'
import test from 'node:test'
import { bvText } from '../../lib/bv-text.mjs'

const view=Object.freeze({aid:808,p:2,cid:202,dur:301,title:'乙视频',owner:'合成UP'})
const run={fast:false,verify:false,authorized:false,formatted:true,ffmpegBin:true,step:0,explicitFfmpeg:'',limits:{asrMaxSec:900,asrMemMB:512,asrTimeoutSec:300,maxFrames:150,subRateMin10:20,subRateMax10:85}}
function fixture(change={}){
  const seen=[],words='乙'.repeat(800)
  const touch=(name,v)=>{if(v)assert.equal(v,view,'all source consumers must get the initial page');seen.push(name)}
  const b={dir:'P2/202',files:['乙.jpg'],fileHashes:['digest']}
  let canceled=false
  const io={
    active(){if(canceled)throw Error('cancelled')},
    caption:async (v,auth)=>{touch('caption:'+auth,v);return {ok:true,text:' \t',cues:[{content:' \t'}]}},
    checkFrames:async()=>{throw Error('unexpected verification')},
    legacy:v=>{touch('legacy',v);return null},readiness:k=>{touch(k);return {ok:true}},freeMB:()=>4096,
    speech:async(v,cacheOnly)=>{touch(cacheOnly?'cacheOnly':'transcribe',v);return {ok:true,text:words,chars:words.length}},
    coverage:()=>null,stageLabel:()=>'-',ocrStatus:()=>'-',fmtSec:String,track:()=>{},
    grab:async v=>{touch('grab',v);return b},ocr:async x=>{assert.equal(x,b);touch('ocr-run');return {ok:true,text:'乙图',inferred:2,chars:2,empty:0,loadFail:0,total:1}},
    decode:x=>{assert.equal(x,b);touch('decode');return {verified:'乙.jpg',total:1,ffmpegMissing:false}},
    existing:v=>{touch('existing',v);return {dir:'',count:0,verified:null,ffmpegMissing:false,consistent:false,manifest:null}},
    proseMissCost:()=>touch('cost'),elapsed:()=>0,freshFrames:async v=>{touch('fresh',v);return b},manifest:()=>null,join:(a,b)=>a+'/'+b,...change
  }
  return {seen,io,b,words,stop:()=>{canceled=true},go:(opts={})=>bvText('BV1xx411c7mA',view,{...run,...opts},io)}
}
test('readable anonymous P2 stops before all readiness and decoding; authorized retry is conditional',async()=>{
  const {go,seen,io}=fixture()
  io.caption=async(v,auth)=>{assert.equal(v,view);seen.push('cap:'+auth);return {ok:true,text:'乙结尾'}}
  assert.equal((await go({authorized:true})).caption.text,'乙结尾');assert.deepEqual(seen,['cap:false'])
  seen.length=0;io.caption=async(v,auth)=>{assert.equal(v,view);seen.push('cap:'+auth);return {ok:auth,text:auth?'乙结尾':''}}
  assert.equal((await go({authorized:true})).auth,true);assert.deepEqual(seen,['cap:false','cap:true'])
})
test('regular transcription vs cache-only vs legacy/fast keep their distinct costs and selected view',async()=>{
  for(const [mode,opts,expected] of [['normal',{},'transcribe'],['low',{},'cacheOnly'],['fast',{fast:true},'ocr-run'],['legacy',{},'legacy']]){
    const f=fixture()
    if(mode==='low')f.io.freeMB=()=>0
    if(mode==='legacy')f.io.legacy=v=>{assert.equal(v,view);f.seen.push('legacy');return {ok:true,text:f.words,chars:f.words.length,cached:true}}
    const res=await f.go(opts)
    assert.equal(res.kind,mode==='fast'?'ocr':'asr');assert.ok(f.seen.includes(expected))
    for(const k of ['transcribe','cacheOnly','ocr-run'])assert.equal(f.seen.includes(k),k===expected,mode+':'+k)
  }
})
test('if speech is absent then OCR can supply only its measured words or verified vision',async()=>{
  const f=fixture({speech:async()=>({ok:false,why:'无音'})})
  assert.equal((await f.go()).ocr.text,'乙图')
  f.io.ocr=async()=>({ok:true,text:'诊断头，不是正文',inferred:0,chars:0,loadFail:0,empty:1,total:1})
  const r=await f.go();assert.equal(r.kind,'vision');assert.equal(r.verifiedFrame,'P2/202/乙.jpg');assert.ok(!('text' in r))
  assert.match(r.note,/未识别出画面文字/);assert.equal(f.seen.includes('fresh'),false)
})
test('cancellation after a completed effect never activates another source or delivers its late product',async()=>{
  for(const stage of ['pre','caption','speech','grab','ocr']){
    const f=fixture()
    if(stage==='pre')f.stop()
    else if(stage==='caption')f.io.caption=async()=>{f.stop();return {ok:true,text:'迟到字幕'}}
    else if(stage==='speech')f.io.speech=async()=>{f.stop();return {ok:false}}
    else {f.io.speech=async()=>({ok:false});f.io[stage]=async()=>{f.stop();return stage==='grab'?f.b:{ok:false}}}
    await assert.rejects(f.go(),/cancelled/)
    assert.equal(f.seen.includes('fresh'),false);assert.equal(f.seen.includes('decode'),false)
    if(stage==='pre')assert.deepEqual(f.seen,[])
    if(stage==='caption'||stage==='speech')assert.equal(f.seen.includes('grab'),false)
  }
})

test('unverifiable initial page fails before any source, never reselects or probes credentials',async()=>{
  const f=fixture()
  for(const cid of [null,undefined,0,-2,'wrong']){
    await assert.rejects(bvText('BV1xx411c7mA',{...view,cid},run,f.io),/CID/)
    assert.deepEqual(f.seen,[])
  }
})

test('caption document binds shared source and timing, and async verified speech cache skips execution',async()=>{
 const f=fixture();
 f.io.caption=async()=>({ok:true,text:'无时间',cues:[{content:'无时间'}]});
 const cap=await f.go();
 assert.equal(cap.document.read(false),'无时间\n');
 assert.equal(cap.document.source,cap.origin.source);
 assert.deepEqual(cap.document.timeline,cap.origin.timeline);
 assert.equal(cap.origin.timeline.exact,false);
 assert.equal(cap.document.wire()[0].timing.start.state,'missing');
 const g=fixture({legacy:async()=>{await Promise.resolve();return {ok:true,text:'旧'.repeat(800),chars:800,cached:true}}});
 const asr=await g.go();
 assert.equal(asr.kind,'asr');assert.equal(asr.speech.cached,true);
 assert.ok(!g.seen.includes('transcribe')&&!g.seen.includes('cacheOnly'));
})

test('automatic existing suspect rule is assessed from acquired source and selected page, not a caller callback',async()=>{
 const f=fixture()
 const text='钓鱼视频'+f.words
 f.io.caption=async(v)=>{assert.equal(v,view);return {ok:true,text}}
 f.io.checkFrames=async(v,body)=>{assert.equal(v,view);assert.equal(body,text);f.seen.push('check');return {check:{ok:false,why:'OCR unavailable'}}}
 const normal=await f.go()
 assert.equal(normal.bait.suspect,true);assert.equal(normal.frame.note,'未做画面核对');assert.equal(f.seen.includes('check'),false)
 const checked=await f.go({verify:true})
 assert.equal(checked.frame.note,'画面核对未完成');assert.equal(checked.caption.text,text)
 assert.equal(f.seen.filter(x=>x==='check').length,1)
 const speech=fixture({speech:async()=>({ok:true,text,chars:text.length})})
 const spoken=await speech.go({verify:true})
 assert.equal(spoken.kind,'asr');assert.equal(spoken.bait.suspect,true);assert.equal(speech.seen.includes('check'),false)
})