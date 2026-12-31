/**
 * C1963: production E recognition strategy + D managed venv, controlled native
 * Python/pip responses with real files/transactions. No network/real installs.
 * Old moveSemiVenv policy replaced by restore-before-retry/no unowned deletion.
 * Every original s1-s12 scenario asserted here; verify reads the result marker.
 */
import assert from 'node:assert/strict'
import { existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,renameSync,rmSync,lstatSync,writeFileSync,copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname,basename,join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID,createHash } from 'node:crypto'
import { pyEnvPlan,resolveProjRoot,pythonExecutable,ASR_IMPORT_CODE,OCR_IMPORT_CODE } from '../../lib/py-env-plan.mjs'
import { createVenvInstaller } from '../../lib/installer-venv.mjs'
import { createRecognitionInstaller } from '../../lib/installer-recognition.mjs'
const ROOT=join(dirname(fileURLToPath(import.meta.url)),'..','..'),win=process.platform==='win32'
const tmp=mkdtempSync(join(tmpdir(),'c1962-fetchdeps-')),out={fatal:null}
const sha=b=>createHash('sha256').update(b).digest('hex')
function snapshot(p){
 if(!existsSync(p))return []
 const s=lstatSync(p);if(s.isFile())return [sha(readFileSync(p))]
 assert(s.isDirectory()&&!s.isSymbolicLink())
 return readdirSync(p).sort().map(n=>[n,snapshot(join(p,n))])
}
const kind=p=>{try{const s=lstatSync(p);return s.isDirectory()&&!s.isSymbolicLink()?'directory':'other'}catch(e){if(e.code==='ENOENT')return 'missing';throw e}}
const ready=p=>{try{const st=lstatSync(p);return st.isFile()&&st.size>0}catch{return false}}
const py=v=>pythonExecutable(v,{win})
const mkPy=(venv,content='original interpreter')=>{mkdirSync(dirname(py(venv)),{recursive:true});writeFileSync(py(venv),content)}
const mkDeps=(name,which='')=>{const deps=join(tmp,name);mkdirSync(deps);if(which)mkPy(join(deps,'.venv-'+which));return deps}
const script=(deps)=>join(deps,'_bili-asr.py')
const asr=(deps)=>join(deps,'.venv-asr'),ocr=(deps)=>join(deps,'.venv-ocr')
const cfgPlan=(deps,root=ROOT)=>{let cfg={};try{cfg=JSON.parse(readFileSync(join(deps,'deps-config.json'),'utf8'))}catch{};return pyEnvPlan({deps,proj:resolveProjRoot({deps,env:{},cfg}),pluginRoot:root,win,exists:existsSync})}
const old=(deps,which='asr')=>snapshot(join(deps,'.venv-'+which))
const journal=(deps,which='asr')=>join(deps,'.venv-'+which+'.installing')
const mark=(n,detail)=>{out[n]={passed:true,detail}}
function bind({deps,root=ROOT,dry=false,force=false,importOk=true,pipRc=0}){
 const calls={probe:[],native:[],creates:[],pip:[],logs:[],steps:[],skips:[],gpu:[],mutations:[]}
 const mutation=(name,fn)=>(...args)=>{calls.mutations.push([name,...args]);assert(!dry,'dry-run write: '+name);return fn(...args)}
 const run=(cmd,args)=>{
  calls.native.push({cmd,args});assert(args.includes('-I')&&args.includes('-B'))
  if(args.includes('-c')){
   const code=args[args.indexOf('-c')+1]
   if(code.includes('sys.prefix'))return {code:0,out:'',err:''}
   assert([ASR_IMPORT_CODE,OCR_IMPORT_CODE].includes(code),'unexpected package probe')
   calls.probe.push({cmd,args,code})
   return {code:importOk?0:1,out:'',err:importOk?'':'E synthetic import failure'}
  }
  assert(args.includes('pip')&&args.includes('--version'))
  return {code:0,out:'pip fixture',err:''}
 }
 const runLogged=async(cmd,args)=>{
   assert(!dry,'dry-run child write')
   if(args[0]==='-m'&&args[1]==='venv'){
    const v=args[args.length-1];assert([asr(deps),ocr(deps)].includes(v));calls.creates.push(v);mkPy(v,'candidate interpreter '+randomUUID())
    return {code:0,out:'',err:''}
   }
   if(args.includes('pip')&&args.includes('install')){
    calls.pip.push({cmd,args});assert([py(asr(deps)),py(ocr(deps))].includes(cmd))
    return {code:pipRc,out:'',err:pipRc?'synthetic pip failure':''}
   }
   throw Error('unexpected native command: '+cmd+' '+args.join(' '))
 }
 const log=x=>calls.logs.push(String(x)),deny=()=>{throw Error('unexpected network or uv fallback')}
 const ports={kind,exists:existsSync,join,dirname,basename,mkdir:mutation('mkdir',p=>mkdirSync(p)),rename:mutation('rename',renameSync),remove:mutation('remove',(p,r)=>rmSync(p,{recursive:r,force:true})),read:p=>readFileSync(p,'utf8'),writeExclusive:mutation('write',(p,s)=>writeFileSync(p,s,{flag:'wx'})),unique:randomUUID,plan:()=>({mode:'python',version:'3.12',uv:'',exe:'fixture-python',desc:'fixture-python 3.12'}),systemPython:deny,uvPath:()=>'',run,runLogged,download:deny,step:s=>calls.steps.push(s),skip:s=>calls.skips.push(s),print:log,error:log,log,clean:s=>s}
 const {ensureVenv}=createVenvInstaller({deps,root,win,force,dry,proxy:'',index:'https://pypi.org/simple',explicitPython:true},ports)
 const {ensureAsr,ensureOcr}=createRecognitionInstaller({root,dry},{plan:()=>cfgPlan(deps,root),exists:existsSync,scriptReady:ready,join,dirname,mkdir:mutation('scriptDir',p=>mkdirSync(p,{recursive:true})),copy:mutation('copyScript',copyFileSync),print:log,ensureVenv,applyAsrGpu:async(py,status)=>{calls.gpu.push({py,status});return {status,note:dry?'dry-run':'fixture CPU'}}})
 return {ensureAsr,ensureOcr,calls}
}
const probeIs=(calls,code,exe)=>{assert(calls.probe.length>0);assert(calls.probe.every(p=>p.code===code&&p.cmd===exe&&p.args.includes('-B')&&p.args.includes('-c')))}
const quiet=c=>{assert.equal(c.creates.length,0);assert.equal(c.pip.length,0);assert.equal(c.mutations.length,0)}
const source=join(ROOT,'deps','_bili-asr.py')
try{
 // s1 fresh ASR, pip 0 / import failed, no partial candidate, actual script bytes copied
 {const deps=mkDeps('s1'), env=bind({deps,importOk:false});await assert.rejects(env.ensureAsr,/faster_whisper.*复检失败.*pip 返回 0 不算装成/)
 assert.deepEqual(env.calls.creates,[asr(deps)]);assert.equal(env.calls.pip.length,1);probeIs(env.calls,ASR_IMPORT_CODE,py(asr(deps)))
 assert.equal(existsSync(asr(deps)),false);assert.equal(existsSync(journal(deps)),false);assert.equal(sha(readFileSync(script(deps))),sha(readFileSync(source)));assert.equal(env.calls.gpu.length,0);mark('s1','fresh false-pip-green refused, candidate absent, exact script')}
 // s2 dry bad ASR + missing script, same files, no pip/create/writes
 {const deps=mkDeps('s2','asr'),before=snapshot(deps),env=bind({deps,dry:true,importOk:false});await env.ensureAsr()
 quiet(env.calls);assert.deepEqual(snapshot(deps),before);assert(!existsSync(script(deps)));assert.match(env.calls.logs.join('\n'),/\[dry-run\]/);mark('s2','dry ASR untouched')}
 // s3 warm ASR: shared exact probe on managed path, no install
 {const deps=mkDeps('s3','asr');writeFileSync(script(deps),'# synth\n');const before=snapshot(deps),env=bind({deps});assert.equal((await env.ensureAsr()).status,'skipped')
 quiet(env.calls);assert.deepEqual(snapshot(deps),before);probeIs(env.calls,ASR_IMPORT_CODE,py(asr(deps)));assert.equal(env.calls.probe.length,1);mark('s3','warm ASR exact code')}
 // s4 warm OCR counterpart
 {const deps=mkDeps('s4','ocr'),before=snapshot(deps),env=bind({deps});assert.equal((await env.ensureOcr()).status,'skipped')
 quiet(env.calls);assert.deepEqual(snapshot(deps),before);probeIs(env.calls,OCR_IMPORT_CODE,py(ocr(deps)));assert.equal(env.calls.probe.length,1);mark('s4','warm OCR exact dual-module probe')}
 // s5 failed new OCR must not replace original physical environment; retry belongs in original path
 {const deps=mkDeps('s5','ocr'),before=old(deps,'ocr'),env=bind({deps,importOk:false});await assert.rejects(env.ensureOcr,/rapidocr_onnxruntime.*复检失败/)
 assert.deepEqual(env.calls.creates,[ocr(deps)]);assert.equal(env.calls.pip.length,1);probeIs(env.calls,OCR_IMPORT_CODE,py(ocr(deps)));assert.deepEqual(old(deps,'ocr'),before);assert(!existsSync(journal(deps,'ocr')));assert.match(env.calls.logs.join('\n'),/E synthetic import failure/)
 const retry=bind({deps});assert.equal((await retry.ensureOcr()).status,'skipped');quiet(retry.calls);assert.deepEqual(old(deps,'ocr'),before);mark('s5','bad candidate rejected and previous bytes restored; retry')}
 // s6 bad OCR in dry-run; read only and explicit plan
 {const deps=mkDeps('s6','ocr'),before=snapshot(deps),env=bind({deps,dry:true,importOk:false});await env.ensureOcr()
 quiet(env.calls);assert.deepEqual(snapshot(deps),before);assert.match(env.calls.logs.join('\n'),/\[dry-run\]/);mark('s6','dry bad OCR unchanged')}
 const absentRoot=join(tmp,'empty-plugin');mkdirSync(absentRoot)
 // s7 missing package script never starts installation/probe
 {const deps=mkDeps('s7'),env=bind({deps,root:absentRoot});await assert.rejects(env.ensureOcr,/OCR 脚本缺失/)
 quiet(env.calls);assert.equal(env.calls.native.length,0);assert(!existsSync(ocr(deps)));mark('s7','missing OCR script refused before any child')}
 // s8 dry missing OCR script: no package probe, no write
 {const deps=mkDeps('s8','ocr'),before=snapshot(deps),env=bind({deps,root:absentRoot,dry:true});await env.ensureOcr()
 quiet(env.calls);assert.equal(env.calls.probe.length,0);assert.deepEqual(snapshot(deps),before);mark('s8','dry missing OCR script no import/no write')}
 // s9 force ASR warm target is actually replaced and rechecked; no warm short-circuit
 {const deps=mkDeps('s9','asr');writeFileSync(script(deps),'# synth');const before=old(deps),env=bind({deps,force:true});assert.equal((await env.ensureAsr()).status,'ok')
 assert.deepEqual(env.calls.creates,[asr(deps)]);assert.equal(env.calls.pip.length,1);probeIs(env.calls,ASR_IMPORT_CODE,py(asr(deps)));assert.equal(env.calls.probe.length,1);assert.notDeepEqual(old(deps),before);assert(!existsSync(journal(deps)));mark('s9','force fresh physical target and recheck')}
 // s10 pip failure no package import; no partial target; failure not a success
 {const deps=mkDeps('s10'),env=bind({deps,pipRc:1});await assert.rejects(env.ensureAsr,/安装 .*失败（rc=1/)
 assert.deepEqual(env.calls.creates,[asr(deps)]);assert.equal(env.calls.pip.length,1);assert.equal(env.calls.probe.length,0);assert(!existsSync(asr(deps)));assert(!existsSync(journal(deps)));mark('s10','pip rc failure and no import/partial target')}
 // s11 PROJ selects old runtime but installation must create DEPS and leave PROJ byte exact
 {const deps=mkDeps('s11'),proj=mkDeps('proj-s11','asr');writeFileSync(script(proj),'# synth');writeFileSync(join(deps,'deps-config.json'),JSON.stringify({proj}));const before=snapshot(proj),plan0=cfgPlan(deps),env=bind({deps})
 assert.equal(plan0.asr.python.selected,py(asr(proj)));assert.equal((await env.ensureAsr()).status,'ok');const plan1=cfgPlan(deps)
 assert.deepEqual(env.calls.creates,[plan1.install.asrVenv]);assert.equal(plan1.install.asrVenv,asr(deps));assert.equal(plan1.install.ocrVenv,ocr(deps));assert.equal(plan1.install.modelHome,join(deps,'.hf-home'));assert.equal(plan1.asr.python.selected,plan1.install.asrPython);assert.notEqual(plan0.asr.python.selected,plan1.install.asrPython);assert.deepEqual(snapshot(proj),before);mark('s11','managed target wins after installation; PROJ preserved')}
 // s12 old disposable filename policy explicitly retired: recover valid owned journal;
 // unrelated .old remains; unknown journal must NOT delete/overwrite anything.
 {const deps=mkDeps('s12','asr');writeFileSync(script(deps),'# synth');const before=old(deps),legacy=join(deps,'.venv-asr.old-20000101000000');mkdirSync(legacy);writeFileSync(join(legacy,'junk'),'keep');const junk=snapshot(legacy),j=journal(deps)
 mkdirSync(j);writeFileSync(join(j,'transaction.json'),JSON.stringify({schema:1,target:asr(deps)}));renameSync(asr(deps),join(j,'previous'));mkPy(asr(deps),'half candidate')
 const env=bind({deps});assert.equal((await env.ensureAsr()).status,'skipped');assert.deepEqual(old(deps),before);assert.deepEqual(snapshot(legacy),junk);assert(!existsSync(j));assert.equal(env.calls.creates.length,0);assert.equal(env.calls.pip.length,0)
 mkdirSync(j);writeFileSync(join(j,'transaction.json'),'unknown');const unknown=snapshot(deps),guard=bind({deps});await assert.rejects(guard.ensureAsr,/归属不明/);assert.deepEqual(snapshot(deps),unknown);quiet(guard.calls);mark('s12','owned transaction recovery, unowned .old preserved, unknown transaction refused')}
}catch(e){out.fatal=String(e?.stack||e).slice(0,2000);process.exitCode=1}
finally{rmSync(tmp,{recursive:true,force:true})}
process.stdout.write('C1962_FETCHDEPS_JSON='+JSON.stringify(out)+'\n')
