// issue #23：后端 runDownload 的直接请求资格（macOS 模拟）。
// 从 index.js 切出 runDownload + downloadConflict，在桩环境里调用：
//   - darwin 上直接请求 cuda：必须 started=false、不 spawn、不占 DOWNLOADING；
//   - 支持平台上请求 cuda：仍允许并 spawn；
//   - darwin 上请求 all：仍允许（all 本身不含 cuda）。
// 不联网、不启动宿主、不写真实文件；spawn 是桩。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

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
let body, conflictBody
try {
  body = sliceFn('runDownload')
  conflictBody = sliceFn('downloadConflict')
} catch (e) {
  console.error('PROBE-BROKEN: ' + e.message)
  process.exit(2)
}
const stub = `
  const DOWNLOADING = new Map()
  ${conflictBody}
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
  let __spawnCall = null
  const spawn = (cmd, args, opt) => { __spawnCall = { cmd, args: Array.isArray(args) ? args : [], opt }; return { pid: 4242, on(){}, once(){}, unref(){} } }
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
    logLines: __logLines,
  }
`
const ctx = { process, console, Date, String, Number, Array, Object, JSON, Map, Buffer, setTimeout, clearTimeout, globalThis: null }
ctx.globalThis = ctx
try {
  vm.runInNewContext(stub, ctx, { timeout: 5000 })
} catch (e) {
  console.error('PROBE-BROKEN: 沙箱自身抛了 ' + e.message)
  process.exit(2)
}
console.log('C23_BACKEND_JSON=' + JSON.stringify(ctx.__r))
