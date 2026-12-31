// C118: real HTTP server and client for both the real parser and real dispatcher.
import {createServer,request} from 'node:http'
import {once} from 'node:events'
import {readJsonBody,createPanelHandler} from '../../lib/host-http.mjs'
const LIMIT=5000
const head='{"pad":"',tail='"}'
const payload=process.env.PROBE_JSON??(head+'x'.repeat(Math.max(0,Number(process.env.PROBE_BYTES||70*1024)-head.length-tail.length))+tail)
let executions=0
const handler=createPanelHandler({saveConfig:({body,send})=>{executions++;send(200,body)}})
const server=createServer((req,res)=>{
  if(req.url==='/parser') {
    void readJsonBody(req).then(value=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value))},
      error=>{res.writeHead(500);res.end(JSON.stringify({failure:String(error)}))})
  } else void handler(req,res)
})
const call=path=>new Promise((resolve,reject)=>{
  const req=request({host:'127.0.0.1',port:server.address().port,path,method:'POST',
    headers:{'content-type':'application/json','content-length':String(Buffer.byteLength(payload))}},res=>{
    let text=''
    res.setEncoding('utf8');res.on('data',chunk=>text+=chunk);res.on('error',reject)
    res.on('end',()=>{try{resolve({status:res.statusCode,body:JSON.parse(text)})}catch(error){reject(error)}})
  })
  req.on('error',reject);req.setTimeout(LIMIT,()=>req.destroy(new Error('5 秒内没有响应')));req.end(payload)
})
const hard=setTimeout(()=>{console.log(JSON.stringify({ok:false,why:'10 秒内没有完整双请求响应'}));process.exit(0)},LIMIT*2+500)
const start=Date.now()
try {
  server.listen(0,'127.0.0.1');await once(server,'listening')
  const parsed=await call('/parser')
  const dispatched=await call('/api/bili-watch/config')
  console.log(JSON.stringify({ok:parsed.status===200,parser:parsed.body,status:dispatched.status,body:dispatched.body,executions,ms:Date.now()-start}))
} catch(error){console.log(JSON.stringify({ok:false,why:String(error)}))}
finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));clearTimeout(hard)}
