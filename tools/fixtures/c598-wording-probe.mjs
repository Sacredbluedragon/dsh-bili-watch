// C598：1421 ②③ 文案归一——碰撞原因对首选/回退两条路径都对，写盘失败 why 翻受控中文、原始错误只进诊断侧。
//   真 import lib/cache-path.mjs 的纯函数逐个求值，输出纯 JSON 供判据断语义。
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const cp = await import(pathToFileURL(join(ROOT, 'lib', 'cache-path.mjs')).href)
const { initFailureWhy, occupiedForeignDirReason, initDiagnostic, pickCacheDir, initCachePath, cacheDir } = cp
const SR = (await import(pathToFileURL(join(ROOT, 'lib', 'special-root.mjs')).href)).SPECIAL_ROOT_NAME
const MARK = '.bili-watch-root'
const t = mkdtempSync(join(tmpdir(), 'c598-wording-'))
const oldHome = process.env.DSH_HOME
const out = {}

try {
  // ③ 写盘失败 why 按错误类别分档；原始系统错误文本不得出现在可见文案里。
  const cases = [
    ['ENOSPC', 'ENOSPC: no space left on device'],
    ['EACCES', "EACCES: permission denied, mkdir 'D:\\x'"],
    ['EPERM', "EPERM: operation not permitted, open 'D:\\x'"],
    ['ENOENT', "ENOENT: no such file or directory, mkdir 'D:\\x'"],
    ['OTHER', 'something weird happened'],
  ]
  out.why = {}
  for (const [code, msg] of cases) {
    const e = Object.assign(new Error(msg), { code })
    const why = initFailureWhy(e)
    out.why[code] = {
      text: why,
      noRawEnglish: !/EACCES|EPERM|ENOENT|ENOSPC|permission denied|no such file/i.test(why),
      isChinese: /[\u4e00-\u9fa5]/.test(why),
      hasAction: /磁盘|权限|位置|重试|目录|盘/.test(why),
    }
  }

  // ② 碰撞文案：预存非空无标记目录 → 中性表述，不含「另选一个空目录」（B 步后绝大多数情况不需空目录）。
  const home = join(t, 'home')
  mkdirSync(home, { recursive: true })
  process.env.DSH_HOME = home
  const occupied = join(home, 'occupied')
  mkdirSync(occupied, { recursive: true })
  writeFileSync(join(occupied, '我的照片.jpg'), 'PHOTO')
  const reason = occupiedForeignDirReason(occupied)
  out.collide = {
    hasReason: typeof reason === 'string' && reason.length > 0,
    noEmptyDirAdvice: !/另选一个空目录|选一个空目录/.test(String(reason)),
    hasChangeLocation: /换一个位置|请换/.test(String(reason)),
    noInternalJargon: !/清理入口|未接管/.test(String(reason)),
    text: String(reason),
  }

  // ③ 集成环节：真造写盘失败（父级是普通文件→mkdir 必抛 ENOTDIR/EEXIST 类），
  //   双失败时 fallback 的可见文案不含英文系统原文，诊断侧 initDiagnostic() 记到原始错误。
  const home2 = join(t, 'home2')
  mkdirSync(home2, { recursive: true })
  process.env.DSH_HOME = home2
  const blocker = join(t, 'blocker')
  writeFileSync(blocker, 'x')            // 普通文件，拼子路径必失败
  const defRoot = join(home2, 'bili-watch', SR)
  mkdirSync(defRoot, { recursive: true })
  writeFileSync(join(defRoot, 'user.jpg'), 'PHOTO') // 默认根也被占 → 双失败
  const r = pickCacheDir(join(blocker, 'child', SR))
  const diag = initDiagnostic()
  const fallbackText = String(r.fallback || '')
  out.integration = {
    failed: r.failed === true,
    hasDiag: Array.isArray(diag) && diag.length > 0,
    diagHasRaw: diag.some((d) => /ENOTDIR|EEXIST|ENOSPC|EACCES|ENOENT/.test(String(d.raw || ''))),
    fallbackNoRawEnglish: !/ENOTDIR|EEXIST|EACCES:|ENOENT:|permission denied|no such file/i.test(fallbackText),
    fallbackText,
  }

  // P2-1：cacheDir() 抛错文案会经 index.js 降级边界的 why 上屏，不能带内部黑话。
  //   另起一个隔离 home 走完整 initCachePath（双失败）→ 真调 cacheDir() 抓抛错文字。
  //   INIT 是模块级单例，一次进程只初始化一次，所以这段必须在最后、且不能再用上面的 pickCacheDir 结果。
  const home3 = join(t, 'home3')
  mkdirSync(home3, { recursive: true })
  process.env.DSH_HOME = home3
  const blocker3 = join(t, 'blocker3')
  writeFileSync(blocker3, 'x')
  const defRoot3 = join(home3, 'bili-watch', SR)
  mkdirSync(defRoot3, { recursive: true })
  writeFileSync(join(defRoot3, 'user.jpg'), 'PHOTO')
  initCachePath(() => join(blocker3, 'child', SR))
  let cacheDirMsg = ''
  try { cacheDir() } catch (e) { cacheDirMsg = String(e?.message || e) }
  out.cacheDirThrow = {
    didThrow: cacheDirMsg.length > 0,
    noInternalJargon: !/清理入口|不接受该目录/.test(cacheDirMsg),
    hasNextStep: /换一个位置|重试|换一个可写/.test(cacheDirMsg),
    text: cacheDirMsg,
  }
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
  rmSync(t, { recursive: true, force: true })
}
process.stdout.write(JSON.stringify(out))
