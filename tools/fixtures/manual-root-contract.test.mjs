import test from 'node:test';import assert from 'node:assert/strict';import {manualPreview,manualExecution,manualGate} from '../../lib/manual-root.mjs';
const normal={files:1,bytes:0,removedItems:1,plan:[],dryRun:false,direct:[],recycled:['a'],skipped:[],failed:[],emptyRemoved:[],overflow:{count:0,bytes:0}};
const all={...normal,files:3,plannedFiles:3,items:1,removedFiles:1,plan:[{files:3,bytes:12}]};
test('ordinary executed files; full plannedFiles versus actual removedFiles, bytes and entries',()=>{
 const x=manualExecution(normal,false,false),y=manualExecution(all,true,true);
 assert.equal(x.manualRoot.facts.executionPlan,null);assert.deepEqual(x.manualRoot.facts.actual,{files:1,bytes:0,entries:1,directFiles:0,recycledFiles:1});
 assert.deepEqual(y.manualRoot.facts.executionPlan,{entries:1,files:3,bytes:12});assert.deepEqual(y.manualRoot.facts.actual,x.manualRoot.facts.actual);assert.equal(y.manualRootSummary,x.manualRootSummary);assert.doesNotMatch(y.manualRootSummary,/永久/);
 const f=manualExecution({...all,removedItems:undefined},true,true).manualRoot.facts;assert.equal(f.actual.entries,null);
});
test('refusal before HTTP flattening: a zero with design alone is not refusal',()=>{
 const empty={...all,removedItems:0,files:0,plannedFiles:0,items:0,removedFiles:0,plan:[],recycled:[],skipped:[{kind:'design',why:'opaque'}]};
 const r=manualExecution({...empty,refused:'opaque'},true,true);assert.equal(r.manualRoot.facts.phase,'refused');assert.equal(r.partial,true);assert.match(r.why,/opaque/);assert.equal(r.needRepreview,true);
 const b=manualExecution(empty,true,true);assert.equal(b.manualRoot.facts.phase,'run');assert.equal(b.partial,false);
});
test('early live = no dispatch; late per-entry lock = real run with completed siblings',()=>{
 assert.equal(manualGate(false,true,false,false).manualRoot.facts.phase,'refused');
 const late=manualExecution({...normal,skipped:[{kind:'locked',why:'anonymous'}]},false,true);
 assert.equal(late.manualRoot.facts.phase,'run');assert.equal(late.manualRoot.facts.actual.files,1);assert.equal(late.locked,true);assert.equal(late.cliFailed,true);assert.match(late.manualRootSummary,/部分完成/);
 assert.equal(manualExecution({...all,skipped:[{kind:'locked'}]},true,false).cliFailed,false);
});
test('no invented empty shell on empty confirmation; changed after empty needs preview',()=>{
 const r={...all,removedItems:0,files:0,plannedFiles:0,items:0,removedFiles:0,plan:[],recycled:[],skipped:[{kind:'empty',scope:'confirmation'}]};
 const a=manualExecution(r,true,true);assert.equal(a.clearState,'empty');assert.doesNotMatch(a.manualRootSummary,/空目录|重新预览/);
 const b=manualExecution({...r,skipped:[...r.skipped,{kind:'changed'}]},true,true);assert.equal(b.clearState,'all-stale');assert.match(b.manualRootSummary,/重新预览/);
});
test('preview does not report executed, validate units, fail closed on contradictory observations',()=>{
 const p={dryRun:true,plan:[{files:1,bytes:0}],files:1,bytes:0,skipped:[],failed:[]};
 assert.equal(manualPreview(p,false).manualRootSummary,'本次将删除 1 项 / 1 个文件 / 0 字节');assert.equal(manualPreview(p,false).manualRoot.facts.plan.files,1);assert.equal(manualPreview({...p,recycled:['x']},false).manualRoot.facts,null);
 assert.equal(manualExecution({...normal,files:8},false,true).manualRoot.facts,null);
});
test('no caller data in anonymous facts; remarks are not file counts; round trip',()=>{
 const x=manualExecution({...normal,skipped:[{kind:'overflow',name:'private name'}],overflow:{count:2,bytes:7},failed:[{why:'private reason'}]},false,true);const wire=JSON.stringify(x.manualRoot);assert.doesNotMatch(wire,/private/);
 const f=JSON.parse(wire).facts;assert.equal(f.failedRecords,1);assert.equal(f.overflow.files,2);assert.equal(f.actual.recycledFiles,1);assert.match(x.manualRootSummary,/部分完成/);
});
