import fs from 'node:fs'
import {spawn,execFileSync} from 'node:child_process'
import {createServer} from 'node:http'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {join,dirname,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const here=dirname(fileURLToPath(import.meta.url)),tree=resolve(process.argv[2]),setup=resolve(process.argv[3]),bin=resolve(process.argv[4])
const {sceneTimes}=await import(pathToFileURL(join(tree,'lib','media.mjs')).href)
fs.mkdirSync(setup)
const put=(f,data)=>{fs.mkdirSync(dirname(f),{recursive:true});fs.writeFileSync(f,data)}
const sha=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const W=96,H=64,FPS=4
function movie(name,colors){
 const bytes=Buffer.alloc(colors.length*4*W*H*3)
 for(let f=0;f<colors.length*4;f++)for(let i=0;i<W*H;i++)bytes.set(colors[Math.floor(f/4)],(f*W*H+i)*3)
 const dst=join(setup,name)
 execFileSync(bin,['-hide_banner','-loglevel','error','-f','rawvideo','-pix_fmt','rgb24','-s',W+'x'+H,'-r',String(FPS),'-i','-','-c:v','mpeg4','-q:v','2','-y',dst],{input:bytes})
 return dst
}
const good=movie('switch.mp4',[[255,0,0],[0,0,255],[255,255,255],[0,0,0],[255,0,0],[0,255,0]])
const flat=movie('flat.mp4',Array(6).fill([255,0,0]))
const stats=[],fallback=[]
const short=sceneTimes(good,.3,bin,{method:'hsv',chunkSec:2,onStats:s=>stats.push(s)})
const direct=sceneTimes(good,.3,bin,{method:'scdet'})
const zero=sceneTimes(flat,.3,bin,{onFallback:w=>fallback.push(w)})
const sceneEvidence={short,direct,zero,stats,fallback}
put(join(setup,'scan.json'),JSON.stringify(sceneEvidence,null,2))
assert(short.ok&&short.times.length>=4&&short.times.some(t=>Math.abs(t-2)<=.5));assert(zero.ok&&zero.times.length===0&&fallback.length===0)
const bad=join(setup,'bad.mp4');put(bad,Buffer.alloc(4096,5))
const bv='BV27OrchidAz',p1=101,p2=202,p3=303
const served={101:flat,202:good,303:bad},requests=[]
let origin
const server=createServer((req,res)=>{
 const u=new URL(req.url,origin);requests.push({case:req.headers['x-fixture-case']??null,path:u.pathname,cid:u.searchParams.get('cid')})
 if(u.pathname==='/bytes'){const f=served[u.searchParams.get('cid')];if(!f){res.writeHead(404);return res.end()}res.setHeader('Content-Type','video/mp4');return res.end(fs.readFileSync(f))}
 let v
 if(u.pathname==='/x/web-interface/view')v={aid:71,bvid:bv,title:'合成媒体 E',owner:{name:'fixture',mid:1},duration:18,pages:[{cid:p1,page:1,part:'flat',duration:6},{cid:p2,page:2,part:'switch',duration:6},{cid:p3,page:3,part:'bad',duration:6}]}
 else if(u.pathname==='/x/player/playurl')v={durl:[{url:origin+'/bytes?cid='+u.searchParams.get('cid')}]}
 else {res.writeHead(404);return res.end()}
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,data:v}))
})
await new Promise(r=>server.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+server.address().port
const root=join(setup,'bili_watch_71675f71'),deps=join(setup,'deps'),home=join(setup,'home'),tmp=join(setup,'tmp');for(const d of [root,deps,home,tmp])fs.mkdirSync(d)
put(join(root,'.bili-watch-root'),JSON.stringify({version:1,createdAt:'2026-12-29T00:00:00Z'}))
put(join(deps,'deps-config.json'),'{}')
const result={}
async function invoke(id,page,options,fail=''){
 const log=join(setup,id+'.ndjson');put(log,''); const before=requests.length
 const env={SystemRoot:process.env.SystemRoot||'C:\\Windows',PATH:dirname(bin),BILI_WATCH_CACHE:root,BILI_WATCH_DEPS:deps,BILI_WATCH_PROJ:deps,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,DSH_HOME:join(home,'dsh'),TEMP:tmp,TMP:tmp,TMPDIR:tmp,E_LOG:log,E_ORIGIN:origin,E_FF:bin,E_FAIL:fail}
 const argv=['--import',pathToFileURL(join(here,'media-scene-cli-preload.mjs')).href,join(tree,'tools','look.mjs'),'frames','https://www.bilibili.com/video/'+bv+'?p='+page,'--ffmpeg',bin,...options]
 const child=spawn(process.execPath,argv,{env,cwd:setup});let stdout='',stderr=''
 child.stdout.setEncoding('utf8').on('data',s=>stdout+=s);child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 const start=performance.now(),timeout=setTimeout(()=>child.kill(),45000)
 let rc,signal
 try{[rc,signal]=await new Promise((r,j)=>child.once('close',(...a)=>r(a)).once('error',j))}finally{clearTimeout(timeout)}
 const events=fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
 const dir=join(root,bv,'frames','p'+page),manifests=[]
 if(fs.existsSync(dir))for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const mf=join(dir,entry.name,'manifest.json');if(entry.isDirectory()&&fs.existsSync(mf)){const m=JSON.parse(fs.readFileSync(mf,'utf8'));manifests.push({dir:dirname(mf),m,sha:sha(mf),jpg:Object.fromEntries(fs.readdirSync(dirname(mf)).filter(n=>n.endsWith('.jpg')).map(n=>[n,sha(join(dirname(mf),n))]))})}}
 const record=result[id]={rc,signal,stdout,stderr,events,requests:requests.slice(before),manifests,wallMs:performance.now()-start}
 put(join(setup,'results.json'),JSON.stringify(result,null,2))
 assert(!signal);assert(!events.some(e=>e[0]==='blocked'));return record
}
try{
 const cold=await invoke('cold',2,['--scene','--step','2'])
 assert.equal(cold.rc,0);assert(cold.events.some(e=>e[0]==='hsv'));assert(!cold.events.some(e=>e[0]==='scdet'));assert(cold.events.some(e=>e[0]==='jpeg'));assert(cold.requests.some(e=>e.path==='/bytes'&&e.cid==='202'))
 const cm=cold.manifests.find(x=>x.m.scene===true);assert(cm);assert.equal(cm.m.cid,202);assert(Object.keys(cm.jpg).length>=3)
 for(const name of Object.keys(cm.jpg)){const rgb=execFileSync(bin,['-hide_banner','-loglevel','error','-i',join(cm.dir,name),'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);assert.equal(rgb.length,3);(cold.pixels??={})[name]=Array.from(rgb)};put(join(setup,'results.json'),JSON.stringify(result,null,2));assert(Object.values(cold.pixels)[0][2]>180);assert(Object.values(cold.pixels)[1].every(x=>x<40));assert(Object.values(cold.pixels)[2][1]>180)
 const warm=await invoke('warm',2,['--scene','--step','2']);assert.equal(warm.rc,0);assert(!warm.events.some(e=>['jpeg','hsv','scdet'].includes(e[0])));assert(!warm.requests.some(e=>e.path==='/bytes'));assert.deepEqual(warm.manifests.find(x=>x.m.scene===true).jpg,cm.jpg)
 const explicit=await invoke('at',2,['--at','1,3']);assert.equal(explicit.rc,0);assert(!explicit.events.some(e=>e[0]==='hsv'));assert(explicit.manifests.some(x=>x.m.times?.join(',')==='1,3'))
 const fallbackRun=await invoke('fallback',2,['--scene','--step','2','--fresh'],'scan');assert.equal(fallbackRun.rc,0);assert(fallbackRun.events.some(e=>e[0]==='scdet'));assert(fallbackRun.events.some(e=>e[0]==='hsv'));assert(fallbackRun.events.some(e=>e[0]==='jpeg'))
 const noCuts=await invoke('zero',1,['--scene','--step','2']);assert.notEqual(noCuts.rc,0);assert(!noCuts.events.some(e=>e[0]==='scdet'||e[0]==='jpeg'))
 const failure=await invoke('bad',3,['--scene','--step','2']);assert.notEqual(failure.rc,0);assert(!failure.events.some(e=>e[0]==='jpeg'));assert(failure.events.some(e=>e[0]==='scdet'))
 console.log('actual CLI cold/warm/at/fallback/zero/bad: 6/6')
}finally{await new Promise(r=>server.close(r))}