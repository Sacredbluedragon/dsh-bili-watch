// C1951（issue #23 / Astra 1523）：probeGpu 探测被信号打断、ASR 脚本缺失 → 共享判定 unknown，
//   不得误报 missing（不默认勾、不引导安装），保留诊断；正常加载失败仍 missing；探针成功仍 ready；mac 不适用不变。
// 整段 probeGpu 切片进 vm；execFileP 是纯桩（只记录调用、不启动任何进程），沙箱不提供真实 process/child_process/require。
// 意外调用（未知命令/不该调 --probe-gpu）会记入 unexpected 并让本夹具红；任何真实调用在沙箱里直接 ReferenceError。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { classifyCudaState, CUDA_STATES, cudaRowFacts } from '../../lib/cuda-dep.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
// C23_INDEX / C23_CLIENT 只用于红证据：指向扰动副本，证明断言会红；默认读工作树真文件。
const src = readFileSync(process.env.C23_INDEX || join(root, 'index.js'), 'utf8').replace(/\r\n/g, '\n')
const csrc = readFileSync(process.env.C23_CLIENT || join(root, 'client.js'), 'utf8').replace(/\r\n/g, '\n')

function broken(msg) {
  console.error('PROBE-BROKEN: ' + msg)
  process.exit(2)
}
function sliceFn(text, sig) {
  const start = text.indexOf(sig)
  if (start < 0) broken('没找到定义 ' + sig)
  const end = text.indexOf('\n}\n', start)
  if (end < 0) broken(sig + ' 没有行首 } 收尾（切法失效）')
  const body = text.slice(start, end + 3)
  if (body.split('\n')[0].indexOf(sig.slice(0, sig.indexOf('('))) < 0) broken('切出来的不是 ' + sig)
  return body
}

const cands = sliceFn(src, 'function nvidiaSmiCands() {')
const smiFn = sliceFn(src, 'async function probeNvidiaSmi() {')
const probeFn = sliceFn(src, 'async function probeGpu() {')
const whyFn = sliceFn(src, 'function probeWhy(r, timeoutMs = GPU_PROBE_TIMEOUT_MS) {')
const clientPure = [
  ...['actionGate(d, kind)', 'legacyDownloadGate(d)', 'downloadGate(d)', 'canDownloadRow(d)'].map(sig => sliceFn(csrc, 'function ' + sig + ' {')),
  sliceFn(csrc, 'function gpuDeviceNote(st) {'),
  sliceFn(csrc, 'function missingDeps(deps) {'),
].join('\n')

const SCENARIOS = {
  // 有卡 + venv 可见 nvidia 包，--probe-gpu 被信号终止（code=null, signal=SIGTERM, killed=false）
  signal: { supported: true, smiOk: true, libsOk: true, asrScript: true, dll: { ok: false, stdout: '', err: { code: null, signal: 'SIGTERM', killed: false } } },
  // 有卡 + 包可见，Python 存在但 deps 下 _bili-asr.py 不存在
  asrMissing: { supported: true, smiOk: true, libsOk: true, asrScript: false, dll: null },
  // 对照：有卡 + 正常探明加载失败（exit code 1）
  loadFail: { supported: true, smiOk: true, libsOk: true, asrScript: true, dll: { ok: false, stdout: '', err: { code: 1 } } },
  // 对照：探针成功
  ready: { supported: true, smiOk: true, libsOk: true, asrScript: true, dll: { ok: true, stdout: '', err: null } },
  // 对照：平台不支持（macOS）
  mac: { supported: false },
}

async function runScenario(name) {
  const sc = SCENARIOS[name]
  const stub = `
    globalThis.__calls = []
    globalThis.__unexpected = []
    const execFileP = async (cmd, args) => {
      const c = String(cmd)
      const a = Array.isArray(args) ? args.slice() : []
      __calls.push({ cmd: c, args: a })
      if (/nvidia-smi/.test(c)) {
        if (c === 'nvidia-smi' && __SMI_OK) return { ok: true, stdout: 'GPU 0: NVIDIA GeForce RTX 4090 (UUID: x)\\n', err: null }
        return { ok: false, stdout: '', err: { code: 'ENOENT' } }
      }
      if (c !== '/stub/venv/python.exe') { __unexpected.push('cmd=' + c); return { ok: false, stdout: '', err: { code: 'EUNEXPECTED' } } }
      if (a[0] === '-c') return { ok: __LIBS_OK, stdout: '', err: {} }
      if (a[1] === '--probe-gpu') {
        if (__DLL === null) { __unexpected.push('不该调用 --probe-gpu'); return { ok: false, stdout: '', err: { code: 'EUNEXPECTED' } } }
        return __DLL
      }
      __unexpected.push('args=' + JSON.stringify(a))
      return { ok: false, stdout: '', err: { code: 'EUNEXPECTED' } }
    }
    const existsSync = (p) => {
      const s = String(p)
      if (s.endsWith('_bili-asr.py')) return __ASR_SCRIPT === true
      return true
    }
    const venvAsr = () => ['/stub/venv/python.exe']
    // 0.5.0：probeGpu 的 ASR 脚本改由 pyEnvPlan 选中（与运行时/doctor 同源），沙箱提供同一接口的桩。
    const pyEnv = () => ({ asr: { script: { found: __ASR_SCRIPT === true, selected: '/stub/deps/_bili-asr.py' } } })
    const join = (...a) => a.join('/')
    const DEPS = '/stub/deps'
    const GPU_PROBE_TIMEOUT_MS = 1000
    const cudaLibsBytes = () => 1300 * 1048576
    const isWin = () => false
    const process = { env: {} }
    const cudaRuntimeSupported = () => __SUPPORTED
    ${whyFn}
    ${cands}
    ${smiFn}
    ${probeFn}
    ${clientPure}
    globalThis.__ret = probeGpu().then((ret) => {
      const val = ret && ret.val
      const facts = cudaRowFacts(val)
      const row = { id: 'cuda', name: 'GPU 运行库', ok: facts.ok, na: facts.na, missing: facts.missing, installable: facts.installable, state: facts.state }
      return {
        val,
        confident: ret && ret.confident,
        facts,
        canDownload: canDownloadRow(row),
        missingIds: missingDeps([row]).map((d) => d.id),
        gpuNote: gpuDeviceNote({ gpu: { state: facts.state } }),
        calls: __calls,
        unexpected: __unexpected,
      }
    })
  `
  const ctx = {
    classifyCudaState, CUDA_STATES, cudaRowFacts,
    console, Date, JSON, Math, Number, String, Array, Object, Promise, setTimeout, clearTimeout,
    __SUPPORTED: sc.supported !== false,
    __SMI_OK: sc.smiOk === true,
    __LIBS_OK: sc.libsOk === true,
    __ASR_SCRIPT: sc.asrScript === true,
    __DLL: sc.dll || null,
  }
  ctx.globalThis = ctx
  try {
    vm.runInNewContext(stub, ctx, { timeout: 8000 })
  } catch (e) {
    broken('沙箱 ' + name + ' 抛了 ' + e.message)
  }
  const ret = await ctx.__ret
  if (!ret || !ret.val) broken('probeGpu 没返回 { val }（' + name + '）')
  return ret
}

const out = { scenarios: {}, fatal: null }
try {
  for (const name of Object.keys(SCENARIOS)) out.scenarios[name] = await runScenario(name)
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 2000)
}
console.log('C23_GPU_PROBE_JSON=' + JSON.stringify(out))
