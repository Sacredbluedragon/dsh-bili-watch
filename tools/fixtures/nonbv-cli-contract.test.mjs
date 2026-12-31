// Real CLI + real filesystem/IPC with deterministic external process replacement.
import test from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {mkdirSync,writeFileSync,readFileSync,existsSync,readdirSync,mkdtempSync,rmSync,statSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {SPECIAL_ROOT_NAME} from '../../lib/special-root.mjs'
import {pythonExecutable} from '../../lib/py-env-plan.mjs'
const look=fileURLToPath(new URL('../look.mjs',import.meta.url))
const preload=fileURLToPath(new URL('./nonbv-cli-preload.cjs',import.meta.url))
test('non-BV real CLI: source identity, partial delivery, reuse, lifecycle, output authorization',async()=>{
 const root=mkdtempSync(join(tmpdir(),'alpha-nonbv-')),home=join(root,'home'),deps=join(root,'deps'),cache=join(root,SPECIAL_ROOT_NAME)
 const wire=join(root,'wire'),A=join(root,'录像 A 中文.mp4'),B=join(root,'录像 B 中文.mp4')
 const put=(p,s)=>{mkdirSync(dirname(p),{recursive:true});writeFileSync(p,s)}
 const stub=n=>join(deps,n+(process.platform==='win32'?'.exe':''))
 put(A,'A:recording');put(B,'B:recording-other');put(wire,'');mkdirSync(cache,{recursive:true})
 for(const kind of ['asr','ocr'])put(pythonExecutable(join(deps,'.venv-'+kind)),'synthetic executable')
 for(const x of ['yt-dlp','ffmpeg','ffprobe'])put(stub(x),'synthetic executable')
 put(join(deps,'_bili-asr.py'),'synthetic script')
 const repo=join(deps,'.hf-home','hub','models--Systran--faster-whisper-small'),snap=join(repo,'snapshots','rev'),model=join(snap,'model.bin')
 put(join(repo,'refs','main'),'rev');for(const n of ['model.bin','config.json','tokenizer.json','vocabulary.txt'])put(join(snap,n),'synth')
 const env={PATH:deps,TEMP:root,TMP:root,HOME:home,USERPROFILE:home,DSH_HOME:home,BILI_WATCH_DEPS:deps,BILI_WATCH_PROJ:deps,BILI_WATCH_CACHE:cache,
 BILI_WATCH_YTDLP:stub('yt-dlp'),BILI_WATCH_FFMPEG:stub('ffmpeg'),BILI_WATCH_FFPROBE:stub('ffprobe'),ALPHA_WIRE:wire,ALPHA_MEDIA_A:A,ALPHA_MEDIA_B:B,ALPHA_MODEL:model}
 if(process.platform==='win32'){env.SystemRoot=process.env.SystemRoot||'C:\\Windows';env.SystemDrive=process.env.SystemDrive||'C:';env.ComSpec=process.env.ComSpec||''}
 const call=(args,extra={})=>new Promise((resolve,reject)=>{
  writeFileSync(wire,'')
  const c=fork(look,args,{cwd:root,env:{...env,...extra},execArgv:['--require',preload],silent:true})
  let stdout='',stderr='',events=[]
  c.stdout.setEncoding('utf8');c.stderr.setEncoding('utf8');c.stdout.on('data',s=>stdout+=s);c.stderr.on('data',s=>stderr+=s)
  c.on('message',m=>events.push(m));c.on('error',reject)
  const timer=setTimeout(()=>{c.kill();reject(Error('synthetic CLI timeout'))},15000)
  c.on('close',status=>{clearTimeout(timer);const rows=readFileSync(wire,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);resolve({status,stdout,stderr,events,rows})})
 })
 const kinds=(r,k)=>r.rows.filter(x=>x.kind===k)
 const ok=r=>assert.equal(r.status,0,r.stderr+'\n'+r.stdout)
 const frames=r=>JSON.parse(r.stdout).frames
 const payload=r=>JSON.parse(r.stdout)
 const colors=(f)=>readdirSync(f.dir).filter(x=>x.endsWith('.jpg')).sort().map(x=>readFileSync(join(f.dir,x),'utf8'))
 const u='https://fixture.invalid/alpha',v='https://fixture.invalid/beta'
 const local=(...rest)=>['local',A,'--format','json',...rest]
 try{
   let r=await call(local('--frames','--step','1'),{ALPHA_ASR:'missing'})
   ok(r);assert.equal(payload(r).file.path,A);assert.equal(payload(r).file.dur,3);assert.equal(payload(r).timeline.exact,false)
   assert.deepEqual(colors(frames(r)),['A:red','A:blue']);assert.equal(kinds(r,'ocr').length,0)
   r=await call(local('--ocr','--step','1'))
   ok(r);assert.equal(payload(r).text,'口播A');assert.match(payload(r).ocr.join(''),/A:red[\s\S]*A:blue/)
   assert.equal(kinds(r,'frames').length,0);assert.equal(kinds(r,'asr').length,1)
   r=await call(local('--frames','--step','1'));ok(r);assert.equal(payload(r).text,'口播A');assert.equal(kinds(r,'asr').length,0);assert.equal(kinds(r,'wav').length,1)
   writeFileSync(A,'B:replacement-with-different-size')
   r=await call(local('--frames','--step','1'));ok(r);assert.equal(payload(r).text,'口播B');assert.deepEqual(colors(frames(r)),['B:yellow','B:green'])
   r=await call(local('--frames','--step','1','--fresh'));ok(r);assert.equal(kinds(r,'frames').length,1);assert.equal(kinds(r,'asr').length,1)
   writeFileSync(A,'A:restored-original-plus')
   const out=join(root,'export.json');put(out,'OLD');const old=statSync(out).mtimeMs
   r=await call(local('--out',out),{ALPHA_ASR:'missing'});assert.equal(r.status,1);assert.equal(readFileSync(out,'utf8'),'OLD');assert.equal(statSync(out).mtimeMs,old);assert.equal(r.events.filter(x=>x.biliWatchExport).length,0)
   r=await call(local('--out',out));ok(r);assert.equal(r.stdout,'');assert.equal(JSON.parse(readFileSync(out,'utf8')).text,'口播A');assert.match(r.stderr,/已写入/);assert.deepEqual(r.events.filter(x=>x.biliWatchExport).map(x=>x.biliWatchExport),[{v:1,command:'local',path:out}])
   r=await call(['view',u]);ok(r);assert.match(r.stdout,/Title A/);assert.equal(kinds(r,'download').length,0);assert.equal(kinds(r,'asr').length,0)
   r=await call(['view',u],{ALPHA_META:'net'});assert.equal(r.status,1);assert.match(r.stderr,/网络问题/)
   r=await call(['text',u,'--format','json']);ok(r);assert.equal(payload(r).source,'text');assert.equal(payload(r).text,'口播A');assert.equal(payload(r).video.title,'Title A');assert(kinds(r,'download')[0].locked);assert(!existsSync(kinds(r,'download')[0].dir))
   r=await call(['asr',u,'--format','json']);ok(r);assert.equal(payload(r).source,'asr');assert.equal(payload(r).cached,true);assert.equal(kinds(r,'download').length,1);assert.equal(kinds(r,'asr').length,0)
   r=await call(['asr',v,'--format','json'],{ALPHA_META:'bad'});ok(r);assert.equal(payload(r).video,null);assert.equal(payload(r).text,'口播B')
   r=await call(['frames',u,'--step','1','--keep-source']);ok(r);const d=kinds(r,'download')[0].dir;assert(existsSync(d));assert(!existsSync(join(d,'.source-download.lock')));assert(kinds(r,'download')[0].args.includes('bv*[height<=480]+ba/b[height<=480]/best'))
   r=await call(['frames',v,'--step','1']);ok(r);assert(!existsSync(kinds(r,'download')[0].dir));assert.equal(kinds(r,'frames')[0].media,'B')
   r=await call(['text',v,'--format','json','--out',out],{ALPHA_DOWNLOAD:'fail'});assert.equal(r.status,1);assert(!existsSync(kinds(r,'download')[0].dir));assert.equal(JSON.parse(readFileSync(out,'utf8')).text,'口播A')
   r=await call(['text',v,'--format','json'],{ALPHA_DOWNLOAD:'empty'});assert.equal(r.status,1);assert(!existsSync(kinds(r,'download')[0].dir))
   r=await call(['text',v,'--format','json']);ok(r);assert.equal(payload(r).text,'口播B')
   r=await call(['frames',u,'--out',join(root,'newdir')]);assert.equal(r.status,2);assert.equal(kinds(r,'download').length,0)
   r=await call(['sub',u]);assert.equal(r.status,1);assert.match(r.stderr,/仅支持 B 站/);assert.equal(kinds(r,'download').length,0)
   r=await call(['local',join(root,'not-present.mp4'),'--format','json']);assert.equal(r.status,1);assert.match(r.stderr,/文件不存在/)
 } finally {rmSync(root,{recursive:true,force:true})}
})
