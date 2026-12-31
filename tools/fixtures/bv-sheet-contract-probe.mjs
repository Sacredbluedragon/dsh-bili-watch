import assert from 'node:assert/strict'
import { bvSheet } from '../../lib/bv-sheet.mjs'
import { sheetFixture,exerciseSheet } from './bv-sheet-fixture.mjs'
const x=await exerciseSheet()
assert.equal(x.closed,1)
assert.equal(x.outcome.kind,'made')
assert.deepEqual(x.outcome.detail.cells.map(x=>[x.file,x.sec]),[['frame-01.jpg',0],['frame-03.jpg',10]])
assert.deepEqual(x.renders[0].map(x=>[x.file,x.sec]),x.outcome.detail.cells.map(x=>[x.file,x.sec]))
assert.deepEqual(x.writes[0].cells,x.outcome.detail.cells)
assert(x.logs.includes('  r1c1 0-5')&&x.logs.includes('  r1c2 10-15'))
let closed=0
await assert.rejects(bvSheet('BV1mock00001',{},sheetFixture([],{acquire:async()=>({render:()=>({kind:'ffmpegFailure',error:Error('decode failed')}),close:()=>closed++})})),/decode failed/)
assert.equal(closed,1)
console.log(JSON.stringify(x))
const mixedLogs=[], mixedWarnings=[]
const mixed=await bvSheet('BV1mock00001',{p:2,grid:'3x3',cues:true},sheetFixture(mixedLogs,{
  warn:line=>mixedWarnings.push(line),
  fetchSubtitle:async()=>({ok:true,cues:[
    {from:0,to:2,content:'TRUE_ZERO'}, {from:null,to:3,content:'MISSING_START_NULL'},
    {from:' ',to:3,content:'MISSING_START_BLANK'}, {from:true,to:4,content:'INVALID_START_BOOL'},
    {from:9,to:6,content:'REVERSED'}, {from:9,content:'MISSING_END'},
    {from:'10',to:'12',content:'KNOWN_LATER'}
  ]})
}))
assert.equal(mixed.kind,'made')
assert.deepEqual(mixedLogs.filter(l=>l.startsWith('    │ ')),['    │ TRUE_ZERO','    │ KNOWN_LATER'])
assert.match(mixedWarnings.join('\n'),/5 条没有可靠时间范围/)
