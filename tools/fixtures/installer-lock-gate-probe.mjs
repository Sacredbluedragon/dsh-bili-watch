import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,utimesSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {depsLockFile} from '../../lib/plugin-paths.mjs'
import {inspectDepsLockFile} from '../../lib/deps-lock.mjs'
const root=join(dirname(fileURLToPath(import.meta.url)),'..','..')
// The state label is only a test observation: actual CLI rc, native removal,
// new owner release and stdout evidence. Never compute it from depsLockVerdict.
export function observeCliLock(raw,beforeCli=()=>null){
 const box=mkdtempSync(join(tmpdir(),'bw-real-lock-'))
 try{
  const dirs=Object.fromEntries(['deps','home','dsh','tmp','cache'].map(k=>[k,join(box,k)]))
  for(const d of Object.values(dirs))mkdirSync(d)
  const env={HOME:dirs.home,USERPROFILE:dirs.home,APPDATA:dirs.home,LOCALAPPDATA:dirs.home,
   DSH_HOME:dirs.dsh,BILI_WATCH_DEPS:dirs.deps,TEMP:dirs.tmp,TMP:dirs.tmp,TMPDIR:dirs.tmp,
   XDG_CACHE_HOME:dirs.cache,PATH:'',...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),
   ...(process.env.WINDIR?{WINDIR:process.env.WINDIR}:{}),
   ...Object.fromEntries(['NODE_OPTIONS','DOT_GATE_ALLOW','DOT_GATE_TRACE'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]))}
  const file=depsLockFile({env,home:dirs.home})
  if(raw!==null){writeFileSync(file,raw);const old=new Date(Date.now()-5000);utimesSync(file,old,old)}
  const before=beforeCli(()=>inspectDepsLockFile(file))
  const r=spawnSync(process.execPath,[join(root,'scripts','fetch-deps.mjs'),'lockcheck'],{cwd:box,env,encoding:'utf8',timeout:10000,windowsHide:true})
  const out=r.stdout||'',err=r.stderr||''
  if(r.status===3&&raw!==null&&existsSync(file)&&readFileSync(file,'utf8')===raw&&/pid=/.test(err))return {state:'held',before,out,err}
  if(r.status!==0||existsSync(file)||out.split(/\r?\n/)[0]?.trim()!==file)throw Error('actual CLI lock observation failed: '+JSON.stringify({status:r.status,out,err}))
  if(/残留/.test(out))return {state:'stale',before,out,err}
  if(raw!==null&&!/损坏/.test(out))throw Error('CLI took an old file without naming corruption or stale state')
  return {state:'free',before,out,err}
 }finally{rmSync(box,{recursive:true,force:true})}
}
