import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'

// A held lock must not make a new process prefer an empty external directory. Host import only:
// no installation, HTTP, browser, status cleanup or launch-time cache migration.
test('lock exhaustion leaves the old dependency root selectable by a new host',()=>{
  const base=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'deps-cap-'))
  const cwd=fileURLToPath(new URL('../../',import.meta.url))
  const external=path.join(base,'outside','deps')
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','OS','SYSTEMDRIVE'].includes(k.toUpperCase())))
  for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','TMPDIR','DSH_HOME','BILI_WATCH_PROJ','BILI_WATCH_CACHE','HF_HOME']){env[k]=path.join(base,k);fs.mkdirSync(env[k])}
  env.BILI_WATCH_DEPS=external
  const invoke=(source)=>{
    const r=spawnSync(process.execPath,['--input-type=module','-e',source],{env,cwd,encoding:'utf8',timeout:10000})
    assert.equal(r.status,0,r.error?.message||r.stderr)
    return JSON.parse(r.stdout)
  }
  try{
    const first=invoke("import * as p from './index.js';import fs from 'node:fs';import path from 'node:path';const l=p.depsMigrationSnapshot().lockFile;fs.mkdirSync(path.dirname(l),{recursive:true});fs.writeFileSync(l,JSON.stringify({pid:process.pid,startedAt:Date.now(),target:'ytdlp'}));p.scheduleDepsMigration({delayMs:0,retryMs:5,maxAttempts:3});p.scheduleDepsMigration({delayMs:0});for(let n=0;n<120&&p.depsMigrationSnapshot().inFlight;n++)await new Promise(r=>setTimeout(r,5));console.log(JSON.stringify({state:p.depsMigrationSnapshot(),root:p.depsPathSnapshot().dir,exists:fs.existsSync(process.env.BILI_WATCH_DEPS)}))")
    assert.equal(first.state.inFlight,false);assert.equal(first.state.runs,0);assert.equal(first.state.retries,2);assert.equal(first.exists,false)
    assert.equal(path.resolve(first.root),path.resolve(cwd,'deps'));assert.match(first.state.warning,/重启后会从包内/)
    const next=invoke("import {depsPathSnapshot} from './index.js';console.log(JSON.stringify(depsPathSnapshot().dir))")
    assert.equal(next,first.root)
  }finally{if(fs.realpathSync(base)!==base)throw Error('temporary root changed');fs.rmSync(base,{recursive:true,force:true})}
})
