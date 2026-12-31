import assert from 'node:assert/strict'
import {withHost,root} from './host-entry-probe.mjs'
const bv='BV1mK411c7Zs',out='exports/项目 (左)（source=fixture）.json'
const cases=[
 ['sub '+bv+' --out "'+out+'" --format json',['sub',bv,'--out',out,'--format','json']],
 ['sub --out="'+out+'" '+bv+' --format json',['sub',bv,'--out',out,'--format','json']],
 ['sub '+bv+' --out="--first a.json" --format json',['sub',bv,'--out=--first a.json','--format','json']],
 ['comments '+bv+' --out output.json 2',null],
 ['comments '+bv+' --out "output.json" 2',['comments',bv,'2','--out','output.json']],
 ['comments '+bv+' 2 --out output.json',['comments',bv,'2','--out','output.json']],
 ['local --out output.json "input a.mp4"',['local','input a.mp4','--out','output.json']],
 ['local input a.mp4 --out output.json',['local','input a.mp4','--out','output.json']],
 ['local --out "output a.json" input a.mp4',['local','input a.mp4','--out','output a.json']],
 ['sub '+bv+' --out exports/bare space.json --format json',null],
 ['sub --out exports/bare space.json '+bv+' --format json',null],
 ['local --out exports/bare input a.mp4 --format json',null],
 ['sub '+bv+' --out "x y.json --format json',null],
 ['sub '+bv+' --out="x y"tail --format json',null],
 ['sub '+bv+' --out="../x y.json" --format json',null],
 ['sub '+bv+' --out="C:/x y.json" --format json',null],
 ['sub --out out/bvish '+bv+' --format json https://www.bilibili.com/video/'+bv+'/?p=2',null],
 ['sub --out "out/bvish '+bv+'" --format json https://www.bilibili.com/video/'+bv+'/?p=2',['sub','https://www.bilibili.com/video/'+bv+'/?p=2','--out','out/bvish '+bv,'--format','json']],
 ['comments '+bv+' --out discarded.json 2 --out=selected.json --format json',['comments',bv,'2','--out','selected.json','--format','json']],
 ['comments '+bv+' --out=selected.json --out discarded.json 2 --format json',['comments',bv,'2','--out','selected.json','--format','json']],
 ['comments '+bv+' --out=selected.json 2 --out discarded.json --format json',null],
 ['comments '+bv+' --out=selected.json 2 --out=discarded.json --format json',null],
 ['search x "one" "two"',['search','x "one" "two"']],
]
const result=await withHost(async ({call})=>{
 for(const [line,expected] of cases){
  const x=await call('slash',line);
  // The argv probe emits no write-after receipt. Explicit list/local export may not claim success.
  const needsReceipt=expected!==null&&['comments','local'].includes(expected[0])
  assert.equal(x.result.kind==='success',expected!==null&&!needsReceipt,line)
  if(needsReceipt)assert.match(x.result.text,/导出未确认|无法确认本次写入/)
  assert.deepEqual(x.calls.map(c=>c.argv),expected?[expected]:[],line)
 }
 return {passed:cases.length}
},{repo:process.argv[2]||root})
console.log(JSON.stringify(result))