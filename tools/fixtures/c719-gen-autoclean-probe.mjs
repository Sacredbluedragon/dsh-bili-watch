// C719/C720（派单 20261211-2222-DSH）：gen 写端 `_tasks/<tag>/frames/<step>s` 的后台自动清理
// 枚举与保留期隔离实测。真实缓存只读，全部样本在 mkdtemp 隔离根。
//
// 三层证据，互相印证：
//   ① 真实 autoCleanCache（经 /status 路由触发）对 A(gen/_tasks)/B(local)/C(BV) 三样本的实际处置；
//   ② 抠 index.js 真 walkEntries 函数体、注入真 isOwnedEntry，直接看 entries 收不收 A 帧；
//      正反：注入「把 _tasks 当白名单」的放宽闸门，A 帧应被收进（证明断言锁住的是闸门不放行）。
//   ③ dirStat（真 import）含 _tasks 字节 vs walkEntries 求和（真闸门）不含 —— 锁住两条口径差异。
//
// 输出一行 C719_GEN_JSON=...。
import fs from 'node:fs'
import os from 'node:os'
import path, { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { isOwnedEntry, dirStat } from '../../lib/cache-own.mjs'
import { readManifest } from '../../lib/frames.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const IDX = join(ROOT, 'index.js')
const CHILD = join(ROOT, 'tools/fixtures/c1a1a2-child.mjs')
const DAY = 86400000
const OLD = Date.now() - 40 * DAY
// 真凭证 sha256 = 全文件字节的 sha256（与 frames.mjs:389 fileIdentity 同口径），夹具之前
// 用 .slice 截短是错的，verifyBatch 核不过 → B/C 对照样本不删。
const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const listJpg = (d) => { try { return fs.readdirSync(d).filter((n) => /\.jpg$/i.test(n)).sort() } catch { return [] } }
const aliveAll = (dir, names) => names.length > 0 && names.every((n) => fs.existsSync(path.join(dir, n)))
const goneAll = (dir, names) => names.length > 0 && names.every((n) => !fs.existsSync(path.join(dir, n)))

function makeRoot(label, cfg = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'c719-' + label + '-'))
  const cache = join(root, 'bili_watch_71675f71')
  const home = join(root, 'home')
  const deps = join(root, 'deps')
  roots.push(root)
  for (const d of [cache, home, deps]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  fs.writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ proj: '', ffmpeg: '', asrMaxSec: 1800 }))
  fs.writeFileSync(join(deps, 'cache-config.json'), JSON.stringify({
    days: cfg.days ?? 30, maxMb: cfg.maxMb ?? 100000, autoClean: true, deleteMode: 'permanent',
  }))
  return { root, cache, deps, env: { ...process.env, BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: deps } }
}

// 造一个有完整凭证的批次目录（manifest.at=OLD + meta.json boundFiles 真 sha256）。
// 帧名必须匹配成员规则（local=<tag>-NN.jpg / bv=<bv>-NN.jpg），否则 verifyBatch 认不出成员。
// prefix 由调用方按样本类型传（gen 不参与自动清理，前缀随意且不会被核）。
// sizeEach>0 时用 truncate 造稀疏大文件（逻辑长度撑到 sizeEach、不真写满磁盘），
// 再按撑大后的真实内容算 bytes/sha256，保证 meta 凭证对得上 Windows 稀疏文件。
function seedBatch(dir, { prefix, count = 3, at = OLD, bv, tag, step = 2, sizeEach = 0 } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const names = Array.from({ length: count }, (_, i) => `${prefix}-${String(i + 1).padStart(2, '0')}.jpg`)
  const files = []
  for (const n of names) {
    const p = join(dir, n)
    fs.writeFileSync(p, Buffer.from('C719-FRAME-' + n + '-' + 'z'.repeat(120)))
    if (sizeEach > 0) fs.truncateSync(p, sizeEach)
    fs.utimesSync(p, new Date(at), new Date(at))
    files.push({ name: n, bytes: fs.statSync(p).size, sha256: sha(p) })
  }
  fs.writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    ok: true, at, step, frames: count, files: names, ...(bv ? { bv } : {}), ...(tag ? { tag } : {}),
  }))
  fs.writeFileSync(join(dir, 'meta.json'), JSON.stringify({
    ledgerVersion: 2,
    files: files.map((f) => ({ name: f.name })),
    boundFiles: files.map((f) => ({ name: f.name, dir, bytes: f.bytes, sha256: f.sha256 })),
  }, null, 2) + '\n')
  return names
}

function runStatus(s) {
  const plan = { calls: [{ method: 'GET', path: '/api/bili-watch/status' }], watchPaths: [] }
  const r = spawnSync(process.execPath, [CHILD, JSON.stringify(plan), IDX], {
    cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024,
  })
  const lines = String(r.stdout || '').trim().split('\n').filter(Boolean)
  let j = null
  try { j = JSON.parse(lines[lines.length - 1]) } catch {}
  const call0 = j && j.calls && j.calls[0]
  const cache = call0 && call0.payload && call0.payload.data && call0.payload.data.cache
  return { rc: r.status, cache, ac: cache && cache.lastAutoClean, fatal: j && j.fatal }
}

// 抠 index.js 真 walkEntries 函数体（依赖 readdirSync/lstatSync/isOwnedEntry/join 全部注入）。
const idxSrc = fs.readFileSync(IDX, 'utf8')
const wm = /function walkEntries\(dir\) \{[\s\S]*?\n\}/.exec(idxSrc)
if (!wm) throw new Error('index.js 找不到 walkEntries 函数体')
const walkSrc = wm[0]
const makeWalk = (gate) => new Function(
  'readdirSync', 'lstatSync', 'isOwnedEntry', 'join',
  walkSrc + '\nreturn walkEntries',
)(fs.readdirSync, fs.lstatSync, gate, path.join)

// 抠 index.js 真 walkLocalBatchCandidates 函数体（autoCleanCache 的 total 还含这条 local 候选通道，
// 不能把 walkEntries 求和直接等同最终预算）。依赖 readdirSync/join/readManifest/lstatSync 全注入。
const lm = /const walkLocalBatchCandidates = \(root\) => \{[\s\S]*?\n  \}/.exec(idxSrc)
if (!lm) throw new Error('index.js 找不到 walkLocalBatchCandidates 函数体')
const makeLocalWalk = new Function(
  'readdirSync', 'join', 'readManifest', 'lstatSync',
  lm[0] + '\nreturn walkLocalBatchCandidates',
)(fs.readdirSync, path.join, readManifest, fs.lstatSync)

// 复刻 autoCleanCache 的 total 口径：walkEntries(真闸门) ∪ walkLocalBatchCandidates 按 path 去重求和。
const gateTrue = (root, p) => isOwnedEntry(root, p)
const autoBudgetOf = (cache) => {
  const e1 = makeWalk(gateTrue)(cache)
  const e2 = makeLocalWalk(cache)
  const seen = new Set(e1.map((x) => x.path))
  const union = [...e1]
  for (const x of e2) if (!seen.has(x.path)) { union.push(x); seen.add(x.path) }
  return { bytes: union.reduce((n, x) => n + x.size, 0), count: union.length,
    walkOnly: e1.reduce((n, x) => n + x.size, 0), localOnly: e2.reduce((n, x) => n + x.size, 0) }
}

const out = { verdict: 'C719_GEN_ERROR', meta: { note: 'gen _tasks 后台枚举/保留期隔离实测' } }
const roots = []
try {
  // ── 场景 1：期限 —— A(gen) 超期不删，B(local)/C(BV) 同条件删（对照清理通路正常）──────
  const s1 = makeRoot('expire')
  const genDir = join(s1.cache, '_tasks', 'gen-probe1', 'frames', '2s')
  const aNames = seedBatch(genDir, { prefix: 'gen-probe1', tag: 'gen-probe1' })
  fs.writeFileSync(join(s1.cache, '_tasks', 'gen-probe1', 'asr.json'), JSON.stringify({ fake: true }))
  // local 批次：目录 `<tag>-<Ns>-v2`，帧名 `<tag>-NN.jpg`，manifest.tag 必须等于目录 tag。
  const bDir = join(s1.cache, 'frames', 'local-probe-2s-v2')
  const bNames = seedBatch(bDir, { prefix: 'local-probe', tag: 'local-probe' })
  // BV 批次：BV 号必须 10 位（BV1 + 8 位），帧名 `<bv>-NN.jpg`，目录 <BV>/frames/p1/<batch>。
  const cDir = join(s1.cache, 'BV1zz4111111', 'frames', 'p1', 'probe-2s')
  const cNames = seedBatch(cDir, { prefix: 'BV1zz4111111', bv: 'BV1zz4111111' })
  const st1 = runStatus(s1)
  const ac1 = st1.ac || {}
  out.expire = {
    rc: st1.rc, removed: ac1.removed, skipState: ac1.skipReason && ac1.skipReason.state,
    aAlive: aliveAll(genDir, aNames), aJpgs: listJpg(genDir),
    bGone: goneAll(bDir, bNames), bJpgs: listJpg(bDir),
    cGone: goneAll(cDir, cNames), cJpgs: listJpg(cDir),
  }
  out.expire.pass = st1.rc === 0 && out.expire.aAlive && out.expire.bGone && out.expire.cGone

  // ── 场景 2a：真实超额对照一 —— gen 自身远超有效上限(100MiB)，全新鲜(排除期限) ──
  //  cacheCfg 把 maxMb 夹到 >=100，故写 1 的有效上限仍是 100MiB；用稀疏文件撑到 >100MiB。
  //  预期：gen 全留盘；正常范围的新鲜合格对照(local/BV 小文件)不被误删；removed=0。
  const MIB = 1024 * 1024
  const EFFECTIVE_LIMIT = 100 * MIB
  const s2a = makeRoot('cap-gen-over', { maxMb: 1 })
  const genHugeDir = join(s2a.cache, '_tasks', 'gen-huge', 'frames', '2s')
  const genHugeNames = seedBatch(genHugeDir, { prefix: 'gen-huge', count: 3, at: Date.now(), tag: 'gen-huge', sizeEach: 110 * MIB })
  const ctl1Local = join(s2a.cache, 'frames', 'local-ctl1-2s-v2')
  const ctl1LocalNames = seedBatch(ctl1Local, { prefix: 'local-ctl1', count: 2, at: Date.now(), tag: 'local-ctl1' })
  const ctl1Bv = join(s2a.cache, 'BV1ctl100001', 'frames', 'p1', '2s')
  const ctl1BvNames = seedBatch(ctl1Bv, { prefix: 'BV1ctl100001', count: 2, at: Date.now(), bv: 'BV1ctl100001' })
  const genHugeBytes = genHugeNames.reduce((n, f) => n + fs.statSync(join(genHugeDir, f)).size, 0)
  const st2a = runStatus(s2a)
  const ac2a = st2a.ac || {}
  out.capGenOver = {
    rc: st2a.rc, removed: ac2a.removed, skipState: ac2a.skipReason && ac2a.skipReason.state,
    genBytes: genHugeBytes, overEffectiveLimit: genHugeBytes > EFFECTIVE_LIMIT,
    genAlive: aliveAll(genHugeDir, genHugeNames),
    localKept: aliveAll(ctl1Local, ctl1LocalNames), bvKept: aliveAll(ctl1Bv, ctl1BvNames),
  }
  // skipState 必须为空：若被 throttled/disabled/locked/noMark 跳过，removed=0 就成了假绿，
  // 无法证明「gen 超上限也不删」。加这条让对照一真跑过清理才绿。
  out.capGenOver.pass = st2a.rc === 0 && out.capGenOver.skipState == null &&
    out.capGenOver.overEffectiveLimit && out.capGenOver.genAlive &&
    out.capGenOver.localKept && out.capGenOver.bvKept && (ac2a.removed || 0) === 0

  // ── 场景 2b：真实超额对照二 —— 自动管理范围(local)自身超上限，gen 也大但不算预算 ──
  //  预期：合格 local 对照进容量处置(被删)；gen 仍全留盘(不进 total，不参与容量)。
  const s2b = makeRoot('cap-auto-over', { maxMb: 1 })
  const localBigDir = join(s2b.cache, 'frames', 'local-big-2s-v2')
  const localBigNames = seedBatch(localBigDir, { prefix: 'local-big', count: 3, at: Date.now(), tag: 'local-big', sizeEach: 40 * MIB })
  const gen2bDir = join(s2b.cache, '_tasks', 'gen-over2', 'frames', '2s')
  const gen2bNames = seedBatch(gen2bDir, { prefix: 'gen-over2', count: 3, at: Date.now(), tag: 'gen-over2', sizeEach: 110 * MIB })
  const localBigBytes = localBigNames.reduce((n, f) => n + fs.statSync(join(localBigDir, f)).size, 0)
  const st2b = runStatus(s2b)
  const ac2b = st2b.ac || {}
  out.capAutoOver = {
    rc: st2b.rc, removed: ac2b.removed, bytes: ac2b.bytes,
    localBytes: localBigBytes, localOverEffectiveLimit: localBigBytes > EFFECTIVE_LIMIT,
    localSomeRemoved: localBigNames.some((f) => !fs.existsSync(join(localBigDir, f))),
    genAlive: aliveAll(gen2bDir, gen2bNames),
  }
  out.capAutoOver.pass = st2b.rc === 0 && out.capAutoOver.localOverEffectiveLimit &&
    out.capAutoOver.localSomeRemoved && (ac2b.removed || 0) > 0 && out.capAutoOver.genAlive

  // ── 场景 3：锁 —— A 单元有活锁 → 自动清整轮跳过（连超期 B 也不删）──────────────
  const s3 = makeRoot('lock')
  const genLockDir = join(s3.cache, '_tasks', 'gen-locked', 'frames', '2s')
  seedBatch(genLockDir, { prefix: 'gen-locked', count: 1, tag: 'gen-locked' })
  fs.writeFileSync(join(s3.cache, '_tasks', 'gen-locked', '.lock'), JSON.stringify({
    pid: process.pid, at: Date.now(), ttlMs: 24 * 3600 * 1000, owner: 'c719-live-lock',
  }))
  const bLockDir = join(s3.cache, 'frames', 'local-lock-2s-v2')
  const blNames = seedBatch(bLockDir, { prefix: 'local-lock', count: 2, tag: 'local-lock' })
  const st3 = runStatus(s3)
  const ac3 = st3.ac || {}
  out.lock = {
    rc: st3.rc, removed: ac3.removed, skipState: ac3.skipReason && ac3.skipReason.state,
    locked: ac3.locked === true, bAlive: aliveAll(bLockDir, blNames),
  }
  out.lock.pass = st3.rc === 0 && out.lock.locked && out.lock.skipState === 'locked' && out.lock.bAlive

  // ── 判据级：真 walkEntries + 真/放宽闸门，entries 收不收 A 帧 ───────────────────
  const walkTrue = makeWalk((root, p) => isOwnedEntry(root, p))
  const entriesTrue = walkTrue(s1.cache)
  const aRelSet = new Set(aNames.map((n) => path.join(genDir, n).replace(/\\/g, '/')))
  const aInTrue = entriesTrue.filter((e) => aRelSet.has(e.path.replace(/\\/g, '/')))
  // 放宽闸门：把 `_tasks` 第一段当白名单放行（模拟「若把 _tasks 加进 OWN_CACHE_DIRS」），其余仍走真闸门。
  const gateLoose = (root, p) => {
    const first = path.relative(root, p).split(/[\\/]/)[0]
    if (first === '_tasks') return true
    return isOwnedEntry(root, p)
  }
  const walkLoose = makeWalk(gateLoose)
  const entriesLoose = walkLoose(s1.cache)
  const aInLoose = entriesLoose.filter((e) => aRelSet.has(e.path.replace(/\\/g, '/')))
  out.enumeration = {
    gateTasksDir: isOwnedEntry(s1.cache, join(s1.cache, '_tasks')),
    gateGenUnit: isOwnedEntry(s1.cache, join(s1.cache, '_tasks', 'gen-probe1')),
    entriesTrueCount: entriesTrue.length,
    aInTrueCount: aInTrue.length,
    aInLooseCount: aInLoose.length,
  }
  // 反证：真闸门不收 A（绿）；放宽闸门收 A（证明断言锁的是闸门不放行，不是巧合）。
  out.enumeration.pass = out.enumeration.gateTasksDir === false && out.enumeration.gateGenUnit === false &&
    out.enumeration.aInTrueCount === 0 && out.enumeration.aInLooseCount === aNames.length

  // ── C720：增量口径 —— 同一隔离根，两次采样之间只改 gen 已知字节(+4MiB) ───────────
  //  状态接口总占用(data.cache.bytes=cacheStat=dirStat，含_tasks)应按相同增量变化；
  //  自动预算口径(autoCleanCache 的 total = walkEntries ∪ walkLocalBatchCandidates)保持不变。
  //  两份口径分开断言，不写「应该一致」。local 候选通道(localOnly)必须非空，避免把 walkEntries 求和
  //  误当最终预算。两采样都是新子进程，cacheStat 的 30s TTL 不跨进程，各自真读盘。
  const s5 = makeRoot('stat-delta')
  const deltaGenDir = join(s5.cache, '_tasks', 'gen-delta', 'frames', '2s')
  const dNames = seedBatch(deltaGenDir, { prefix: 'gen-delta', count: 1, at: Date.now(), tag: 'gen-delta' })
  seedBatch(join(s5.cache, 'frames', 'local-delta-2s-v2'), { prefix: 'local-delta', count: 2, at: Date.now(), tag: 'local-delta' })
  const deltaFile = join(deltaGenDir, dNames[0])
  const before = runStatus(s5)
  const budgetBefore = autoBudgetOf(s5.cache)
  const beforeBytes = before.cache && before.cache.bytes
  const genBefore = fs.statSync(deltaFile).size
  const DELTA = 4 * MIB
  fs.truncateSync(deltaFile, genBefore + DELTA)   // 只改这颗 gen 帧，+4MiB
  const after = runStatus(s5)
  const budgetAfter = autoBudgetOf(s5.cache)
  const afterBytes = after.cache && after.cache.bytes
  out.statDelta = {
    rc: after.rc, beforeBytes, afterBytes, occupiedDelta: afterBytes - beforeBytes, expectedDelta: DELTA,
    budgetBefore: budgetBefore.bytes, budgetAfter: budgetAfter.bytes,
    budgetDelta: budgetAfter.bytes - budgetBefore.bytes,
    localChannelNonEmpty: budgetBefore.localOnly > 0, localBefore: budgetBefore.localOnly, localAfter: budgetAfter.localOnly,
    walkBefore: budgetBefore.walkOnly, walkAfter: budgetAfter.walkOnly,
  }
  out.statDelta.pass = after.rc === 0 && out.statDelta.occupiedDelta === DELTA &&
    out.statDelta.budgetDelta === 0 && out.statDelta.localChannelNonEmpty &&
    out.statDelta.walkBefore === out.statDelta.walkAfter

  const cases = ['expire', 'capGenOver', 'capAutoOver', 'lock', 'enumeration', 'statDelta']
  const failed = cases.filter((k) => !out[k]?.pass)
  out.summary = { cases: cases.map((k) => ({ case: k, pass: !!out[k]?.pass })), failed }
  out.verdict = failed.length ? 'C719_GEN_ERROR' : 'C719_GEN_OK'
} catch (e) {
  out.fatal = String(e && e.stack || e).slice(0, 1000)
}
console.log('C719_GEN_JSON=' + JSON.stringify(out))
for (const r of roots) { try { fs.rmSync(r, { recursive: true, force: true }) } catch {} }
