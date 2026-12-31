import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'
const root = process.env.C_TEST_TREE || fileURLToPath(new URL('../../',import.meta.url))
const cachePathURL = pathToFileURL(path.join(root,'lib/cache-path.mjs')).href
const markURL = pathToFileURL(path.join(root,'lib/cache-mark.mjs')).href
const specialURL = pathToFileURL(path.join(root,'lib/special-root.mjs')).href
const pluginURL = pathToFileURL(path.join(root,'lib/plugin-paths.mjs')).href
const {SPECIAL_ROOT_NAME: special} = await import(specialURL)
const caseRoot = fs.mkdtempSync(path.join(os.tmpdir(),'j748-cache-path-'))
function fixture(label) {
  const home = path.join(caseRoot,label,'home')
  const dsh = path.join(caseRoot,label,'dsh')
  const deps = path.join(caseRoot,label,'deps')
  const cache = path.join(caseRoot,label,'cache 中文')
  const proj = path.join(caseRoot,label,'proj')
  const tmp = path.join(caseRoot,label,'tmp')
  fs.mkdirSync(tmp,{recursive:true})
  return {parent:path.dirname(home),home,dsh,deps,cache,proj,tmp,defaultDir:path.join(dsh,'bili-watch',special)}
}
function env(f,extra={}) {
  return {...process.env,HOME:f.home,USERPROFILE:f.home,DSH_HOME:f.dsh,BILI_WATCH_DEPS:f.deps,BILI_WATCH_CACHE:f.cache,BILI_WATCH_PROJ:f.proj,TMPDIR:f.tmp,...extra}
}
function node(f,code,extra={}) {
  const r=spawnSync(process.execPath,['--input-type=module','-e', `
    import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path';
    const c=await import(${JSON.stringify(cachePathURL)}), m=await import(${JSON.stringify(markURL)}), p=await import(${JSON.stringify(pluginURL)}), s=await import(${JSON.stringify(specialURL)});
    const f=${JSON.stringify(f)}; const special=s.SPECIAL_ROOT_NAME;
    ${code}
  `],{cwd:f.parent,env:env(f,extra),encoding:'utf8',timeout:20000})
  assert.equal(r.status,0,r.stdout+'\n'+r.stderr)
  return r.stdout.trim()
}
function photo(root) {
  const a=[]
  const walk=(d)=>{for(const ent of fs.readdirSync(d,{withFileTypes:true}).sort((x,y)=>x.name.localeCompare(y.name))){
    const p=path.join(d,ent.name), st=fs.lstatSync(p)
    a.push([path.relative(root,p),ent.isDirectory()?'dir':ent.isSymbolicLink()?'link':'file',st.mtimeMs,ent.isFile()?fs.readFileSync(p).toString('hex'):ent.isSymbolicLink()?fs.readlinkSync(p):''])
    if(ent.isDirectory())walk(p)
  }};walk(root);return a
}
function put(p,body) {fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,body)}
const BV='BV1234567890'
const mark=JSON.stringify({version:1,createdAt:'2026-12-29T00:00:00.000Z'})
test('pure preview, configured path, root name idempotence, old path and BV read-only discovery',()=>{
  const f=fixture('preview')
  const existing=path.join(f.cache,special,BV+'_标题')
  put(path.join(existing,'capture.txt'),'existing')
  const before=photo(f.parent)
  node(f,`
   assert.equal(c.previewCacheDir(),f.defaultDir);assert.equal(c.resolveCacheDir(123),f.defaultDir);
   assert.equal(c.previewCacheDir(f.cache),path.join(f.cache,special));
   assert.equal(c.previewCacheDir(path.join(f.cache,special)),path.join(f.cache,special));
   assert.throws(c.cacheDir,/尚未初始化/);
   assert.equal(c.bvDirOf(path.join(f.cache,special),'${BV}'),${JSON.stringify(existing)});
   assert.equal(fs.readFileSync(path.join(c.bvDirOf(path.join(f.cache,special),'${BV}'),'capture.txt'),'utf8'),'existing')
   assert.equal(c.bvDirOf(path.join(f.cache,'not-created'),'${BV}'),path.join(f.cache,'not-created','${BV}'))
  `)
  assert.deepEqual(photo(f.parent),before)
})
test('first use pins selection, old data retained, fresh process sees changed setting',()=>{
  const f=fixture('first')
  const newWant=path.join(f.parent,'changed')
  const selected=path.join(f.cache,special)
  const oldLegacy=path.join(f.cache,'legacy.txt')
  put(oldLegacy,'old contents')
  node(f,`
   let calls=0; const read=()=>{calls++;return process.env.BILI_WATCH_CACHE}
   const first=c.initCachePath(read);assert.deepEqual(first,{dir:${JSON.stringify(selected)},fallback:null,first:true});
   process.env.BILI_WATCH_CACHE=${JSON.stringify(newWant)}
   assert.equal(c.initCachePath(read).first,false); assert.equal(calls,1);
   assert.equal(c.cacheDir(),first.dir)
   if(c.initializedCacheWant)assert.equal(c.initializedCacheWant(),f.cache)
   const unit=c.videoDir('${BV}'); fs.writeFileSync(path.join(unit,'real.txt'),'in actual root');
   assert.equal(fs.readFileSync(path.join(c.bvDirOf(c.cacheDir(),'${BV}'),'real.txt'),'utf8'),'in actual root')
  `)
  assert.equal(fs.readFileSync(oldLegacy,'utf8'),'old contents')
  assert.equal(fs.existsSync(newWant),false)
  assert.equal(fs.readFileSync(path.join(selected,BV,'real.txt'),'utf8'),'in actual root')
  assert.equal(fs.readdirSync(selected).some(n=>n.startsWith('.write-test-')),false)
  node(f,`
    assert.equal(c.initCachePath(()=>process.env.BILI_WATCH_CACHE).dir,path.join(${JSON.stringify(newWant)},special));
  `,{BILI_WATCH_CACHE:newWant})
  assert.equal(fs.existsSync(path.join(newWant,special,'.bili-watch-root')),true)
})
test('collision fallback, both unavailable, existing valid root and archive preserve sources',()=>{
  const f=fixture('fallback')
  const conflict=path.join(f.cache,special,'note.txt')
  put(conflict,'user note')
  const before=photo(path.join(f.cache,special))
  node(f,`
    const r=c.initCachePath(f.cache);assert.equal(r.dir,f.defaultDir)
    assert.match(r.fallback,/不是本插件建/);assert.equal(c.cacheInitOutcome(r).kind,'fallback')
    assert.equal(c.cacheInitOutcome(c.initCachePath(f.cache)).kind,'ok')
    assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir,'.bili-watch-root'),'utf8')).fallback,true)
  `)
  assert.deepEqual(photo(path.join(f.cache,special)),before)
  const g=fixture('blocked')
  put(path.join(g.cache,special),'file prevents directory')
  put(path.join(g.defaultDir,'manual.txt'),'foreign')
  const bad=photo(g.parent)
  node(g,`
    const r=c.initCachePath(f.cache);assert.equal(r.failed,true);assert.equal(r.dir,null)
    assert.equal(c.cacheInitOutcome(r).kind,'failed');assert.throws(c.cacheDir,/缓存初始化失败/)
  `)
  assert.deepEqual(photo(g.parent),bad)
  const h=fixture('existing')
  const selected=path.join(h.cache,special)
  const oldLog=path.join(h.dsh,'bili-watch','cache','_logs','run.log')
  put(path.join(selected,'.bili-watch-root'),mark)
  put(path.join(selected,BV,'artifact.txt'),'artifact')
  put(oldLog,'old log data')
  node(h,`
    const r=c.initCachePath(f.cache);assert.equal(r.dir,path.join(f.cache,special));assert.equal(r.fallback,null);
    assert.equal(c.archiveStatusSummary().archived,1);assert.equal(m.isValidCacheMark(r.dir),true);
    assert.equal(fs.readFileSync(path.join(c.videoDir('${BV}'),'artifact.txt'),'utf8'),'artifact')
    const a=c.archiveOldLogs(r.dir);assert.equal(a.reused,1);
  `)
  assert.equal(fs.readFileSync(path.join(selected,'.bili-watch-root'),'utf8'),mark)
  assert.equal(fs.readFileSync(oldLog,'utf8'),'old log data')
  assert.equal(fs.readFileSync(path.join(h.dsh,'bili-watch','logs','archive','default-cache','run.log'),'utf8'),'old log data')
})
test('POSIX actual alias and missing suffix separation; Windows strings only',()=>{
  const f=fixture('alias')
  const target=path.join(f.parent,'target')
  fs.mkdirSync(target)
  fs.symlinkSync(target,path.join(f.parent,'link'))
  node(f,`
    assert.equal(c.checkLogsRootOverlap(path.join(f.parent,'link'),path.join(f.parent,'target')).overlap,true)
    assert.equal(c.checkLogsRootOverlap(path.join(f.parent,'link','a'),path.join(f.parent,'target','b')).overlap,false)
    assert.equal(c.checkLogsRootOverlap(path.join(f.parent,'target'),path.join(f.parent,'link','child')).overlap,true)
    assert.equal(s.isSpecialRootName(special.toUpperCase()),true)
    // Windows basename/drive parser exercised with Node's pure win32 operations: not an NTFS test.
    const win=path.win32.join('D:\\\\','用户 路径',special.toUpperCase())
    assert.equal(path.win32.parse(win).root,'D:\\\\')
    assert.equal(s.isSpecialRootName(path.win32.basename(win)),true)
  `)
})
test('deps resolver remains lazy and lock root is stable across real directory changes',()=>{
  const f=fixture('deps')
  const pluginRoot=path.join(f.parent,'installed','package')
  const local=path.join(pluginRoot,'deps')
  put(path.join(local,'model.bin'),'pkg')
  const before=photo(f.parent)
  node(f,`
    const o={pluginRoot:${JSON.stringify(pluginRoot)},env:{BILI_WATCH_DEPS:f.deps,DSH_HOME:f.dsh}}
    assert.equal(p.resolveDepsDir(o),${JSON.stringify(local)});
    assert.equal(p.depsLockFile(o),path.join(f.parent,p.DEPS_LOCK_NAME));
    assert.equal(p.depsPaths(o).pref,f.deps)
  `)
  assert.deepEqual(photo(f.parent),before)
  put(path.join(f.deps,'model.bin'),'external')
  node(f,`
   const o={pluginRoot:${JSON.stringify(pluginRoot)},env:{BILI_WATCH_DEPS:f.deps,DSH_HOME:f.dsh}}
   assert.equal(p.resolveDepsDir(o),f.deps)
   assert.equal(p.depsLockFile(o),path.join(f.parent,p.DEPS_LOCK_NAME))
  `)
})
test('real save-frames consumer honors fresh configured root and copies exact bytes from selected existing file',()=>{
  const f=fixture('consumer')
  const cache=path.join(f.cache,special)
  const selected=path.join(cache,'frames','source','01.jpg')
  const receipt=path.join(f.parent,'receipt.json')
  put(selected,'original selected bytes')
  put(path.join(cache,'.bili-watch-root'),mark)
  put(receipt,JSON.stringify({dir:path.dirname(selected),files:['01.jpg']}))
  const run=(out,extra={})=>spawnSync(process.execPath,[path.join(root,'tools/save-frames.mjs'),'--result',receipt,'--pick','0','--to',out],{env:env(f,extra),cwd:f.parent,encoding:'utf8',timeout:20000})
  const inside=path.join(cache,'forbidden')
  const denied=run(inside)
  assert.notEqual(denied.status,0);assert.match(denied.stderr,/缓存/);assert.equal(fs.existsSync(inside),false)
  const accepted=run(f.proj)
  assert.equal(accepted.status,0,accepted.stdout+accepted.stderr)
  assert.equal(fs.readFileSync(path.join(f.proj,'01.jpg'),'utf8'),'original selected bytes')
  assert.equal(fs.readFileSync(selected,'utf8'),'original selected bytes')
})
test('real consumer: explicit env overrides persisted config; a fresh call falls back to unchanged persisted choice',()=>{
  const f=fixture('priority')
  const config=path.join(f.deps,'deps-config.json')
  const cfgRoot=path.join(f.parent,'configured')
  const envRoot=path.join(f.parent,'override')
  const receipt=path.join(f.parent,'receipt.json')
  const selected=path.join(f.parent,'result','a.jpg')
  const persisted=JSON.stringify({cache:cfgRoot})
  put(config,persisted)
  put(selected,'selection payload')
  put(receipt,JSON.stringify({dir:path.dirname(selected),files:['a.jpg']}))
  const run=(out,want)=>spawnSync(process.execPath,[path.join(root,'tools/save-frames.mjs'),'--result',receipt,'--pick','0','--to',out],{env:env(f,{BILI_WATCH_CACHE:want}),cwd:f.parent,encoding:'utf8',timeout:20000})
  const envDenied=run(path.join(envRoot,special,'denied'),envRoot)
  assert.notEqual(envDenied.status,0);assert.match(envDenied.stderr,/缓存/)
  assert.equal(fs.existsSync(cfgRoot),false)
  assert.equal(fs.existsSync(path.join(envRoot,special,'.bili-watch-root')),true)
  const cfgDenied=run(path.join(cfgRoot,special,'denied'),'')
  assert.notEqual(cfgDenied.status,0);assert.match(cfgDenied.stderr,/缓存/)
  assert.equal(fs.existsSync(path.join(cfgRoot,special,'.bili-watch-root')),true)
  assert.equal(fs.readFileSync(config,'utf8'),persisted)
  const ok=run(f.proj,'')
  assert.equal(ok.status,0,ok.stdout+ok.stderr)
  assert.equal(fs.readFileSync(path.join(f.proj,'a.jpg'),'utf8'),'selection payload')
})
// Synthetic evidence roots retained under caller's isolated TMPDIR; no cleanup of real data.
console.log('synthetic evidence root:',caseRoot)
