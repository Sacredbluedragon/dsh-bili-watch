import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const { discover, plan, clear, classify, wholeEligiblePath } = await import(pathToFileURL(join(ROOT, 'lib/legacy-cache.mjs')).href)

const mark = { version: 1, createdAt: '2026-10-27T04:39:01.743Z' }
const t = mkdtempSync(join(tmpdir(), 'c571-'))
const home = join(t, 'home')
const bw = join(home, 'bili-watch')
const defRoot = join(bw, 'cache')
const top = bw
const cfgDir = join(t, 'cfgdir')
const cfgLegacy = join(cfgDir, 'bili-watch-cache')
const cur = join(bw, 'bili_watch_71675f71')
for (const d of [defRoot, top, cfgLegacy, cur]) mkdirSync(d, { recursive: true })
for (const d of [defRoot, top, cfgLegacy, cur]) {
  writeFileSync(join(d, '.bili-watch-root'), JSON.stringify(mark))
  writeFileSync(join(d, 'payload.bin'), 'X'.repeat(64))
}
// 顶层还放一个带真实 meta 的 BV 目录（更像旧布局），但顶层整根资格仍应 false
mkdirSync(join(top, 'BV1a2b3c4d5e'))
writeFileSync(join(top, 'BV1a2b3c4d5e', 'meta.json'), JSON.stringify({
  bv: 'BV1a2b3c4d5e', createdAt: '2026-10-27T04:39:01.743Z',
  files: [{ name: 'sub.txt', bytes: 100 }],
}))

// 别名：junction 指向默认旧根，discover 应物理去重
const alias = join(t, 'alias-cache')
try { symlinkSync(defRoot, alias, 'junction') } catch {}

const out = { eligibility: {}, discover: {}, plan: {}, clear: {} }
out.eligibility.defaultRoot = wholeEligiblePath(defRoot, { home, configuredRoots: [cfgDir] }).eligible
out.eligibility.top = wholeEligiblePath(top, { home, configuredRoots: [cfgDir] }).eligible
out.eligibility.cfgLegacy = wholeEligiblePath(cfgLegacy, { home, configuredRoots: [cfgDir] }).eligible
out.eligibility.unknown = wholeEligiblePath(join(t, 'elsewhere'), { home, configuredRoots: [cfgDir] }).eligible

const d = discover({ home, currentRoot: cur, configuredRoots: [cfgDir, alias] })
const allKnown = [...(d.found || []), ...(d.unreadable || [])]
out.discover = {
  paths: allKnown.map((c) => c.path),
  kinds: (d.found || []).map((c) => c.kind),
  eligibles: (d.found || []).map((c) => c.wholeEligible),
  // 顶层搜索容器本身不进任何字段；带标记也只把有据 BV 子项提升为 found partial。
  topInFields: allKnown.some((c) => c.path === top),
  topBVFound: (d.found || []).some((c) => c.path === join(top, 'BV1a2b3c4d5e') && c.kind === 'partial'),
  defKind: (d.found || []).find((c) => c.path === defRoot)?.kind,
  cfgKind: (d.found || []).find((c) => c.path === cfgLegacy)?.kind,
  aliasCount: allKnown.filter((c) => c.path === alias).length,
  currentExcluded: !allKnown.some((c) => c.path === cur),
}
const p = plan(d)
out.plan = {
  wholePaths: p.items.filter((x) => x.kind === 'whole').map((x) => x.path),
  topWhole: p.items.some((x) => x.path === top && x.kind === 'whole'),
  topPartialBV: p.items.some((x) => x.path === join(top, 'BV1a2b3c4d5e') && x.kind === 'partial'),
}
const r = clear(p, { mode: 'permanent', root: home })
out.clear = {
  removed: r.removed,
  topPayloadStill: existsSync(join(top, 'payload.bin')),
  topBVStill: existsSync(join(top, 'BV1a2b3c4d5e', 'meta.json')),
  defGone: !existsSync(join(defRoot, 'payload.bin')),
  cfgGone: !existsSync(join(cfgLegacy, 'payload.bin')),
  currentStill: existsSync(join(cur, 'payload.bin')),
}

// 活锁不降级：在一个历史整根位置放活锁，plan 必须整棵跳过，不退回逐项列它的内部项。
const lockedRoot = join(t, 'locked-home', 'bili-watch', 'cache')
mkdirSync(lockedRoot, { recursive: true })
writeFileSync(join(lockedRoot, '.bili-watch-root'), JSON.stringify(mark))
writeFileSync(join(lockedRoot, 'payload.bin'), 'LIVE')
writeFileSync(join(lockedRoot, 'work.lock'), JSON.stringify({ pid: process.pid, at: Date.now(), ttlMs: 60000, owner: 'c571probe' }))
const dLocked = discover({ home: join(t, 'locked-home'), currentRoot: null })
const pLocked = plan(dLocked)
out.locked = {
  rootKind: (dLocked.found || []).find((c) => c.path === lockedRoot)?.kind,
  skippedReasons: pLocked.skipped.map((s) => s.reason),
  itemsCount: pLocked.items.length,
  payloadStill: existsSync(join(lockedRoot, 'payload.bin')),
}
const rLocked = clear(pLocked, { mode: 'permanent', root: join(t, 'locked-home') })
out.locked.payloadAfterClear = existsSync(join(lockedRoot, 'payload.bin'))
out.locked.removed = rLocked.removed
rmSync(t, { recursive: true, force: true })
console.log(JSON.stringify(out))
