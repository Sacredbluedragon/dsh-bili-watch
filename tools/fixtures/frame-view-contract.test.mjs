import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frameMembers } from '../../lib/frame-members.mjs'
import { frameView, slotRange } from '../../lib/frame-view.mjs'

test('holes in thousand-file range: sampled images and cue windows retain original identities', () => {
  const rule = frameMembers('bv',{bv:'V'})
  const names = rule.names(1000)
  const disk = names.filter(x=>x !== 'V-02.jpg').concat('V-1001.jpg')
  const view = frameView(rule,{files:[...names].reverse(),step:3},disk)
  assert.equal(view.files.length,999)
  assert.deepEqual(view.pick(9)[5],{cell:6,file:'V-626.jpg',sec:1875})
  assert.deepEqual(view.pick(9).at(-1),{cell:9,file:'V-1000.jpg',sec:2997})
  assert.deepEqual(slotRange(1875,2250,3,4000),{displayEnd:1878,cueEnd:2250})
  assert.deepEqual(slotRange(2997,null,0,0),{displayEnd:2997,cueEnd:3002})
})
test('scene and absent step unknown; at uses member times including zero, never compacted positions', () => {
  const seq = frameMembers('bv',{bv:'V'})
  for(const m of [{step:4,scene:true},{},{step:Infinity},{step:0}])
    assert.deepEqual(frameView(seq,{files:['V-40.jpg'],...m},['V-40.jpg']).pick(),[{cell:1,file:'V-40.jpg',sec:null}])
  const at = frameMembers('at',{times:[80,7,0]})
  const list = at.names()
  assert.deepEqual(frameView(at,{files:list,step:99},[list[2],list[0],'f_1m25s.jpg']).pick(),[
    {cell:1,file:'f_1m20s.jpg',sec:80},{cell:2,file:'f_0m00s.jpg',sec:0}])
  assert.deepEqual(frameView(seq,{frames:2,files:[],step:4},seq.names(3)).pick(1),[{cell:1,file:'V-01.jpg',sec:0}])
})
