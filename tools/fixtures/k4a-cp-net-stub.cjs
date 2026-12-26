/**
 * K4-A 离线子进程与网络替身（`node --require k4a-cp-net-stub.cjs k4a-error-status-cache-probe.mjs`）：
 *   - 拦下 child_process 的 execFile / execFileSync / spawnSync；spawn / exec / execSync 一律拒绝并记 unexpected。
 *   - 每次调用实时读取 K4A_STATE_FILE（JSON），因此主进程可在两次探测之间改外部依赖「状态」而不改 python 文件 mtime。
 *   - 所有子进程调用写入 K4A_CALLS_LOG（JSONL），供主进程统计真实探测次数（判断缓存命中 vs 重新探测）。
 *   - http/https/net 外连全部拒绝并记 unexpected；本夹具不开 TCP 服务（直接调 route.handler）。
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const cp = require('node:child_process')
const mod = require('node:module')

function state() {
  try {
    const f = process.env.K4A_STATE_FILE || ''
    return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}
  } catch {
    return {}
  }
}

function log(entry) {
  const f = process.env.K4A_CALLS_LOG || ''
  if (!f) return
  try { fs.appendFileSync(f, JSON.stringify(entry) + '\n') } catch {}
}

function classify(bin, argv) {
  const b = path.basename(String(bin || '')).toLowerCase()
  const joined = (argv || []).map(String).join(' ')
  if (/ffprobe/.test(b)) return 'ffprobe'
  if (/ffmpeg/.test(b)) return 'ffmpeg'
  if (/yt-dlp|ytdlp/.test(b)) return 'ytdlp'
  if (/nvidia-smi/.test(b)) return 'smi'
  if (/^python/.test(b) || /\.venv-(asr|ocr)/i.test(String(bin)) || argv.includes('--probe-gpu')) {
    if (/--version|-V/.test(argv.join(' ')) && argv.length <= 2) return 'python'
    if (joined.includes('pip')) return 'pip'
    if (joined.includes('faster_whisper')) return 'py-import-asr'
    if (joined.includes('rapidocr')) return 'py-import-ocr'
    if (joined.includes('--probe-gpu')) return 'gpu-dll'
    if (joined.includes('find_spec')) return 'nvidia-spec'
    return 'python'
  }
  if (argv.includes('--probe-gpu')) return 'gpu-dll'
  return 'other'
}

function decide(bin, args) {
  const argv = Array.isArray(args) ? args.map(String) : []
  const kind = classify(bin, argv)
  const s = state()
  switch (kind) {
    case 'ffmpeg':
    case 'ffprobe': {
      const ok = s.ffmpegOk !== false
      return { kind, ok, code: ok ? 0 : 1, stdout: ok ? 'ffmpeg version synthetic-1.0\n' : '', stderr: ok ? '' : 'synthetic ffmpeg failure' }
    }
    case 'ytdlp': {
      const ok = s.ytdlpVerOk !== false
      return { kind, ok, code: ok ? 0 : 1, stdout: ok ? `${s.ytdlpVer || '2026.12.01'}\n` : '', stderr: '' }
    }
    case 'smi': {
      if (s.smiMode === 'enoent') return { kind, ok: false, code: 'ENOENT', stdout: '', stderr: '' }
      if (s.smiMode === 'card') return { kind, ok: true, code: 0, stdout: 'GPU 0: Synthetic RTX (UUID: GPU-0000)\n', stderr: '' }
      if (s.smiMode === 'error') return { kind, ok: false, code: 1, stdout: '', stderr: 'synthetic nvidia-smi driver error' }
      return { kind, ok: false, code: 1, stdout: '', stderr: 'synthetic no smi' }
    }
    case 'py-import-asr': {
      const ok = s.asrImportOk === true
      return { kind, ok, code: ok ? 0 : 1, stdout: '', stderr: ok ? '' : "ModuleNotFoundError: No module named 'faster_whisper'" }
    }
    case 'py-import-ocr': {
      const ok = s.ocrImportOk !== false
      return { kind, ok, code: ok ? 0 : 1, stdout: '', stderr: ok ? '' : "ModuleNotFoundError: No module named 'rapidocr'" }
    }
    case 'gpu-dll': {
      const ok = s.probeGpuDllOk === true
      return { kind, ok, code: ok ? 0 : 1, stdout: '', stderr: ok ? '' : 'synthetic cublas64_12.dll load failed' }
    }
    case 'nvidia-spec': {
      const ok = s.findSpecNvidiaOk !== false
      return { kind, ok, code: ok ? 0 : 1, stdout: '', stderr: '' }
    }
    case 'pip': {
      if (s.pipDeleteFile) {
        try { fs.rmSync(s.pipDeleteFile, { force: true }) } catch {}
      }
      const ok = (Number(s.pipExitCode) || 0) === 0
      return { kind, ok, code: Number(s.pipExitCode) || 0, stdout: ok ? 'Successfully uninstalled\n' : '', stderr: ok ? '' : String(s.pipStderr || 'synthetic pip failure') }
    }
    case 'python': {
      if (argvHasVersion(argv)) {
        const ok = s.pyVersionOk !== false
        return { kind, ok, code: ok ? 0 : 1, stdout: ok ? 'Python 3.12.0\n' : '', stderr: '' }
      }
      return { kind, ok: true, code: 0, stdout: '', stderr: '' }
    }
    default:
      return { kind: 'other', ok: false, code: 127, stdout: '', stderr: `blocked unexpected command: ${bin}` }
  }
}

function argvHasVersion(argv) {
  return argv.includes('--version') || argv.includes('-V')
}

function record(bin, args) {
  const argv = Array.isArray(args) ? args.map(String) : []
  const d = decide(bin, argv)
  log({ kind: d.kind, bin: String(bin), argc: argv.length, flag: argv.slice(0, 2), unexpected: d.kind === 'other' || d.kind === 'python' })
  return d
}

function makeErr(d) {
  const e = new Error(`K4A stub failure: ${d.kind} exit ${d.code}`)
  e.code = d.code
  e.status = typeof d.code === 'number' ? d.code : 1
  e.signal = null
  e.killed = false
  e.stdout = d.stdout || ''
  e.stderr = d.stderr || ''
  return e
}

function fakeChild() {
  return { pid: 987654, kill() { return true }, on() { return this }, once() { return this }, stdout: null, stderr: null }
}

cp.execFile = function (bin, args, opts, cb) {
  let callback = cb
  if (typeof args === 'function') callback = args
  else if (typeof opts === 'function') callback = opts
  const d = record(bin, Array.isArray(args) ? args : [])
  setImmediate(() => {
    if (typeof callback === 'function') callback(d.ok ? null : makeErr(d), d.stdout || '', d.stderr || '')
  })
  return fakeChild()
}

cp.execFileSync = function (bin, args, opts) {
  const d = record(bin, Array.isArray(args) ? args : [])
  if (d.ok) return d.stdout || ''
  throw makeErr(d)
}

cp.spawnSync = function (bin, args) {
  const d = record(bin, Array.isArray(args) ? args : [])
  return {
    status: d.ok ? 0 : (typeof d.code === 'number' ? d.code : null),
    signal: null,
    stdout: d.stdout || '',
    stderr: d.stderr || '',
    error: d.ok ? undefined : makeErr(d),
    pid: 987654,
    output: ['', d.stdout || '', d.stderr || ''],
  }
}

const rejectSpawn = (label) => function (...args) {
  log({ kind: 'other', bin: label, unexpected: true, argc: 0, flag: [String(args[0] || '').slice(0, 80)] })
  throw new Error(`K4A blocked unexpected ${label}: ${String(args[0] || '')}`)
}
cp.spawn = rejectSpawn('child_process.spawn')
cp.exec = rejectSpawn('child_process.exec')
cp.execSync = rejectSpawn('child_process.execSync')

for (const [modName, fnName] of [['node:http', 'request'], ['node:http', 'get'], ['node:https', 'request'], ['node:https', 'get']]) {
  try {
    const m = require(modName)
    m[fnName] = function () {
      log({ kind: 'network', bin: `${modName}.${fnName}`, unexpected: true, argc: 0, flag: [] })
      throw new Error(`K4A blocked network: ${modName}.${fnName}`)
    }
  } catch {}
}
try {
  const net = require('node:net')
  net.connect = rejectSpawn('net.connect')
} catch {}

mod.syncBuiltinESMExports()
