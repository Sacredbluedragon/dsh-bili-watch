// issue #23：后端 runDownload 的直接请求资格（macOS 模拟）。
// 从 index.js 切出 runDownload + downloadConflict，在桩环境里调用：
//   - darwin 上直接请求 cuda：必须 started=false、不 spawn、不占 DOWNLOADING；
//   - 支持平台上请求 cuda：仍允许并 spawn；
//   - darwin 上请求 all：仍允许（all 本身不含 cuda）。
//   - 异步启动失败：顺序/反序/重复通知不丢具体原因，不重复落失败或释放下一次。
// 不联网、不启动宿主、不写真实文件；spawn 是桩。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { getSystemErrorName } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
const file = join(here, '..', '..', 'index.js')
const src = readFileSync(file, 'utf8')
const nl = src.includes('\r\n') ? '\r\n' : '\n'
const sliceFn = (name) => {
  const start = src.indexOf(`function ${name}(`)
  if (start < 0) throw new Error(`找不到 ${name}`)
  const end = src.indexOf(`${nl}}${nl}`, start)
  if (end < 0 || end < start) throw new Error(`${name} 没有行首 } 收尾`)
  return src.slice(start, end + 3)
}
let body, conflictBody, verdictBody, launchWhyBody, targets
try {
  body = sliceFn('runDownload')
  conflictBody = sliceFn('downloadConflict')
  verdictBody = sliceFn('downloadVerdict')
  // 改前没有此函数；让原始事件处理器照常执行，而不是因抽取不到新函数先失败。
  launchWhyBody = src.includes('function downloadLaunchWhy(') ? sliceFn('downloadLaunchWhy') : ''
  targets = src.match(/const DOWNLOAD_TARGET_DEPS = \{[\s\S]*?\n\}/)?.[0]
  if (!targets) throw new Error('找不到 DOWNLOAD_TARGET_DEPS')
} catch (e) {
  console.error('PROBE-BROKEN: ' + e.message)
  process.exit(2)
}
const stub = `
  const DOWNLOADING = new Map()
  const downloadRuns = new Map()
  ${conflictBody}
  ${targets}
  ${verdictBody}
  ${launchWhyBody}
  const DEPS_LOCK_FILE = '/stub/.fetch-deps.lock'
  const downloadLockBusy = () => null
  const lockBusyText = () => ''
  const readFileSync = () => ({ subarray: () => ({ toString: () => '' }) })
  const SCRIPTS = '/stub/scripts'
  const DEPS = '/stub/deps'
  const DOWNLOAD_LOG = '/stub/download.log'
  const join = (...a) => a.join('/')
  const existsSync = () => true
  const __logLines = []
  const appendFileSync = (_p, s) => { __logLines.push(String(s)) }
  const appendBoundedLog = (_p, s) => { __logLines.push(String(s)); return { trimmed: false, size: String(s).length } }
  const statSync = () => ({ size: 0 })
  const openSync = () => 3
  const closeSync = () => {}
  const writeSync = () => {}
  const sanitizeLogLine = (s) => String(s ?? '')
  const sanitizeWhy = sanitizeLogLine
  const invalidateDepsProbeCaches = () => {}
  const readInstallResults = () => ({ steps: {} })
  const installStepsForRun = () => ({})
  const failureNotes = []
  const persistInstallFails = (target, _, verdict) => failureNotes.push({ target, note: verdict.note })
  let __spawnCall = null
  const spawn = (cmd, args, opt) => {
    const child = new EventEmitter()
    child.pid = args[1] === 'model' ? undefined : 4242
    child.unref = () => {}
    __spawnCall = { cmd, args, opt, child }
    return child
  }
  const runSpawn = spawn
  const isWin = () => false
  let __supported = false
  const cudaRuntimeSupported = () => __supported
  ${body}
  const run = (target, supported) => {
    __supported = supported
    __spawnCall = null
    let ret = null
    let threw = null
    try { ret = runDownload(target) } catch (e) { threw = String(e && e.message) }
    return {
      ret,
      threw,
      spawned: __spawnCall !== null,
      cmd: __spawnCall ? __spawnCall.cmd : null,
      args: __spawnCall ? __spawnCall.args : [],
      down: Array.from(DOWNLOADING.keys()),
    }
  }
  globalThis.__r = {
    darwinCuda: (() => { DOWNLOADING.clear(); return run('cuda', false) })(),
    darwinAll: (() => { DOWNLOADING.clear(); return run('all', false) })(),
    supportedCuda: (() => { DOWNLOADING.clear(); return run('cuda', true) })(),
    logLines: __logLines.slice(),
  }
  globalThis.__startup = async (closeFirst) => {
    DOWNLOADING.clear()
    failureNotes.length = 0
    __logLines.length = 0
    const first = run('model', true).ret
    const old = __spawnCall.child
    const fail = (child, code) => child.emit('error', Object.assign(Error('fixture launch ' + code), { code }))
    const turn = () => new Promise((resolve) => setImmediate(resolve))
    if (closeFirst) old.emit('close', 1, null)
    fail(old, 'ENOENT')
    old.emit('close', 1, null)
    await turn()
    const firstFailure = failureNotes.slice()
    const firstTerminal = __logLines.filter((line) => /model 结束/.test(line))
    const settled = downloadRuns.get('model')
    const retry = run('model', true).ret
    const next = __spawnCall.child
    const beforeDuplicates = failureNotes.length
    fail(old, 'EACCES')
    old.emit('close', 1, null)
    await turn()
    const oldDidNotSettleRetry = failureNotes.length === beforeDuplicates && DOWNLOADING.has('model')
    fail(next, 'EACCES')
    next.emit('close', 1, null)
    await turn()
    return { first, retry, firstFailure, firstTerminal, settled, oldDidNotSettleRetry,
      finalFailures: failureNotes.map(({ note }) => note), busy: DOWNLOADING.has('model') }
  }
`
const ctx = { process, console, Date, String, Number, Array, Object, JSON, Map, Buffer, EventEmitter, randomUUID, getSystemErrorName, setImmediate, globalThis: null }
ctx.globalThis = ctx
try {
  vm.runInNewContext(stub, ctx, { timeout: 5000 })
  ctx.__r.startup = [await ctx.__startup(false), await ctx.__startup(true)]
} catch (e) {
  console.error('PROBE-BROKEN: 沙箱自身抛了 ' + e.message)
  process.exit(2)
}
console.log('C23_BACKEND_JSON=' + JSON.stringify(ctx.__r))
