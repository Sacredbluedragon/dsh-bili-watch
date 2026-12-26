// K1 B 专用隔离夹具：旧缓存 clear 的第二道物理边界 + 通用 URL 源目录/锁残留清理。
// 输出一行 K1B_JSON=<json>；全部在 os.tmpdir 下的独立临时目录里，不碰真实数据、不联网。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href)
const lc = await imp('lib/legacy-cache.mjs')
const co = await imp('lib/cache-own.mjs')
const wu = await imp('lib/work-unit.mjs')
const cs = await imp('lib/clean-scopes.mjs')
const lk = await imp('lib/locks.mjs')

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k1b-fixture-'))
const out = { tmp: rootTmp, f1101: {}, b14: {} }
const onWin = process.platform === 'win32'
const junction = (target, at) => fs.symlinkSync(target, at, onWin ? 'junction' : 'dir')

function seedLegacy(home, { withNested = true } = {}) {
  const legacy = path.join(home, 'bili-watch', 'cache')
  fs.mkdirSync(withNested ? path.join(legacy, 'nested') : legacy, { recursive: true })
  fs.writeFileSync(path.join(legacy, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: '2026-12-01T00:00:00.000Z' }))
  if (withNested) fs.writeFileSync(path.join(legacy, 'nested', 'personal.txt'), 'inside')
  return legacy
}

// F11-01a：预览后把子目录换成指向外部的 junction，clear 必须逐文件复核并保留外部哨兵。
try {
  const home = path.join(rootTmp, 'h-a')
  const legacy = seedLegacy(home)
  const outside = path.join(rootTmp, 'outside-a')
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(outside, 'personal.txt'), 'OUTSIDE-SENTINEL')
  const p = lc.plan(lc.discover({ home, currentRoot: null }))
  fs.rmSync(path.join(legacy, 'nested'), { recursive: true, force: true })
  junction(outside, path.join(legacy, 'nested'))
  const r = lc.clear(p, { mode: 'permanent', root: home })
  out.f1101.nestedSwap = {
    itemKinds: (p.items || []).map((x) => x.kind),
    removed: r.removed,
    outsideExists: fs.existsSync(path.join(outside, 'personal.txt')),
    outsideText: fs.existsSync(path.join(outside, 'personal.txt')) ? fs.readFileSync(path.join(outside, 'personal.txt'), 'utf8') : null,
    changed: r.changed,
  }
} catch (e) { out.f1101.nestedSwapError = String(e.stack || e) }

// F11-01b：预览后把被清项根本身换成指向外部的 junction，clear 必须整项保留。
try {
  const home = path.join(rootTmp, 'h-b')
  const legacy = seedLegacy(home, { withNested: false })
  fs.writeFileSync(path.join(legacy, 'personal.txt'), 'inside-root')
  const outside = path.join(rootTmp, 'outside-b')
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(outside, 'personal.txt'), 'OUTSIDE-ROOT-SENTINEL')
  const p = lc.plan(lc.discover({ home, currentRoot: null }))
  fs.rmSync(legacy, { recursive: true, force: true })
  junction(outside, legacy)
  const r = lc.clear(p, { mode: 'permanent', root: home })
  out.f1101.rootSwap = {
    itemKinds: (p.items || []).map((x) => x.kind),
    removed: r.removed,
    outsideExists: fs.existsSync(path.join(outside, 'personal.txt')),
    outsideText: fs.existsSync(path.join(outside, 'personal.txt')) ? fs.readFileSync(path.join(outside, 'personal.txt'), 'utf8') : null,
    changed: r.changed,
  }
} catch (e) { out.f1101.rootSwapError = String(e.stack || e) }

// F11-01c：预览前就存在的 junction 候选不进可清清单、clear 不动外部。
try {
  const home = path.join(rootTmp, 'h-c')
  const legacy = seedLegacy(home, { withNested: false })
  const outside = path.join(rootTmp, 'outside-c')
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(outside, 'personal.txt'), 'OUTSIDE-PRE-SENTINEL')
  junction(outside, path.join(legacy, 'linked'))
  const p = lc.plan(lc.discover({ home, currentRoot: null }))
  const r = lc.clear(p, { mode: 'permanent', root: home })
  out.f1101.preJunction = {
    itemKinds: (p.items || []).map((x) => x.kind),
    removed: r.removed,
    outsideExists: fs.existsSync(path.join(outside, 'personal.txt')),
    outsideText: fs.existsSync(path.join(outside, 'personal.txt')) ? fs.readFileSync(path.join(outside, 'personal.txt'), 'utf8') : null,
  }
} catch (e) { out.f1101.preJunctionError = String(e.stack || e) }

function seedGen(root, tag, { lockBody, video = true, lockAgeMs = null } = {}) {
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: '2026-12-01T00:00:00.000Z' }))
  const run = wu.genRunId()
  const unit = wu.genTaskDir(root, tag)
  const src = wu.genSourceDir(root, tag, run)
  fs.mkdirSync(src, { recursive: true })
  if (video) fs.writeFileSync(path.join(src, 'video.mp4'), 'VIDEO')
  if (lockBody !== undefined) {
    const lockPath = path.join(src, '.source-download.lock')
    fs.writeFileSync(lockPath, lockBody)
    if (Number.isFinite(lockAgeMs)) {
      const t = new Date(Date.now() - lockAgeMs)
      fs.utimesSync(lockPath, t, t)
    }
  }
  return { unit, src, tag, run }
}

function scenario(label, opts) {
  const root = path.join(rootTmp, 'cache-' + label)
  const tag = 'gen-a1b2c3d4e5'
  const s = seedGen(root, tag, opts)
  if (opts.lockAgeMs === 0) {
    // 确认取样时锁仍处于写入宽限内（不依赖夹具启动耗时）。
    const now = new Date()
    fs.utimesSync(path.join(s.src, '.source-download.lock'), now, now)
  }
  const preview = co.genUnitPreview(root, { mode: 'permanent' })
  const entry = (preview.entries || []).find((e) => e.name === '_tasks/' + tag)
  const tok = entry ? preview.tokens[preview.entries.indexOf(entry)] : null
  const guard = tok ? cs.genScopeLockState(root, [tok], 60000) : null
  let clearRes = null
  // 与真实 CLI/面板一致：只有 guard 明确 free 才清理；pending/unreadable 的 guard 是 unknown，不能绕过。
  if (tok && guard?.state === 'free' && !guard?.live) {
    clearRes = co.removeGenUnits(root, { mode: 'permanent', tokens: [tok], ttlMs: 60000 })
  }
  const after = co.genUnitPreview(root, { mode: 'permanent' })
  let repeatRes = null
  if (tok && clearRes) repeatRes = co.removeGenUnits(root, { mode: 'permanent', tokens: [tok], ttlMs: 60000 })
  return {
    previewEntries: (preview.entries || []).map((e) => ({ name: e.name, files: e.files, members: (e.members || []).map((m) => m.name) })),
    previewSkipped: preview.skipped,
    previewForeign: preview.foreign,
    guard: guard && { state: guard.state, live: Boolean(guard.live), outsideLive: guard.outsideLive || null },
    clear: clearRes && { removed: clearRes.removedFiles, skipped: clearRes.skipped, failed: clearRes.failed },
    afterPreviewEntries: (after.entries || []).map((e) => e.name),
    repeat: repeatRes && { removed: repeatRes.removedFiles, failed: repeatRes.failed, skipped: repeatRes.skipped },
    srcExists: fs.existsSync(s.src),
    unitExists: fs.existsSync(s.unit),
    lockExists: fs.existsSync(path.join(s.src, '.source-download.lock')),
    videoExists: fs.existsSync(path.join(s.src, 'video.mp4')),
  }
}

try {
  out.b14 = {
    deadLock: scenario('dead', { lockBody: JSON.stringify({ pid: 999999999, at: Date.now(), ttlMs: 60000 }), video: true }),
    // 旧坏锁：mtime 回拨到写入宽限之外，仍应被视为可回收。
    corruptLock: scenario('corrupt', { lockBody: '', video: true, lockAgeMs: 10000 }),
    expiredLiveLock: scenario('expired', { lockBody: JSON.stringify({ pid: process.pid, at: 0, ttlMs: 1 }), video: true }),
    liveLock: scenario('live', { lockBody: JSON.stringify({ pid: process.pid, at: Date.now(), ttlMs: 600000 }), video: true }),
    emptyWithCorruptLock: scenario('emptycorrupt', { video: false, lockBody: '', lockAgeMs: 10000 }),
    // 新鲜空锁：刚 wx 创建、JSON 还没写完，必须留在预览/清理之外，guard 不能报 free。
    freshLock: scenario('fresh', { lockBody: '', video: true, lockAgeMs: 0 }),
  }
  const eacces = () => { const e = new Error('EACCES: injected'); e.code = 'EACCES'; throw e }
  out.b14.unreadableInspect = {
    readError: lk.inspectSourceDownloadLock('injected', 60000, { readFile: eacces }),
    pendingInjected: lk.inspectSourceDownloadLock('injected', 60000, { readFile: () => '', statFile: () => ({ mtimeMs: 0 }), now: 500 }),
    oldInjected: lk.inspectSourceDownloadLock('injected', 60000, { readFile: () => '', statFile: () => ({ mtimeMs: 0 }), now: 1500 }),
    graceMs: lk.SOURCE_LOCK_WRITE_GRACE_MS,
  }
} catch (e) { out.b14Error = String(e.stack || e) }

try { fs.rmSync(rootTmp, { recursive: true, force: true }) } catch {}
console.log('K1B_JSON=' + JSON.stringify(out))
