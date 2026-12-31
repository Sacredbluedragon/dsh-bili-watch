import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {registerHooks} from 'node:module'
import {withHost} from './host-entry-probe.mjs'
const [parent,candidate,root,ffmpeg,vendor]=process.argv.slice(2)
const malformedOnly=process.argv.includes('--malformed-only')
const followup=process.argv.includes('--followup')
const hostOnly=process.argv.includes('--host-only')||malformedOnly||followup
if(!hostOnly){assert(!fs.existsSync(root),'fresh root required');fs.mkdirSync(root,{recursive:true})}
const pre=pathToFileURL(fileURLToPath(new URL('./e-cli-loopback.mjs',import.meta.url))).href
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const bv='BV1Cid7Ab9Q2', long='第二集长正文。'.repeat(180)+'第二集末句'
const evidence=[],requests=[]
const clips={}
for(const [id,color] of [['101','red'],['202','blue'],['303','green']]){
 const p=clips[id]=path.join(root,id+'.mp4')
 if(hostOnly){assert(fs.existsSync(p));continue}
 const r=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i','color='+color+':size=160x96:rate=8:duration=4','-c:v','libx264','-threads','1','-pix_fmt','yuv420p',p],{encoding:'utf8',timeout:30000})
 assert.equal(r.status,0,r.stderr)
}
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1'),mode=req.headers['x-fixture-case'],p=u.pathname,q=u.searchParams
 requests.push({mode,path:p,cid:q.get('cid')})
 const json=x=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(x))}
 const ok=data=>json({code:0,data})
 if(p==='/x/web-interface/view')return ok({aid:99,title:'同名双集',duration:8,desc:'合成材料',owner:{mid:7,name:'fixture'},stat:{view:10,reply:0},pages:[{cid:101,duration:4},{cid:mode==='cid-changed'?303:202,duration:4}]})
 if(p==='/x/web-interface/nav')return ok({isLogin:false,wbi_img:{img_url:'https://e-fixture.invalid/0123456789abcdef0123456789abcdef.png',sub_url:'https://e-fixture.invalid/fedcba9876543210fedcba9876543210.png'}})
 if(p==='/x/v2/reply/main')return ok({replies:[],cursor:{is_end:true}})
 if(p==='/x/player/wbi/v2'&&mode==='off')return ok({subtitle:{subtitles:[]}})
 if(p==='/x/player/wbi/v2')return ok({subtitle:{subtitles:[{lan:'zh-CN',subtitle_url:'https://e-fixture.invalid/cues-'+q.get('cid')+'.json'}]}})
 if(p==='/x/player/playurl')return ok({durl:[{url:'https://e-fixture.invalid/clip-'+q.get('cid')+'.mp4'}]})
 if(p.startsWith('/cues-')){
  const id=p.match(/\d+/)[0]
  return json({body:[{from:0.5,to:1.5,content:mode==='blank'?'   ':mode==='held'?'超长第二集正文。'.repeat(1600)+'长文末句':mode==='long'?long:mode==='warn-null'?'零宽'+String.fromCharCode(8203)+'文字':'所选字幕-'+id}]})
 }
 if(p.startsWith('/clip-')){
  const file=clips[p.match(/\d+/)[0]],bytes=fs.readFileSync(file)
  res.setHeader('content-type','video/mp4');res.setHeader('content-length',bytes.length);return res.end(bytes)
 }
 res.statusCode=404;res.end('fixture denied '+p)
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
const baseURL='http://127.0.0.1:'+server.address().port
function runChild(command,args,options){
 return new Promise((resolve,reject)=>{
  const cp=spawn(command,args,{...options,windowsHide:true}),out=[],err=[]
  const timer=setTimeout(()=>{cp.kill();reject(Error('timeout'))},45000)
  cp.stdout.on('data',x=>out.push(x));cp.stderr.on('data',x=>err.push(x))
  cp.on('error',reject);cp.on('close',(rc,signal)=>{clearTimeout(timer);resolve({rc,signal,stdout:Buffer.concat(out).toString(),stderr:Buffer.concat(err).toString()})})
 })
}
const walk=d=>fs.existsSync(d)?fs.readdirSync(d,{recursive:true,withFileTypes:true}).filter(x=>x.isFile()).map(x=>path.join(x.parentPath,x.name)):[]
async function cli(repo,label){
 const d=path.join(root,label);fs.mkdirSync(d)
 const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,E_LOOPBACK:baseURL,BILI_WATCH_FFMPEG:ffmpeg}
 for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TMPDIR','TMP','TEMP','DSH_HOME','BILI_WATCH_DEPS','BILI_WATCH_PROJ','HF_HOME']){
  env[k]=path.join(d,k);fs.mkdirSync(env[k])
 }
 fs.writeFileSync(path.join(env.BILI_WATCH_DEPS,'.anon-buvid3'),'0123456789ABCDEF0123456789ABCDEFinfoc')
 env.BILI_WATCH_CACHE=path.join(d,'cache')
 const out=path.join(d,'中文 正文.json'),bad=path.join(d,'block');fs.writeFileSync(bad,'KEEP')
 const base=['--import',pre,path.join(repo,'tools/look.mjs')]
 const cases=[
  ['quick',['view',bv,'--p','2'],'normal'],
  ['sub-p1',['sub',bv,'--format','json'],'normal'],
  ['sub-p2',['sub',bv,'--p','2','--format','json'],'normal'],
  ['sub-blank',['sub',bv,'--p','2','--format','json'],'blank'],
  ['sub-no-track',['sub',bv,'--p','2','--format','json'],'off'],
  ['peek',['peek',bv,'--p','2','--ffmpeg',ffmpeg],'normal'],
  ['substrip',['substrip',bv,'--p','2','--step','1','--format','json','--ffmpeg',ffmpeg],'normal'],
  ['text-p2',['text',bv,'--p','2','--format','json'],'normal'],
  ['long',['text',bv,'--p','2'],'long'],
  ['write-fail',['text',bv,'--p','2','--format','json','--out',path.join(bad,'bad.json')],'normal'],
  ['retry',['text',bv,'--p','2','--format','json','--out',out],'normal'],
  ['cold',['frames',bv,'--p','2','--at','1','--format','json','--ffmpeg',ffmpeg],'normal'],
  ['warm',['frames',bv,'--p','2','--at','1','--format','json','--ffmpeg',ffmpeg],'normal'],
  ['cid',['frames',bv,'--p','2','--at','1','--format','json','--ffmpeg',ffmpeg],'cid-changed'],
  ['doctor',['doctor','--format','json'],'normal'],
 ]
 const rows={}
 for(const [name,argv,mode] of cases){
  const n=requests.length,r=await runChild(process.execPath,[...base,...argv],{env:{...env,E_CASE:mode},cwd:d})
  const rec={name,...r,requests:requests.slice(n),files:walk(d).map(x=>path.relative(d,x))}
  if(name==='retry'&&fs.existsSync(out))rec.exported=fs.readFileSync(out,'utf8')
  if(['cold','warm','cid'].includes(name)){
   try{let x=JSON.parse(r.stdout);rec.payload=x;const dir=x.dir??x.result?.dir??x.frames?.dir;const names=x.files??x.result?.files??x.frames?.files
    if(dir&&names?.length){const p=path.join(dir,names[0]);rec.frameHash=sha(p);const q=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-i',p,'-vf','scale=1:1','-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{timeout:10000});rec.pixel=[...q.stdout]}
   }catch(e){rec.parseError=String(e)}
  }
  rows[name]=rec;fs.writeFileSync(path.join(d,name+'.json'),JSON.stringify(rec,null,2))
 }
 return rows
}
try{
 const problems=[]
 const test=(name,fn)=>{try{fn();evidence.push({name,ok:true})}catch(e){problems.push(name+': '+e.message);evidence.push({name,ok:false,why:e.message})}}
 if(!hostOnly){const a=await cli(parent,'parent'),b=await cli(candidate,'candidate')
 for(const key of Object.keys(a))test('rc-and-requests '+key,()=>{assert.equal(b[key].rc,a[key].rc);assert.deepEqual(b[key].requests,a[key].requests)})
 test('quick select/no media',()=>{assert.equal(b.quick.rc,0);assert.match(b.quick.stdout,/cid=202/);assert(!b.quick.requests.some(x=>x.path.includes('playurl')))})
 test('sub P1 & text P2',()=>{assert.equal(JSON.parse(b['sub-p1'].stdout).cues[0].content,'所选字幕-101');assert.equal(JSON.parse(b['text-p2'].stdout).text,'所选字幕-202')})
 test('explicit P2 / empty / failed',()=>{assert.equal(JSON.parse(b['sub-p2'].stdout).cues[0].content,'所选字幕-202');assert.equal(JSON.parse(b['sub-blank'].stdout).empty,true);assert.equal(b['sub-blank'].rc,0);assert.equal(b['sub-no-track'].rc,1)})
 test('peek and subtitle strip real',()=>{assert.equal(b.peek.rc,0);assert.match(b.peek.stdout,/P2/);assert.equal(b.substrip.rc,0);const p=JSON.parse(b.substrip.stdout);assert.equal(p.ok,true);assert.equal(p.video.p,2);const f=b.substrip.files.find(x=>x.endsWith('substrip.jpg'));assert(f);const r=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-i',path.join(root,'candidate',f),'-vf','scale=1:1','-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{timeout:10000});assert.equal(r.status,0);assert(r.stdout[2]>r.stdout[0])})
 test('long text persisted',()=>{const text=b.long.files.find(x=>x.endsWith('text-p2.txt')||x.endsWith('text.txt'));assert(text,b.long.files.join(','));assert(fs.readFileSync(path.join(root,'candidate',text),'utf8').includes('第二集末句'))})
 test('save failure and retry',()=>{assert.equal(b['write-fail'].rc,1);assert(!b['write-fail'].stderr.includes('✓ 已写入'));assert.equal(JSON.parse(b.retry.exported).text,'所选字幕-202')})
 test('frame cache + CID proof',()=>{assert.equal(b.cold.rc,0);assert.equal(b.warm.rc,0);assert.equal(b.cid.rc,0);assert(b.cold.frameHash);assert.equal(b.cold.frameHash,b.warm.frameHash);assert.notEqual(b.cold.frameHash,b.cid.frameHash);assert(b.cold.pixel[2]>b.cold.pixel[0]);assert(b.cid.pixel[1]>b.cid.pixel[2])})
 test('doctor is offline valid JSON',()=>{assert.equal(b.doctor.requests.length,0);assert(JSON.parse(b.doctor.stdout))})
 }
 if(followup){
   const d=path.join(root,'candidate'),base=['--import',pre,path.join(candidate,'tools/look.mjs')]
   const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,E_LOOPBACK:baseURL,BILI_WATCH_FFMPEG:ffmpeg}
   for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TMPDIR','TMP','TEMP','DSH_HOME','BILI_WATCH_DEPS','BILI_WATCH_PROJ','HF_HOME'])env[k]=path.join(d,k)
   env.BILI_WATCH_CACHE=path.join(d,'cache')
   const rows={}
   const substrip=JSON.parse(fs.readFileSync(path.join(d,'substrip.json'),'utf8')),a=JSON.parse(substrip.stdout),old=JSON.parse(fs.readFileSync(path.join(root,'parent','substrip.json'),'utf8')),b=JSON.parse(old.stdout)
   const pixel=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-i',a.out,'-vf','scale=1:1','-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{timeout:10000})
   test('original real substrip corrected P2 wire and blue pixels',()=>{assert.equal(substrip.rc,0);assert.equal(a.video.p,2);assert.equal(a.ok,true);assert.equal(a.frames,4);assert.equal(sha(a.out),sha(b.out));assert.equal(pixel.status,0);assert(pixel.stdout[2]>200&&pixel.stdout[0]<30)})
   rows.substrip={hash:sha(a.out),baselineHash:sha(b.out),pixel:[...pixel.stdout],video:a.video}
   const script=path.join(env.BILI_WATCH_DEPS,'_bili-asr.py');fs.copyFileSync(path.join(candidate,'deps','_bili-asr.py'),script)
   const tag=createHash('sha1').update(fs.readFileSync(script)).digest('hex').slice(0,8)
   const dir=path.join(env.BILI_WATCH_CACHE,'bili_watch_71675f71',bv,'asr');fs.mkdirSync(dir,{recursive:true})
   const body='仅第二集转写缓存｜E053',legacy=path.join(dir,bv+'-p2-202-small-'+tag+'.txt');fs.writeFileSync(legacy,body+'\n<!--end-->\n')
   const before=sha(legacy)
   const run=async(name,argv,mode='normal')=>{const n=requests.length,r=await runChild(process.execPath,[...base,...argv],{env:{...env,E_CASE:mode},cwd:d});rows[name]={...r,argv,requests:requests.slice(n)};return rows[name]}
   const warm=await run('asr-warm',['asr',bv,'--p','2','--full']),changed=await run('asr-cid-changed',['asr',bv,'--p','2','--full'],'cid-changed')
   test('explicit ASR old selected P2 body warm, changed CID misses without inference',()=>{assert.equal(warm.rc,0);assert(warm.stdout.includes(body));assert(!warm.requests.some(x=>x.path.includes('playurl')));assert.equal(changed.rc,1);assert(!changed.stdout.includes(body));assert.equal(sha(legacy),before)})
   const invalid=await run('clean-scope-conflict',['clean','--scope',bv,'--all','--dry-run'])
   test('clean scope conflict retains existing bytes',()=>{assert.equal(invalid.rc,1);assert.match(invalid.stderr,/不能同时使用/);assert.equal(sha(legacy),before)})
   fs.writeFileSync(path.join(root,'followup-cli.json'),JSON.stringify(rows,null,2))
 }
 if(malformedOnly){
  const rows=[]
  for(const [repo,label] of [[parent,'parent'],[candidate,'candidate']]){
   const d=path.join(root,label),env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,E_LOOPBACK:baseURL,BILI_WATCH_FFMPEG:ffmpeg}
   for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TMPDIR','TMP','TEMP','DSH_HOME','BILI_WATCH_DEPS','BILI_WATCH_PROJ','HF_HOME'])env[k]=path.join(d,k)
   env.BILI_WATCH_CACHE=path.join(d,'cache')
   const files=walk(env.BILI_WATCH_CACHE),meta=files.find(x=>x.endsWith(path.join(bv,'meta.json')))
   assert(meta,'first run must have metadata');fs.copyFileSync(meta,path.join(d,'pre-null-meta.json'));fs.writeFileSync(meta,'null')
   const base=['--import',pre,path.join(repo,'tools/look.mjs')]
   const m=await runChild(process.execPath,[...base,'view',bv,'--p','2'],{env,cwd:d})
   const warnRoot=path.join(path.dirname(meta),'..','_misc');fs.mkdirSync(warnRoot,{recursive:true})
   const warning=path.join(warnRoot,'injection-warned.json');fs.writeFileSync(warning,'null')
   const w=await runChild(process.execPath,[...base,'text',bv,'--p','2','--format','json'],{env:{...env,E_CASE:'warn-null'},cwd:d})
   rows.push({label,metaPreserved:fs.readFileSync(meta,'utf8')==='null',warningPreserved:fs.readFileSync(warning,'utf8')==='null',m,w})
  }
  fs.writeFileSync(path.join(root,'malformed.json'),JSON.stringify(rows,null,2))
  assert(rows.every(x=>x.metaPreserved&&x.warningPreserved&&x.m.rc===0&&x.w.rc===0&&x.m.stderr.includes('Cannot convert undefined or null to object')&&x.w.stderr.includes('零宽字符')))
  console.log('Both parent/candidate preserve null meta and null warning receipt; real view/text modes verified')
 }else{
 // Register actual SDK, with compatible ctx service replacement; use same loopback server and actual hosted child.
 const hook=registerHooks({resolve(spec,ctx,next){
  if(!spec.startsWith('.')&&!spec.startsWith('node:')&&!spec.startsWith('file:')&&!path.isAbsolute(spec)){
   const bits=spec.split('/'),key=spec.startsWith('@')?bits.slice(0,2).join('/'):bits[0]
   const sub=spec.slice(key.length),dir=path.join(vendor,key),pj=path.join(dir,'package.json')
   if(fs.existsSync(pj)){
    const meta=JSON.parse(fs.readFileSync(pj,'utf8')),ex=meta.exports?.[sub?'.'+sub:'.']??(sub?undefined:meta.exports)
    const entry=typeof ex==='string'?ex:ex?.import??ex?.default??(!sub?meta.main??'index.js':undefined)
    if(typeof entry==='string')return next(ctx.conditions?.includes('require')?path.join(dir,entry):pathToFileURL(path.join(dir,entry)).href,ctx)
   }
  }
  return next(spec,ctx)
 }})
 try{
  await withHost(async({call,work})=>{
   process.env.E_LOOPBACK=baseURL;process.env.E_CASE='long';process.env.NODE_OPTIONS='--import '+pre
   process.env.BILI_WATCH_FFMPEG=ffmpeg
   fs.writeFileSync(path.join(process.env.BILI_WATCH_DEPS,'.anon-buvid3'),'0123456789ABCDEF0123456789ABCDEFinfoc')
   if(followup){
     process.env.E_CASE='held'
     const n=requests.length,r=await call('tool',{command:'text',bv,p:2})
     const text=r.result.text,token=/回执：(R1:[^\r\n]+)/.exec(text)?.[1],file=/文件：([^\r\n]+)/.exec(text)?.[1]
     const raw=file&&fs.existsSync(file)?fs.readFileSync(file):null
     const digest=raw&&token?createHash('sha256').update(token.slice(0,token.lastIndexOf(':'))+'\n').update(raw).digest('hex'):null
     const count=requests.length
     const verified=raw&&digest===token?.split(':').at(-1)&&raw.toString('utf8').includes('长文末句')
     const kept=requests.slice(n)
     fs.writeFileSync(path.join(root,'held.json'),JSON.stringify({result:r.result,launches:r.calls,token,file,body:raw?.toString('utf8'),digest,verified,requests:kept,noRefetch:requests.length===count},null,2))
     test('hosted receipt verified from physical bytes, no refetch',()=>{assert(r.result.ok);assert(verified);assert.equal(requests.length,count);assert.equal(r.calls[0].code,42);assert.equal(token.split(':')[3],'2')})
     return
   }
   const file=path.join(work,'host 中文.json')
   const r=await call('tool',{command:'text',bv,p:2,format:'json',out:path.basename(file)})
   const f2=path.join(work,'slash.json')
   process.env.E_CASE='normal'
   const t2=await call('tool',{command:'sub',bv,p:2,format:'json',out:'tool.json'})
   const s2=await call('slash',`sub ${bv} --p 2 --format json --out slash.json`)
   const obs={result:r.result,launches:r.calls,file:fs.existsSync(file)?fs.readFileSync(file,'utf8'):null,tool:t2,slash:s2,toolFile:fs.existsSync(path.join(work,'tool.json'))?fs.readFileSync(path.join(work,'tool.json'),'utf8'):null,slashFile:fs.existsSync(f2)?fs.readFileSync(f2,'utf8'):null}
   test('three entry real sub P2',()=>{assert.equal(t2.calls.length,1);assert.equal(s2.calls.length,1);assert.deepEqual(JSON.parse(obs.toolFile),JSON.parse(obs.slashFile));assert.equal(JSON.parse(obs.toolFile).cues[0].content,'所选字幕-202');assert(t2.calls[0].argv.includes('2')&&s2.calls[0].argv.includes('2'));assert.equal(t2.calls[0].code,0);assert.equal(s2.calls[0].code,0)})
   fs.writeFileSync(path.join(root,'host.json'),JSON.stringify(obs,null,2))
   test('real registered host + actual CLI output',()=>{assert.equal(r.calls.length,1);assert(r.result.ok,JSON.stringify(r.result));assert.equal(JSON.parse(obs.file).text,long)})
  },{repo:candidate,runCli:true})
 }catch(e){problems.push('host: '+e.stack);evidence.push({name:'host setup',ok:false,why:String(e)})}finally{hook.deregister()}
 fs.writeFileSync(path.join(root,followup?'followup-summary.json':hostOnly?'host-summary.json':'summary.json'),JSON.stringify({evidence,problems},null,2))
 console.log(JSON.stringify({evidence,problems},null,2))
 if(problems.length)process.exitCode=1
 }
}finally{server.close()}
