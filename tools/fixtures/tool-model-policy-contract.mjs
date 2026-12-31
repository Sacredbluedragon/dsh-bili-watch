import assert from 'node:assert/strict'
import { spawnSync, execFile } from 'node:child_process'
import { basename, dirname, join, resolve } from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, lstatSync, realpathSync, renameSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ffmpegCandidates, ffprobeCandidates, selectFfmpegSync, selectFfprobeSync, selectFfmpegAsync, statusOfExecResult, PROBE_STATUS } from '../../lib/ffmpeg-policy.mjs'
import { findFfmpeg, ffExec } from '../../lib/media.mjs'
import { ProbeCache } from '../../lib/host-probes.mjs'
import { inspectManagedModel, managedModelRepoPath, removeManagedModel, otherModelCopies, listKeptModelEntries } from '../../lib/model-delete.mjs'
import { modelRow } from '../../lib/model-integrity.mjs'
import { performDelete, deleteResidue } from '../../lib/delete-targets.mjs'
import { requestDelete } from '../../lib/delete-protocol.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const [labArg, ffmpegArg, ffprobeArg] = process.argv.slice(2)
assert.ok(labArg && ffmpegArg && ffprobeArg, 'need explicit lab and ffmpeg/ffprobe paths')
const lab = realpathSync(resolve(labArg))
assert.ok(!lstatSync(lab).isSymbolicLink())
const root = mkdtempSync(join(lab, 'L-case-'))
const home = join(root,'home'), deps = join(root,'deps'), cache = join(root,SPECIAL_ROOT_NAME)
for(const p of [home,deps,cache]) mkdirSync(p)
const ffmpeg = realpathSync(ffmpegArg), ffprobe = realpathSync(ffprobeArg)
const env = {PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:root,TMP:root,HOME:home,USERPROFILE:home,DSH_HOME:home,BILI_WATCH_DEPS:deps,BILI_WATCH_CACHE:cache,BILI_WATCH_FFMPEG:ffmpeg,BILI_WATCH_FFPROBE:ffprobe}
const run=(bin,args)=>{ const start=Date.now(), r=spawnSync(bin,args,{cwd:root,env,encoding:'utf8',timeout:30000,windowsHide:true}); console.log(JSON.stringify({bin,args,rc:r.status,ms:Date.now()-start,stderr:r.stderr,error:r.error?.code})); if(r.error)throw r.error;return r }
const broken=join(root,'broken.exe')
writeFileSync(broken,'not an executable')
const missing=join(root,'absent.exe')
const plan={explicit:broken,env:ffmpeg,config:missing,depsDir:deps}
assert.deepEqual(ffmpegCandidates(plan).map(c=>c.source),['explicit','env','managed','path'])
const selected=selectFfmpegSync(plan)
assert.equal(selected.selected.bin,ffmpeg)
assert.notEqual(selected.attempts[0].status,'ok')
assert.equal(selected.fallback.used.bin,ffmpeg)
let notice
assert.equal(findFfmpeg(broken,ffmpegCandidates({env:ffmpeg,depsDir:deps}).filter(c=>c.source!=='path'),['-version'],v=>notice=v),ffmpeg)
assert.equal(notice.used,ffmpeg)
assert.equal(selectFfprobeSync({explicit:missing,ffmpegPath:ffmpeg,depsDir:deps}).ok,false)
assert.equal(selectFfprobeSync({ffmpegPath:ffmpeg,depsDir:deps}).selected.bin,ffprobe)
assert.deepEqual(ffprobeCandidates({ffmpegPath:'ffmpeg',depsDir:deps}).map(c=>c.source),['managed','path'])
const probe=c=>new Promise(done=>execFile(c.bin,['-version'],{timeout:5000,windowsHide:true,cwd:root,env},(err)=>done(statusOfExecResult({ok:!err,err}))))
const store=new ProbeCache(()=>Date.now(),x=>({...x,cached:true}),true)
const check=(input,fresh)=>store.probe(JSON.stringify(input),fresh,async()=>({value:await selectFfmpegAsync(input,{probe}),ttl:60000}))
const refreshPlan={explicit:missing,env:ffmpeg,depsDir:deps}
const first=await check(refreshPlan,false)
assert.equal(first.selected.source,'env')
writeFileSync(missing,'still invalid')
const next=await check(refreshPlan,true)
assert.equal(next.selected.source,'env')
assert.notEqual(next.attempts[0].status,first.attempts[0].status)
const configPlan={config:ffmpeg,depsDir:deps}
assert.equal((await check(configPlan,false)).selected.source,'config')
console.log('PASS tool order, explicit probe no fallback, native sync/async damage and refresh')
const file=join(root,'source.mp4'), out=join(root,'result.json')
assert.equal(run(selected.selected.bin,['-v','error','-f','lavfi','-i','color=s=64x64:r=5:d=3','-c:v','mpeg4',file]).status,0)
assert.ok(statSync(file).size>0)
assert.match(String(ffExec(ffprobe,['-v','error','-show_entries','format=duration','-of','csv=p=0',file],5000)),/3\./)
const look=fileURLToPath(new URL('../look.mjs',import.meta.url))
const local=run(process.execPath,[look,'local',file,'--format','json','--frames','--step','1','--ffmpeg',broken,'--out',out])
assert.equal(local.status,0)
assert.match(local.stderr,/ffmpeg 回落/)
const json=JSON.parse(readFileSync(out,'utf8'))
assert.equal(json.source,'local')
assert.equal(json.file.path,file)
assert.ok(json.frames.count>0 && existsSync(json.frames.dir))
console.log('PASS actual local CLI synthetic frames with explicit failed and notified fallback')

const managed=join(root,'managed-hf'), other=join(root,'other-hf')
const mrepo=managedModelRepoPath(managed), orepo=managedModelRepoPath(other)
const seed=(repo)=>{mkdirSync(join(repo,'refs'),{recursive:true});writeFileSync(join(repo,'refs','main'),'0000000000000000000000000000000000000000')}
seed(mrepo);seed(orepo)
const mixed=join(managed,'keep.txt');writeFileSync(mixed,'mixed exact bytes')
const neighbour=join(managed,'hub','models--unrelated');mkdirSync(neighbour);writeFileSync(join(neighbour,'keep'),'neighbor')
const otherBefore=readFileSync(join(orepo,'refs','main'))
assert.equal(modelRow([managed,other],{selected:managed}).ok,false)
assert.equal(inspectManagedModel(managed).state,'managed')
assert.equal(otherModelCopies([managed,other],managed).length,1)
let busy='模型正在使用',blocked=true,invalidation=0,release=0,performed=0
const io={lstat:lstatSync,unlink(){throw Error('not allowed')},safe:String,mask:String,ytdlp:()=>'',credentials:()=>({shared:'',legacy:''}),model:()=>({homes:[managed,other],installHome:managed}),inspectModel:inspectManagedModel,otherModels:otherModelCopies,kept:listKeptModelEntries,removeModel:m=>blocked?removeManagedModel(m,{remove(){throw Object.assign(Error('EBUSY fixture'),{code:'EBUSY'})}}):removeManagedModel(m),cuda:()=>({python:'',bytes:0,why:'absent'}),uninstall(){throw Error('not allowed')},resetGpu(){}}
const call=()=>requestDelete({targets:['model'],confirmed:true},{busy:()=>({migration:'',download:()=>busy}),acquire:()=>({}),release:()=>release++,perform:id=>{performed++;return performDelete(io,id)},invalidate:()=>invalidation++,safe:String})
assert.equal(deleteResidue(io,{id:'model'},{present:false}).present,true)
const denied=call();assert.equal(denied.results[0].status,'skipped');assert.match(denied.results[0].why,/使用/);assert.equal(performed,0);assert.ok(existsSync(mrepo))
busy=''
const failure=call();assert.equal(failure.results[0].status,'failed');assert.match(failure.results[0].why,/EBUSY/);assert.ok(existsSync(mrepo));assert.equal(invalidation,0);assert.ok(!failure.results[0].kept.some(k=>k.path===mrepo),'owned model must not be labelled unrelated kept')
blocked=false
const success=call();assert.equal(success.results[0].status,'partial');assert.equal(success.results[0].locations[0].state,'deleted');assert.match(success.results[0].why,/原本不完整/)
assert.equal(existsSync(mrepo),false)
assert.deepEqual(readFileSync(join(orepo,'refs','main')),otherBefore)
assert.equal(readFileSync(mixed,'utf8'),'mixed exact bytes')
assert.equal(readFileSync(join(neighbour,'keep'),'utf8'),'neighbor')
assert.equal(deleteResidue(io,{id:'model'},{present:false}).present,false)
assert.equal(invalidation,1);assert.equal(release,2)
assert.equal(call().results[0].status,'skipped')
seed(mrepo);assert.equal(inspectManagedModel(managed).state,'managed')
assert.deepEqual(readFileSync(join(mrepo,'refs','main')),otherBefore)
console.log(JSON.stringify({denied,failure,success,root}))
console.log('PASS model incomplete preview/execute, busy/failed retry, partial remaining, kept and restored fixture')