import assert from 'node:assert/strict'
import {mkdirSync,existsSync,writeFileSync,readFileSync,utimesSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {fork} from 'node:child_process'
import {once} from 'node:events'
const [moduleRoot,trial,role]=process.argv.slice(2)
const lib=n=>import(pathToFileURL(join(moduleRoot,'lib',n+'.mjs')).href)
const {makeLocks,lockState,readLock,classifyLock,inspectSourceDownloadLock}=await lib('locks')
const lockFactory=makeLocks({ttlMs:60000,sleep:async()=>{}})
const dir=join(trial,'shared'), peer=join(trial,'peer'), source=join(trial,'source'), dep=join(trial,'deps.lock')
if(role==='holder'){
 const lock=lockFactory.tryLockSync(dir,'.lock',{processLifetime:true})
 assert(lock)
 process.send({owner:lock.owner,pid:process.pid})
 process.on('message',m=>{if(m==='exit-unreleased') process.exit(0); if(m==='release'){lockFactory.unlock(lock);process.exit(0)}})
}else {
 const checks=[]
 const mark=(name)=>{checks.push(name);console.log('PASS '+name)}
 mkdirSync(trial,{recursive:true})
 const worker=fork(process.argv[1],[moduleRoot,trial,'holder'],{stdio:['ignore','inherit','inherit','ipc']})
 const exited=once(worker,'exit')
 try {
 const [info]=await once(worker,'message')
 assert.equal(readLock(join(dir,'.lock')).owner,info.owner); assert.equal(lockState(dir,60000).state,'locked')
 assert.equal(lockFactory.tryLockSync(dir,'.lock',{processLifetime:true}),null)
 assert.equal(await lockFactory.tryLock(dir,'.lock',{processLifetime:true}),null)
 mark('real live competing owner, sync + async both blocked')
 const other=lockFactory.tryLockSync(peer,'.lock',{processLifetime:true});assert(other);lockFactory.unlock(other)
 mark('peer independent target succeeds')
 const {inspectDepsLockFile}=await lib('deps-lock')
 writeFileSync(dep,JSON.stringify({pid:info.pid,startedAt:Date.now(),target:'ocr'}))
 assert.equal(inspectDepsLockFile(dep).state,'live')
 worker.send('exit-unreleased'); assert.deepEqual(await exited,[0,null])
 assert.equal(lockState(dir,60000).staleLocks[0].why,'dead-pid')
 assert.equal(inspectDepsLockFile(dep).why,'dead-pid')
 const replacement=lockFactory.tryLockSync(dir,'.lock',{processLifetime:true});assert(replacement);assert.notEqual(replacement.owner,info.owner)
 lockFactory.unlock({f:replacement.f,owner:info.owner});assert.equal(readLock(replacement.f).owner,replacement.owner)
 mark('observed real child exit; stale takes new owner; old release cannot unlock new owner')
 try {throw new Error('injected task failure')}catch{}finally{lockFactory.unlock(replacement)}
 const retry=lockFactory.tryLockSync(dir,'.lock',{processLifetime:true}); assert(retry);lockFactory.unlock(retry)
 mark('failure finally releases; immediate retry')
 const fresh=lockFactory.tryLockSync(dir,'.lock',{processLifetime:true});assert(fresh)
 assert.equal(lockState(dir,60000,{ownedLocks:new Map([[fresh.f,fresh]])}).state,'free')
 assert.equal(lockState(dir,60000,{ownedLocks:new Map([[fresh.f,{owner:'wrong'}]])}).state,'locked')
 lockFactory.unlock(fresh)
 mark('ownedLocks identity, not just path')
 const sc=await lib('source-cleanup')
 sc.setKeepSource(true);sc.trackSource(source);sc.trackSourceLock(source,60000)
 assert.equal(lockState(source,60000).state,'locked')
 sc.releaseSource(source);assert(existsSync(source));assert.equal(lockState(source,60000).state,'free')
 const pending=join(source,'.source-download.lock');writeFileSync(pending,'{')
 assert.equal(inspectSourceDownloadLock(pending,60000).state,'pending')
 const past=new Date(Date.now()-10000);utimesSync(pending,past,past)
 assert.equal(inspectSourceDownloadLock(pending,60000).state,'corrupt')
 mark('source occupied / keep-source release / pending and corrupt')
 writeFileSync(dep,'{');assert.equal(inspectDepsLockFile(dep).state,'pending');utimesSync(dep,past,past);assert.equal(inspectDepsLockFile(dep).state,'corrupt')
 assert.equal(inspectDepsLockFile(dep,{readFile(){throw Object.assign(Error('injected'),{code:'EACCES'})}}).state,'unreadable')
 mark('deps pending, corrupt, unreadable distinction')
 const {verifyBatch}=await lib('batch-retire')
 const names=['a.jpg','b.jpg','c.jpg','manifest.json'];const args={bv:'BV123',listNames:()=>names,readManifest:()=>({files:['a.jpg','b.jpg'],at:12}),ledgerFilesOf:()=>Object.assign(new Set(['a.jpg','b.jpg']),{shaVerified:new Set(['a.jpg'])}),membersOf:()=>({accept:n=>n.endsWith('.jpg')})}
 let result=verifyBatch(peer,args);assert.deepEqual(result.removable,['a.jpg']);assert.deepEqual(result.keep,['b.jpg','c.jpg'])
 result=verifyBatch(peer,{...args,lockVerdict:()=>({state:'unknown'})});assert.deepEqual(result.removable,[]);assert.deepEqual(result.keep,['b.jpg','c.jpg'])
 mark('batch evidence stays member-level; unknown denies delete')
 assert.equal(classifyLock({pid:process.pid,at:Date.now()-5000,ttlMs:1},60000).why,'expired')
 mark('legacy TTL retained, not proof of process exit')
 console.log(JSON.stringify({checks,pid:process.pid,worker:info.pid,exit:0}))
 }finally{if(worker.exitCode===null && worker.signalCode===null){worker.send('release');await exited}}
}