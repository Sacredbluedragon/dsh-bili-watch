import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,writeFileSync,openSync,ftruncateSync,closeSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as mi from '../../lib/model-integrity.mjs'
import * as py from '../../lib/py-env-plan.mjs'
import {dependencyPanelSnapshot} from '../../lib/dependency-panel.mjs'
const {MODEL_REPO_DIR,MODEL_MIN_BYTES,MODEL_REQUIRED_FILES,inspectModelHomes,inspectSelectedModel,modelRow}=mi
function model(home,bytes,rev='rev',ref=rev) {
  const repo=join(home,'hub',MODEL_REPO_DIR),snap=join(repo,'snapshots',rev)
  mkdirSync(snap,{recursive:true});mkdirSync(join(repo,'refs'),{recursive:true})
  for (const f of MODEL_REQUIRED_FILES) {
    if(f==='model.bin'){const fd=openSync(join(snap,f),'w');try{ftruncateSync(fd,bytes)}finally{closeSync(fd)}}
    else writeFileSync(join(snap,f),'synth')
  }
  writeFileSync(join(repo,'refs','main'),ref)
}
function panel(plan,root) {
  return dependencyPanelSnapshot({
    DEPS:root,OCR_IMPORT_CODE:py.OCR_IMPORT_CODE,ESTIMATES:{},resolveFfmpegInfo:async()=>({selected:null,attempts:[]}),isBareCommand:()=>false,statSync:()=>({size:0}),existsSync:()=>false,join,isWin:()=>true,maskAbs:s=>s,pyEnv:()=>plan,modelRow,dirStat:()=>({bytes:0}),pyProbe:async()=>({ok:true}),ytdlpVersion:async()=>'',venvOnlyPip:()=>false,gpuStatus:async()=>({platformSupported:false}),cudaLibsBytes:()=>0,credentialObservation:()=>({credential:{state:'missing',exists:false},path:''}),readDownloadFails:()=>({}),readInstallResults:()=>({steps:{}}),readBusyLock:()=>null,readDownloading:()=>new Map(),credResidueNow:()=>({present:false,locations:[]}),deleteResidueOf:()=>({present:false,absentWhy:''}),downloadGate:()=>({allowed:true,why:''}),deleteGate:()=>({allowed:false,why:'',residue:false}),downloadBusyWhy:()=>'',deleteBusyWhy:()=>'',sanitizeWhy:s=>s,sanitizeDiagText:s=>s
  },{fresh:true})
}
test('selected model is a planning fact, not the best copy or a second pick; old install scan is different',async(t)=>{
  const root=mkdtempSync(join(tmpdir(),'f-model-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const deps=join(root,'deps'),proj=join(root,'proj')
  const homes=mi.modelHomeCands(deps,proj)
  // Only PROJ first; plan freezes the selected path. A DEPS candidate arrives before the status snapshot.
  model(homes[1],MODEL_MIN_BYTES-1)
  const before=py.pyEnvPlan({deps,proj,pluginRoot:root})
  assert.equal(before.model.selected,homes[1])
  assert.equal(before.install.modelHome,homes[0])
  model(homes[0],MODEL_MIN_BYTES)
  assert.equal(inspectModelHomes(homes).state,'complete')
  assert.equal(inspectModelHomes([homes[1]]).state,'partial')
  assert.equal(inspectSelectedModel(homes,before.model.selected).observation.state,'partial')
  assert.equal(modelRow(homes).ok,true) // old ABI still selects current first existing
  const out=await panel(before,root)
  const row=out.deps.find(r=>r.id==='model')
  assert.equal(row.ok,false,'the panel must retain the selected home from this plan')
  assert.equal(row.status.current.reason,'partial')
  assert.match(row.detail,/另有一份完整模型/)
  const now=py.pyEnvPlan({deps,proj,pluginRoot:root})
  assert.equal(now.model.selected,homes[0])
  assert.equal((await panel(now,root)).deps.find(r=>r.id==='model').ok,true)
  // Current ref wins, not historical complete snapshot, and install can observe only its own home.
  model(homes[0],100,'current')
  assert.equal(inspectModelHomes([homes[0]]).state,'partial')
  assert.equal(inspectSelectedModel(homes,homes[0]).observation.ref,'current')
  // Test fallback selection without changing actual homes; no interpreter invocation.
  assert.equal(py.resolveProjRoot({deps,env:{},cfg:{proj}}),proj)
  assert.equal(py.resolveProjRoot({deps,env:{BILI_WATCH_PROJ:'override'},cfg:{proj}}),'override')
  assert.equal(py.resolveProjRoot({deps,env:{}}),deps)
  const absent=py.pyEnvPlan({deps:join(root,'d2'),proj:join(root,'p2'),pluginRoot:root})
  assert.equal(absent.asr.python.found,false)
  assert.equal(absent.asr.python.source,'proj')
  assert.equal(absent.model.selected,absent.model.homes[1])
  assert.equal(absent.install.modelHome,absent.model.homes[0])
  assert.throws(()=>py.pyEnvPlan(),/deps/)
  assert.throws(()=>py.pyEnvPlan({deps}),/pluginRoot/)
  assert.equal(mi.inspectModelHomes([]).state,'missing')
  assert.equal(mi.pickModelHome([]),'')
  for(const k of ['modelHomeCands','pickModelHome','inspectModelHomes','modelRow','MODEL_REPO','MODEL_REPO_DIR','MODEL_MIN_BYTES','MODEL_EXPECTED_MB','MODEL_FORCE_CMD','MODEL_REQUIRED_FILES']) assert.ok(k in mi)
  for(const k of ['ASR_VENV_NAME','OCR_VENV_NAME','ASR_SCRIPT_NAME','ASR_IMPORT_CODE','OCR_IMPORT_CODE','PYTHON_PROBE_ENV','resolveProjRoot','pythonExecutable','pyEnvPlan','PY_READY_STAGE','importProbeOutcome','pythonEnvReadiness']) assert.ok(k in py)
})
