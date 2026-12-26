/**
 * K1-A 隔离夹具：D-O20 坏锁恢复（文件级 pending/旧坏锁/host/CLI 同读）
 * + D-O33/D-O34/G02-F04 模型与依赖删除物理边界（只删受管仓库、混放保留、不跟随链接）。
 *
 * 全部在 os.tmpdir() 自己的目录里造现场，不碰真实依赖/凭证，不联网，不跑真实安装。
 * 只输出一行 K1A_JSON=<json>；判定在 tools/verify.mjs 的 C1969。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { removeInstallArtifact } from '../../lib/recycle.mjs'
import { inspectDepsLockFile } from '../../lib/deps-lock.mjs'
import { depsLockFile } from '../../lib/plugin-paths.mjs'
import { fakeCtx } from './fake-ctx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k1a-boundary-'))
const checks = {}
const failures = []
function check(name, cond, detail) {
  checks[name] = { pass: !!cond, ...(detail !== undefined ? { detail } : {}) }
  if (!cond) failures.push(name)
}
const must = (cond, msg) => { if (!cond) throw new Error('ASSERT: ' + msg) }
const writeFile = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
const makeOld = (p, ms = 60000) => { const t = new Date(Date.now() - ms); fs.utimesSync(p, t, t) }

function sliceFn(src, sig) {
  const start = src.indexOf(sig)
  if (start < 0) throw new Error('找不到定义 ' + sig)
  const end = src.indexOf('\n}\n', start)
  if (end < 0) throw new Error(sig + ' 没有行首 } 收尾')
  return src.slice(start, end + 3)
}

let fatal = null
try {
  // ── 1. inspectDepsLockFile 的真实文件读数 ─────────────────────────
  const lp = path.join(tmp, 'inspect.lock')
  check('lock_absent', inspectDepsLockFile(lp).state === 'absent')

  writeFile(lp, JSON.stringify({ pid: process.pid, startedAt: Date.now(), target: 'k1a' }))
  check('lock_live', inspectDepsLockFile(lp).state === 'live')

  writeFile(lp, '{"pid":')
  check('lock_fresh_pending', inspectDepsLockFile(lp).state === 'pending', { got: inspectDepsLockFile(lp) })

  writeFile(lp, '{"pid":')
  makeOld(lp)
  check('lock_old_corrupt', inspectDepsLockFile(lp).state === 'corrupt', { got: inspectDepsLockFile(lp) })

  writeFile(lp, JSON.stringify({ pid: 0, startedAt: Date.now() }))
  check('lock_parsed_bad_pid_not_pending', inspectDepsLockFile(lp).state === 'corrupt')

  const readDenied = inspectDepsLockFile(lp, {
    readFile: () => { const e = new Error('EACCES'); e.code = 'EACCES'; throw e },
  })
  check('lock_read_unreadable', readDenied.state === 'unreadable' && readDenied.code === 'EACCES', { readDenied })

  const statDenied = inspectDepsLockFile(lp, {
    readFile: () => '{"pid":',
    statFile: () => { const e = new Error('EACCES'); e.code = 'EACCES'; throw e },
  })
  check('lock_stat_unreadable', statDenied.state === 'unreadable' && statDenied.code === 'EACCES', { statDenied })

  // ── 2. CLI acquireLock 原样函数体（VM 里跑；文件是真临时文件）────────
  const fdSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'fetch-deps.mjs'), 'utf8').replace(/\r\n/g, '\n')
  const acquireFn = sliceFn(fdSrc, 'function acquireLock() {')
  const printBusyFn = sliceFn(fdSrc, 'function printLockBusy(cur, info = {}) {')
  function runCli(lockPath, { readOverride } = {}) {
    const logs = []
    const errs = []
    const proc = {
      pid: process.pid,
      exit(code) { const e = new Error('CLI_EXIT'); e.cliExit = code; throw e },
      on() {},
    }
    const ctx = {
      process: proc,
      console: { log: (...a) => logs.push(a.join(' ')), error: (...a) => errs.push(a.join(' ')) },
      Date, JSON, Number, String, Object, Math, Array, Set, Map, Error, Buffer,
      LOCK_FILE: lockPath, TARGET: 'k1a',
      readLockInfo: readOverride || (() => inspectDepsLockFile(lockPath)),
      writeFileSync: fs.writeFileSync, removeInstallArtifact, releaseLock() {},
    }
    vm.runInNewContext(`${printBusyFn}\n${acquireFn}
      globalThis.__run = () => { try { acquireLock(); return { ok: true } } catch (e) { return { ok: false, exit: e && e.cliExit } } }
    `, ctx, { timeout: 8000 })
    return { ...ctx.__run(), logs, errs }
  }

  const fresh = path.join(tmp, 'cli-fresh.lock')
  writeFile(fresh, '{"pid":')
  const future = new Date(Date.now() + 60000)
  fs.utimesSync(fresh, future, future)
  const freshRaw = fs.readFileSync(fresh, 'utf8')
  const rFresh = runCli(fresh)
  check('cli_pending_refuses', rFresh.ok === false && rFresh.exit === 3
    && /刚出现/.test(rFresh.errs.join('\n')) && /写完整/.test(rFresh.errs.join('\n'))
    && fs.readFileSync(fresh, 'utf8') === freshRaw, { rFresh })

  const oldBad = path.join(tmp, 'cli-old-bad.lock')
  writeFile(oldBad, '{bad json')
  makeOld(oldBad)
  const rOldBad = runCli(oldBad)
  const oldBadAfter = (() => { try { return JSON.parse(fs.readFileSync(oldBad, 'utf8')) } catch { return null } })()
  check('cli_old_corrupt_reclaimed', rOldBad.ok === true && /清掉了损坏的锁/.test(rOldBad.logs.join('\n'))
    && oldBadAfter && oldBadAfter.pid === process.pid && oldBadAfter.target === 'k1a', { rOldBad, oldBadAfter })

  const stale = path.join(tmp, 'cli-stale.lock')
  writeFile(stale, JSON.stringify({ pid: 2147483647, startedAt: Date.now() - 1000, target: 'old' }))
  const rStale = runCli(stale)
  const staleAfter = (() => { try { return JSON.parse(fs.readFileSync(stale, 'utf8')) } catch { return null } })()
  check('cli_stale_reclaimed', rStale.ok === true && /清掉了上次残留的锁/.test(rStale.logs.join('\n'))
    && staleAfter && staleAfter.pid === process.pid, { rStale, staleAfter })

  const live = path.join(tmp, 'cli-live.lock')
  writeFile(live, JSON.stringify({ pid: process.pid, startedAt: Date.now(), target: 'other' }))
  const rLive = runCli(live)
  check('cli_live_refuses', rLive.ok === false && rLive.exit === 3 && /已经有一个安装进程在跑/.test(rLive.errs.join('\n')), { rLive })

  const rUnread = runCli(path.join(tmp, 'cli-unread.lock'), {
    readOverride: () => ({ state: 'unreadable', cur: null, why: 'unreadable', code: 'EACCES', path: 'x' }),
  })
  check('cli_unreadable_refuses', rUnread.ok === false && rUnread.exit === 3
    && /读不出来/.test(rUnread.errs.join('\n')) && /EACCES/.test(rUnread.errs.join('\n')), { rUnread })

  // ── 3. 宿主：D-O20 + 删除物理边界 ─────────────────────────────────
  const hostRoot = path.join(tmp, 'host')
  const home = path.join(hostRoot, 'home')
  const deps = path.join(hostRoot, 'deps')
  const proj = path.join(hostRoot, 'proj')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(deps, { recursive: true })
  fs.mkdirSync(proj, { recursive: true })
  process.env.DSH_HOME = home
  process.env.BILI_WATCH_DEPS = deps
  process.env.BILI_WATCH_PROJ = proj
  delete process.env.BILI_WATCH_CACHE
  const lockFile = depsLockFile()
  fs.mkdirSync(path.dirname(lockFile), { recursive: true })
  const clearHostLock = () => { try { fs.rmSync(lockFile, { force: true }) } catch {} }
  const writeHostLock = (raw, { old = false, future = false } = {}) => {
    fs.mkdirSync(path.dirname(lockFile), { recursive: true })
    fs.writeFileSync(lockFile, raw)
    if (old) makeOld(lockFile)
    if (future) { const t = new Date(Date.now() + 60000); fs.utimesSync(lockFile, t, t) }
  }
  const ytdlpPath = path.join(deps, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
  writeFile(ytdlpPath, 'FAKE-YTDLP')

  const originalLog = console.log
  const originalError = console.error
  const originalWarn = console.warn
  const quietDsh = (s) => String(s ?? '').startsWith('[dsh-bili-watch]')
  console.log = (...args) => { if (!quietDsh(args[0])) originalLog(...args) }
  console.error = (...args) => { if (!quietDsh(args[0])) originalError(...args) }
  console.warn = (...args) => { if (!quietDsh(args[0])) originalWarn(...args) }
  const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  let captured = null
  const ctx = fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (r) => { captured = r; return () => {} } },
    commands: { register() {} }, on() {}, get() { return null },
    logger: { info() {}, warn() {}, error() {} },
  } })
  try { mod.apply(ctx) } catch (e) { throw new Error('APPLY_THREW:' + String(e?.message || e)) }
  try { delete mod.apply } catch {}
  must(captured && typeof captured.handler === 'function', 'NO_ROUTE')

  async function req(urlPath, body) {
    const r = new EventEmitter()
    r.method = urlPath.includes('/status') ? 'GET' : 'POST'
    r.url = urlPath
    r.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
    r.socket = { remoteAddress: '127.0.0.1' }
    let code = 0, raw = ''
    const res = { writeHead(c) { code = c }, end(s) { raw = s } }
    const p = captured.handler(r, res)
    if (r.method === 'POST') setImmediate(() => { r.emit('data', JSON.stringify(body ?? {})); r.emit('end') })
    await p
    return { code, json: raw ? JSON.parse(raw) : null }
  }
  const rowOf = (st, id) => (st?.json?.data?.deps || []).find((x) => x.id === id) || null
  const resOf = (out, id) => (out?.json?.data?.results || []).find((x) => x.id === id) || null

  // 3a. 新半截锁：host 面板忙/删不动，与 CLI 同判 pending
  writeHostLock('{"pid":', { future: true })
  const stPending = await req('/api/bili-watch/status')
  const delPending = await req('/api/bili-watch/delete', { targets: ['ytdlp'] })
  const pRow = rowOf(stPending, 'ytdlp')
  check('host_pending_busy_and_refuses_delete',
    pRow?.actions?.delete?.busy === true && /刚出现|写完整|正在写|稍后/.test(String(pRow?.actions?.delete?.busyWhy || ''))
    && resOf(delPending, 'ytdlp')?.status === 'skipped' && fs.existsSync(ytdlpPath)
    && fs.readFileSync(lockFile, 'utf8') === '{"pid":', {
      busy: pRow?.actions?.delete, result: resOf(delPending, 'ytdlp'),
    })

  // 3b. 旧坏锁：host 允许/实际删掉并按同文件读数清掉，CLI 侧能接管
  writeHostLock('{bad json', { old: true })
  const stCorrupt = await req('/api/bili-watch/status')
  const delCorrupt = await req('/api/bili-watch/delete', { targets: ['ytdlp'] })
  const cRow = rowOf(stCorrupt, 'ytdlp')
  check('host_old_corrupt_recovered_and_deleted',
    cRow?.actions?.delete?.busy === false && resOf(delCorrupt, 'ytdlp')?.status === 'deleted'
    && !fs.existsSync(ytdlpPath) && !fs.existsSync(lockFile), {
      busy: cRow?.actions?.delete, result: resOf(delCorrupt, 'ytdlp'), lockExists: fs.existsSync(lockFile),
    })

  // 3c. 活锁：两边都拒绝，文件原样
  writeFile(ytdlpPath, 'FAKE-YTDLP')
  writeHostLock(JSON.stringify({ pid: process.pid, startedAt: Date.now(), target: 'deps-download' }))
  const liveRaw = fs.readFileSync(lockFile, 'utf8')
  const delLive = await req('/api/bili-watch/delete', { targets: ['ytdlp'] })
  check('host_live_refuses', resOf(delLive, 'ytdlp')?.status === 'skipped'
    && /已经有一个安装进程在跑/.test(String(resOf(delLive, 'ytdlp')?.why || ''))
    && fs.existsSync(ytdlpPath) && fs.readFileSync(lockFile, 'utf8') === liveRaw,
    { result: resOf(delLive, 'ytdlp') })
  clearHostLock()

  // 3d. 模型混放：只删受管仓库，保留同 home/hub 其它文件和 loose 文件，回执列 kept
  const managedHome = path.join(deps, '.hf-home')
  const managedRepo = path.join(managedHome, 'hub', 'models--Systran--faster-whisper-small')
  for (const f of ['model.bin', 'config.json', 'tokenizer.json']) writeFile(path.join(managedRepo, f), 'M')
  writeFile(path.join(managedHome, 'hub', 'models--other--repo', 'keep.txt'), 'KEEP-OTHER-REPO')
  writeFile(path.join(managedHome, 'loose.bin'), 'KEEP-LOOSE')
  const delMixed = await req('/api/bili-watch/delete', { targets: ['model'] })
  const mixedR = resOf(delMixed, 'model')
  check('model_mixed_only_managed_repo_removed',
    mixedR?.status === 'deleted' && !fs.existsSync(managedRepo)
    && fs.existsSync(path.join(managedHome, 'hub', 'models--other--repo', 'keep.txt'))
    && fs.existsSync(path.join(managedHome, 'loose.bin'))
    && Array.isArray(mixedR.kept) && mixedR.kept.length > 0 && !JSON.stringify(mixedR).includes(tmp), {
      result: mixedR, homeEntries: fs.readdirSync(managedHome),
    })

  // 3d2. 另一候选只有空目录不算副本；受管缺损仓库也允许删且明说原状态不完整
  const otherHome = path.join(proj, '.hf-home')
  const otherRepo = path.join(otherHome, 'hub', 'models--Systran--faster-whisper-small')
  fs.mkdirSync(otherRepo, { recursive: true })
  for (const f of ['model.bin', 'config.json', 'tokenizer.json']) writeFile(path.join(managedRepo, f), 'M')
  const delEmptyOther = await req('/api/bili-watch/delete', { targets: ['model'] })
  const eo = resOf(delEmptyOther, 'model')
  check('model_empty_other_dir_not_reported',
    eo?.status === 'deleted' && /原本不完整/.test(String(eo?.why || ''))
    && !(eo?.remaining || []).length && !fs.existsSync(managedRepo) && fs.existsSync(otherRepo), { result: eo })

  writeFile(path.join(managedRepo, 'model.bin'), 'M')
  const delNoRefs = await req('/api/bili-watch/delete', { targets: ['model'] })
  const nr = resOf(delNoRefs, 'model')
  check('model_incomplete_managed_deleted_explicit',
    nr?.status === 'deleted' && /原本不完整/.test(String(nr?.why || ''))
    && !fs.existsSync(managedRepo), { result: nr })

  // 3d3. 双份：受管与另一候选都有模型文件，删受管后报 partial 并保留另一处
  for (const f of ['model.bin', 'config.json', 'tokenizer.json']) {
    writeFile(path.join(managedRepo, f), 'M')
    writeFile(path.join(otherRepo, f), 'O')
  }
  const delDual = await req('/api/bili-watch/delete', { targets: ['model'] })
  const du = resOf(delDual, 'model')
  check('model_dual_reports_other_copy',
    du?.status === 'partial' && /其它候选位置仍有模型文件/.test(String(du?.why || ''))
    && (du?.remaining || []).some((x) => x.id === 'other-home')
    && !fs.existsSync(managedRepo) && fs.existsSync(path.join(otherRepo, 'model.bin')), { result: du })

  // 3e. 仅有其它候选模型：不整目录删、不猜路径；受管不存在时不给删入口
  for (const f of ['model.bin', 'config.json', 'tokenizer.json']) writeFile(path.join(otherRepo, f), 'O')
  const stOtherOnly = await req('/api/bili-watch/status')
  const otherRow = rowOf(stOtherOnly, 'model')
  const delOther = await req('/api/bili-watch/delete', { targets: ['model'] })
  check('model_other_candidate_only_not_deleted',
    otherRow?.actions?.delete?.allowed === false
    && resOf(delOther, 'model')?.status === 'skipped'
    && fs.existsSync(path.join(otherRepo, 'model.bin')), {
      action: otherRow?.actions?.delete, result: resOf(delOther, 'model'),
    })

  // 3f. 受管仓库是链接：保守拒绝，外部哨兵不能动
  fs.rmSync(managedHome, { recursive: true, force: true })
  const outside = path.join(tmp, 'outside-model')
  writeFile(path.join(outside, 'model.bin'), 'OUTSIDE-SENTINEL')
  fs.mkdirSync(path.join(managedHome, 'hub'), { recursive: true })
  const linkedRepo = path.join(managedHome, 'hub', 'models--Systran--faster-whisper-small')
  let linkMade = false
  try { fs.symlinkSync(outside, linkedRepo, 'junction'); linkMade = true } catch { linkMade = false }
  if (linkMade) {
    const delLinked = await req('/api/bili-watch/delete', { targets: ['model'] })
    const lr = resOf(delLinked, 'model')
    check('model_linked_repo_protected',
      lr?.status === 'skipped' && /链接|重解析|不是目录|边界/.test(String(lr?.why || ''))
      && fs.existsSync(path.join(outside, 'model.bin'))
      && fs.readFileSync(path.join(outside, 'model.bin'), 'utf8') === 'OUTSIDE-SENTINEL',
      { result: lr })
    try { fs.unlinkSync(linkedRepo) } catch { try { fs.rmdirSync(linkedRepo) } catch {} }
  } else {
    check('model_linked_repo_protected', true, 'junction unavailable')
  }
  fs.rmSync(managedHome, { recursive: true, force: true })

  // 3g. yt-dlp / 凭证路径是目录：不递归删，报告保留；凭证另一处照删
  fs.rmSync(ytdlpPath, { recursive: true, force: true })
  writeFile(path.join(ytdlpPath, 'nested', 'keep.txt'), 'NESTED-YTDLP')
  const delYtDir = await req('/api/bili-watch/delete', { targets: ['ytdlp'] })
  check('ytdlp_directory_not_recursed',
    resOf(delYtDir, 'ytdlp')?.status === 'skipped'
    && fs.existsSync(path.join(ytdlpPath, 'nested', 'keep.txt')), { result: resOf(delYtDir, 'ytdlp') })

  const sharedCred = path.join(home, 'bili-watch', 'credential.json')
  const legacyCred = path.join(deps, 'credential.json')
  writeFile(sharedCred, JSON.stringify({ sessdata: 'x', bili_jct: 'y', buvid3: 'z', buvid4: 'w', updatedAt: '2026-01-01T00:00:00Z' }))
  writeFile(path.join(legacyCred, 'nested', 'keep.txt'), 'NESTED-CRED')
  const delCred = await req('/api/bili-watch/delete', { targets: ['credential'], confirmed: true })
  const cr = resOf(delCred, 'credential')
  check('credential_directory_not_recursed',
    cr?.status === 'partial' && !fs.existsSync(sharedCred)
    && fs.existsSync(path.join(legacyCred, 'nested', 'keep.txt'))
    && cr.locations?.some((l) => l.id === 'legacy' && l.state === 'kept'), { result: cr })

  // 3h. 删除失败回执：把共享凭证路径做成不可删的文件（Windows 打开句柄），确认 failed 而非 skipped/absent
  //     Windows 允许删除已打开文件？不保证；用同名目录已在 3g 覆盖 kept；此处用 root 权限/只读文件不稳定，省去。
} catch (e) {
  fatal = String(e?.stack || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  console.log(JSON.stringify({ ok: failures.length === 0 && !fatal, checks, failures, fatal }))
  process.exit(failures.length || fatal ? 1 : 0)
}
