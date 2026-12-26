// C599：工作单元定位三件 + 新建纯 BV + 旧标题目录复用（1712 批次1）。
// 真 import lib/work-unit.mjs 与 lib/cache-path.mjs，隔离临时根造现场，输出纯 JSON。
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, existsSync, readdirSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const wu = await import(pathToFileURL(join(ROOT, 'lib', 'work-unit.mjs')).href)
const t = mkdtempSync(join(tmpdir(), 'c599-'))
const BV = 'BV1EPnG6DEJC'
const out = {}
try {
  // ① 目录类型：同名形状的普通文件不算候选
  const t1 = join(t, 'f'); mkdirSync(t1); writeFileSync(join(t1, BV), 'not a dir')
  out.fileNotDir = wu.bvDirCandidates(t1, BV).length === 0 && wu.bvDirOf(t1, BV) === join(t1, BV)

  // ② 真实边界：同名 junction 指到根外不算候选。
  //    关键：用与纯 BV 同名的 junction（不是 BV_evil），撤掉边界判断后它会被当成纯 BV 目录认领。
  const t2 = join(t, 'd'); mkdirSync(t2)
  const outside = join(t, 'outside'); mkdirSync(outside)
  let linkOk = false
  try { symlinkSync(outside, join(t2, BV), 'junction'); linkOk = true } catch {}
  out.linkBuilt = linkOk
  out.boundary = linkOk && wu.bvDirCandidates(t2, BV).length === 0 && wu.bvDirOf(t2, BV) === join(t2, BV)

  // ③ 多目录冲突：写端确定性选纯 BV，清理端报全部候选
  const t3 = join(t, 'm'); mkdirSync(t3)
  mkdirSync(join(t3, BV)); mkdirSync(join(t3, BV + '_甲')); mkdirSync(join(t3, BV + '_乙'))
  out.writeDeterministic = wu.bvDirOf(t3, BV) === join(t3, BV)
  const amb = wu.bvDirAmbiguity(t3, BV)
  out.cleanupAmbiguous = Array.isArray(amb) && amb.length === 3
  // 只有多个 BV_标题（无纯 BV）时写端按目录名排序取第一个，仍确定。
  // 用「升序首项 = BV_甲、降序首项 = BV_乙」两个名字，令排序方向反转时结果必变，
  // 这样这条断言才真的守着确定性、不是靠 localeCompare 的前缀偶然。
  const t4 = join(t, 'm2'); mkdirSync(t4)
  const nA = BV + '_a', nZ = BV + '_z'
  mkdirSync(join(t4, nA)); mkdirSync(join(t4, nZ))
  const w = wu.bvDirOf(t4, BV)
  out.titleWriteDeterministic = w === join(t4, nA) && w !== join(t4, nZ)

  // ④ 新建一律纯 BV：cache-path.videoDir 在无目录时建纯 BV；有标题目录时复用不新建
  const cp = await import(pathToFileURL(join(ROOT, 'lib', 'cache-path.mjs')).href)
  process.env.DSH_HOME = join(t, 'home4')
  mkdirSync(process.env.DSH_HOME, { recursive: true })
  cp.initCachePath(() => undefined)
  const root4 = cp.cacheDir()
  const vFresh = cp.videoDir(BV)
  out.freshIsPlainBv = vFresh === join(root4, BV) && existsSync(vFresh)
  // 造一个已有标题目录（另一个 BV），videoDir 应复用它、不建纯 BV 兄弟
  const BV2 = 'BV2abcdefgh'
  const titled = join(root4, BV2 + '_已有标题')
  mkdirSync(titled)
  const vTitled = cp.videoDir(BV2)
  out.reuseTitled = vTitled === titled && !existsSync(join(root4, BV2))
  out.rootChildCount = readdirSync(root4).filter((x) => x.startsWith(BV2)).length

  // ⑤ 真调 look.mjs 的 nameVideoDir：新建一律纯 BV，不改名为 BV_标题。
  //    用 vm 抠产品真函数体+spy 依赖，不在夹具里另写命名规则（否则是假绿）。
  const BV3 = 'BV3abcdefgh'
  const lookSrc = readFileSync(join(ROOT, 'tools', 'look.mjs'), 'utf8')
  const st = lookSrc.indexOf('function nameVideoDir(bv, title)')
  const en = st >= 0 ? lookSrc.indexOf('\n}\n', st) : -1
  const fnBody = st >= 0 && en > st ? lookSrc.slice(st, en + 2) : ''
  const pure = join(root4, BV3)
  const calls = []
  const sb = {
    videoDir: (b) => { calls.push(['videoDir', b]); return pure },
    renameSync: (a, b) => { calls.push(['rename', a, b]) },
    basename, dirname, join, existsSync: () => false,
    cleanKey: (s) => s, slugTitle: (s) => String(s).slice(0, 20),
  }
  let nvErr = ''
  try {
    vm.runInNewContext(fnBody + '\n;globalThis.__r = nameVideoDir("' + BV3 + '", "某视频标题中文")', sb, { timeout: 3000 })
  } catch (e) { nvErr = String(e.message || e) }
  out.nameVideoDirPlain = !!fnBody && !nvErr && sb.__r === pure && !calls.some((c) => c[0] === 'rename')
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  rmSync(t, { recursive: true, force: true })
}
process.stdout.write(JSON.stringify(out))
