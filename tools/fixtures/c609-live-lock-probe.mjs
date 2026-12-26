/**
 * C609 取证夹具：活锁覆盖行为层——四类锁在对应删除范围下都能拦住，释放后可清，
 * truncated≠unknown，force-unknown 不绕过已知活锁。
 *
 * 真 import 产品函数 lockState / rootScopes / scopesFromEntryNames，隔离临时树造真实锁体，
 * 从「自动清理扫根」「手动清理按 tokens 反推 BV 子树」两种真实形态调 lockState，断行为不断 depth 数字。
 * stdout 一行纯 JSON。
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const { lockState } = await import(pathToFileURL(join(ROOT, 'lib/locks.mjs')).href)
const { rootScopes, scopesFromEntryNames } = await import(pathToFileURL(join(ROOT, 'lib/clean-scopes.mjs')).href)

const out = {}
try {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c609-'))
  const BV = 'BV1liveL0ck9'           // BV + 10 位 = 12 字符，合法 BV 号
  const BV2 = 'BV2other1234'
  const bvDir = join(tmp, BV)
  const liveBody = (pid = process.pid) => JSON.stringify({ pid, at: Date.now(), ttlMs: 1800000 }) + '\n'
  const putLock = (dir, name, pid) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), liveBody(pid), 'utf8') }

  // ── 场景 1：深层 <tag>/.lock（第 4 层，旧行为被 depth>3 截断吃掉）
  const tagDir = join(bvDir, 'frames', 'p1', '2s')
  putLock(tagDir, '.lock')
  const fromRootLegacy = lockState(tmp, 1800000)                       // 旧行为：free
  const fromRootScopes = lockState(tmp, 1800000, { scopes: rootScopes(tmp, 'auto-root') }) // 新：locked
  const fromManual = lockState(tmp, 1800000, { scopes: scopesFromEntryNames(tmp, [BV]) }) // 手动 tokens 反推
  out.tagLock = {
    legacyFree: fromRootLegacy.state === 'free' && fromRootLegacy.truncated === true,
    autoLocked: fromRootScopes.state === 'locked' && !!fromRootScopes.live,
    manualLocked: fromManual.state === 'locked' && !!fromManual.live,
    manualScope: fromManual.live?.scope || '',
  }
  // 释放（死 pid）：key 变残留锁，应可清
  writeFileSync(join(tagDir, '.lock'), liveBody(99999999), 'utf8')
  const afterRelease = lockState(tmp, 1800000, { scopes: rootScopes(tmp) })
  out.tagLock.releasedFree = afterRelease.state === 'free' && !afterRelease.live
  // 复原活锁供后续场景干净（每个场景用独立缓存根避免互相污染）

  // ── 场景 2：.source.lock（第 3 层，删 P/视频时）
  const root2 = mkdtempSync(join(tmpdir(), 'bw-c609-src-'))
  // 造两个 BV 目录：锁放在待删的 BV 里，另一个 BV2 空目录用于验「删别的 BV 不被这把锁挡」
  mkdirSync(join(root2, BV), { recursive: true })
  mkdirSync(join(root2, BV2), { recursive: true })
  putLock(join(root2, BV, 'frames', 'p1'), '.source.lock')
  const srcManual = lockState(root2, 1800000, { scopes: scopesFromEntryNames(root2, [BV]) })
  const srcOther = lockState(root2, 1800000, { scopes: scopesFromEntryNames(root2, [BV2]) })
  out.sourceLock = {
    caught: srcManual.state === 'locked',
    notBlockingOtherBv: srcOther.state === 'free',   // 删别的 BV 不该被这把锁挡
  }

  // ── 场景 3：根级 .meta-<BV>.lock 精确 names（删 BV_A 只挑 A 的锁）
  const root3 = mkdtempSync(join(tmpdir(), 'bw-c609-meta-'))
  mkdirSync(join(root3, BV), { recursive: true })
  mkdirSync(join(root3, BV2), { recursive: true })
  putLock(root3, `.meta-${BV}.lock`)
  putLock(root3, `.meta-${BV2}.lock`)
  const metaA = lockState(root3, 1800000, { scopes: scopesFromEntryNames(root3, [BV]) })
  const metaB = lockState(root3, 1800000, { scopes: scopesFromEntryNames(root3, [BV2]) })
  const metaLockPathA = metaA.live?.lockPath?.split(sep).pop() || ''
  const metaLockPathB = metaB.live?.lockPath?.split(sep).pop() || ''
  out.metaLock = {
    aCaughtOwn: metaA.state === 'locked' && metaLockPathA === `.meta-${BV}.lock`,
    bCaughtOwn: metaB.state === 'locked' && metaLockPathB === `.meta-${BV2}.lock`,
    noCrossBlock: metaLockPathA !== metaLockPathB,
  }
  // 死 pid → 可清
  writeFileSync(join(root3, `.meta-${BV}.lock`), liveBody(99999999), 'utf8')
  out.metaLock.releasedFree = lockState(root3, 1800000, { scopes: scopesFromEntryNames(root3, [BV]) }).state === 'free'

  // ── 场景 4：临时任务锁（<BV>/_tmp 及子目录）
  const root4 = mkdtempSync(join(tmpdir(), 'bw-c609-tmp-'))
  const bv4 = join(root4, BV)
  putLock(join(bv4, '_tmp'), `.${BV}-3x3.lock`)
  const tmpScope = lockState(root4, 1800000, { scopes: scopesFromEntryNames(root4, [BV]) })
  putLock(join(bv4, '_tmp', 'sheet-3x3'), '.lock')
  const tmpScope2 = lockState(root4, 1800000, { scopes: scopesFromEntryNames(root4, [BV]) })
  out.tmpLock = { atTmpRoot: tmpScope.state === 'locked', deepInSheet: tmpScope2.state === 'locked' }

  // ── 场景 5：truncated≠unknown——无关深子树只 truncated，不阻断
  const root5 = mkdtempSync(join(tmpdir(), 'bw-c609-trunc-'))
  const deep = join(root5, 'my-stuff', 'a', 'b', 'c', 'd', 'e')
  mkdirSync(deep, { recursive: true })
  writeFileSync(join(deep, 'user.txt'), 'user', 'utf8')
  const trunc = lockState(root5, 1800000, { scopes: rootScopes(root5) })
  out.truncated = {
    notUnknown: trunc.state === 'free' && !trunc.reason,
    truncatedFlag: trunc.truncated === true,
  }

  // ── 场景 6：force-unknown 不绕过已知活锁（live 与 unknown 同时成立 → state unknown 但 live 非空）
  const root6 = mkdtempSync(join(tmpdir(), 'bw-c609-force-'))
  putLock(join(root6, BV, 'frames', 'p1', '2s'), '.lock')
  // 注入一个 readdir 抛错，模拟 unknown；用自定义 readdir（只让某个子目录抛）
  const realReaddir = (await import('node:fs')).readdirSync
  const injectedReaddir = (d, o) => {
    if (String(d).endsWith('some-unreadable')) { const e = new Error('denied'); e.code = 'EACCES'; throw e }
    return realReaddir(d, o)
  }
  mkdirSync(join(root6, 'some-unreadable'), { recursive: true })
  const both = lockState(root6, 1800000, { scopes: rootScopes(root6), readdir: injectedReaddir })
  out.forceUnknown = {
    stateUnknown: both.state === 'unknown',
    liveStillCarried: !!both.live,
  }

  // ── 场景 7：临时任务单元 local-* 的深层锁走 unit scope（maxDepth3），不是 BV 子树 scope
  const root7 = mkdtempSync(join(tmpdir(), 'bw-c609-unit-'))
  const unitName = 'local-gen-abc123'
  putLock(join(root7, unitName, 'sub', 'deep'), '.lock')
  const unitScoped = lockState(root7, 1800000, { scopes: scopesFromEntryNames(root7, [unitName]) })
  out.unitLock = { deepCaught: unitScoped.state === 'locked', scopeReason: unitScoped.live?.scope || '' }

  // ── 场景 8（P1 打回）：非 BV 顶层目录 + 深层活锁，面板彻底清空路径（scopesFromEntryNames）必须 locked。
  //   三种真实形态：httpsb23.tvTdHMAmt（URL 目录）、tmp_<时刻>-<pid>（工作单元）、我的东西（用户目录）。
  //   修复前兜底分支按 maxDepth:0 当文件查 → 目录里深层锁被截断漏检、state=free。
  const root8 = mkdtempSync(join(tmpdir(), 'bw-c609-nonbv-'))
  const nonBvNames = ['httpsb23.tvTdHMAmt', 'tmp_1765039200123-41234', '我的东西']
  const scopeDirs = []
  for (const n of nonBvNames) {
    putLock(join(root8, n, 'frames', 'p1', '2s'), '.lock')
  }
  const nonBvScopes = scopesFromEntryNames(root8, nonBvNames)
  const nonBvCheck = lockState(root8, 1800000, { scopes: nonBvScopes })
  out.nonBvDirLock = {
    state: nonBvCheck.state,
    hasLive: !!nonBvCheck.live,
    // 三种形态都拿到子树 scope（reason 以 dir: 开头），不是被当文件的 file:
    allDirScopes: nonBvNames.every((n) => nonBvScopes.some((s) => s.reason === `dir:${n}` && s.maxDepth >= 3)),
    // 不应有「只当文件查、maxDepth0、且名字不是 .lock」的 scope（那是漏检根因）
    badFileOnlyScope: nonBvScopes.some((s) => s.reason.startsWith('file:') && s.maxDepth === 0 && !String(s.names?.[0] || '').endsWith('.lock')),
  }
  // 死 pid 释放后应可清
  for (const n of nonBvNames) writeFileSync(join(root8, n, 'frames', 'p1', '2s', '.lock'), liveBody(99999999), 'utf8')
  out.nonBvDirLock.releasedFree = lockState(root8, 1800000, { scopes: scopesFromEntryNames(root8, nonBvNames) }).state === 'free'

  // ── 场景 9（P2 假截断）：names scope（bv-meta，maxDepth:0 + 单个 meta 锁名）遇目录不计截断。
  //   造一个有多个顶层目录的缓存根，走面板 scopes（含 bv-meta），truncatedDirs 不应随顶层目录数虚涨。
  const root9 = mkdtempSync(join(tmpdir(), 'bw-c609-truncname-'))
  const bv9 = 'BV9trunc0001'   // BV + 10 位 = 12 字符，合法 BV 号，才走得到 bv-meta scope
  mkdirSync(join(root9, bv9), { recursive: true })
  // 造 8 个无关的顶层目录（模拟真实缓存的顶层条目数）
  for (let i = 0; i < 8; i++) mkdirSync(join(root9, `noise-dir-${i}`), { recursive: true })
  const bvMetaScope = scopesFromEntryNames(root9, [bv9]).filter((s) => s.reason.startsWith('bv-meta:'))
  const truncCheck = lockState(root9, 1800000, { scopes: bvMetaScope })
  // 对照：同形态换成「无 names 的 maxDepth:0 scope」（模拟修复前的行为），8 个目录会各计一次截断
  const noNamesScope = [{ root: root9, maxDepth: 0, reason: 'stub' }]
  const beforeFix = lockState(root9, 1800000, { scopes: noNamesScope })
  out.fakeTrunc = {
    namesScopeTruncated: truncCheck.truncatedDirs,
    beforeFixTruncated: beforeFix.truncatedDirs,
    topDirCount: 8 + 1,
    // names scope 只查一个 meta 锁名，9 个目录不该计截断；修复前的无-names 写法会计到 9
    noFakeTrunc: truncCheck.truncatedDirs === 0 && beforeFix.truncatedDirs > 0,
  }

  rmSync(tmp, { recursive: true, force: true })
  for (const r of [root2, root3, root4, root5, root6, root7, root8, root9]) rmSync(r, { recursive: true, force: true })
} catch (e) {
  out.error = String((e && e.stack) || e)
}
process.stdout.write(`${JSON.stringify(out)}\n`)
