// A real bin + look output preflight journey; no compiler or remote service.
// Usage: node save-selection-journey.mjs <consumer root with package.json> <fresh isolated proof dir>
// Don't point consumer root or proof at a real installation.
import assert from 'node:assert/strict'
import { mkdirSync, existsSync, readFileSync, writeFileSync, symlinkSync, readdirSync } from 'node:fs'
import { join, resolve, dirname, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
const [consumerArg, proofArg] = process.argv.slice(2)
assert(consumerArg && proofArg, 'supply an isolated consumer and fresh proof dir')
const root = resolve(consumerArg), base = resolve(proofArg)
assert(!existsSync(base), 'proof dir must be fresh')
mkdirSync(base, {recursive:false})
const home=join(base,'home'), deps=join(base,'deps'), tmp=join(base,'tmp'), configured=join(base,'configured'), frames=join(base,'frames')
for(const d of [home,deps,tmp,frames]) mkdirSync(d)
const config=join(deps,'deps-config.json')
writeFileSync(config,JSON.stringify({cache:configured}))
const {SPECIAL_ROOT_NAME} = await import(pathToFileURL(join(root,'lib/special-root.mjs')))
const cache=join(configured,SPECIAL_ROOT_NAME)
const otherRoot=join(base,'other',SPECIAL_ROOT_NAME)
const a=join(frames,'a.jpg'), b=join(frames,'b.jpg'), unseen=join(frames,'unseen.jpg')
writeFileSync(a,'a-content');writeFileSync(b,'b-before');writeFileSync(unseen,'unseen')
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex')
const receipt=join(base,'new.json'), oldReceipt=join(base,'old.json')
const result={dir:frames,files:['a.jpg','b.jpg'],fileHashes:[hash(a),hash(b)]}
writeFileSync(receipt,JSON.stringify(result))
writeFileSync(oldReceipt,JSON.stringify({dir:frames,files:result.files}))
writeFileSync(b,'b-after!')
const guard=join(base,'offline.cjs'), attempts=join(base,'network-attempts.log')
writeFileSync(attempts,'')
writeFileSync(guard,`const fs=require('node:fs');const net=require('node:net');const cp=require('node:child_process');const fail=()=>{fs.appendFileSync(process.env.H_GUARD_LOG,'blocked\\n');throw Error('H offline guard')};globalThis.fetch=fail;net.Socket.prototype.connect=fail;cp.spawn=fail;cp.spawnSync=fail;cp.execFile=fail;cp.execFileSync=fail;require('node:module').syncBuiltinESMExports();`)
const env={PATH:process.env.PATH||'',SystemRoot:process.env.SystemRoot||'',WINDIR:process.env.WINDIR||'',ComSpec:process.env.ComSpec||'',PATHEXT:process.env.PATHEXT||'',DSH_HOME:home,HOME:home,USERPROFILE:home,TEMP:tmp,TMP:tmp,TMPDIR:tmp,APPDATA:home,LOCALAPPDATA:home,BILI_WATCH_DEPS:deps,H_GUARD_LOG:attempts,NODE_OPTIONS:'--require "'+guard.replaceAll('\\','/')+'"'}
const packageJson=JSON.parse(readFileSync(join(root,'package.json'),'utf8'))
const saveEntry=join(root,packageJson.bin['bili-save-frames']), lookEntry=join(root,packageJson.bin['bili-watch'])
const rows=[]
const norm=s=>String(s||'').replaceAll(base,'<fixture>').replaceAll(root,'<consumer>')
function run(name,entry,args,extra={}) {
  const t=Date.now(), r=spawnSync(process.execPath,[entry,...args],{cwd:base,env:{...env,...extra},encoding:'utf8',timeout:12000})
  const row={name,rc:r.status,stdout:norm(r.stdout),stderr:norm(r.stderr),ms:Date.now()-t,error:r.error?String(r.error):null}
  rows.push(row);writeFileSync(join(base,'rows.json'),JSON.stringify(rows,null,2))
  assert.equal(r.error,undefined,name);return r
}
const save=(name,rec,pick,dest,extra=[],extraEnv={})=>run(name,saveEntry,['--result',rec,'--pick',pick,'--to',dest,...extra],extraEnv)
const refuse=/导出目的地位于已启用的缓存根内/
const mixed=join(base,'mixed')
let r=save('mixed',receipt,'0,1',mixed)
assert.equal(r.status,1);assert.match(r.stdout,/已保存 1 张/);assert.match(r.stderr,/需要重新选择 1 项/);assert.equal(hash(join(mixed,'a.jpg')),hash(a));assert(!existsSync(join(mixed,'b.jpg')))
assert(existsSync(cache),'uses configured live root')
r=save('legacy-and-collision',oldReceipt,'a.jpg',mixed)
assert.equal(r.status,0);assert.match(r.stdout,/旧结果无哈希/);assert.match(r.stderr,/无法确认内容/);assert.equal(hash(join(mixed,'a-2.jpg')),hash(a));assert.equal(hash(join(mixed,'a.jpg')),hash(a))
const rejected=join(base,'unseen-target')
r=save('unlisted',receipt,'unseen.jpg',rejected)
assert.equal(r.status,1);assert(!existsSync(rejected))
const stale=join(base,'all-stale')
r=save('all-stale',receipt,'1',stale)
assert.equal(r.status,1);assert(!existsSync(stale))
const explicit=join(base,'explicit')
r=save('removed-cache-option',receipt,'0',explicit,['--cache',otherRoot])
assert.equal(r.status,1);assert.match(r.stderr,/--cache 已移除/);assert(!existsSync(explicit))
const link=join(base,'alias')
symlinkSync(cache,link,process.platform==='win32'?'junction':'dir')
const aliasDest=join(link,'yet-unmade','deep')
r=save('junction-no-write',receipt,'0',aliasDest)
assert.equal(r.status,1);assert.match(r.stderr,refuse);assert(!existsSync(join(cache,'yet-unmade')))
r=run('look-shared-guard',lookEntry,['frames','BV1mock00001','--out',aliasDest,'--fresh'])
assert.equal(r.status,1);assert.match(r.stderr,refuse);assert(!existsSync(join(cache,'yet-unmade')))
const overrideDest=join(otherRoot,'new')
r=save('env-overrides-config',receipt,'0',overrideDest,[],{BILI_WATCH_CACHE:otherRoot})
assert.equal(r.status,1);assert.match(r.stderr,refuse);assert(!existsSync(overrideDest))
r=save('cache-parent-is-allowed',receipt,'0',configured)
assert.equal(r.status,0);assert.equal(hash(join(configured,'a.jpg')),hash(a))
assert.equal(readFileSync(attempts,'utf8'),'','no network or child commands attempted')
assert.equal(hash(a),result.fileHashes[0]);assert.notEqual(hash(b),result.fileHashes[1]);assert.equal(readFileSync(unseen,'utf8'),'unseen')
writeFileSync(join(base,'success.json'),JSON.stringify({cases:rows.length,sourceIntact:true,noNetwork:true,configFallback:true,aliasZeroWrite:true},null,2))
console.log('PASS '+rows.length+' actual bin + look cases')
