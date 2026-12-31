// Run with node tools/fixtures/k5-installer-check.mjs gpu (or proxy).
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { dirname, join, resolve, relative, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
const here=dirname(fileURLToPath(import.meta.url)), repo=resolve(here,'../..')
const suite=process.argv[2]
const windowsSuite = suite === 'gpu' || suite === 'proxy'
if (windowsSuite) assert.equal(process.platform,'win32','Windows fixture (other platforms are simulated)')
assert.ok(['gpu','proxy','cuda','ffmpeg','darwin','feedback'].includes(suite),'unknown installer fixture mode')
const sources=['scripts/fetch-deps.mjs',...fs.readdirSync(join(repo,'lib')).filter(n=>n.endsWith('.mjs')).map(n=>'lib/'+n)]
const wheels=['nvidia-cublas-cu12','nvidia-cudnn-cu12','nvidia-cuda-nvrtc-cu12']
const parentProxy='http://k5-parent.invalid:8', explicit='http://k5-user:k5-pass@k5-explicit.invalid:8'
// A synthetic parent makes preservation measurable without reading the user's proxy environment.
if (process.argv[3] !== '--isolated-parent') {
  const d = fs.mkdtempSync(join(os.tmpdir(),'k5-installer-parent-'))
  try {
    const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),suite,'--isolated-parent'],{
      cwd:d,env:{...(process.env.SystemRoot ? {SystemRoot:process.env.SystemRoot} : {}),TMPDIR:d,TEMP:d,TMP:d,HOME:d,USERPROFILE:d,PATH:d,HTTPS_PROXY:parentProxy},
      stdio:'inherit',timeout:120000,windowsHide:true})
    process.exitCode=child.status ?? 1
  } finally {
    assert.match(relative(os.tmpdir(),resolve(d)),/^k5-installer-parent-[A-Za-z0-9]+$/)
    fs.rmSync(d,{recursive:true,force:true})
  }
  process.exit(process.exitCode)
}
assert.equal(process.env.HTTPS_PROXY,parentProxy,'synthetic parent sentinel')
const hasGpuNames=s=>['cuBLAS','cuDNN','nvrtc'].every(n=>s.includes(n))
const snapshot=root=>{
  const list={}
  function visit(p){for (const entry of fs.readdirSync(p,{withFileTypes:true})){
    const f=join(p,entry.name)
    list[relative(root,f)]=entry.isDirectory()?'dir':createHash('sha256').update(fs.readFileSync(f)).digest('hex')
    if(entry.isDirectory()) visit(f)
  }}
  visit(root);return list
}
let count=0
function run(name,c,test){
  const root=fs.mkdtempSync(join(os.tmpdir(),'k5-installer-'))
  const write=(p,data='fixture')=>{fs.mkdirSync(dirname(p),{recursive:true});fs.writeFileSync(p,data,{flag:'wx'})}
  try {
    for(const src of sources) write(join(root,src),fs.readFileSync(join(repo,src)))
    const deps=join(root,'dep'),py=join(root,'bin','python'), home=join(root,'home'), temp=join(root,'temp')
    for(const p of [...(c.emptyDeps ? [] : [deps]),home,temp,join(root,'cwd')]) fs.mkdirSync(p,{recursive:true})
    write(py)
    const fakeUv = c.feedback === 'uv' || c.feedback === 'dll'
    if(fakeUv) write(join(root,'bin',(c.platform??'win32')==='win32'?'uv.EXE':'uv'))
    if(c.existing){write(join(deps,'_bili-asr.py'));write(join(deps,'.venv-asr',c.platform === 'darwin' || c.platform === 'linux' ? 'bin/python':'Scripts/python.exe'))}
    if(c.existingAll){write(join(root,'tools','ocr.py'),'# fixture');for(const f of ['ffmpeg','ffprobe','.venv-ocr/bin/python']) write(join(deps,f))}
    if(c.ffExisting){for(const f of ['ffmpeg','ffprobe']) write(join(deps,f))}
    const env={K5_ROOT:root,K5_CASE:JSON.stringify(c),K5_KEEP:'yes',K5_EXPLICIT:explicit,NO_PROXY:'localhost',HOME:home,
      USERPROFILE:home,DSH_HOME:join(root,'dsh'),BILI_WATCH_DEPS:deps,APPDATA:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,
      XDG_CACHE_HOME:temp,HF_HOME:temp,PIP_CACHE_DIR:temp,UV_CACHE_DIR:temp,TEMP:temp,TMP:temp,TMPDIR:temp,
      PATH:join(root,'bin'),SystemRoot:process.env.SystemRoot,ProgramFiles:join(root,'sys'),...(c.inherit?{HtTp_PrOxY:parentProxy,https_proxy:process.env.HTTPS_PROXY,
      AlL_PrOxY:parentProxy,BiLi_WaTcH_PrOxY:parentProxy,PiP_pRoXy:parentProxy}:{})}
    const parentBefore={...env}
    const before=c.dry?snapshot(root):null
    const args=[c.target||'asr',...(fakeUv ? [] : ['--python',py]),'--mirror',c.mirror||'global',...(c.flags||[]),...(c.dry?['--dry-run']:[])]
    const p=spawnSync(process.execPath,['--import',pathToFileURL(join(here,'k5-installer-guard.mjs')).href,join(root,sources[0]),...args],
      {cwd:join(root,'cwd'),env,encoding:'utf8',timeout:5000,windowsHide:true})
    const line=p.stderr?.split(/\r?\n/).find(s=>s.startsWith('K5='))
    assert.ok(line,name+': missing isolation audit (status '+p.status+')')
    const a=JSON.parse(line.slice(3)), out=p.stdout+p.stderr.split('\nK5=')[0]
    assert.ok(!a.events.some(e=>e.kind==='blocked'), name+': '+a.events.filter(e=>e.kind==='blocked').map(e=>e.label))
    if(c.dry) assert.deepEqual(snapshot(root),before,name+': persistent change')
    assert.deepEqual(env,parentBefore,name+': parent launch environment mutated')
    assert.equal(process.env.HTTPS_PROXY,parentProxy,name+': parent sentinel changed')
    assert.ok(!out.includes('k5-pass'),name+': credential leaked in installer output')
    assert.ok(!c.feedback || ![p.stdout,p.stderr].some(s=>s?.includes('FIXTURE-FEEDBACK-HEADER')), name+': fake header leaked in installer output')
    assert.equal(p.status,c.rc||0,name+': exit code; '+out.replaceAll(explicit,'<fixture>').replaceAll(parentProxy,'<fixture>').replaceAll(root,'<root>').slice(-1600))
    const receipt=(c.target==='ffmpeg'||c.feedback)&&!c.dry
      ? JSON.parse(fs.readFileSync(join(deps,'.install-result.json'),'utf8')).steps[c.target] : null
    test({out,deps,stderr:p.stderr.split('\nK5=')[0],receipt,a,of:k=>a.events.filter(e=>e.kind===k)})
    console.log('PASS '+name);count++
  } finally {
    const path=relative(os.tmpdir(),resolve(root))
    if(isAbsolute(path)||!/^k5-installer-[a-zA-Z0-9]+$/.test(path)) throw Error('invalid cleanup scope')
    fs.rmSync(root,{recursive:true,force:true})
  }
}
// Installer CLI and its per-item receipt are consumed by the user-facing panel.
if (suite === 'feedback') {
  const platform = process.platform === 'darwin' ? 'linux' : process.platform
  const common = { platform, existing:true, flags:['--no-proxy'], rc:1 }
  const feedbackCase = (name, c, test) => {
    try { run(name, c, test) } catch (e) {
      process.exitCode = 1
      console.error('FAIL ' + name + ': ' + e.message)
    }
  }
  feedbackCase('model-failure-keeps-independent-http-500',{...common,target:'model',feedback:'model'},({stderr,deps,receipt,of})=>{
    assert.equal(of('model').length,1)
    assert.equal(of('model')[0].modelEnv,true)
    assert.equal(receipt?.status,'failed')
    const leaf = fs.readFileSync(join(deps,'download.out.log'),'utf8')
    const summary = fs.readFileSync(join(deps,'download.log'),'utf8')
    assert.match(leaf,/Authorization: \[redacted\]/)
    assert.match(leaf,/^HfHubHTTPError: HTTP 500/m)
    assert.ok(![leaf,summary,JSON.stringify(receipt)].some(s=>s.includes('FIXTURE-FEEDBACK-HEADER')),'fake header leaked to a persisted surface')
    assert.match(receipt.note,/HfHubHTTPError: HTTP 500/,'short failure receipt must keep independent diagnosis, not only the log')
    assert.match(stderr,/HfHubHTTPError: HTTP 500/,'terminal failure must retain independent diagnosis')
  })
  feedbackCase('cuda-uv-failure-does-not-probe',{...common,target:'cuda',feedback:'uv'},({stderr,receipt,of})=>{
    assert.equal(of('uv-pip').length,1)
    assert.deepEqual(of('uv-pip')[0].wheels,wheels)
    assert.equal(of('prefix').length,1)
    assert.equal(of('pip-check').length,2,'initial check and failed bootstrap check')
    assert.equal(of('ensurepip').length,1)
    assert.equal(of('curl').length,1,'controlled get-pip fallback failure')
    assert.equal(of('pip').length,0,'no pip install after failed bootstrap')
    assert.equal(of('load').length,0)
    assert.equal(receipt?.status,'failed')
    for(const result of [receipt.note,stderr]) {
      assert.match(result,/GPU 运行库安装命令失败.*退出码 7.*fixture uv write failure/)
      assert.doesNotMatch(result,/加载探测未通过/)
    }
  })
  feedbackCase('cuda-successful-command-but-dll-failure',{...common,target:'cuda',feedback:'dll'},({stderr,receipt,a,of})=>{
    assert.equal(of('uv-pip').length,1)
    assert.deepEqual(of('uv-pip')[0].wheels,wheels)
    assert.equal(of('prefix').length,1);assert.equal(of('pip-check').length,1)
    assert.equal(of('ensurepip').length+of('curl').length,0)
    assert.equal(of('load').length,1)
    assert.ok(a.events.indexOf(of('load')[0])>a.events.indexOf(of('uv-pip')[0]))
    assert.equal(receipt?.status,'failed')
    assert.equal(receipt.probe?.ok,false)
    for(const result of [receipt.note,stderr]) {
      assert.match(result,/安装命令已完成.*加载探测未通过.*fixture DLL load failure/)
      assert.doesNotMatch(result,/安装命令失败/)
    }
  })
}

// Short cross-platform entry points; gpu/proxy retain their original Windows suite scope.
if (suite === 'cuda') {
  const platform = process.platform === 'darwin' ? 'linux' : process.platform
  run('cuda-three-wheels-and-load',{target:'cuda',platform,existing:true,flags:['--no-proxy']},({a,of})=>{
    assert.equal(of('prefix').length,1);assert.equal(of('pip-check').length,1)
    assert.equal(of('pip').length,1);assert.deepEqual(of('pip')[0].wheels,wheels,'CUDA pip argv must contain all three wheels')
    assert.ok(a.events.indexOf(of('prefix')[0])<a.events.indexOf(of('pip-check')[0])&&a.events.indexOf(of('pip-check')[0])<a.events.indexOf(of('pip')[0]),'managed prefix and pip check precede install')
    assert.equal(of('load').length,1);assert.ok(a.events.indexOf(of('load')[0])>a.events.indexOf(of('pip')[0]),'load after install')
  })
  run('cuda-missing-asr',{target:'cuda',platform,rc:1,flags:['--no-proxy']},({out,of})=>{
    assert.match(out,/先跑 node scripts\/fetch-deps\.mjs asr/);assert.equal(of('pip').length,0)
  })
}
if (suite === 'ffmpeg') {
  for (const verRc of [0,19]) run('existing-version-'+verRc,{target:'ffmpeg',platform:'darwin',ffExisting:true,verRc,flags:['--no-proxy'],rc:verRc?1:0},({out,receipt,of})=>{
    assert.deepEqual(of('version').slice(0,2).map(e=>e.tool),['ffmpeg','ffprobe']);assert.equal(receipt.status,verRc?'guide':'skipped')
    if(verRc){assert.match(out,/ffmpeg=fixture-loader-error/);assert.doesNotMatch(out,/ffmpeg=fixture-version/)}
    else assert.equal(receipt.ffmpeg.version,'fixture-version')
  })
  for (const verRc of [0,19]) run('post-install-version-'+verRc,{target:'ffmpeg',platform:'linux',archive:true,verRc,flags:['--no-proxy'],rc:verRc?1:0},({stderr,receipt,of})=>{
    assert.equal(of('archive-list').length,1);assert.equal(of('unpack').length,1);assert.equal(of('version')[0]?.tool,'ffmpeg')
    if(verRc){assert.match(stderr,/ffmpeg -version 跑不起来（rc=19/);assert.notEqual(receipt.status,'ok')}
    else {assert.equal(receipt.status,'ok');assert.equal(receipt.ffmpeg.version,'fixture-version')}
  })
  run('archive-missing-ffprobe',{target:'ffmpeg',platform:'linux',archive:true,missing:true,flags:['--no-proxy'],rc:1},({stderr,of})=>{
    assert.match(stderr,/归档里没有 ffprobe/);assert.match(stderr,/item-9(?:\r?\n|$)/);assert.doesNotMatch(stderr,/item-10(?:\r?\n|$)/);assert.equal(of('unpack').length,0)
  })
}
if (suite === 'darwin') {
  const mac={platform:'darwin',dry:true,flags:['--gpu','yes','--no-proxy']}
  run('direct-refusal',{...mac,target:'cuda',emptyDeps:true,rc:2},({out,a})=>{
    assert.match(out,/不适用：macOS/);assert.match(out,/未执行任何安装/);assert.doesNotMatch(out,/nvidia-|pip install/);assert.equal(a.events.length,0)
  })
  for(const existing of [false,true]) run('all-'+(existing?'existing':'empty'),{...mac,target:'all',existing,existingAll:existing,emptyDeps:!existing},({out,of,deps})=>{
    if(existing){
      assert.ok(out.includes(join(deps,'ffmpeg')+' -version'),'FFmpeg managed-file check missing')
      assert.deepEqual(of('prefix').map(e=>e.venv),['.venv-asr','.venv-ocr'],'existing managed ASR/OCR prefix probes')
      assert.deepEqual(of('import').map(e=>e.venv),['.venv-asr','.venv-ocr'],'existing ASR/OCR imports')
    } else {
      assert.match(out,/brew install ffmpeg/,'FFmpeg plan missing')
      assert.match(out,/\[dry-run\][^\r\n]*\.venv-asr[^\r\n]*pip install[^\r\n]*faster-whisper/,'ASR pip plan missing')
      assert.match(out,/\[dry-run\][^\r\n]*\.venv-ocr[^\r\n]*pip install[^\r\n]*rapidocr/,'OCR pip plan missing')
    }
    assert.match(out,/不装 GPU 运行库：macOS/);assert.doesNotMatch(out,/nvidia-(?:cublas|cudnn|cuda-nvrtc)/)
    for(const kind of ['curl','pip','model','gpu','load','ask'])assert.equal(of(kind).length,0)
  })
}
if(suite==='gpu'){
  const rows=[
    ['asr-yes','asr','yes',false,'install'],['asr-no','asr','no',true,'skip'],
    ['default-asr-tty','asr',null,true,'ask'],['default-asr-headless','asr',null,false,'skip'],
    ['all-yes','all','yes',false,'install'],['all-ask-tty','all','ask',true,'skip'],['all-no','all','no',false,'skip'],
    ['linux-ask','asr','ask',true,'ask','linux'],['reuse-yes','asr','yes',true,'install','win32',true]]
  for(const [name,target,gpu,tty,action,platform,existing] of rows){
    run('plan-'+name,{target,tty,platform,existing,dry:true,flags:['--no-proxy',...(gpu?['--gpu',gpu]:[])]},({out,of})=>{
      const line=out.split('\n').find(s=>s.includes('[dry-run]') && s.includes('GPU 运行库'))
      assert.ok(line && hasGpuNames(line),name+': plan must name all three libraries')
      assert.ok(action==='install'?/硬件.*直接安装.*不询问/.test(line):action==='ask'?/硬件.*询问.*同意才安装/.test(line):/跳过.*不询问/.test(line),name+': GPU action')
      for(const k of ['gpu','which:nvidia-smi','ask','pip']) assert.equal(of(k).length,0)
      if(existing) assert.ok(of('import').length)
    })
  }
  for(const [name,flags,tty,answer,hardware,install,ask] of [
    ['yes',['--gpu','yes'],false,'',true,1,0],['no',['--gpu','no'],true,'',true,0,0],
    ['headless',[],false,'',true,0,0],['accept',[],true,'yes',true,1,1],['decline',[],true,'n',true,0,1],
    ['ineligible-yes',['--gpu','yes'],true,'yes',false,0,0],['ineligible-ask',[],true,'yes',false,0,0]]){
    run('execution-'+name,{existing:true,tty,answer,hardware,flags:['--no-proxy',...flags]},({of,out})=>{
      assert.equal(of('import').length,1);assert.equal(of('gpu').length,1);assert.equal(of('ask').length,ask)
      assert.equal(of('pip').length,install);if(install)assert.deepEqual(of('pip')[0].wheels,wheels)
      if(ask)assert.ok(out.split('\n').some(l=>l.includes('要不要装')&&hasGpuNames(l)))
    })
  }
  run('direct-cuda-ignores-gpu-no',{target:'cuda',existing:true,flags:['--gpu','no','--no-proxy']},({of})=>{
    assert.equal(of('ask').length+of('gpu').length,0);assert.deepEqual(of('pip')[0].wheels,wheels)
  })
  run('direct-cuda-plan',{target:'cuda',dry:true,existing:true,flags:['--no-proxy']},({out,of})=>{
    assert.ok(out.includes(wheels.join(' ')));assert.equal(of('pip').length+of('gpu').length,0)
  })
  run('direct-cuda-missing',{target:'cuda',dry:true,rc:1,flags:['--no-proxy']},({out})=>assert.ok(out.includes('还没装 ASR 环境')))
  run('mac-direct',{target:'cuda',dry:true,platform:'darwin',rc:2},({out,a})=>{assert.match(out,/不适用：macOS/);assert.equal(a.events.length,0)})
  run('mac-all',{target:'all',dry:true,platform:'darwin',flags:['--gpu','yes','--no-proxy']},({out,of})=>{
    assert.match(out,/不装 GPU 运行库：macOS/);assert.ok(!out.includes(wheels[0]));assert.equal(of('gpu').length,0)
    for(const s of ['brew install ffmpeg','yt-dlp_macos','faster-whisper==','rapidocr-onnxruntime','snapshot_download'])assert.ok(out.includes(s),s)
  })
}
if (suite==='proxy') {
  const allKeys=['ALL_PROXY','BILI_WATCH_PROXY','HTTPS_PROXY','HTTP_PROXY','PIP_PROXY'].sort()
  for (const mode of ['off','auto','explicit']) {
    const flags=mode==='off'?['--proxy',explicit,'--no-proxy']:mode==='explicit'?['--proxy',explicit]:[]
    for (const [id,target,dry,rc] of [['plan','ytdlp',true,0],['curl','ytdlp',false,1],['pip','cuda',false,0],['model','model',false,1]]) {
      run(mode+'-'+id,{flags,target,dry,rc,mirror:'cn',existing:true,inherit:true},({out,of,a})=>{
        assert.deepEqual(a.initial,allKeys);assert.deepEqual(a.final,mode==='off'?[]:allKeys)
        assert.equal(of('reg').length,0)
        const kind=id==='plan'?'python':id
        assert.equal(of(kind).length,1)
        for(const e of a.events){
          assert.deepEqual(e.keys,mode==='off'?[]:allKeys)
          assert.equal(e.keep,true)
          assert.equal(e.explicitHttp,mode==='explicit')
        }
        if(id==='plan'){
          const line=out.split('\n').find(l=>l.includes('[dry-run] curl '))
          assert.ok(line?.includes('gh-proxy.com/'),'mirror independent of proxy setting')
          assert.equal(line.includes('--proxy'),mode!=='off')
          assert.equal(of('curl').length,0)
        } else {
          const e=of(kind)[0]
          assert.equal(e.arg,id!=='model' && mode!=='off')
          assert.equal(e.explicitArg,id!=='model' && mode==='explicit')
          if(id==='model') assert.equal(e.modelEnv,true)
        }
      })
    }
  }
  for (const off of [true,false]) run(off?'no-system-lookup':'auto-system-lookup',{
    flags:off?['--no-proxy']:[],target:'ytdlp',dry:true},({of})=>{
    assert.equal(of('reg').length,off?0:1);assert.equal(of('python').length,1)
  })
}
console.log(suite+': '+count+' isolated cases passed')
