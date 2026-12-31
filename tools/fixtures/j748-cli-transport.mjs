// J748 real CLI comparison: only replace the HTTP boundary; all routing, parsing,
// network response consumption, artifact publication and ffmpeg are product code.
import fs from 'node:fs'
const trace=process.env.J748_TRACE
const body=(x)=>Response.json(x)
const ok=data=>body({code:0,data})
globalThis.fetch=async(input)=>{
  const u=new URL(typeof input==='string'?input:input.url)
  const p=u.pathname,q=u.searchParams
  const call={path:p,host:u.host}
  for(const k of ['bvid','aid','cid','avid','keyword','oid'])if(q.has(k))call[k]=q.get(k)
  fs.appendFileSync(trace,JSON.stringify(call)+'\n')
  if(u.host==='api.bilibili.com'){
    if(p==='/x/web-interface/view')return ok({aid:99,title:'J748 test',duration:8,desc:'synthetic',owner:{mid:7,name:'fixture'},stat:{view:100,reply:0},pages:[{cid:101,duration:4},{cid:202,duration:4}]})
    if(p==='/x/v2/reply/main')return ok({replies:[],cursor:{is_end:true}})
    if(p==='/x/web-interface/nav')return ok({isLogin:false,wbi_img:{img_url:'https://mock.invalid/0123456789abcdef0123456789abcdef.png',sub_url:'https://mock.invalid/fedcba9876543210fedcba9876543210.png'}})
    if(p==='/x/player/wbi/v2')return ok({subtitle:{subtitles:[{lan:'zh-CN',subtitle_url:'https://mock.invalid/cues-'+q.get('cid')+'.json'}]}})
    if(p==='/x/player/playurl')return ok({durl:[{url:'https://mock.invalid/clip-'+q.get('cid')+'.mp4'}]})
    if(p.endsWith('/search/type')||p.endsWith('/wbi/search/type'))return ok({result:[],numPages:0})
  }
  if(u.host==='mock.invalid'&&p.startsWith('/cues-'))return body({body:[{from:0.5,to:1.5,content:'BODY-'+p.match(/\d+/)[0]}]})
  if(u.host==='mock.invalid'&&p.startsWith('/clip-')){
    const id=p.match(/\d+/)[0]
    const bytes=fs.readFileSync(process.env['J748_CLIP_'+id])
    return new Response(bytes,{headers:{'content-type':'video/mp4','content-length':String(bytes.length)}})
  }
  throw Error('J748 synthetic transport denied: '+u)
}
