// Real CLI frame generation/consumption and physical cache deletion.
// Fetch is replaced in child only with two synthetic media sources; no network leaves process.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {join,dirname,basename,relative} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {SPECIAL_ROOT_NAME} from '../../lib/special-root.mjs'
import {bvUnitPreview,removeBvUnits} from '../../lib/cache-own.mjs'
const top=fs.realpathSync.native(os.tmpdir())
const box=fs.mkdtempSync(join(top,'j748-D-product-'))
const root=join(box,SPECIAL_ROOT_NAME)
const repo=fileURLToPath(new URL('../..',import.meta.url))
const bv='BV1j748D0004', ffmpeg='/usr/bin/ffmpeg'
const events=join(box,'events.txt'), preload=join(box,'offline.mjs')
const env={...process.env,BILI_WATCH_CACHE:root,D_MEDIA_BOX:box,D_EVENTS:events}
for(const key of ['HOME','USERPROFILE','TMPDIR','TMP','TEMP','APPDATA','LOCALAPPDATA','DSH_HOME','BILI_WATCH_DEPS','BILI_WATCH_PROJ','XDG_CACHE_HOME','HF_HOME']){
 env[key]=join(box,key); fs.mkdirSync(env[key])
}
const run=(cmd,args,options={})=>{
 const r=spawnSync(cmd,args,{cwd:box,env,encoding:'utf8',timeout:20000,...options})
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr+'\n'+r.stdout);return r
}
const cli=(...args)=>run(process.execPath,['--import',pathToFileURL(preload).href,join(repo,'tools/look.mjs'),...args])
const snap=()=>Object.fromEntries(fs.readdirSync(root,{recursive:true}).sort()
 .filter(n=>fs.lstatSync(join(root,n)).isFile()).map(n=>[n,fs.readFileSync(join(root,n)).toString('hex')]))
const checkRoot=()=>{assert.equal(fs.realpathSync.native(root),root);assert.equal(dirname(root),box);assert.equal(dirname(box),top);assert.match(basename(box),/^j748-D-product-/)}
const delExpected=(before,names)=>{const expected={...before};for(const name of names){assert(name in expected);delete expected[name]}return expected}
const calls=()=>fs.readFileSync(events,'utf8').trim().split('\n')
fs.writeFileSync(preload,`
import fs from 'node:fs';import net from 'node:net';import tls from 'node:tls';import {join} from 'node:path';
net.Socket.prototype.connect=()=>{throw Error('outbound disabled')};tls.connect=()=>{throw Error('outbound disabled')};
const log=x=>fs.appendFileSync(process.env.D_EVENTS,x+'\\n')
globalThis.fetch=async(input)=>{
 const u=new URL(typeof input==='string'?input:input.url), json=Response.json;log(u.pathname+u.search)
 if(u.hostname==='api.bilibili.com'&&u.pathname==='/x/web-interface/view')return json({code:0,data:{bvid:'${bv}',aid:4242,title:'synthetic',owner:{name:'fixture',mid:1},stat:{view:1},pages:[{cid:111,page:1,duration:4,part:'P1'},{cid:222,page:2,duration:4,part:'P2'}],duration:8}})
 if(u.hostname==='api.bilibili.com'&&u.pathname==='/x/player/playurl')return json({code:0,data:{durl:[{url:'http://127.0.0.1/media-'+u.searchParams.get('cid')+'.mp4'}]}})
 if(u.hostname==='127.0.0.1'&&/^\\/media-(111|222)\\.mp4$/.test(u.pathname)){const data=fs.readFileSync(join(process.env.D_MEDIA_BOX,u.pathname));return new Response(data,{headers:{'content-type':'video/mp4','content-length':String(data.length)}})}
 throw Error('fixture denied '+u.href)
};
`)
test('generate two same-P batches and another P with actual FFmpeg; selected CLI deletion, sibling warm reuse, remaining source deletion',()=>{
 for(const [cid,color] of [[111,'red'],[222,'blue']]){
   const path=join(box,'media-'+cid+'.mp4')
   run(ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i','color='+color+':s=64x48:r=4:d=4','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-y',path])
   assert(fs.statSync(path).size>1024)
 }
 const frames=(p,step)=>JSON.parse(cli('frames',bv,'--p',String(p),'--step',String(step),'--ffmpeg',ffmpeg,'--format','json').stdout)
 const a=frames(1,1),b=frames(1,2),c=frames(2,2)
 assert.equal(a.cached,false);assert.equal(b.cached,false);assert.equal(c.cached,false)
 assert.equal(a.frames,4);assert.equal(b.frames,2);assert.equal(c.frames,2)
 assert.notEqual(a.fileHashes[0],c.fileHashes[0])
 assert.equal(calls().filter(row=>row.startsWith('/x/player/playurl')).length,2)
 assert.equal(calls().filter(row=>row.startsWith('/media-')).length,2)
 const aDir=relative(root,a.dir),bDir=relative(root,b.dir),cDir=relative(root,c.dir)
 assert.equal(aDir,bv+'/frames/p1/1s');assert.equal(bDir,bv+'/frames/p1/2s');assert.equal(cDir,bv+'/frames/p2/2s')
 const aFiles=[...a.files,'meta.json','manifest.json'].map(leaf=>join(aDir,leaf))
 const bFiles=[...b.files,'meta.json','manifest.json'].map(leaf=>join(bDir,leaf))
 const src=bv+'/frames/p1/source.mp4'
 const before=snap();checkRoot()
 const preview=cli('clean','--scope',aDir,'--dry-run','--permanent')
 assert(preview.stdout.includes(aFiles[0]));assert.deepEqual(snap(),before)
 const clear=cli('clean','--scope',aDir,'--permanent')
 assert.match(clear.stdout,new RegExp(aFiles.length+' 个文件'))
 assert.deepEqual(snap(),delExpected(before,aFiles))
 const reused=frames(1,2)
 assert.equal(reused.cached,true);assert.deepEqual(reused.fileHashes,b.fileHashes)
 assert.equal(calls().filter(row=>row.startsWith('/media-')).length,2)
 // actual byte receipt not just program's cached field
 for(const name of [...bFiles,src,...c.files.map(leaf=>join(cDir,leaf))])assert.equal(snap()[name],before[name])
 const pv=bvUnitPreview(root,{mode:'permanent',ttlMs:60000})
 const source=pv.sources.find(s=>s.name===src), part=pv.tokens.find(t=>t.split('|')[0]===bv+'/frames/p1')
 assert(source&&part)
 const beforeLast=snap();checkRoot()
 const last=removeBvUnits(root,{tokens:[part],sourceTokens:[source.token],mode:'permanent',ttlMs:60000})
 assert.equal(last.sourceReport[0].removed,true)
 assert.deepEqual(last.direct.slice().sort(),[...bFiles,src].sort())
 assert.deepEqual(snap(),delExpected(beforeLast,[...bFiles,src]))
 // Real host startup auto-clean (only permanent, never system recycle). Age the
 // manifest generation timestamp, not the new frame bytes. Manual keeps the
 // user's selection semantics, auto must respect both age and the off switch.
 const cfg=join(env.BILI_WATCH_DEPS,'cache-config.json')
 const status=enabled=>{
   fs.writeFileSync(cfg,JSON.stringify({autoClean:enabled,days:1,maxMb:10000,deleteMode:'permanent'}))
   const r=run(process.execPath,[join(repo,'tools/fixtures/c1a1a2-child.mjs'),JSON.stringify({calls:[{method:'GET',path:'/api/bili-watch/status'}]}),join(repo,'index.js')])
   const obj=JSON.parse(r.stdout.trim().split('\n').at(-1))
   assert.equal(obj.ok,true,JSON.stringify(obj));return obj.calls[0].payload.data.cache.lastAutoClean
 }
 const mf=join(root,cDir,'manifest.json')
 const cManifest=JSON.parse(fs.readFileSync(mf,'utf8'));cManifest.at=Date.now()-8*86400000
 fs.writeFileSync(mf,JSON.stringify(cManifest))
 const aged=snap();checkRoot()
 const disabled=status(false);assert.deepEqual(snap(),aged);assert.equal(disabled.removed,0)
 checkRoot()
 const auto=status(true), autoNames=c.files.map(leaf=>join(cDir,leaf))
 assert.equal(auto.removed,autoNames.length)
 assert.deepEqual(snap(),delExpected(aged,autoNames))
 console.log('J748-D real frames', JSON.stringify({frames:[a.frames,b.frames,c.frames],mediaRequests:2,warmReuse:reused.cached,deletedFirst:aFiles.length,deletedLast:last.removedFiles,autoDisabled:disabled.removed,autoExpired:auto.removed}))
})
test.after(()=>{assert.equal(dirname(box),top);assert.match(basename(box),/^j748-D-product-/);if(fs.existsSync(root))checkRoot();fs.rmSync(box,{recursive:true})})
