/**
 * C1962 夹具（0.5.0 Python 运行环境面板行）：
 *   平台自适应 + 输入隔离 + 进程替身：加载 index.js 之前先设好合成 env 并拦截
 *   child_process（execFile/execFileSync/spawn）与网络入口（fetch/http/https/net），
 *   不继承外部 PATH、不真起外部二进制、不联网。
 *
 *   场景（每个场景把 calls 取出，verify 判意外外调与探针参数）：
 *   s1  deps 有 python、缺 `_bili-asr.py` → ASR 行 ok:false 点名缺脚本；OCR 行按共享 plan 判（tools/ocr.py 在 → 不报缺 OCR 脚本）。
 *   s2  补上 deps/_bili-asr.py 后 fresh 再取 → ASR 行转「无法导入 faster_whisper」（替身 python 导入失败）。
 *   s3  写 deps-config.json 的 proj 指到 proj2（该目录 python 导入成功）→ 不带 fresh 的 /status 因外改指纹失效后直接看到新结果。
 *   s4  迟返：OLD 轮（proj-slow 的 python，替身挂起）在飞时把 PROJ 切到 proj2 并 fresh 取到新结果；再放行 OLD 轮（失败），
 *       随后的普通 /status 仍必须是 proj2 的新结果（旧结果没写回缓存）。
 *   s5  同路径刷新：同一 python 路径，替身先导入失败并缓存；外部改包（替身转成功，mtime 不变）后普通轮询仍吃旧缓存、fresh 越过缓存看到成功。
 * stdout 只吐一行 C1962_PANEL_JSON=...。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { pythonExecutable } from '../../lib/py-env-plan.mjs'

const IS_WIN = process.platform === 'win32'
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const INDEX = join(ROOT, 'index.js')
const req = createRequire(import.meta.url)

const tmp = mkdtempSync(join(tmpdir(), 'c1962-panel-'))
const deps = join(tmp, 'deps')
const proj = join(tmp, 'proj')
const proj2 = join(tmp, 'proj2-good')
const projSlow = join(tmp, 'proj-slow')
const projToggle = join(tmp, 'proj-toggle')
const projKill = join(tmp, 'proj-kill')
const cache = join(tmp, 'cache')
const home = join(tmp, 'home')
const stubDir = join(tmp, 'stubs')
const localAppData = join(tmp, 'localappdata')
for (const d of [deps, proj, proj2, projSlow, projToggle, projKill, cache, home, stubDir, localAppData]) mkdirSync(d, { recursive: true })
for (const n of ['ffmpeg', 'ffprobe', 'python']) writeFileSync(join(stubDir, IS_WIN ? `${n}.exe` : n), '', 'utf8')
mkdirSync(join(home, 'bili-watch'), { recursive: true })
writeFileSync(join(home, 'bili-watch', 'credential.json'), JSON.stringify({
  sessdata: 'SYNTH', bili_jct: 'SYNTH', buvid3: 'SYNTH', buvid4: 'SYNTH', updatedAt: new Date().toISOString(),
}), 'utf8')

function mkPython(rootDir) {
  const venvDir = join(rootDir, '.venv-asr')
  const py = pythonExecutable(venvDir, { win: IS_WIN })
  mkdirSync(dirname(py), { recursive: true })
  writeFileSync(py, 'synth-python', 'utf8')
  writeFileSync(join(rootDir, '_bili-asr.py'), '# synth\n', 'utf8')
  return py
}
mkPython(proj2)
mkPython(projSlow)
mkPython(projToggle)
mkPython(projKill)
const depsPy = (() => {
  const venvDir = join(deps, '.venv-asr')
  const py = pythonExecutable(venvDir, { win: IS_WIN })
  mkdirSync(dirname(py), { recursive: true })
  writeFileSync(py, 'synth-python', 'utf8')
  return py
})()

// ── 输入隔离：只用合成 PATH/DSH_HOME/DEPS/PROJ/CACHE，先隔离再加载产品 ──
const setEnv = (k, v) => {
  if (v === undefined) delete process.env[k]
  else process.env[k] = v
}
setEnv('PATH', stubDir)
setEnv('TEMP', tmp)
setEnv('TMP', tmp)
setEnv('DSH_HOME', home)
setEnv('BILI_WATCH_DEPS', deps)
setEnv('BILI_WATCH_PROJ', undefined)
setEnv('BILI_WATCH_CACHE', cache)
setEnv('BILI_WATCH_FFMPEG', undefined)
setEnv('BILI_WATCH_FFPROBE', undefined)
if (IS_WIN) {
  setEnv('LOCALAPPDATA', localAppData)
  setEnv('APPDATA', join(tmp, 'appdata'))
  setEnv('USERPROFILE', home)
} else {
  setEnv('HOME', home)
  setEnv('XDG_CACHE_HOME', join(tmp, 'xdg-cache'))
}

// ── 进程/网络替身（in-process）──
const cp = req('node:child_process')
const mod = req('node:module')
const calls = []
let forceImportOk = false
let toggleOk = false
let forceKill = false
let hold = null

function classify(bin) {
  const b = basename(String(bin || '')).toLowerCase()
  if (/^ffprobe/.test(b)) return 'ffprobe'
  if (/^ffmpeg/.test(b)) return 'ffmpeg'
  if (/python/.test(b)) return 'python'
  if (/yt-?dlp/.test(b)) return 'ytdlp'
  if (/nvidia-smi/.test(b)) return 'gpu'
  return 'other'
}
function pyImportVerdict(bin) {
  if (/proj2-good/.test(bin)) return true
  if (/proj-toggle/.test(bin)) return toggleOk
  if (/proj-slow/.test(bin)) return false
  if (forceImportOk) return true
  return false
}
function makeErr(kind, ok, killed) {
  const e = new Error(`C1962 synthetic failure: ${kind}`)
  e.status = 1
  e.code = kind === 'gpu' ? 'ENOENT' : 'C1962_STUB'
  if (killed) e.killed = true
  if (kind === 'python') e.stderr = 'ModuleNotFoundError: No module named faster_whisper'
  return e
}
function decide(kind, bin, argv) {
  if (kind === 'ffmpeg' || kind === 'ffprobe') return { ok: true }
  if (kind === 'python') {
    if (argv.includes('--version')) return { ok: true }
    if (/proj-kill/.test(bin)) return { ok: false, killed: true }
    return { ok: pyImportVerdict(bin) }
  }
  if (kind === 'ytdlp') return { ok: false }
  if (kind === 'gpu') return { ok: false }
  return { ok: false }
}

cp.execFile = function (bin, args, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {} }
  const kind = classify(bin)
  const argv = (Array.isArray(args) ? args : []).map(String)
  if (kind === 'other') {
    calls.push({ kind, bin: String(bin), args: argv, unexpected: true })
    throw new Error(`C1962 blocked execFile: ${bin}`)
  }
  const d = decide(kind, String(bin), argv)
  calls.push({ kind, bin: String(bin), args: argv, ok: d.ok })
  const err = d.ok ? null : makeErr(kind, d.ok, d.killed)
  const deliver = () => {
    if (d.ok) cb(null, kind === 'ytdlp' ? '2025.01.01' : '', '')
    else cb(err, '', err?.stderr || '')
  }
  if (hold && String(bin).includes(hold.match)) { hold.pending.push(deliver); return { kill() {} } }
  setImmediate(deliver)
  return { kill() {} }
}

cp.execFileSync = function (bin, args) {
  const kind = classify(bin)
  const argv = (Array.isArray(args) ? args : []).map(String)
  if (kind === 'other') {
    calls.push({ kind, bin: String(bin), args: argv, unexpected: true })
    throw new Error(`C1962 blocked execFileSync: ${bin}`)
  }
  const d = decide(kind, String(bin), argv)
  calls.push({ kind, bin: String(bin), args: argv, ok: d.ok })
  if (d.ok) return ''
  throw makeErr(kind, d.ok)
}
cp.spawn = function (bin, args) {
  calls.push({ kind: classify(bin), bin: String(bin), args: (Array.isArray(args) ? args : []).map(String), unexpected: true })
  throw new Error(`C1962 blocked spawn: ${bin}`)
}
cp.exec = cp.spawn
function blockNet(label) {
  return function () {
    calls.push({ kind: 'network', bin: label, args: [], unexpected: true })
    throw new Error(`C1962 blocked network: ${label}`)
  }
}
for (const [m, f] of [['node:http', 'request'], ['node:http', 'get'], ['node:https', 'request'], ['node:https', 'get']]) {
  try { req(m)[f] = blockNet(`${m}.${f}`) } catch {}
}
try { req('node:net').connect = blockNet('net.connect') } catch {}
try { req('node:net').createConnection = blockNet('net.createConnection') } catch {}
try { globalThis.fetch = blockNet('fetch') } catch {}
mod.syncBuiltinESMExports()

let route = null
const ctx = {
  logger: { warn() {}, info() {}, error() {} },
  commands: { register() {} },
  on() {}, get() { return { register() {} } },
  effect(fn) { return fn() },
  webServer: { register(rt) { route = rt; return () => {} } },
}
function callStatus(fresh) {
  const url = `http://127.0.0.1/api/bili-watch/status${fresh ? '?fresh=1' : ''}`
  const reqObj = Object.assign(Readable.from([]), {
    method: 'GET', url,
    headers: { host: '127.0.0.1', 'content-type': 'application/json' },
  })
  const acc = { code: 200, body: '' }
  const res = {
    writeHead(n) { acc.code = n; return this }, setHeader() { return this },
    write(s) { acc.body += String(s); return this },
    end(b) { if (b !== undefined) acc.body += String(b); return this },
  }
  return Promise.resolve(route.handler(reqObj, res)).then(() => {
    let j = null
    try { j = JSON.parse(acc.body) } catch {}
    return { code: acc.code, json: j }
  })
}
const pick = (j, id) => {
  const data = (j && j.json && j.json.data) || {}
  const rows = Array.isArray(data.deps) ? data.deps : []
  const r = rows.find((d) => d.id === id) || {}
  return { ok: r.ok, detail: r.detail, path: r.path, name: r.name, state: r.state, missing: r.missing }
}
const takeCalls = () => calls.splice(0, calls.length)
const waitFor = async (fn, ms = 3000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (fn()) return true
    await new Promise((r) => setTimeout(r, 5))
  }
  return fn()
}

const out = { fatal: null, s1: null, s2: null, s3: null, s4: null, s5: null, s6: null }
try {
  const plugin = await import(pathToFileURL(INDEX).href)
  plugin.apply(ctx)
  if (!route) throw new Error('NO_ROUTE：假 ctx 没拿到 webServer.register')

  // s1：deps python 在、_bili-asr.py 缺
  const st1 = await callStatus(false)
  out.s1 = { code: st1.code, asr: pick(st1, 'asr'), ocr: pick(st1, 'ocr'), calls: takeCalls() }

  // s2：补上 deps/_bili-asr.py，fresh 再取 → 转导入失败
  writeFileSync(join(deps, '_bili-asr.py'), '# synth\n', 'utf8')
  const st2 = await callStatus(true)
  out.s2 = { code: st2.code, asr: pick(st2, 'asr'), ocr: pick(st2, 'ocr'), calls: takeCalls() }

  // s3：配置外改 PROJ → 下轮 /status（不带 fresh）指纹变了先清缓存再按新 PROJ 选 python（proj2 替身导入成功）
  rmSync(join(deps, '.venv-asr'), { recursive: true, force: true })
  writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ proj: proj2 }), 'utf8')
  const st3 = await callStatus(false)
  out.s3 = { code: st3.code, asr: pick(st3, 'asr'), ocr: pick(st3, 'ocr'), calls: takeCalls() }

  // s4：迟返——旧轮（proj-slow，替身挂起）在飞时切到 proj2 并取到新结果；放行旧轮失败后，后续 /status 仍须是新结果
  process.env.BILI_WATCH_PROJ = projSlow
  hold = { match: 'proj-slow', pending: [] }
  const pOld = callStatus(true)
  const reached = await waitFor(() => hold.pending.length > 0)
  process.env.BILI_WATCH_PROJ = proj2
  const st4New = await callStatus(true)
  const pending = hold.pending.splice(0)
  hold = null
  for (const d of pending) d()
  const st4Old = await pOld
  const st4After = await callStatus(false)
  out.s4 = {
    reached, pending: pending.length,
    newAsr: pick(st4New, 'asr'), oldAsr: pick(st4Old, 'asr'), afterAsr: pick(st4After, 'asr'),
    calls: takeCalls(),
  }

  // s5：同路径刷新——proj-toggle 的 python 先导入失败并缓存；外部改包（mtime 不变）后普通轮询仍吃旧缓存、fresh 越过缓存看到成功
  process.env.BILI_WATCH_PROJ = projToggle
  toggleOk = false
  const st5a = await callStatus(true)
  const st5aCalls = takeCalls()
  toggleOk = true
  const st5b = await callStatus(false)
  const st5bCalls = takeCalls()
  const st5c = await callStatus(true)
  const st5cCalls = takeCalls()
  out.s5 = {
    first: pick(st5a, 'asr'), cached: pick(st5b, 'asr'), fresh: pick(st5c, 'asr'),
    callsFirst: st5aCalls, callsCached: st5bCalls, callsFresh: st5cCalls,
  }

  // s6：导入探针超时——面板标 unknown 且绝不写成“无法导入/缺包”，fresh 后仍这样
  process.env.BILI_WATCH_PROJ = projKill
  const st6 = await callStatus(true)
  out.s6 = { code: st6.code, asr: pick(st6, 'asr'), calls: takeCalls() }
} catch (e) {
  out.fatal = String(e && e.stack ? e.stack : e).slice(0, 900)
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}
process.stdout.write(`C1962_PANEL_JSON=${JSON.stringify(out)}\n`)
