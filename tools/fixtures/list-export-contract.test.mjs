import test from 'node:test'
import assert from 'node:assert/strict'
import { writtenNotice, explicitListExport, explicitLocalExport } from '../../lib/written-path.mjs'
import { isListExportCommand, evaluateOutputPlan } from '../../lib/output-contract.mjs'
for (const cmd of ['comments', 'danmaku']) {
  test(cmd + ': v1, one child until its first finish', () => {
    const target='--片 名（2）.json', argv=[cmd,'x','--format=JSON','--out='+target]
    assert(isListExportCommand(cmd))
    assert.equal(evaluateOutputPlan({cmd,argv}).outRaw,target)
    const wire=writtenNotice(cmd,target), make=()=>explicitListExport(argv)
    assert.deepEqual(wire,{biliWatchExport:{v:1,command:cmd,path:target}})
    for(const [events,code,want] of [
      [[{biliWatchUnit:'other'},wire,{other:1}],0,target],
      [[],0,null],[[wire,wire],0,null],[[wire],23,null],[[wire],null,null],[[wire],-3,null],
      [[{biliWatchExport:{...wire.biliWatchExport,command:'sub'}}],0,null],
      [[{biliWatchExport:{...wire.biliWatchExport,path:target+' '}}],0,null],
      [[{biliWatchExport:{...wire.biliWatchExport,v:2}}],0,null],
      [[{biliWatchExport:null},wire],0,null],[[{biliWatchExport:'bad'}],0,null],
      [[{biliWatchExport:{v:'1',command:cmd,path:target}}],0,null],
      [[{biliWatchExport:{...wire.biliWatchExport,future:'ok'}}],0,target],
    ]) {
      const a=make();for(const m of events) a.receive(m)
      assert.equal(a.finish(code),want)
      a.receive(wire);assert.equal(a.finish(0),want)
    }
    assert.equal(make().finish(0),null)
    assert.equal(explicitListExport(['sub','--out=x']),null)
    assert.equal(explicitListExport([cmd]).finish(0),null)
  })
}

test('local confirms one absolute post-write event, not a relative list target or human prose', () => {
  const path = 'notes （source=fixture）', absolute = (s) => '/work/' + s
  for (const a of [['--out',path],['--out='+path]]) {
    const make = () => explicitLocalExport(['local', ...a],absolute)
    const wire = writtenNotice('local',absolute(path))
    for (const [events,code,want] of [
      [[wire],0,absolute(path)], [[],0,null], [['✓ 已写入 '+absolute(path)],0,null],
      [[writtenNotice('local',path)],0,null], [[writtenNotice('danmaku',absolute(path))],0,null],
      [[wire,wire],0,null], [[wire],19,null], [[wire],null,null],
    ]) {
      const op=make(); for(const event of events) op.receive(event)
      assert.equal(op.finish(code),want)
      op.receive(wire);assert.equal(op.finish(0),want)
    }
  }
  for (const cmd of ['sub','text','comments','danmaku']) assert.equal(explicitLocalExport([cmd,'--out',path],absolute),null)
  assert.equal(explicitLocalExport(['local'],absolute),null)
})

import { deliverListJson } from '../../lib/list-publication.mjs'
test('list storage policy: no acknowledgement before commit, no old-file authority from a diagnostic', () => {
 const out='原 稿 #.json', ok={ok:true,source:'comments',count:1,items:['行']}, diag={ok:false,source:'danmaku',count:0,items:[]}
 const steps=[]; let fail=false
 const ports={publish:(p,b)=>{assert.equal(p,out);assert.equal(JSON.parse(b).items[0],'行');if(fail)throw Error('refused');steps.push('commit')},written:p=>{assert.equal(p,out);steps.push('receipt')},error:()=>steps.push('info'),stdout:b=>{assert.equal(JSON.parse(b).ok,false);steps.push('stdout')},diagnose:()=>{steps.push('exclusive');throw Error('old exists')}}
 assert.equal(deliverListJson(out,ok,ports),0);assert.deepEqual(steps.splice(0),['commit','receipt','info'])
 fail=true;assert.throws(()=>deliverListJson(out,ok,ports),/refused/);assert.deepEqual(steps,[])
 assert.equal(deliverListJson(out,diag,ports),1);assert.deepEqual(steps.splice(0),['exclusive','info','stdout'])
 assert.equal(deliverListJson('',diag,ports),1);assert.deepEqual(steps,['stdout'])
})
