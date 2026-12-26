// C577 取证夹具：2026-12-04（1638 第二件）专用根「彻底清空按空间边界」。
// 真造一棵专用根（末段 bili_watch_71675f71 + 标记），内含自有产物、用户散件、
// 用户子目录、_logs、一条指向根外的链接；真跑 previewAll / removeAllOwned。
// 验：整根内文件全进清单、执行后只留根标记 + _logs；链接不跟随、目标保全；
//     根外文件与配置父目录不受影响；dry-run 零写入。不读源码猜结论。
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync, readdirSync, symlinkSync, lstatSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const own = await import(pathToFileURL(join(ROOT, 'lib', 'cache-own.mjs')).href)
const { SPECIAL_ROOT_NAME } = await import(pathToFileURL(join(ROOT, 'lib', 'special-root.mjs')).href)

const out = { fatal: null }
const cleanup = []

const snap = (dir) => {
  const acc = {}
  const walk = (d, rel) => {
    let list
    try { list = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of list) {
      const p = join(d, e.name)
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isSymbolicLink()) { acc[r] = 'link'; continue }
      if (e.isDirectory()) { acc[r] = 'dir'; walk(p, r); continue }
      try { acc[r] = String(lstatSync(p).size) } catch { acc[r] = 'err' }
    }
  }
  walk(dir, '')
  return acc
}

try {
  const base = mkdtempSync(join(tmpdir(), 'c577-'))
  cleanup.push(base)
  // 专用根末段必须是专用名，否则 isDedicatedRoot 过不了门。
  const cache = join(base, SPECIAL_ROOT_NAME)
  mkdirSync(cache)
  writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  // 自有产物 + 用户散件 + 用户子目录 + 根外目标。
  writeFileSync(join(cache, 'BV13hWj68ELy-meta.txt'), 'ours')
  writeFileSync(join(cache, '用户误放.txt'), 'USER-DATA')
  mkdirSync(join(cache, '我的照片'))
  writeFileSync(join(cache, '我的照片', 'a.jpg'), 'JPEG')
  mkdirSync(join(cache, '_logs'))
  writeFileSync(join(cache, '_logs', 'run.jsonl'), 'log')
  const outsideDir = join(base, 'outside')
  mkdirSync(outsideDir)
  writeFileSync(join(outsideDir, 'keep.txt'), 'OUTSIDE-KEEP')
  try { symlinkSync(outsideDir, join(cache, 'link-out')) } catch {}

  // 1825 返修新增场景：根内一个「普通目录」，其内部用 junction 挂到根外目录。
  // 这跟顶层符号链接不同：expandDir 只跳链接本身，会走进普通目录碰到 junction。
  const mountDir = join(base, 'mount-source')
  mkdirSync(mountDir)
  writeFileSync(join(mountDir, 'secret.txt'), 'SECRET-OUTSIDE')
  const mixed = join(cache, '混合目录')
  mkdirSync(mixed)
  writeFileSync(join(mixed, 'own.txt'), 'own-inside')
  let junctionBuilt = false
  try { symlinkSync(mountDir, join(mixed, 'escape'), 'junction'); junctionBuilt = existsSync(join(mixed, 'escape', 'secret.txt')) } catch {}

  const before = snap(cache)
  const beforeOutside = readFileSync(join(outsideDir, 'keep.txt'), 'utf8')
  const beforeSecret = readFileSync(join(mountDir, 'secret.txt'), 'utf8')

  // ① 预览：整根内条目都进清单（含用户文件与用户子目录），_logs 不进。
  const pv = own.previewAll(cache, {})
  const planNames = (own.removeAllOwned(cache, { dryRun: true, mode: 'permanent' }).plan || []).map((e) => e.name).sort()

  // ② dry-run 零写入：快照前后全等。
  own.removeAllOwned(cache, { dryRun: true, mode: 'permanent' })
  const afterDry = snap(cache)
  const dryUnchanged = JSON.stringify(before) === JSON.stringify(afterDry)

  // ③ 真删：只留根标记与 _logs，链接目标与外部文件保全。
  const real = own.removeAllOwned(cache, { mode: 'permanent' })
  const after = snap(cache)
  const left = Object.keys(after).sort()

  out.result = {
    dedicated: own.isDedicatedRoot(cache),
    planNames,
    previewCount: pv.count,
    dryUnchanged,
    left,
    onlyMarkAndLogs: left.length === 2 && left[0] === '.bili-watch-root' && (left[1] === '_logs' || left[0] === '_logs'),
    outsideKept: existsSync(join(outsideDir, 'keep.txt')) && readFileSync(join(outsideDir, 'keep.txt'), 'utf8') === beforeOutside,
    userFileGone: !existsSync(join(cache, '用户误放.txt')),
    userDirGone: !existsSync(join(cache, '我的照片')),
    logKept: existsSync(join(cache, '_logs', 'run.jsonl')),
    // 1825：混合目录里有 junction 挂到根外，整棵保留，junction 目标与目录内自有文件都不动。
    junctionBuilt,
    junctionTargetKept: existsSync(join(mountDir, 'secret.txt')) && readFileSync(join(mountDir, 'secret.txt'), 'utf8') === beforeSecret,
    mixedDirKept: existsSync(join(mixed, 'own.txt')),
    mixedInPlan: planNames.includes('混合目录'),
    removed: real.removedFiles,
    skipped: (real.skipped || []).map((s) => s.name),
  }
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 800)
} finally {
  for (const d of cleanup) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
}
console.log(JSON.stringify(out))
