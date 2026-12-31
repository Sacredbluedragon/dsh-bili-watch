import {sanitizeWhyFields} from './diag.mjs'
import {claimRoute,releaseRoute} from './route-claim.mjs'

export type JsonBody=Record<string,unknown>
type Header=string|string[]|undefined
export interface Request {
 method?:string;url?:string;headers?:Record<string,Header>;socket?:{remoteAddress?:string}
 readableEnded?:boolean;complete?:boolean
 on(event:'data',listener:(data:Uint8Array|string)=>void):unknown
 on(event:'end'|'aborted'|'error'|'close',listener:()=>void):unknown
}
export interface Response {
 writableEnded?:boolean;destroyed?:boolean
 writeHead(code:number,headers:{'content-type':string}):unknown
 end(text:string):unknown
}
interface RouteUrl {pathname:string;searchParams:{get(key:string):string|null}}
declare const URL:{new(input:string,base?:string):RouteUrl&{hostname:string}}
declare const Buffer:{from(text:string|Uint8Array):Uint8Array;concat(chunks:Uint8Array[]):{toString(encoding:'utf8'):string}}
type BodyResult={state:'ok'|'empty';body:JsonBody}|{state:'too-large'|'bad-json'|'bad-shape'|'incomplete'}
const LOOPBACK=new Set(['127.0.0.1','localhost','::1','[::1]'])
function hostNameOf(value:unknown):string {
 const raw=String(value??'').trim().toLowerCase()
 if(!raw)return ''
 if(raw.startsWith('[')){const close=raw.indexOf(']');return close>=0?raw.slice(0,close+1):raw}
 const colon=raw.lastIndexOf(':')
 return colon>=0&&/^\d+$/.test(raw.slice(colon+1))?raw.slice(0,colon):raw
}
export function sameOriginBlocked(req:Request):string|null {
 const peer=String(req.socket?.remoteAddress||'')
 if(peer&&!/^(::1|::ffff:127\.|127\.)/.test(peer))return `非本机请求被拒绝（对端地址 ${peer} 不是回环）`
 const method=String(req.method||'GET').toUpperCase()
 const mutating=method!=='GET'&&method!=='HEAD'
 if(!peer&&mutating)return '无法确认对端地址（缺少 socket.remoteAddress），写请求已拒绝'
 const host=hostNameOf(req.headers?.host)
 if(!LOOPBACK.has(host))return '非本机请求被拒绝（Host 必须是回环地址）'
 const origin=req.headers?.origin,site=req.headers?.['sec-fetch-site']
 if(mutating&&!origin&&(site==='cross-site'||site==='same-site'))return `跨站写请求被拒绝（缺少 Origin 且 sec-fetch-site=${site}）`
 if(origin){
  let oh:string
  try{oh=new URL(String(origin)).hostname}catch{return '非法 Origin 头'}
  if(oh!==host&&!(LOOPBACK.has(host)&&LOOPBACK.has(oh)))return '跨源访问被拒绝'
 }
 if(mutating){
  const ct=String(req.headers?.['content-type']||'').split(';')[0]?.trim().toLowerCase()
  if(ct!=='application/json')return `跨站写请求被拒绝（Content-Type 必须是 application/json，收到：${ct||'无'}）`
 }
 if(site&&site!=='same-origin'&&site!=='none')return `跨站请求被拒绝（sec-fetch-site=${site}）`
 return null
}
export function readJsonBody(req:Request):Promise<BodyResult> {
 return new Promise(resolve=>{
  let settled=false,size=0,chunks:Uint8Array[]=[]
  const finish=(result:BodyResult)=>{if(settled)return;settled=true;chunks=[];resolve(result)}
  if(req.readableEnded===true)return finish({state:'empty',body:{}})
  req.on('data',data=>{
   if(settled)return
   const buf=Buffer.from(data);size+=buf.length
   if(size>65536)return finish({state:'too-large'})
   chunks.push(buf)
  })
  req.on('end',()=>{
   if(settled)return
   if(req.complete===false)return finish({state:'incomplete'})
   const text=Buffer.concat(chunks).toString('utf8').trim()
   if(!text)return finish({state:'empty',body:{}})
   let parsed:unknown
   try{parsed=JSON.parse(text)}catch{return finish({state:'bad-json'})}
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return finish({state:'bad-shape'})
   finish({state:'ok',body:parsed as JsonBody})
  })
  const incomplete=()=>finish({state:'incomplete'})
  req.on('aborted',incomplete);req.on('error',incomplete);req.on('close',incomplete)
 })
}
export function sendJson(res:Response,code:number,obj:unknown):void {
 res.writeHead(code,{'content-type':'application/json; charset=utf-8'})
 const out=obj&&typeof obj==='object'&&'ok' in obj&&obj.ok===false?sanitizeWhyFields(obj):obj
 res.end(JSON.stringify(out))
}
const invalidBody={
 'too-large':'请求体超过 64 KB 上限，未执行任何写入或操作',
 'bad-json':'请求体不是有效的 JSON，未执行任何写入或操作',
 'bad-shape':'请求体必须是 JSON 对象，未执行任何写入或操作',
 'incomplete':'请求体未完整送达或连接中断，未执行任何写入或操作'
}
export type ScopeFamily='gen'|'bv'|'other'
export type ScopeAction='preview'|'clear'
type Input={body:JsonBody;url:RouteUrl;send:(code:number,data:unknown)=>void}
type Handler=(input:Input)=>void|Promise<void>
export interface PanelOperations {
 status:Handler;readConfig:Handler;saveConfig:Handler;pick:Handler;preview:Handler;clear:Handler
 scoped:(input:Input,family:ScopeFamily,action:ScopeAction)=>void|Promise<void>
 legacyPreview:Handler;legacyClear:Handler;open:Handler;download:Handler;delete:Handler
 loginQr:Handler;loginCheck:Handler;loginPoll:Handler
}
const ROOT='/api/bili-watch'
export function createPanelHandler(ops:PanelOperations) {
 const routes=new Map<string,Handler>([
  ['GET /status',ops.status],['GET /config',ops.readConfig],['POST /config',ops.saveConfig],
  ['POST /cache/pick',ops.pick],['POST /cache/preview',ops.preview],['POST /cache/clear',ops.clear],
  ['POST /cache/legacy/preview',ops.legacyPreview],['POST /cache/legacy/clear',ops.legacyClear],
  ['POST /cache/open',ops.open],['POST /download',ops.download],['POST /delete',ops.delete],
  ['POST /login/qr',ops.loginQr],['POST /login/check',ops.loginCheck],['POST /login/poll',ops.loginPoll],
 ])
 for(const family of ['gen','bv','other'] as const)for(const action of ['preview','clear'] as const)
  routes.set(`POST /cache/${family}/${action}`,input=>ops.scoped(input,family,action))
 return async(req:Request,res:Response)=>{
  const send=(code:number,data:unknown)=>sendJson(res,code,data)
  const blocked=sameOriginBlocked(req)
  if(blocked)return send(403,{ok:false,why:blocked})
  try{
   const url=new URL(req.url??'', 'http://127.0.0.1')
   const handler=url.pathname.startsWith(ROOT+'/')?routes.get(`${req.method} ${url.pathname.slice(ROOT.length)}`):undefined
   if(!handler)return send(404,{ok:false,why:'not found'})
   let body:JsonBody={}
   // Every recognized POST validates its envelope, including commands with optional/unused bodies.
   if(req.method==='POST'){
    const parsed=await readJsonBody(req)
    if('body' in parsed)body=parsed.body
    else {
     if(!res.destroyed&&!res.writableEnded)send(parsed.state==='too-large'?413:400,{ok:false,why:invalidBody[parsed.state],code:parsed.state})
     return
    }
   }
   await handler({body,url,send})
  }catch(error){
   if(!res.destroyed&&!res.writableEnded)send(500,{ok:false,why:error instanceof Error?error.message:String(error)})
  }
 }
}
type Descriptor={kind:'prefix';path:string;handler:ReturnType<typeof createPanelHandler>}
type Registration={register(desc:Descriptor):unknown;effect(register:()=>unknown,label:string):(()=>void)|undefined;info(text:string):void}
export function registerPanelRoute(registration:Registration,ops:PanelOperations):()=>void {
 if(!claimRoute(ROOT))return ()=>{}
 try{
  const dispose=registration.effect(()=>registration.register({kind:'prefix',path:ROOT,handler:createPanelHandler(ops)}),'dsh-bili-watch: /api/bili-watch 设置页端点')
  return ()=>{try{dispose?.()}catch{}releaseRoute(ROOT)}
 }catch(error){
  releaseRoute(ROOT)
  try{registration.info(`[dsh-bili-watch] 设置页端点没挂上：${error instanceof Error?error.message:String(error)}`)}catch{}
  return ()=>{}
 }
}