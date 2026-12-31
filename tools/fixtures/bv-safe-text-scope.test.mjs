// Standalone: node --test tools/fixtures/bv-safe-text-scope.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { bvUnitScope, removeBvUnits } from '../../lib/cache-own.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

test('BV subtitle collision: claim only unchanged, locally bound safe copies', t => {
  const here = dirname(fileURLToPath(import.meta.url)), repo = resolve(here,'../..')
  const tmp = fs.realpathSync.native(tmpdir()), dir = fs.mkdtempSync(join(tmp,'bv-safe-text-'))
  t.after(() => {
    assert.equal(fs.realpathSync.native(dir),dir); assert.equal(dirname(dir),tmp)
    assert(basename(dir).startsWith('bv-safe-text-')); fs.rmSync(dir,{recursive:true})
  })
  const bv = 'BVC54900001X', root = join(dir,SPECIAL_ROOT_NAME), unit = join(root,bv)
  const safe = join(unit,'safe-output'), second = join(safe,'2'), leaves = ['text.txt','text.wrapped.txt','text.json']
  const env = { SystemRoot:process.env.SystemRoot || '', PATH:join(dir,'empty-bin'), K6_EVENTS:join(dir,'events') }
  for (const key of ['HOME','USERPROFILE','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA','DSH_HOME','BILI_WATCH_DEPS','BILI_WATCH_PROJ','HF_HOME','XDG_CACHE_HOME']) {
    env[key] = join(dir,key); fs.mkdirSync(env[key])
  }
  env.BILI_WATCH_CACHE = root
  const cli = (...args) => {
    const r = spawnSync(process.execPath,['--import',pathToFileURL(join(here,'c1981-offline.mjs')).href,
      join(repo,'tools/look.mjs'),...args],{cwd:dir,env,encoding:'utf8',windowsHide:true,timeout:10000})
    assert.equal(r.status,0,r.error?.message || r.stderr); return r.stdout
  }
  const protectedFiles = new Map()
  const protect = (file,body) => { fs.writeFileSync(file,body); protectedFiles.set(file,body) }
  for (const target of [unit,safe,second]) {
    cli('text',bv)
    if (target === safe) assert.deepEqual(bvUnitScope(root,bv).entry.members.map(row => row.name).sort(),
      leaves.map(leaf => bv+'/safe-output/'+leaf).sort())
    for (const leaf of leaves) {
      const path = join(target,leaf)
      assert.equal(fs.realpathSync.native(path),path); assert.equal(fs.lstatSync(path).nlink,1)
      if (target !== second) protect(path,'hand edit '+target+'/'+leaf)
    }
  }
  protect(join(root,'note.md'),'root'); protect(join(unit,'note.md'),'BV'); protect(join(second,'note.md'),'nested')
  const meta = join(second,'meta.json'), bytes = fs.readFileSync(meta)
  const snapshot = () => bvUnitScope(root,bv)
  const members = () => snapshot().entry.members.map(row => row.name).sort()
  const wanted = leaves.map(leaf => bv+'/safe-output/2/'+leaf).sort()
  assert.deepEqual(members(),wanted)
  const frozen = snapshot()
  const checkChange = (change,expected) => {
    const m = JSON.parse(bytes); change(m); fs.writeFileSync(meta,JSON.stringify(m))
    assert.deepEqual(members(),expected)
  }
  checkChange(m => { m.ledgerVersion = 1 },[])
  const stale = removeBvUnits(root,{tokens:frozen.tokens,dryRun:true,mode:'permanent'})
  assert.equal(stale.files,0); assert.deepEqual(stale.skipped.map(r=>r.name).sort(),wanted)
  checkChange(m => { m.files = m.files.filter(row => row.name !== 'text.txt') },wanted.filter(n=>!n.endsWith('/text.txt')))
  checkChange(m => { m.boundFiles = [] },[])
  checkChange(m => m.boundFiles.forEach(row => { row.dir = unit }),[])
  checkChange(m => m.boundFiles.forEach(row => { row.bytes++ }),[])
  checkChange(m => m.boundFiles.forEach(row => { row.sha256 = '0'.repeat(64) }),[])
  fs.writeFileSync(meta,bytes)
  const backup = new Map(leaves.map(leaf => [leaf,fs.readFileSync(join(second,leaf))]))
  const edited = Buffer.from(backup.get('text.txt')); edited[0] ^= 1
  fs.writeFileSync(join(second,'text.txt'),edited); assert.deepEqual(members(),wanted.filter(n=>!n.endsWith('/text.txt')))
  fs.writeFileSync(join(second,'text.txt'),backup.get('text.txt'))
  assert.deepEqual(members(),wanted); assert.equal(fs.realpathSync.native(root),root)
  cli('clean','--scope',bv,'--permanent')
  for (const leaf of leaves) assert(!fs.existsSync(join(second,leaf)))
  for (const [file,body] of protectedFiles) assert.equal(fs.readFileSync(file,'utf8'),body)
  cli('text',bv)
  for (const [leaf,before] of backup) assert.deepEqual(fs.readFileSync(join(second,leaf)),before)
  for (const [file,body] of protectedFiles) assert.equal(fs.readFileSync(file,'utf8'),body)
})
