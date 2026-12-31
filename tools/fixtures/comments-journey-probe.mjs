import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { collectComments, projectComments } from '../../lib/comments.mjs'
import { videoMeta } from '../../lib/video-meta.mjs'
import { root, withHost } from './host-entry-probe.mjs'
const bv='BV1c05300001', aid=53001
const item=(rpid,rcount=0,text='根'+rpid)=>({rpid,rcount,like:rpid,ctime:1700000000,state:0,member:{uname:'U'+rpid,mid:rpid},content:{message:text}})
const page=(replies,cursor,top)=>({code:0,data:{replies,cursor,top}})
const A=item(11,5), B=item(12,4), C=item(13,3), D=item(14)
function response(kind,n,mode='mixed'){
 if(kind==='root'){
   if(mode==='empty')return page([],{next:0,is_end:true,all_count:0})
   if(mode==='empty-hint')return page([],{next:0,is_end:true,all_count:7})
   if(n===0)return page([A,B],{next:1,is_end:false,all_count:7},{upper:A,admin:B})
   if(mode==='root-error')return {code:-412,message:'synthetic root failure'}
   return page([B,C,D],{next:1,is_end:false,all_count:7})
 }
 if(n===11)return {code:0,data:{replies:[101,102,103,104].map(x=>item(x)),page:{count:5}}}
 if(n===12)return mode==='sub-error'?{code:-412,message:'synthetic reply failure'}:page([])
 return {code:0,data:{replies:[item(301)],page:{count:3}}}
}
const meta=videoMeta(bv,{title:'合成评论',owner:'UP',dur:30,p:1,pages:1})
const proj=(format,full=false)=>({bv,video:meta,format,full,textCap:()=>2000,sourceTag:'SOURCE',fence:'```',scan:()=>[],untrusted:()=>null})
if(!isMainThread){
 const {log}=workerData
 const server=createServer((req,res)=>{
   const u=new URL(req.url,'http://127.0.0.1')
   const endpoint=u.pathname, mode=String(req.headers['x-test-mode']||'mixed')
   const record={endpoint,query:Object.fromEntries(u.searchParams),cookie:req.headers.cookie||''}
   const append=workerData.log
   // append single synchronous record before replying
   writeFileSync(append,JSON.stringify(record)+'\n',{flag:'a'})
   let obj
   if(endpoint.endsWith('/view')) obj={code:0,data:{aid,bvid:bv,title:'合成评论',desc:'fixture',owner:{name:'UP',mid:9},stat:{reply:7,view:3},duration:30,pages:[{cid:0,page:1,duration:30}]}}
   else if(endpoint.endsWith('/reply/main')) obj=response('root',Number(u.searchParams.get('next')),mode)
   else if(endpoint.endsWith('/reply/reply')) obj=response('sub',Number(u.searchParams.get('root')),mode)
   else obj={code:-404,message:'fixture unavailable'}
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(obj))
 })
 server.listen(0,'127.0.0.1',()=>parentPort.postMessage(server.address().port))
}else{
 const makeSource=(mode='mixed')=>{
   const calls=[]
   return {calls, source:{clip:s=>s,pause:async()=>{},rootPage:async(a,n,ps)=>{calls.push(['root',a,n,ps]);return response('root',n,mode)},replyPage:async(a,r,ps,pn)=>{calls.push(['sub',a,r,ps,pn]);return response('sub',r,mode)}}}
 }
 for(const n of [1,2,3,5]){
   const {source,calls}=makeSource()
   const result=await collectComments(source,aid,n,{withReplies:true})
   const expected=[11,12,13,14].slice(0,n)
   assert.deepEqual(result.list.map(x=>x.rpid),expected)
   assert.deepEqual(result.list.slice(0,2).map(x=>x.tag),['UP置顶','置顶'].slice(0,n))
   assert.equal(result.total,7);assert.equal(result.shown,expected.length)
   assert.equal(result.repliesTotal,n<3?4:5)
   assert.equal(calls.filter(x=>x[0]==='root').length,n<=2?1:2)
   const normal=projectComments(result,proj('json')), full=projectComments(result,proj('json',true))
   assert.equal(normal.payload.replies[0].items.length,2);assert.equal(full.payload.replies[0].items.length,4)
   assert.equal(normal.payload.repliesTotal,full.payload.repliesTotal)
   const text=projectComments(result,proj('text'))
   assert.equal((text.text.match(/└ /g)||[]).length,n<3?2:3)
   assert(text.headLines.some(x=>x.includes('每根默认只显示前 2 条')))
   console.log(JSON.stringify({case:'direct'+n,calls,result:normal.payload,fullReplies:full.payload.replies.map(x=>x.items.length)}))
 }
 // A gap must not imply that --full can recover children which were never returned.
 // Opposite gaps in different roots cannot cancel each other; unknown totals are not claims.
 {
   const counts=[4,4,5,2,1,4.5,'4','bad',null,[4],Number.MAX_SAFE_INTEGER+1,true]
   const obtained=[4,2,3,2,3,2,2,0,2,2,2,0]
   const result=await collectComments({
     clip:s=>s,pause:async()=>{},rootPage:async()=>page(counts.map((v,i)=>({...item(100+i,v),...(v===null?{replies:[{},{},{},{}]}:{})})),{is_end:true}),
     replyPage:async(_aid,root)=>page(Array.from({length:obtained[root-100]},(_,j)=>item(1000+root+j)))
   },aid,counts.length,{withReplies:true})
   for(const full of [false,true]){
     for(const [i,row] of result.list.entries()){
       const p=projectComments({...result,list:[row]},proj('text',full))
       const gap=[1,2,6].includes(i)
       assert.equal(p.headLines.some(x=>x.includes('加 --full')),!full&&obtained[i]>2,'fold '+i)
       assert.equal(p.headLines.some(x=>x.includes('本次未取回全部子回复')),gap,'gap '+i)
       if(gap)assert(p.text.includes('上游报告 '+counts[i]+' 条，本次取到 '+obtained[i]+' 条'))
     }
     const mixed=projectComments(result,proj('text',full))
     assert.equal((mixed.text.match(/子回复：上游报告/g)||[]).length,3)
     assert.equal(mixed.headLines.filter(x=>x.includes('本次未取回全部子回复')).length,1)
   }
   console.log(JSON.stringify({case:'actual folding vs reported shortfall',roots:counts.length,modes:2}))
 }
 for(const mode of ['root-error','sub-error','empty','empty-hint']){
   const {source,calls}=makeSource(mode)
   const r=await collectComments(source,aid,5,{withReplies:true})
   if(mode==='root-error'||mode==='sub-error'){
     const p=projectComments(r,proj('json'));assert.equal(p.kind,'partial-json');assert.equal(p.payload.ok,false);assert.equal(p.payload.truncated,true)
     assert.match(p.payload.note,mode==='root-error'?/第 2 页.*-412/:/楼层 12.*-412/);assert.deepEqual(p.payload.items.map(x=>x.rpid),mode==='root-error'?[11,12]:[11,12,13,14])
     assert.equal(r.total,7);assert.equal(r.pages,mode==='root-error'?1:2);assert.equal(r.repliesTotal,mode==='root-error'?0:4)
   }
   else{assert.equal(r.ok,true);assert.equal(r.shown,0);assert.equal(r.total,mode==='empty'?0:7);assert.equal(projectComments(r,proj('text')).text.includes(mode==='empty'?'该视频没有评论':'本次没有取到'),true)}
   console.log(JSON.stringify({case:mode,calls,result:r}))
 }
 let source=makeSource();const preview=await collectComments(source.source,aid,5);assert.equal(source.calls.filter(x=>x[0]==='sub').length,0)
 console.log(JSON.stringify({case:'direct preview',calls:source.calls,shown:preview.shown}))
 await withHost(async({call,work})=>{
   const log=path.join(work,'requests.ndjson');writeFileSync(log,'')
   const w=new Worker(new URL(import.meta.url),{workerData:{log}})
   const port=await new Promise((resolve,reject)=>{w.once('message',resolve);w.once('error',reject)})
   try{
     process.env.BW_MOCK_PORT=String(port)
     const deny='data:text/javascript,'+encodeURIComponent("const f=globalThis.fetch;globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url);if(u.hostname!=='127.0.0.1')throw Error('non-loopback blocked');return f(i,o)}")
     process.env.NODE_OPTIONS='--import '+deny+' --import '+new URL('bili-mock-preload.mjs',import.meta.url).href
     const hits=()=>readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
     const clear=()=>writeFileSync(log,'')
     const run=(...args)=>spawnSync(process.execPath,[path.join(root,'tools/look.mjs'),...args],{cwd:work,encoding:'utf8',timeout:15000})
     for(const n of [1,2,3]){
       clear(); const r=run('comments',bv,String(n),'--format','json')
       assert.equal(r.status,0,r.stderr);const p=JSON.parse(r.stdout)
       assert.deepEqual(p.items.map(x=>x.rpid),[11,12,13].slice(0,n))
       assert.deepEqual(p.items.slice(0,2).map(x=>x.tag),['UP置顶','置顶'].slice(0,n))
       assert.equal(p.repliesTotal,n<3?4:5);assert(hits().filter(x=>x.endpoint.endsWith('reply/main')).every(h=>h.query.oid===String(aid)))
       console.log(JSON.stringify({case:'cli'+n,stdout:r.stdout,stderr:r.stderr,hits:hits()}))
     }
     clear();const a=run('comments',bv,'3');const b=run('comments',bv,'3','--head','1')
     assert.equal(a.status,0);assert.equal(b.status,0);assert.equal(b.stdout,a.stdout);assert.match(b.stderr,/不认 --head/)
     console.log(JSON.stringify({case:'CLI head no expanded permission',stdout:a.stdout,headStderr:b.stderr}))
     for(const command of ['view','peek']){
       clear();const r=run(command,bv)
       assert.match(r.stdout,/热评/);assert.match(r.stdout,/根11/);assert.equal(hits().filter(x=>x.endpoint.endsWith('reply/reply')).length,0)
       console.log(JSON.stringify({case:command,rc:r.status,stdout:r.stdout,stderr:r.stderr,hits:hits()}))
     }
     for(const entry of ['tool','slash']){
       clear();const args={command:'comments',bv,num:3,full:true,format:'json'}
       const result=await call(entry,entry==='tool'?args:'comments '+bv+' 3 --full --format json')
       assert.equal(result.calls[0].code,0);const p=JSON.parse(result.result.text)
       assert.equal(p.replies[0].items.length,4);assert.equal(p.repliesTotal,5)
       console.log(JSON.stringify({case:entry,rc:0,p,hits:hits()}))
     }
     clear();const bad=await call('tool',{command:'comments',bv,num:0,format:'json'})
     assert.equal(bad.calls.length,0);assert.equal(hits().length,0)
     console.log(JSON.stringify({case:'host invalid zero',result:bad.result,hits:hits()}))
     writeFileSync(path.join(work,'not-directory'),'sentinel')
     const failed=await call('tool',{command:'comments',bv,num:2,format:'json',out:'not-directory/out.json'})
     assert.notEqual(failed.calls[0].code,0);assert(!failed.result.text.includes('结果已写入'));assert.equal(readFileSync(path.join(work,'not-directory'),'utf8'),'sentinel')
     console.log(JSON.stringify({case:'actual writer failure',rc:failed.calls[0].code,result:failed.result}))
   }finally{await w.terminate()}
 },{runCli:true})
}