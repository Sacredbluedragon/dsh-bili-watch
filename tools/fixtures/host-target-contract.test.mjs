import {test} from 'node:test'
import assert from 'node:assert/strict'
import {slashTarget,toolTarget} from '../../lib/host-commands.mjs'
const line = (command, raw) => slashTarget(command, raw, Array.from(raw.matchAll(/\S+/g), m => ({text:m[0],start:m.index,end:m.index+m[0].length})))
test('comments count lives only in the counted role; omitted differs from explicit zero', () => {
  assert.deepEqual(line('comments','BV123 3'), {bv:'BV123', count:'3'})
  assert.deepEqual(toolTarget('comments',{bv:' BV123 ',num:3}), {errors:[],bv:'BV123',count:'3'})
  assert.equal(toolTarget('comments',{bv:'BV123'}).count,'')
  assert.match(toolTarget('comments',{bv:'BV123',num:0}).errors.join(), /正整数/)
  assert.match(toolTarget('view',{bv:'BV123',num:2}).errors.join(), /不接受 num/)
})
test('models do not need slash quoting and cannot invoke private routes', () => {
  assert.equal(line('local','"月面  录音.wav"').bv,'月面  录音.wav')
  assert.equal(toolTarget('local',{bv:'月面  录音.wav'}).bv,'月面  录音.wav')
  assert.equal(line('search','白龙 夜读').bv,'白龙 夜读')
  assert.equal(toolTarget('search',{keyword:'白龙 夜读'}).bv,'白龙 夜读')
  assert.match(toolTarget('clean',{}).errors.join(), /不支持/)
})
