import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import {fakeCtx} from './fake-ctx.mjs'
const base=process.env.G_HOST
const enabled=process.argv[2]==='on'
const root=path.join(base,'bili_watch_71675f71')
const deps=path.join(base,'deps')
assert(!fs.existsSync(base))
const put=(p,s)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,s);return p}
const mark=put(path.join(root,'.bili-watch-root'),'{"version":1,"createdAt":"2026-01-01T00:00:00.000Z"}')
const file=put(path.join(root,'BV1aaaaaaaaa','BV1aaaaaaaaa-01.jpg'),'old')
put(path.join(root,'BV1aaaaaaaaa','meta.json'),'{"files":["BV1aaaaaaaaa-01.jpg"]}')
const old=new Date(Date.now()-8*86400000);fs.utimesSync(file,old,old)
process.env.DSH_HOME=path.join(base,'home')
process.env.BILI_WATCH_DEPS=deps
process.env.BILI_WATCH_CACHE=root
put(path.join(deps,'cache-config.json'),JSON.stringify({autoClean:enabled,deleteMode:'permanent',days:7,maxMb:2000}))
const plugin=await import('../../index.js')
let route
plugin.apply(fakeCtx({base:{
 effect(fn){fn();return()=>{}},webServer:{register(r){route=r;return()=>{}}},commands:{register(){}},on(){},get(){return null},
 logger:{info(){},warn(){},error(){}},
}}))
assert.equal((await import('../../lib/cache-path.mjs')).cacheDir(),root)
assert.equal(fs.existsSync(file),!enabled)
assert(fs.existsSync(mark))
const out={enabled,oldFileKept:fs.existsSync(file)}
async function request(url,body){
 const req=new EventEmitter()
 Object.assign(req,{method:'POST',url:'/api/bili-watch/'+url,headers:{host:'127.0.0.1', 'content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'}})
 let reply;const promise=route.handler(req,{writeHead(){},end(raw){reply=JSON.parse(raw)}})
 setImmediate(()=>{req.emit('data',JSON.stringify(body));req.emit('end')})
 await promise;assert(reply);return reply
}
if(!enabled){
 const qr=put(path.join(root,'login-qr.png'),'qr')
 const a=(await request('cache/preview',{})).data,b=(await request('cache/preview',{})).data
 assert(a.previewId&&b.previewId&&a.previewId!==b.previewId)
 fs.writeFileSync(file,'NEW')
 const newp=put(path.join(root,'new.txt'),'new')
 const bad=await request('cache/clear',{all:true,confirmed:true,tokens:a.tokens,previewId:'bad'})
 assert.equal(bad.ok,false);assert(fs.existsSync(qr))
 const clear=await request('cache/clear',{all:true,confirmed:true,tokens:a.tokens,previewId:a.previewId})
 assert(!fs.existsSync(qr));assert.equal(fs.readFileSync(file,'utf8'),'NEW');assert(fs.existsSync(newp))
 assert.equal(clear.data.receipt.removedFiles,1);assert(clear.data.receipt.changed.length>0)
 const retry=await request('cache/clear',{all:true,confirmed:true,tokens:b.tokens,previewId:b.previewId})
 assert.equal(retry.data.receipt.removedFiles,0)
 out.confirm={bad,clear,retry}
 fs.writeFileSync(file,'old');fs.writeFileSync(qr,'qr')
} else { fs.writeFileSync(file,'old') }
assert.equal(fs.readFileSync(file,'utf8'),'old')
console.log(JSON.stringify(out))