import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import cp from 'node:child_process'
import http from 'node:http'
import {once,EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {syncBuiltinESMExports} from 'node:module'
import {fileURLToPath} from 'node:url'
import {fakeCtx} from './fake-ctx.mjs'
import {SPECIAL_ROOT_NAME} from '../../lib/special-root.mjs'
const base=process.env.DOT_D_TEST
assert(base&&path.isAbsolute(base)&&base.toUpperCase().startsWith('D:'))
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..')
const old=path.join(base,'old',SPECIAL_ROOT_NAME), next=path.join(base,'new',SPECIAL_ROOT_NAME)
const cfg=path.join(process.env.BILI_WATCH_DEPS,'deps-config.json')
if(process.argv.includes('--restart')){
 const {apply}=await import('../../index.js')
 const {cacheDir}=await import('../../lib/cache-path.mjs')
 const ctx=fakeCtx({base:{commands:{register(){}},get:()=>({register(){}}),logger:{info(){},warn(){},error(){}},effect:f=>{f();return()=>{}},webServer:{register(){return()=>{}}},on(){}}})
 const stop=apply(ctx);assert.equal(cacheDir(),next);stop();console.log('restart uses configured new root');process.exit(0)
}
fs.mkdirSync(process.env.BILI_WATCH_DEPS,{recursive:true})
fs.writeFileSync(cfg,JSON.stringify({cache:old,toolTextCap:6000,toolHead:2000}))
const realSpawn=cp.spawn, children=[]
cp.spawn=(cmd,args,opts)=>{
 const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.unref=()=>{}
 if(cmd==='powershell.exe'){
  const file=args.at(-1).match(/WriteAllText\('([^']+)'/)[1]
  fs.writeFileSync(file,next)
  queueMicrotask(()=>{child.stderr.end();child.emit('close',0)})
 }else if(cmd===process.execPath&&String(args[0]).endsWith('hosted-v1-look.mjs'))children.push({child,args})
 else throw Error('unexpected spawn '+cmd)
 return child
}
syncBuiltinESMExports()
let route,slash,tool,count=0
const ctx=fakeCtx({base:{commands:{register(d){slash=d}},get:()=>({register(t){if(t.name==='bili_watch')tool=t}}),logger:{info(){},warn(){},error(){}},effect:f=>{f();return()=>{}},webServer:{register(d){route=d;count++;return()=>{}}},on(){}}})
const {apply}=await import('../../index.js')
const {cacheDir}=await import('../../lib/cache-path.mjs')
const stop=apply(ctx),duplicate=apply(ctx)
assert.equal(count,1)
duplicate()
const server=http.createServer((req,res)=>void route.handler(req,res))
server.listen(0,'127.0.0.1');await once(server,'listening')
const request=async(url,body)=>{const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/bili-watch'+url,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return res.json()}
try{
 assert.equal(cacheDir(),old)
 const first=tool.execute({command:'sub',bv:'BV17x411c7mD'}, {})
 assert.equal(children.length,1)
 const saved=await request('/config',{toolTextCap:500,toolHead:200})
 assert(saved.ok,JSON.stringify(saved));assert.equal(JSON.parse(fs.readFileSync(cfg,'utf8')).toolTextCap,500)
 const second=tool.execute({command:'sub',bv:'BV17x411c7mD'}, {})
 assert.equal(children.length,2)
 const finish=(i,s)=>{children[i].child.stdout.end(s);children[i].child.stderr.end();children[i].child.emit('close',0)}
 finish(1,'SECOND_ONLY'.repeat(250));const b=await second
 finish(0,'FIRST_ONLY'.repeat(250));const a=await first
 assert(a.ok&&b.ok);assert(a.text.includes('FIRST_ONLY'.repeat(250)));assert(!b.text.includes('SECOND_ONLY'.repeat(250)))
 console.log('settings write during request: first uses old cap; new uses 500; reverse completion independent')
 const pick=await request('/cache/pick',{})
 assert(pick.ok&&pick.data.restart===true&&pick.data.dir===next,JSON.stringify(pick))
 assert.equal(JSON.parse(fs.readFileSync(cfg,'utf8')).cache,next)
 assert.equal(cacheDir(),old);assert(!fs.existsSync(next))
 const sentinel=path.join(old,'keep-user-sentinel');fs.writeFileSync(sentinel,'keep')
 // Real CLI process with missing local input; no remote URL and no media.
 const cli=cp.spawnSync(process.execPath,[path.join(root,'tools','look.mjs'),'local',path.join(base,'absent.wav')],{encoding:'utf8',env:process.env})
 assert.notEqual(cli.status,0)
 assert(fs.existsSync(next),'fresh CLI did not initialize configured root')
 assert.equal(cacheDir(),old);assert.equal(fs.readFileSync(sentinel,'utf8'),'keep')
 console.log('registered folder route restart:true; fresh CLI initialized new disk root, running host remains old')
 const restart=cp.spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--restart'],{encoding:'utf8',env:process.env})
 assert.equal(restart.status,0,restart.stderr||restart.stdout)
 console.log(restart.stdout.trim())
}finally{
 await new Promise(r=>server.close(r))
 stop();const again=apply(ctx);assert.equal(count,2);again()
 cp.spawn=realSpawn;syncBuiltinESMExports()
}
