/**
 * C631/C632 返修补判据取证夹具（派单 20261209-1346-DSH）。
 * 复用 _临时/整体审查分流/repro-astra-gaps.mjs 的隔离根样本结构：
 *   真造 mkdtemp 隔离根（DSH_HOME / BILI_WATCH_CACHE / BILI_WATCH_DEPS 各独立），
 *   真起 index.js 子进程（c1a1a2-child.mjs）触发启动 autoCleanCache，
 *   打 /api/bili-watch/status 从 data.cache.lastAutoClean 读真实统计，watchPaths 真读回存在性。
 * 同时真调 lib/cache-own.mjs 的 probeSharedSourceDependencies / sharedSourceProtected 验缺口1判据。
 * stdout 一行 C631_C632_REWORK_JSON=<json>；不碰真实缓存。
 *
 * 场景（2026-12-09 1600 返修：自动清理淘汰范围四组合，无 manifest 旧批次按 mtime 兼容淘汰；
 * 有 manifest 的可信批次按 at 判保留期，见 C643）：
 *   combo1  源4096B(8天)+帧64B(8天)+meta新鲜(0天)，days=1
 *           → 删帧、留源与 meta：removed=1/源在帧不在meta在/protectedBytes=4096/why=still-has-batch-files
 *   combo2  源4096B(8天)+帧新鲜(0天)+meta新鲜(0天)，days=1、容量充足
 *           → 都不删：removed=0/源帧meta全在
 *   gap1_metaOnly  pN 批次里帧真删掉、只剩 meta.json（新鲜）→ probe.active=true、
 *                  sharedSourceProtected(scope) 仍判 still-has-batch-files（meta.json 也算身份）
 *   combo3  源帧meta 全 8 天前，days=1 → 批次真清空、源自身过期 → 全删正例（源帧meta全没）
 *   combo4  源90MiB(0天/新鲜)+帧110MiB(8天)+meta(8天)，days=1/maxMb=100（配置下限100）
 *           → 1708 帧改为真 manifest+boundFiles 有据项（at 未来、仍时间不可核），承担 200MiB
 *             容量压力；帧/meta 保留、源受保护 protectedBytes=90MiB/why=still-has-batch-files
 *   gap2_capacity     源60MiB(20天前)+独立候选20MiB(10天前)+依赖源帧30MiB(1天前)，
 *                     days=100000/maxMb=100（不触发期限，靠容量续挑）→ 独立候选20MiB被删、
 *                     源帧保住、protectedBytes=60MiB、remainingOverLimit 与实际剩额一致、
 *                     protectedFrames 非空。1708：依赖帧改为真 manifest+boundFiles 有据项
 *                     （at 未来、时间不可核），承担同一容量压力；不再只靠 meta 名字。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, rmSync, utimesSync, truncateSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename, relative } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fileIdentity, ledgerFilesOf, pDir, readManifest, recordBoundArtifacts, writeManifest as wm } from '../../lib/frames.mjs'
import { framesCacheHit } from '../../lib/media.mjs'
import { bvDirOf } from '../../lib/work-unit.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX = join(ROOT, 'index.js')
const CHILD = join(HERE, 'c1a1a2-child.mjs')
const { SPECIAL_ROOT_NAME } = await import(pathToFileURL(join(ROOT, 'lib/special-root.mjs')).href)
const {
  probeSharedSourceDependencies, sharedSourceProtected,
} = await import(pathToFileURL(join(ROOT, 'lib/cache-own.mjs')).href)
const { CACHE_MARK } = await import(pathToFileURL(join(ROOT, 'lib/consts.mjs')).href)

const tmpBase = realpathSync(tmpdir())
const tmpRoots = []
const baseEnv = (over) => {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME']) delete env[k]
  return { ...env, ...over }
}
const NOW = Date.now()
const DAY = 86400000
const MiB = 1024 * 1024
const stamp = (daysAgo) => (NOW - daysAgo * DAY) / 1000

function makeRoot(tag) {
  const root = mkdtempSync(join(tmpBase, 'c631-' + tag + '-'))
  tmpRoots.push(root)
  const cache = join(root, SPECIAL_ROOT_NAME)
  const home = join(root, 'home'); const deps = join(root, 'deps')
  mkdirSync(cache, { recursive: true }); mkdirSync(home, { recursive: true }); mkdirSync(deps, { recursive: true })
  writeFileSync(join(cache, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  return { tag, root, cache, home, deps, cfg: join(deps, 'cache-config.json') }
}
function writeCfg(s, { days, maxMb, mode }) {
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
  const la = cache && cache.lastAutoClean
  return {
    rc: r.status, code: call0 ? call0.code : null,
    lastAutoClean: la,
    exists: (call0 && call0.files || []).map((f) => !!f.exists),
    stderrTail: String(r.stderr || '').slice(-200),
  }
}
// 在 pN 下造一个共享源 + 批次（meta.json + 可选帧），返回路径。
function makePn(s, bv, { sourceSize, sourceDays, frameSize, frameDays, metaDays, withFrame = true }) {
  const p1 = join(s.cache, bv, 'frames', 'p1')
  mkdirSync(p1, { recursive: true })
  const source = join(p1, 'source.mp4')
  writeFileSync(source, 'x')
  truncateSync(source, sourceSize)
  utimesSync(source, stamp(sourceDays), stamp(sourceDays))
  const batch = join(p1, '2s'); mkdirSync(batch, { recursive: true })
  const meta = join(batch, 'meta.json')
  writeFileSync(meta, JSON.stringify({ files: withFrame ? [bv + '-01.jpg'] : [], at: NOW, tag: '2s' }))
  utimesSync(meta, stamp(metaDays), stamp(metaDays))
  let frame = null
  if (withFrame) {
    frame = join(batch, bv + '-01.jpg')
    writeFileSync(frame, 'y')
    truncateSync(frame, frameSize)
    utimesSync(frame, stamp(frameDays), stamp(frameDays))
  }
  return { p1, source, batch, meta, frame }
}

function makeBoundBatch(pn, bv, step, at, { sizes = [256], frameDays = 8 } = {}) {
  const dir = join(pn, `${step}s`)
  mkdirSync(dir, { recursive: true })
  const paths = sizes.map((size, i) => {
    const path = join(dir, `${bv}-${String(i + 1).padStart(2, '0')}.jpg`)
    writeFileSync(path, Buffer.alloc(size, i + 1))
    utimesSync(path, stamp(frameDays), stamp(frameDays))
    return path
  })
  const bindings = paths.map((path) => ({ name: basename(path), ...fileIdentity(path) }))
  recordBoundArtifacts(dir, bindings)
  const files = bindings.map(({ name }) => name)
  if (!files.every((name) => ledgerFilesOf(dir).shaVerified.has(name))) {
    throw new Error('夹具未写成有效的帧绑定凭证')
  }
  wm(dir, { ok: true, bv, p: 1, step, scene: false, frames: files.length, files }, at)
  return { dir, paths, bindings, manifest: join(dir, 'manifest.json'), meta: join(dir, 'meta.json') }
}

function makeSource(pn, bytes) {
  const source = join(pn, 'source.mp4')
  writeFileSync(source, 'source')
  truncateSync(source, bytes)
  utimesSync(source, stamp(8), stamp(8))
  return source
}

function runBatchLocations() {
  const s = makeRoot('batch-path')
  const titledBv = 'BV1zz411rg02'
  const titledDir = join(s.cache, titledBv + '_frames')
  mkdirSync(titledDir)
  const titledPart = pDir(bvDirOf(s.cache, titledBv))
  if (dirname(dirname(titledPart)) !== titledDir) throw new Error('写侧未选中旧标题目录')
  const plainBv = 'BV1zz411rg03'
  const oldTime = NOW - 2 * DAY
  const samples = [
    ['titled', makeBoundBatch(titledPart, titledBv, 2, oldTime, { sizes: [17], frameDays: 0 })],
    ['plain', makeBoundBatch(pDir(bvDirOf(s.cache, plainBv)), plainBv, 2, oldTime, { sizes: [23], frameDays: 0 })],
    ['unknown', makeBoundBatch(titledPart, titledBv, 5, NOW + DAY, { sizes: [29] })],
    ['historical', makeBoundBatch(join(s.cache, 'frames', 'p1'), plainBv, 2, oldTime, { sizes: [31], frameDays: 0 })],
  ]
  const frames = samples.map(([, batch]) => batch.paths[0])
  const credentials = samples.flatMap(([, batch]) => [batch.manifest, batch.meta])
  const original = credentials.map((file) => readFileSync(file, 'utf8'))
  writeCfg(s, { days: 1, maxMb: 100, mode: 'permanent' })
  const result = runStatus(s, frames)
  const receipt = result.lastAutoClean || {}
  const diskBytes = frames.reduce((bytes, file, i) => existsSync(file) ? bytes : bytes + samples[i][1].bindings[0].bytes, 0)
  return {
    rc: result.rc, code: result.code, removed: receipt.removed, bytes: receipt.bytes, diskBytes,
    credentialsUnchanged: credentials.every((file, i) => existsSync(file) && readFileSync(file, 'utf8') === original[i]),
    reportedBatchPaths: receipt.batchVerdicts?.map(({ dir, why }) => ({ dir, why })),
    rows: samples.map(([label, batch], i) => {
      const dir = relative(s.cache, batch.dir)
      const frame = frames[i]
      const name = relative(s.cache, frame)
      const verdict = receipt.batchVerdicts?.find((row) => row.dir === dir)
      return { label, dir, frameExists: existsSync(frame), routeFrameExists: result.exists[i],
        frameUnchanged: existsSync(frame) && fileIdentity(frame).sha256 === batch.bindings[0].sha256,
        removable: verdict?.removable?.includes(basename(frame)) === true,
        batchWhy: verdict?.why ?? null,
        frameWhy: receipt.protectedNames?.find((row) => row.name === name)?.why ?? null }
    }),
  }
}

// 资格异常只改清单，相同布局下每张帧均持真绑定；文件 mtime 有意早于有效批次。
function runTimeProtection({ days, sourceBytes }) {
  const s = makeRoot(`time-${days}`)
  const bv = 'BV1ttttttttt'
  const pn = join(s.cache, bv, 'frames', 'p1')
  const cases = [
    ['future', NOW + DAY], ['zero', 0], ['negative', -1], ['fractional', NOW - 0.5],
    ['string', String(NOW - DAY)], ['missing-at', undefined], ['broken-json', undefined],
  ]
  const samples = cases.map(([label, at], i) => {
    const batch = makeBoundBatch(pn, bv, i + 2, NOW - 8 * DAY)
    const original = readManifest(batch.dir)
    if (!original) throw new Error('夹具未写成帧清单')
    const manifestText = label === 'broken-json' ? '{"at":' : JSON.stringify({ ...original, at })
    writeFileSync(batch.manifest, manifestText)
    return { label, batch, manifestText, metaText: readFileSync(batch.meta, 'utf8') }
  })
  const eligible = makeBoundBatch(pn, bv, 20, NOW - 2 * DAY, { sizes: [512], frameDays: 0 })
  const source = makeSource(pn, sourceBytes)
  writeCfg(s, { days, maxMb: 100, mode: 'permanent' })
  const [eligibleFrame] = eligible.paths
  const result = runStatus(s, [eligibleFrame, source])
  const receipt = result.lastAutoClean || {}
  const protectedCases = samples.map(({ label, batch, manifestText, metaText }) => {
    const [frame] = batch.paths
    const [binding] = batch.bindings
    const relDir = relative(s.cache, batch.dir)
    const relFrame = relative(s.cache, frame)
    return {
      label,
      unchanged: existsSync(frame) && fileIdentity(frame).sha256 === binding.sha256 &&
        existsSync(batch.manifest) && readFileSync(batch.manifest, 'utf8') === manifestText &&
        existsSync(batch.meta) && readFileSync(batch.meta, 'utf8') === metaText,
      why: receipt.batchVerdicts?.find((e) => e.dir === relDir && e.unknownBatch)?.why,
      frameWhy: receipt.protectedNames?.find((e) => e.name === relFrame)?.why,
    }
  })
  return {
    rc: result.rc, code: result.code, removed: receipt.removed, bytes: receipt.bytes,
    diskBytes: result.exists[0] === false ? eligible.bindings[0].bytes : 0, protectedCases,
    protectedBatchBytes: receipt.protectedBatchBytes, protectedBytes: receipt.protectedBytes,
    sourceBytes: result.exists[1] ? statSync(source).size : null,
    sourceWhy: receipt.protectedSources?.find((e) => e.name === relative(s.cache, source).replace(/\\/g, '/'))?.why,
    remainingOverLimit: receipt.remainingOverLimit, stderrTail: result.stderrTail,
  }
}

function runCapacityStop() {
  const s = makeRoot('bound-cap-stop')
  const bv = 'BV1sssssssss'
  const pn = join(s.cache, bv, 'frames', 'p1')
  const frameBytes = 64 * 1024
  const batch = makeBoundBatch(pn, bv, 2, NOW - 2 * DAY, { sizes: [frameBytes, frameBytes] })
  const source = makeSource(pn, 100 * MiB - 96 * 1024)
  const manifestBefore = readFileSync(batch.manifest, 'utf8')
  const metaBefore = readFileSync(batch.meta, 'utf8')
  const cacheHit = (names) => framesCacheHit(readManifest(batch.dir), 2, false, null, names)
  const beforeHit = cacheHit(batch.bindings.map((binding) => binding.name))
  writeCfg(s, { days: 30, maxMb: 100, mode: 'permanent' })
  const result = runStatus(s, [...batch.paths, source])
  const receipt = result.lastAutoClean || {}
  const remaining = batch.paths.filter((_, i) => result.exists[i])
  const remainingNames = remaining.map((path) => basename(path))
  return {
    rc: result.rc, code: result.code, removed: receipt.removed, bytes: receipt.bytes,
    diskBytes: batch.bindings.reduce((bytes, binding, i) => bytes + (result.exists[i] === false ? binding.bytes : 0), 0),
    remainingOverLimit: receipt.remainingOverLimit,
    beforeHit, afterHit: cacheHit(remainingNames), remainingNames,
    credentialsUnchanged: existsSync(batch.manifest) && readFileSync(batch.manifest, 'utf8') === manifestBefore &&
      existsSync(batch.meta) && readFileSync(batch.meta, 'utf8') === metaBefore,
    remainingBound: remainingNames.every((name) => ledgerFilesOf(batch.dir).shaVerified.has(name)),
    sourceBytes: result.exists[2] ? statSync(source).size : null,
    protectedBytes: receipt.protectedBytes,
    sourceWhy: receipt.protectedSources?.find((e) => e.name === relative(s.cache, source).replace(/\\/g, '/'))?.why,
    stderrTail: result.stderrTail,
  }
}

const out = {}
try {
  // ── 组合1：源过期+帧过期+meta 新鲜，days=1 → 无 manifest 帧按自身 mtime 淘汰，
  //    新鲜 meta 只让共享源留下（batchHasIdentity 认 meta），过期帧不再豁免。
  {
    const s = makeRoot('combo1')
    const bv = 'BV1aaaaaaaaa'
    const u = makePn(s, bv, { sourceSize: 4096, sourceDays: 8, frameSize: 64, frameDays: 8, metaDays: 0 })
    writeCfg(s, { days: 1, maxMb: 100000, mode: 'permanent' })
    const before = { source: statSync(u.source).size, frame: statSync(u.frame).size }
    const r = runStatus(s, [u.source, u.frame, u.meta])
    const la = r.lastAutoClean || {}
    out.combo1 = {
      rc: r.rc, code: r.code,
      removed: la.removed, protectedBytes: la.protectedBytes,
      protectedSources: la.protectedSources,
      protectedFramesLen: (la.protectedFrames || []).length,
      sourceExists: r.exists[0], frameExists: r.exists[1], metaExists: r.exists[2],
      before,
      why: (la.protectedSources || [])[0]?.why ?? null,
      // A节返修：无 manifest 的 BV 批次时间不可核 → 帧保留、报原因，不落 mtime 队列。
      unknownBatchDecisions: (la.batchVerdicts || []).filter((x) => x.unknownBatch === true),
      frameKeptWhy: (la.protectedNames || []).find((p) => p.name.endsWith('-01.jpg'))?.why ?? null,
      stderrTail: r.stderrTail,
    }
  }
  // ── 组合2：源过期+帧新鲜+meta 新鲜，days=1、容量充足 → 全不删。
  {
    const s = makeRoot('combo2')
    const bv = 'BV1eeeeeeeee'
    const u = makePn(s, bv, { sourceSize: 4096, sourceDays: 8, frameSize: 64, frameDays: 0, metaDays: 0 })
    writeCfg(s, { days: 1, maxMb: 100000, mode: 'permanent' })
    const r = runStatus(s, [u.source, u.frame, u.meta])
    const la = r.lastAutoClean || {}
    out.combo2 = {
      rc: r.rc, code: r.code,
      removed: la.removed, protectedBytes: la.protectedBytes,
      sourceExists: r.exists[0], frameExists: r.exists[1], metaExists: r.exists[2],
      stderrTail: r.stderrTail,
    }
  }
  // ── 缺口1 样本 B：帧真删到只剩 meta.json，源仍保护（meta.json 也算身份残留）。
  //    直接调 lib 函数：probe 在处置前记录范围，sharedSourceProtected 带 scope 按删后残留判。
  {
    const s = makeRoot('gap1-metaonly')
    const u = makePn(s, 'BV1bbbbbbbbb', { sourceSize: 4096, sourceDays: 8, frameSize: 64, frameDays: 8, metaDays: 0, withFrame: false })
    const cutoff = NOW - 1 * DAY
    const scope = probeSharedSourceDependencies(u.p1, cutoff)
    const verdict = sharedSourceProtected(u.p1, scope)
    out.gap1_metaOnly = {
      scopeActive: scope.active,
      scopeBatches: scope.batches.map((b) => ({ name: b.name, hadLock: b.hadLock, unreadable: b.unreadable, active: b.active, hasIdentity: b.hasIdentity })),
      protected: verdict.protected, why: verdict.why, bytes: verdict.bytes,
      sourceExists: existsSync(u.source),
    }
  }
  // ── 组合3：源帧 meta 全 8 天前，days=1 → 依赖范围删后清空、源自身过期 → 全删正例。
  {
    const s = makeRoot('combo3')
    const u = makePn(s, 'BV1ccccccccc', { sourceSize: 4096, sourceDays: 8, frameSize: 64, frameDays: 8, metaDays: 8 })
    writeCfg(s, { days: 1, maxMb: 100000, mode: 'permanent' })
    const r = runStatus(s, [u.source, u.frame, u.meta])
    const la = r.lastAutoClean || {}
    out.combo3 = {
      rc: r.rc, code: r.code, removed: la.removed, protectedBytes: la.protectedBytes,
      sourceExists: r.exists[0], frameExists: r.exists[1], metaExists: r.exists[2],
      // A节返修：无 manifest 的 BV 批次时间不可核 → 整批保留（帧/meta/源全留）。
      unknownBatchDecisions: (la.batchVerdicts || []).filter((x) => x.unknownBatch === true),
      frameKeptWhy: (la.protectedNames || []).find((p) => p.name.endsWith('-01.jpg'))?.why ?? null,
      stderrTail: r.stderrTail,
    }
  }
  // ── 组合4：源新鲜(0天)+帧/meta 过期(8天)，初始 200MiB>100MiB 使源进容量候选段；
  //    cacheCfg() 把 maxMb 夹到下限 100，故阈值取 100MiB。帧与 meta 先删后
  //    total=90MiB<=100MiB，源自身未过期、不再需回收容量 → fresh-kept。
  {
    const s = makeRoot('combo4')
    // 1708：帧从 makePn（只靠 meta 名字）改为真 manifest + boundFiles 有据项，at 置未来仍时间不可核。
    //   旧样本靠 110MiB 无凭证帧制造 200MiB 压力，归属分离后不再计入；改用有据帧承担同一压力，
    //   「时间不可核保留 + 源受保护 protectedBytes=90MiB」的文件保护检查不变。
    const bv = 'BV1fffffffff'
    const pn = join(s.cache, bv, 'frames', 'p1')
    mkdirSync(pn, { recursive: true })
    const source = makeSource(pn, 90 * 1024 * 1024)
    utimesSync(source, stamp(0), stamp(0))
    const batch = makeBoundBatch(pn, bv, 2, NOW + DAY, { sizes: [110 * 1024 * 1024], frameDays: 8 })
    writeCfg(s, { days: 1, maxMb: 100, mode: 'permanent' })
    const r = runStatus(s, [source, batch.paths[0], batch.meta])
    const la = r.lastAutoClean || {}
    out.combo4 = {
      rc: r.rc, code: r.code, removed: la.removed, protectedBytes: la.protectedBytes,
      protectedSources: la.protectedSources,
      sourceExists: r.exists[0], frameExists: r.exists[1], metaExists: r.exists[2],
      why: (la.protectedSources || [])[0]?.why ?? null,
      remainingOverLimit: la.remainingOverLimit,
      // A节返修：无 manifest 的 BV 批次时间不可核 → 帧/meta 保留，源仍受保护。
      unknownBatchDecisions: (la.batchVerdicts || []).filter((x) => x.unknownBatch === true),
      stderrTail: r.stderrTail,
    }
  }
  // ── 缺口2 容量续挑：源60MiB(20天前)+独立候选20MiB(10天前)+依赖源帧30MiB(1天前)，
  //    days=5/maxMb=100 → 独立候选删、源帧留、protectedBytes=60MiB、容量达标即停。
  {
    const s = makeRoot('gap2-cap')
    const bv = 'BV1ddddddddd'
    // 1708：依赖源帧从 makePn（只有 meta.json、只靠名字）改为有据项——真 manifest +
    //   boundFiles sha256，at 置未来（时间不可核 → 计入预算且保留）。旧样本靠名字制造
    //   容量压力，归属分离后不再计入；改用有据帧承担同一压力，文件保护检查一字不改。
    const pn = join(s.cache, bv, 'frames', 'p1')
    mkdirSync(pn, { recursive: true })
    const batch = makeBoundBatch(pn, bv, 2, NOW + DAY, { sizes: [30 * 1024 * 1024], frameDays: 1 })
    const source = makeSource(pn, 60 * 1024 * 1024)
    utimesSync(source, stamp(20), stamp(20))
    const frame = batch.paths[0]
    // 独立候选：另一个 BV 的帧文件（20MiB，10天前），不在任何 pN 里。
    // days=100000 不触发期限淘汰，靠容量续挑删（缺口2核心：受保护源后继续挑下一个候选）。
    const bv2 = 'BV1bbbbbbbbb'
    const independent = join(s.cache, bv2, bv2 + '-01.jpg')
    mkdirSync(dirname(independent), { recursive: true })
    writeFileSync(independent, 'z'); truncateSync(independent, 20 * 1024 * 1024)
    utimesSync(independent, stamp(10), stamp(10))
    writeCfg(s, { days: 100000, maxMb: 100, mode: 'permanent' })
    const r = runStatus(s, [source, frame, independent])
    const la = r.lastAutoClean || {}
    const MiB = 1024 * 1024
    out.gap2_capacity = {
      rc: r.rc, code: r.code, removed: la.removed, bytes: la.bytes,
      protectedBytes: la.protectedBytes,
      protectedBytesMiB: (la.protectedBytes || 0) / MiB,
      protectedFramesLen: (la.protectedFrames || []).length,
      protectedSources: la.protectedSources,
      remainingOverLimit: la.remainingOverLimit,
      // 实际剩额口径：源60MiB + 帧30MiB = 90MiB，limit=100MiB → 剩额 0；
      // 独立候选20MiB 若未删则 total=110MiB、剩额 10MiB，可据此反证容量续挑。
      expectRemainingBytes: 0,
      sourceExists: r.exists[0], frameExists: r.exists[1], independentExists: r.exists[2],
      stderrTail: r.stderrTail,
    }
  }
  // ── 组合5（A节返修）：同一棵缓存树里，未知批次（只有 meta.json 无 manifest）
  //    的帧保留、合格批次（真 manifest + 双凭证 sha256）的帧照常删除——证实「区分」而非「统一保留」。
  {
    const s = makeRoot('combo5-mixed')
    // 未知批次：源过期 + 帧8天前 + 只有 meta.json（时间不可核）
    const unknown = makePn(s, 'BV1ggggggggg', { sourceSize: 4096, sourceDays: 8, frameSize: 64, frameDays: 8, metaDays: 8 })
    // 合格批次：真 writeManifest(at=8天前) + meta.json v2 boundFiles(sha256 吻合)，帧8天前
    const bvOk = 'BV1hhhhhhhhh'
    const okDir = join(s.cache, bvOk, 'frames', 'p1', '2s')
    mkdirSync(okDir, { recursive: true })
    const okFrame = join(okDir, bvOk + '-01.jpg')
    writeFileSync(okFrame, 'y'); truncateSync(okFrame, 64)
    utimesSync(okFrame, stamp(8), stamp(8))
    wm(okDir, { ok: true, bv: bvOk, p: 1, frames: 1, files: [bvOk + '-01.jpg'] }, NOW - 8 * DAY)
    const sha = createHash('sha256').update(readFileSync(okFrame)).digest('hex')
    writeFileSync(join(okDir, 'meta.json'), JSON.stringify({
      ledgerVersion: 2,
      files: [{ name: bvOk + '-01.jpg' }],
      boundFiles: [{ name: bvOk + '-01.jpg', dir: okDir, bytes: 64, sha256: sha }],
    }))
    writeCfg(s, { days: 1, maxMb: 100000, mode: 'permanent' })
    const r = runStatus(s, [unknown.frame, okFrame])
    const la = r.lastAutoClean || {}
    out.combo5_mixed = {
      rc: r.rc, code: r.code, removed: la.removed,
      unknownFrameExists: r.exists[0],     // 未知批次帧：应保留 true
      qualifiedFrameExists: r.exists[1],   // 合格批次帧：应删除 false
      unknownBatchDecisions: (la.batchVerdicts || []).filter((x) => x.unknownBatch === true),
      qualifiedVerdicts: (la.batchVerdicts || []).filter((x) => String(x.dir).includes(bvOk)),
      stderrTail: r.stderrTail,
    }
  }
  // ── 组合6（A节 P1-1 回归）：BV_标题 目录（lib/work-unit.mjs 的 BV_DIR_RE 口径）
  //    与纯 BV 目录一样，时间不可核的批次帧必须整批保留，不因目录名带标题落回 mtime 队列。
  {
    const s = makeRoot('combo6-bvtitle')
    const bv = 'BV1iiiiiiiii'
    const dirName = bv + '_我的视频标题'
    const p1 = join(s.cache, dirName, 'frames', 'p1')
    mkdirSync(p1, { recursive: true })
    const source = join(p1, 'source.mp4'); writeFileSync(source, 'x'); truncateSync(source, 4096)
    utimesSync(source, stamp(8), stamp(8))
    const batch = join(p1, '2s'); mkdirSync(batch)
    const meta = join(batch, 'meta.json')
    writeFileSync(meta, JSON.stringify({ files: [bv + '-01.jpg'], at: NOW, tag: '2s' }))
    utimesSync(meta, stamp(8), stamp(8))
    const frame = join(batch, bv + '-01.jpg')
    writeFileSync(frame, 'y'); truncateSync(frame, 64); utimesSync(frame, stamp(8), stamp(8))
    writeCfg(s, { days: 1, maxMb: 100000, mode: 'permanent' })
    const r = runStatus(s, [frame, meta])
    const la = r.lastAutoClean || {}
    out.combo6_bvtitle = {
      rc: r.rc, code: r.code, removed: la.removed,
      frameExists: r.exists[0], metaExists: r.exists[1],
      unknownBatchDecisions: (la.batchVerdicts || []).filter((x) => x.unknownBatch === true),
      frameKeptWhy: (la.protectedNames || []).find((p) => p.name.endsWith('-01.jpg'))?.why ?? null,
      stderrTail: r.stderrTail,
    }
  }
  out.timeExpiry = runTimeProtection({ days: 1, sourceBytes: 4096 })
  out.timeCapacity = runTimeProtection({ days: 30, sourceBytes: 100 * MiB })
  out.boundCapacityStop = runCapacityStop()
  out.batchLocations = runBatchLocations()
  out.fatal = null
} catch (e) {
  out.fatal = String((e && e.stack) || e)
} finally {
  for (const r of tmpRoots) {
    try {
      const resolved = realpathSync(r)
      if (resolved === r && dirname(resolved) === tmpBase && basename(resolved).startsWith('c631-')) {
        rmSync(resolved, { recursive: true, force: true })
      }
    } catch {}
  }
}
console.log('C631_C632_REWORK_JSON=' + JSON.stringify(out))
