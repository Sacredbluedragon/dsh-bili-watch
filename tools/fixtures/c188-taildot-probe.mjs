/** C57/C98/C188: run the actual managed lifecycle module with real files and
 * controlled command outcomes. No Python/package/UV processes or network. */
import assert from 'node:assert/strict'
import { existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,renameSync,rmSync } from 'node:fs'
import { join,dirname,basename } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import vm from 'node:vm'
import { createVenvInstaller } from '../../lib/installer-venv.mjs'
import { pythonExecutable } from '../../lib/py-env-plan.mjs'
const mode=process.env.BW_VENV_PROBE_MODE||'taildot'
const root=mkdtempSync(join(tmpdir(),'bw-venv-contract-'))
const win=process.platform==='win32'
const out={mode,cases:[],fatal:null}
const good={code:0,out:'',err:''}, bad={code:1,out:'',err:'synthetic command failure'}
// Evaluate *the actual native naming port* with a fixed clock and real UUID
// primitive. This retains C188's no-hardcoded-name, no-tail-dot and true rename/delete anchors.
let now=1798561000000
const source=readFileSync(new URL('../../scripts/fetch-deps.mjs',import.meta.url),'utf8')
const factory=source.match(/^\s*unique:\s*(\(\)\s*=>[^\r\n]+),\s*$/m)?.[1]
function unique(){if(!factory)throw Error('实际安装绑定缺 unique 端口');return vm.runInNewContext(`(${factory})()`,{Date:{now:()=>now++},process:{pid:1234},randomUUID},{timeout:1000})}
function fixture(name,{force=false,bootstrap=false,importOk=true,old=false}={}){
  const deps=join(root,name),venv=join(deps,'.venv-asr'),py=pythonExecutable(venv,{win}),journal=`${venv}.installing`,backup=join(journal,'previous')
  mkdirSync(deps)
  const build=contents=>{mkdirSync(dirname(py),{recursive:true});writeFileSync(py,contents);writeFileSync(join(venv,'payload'),contents)}
  if(old)build('old-bytes')
  const calls=[],logs=[],renames=[],removed=[],observed=[]
  const kind=p=>{try{const st=lstatSync(p);return st.isDirectory()&&!st.isSymbolicLink()?'directory':'other'}catch(e){if(e.code==='ENOENT')return 'missing';throw e}}
  function record(cmd,args){calls.push({cmd,args:[...args]})}
  const p={kind,exists:existsSync,join,dirname,basename,mkdir:mkdirSync,
    rename:(a,b)=>{renameSync(a,b);renames.push([a,b]);if(b===backup)observed.push(readFileSync(join(b,'payload'),'utf8'))},
    remove:(path,recursive)=>{rmSync(path,{recursive,force:true});removed.push(path)},read:p=>readFileSync(p,'utf8'),writeExclusive:(p,s)=>writeFileSync(p,s,{flag:'wx'}),unique,
    plan:()=>({mode:'python',version:'3.12',uv:'',exe:'fixture-base',desc:'fixture'}),systemPython:()=>{throw Error('unexpected fallback')},uvPath:()=>'',
    run:(cmd,args)=>{record(cmd,args);assert.equal(cmd,py);const c=args.indexOf('-c');if(c>=0){const probe=args[c+1];if(probe.includes('sys.prefix'))return good;assert.equal(probe,'import faster_whisper');assert(args.includes('-B'));return importOk?good:{code:1,out:'',err:'ModuleNotFoundError: No module named faster_whisper'}}if(args.includes('ensurepip'))return bad;if(args.includes('pip')&&args.includes('--version'))return bootstrap?bad:good;throw Error(`unexpected run ${args}`)},
    runLogged:async(cmd,args)=>{record(cmd,args);if(cmd==='fixture-base'&&args.includes('venv')){assert.equal(args.at(-1),venv);build('new-bytes');return bootstrap&&!args.includes('--without-pip')?bad:good}if(cmd===py&&args.includes('install'))return good;throw Error(`unexpected runLogged ${cmd} ${args}`)},
    download:async(url,path)=>{calls.push({cmd:'download',args:[url,path]});assert.match(url,/^https:\/\/bootstrap\.pypa\.io\/get-pip\.py$/);throw Error('synthetic offline')},
    step:s=>logs.push(s),skip:s=>logs.push(s),print:s=>logs.push(s),error:s=>logs.push(s),log:s=>logs.push(s),clean:s=>s,
  }
  const installer=createVenvInstaller({deps,root,win,force,dry:false,proxy:'',index:'https://pypi.org/simple',explicitPython:false},p)
  const ensure=()=>installer.ensureVenv(venv,'faster_whisper',['faster-whisper==1.2.1'])
  return {deps,venv,py,journal,backup,ensure,logs,calls,renames,removed,observed}
}
const record=(name,fn)=>Promise.resolve().then(fn).then(()=>out.cases.push(name))
const closed=f=>assert(!existsSync(f.journal))
const imported=f=>f.calls.findIndex(c=>c.args.includes('import faster_whisper'))
const installed=f=>f.calls.findIndex(c=>c.args.includes('install')&&c.args.includes('faster-whisper==1.2.1'))
try{
  if(mode==='bootstrap'){
    await record('without-pip-and-offline-guidance',async()=>{
      const f=fixture('cold',{bootstrap:true});await assert.rejects(f.ensure(),/装不上 pip/)
      const a=f.calls;assert(a.some(c=>c.cmd==='fixture-base'&&c.args.includes('venv')&&!c.args.includes('--without-pip')));assert(a.some(c=>c.cmd==='fixture-base'&&c.args.includes('--without-pip')));assert(a.some(c=>c.args.includes('ensurepip')));assert(a.some(c=>c.cmd==='download'))
      const log=f.logs.join('\n');for(const anchor of ['取不到 get-pip.py','apt install python3-pip','dnf install python3-pip','brew install python','HTTPS_PROXY='])assert(log.includes(anchor),anchor)
      assert(!existsSync(f.venv));closed(f)
    })
    await record('real-backup-content-restored',async()=>{
      const f=fixture('old',{bootstrap:true,old:true,force:true});await assert.rejects(f.ensure(),/装不上 pip/)
      assert.deepEqual(f.observed,['old-bytes']);assert.equal(readFileSync(join(f.venv,'payload'),'utf8'),'old-bytes');assert(f.renames.some(([a,b])=>a===f.backup&&b===f.venv));closed(f)
    })
  }else if(mode==='import'){
    await record('pip-zero-import-red-cold',async()=>{
      const f=fixture('cold',{importOk:false});await assert.rejects(f.ensure(),/import.*复检失败/)
      assert(installed(f)>=0&&imported(f)>installed(f),'install and real exit import must both occur')
      const log=f.logs.join('\n');for(const anchor of ['装完了但 import faster_whisper 仍然失败','pip 返回 0 不算装成','排查：','ModuleNotFoundError'])assert(log.includes(anchor),anchor)
      assert(!existsSync(f.venv));closed(f)
    })
    await record('pip-zero-import-green-control',async()=>{
      const f=fixture('good');assert.equal((await f.ensure()).status,'ok');assert(installed(f)>=0&&imported(f)>installed(f));assert.equal(readFileSync(join(f.venv,'payload'),'utf8'),'new-bytes');closed(f)
    })
    await record('pip-zero-import-red-restores-old',async()=>{
      const f=fixture('old',{old:true,force:true,importOk:false});await assert.rejects(f.ensure(),/import.*复检失败/);assert(installed(f)>=0&&imported(f)>installed(f));assert.deepEqual(f.observed,['old-bytes']);assert.equal(readFileSync(join(f.venv,'payload'),'utf8'),'old-bytes');closed(f)
    })
  }else if(mode==='taildot'){
    await record('real-names-unique-portable-rename-delete',async()=>{
      const names=[]
      for(const n of ['a','b']){
        const f=fixture(n,{old:true,force:true});assert.equal((await f.ensure()).status,'ok');assert.deepEqual(f.observed,['old-bytes']);const pair=f.renames.find(([a,b])=>a===f.journal&&b.includes('.retired-'));assert(pair,'must really rename the transaction');const target=pair[1],leaf=basename(target);names.push(leaf)
        assert(/^\.venv-asr\.installing\.retired-1234-\d{13}-[a-f0-9-]{36}$/.test(leaf),leaf);assert(!leaf.endsWith('.'));assert(f.removed.includes(target)&&!existsSync(target),'actual retired path must be deletable');assert.equal(readFileSync(join(f.venv,'payload'),'utf8'),'new-bytes');closed(f)
      }
      assert.notEqual(names[0],names[1],'no hardcoded retirement name');out.names=names
    })
  }else throw Error('unknown probe mode')
}catch(e){out.fatal=String(e.stack||e).slice(0,1500)}
finally{rmSync(root,{recursive:true,force:true})}
process.stdout.write(JSON.stringify(out))