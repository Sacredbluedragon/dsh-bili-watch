// Standalone J748 scope matrix. Run on a fresh isolated cache via D-supplied TMPDIR.
// Source bytes are synthetic; real CLI subtitle production is tested separately by bv-safe-text-scope.test.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {join,relative,dirname,basename} from 'node:path'
import {CACHE_MARK,ASR_CACHE_END} from '../../lib/consts.mjs'
import {SPECIAL_ROOT_NAME} from '../../lib/special-root.mjs'
import {bvUnitPreview,bvUnitScope,removeBvUnits,genUnitPreview,genUnitScope,removeGenUnits,otherUnitPreview,removeOtherUnits,removeOwned,previewAll} from '../../lib/cache-own.mjs'
import {initCachePath} from '../../lib/cache-path.mjs'
import {recordBoundArtifacts,fileIdentity,writeManifest,readManifest,framesBatchComplete,recordWrites} from '../../lib/frames.mjs'
import {frameView} from '../../lib/frame-view.mjs'
import {frameMembers} from '../../lib/frame-members.mjs'
import {makeLocks} from '../../lib/locks.mjs'

const ttlMs=60000
const mode='permanent'
const bv='BV1j748D0001'
const temp=fs.realpathSync.native(os.tmpdir())
const box=fs.mkdtempSync(join(temp,'j748-D-scope-'))
const root=join(box,SPECIAL_ROOT_NAME)
const rel=p=>relative(root,p).replaceAll('\\','/')
const put=(name,body)=>{
  const path=join(root,name); fs.mkdirSync(dirname(path),{recursive:true}); fs.writeFileSync(path,body);return path
}
const snapshot=()=>Object.fromEntries(fs.readdirSync(root,{recursive:true}).map(n=>String(n)).sort()
  .filter(n=>fs.lstatSync(join(root,n)).isFile())
  .map(n=>[n.replaceAll('\\','/'),fs.readFileSync(join(root,n)).toString('hex')]))
const verifyRoot=()=>{assert.equal(fs.realpathSync.native(root),root); assert.equal(dirname(root),box);assert.equal(dirname(box),temp);assert.match(basename(box),/^j748-D-scope-/)}
const applyExact=(before,deleted,act)=>{
  verifyRoot()
  for(const name of deleted) assert(Object.hasOwn(before,name),name)
  const reply=act()
  const expected={...before}
  for(const name of deleted) delete expected[name]
  assert.deepEqual(snapshot(),expected)
  assert.equal(reply.removedFiles,deleted.length)
  assert.deepEqual(reply.direct.slice().sort(),deleted.slice().sort())
  assert.equal(reply.bytes,deleted.reduce((n,name)=>n+Buffer.from(before[name],'hex').length,0))
  return reply
}
const batch=(unit,p,tag,leaf,step,old=false)=>{
 const dir=join(unit,'frames',p,tag)
 const image=put(join(dir,leaf),'pixels:'+dir)
 const abs=dirname(image)
 writeManifest(abs,{ok:true,bv:unit.slice(0,12),p:Number(p.slice(1)),step,frames:1,files:[leaf]})
 if(!old) recordBoundArtifacts(abs,[{name:leaf,...fileIdentity(image)}])
 return {dir:rel(abs),image,files:[rel(image),rel(join(abs,'manifest.json')),...(old?[]:[rel(join(abs,'meta.json'))])]}
}
const tokens=(pv,...names)=>names.map(name=>{
 const token=pv.tokens.find(t=>t.split('|')[0]===name);assert(token,name);return token
})
const rmbv=(pv,names,extra={})=>removeBvUnits(root,{mode,ttlMs,tokens:tokens(pv,...names),...extra})

test('scope preview and exact receipts; same-P source dependency, cross-P isolation, stale file, real lock, old manifest, empty',()=>{
 fs.mkdirSync(root);put(CACHE_MARK,JSON.stringify({version:1,createdAt:new Date().toISOString()}))
 const a=batch(bv,'p1','2s',bv+'-01.jpg',2)
 const b=batch(bv,'p1','5s',bv+'-01.jpg',5,true)
 const c=batch(bv,'p2','2s',bv+'-01.jpg',2)
 const src=put(bv+'/frames/p1/source.mp4','source')
 const src2=put(bv+'/frames/p2/source.mp4','other source')
 const note=put(bv+'/notes/user.txt','manual')
 const extra=put(a.dir+'/manual.txt','pre')
 const empty=join(root,bv,'frames/p2/3s');fs.mkdirSync(empty)
 const sibling=put('BV1j748D0002/note.txt','other video')
 let before=snapshot(),pv=bvUnitPreview(root,{mode,ttlMs})
 assert.deepEqual(snapshot(),before)
 const previewEntry=pv.entries.find(e=>e.name===a.dir)
 assert.deepEqual(previewEntry.members.map(f=>f.name).sort(),a.files.slice().sort())
 const sourceToken=pv.sources.find(f=>f.name===rel(src)).token
 const frozenExtra=pv.foreign.find(f=>f.name===rel(extra)).token
 const dry=rmbv(pv,[a.dir],{sourceTokens:[sourceToken],dryRun:true})
 assert.equal(dry.files,a.files.length)
 assert.equal(dry.sourceReport[0].canDelete,false)
 if(process.env.J748_D_MAINT==='1'){
   assert(dry.skipped.some(row=>row.why.includes('依赖批次未选择')), 'maintenance negative: source reason still has old wording')
 }
 assert.deepEqual(snapshot(),before)
 fs.writeFileSync(extra,'changed after preview')
 const changed=put(a.dir+'/after.txt','post preview')
 before=snapshot()
 const locked=makeLocks({ttlMs}); const lock=locked.tryLockSync(join(root,a.dir),'.lock',{existingDir:true,processLifetime:true})
 assert(lock)
 const lockBefore=snapshot()
 const blocked=rmbv(pv,[a.dir])
 assert.equal(blocked.removedFiles,0);assert.deepEqual(snapshot(),lockBefore)
 locked.unlock(lock)
 assert.deepEqual(snapshot(),before)
 const first=applyExact(before,a.files,()=>rmbv(pv,[a.dir],{extraTokens:[frozenExtra],sourceTokens:[sourceToken]}))
 assert.equal(first.sourceReport[0].canDelete,false)
 assert(first.skipped.some(s=>s.kind==='changed'&&s.name===rel(extra)))
 assert.equal(fs.readFileSync(src,'utf8'),'source')
 // Real consumption of sibling manifest from the producer's read/view path.
 const siblingDir=join(root,b.dir), manifest=readManifest(siblingDir)
 assert(framesBatchComplete(manifest,[basename(b.image)]))
 assert.deepEqual(frameView(frameMembers('bv',{bv}),manifest,fs.readdirSync(siblingDir)).files,[basename(b.image)])
 assert.equal(fs.readFileSync(b.image,'utf8'),'pixels:'+b.dir)
 pv=bvUnitPreview(root,{mode,ttlMs});before=snapshot()
 applyExact(before,b.files,()=>rmbv(pv,[b.dir]))
 assert.equal(fs.readFileSync(src,'utf8'),'source')
 assert.equal(fs.readFileSync(src2,'utf8'),'other source')
 assert(fs.existsSync(c.image)); assert(fs.existsSync(note));assert(fs.existsSync(changed));assert(fs.existsSync(sibling))
 assert(!bvUnitPreview(root,{mode,ttlMs}).entries.some(e=>e.name===rel(empty)))
 // Source success case with only pure dependencies (and selected explicit source).
 const v='BV1j748D0003'
 const d=batch(v,'p1','2s',v+'-01.jpg',2)
 const source=put(v+'/frames/p1/source.mp4','pure source')
 pv=bvUnitPreview(root,{mode,ttlMs});before=snapshot()
 const token=pv.sources.find(f=>f.name===rel(source)).token
 const clear=applyExact(before,[...d.files,rel(source)],()=>rmbv(pv,[d.dir],{sourceTokens:[token]}))
 assert.equal(clear.sourceReport[0].removed,true)
 const repeat=removeBvUnits(root,{mode,ttlMs,tokens:[]});assert.equal(repeat.removedFiles,0)
 console.log('J748-D BV', JSON.stringify({first:first.removedFiles,source:clear.removedFiles,skipped:first.skipped.map(s=>s.kind)}))
})
test('generic URL and other local unit use same confirmation pipeline',()=>{
 verifyRoot()
 const tag='gen-dddd',u='_tasks/'+tag
 const speech=put(u+'/'+tag+'-small-noscript.txt','generated\n'+ASR_CACHE_END)
 const foreign=put(u+'/note.txt','private')
 const localTag='local-Dprobe-abcdefabcdef'
 const local=put(localTag+'/'+localTag+'-small-noscript.txt','local speech\n'+ASR_CACHE_END)
 const user=put(localTag+'/notes.txt','unrecognized')
 const gen=genUnitScope(root,tag,{mode,ttlMs})
 assert.equal(gen.ok,true)
 let before=snapshot()
 assert.deepEqual(gen.entry.members.map(f=>f.name),[rel(speech)])
 applyExact(before,[rel(speech)],()=>removeGenUnits(root,{mode,ttlMs,tokens:gen.tokens}))
 assert.equal(fs.readFileSync(foreign,'utf8'),'private')
 // Actual cache-root authority needed for other preview. Explicit dedicated temp root only.
 assert.equal(initCachePath(()=>root).dir,root)
 assert.equal(fs.realpathSync.native(root),root)
 const other=otherUnitPreview(root,{mode,ttlMs})
 assert(other.entries.some(e=>e.name===localTag&&e.members.some(f=>f.name===rel(local))))
 before=snapshot()
 applyExact(before,[rel(local)],()=>removeOtherUnits(root,{mode,ttlMs,tokens:tokens(other,localTag)}))
 assert.equal(fs.readFileSync(user,'utf8'),'unrecognized')
 console.log('J748-D gen+other 2')
})
test.after(()=>{verifyRoot();fs.rmSync(box,{recursive:true})})
