import test from 'node:test'
import assert from 'node:assert/strict'
import { frameMembers } from '../../lib/frame-members.mjs'
const bv = frameMembers('bv',{bv:'BV1mock00001',flags:''})
test('read receipt: explicit (possibly sparse) members vs legacy count, no replacement or authority from extras',()=>{
  const names=bv.names(1000), disk=[...names,'notes.jpg','f_0m10s.jpg','BV1mock00001-1001.jpg']
  assert.deepEqual(bv.read({files:[...disk.slice(0,1000).reverse(),'notes.jpg','../oops.jpg','source.mp4',names[3]]},disk),names)
  assert.deepEqual(bv.read({frames:120},disk),names.slice(0,120))
  assert.deepEqual(bv.read({files:[names[0],names[999]]},disk.slice(1)),[names[999]])
  assert.deepEqual(bv.read({files:['notes.jpg'],frames:1000},disk),[])
  assert.deepEqual(bv.read({files:[],frames:120},disk),names.slice(0,120))
  assert.deepEqual(bv.read({files:["source.mp4"],frames:120},disk),names.slice(0,120))
  assert.deepEqual(bv.read({files:[]},disk),[])
  assert.deepEqual(bv.read({files:["source.mp4"]},disk),[])
  assert.deepEqual(bv.read({},disk),[])
  assert.deepEqual(bv.read({frames:2},['BV1mock00001-001.jpg',names[1]]),[names[1]])
})
test('scene sequences retain their ordinals; timestamp batches retain requested order, only present exact identities',()=>{
  assert.deepEqual(bv.read({files:[bv.names(5)[4],bv.names(5)[2]]}, bv.names(6)),[bv.names(5)[2],bv.names(5)[4]])
  const at=frameMembers('at',{times:[750,5,60],flags:''})
  const disk=['f_0m05s.jpg','f_12m30s.jpg','f_1m00s.jpg','f_0m06s.jpg',...bv.names(1)]
  for (const m of [{frames:3},{frames:3,files:[]},{frames:3,files:['source.mp4']}]) {
    assert.deepEqual(at.read(m,disk),['f_12m30s.jpg','f_0m05s.jpg','f_1m00s.jpg'])
  }
  assert.deepEqual(at.read({files:disk.slice(0,2)},disk),['f_12m30s.jpg','f_0m05s.jpg'])
})