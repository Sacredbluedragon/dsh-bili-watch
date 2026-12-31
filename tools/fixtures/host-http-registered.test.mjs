import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import {EventEmitter,once} from 'node:events'
import {PassThrough} from 'node:stream'
import {withHost} from './host-entry-probe.mjs'
const baseline=process.argv.includes('--baseline')
const children=[]
function transport(argv){
 const child=new EventEmitter()
 child.stdout=new PassThrough();child.stderr=new PassThrough()
 children.push({argv,child})
 return child
}
function finish(child,text){child.stdout.end(text);child.stderr.end();child.emit('close',0)}
const bv='BV17x411c7mD'
await withHost(async({call,tool,route,work,launches})=>{
 assert.equal(route.path,'/api/bili-watch')
 const server=http.createServer((req,res)=>void route.handler(req,res))
 server.listen(0,'127.0.0.1');await once(server,'listening')
 const port=server.address().port
 function request(method,url,body,headers={}){
  return new Promise((resolve,reject)=>{
   const h={host:`127.0.0.1:${port}`,...(method==='POST'?{'content-type':'application/json'}:{}),...headers}
   if(body!==undefined)h['content-length']=Buffer.byteLength(body)
   const req=http.request({host:'127.0.0.1',port,method,path:'/api/bili-watch'+url,headers:h},res=>{
    let text='';res.on('data',d=>text+=d);res.on('end',()=>{try{resolve({status:res.statusCode,body:JSON.parse(text)})}catch(e){reject(e)}})
   })
   req.on('error',reject);req.end(body)
  })
 }
 try{
  let r=await request('GET','/config')
  assert(r.body.ok);assert.equal(r.status,200);console.log('registered GET config 200')
  const malformed=await request('POST','/cache/preview?summary=1','{')
  console.log('invalid ignored-body preview:',malformed.status,malformed.body.code??'none')
  assert.equal(malformed.status,baseline?200:400)
  r=await request('POST','/cache/preview?summary=1','')
  assert.equal(r.status,200);assert(r.body.ok);console.log('legal empty preview 200')
  if(baseline)return
  r=await request('GET','/status')
  assert.equal(r.status,200);assert(r.body.ok);assert.equal(typeof r.body.data.version,'string');assert.equal(typeof r.body.data.cache.initFailed,'boolean');assert(Array.isArray(r.body.data.deps));console.log('registered GET status: cache and dependency data')
  const before=await request('GET','/config')
  for(const [body,status] of [['{',400],['[]',400],['null',400],['x'.repeat(65537),413]]){
   r=await request('POST','/config',body);assert.equal(r.status,status);assert.equal(r.body.ok,false)
  }
  r=await request('POST','/config','{"toolHead":1000}',{origin:'https://evil.example'})
  assert.equal(r.status,403)
  r=await request('POST','/config','{"toolHead":1000}',{'content-type':'text/plain'})
  assert.equal(r.status,403)
  r=await request('POST','/config','{"toolHead":1000}',{'sec-fetch-site':'cross-site'})
  assert.equal(r.status,403)
  r=await request('POST','/config','{"toolHead":1000}',{host:'evil.example'})
  assert.equal(r.status,403)
  assert.deepEqual((await request('GET','/config')).body,before.body)
  console.log('4 malformed envelopes / 4 invalid origins: no settings change')
  r=await request('POST','/config','{}');assert(r.body.ok)
  r=await request('POST','/cache/legacy/clear','{"confirmed":true,"items":[]}')
  assert.equal(r.body.ok,false);assert(r.body.data.needRepreview)
  r=await request('POST','/cache/bv/clear','{"confirmed":true,"tokens":[]}')
  assert.equal(r.body.ok,false)
  r=await request('POST','/cache/open','{"which":"D:/other"}')
  assert.equal(r.status,400);assert.equal(r.body.ok,false)
  assert.equal(launches.length,0)
  console.log('scope/legacy/open rejects: no CLI launches')
  const a=call('tool',{command:'sub',bv,p:2,step:0})
  assert.equal(children.length,1)
  assert(children[0].argv.includes('--p'));assert(children[0].argv.includes('2'))
  assert(children[0].argv.includes('--step'));assert(children[0].argv.includes('0'))
  const b=call('slash','local "月面 录音.wav"')
  assert.equal(children.length,2)
  assert.equal(children[1].argv[1],'月面 录音.wav')
  finish(children[1].child,'SECOND_ONLY')
  const second=await b;assert.equal(second.result.kind,'success');assert(second.result.text.includes('SECOND_ONLY'))
  finish(children[0].child,'FIRST_ONLY'.repeat(30000))
  const first=await a;assert(first.result.ok);assert(!first.result.text.includes('SECOND_ONLY'))
  const actualRoot=process.env.BILI_WATCH_CACHE
  const files=fs.readdirSync(actualRoot,{recursive:true}).filter(f=>f.endsWith('.tool.txt'))
  assert(files.some(f=>fs.readFileSync(path.join(actualRoot,f),'utf8')==='FIRST_ONLY'.repeat(30000)))
  console.log('concurrent reversed completion, P2 zero, spaced target, long full file distinguished')
  const abort=new AbortController()
  const pending=call('tool',{command:'sub',bv},{signal:abort.signal})
  assert.equal(children.length,3)
  abort.abort()
  const canceled=await pending
  assert.equal(canceled.result.ok,false);assert.match(canceled.result.text,/取消/)
  const child=children[2].child
  child.emit('message',{biliWatchUnit:'late-foreign'})
  finish(child,'LATE_VALUE')
  const next=call('tool',{command:'sub',bv})
  finish(children[3].child,'RETRY_OK')
  const retry=await next
  assert.equal(retry.result.ok,true);assert.match(retry.result.text,/RETRY_OK/)
  assert.doesNotMatch(retry.result.text,/LATE_VALUE/)
  console.log('cancel late event ignored, independent retry succeeds (controlled transport; no OS process proof)')
 }finally{await new Promise(resolve=>server.close(resolve))}
},{transport})