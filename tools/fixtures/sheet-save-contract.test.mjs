import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, linkSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bvSheet } from '../../lib/bv-sheet.mjs'
import { sheetFixture } from './bv-sheet-fixture.mjs'
import { sheetPlan } from '../../lib/sheet-plan.mjs'
import { manifestPathOf, manifestConflictOf, sheetOutAliasConflictOf, writeSheetManifest } from '../../lib/sheet-manifest.mjs'
import { hashesOf, saveFrames } from '../../lib/save-frames.mjs'

test('one estimate is displayed by the dry-run and the real sheet business entry', async () => {
  for(const [grid,token] of [['3x3',1000],['4x4',1800],['1x1',100]]) {
    const planned=sheetPlan({grid,dur:60})
    assert.equal(planned.token,token)
    const logs=[]
    const result=await bvSheet('BV19dJQ6sE9F',{grid,p:2},sheetFixture(logs))
    assert.equal(result.kind,'made')
    assert.equal(planned.lines.at(-1),'[dry-run] '+logs[0])
    assert.match(logs[0],new RegExp('约 '+token+'（'))
  }
})

test('the slot index keeps zero distinct from unknown and checks ownership before write', () => {
  const root=mkdtempSync(join(tmpdir(),'sheet-index-contract-'))
  try {
    const img=join(root,'one image.JPG'), second=join(root,'one image.png')
    writeFileSync(img,'synthetic image')
    writeFileSync(second,'another synthetic image')
    const cells=[{cell:1,file:'first.jpg',sec:0,mmss:'0'},{cell:2,file:'second.jpg',sec:null,mmss:'?'}]
    const mp=writeSheetManifest(img,{cells})
    assert.equal(mp,manifestPathOf(second))
    assert.deepEqual(JSON.parse(readFileSync(mp,'utf8')).cells,cells)
    const previous=readFileSync(mp,'utf8')
    assert.ok(manifestConflictOf(second,mp))
    assert.throws(()=>writeSheetManifest(second,{cells:[]}))
    assert.equal(readFileSync(mp,'utf8'),previous)
    assert.equal(readFileSync(img,'utf8'),'synthetic image')
    assert.equal(readFileSync(second,'utf8'),'another synthetic image')
    // Existing positive ownership does not override physical alias safety.
    const alias=join(root,'alias.json'); linkSync(mp,alias)
    assert.ok(sheetOutAliasConflictOf(img,mp))
    assert.throws(()=>writeSheetManifest(img,{cells:[]}))
    assert.equal(readFileSync(alias,'utf8'),previous)
  }finally{rmSync(root,{recursive:true,force:true})}
})

test('selection identifies actual receipt bytes, never another slot or a later same-name file', () => {
  const root=mkdtempSync(join(tmpdir(),'frame-save-contract-'))
  try {
    const files=['first.jpg','sixth.jpg']
    for(const f of files)writeFileSync(join(root,f),f)
    const receipt={dir:root,files,fileHashes:hashesOf(root,files)}
    const dest=join(root,'saved')
    const normal=saveFrames({result:receipt,picks:[1],to:dest})
    assert.equal(normal.saved[0].verified,true)
    assert.equal(readFileSync(normal.saved[0].dst,'utf8'),'sixth.jpg')
    assert.equal(existsSync(join(dest,'first.jpg')),false)
    writeFileSync(join(root,'sixth.jpg'),'replacement bytes')
    const stale=saveFrames({result:receipt,picks:[1],to:dest})
    assert.equal(stale.ok,false)
    assert.equal(stale.needsRepick[0].name,'sixth.jpg')
    assert.equal(existsSync(join(dest,'sixth-2.jpg')),false)
    const legacy=saveFrames({result:{dir:root,files},picks:[1],to:dest})
    assert.equal(legacy.saved[0].verified,false)
    assert.deepEqual(legacy.unverifiable,['sixth.jpg'])
    assert.equal(readFileSync(legacy.saved[0].dst,'utf8'),'replacement bytes')
  }finally{rmSync(root,{recursive:true,force:true})}
})
