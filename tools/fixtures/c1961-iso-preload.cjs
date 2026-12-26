/**
 * C1961 进程替身预加载（`node --require <本文件> tools/look.mjs ...`）：
 *   doctor 真 CLI 隔离现场用。在 look.mjs 与 lib/exec.mjs 加载前把子进程/网络入口拦下，
 *   按环境变量返回合成结果并记日志；不真启动外部二进制、不联网、不依赖系统编译器。
 *   非 ffmpeg/ffprobe/python 的子进程调用记 unexpected 并抛错（意外外调必须失败）。
 *
 * 环境变量：
 *   C1961_CP_LOG          调用记录（JSONL，每行一条 {kind, bin, args, ok, ...}；不设则不记）
 *   C1961_PY_VERSION_OK   python --version / -V 是否成功：'1' 成功（默认）/ '0' 失败
 *   C1961_PY_IMPORT_OK    python -c ... faster_whisper 导入是否成功（默认 '1'）
 *   C1961_OCR_IMPORT_OK   python -c ... rapidocr 导入是否成功（默认 '1'）
 *   C1961_FFMPEG_OK       ffmpeg/ffprobe -version 是否成功（默认 '1'）
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const cp = require('node:child_process')
const mod = require('node:module')

const LOG = process.env.C1961_CP_LOG || ''
function log(entry) {
  if (!LOG) return
  try { fs.appendFileSync(LOG, JSON.stringify(entry) + '\n') } catch {}
}
const yes = (name) => (process.env[name] === undefined ? true : String(process.env[name]) !== '0')
const PY_VERSION_OK = yes('C1961_PY_VERSION_OK')
const PY_IMPORT_OK = yes('C1961_PY_IMPORT_OK')
const OCR_IMPORT_OK = yes('C1961_OCR_IMPORT_OK')
const FFMPEG_OK = yes('C1961_FFMPEG_OK')
const PY_IMPORT_KILLED = String(process.env.C1961_PY_IMPORT_KILLED || '') === '1'

function classify(bin) {
  const b = path.basename(String(bin || '')).toLowerCase()
  if (/ffprobe/.test(b)) return 'ffprobe'
  if (/ffmpeg/.test(b)) return 'ffmpeg'
  if (/python/.test(b)) return 'python'
  return 'other'
}

function decide(cmd, args) {
  const kind = classify(cmd)
  const argv = Array.isArray(args) ? args.map(String) : []
  if (kind === 'ffmpeg' || kind === 'ffprobe') return { kind, ok: FFMPEG_OK, code: FFMPEG_OK ? 0 : 1 }
  if (kind === 'python') {
    const joined = argv.join(' ')
    if (argv.includes('--version') || argv.includes('-V')) return { kind, ok: PY_VERSION_OK, code: PY_VERSION_OK ? 0 : 1 }
    if (/rapidocr/.test(joined)) return { kind, ok: OCR_IMPORT_OK && !PY_IMPORT_KILLED, code: OCR_IMPORT_OK && !PY_IMPORT_KILLED ? 0 : 1, killed: PY_IMPORT_KILLED }
    if (/faster_whisper/.test(joined)) return { kind, ok: PY_IMPORT_OK && !PY_IMPORT_KILLED, code: PY_IMPORT_OK && !PY_IMPORT_KILLED ? 0 : 1, killed: PY_IMPORT_KILLED }
    return { kind, ok: true, code: 0 }
  }
  return { kind, ok: false, code: 127 }
}

function record(bin, args, opts) {
  const d = decide(bin, args)
  const entry = {
    kind: d.kind,
    bin: String(bin),
    args: Array.isArray(args) ? args.map(String) : [],
    ok: d.kind === 'other' ? false : d.ok,
  }
  if (d.kind === 'other') entry.unexpected = true
  if (opts && opts.env && opts.env.PYTHONDONTWRITEBYTECODE !== undefined) entry.pyNoBytecode = String(opts.env.PYTHONDONTWRITEBYTECODE)
  log(entry)
  return d
}

function failErr(d) {
  const e = new Error(`C1961 synthetic failure: ${d.kind} exit ${d.code}`)
  e.status = d.code
  e.code = 'C1961_STUB'
  if (d.killed) e.killed = true
  return e
}

cp.execFileSync = function (bin, args, opts) {
  const d = record(bin, args, opts)
  if (d.kind === 'other') throw new Error(`C1961 blocked spawn: ${bin}`)
  if (d.ok) return ''
  throw failErr(d)
}

// spawnSync 在 doctor 链路里不该出现；出现就记下并给失败态（其余调用会被断言发现）。
cp.spawnSync = function (bin, args, opts) {
  const d = record(bin, args, opts)
  if (d.kind === 'other') throw new Error(`C1961 blocked spawnSync: ${bin}`)
  return { status: d.code, signal: null, stdout: '', stderr: '', output: ['', '', ''], error: d.ok ? null : failErr(d), pid: 1 }
}

cp.spawn = function (bin, args, opts) {
  log({ kind: classify(bin), bin: String(bin), args: Array.isArray(args) ? args.map(String) : [], ok: false, unexpected: true })
  throw new Error(`C1961 blocked spawn: ${bin}`)
}
cp.exec = cp.spawn
cp.execSync = function (cmd) {
  log({ kind: 'other', bin: String(cmd), args: [], ok: false, unexpected: true })
  throw new Error(`C1961 blocked execSync: ${cmd}`)
}

function blockNet(label) {
  return function () {
    log({ kind: 'network', bin: label, args: [], ok: false, unexpected: true })
    throw new Error(`C1961 blocked network: ${label}`)
  }
}
for (const [modName, fnName] of [['node:http', 'request'], ['node:http', 'get'], ['node:https', 'request'], ['node:https', 'get']]) {
  try {
    const m = require(modName)
    m[fnName] = blockNet(`${modName}.${fnName}`)
  } catch {}
}
try {
  const net = require('node:net')
  net.connect = blockNet('net.connect')
  net.createConnection = blockNet('net.createConnection')
} catch {}
try { globalThis.fetch = blockNet('fetch') } catch {}

mod.syncBuiltinESMExports()
