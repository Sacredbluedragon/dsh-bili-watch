import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ffmpegVersionCurrent, ffmpegVersionProblem, binaryCurrent, pythonCurrent, modelCurrent, localCurrent, dependencyStatus, operationText } from '../../lib/dependency-status.mjs'
test('historical result never changes current observation', () => {
  const present = binaryCurrent(true,[{status:'ok'}])
  const missing = binaryCurrent(false,[{status:'missing'}])
  for (const observation of [present, missing]) {
    for(const st of ['ok','failed','guide','skipped','unknown']){
      const result=dependencyStatus(observation,{status:st,at:100})
      assert.deepEqual(result.current,observation)
      assert.equal(result.lastOperation.status,st)
    }
  }
})
test('timeout/exception distinct from missing; success fallback wins', () => {
  for (const status of ['timeout','error']) {
    assert.equal(binaryCurrent(false,[{status}]).capability,'unknown')
    assert.equal(binaryCurrent(true,[{status},{status:'ok'}]).capability,'available')
  }
  assert.equal(binaryCurrent(false,[{status:'missing'}]).capability,'unavailable')
})
test('FFmpeg: first unconfirmed wins over hard failure; first hard reason is FFmpeg-only', () => {
  for (const [attempts,cap,reason,problem] of [
    [['nonzero','timeout','error'],'unknown','timeout',false],
    [['error','not_executable','timeout'],'unknown','error',false],
    [['missing','not_executable','nonzero'],'unavailable','not_executable',true],
    [['nonzero','not_executable'],'unavailable','nonzero',true],
    [['missing','missing'],'unavailable','no_usable_candidate',false],
    [['nonzero','timeout','ok'],'available','ok',false],
  ]) {
    const seq=attempts.map(status=>({status}))
    const c=ffmpegVersionCurrent(attempts.includes('ok'),seq)
    assert.deepEqual([c.capability,c.reason,Boolean(ffmpegVersionProblem(c))],[cap,reason,problem])
  }
  assert.equal(binaryCurrent(false,[{status:'nonzero'}]).reason,'no_usable_candidate')
})
test('doctor JSON and prose explain a broken FFmpeg without disclosing its path or changing ffprobe', async(t) => {
  const {mkdtempSync,mkdirSync}=await import('node:fs')
  const {join}=await import('node:path');const {tmpdir}=await import('node:os')
  const {doctorOutput}=await import('../../lib/doctor.mjs')
  const base=mkdtempSync(join(tmpdir(),'ffmpeg-doctor-'));const root=join(base,'plugin');mkdirSync(root)
  t.after(async()=>{const {rmSync}=await import('node:fs');rmSync(base,{recursive:true,force:true})})
  const ff=join(base,'SYNTHETIC-PRIVATE-DIR','ffmpeg'),fp=join(base,'explicit-ffprobe')
  const env={HOME:base,USERPROFILE:base,BILI_WATCH_DEPS:base,BILI_WATCH_PROJ:base,BILI_WATCH_CACHE:base,BILI_WATCH_FFMPEG:ff,BILI_WATCH_FFPROBE:fp}
  const ctx={home:base,env,pluginRoot:root,probe:bin=>bin===ff?'nonzero':'missing'}
  const json=doctorOutput(ctx,'json');const items=JSON.parse(json.lines[0]).items
  const row=items.find(x=>x.id==='ffmpeg'),neighbor=items.find(x=>x.id==='ffprobe')
  assert.equal(json.exitCode,1);assert.equal(row.status.current.reason,'nonzero')
  for(const detail of [row.detail,doctorOutput(ctx,'text').lines.find(x=>x.includes(' ffmpeg：'))]) {
    assert.match(detail,/找到候选但不能运行/);assert.match(detail,/退出码非零/);assert.doesNotMatch(detail,/SYNTHETIC-PRIVATE-DIR/)
  }
  assert.match(neighbor.detail,/显式指定不回落/);assert.equal(neighbor.status.current.reason,'no_usable_candidate')
})
test('preserves different ASR scopes and model evidence', () => {
  assert.equal(pythonCurrent({ok:true,stage:'ready',requireModel:false}).scope,'python_environment')
  assert.equal(pythonCurrent({ok:false,stage:'model_incomplete',requireModel:true}).scope,'python_and_model')
  assert.equal(pythonCurrent({ok:false,stage:'import_unproven',requireModel:false},true).evidence,'cached_probe')
  assert.equal(modelCurrent('partial').capability,'unavailable')
  assert.equal(modelCurrent('unreadable').capability,'unknown')
  assert.equal(localCurrent(false,'runtime_library','not_detected').capability,'unknown')
  assert.equal(localCurrent(false,'runtime_library','not_applicable').capability,'not_applicable')
})
test('history timestamp ordering independent of current; malformed time cannot imply precedence', () => {
  const c=binaryCurrent(false,[{status:'timeout'}])
  assert.equal(dependencyStatus(c,{status:'ok',at:101},{at:100}).lastOperation.status,'ok')
  assert.equal(dependencyStatus(c,{status:'ok',at:100},{at:101}).lastOperation.status,'failed')
  assert.equal(dependencyStatus(c,{status:'ok',at:100},{at:100}).lastOperation.status,'failed')
  assert.equal(dependencyStatus(c,{status:'ok',at:100},{at:'bad'}).lastOperation.status,'unknown')
  assert.equal(dependencyStatus(c).lastOperation,null)
  assert.match(operationText(dependencyStatus(c,{status:'ok',at:1}).lastOperation),/不代表当前可用性/)
})
