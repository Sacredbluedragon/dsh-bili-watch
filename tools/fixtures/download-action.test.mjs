import test from 'node:test';import assert from 'node:assert/strict';import {executeInstallPlan,requestDownload,stepRecord,installPlan,installStepsForRun,downloadVerdict,claimDownload,finishDownload,updateInstallFails} from '../../lib/download-action.mjs';
const gate=(id,allowed=true,busy=false)=>({id,actions:{download:{allowed,busy,why:'already ready',busyWhy:'occupied'}}});
test('empty, unknown, unreadable snapshot, all-disabled cannot launch; fresh subset cannot include CUDA',async()=>{
 const ids=['ffmpeg','ytdlp','asr','ocr','model'];let obs=0;const starts=[];const start=(target,steps)=>{starts.push({target,steps});return {started:true,target}};const req=(b,rows)=>requestDownload(b,async()=>{obs++;if(!rows)throw Error();return rows},start,String);
 assert.equal((await req({})).status,400);assert.equal((await req({target:'bad'})).status,400);assert.equal(obs,0);assert.equal((await req({target:'ocr'})).status,400);assert.equal((await req({target:'all'},ids.map(x=>gate(x,false)))).status,400);assert.equal(starts.length,0);
 const r=await req({target:'all'},ids.map(x=>gate(x,x==='ytdlp')));assert.deepEqual(starts,[{target:'all',steps:['ytdlp']}]);assert.equal(r.body.data.results[0].refused.length,4);assert.throws(()=>installPlan('all','cuda'));assert.deepEqual(installPlan('all','ytdlp'),['ytdlp']);assert.deepEqual(installPlan('all'),ids);
});
test('a fresh timestamp, mismatched target, legacy untagged step or a ready artifact are not a receipt',()=>{
 const step=stepRecord('ffmpeg','old',200,{status:'skipped'});for(const s of [step,{...step,runId:undefined},{...step,target:'all',runId:'new'},{...step,runId:'new',at:9}]){
  const steps=installStepsForRun({steps:{ffmpeg:s}},'ffmpeg',10,'new');assert.deepEqual(steps,{});assert.equal(downloadVerdict('ffmpeg',0,null,[{id:'ffmpeg',ok:true}],{install:{steps}}).ok,false)}
 assert.equal(downloadVerdict('ytdlp',0,null,[{id:'ytdlp',ok:true}],{install:{steps:{}}}).ok,false)
});
test('late settlement cannot release the successor or persist any failure in it',()=>{
 const runs=new Map(),busy=new Map();let num=0,stores=0;const claim=()=>claimDownload('ocr',busy,runs,{scriptPresent:true,cudaSupported:true,locked:()=>'',now:()=>10,pid:1,id:()=>String(++num)});const finish=id=>finishDownload('ocr',id,busy,runs,{ok:false,note:'no'},()=>stores++);
 const a=claim();assert.equal(claim().started,false);assert(finish(a.runId));const b=claim();assert(!finish(a.runId));assert.equal(stores,1);assert(busy.has('ocr'));assert.equal(runs.get('ocr').runId,b.runId);assert(finish(b.runId))
});
test('nonzero and installed but un-loadable differ; unrelated failure history remains intact',()=>{
 const steps={cuda:stepRecord('cuda','id',3,{status:'ok'})},ctx={install:{steps}};
 const exited=downloadVerdict('cuda',9,null,null,ctx),unloaded=downloadVerdict('cuda',0,null,[{id:'cuda',ok:false}],ctx);
 assert.match(exited.note,/退出码 9/);assert.doesNotMatch(exited.note,/加载探测/);assert.match(unloaded.note,/加载探测未通过/);
 const old={at:1,note:'old',tail:''},after=updateInstallFails({asr:old},'cuda',exited,steps,['cuda'],'x',4,String);assert.deepEqual(after.asr,old);assert.equal(after.cuda.note,exited.note);
});

test('installer attempts all scheduled native calls after a guide or error; void success, skipped and diagnostics stay distinguishable',async()=>{
 const attempts=[],stored=[],events=[];
 const handlers={asr:()=>{},ocr:()=>{throw Object.assign(Error('pip failed'),{installDetails:{phase:'wheel'}})},ffmpeg:()=>{throw Object.assign(Error('manual guide'),{installStatus:'guide'})},ytdlp:()=>({status:'skipped',version:'fixture'})};
 const ids=['ffmpeg','asr','ocr','ytdlp'];
 const out=await executeInstallPlan(ids,{execute:async id=>{attempts.push(id);return handlers[id]()},persist:(id,res)=>stored.push({id,...res}),event:e=>events.push(e)});
 assert.deepEqual(attempts,ids);assert.deepEqual(stored,[{id:'ffmpeg',status:'guide',note:'manual guide'},{id:'asr',status:'ok'},{id:'ocr',phase:'wheel',status:'failed',note:'pip failed'},{id:'ytdlp',status:'skipped',version:'fixture'}]);
 assert.deepEqual(events.map(e=>e.kind),['start','failed','start','done','start','failed','start','done']);assert.deepEqual(out,{failed:2,exitCode:1});
 const dry=await executeInstallPlan(['ffmpeg'],{execute:async()=>({status:'guide',note:'planned only'}),persist(){},event(){}});assert.deepEqual(dry,{failed:0,exitCode:0})
})
