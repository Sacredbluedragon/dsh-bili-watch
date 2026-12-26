/**
 * 派单 20261212-1540-DSH：核对混合批次新增发现通道对容量预算的影响（取证夹具，不改产品代码）。
 *
 * 四组容量实验（A/B/C/D）：同一个 BV 批次，5 帧新鲜有据（mtime/manifest.at = now），
 * 未登记 notes.txt 从小到大（稀疏文件撑体积）。capacity 走 cache-config 的 maxMb，
 * 但 cacheCfg 夹限 >=100MB，所以用 maxMb=100、notes 撑到 ~150MB 才越限。
 * 观察：total（entries 累加口径）含 notes 是否把「计入但不删」的字节压力转嫁给正常帧。
 *
 * local frames 目录联接正反例：反例把根下 frames 做成 junction 指向根外目录、造 local 批次，
 *   应零移出、根外文件原字节留；正例拆联接换真目录，同一批次原位应正常删。
 *
 * 隔离 mkdtemp 根，不碰生产缓存。stdout 一行 C1540_JSON=<json>。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, utimesSync, truncateSync,
  statSync, readFileSync, renameSync, symlinkSync, unlinkSync, lstatSync, readdirSync,
  openSync, ftruncateSync, closeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename, relative } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { CACHE_MARK } from '../../lib/consts.mjs'
import { writeManifest, readManifest, ledgerFilesOf } from '../../lib/frames.mjs'
import { frameMembers } from '../../lib/frame-members.mjs'
import { isOwnedEntry } from '../../lib/cache-own.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX = join(ROOT, 'index.js')
const CHILD = join(HERE, 'c1a1a2-child.mjs')
const tmpRoots = []
const NOW = Date.now()
const DAY = 86400000
const MB = 1024 * 1024
const stamp = (daysAgo) => (NOW - daysAgo * DAY) / 1000
const BV = 'BV1ccccccccc'
const baseEnv = (over) => {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME']) delete env[k]
  return { ...env, ...over }
}
function makeRoot(tag) {
  const root = mkdtempSync(join(tmpdir(), 'c1540-' + tag + '-'))
  tmpRoots.push(root)
  const cache = join(root, SPECIAL_ROOT_NAME)
  const home = join(root, 'home'); const deps = join(root, 'deps')
  mkdirSync(cache, { recursive: true }); mkdirSync(home, { recursive: true }); mkdirSync(deps, { recursive: true })
  writeFileSync(join(cache, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  return { tag, root, cache, home, deps, cfg: join(deps, 'cache-config.json') }
}
function writeCfg(s, { days, maxMb = 100, mode = 'permanent' }) {
  writeFileSync(s.cfg, JSON.stringify({ days, maxMb, autoClean: true, deleteMode: mode }))
}
function runStatus(s, watchPaths) {
  const plan = { calls: [{ method: 'GET', path: '/api/bili-watch/status' }], watchPaths }
  const r = spawnSync(process.execPath, [CHILD, JSON.stringify(plan), IDX], {
    env: baseEnv({ DSH_HOME: s.home, BILI_WATCH_CACHE: s.cache, BILI_WATCH_DEPS: s.deps }),
    encoding: 'utf8', timeout: 90000, cwd: ROOT, maxBuffer: 8 * 1024 * 1024,
  })
  const lines = String(r.stdout || '').trim().split('\n').filter(Boolean)
  let parsed = null
  try { parsed = JSON.parse(lines[lines.length - 1]) } catch {}
  const call0 = parsed && parsed.calls && parsed.calls[0]
  const cache = call0 && call0.payload && call0.payload.data && call0.payload.data.cache
  const cfg = call0 && call0.payload && call0.payload.data && call0.payload.data.config
  const paths = (call0 && call0.files || [])
  return {
    rc: r.status, code: call0 ? call0.code : null,
    lastAutoClean: cache && cache.lastAutoClean,
    reportedCacheBytes: cache && cache.bytes,
    reportedMaxMb: cfg && (cfg.cache && cfg.cache.maxMb !== undefined ? cfg.cache.maxMb : cfg.maxMb),
    exists: paths.map((f) => !!f.exists),
    stderrTail: String(r.stderr || '').slice(-200),
  }
}
// 递归求磁盘实际占用（逻辑字节和，与 du -b 口径一致）
function dirBytes(p) {
  let st
  try { st = lstatSync(p) } catch { return 0 }
  if (!st.isDirectory()) return st.isFile() ? st.size : 0
  let sum = 0
  for (const e of readdirSync(p, { withFileTypes: true })) {
    if (e.name === '.' || e.name === '..') continue
    sum += dirBytes(join(p, e.name))
  }
  return sum
}
// 造新鲜有据的 BV 批次（5 帧 mtime/at = now）+ 指定体积的未登记 notes.txt（稀疏文件）
function makeFreshBatch(s, { notesMb }) {
  const batch = '2s'
  const dir = join(s.cache, BV, 'frames', 'p1', batch)
  mkdirSync(dir, { recursive: true })
  const names = frameMembers('bv', { bv: BV }).names(5)
  const jpgs = names.map((n) => {
    const p = join(dir, n)
    writeFileSync(p, n); truncateSync(p, 64)
    // 新鲜：mtime = now（0 天前）
    utimesSync(p, stamp(0), stamp(0))
    return p
  })
  writeManifest(dir, { ok: true, bv: BV, p: 1, frames: names.length, files: names }, NOW)
  const mf = join(dir, 'manifest.json')
  utimesSync(mf, stamp(0), stamp(0))
  const bound = jpgs.map((p) => ({
    name: basename(p), dir, bytes: statSync(p).size,
    sha256: createHash('sha256').update(readFileSync(p)).digest('hex'),
  }))
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ ledgerVersion: 2,
    files: bound.map((b) => ({ name: b.name })), boundFiles: bound }))
  const meta = join(dir, 'meta.json')
  utimesSync(meta, stamp(0), stamp(0))
  let notes = null
  if (notesMb !== null) {
    notes = join(dir, 'notes.txt')
    const fd = openSync(notes, 'w')
    ftruncateSync(fd, Math.round(notesMb * MB))
    closeSync(fd)
    utimesSync(notes, stamp(0), stamp(0))
  }
  return { dir, jpgs, notes, mf, meta, names }
}
// 造 local 批次（根下 frames/<tag>-2s-v2/），帧老化 8 天前具备到期资格
function makeLocalBatch(s) {
  const frames = join(s.cache, 'frames')
  mkdirSync(frames, { recursive: true })
  const tag = 'BV9zzzzzzzz'
  const batch = tag + '-2s-v2'
  const dir = join(frames, batch)
  mkdirSync(dir, { recursive: true })
  const name = tag + '-01.jpg'
  const p = join(dir, name)
  writeFileSync(p, 'local frame'); truncateSync(p, 64)
  utimesSync(p, stamp(0), stamp(0))
  // at 老化到 8 天前 = 批次生成时间过期，具备到期资格
  writeManifest(dir, { ok: true, tag, step: 2, frames: 1, files: [name] }, NOW - 8 * DAY)
  const mf = join(dir, 'manifest.json'); utimesSync(mf, stamp(8), stamp(8))
  const sha = createHash('sha256').update(readFileSync(p)).digest('hex')
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ ledgerVersion: 2,
    files: [{ name }], boundFiles: [{ name, dir, bytes: 64, sha256: sha }] }))
  const meta = join(dir, 'meta.json'); utimesSync(meta, stamp(8), stamp(8))
  return { frames, dir, p, mf, meta }
}

const out = { fatal: null, capacity: {}, link: {}, budgetDoc: null, ok: false }
try {
  // A 对照（notes 64B）、B 变量（notes ~150MB 越限）、C 边界（notes ~100MB）、D 极端（notes ~200MB）
  for (const [label, notesMb] of [['A', 64 / MB], ['B', 150], ['C', 100], ['D', 200]]) {
    const s = makeRoot('cap-' + label)
    writeCfg(s, { days: 1, maxMb: 100 })
    const b = makeFreshBatch(s, { notesMb })
    const watch = [...b.jpgs, b.mf, b.meta]
    if (b.notes) watch.push(b.notes)
    const r = runStatus(s, watch)
    const ac = r.lastAutoClean || {}
    out.capacity[label] = {
      notesBytes: b.notes ? statSync(b.notes).size : null,
      rc: r.rc, code: r.code,
      removed: ac.removed, bytes: ac.bytes,
      remainingOverLimit: ac.remainingOverLimit,
      protectedBatchBytes: ac.protectedBatchBytes,
      protectedNames: (ac.protectedNames || []).map((p) => ({ name: p.name, why: p.why })),
      framesGone: b.jpgs.map((p) => !existsSync(p)),
      notesAlive: b.notes ? existsSync(b.notes) : null,
      diskBytes: dirBytes(s.cache),
      reportedCacheBytes: r.reportedCacheBytes,
      reportedMaxMb: r.reportedMaxMb,
      limit: 100 * MB,
      stderrTail: r.stderrTail,
    }
  }
  // local frames 目录联接：反例（junction 指向根外）→ 零移出；正例（拆联接换真目录）→ 正常删
  {
    const s = makeRoot('link')
    writeCfg(s, { days: 1, maxMb: 100 })
    const b = makeLocalBatch(s)
    const outside = join(s.root, 'outside')
    renameSync(b.frames, outside)
    symlinkSync(outside, b.frames, 'junction')
    out.link.isJunction = lstatSync(b.frames).isSymbolicLink() || lstatSync(b.frames).isDirectory() === false
    try {
      const linked = runStatus(s, [])
      const outsideFiles = [b.p, b.mf, b.meta].map((p) => join(outside, relative(b.frames, p)))
      out.link.reverse = {
        code: linked.code, removed: linked.lastAutoClean && linked.lastAutoClean.removed,
        bytes: linked.lastAutoClean && linked.lastAutoClean.bytes,
        outsideAlive: outsideFiles.map((p) => existsSync(p)),
      }
    } finally {
      unlinkSync(b.frames)
    }
    renameSync(outside, b.frames)
    const normal = runStatus(s, [b.p, b.mf, b.meta])
    out.link.forward = {
      code: normal.code, removed: normal.lastAutoClean && normal.lastAutoClean.removed,
      bytes: normal.lastAutoClean && normal.lastAutoClean.bytes,
      frameGone: !existsSync(b.p), mfAlive: existsSync(b.mf),
    }
  }
  out.ok = true
} catch (e) {
  out.fatal = String(e && e.stack || e)
} finally {
  for (const d of tmpRoots) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
}
process.stdout.write('C1540_JSON=' + JSON.stringify(out))
