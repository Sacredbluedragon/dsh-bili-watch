import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {sha256OfBytes} from '../../lib/artifact-bytes.mjs'
import {fileIdentity,recordBoundArtifacts,ledgerFilesOf,ownsWrite} from '../../lib/frames.mjs'
import {hashesOf,saveFrames} from '../../lib/save-frames.mjs'

test('one byte identity on production, ledger and save; no transfer of authority',()=> {
  const root=mkdtempSync(join(tmpdir(),'bw-byte-proof-'))
  const name='frame.jpg', src=join(root,name), dest=join(root,'copy')
  try {
    const abc='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    writeFileSync(src,'abc')
    assert.equal(sha256OfBytes(Buffer.from('abc')),abc)
    const id=fileIdentity(src), result={dir:root,files:[name],fileHashes:hashesOf(root,[name])}
    assert.deepEqual(id,{bytes:3,sha256:abc}); assert.deepEqual(result.fileHashes,[abc])
    assert.equal(ledgerFilesOf(root).shaVerified.has(name),false)
    const saved=saveFrames({result,picks:[0],to:dest})
    assert.equal(saved.saved[0].verified,true);assert.equal(readFileSync(saved.saved[0].dst,'utf8'),'abc')
    assert.equal(ownsWrite(root,src),false)
    recordBoundArtifacts(root,[{name,...id}]);assert.equal(ledgerFilesOf(root).shaVerified.has(name),true)
    writeFileSync(src,'xyz')
    assert.equal(ledgerFilesOf(root).shaVerified.has(name),false)
    const changed=saveFrames({result,picks:[0],to:dest})
    assert.equal(changed.ok,false);assert.equal(changed.needsRepick[0].name,name)
    assert.equal(existsSync(join(dest,'frame-2.jpg')),false)
    const old=saveFrames({result:{dir:root,files:[name]},picks:[0],to:dest})
    assert.equal(old.saved[0].verified,false);assert.deepEqual(old.unverifiable,[name])
    assert.equal(readFileSync(old.saved[0].dst,'utf8'),'xyz')
  } finally {rmSync(root,{recursive:true,force:true})}
})
