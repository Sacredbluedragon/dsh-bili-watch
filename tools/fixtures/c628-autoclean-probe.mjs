/**
 * C628 取证夹具：2026-12-09 三项修复第1项「共享源保护 + autoCleanCache 两轮删除」。
 * 复用 _临时/缓存切换施工/probe1-autoclean-shared-source.mjs 的模式：
 *   起真 index.js 子进程（c1a1a2-child.mjs）→ apply(ctx) 触发启动 autoCleanCache({force:true})
 *   → 打 /api/bili-watch/status 从 data.cache.lastAutoClean 读真实统计，watchPaths 读回文件存在性。
 * 每场景独立隔离根（DSH_HOME / BILI_WATCH_CACHE / BILI_WATCH_DEPS 各指独立 mkdtemp），
 * 不碰真实缓存。同时真调 lib/cache-own.mjs 的 sharedSourceProtected /
 * sourceHasProvenBatchSibling 验四类 why 覆盖。stdout 一行 C628_AUTOCLEAN_JSON=<json>。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX = join(ROOT, 'index.js')
const CHILD = join(HERE, 'c1a1a2-child.mjs')
const { SPECIAL_ROOT_NAME } = await import(pathToFileURL(join(ROOT, 'lib/special-root.mjs')).href)
const { sharedSourceProtected, sourceHasProvenBatchSibling } = await import(pathToFileURL(join(ROOT, 'lib/cache-own.mjs')).href)
const { CACHE_MARK } = await import(pathToFileURL(join(ROOT, 'lib/consts.mjs')).href)
const { writeManifest } = await import(pathToFileURL(join(ROOT, 'lib/frames.mjs')).href)

const tmpRoots = []
const baseEnv = (over) => {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME']) delete env[k]
  return { ...env, ...over }
}
const NOW = Date.now()
const DAY = 86400000
const stamp = (daysAgo) => (NOW - daysAgo * DAY) / 1000

function makeScene(tag) {
  const root = mkdtempSync(join(tmpdir(), 'c628-' + tag + '-'))
  tmpRoots.push(root)
  const cache = join(root, SPECIAL_ROOT_NAME)
  const home = join(root, 'home'); const deps = join(root, 'deps')
  mkdirSync(cache, { recursive: true }); mkdirSync(home, { recursive: true }); mkdirSync(deps, { recursive: true })
  writeFileSync(join(cache, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  const bv = 'BV1aaaaaaaaa'
  const p1 = join(cache, bv, 'frames', 'p1')
  mkdirSync(p1, { recursive: true })
  writeFileSync(join(cache, bv, 'meta.json'), JSON.stringify({ files: [bv + '-01.jpg'], at: NOW }))
  const source = join(p1, 'source.mp4')
  writeFileSync(source, 'x'.repeat(4096))
  utimesSync(source, stamp(8), stamp(8))
  const batch = join(p1, '2s')
  mkdirSync(batch, { recursive: true })
  const frame = join(batch, bv + '-01.jpg')
  writeFileSync(frame, 'y'.repeat(64))
  writeFileSync(join(batch, 'meta.json'), JSON.stringify({ files: [bv + '-01.jpg'], at: NOW, tag: '2s' }))
  utimesSync(frame, stamp(0), stamp(0))
  utimesSync(join(batch, 'meta.json'), stamp(0), stamp(0))
  return { tag, root, cache, home, deps, source, frame, batch, p1, cfg: join(deps, 'cache-config.json') }
}
function writeCfg(s, { days, maxMb, mode }) {
  writeFileSync(s.cfg, JSON.stringify({ days, maxMb, autoClean: true, deleteMode: mode }))
}
// 真起子进程打 /status；watchPaths = source + frame，读回存在性。
function runStatus(s) {
  const plan = { calls: [{ method: 'GET', path: '/api/bili-watch/status' }], watchPaths: [s.source, s.frame] }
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
    rc: r.status,
    code: call0 ? call0.code : null,
    lastAutoClean: la,
    cacheCfg: cache ? { deleteMode: cache.deleteMode } : null,
    sourceExists: call0 && call0.files ? !!call0.files[0].exists : existsSync(s.source),
    frameExists: call0 && call0.files ? !!call0.files[1].exists : existsSync(s.frame),
    stderrTail: String(r.stderr || '').slice(-200),
  }
}

const out = {}
try {
  // A 期限淘汰：days=1 让 source(8天前)过期、frame(今天)不过期 → 批次部分保留反例，源必须留住。
  for (const mode of ['permanent', 'recycle']) {
    const s = makeScene('A-' + mode)
    writeCfg(s, { days: 1, maxMb: 100000, mode })
    const r = runStatus(s)
    out['A_' + mode] = {
      mode, cfg: { days: 1, maxMb: 100000 },
      removed: r.lastAutoClean?.removed, protectedBytes: r.lastAutoClean?.protectedBytes,
      protectedSources: r.lastAutoClean?.protectedSources,
      failedLen: (r.lastAutoClean?.failed || []).length,
      deleteMode: r.lastAutoClean?.deleteMode,
      sourceExists: r.sourceExists, frameExists: r.frameExists, rc: r.rc, code: r.code,
    }
  }
  // B 容量淘汰：days 巨大不触发期限，maxMb=100（下限），source 与 frame 各撑到 60MB → 总量 120MB 超限。
  //   1708：帧改为真 manifest+boundFiles 有据项、at 置未来（时间不可核 → 保留但计入预算）。
  //   旧样本帧只靠 meta 名字制造压力，归属分离后不再计入、total 不超限、removed 变 0；
  //   改用有据帧承担同一 120MB 压力，「散件删 1 / 源帧保留 / protectedBytes=60MB」检查不变。
  for (const mode of ['permanent', 'recycle']) {
    const s = makeScene('B-' + mode)
    truncateSync(s.source, 60 * 1024 * 1024); utimesSync(s.source, stamp(8), stamp(8))
    truncateSync(s.frame, 60 * 1024 * 1024); utimesSync(s.frame, stamp(0), stamp(0))
    const bv = 'BV1aaaaaaaaa'
    writeManifest(s.batch, { ok: true, bv, p: 1, frames: 1, files: [bv + '-01.jpg'] }, NOW + DAY)
    const sha = createHash('sha256').update(readFileSync(s.frame)).digest('hex')
    writeFileSync(join(s.batch, 'meta.json'), JSON.stringify({
      ledgerVersion: 2,
      files: [{ name: bv + '-01.jpg' }],
      boundFiles: [{ name: bv + '-01.jpg', dir: s.batch, bytes: 60 * 1024 * 1024, sha256: sha }],
    }))
    writeCfg(s, { days: 100000, maxMb: 100, mode })
    const r = runStatus(s)
    out['B_' + mode] = {
      mode, cfg: { days: 100000, maxMb: 100 },
      removed: r.lastAutoClean?.removed, protectedBytes: r.lastAutoClean?.protectedBytes,
      protectedSources: r.lastAutoClean?.protectedSources,
      failedLen: (r.lastAutoClean?.failed || []).length,
      deleteMode: r.lastAutoClean?.deleteMode,
      sourceExists: r.sourceExists, frameExists: r.frameExists, rc: r.rc, code: r.code,
    }
  }
  // C 批次清完可释放源：source 与批次都过期（8天前），days=1 → 两轮都删，源可被释放。
  {
    const s = makeScene('C-free')
    utimesSync(s.frame, stamp(8), stamp(8))
    utimesSync(join(s.batch, 'meta.json'), stamp(8), stamp(8))
    writeCfg(s, { days: 1, maxMb: 100000, mode: 'permanent' })
    const r = runStatus(s)
    out.C_free = {
      removed: r.lastAutoClean?.removed, protectedBytes: r.lastAutoClean?.protectedBytes,
      protectedSources: r.lastAutoClean?.protectedSources,
      sourceExists: r.sourceExists, frameExists: r.frameExists, rc: r.rc, code: r.code,
    }
  }
  // ── A节返修后新增：合格批次（真 manifest.at + v2 boundFiles sha256）清完可释放源。
  //    无 manifest 的未知批次现在整批保留（C_free 场景），"清完释放源"要由合格批次验：
  //    帧有可核凭证 → removable 删；凭证文件 mtime 也过期 → 批次身份清空 → 第二轮放源。
  {
    const s = makeScene('C-free-qualified')
    const bv = 'BV1aaaaaaaaa'
    const frame = s.frame
    utimesSync(frame, stamp(8), stamp(8))
    utimesSync(s.source, stamp(8), stamp(8))
    // 真 writeManifest：at=8天前（过期）
    writeManifest(s.batch, { ok: true, bv, p: 1, frames: 1, files: [bv + '-01.jpg'] }, NOW - 8 * DAY)
    // v2 boundFiles：sha256 按盘上真实字节算（truncate 到 64B 后的内容）
    const sha = createHash('sha256').update(readFileSync(frame)).digest('hex')
    const metaPath = join(s.batch, 'meta.json')
    writeFileSync(metaPath, JSON.stringify({
      ledgerVersion: 2,
      files: [{ name: bv + '-01.jpg' }],
      boundFiles: [{ name: bv + '-01.jpg', dir: s.batch, bytes: 64, sha256: sha }],
    }))
    // 凭证文件也设过期，否则 batchHasIdentity 认 meta 新鲜 → 源仍保护
    utimesSync(join(s.batch, 'manifest.json'), stamp(8), stamp(8))
    utimesSync(metaPath, stamp(8), stamp(8))
    writeCfg(s, { days: 1, maxMb: 100000, mode: 'permanent' })
    const r = runStatus(s)
    const la = r.lastAutoClean || {}
    out.C_freeQualified = {
      removed: la.removed, protectedBytes: la.protectedBytes,
      protectedSources: la.protectedSources,
      sourceExists: r.sourceExists, frameExists: r.frameExists, rc: r.rc, code: r.code,
      batchVerdicts: la.batchVerdicts,
    }
  }
  // sharedSourceProtected 四类 why：真造 pN 目录，真读回。
  {
    const root = mkdtempSync(join(tmpdir(), 'c628-why-'))
    tmpRoots.push(root)
    const p1 = join(root, 'frames', 'p1')
    mkdirSync(p1, { recursive: true })
    // ① still-has-batch-files：带 BV 帧名凭证的可证批次目录仍在。
    const batch = join(p1, '2s'); mkdirSync(batch, { recursive: true })
    writeFileSync(join(batch, 'BV1aaaaaaaaa-01.jpg'), 'y')
    out.why_still = sharedSourceProtected(p1)
    // ② has-lock：单造一个只有 .lock、没有可证批次的 pN（否则①的批次先命中）。
    const pLock = join(root, 'frames', 'pLock'); mkdirSync(pLock, { recursive: true })
    writeFileSync(join(pLock, 'work.lock'), 'lock')
    out.why_lock = sharedSourceProtected(pLock)
    // ③ free：批次删空、锁目录删掉。
    rmSync(join(batch, 'BV1aaaaaaaaa-01.jpg'))
    out.why_free = sharedSourceProtected(p1)
    // ④ unreadable：pnDir 不存在（readdir 抛错）。
    out.why_unreadable = sharedSourceProtected(join(root, 'frames', 'pNoSuch'))
    // sourceHasProvenBatchSibling 正反例。
    const good = join(root, 'frames', 'pGood'); mkdirSync(good, { recursive: true })
    const gb = join(good, '2s'); mkdirSync(gb, { recursive: true })
    writeFileSync(join(gb, 'BV1aaaaaaaaa-01.jpg'), 'y')
    const bad = join(root, 'frames', 'pBad'); mkdirSync(bad, { recursive: true })
    const bb = join(bad, '2s'); mkdirSync(bb, { recursive: true })
    writeFileSync(join(bb, '我的笔记.txt'), 'n')
    out.sibling = {
      good: sourceHasProvenBatchSibling(good, 1),
      bad: sourceHasProvenBatchSibling(bad, 1),
    }
  }
  out.fatal = null
} catch (e) {
  out.fatal = String((e && e.stack) || e)
} finally {
  for (const r of tmpRoots) { try { rmSync(r, { recursive: true, force: true }) } catch {} }
}
console.log('C628_AUTOCLEAN_JSON=' + JSON.stringify(out))
