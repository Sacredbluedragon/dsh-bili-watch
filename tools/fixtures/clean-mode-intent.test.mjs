// Public entry coverage uses the registered HTTP and real CLI runs. This regression isolates
// policy invariants, including the single malformed-array request vs two legitimate flags.
import assert from 'node:assert/strict'
import {resolveCleanMode} from '../../lib/clean-policy.mjs'
const cfg={deleteMode:'recycle'}
for(const val of [undefined,null,'','smart','recycle'])assert.deepEqual(resolveCleanMode(cfg,null,val),{ok:true,mode:'recycle'})
assert.deepEqual(resolveCleanMode(cfg,null,'permanent'),{ok:true,mode:'permanent'})
assert.deepEqual(resolveCleanMode(cfg,null,'smart','recycle'),{ok:true,mode:'recycle'})
for(const val of [' ',false,{},[],['smart'],'RECYCLE',99]){
  assert.equal(resolveCleanMode(cfg,null,val).source,'request')
}
for(const args of [['permanent','smart'],['recycle','permanent']]){
  assert.equal(resolveCleanMode(cfg,null,...args).source,'request')
}
assert.equal(resolveCleanMode({deleteMode:null},null,'permanent').source,'config')
assert.equal(resolveCleanMode(cfg,{kind:'parse'},'bogus').source,'config')
console.log('clean-mode intent: placeholders, values, conflicts, config priority passed')
