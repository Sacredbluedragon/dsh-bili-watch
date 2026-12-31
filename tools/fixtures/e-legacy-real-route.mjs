
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { fakeCtx } from './fake-ctx.mjs'
import { cacheDir, defaultCacheRoot, defaultLogsRoot, resolveCacheDir } from '../../lib/cache-path.mjs'
import { depsPaths, depsLockFile } from '../../lib/plugin-paths.mjs'

const box = fs.realpathSync(process.env.BW_E_BOX)
assert.equal(fs.realpathSync(os.tmpdir()), path.join(box,'tmp'))
const inside = (p) => {
  const r = path.relative(box,path.resolve(p))
  assert(r !== '' && !r.startsWith('..') && !path.isAbsolute(r), 'outside fixture root '+p)
  let a=path.resolve(p)
  while(!fs.existsSync(a))a=path.dirname(a)
  assert.equal(fs.realpathSync(a),a,'reparse '+a)
}
const home=process.env.DSH_HOME
const deps=process.env.BILI_WATCH_DEPS
const top=path.join(home,'bili-watch')
const old=path.join(top,'cache')
const failParent=path.join(box,'blocked-primary')
const plugin=path.resolve(import.meta.dirname,'../..')
for (const p of [home,deps,top,old,failParent,defaultCacheRoot(),defaultLogsRoot(),depsLockFile(),depsPaths({pluginRoot:plugin}).pref]) inside(p)
assert.equal(process.env.BILI_WATCH_CACHE,failParent)
const resolved=resolveCacheDir(failParent); inside(resolved)
const mark=JSON.stringify({version:1,createdAt:'2026-12-01T00:00:00.000Z'})
const put=(p,value)=>{inside(p);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,value);return p}
const backup=new Map()
const seed=(p,v)=>{put(p,v);backup.set(p,Buffer.from(v));return p}
const keep=seed(path.join(top,'frames','user.txt'),'user')
const owned=seed(path.join(top,'frames','f_1m30s.jpg'),'frame')
const unknown=seed(path.join(top,'random','foo'),'foreign')
const protectedPath=seed(path.join(deps,'sentinel'),'safe dependency')
const badMark=seed(path.join(box,'blocked-primary'), 'not a directory')
const itemMarker=seed(path.join(old,'.bili-watch-root'),mark)
const itemA=seed(path.join(old,'a.txt'),'first')
const itemB=seed(path.join(old,'b.txt'),'second')
const image=()=>Object.fromEntries([...backup.keys()].map(p=>[path.relative(box,p),fs.existsSync(p)?createHash('sha256').update(fs.readFileSync(p)).digest('hex'):null]))
put(path.join(deps,'cache-config.json'),JSON.stringify({autoClean:false})); const before=image()
const mod=await import('../../index.js')
const depSnap=mod.depsPathSnapshot()
Object.values(depSnap).forEach(inside)
let route
let mode='fail'
const calls=[]
const probe={
 capacityMB(p){inside(p);calls.push('capacity');return 1},
 binCount(p){inside(p);calls.push('count');return {ok:true,size:mode==='overflow'?1048576:0}},
 recycle(p){inside(p);calls.push('recycle');assert(backup.has(p),'unexpected file');return {ok:false,why:'controlled refusal'}}
}
mod.apply(fakeCtx({base:{biliWatchRecycleProbe:probe,effect(fn){fn();return()=>{}},webServer:{register(v){route=v;return()=>{}}},commands:{register(){}},on(){},get(){return null},logger:{info(){},warn(){},error(){}}}}))
assert.equal(fs.realpathSync(cacheDir()), fs.realpathSync(defaultCacheRoot()))
assert.equal(mod.depsPathSnapshot().dir,deps);assert.equal(mod.depsMigrationSnapshot().inFlight,false)
const post=async (suffix,body)=>{
 const req=new EventEmitter()
 Object.assign(req,{method:'POST',url:'/api/bili-watch/cache/legacy/'+suffix,headers:{host:'127.0.0.1','content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'}})
 let reply
 const r=route.handler(req,{writeHead(){},end(raw){reply=JSON.parse(raw)}})
 setImmediate(()=>{req.emit('data',JSON.stringify(body));req.emit('end')})
 await r;return reply
}
const preview=async(mode='recycle')=>(await post('preview',{mode})).data
const clear=(items,mode='recycle')=>post('clear',{items,mode,confirmed:true})
const pick=(p)=>p.clearable.find(i=>i.kind==='whole')
const p=pick(await preview());assert.equal(p.files,3)
const invalid=await clear([p],'permanent');assert.equal(invalid.data.removed,0)
assert.deepEqual(image(),before)
const fail=await clear([p]);assert.equal(fail.ok,false);assert.equal(fail.data.receipt.removedFiles,0)
assert.equal(fail.data.failed.length,3);assert.deepEqual(image(),before)
assert.deepEqual(calls,['capacity','count','recycle','recycle','recycle'])
mode='overflow';calls.length=0
const overflow=await clear([pick(await preview())]);assert.equal(overflow.ok,false);assert.equal(overflow.data.overflow.count,3)
assert.equal(overflow.data.receipt.removedFiles,0);assert.deepEqual(image(),before)
assert.deepEqual(calls,['capacity','count'])
calls.length=0
const permanent=pick(await preview('permanent'))
const result=await clear([permanent,permanent],'permanent')
assert.equal(result.ok,true);assert.equal(result.data.receipt.removedItems,1);assert.equal(result.data.receipt.removedFiles,3)
assert.equal(result.data.receipt.directFiles,3);assert.deepEqual(calls,[])
const after=image()
for(const p of [itemMarker,itemA,itemB])assert(!fs.existsSync(p))
for(const p of [keep,owned,unknown,protectedPath,badMark])assert.equal(after[path.relative(box,p)],before[path.relative(box,p)])
for (const p of [itemMarker,itemA,itemB]) put(p,backup.get(p))
assert.deepEqual(image(),before)
console.log(JSON.stringify({fallback:true,before,after,restored:true,fail:fail.data.receipt,overflow:overflow.data.receipt,permanent:result.data.receipt}))
