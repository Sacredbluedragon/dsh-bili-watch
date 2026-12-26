/**
 * C610 交接观察夹具：同一 BV 的元数据写入与删除，两例可判定先后的观察。
 *
 * 全部用真实产品函数：cachePreview 出预览+token → removeAllOwned 执行；
 * writeMeta 侧持 .meta-<BV>.lock（真 tryLockSync，来自 makeLocks）。两个场景：
 *   A 写入方先持锁：清理查锁阶段就 locked，拒绝删、meta 保留；释放后可清。
 *   B 预览绑定物理目标 → 写入方随后介入改 meta → 执行时 token 失配跳过、提示重预览。
 *     用真实时序（预览→改写→执行），不靠 sleep。
 * stdout 一行纯 JSON。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const co = await import(pathToFileURL(join(ROOT, 'lib/cache-own.mjs')).href)
const locksMod = await import(pathToFileURL(join(ROOT, 'lib/locks.mjs')).href)
const locks = { ...locksMod, ...locksMod.makeLocks({ ttlMs: 1800000 }) }
const { cleanKey } = await import(pathToFileURL(join(ROOT, 'lib/keys.mjs')).href)

const BV = 'BV1handOff01'
const out = {}
const mkRoot = () => {
  const r = mkdtempSync(join(tmpdir(), 'bw-c610-'))
  writeFileSync(join(r, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }), 'utf8')
  return r
}
const seedMeta = (r, title) => {
  const d = join(r, BV)
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'meta.json'), JSON.stringify({ bv: BV, title, createdAt: '2026-01-01T00:00:00.000Z' }, null, 2), 'utf8')
  return d
}
const scopeAuto = (r) => [{ root: r, maxDepth: 4, reason: 'auto-root' }]

try {
  // ── 场景 A：写入方先持 .meta 锁 → 清理查锁阶段 locked，拒绝删，meta 保留
  const ra = mkRoot()
  const metaA = seedMeta(ra, 'before-handoff')
  const lockA = locks.tryLockSync(ra, `.meta-${cleanKey(BV)}.lock`)
  const lsA = locks.lockState(ra, 1800000, { scopes: scopeAuto(ra) })
  const previewA = co.cachePreview(ra, { withContent: true })
  const tokensA = previewA.tokens || []
  out.A = {
    lockHeld: !!lockA,
    lockedState: lsA.state,
    metaStillThere: existsSync(join(metaA, 'meta.json')),
    previewHasBv: tokensA.some((t) => t.startsWith(`${BV}|`)),
  }
  locks.unlock(lockA)
  const delAfter = co.removeAllOwned(ra, { mode: 'permanent', tokens: tokensA })
  out.A.afterRelease = { removed: delAfter.removedFiles || 0, metaGone: !existsSync(join(metaA, 'meta.json')) }

  // ── 场景 B：预览绑定物理目标 → 写入方随后介入改 meta → 执行时 token 失配跳过
  const rb = mkRoot()
  const metaB = seedMeta(rb, 'before-late-write')
  const previewB = co.cachePreview(rb, { withContent: true })
  const tokensB = previewB.tokens || []
  const lsB0 = locks.lockState(rb, 1800000, { scopes: scopeAuto(rb) })
  const lateLock = locks.tryLockSync(rb, `.meta-${cleanKey(BV)}.lock`)
  const lateHeld = !!lateLock
  writeFileSync(join(metaB, 'meta.json'), JSON.stringify({ bv: BV, title: 'late-write-happened', updatedAt: new Date().toISOString() }), 'utf8')
  if (lateLock) locks.unlock(lateLock)
  const delB = co.removeAllOwned(rb, { mode: 'permanent', tokens: tokensB })
  const metaAfterB = existsSync(join(metaB, 'meta.json'))
    ? JSON.parse(readFileSync(join(metaB, 'meta.json'), 'utf8')).title : null
  out.B = {
    freeAtCheck: lsB0.state === 'free',
    lateWriteHeldLock: lateHeld,
    tokensBound: tokensB.length > 0,
    metaTitleAfter: metaAfterB,
    removed: delB.removedFiles || 0,
    skippedChanged: (delB.skipped || []).filter((s) => s.kind === 'changed').length,
    safeOutcome: metaAfterB === 'late-write-happened' && delB.removedFiles === 0 && (delB.skipped || []).some((s) => s.kind === 'changed'),
  }

  for (const r of [ra, rb]) rmSync(r, { recursive: true, force: true })
} catch (e) {
  out.error = String((e && e.stack) || e)
}
process.stdout.write(`${JSON.stringify(out)}\n`)
