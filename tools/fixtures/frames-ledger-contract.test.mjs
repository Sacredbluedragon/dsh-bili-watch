import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,mkdirSync,readdirSync,readFileSync,writeFileSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as f from '../../lib/frames.mjs'
import * as ledger from '../../lib/artifact-ledger.mjs'
import { frameMembers } from '../../lib/frame-members.mjs'
const bv='BV1234567890'
const temp=()=>mkdtempSync(join(tmpdir(),'frame-ledger-contract-'))
const names=[`${bv}-01.jpg`,`${bv}-02.jpg`,`${bv}-03.jpg`]

test('batch path, manifest, wait and count/name decisions share real routines',async()=>{
  const root=temp()
  try {
    const dir=f.tagDir(root,2,'10s')
    f.ensureDir(dir)
    assert.equal(dir,join(root,'frames','p2','10s'))
    assert.deepEqual(f.batchDirs(root,2),[dir])
    assert.equal(f.sourceMp4(root,2),join(root,'frames','p2','source.mp4'))
    assert.equal(f.framesDir(root,'local-a'),join(root,'frames','local-a'))
    assert.equal(f.readManifest(dir),null)
    const accept=frameMembers('bv',{bv}).accept
    const replaced=[names[0],names[1],`${bv}-04.jpg`]
    const complete={ok:true,frames:3,files:names}
    assert.equal(f.framesBatchComplete(complete,replaced,null,accept),false)
    assert.equal(f.framesBatchComplete(complete,[...names,'foreign.jpg'],null,accept),true)
    assert.equal(f.framesBatchComplete({ok:true,frames:3},replaced,null,accept),false)
    assert.equal(f.framesBatchComplete({ok:true,frames:3},names,null,accept),true)
    assert.deepEqual(f.frameFilesToKeep(bv,[...names,'f_0m00s.jpg','foreign.jpg']),[...names,'f_0m00s.jpg'])
    let elapsed=0
    const arrived=await f.waitManifest(dir,m=>f.framesBatchComplete(m,names), {tries:3,pollMs:7,sleep:async ms=>{elapsed+=ms;if(elapsed===14)f.writeManifest(dir,complete,0)}})
    assert.deepEqual(arrived,{...complete,at:0})
    assert.equal(elapsed,14)
    assert.equal(await f.waitManifest(dir,()=>false,{tries:2,pollMs:1,sleep:async()=>{}}),null)
  } finally {rmSync(root,{recursive:true,force:true})}
})

test('names are not authorization; bytes and directory binding govern writes separately',()=>{
  const dir=temp()
  try {
    const old=names[0], bound=names[1], oldP=join(dir,old), boundP=join(dir,bound)
    writeFileSync(oldP,'old');writeFileSync(boundP,'abc')
    f.appendLedger(dir,[{name:old,bytes:3}])
    f.recordBoundArtifacts(dir,[{name:bound,...f.fileIdentity(boundP)}])
    assert.equal(f.fileIdentity,ledger.fileIdentity)
    let known=f.ledgerFilesOf(dir)
    assert.deepEqual([...known],[old,bound]);assert.deepEqual([...known.shaVerified],[bound])
    assert.deepEqual(f.unprovenOverwrites({files:names},[old,bound],[old,bound],known),[old])
    assert.deepEqual(f.unprovenOverwrites({files:names},[old,bound],[old,bound],new Set([old,bound])),[old,bound])
    assert.equal(f.recordWrites(dir,[{path:oldP,...f.fileIdentity(oldP)}]),true)
    assert.equal(f.ownsWrite(dir,oldP),true)
    assert.equal(f.ledgerFilesOf(dir).shaVerified.has(old),false)
    writeFileSync(boundP,'xyz');writeFileSync(oldP,'new')
    known=f.ledgerFilesOf(dir)
    assert.equal(known.has(old),true);assert.equal(known.has(bound),false)
    assert.equal(known.shaVerified.size,0);assert.equal(f.ownsWrite(dir,oldP),false)
    assert.deepEqual(f.unprovenOverwrites(null,[bound],[bound],known),[bound])
    assert.equal(readdirSync(dir).includes('meta.json.tmp'),false)
    const outside=join(dir,'borrowed');mkdirSync(outside)
    const mp=join(outside,'meta.json');writeFileSync(mp,'{"owner":"user"}')
    assert.deepEqual(f.recordBoundArtifacts(outside,[]),[])
    assert.equal(f.recordWrites(outside,[]),false)
    assert.equal(readFileSync(mp,'utf8'),'{"owner":"user"}')
  } finally {rmSync(dir,{recursive:true,force:true})}
})

test('guarded publisher and historical merge stay semantically distinct',()=>{
  const m=f.mergeLedger({ledgerVersion:1,files:[{name:'foreign.jpg',bytes:1}],extra:'keep'},[{name:'new.jpg',bytes:2}])
  assert.deepEqual(m.files,[{name:'new.jpg',bytes:2}]);assert.equal(m.extra,'keep');assert.equal(m.legacyFiles.files[0].name,'foreign.jpg')
  const dir=temp()
  try {
    let written=null
    const proof={name:'new.jpg',bytes:2,sha256:'receipt'}
    const files=f.recordBoundArtifacts(dir,[proof],{readMeta(){throw Object.assign(Error('missing'),{code:'ENOENT'})},publishMeta(x){written=x}})
    assert.deepEqual(files,[{name:'new.jpg',bytes:2}]);assert.equal(JSON.parse(written).boundFiles[0].sha256,'receipt')
    assert.equal(readdirSync(dir).length,0)
    assert.throws(()=>f.recordBoundArtifacts(dir,[proof],{readMeta(){throw Object.assign(Error('io'),{code:'EIO'})},publishMeta(){assert.fail()}}),{code:'EIO'})
  } finally {rmSync(dir,{recursive:true,force:true})}
})