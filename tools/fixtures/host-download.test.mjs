import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {startHostDownload} from '../../lib/host-download.mjs'
import {claimDownload,stepRecord} from '../../lib/download-action.mjs'

function harness(){
 const busy=new Map(),runs=new Map(),children=[],writes=[],diagnostics=[],persisted=[]
 let seq=0,store={},probe=async()=>[{id:'ytdlp',ok:true}],invalidations=0,launchThrow=null,version='fixture'
 const settle=()=>new Promise(resolve=>setImmediate(resolve))
 const start=()=>{
  const target='ytdlp',claim=claimDownload(target,busy,runs,{scriptPresent:true,cudaSupported:true,locked:()=>'',now:()=>10,pid:1,id:()=>String(++seq)})
  if(!claim.started)return claim
  return startHostDownload({target,ids:[target],runId:claim.runId,startedAt:claim.at,command:'node',detached:false,electron:false,runAsNode:true,lockPath:'/fixture/lock',log:'/fixture/download.log',outLog:'/fixture/out.log'},busy,runs,{
   launch(){if(launchThrow)throw launchThrow;const c=new EventEmitter();c.stdout=new EventEmitter();c.stderr=new EventEmitter();c.unref=()=>{};children.push(c);return c},
   openOutput(){return {write:line=>writes.push(line),close(){}}},
   log:line=>diagnostics.push(line),invalidate:()=>invalidations++,readInstall:()=>store,
   persist:(verdict,tail,steps)=>persisted.push({verdict,tail,steps}),
   probe:{prepare(){},rows:()=>probe(),drop:()=>0,log(){}},ytdlpVersion:async()=>version,defer:setImmediate,errno:()=> 'ENOENT',
  })
 }
 return {start,settle,runs,busy,children,writes,diagnostics,persisted,
   setStore:s=>store=s,setProbe:f=>probe=f,setLaunchError:e=>launchThrow=e,setVersion:v=>version=v,get invalidations(){return invalidations}}
}
test('asynchronous bootstrap failure: close-first/error/duplicate cannot touch the retry',async()=>{
 const h=harness(),a=h.start(),old=h.children[0]
 assert.equal(h.start().started,false)
 old.emit('close',-4058,null);old.emit('error',Object.assign(Error('fixture'),{code:'ENOENT'}))
 await h.settle()
 assert.match(h.runs.get('ytdlp').note,/ENOENT/)
 const b=h.start(),next=h.children[1]
 assert.notEqual(a.runId,b.runId)
 old.stderr.emit('data',Buffer.from('STALE\n'));old.emit('error',Error('stale'));old.emit('close',1,null)
 await h.settle()
 assert.equal(h.persisted.length,1);assert(h.busy.has('ytdlp'));assert.equal(h.runs.get('ytdlp').runId,b.runId)
 next.pid=99;next.emit('error',Error('post-launch control event'))
 assert(h.busy.has('ytdlp'));next.emit('close',1,null);await h.settle()
 assert.equal(h.persisted.length,2);assert.equal(h.busy.size,0);assert(!h.writes.some(s=>s.includes('STALE')))
})
test('launch throw settles with same run identity and retry remains possible',()=>{
 const h=harness();h.setLaunchError(Object.assign(Error('launch'),{code:'EACCES'}))
 const a=h.start();assert.equal(a.started,false);assert.equal(h.runs.get('ytdlp').runId,a.runId)
 assert.match(h.runs.get('ytdlp').note,/EACCES/);assert.equal(h.busy.size,0);h.setLaunchError(null)
 assert.equal(h.start().started,true)
})
test('empty output cannot borrow an old log nor a fresh-looking foreign receipt',async()=>{
 const h=harness(),r=h.start();const c=h.children[0];c.pid=2
 h.setStore({steps:{ytdlp:stepRecord('ytdlp',r.runId,100,{status:'ok'})}})
 c.emit('close',0,null);await h.settle();assert.equal(h.runs.get('ytdlp').state,'failed')
 assert.match(h.runs.get('ytdlp').note,/没有执行脚本/)
 const next=h.start(),d=h.children[1];d.pid=3;d.stdout.emit('data',Buffer.from('ok\n'))
 d.emit('close',0,null);await h.settle();assert.match(h.runs.get('ytdlp').note,/没有本次安装复检结果/)
 assert.notEqual(next.runId,r.runId)
})
test('on close, recheck owns busy until settled; output tail is per child and redacted',async()=>{
 const h=harness(),r=h.start(),c=h.children[0];c.pid=2
 h.setStore({steps:{ytdlp:stepRecord('ytdlp',r.runId,100,{status:'ok'})}})
 let resolve;h.setProbe(()=>new Promise(r=>resolve=r))
 c.stderr.emit('data',Buffer.from('Authorization: Bearer SYNTHETIC_LEAK_CANARY'))
 c.emit('close',0,null)
 assert(h.busy.has('ytdlp'));assert.equal(h.start().started,false);assert.equal(h.runs.get('ytdlp').state,'running')
 await Promise.resolve();resolve([{id:'ytdlp',ok:false}]);await h.settle()
 assert.equal(h.runs.get('ytdlp').state,'failed');assert.match(h.runs.get('ytdlp').note,/复检未通过/)
 assert.equal(h.busy.size,0);assert.equal(h.invalidations,1)
 assert(!JSON.stringify([h.writes,h.persisted,h.diagnostics]).includes('SYNTHETIC_LEAK_CANARY'))
})
test('present row and current successful receipt cannot replace failed fresh version proof',async()=>{
 const h=harness(),r=h.start(),c=h.children[0];c.pid=2
 h.setStore({steps:{ytdlp:stepRecord('ytdlp',r.runId,100,{status:'ok'})}})
 h.setVersion('');c.stdout.emit('data',Buffer.from('ok\n'));c.emit('close',0,null)
 await h.settle()
 assert.equal(h.runs.get('ytdlp').state,'failed');assert.match(h.runs.get('ytdlp').note,/复检未通过/)
 assert.equal(h.persisted[0].steps.ytdlp.status,'ok')
})