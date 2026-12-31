import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {captureHeldRoot,prepareHeldStorage} from '../../lib/held-storage.mjs'
import {recordBoundArtifacts,ledgerFilesOf} from '../../lib/frames.mjs'
import {SPECIAL_ROOT_NAME} from '../../lib/special-root.mjs'
import {CACHE_MARK} from '../../lib/consts.mjs'
const BV='BV1mK411c7Zs'
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'held-storage-proof-'))
const mark=r=>{fs.mkdirSync(r,{recursive:true});fs.writeFileSync(path.join(r,CACHE_MARK),JSON.stringify({version:1,createdAt:new Date().toISOString()}))}
const make=name=>{const r=path.join(tmp,name,SPECIAL_ROOT_NAME);mark(r);const anchor=captureHeldRoot(r);assert.ok(anchor);return {r,anchor}}
const junc=(a,b)=>fs.symlinkSync(a,b,'junction')
const outside=path.join(tmp,'outside');fs.mkdirSync(outside);const sentinel=path.join(outside,'sentinel.txt');fs.writeFileSync(sentinel,'untouched');
const snapshot=()=>fs.readdirSync(outside).map(name=>[name,fs.readFileSync(path.join(outside,name)).toString('hex')])
const unchanged=()=>assert.deepEqual(snapshot(),[['sentinel.txt',Buffer.from('untouched').toString('hex')]])
test('existing real title directory and explicit root alias accepted',()=>{
 const {r}=make('normal');fs.mkdirSync(path.join(r,BV+'_标题'));const alias=path.join(tmp,'root-alias');junc(r,alias)
 const a=captureHeldRoot(alias);assert.ok(a);const g=prepareHeldStorage(a,null,BV);assert.equal(g.dir,path.join(r,BV+'_标题'))
 const name='subtitle.'+BV+'.p2.text-wrapped.abcdef.tool.txt',file=path.join(g.dir,name)
 const b=Buffer.from('body');const fd=fs.openSync(file,'wx');try{g.checkedFile(file,fd);fs.writeFileSync(fd,b)}finally{fs.closeSync(fd)}
 const entries=[{name,bytes:b.length,sha256:createHash('sha256').update(b).digest('hex'),held:true}]
 recordBoundArtifacts(g.dir,entries,g);g.confirm(entries);assert.ok(ledgerFilesOf(g.dir).shaVerified.has(name));unchanged()
})
test('BV, local, generic task parent, linked old title outside rejected; no external products',()=>{
 for(const [label,unit,loc] of [['bv',null,BV],['local','local-abcd','local-abcd'],['gen','gen-0123456789','_tasks']]){
   const {r,anchor}=make(label);junc(outside,path.join(r,loc))
   assert.throws(()=>prepareHeldStorage(anchor,unit,BV));unchanged()
 }
 const {r,anchor}=make('old-title-link');junc(outside,path.join(r,BV+'_escape'))
 const g=prepareHeldStorage(anchor,null,BV);assert.equal(g.dir,path.join(r,BV));unchanged()
})
test('interior alias to another directory is not followed; real generic and local directories are created',()=>{
 const {r,anchor}=make('internal');fs.mkdirSync(path.join(r,'other'));junc(path.join(r,'other'),path.join(r,BV))
 assert.throws(()=>prepareHeldStorage(anchor,null,BV))
 for(const unit of ['gen-0123456789','local-abcd'])assert.ok(fs.lstatSync(prepareHeldStorage(anchor,unit,BV).dir).isDirectory())
 unchanged()
})
test('linked and hard-linked existing ledger rejected before product writes',()=>{
 for(const [name,link] of [['ledger-junction',(a,b)=>junc(a,b)],['ledger-hardlink',(a,b)=>fs.linkSync(path.join(a,'sentinel.txt'),b)]]){
   const {r,anchor}=make(name);const dir=path.join(r,BV);fs.mkdirSync(dir);link(outside,path.join(dir,'meta.json'))
   assert.throws(()=>prepareHeldStorage(anchor,null,BV));assert.deepEqual(fs.readdirSync(dir),['meta.json']);unchanged()
 }
})
test('root and unit identity changes after snapshot fail; no re-adoption',()=>{
 const {r,anchor}=make('root-swap');fs.renameSync(r,r+'-old');mark(r);assert.throws(()=>prepareHeldStorage(anchor,null,BV))
 const v=make('unit-swap'),g=prepareHeldStorage(v.anchor,null,BV);fs.renameSync(g.dir,g.dir+'-old');junc(outside,g.dir);assert.throws(()=>g.verify());unchanged()
})
test('old fixed tmp link is not used; guarded publish uses exclusive private tmp and verified new ledger',()=>{
 const {r,anchor}=make('tmp-link'),g=prepareHeldStorage(anchor,null,BV)
 junc(outside,path.join(g.dir,'meta.json.tmp'))
 assert.throws(()=>g.readMeta(),{code:'ENOENT'})
 g.publishMeta(JSON.stringify({ledgerVersion:2,files:[],boundFiles:[]}))
 assert.equal(fs.lstatSync(path.join(g.dir,'meta.json.tmp')).isSymbolicLink(),true)
 assert.equal(fs.readFileSync(path.join(g.dir,'meta.json'),'utf8'),JSON.stringify({ledgerVersion:2,files:[],boundFiles:[]}))
 assert.equal(fs.readdirSync(g.dir).filter(n=>n.includes('.held-')).length,0);unchanged()
})
console.log('guard fixtures retained in synthetic temp root:',tmp)