// Invocation: node this.mjs ORIGINAL CANDIDATE FRESH_EVIDENCE_DIRECTORY
// ORIGINAL/CANDIDATE may be package extraction roots; no product source imports.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
const roots=process.argv.slice(2,4).map(x=>path.resolve(x)),evidence=path.resolve(process.argv[4])
assert.equal(roots.length,2)
assert.ok(!fs.existsSync(evidence),'must use fresh evidence location')
fs.mkdirSync(evidence)
const pre=fileURLToPath(new URL('./j748-cli-transport.mjs',import.meta.url))
const labels=['parent','candidate']
const clips={}
for(const [id,color] of [['101','red'],['202','blue']]){
  const dest=clips[id]=path.join(evidence,'clip-'+id+'.mp4')
  const r=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color='+color+':size=160x96:rate=8:duration=4','-c:v','libx264','-threads','1','-pix_fmt','yuv420p',dest],{encoding:'utf8',timeout:30000})
  assert.equal(r.status,0,r.stderr)
}
const bv='BV1Cid7Ab9Q2',url='https://www.bilibili.com/video/'+bv
const cases=[
 ['bare',[],0,true],
 ['help',['--help'],0,true],
 ['help-before-errors',['clean','--dryrun','--help'],0,true],
 ['unknown-cmd',['not-real'],2,true],
 ['near-danger',['clean','--dryrun'],2,true],
 ['step-zero',['sheet',bv,'--step','0','--dry-run','--dur','4'],null,false],
 ['p-zero',['sub',bv,'--p','0'],2,true],
 ['value-flag',['sub',bv,'--p','--help'],0,true],
 ['value-missing',['sub',bv,'--p','--quiet'],2,true],
 ['invalid-source',['sub','not a video','--format','json'],1,false],
 ['json-warning',['view',url+'?p=2','--format','json','--unexpected'],0,false],
 ['local-space',['local','<local>'],1,false],
 ['sub-default',['sub','【标题 BV0OtherAb9Q2】 '+url,'--format','json','--out','<out>'],0,false],
 ['sub-link-p2',['sub','【标题 BV0OtherAb9Q2】 '+url+'?p=2。','--format','json','--out','<out>'],0,false],
 ['sub-explicit-p2',['sub',url+'?p=1','--p','2','--format','json','--out','<out>'],0,false],
 ['output-parent-file',['sub',url+'?p=2','--format','json','--out','<badout>'],1,false],
 ['output-is-dir',['sub',url+'?p=2','--format','json','--out','<dir>'],2,true],
 ['frames-p2',['frames',url+'?p=1','--p','2','--at','1','--format','json','--ffmpeg','/usr/bin/ffmpeg','--out','<frames>'],0,false],
 ['search',['search','two words av123','--limit','1'],null,false],
]
function walk(d,base=d){
 if(!fs.existsSync(d))return []
 return fs.readdirSync(d,{withFileTypes:true}).flatMap(x=>{const p=path.join(d,x.name);return x.isDirectory()?walk(p,base):[path.relative(base,p)]}).sort()
}
function run(i,c){
 const [name,args,expected,usage]=c,root=path.join(evidence,labels[i],name)
 fs.mkdirSync(root,{recursive:true})
 const env={PATH:process.env.PATH??'/usr/bin:/bin',LANG:'C.UTF-8'}
 for(const k of ['HOME','USERPROFILE','TMPDIR','TMP','TEMP','DSH_HOME','BILI_WATCH_DEPS','BILI_WATCH_PROJ']){env[k]=path.join(root,k);fs.mkdirSync(env[k])}
 fs.writeFileSync(path.join(env.BILI_WATCH_DEPS,'.anon-buvid3'),'0123456789ABCDEF0123456789ABCDEFinfoc')
 env.BILI_WATCH_CACHE=path.join(root,'bili_watch_71675f71')
 env.J748_TRACE=path.join(root,'trace.jsonl')
 env.J748_CLIP_101=clips[101];env.J748_CLIP_202=clips[202]
 env.BILI_WATCH_FFMPEG='/usr/bin/ffmpeg'
 const out=path.join(root,'result.json'),dir=path.join(root,'existing-dir')
 fs.mkdirSync(dir)
 const block=path.join(root,'parent-file');fs.writeFileSync(block,'KEEP')
 const substitutions={'<local>':path.join(root,'missing clip.mp4'),'<out>':out,'<badout>':path.join(block,'result.json'),'<dir>':dir,'<frames>':path.join(root,'export-frames')}
 const argv=args.map(x=>substitutions[x]??x)
 const before=walk(root)
 const r=spawnSync(process.execPath,['--import',pre,path.join(roots[i],'tools/look.mjs'),...argv],{env,cwd:root,encoding:'utf8',timeout:30000})
 const after=walk(root)
 const trace=fs.existsSync(env.J748_TRACE)?fs.readFileSync(env.J748_TRACE,'utf8').trim().split('\n').map(JSON.parse):[]
 const files=after.filter(x=>!before.includes(x)&&!x.includes('trace.jsonl'))
 const cache=fs.existsSync(env.BILI_WATCH_CACHE)
 const logFiles=after.filter(x=>x.endsWith('runs.jsonl'))
 const rec={root,argv,rc:r.status,stdout:r.stdout,stderr:r.stderr,signal:r.signal,error:r.error?.message,trace,files,cache,logFiles}
 if(fs.existsSync(out))rec.exported=fs.readFileSync(out,'utf8')
 if(name==='frames-p2'){
   const frameFiles=walk(substitutions['<frames>']).filter(x=>x.endsWith('.jpg'))
   rec.frames=frameFiles.map(x=>({name:x,sha:createHash('sha256').update(fs.readFileSync(path.join(substitutions['<frames>'],x))).digest('hex')}))
   const f=frameFiles[0]
   if(f){
     const r=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-i',path.join(substitutions['<frames>'],f),'-vf','scale=1:1','-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{timeout:10000})
     rec.pixel=Array.from(r.stdout??[])
   }
 }
 fs.writeFileSync(path.join(root,'observation.json'),JSON.stringify(rec,null,2))
 return rec
}
const problems=[],summary=[]
for(const c of cases){
 const [name,args,expected,usage]=c
 const a=run(0,c),b=run(1,c)
 try{
   assert.equal(b.rc,a.rc,'exit')
   if(expected!==null)assert.equal(b.rc,expected,'expected exit')
   assert.deepEqual(b.trace,a.trace,'requests')
   if(usage){assert.equal(b.cache,false,'unexpected cache creation');assert.deepEqual(b.logFiles,[]);assert.deepEqual(b.trace,[]);assert.deepEqual(b.files,[])}
   if(!['frames-p2','sub-default','sub-link-p2','sub-explicit-p2','output-parent-file'].includes(name)){
     const norm=(s,r)=>s.replaceAll(r.root,'<CASE>').replaceAll(roots[labels.indexOf(r.root.includes('/candidate/')?'candidate':'parent')],'<PRODUCT>')
     assert.equal(norm(b.stdout,b),norm(a.stdout,a),'stdout')
     assert.equal(norm(b.stderr,b),norm(a.stderr,a),'stderr')
   }
   if(name.startsWith('sub-')){
     const cid=name==='sub-default'?'101':'202'
     assert.ok(b.exported?.includes('BODY-'+cid),'selected subtitle body')
     assert.ok(b.trace.some(v=>v.cid===cid),'CID request')
     assert.ok(!b.trace.some(v=>v.cid&&v.cid!==cid),'wrong CID')
     assert.deepEqual(JSON.parse(b.exported),JSON.parse(a.exported),'exported JSON')
   }
   if(name==='frames-p2'){
     assert.ok(b.trace.some(x=>x.cid==='202')&&!b.trace.some(x=>x.cid==='101'),'P2 playurl')
     assert.ok(b.pixel?.[2]>200&&b.pixel[0]<30,'selected blue frame')
     assert.deepEqual(b.frames,a.frames,'frame byte digests')
   }
   if(name==='local-space')assert.match(b.stderr+b.stdout,/missing clip\.mp4/)
   if(name==='output-parent-file')assert.equal(fs.readFileSync(path.join(b.root,'parent-file'),'utf8'),'KEEP')
   assert.equal(b.cache,a.cache,'cache creation')
   assert.equal(b.logFiles.length,a.logFiles.length,'log creation')
   summary.push({name,ok:true,rc:b.rc,calls:b.trace.length,files:b.files.length})
 }catch(e){problems.push({name,why:e.message});summary.push({name,ok:false,rc:[a.rc,b.rc],why:e.message})}
}
fs.writeFileSync(path.join(evidence,'summary.json'),JSON.stringify({summary,problems},null,2))
console.log(JSON.stringify({summary,problems},null,2))
process.exitCode=problems.length?1:0
