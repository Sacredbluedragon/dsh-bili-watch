import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join,resolve,dirname} from 'node:path'
import {writeTextArtifact} from '../../lib/text-artifact.mjs'
import {recordWrites,ledgerFilesOf} from '../../lib/artifact-ledger.mjs'
import {heldTextId,validHeldPacket} from '../../lib/held-text.mjs'
import {captureHeldRoot,deliverHeld} from '../../lib/held-storage.mjs'
import {explicitBVTextExport,writtenNotice} from '../../lib/written-path.mjs'
import {SPECIAL_ROOT_NAME} from '../../lib/special-root.mjs'
import {CACHE_MARK} from '../../lib/consts.mjs'
const work=fs.mkdtempSync(join(tmpdir(),'delivery-proof-'))
const bv='BV1mK411c7Zs'
const root=join(work,SPECIAL_ROOT_NAME)
fs.mkdirSync(root)
fs.writeFileSync(join(root,CACHE_MARK),JSON.stringify({version:1,createdAt:new Date().toISOString()}))
const unit=join(root,bv);fs.mkdirSync(unit)
const sha=s=>createHash('sha256').update(s).digest('hex')
test('default products independently protect old user bytes and switch P',()=>{
 const text=join(unit,'text-p2.txt'),json=join(unit,'text-p2.json')
 fs.writeFileSync(text,'用户修过的第二集')
 fs.writeFileSync(json,'用户维护的 JSON')
 const a=writeTextArtifact({target:text,body:'第二集真正内容',defaultDerived:true,credDir:unit})
 const b=writeTextArtifact({target:json,body:'{"source":"subtitle"}',defaultDerived:true,credDir:unit})
 assert.equal(a.diverted,true);assert.equal(b.diverted,true)
 assert.equal(fs.readFileSync(text,'utf8'),'用户修过的第二集');assert.equal(fs.readFileSync(json,'utf8'),'用户维护的 JSON')
 assert.equal(fs.readFileSync(a.path,'utf8'),'第二集真正内容');assert.equal(sha(fs.readFileSync(a.path)),a.identity.sha256)
 assert.equal(fs.readFileSync(b.path,'utf8'),'{"source":"subtitle"}')
 recordWrites(unit,[{path:a.path,...a.identity}])
 const newer=writeTextArtifact({target:text,body:'第二集真正续稿',defaultDerived:true,credDir:unit})
 assert.equal(newer.path,a.path);assert.equal(fs.readFileSync(a.path,'utf8'),'第二集真正续稿')
})
test('explicit destination partial write fails without changing prior target or proof',()=>{
 const path=join(work,'用户 显式.txt');fs.writeFileSync(path,'原件')
 const old=fs.writeSync
 let calls=0
 fs.writeSync=(fd,bytes,offset,length)=>{if(calls++===0)return old(fd,bytes,offset,Math.min(length,3));const e=Error('fixture disk full after first write');e.code='ENOSPC';throw e}
 syncBuiltinESMExports()
 try{assert.throws(()=>writeTextArtifact({target:path,body:'很长的本次正文',defaultDerived:false}),/disk full/)}finally{fs.writeSync=old;syncBuiltinESMExports()}
 assert.equal(fs.readFileSync(path,'utf8'),'原件')
 assert.ok(!fs.readdirSync(dirname(path)).some(x=>x.endsWith('.tmp')))
 const a=writeTextArtifact({target:path,body:'完成',defaultDerived:false})
 assert.equal(a.path,path);assert.equal(sha(fs.readFileSync(path)),a.identity.sha256)
})
test('actual host R1 delivery stores same invocation, diagnostics and ledger; equal-size wrong P/body rejected',()=>{
 const body='[source: fixture]\n'+String.fromCharCode(96).repeat(3)+'\n'+('第二集🐉\n'.repeat(120))+'第二集末句\n'+String.fromCharCode(96).repeat(3)+'\n'
 const pkt={source:'subtitle',bv,part:2,form:'text-wrapped',body};pkt.id=heldTextId(pkt,body)
 const anchor=captureHeldRoot(root)
 const result=deliverHeld(anchor,pkt,bv,['⚠ '+('诊断'.repeat(700))],1200,60)
 assert.equal(result.ok,true)
 const path=result.text.match(/^文件：(.*)$/m)[1]
 const token=result.text.match(/^回执：(.*)$/m)[1], idx=token.lastIndexOf(':')
 assert.equal(sha(token.slice(0,idx)+'\n'+fs.readFileSync(path,'utf8')),token.slice(idx+1))
 assert.ok(fs.readFileSync(path,'utf8').includes('第二集末句'))
 assert.ok(ledgerFilesOf(unit).shaVerified.has(path.split(/[\\/]/).at(-1)))
 assert.ok(fs.existsSync(path+'.diagnostics.txt'))
 assert.equal(validHeldPacket({...pkt,part:1}),false)
 assert.equal(validHeldPacket({...pkt,body:body.replaceAll('第二','第一')}),false)
 assert.equal(deliverHeld(anchor,pkt,'BV1mK411c7Zx',[],1200,60).ok,false)
 const altered=body.replaceAll('第二','第一')
 fs.writeFileSync(path,altered)
 assert.equal(Buffer.byteLength(altered),Buffer.byteLength(body))
 assert.notEqual(sha(token.slice(0,idx)+'\n'+fs.readFileSync(path,'utf8')),token.slice(idx+1))
 const retry=deliverHeld(anchor,pkt,bv,[],1200,60)
 assert.equal(retry.ok,true);assert.notEqual(retry.text.match(/^文件：(.*)$/m)[1],path)
})
test('existing V1 only matches one actual explicit destination and exit 0',()=>{
 for(const cmd of ['sub','text','ocr']){
  const p=join(work,'中文 路径.txt'),args=[cmd,bv,'--out',p]
  const good=explicitBVTextExport(args,resolve);good.receive(writtenNotice(cmd,p));assert.equal(good.finish(0),p)
  const bad=explicitBVTextExport(args,resolve);bad.receive(writtenNotice(cmd,p+'.wrong'));assert.equal(bad.finish(0),null)
  const dup=explicitBVTextExport(args,resolve);dup.receive(writtenNotice(cmd,p));dup.receive(writtenNotice(cmd,p));assert.equal(dup.finish(0),null)
  const failed=explicitBVTextExport(args,resolve);failed.receive(writtenNotice(cmd,p));assert.equal(failed.finish(1),null)
 }
 assert.equal(explicitBVTextExport(['asr',bv,'--out','x'],resolve),null)
})