// Exact CLI regression. Optional --release <unpacked 0.4.24> runs the real historic producer.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, renameSync, existsSync, readdirSync, rmSync, realpathSync } from 'node:fs'
import { join, resolve, dirname, basename, relative, isAbsolute } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { SPECIAL_ROOT_NAME as SPECIAL } from '../../lib/special-root.mjs'
import { ledgerFilesOf, ownsWrite } from '../../lib/frames.mjs'
import { bvUnitScope } from '../../lib/cache-own.mjs'
const here=dirname(fileURLToPath(import.meta.url)), repo=resolve(here,'../..')
const old=process.argv[2]==='--release' ? resolve(process.argv[3]) : null
const temp=realpathSync.native(tmpdir()), dir=mkdtempSync(join(temp,'bw-k6-'))
const bv='BVC54900001X', titled=bv+'_K6 proof', leaves=['text.txt','text.wrapped.txt','text.json']
const put=(f,s)=>{mkdirSync(dirname(f),{recursive:true});writeFileSync(f,s)}
const read=p=>readFileSync(p,'utf8'), meta=d=>JSON.parse(read(join(d,'meta.json')))
const names=d=>readdirSync(d).sort(), has=(d,n)=>existsSync(join(d,n)), tag=s=>createHash('sha1').update(s).digest('hex').slice(0,8)
const script='\n# inert script identity for K6\n'
function run(base, tree, cmd, args=[], opts={}) {
  const h=join(base,'home'), deps=join(base,'deps'), root=opts.root || join(base,SPECIAL)
  for(const n of [h,deps,'tmp','bin','cfg','app','local','dsh'].map(x=>isAbsolute(x)?x:join(base,x)))mkdirSync(n,{recursive:true})
  put(join(deps,'_bili-asr.py'),script);put(join(deps,'.bili-watch-root'),'fixture');put(join(deps,'deps-config.json'),'{}')
  const events=join(base,'events');put(events,'')
  if(opts.oldAsr)put(join(deps,'.venv-asr',process.platform==='win32'?'Scripts/python.exe':'bin/python'),'inert')
  const env={SystemRoot:process.env.SystemRoot || '',PATH:join(base,'bin'),HOME:h,USERPROFILE:h,
    APPDATA:join(base,'app'),LOCALAPPDATA:join(base,'local'),XDG_CONFIG_HOME:join(base,'cfg'),TMP:join(base,'tmp'),TEMP:join(base,'tmp'),TMPDIR:join(base,'tmp'),
    DSH_HOME:join(base,'dsh'),BILI_WATCH_DEPS:deps,BILI_WATCH_PROJ:deps,BILI_WATCH_CACHE:root,K6_EVENTS:events,...(opts.oldAsr?{K6_OLD_ASR:'1'}:{}),...(opts.noSub?{K6_NOSUB:'1'}:{})}
  if(cmd==='peek'){
    const batch=tree===old?join(root,'frames',bv+'-p1-shots'):join(root,bv,'frames','p1','peek')
    const files=Array.from({length:5},(_,i)=>'peek-0'+(i+1)+'.jpg')
    for(const n of files)put(join(batch,n),'synthetic fixture frame')
    put(join(batch,'manifest.json'),JSON.stringify({ok:true,bv,p:1,frames:5,files,times:[1,2,3,4,5]}))
  }
  const r=spawnSync(process.execPath,['--import',pathToFileURL(join(here,'c1981-offline.mjs')).href,join(tree,'tools/look.mjs'),cmd,...args],{cwd:base,env,encoding:'utf8',timeout:12000})
  const out=(r.stdout||'')+'\n'+(r.stderr||'')
  assert.equal(r.status,0,cmd+' failed: '+out.slice(-900))
  return {out,events:read(events),warnings:out.split('\n').filter(x=>x.includes('未证实归属')).length}
}
const bodies=d=>leaves.map(n=>read(join(d,n)))
const report=[]
function seed(base,action,divert=false,root=join(base,SPECIAL)) {
  run(base,old||repo,'text',[bv],{root})
  const plain=join(root,bv), d=join(root,titled)
  const m=meta(plain);assert(leaves.every(n=>m.writes[join(plain,n)]))
  run(base,old||repo,action,[bv],{root})
  if(!old)renameSync(plain,d) // faithfully reproduce the observed release rename, no receipt rewriting
  assert(has(d,'meta.json')&&!existsSync(plain))
  assert(meta(d).boundFiles.every(b=>b.dir===plain))
  if(divert){
    if(old)run(base,old,'text',[bv],{root})
    else {
      const safe=join(d,'safe-output'), mm=meta(d), bm=structuredClone(mm)
      for(const n of leaves){put(join(safe,n),read(join(d,n)));mm.writes[join(safe,n)]=mm.writes[join(plain,n)]}
      bm.boundFiles.forEach(b=>b.dir=safe); delete bm.writes; put(join(safe,'meta.json'),JSON.stringify(bm));put(join(d,'meta.json'),JSON.stringify(mm))
    }
    assert(has(d,'safe-output/text.json'))
  }
  return {d,plain,root}
}
try {
  for(const action of ['view','peek']) {
    const base=join(dir,'old-'+action), {d,plain,root}=seed(base,action,action==='peek'), before=bodies(d)
    assert.equal(JSON.parse(before[2]).text,before[0])
    assert(leaves.every(n=>ownsWrite(d,join(d,n))),'old write receipt no longer resolves')
    assert.deepEqual([...ledgerFilesOf(d).shaVerified].sort(),[...leaves].sort(),'unmodified old binding not recovered')
    const scope=bvUnitScope(root,bv);assert(scope.ok);assert(leaves.every(n=>scope.entry.members.some(f=>basename(f.name)===n)))
    const safe=join(d,'safe-output'), safeBefore=existsSync(safe)?bodies(safe):null
    let last
    for(let i=0;i<2;i++){
      const call=run(base,repo,'text',[bv]),m=meta(d)
      assert(!call.warnings);assert.deepEqual(bodies(d),before)
      assert(leaves.every(n=>m.writes[join(d,n)]&&m.writes[join(plain,n)]&&m.boundFiles.some(b=>b.name===n&&b.dir===d)))
      const snap=JSON.stringify([names(d),Object.keys(m.writes).sort(),m.boundFiles])
      if(last)assert.equal(snap,last);last=snap
      if(safeBefore)assert.deepEqual(bodies(safe),safeBefore);else assert(!existsSync(safe))
      report.push([action,i+1,call.warnings,Object.keys(m.writes).length,safeBefore?'prior fallback retained':'original default'])
    }
  }
  const clean=join(dir,'clean'), {d,root}=seed(clean,'view')
  put(join(d,'text.txt'),'modified user text')
  const m=meta(d);delete m.writes[join(root,bv,'text.json')];put(join(d,'meta.json'),JSON.stringify(m))
  assert.deepEqual([...ledgerFilesOf(d).shaVerified],['text.wrapped.txt'])
  run(clean,repo,'clean',['--scope',bv,'--permanent'])
  assert(!has(d,'text.wrapped.txt')&&read(join(d,'text.txt'))==='modified user text'&&has(d,'text.json'))
  const conflict=join(dir,'conflict'),c=seed(conflict,'peek',true)
  put(join(c.d,'text.txt'),'hand-edited original'); put(join(c.d,'safe-output/text.txt'),'hand-edited safe')
  for(let i=0;i<2;i++) {
    const r=run(conflict,repo,'text',[bv]);assert(r.warnings>0)
    assert.equal(read(join(c.d,'text.txt')),'hand-edited original')
    assert.equal(read(join(c.d,'safe-output/text.txt')),'hand-edited safe')
    assert.equal(JSON.parse(read(join(c.d,'safe-output/2/text.json'))).text,read(join(c.d,'safe-output/2/text.txt')))
  }
  assert(!has(c.d,'safe-output/3'))
  const amb=join(dir,'amb'), a=seed(amb,'view');mkdirSync(a.plain)
  assert(!ownsWrite(a.d,join(a.d,'text.txt')));assert.equal(ledgerFilesOf(a.d).shaVerified.size,0)
  assert(!bvUnitScope(a.root,bv).ok);run(amb,repo,'text',[bv]);assert(has(a.plain,'text.json')&&has(a.d,'text.json'))
  for(const action of ['view','peek']){const fresh=join(dir,'new-'+action), plain=join(fresh,SPECIAL,bv)
    run(fresh,repo,'text',[bv]);run(fresh,repo,action,[bv]);run(fresh,repo,'text',[bv])
    assert(has(plain,'text.json')&&!has(plain,'safe-output')&&!existsSync(join(fresh,SPECIAL,titled)))
  }
  const prev=join(dir,'split-roots'), priorRoot=join(prev,'old-custom')
  // Public reconstruction seeds on a dedicated root, then recreates release-absolute keys at the old custom root.
  let b
  if(old)b=seed(prev,'view',false,priorRoot)
  else {
    b=seed(prev,'view');const prevRoot=b.root;renameSync(prevRoot,priorRoot)
    b={d:join(priorRoot,titled),root:priorRoot};const mm=meta(b.d)
    mm.writes=Object.fromEntries(Object.entries(mm.writes).map(([k,v])=>[join(priorRoot,relative(prevRoot,k)),v]))
    for(const row of mm.boundFiles) row.dir=join(priorRoot,bv)
    put(join(b.d,'meta.json'),JSON.stringify(mm))
  }
  const text=read(join(b.d,'text.txt'))
  const raw=join(priorRoot,'asr',bv+'-p1-111111-small-'+tag(script)+'.txt')
  put(raw,text+'\n<!--end-->\n')
  if(old)run(prev,old,'asr',[bv],{root:priorRoot,oldAsr:true})
  else {
    const mm=meta(b.d), rec=mm.writes[join(priorRoot,bv,'text.txt')]
    put(join(b.d,'asr.txt'),text);mm.writes[join(b.d,'asr.txt')]=rec
    mm.files.push({name:'asr.txt',bytes:rec.bytes});mm.boundFiles.push({name:'asr.txt',dir:b.d,...rec});put(join(b.d,'meta.json'),JSON.stringify(mm))
  }
  const ledgerBefore=read(join(b.d,'meta.json'))
  for(const cmd of ['asr','text','asr']) {
    const rr=run(prev,repo,cmd,[bv],{root:priorRoot,noSub:true})
    assert(rr.out.includes('已复用核实过的旧版转写'),cmd+' did not reuse')
    assert(!rr.events.includes('media-request')&&!/blocked-bin:.*python/i.test(rr.events),rr.events)
    const dst=join(priorRoot,SPECIAL,bv);assert.equal(read(join(dst,'asr.txt')),text)
    assert.equal(JSON.parse(read(join(dst,'asr.json'))).text,text)
    assert.equal(read(join(b.d,'meta.json')),ledgerBefore);assert.equal(read(raw),text+'\n<!--end-->\n')
    report.push([cmd,'old ASR; media requests=0; python attempted=0'])
  }
  // Old frames/ batches have sourceVideo and size, not a content identity for the mp4.
  const oldBatch=join(priorRoot,'frames',bv+'-p1-2s'), mp4=bv+'.mp4', bytes=Buffer.alloc(2048,7)
  put(join(oldBatch,bv+'-01.jpg'),'frame');put(join(oldBatch,mp4),bytes);put(join(oldBatch,'manifest.json'),JSON.stringify({ok:true,bv,p:1,step:2,scene:false,sceneTh:0,frames:1,times:null,files:[bv+'-01.jpg',mp4]}))
  put(join(oldBatch,'meta.json'),JSON.stringify({ledgerVersion:2,files:[{name:mp4,bytes:bytes.length}]}))
  const {cachedMp4}=await import('../../lib/media.mjs')
  assert.equal(cachedMp4(join(priorRoot,SPECIAL,bv),bv,1),null)
  assert(readFileSync(join(oldBatch,mp4)).equals(bytes))
  report.push(['source.mp4','legacy filename+size only; retained, not claimed'])
  const {legacyTranscript}=await import('../../lib/legacy-bv-output.mjs')
  const param={active:join(priorRoot,SPECIAL),roots:[priorRoot],bv,part:1,cid:111111,tag:tag(script)}
  assert.equal(legacyTranscript({...param,cid:123456}),null)
  put(raw,'new user text\n<!--end-->\n');assert.equal(legacyTranscript(param),null)
  assert.equal(read(raw),'new user text\n<!--end-->\n')
  put(raw,text+'\n<!--end-->\n');put(join(b.d,'asr.txt'),'edited transcript')
  assert.equal(legacyTranscript(param),null);assert.equal(read(join(b.d,'asr.txt')),'edited transcript')
  console.log(JSON.stringify(report))
  console.log('C1981 OK: old view/peek, fresh controls, two defaults, scoped cleanup, collision, ambiguous BV, read-only ASR')
} finally {
  const child=realpathSync.native(dir)
  if(dirname(child)!==temp || !basename(child).startsWith('bw-k6-'))throw Error('unsafe fixture cleanup')
  rmSync(child,{recursive:true,force:true})
}
