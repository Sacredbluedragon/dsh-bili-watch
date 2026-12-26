/**
 * 1713 源专项 / 1823 边界取证夹具。
 *
 * A 部分（直调 lib，真造 mkdtemp 隔离根、真写、真读回）：
 *   - sourceProvenState 四态真判定 proven / mismatch / legacy / unproven；
 *   - mismatch 一票否决：凭据 bytes/sha 失配即便兄弟批次有 BV 帧名，仍判 mismatch（旧逻辑
 *     会靠 sourceHasProvenBatchSibling 把它认领成受管源，放宽删除授权）；
 *   - 写入侧闭环：recordWrites 真写 → sourceProvenState 读作 proven（与 look.mjs 写入侧同函数）；
 *   - 凭证新旧：meta.json.writes 落盘时间很旧仍判 proven（跨轮凭据新旧不改变身份）。
 *
 * B 部分（真起 index.js 子进程，两轮独立进程）：
 *   - proven 源（有吻合凭据、兄弟批次帧已清空）→ 仍计入受管预算 → remainingOverLimit>0、
 *     源受保护不删，两轮一致；
 *   - unproven / mismatch 源 → 保留占盘但不计入受管预算 → remainingOverLimit=0、不删；
 *   - legacy 源（无凭据但兄弟批次有可证帧）→ 旧证沿用、仍受保护不改判据。
 *
 * stdout 一行 C1713_JSON=<json>。所有场景独立隔离根，不碰真实缓存。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync, truncateSync, closeSync, openSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX = join(ROOT, 'index.js')
const CHILD = join(HERE, 'c1a1a2-child.mjs')
const { SPECIAL_ROOT_NAME } = await import(pathToFileURL(join(ROOT, 'lib/special-root.mjs')).href)
const { CACHE_MARK } = await import(pathToFileURL(join(ROOT, 'lib/consts.mjs')).href)
const { writeManifest } = await import(pathToFileURL(join(ROOT, 'lib/frames.mjs')).href)
const { sourceProvenState } = await import(pathToFileURL(join(ROOT, 'lib/cache-own.mjs')).href)

const tmpRoots = []
const baseEnv = (over) => {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME']) delete env[k]
  return { ...env, ...over }
}
const NOW = Date.now()
const DAY = 86400000
const stamp = (daysAgo) => (NOW - daysAgo * DAY) / 1000
const sha = (buf) => createHash('sha256').update(buf).digest('hex')

/** 造 pN 目录 + source.mp4 + 可选 writes 凭据 + 可选兄弟批次帧。返回路径集合。 */
function makePn(parent, tag, { content = 'x', bytes = 4096, writes = '', siblingFrames = 0, metaAge = 0, noMeta = false } = {}) {
  const p1 = join(parent, tag, 'frames', 'p1')
  mkdirSync(p1, { recursive: true })
  const source = join(p1, 'source.mp4')
  const buf = Buffer.alloc(bytes, content.charCodeAt(0))
  writeFileSync(source, buf)
  utimesSync(source, stamp(8), stamp(8))
  // 写入闭环场景不预写 meta：让 recordWrites 走空账初始化（与 look.mjs 首次落盘一致），
  // 预写 version:1 会被它判成 borrowed 用户账本而拒写。
  if (!noMeta) {
    const meta = { version: 1 }
    if (writes) {
      meta.ledgerVersion = 2
      meta.writes = {}
      // writes 记录故意失配：记另一份内容的 sha（同名换源场景）。
      const recBuf = writes === 'mismatch' ? Buffer.alloc(bytes, 'A'.charCodeAt(0)) : buf
      meta.writes[resolve(source)] = { bytes, sha256: sha(recBuf) }
    }
    const metaPath = join(p1, 'meta.json')
    writeFileSync(metaPath, JSON.stringify(meta))
    if (metaAge) utimesSync(metaPath, stamp(metaAge), stamp(metaAge))
  }
  for (let i = 1; i <= siblingFrames; i++) {
    const batch = join(p1, '2s' + i)
    mkdirSync(batch, { recursive: true })
    writeFileSync(join(batch, 'BV1aaaaaaaaa-0' + i + '.jpg'), 'y')
    writeFileSync(join(batch, 'meta.json'), JSON.stringify({ files: ['BV1aaaaaaaaa-0' + i + '.jpg'], at: NOW }))
  }
  return { p1, source, metaPath: join(p1, 'meta.json') }
}

/** B 部分场景：完整隔离缓存根，可选 source 凭据 + 兄弟批次身份残留。 */
function makeScene(tag, { proven = false, mismatch = false, legacyFrames = 0, identityMeta = true, mb = 120 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'c1713-' + tag + '-'))
  tmpRoots.push(root)
  const cache = join(root, SPECIAL_ROOT_NAME)
  const home = join(root, 'home'); const deps = join(root, 'deps')
  mkdirSync(cache, { recursive: true }); mkdirSync(home, { recursive: true }); mkdirSync(deps, { recursive: true })
  writeFileSync(join(cache, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  const bv = 'BV1aaaaaaaaa'
  const p1 = join(cache, bv, 'frames', 'p1')
  mkdirSync(p1, { recursive: true })
  const source = join(p1, 'source.mp4')
  closeSync(openSync(source, 'w'))   // truncateSync 要求文件已存在
  truncateSync(source, mb * 1024 * 1024)
  utimesSync(source, stamp(8), stamp(8))   // 源过期 8 天
  const srcSha = sha(readFileSync(source))
  const meta = { version: 1 }
  if (proven || mismatch) {
    meta.ledgerVersion = 2
    meta.writes = {}
    const recSha = mismatch ? sha(Buffer.alloc(1024, 'A')) : srcSha
    meta.writes[resolve(source)] = { bytes: mb * 1024 * 1024, sha256: recSha }
  }
  const metaPath = join(p1, 'meta.json')
  writeFileSync(metaPath, JSON.stringify(meta))
  utimesSync(metaPath, stamp(8), stamp(8))  // 凭据旧（8 天前），验凭证新旧不改变身份
  // 兄弟批次：legacy 场景给可证 BV 帧名；其余场景只留一个新鲜 meta.json 作身份残留。
  const batch = join(p1, '2s')
  mkdirSync(batch, { recursive: true })
  if (legacyFrames) {
    const frame = join(batch, bv + '-01.jpg')
    writeFileSync(frame, 'y'.repeat(64))
    writeManifest(batch, { ok: true, bv, p: 1, frames: 1, files: [bv + '-01.jpg'] }, NOW + DAY)
    utimesSync(frame, stamp(0), stamp(0))
  }
  if (identityMeta) {
    writeFileSync(join(batch, 'meta.json'), JSON.stringify({ files: [bv + '-01.jpg'], at: NOW }))
    utimesSync(join(batch, 'meta.json'), stamp(0), stamp(0))
  }
  writeFileSync(join(deps, 'cache-config.json'), JSON.stringify({ days: 1, maxMb: 100, autoClean: true, deleteMode: 'permanent' }))
  return { tag, root, cache, home, deps, source, p1, metaPath, batchPath: join(batch, 'meta.json') }
}

/** 真起 index.js 子进程打 /status，读 lastAutoClean + 源存在性。 */
function runStatus(s) {
  const plan = { calls: [{ method: 'GET', path: '/api/bili-watch/status' }], watchPaths: [s.source, s.metaPath, s.batchPath] }
  const r = spawnSync(process.execPath, [CHILD, JSON.stringify(plan), IDX], {
    env: baseEnv({ DSH_HOME: s.home, BILI_WATCH_CACHE: s.cache, BILI_WATCH_DEPS: s.deps }),
    encoding: 'utf8', timeout: 120000, cwd: ROOT, maxBuffer: 8 * 1024 * 1024,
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
    files: call0 && call0.files ? call0.files.map((f) => !!f.exists) : null,
    sourceExists: call0 && call0.files ? !!call0.files[0].exists : existsSync(s.source),
    lastAutoClean: la || null,
    stderrTail: String(r.stderr || '').slice(-200),
  }
}

const out = {}
try {
  // ── A 部分：四态真判定 + 写入闭环 ──────────────────────────────────────────
  const aRoot = mkdtempSync(join(tmpdir(), 'c1713-states-'))
  tmpRoots.push(aRoot)
  const provenPn = makePn(aRoot, 'proven', { writes: 'match', metaAge: 8 })
  const mismatchPn = makePn(aRoot, 'mismatch', { writes: 'mismatch', siblingFrames: 1 })
  const legacyPn = makePn(aRoot, 'legacy', { siblingFrames: 1 })
  const unprovenPn = makePn(aRoot, 'unproven', {})
  out.states = {
    proven: sourceProvenState(provenPn.p1, 1),
    mismatch: sourceProvenState(mismatchPn.p1, 1),
    legacy: sourceProvenState(legacyPn.p1, 1),
    unproven: sourceProvenState(unprovenPn.p1, 1),
  }
  // 写入闭环：真调 recordWrites（写入侧 look.mjs 同函数）→ 读回 proven。
  const { recordWrites } = await import(pathToFileURL(join(ROOT, 'lib/frames.mjs')).href)
  const loopPn = makePn(aRoot, 'writeloop', { noMeta: true })
  const loopBuf = readFileSync(loopPn.source)
  const loopOk = recordWrites(loopPn.p1, [{ path: loopPn.source, bytes: loopBuf.length, sha256: sha(loopBuf) }])
  out.writeLoop = { ok: loopOk, state: sourceProvenState(loopPn.p1, 1) }

  // ── B 部分：计量口径，两轮独立进程 ────────────────────────────────────────
  const scenes = {
    proven: makeScene('proven', { proven: true }),
    unproven: makeScene('unproven', {}),
    mismatch: makeScene('mismatch', { mismatch: true, legacyFrames: 1 }),
    legacy: makeScene('legacy', { legacyFrames: 1 }),
  }
  out.rounds = {}
  for (const [k, s] of Object.entries(scenes)) {
    const r1 = runStatus(s)
    const r2 = runStatus(s)   // 第二轮独立进程：验证进程重启 + 凭据持久稳定
    const brief = (r) => ({
      rc: r.rc, code: r.code,
      files: r.files,   // [source, meta.json(writes 凭据), batch meta.json] 存在性
      sourceExists: r.sourceExists,
      removed: r.lastAutoClean?.removed,
      remainingOverLimit: r.lastAutoClean?.remainingOverLimit,
      protectedBytes: r.lastAutoClean?.protectedBytes,
      sourceStates: r.lastAutoClean?.sourceStates,
      protectedSources: (r.lastAutoClean?.protectedSources || []).map((p) => ({ why: p.why, bytes: p.bytes })),
      protectedNames: (r.lastAutoClean?.protectedNames || []).filter((n) => String(n.name).includes('source.mp4') || String(n.why).includes('source-')),
      stderrTail: r.stderrTail,
    })
    out.rounds[k] = { r1: brief(r1), r2: brief(r2) }
  }
  out.fatal = null
} catch (e) {
  out.fatal = String((e && e.stack) || e)
} finally {
  for (const r of tmpRoots) { try { rmSync(r, { recursive: true, force: true }) } catch {} }
}
console.log('C1713_JSON=' + JSON.stringify(out))
