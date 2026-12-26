/** C175/C177：同一次夹具验证锁竞争、面板调用和子进程失败透传。 */
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { downloadVmScope } from './run-download-probe.mjs'
import { depsLockFile } from '../../lib/plugin-paths.mjs'
import { inspectDepsLockFile } from '../../lib/deps-lock.mjs'
import { appendBoundedLog } from '../../lib/log-tail.mjs'
import { createStreamLineSanitizer, sanitizeLogLine } from '../../lib/diag.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const script = join(root, 'scripts', 'fetch-deps.mjs')
const boundary = new URL('k5-leg1-boundary.mjs', import.meta.url).href
const idx = readFileSync(join(root, 'index.js'), 'utf8').replace(/\r\n/g, '\n')
const cli = readFileSync(join(root, 'client.js'), 'utf8').replace(/\r\n/g, '\n')
const box = mkdtempSync(join(tmpdir(), 'bw-c175c177-'))
const defect = {}, capability = {}, notes = {}
const panelPid = process.pid + 1 // 模拟宿主与磁盘上可探活的占用方是不同进程

function sliceFn(src, sig) {
  const start = src.indexOf(sig), end = src.indexOf('\n}\n', start)
  if (start < 0 || end < start) throw Error('夹具找不到完整定义 ' + sig)
  return src.slice(start, end + 3)
}
function runVM(code, bindings = {}) {
  return vm.runInNewContext(code, {
    process: { pid: panelPid, execPath: process.execPath, versions: {}, env: {} },
    Map, join, readFileSync, statSync, existsSync, ...bindings,
  }, { timeout: 8000 })
}
const note = (key, value, evidence, flags = defect) => { flags[key] = !!value; notes[key] = evidence }
const hostFns = [
  'function downloadConflict(target, running) {', 'function lockBusyText(cur, lockPath) {',
  'function downloadLockBusy() {', 'function runDownload(target) {',
  'function downloadVerdict(target, code, signal, rows, ctx = {}) {',
]
function runPanel(code, bindings) {
  return runVM(hostFns.map((sig) => sliceFn(idx, sig)).join('\n') + '\n' + code, { inspectDepsLockFile, ...bindings })
}
const envFor = (name) => ({
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  HOME: join(box, 'home'), USERPROFILE: join(box, 'home'), DSH_HOME: join(box, 'dsh'),
  APPDATA: join(box, 'config'), LOCALAPPDATA: join(box, 'config'), XDG_CONFIG_HOME: join(box, 'config'),
  XDG_CACHE_HOME: join(box, 'cache'), TEMP: join(box, 'tmp'), TMP: join(box, 'tmp'), TMPDIR: join(box, 'tmp'),
  PATH: join(box, 'bin'), BILI_WATCH_DEPS: join(box, name, 'deps'), BILI_WATCH_PROJ: join(box, 'proj'),
  K5_LEG1_CASE: JSON.stringify({ kind: 'lock', box }),
})
const argv = (...args) => ['--import', boundary, script, 'lockcheck', '--no-proxy', '--mirror', 'global', ...args]
function setup(name) {
  const env = envFor(name), lock = depsLockFile({ env })
  // 先建隔离依赖目录，避免公开验证入口回退枚举插件目录的真实 deps。
  mkdirSync(env.BILI_WATCH_DEPS, { recursive: true })
  return { env, lock }
}
function lockcheck(env, ...args) {
  const r = spawnSync(process.execPath, argv(...args), { encoding: 'utf8', timeout: 10000, windowsHide: true, env })
  if (r.error || (r.status !== 0 && r.status !== 3)) {
    throw Error(`lockcheck 子进程异常（rc=${r.status} signal=${r.signal}）：${r.error || r.stderr || r.stdout || ''}`)
  }
  return r
}
const stderr = (r) => String(r.stderr || '')
const firstLine = (r) => String(r.stdout || '').split(/\r?\n/)[0]
const owner = (pid, target) => ({ pid, startedAt: Date.now(), target })
const hasOwner = (value, pid, target, lock) => {
  const why = String(value || '')
  return [
    new RegExp(`pid=${pid}\\b`).test(why), why.includes(target), why.includes('开始于'), !lock || why.includes(lock),
  ].every(Boolean)
}

try {
  for (const dir of ['home', 'dsh', 'config', 'cache', 'tmp', 'bin', 'proj']) mkdirSync(join(box, dir))
  if (process.env.BW_LOCK_PROBE_SECTION !== "C177") {
  // 真子进程 A 持锁，看到它写出的 pid 再启动 B；A 自己也必须成功退出并释放锁。
  {
    const { env, lock } = setup('race')
    const a = spawn(process.execPath, argv('--hold=2000'), { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let aError = '', aOut = '', aErr = ''
    a.on('error', (e) => { aError = String(e) })
    a.stdout?.on('data', (d) => { aOut += d })
    a.stderr?.on('data', (d) => { aErr += d })
    const closed = new Promise((resolve) => a.once('close', (code, signal) => resolve({ code, signal })))
    let aHeld = false, b
    try {
      for (let i = 0; i < 80 && !aError && a.exitCode === null; i++) {
        try { if (JSON.parse(readFileSync(lock, 'utf8')).pid === a.pid) { aHeld = true; break } } catch {}
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      if (aHeld) b = lockcheck(env)
    } finally {
      const exit = await closed
      if (aError || exit.code !== 0) throw Error(`持锁子进程异常（rc=${exit.code}）：${aError || aErr}`)
    }
    note('C175_secondBlocked', aHeld && b?.status === 3 && hasOwner(stderr(b), a.pid, 'lockcheck', lock),
      { aHeld, aPid: a.pid, bStatus: b?.status, bErr: b && stderr(b) })
    note('C175_normalStillAcquires', aHeld && aOut.split(/\r?\n/)[0] === lock && !existsSync(lock),
      { aHeld, printedExpectedPath: aOut.split(/\r?\n/)[0] === lock, released: !existsSync(lock) }, capability)
  }

  {
    const { env, lock } = setup('other')
    writeFileSync(lock, JSON.stringify(owner(process.pid, 'ffmpeg')))
    const b = lockcheck(env)
    note('C175_otherTarget', b.status === 3 && hasOwner(stderr(b), process.pid, 'ffmpeg', lock), { status: b.status, err: stderr(b) })
  }

  {
    const { env, lock } = setup('eexist')
    const other = owner(process.pid, 'eexist-owner')
    env.K5_LEG1_CASE = JSON.stringify({ kind: 'race', box, lock, owner: other })
    const b = lockcheck(env)
    const err = stderr(b), sawEexist = err.includes('K5_LEG1_SAW_EEXIST')
    const owned = existsSync(lock) && readFileSync(lock, 'utf8') === JSON.stringify(other)
    note('C175_eexistNotSwallowed', sawEexist && b.status === 3 && owned && hasOwner(err, other.pid, other.target, lock),
      { actualEexist: sawEexist, status: b.status, ownerPreserved: owned, err })
  }

  {
    const { env, lock } = setup('stale')
    writeFileSync(lock, JSON.stringify(owner(999999999, 'ghost')))
    const a = lockcheck(env)
    note('C175_staleStillCleared', a.status === 0 && firstLine(a) === lock && !existsSync(lock) && /清掉了上次残留的锁/.test(a.stdout),
      { status: a.status, released: !existsSync(lock), output: a.stdout }, capability)
  }

  }
  if (process.env.BW_LOCK_PROBE_SECTION !== 'C175') {
  const panel = join(box, 'panel'), lock = join(panel, '.fetch-deps.lock')
  const downloadLog = join(panel, 'download.log'), outLog = join(panel, 'download.out.log')
  const part = join(panel, 'x.part'), active = owner(process.pid, 'ffmpeg')
  const bindings = { ...downloadVmScope(idx), DEPS: panel, SCRIPTS: dirname(script), DEPS_LOCK_FILE: lock, DOWNLOAD_LOG: downloadLog,
    DOWNLOAD_TARGET_DEPS: {}, appendBoundedLog, sanitizeLogLine, DOWNLOADING: new Map() }
  mkdirSync(panel)
  writeFileSync(join(panel, '.download-part.json'), JSON.stringify({ dep: 'ffmpeg', label: 'FFmpeg', part, at: Date.now() }))
  writeFileSync(part, 'abc')

  {
    bindings.DOWNLOADING.set('ffmpeg', { at: active.startedAt, pid: panelPid })
    bindings.downloadRuns.set('ffmpeg', { runId: 'holder-1', state: 'running' })
    const r = runPanel("runDownload('ytdlp')", bindings)
    note('C177_inProcessConflictHasOwner', !r.started && hasOwner(r.why, panelPid, active.target), { result: r })
    // 求值 /status 生产回包的三项字段，不把「测试自己映射了 keys」当成路由证据。
    const route = idx.indexOf("url.pathname === '/api/bili-watch/status'")
    const start = idx.indexOf('downloading:', route), end = idx.indexOf('\n                    gpu:', start)
    if (route < 0 || start < 0 || end < start) throw Error('夹具找不到 /status 锁相关回包段')
    const result = runVM(`
      const PART_STATE_NAME = '.download-part.json'
      ${sliceFn(idx, 'function downloadProgress(dir, opts = {}) {')}
      ({ ${idx.slice(start, end)}
      })
    `, { ...bindings, lockNow: { ...active, path: lock } })
    const shape = result.downloadRuns?.ffmpeg?.runId === "holder-1" && result.downloadRuns.ffmpeg.state === "running" && JSON.stringify(result.downloading) === '["ffmpeg"]' &&
      Object.keys(result.lock || {}).sort().join(',') === 'pid,startedAt,target' &&
      result.lock.pid === active.pid && result.lock.startedAt === active.startedAt && result.lock.target === active.target &&
      result.download?.basis === 'live' && result.download?.bytes === 3
    note('C177_statusShapeUnchanged', shape, { downloading: result.downloading, lock: result.lock, basis: result.download?.basis, bytes: result.download?.bytes })
    bindings.DOWNLOADING.clear()
  }

  {
    writeFileSync(lock, JSON.stringify(active))
    const r = runPanel("runDownload('ytdlp')", { ...bindings, runSpawn: () => { throw Error('锁已占用却触发 spawn') } })
    note('C177_crossProcessWhyHasPidAndPath', !r.started && hasOwner(r.why, active.pid, active.target, lock), { result: r, lock })
    const client = runVM(`
      ${sliceFn(cli, 'function readDownloadResp(j) {')}
      readDownloadResp({ ok: true, data: { results: [rejected], started: 0 } })
    `, { rejected: r })
    note('C177_clientShowsWhy', hasOwner(String(client?.why), active.pid, active.target, lock), { why: client?.why })
    rmSync(lock)
  }

  {
    const staleLine = '已经有一个安装进程在跑（pid=1111，目标 old-owner，开始于 old）\n'
    const newLine = '已经有一个安装进程在跑（pid=4242，目标 ffmpeg，开始于 now）\n'
    writeFileSync(outLog, staleLine)
    const child = Object.assign(new EventEmitter(), { pid: 4241, unref() {}, stderr: new EventEmitter() })
    const persisted = [], rawVerdicts = []
    let spawned = 0
    // 旁路观察原判词；原函数、参数、返回和实际 publish 仍逐字执行。
    const r = runPanel(`const decide = downloadVerdict
      downloadVerdict = (...args) => { const v = decide(...args); observe(v); return v }
      runDownload('ytdlp')`, { ...bindings, observe: v => rawVerdicts.push(v), isWin: () => process.platform === 'win32',
      runSpawn: () => { spawned++; return child }, openSync, closeSync, writeSync, createStreamLineSanitizer,
      readInstallResults: () => ({}), installStepsForRun: () => ({}),
      persistInstallFails: (target, out, verdict) => persisted.push({ target, out, verdict }),
      invalidateDepsProbeCaches: () => {}, depRows: () => { throw Error('失败退出不应运行安装探测') },
    })
    if (r.started && spawned === 1) {
      child.stderr.emit('data', Buffer.from(newLine))
      child.emit('close', 3, null)
    }
    const log = readFileSync(downloadLog, 'utf8')
    const receipt = persisted[0], verdict = receipt?.verdict
    const endLine = log.split(/\r?\n/).find((line) => line.includes(' 结束，')) || ''
    const raw=rawVerdicts[0], run=bindings.downloadRuns.get('ytdlp'), safe='$ABS/.fetch-deps.lock'
    const goodNote = rawVerdicts.length===1 && raw?.ok===false && hasOwner(raw.note,4242,'ffmpeg',lock) &&
      verdict?.ok === false && hasOwner(verdict.note,4242,'ffmpeg',safe) && !verdict.note.includes(lock) &&
      run?.note === verdict.note && endLine.includes(safe) && !endLine.includes(lock)
    // verdict 里保留路径；人看的宿主日志随后按 diag 规则遮绝对路径。
    note('C177_verdictCarriesLockBusy', goodNote && hasOwner(endLine, 4242, 'ffmpeg') &&
      !/退出码 3|pid=1111/.test(`${verdict.note}\n${endLine}`),
      { started: r.started, spawned, rawHasExactPath:raw?.note?.includes(lock), stored:verdict?.note, publicRun:run, endLine })
    note('C177_outLogIncrementWired', r.started && spawned === 1 && persisted.length === 1 && receipt.out === newLine &&
      bindings.downloadRuns.get('ytdlp')?.runId === r.runId && bindings.downloadRuns.get('ytdlp').state === 'failed' &&
      receipt.target === 'ytdlp' && readFileSync(outLog, 'utf8') === staleLine + newLine && bindings.DOWNLOADING.size === 0,
      { spawn: spawned, out: receipt?.out, released: bindings.DOWNLOADING.size === 0 })
  }
  }
} catch (e) {
  notes.fatal = String(e?.stack || e)
  process.exitCode = 2
} finally {
  try { rmSync(box, { recursive: true, force: true }) } catch (e) {
    notes.fatal = [notes.fatal, '夹具清理失败：' + e.message].filter(Boolean).join('\n')
    process.exitCode = 2
  }
}
process.stdout.write(JSON.stringify({ defect, capability, notes }))
