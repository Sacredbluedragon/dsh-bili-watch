import {ProbeCache,interpretImport,importResult,observeGpu} from '../../lib/host-probes.mjs'
import {downloadConflict} from '../../lib/download-action.mjs'
import {beforeRecheck} from '../../lib/host-download-store.mjs'
import {createRuntimeProbes} from '../../lib/host-runtime-probes.mjs'
// 0.4.6 自审（2026-11-03 第二轮，DSH 22:36 派单）：审的是**上一轮那四条改动自己会怎么坏**。
//
// 用法：node tools/fixtures/deps-review-probe.mjs <E|F|G|H>
//   退出码 0 = PASS；1 = 红；2 = 探针自身失效（切不出函数体 / 沙箱崩了），不当 PASS
//
//   E  probeGpu 的「没卡」判定：ENOENT 只说明 PATH 里没这个命令，不等于没卡。
//      判据三条：绝对路径兜底能认到卡、已有运行库时不谎称无卡、真没卡真没库时才早退。
//      改坏方式：把 nvidiaSmiCands 的绝对路径去掉、或删掉 cudaLibsBytes 那段判断，本节必红。
//   F  手点「刷新」必须跳过缓存：gpuCacheHit 的 fresh 分支 + pyProbe 的 opts.fresh。
//      改坏方式：gpuCacheHit 忽略 fresh、或 pyProbe 仍无条件吃缓存，本节必红。
//   G  cuda 装完必须先作废 GPU 缓存再复查（否则红点要挂满 5 分钟、日志还写一行假失败）。
//      改坏方式：删掉 beforeRecheck 里的 resetGpu 调用，本节必红。
//   H  两个精确边界：dropImportCacheUnder 的键匹配、downloadConflict 的互斥对称性。
//      改坏方式：前缀判断去掉 `|`、或让 all 与单项只单向互斥，本节必红。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pyEnvPlan, pythonExecutable, resolveProjRoot } from '../../lib/py-env-plan.mjs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { panelBundleExports } from './panel-bundle-exports.mjs'
import { dependencyPanelSnapshot } from '../../lib/dependency-panel.mjs'
import { classifyCudaState, CUDA_STATES, cudaRowFacts } from '../../lib/cuda-dep.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const section = (process.argv[2] || '').toUpperCase()

function broken(msg) {
  console.error('PROBE-BROKEN: ' + msg)
  process.exit(2)
}
function sliceFn(src, sig) {
  src = src.replace(/\r\n/g, '\n')
  const start = src.indexOf(sig)
  if (start < 0) broken('没找到定义 ' + sig)
  const end = src.indexOf('\n}\n', start)
  if (end < 0) broken(sig + ' 没有行首 } 收尾（切法失效）')
  const body = src.slice(start, end + 3)
  if (body.split('\n')[0].indexOf(sig.slice(0, sig.indexOf('('))) < 0) broken('切出来的不是 ' + sig)
  return body
}
function newCtx(extra) {
  // C227-B：同 deps-guards-probe，补真平台别名，别用恒 true 的假桩把平台分支测没了。
  const ctx = { downloadConflict,process, isWin: () => process.platform === 'win32', isMac: () => process.platform === 'darwin', hostPlatform: () => process.platform, cudaRuntimeSupported: () => true, classifyCudaState, CUDA_STATES, cudaRowFacts, console, Date, JSON, Math, Number, String, Array, Object, Set, Promise, setTimeout, clearTimeout, ...extra }
  ctx.globalThis = ctx
  return ctx
}
const fails = []
function must(cond, msg) {
  if (!cond) fails.push(msg)
}
function report(passMsg) {
  if (fails.length) {
    console.log('FAIL: ' + fails.join('；'))
    process.exit(1)
  }
  console.log('PASS: ' + passMsg)
  process.exit(0)
}

const src = readFileSync(join(root, 'index.js'), 'utf8')

if (section === 'E') {
  // 运行的是 index.js 的真实探测及其 pyEnv 薄接线；模拟的只有系统观察和外部命令结果。
  const code = [
    'function nvidiaSmiCands() {', 'async function probeNvidiaSmi() {', 'async function probeGpu() {',
    'function projDir() {', 'function pyEnv() {', 'function venvAsr() {',
  ].map((sig) => {
    // 这三层转发是单行定义，不能让旧的「行首 }」切法连带吞掉下一个函数。
    if (/function (projDir|pyEnv|venvAsr)\(/.test(sig)) {
      const line = src.split(/\r?\n/).find((s) => s.startsWith(sig) && s.endsWith('}'))
      if (!line) broken('E 找不到单行定义 ' + sig)
      return line
    }
    return sliceFn(src, sig)
  }).join('\n')
  const box = mkdtempSync(join(tmpdir(), 'bw-c147-'))
  const deps = join(box, 'deps'), proj = join(box, 'proj'), system = join(box, 'sys')
  const py = pythonExecutable(join(deps, '.venv-asr'), { win: true })
  const script = join(proj, '_bili-asr.py')
  const smi = join(system, 'System32', 'nvidia-smi.exe')
  const run = async (mode) => {
    const hasLibs = mode === 'libs' || mode === 'libs-nodll'
    const calls = [], disk = []
    const noCommand = { ok: false, stdout: '', err: { code: 'ENOENT' } }
    const ctx = newCtx({
      process: { env: { SystemRoot: system, BILI_WATCH_PROJ: proj } },
      isWin: () => true, cudaRuntimeSupported: () => mode !== 'unsupported',
      pyEnvPlan, resolveProjRoot, depsCfg: () => ({}), join, DEPS: deps, HERE: box,
      existsSync,
      GPU_PROBE_TIMEOUT_MS: 1000,
      cudaLibsBytes: () => { disk.push('runtime-libs'); return hasLibs ? 1300 * 1048576 : 0 },
      probeWhy: () => '模拟命令未通过',
      execFileP: async (cmd, args) => {
        calls.push([cmd, Array.from(args)])
        if (cmd === 'nvidia-smi' && args[0] === '-L') return noCommand
        if (cmd === smi && args[0] === '-L') {
          return mode === 'abs' ? { ok: true, stdout: 'GPU 0: NVIDIA Test GPU (UUID: fixture)\n' } : noCommand
        }
        if (cmd === py && args[0] === '-c' && args[1].includes('find_spec')) return { ok: hasLibs }
        if (cmd === py && args[0] === script && args[1] === '--probe-gpu') {
          return { ok: mode === 'libs', err: { code: 1 } }
        }
        // 不把错传路径或参数当成功。记录后返回失败，交给下面的实际 argv 断言报红。
        return noCommand
      },
    })
    try {
      const ret = await vm.runInNewContext(`${code}\nprobeGpu()`, ctx, { timeout: 8000 })
      if (!ret?.val) throw Error('probeGpu 没返回 { val }（mode=' + mode + '）')
      return { ...ret, calls, disk }
    } catch (e) {
      throw new Error('沙箱 E/' + mode + ' 抛了：' + e.message, { cause: e })
    }
  }
  const allowed = (v, ok, missing) => {
    const facts = cudaRowFacts(v)
    return facts.ok === ok && facts.missing === missing && facts.installable === true
  }
  const checkLoad = ({calls}, label) => {
    must(calls.some(([cmd, args]) => cmd === py && args[0] === '-c' && args[1]?.includes('find_spec')),
      label + ' 没有用 ASR venv 探 nvidia 包')
    must(calls.some(([cmd, args]) => cmd === py && args[0] === script && args[1] === '--probe-gpu'),
      label + ' 没有把选中的 PROJ ASR 脚本传给 --probe-gpu')
  }
  let harnessError = null
  try {
    mkdirSync(proj)
    mkdirSync(dirname(py), { recursive: true })
    writeFileSync(py, 'fixture marker, not an executable\n')
    writeFileSync(script, '# fixture marker, never executed\n')
    const abs = await run('abs')
    must(JSON.stringify(abs.calls.slice(0, 2)) === JSON.stringify([['nvidia-smi', ['-L']], [smi, ['-L']]]),
      '①绝对路径兜底：应先试 PATH 再试模拟 System32')
    must(abs.val.deviceCount === 1 && abs.val.state === CUDA_STATES.MISSING && abs.val.noCard === false,
      '①绝对路径兜底：应认一张卡并判缺库，实际 ' + JSON.stringify(abs.val))
    must(allowed(abs.val, false, true), '①missing 应可安装且计缺')

    const libs = await run('libs')
    checkLoad(libs, '②有库可加载')
    must(libs.disk.length === 1 && libs.val.state === CUDA_STATES.READY && libs.val.dllReady === true && libs.val.noCard === false,
      '②有库且加载通过应为 ready，实际 ' + JSON.stringify(libs.val))
    must(!/本机无 NVIDIA 显卡/.test(libs.val.note) && allowed(libs.val, true, false), '②ready 提示或行状态不正确')

    const blind = await run('libs-nodll')
    checkLoad(blind, '③有库但加载探测异常')
    must(blind.val.state === CUDA_STATES.UNKNOWN && blind.val.unknown === true && blind.val.noCard === false,
      '③有库但显卡/加载情况未证实，应为 unknown，实际 ' + JSON.stringify(blind.val))
    must(/无法确认显卡/.test(blind.val.note) && !/加载失败|本机无 NVIDIA 显卡/.test(blind.val.note) && allowed(blind.val, false, false),
      '③显卡/加载情况未证实不能误报为加载失败或没有显卡，仍可手动安装')

    const none = await run('none')
    must(none.val.state === CUDA_STATES.NOT_DETECTED && none.val.noCard === false && none.confident === true,
      '④无可用探测且没库，应为未检出而非物理无卡，实际 ' + JSON.stringify(none.val))
    must(none.calls.length === 2 && none.calls.every(([cmd]) => cmd === 'nvidia-smi' || cmd === smi),
      '④未检出应早退（只试 PATH/绝对路径），不能启动 Python')
    must(/无法确认/.test(none.val.note) && !/本机无 NVIDIA 显卡|加载失败/.test(none.val.note) && allowed(none.val, false, false),
      '④未检出提示/行状态不正确')

    const unsupported = await run('unsupported')
    const facts = cudaRowFacts(unsupported.val)
    must(unsupported.val.state === CUDA_STATES.NOT_APPLICABLE && unsupported.val.noCard === false &&
      unsupported.calls.length === 0 && unsupported.disk.length === 0 && !facts.installable && !facts.missing && /CPU/.test(unsupported.val.note),
      '⑤模拟不支持的平台：应不适用、不探测，不显示安装或缺项，并说明 CPU 路径')
  } catch (e) {
    harnessError = e
  } finally { rmSync(box, { recursive: true, force: true }) }
  if (harnessError) broken(harnessError.message)
  report('模拟 Windows 四态和不支持平台：绝对路径兜底、PROJ 脚本探加载、早退及状态提示均实测')
}


if (section === 'F') {
  let now=1000,pyCalls=0,gpuCalls=0
  const savedNow=Date.now
  let r
  try{
    Date.now=()=>now
    const probes=createRuntimeProbes({
      execFileP:async(file,args)=>{if(args[0]==='-L'){gpuCalls++;return {ok:true,stdout:'GPU 0: synthetic'}}
        pyCalls++;return {ok:false,err:{stderr:'ImportError: no module'}}},
      isWin:()=>true,cudaRuntimeSupported:()=>true,existsSync:()=>false,statSync:()=>({mtimeMs:1}),dirname,join,
      readdirSync:()=>[],readEntries:()=>[],dirStat:()=>({bytes:0})
    })
    const plan={asr:{python:{found:false,selected:''},script:{selected:''}}}
    const empty=await probes.gpuStatus(plan,{},false),hot=await probes.gpuStatus(plan,{},false)
    const fresh=await probes.gpuStatus(plan,{},true)
    now+=600000
    const cold=await probes.gpuStatus(plan,{},false)
    const r1=await probes.pyProbe('/py.exe','import x'),r2=await probes.pyProbe('/py.exe','import x'),r3=await probes.pyProbe('/py.exe','import x',true)
    must(gpuCalls===3,'GPU 首探、fresh、过期应真探 3 次，实际 '+gpuCalls)
    r={hitFreshOff:hot.cached===true,hitFreshOn:fresh.cached===true,hitCold:cold.cached===true,
       hitEmpty:empty.cached===true,firstCached:r1.cached===true,secondCached:r2.cached===true,
       thirdCached:r3.cached===true,calls:pyCalls}
  }finally{Date.now=savedNow}
  if (!r) broken('没拿到结果 F')
  must(r.hitFreshOff === true, 'F/GPU：没传 fresh 且缓存未过期时应命中，实际 ' + r.hitFreshOff)
  must(r.hitFreshOn === false, 'F/GPU：传了 fresh 就必须跳过缓存，实际 ' + r.hitFreshOn)
  must(r.hitCold === false, 'F/GPU：缓存过期时应重探，实际 ' + r.hitCold)
  must(r.hitEmpty === false, 'F/GPU：没有 val 时不算命中，实际 ' + r.hitEmpty)
  must(r.firstCached === false, 'F/探针：第一次必须真跑，实际 cached=' + r.firstCached)
  must(r.secondCached === true, 'F/探针：第二次应命中缓存，实际 cached=' + r.secondCached)
  must(r.thirdCached === false, 'F/探针：传 fresh 时必须绕过缓存，实际 cached=' + r.thirdCached)
  must(r.calls === 2, 'F/探针：整个过程只该真跑 2 次，实际 ' + r.calls + ' 次')

  report('手点刷新跳过两类缓存：gpuCacheHit 的 fresh 分支与 pyProbe 的 fresh 生效，轮询路径仍吃缓存')
}

if (section === 'G') {
  const ctx = newCtx({beforeRecheck})
  const stub = `
    let __reset = 0
    const hooks = { resetGpu: () => { __reset++ } }
    beforeRecheck('cuda', hooks)
    const afterCuda = __reset
    __reset = 0
    beforeRecheck('asr', hooks)
    beforeRecheck('ocr', hooks)
    beforeRecheck('all', hooks)
    const afterOthers = __reset
    __reset = 0
    let threw = ''
    try { beforeRecheck('cuda', {}) } catch (e) { threw = String(e && e.message) }
    globalThis.__r = { afterCuda, afterOthers, threw }
  `
  try {
    vm.runInNewContext(stub, ctx, { timeout: 5000 })
  } catch (e) {
    broken('沙箱 G 抛了 ' + e.message)
  }
  const r = ctx.__r
  if (!r) broken('没拿到结果 G')
  must(r.afterCuda === 1, 'G：cuda 装完必须作废 GPU 缓存（应调 1 次），实际 ' + r.afterCuda)
  must(r.afterOthers === 0, 'G：asr/ocr/all 不该动 GPU 缓存，实际调了 ' + r.afterOthers + ' 次')
  must(r.threw === '', 'G：hooks 缺 resetGpu 时不许抛，实际抛了 ' + r.threw)

  report('cuda 下载结束先 resetGpuCache 再复查（asr/ocr/all 不动 GPU 缓存，缺钩子不抛）')
}

if (section === 'H') {
  const dropFn = sliceFn(src,'function dropImportCacheUnder(pys)')
  const stub = `
    const pythonProbes=new ProbeCache(()=>0,v=>({...v,cached:true}))
    ${dropFn}
    globalThis.__r=(async()=>{
      const P='D:/deps/.venv-asr/Scripts/python.exe',Q='D:/deps/.venv-ocr/Scripts/python.exe'
      const keys=[[P,1,'import faster_whisper'],[P,2,'import faster_whisper'],[Q,1,'import rapidocr'],[P+'.bak',1,'x'],['D:/other/python.exe',1,'x']]
      const read=key=>pythonProbes.probe(JSON.stringify(key),false,async()=>({value:{ok:false},ttl:30000}))
      for(const k of keys)await read(k)
      const n=dropImportCacheUnder([P]),left=[]
      for(const k of keys)if((await read(k)).cached)left.push(k.join('|'))
      const upper='D:/DEPS/.venv-asr/Scripts/python.exe',sep=P.replaceAll('/',String.fromCharCode(92))
      await read([upper,1,'x']);await read([sep,1,'x'])
      dropImportCacheUnder([P])
      const upperMiss=dropImportCacheUnder([P])
      const sepMiss=dropImportCacheUnder([P])
      if(!(await read([upper,1,'x'])).cached||!(await read([sep,1,'x'])).cached)throw Error('variant cleared')
      return {n,left,upperMiss,sepMiss,same:downloadConflict('asr',['asr']),allBlocksSingle:downloadConflict('ffmpeg',['all']),singleBlocksAll:downloadConflict('all',['asr']),free:downloadConflict('asr',[])}
    })()
  `
  const ctx=newCtx({ProbeCache})
  vm.runInNewContext(stub,ctx,{timeout:5000})
  const r=await ctx.__r
  if (!r) broken('没拿到结果 H')
  must(r.n === 2, 'H/清缓存：同一解释器两条（mtime 不同）都该清，应返回 2，实际 ' + r.n)
  must(r.left.length === 3, 'H/清缓存：应剩 3 条（另一个 venv + 兄弟路径 + 无关路径），实际 ' + r.left.length + '：' + JSON.stringify(r.left))
  must(!r.left.some((k) => k.indexOf('import faster_whisper') >= 0), 'H/清缓存：asr 的探针键没清干净：' + JSON.stringify(r.left))
  must(r.same !== '', 'H/互斥：同目标必须拒，实际放行')
  must(/一键装全部/.test(r.allBlocksSingle), 'H/互斥：all 在跑时点单项，理由要说明是「一键装全部」在跑，实际：' + r.allBlocksSingle)
  must(/asr/.test(r.singleBlocksAll), 'H/互斥：单项在跑时点 all，理由要指明是谁在跑，实际：' + r.singleBlocksAll)
  must(r.free === '', 'H/互斥：没有下载在跑时必须放行，实际：' + r.free)
  must(r.upperMiss === 0, 'H/归一化（已知边界）：大小写不同的路径清不掉，本条用来固化现状，实际返回 ' + r.upperMiss)
  must(r.sepMiss === 0, 'H/归一化（已知边界）：正反斜杠混用时清不掉，本条用来固化现状，实际返回 ' + r.sepMiss)

  report('清缓存按解释器精确匹配（同解释器多 mtime 全清、兄弟目录不动）；互斥两个方向都拒且理由指明是谁在跑；大小写/斜杠变体清不掉（已记录为边界）')
}

if (section === 'I') {
  // issue #23：CUDA 状态改成共享状态机（lib/cuda-dep.mjs）。I 节守兼容外壳 cudaRowNa 的
  //   新语义 + 状态机直接观测真跑；旧「noCard 即不适用」的断言已按裁定移除。
  const csrc = readFileSync(join(root, 'client.js'), 'utf8')
  const stub = `
    ${sliceFn(src, 'function cudaRowNa(gpu) {')}
    globalThis.__r = {
      naNotApplicable: cudaRowNa({ platformSupported: false }),
      naUnknownNoDll: cudaRowNa({ unknown: true, dllReady: false }),
      naUnknownWithDll: cudaRowNa({ unknown: true, dllReady: true }),
      naHasCard: cudaRowNa({ deviceCount: 1, dllReady: false }),
      naNoCard: cudaRowNa({ noCard: true }),
      naEmpty: cudaRowNa(null),
      factsMac: cudaRowFacts({ platformSupported: false }),
      factsUnknown: cudaRowFacts({ platformSupported: true, smiState: 'error' }),
      factsMissing: cudaRowFacts({ platformSupported: true, smiState: 'ok', deviceCount: 1, dllReady: false }),
      factsNotDetected: cudaRowFacts({ platformSupported: true, smiState: 'missing' }),
      factsReady: cudaRowFacts({ platformSupported: true, dllReady: true }),
      busyClicked: rowBusy('asr', 'asr', []),
      busyFromHost: rowBusy('asr', '', ['asr']),
      busyOther: rowBusy('ocr', '', ['asr']),
      busyNoList: rowBusy('cuda', '', undefined),
    }
  `
  const { rowBusy } = panelBundleExports(csrc,['rowBusy'])
  const ctx = newCtx({rowBusy})
  try {
    vm.runInNewContext(stub, ctx, { timeout: 5000 })
  } catch (e) {
    broken('沙箱 I 抛了 ' + e.message)
  }
  const r = ctx.__r
  if (!r) broken('没拿到结果 I')

  // issue #23：只有平台不支持才是 not_applicable；unknown/not_detected/有卡都不判「不适用」。
  must(r.naNotApplicable === true, 'I/issue23：平台不支持（macOS）应判「不适用」，实际 ' + r.naNotApplicable)
  must(r.naUnknownNoDll === false, 'I/issue23：unknown 不该判「不适用」（应保留可手选下载），实际 ' + r.naUnknownNoDll)
  must(r.naUnknownWithDll === false, 'I/issue23：验出加载能力不该判「不适用」，实际 ' + r.naUnknownWithDll)
  must(r.naHasCard === false, 'I/issue23：有卡但库没装好不许判「不适用」，实际 ' + r.naHasCard)
  must(r.naNoCard === false, 'I/issue23：旧 noCard 观测不再直接判「不适用」（ENOENT 不是无卡证明），实际 ' + r.naNoCard)
  must(r.naEmpty === false, 'I/issue23：没有 gpu 数据时不该判「不适用」，实际 ' + r.naEmpty)
  must(r.factsMac.state === 'not_applicable' && r.factsMac.na === true && r.factsMac.installable === false,
    'I/issue23：cudaRowFacts(mac) 应为 not_applicable/na=true/installable=false，实际 ' + JSON.stringify(r.factsMac))
  must(r.factsUnknown.state === 'unknown' && r.factsUnknown.missing === false && r.factsUnknown.installable === true,
    'I/issue23：cudaRowFacts(unknown) 应为 unknown/不计缺/可显式下载，实际 ' + JSON.stringify(r.factsUnknown))
  must(r.factsMissing.state === 'missing' && r.factsMissing.missing === true && r.factsMissing.installable === true,
    'I/issue23：cudaRowFacts(missing) 应为 missing/计缺/可下载，实际 ' + JSON.stringify(r.factsMissing))
  must(r.factsNotDetected.state === 'not_detected' && r.factsNotDetected.missing === false && r.factsNotDetected.installable === true,
    'I/issue23：cudaRowFacts(not_detected) 应为 not_detected/不计缺/可显式下载，实际 ' + JSON.stringify(r.factsNotDetected))
  must(r.factsReady.state === 'ready' && r.factsReady.ok === true && r.factsReady.missing === false,
    'I/issue23：cudaRowFacts(ready) 应为 ready/ok=true/不计缺，实际 ' + JSON.stringify(r.factsReady))

  // issue #10 问题 3 建议 1：面板把按钮置灰
  must(r.busyClicked === true, 'I/issue3-建议1：刚点的行应禁用，实际 ' + r.busyClicked)
  must(r.busyFromHost === true, 'I/issue3-建议1：宿主说该目标正在下载时也应禁用（面板原来不知道），实际 ' + r.busyFromHost)
  must(r.busyOther === false, 'I/issue3-建议1：别的行不该被牵连禁用，实际 ' + r.busyOther)
  must(r.busyNoList === false, 'I：宿主没给 downloading 列表时不该禁用，实际 ' + r.busyNoList)

  // index.js: live map -> readDownloading port -> shared dependency snapshot -> /status data spread.
  // Keep the wiring anchors so a passing snapshot alone cannot hide a disconnected route.
  must(/function readDownloading\(\)\s*\{\s*return new Map\(DOWNLOADING\)\s*\}/.test(src),
    'I/契约：readDownloading 未读取当前宿主活性 Map')
  const panelStart=src.indexOf('function panelDependencies(')
  const panelEnd=src.indexOf('async function depRows(',panelStart)
  const panelBody=src.slice(panelStart,panelEnd)
  must(panelStart>=0&&panelEnd>panelStart&&/return dependencyPanelSnapshot\(\{[^}]*\breadDownloading\b/.test(panelBody),
    'I/契约：宿主未把当前活性 Map 端口接给 dependencyPanelSnapshot')
  const routeStart=src.indexOf('const dependencies=await panelDependencies(fresh,')
  const routeBody=src.slice(routeStart,routeStart+3500)
  must(routeStart>=0&&/return\s+sendJson\(res,\s*200,\s*\{[\s\S]*?data:\s*\{[\s\S]*?\.\.\.dependencies,/.test(routeBody),
    'I/契约：/status 未直接展开现役共享快照')
  // Real snapshot and real bundled rowBusy with controlled read-only ports.
  // Two target names, non-name value objects; then replace the live map for the next status.
  const active=new Map([['asr',{pid:1}],['cuda',{pid:2}]])
  let reads=0
  const plan={asr:{python:{found:false,selected:''},script:{found:true,selected:'script'}},ocr:{python:{found:false,selected:''},script:{found:true,selected:'ocr'}},model:{homes:['empty'],selected:'empty'}}
  const ports={
    DEPS:'d',OCR_IMPORT_CODE:'ocr',ESTIMATES:{},
    resolveFfmpegInfo:async()=>({selected:null,attempts:[{source:'path',status:'missing'}],probeSeq:1}),
    isBareCommand:()=>false,statSync:()=>({size:0}),existsSync:()=>false,join:(...a)=>a.join('/'),isWin:()=>true,maskAbs:s=>s,
    pyEnv:()=>plan,modelRow:()=>({ok:false,detail:'partial',path:'x',size:3,state:'partial'}),dirStat:()=>({bytes:0}),
    pyProbe:()=>{throw Error('missing Python must not spawn')},ytdlpVersion:async()=>'',venvOnlyPip:()=>false,
    gpuStatus:async()=>({platformSupported:true,smiState:'error'}),cudaLibsBytes:()=>0,
    credentialObservation:()=>({credential:{state:'unknown',exists:true},path:'x'}),readDownloadFails:()=>({}),readInstallResults:()=>({steps:{}}),
    readBusyLock:()=>null,readDownloading:()=>{reads++;return new Map(active)},credResidueNow:()=>({present:false,locations:[]}),
    deleteResidueOf:()=>({present:false,absentWhy:'absent'}),downloadGate:()=>({allowed:true,why:''}),deleteGate:()=>({allowed:false,why:'absent',residue:false}),
    downloadBusyWhy:({downloading})=>downloading.size?'busy':'',deleteBusyWhy:()=>'',sanitizeWhy:s=>s,sanitizeDiagText:s=>s,
  }
  const first=await dependencyPanelSnapshot(ports,{fresh:false})
  must(reads===1&&JSON.stringify(first.downloading)==='["asr","cuda"]',
    'I/契约：真实快照未提供只含目标名的 downloading 数组：'+JSON.stringify(first.downloading))
  must(rowBusy('asr','',first.downloading)&&rowBusy('cuda','',first.downloading)&&!rowBusy('ocr','',first.downloading),
    'I/契约：真实面板未正确消费快照目标名')
  active.clear();active.set('ocr',{pid:3})
  const second=await dependencyPanelSnapshot(ports,{fresh:true})
  must(reads===2&&JSON.stringify(second.downloading)==='["ocr"]'&&JSON.stringify(first.downloading)==='["asr","cuda"]',
    'I/契约：新活性表未反映或旧快照被活表变更污染')
  must(rowBusy('ocr','',second.downloading)&&!rowBusy('asr','',second.downloading)&&!rowBusy('cuda','',second.downloading),
    'I/契约：实际面板未随新快照切换忙碌行')

  report('issue #23：仅平台不支持→不适用；unknown/not_detected/missing 均可手选且只有 missing 计缺；旧 noCard 不再直接判不适用；下载中禁用保持')
}

// 未知节名必须显式失败：上面每一节都是 if(...)，拼错名字会什么都不跑、静默 exit 0，
//   而 verify 只读退出码 —— 那就成了一条永远绿的判据。
if (!['E', 'F', 'G', 'H', 'I'].includes(section)) {
  broken('未知节名「' + section + '」（可选 E/F/G/H/I）')
}
