import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {tmpdir} from 'node:os'
import {executeBvSpeech} from '../../lib/bv-speech-execution.mjs'
import {makeLocks} from '../../lib/locks.mjs'
const bv='BV27OrchidAz',tag='123456ab',view={p:2,cid:836572,dur:12}
for (const mode of ['before','during-decode','before-publication','lock-loss','retry','orphan-zero','own-fallback','collision','partial-direct-budget','partial-auto-budget','partial-direct-collision','partial-auto-collision','partial-direct-guard','partial-auto-guard','partial-direct-loss','partial-auto-loss']) test(mode, async ()=>{
 const root=fs.mkdtempSync(join(tmpdir(),'asr-execute-contract-')), dir=join(root,bv)
 let cancelled=mode==='before', lost, work=0, scans=0, status
 const gate=()=>{if(cancelled)throw Error('CANCELLED')}
 const locks=makeLocks({ttlMs:()=>60000,sleep:async()=>{}})
 const body='real worker result body', cache=join(dir,bv+'-p2-836572-small-'+tag+'.txt')
 const orphan=cache+'.tmp', orphanBytes='ORPHAN-NOT-MINE\n<!--end-->\n'
 if(['orphan-zero','own-fallback','collision'].includes(mode)){fs.mkdirSync(dir);fs.writeFileSync(orphan,orphanBytes)}
 const partial=mode.startsWith('partial-'), direct=mode.includes('-direct-'), collisionMode=mode.endsWith('collision');
 if(partial){fs.mkdirSync(dir);fs.writeFileSync(cache,'HALF-PRESERVE')}
 const collision=cache+'.fixed-collision.tmp'
 if(collisionMode)fs.writeFileSync(collision,'FOREIGN')
 let budgets=0;
 const rt={
  asrReady:()=>true,asrNotReadyWhy:()=>'',viewOf:async()=>view,canRunAsr:()=>{budgets++;return partial&&mode.endsWith('budget')&&(!direct||budgets>1)?{ok:false,why:'budget'}:{ok:true}},
  jget:async()=>{scans++;return {code:0,data:{dash:{audio:[{baseUrl:'fixture',bandwidth:2}]}}}},
  findFfmpeg:()=> 'fixture',asrUnitDir:()=>dir,cacheDir:()=>root,join,asrScriptTag:()=>tag,
  existsSync:fs.existsSync,mkdirSync:fs.mkdirSync,tryLock:locks.tryLock,
  heartbeat:(_lock,{onLost})=>{lost=onLost;return {stop(){}}},readFileSync:fs.readFileSync,
  copyExclusive:(a,b)=>fs.copyFileSync(a,b,fs.constants.COPYFILE_EXCL),rmSync:fs.rmSync,writeFileSync:fs.writeFileSync,renameSync:fs.renameSync,unlinkSync:fs.unlinkSync,unlock:locks.unlock,
  tuning:()=>({asrTimeoutSec:2,cmdTimeoutSec:2,asrDevice:'cpu'}),ffExec:(_bin,args)=>{fs.writeFileSync(args.at(-1),'fake pcm');if(mode==='during-decode')cancelled=true},
  runVisible:async(_bin,args)=>{work++;
   if(mode==='orphan-zero')return {status:0,stderr:'VAD chars=0'}
   if(mode==='own-fallback'){fs.writeFileSync(args[args.indexOf('-o')+1],body+'\n<!--end-->\n');return {status:0,stdout:''}}
   fs.writeFileSync(args[args.indexOf('-o')+1],body+'\n<!--end-->\n');if(mode==='before-publication')cancelled=true;if(mode==='lock-loss')lost({why:'taken'});return {status:0,stdout:JSON.stringify({text:body})}},
  verifyAsr:()=>({suspect:false,reasons:[]}),asrFailWhy:()=>'',ASR_END:'<!--end-->',ASR_PY:'fixture',ASR_SCRIPT:'fixture',HF_HOME_DIR:root,FFMPEG_HINT:'',UA:'',REF:'',error:()=>{},
  attemptId:()=>{if(partial&&mode.endsWith('guard'))cancelled=true;if(partial&&mode.endsWith('loss'))lost({why:'taken'});return collisionMode?'fixed-collision':randomBytes(16).toString('hex')},process:{pid:process.pid,env:{}}
 }
 try{
  if(mode==='before'){await assert.rejects(executeBvSpeech(rt,bv,{selectedView:view,active:gate}),/CANCELLED/);assert.equal(scans,0);assert.equal(work,0);return}
  status=await executeBvSpeech(rt,bv,{selectedView:view,active:gate,direct})
  if(partial){
    assert(!status.ok);assert.equal(fs.readFileSync(cache,'utf8'),'HALF-PRESERVE');assert.equal(work,0);
    const left=fs.readdirSync(dir);assert.deepEqual(left.sort(),(collisionMode?[cache,collision]:[cache]).map(f=>f.split(/[\\/]/).at(-1)).sort());
    assert(!left.some(n=>n.endsWith('.lock')));const lock=await locks.tryLock(dir,'.'+bv+'-p2.lock');assert(lock);locks.unlock(lock);return;
  }
  if(mode==='orphan-zero'||mode==='own-fallback'||mode==='collision'){
   assert.equal(fs.readFileSync(orphan,'utf8'),orphanBytes);
   assert(!fs.existsSync(cache));
   if(mode==='collision'){assert(!status.ok);assert.equal(work,0);assert.equal(fs.readFileSync(collision,'utf8'),'FOREIGN')}
   else if(mode==='orphan-zero'){assert(!status.ok);assert.match(status.why,/转写零字/);assert.equal(work,1)}
   else {assert(status.ok);assert.equal(status.text,body)}
   assert(!fs.readdirSync(dir).filter(n=>n!==orphan.split(/[\\/]/).at(-1)&&n!==collision.split(/[\\/]/).at(-1)).some(n=>/\.(tmp|lock)$/.test(n)))
  }
  else if(mode==='retry'){
   assert(status.ok);assert(!fs.existsSync(cache))
   const key='speech-'+bv+'-p2-836572-small-'+tag+'.json',p=join(dir,'p2'),g=join(p,key),bk=join(p,'speech-ledger.json')
   const raw=fs.readFileSync(g,'utf8'),book=fs.readFileSync(bk,'utf8');assert(JSON.parse(raw).body.includes(body))
   const warm=()=>executeBvSpeech(rt,bv,{selectedView:view,cacheOnly:true})
   // The receipt is *not* meta.json: older consumers would trust a damaged v2 by name.
   assert(!fs.existsSync(join(p,'meta.json')));const v=JSON.parse(raw);v.cues=[{from:27,to:30,content:body}]
   fs.writeFileSync(g,JSON.stringify(v));let r=await warm();assert(r.ok&&r.noCues&&!r.cues&&r.text===body)
   v.body='edited\n<!--end-->\n';fs.writeFileSync(g,JSON.stringify(v));r=await warm();assert(r.ok&&r.text==='edited'&&!r.cues)
   fs.writeFileSync(g,raw);fs.unlinkSync(bk);r=await warm();assert(r.ok&&r.text===body&&!r.cues)
   const bad=JSON.parse(book);delete bad.boundFiles;fs.writeFileSync(bk,JSON.stringify(bad));r=await warm();assert(r.ok&&!r.cues)
   assert.equal(work,1);assert.equal(scans,1)
  }
  else{assert(!status.ok);assert(!fs.existsSync(cache));assert(!fs.readdirSync(dir).some(n=>/\.(tmp|lock|wav)$/.test(n)));assert.equal(work,mode==='during-decode'?0:1)}
  // actual lock directory, no fake success on cancellation
  const lock=await locks.tryLock(dir,'.'+bv+'-p2.lock');assert(lock);locks.unlock(lock)
 } finally {fs.rmSync(root,{recursive:true,force:true})}
})

test('speech-only part: a disappeared receipt between panel preview and confirmation cannot delete a member',async()=>{
 const {bindSpeechFile,SPEECH_BOOK}=await import('../../lib/bv-asr.mjs')
 const {bvUnitScope,removeBvUnits}=await import('../../lib/cache-own.mjs')
 const root=fs.mkdtempSync(join(tmpdir(),'asr-scope-confirm-'))
 try{
  const part=join(root,bv,'asr','p2'),file=join(part,'speech-'+bv+'-p2-836572-small-'+tag+'.json')
  fs.mkdirSync(part,{recursive:true});fs.writeFileSync(join(root,'.bili-watch-root'),JSON.stringify({version:1,createdAt:new Date().toISOString()}))
  fs.writeFileSync(file,JSON.stringify({body:'synthetic',key:'synth'}))
  assert(bindSpeechFile(file));const target=bv+'/frames/p2',s=bvUnitScope(root,target,{mode:'permanent'})
  assert(s.ok&&s.entry.files===1);assert(!fs.existsSync(join(root,bv,'frames')))
  const book=join(part,SPEECH_BOOK),proof=fs.readFileSync(book)
  fs.unlinkSync(book);let r=removeBvUnits(root,{tokens:s.tokens,mode:'permanent'})
  assert.equal(r.removedFiles,0);assert(fs.existsSync(file));assert(r.skipped.some(e=>e.kind==='changed'))
  fs.writeFileSync(book,proof);const next=bvUnitScope(root,target,{mode:'permanent'});r=removeBvUnits(root,{tokens:next.tokens,mode:'permanent'})
  assert.equal(r.removedFiles,1);assert(!fs.existsSync(file));assert(fs.existsSync(book))
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})
