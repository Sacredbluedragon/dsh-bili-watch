import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import cp from 'node:child_process'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {syncBuiltinESMExports} from 'node:module'
import {fakeCtx} from './fake-ctx.mjs'
const base=process.env.DOT_D_DOWNLOAD
assert(base&&path.isAbsolute(base)&&base.toUpperCase().startsWith('D:')&&!fs.existsSync(base))
const old=path.join(base,'old'),next=path.join(base,'next')
for(const p of [old,next])fs.mkdirSync(p,{recursive:true})
process.env.BILI_WATCH_DEPS=old
process.env.BILI_WATCH_PROJ=path.join(base,'proj')
process.env.BILI_WATCH_CACHE=path.join(base,'cache')
process.env.DSH_HOME=path.join(base,'dsh')
process.env.HOME=path.join(base,'home')
process.env.USERPROFILE=process.env.HOME
const original=cp.spawn, launches=[]
cp.spawn=(cmd,args,opts)=>{
 if(String(args[0]).endsWith('scripts\\fetch-deps.mjs')||String(args[0]).endsWith('scripts/fetch-deps.mjs')){
  const child=new EventEmitter();child.pid=43210;child.stdout=new PassThrough();child.stderr=new PassThrough();child.unref=()=>{}
  launches.push({child,opts,args});return child
 }
 return original(cmd,args,opts)
}
syncBuiltinESMExports()
const mod=await import('../../index.js')
let route
const dispose=mod.apply(fakeCtx({base:{commands:{register(){}},get:()=>null,logger:{info(){},warn(){},error(){}},effect:f=>{f();return()=>{}},webServer:{register(d){route=d;return()=>{}}},on(){}}}))
async function req(url,body){
 const q=new EventEmitter(),get=body===undefined
 Object.assign(q,{method:get?'GET':'POST',url:'/api/bili-watch/'+url,headers:{host:'127.0.0.1','content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'}})
 let value,status
 const done=route.handler(q,{writeHead(code){status=code},end(text){value=JSON.parse(text)}})
 if(!get)setImmediate(()=>{q.emit('data',JSON.stringify(body));q.emit('end')})
 await done;return {status,...value}
}
try{
 const response=await req('download',{target:'ytdlp'})
 assert.equal(response.status,200,JSON.stringify(response));assert.equal(launches.length,1,JSON.stringify(response))
 assert.equal(launches[0].opts.detached,false)
 assert.equal(launches[0].opts.env.ELECTRON_RUN_AS_NODE,'1')
 const oldLog=path.join(old,'download.log'),newLog=path.join(next,'download.log')
 assert(fs.existsSync(oldLog));assert(!fs.existsSync(newLog))
 const oldRun=launches[0].opts.env.BILI_WATCH_INSTALL_RUN_ID
 mod.rebindDeps(next)
 fs.writeFileSync(path.join(next,'.install-result.json'),JSON.stringify({steps:{ytdlp:{status:'ok',target:'ytdlp',runId:oldRun,at:Date.now()}}}))
 launches[0].child.stdout.write('OLD_RUN_PRIVATE\n')
 launches[0].child.stdout.end();launches[0].child.stderr.end();launches[0].child.emit('close',0,null)
 let after
 for(let i=0;i<12;i++){await new Promise(r=>setTimeout(r,20));after=await req('status');let r=after.data?.downloadRuns?.ytdlp;if(r&&r.state!=='running')break}
 assert(after.ok,JSON.stringify(after))
 const terminal=after.data.downloadRuns.ytdlp
 assert.equal(terminal.runId,oldRun);assert.notEqual(terminal.state,'running');assert.notEqual(terminal.state,'success')
 assert(fs.readFileSync(oldLog,'utf8').includes('结束'));assert(!fs.existsSync(newLog),'late result wrote new root log')
 const oldFail=path.join(old,'.download-fail.json'),newFail=path.join(next,'.download-fail.json')
 assert(fs.existsSync(oldFail));assert(!fs.existsSync(newFail));assert.match(terminal.note,/未证实|没有本次安装复检结果/)
 console.log(JSON.stringify({detached:launches[0].opts.detached,run:terminal.state,oldRootLog:true,newRootLog:false,terminalNote:terminal.note,oldFail:fs.existsSync(oldFail),newFail:fs.existsSync(newFail)}))
}finally{dispose();cp.spawn=original;syncBuiltinESMExports()}
