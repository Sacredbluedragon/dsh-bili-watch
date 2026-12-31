import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawn,spawnSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {createSyncRunner,createToolSelector,curlArguments,createInstallReporter} from '../../lib/installer-native.mjs'
import {depsLockFile} from '../../lib/plugin-paths.mjs'
const cli=fileURLToPath(new URL('../../scripts/fetch-deps.mjs',import.meta.url))
test('native real child retains exit, partial stdout/stderr, timeout',()=>{
 const run=createSyncRunner(spawnSync,()=>process.env)
 const ok=run(process.execPath,['-e','console.log("real-ok")']);assert.equal(ok.code,0);assert.equal(ok.out,'real-ok')
 const fail=run(process.execPath,['-e','console.log("partial-out");console.error("partial-err");process.exit(19)'])
 assert.equal(fail.code,19);assert.equal(fail.out,'partial-out');assert.equal(fail.err,'partial-err')
 const timeout=run(process.execPath,['-e','console.log("start");setInterval(()=>{},100)'],{timeout:400})
 assert.equal(timeout.code,-1);assert.equal(timeout.out,'start');assert.equal(timeout.error.code,'ETIMEDOUT')
 assert.match(timeout.err,/400 ms/)
})
test('actual entry where/dry, live exclusion, cancellation and retry',async()=>{
 const root=mkdtempSync(join(tmpdir(),'installer-lock-contract-'))
 const deps=join(root,'deps'),home=join(root,'home'),temp=join(root,'temp')
 mkdirSync(deps);mkdirSync(home);mkdirSync(temp)
 const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',DSH_HOME:home,BILI_WATCH_DEPS:deps,USERPROFILE:home,HOME:home,APPDATA:home,LOCALAPPDATA:home,TEMP:temp,TMP:temp}
 const lock=depsLockFile({env,home})
 const call=(...args)=>spawnSync(process.execPath,[cli,...args],{env,cwd:root,encoding:'utf8',timeout:10000,windowsHide:true})
 let child
 try{
  const where=call('where');assert.equal(where.status,0);assert.equal(where.stdout.trim(),deps)
  const dry=call('ytdlp','--dry-run','--no-proxy','--mirror','global');assert.equal(dry.status,0,dry.stderr);assert.deepEqual(readdirSync(deps),[]);assert(!existsSync(lock))
  child=spawn(process.execPath,[cli,'lockcheck','--hold=8000'],{env,cwd:root,windowsHide:true,stdio:'ignore'})
  const finished=once(child,'exit')
  for(let n=0;n<100&&!existsSync(lock);n++)await delay(25)
  assert.equal(JSON.parse(readFileSync(lock,'utf8')).pid,child.pid)
  const busy=call('lockcheck');assert.equal(busy.status,3,busy.stderr);assert.match(busy.stderr,new RegExp('pid='+child.pid))
  const peek=call('lockcheck','--dry-run');assert.equal(peek.status,0);assert.equal(JSON.parse(readFileSync(lock,'utf8')).pid,child.pid)
  assert(child.kill());await finished;child=null
  assert(existsSync(lock),'forced termination left prior owned lock')
  const retry=call('lockcheck');assert.equal(retry.status,0,retry.stderr);assert.match(retry.stdout,/残留/);assert(!existsSync(lock))
  writeFileSync(lock,JSON.stringify({pid:0}))
  const corrupt=call('lockcheck');assert.equal(corrupt.status,0,corrupt.stderr);assert.match(corrupt.stdout,/损坏/);assert(!existsSync(lock))
  assert.deepEqual(readdirSync(deps),[])
 }finally{if(child&&child.exitCode===null){child.kill();await once(child,'exit')}rmSync(root,{recursive:true,force:true})}
})
test('Windows system tools and proxy choice keep native argument boundary',()=>{
 const calls=[]
 const tools=createToolSelector(true,{SystemRoot:'X:/System'},{join:(...x)=>x.join('/'),exists:p=>p.endsWith('curl.exe'),run:(cmd,args)=>{calls.push([cmd,args]);return {code:0,out:cmd==='where'?'first\nsecond':args.at(-1)==='ProxyEnable'?'ProxyEnable REG_DWORD 0x1':'ProxyServer REG_SZ 127.0.0.1:7890'}}})
 assert.deepEqual(tools.whichAll('python'),['first','second']);assert.equal(tools.wininetProxy(),'127.0.0.1:7890')
 assert.equal(tools.curlBin(),'X:/System/System32/curl.exe');assert.throws(tools.tarBin,/bsdtar/);assert.deepEqual(curlArguments('http://127.0.0.1:7890').slice(-2),['--proxy','http://127.0.0.1:7890'])
 assert(curlArguments('').includes('=https'))
})

test('reporter does not turn historical success or failed terminal into new success',()=>{
 const lines=[];let versions=0
 const report=createInstallReporter('ocr',{log:s=>lines.push(s),warn:s=>lines.push(s),print:s=>lines.push(s),recordVersions:()=>versions++})
 report.event({kind:'start',id:'ocr'});report.event({kind:'failed',id:'ocr',note:'partial'})
 assert.equal(report.finish({failed:1,exitCode:1}),1);assert.equal(versions,0)
 assert(lines.some(s=>s.includes('partial')));assert(!lines.some(s=>s.startsWith('完成。')))
 assert.equal(report.finish({failed:0,exitCode:0}),0);assert.equal(versions,1)
})

test('installer argv: syntax before help, all remains the no-argument default',async()=>{
 const {parseSession}=await import('../../lib/installer-session.mjs')
 const parse=(args,env={},cuda=true)=>parseSession(args,env,cuda)
 const session=args=>{const r=parse(args);assert(r.ok&&r.session);return r.session}
 assert.equal(session([]).target,'all');assert.equal(session([]).dry,false)
 for(const a of [['-h'],['--help'],['--target','ocr','--help'],['--mirror=cn','-h','where'],['--proxy','http://example.test','--help']]){
   const r=parse(a);assert(r.ok&&r.help&&!r.session);assert.match(r.messages.join('\n'),/fetch-deps\.mjs ytdlp/)
 }
 for(const a of [['--hepl'],['-x'],['what'],['--target'],['--target='],['--python','-h'],['--mirror','--help'],['--proxy='],['--hold','NaN'],['--dry-run=yes'],['ocr','ytdlp'],['ocr','--target=all','--help'],['--target=asr','--target','ocr'],['--mirror=invalid','-h'],['--gpu=invalid','-h'],['--help','--oops']]){
   const r=parse(a);assert(!r.ok&&!r.session&&r.messages.length>0,a.join(' '))
 }
 const s=session(['--mirror','cn','--python','D:/has spaces/python.exe','--proxy=http://host:123','--target=ocr','--dry-run','--verify-hash','--gpu','no'])
 assert.deepEqual([s.target,s.mirror,s.pythonArg,s.proxyArg,s.dry,s.verifyHash,s.gpu],['ocr','cn','D:/has spaces/python.exe','http://host:123',true,true,'no'])
 assert.equal(session(['--mirror','global','ytdlp']).target,'ytdlp')
 assert.equal(session(['--mirror','global']).target,'all')
 assert.equal(session(['lockcheck','--hold=1500']).holdMs,1500)
 assert.equal(session(['--target=ocr','ocr']).target,'ocr')
 assert.equal(session(['--mirror=global','--mirror','cn','ocr']).mirror,'cn')
 assert.equal(parse(['cuda','--help'],{},false).help,true)
 assert.equal(parse(['cuda'],{},false).ok,false)
 const runId='12345678-1234-1234-1234-123456789abc'
 const host=parse(['all','--gpu=no','--no-proxy'],{BILI_WATCH_INSTALL_RUN_ID:runId,BILI_WATCH_INSTALL_STEPS:'ytdlp,ocr'})
 assert.equal(host.session.installRunId,runId);assert.deepEqual(host.session.steps,['ytdlp','ocr'])
 const secret='dummy_private_marker'
 for(const a of [['--proxy','http://'+secret+'@example.test','--help'],['--typo='+secret],['--mirror='+secret],['--target='+secret]]){
   assert(!parse(a).messages.join(' ').includes(secret))
 }
})
