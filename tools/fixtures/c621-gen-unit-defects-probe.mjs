/**
 * C621/C622/C623 取证夹具：通用 URL 单元三个已修缺陷的行为判据。
 *
 * 全部真调产品函数、真造隔离目录、真删真读回，不断源码字面量：
 *   3a（C621）：小数 step 批次名 1.5s 能生成、正则认得、scope 能反解出 gen-batch 范围。
 *   3b（C622）：点选单批次时本单元 source 下载活锁拦住；兄弟单元活锁不误挡（只在 outsideLive 展示）。
 *   3c（C623）：预览计数去重、父子同时点选只删一次、未选中不报 changed。
 * stdout 一行纯 JSON。
 */
const ownedHome = process.env.DSH_HOME ? null : mkdtempSync(join(tmpdir(), 'gen-unit-home-'))
if (ownedHome) process.env.DSH_HOME = ownedHome

import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { genFramePath, writeGenAsr, writeGenFrame } from './gen-clean-sample.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const wu = await import(pathToFileURL(join(ROOT, 'lib/work-unit.mjs')).href)
const { genBatchName, GEN_BATCH_DIR_RE, genRunId } = wu
const { genScopesFromTokens, genScopeLockState } = await import(pathToFileURL(join(ROOT, 'lib/clean-scopes.mjs')).href)
const { makeLocks } = await import(pathToFileURL(join(ROOT, 'lib/locks.mjs')).href)
const { genUnitPreview, removeGenUnits, genUnitScope } = await import(pathToFileURL(join(ROOT, 'lib/cache-own.mjs')).href)
const { CACHE_MARK } = await import(pathToFileURL(join(ROOT, 'lib/consts.mjs')).href)

const out = {}
let tmp
const put = (p, body) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, body) }
const markRoot = (dir) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
}
const { tryLockSync } = makeLocks({ ttlMs: 1800000 })
const liveLock = (dir) => tryLockSync(dir, '.source-download.lock')

try {
  tmp = mkdtempSync(join(tmpdir(), 'bw-c621-'))
  const tok2s = ['_tasks/gen-aaa/frames/2s|fp']

  // ── 3a / C621：小数 step 批次名 ──────────────────────────────────────────
  out.a = {
    batchName: genBatchName(1.5),
    re15: GEN_BATCH_DIR_RE.test('1.5s'),
    re2: GEN_BATCH_DIR_RE.test('2s'),
    reX: GEN_BATCH_DIR_RE.test('xs'),
  }
  const scopes15 = genScopesFromTokens(join(tmp, 'scope-root'), ['_tasks/gen-abc1234567/frames/1.5s|fp'])
  out.a.scopesNonEmpty = Array.isArray(scopes15) && scopes15.length > 0
  out.a.hasGenBatchReason = scopes15.some((s) => String(s?.reason || '').startsWith('gen-batch:'))

  // ── 3b / C622：本单元 source 活锁拦住，兄弟单元不误挡 ─────────────────────
  out.b = {}
  // ① 本单元 gen-aaa 的 source/<runId> 有活锁，点选它的 2s 批次 → locked。
  const rootLocked = join(tmp, 'rootLocked')
  markRoot(rootLocked)
  put(join(rootLocked, '_tasks/gen-aaa/frames/2s/f.jpg'), 'JPEG')
  const lockA = liveLock(join(rootLocked, '_tasks/gen-aaa/source', genRunId()))
  out.b.lockACreated = !!lockA
  const stA = genScopeLockState(rootLocked, tok2s, 1800000)
  out.b.lockedState = stA.state

  // ② 兄弟单元 gen-bbb 的 source 有活锁，本单元 gen-aaa 干净 → free，兄弟锁只在 outsideLive。
  const rootSibling = join(tmp, 'rootSibling')
  markRoot(rootSibling)
  put(join(rootSibling, '_tasks/gen-aaa/frames/2s/f.jpg'), 'JPEG')
  const lockB = liveLock(join(rootSibling, '_tasks/gen-bbb/source', genRunId()))
  out.b.lockBCreated = !!lockB
  const stB = genScopeLockState(rootSibling, tok2s, 1800000)
  out.b.siblingState = stB.state
  out.b.siblingOutsideLive = stB.outsideLive
  out.b.siblingOutsideMentionsBbb = typeof stB.outsideLive === 'string'
    && stB.outsideLive.includes('gen-bbb') && stB.outsideLive.includes('.source-download.lock')

  // ── 3c / C623：预览去重 / 单批次 dry-run / 父子同选只删一次 ───────────────
  out.c = {}
  const makeUnit = (label) => {
    const r = join(tmp, label)
    markRoot(r)
    const unit = join(r, '_tasks', 'gen-abc')
    writeGenAsr(unit)
    writeGenFrame(unit, 2, 'J2')
    writeGenFrame(unit, 5, 'J5')
    return r
  }
  // 整单元和两个批次子项的数据重叠，帧及凭证各自只计一次。
  const rp = makeUnit('preview')
  out.c.previewFiles = genUnitPreview(rp).files

  // ② 单批次 dry-run：只选中 2s，未选中的整单元/5s 必须静默跳过，不报 changed。
  const rd = makeUnit('dry')
  const batchTokD = genUnitScope(rd, 'gen-abc/frames/2s').tokens
  const dry = removeGenUnits(rd, { tokens: batchTokD, dryRun: true })
  out.c.dryItems = dry.items
  out.c.dryFiles = dry.files
  out.c.dryNoChanged = !(Array.isArray(dry.skipped) && dry.skipped.some((s) => s && s.kind === 'changed'))

  // ③ 父子同时点选：同一预览确认整单元和 2s 子项。
  const re = makeUnit('exec')
  const tokens = genUnitPreview(re).tokens.filter((token) => token.includes('gen-abc|') || token.includes('/2s|'))
  const ex = removeGenUnits(re, { tokens, dryRun: false, mode: 'permanent' })
  out.c.execFiles = ex.files
  out.c.execFailedLen = Array.isArray(ex.failed) ? ex.failed.length : -1
  out.c.execRemovedFiles = ex.removedFiles
  out.c.diskAllGone = [
    join(re, '_tasks/gen-abc/gen-abc-small-e6550101.txt'),
    genFramePath(join(re, '_tasks/gen-abc'), 2),
    genFramePath(join(re, '_tasks/gen-abc'), 5),
    ...['2s', '5s'].flatMap((step) => ['manifest.json', 'meta.json'].map((file) => join(re, '_tasks/gen-abc/frames', step, file))),
  ].every((p) => !existsSync(p))
} catch (e) {
  out.error = String((e && e.stack) || e)
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true })
  if (ownedHome) rmSync(ownedHome, { recursive: true, force: true })
}
process.stdout.write(`${JSON.stringify(out)}\n`)
