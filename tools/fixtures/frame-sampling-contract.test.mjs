import { spawnSync } from 'node:child_process'
import test from 'node:test'
import assert from 'node:assert/strict'
import { autoStep, resolveStep } from '../../lib/frame-sampling.mjs'
import { framesCacheHit } from '../../lib/media.mjs'
import { frameMembers } from '../../lib/frame-members.mjs'

test('default grid belongs to the source and known duration; explicit BV step has an unknown-duration floor', () => {
  for (const [d, expected] of [[0,2],[120,2],[121,5],[300,5],[301,10],[900,10],[901,20]]) assert.equal(autoStep(d), expected)
  for (const [src, step, dur, n] of [
    ['bv',3,0,10],['bv',18,null,18],['bv',3,24,3],['bv',0,301,10],
    ['local',0,301,15],['local',0,0,5],['local',0,24,2],['local',3,null,3],
    ['generic',0,0,2],['generic','4',0,4]
  ]) assert.equal(resolveStep(step,dur,src), n)
})

test('point cache uses the same canonical files as the consumer; no new cross-stride source assumption', () => {
  const times=[2,8], at=frameMembers('at',{times}), names=at.planned()
  const m={ok:true, step:2, scene:false, frames:2, times, files:names}
  const hit=(patch={}, disk=names, points=times, step=2) =>
    framesCacheHit({...m,...patch},step,false,points,disk,null,at.accept,at.planned())
  assert.ok(hit())
  assert.equal(hit({},names,times,6),false)
  assert.equal(hit({},names,[2,9]),false)
  for(const files of [[names[0],'f_0m09s.jpg'],[names[0],names[0]],['f_00m02s.jpg',names[1]]]) {
    assert.equal(hit({files},[...new Set([...names,...files])]),false)
  }
  assert.equal(hit({},names.slice(0,1)),false)
  assert.equal(hit({frames:1,files:[names[1]]}),true) // intentionally sparse, keep the actual point
  for(const files of [undefined,[],['source.mp4']]) {
    assert.equal(hit({files}),true)
    assert.equal(hit({files},['f_00m02s.jpg',names[1]]),false)
  }
  assert.equal(hit({times:null}),false)
  assert.equal(framesCacheHit({...m,scene:true,times:null},6,true,null,names),false)
})

import { parseAtTimes, previewAtTimes } from '../../lib/frame-sampling.mjs'
import { sheetPlan } from '../../lib/sheet-plan.mjs'
import { frameView } from '../../lib/frame-view.mjs'

test('points and ranges: valid seconds, boundary warning and validation are shared with capture', () => {
  for (const [expr,dur,step,want] of [
    ['9,00:01,4,1',24,0,[1,4,9]], ['00:01.4-00:03.9',4,1.4,[1,3]],
    ['0,0.5,0.49,9.6',10,0,[0,1]], ['0-11',20,0,[0,5,10]],
    ['0,100',null,0,[0,100]], ['1-7',10,0.5,[1,2,3,4,5,6,7]]
  ]) {
    const warn=[]
    assert.deepEqual(parseAtTimes(expr,dur,step,s=>warn.push(s)),want)
    const p=previewAtTimes(expr,dur,step,4096)
    assert.equal(p.kind,'ready'); assert.deepEqual(p.seconds,want)
    assert.deepEqual(warn,p.warning?[p.warning]:[])
  }
  for(const expr of ['2-1','bad','10','9.6',',,','0.2-1.2']) {
    assert.throws(()=>parseAtTimes(expr,10,0))
    assert.throws(()=>previewAtTimes(expr,10,0,4096))
  }
  assert.equal(parseAtTimes('',24,0),null)
  assert.throws(()=>parseAtTimes('3-9',null,0),/时长/)
  assert.equal(previewAtTimes('3-9',null,0,4096).kind,'deferred')
  assert.equal(previewAtTimes('1-9',20,1,2).kind,'deferred')
  assert.throws(()=>previewAtTimes('1-9,wrong',null,1,2),/格式/)
})

test('explicit sheet describes all capture targets and only the slots actually possible; sparse is conditional', () => {
  const pts=[1,4,9], reader=frameMembers('at',{times:pts}), files=reader.names()
  for(const [grid,n] of [['1x1',1],['2x1',2],['3x1',3],['5x5',25]]) {
    const plan=sheetPlan({at:'9,4,1',grid,dur:24})
    assert.deepEqual(plan.times,frameView(reader,{files},files).pick(n).map(r=>r.sec))
    assert.match(plan.lines[1],/1s 4s 9s（共 3 个）/)
    assert.match(plan.lines[1],/若全部取到/)
    assert.equal(plan.lines.length,4); assert.equal(plan.cellSec,null)
  }
  assert.deepEqual(frameView(reader,{files:files.slice(0,2)},files.slice(0,2)).pick(2).map(x=>x.sec),[1,4])
  assert.match(sheetPlan({at:'9,99',grid:'2x1',dur:24}).lines[1],/范围内/)
  assert.match(sheetPlan({at:'9',dur:null}).lines[1],/片尾未核/)
  assert.match(sheetPlan({at:'0-9',dur:24,step:1,maxFrames:3}).lines[1],/冷抽超出 3/)
  assert.deepEqual(sheetPlan({at:'0-12',dur:null}).times,[])
  assert.match(sheetPlan({at:'0-12',dur:null}).lines[1],/--dur/)
  assert.deepEqual(sheetPlan({grid:'2x1',dur:24}).times,[6,18])
})

test('a dense ascending segment wholly outside the known rounded tail is not an undecidable preview', () => {
  const tail='0:10.8-0:10.9', partial='0:10.4-0:10.9'
  for(const expr of [tail,tail+',11,12','12,'+tail]) {
    assert.throws(()=>previewAtTimes(expr,11,0.00001,4096),/earlier|\u65e9\u4e8e\u7247\u5c3e/)
  }
  const p=previewAtTimes(tail+',2',11,0.00001,4096)
  assert.equal(p.kind,'ready');assert.deepEqual(p.seconds,[2]);assert.ok(p.warning)
  assert.equal(previewAtTimes(partial,11,0.00001,4096).kind,'deferred')
  assert.equal(previewAtTimes(tail,null,0.00001,4096).kind,'deferred')
  for (const expr of [tail+',bad','bad,'+tail,tail+',2-1']) assert.throws(()=>previewAtTimes(expr,11,0.00001,4096),/\u683c\u5f0f|\u8d77\u70b9/)
  assert.throws(()=>parseAtTimes(tail,11,0.00001),/\u65e9\u4e8e\u7247\u5c3e/)
})

test('dense real requests skip duplicate seconds, not upper limits or IEEE precision failures', () => {
  // A broken fast path must fail this check rather than wedge the test runner.
  const mod = new URL('../../lib/frame-sampling.mjs',import.meta.url).href
  const script = `import assert from 'node:assert/strict';
    import {parseAtTimes, previewAtTimes} from ${JSON.stringify(mod)};
  assert.deepEqual(parseAtTimes('0-1,0:00.500-0:01.3,3',8,1e-10),[0,1,3])
  assert.deepEqual(parseAtTimes('0:01.499-0:01.4991',8,1e-10),[1,2]) // historical +.001 tolerance
  assert.throws(()=>parseAtTimes('0-1',8,Number.MIN_VALUE),/超出可表示的精度/)
  assert.throws(()=>parseAtTimes('1-2,syntax',8,2**-54),/超出可表示的精度/)
  assert.equal(previewAtTimes('0-1',8,1e-10,4096).kind,'deferred')
  `
  const p=spawnSync(process.execPath,['--max-old-space-size=64','--input-type=module','-e',script],
    {timeout:5000,maxBuffer:65536,encoding:'utf8',windowsHide:true})
  assert.equal(p.status,0,p.error?.message || p.stderr)
  // Just below a half-second edge, step + starting parity creates real drift:
  // compare the actual legacy recurrence, not start + n*step.
  for(const start of [0,.499,.5,.999,1.499,3.499,7.499]) {
    for(const step of [0.00013,0.0005,0.001,0.013,0.031249]) {
      const end=start+0.5, want=new Set()
      for(let t=start;t<=end+.001;t+=step) want.add(Math.round(t))
      assert.deepEqual(parseAtTimes('0:'+start+'-0:'+end,12,step),[...want])
    }
  }
})

test('storage path discovery never links the media executor; batch tags keep their disk spelling', () => {
  const base = new URL('../../lib/', import.meta.url).href
  const hook = "export async function resolve(s,c,next){ const r=await next(s,c); if(r.url===" +
    JSON.stringify(new URL('media.mjs',base).href) + ") throw Error('storage loaded media.mjs'); return r }"
  const script = `import {register} from 'node:module'; import assert from 'node:assert/strict';
    import {basename} from 'node:path';
    register('data:text/javascript,'+encodeURIComponent(${JSON.stringify(hook)}), import.meta.url);
    const base=${JSON.stringify(base)};
    const paths=await import(new URL('work-unit.mjs',base));
    await import(new URL('cache-path.mjs',base)); await import(new URL('legacy-bv-output.mjs',base));
    await import(new URL('cache-own.mjs',base));
    assert.equal(basename(paths.genFramesDir('root','gen-unit',0,121)),'5s');
    assert.equal(basename(paths.genFramesDir('root','gen-unit',1.5,121)),'1.5s');
    assert.equal(paths.atDirTag(null), null);
    assert.equal(paths.atDirTag([1,4]), 'at-2p-df1ff7ae');`
  const p=spawnSync(process.execPath,['--input-type=module','-e',script],
    {timeout:7000,maxBuffer:65536,encoding:'utf8',windowsHide:true})
  assert.equal(p.status,0,p.error?.message || p.stderr)
})
