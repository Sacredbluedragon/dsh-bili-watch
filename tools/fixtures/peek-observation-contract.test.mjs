import test from 'node:test'
import assert from 'node:assert/strict'
import {peekSlots as read,peekText} from '../../lib/peek-observation.mjs'
const target={bv:'BV1AA411A7BC',p:2,cid:222,pages:2}
const files=['peek-05.jpg','peek-01.jpg','x.jpg','peek-03.jpg','peek-99.jpg']
const base={ok:true,bv:target.bv,p:2,cid:222,files,pcts:[.05,.25,.45,.65,.85],times:[0,4,null,9,14],frames:3}
test('legacy evidence preserves named slots and zero; sparse compact times are not clocks',()=>{
 assert.deepEqual(read(base,target).map(x=>[x.file,x.second]),[['peek-01.jpg',0],['peek-03.jpg',null],['peek-05.jpg',14]])
 assert.deepEqual(read({...base,times:[1,4,9]},target).map(x=>x.second),[null,null,null])
 for(const m of [{...base,source:'videoshot'},{...base,p:1},{...base,cid:undefined},{...base,bv:'other'},{...base,files:null},{...base,files:[...files,files[0]]},{...base,peekVersion:999}]) assert.deepEqual(read(m,target),[])
})
test('modern named receipts check cid; reading status binds filename AND ordinal',()=>{
 const file='peek-03.jpg'
 const m={...base,source:'mp4',cid:222,peekVersion:2,observations:{[file]:{hash:'a'.repeat(64),second:0}}}
 const slots=read(m,target)
 assert.equal(slots.length,1);assert.equal(slots[0].second,0)
 assert.deepEqual(read({...m,cid:111},target),[])
 for (const [r,state] of [[{file,lines:['A'],loadFail:false},'text'],[{file,lines:[],loadFail:false},'blank'],[{file,lines:[],loadFail:true},'unreadable'],[{file:'extra',lines:['A'],loadFail:false},'unverified'],[{file,lines:[]},'unverified']]) assert.equal(peekText(slots,[r])[0].state,state)
})
