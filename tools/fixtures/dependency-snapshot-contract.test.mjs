import {test} from 'node:test'
import assert from 'node:assert/strict'
import {dependencyPanelSnapshot} from '../../lib/dependency-panel.mjs'
import {pythonEnvReadiness,pythonCurrent} from '../../lib/dependency-status.mjs'
test('status snapshot reads each observation once; mixed receipts never turn failed capability green', async()=>{
 const count={};const read=(key,value)=>()=>{count[key]=(count[key]||0)+1;return value}
 const plan={asr:{python:{found:false,selected:''},script:{found:true,selected:'script'}},ocr:{python:{found:false,selected:''},script:{found:true,selected:'ocr'}},model:{homes:['empty'],selected:'empty'}}
 const cred={state:'unknown',exists:true}
 const lock={target:'all',pid:1,startedAt:2};const downloads=new Map([['all',{}]])
 const ports={DEPS:'d',OCR_IMPORT_CODE:'ocr',ESTIMATES:{},resolveFfmpegInfo:read('ff',{selected:null,attempts:[{source:'env',status:'timeout'}],cached:true,probeSeq:8}),isBareCommand:()=>false,statSync:()=>({size:0}),existsSync:()=>false,join:(...a)=>a.join('/'),isWin:()=>true,maskAbs:s=>s,pyEnv:()=>plan,modelRow:()=>({ok:false,detail:'partial',path:'x',size:3,state:'partial'}),dirStat:()=>({bytes:0}),pyProbe:()=>assert.fail('missing python must not spawn'),ytdlpVersion:()=>'',venvOnlyPip:()=>false,gpuStatus:read('gpu',{platformSupported:false, cached:true}),cudaLibsBytes:()=>0,credentialObservation:read('cred',{credential:cred,path:'x'}),readDownloadFails:read('fail',{all:{at:4},ffmpeg:{at:3}}),readInstallResults:read('install',{steps:{ffmpeg:{status:'ok',at:2}}}),readBusyLock:read('lock',lock),readDownloading:read('downloads',downloads),credResidueNow:()=>({present:false,locations:[]}),deleteResidueOf:()=>({present:false,absentWhy:'absent'}),downloadGate:()=>({allowed:true,why:''}),deleteGate:()=>({allowed:false,why:'absent',residue:false}),downloadBusyWhy:ctx=>{assert.equal(ctx.lock,lock);assert.equal(ctx.downloading,downloads);return 'busy'},deleteBusyWhy:()=>'',sanitizeWhy:s=>s,sanitizeDiagText:s=>s}
 const out=await dependencyPanelSnapshot(ports,{fresh:false});assert.deepEqual(count,{ff:1,gpu:1,cred:1,fail:1,install:1,lock:1,downloads:1});assert.equal(out.credential,cred);assert.deepEqual(out.lock,lock);assert.deepEqual(out.downloading,['all']);assert.equal(out.ffmpegProbeSeq,8)
 const rows=Object.fromEntries(out.deps.map(r=>[r.id,r]));assert.equal(rows.ffmpeg.status.current.capability,'unknown');assert.equal(rows.ffmpeg.status.current.evidence,'cached_probe');assert.equal(rows.ffmpeg.status.lastOperation.status,'failed');assert.equal(rows.ffmpeg.install,null);assert.equal(rows.cuda.status.current.capability,'not_applicable');assert.equal(rows.credential.status.current.capability,'unknown');assert.equal(rows.model.status.current.capability,'unavailable')
 // Keeping the structured reason while losing just the user-facing explanation is a regression.
 const explicit='SYNTHETIC-PRIVATE-DIR/ffmpeg'
 for(const [status,kind] of [['nonzero','退出码非零'],['not_executable','不可执行']]) {
   const broken=await dependencyPanelSnapshot({...ports,resolveFfmpegInfo:async()=>({selected:null,attempts:[{source:'env',bin:explicit,status},{source:'path',status:'missing'}]})},{fresh:true})
   const r=broken.deps.find(x=>x.id==='ffmpeg')
   assert.equal(r.ok,false);assert.equal(r.status.current.reason,status)
   assert.match(r.detail,/找到候选但不能运行/);assert.ok(r.detail.includes(kind))
   assert.doesNotMatch(r.detail,/未找到 ffmpeg|SYNTHETIC-PRIVATE-DIR/)
 }
})
test('actual common readiness has distinct composite vs python-only scopes; an import timeout is not missing',()=>{
 const obs={kind:'asr',pythonFound:true,pythonStatus:'ok',scriptFound:true,importProbe:{ok:true},modelState:'partial'}
 const a=pythonCurrent(pythonEnvReadiness({...obs,requireModel:true}));const b=pythonCurrent(pythonEnvReadiness({...obs,requireModel:false}))
 assert.deepEqual([a.capability,a.scope,b.capability,b.scope],['unavailable','python_and_model','available','python_environment'])
 assert.equal(pythonCurrent(pythonEnvReadiness({...obs,importProbe:{ok:false,status:'timeout'}})).capability,'unknown')
})
