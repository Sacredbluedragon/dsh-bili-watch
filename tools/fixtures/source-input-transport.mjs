// Anonymous test transport only. Delegate existing view/XML data to the three-page test fixture.
import './c116-video-page-preload.mjs'
import { appendFileSync } from 'node:fs'
import { Resolver } from 'node:dns/promises'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { syncBuiltinESMExports } from 'node:module'
const record=(kind,id)=>appendFileSync(process.env.BW_C116_REQUEST_LOG,JSON.stringify({kind,id})+'\n')
record('argv',process.argv.slice(1))
const bv='BV1Cid7Ab9Q2'
Resolver.prototype.resolve4=async host=>{record('dns',host);return ['192.0.2.1']}
https.request=(opts,cb)=>{
  if(opts.host!=='b23.tv')throw Error('unexpected HTTPS')
  record('short',opts.path)
  const req=new EventEmitter()
  req.end=()=>{
    const full='https://www.bilibili.com/video/'+bv+'?p=2', alt='BV2b3c4d5e6f'
    const cases={
      '/missing':['','{"code":-404}'], '/related':['https://www.bilibili.com/video/av708114?p=3','推荐：'+alt],
      '/bodybv':['',bv], '/bodyav':['','av708114'], '/bodyurl':['',full],
      '/recommend':['','<a href="'+full+'">推荐</a>'], '/prose':['','简介恰好提到 '+bv],
      '/foreign':['https://example.invalid/'+bv,''], '/redirfail':['https://www.bilibili.com/video/av999','推荐：'+bv],
      '/canonical':['','<html><head><link href="'+full+'" rel="canonical"></head><body>推荐：'+alt+'</body></html>'],
      '/contradict':['','<head><meta property="og:url" content="'+full+'"><link rel="canonical" href="https://www.bilibili.com/video/'+alt+'"></head>'],
      '/disagree':[full,alt], '/fake':['','<head><script>const x=\'<link rel="canonical" href="'+full+'">\'</script></head>'],
    }
    const [location,body]=cases[opts.path]??['https://www.bilibili.com/video/av708114?p=3','']
    const s=Readable.from([body]);s.headers={location};cb(s)
  }
  return req
}
syncBuiltinESMExports()
const fallback=globalThis.fetch
globalThis.fetch=async (input,...rest)=>{
 const u=new URL(input?.url??input)
 if(u.hostname==='api.bilibili.com'){
  if(u.pathname==='/x/web-interface/view'&&u.searchParams.has('aid')){
    const aid=u.searchParams.get('aid');record('aid',aid);return Response.json({data:{bvid:aid==='708114'?bv:null}})
  }
  if(u.pathname.includes('search')||u.pathname==='/x/web-interface/nav'||(u.pathname.includes('popular')||u.pathname.includes('ranking'))){
    record('list',u.pathname+':'+(u.searchParams.get('keyword')??''));return Response.json({code:0,data:{list:[],result:[],wbi_img:{img_url:'https://x/'+'1'.repeat(32)+'.png',sub_url:'https://x/'+'2'.repeat(32)+'.png'}}})
  }
 }
 return fallback(input,...rest)
}
