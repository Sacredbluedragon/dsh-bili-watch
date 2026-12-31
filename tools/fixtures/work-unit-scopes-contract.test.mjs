import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {spawnSync} from 'node:child_process'
const repo=process.env.E_PARENT || path.resolve(fileURLToPath(new URL('../..',import.meta.url)))
const load=p=>import(pathToFileURL(path.join(repo,p)).href)
const wu=await load('lib/work-unit.mjs'), cs=await load('lib/clean-scopes.mjs')
const {SPECIAL_ROOT_NAME}=await load('lib/special-root.mjs')
const {CACHE_MARK}=await load('lib/consts.mjs')
const {makeLocks}=await load('lib/locks.mjs')
const {recordBoundArtifacts,fileIdentity,writeManifest}=await load('lib/frames.mjs')
const put=(file,body)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body)}
const mkdir=p=>fs.mkdirSync(p,{recursive:true})
const bytes=p=>fs.readFileSync(p).toString('hex')
const ttl=1800000
test('write location, physical membership and actual scoped CLI clean share the same rules', t=>{
 const box=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'e-unit-'))
 const root=path.join(box,SPECIAL_ROOT_NAME)
 mkdir(root); put(path.join(root,CACHE_MARK),JSON.stringify({version:1,createdAt:new Date().toISOString()}))
 const env={SystemRoot:process.env.SystemRoot||'',PATH:path.join(box,'empty-bin')}
 for(const key of ['HOME','USERPROFILE','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA','DSH_HOME','BILI_WATCH_DEPS','BILI_WATCH_PROJ','HF_HOME','XDG_CACHE_HOME']){
   env[key]=path.join(box,key);mkdir(env[key])
 }
 env.BILI_WATCH_CACHE=root
 assert.equal(fs.realpathSync.native(root),root)
 assert.ok(path.relative(box,root)===SPECIAL_ROOT_NAME)
 const bv='BV1Eunit002Z', plain=path.join(root,bv), old=path.join(root,bv+'_Old')
 mkdir(old);assert.equal(wu.asrUnitDir(root,bv),path.join(old,'asr'))
 mkdir(plain);put(path.join(root,bv+'_file'),'not dir')
 const outside=path.join(box,'outside');mkdir(outside);put(path.join(outside,'stay'),'outside')
 fs.symlinkSync(outside,path.join(root,bv+'_OUT'),'junction')
 assert.equal(wu.bvDirOf(root,bv),plain)
 assert.deepEqual(wu.bvDirAmbiguity(root,bv).sort(),[plain,old].sort())
 const tag='gen-aaa', unit=wu.genTaskDir(root,tag), frameA=wu.genFramesDir(root,tag,1.5,60), frameB=wu.genFramesDir(root,tag,5,60)
 const createFrame=(dir,step,val)=>{
  const file=path.join(dir,tag+'-01.jpg');put(file,val)
  recordBoundArtifacts(dir,[{name:path.basename(file),...fileIdentity(file)}])
  writeManifest(dir,{ok:true,tag,step,scene:false,frames:1,files:[path.basename(file)]})
  return [file,path.join(dir,'manifest.json'),path.join(dir,'meta.json')]
 }
 const a=createFrame(frameA,1.5,'sample A'), b=createFrame(frameB,5,'sample B')
 const notes=path.join(unit,'notes.txt');put(notes,'stay this note')
 const backup=Object.fromEntries([...a,...b,notes,path.join(outside,'stay')].map(p=>[p,bytes(p)]))
 fs.writeFileSync(path.join(box,'before.json'),JSON.stringify(backup,null,2))
 const discovered=wu.listGenUnits(root).find(row=>row.tag===tag)
 assert.deepEqual(discovered.members.frames.map(row=>row.path).sort(),[frameA,frameB].sort())
 assert.ok(discovered.foreign.some(row=>row.path===notes))
 const token='_tasks/gen-aaa/frames/1.5s|fingerprint'
 assert.equal(cs.genScopesFromTokens(root,[token])[0].root,frameA)
 assert.equal(cs.genScopeLockState(root,['_tasks/gen-aaa/../frames/1.5s|x'],ttl).state,'unknown')
 const {tryLockSync}=makeLocks({ttlMs:ttl})
 const src=wu.genSourceDir(root,tag,wu.genRunId()); const lock=tryLockSync(src,'.source-download.lock');assert.ok(lock)
 assert.equal(cs.genScopeLockState(root,[token],ttl).state,'locked','local source lock must block this batch')
 const cli=(...extra)=>{
  const r=spawnSync(process.execPath,[path.join(repo,'tools/look.mjs'),'clean','--scope',tag+'/frames/1.5s','--permanent',...extra],{env,cwd:box,encoding:'utf8',timeout:20000,windowsHide:true})
  assert.ifError(r.error);t.diagnostic(JSON.stringify({status:r.status,stdout:r.stdout,stderr:r.stderr}));return r
 }
 const reject=cli('--dry-run');assert.equal(reject.status,1);assert.match(reject.stderr,/正在被占用/)
 assert.ok(a.every(p=>bytes(p)===backup[p]))
 // Only remove the exact test-owned live lock; never clear a real task.
 fs.unlinkSync(path.join(src,'.source-download.lock'))
 const sibling=wu.genSourceDir(root,'gen-bbb',wu.genRunId());assert.ok(tryLockSync(sibling,'.source-download.lock'))
 const verdict=cs.genScopeLockState(root,[token],ttl)
 assert.equal(verdict.state,'free');assert.match(verdict.outsideLive,/gen-bbb/)
 const dry=cli('--dry-run');assert.equal(dry.status,0);assert.match(dry.stdout,/预演结束/)
 assert.ok(a.every(p=>bytes(p)===backup[p]))
 const clear=cli();assert.equal(clear.status,0);assert.match(clear.stdout,/已清理 scope.*3 个文件/)
 assert.ok(a.every(p=>!fs.existsSync(p)))
 for(const p of [...b,notes,path.join(outside,'stay')])assert.equal(bytes(p),backup[p])
 assert.ok(fs.existsSync(path.join(sibling,'.source-download.lock')))
 // Preserve exact preimages and results in test-owned sample; test runner may remove it on success.
 for(const p of a)put(p,Buffer.from(backup[p],'hex'))
 assert.ok(a.every(p=>bytes(p)===backup[p]))
 // Junction is unlinked only, as is the known sandbox directory.
 fs.unlinkSync(path.join(root,bv+'_OUT'))
 fs.rmSync(box,{recursive:true,force:true})
})
test('BV lock scope keeps adjacent P but rejects selected corruption and source lock',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'e-bv-scope-'))
 const bv='BV1Eunit002Z', p1=path.join(root,bv,'frames','p1'), p2=path.join(root,bv,'frames','p2')
 const lock=(dir,body)=>put(path.join(dir,'.source.lock'),body)
 lock(p2,JSON.stringify({pid:process.pid,at:Date.now(),ttlMs:ttl}))
 const scope=bv+'/frames/p1/2s'
 assert.equal(cs.bvScopeLockState(root,scope,ttl).state,'free')
 lock(p1,'not json')
 assert.equal(cs.bvScopeLockState(root,scope,ttl).state,'unknown')
 lock(p1,JSON.stringify({pid:process.pid,at:Date.now(),ttlMs:ttl}))
 assert.equal(cs.bvScopeLockState(root,scope,ttl).state,'locked')
 assert.equal(cs.bvScopeLockState(root,bv+'/frames/p0/2s',ttl).state,'unknown')
 fs.rmSync(root,{recursive:true,force:true})
})
