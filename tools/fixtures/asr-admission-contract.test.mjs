import test from 'node:test'
import assert from 'node:assert/strict'
import { asrAdmission } from '../../lib/asr-admission.mjs'

const limits = { asrMaxSec: 1200, asrMemMB: 1024 }
const text = { via: 'text', fast: false, legacy: false, ready: true }
const direct = { via: 'direct' }

test('text preference and verified cache precede resource limits; empty duration is not zero', () => {
  assert.equal(asrAdmission({...text, fast: true, legacy: true, ready:false}, 2000, limits, 0), 'fast')
  assert.equal(asrAdmission({...text, legacy:true, ready:false}, 2000, limits, 0), 'reuse')
  assert.equal(asrAdmission({...text, ready:false}, 2000, limits, 0), 'unavailable')
  for (const missing of [undefined, NaN]) {
    assert.equal(asrAdmission(text, missing, limits, 0), 'unknown-duration')
    assert.equal(asrAdmission(direct, missing, limits, 0), 'run')
  }
})
test('both admission points share cutoffs; only text may inspect existing output on memory refusal', () => {
  for(const stage of [text, direct]) {
    for(const [duration, memory, expected] of [[0,0,'run'],[180,0,'run'],[181,1023,'memory'],[181,1024,'run'],[1200,1024,'run'],[1201,0,'duration']]) {
      const action = expected === 'memory' && stage === text ? 'probe-current' : expected
      assert.equal(asrAdmission(stage, duration, limits, memory), action, JSON.stringify({stage,duration,memory}))
    }
  }
})
