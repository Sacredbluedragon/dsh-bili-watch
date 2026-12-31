import test from 'node:test'
import assert from 'node:assert/strict'
import {saveSettings,planSettings,applyTuningPatch,effectiveCache,effectiveUi,mergeCacheSettings} from '../../lib/settings.mjs'
import {normalizeTuning} from '../../lib/tuning.mjs'
const modes=['permanent','recycle']
const normalize=v=>v==='recycle'||v==='smart'?'recycle':'permanent'
function fixture(fail='') {
  const calls=[], ui={autoHint:true, marker:'ui'}, cache={days:7,maxMb:2048,autoClean:true,deleteMode:'recycle'}, deps={asrTimeoutSec:900,toolTextCap:6000,marker:'deps'}
  const write=(which,fn)=>{calls.push(which);if(fail===which)return {ok:false,why:which};fn();return {ok:true}}
  return {calls,ui,cache,deps,ports:{
    readUi:()=>{calls.push('readUi');return ui},writeUi:p=>{calls.push('ui');if(fail==='ui')throw Error('ui');Object.assign(ui,p);return ui},
    readCache:()=>{calls.push('readCache');return cache},writeCache:p=>write('cache',()=>Object.assign(cache,p)),
    readDeps:()=>{calls.push('readDeps');return deps},writeDefaultOut:v=>write('out',()=>{deps.defaultOut=v}),
    writeTuning:v=>write('tuning',()=>{for(const k of Object.keys(deps))delete deps[k];Object.assign(deps,v)}),
    readTuning:()=>{calls.push('readTuning');return normalizeTuning(deps)},
  }}
}
const valid={autoHint:false,days:3.7,maxMb:2,autoClean:false,defaultOut:' ok ',asrTimeoutSec:'1200',asrDevice:' CPU '}
test('mixed patch plans exactly one validated tuning policy and no lossy booleans',()=>{
  assert.deepEqual(planSettings(valid,modes),{ok:true,plan:{ui:{autoHint:false},cache:{days:3,maxMb:100,autoClean:false},defaultOut:'ok',tuning:{asrTimeoutSec:1200,asrDevice:'cpu'}}})
  const x=fixture();const r=saveSettings(valid,modes,x.ports);assert.equal(r.code,200)
  assert.deepEqual(x.calls,['ui','out','cache','readCache','readDeps','tuning','readTuning']);assert.equal(x.ui.autoHint,false);assert.equal(x.cache.autoClean,false);assert.deepEqual(x.deps,{marker:'deps',defaultOut:'ok',toolTextCap:6000,asrTimeoutSec:1200,asrDevice:'cpu'});assert.equal(r.body.data.tuning.asrTimeoutSec,1200)
})
test('invalid fields 400 before ANY reads/IO; false, empty and unknown are not invented settings',()=>{
  for(const bad of [{asrDevice:{toString:0}},{autoHint:'false'},{days:0},{deleteMode:'smart'},{defaultOut:null},{maxMb:'100'}]){
    const x=fixture();const r=saveSettings({...valid,...bad},modes,x.ports);assert.equal(r.code,400);assert.equal(r.body.ok,false);assert.deepEqual(x.calls,[])
  }
  const x=fixture();assert.equal(saveSettings(JSON.parse('{"__proto__":true,"unknown":1}'),modes,x.ports).code,200);assert.deepEqual(x.calls,['readUi','readTuning'])
})
test('independent IO failures preserve documented stage ordering',()=>{
  const a=fixture('ui');const af=saveSettings(valid,modes,a.ports);assert.equal(af.code,500);assert.match(af.body.why,/已保存：无；保存失败：autoHint；未执行：defaultOut、days、maxMb、autoClean、asrTimeoutSec、asrDevice/);assert.deepEqual(a.calls,['ui'])
  const b=fixture('out');assert.equal(saveSettings(valid,modes,b.ports).code,500);assert.deepEqual(b.calls,['ui','out','cache','readCache']);assert.equal(b.cache.autoClean,false);assert.equal(b.deps.asrTimeoutSec,900)
  const c=fixture('cache');const cf=saveSettings(valid,modes,c.ports);assert.equal(cf.code,500);assert.match(cf.body.why,/已保存：autoHint、defaultOut；保存失败：days、maxMb、autoClean；未执行：asrTimeoutSec、asrDevice/);assert.deepEqual(c.calls,['ui','out','cache']);assert.equal(c.deps.defaultOut,'ok');assert.equal(c.deps.asrTimeoutSec,900)
  const d=fixture('tuning');assert.equal(saveSettings(valid,modes,d.ports).code,500);assert.equal(d.deps.asrTimeoutSec,900);assert.equal(d.cache.autoClean,false)
})
test('null restores only explicit tuning override; unknown old keys remain',()=>{
  const x=fixture();const r=saveSettings({asrTimeoutSec:null},modes,x.ports);assert.equal(r.code,200);assert.equal(r.body.data.tuning.asrTimeoutSec,900);assert.deepEqual(x.deps,{marker:'deps',toolTextCap:6000});assert.deepEqual(applyTuningPatch(x.deps,{asrTimeoutSec:null}),{next:x.deps,touched:false})
  x.calls.length=0;saveSettings({asrTimeoutSec:null},modes,x.ports);assert.deepEqual(x.calls,['readUi','readDeps','readTuning'])
})
test('effective cache and UI preserve old read/write semantics without granting clean permissions',()=>{
  assert.deepEqual(effectiveCache({days:3.7,maxMb:20,autoClean:'false',deleteMode:'smart'},normalize),{days:3.7,maxMb:100,autoClean:true,deleteMode:'recycle'})
  assert.deepEqual(mergeCacheSettings({days:3.7,maxMb:2048,autoClean:false,deleteMode:'recycle'},{maxMb:200},normalize),{days:3.7,maxMb:200,autoClean:false,deleteMode:'recycle'})
  assert.equal(effectiveUi({autoHint:false,unknown:'keep'}).unknown,'keep');assert.equal(effectiveUi({autoHint:false}).autoHint,false)
})