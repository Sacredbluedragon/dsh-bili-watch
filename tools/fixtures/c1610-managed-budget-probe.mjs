/**
 * 派单 20261212-1610-DSH：按自动管理范围修容量预算归属的验收夹具。
 *
 * 覆盖 Astra 1607 全部验收项：
 *   1. 双 BV 对照：一个 BV 的 notes 变大，另一个 BV 的新鲜有据帧不能被挤掉（共 10 件未被误删）。
 *   2. 同形无证文件：混入 notes.txt 与假帧名，不计入预算，正常帧 removed 不随其体积变化。
 *   3. local 混入：local 批次内混入物同样不计入。
 *   4. 真实受管超限照常淘汰并达标即停：多批次可删帧总量超 limit，删到受管 total<=limit 即停。
 *   5. 受保护源仍报余超：共享源在时 remainingOverLimit 反映其占用。
 *   6. 过期有据帧仍清：期限到期且可删的帧照删。
 *   7. local frames 联接正反例：junction 零移出、拆联接正常删。
 *
 * 隔离 mkdtemp 根，不碰生产缓存。stdout 一行 C1610_JSON=<json>。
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
import { writeManifest, readManifest } from '../../lib/frames.mjs'
import { frameMembers } from '../../lib/frame-members.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX = join(ROOT, 'index.js')
const CHILD = join(HERE, 'c1a1a2-child.mjs')
const tmpRoots = []
const NOW = Date.now()
const DAY = 86400000
const MB = 1024 * 1024
const LIMIT_MB = 100
const stamp = (daysAgo) => (NOW - daysAgo * DAY) / 1000
const BV1 = 'BV1ccccccccc'
const BV2 = 'BV2ddddddddd'   // BV + 10 位（2 + 9 个 d），满足 BV_DIR_RE；原来少一位导致目录不被发现
const baseEnv = (over) => {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME']) delete env[k]
  return { ...env, ...over }
}
function makeRoot(tag) {
  const root = mkdtempSync(join(tmpdir(), 'c1610-' + tag + '-'))
  tmpRoots.push(root)
  const cache = join(root, SPECIAL_ROOT_NAME)
  const home = join(root, 'home'); const deps = join(root, 'deps')
  mkdirSync(cache, { recursive: true }); mkdirSync(home, { recursive: true }); mkdirSync(deps, { recursive: true })
  writeFileSync(join(cache, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  return { tag, root, cache, home, deps, cfg: join(deps, 'cache-config.json') }
}
function writeCfg(s, { days = 1, maxMb = LIMIT_MB, mode = 'permanent' } = {}) {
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
  return { rc: r.status, code: call0 ? call0.code : null,
    lastAutoClean: cache && cache.lastAutoClean,
    exists: (call0 && call0.files || []).map((f) => !!f.exists),
    stderrTail: String(r.stderr || '').slice(-200) }
}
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
function sparse(path, bytes, mtimeDays = 0) {
  const fd = openSync(path, 'w'); ftruncateSync(fd, bytes); closeSync(fd)
  utimesSync(path, stamp(mtimeDays), stamp(mtimeDays))
}
// 造一个 BV 批次：names 个可删帧（带真 sha256 boundFiles），可选混入物（稀疏文件）
function makeBvBatch(s, { bv, batch, count = 5, ageDays = 0, frameBytes = 64, intruders = [] }) {
  const dir = join(s.cache, bv, 'frames', 'p1', batch)
  mkdirSync(dir, { recursive: true })
  const names = frameMembers('bv', { bv }).names(count)
  const jpgs = names.map((n) => {
    const p = join(dir, n)
    writeFileSync(p, n); truncateSync(p, frameBytes)
    utimesSync(p, stamp(ageDays), stamp(ageDays))
    return p
  })
  writeManifest(dir, { ok: true, bv, p: 1, frames: count, files: names }, NOW - ageDays * DAY)
  const mf = join(dir, 'manifest.json'); utimesSync(mf, stamp(ageDays), stamp(ageDays))
  const bound = jpgs.map((p) => ({ name: basename(p), dir, bytes: statSync(p).size,
    sha256: createHash('sha256').update(readFileSync(p)).digest('hex') }))
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ ledgerVersion: 2,
    files: bound.map((b) => ({ name: b.name })), boundFiles: bound }))
  const meta = join(dir, 'meta.json'); utimesSync(meta, stamp(ageDays), stamp(ageDays))
  const extra = []
  for (const [name, bytes] of intruders) {
    const p = join(dir, name); sparse(p, bytes, ageDays); extra.push(p)
  }
  return { dir, jpgs, extra, mf, meta, names }
}
// 1708：造一个「时间不可核但有据」的批次——manifest.at 落在未来（at 异常 → verdictOf
// 判 unknownBatch），但帧是真 boundFiles sha256 凭证；可再夹混入物。用于验证归属与时间分开。
function makeUnverifiableBatch(s, { bv, batch = '2s', count = 5, frameBytes = 64, intruders = [] }) {
  const dir = join(s.cache, bv, 'frames', 'p1', batch)
  mkdirSync(dir, { recursive: true })
  const names = frameMembers('bv', { bv }).names(count)
  const jpgs = names.map((n) => {
    const p = join(dir, n); writeFileSync(p, n); truncateSync(p, frameBytes)
    utimesSync(p, stamp(0), stamp(0)); return p
  })
  // at 在未来 → trusted=false → unknownBatch；files/boundFiles 仍完整（有归属依据）
  writeManifest(dir, { ok: true, bv, p: 1, frames: count, files: names }, NOW + DAY)
  const mf = join(dir, 'manifest.json')
  const bound = jpgs.map((p) => ({ name: basename(p), dir, bytes: statSync(p).size,
    sha256: createHash('sha256').update(readFileSync(p)).digest('hex') }))
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ ledgerVersion: 2,
    files: bound.map((b) => ({ name: b.name })), boundFiles: bound }))
  const meta = join(dir, 'meta.json')
  const extra = []
  for (const [name, bytes] of intruders) { const p = join(dir, name); sparse(p, bytes, 0); extra.push(p) }
  return { dir, jpgs, extra, mf, meta, names }
}
function makeLocalBatch(s, { count = 1, ageDays = 8, intruders = [] }) {
  const frames = join(s.cache, 'frames'); mkdirSync(frames, { recursive: true })
  const tag = 'BV9zzzzzzzz', batch = tag + '-2s-v2', dir = join(frames, batch)
  mkdirSync(dir, { recursive: true })
  const names = frameMembers('local', { tag }).names(count)
  const jpgs = names.map((n) => {
    const p = join(dir, n); writeFileSync(p, n); truncateSync(p, 64)
    utimesSync(p, stamp(ageDays), stamp(ageDays)); return p
  })
  writeManifest(dir, { ok: true, tag, step: 2, frames: count, files: names }, NOW - ageDays * DAY)
  const mf = join(dir, 'manifest.json'); utimesSync(mf, stamp(ageDays), stamp(ageDays))
  const bound = jpgs.map((p) => ({ name: basename(p), dir, bytes: statSync(p).size,
    sha256: createHash('sha256').update(readFileSync(p)).digest('hex') }))
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ ledgerVersion: 2,
    files: bound.map((b) => ({ name: b.name })), boundFiles: bound }))
  const meta = join(dir, 'meta.json'); utimesSync(meta, stamp(ageDays), stamp(ageDays))
  const extra = []
  for (const [name, bytes] of intruders) { const p = join(dir, name); sparse(p, bytes, ageDays); extra.push(p) }
  return { frames, dir, jpgs, extra, mf, meta, names }
}
const ac0 = (r) => r.lastAutoClean || {}
const summarize = (r, b) => {
  const ac = ac0(r)
  return { rc: r.rc, code: r.code, removed: ac.removed, bytes: ac.bytes,
    remainingOverLimit: ac.remainingOverLimit, protectedBatchBytes: ac.protectedBatchBytes,
    framesGone: b.jpgs.map((p) => !existsSync(p)),
    extraAlive: b.extra.map((p) => existsSync(p)) }
}

const out = { fatal: null, cases: {}, ok: false }
try {
  // 1. 双 BV 对照：BV1 混入 150MiB notes，BV2 干净；两 BV 的 10 帧都应保留。
  {
    const s = makeRoot('dual-bv'); writeCfg(s)
    const b1 = makeBvBatch(s, { bv: BV1, batch: '2s', intruders: [['notes.txt', 150 * MB]] })
    const b2 = makeBvBatch(s, { bv: BV2, batch: '2s' })
    const watch = [...b1.jpgs, b1.mf, b1.meta, b1.extra[0], ...b2.jpgs]
    const r = runStatus(s, watch)
    out.cases.dualBv = { ...summarize(r, b1), bv2FramesGone: b2.jpgs.map((p) => !existsSync(p)),
      notesAlive: existsSync(b1.extra[0]), diskBytes: dirBytes(s.cache) }
  }
  // 2. 同形无证文件：假帧名 BV1ccccccccc-99.jpg 撑 150MiB，正常 5 帧应保留、removed 不随体积变。
  for (const [label, extraBytes] of [['shape64', 64], ['shape150', 150 * MB]]) {
    const s = makeRoot(label); writeCfg(s)
    const b = makeBvBatch(s, { bv: BV1, batch: '2s', intruders: [[BV1 + '-99.jpg', extraBytes]] })
    const r = runStatus(s, [...b.jpgs, b.mf, b.meta, b.extra[0]])
    out.cases[label] = { ...summarize(r, b), extraBytes, fakeAlive: existsSync(b.extra[0]) }
  }
  // 3. local 混入：local 批次内 150MiB notes，帧（到期）应照删、notes 不计入不误伤别的。
  {
    const s = makeRoot('local-mix'); writeCfg(s)
    const b = makeLocalBatch(s, { intruders: [['notes.txt', 150 * MB]] })
    const r = runStatus(s, [...b.jpgs, b.mf, b.meta, b.extra[0]])
    out.cases.localMix = { ...summarize(r, b), notesAlive: existsSync(b.extra[0]) }
  }
  // 4. 真实受管超限：两批各 5 帧、每帧 12MiB，共 120MiB > 100MiB limit → 删到 <=limit 即停。
  {
    const s = makeRoot('managed-over'); writeCfg(s)
    const b1 = makeBvBatch(s, { bv: BV1, batch: '2s', frameBytes: 12 * MB })
    const b2 = makeBvBatch(s, { bv: BV2, batch: '2s', frameBytes: 12 * MB })
    const r = runStatus(s, [...b1.jpgs, b1.mf, b1.meta, ...b2.jpgs])
    const acm = ac0(r)
    out.cases.managedOver = { ...summarize(r, b1),
      bv2FramesGone: b2.jpgs.map((p) => !existsSync(p)),
      removedBytes: acm.bytes, limit: LIMIT_MB * MB,
      totalFrameBytes: 10 * 12 * MB,
      diag: { batchVerdicts: acm.batchVerdicts, protectedNames: acm.protectedNames,
        protectedBytes: acm.protectedBytes, cacheBytes: r.reportedCacheBytes,
        stderr: r.stderrTail } }
  }
  // 5. 受保护源仍报余超：共享源 150MiB + 新鲜帧，源不能被删、remainingOverLimit 反映其占用。
  {
    const s = makeRoot('src-over'); writeCfg(s)
    const b = makeBvBatch(s, { bv: BV1, batch: '2s' })
    const pn = join(s.cache, BV1, 'frames', 'p1')
    const source = join(pn, 'source.mp4'); sparse(source, 150 * MB, 0)
    const r = runStatus(s, [...b.jpgs, b.mf, b.meta, source])
    const acm = ac0(r)
    out.cases.srcOver = { ...summarize(r, b), sourceAlive: existsSync(source),
      sourceBytes: statSync(source).size, diskBytes: dirBytes(s.cache),
      // 1708 补断言：实际帧去留/字节/受保护原因（Astra 1703 首轮 removed=5/320B、5帧全删、
      //   源 why=still-has-batch-files）。源跨轮消失按 1713 另单，本单只锁首轮行为。
      sourceWhy: acm.protectedSources?.find((x) => x.name.endsWith('source.mp4'))?.why ?? null,
      removedBytes: acm.bytes }
  }
  // 6. 过期有据帧仍清：BV 批次 at=8 天前，days=1 → 5 帧照删。
  {
    const s = makeRoot('expired'); writeCfg(s)
    const b = makeBvBatch(s, { bv: BV1, batch: '2s', ageDays: 8 })
    const r = runStatus(s, [...b.jpgs, b.mf, b.meta])
    out.cases.expired = summarize(r, b)
  }
  // 8.（1708）时间不可核批次归属分离：Astra 实测同根 BV1 的 2s 批次 at 在未来（ageDays=-1，
  //   时间不可核），混入 notes.txt 由 64B 增至 150MiB。修前整批计入预算 → BV2 正常新鲜
  //   5 帧全被挤掉、余超 52432272B；修后混入物排除，BV2 帧全留。
  {
    const s = makeRoot('unverifiable-mix'); writeCfg(s)
    const b1 = makeUnverifiableBatch(s, { bv: BV1, intruders: [['notes.txt', 150 * MB]] })
    const b2 = makeBvBatch(s, { bv: BV2, batch: '2s' })
    const r = runStatus(s, [...b1.jpgs, b1.extra[0], ...b2.jpgs])
    const ac = ac0(r)
    out.cases.unverifiableMix = { ...summarize(r, b1), bv2FramesGone: b2.jpgs.map((p) => !existsSync(p)),
      notesAlive: existsSync(b1.extra[0]),
      batchWhy: ac.batchVerdicts?.find((x) => x.dir.includes(BV1))?.why ?? null,
      notesWhy: ac.protectedNames?.find((x) => x.name.endsWith('notes.txt'))?.why ?? null,
      diskBytes: dirBytes(s.cache) }
  }
  // 9.（1708）有据者计入且保留：时间不可核批次里只放真凭证大帧（无混入物），
  //   总量确实超上限 → 仍应把正常 BV2 新鲜帧挤掉，且这批次自己的帧一张不删。
  {
    const s = makeRoot('unverifiable-owned'); writeCfg(s)
    const b1 = makeUnverifiableBatch(s, { bv: BV1, frameBytes: 30 * MB })
    const b2 = makeBvBatch(s, { bv: BV2, batch: '2s' })
    const r = runStatus(s, [...b1.jpgs, ...b2.jpgs])
    const ac = ac0(r)
    out.cases.unverifiableOwned = { ...summarize(r, b1), bv2FramesGone: b2.jpgs.map((p) => !existsSync(p)),
      batchWhy: ac.batchVerdicts?.find((x) => x.dir.includes(BV1))?.why ?? null }
  }
  // 10.（1708）无可靠归属者排除：未登记假帧名（只靠名字）撑 150MiB，不挤正常帧。
  {
    const s = makeRoot('unverifiable-fake'); writeCfg(s)
    const b1 = makeUnverifiableBatch(s, { bv: BV1, intruders: [[BV1 + '-99.jpg', 150 * MB]] })
    const b2 = makeBvBatch(s, { bv: BV2, batch: '2s' })
    const r = runStatus(s, [...b1.jpgs, b1.extra[0], ...b2.jpgs])
    out.cases.unverifiableFake = { ...summarize(r, b1), bv2FramesGone: b2.jpgs.map((p) => !existsSync(p)),
      fakeAlive: existsSync(b1.extra[0]) }
  }
  // 11.（1708）local 混入物同样排除：时间不可核的 local 批次夹 notes，正常 BV 帧不被挤。
  {
    const s = makeRoot('unverifiable-local'); writeCfg(s)
    // local 批次用 makeLocalBatch 的 tag/batch 形状，manifest at 置未来 → unknownBatch。
    const lb = makeLocalBatch(s, { count: 1, ageDays: 0, intruders: [['notes.txt', 150 * MB]] })
    writeManifest(lb.dir, { ok: true, tag: basename(lb.dir).replace(/-\d+s(?:-v\d+)?$/, ''), step: 2,
      frames: 1, files: lb.names }, NOW + DAY)
    const b2 = makeBvBatch(s, { bv: BV2, batch: '2s' })
    const r = runStatus(s, [...lb.jpgs, lb.extra[0], ...b2.jpgs])
    out.cases.unverifiableLocal = { ...summarize(r, lb), bv2FramesGone: b2.jpgs.map((p) => !existsSync(p)),
      notesAlive: existsSync(lb.extra[0]),
      batchWhy: ac0(r).batchVerdicts?.find((x) => x.dir.endsWith(basename(lb.dir)))?.why ?? null }
  }
  // 7. local frames 联接正反例。
  {
    const s = makeRoot('link'); writeCfg(s)
    const b = makeLocalBatch(s, {})
    const outside = join(s.root, 'outside')
    renameSync(b.frames, outside); symlinkSync(outside, b.frames, 'junction')
    out.cases.linkIsJunction = lstatSync(b.frames).isSymbolicLink() || lstatSync(b.frames).isDirectory() === false
    try {
      const linked = runStatus(s, [])
      const outsideFiles = [...b.jpgs, b.mf, b.meta].map((p) => join(outside, relative(b.frames, p)))
      out.cases.linkReverse = { code: linked.code, removed: ac0(linked).removed,
        outsideAlive: outsideFiles.map((p) => existsSync(p)) }
    } finally { unlinkSync(b.frames) }
    renameSync(outside, b.frames)
    const normal = runStatus(s, [...b.jpgs, b.mf, b.meta])
    out.cases.linkForward = { code: normal.code, removed: ac0(normal).removed,
      frameGone: !existsSync(b.jpgs[0]) }
  }
  out.ok = true
  // 断言：混入物不挤正常帧、受管超限照删达标、源保留、过期帧清、联接正反例有效。
  const fail = []
  const dual = out.cases.dualBv
  if (!(dual.removed === 0 && dual.framesGone.every((v) => !v) &&
    dual.bv2FramesGone.every((v) => !v) && dual.notesAlive)) fail.push('dualBv')
  if (!(out.cases.shape64.removed === 0 && out.cases.shape150.removed === 0 &&
    out.cases.shape150.fakeAlive)) fail.push('shape')
  if (!(out.cases.localMix.removed === 1 && out.cases.localMix.notesAlive)) fail.push('localMix')
  const mo = out.cases.managedOver
  if (!(mo.removed > 0 && mo.removed < 10 && mo.remainingOverLimit === 0)) fail.push('managedOver')
  // Astra 1607「受保护源仍报余超」+ 1708「补断言实际帧去留/字节/受保护原因」：
  //   首轮新鲜可删帧照删（5 帧/320B），源受保护不删、why=still-has-batch-files，余超如实报。
  //   源跨轮消失按 1713 另单，本单只锁首轮。
  const so = out.cases.srcOver
  if (!(so.sourceAlive && so.remainingOverLimit > 0 && so.removed === 5 &&
    so.removedBytes === 320 && so.framesGone.every(Boolean) && so.sourceWhy === 'still-has-batch-files')) fail.push('srcOver')
  if (!(out.cases.expired.removed === 5 && out.cases.expired.framesGone.every(Boolean))) fail.push('expired')
  if (!(out.cases.linkReverse.removed === 0 && out.cases.linkReverse.outsideAlive.every(Boolean) &&
    out.cases.linkForward.removed === 1 && out.cases.linkForward.frameGone)) fail.push('link')
  // 1708 归属分离：混入物/假帧名不挤正常帧；有据者照实计入并保留；local 同口径。
  const um = out.cases.unverifiableMix
  if (!(um.removed === 0 && um.bv2FramesGone.every((v) => !v) && um.notesAlive &&
    um.batchWhy === 'time-unverifiable-batch-retained' && um.notesWhy === 'time-unverifiable-batch-retained')) fail.push('unverifiableMix')
  const uo = out.cases.unverifiableOwned
  // 有据的时间不可核帧「计入且保留」：自身 5 帧一张不删，挤掉的是正常 BV2 的 5 帧。
  if (!(uo.removed === 5 && uo.framesGone.every((v) => !v) && uo.bv2FramesGone.every(Boolean) &&
    uo.batchWhy === 'time-unverifiable-batch-retained')) fail.push('unverifiableOwned')
  const uf = out.cases.unverifiableFake
  if (!(uf.removed === 0 && uf.bv2FramesGone.every((v) => !v) && uf.fakeAlive)) fail.push('unverifiableFake')
  const ul = out.cases.unverifiableLocal
  if (!(ul.removed === 0 && ul.bv2FramesGone.every((v) => !v) && ul.notesAlive &&
    ul.batchWhy === 'time-unverifiable-batch-retained')) fail.push('unverifiableLocal')
  out.ok = fail.length === 0
  out.failed = fail
} catch (e) {
  out.fatal = String(e && e.stack || e)
} finally {
  for (const d of tmpRoots) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
}
process.stdout.write('C1610_JSON=' + JSON.stringify(out))
