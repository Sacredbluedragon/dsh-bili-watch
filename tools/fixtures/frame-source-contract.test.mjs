import test from 'node:test'
import assert from 'node:assert/strict'
import {batchProof,sourceEvidence,chooseSource} from '../../lib/frame-source.mjs'
test('current, historical and private inputs are distinct',()=>{
 const t={bv:'BVdemo',p:2,cid:222}, h='f'.repeat(64), m={...t,ok:true,sourceHash:h,files:['a.jpg','b.jpg'],frames:2,frameHashes:[h,h]}
 assert.deepEqual([...batchProof(m,t).keys()],m.files)
 assert.equal(batchProof({...m,files:[...m.files,'BVdemo.mp4']},t).size,2)
 for(const x of [{cid:333},{p:1},{cid:null},{sourceHash:''},{files:['a.jpg','a.jpg']},{files:['../a.jpg','b.jpg']},{frameHashes:[]}]){
  assert.equal(batchProof({...m,...x},t),null)
 }
 assert.equal(sourceEvidence({...t,ok:true,sourceHash:h,peekVersion:2,source:'mp4'},t),h)
 assert.equal(sourceEvidence({...t,ok:true,sourceHash:h,peekVersion:2,source:'videoshot'},t),null)
 for(const [present,fresh,ownedHash,selectedHashes,want] of [[false,false,null,[],'publish'],[true,false,h,[h],'snapshot'],[true,true,h,[h],'private'],[true,false,h,[],'private'],[true,false,null,[h],'private']]){
  assert.equal(chooseSource({present,fresh,ownedHash,selectedHashes}),want)
 }
})
