import {ProbeCache,interpretImport,importResult} from '../../lib/host-probes.mjs'
import {downloadVerdict} from '../../lib/download-action.mjs'
import { downloadVmScope } from './run-download-probe.mjs'
// 依赖安装四个 bug 的判据探针（issue #10 / discussion #9，2026-11-03）。
//
// 用法：node tools/fixtures/deps-guards-probe.mjs <A|B|C|D>
//   退出码 0 = PASS；1 = 红；2 = 探针自身失效（切不出函数体，别静默当 PASS）
//
// 每一节都把**原样函数体抠出来真跑**，桩住外部命令，不看源码文本。
// 节名与派单的 A/B/C/D 一一对应：
//   A  probeGpu：无卡（nvidia-smi ENOENT）时必须早退。
//      判据之一是「python 侧探针一次都没被调用」——不是看 note 里有没有某个词。
//      改坏方式：删掉那段 early return、改回 notes.push('没有 nvidia-smi…')，本节必红。
//   B  pyProbe 的失败缓存 TTL + downloadVerdict 文案。
//      改坏方式：TTL 合回一条 IMPORT_TTL_MS，或把「宿主被关掉」写回文案，本节必红。
//   C  downloadConflict / runDownload 互斥 + 跨进程锁 lockState + 改名撞 EPERM 必须放弃。
//      改坏方式：删掉 runDownload 里的 downloadConflict 判断、或让 lockState 恒 free、
//      或把 moveSemiVenv 的 throw 改回只打印，本节必红。
//   D  newVenv：--python 指定的解释器必须真的拿去做 `-m venv`。
//      真 CLI 入参 → 规划 → spawn：PATH 另有可用解释器，仍须使用显式指定者。
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { depsLockVerdict } from '../../lib/deps-lock.mjs'
import {DEPS_LOCK_STALE_MS} from '../../lib/plugin-paths.mjs'
import {observeCliLock} from './installer-lock-gate-probe.mjs'
import {createVenvInstaller} from '../../lib/installer-venv.mjs'
import { classifyCudaState, CUDA_STATES, cudaRowFacts } from '../../lib/cuda-dep.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const section = (process.argv[2] || '').toUpperCase()

function broken(msg) {
  console.error('PROBE-BROKEN: ' + msg)
  process.exit(2)
}
/** 切「行首 } 收尾」的函数体。切不出来就 PROBE-BROKEN，不退化成 PASS。 */
function sliceFn(src, sig) {
  // 换行统一成 LF 再切：Windows 编辑器 / Python 文本模式会写 CRLF，
  //   「\n}\n」这种切法在 CRLF 上会切空，若当成「函数不存在」就变成假红。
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
  const ctx = {
    process,downloadVerdict,migrationBusyWhy:()=>'',
    // C227-B：index.js 的平台判定改成 lib/platform.mjs 的别名后，切出来的函数体
    //   在 vm 里少了一个自由变量。补的是真值（不是恒 true 的假桩），平台分支照常可测。
    isWin: () => process.platform === 'win32',
    isMac: () => process.platform === 'darwin',
    hostPlatform: () => process.platform,
    // issue #23：probeGpu 现在先查平台，再用共享状态机判定；这里给真函数，不写假桩。
    cudaRuntimeSupported: () => true,
    classifyCudaState,
    CUDA_STATES,
    cudaRowFacts,
    console,
    Date,
    JSON,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
    ...extra,
  }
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

if (section === 'A') {
  const src = readFileSync(join(root, 'index.js'), 'utf8')
  const body = sliceFn(src, 'async function probeGpu() {')
  // 2026-11-03 自审：probeGpu 现在先走 probeNvidiaSmi()（多路径候选），这两个函数也要抠进沙箱，
  //   否则沙箱里 ReferenceError → 脚本崩（rc 非 0），看着像「抓到 bug」其实一条断言都没跑。
  const cands = sliceFn(src, 'function nvidiaSmiCands() {')
  const smiFn = sliceFn(src, 'async function probeNvidiaSmi() {')
  const stub = `
    globalThis.__pyCalls = 0
    const execFileP = async (cmd) => {
      if (cmd === 'nvidia-smi' || /nvidia-smi/.test(cmd)) return { ok: false, stdout: '', err: { code: 'ENOENT' } }
      globalThis.__pyCalls++
      return { ok: true, stdout: '', stderr: '' }
    }
    const existsSync = () => true
    const venvAsr = () => ['/stub/venv/python.exe']
    // 2026-12-23：probeGpu 的 ASR 探测改读 pyEnv().asr.script（found/selected）；沙箱补同名桩，
    //   否则 ReferenceError pyEnv is not defined，整段断言还没跑就 rc=1（test 桩漂移，不是产品 bug）。
    const pyEnv = () => ({ asr: { script: { found: false, selected: '' }, python: { candidates: ['/stub/venv/python.exe'] } } })
    const join = (...a) => a.join('/')
    const DEPS = '/stub/deps'
    const GPU_PROBE_TIMEOUT_MS = 1000
    const probeWhy = () => 'stub'
    const cudaLibsBytes = () => 0
    ${cands}
    ${smiFn}
    ${body}
    globalThis.__ret = probeGpu()
  `
  const ctx = newCtx({})
  try {
    vm.runInNewContext(stub, ctx, { timeout: 5000 })
  } catch (e) {
    broken('沙箱抛了 ' + e.message)
  }
  const ret = await ctx.__ret
  if (!ret || !ret.val) broken('probeGpu 没返回 { val }')
  // issue #23：ENOENT 不再等于「物理无卡」；没有运行库时是 not_detected，仍保留可显式下载资格。
  must(ret.val.state === CUDA_STATES.NOT_DETECTED, 'ENOENT 无库时 state 应为 not_detected，实际 ' + JSON.stringify(ret.val.state))
  must(ret.val.noCard === false, 'noCard 不应为 true（ENOENT 不是无卡证明），实际 ' + JSON.stringify(ret.val.noCard))
  must(ret.confident === true, 'ENOENT 是确定结论，confident 应为 true，实际 ' + JSON.stringify(ret.confident))
  must(!/加载失败/.test(String(ret.val.note || '')), 'note 里还带着「加载失败」：' + ret.val.note)
  must(!/nvidia 包/.test(String(ret.val.note || '')), 'note 里还带着 nvidia 包探测结论：' + ret.val.note)
  must(!/ASR 环境还没装/.test(String(ret.val.note || '')), 'note 里还带着「装完 ASR 才能判断」那句：' + ret.val.note)
  must(!/本机无 NVIDIA 显卡/.test(String(ret.val.note || '')), 'note 里还宣称「本机无 NVIDIA 显卡」：' + ret.val.note)
  must(ctx.__pyCalls === 0, '未检出时不该再探 python 侧（find_spec / --probe-gpu），实际调用了 ' + ctx.__pyCalls + ' 次')

  // 面板侧：not_applicable 不给下载按钮、也不计入「缺 N 个依赖」；unknown/not_detected 可显式下载但不计缺。
  const csrc = readFileSync(join(root, 'client.js'), 'utf8')
  // 2026-12-23 面板首批：canDownloadRow 改走 actionGate/legacyDownloadGate（后端 actions 若在则以它为准，
  //   这些用例都没有 actions）——夹具一起抠这两个产品函数，不另抄旧判据。
  const cStub = `
    ${sliceFn(csrc, 'function actionGate(d, kind) {')}
    ${sliceFn(csrc, 'function legacyDownloadGate(d) {')}
    ${sliceFn(csrc, 'function downloadGate(d) {')}
    ${sliceFn(csrc, 'function canDownloadRow(d) {')}
    ${sliceFn(csrc, 'function missingDeps(deps) {')}
    globalThis.__c = {
      naBtn: canDownloadRow({ id: 'cuda', ok: false, state: 'not_applicable', na: true, missing: false, installable: false }),
      naMissing: missingDeps([{ id: 'cuda', ok: false, state: 'not_applicable', na: true, missing: false, installable: false }]).length,
      unknownBtn: canDownloadRow({ id: 'cuda', ok: false, state: 'unknown', missing: false, installable: true }),
      unknownMissing: missingDeps([{ id: 'cuda', ok: false, state: 'unknown', missing: false, installable: true }]).length,
      notDetectedBtn: canDownloadRow({ id: 'cuda', ok: false, state: 'not_detected', missing: false, installable: true }),
      notDetectedMissing: missingDeps([{ id: 'cuda', ok: false, state: 'not_detected', missing: false, installable: true }]).length,
      missingBtn: canDownloadRow({ id: 'cuda', ok: false, state: 'missing', missing: true, installable: true }),
      missingMissing: missingDeps([{ id: 'cuda', ok: false, state: 'missing', missing: true, installable: true }]).length,
      normalBtn: canDownloadRow({ id: 'asr', ok: false, installable: true }),
      normalMissing: missingDeps([{ id: 'asr', ok: false }]).length,
    }
  `
  const cctx = newCtx({})
  try {
    vm.runInNewContext(cStub, cctx, { timeout: 5000 })
  } catch (e) {
    broken('沙箱（client）抛了 ' + e.message)
  }
  const c = cctx.__c
  must(c.naBtn === false, 'not_applicable 行仍给了下载按钮')
  must(c.naMissing === 0, 'not_applicable 行仍被计入「缺 N 个依赖」')
  must(c.unknownBtn === true, 'unknown 行应保留显式下载按钮')
  must(c.unknownMissing === 0, 'unknown 行仍被计入「缺 N 个依赖」')
  must(c.notDetectedBtn === true, 'not_detected 行应保留显式下载按钮')
  must(c.notDetectedMissing === 0, 'not_detected 行仍被计入「缺 N 个依赖」')
  must(c.missingBtn === true, '正常有卡缺库行应可下载')
  must(c.missingMissing === 1, '正常有卡缺库行应计入「缺 N 个依赖」')
  must(c.normalBtn === true, '正常的缺依赖行不该被状态判断误伤（按钮没了）')
  must(c.normalMissing === 1, '正常的缺依赖行不该被状态判断误伤（计数没了）')
  // 2026-11-03 自审第二轮：na 的判定被抽成 cudaRowNa（要能同时覆盖「没卡」和「不知道有没有卡」），
  //   这里改成守「接线」——语义由 deps-review-probe 的 I 节逐条跑；这条只保证没人把它绕开。
  const rowSrc=readFileSync(join(root,'lib/dependency-panel.mts'),'utf8')
  must(/cudaFacts\s*=\s*cudaRowFacts\(gpu\)/.test(rowSrc), 'index.js 的 cuda 行没把 gpu 交给 cudaRowFacts（判定逻辑被绕开）')
  must(/na:\s*cudaFacts\.na/.test(rowSrc), 'index.js 的 cuda 行没把 na 交给 cudaFacts（判定逻辑被绕开）')
  // 自审补的一条：早退会让 cudaLibs 恒 false，无卡机器上那行就失去「删除」按钮，
  //   已装的 1.4 GB 运行库清不掉。判据只能落在源码这一行（depRows 是 async 且要真查文件系统，
  //   抠不出来单独跑），所以这里明说是文本判据，不再假装是行为判据。
  must(
    /removable:\s*gpu\.cudaLibs \|\| cudaSize > 0/.test(rowSrc),
    'cuda 行的 removable 只看 cudaLibs：无卡早退后「删除」按钮会消失，已装的运行库清不掉',
  )

  report('ENOENT 未检出：state=not_detected、noCard=false、python 侧 0 次调用；面板 not_applicable 不给按钮不计缺，unknown/not_detected 可手选但不计缺，missing 计缺')
}

if (section === 'B') {
  const src = readFileSync(join(root, 'index.js'), 'utf8').replace(/\r\n/g, '\n')
  const pyProbe = sliceFn(src, 'async function pyProbe(py, code, opts = {}) {')
  const stub = `
    globalThis.__now = 1700000000000
    Date.now = () => globalThis.__now
    const pythonProbes=new ProbeCache(()=>globalThis.__now,v=>({...v,cached:true}))
    globalThis.__runs = 0
    globalThis.__mode = 'fail'
    const statSync = () => ({ mtimeMs: 111 })
    const execFileP = async () => {
      globalThis.__runs++
      if (globalThis.__mode === 'fail') {
        const e = new Error('boom'); e.stderr = 'ImportError: no module'
        return { ok: false, stdout: '', err: e }
      }
      return { ok: true, stdout: '', err: null }
    }
    const probeWhy = () => 'stub'
    ${pyProbe}
    globalThis.__go = async () => {
      const a = await pyProbe('/stub/py.exe', 'import x')
      globalThis.__now += 60000
      const b = await pyProbe('/stub/py.exe', 'import x')
      const runsAfterFail = globalThis.__runs
      globalThis.__mode = 'ok'
      const c = await pyProbe('/stub/py.exe', 'import y')
      globalThis.__now += 60000
      await pyProbe('/stub/py.exe', 'import y')
      const runsTotal = globalThis.__runs
      const v = downloadVerdict('ocr', 0, null, [{ id: 'ocr', ok: false }])
      const vOk = downloadVerdict('ocr', 0, null, [{ id: 'ocr', ok: true }])
      return { a, b, c, runsAfterFail, runsTotal, v, vOk }
    }
  `
  const ctx = newCtx({ProbeCache,interpretImport,importResult})
  try {
    vm.runInNewContext(stub, ctx, { timeout: 5000 })
  } catch (e) {
    broken('沙箱抛了 ' + e.message)
  }
  const r = await ctx.__go()
  if (!r) broken('没拿到结果')
  must(r.a && r.a.ok === false, '第一次探针应失败')
  must(r.runsAfterFail === 2, '失败结果 60 秒后必须重探（应跑 2 次），实际 ' + r.runsAfterFail + ' 次 —— 失败缓存 TTL 没缩短')
  must(r.c && r.c.ok === true, '第三次应成功')
  must(r.runsTotal === 3, '成功的探针 60 秒内应命中缓存（总跑 3 次），实际 ' + r.runsTotal + ' 次')
  must(r.v && r.v.ok === false, '产物没就绪却判成功')
  must(/仍不可用/.test(String(r.v.note)), '失败文案没说「仍不可用」：' + (r.v && r.v.note))
  must(!/宿主被关掉/.test(String(r.v.note)), '失败文案又把原因写死成「宿主被关掉」：' + (r.v && r.v.note))
  must(r.vOk && r.vOk.ok === true, '产物就绪却判失败：' + (r.vOk && r.vOk.note))
  report('失败缓存 30 秒过期、成功 5 分钟命中；失败文案不写死原因')
}

if (section === 'C') {
  const src = readFileSync(join(root, 'index.js'), 'utf8').replace(/\r\n/g, '\n')
  const fd = readFileSync(join(root, 'scripts', 'fetch-deps.mjs'), 'utf8').replace(/\r\n/g, '\n')
  const decl = 'const DOWNLOADING = new Map()'
  const runDownload = sliceFn(src, 'function runDownload(target, ids = stepsForTarget(target)) {')
  // ① 进程内互斥：连点两次
  const stub1 = `
    ${decl}
    const SCRIPTS = '/stub/scripts'
    const DEPS = '/stub/deps'
    const DOWNLOAD_LOG = '/stub/download.log'
    const state={snapshot:()=>({dir:'/stub/deps',downloadLog:DOWNLOAD_LOG})}
    const join = (...a) => a.join('/')
    const existsSync = () => true
    const appendFileSync = () => {}
    const appendBoundedLog = () => ({ trimmed: false, size: 0 })
    const openSync = () => 3
    const closeSync = () => {}
    // 0.4.8 C4b 加的跨进程锁同步预检：本节只验进程内互斥，桩成「没人占锁」。
    const DEPS_LOCK_FILE = '/stub/.fetch-deps.lock'
    const downloadLockBusy = () => null
    const lockBusyText = () => ''
    const readFileSync = () => ({ subarray: () => ({ toString: () => '' }) })
    // C227-B：runDownload 现在调 runSpawn 这个别名，桩跟着改名。
    let calls=0; const runSpawn = () => { calls++; return { pid: 4242, on() {}, once() {}, unref() {} } }
    ${runDownload}
    globalThis.__r = (() => {
      const a = runDownload('asr')
      const b = runDownload('asr')
      const c = runDownload('ocr')
      const d = runDownload('all')
      return { a, b, c, d, calls, session: downloadRuns.get("asr") }
    })()
  `
  const ctx1 = newCtx(downloadVmScope(src))
  try {
    vm.runInNewContext(stub1, ctx1, { timeout: 5000 })
  } catch (e) {
    broken('沙箱① 抛了 ' + e.message)
  }
  const r1 = ctx1.__r
  if (!r1) broken('没拿到结果①')
  must(r1.a && r1.a.started === true, '第一次下载应放行，实际 ' + JSON.stringify(r1.a))
  must(r1.calls === 1 && r1.a.runId && r1.session?.runId === r1.a.runId && r1.session.state === 'running', '争抢后必须只有一个 spawn 和一个本次运行')
  must(r1.b && r1.b.started === false, '连点第二次必须被拒，实际 ' + JSON.stringify(r1.b))
  must(/正在下载中/.test(String(r1.b && r1.b.why)), '第二次拒绝理由没说「正在下载中」：' + (r1.b && r1.b.why))
  // 2026-11-04 发前审核 P1-1：口径反转。原来允许不同目标并发，但 .download-part.json
  // 是单文件单槽位，任一路结束 rmSync 整个文件，另一路进度静默消失；两个大文件还抢带宽。
  // 现在后端全局互斥，这里必须跟着改成「也被拒」。放行场景由 C160 的空 running 用例守（单项与 all 各一条）。
  must(r1.c && r1.c.started === false, '不同目标（ocr）也必须被 asr 挡住（全局互斥），实际 ' + JSON.stringify(r1.c))
  must(r1.d && r1.d.started === false, 'asr 在跑时 all 必须被拒，实际 ' + JSON.stringify(r1.d))

  // ② 跨进程锁的判定（纯函数，走唯一判据 depsLockVerdict；VM 里注入真函数）。
  //    判据内部用真 process.kill 探活，所以活锁用本探针进程自己的 pid，
  //    死锁用一个确定不在的 pid；不再靠注入假的 alive 复刻第二份判据。
  const now = Date.now(), livePid=process.pid
  const observed = cur => observeCliLock(cur===null?null:JSON.stringify(cur)).state
  const r2 = {
    none:observed(null),held:observed({pid:livePid,startedAt:now-1000}),
    dead:observed({pid:999999999,startedAt:now-1000}),old:observed({pid:livePid,startedAt:now-DEPS_LOCK_STALE_MS-1}),
    longRun:observed({pid:livePid,startedAt:now-61*60*1000}),garbage:observed({startedAt:now})
  }
  if (!r2) broken('没拿到结果②')
  must(r2.none === 'free', '没有锁时应 free，实际 ' + r2.none)
  must(r2.held === 'held', 'pid 活着且没过期应 held，实际 ' + r2.held)
  must(r2.dead === 'stale', 'pid 不在了应判 stale，实际 ' + r2.dead)
  must(r2.old === 'stale', '超过 6 小时上限应判 stale（兜 pid 复用），实际 ' + r2.old)
  must(r2.longRun === 'held', '跑了 61 分钟但 pid 还活着，必须仍判 held（长下载不能被抢锁），实际 ' + r2.longRun)
  must(r2.garbage === 'free', '锁内容没有 pid 时应 free，实际 ' + r2.garbage)

  // ③ 真受管事务的初始 rename 遇拒绝时不许继续安装。用实际小目录，
  // 只在本次目标的 rename 注入 errno，其余 FS 操作均为本机真操作。
  const fs=await import('node:fs'),path=await import('node:path')
  const runMove=async code=>{
    const box=mkdtempSync(join(tmpdir(),'bw-venv-rename-')),deps=join(box,'deps'),target=join(deps,'.venv-asr')
    fs.mkdirSync(target,{recursive:true});const proof=join(target,'old-sentinel');fs.writeFileSync(proof,'old')
    let children=0, renames=0, blocked=true
    const fault=Object.assign(new Error('rename fail '+code),{code})
    const py=join(target,process.platform==='win32'?'Scripts':'bin',process.platform==='win32'?'python.exe':'python')
    const ok={code:0,out:'',err:''}, calls=[]
    // Only the venv/pip process ports are simulated; journal, backup, candidate
    // and committed target are ordinary directories in this same private box.
    const native=(cmd,args)=>{
      if(blocked)return deny()
      calls.push([cmd,[...args]])
      if(cmd==='synthetic-python'&&args.join('|')===['-m','venv',target].join('|')){
        must(!fs.existsSync(target),'重试建环境前目标应已腾空')
        must(fs.readFileSync(join(target+'.installing','previous','old-sentinel'),'utf8')==='old','重试建环境前旧件未备份')
        fs.mkdirSync(path.dirname(py),{recursive:true});fs.writeFileSync(py,'synthetic interpreter');return ok
      }
      if(cmd===py&&args.includes('pip')&&args.includes('install')&&args.includes('synthetic')){
        fs.writeFileSync(join(target,'installed'),'synthetic');return ok
      }
      if(cmd===py&&args.includes('pip')&&args.includes('--version'))return ok
      if(cmd===py&&args.includes('-c')&&args.at(-1)===target)return ok
      if(cmd===py&&args.at(-1)==='import synthetic'&&fs.existsSync(join(target,'installed')))return ok
      throw Error('意外的重试子调用：'+JSON.stringify([cmd,args]))
    }
    const deny=()=>{children++;throw Error('unexpected native child')}
    const noop=()=>{}
    const {ensureVenv}=createVenvInstaller({deps,root:box,win:process.platform==='win32',force:true,dry:false,proxy:'',index:'https://pypi.org/simple',explicitPython:true},{
      kind:p=>{try{return fs.lstatSync(p).isDirectory()?'directory':'other'}catch(e){if(e.code==='ENOENT')return 'missing';throw e}},
      exists:fs.existsSync,join:path.join,dirname:path.dirname,basename:path.basename,mkdir:p=>fs.mkdirSync(p),
      rename:(a,b)=>{if(a===target){renames++;if(blocked)throw fault}fs.renameSync(a,b)},
      remove:(p,recursive)=>fs.rmSync(p,{recursive,force:true}),read:p=>fs.readFileSync(p,'utf8'),
      writeExclusive:(p,v)=>fs.writeFileSync(p,v,{flag:'wx'}),unique:()=>code,
      plan:()=>({mode:'python',exe:'synthetic-python',desc:'fixture',version:'3.13'}),systemPython:deny,uvPath:()=>'',run:native,runLogged:native,download:deny,
      print:noop,step:noop,skip:noop,error:noop,log:noop,clean:s=>String(s)
    })
    try{
      let thrown;try{await ensureVenv(target,'synthetic',['synthetic'])}catch(e){thrown=e}
      must(renames===1,'真实旧件 rename 未达')
      must(children===0,'旧件 rename 失败还尝试了安装')
      must(fs.readFileSync(proof,'utf8')==='old','原有 venv 哨兵丢失')
      must(!fs.existsSync(target+'.installing'),'失败事务未收尾')
      must(thrown?.code===code,'应保留改名拒绝的原 errno '+code+'，实际 '+String(thrown))
      if(code==='EACCES'){
        blocked=false
        const retry=await ensureVenv(target,'synthetic',['synthetic'])
        must(retry.status==='ok'&&renames===2,'解除拒绝后同目标没有重试成功')
        must(calls.filter(([cmd])=>cmd==='synthetic-python').length===1,'重试创建次数不为一')
        must(calls.filter(([,a])=>a.includes('install')).length===1,'重试安装次数不为一')
        must(calls.filter(([,a])=>a.at(-1)==='import synthetic').length===1,'重试缺少安装后复检')
        must(fs.readFileSync(join(target,'installed'),'utf8')==='synthetic'&&!fs.existsSync(proof),'未提交重试产物')
        must(!fs.existsSync(target+'.installing'),'重试后事务目录仍在')
      }
      return thrown ? 'threw:'+thrown.code : 'returned'
    }finally{rmSync(box,{recursive:true,force:true})}
  }
  const eperm=await runMove('EPERM'), ebusy=await runMove('EBUSY'), eacces=await runMove('EACCES')
  must(/^threw:/.test(eperm), 'EPERM 时应抛（放弃安装），实际 '+eperm)
  must(/^threw:/.test(ebusy), 'EBUSY 时应抛（放弃安装），实际 '+ebusy)
  must(eacces === 'threw:EACCES', 'EACCES 必须拒绝安装并保留原故障，实际 '+eacces)
  // ④ 接线：runDownload 真的用了互斥；脚本真的在非 dry-run 时抢锁、并挂了释放
  must(/claimDownload\(target, DOWNLOADING, downloadRuns/.test(src), 'runDownload 里没调用 downloadConflict')
  const flow=readFileSync(join(root,'lib','installer-flow.mjs'),'utf8')
  must(/runInstaller\(process\.argv\.slice\(2\)/.test(fd) &&
    /const lock = createInstallLock\(lockFile, ctx\.pid, s\.target,/.test(flow) &&
    /if \(!s\.dry && !lock\.acquire\(\)\)\s*return 3;\s*return install\(/.test(flow), '真实非 dry-run 入口未抢锁或失败后仍安装')
  const lockSource=readFileSync(join(root,'lib','installer-lock.mjs'),'utf8')
  must(/onExit:\s*f\s*=>\s*process\.on\('exit',\s*f\)/.test(fd) &&
    /onExit:\s*proc\.onExit/.test(flow) &&
    /p\.writeExclusive\([\s\S]{0,150}p\.onExit\(release\)/.test(lockSource), '抢到锁之后没挂真实 release')

  report('同目标连点被拒、all 与单项互斥；锁 held/stale/free 三态正确；EPERM/EBUSY/EACCES 保旧、零安装；解除 EACCES 后同路径重试成功')
}

if (section === 'D') {
  const box = mkdtempSync(join(tmpdir(), 'bw-c146-'))
  let result
  try {
    const paths = Object.fromEntries(['deps', 'home', 'dsh', 'bin', 'tmp', 'config', 'cache'].map((key) => {
      const path = join(box, key)
      mkdirSync(path)
      return [key, path]
    }))
    const preferred = join(paths.bin, 'explicit-python.exe')
    const fallback = join(paths.bin, 'fallback-python.exe')
    for (const py of [preferred, fallback]) writeFileSync(py, 'fixture marker, not an executable\n')
    const env = { HOME: paths.home, USERPROFILE: paths.home, APPDATA: paths.config, LOCALAPPDATA: paths.config,
      XDG_CONFIG_HOME: paths.config, XDG_CACHE_HOME: paths.cache, TEMP: paths.tmp, TMP: paths.tmp, TMPDIR: paths.tmp,
      DSH_HOME: paths.dsh, BILI_WATCH_DEPS: paths.deps, BILI_WATCH_PROJ: paths.deps, PATH: paths.bin,
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      K5_LEG1_CASE: JSON.stringify({ kind: 'venv', box, preferred, fallback }),
    }
    const target = join(paths.deps, '.venv-ocr')
    const child = spawnSync(process.execPath, [
      '--import', new URL('k5-leg1-boundary.mjs', import.meta.url).href,
      join(root, 'scripts', 'fetch-deps.mjs'), 'ocr', '--no-proxy', '--mirror', 'global', '--python', preferred,
    ], { encoding: 'utf8', timeout: 12000, windowsHide: true, env })
    const receipt = child.stdout?.match(/^K5_LEG1_VENV=(.+)$/m)?.[1]
    if (child.error || child.status !== 0 || !receipt) {
      result = { broken: `安装器未到 venv 命令边界（rc=${child.status}）：${child.error || child.stderr || child.stdout || ''}` }
    } else {
      const { cmd, args, checked } = JSON.parse(receipt)
      must(checked.includes(preferred), '安装器没有用 --python 选项做版本检查')
      must(cmd === preferred, '`-m venv` 应使用 --python 指定解释器，实际用了 ' + (cmd === fallback ? 'PATH 后备解释器' : cmd))
      must(args.length === 3 && args[0] === '-m' && args[1] === 'venv' && args[2] === target,
        '`-m venv` 参数未指向受管 OCR 环境：' + JSON.stringify(args))
      result = { captured: true }
    }
  } finally {
    rmSync(box, { recursive: true, force: true })
  }
  if (result.broken) broken(result.broken)
  report('--python 通过真 CLI 版本检查，首先启动指定解释器执行 `-m venv`；到边界即停，未运行 Python 或安装')
}


broken('未知的节名：' + (section || '(空)'))
