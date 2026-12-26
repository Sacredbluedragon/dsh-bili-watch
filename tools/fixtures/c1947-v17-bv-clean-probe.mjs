/**
 * 2026-12-15 2326 单：普通清理遇到混合 BV 的提示与删除范围定点回归（取证夹具，不改产品代码）。
 *
 * 三组隔离根（mkdtemp）：每组都是带合法标记的专用根真实目录，真 import lib/cache-own.mjs，
 * 真跑 removeOwned(dryRun) 看 plan/skipped，再真跑 removeOwned() 看逐路径磁盘前后状态。
 *   A 可正常清理的 BV（meta.json + text.txt）：普通清应该纳入并真删。
 *   B 含生产形态 V17 残件 meta.json.tmp 的混合 BV：整棵保留、不扩大删除；
 *     提示准确（不称「不是 bili-watch 的缓存条目」），可指向面板按 BV 清理路径。
 *   C 含普通 notes.txt 的混合 BV：整棵保留，notes.txt 与同目录其他成员都不动、不扩大删除。
 * 每组另放 login-qr.png 作 own 对照，证明普通清理真的发生、不是整根没跑。
 * 另对凭证判据做反/正检查：meta.json.tmp/notes.txt 仍非自产，V6 形态 *.txt.tmp 仍按既有名称规则可证。
 * stdout 只吐一行 JSON；结论由 verify.mjs 的 C1947 自己算。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync as requireDir } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { CACHE_MARK } from '../../lib/consts.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const mod = await import(pathToFileURL(join(ROOT, 'lib', 'cache-own.mjs')).href)
const { removeOwned, provableNamesIn, isOwnedEntry } = mod

const BV_A = 'BV1aaaaaaaaa'
const BV_B = 'BV1bbbbbbbbb'
const BV_C = 'BV1ccccccccc'
const roots = []
const out = { fatal: null }

const walk = (root) => {
  const o = {}
  const rec = (p, rel) => {
    for (const e of requireDir(p, { withFileTypes: true })) {
      const q = join(p, e.name); const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) rec(q, r)
      else o[r] = readFileSync(q).length
    }
  }
  rec(root, '')
  return o
}

const snapshot = (root) => walk(root)
const names = (plan) => plan.map((e) => typeof e === 'string' ? e : e.name)
const makeRoot = (tag) => {
  const parent = mkdtempSync(join(tmpdir(), `bw-c1947-${tag}-`))
  roots.push(parent)
  const root = join(parent, SPECIAL_ROOT_NAME)
  mkdirSync(root)
  writeFileSync(join(root, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  writeFileSync(join(root, 'login-qr.png'), Buffer.from('QRDATA'))
  return root
}
const makeBv = (root, bv, extras = []) => {
  const dir = join(root, bv)
  mkdirSync(dir)
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ version: 1, ledgerVersion: 2, files: [{ name: 'text.txt' }] }))
  writeFileSync(join(dir, 'text.txt'), 'hello')
  for (const n of extras) writeFileSync(join(dir, n), 'extra')
  return dir
}

try {
  // A 可正常清理的 BV
  {
    const root = makeRoot('ok')
    const bvDir = makeBv(root, BV_A)
    const before = snapshot(root)
    const dry = removeOwned(root, { mode: 'permanent', dryRun: true })
    const afterDry = snapshot(root)
    const real = removeOwned(root, { mode: 'permanent' })
    const after = snapshot(root)
    out.a = {
      rootName: basename(root), bv: BV_A, before, afterDry,
      dryPlan: names(dry.plan), drySkipped: dry.skipped.map((s) => ({ name: s.name, why: s.why })),
      bvInDryPlan: dry.plan.some((e) => e.name === BV_A),
      skippedText: dry.skipped.map((s) => `${s.name}:${s.why}`).join('|'),
      dryDidNotDelete: JSON.stringify(afterDry) === JSON.stringify(before),
      realFiles: real.files, realBytes: real.bytes, realPlan: names(real.plan),
      after, bvGone: !existsSync(bvDir), ownQrGone: !existsSync(join(root, 'login-qr.png')),
    }
  }

  // B 含生产形态 V17 残件 meta.json.tmp 的混合 BV
  {
    const root = makeRoot('v17')
    const bvDir = makeBv(root, BV_B, ['meta.json.tmp'])
    const before = snapshot(root)
    const dry = removeOwned(root, { mode: 'permanent', dryRun: true })
    const afterDry = snapshot(root)
    const real = removeOwned(root, { mode: 'permanent' })
    const after = snapshot(root)
    const bvSkips = dry.skipped.filter((s) => s.name === BV_B)
    out.b = {
      rootName: basename(root), bv: BV_B, before, afterDry,
      dryPlan: names(dry.plan), drySkipped: dry.skipped.map((s) => ({ name: s.name, why: s.why })),
      bvInDryPlan: dry.plan.some((e) => e.name === BV_B),
      bvSkipCount: bvSkips.length, bvSkipWhy: bvSkips.map((s) => s.why).join('|'),
      dryDidNotDelete: JSON.stringify(afterDry) === JSON.stringify(before),
      realFiles: real.files, realBytes: real.bytes, realPlan: names(real.plan),
      after, bvStillExists: existsSync(bvDir),
      tempStillExists: existsSync(join(bvDir, 'meta.json.tmp')),
      ownQrGone: !existsSync(join(root, 'login-qr.png')),
      provable: [...provableNamesIn(bvDir)].sort(),
    }
  }

  // C 含普通 notes.txt 的混合 BV
  {
    const root = makeRoot('notes')
    const bvDir = makeBv(root, BV_C, ['notes.txt'])
    const before = snapshot(root)
    const dry = removeOwned(root, { mode: 'permanent', dryRun: true })
    const afterDry = snapshot(root)
    const real = removeOwned(root, { mode: 'permanent' })
    const after = snapshot(root)
    const bvSkips = dry.skipped.filter((s) => s.name === BV_C)
    out.c = {
      rootName: basename(root), bv: BV_C, before, afterDry,
      dryPlan: names(dry.plan), drySkipped: dry.skipped.map((s) => ({ name: s.name, why: s.why })),
      bvInDryPlan: dry.plan.some((e) => e.name === BV_C),
      bvSkipCount: bvSkips.length, bvSkipWhy: bvSkips.map((s) => s.why).join('|'),
      dryDidNotDelete: JSON.stringify(afterDry) === JSON.stringify(before),
      realFiles: real.files, realBytes: real.bytes, realPlan: names(real.plan),
      after, bvStillExists: existsSync(bvDir),
      notesStillExists: existsSync(join(bvDir, 'notes.txt')),
      ownQrGone: !existsSync(join(root, 'login-qr.png')),
      provable: [...provableNamesIn(bvDir)].sort(),
    }
  }

  // 判据不变对照：V17 残件/notes 非自产；V6 形态 .txt.tmp 仍按既有名称规则可证；root 级非 BV 自放仍用旧文案
  {
    const root = makeRoot('probe')
    const bv = makeBv(root, BV_A, ['meta.json.tmp', 'notes.txt'])
    writeFileSync(join(bv, `${BV_A}-p1-01.txt.tmp`), 'v6')
    const proven = [...provableNamesIn(bv)].sort()
    const rootUser = join(root, 'user-note.md'); writeFileSync(rootUser, 'u')
    const dry = removeOwned(root, { mode: 'permanent', dryRun: true })
    out.proof = {
      proven,
      pattern: `${BV_A}-p1-01.txt.tmp`,
      hasV17Tmp: proven.includes('meta.json.tmp'),
      hasNotes: proven.includes('notes.txt'),
      hasV6Tmp: proven.includes(`${BV_A}-p1-01.txt.tmp`),
      rootUserSkip: dry.skipped.filter((s) => s.name === 'user-note.md').map((s) => s.why).join('|'),
    }
  }
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 1200)
} finally {
  for (const p of roots) { try { rmSync(p, { recursive: true, force: true }) } catch {} }
}
console.log(JSON.stringify(out))
