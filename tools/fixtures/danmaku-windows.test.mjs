import assert from 'node:assert/strict'
import test from 'node:test'
import { rankDanmakuWindows, inPlaybackRange, runDanmaku, parseDanmaku } from '../../lib/danmaku-windows.mjs'
const rank=(rows,dur,width=30,limit=5)=>rankDanmakuWindows(rows.filter(([t])=>inPlaybackRange(t,dur)).map(([t,text])=>({t,text})),width,limit,dur,text=>text==='!')
test('ordered tied occupied bins, closed-open edges and partial last bin',()=>{
  const q=rank([[64.9,'c'],[30,'b'],[29.9,'a'],[65,'end'],[-1,'negative']],65)
  assert.deepEqual(q.peaks.map(b=>[b.start,b.end,b.raw,b.real.length]),[[0,30,1,1],[30,60,1,1],[60,65,1,1]])
})
test('clip before picking; empty effective bins count towards observed mean but cannot be peaks',()=>{
  const q=rank([[16,'a'],[0,'!'],[16,'b'],[31,'c']],40,15,1)
  assert.deepEqual([q.realTotal,q.size,q.avg,q.peaks.length,q.peaks[0].start,q.peaks[0].end],[3,3,1,1,15,30])
  assert.equal(rank([[1,'!']],65).peaks.length,0)
})
test('missing duration keeps observed timestamps without inventing coverage',()=>{
  for(const d of [null,undefined,0])assert.deepEqual(rank([[101,'a'],[NaN,'invalid']],d).peaks.map(b=>[b.start,b.end]),[[90,120]])
})
test('decode XML references once; a HTML challenge with italic text (or a d element) is not a Bilibili envelope',()=>{
  for(const doc of ['<html><i>wait</i></html>','<html><d p="0">no</d></html>','<!-- <i></i> -->','<i>broken']){
    assert.deepEqual(parseDanmaku(doc),{blocked:true,all:[]})
  }
  for(const doc of ['<?xml version="1.0"?><i></i>','<i/>'])assert.deepEqual(parseDanmaku(doc),{blocked:false,all:[]})
  const {all}=parseDanmaku('<i><d p="0,1,25,42">&amp;lt; &#65; &#x42; &apos; &#0;</d><d p=",1,1,1">unknown</d></i>')
  assert.deepEqual(all.map(r=>[r.t,r.hasTime,r.text]),[[0,true,"&lt; A B ' &#0;"],[0,false,'unknown']])
})
test('selected page supplies CID; no-target preview never publishes, failed diagnostics never confirm',async()=>{
  const events=[];let xml='<i><d p="0,1,25,42">P2</d></i>',failWrite=false
  const ports={
    view:async(bv,p)=>{events.push(['view',p]);return {cid:p===2?222:111,title:'V',owner:'U',dur:60,p,pages:2}},
    xml:async cid=>{events.push(['xml',cid]);return xml},tuning:()=>({dmBucketSec:30,dmTop:5,unitLimit:1000}),
    clip:s=>s,fmtSec:String,info(){},error(){},stdout:s=>events.push(['preview',JSON.parse(s)]),
    publish:(f,s)=>{if(failWrite)throw Error('refused');events.push(['write',f,JSON.parse(s)])},diagnose:()=>{throw Error('original exists')},written:f=>events.push(['V1',f])
  }
  const run=out=>runDanmaku('BVfixture',2,{format:'json',out},ports)
  assert.equal(await run(''),0);assert.deepEqual(events.slice(0,2),[['view',2],['xml',222]]);assert.deepEqual(events.map(x=>x[0]),['view','xml','preview']);assert.equal(events[2][1].video.p,2)
  events.length=0;assert.equal(await run('chosen.json'),0);assert.deepEqual(events.map(x=>x[0]),['view','xml','write','V1']);assert.equal(events[2][2].cid,222)
  events.length=0;failWrite=true;await assert.rejects(run('chosen.json'),/refused/);assert.deepEqual(events.map(x=>x[0]),['view','xml'])
  events.length=0;xml='<html><i>wait</i></html>';assert.equal(await run('old.json'),1);assert.deepEqual(events.map(x=>x[0]),['view','xml','preview']);assert.equal(events[2][1].ok,false)
})
