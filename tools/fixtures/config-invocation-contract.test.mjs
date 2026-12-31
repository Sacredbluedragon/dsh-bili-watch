import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join,dirname,basename,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {PassThrough} from 'node:stream'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import {readJsonOrBackup,readDepsConfig,parseDepsConfig,writeJsonAtomic,renameWithRetry,DEPS_CONFIG_NAME} from '../../lib/config.mjs'
import {resolveInvocationTuning,encodeHostedTuning,decodeHostedTuning} from '../../lib/tuning.mjs'
import {applyTuningPatch} from '../../lib/settings.mjs'
import {pythonInstallPlan} from '../../lib/installer-python.mjs'
import {withHost} from './host-entry-probe.mjs'
const repo=fileURLToPath(new URL('../..',import.meta.url))
const dispose=root=>{assert.equal(dirname(root),resolve(tmpdir()));assert.match(basename(root),/^f-config-/);fs.rmSync(root,{recursive:true,force:true})}
test('read/write same deps record, damaged bytes remain on repeated read, failed rename preserves user files',()=>{
 const root=fs.mkdtempSync(join(tmpdir(),'f-config-'))
 try{
  const p=join(root,DEPS_CONFIG_NAME),user=join(root,'用户 文件.txt')
  fs.writeFileSync(user,'user bytes')
  assert.deepEqual(readDepsConfig(p),{value:{},problem:null})
  for(const text of ['  ','[]','null','17','"x"']){
   fs.writeFileSync(p,text);assert.deepEqual(readDepsConfig(p),{value:{},problem:null})
   assert.deepEqual(parseDepsConfig(text),{});assert.equal(fs.readFileSync(p,'utf8'),text)
  }
  fs.writeFileSync(p,'{"bad":')
  for(let i=0;i<2;i++){assert.equal(readDepsConfig(p).problem.kind,'parse');assert.equal(fs.readFileSync(p,'utf8'),'{"bad":')}
  assert.deepEqual(fs.readdirSync(root).sort(),[DEPS_CONFIG_NAME,'用户 文件.txt'].sort())
  assert.equal(readJsonOrBackup(join(user,DEPS_CONFIG_NAME),{}).problem.kind,'read')
  const old={proj:join(root,'旧 路径'),marker:'保留',asrTimeoutSec:'1200',asrMaxSec:600,toolTextCap:2000,unknownZero:0}
  writeJsonAtomic(p,old)
  const {next}=applyTuningPatch(readDepsConfig(p).value,{toolTextCap:3000})
  writeJsonAtomic(p,next)
  assert.deepEqual(readDepsConfig(p).value,{...old,toolTextCap:3000})
  assert.equal(fs.readFileSync(p,'utf8'),JSON.stringify({...old,toolTextCap:3000},null,2))
  const install=pythonInstallPlan({deps:root,root,win:false,env:{}},{read:p=>fs.readFileSync(p,'utf8'),exists:fs.existsSync,join})
  assert.equal(install.proj,old.proj)
  assert.equal(install.install.asrVenv,join(root,'.venv-asr'))
  writeJsonAtomic(p,next,0,{mode:0o600})
  assert.equal(fs.readFileSync(p,'utf8'),JSON.stringify(next))
  if(process.platform!=='win32')assert.equal(fs.statSync(p).mode&0o777,0o600)
  const dest=join(root,'existing');fs.mkdirSync(dest);fs.writeFileSync(join(dest,'keep'),'unchanged')
  assert.throws(()=>writeJsonAtomic(dest,{a:1}))
  assert.throws(()=>renameWithRetry(join(root,'missing'),p))
  assert.deepEqual(fs.readdirSync(dest),['keep']);assert.equal(fs.readFileSync(user,'utf8'),'user bytes')
  assert(!fs.readdirSync(root).some(p=>p.endsWith('.tmp')))
 }finally{dispose(root)}
})
test('one local snapshot, explicit zero/units, exact private protocol and next call',()=>{
 const cfg={asrTimeoutSec:'1200',toolTextCap:'2000',asrMaxSec:600,asrDevice:' CPU '}
 const first=resolveInvocationTuning(cfg,'1501'),zero=resolveInvocationTuning(cfg,'0')
 assert.equal(first.asrMaxSec,2);assert.equal(zero.asrMaxSec,600)
 assert.equal(first.asrDevice,'cpu');assert(Object.isFrozen(first))
 const transport=encodeHostedTuning(first);assert.equal(transport,'{"asrTimeoutSec":1200,"toolTextCap":2000}')
 cfg.asrTimeoutSec=1800;cfg.toolTextCap=3000
 const next=resolveInvocationTuning(cfg,undefined)
 assert.equal(first.asrTimeoutSec,1200);assert.equal(next.asrTimeoutSec,1800)
 const hosted=decodeHostedTuning(transport,next)
 assert.equal(hosted.asrTimeoutSec,1200);assert.equal(hosted.toolTextCap,2000);assert.equal(hosted.asrMaxSec,600);assert(Object.isFrozen(hosted))
 for(const v of [undefined,'', '{}','null','[]','{"asrTimeoutSec":1200,"toolTextCap":0}','{"asrTimeoutSec":"1200","toolTextCap":2000}','{"asrTimeoutSec":1200,"toolTextCap":2000,"extra":1}'])assert.equal(decodeHostedTuning(v,next),null)
})
test('real registered tool -> real private CLI, change at spawn boundary; next independent request uses new values',async()=>{
 const captures=[]
 let mutate=true
 // On this portable fixture, replace only the optional SDK defineTool interface.
 const hooks=registerHooks({resolve(specifier,ctx,next){
  if(specifier==='@deepseek-ai/dsh-tools')return {url:'data:text/javascript,export%20const%20defineTool=x%3D%3Ex',shortCircuit:true}
  return next(specifier,ctx)
 }})
 try{await withHost(async({call,work,route})=>{
  async function config(method,body){
   const req=new PassThrough();Object.assign(req,{method,url:'/api/bili-watch/config',headers:{host:'127.0.0.1','content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'},complete:true})
   let status,data
   const pending=route.handler(req,{writeHead(code){status=code},end(text){data=JSON.parse(text)}})
   req.end(body===undefined?'':JSON.stringify(body));await pending;return {status,data}
  }
  const p=join(process.env.BILI_WATCH_DEPS,DEPS_CONFIG_NAME), user=join(work,'user.txt')
  fs.writeFileSync(user,'keep')
  writeJsonAtomic(p,{marker:'old',unknownZero:0})
  const saved=await config('POST',{asrTimeoutSec:'1200',toolTextCap:'2000'});assert.equal(saved.status,200);assert.equal(saved.data.data.tuning.asrTimeoutSec,1200)
  assert.equal((await config('GET')).data.data.tuning.toolTextCap,2000);assert.equal(readDepsConfig(p).value.unknownZero,0)
  let result=await call('tool',{command:'local',bv:join(work,'missing.mp4')})
  assert.equal(result.result.ok,false);assert.equal(result.calls.length,1)
  assert.deepEqual(captures[0].request,{asrTimeoutSec:1200,toolTextCap:2000})
  assert.match(captures[0].err,/asrTimeoutSec.*本次使用宿主受理时的值 1200/)
  assert.match(captures[0].err,/toolTextCap.*本次使用宿主受理时的值 2000/)
  const next=await config('POST',{asrTimeoutSec:1800,toolTextCap:3000});assert.equal(next.status,200);assert.equal(readDepsConfig(p).value.marker,'changed')
  assert.equal((await config('GET')).data.data.tuning.asrTimeoutSec,1800)
  result=await call('tool',{command:'local',bv:join(work,'missing.mp4')})
  assert.equal(result.result.ok,false);assert.equal(result.calls.length,1)
  assert.deepEqual(captures[1].request,{asrTimeoutSec:1800,toolTextCap:3000})
  assert.doesNotMatch(captures[1].err,/宿主受理时的值/)
  fs.writeFileSync(p,'{"坏":')
  const direct=spawnSync(process.execPath,[join(repo,'tools/look.mjs'),'--help'],{env:{...process.env,BILI_WATCH_REQUEST_V1:'broken'},encoding:'utf8',cwd:work})
  assert.equal(direct.status,0,direct.stderr);assert.match(direct.stderr,/deps-config.json parse failed/)
  assert.equal(fs.readFileSync(p,'utf8'),'{"坏":');assert.equal(fs.readFileSync(user,'utf8'),'keep')
  console.log(JSON.stringify(captures))
 },{transport(argv,{cmd,args,opts,spawn}){
   const entry={request:JSON.parse(opts.env.BILI_WATCH_REQUEST_V1),err:''}
   captures.push(entry)
   if(mutate){mutate=false;writeJsonAtomic(join(opts.env.BILI_WATCH_DEPS,DEPS_CONFIG_NAME),{asrTimeoutSec:0,toolTextCap:0,marker:'changed'})}
   const child=spawn(cmd,args,opts);child.stderr.on('data',d=>entry.err+=d.toString('utf8'));return child
 }})}finally{hooks.deregister()}
})
