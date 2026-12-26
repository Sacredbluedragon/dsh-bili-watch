// C596 前置接管判据夹具：四场景从 pickCacheDir/initCachePath 正常入口核对落点+磁盘+删除资格。
//   隔离 DSH_HOME，绝不碰真实缓存。输出纯 JSON 供判据断行为。
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const cp = await import(pathToFileURL(join(ROOT, 'lib', 'cache-path.mjs')).href)
const own = await import(pathToFileURL(join(ROOT, 'lib', 'cache-own.mjs')).href)
const { pickCacheDir, initCachePath, defaultCacheRoot } = cp
const { isOurCacheRoot } = own
const SR = (await import(pathToFileURL(join(ROOT, 'lib', 'special-root.mjs')).href)).SPECIAL_ROOT_NAME
const MARK = '.bili-watch-root'
const t = mkdtempSync(join(tmpdir(), 'c596-takeover-'))
const oldHome = process.env.DSH_HOME
const out = {}

function seed(dir, files) {
  mkdirSync(dir, { recursive: true })
  for (const [rel, content] of files) {
    const p = join(dir, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content, 'utf8')
  }
}
const fresh = (label) => {
  const home = join(t, label)
  mkdirSync(home, { recursive: true })
  process.env.DSH_HOME = home
  return home
}
const dryPlan = (dir) => {
  try { const r = own.removeAllOwned(dir, { mode: 'permanent', dryRun: true }); return { items: r.items, plan: (r.plan || []).map((x) => x.name || x.path) } }
  catch (e) { return { error: String(e?.message || e) } }
}

try {
  // 场景1：首选碰撞——预存非空无标记专用根，含用户照片/笔记。
  {
    const home = fresh('s1')
    const want = join(home, SR)
    seed(want, [['BV1UserOwned1/我的照片.jpg', 'PHOTO'], ['notes/读书笔记.txt', 'NOTES']])
    const r = pickCacheDir(want)
    out.s1 = {
      fallback: typeof r.fallback === 'string' && r.fallback.length > 0,
      failed: r.failed === true,
      dirIsDefault: r.dir === join(home, 'bili-watch', SR),
      noMarkOnWant: !existsSync(join(want, MARK)),
      photoKept: existsSync(join(want, 'BV1UserOwned1/我的照片.jpg')),
      notesKept: existsSync(join(want, 'notes/读书笔记.txt')),
    }
    // 首选目录没被接管 → 它没有标记 → removeAllOwned  refuses（删不动用户文件）。
    out.s1.wantNotDeletable = dryPlan(want).items === 0
  }

  // 场景2：首选失败（父级是普通文件）且默认根碰撞（预存非空无标记）。
  {
    const home = fresh('s2')
    const defaultDir = join(home, 'bili-watch', SR)
    seed(defaultDir, [['sample.txt', 'SAMPLE-USER-DATA']])
    const blocker = join(t, 's2-blocker')
    writeFileSync(blocker, 'x')
    const r = pickCacheDir(join(blocker, 'child', SR))
    out.s2 = {
      failed: r.failed === true,
      dirNull: r.dir === null,
      fallbackHasReason: typeof r.fallback === 'string' && r.fallback.includes('默认根'),
      defaultNoNewMark: !existsSync(join(defaultDir, MARK)),
      sampleKept: existsSync(join(defaultDir, 'sample.txt')),
    }
    // 初始化失败态：cacheDir() 必须抛，清理入口不接受。
    process.env.DSH_HOME = home
    try { initCachePath(() => join(blocker, 'child', SR)); } catch {}
    let threw = false
    try { cp.cacheDir() } catch { threw = true }
    out.s2.cacheDirThrows = threw
  }

  // 场景3：合格默认回退——首选失败、默认根不存在（空），应正常回退并带标记。
  {
    const home = fresh('s3')
    const blocker = join(t, 's3-blocker')
    writeFileSync(blocker, 'x')
    const r = pickCacheDir(join(blocker, 'child', SR))
    const def = join(home, 'bili-watch', SR)
    out.s3 = {
      notFailed: r.failed !== true,
      dirIsDefault: r.dir === def,
      fallbackReason: typeof r.fallback === 'string' && r.fallback.length > 0,
      defaultMarked: isOurCacheRoot(def),
    }
  }

  // 场景4：合法已标记根升级——带标记的预存专用根照常启用，内容保留。
  {
    const home = fresh('s4')
    const want = join(home, SR)
    seed(want, [[MARK, JSON.stringify({ version: 1, createdAt: '2026-01-01T00:00:00.000Z' })], ['frames/a.jpg', 'ART']])
    const r = pickCacheDir(want)
    out.s4 = {
      notFailed: r.failed !== true,
      dirSame: r.dir === want,
      fallbackNull: r.fallback === null,
      marked: isOurCacheRoot(want),
      artKept: existsSync(join(want, 'frames/a.jpg')),
    }
  }
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
  rmSync(t, { recursive: true, force: true })
}
console.log(JSON.stringify(out))
