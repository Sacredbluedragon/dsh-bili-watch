// C578 取证夹具（1903 返修）：证明「枚举/展开完成之后、真正删除之前」那道执行层
// 物理边界过滤有牙——这是 Astra 1633 要求如实交代的时间窗防线。
// 做法：不预置 junction（那样会被 walkInsideRoot 在枚举层就排除，执行层收不到），
// 而是造一个根内普通目录 win/own.txt，用 testHook 在 expandDir 展开之后、
// 边界 filter 之前，把 win 换成指向根外的 junction，且根外有同名 own.txt。
// 开边界闸：own.txt 的 realpath 落到根外被挡，根外文件保全；
// 关边界闸（扰动）：deletePaths 跟随 junction 把根外 own.txt 真删掉 → 判据转红。
// testHook 生产路径恒空，不改对外语义。
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync, symlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const own = await import(pathToFileURL(join(ROOT, 'lib', 'cache-own.mjs')).href)
const { SPECIAL_ROOT_NAME } = await import(pathToFileURL(join(ROOT, 'lib', 'special-root.mjs')).href)

const out = { fatal: null }
const cleanup = []
try {
  const base = mkdtempSync(join(tmpdir(), 'c578-'))
  cleanup.push(base)
  const cache = join(base, SPECIAL_ROOT_NAME)
  mkdirSync(cache)
  writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))

  // 展开时是根内普通目录，含普通文件 own.txt（会被 expandDir 收进 fps）。
  const win = join(cache, 'win')
  mkdirSync(win)
  writeFileSync(join(win, 'own.txt'), 'OWN-INSIDE')

  // 根外目标：同名 own.txt，是时间窗被换成 junction 后真正会被指向的文件。
  const outside = join(base, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'own.txt'), 'SECRET-OUTSIDE')
  const before = readFileSync(join(outside, 'own.txt'), 'utf8')

  let hookFired = false
  let swapped = false
  const testHook = ({ e }) => {
    if (e.name !== 'win') return
    hookFired = true
    // 枚举/展开已完成，此刻把 win 换成指向根外的 junction。
    try {
      rmSync(win, { recursive: true, force: true })
      symlinkSync(outside, win, 'junction')
      swapped = existsSync(join(win, 'own.txt'))
    } catch {}
  }

  const r = own.removeAllOwned(cache, { mode: 'permanent', testHook })

  out.result = {
    dedicated: own.isDedicatedRoot(cache),
    hookFired,
    swapped,
    outsideKept: existsSync(join(outside, 'own.txt')) && readFileSync(join(outside, 'own.txt'), 'utf8') === before,
    boundaryFail: (r.failed || []).some((f) => /边界越界/.test(f.why || '')),
    removed: r.removedFiles,
    skipped: (r.skipped || []).map((s) => s.name),
  }
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 800)
} finally {
  for (const d of cleanup) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
}
console.log(JSON.stringify(out))
