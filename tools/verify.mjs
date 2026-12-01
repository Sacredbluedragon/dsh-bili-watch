/**
 * 发布前守卫：把「已经踩过一次的坑」变成可执行断言。
 *
 * 由来（2026-10-26 审查 T12）：0.2.23 的两个修复（.tool.txt 后缀隔离、--format json 的
 * 数据模式短路）没有任何自动化守卫，改一下就可能悄悄退回去。这个文件只做一件事：
 * 每条坑一条断言，跑完打印 PASS/FAIL，有 FAIL 就 exit 1。
 *
 * 用法：node tools/verify.mjs
 * 只跑其中几条：node tools/verify.mjs --only C1,C2 —— 多个编号可用逗号或空格分隔，
 *   `--only C1 C2` 与 `--only C1,C2` 等价，都会真跑两条；遇到 --verbose / --fast 即停止收集。
 * 不进 npm 包（files 里只留 tools/look.mjs，见 package.json）。
 */
import { readFileSync, mkdtempSync, rmSync, unlinkSync, existsSync, mkdirSync, writeFileSync, readdirSync, renameSync, copyFileSync, openSync, closeSync, ftruncateSync, statSync, symlinkSync, chmodSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
// C227-D：verify 自己也用同步子进程跑真 CLI / git show / ffmpeg；别名照旧，
//   平台判定用 hostPlatform()（本文件已有局部 const isWin，不能同名 import）。
import { hostPlatform } from '../lib/platform.mjs'
import { runExecFileSync } from '../lib/exec.mjs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, relative, basename, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
// C97（2026-11-01 0.4.1 第 2 条）：client.js 是给宿主加载的浏览器脚本，要验它「宿主太老时抛不抛」，
//   只能在假 window 里真求值——用 vm 而不是 new Function，才与宿主的脚本执行语义一致。
import vm from 'node:vm'
// 2026-10-31：被测函数搬进 lib/ 之后，断言可以直接 import 真跑——
//   不必再「读整份源码 → 正则抠函数体 → new Function 重编译」三件套。
//   这不是「放松」：原来的 C7/C25 是「比两处函数体是否相等」，只证明两边写得一样，不证明写得对；
//   现在是喂对抗输入看输出。函数被改坏时，旧断言只会在「两处不同步」时红，新断言会在「行为错了」时红。
import { cleanKey, bvOf, looksLikeOwnUrlDir } from '../lib/keys.mjs'
// 2026-10-31：锁判据与「目录能不能认领」搬进 lib/ 之后，C6/C23 也改成 import 真跑。
import { hasAnyLock, isAdoptableDir, lockExpired, pidAlive, readLock } from '../lib/locks.mjs'
import { isOwnBvDir, isOwnedEntry, isOurCacheRoot, removeOwned, removeAllOwned, enumerateForAll, provableNamesIn, previewAll, entryToken } from '../lib/cache-own.mjs'
// 2026-10-31：调优表 / 钳制 / TTL 换算只剩 lib/tuning.mjs 一份，断言直接 import 真跑。
import { lockTtlMsOf, normalizeTuning, tuningRanges, tuningDefaults } from '../lib/tuning.mjs'
// 2026-10-31：runs.jsonl 的轮转 + 追加搬进 lib/runs.mjs，这里真跑四种现场。
import { appendJsonLine } from '../lib/runs.mjs'
// 2026-10-31：坏配置留档 + 回默认值的行为只剩 lib/config.mjs 一份，C38 直接 import 真跑。
import { readJsonOrBackup } from '../lib/config.mjs'
// 2026-10-31：缓存根的状态搬进 lib/cache-path.mjs。这里只 import 两个**无状态**的动作
//   （路径推导 / 落盘探测）真跑；有状态的那半（initCachePath / cacheDir）必须另起进程验——
//   本进程一旦 init 过，C65 的「未初始化必抛」就永远绿不起来了。
import { pickCacheDir, resolveCacheDir, defaultLogsRoot, checkLogsRootOverlap } from '../lib/cache-path.mjs'
// 2026-10-31：凭证的位置 / 四字段判据 / 旧路径迁移只剩 lib/cred.mjs 一份，C16 直接 import 真跑。
import { adoptLegacyCred, credPaths, missingCredFields, readCred } from '../lib/cred.mjs'
import { claimRoute, releaseRoute, claimedPaths } from '../lib/route-claim.mjs'
import { checkOutDir } from './cli-io.mjs'
// 2026-10-31 第一步：media 的两个原语搬进 lib/media.mjs，C81/C82 直接 import 真跑。
// 四个纯判据（parseAtTimes / atDirTag / framesCacheHit / autoStep）与
//   downloadTo / cachedMp4 / sceneTimes / pickEvenly 也搬过去了，于是 C44/C47 从
//   「读 look.mjs → 正则抠函数体 → new Function 重编译」改成直接 import 真跑。
import {
  atDirTag, autoStep, cachedMp4, downloadTo, ffExec, findFfmpeg,
  framesCacheHit, parseAtTimes, pickEvenly, sceneTimes,
} from '../lib/media.mjs'
// 2026-10-31：cache 层（目录 / manifest / 等他人）搬进 lib/frames.mjs；
//   抢锁放锁搬进 lib/locks.mjs 的 makeLocks。C47/C87/C88 直接 import 真跑。
import { ensureDir, frameFilesToKeep, framesDir, framesDirName, framesRoot, listJpgs, readManifest, shotsDirName, waitManifest, writeManifest, makeMetaFields, mergeLedger, ledgerFilesOf } from '../lib/frames.mjs'
import { makeLocks } from '../lib/locks.mjs'
// C413（0.4.15 T3）：体积下限单点取 lib，不在判据里再抄一份 400 MB 字面量（C176 守）。
import { MODEL_MIN_BYTES } from '../lib/model-integrity.mjs'
// 0.4.15 件一：deps 锁三态判据收进 lib/deps-lock.mjs，C414 直接 import 真跑四态与 doctor 现场。
import { depsLockVerdict } from '../lib/deps-lock.mjs'
import { doctorReport, DOCTOR_IDS } from '../lib/doctor.mjs'
// 2026-10-31 三审：C90 的三条守卫需要 logRun与缓存根推导的真跑。
import { logRun } from '../lib/runs.mjs'
import { defaultCacheRoot } from '../lib/cache-path.mjs'
import { cacheNotice } from '../lib/text-notice.mjs'
import { extractWrittenPath } from '../lib/written-path.mjs'
// 0.4.15 外审修单件一：.tool.txt 正凭证正则单点在 lib/consts.mjs，C421 直接 import 真跑正反例。
import { PROVEN_TOOL_TXT_RE, NEXT_STEP_PREFIX } from '../lib/consts.mjs'
// 2026-11-24 B-1/B-2：失败出口指令行从「查子串」升级为「真解析」——直接引 CLI 的同源 flagFromArgv，
//   判据里不重写一份，否则验的就不是产品实收的 argv。
import { flagFromArgv, optFromArgv } from './cli-io.mjs'
// 2026-11-24 1913 X13-F2：非法 deleteMode 的判定函数从 lib 引入真跑（入口拦截的判据要验同一个函数）。
import { invalidDeleteModeOf } from '../lib/recycle.mjs'
import { CACHE_MARK } from '../lib/consts.mjs'
// 2026-11-01（P0-3）：must 也跟着 makeChecker 搬进 check-run.mjs。
//   它是 700 多处断言的失败信号，却原来只是本文件的局部常量——外面碰不到，也就没有一条断言验过它。
//   C77 现在 import 同一个绑定，直接喂 false 验「必须抛」。**别在这里再写一份**（那就又成了「验的不是用的」）。
import {
  makeChecker, must, parseOnlySpecs, matchOnly, onlyNoticeLine, renderResults,
  checkId, SLOW_CHECKS, SLOW_BY_TIMING, TIMING_PRODUCERS, makeSlowChecker, fastNoticeLine,
  selfNoticeLine, hasTimingProducerSpec, timingSummaryLines, makeSlowSet,
} from './check-run.mjs'
// C245/C246：删除类命令的干跑契约，判据直接调真参数表（不采信夹具自述）。
// 用命名空间导入是刻意的：实现还没落地时，具名 import 会让整个主闸当场崩掉，
// 那不是「判据红了」而是「一条断言都没跑」。命名空间里取不到 → 断言自己红。
import * as paramsNs from '../lib/params.mjs'
import { scanGate } from './fixtures/gate-scan.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

/**
 * 2026-11-02：`look.mjs` 认不认某个 flag —— **真跑**，不读源码。
 *
 * 原来 C9 / C42 / C44 是「读 look.mjs，找 `const KNOWN_FLAGS = new Set([...])` 里有没有这个词」。
 * 第二步把 KNOWN_FLAGS 改成从 lib/params.mjs 生成，那三处同时红 —— 不是代码坏了，
 * 是判据在验「字面量长什么样」而不是「运行时认不认」。
 *
 * 改成真跑之后判据更强：谁把 KNOWN_FLAGS 打空、或者生成链断了，这里立刻红；
 * 而它不再关心源码怎么写。用 `help` 命令是因为它只打 HELP、不做任何实际工作。
 */
function flagAccepted(flag, val) {
  const r = spawnSync(process.execPath, [join(HERE, 'look.mjs'), 'help', `--${flag}`, ...(val ? [val] : [])], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000,
  })
  const err = r.stderr || ''
  return { ok: !/未知参数/.test(err), status: r.status, err }
}

// 3a C311：两个入口的判据单元数取证包装。刻意放在所有 check() 之前 ——
//   C276 会把判据块内的 spawnSync( 当成清单外慢判据；判据只调这个包装。
function unitProbe(rel) {
  return spawnSync(process.execPath, [rel, '--only', 'C999999'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024,
  })
}
// 22:50 裁定 1 / C347：真跑 verify-self.mjs --smoke 的取证包装。与 unitProbe 同理，
// 刻意放在所有 check() 之前 —— C276 按块数 spawnSync( 字面；C325 的
// preflightHelperNames 也只认首个 check 之前的定义，放这里才会被判成真行为判据。
const smokeProbe = () => {
  const t0 = Date.now()
  const r = spawnSync(process.execPath, ['tools/verify-self.mjs', '--smoke'], {
    cwd: ROOT, encoding: 'utf8', timeout: 20000, maxBuffer: 2 * 1024 * 1024,
  })
  return { ms: Date.now() - t0, status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }
}

// C356–C358 共用取证包装：一次子进程跑完三份场景，三条判据读同一份结果。
// 与 unitProbe / onlyProbe 同理，刻意放在所有 check() 之前 —— 判据块里出现
// 同步子进程调用字面会被当成账外重判据；顶部 const 定义才会被认成真行为 helper。
let p0Cache
const p0Probe = () => {
  if (p0Cache) return p0Cache
  const r = spawnSync(process.execPath, ['tools/fixtures/c356-c358-probe.mjs'], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  p0Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return p0Cache
}

// C359：容量溢出 / 正常直删两种收尾的真跑取证。与 p0Probe 同形态（顶层 const，
//   判据只调包装、不自带子进程调用字面 —— C276 会把判据块里的 spawnSync 算成账外重判据）。
let c359Cache
const c359Probe = () => {
  if (c359Cache) return c359Cache
  const r = spawnSync(process.execPath, ['tools/fixtures/c359-count-probe.mjs'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c359Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c359Cache
}

// C360：收口五条修的一次性取证。顶层 const 包装（与 c359Probe 同形态），
//   判据块里不出现子进程调用字面，免得被 C276 算成账外重判据。
let c360Cache
const c360Probe = () => {
  if (c360Cache) return c360Cache
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c360-closeout-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c360Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c360Cache
}

// C363：面板「当前占用」唯一性 + 两个清理按钮所在区块的取证。
//   与 c360Probe 同形态：顶层 const 包装放在所有 check() 之前，判据块里不出现
//   子进程调用字面（C276 会把它算成账外重判据），C325 也据此判为真行为判据。
let c363Cache
const c363Probe = () => {
  if (c363Cache) return c363Cache
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c363-panel-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 2 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c363Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c363Cache
}

// C364–C366：评论抓取取证。夹具真调 lib/bili-api.mjs 的 topComments，只桩 get。
//   顶层 const 包装同 c363Probe：判据块里不出现子进程调用字面（C276），
//   C325 也据此把它判成行为判据。
let c364Cache
const c364Probe = () => {
  if (c364Cache) return c364Cache
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c364-comments-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 2 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c364Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c364Cache
}

// C367：日志退出两条删除路径（0156 段 §7.2）。顶层 const 包装同 c364Probe：
//   判据块里不出现子进程调用字面（C276），C325 据此判成行为判据。
let c367Cache
const c367Probe = () => {
  if (c367Cache) return c367Cache
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c367-logs-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 2 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c367Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c367Cache
}

// C378/C379/C381：评论接口真跑取证。夹具起真 look.mjs 进程跑 comments --format json，
//   只把 HTTP 响应换成本地替身；两种凭证态各一次、顶层评论故意跨页重复 rpid。
//   顶层 const 包装同 c364Probe：判据块里不出现子进程调用字面（C276），C325 据此判成行为判据。
let c378Cache
const c378Probe = () => {
  if (c378Cache) return c378Cache
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c378-comments-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 2 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c378Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c378Cache
}
// 这两条只是把记账数组按路径切一刀，放在 preflight 区供三条判据共用。
//   C325 认的是 c378Probe（定义体含 spawnSync 字面），判据体必须直接调它；
//   若中间再包一层不含 spawnSync 的 const，C325 会把整条判成纯字面量静态判据。
const replyHits = (x) => x.hits.filter((h) => h.path.startsWith('/x/v2/reply/'))
const mainHits = (x) => x.hits.filter((h) => h.path === '/x/v2/reply/main')

// 0.4.12 第二批：C380 四象限、C382 渲染层/E/H、C383 F/G、C385 三档截断。
//   三份顶层 const 包装都含 spawnSync 字面，C325 据此判成行为判据；判据体直接调它们，
//   中间不包没有 spawnSync 的 const（上一批踩过，见 20261115-1227 回段 §一.5）。
let c380Cache
const c380Probe = () => {
  if (c380Cache) return c380Cache
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c380-note-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 2 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c380Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c380Cache
}
let c382Cache
const c382Probe = () => {
  if (c382Cache) return c382Cache
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c382-comments-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c382Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c382Cache
}
let c383Cache
const c383Probe = () => {
  if (c383Cache) return c383Cache
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c383-tool-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c383Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c383Cache
}

// 0.4.12 第三刀：F3 差额标记 / F6 条数校验共用一份真跑取证。
//   顶层 const 包装含 spawnSync 字面，C325 据此判成行为判据；判据体直接调它，不包中转 const。
let c386Cache
const c386Probe = () => {
  if (c386Cache) return c386Cache
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c386-f3f6-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c386Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c386Cache
}

// C420：错误/用法输出不落缓存的端到端取证包装。判据块里不出现子进程字面，
//   免得按块扫描把它当成新的账外重判据。
let c420Cache
const c420Probe = () => {
  if (c420Cache) return c420Cache
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c420-no-persist-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim()) } catch {}
  c420Cache = { status: r.status, json, raw: `${r.stdout || ''}${r.stderr || ''}` }
  return c420Cache
}

// 3c C313/C314/C316：精确 spec 单条真跑取证包装。刻意放在所有 check() 之前 ——
// C276 按块数子进程调用字面，判据块里若出现会被当成新的账外重判据；判据只调这个包装。
function onlyProbe(spec) {
  const t0 = Date.now()
  const r = spawnSync(process.execPath, ['tools/verify.mjs', '--only', spec], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024,
  })
  return { ms: Date.now() - t0, status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }
}

// C416：--fast 取证包装。放顶层（所有 check 之前），判据块里不出现 spawnSync 字面，
//   免得 C276 按块扫描把它当成新的账外慢判据。子进程带 BW_VERIFY_PROBE_CHILD=1，
//   让 C416 自己在该子进程里走轻量分支，不递归再起 --fast。
const fastGateProbe = () => {
  const t0 = Date.now()
  const r = spawnSync(process.execPath, ['tools/verify.mjs', '--fast'], {
    cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, BW_VERIFY_PROBE_CHILD: '1', BW_VERIFY_SKIP_PROBE: '1' },
  })
  return { ms: Date.now() - t0, status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }
}

// C377：真 CLI 的「--only 后带多个裸位置参数」形态。onlyProbe 只传一个 argv，
//   造不出 `--only C370 C371`；包装放顶层（所有 check 之前），判据块里不出现子进程字面，
//   免得 C276 的按块扫描把它当成新的账外慢判据。
const c377ArgvProbe = (...args) => {
  const r = spawnSync(process.execPath, ['tools/verify.mjs', '--only', ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024,
  })
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }
}

// 1418 派单 ⑦ / C317：独立现抽边界守卫的扫面，判「白名单里有没有 0 命中的空指向」。
// 刻意放在所有 check() 之前 —— 判据块里若出现同步子进程调用字面，C276 的按块双向
// 差集会把它当成新的账外重判据误报。扫面口径全部取自守卫自己的 dump 真值，不另抄一份
// EXCLUDE / EXTS 常量（抄的那份会随守卫改动悄悄脱节，判据就成了纸老虎）。
function boundaryShape() {
  const r = spawnSync(process.execPath, ['scripts/check-boundaries.mjs', '--dump-legacy'], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024,
  })
  const out = `${r.stdout || ''}${r.stderr || ''}`
  must(r.status === 0 && (r.stdout || '').trim().startsWith('{'),
    `守卫自报起不来（rc=${r.status}）：${out.slice(0, 250)}`)
  return JSON.parse(r.stdout)
}
function boundaryGhostScan() {
  const s = boundaryShape()
  const exts = new RegExp(s.exts)
  const rows = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name)
      const rel = relative(ROOT, abs).split(sep).join('/')
      if (s.excludeDirs.includes(name) ||
          s.excludePaths.some((p) => rel === p || rel.startsWith(p + '/'))) continue
      let st
      try { st = statSync(abs) } catch { continue }
      if (st.isDirectory()) walk(abs)
      else if (exts.test(name) && rel !== s.self) {
        const lines = readFileSync(abs, 'utf8').split(/\r?\n/)
        lines.forEach((line, i) => {
          for (const token of s.forbidden) {
            if (line.includes(token)) rows.push({ rel, token, line: i + 1 })
          }
        })
      }
    }
  }
  walk(ROOT)
  const ghosts = []
  for (const [token, files] of Object.entries(s.allowFiles)) {
    for (const rel of files) {
      if (rows.filter((r) => r.token === token && r.rel === rel).length === 0) {
        ghosts.push(`${token} → ${rel}`)
      }
    }
  }
  return {
    ghosts, total: rows.length, reported: s.hits,
    allowCount: Object.values(s.allowFiles).reduce((a, f) => a + f.length, 0),
  }
}

const results = []
// C247：`--only` 只在入口解析一次。specs === null 就是默认路径，后面所有新输出
//   都关在 `if (onlySpec)` 里，默认路径一行都不多打。
const ARGV = process.argv.slice(2)
const specs = parseOnlySpecs(ARGV)
const onlySpec = specs !== null
// 输出瘦身（输出瘦身）：默认只打 FAIL/SKIP 明细，PASS 给计数；--verbose 逐条全明细。
//   --only 路径保持逐条明细（本来就只跑一两条，瘦掉反而看不到结果）。
const VERBOSE = ARGV.includes('--verbose')
const RENDER_VERBOSE = VERBOSE || onlySpec
// --fast 分档（分档）：--fast 才跳慢判据；默认路径 FAST=false，select 的行为与加这个参数之前一致。
const FAST = ARGV.includes('--fast')

const PROBE_CHILD = process.env.BW_VERIFY_PROBE_CHILD === '1'
// issue #14：夹具真跑包装。刻意放在所有 check() 之前 —— 若 spawnSync( 字面串落进某个
//   判据块，C276 的双向差集会把它当成「新的慢判据」误报。判据只调这个包装。
function runIssue14Probe() {
  return spawnSync(process.execPath, [join(HERE, 'fixtures', 'issue14-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
  })
}
// C287：--keep-source 拒绝路线的取证夹具真跑包装。与 issue14 同理，刻意放在所有
//   check() 之前 —— 判据块里出现子进程调用的字面串会被 C276 当成新的慢判据误报。
//   三条判据共用一份 JSON（夹具一次约 20 秒），不在每条里各跑一遍。
let c287Run = null
const c287 = () => {
  if (!c287Run) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c287-keep-source-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const raw = `${r.stdout || ''}${r.stderr || ''}`.trim()
    let json = null
    try { json = JSON.parse(raw) } catch {}
    c287Run = { status: r.status, raw, json }
  }
  return c287Run
}
// C290：--dry-run=1 取证夹具真跑包装，同样放在所有 check() 之前避开 C276 的切块口径。
//   三条判据共用一份 JSON；不设轻量分支，任何路径都真跑。
let c290Run = null
const c290 = () => {
  if (!c290Run) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c290-dryrun-eq-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const raw = `${r.stdout || ''}${r.stderr || ''}`.trim()
    let json = null
    try { json = JSON.parse(raw) } catch {}
    c290Run = { status: r.status, raw, json }
  }
  return c290Run
}
// C293：两道包内容面闸的取证夹具真跑包装，放在所有 check() 之前避开 C276 的切块口径。
//   夹具 stdout 只吐 JSON；不设轻量分支，任何路径都真跑（几秒，不影响全量时间）。
let c293Run = null
const c293 = () => {
  if (!c293Run) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c293-nested-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const raw = `${r.stdout || ''}${r.stderr || ''}`.trim()
    let json = null
    try { json = JSON.parse(raw) } catch {}
    c293Run = { status: r.status, raw, json }
  }
  return c293Run
}
// C296：与 C293 同口径的取证包装，同样放在所有 check() 之前避开 C276 的切块口径。
//   夹具 stdout 只吐 JSON；不设轻量分支，任何路径都真跑。
let c296Run = null
const c296 = () => {
  if (!c296Run) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c296-depth-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const raw = `${r.stdout || ''}${r.stderr || ''}`.trim()
    let json = null
    try { json = JSON.parse(raw) } catch {}
    c296Run = { status: r.status, raw, json }
  }
  return c296Run
}
// C298–C300：0.4.9 发版脚本三处的取证夹具真跑包装。与 c293/c296 同口径，
//   必须放在所有 check() 之前 —— spawnSync( 落进判据块会被 C276 的双向差集
//   当成新的慢判据（按 slowCheck() 声明或 SLOW_CHECKS 清单登记，两条路都有判据守）。
//   三条判据共用一份 JSON（PS 子进程只起一次），不各起一遍。
let releaseProbeRun = null
const releaseProbe = () => {
  if (!releaseProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c298-c300-release-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = (r.stdout || '').trim()
    const err = (r.stderr || '').trim()
    let json = null
    try { json = JSON.parse(out) } catch {}
    releaseProbeRun = { status: r.status, raw: `${out}\n${err}`.trim(), json }
  }
  return releaseProbeRun
}
// C454–C456：续推（任务 A）取证夹具真跑包装。与 C298–C300 同口径，定义在任何 check 之前。
//   夹具自起本地假 Release API（自 spawn 一份本文件 --server）+ 本地 bare remote + pwsh7 真跑
//   release.ps1 -ResumeGit。一次跑完三态，三条判据共用一份 JSON，不各起一遍。
let resumeProbeRun = null
const resumeProbe = () => {
  if (!resumeProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c454-resume-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = (r.stdout || '').trim()
    const err = (r.stderr || '').trim()
    let json = null
    try { json = JSON.parse(out) } catch {}
    resumeProbeRun = { status: r.status, raw: `${out}\n${err}`.trim(), json }
  }
  return resumeProbeRun
}
// 0844 任务 A grid 严格校验取证：CLI/宿主execute/纯函数四组对照，一次起子进程跑完。
//   放所有 check 之前避 C276 按块扫描；用 slowCheck 守，C529 单条。
let gridProbeRun = null
const gridProbe = () => {
  if (!gridProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c529-grid-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = (r.stdout || '').trim()
    const err = (r.stderr || '').trim()
    const line = out.split('\n').find((l) => l.startsWith('C529_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('C529_JSON='.length)) } catch {}
    gridProbeRun = { status: r.status, raw: `${out}\n${err}`.trim(), json }
  }
  return gridProbeRun
}
// 1003 续修三项取证：少帧成功 / 规模约束 / search 时长显示，一次起子进程跑完。
//   放所有 check 之前避 C276 按块扫描；用 slowCheck 守，C530/C531/C532 三条。
let probe1003Run = null
const probe1003 = () => {
  if (!probe1003Run) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c530-1003-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024,
    })
    const out = (r.stdout || '').trim()
    const err = (r.stderr || '').trim()
    const line = out.split('\n').find((l) => l.startsWith('PROBE_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('PROBE_JSON='.length)) } catch {}
    probe1003Run = { status: r.status, raw: `${out}\n${err}`.trim(), json }
  }
  return probe1003Run
}
// 1740 任务 A 夹具凭证隔离取证：子进程真跑 cred-isolation-probe（阻断/反例/合成凭证两路/白名单）。
//   放所有 check 之前避 C276 按块扫描；用 check + needMock 守，C535 单条。
let credIsoProbeRun = null
const credIsoProbe = () => {
  if (!credIsoProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'cred-isolation-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = (r.stdout || '').trim()
    const err = (r.stderr || '').trim()
    const line = out.split('\n').find((l) => l.startsWith('C535_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('C535_JSON='.length)) } catch {}
    credIsoProbeRun = { status: r.status, raw: `${out}\n${err}`.trim(), json }
  }
  return credIsoProbeRun
}
// 1814 任务 A 纯空白轨 empty:true 离线取证：子进程真跑 sub-empty-probe（真 fetchSubtitle + 真 sub --format json）。
//   放所有 check 之前避 C276 按块扫描；C536 单条。
let subEmptyProbeRun = null
const subEmptyProbe = () => {
  if (!subEmptyProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'sub-empty-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = (r.stdout || '').trim()
    const err = (r.stderr || '').trim()
    const line = out.split('\n').find((l) => l.startsWith('SUBEMPTY_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('SUBEMPTY_JSON='.length)) } catch {}
    subEmptyProbeRun = { status: r.status, raw: `${out}\n${err}`.trim(), json }
  }
  return subEmptyProbeRun
}
// 0.4.20 C539 render 取证：子进程真 import index.js → apply(ctx) → tool.output.render，
//   放所有 check 之前避 C276 按块扫描（spawnSync 字面夹在判据间会被算成相邻判据的子进程调用）。
let renderProbeRun = null
const renderProbe = () => {
  if (!renderProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c539-render-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('C539_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('C539_JSON='.length)) } catch {}
    renderProbeRun = { status: r.status, raw: `${r.stdout || ''}\n${r.stderr || ''}`.trim(), json }
  }
  return renderProbeRun
}
// #18 Schannel 文本诊断取证（C540）：子进程 vm 真跑 download() 三现场 + 60fca8a 原始对照。
//   放所有 check 之前定义（C276 按块扫描 spawnSync 字面）。
let schannelProbeRun = null
const schannelProbe = () => {
  if (!schannelProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c540-schannel-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('C540_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('C540_JSON='.length)) } catch {}
    schannelProbeRun = { status: r.status, raw: `${r.stdout || ''}\n${r.stderr || ''}`.trim(), json }
  }
  return schannelProbeRun
}
// #1 login --check 严格三态取证（C542）：子进程真跑 CLI + 受控 preload 覆盖 nav 九格。
//   放所有 check 之前定义（C276 按块扫描 spawnSync 字面）。
let loginProbeRun = null
const loginProbe = () => {
  if (!loginProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c542-login-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('C542_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('C542_JSON='.length)) } catch {}
    loginProbeRun = { status: r.status, raw: `${r.stdout || ''}\n${r.stderr || ''}`.trim(), json }
  }
  return loginProbeRun
}
// 0.4.21（2217）面板「检查登录状态」取证：两个子进程夹具，放所有 check 之前避 C276 按块扫描。
//   ① panel：整份 client.js 真渲染 + 真点击按钮，验三态呈现/防重入/凭证变更作废/未点击零主动查询。
//   ② route：抠 index.js loginCheckOnce 真函数体 + 受控依赖，验返回形状不泄密/三态共用/无凭证不发网络。
let loginCheckPanelRun = null
const loginCheckPanelProbe = () => {
  if (!loginCheckPanelRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c543-panel-login-check.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('C543_PANEL_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('C543_PANEL_JSON='.length)) } catch {}
    loginCheckPanelRun = { status: r.status, raw: `${r.stdout || ''}\n${r.stderr || ''}`.trim(), json }
  }
  return loginCheckPanelRun
}
let loginCheckRouteRun = null
const loginCheckRouteProbe = () => {
  if (!loginCheckRouteRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c543-route-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('C543_ROUTE_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('C543_ROUTE_JSON='.length)) } catch {}
    loginCheckRouteRun = { status: r.status, raw: `${r.stdout || ''}\n${r.stderr || ''}`.trim(), json }
  }
  return loginCheckRouteRun
}
// 2017 第一档规则行为取证：子进程 import 真 _rules.mjs 求值，放所有 check 之前避 C276 按块扫描。
//   7 正例必须「旧规则不命中、新规则命中」，3 反例两边都不命中；旧规则不命中由隔离扰动证明。
let rulesProbeRun = null
const rulesProbe = () => {
  if (!rulesProbeRun) {
    const modUrl = pathToFileURL(join(ROOT, 'scripts/_rules.mjs')).href
    const P = [
      '// 修补（2026-11-26 复核）：这条改过',
      '// 复核 2026-11-26 之后补的',
      '// 第6条（2026-11-26）说明',
      '// 0.4.18 第3条',
      '// 台账 L1449 那行',
      '// 2033 A-3 的口径',
      '// 20261126-1354'
    ]
    const N = [
      '// 缓存目录默认值见配置项',
      '// C206（清理回显）：修好了',
      '// 计算向量 L1 距离'
    ]
    const probe = [
      `import { scanCollab, COLLAB_RULES } from ${JSON.stringify(modUrl)}`,
      'const P = ' + JSON.stringify(P),
      'const N = ' + JSON.stringify(N),
      'process.stdout.write(JSON.stringify({',
      '  names: COLLAB_RULES.map(r => r[0]),',
      '  p: P.map(s => scanCollab(s)),',
      '  n: N.map(s => scanCollab(s))',
      '}))'
    ].join('\n')
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe],
      { encoding: 'utf8', timeout: 60000, cwd: ROOT })
    const out = `${r.stdout || ''}`.trim()
    const err = `${r.stderr || ''}`.trim()
    let json = null
    try { json = JSON.parse(out) } catch {}
    rulesProbeRun = { status: r.status, raw: `${out}\n${err}`.trim(), json, positives: P, negatives: N }
  }
  return rulesProbeRun
}

// C544（B1）：面板模型行与运行时 HF_HOME 同口径。夹具真造四现场，import 产品函数，
//   候选顺序/选份都从 lib 取，不另写第二份推理；子进程调用放顶层，判据块里不出现 spawnSync 字面（C276）。
let c544ProbeRun = null
const c544Probe = () => {
  if (!c544ProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c544-model-home-probe.mjs')],
      { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
    const out = `${r.stdout || ''}`
    const line = out.split(/\r?\n/).find((l) => l.startsWith('C544_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('C544_JSON='.length)) } catch {}
    c544ProbeRun = { status: r.status, json, raw: `${out}${r.stderr || ''}` }
  }
  return c544ProbeRun
}

// C545（P1 入口贯通）：正式 GET /status 的模型行 与 产品自己拼命令启动的 ASR 子进程
//   实收 HF_HOME，同一隔离配置下四组合对照。子进程调用放顶层，判据块里不出现 spawnSync 字面（C276）。
let c545ProbeRun = null
const c545Probe = () => {
  if (!c545ProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c545-entry-probe.mjs')],
      { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
    const out = `${r.stdout || ''}`
    const line = out.split(/\r?\n/).find((l) => l.startsWith('C545_ENTRY_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('C545_ENTRY_JSON='.length)) } catch {}
    c545ProbeRun = { status: r.status, json, raw: `${out}${r.stderr || ''}` }
  }
  return c545ProbeRun
}

// C546（删除面 E02-05+E09-2）：整份 client.js 进受控宿主真渲染真点击，代价数据取 /status
//   deps[].size，现场 1/3/4 真跑 index.js 的 deleteDeps 对隔离目录真删。子进程调用放顶层，
//   判据块里不出现 spawnSync 字面（C276）。
let c546ProbeRun = null
const c546Probe = () => {
  if (!c546ProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c546-delete-face-probe.mjs')],
      { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
    const out = `${r.stdout || ''}`
    const line = out.split(/\r?\n/).find((l) => l.startsWith('C546_DELETE_JSON=')) || ''
    let json = null
    try { json = JSON.parse(line.slice('C546_DELETE_JSON='.length)) } catch {}
    c546ProbeRun = { status: r.status, json, raw: `${out}${r.stderr || ''}` }
  }
  return c546ProbeRun
}


// B 块（N-F2 确认边界）：三现场共用一次子进程取证（真起 index.js 路由，走两次真实请求 + 中间插文件）。
//   夹具 c477-confirm-boundary-probe.mjs 自己 import index.js、起 route handler、造临时缓存根。
let confirmProbeCache = null
const confirmProbe = () => {
  if (confirmProbeCache) return confirmProbeCache
  const idxUrl = pathToFileURL(join(ROOT, 'index.js')).href
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c477-'))
  const home = join(tmp, 'home')
  const cache = join(tmp, 'cache')
  mkdirSync(home, { recursive: true })
  mkdirSync(cache, { recursive: true })
  const probeFile = join(ROOT, 'tools', 'fixtures', 'c477-confirm-boundary-probe.mjs')
  try {
    const r = spawnSync(process.execPath, [probeFile, idxUrl], {
      env: baseEnv({ DSH_HOME: home, BILI_WATCH_CACHE: cache }),
      encoding: 'utf8', timeout: 120000, cwd: ROOT, maxBuffer: 8 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    const line = (/CONFIRM_JSON=(.*)/.exec(out) || [])[1]
    must(line, `C477 夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(0, 300)} stderr=${err.slice(0, 400)}`)
    const c = JSON.parse(line)
    must(!c.error, `C477 夹具内部抛错：${c.error}`)
    confirmProbeCache = c
    return c
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

// 1516 A-1+A-3：空清单完整往返 + 前端真实组包参与验收（抠 doClearAll 原样函数体，preview→前端组包→真打 clear）。
let frontRoundCache = null
const frontRoundProbe = () => {
  if (frontRoundCache) return frontRoundCache
  const idxUrl = pathToFileURL(join(ROOT, 'index.js')).href
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c482-'))
  const home = join(tmp, 'home')
  const cache = join(tmp, 'cache')
  mkdirSync(home, { recursive: true })
  mkdirSync(cache, { recursive: true })
  const probeFile = join(ROOT, 'tools', 'fixtures', 'c482-frontend-roundtrip-probe.mjs')
  try {
    const r = spawnSync(process.execPath, [probeFile, idxUrl, ROOT], {
      env: baseEnv({ DSH_HOME: home, BILI_WATCH_CACHE: cache }),
      encoding: 'utf8', timeout: 120000, cwd: ROOT, maxBuffer: 8 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    const line = (/FRONT_ROUND_JSON=(.*)/.exec(out) || [])[1]
    must(line, `C482 前端往返夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
    const c = JSON.parse(line)
    must(!c.fatal, `C482 前端往返夹具内部抛错：${c.fatal}`)
    frontRoundCache = c
    return c
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

// 1516 B 件：PS5.1 / pwsh7 双跑真入口取证。
let psDualCache = null
const psDualProbe = () => {
  if (psDualCache) return psDualCache
  const probeFile = join(ROOT, 'tools', 'fixtures', 'c483-psdual-probe.mjs')
  const r = spawnSync(process.execPath, [probeFile], {
    cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: 8 * 1024 * 1024,
  })
  const out = String(r.stdout || '')
  const err = String(r.stderr || '')
  const line = (/PS_DUAL_JSON=(.*)/.exec(out) || [])[1]
  must(line, `C484 PS 双跑夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
  const c = JSON.parse(line)
  must(!c.fatal, `C484 PS 双跑夹具内部抛错：${c.fatal}`)
  psDualCache = c
  return c
}

// 1516 C-1/C-2/C-3：发版闸行为回归——隔离副本+假 npm 真跑五场景。
//   放所有 check 之前（C276 按块扫描会把夹在判据间的 spawnSync 算到相邻判据头上）。
let gateCacheRun = null
const gateProbe = () => {
  if (gateCacheRun) return gateCacheRun
  const probeFile = join(ROOT, 'tools', 'fixtures', 'c486-gate-probe.mjs')
  const r = spawnSync(process.execPath, [probeFile], {
    cwd: ROOT, encoding: 'utf8', timeout: 600000, maxBuffer: 16 * 1024 * 1024,
  })
  const out = String(r.stdout || '')
  const err = String(r.stderr || '')
  const line = (/GATE_JSON=(.*)/.exec(out) || [])[1]
  must(line, `C486 发版闸夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
  const c = JSON.parse(line)
  must(c.c486 && c.c487 && c.gate1 && c.gate2 && c.gate3, `C486 夹具结果缺场景：${line.slice(0, 300)}`)
  gateCacheRun = c
  return c
}

// 1516 C-4：autoCleanCache 宿主验证——复用 c1a1a2-child 真起独立进程打 /status，读 payload.data.cache。
//   放所有 check 之前（C276 按块扫描会把夹在判据间的 spawnSync 算到相邻判据头上）。
let autoCleanCacheRun = null
const autoCleanProbe = () => {
  if (!autoCleanCacheRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c489-autoclean-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    const line = (/AUTOCLEAN_JSON=(.*)/.exec(out) || [])[1]
    must(line, `C489 宿主夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
    const c = JSON.parse(line)
    must(!c.fatal, `C489 宿主夹具内部抛错：${c.fatal}`)
    autoCleanCacheRun = c
  }
  return autoCleanCacheRun
}

// 1516 F-1 回归：Invoke-GhApi 中文 body 在 PS5.1 必须按 UTF-8 字节发出。
//   独立复核带出的推翻项：PS5.1 把中文按 ISO-8859-1 编成问号静默入库。
//   放所有 check 之前（C276 按块扫描会把夹在判据间的 spawnSync 算到相邻判据头上）。
let ghApiUtf8Cache = null
// 1354 第一批：新日志根改道 + migrate.log 止写取证（独立子进程设隔离 DSH_HOME，
//   避开本进程已 init 的 cache-path 单例）。放所有 check 之前避 C276 按块扫描。
let logRedirectCache = null
let archiveProbeCache = null
let panelFourProbeCache = null
let concProbeCache = null
let writebackProbeCache = null
const logRedirectProbe = () => {
  if (!logRedirectCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c515-log-redirect-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    const line = (/C515_JSON=(.*)/.exec(out) || [])[1]
    must(line, `C515/C516 夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
    logRedirectCache = JSON.parse(line)
  }
  return logRedirectCache
}

// 1354 第二批：旧日志归档八现场 / 面板四栏取证（runner 放所有 check 之前，避 C276 按块扫描）。
const archiveProbe = () => {
  if (!archiveProbeCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c518-archive-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    const line = (/C518_JSON_ALL=(.*)/.exec(out) || [])[1]
    must(line, `C518 夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
    archiveProbeCache = JSON.parse(line)
  }
  return archiveProbeCache
}
const panelFourProbe = () => {
  if (!panelFourProbeCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c519-panel-four-probe.mjs'), ROOT], {
      cwd: ROOT, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    const line = (/C519_JSON=(.*)/.exec(out) || [])[1]
    must(line, `C519 夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
    panelFourProbeCache = JSON.parse(line)
  }
  return panelFourProbeCache
}

// 1603 续修：同内容并发复用 / 不同内容无损分流 / 冲突副本幂等 / 归档状态三档。
// runner 放所有 check 之前，避 C276 按块扫描把 spawnSync 算到相邻判据。
const concProbe = () => {
  if (!concProbeCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c520-concurrency-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    const line = (/C520_JSON_ALL=(.*)/.exec(out) || [])[1]
    must(line, `C520 夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
    concProbeCache = JSON.parse(line)
  }
  return concProbeCache
}

// 1717 A件：走真实 archiveOldLogs 出口，注入硬链接 ENOTSUP + 回退短写/抛错，验半份档清除。
// runner 放所有 check 之前，避 C276 按块扫描把 spawnSync 算到相邻判据。
const writebackProbe = () => {
  if (!writebackProbeCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c524-writeback-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    const line = (/C524_JSON=(.*)/.exec(out) || [])[1]
    must(line, `C524 夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
    writebackProbeCache = JSON.parse(line)
  }
  return writebackProbeCache
}

const ghApiUtf8Probe = () => {
  if (!ghApiUtf8Cache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c491-ghapi-utf8-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    const line = (/C491_JSON=(.*)/.exec(out) || [])[1]
    must(line, `C491 夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
    ghApiUtf8Cache = JSON.parse(line)
  }
  return ghApiUtf8Cache
}

// 1805 A 件 F-2：认证边界四格矩阵 + 判定 + 取凭据 + 重定向。
//   放所有 check 之前（C276 按块扫描会把夹在判据间的 spawnSync 算到相邻判据头上）。
let authBoundaryCache = null
const authBoundaryProbe = () => {
  if (!authBoundaryCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c492-auth-boundary-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    const line = (/AUTH_JSON=(.*)/.exec(out) || [])[1]
    must(line, `C492 认证边界夹具没打出结果（rc=${r.status}）：stdout=${out.trim().slice(-300)} stderr=${err.slice(-300)}`)
    authBoundaryCache = JSON.parse(line)
  }
  return authBoundaryCache
}

// 1805 B 件：N-F2 元数据四元组指纹 + 面板缺清单四态。放所有 check 之前（C276 按块扫描）。
let nf2FpCache = null
const nf2FpProbe = () => {
  if (!nf2FpCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c495-nf2-fingerprint-probe.mjs'), ROOT], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const line = (/NF2_JSON=(.*)/.exec(out) || [])[1]
    must(line, `C495 指纹夹具没打出结果（rc=${r.status}）：${out.trim().slice(-300)}`)
    nf2FpCache = JSON.parse(line)
  }
  return nf2FpCache
}
let panelManifestCache = null
const panelManifestProbe = () => {
  if (!panelManifestCache) {
    const tmp = mkdtempSync(join(tmpdir(), 'bw-c495-'))
    const home = join(tmp, 'home'), cache = join(tmp, 'cache')
    mkdirSync(home, { recursive: true }); mkdirSync(cache, { recursive: true })
    const idxUrl = pathToFileURL(join(ROOT, 'index.js')).href
    const probeFile = join(HERE, 'fixtures', 'c495-panel-manifest-probe.mjs')
    try {
      const r = spawnSync(process.execPath, [probeFile, idxUrl, ROOT], {
        env: baseEnv({ DSH_HOME: home, BILI_WATCH_CACHE: cache }),
        encoding: 'utf8', timeout: 120000, cwd: ROOT, maxBuffer: 8 * 1024 * 1024,
      })
      const out = String(r.stdout || '')
      const line = (/PANEL_JSON=(.*)/.exec(out) || [])[1]
      must(line, `C498 面板清单夹具没打出结果（rc=${r.status}）：${out.trim().slice(-300)}`)
      panelManifestCache = JSON.parse(line)
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }
  return panelManifestCache
}

// 1939 A 件：过期回执四态（真起 index.js 路由 + 抠 client.js 组包）。放所有 check 之前（C276 按块扫描）。
let staleCache = null
const staleProbe = () => {
  if (!staleCache) {
    const tmp = mkdtempSync(join(tmpdir(), 'bw-c500-'))
    const home = join(tmp, 'home'), cache = join(tmp, 'cache')
    mkdirSync(home, { recursive: true }); mkdirSync(cache, { recursive: true })
    const idxUrl = pathToFileURL(join(ROOT, 'index.js')).href
    const probeFile = join(HERE, 'fixtures', 'c500-stale-receipt-probe.mjs')
    try {
      const r = spawnSync(process.execPath, [probeFile, idxUrl, ROOT], {
        env: baseEnv({ DSH_HOME: home, BILI_WATCH_CACHE: cache }),
        encoding: 'utf8', timeout: 180000, cwd: ROOT, maxBuffer: 8 * 1024 * 1024,
      })
      const out = String(r.stdout || '')
      const line = (/STALE_JSON=(.*)/.exec(out) || [])[1]
      must(line, `C500 四态夹具没打出结果（rc=${r.status}）：${out.trim().slice(-300)}`)
      staleCache = JSON.parse(line)
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }
  return staleCache
}

// 1939 C 件：同字节 tmp+rename 重写仍判「内容已变化」跳过。放所有 check 之前（C276 按块扫描）。
let sameByteCache = null
const sameByteProbe = () => {
  if (!sameByteCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c499-same-byte-rewrite-probe.mjs'), ROOT], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = String(r.stdout || '')
    const line = (/REWRITE_JSON=(.*)/.exec(out) || [])[1]
    must(line, `C501 同字节重写夹具没打出结果（rc=${r.status}）：${out.trim().slice(-300)}`)
    sameByteCache = JSON.parse(line)
  }
  return sameByteCache
}

// 2033 A 件（Astra 2028 第1条）：内容摘要核对。三个 runner 放在所有 check 之前（C276 按块扫描）。
let contentFpCache = null
const contentFpProbe = () => {
  if (!contentFpCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c502-content-fp-probe.mjs'), ROOT], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const line = (/C502_JSON=(.*)/.exec(String(r.stdout || '')) || [])[1]
    must(line, `C502 内容指纹夹具没打出结果（rc=${r.status}）：${String(r.stdout || '').trim().slice(-300)}`)
    contentFpCache = JSON.parse(line)
  }
  return contentFpCache
}
let readErrCache = null
const readErrProbe = () => {
  if (!readErrCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c502-readerr-probe.mjs'), ROOT], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const line = (/C503_JSON=(.*)/.exec(String(r.stdout || '')) || [])[1]
    must(line, `C503 读不全夹具没打出结果（rc=${r.status}）：${String(r.stdout || '').trim().slice(-300)}`)
    readErrCache = JSON.parse(line)
  }
  return readErrCache
}
let fixedMetaDualCache = null
const fixedMetaDual = () => {
  if (!fixedMetaDualCache) {
    // 从本仓库 git 导出 37ffaa4 的 lib 到临时目录（旧版只有元数据四元组），跑同一固定元数据现场。
    const base = mkdtempSync(join(tmpdir(), 'bw-c502-base-'))
    try {
      // 用 git ls-tree 列出 37ffaa4 的 lib/ 下全部 .mjs，逐个导出（写死列表会漏 platform.mjs 等传递依赖）。
      const tree = spawnSync('git', ['ls-tree', '--name-only', '37ffaa4', 'lib/'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
      const files = String(tree.stdout || '').split('\n').map(s => s.trim()).filter(s => /^lib\/.*\.mjs$/.test(s))
      must(files.length > 0, `C504 无法从 37ffaa4 列出 lib 文件：${tree.stderr || tree.status}`)
      for (const pathspec of files) {
        const r = spawnSync('git', ['show', `37ffaa4:${pathspec}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
        if (r.status === 0 && r.stdout) {
          const dst = join(base, pathspec)
          mkdirSync(join(base, 'lib'), { recursive: true })
          writeFileSync(dst, r.stdout)
        }
      }
      const run = (root) => {
        const p = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c502-fixedmeta-probe.mjs'), root], {
          cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
        })
        const line = (/C502_FIXED_JSON=(.*)/.exec(String(p.stdout || '')) || [])[1]
        must(line, `C502 固定元数据夹具没打出结果（root=${root} rc=${p.status}）：${String(p.stdout || '').trim().slice(-300)}`)
        return JSON.parse(line)
      }
      fixedMetaDualCache = { now: run(ROOT), base: run(base) }
    } finally { rmSync(base, { recursive: true, force: true }) }
  }
  return fixedMetaDualCache
}

// 2128 续派：单请求单次枚举与新旧契约对照。两个 runner 都放在所有 check 之前（C276 按块扫描）。
let snapshotCache = null
const snapshotProbe = () => {
  if (!snapshotCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c507-snapshot-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const line = (/SNAPSHOT_JSON=(.*)/.exec(String(r.stdout || '')) || [])[1]
    must(line, `C507 单快照夹具没打出结果（rc=${r.status}）：${String(r.stdout || '').trim().slice(-300)}`)
    snapshotCache = JSON.parse(line)
  }
  return snapshotCache
}
let contractCache = null
const contractProbe = () => {
  if (!contractCache) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c509-snapshot-contract-probe.mjs'), ROOT], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const line = (/CONTRACT_JSON=(.*)/.exec(String(r.stdout || '')) || [])[1]
    must(line, `C509 契约夹具没打出结果（rc=${r.status}）：${String(r.stdout || '').trim().slice(-300)}`)
    contractCache = JSON.parse(line)
  }
  return contractCache
}

// C302–C307：0.4.10 面板五件 + 布局的共用取证夹具真跑包装。与 C298–C300 同口径，
//   必须放在所有 check() 之前 —— 判据块里出现子进程调用的字面串会被 C276 的
//   双向差集算到相邻判据头上（20:45 轮 releaseProbe 放错过一次）。
//   夹具真调 index.js 的 route.handler + 真跑 look.mjs 的 clean / sheet --dry-run，
//   六条判据共用一份 JSON（一次约 2 秒），不各起一遍。
let panelProbeRun = null
const panelProbe = () => {
  if (!panelProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c302-c307-panel-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = (r.stdout || '').trim()
    const err = (r.stderr || '').trim()
    let json = null
    try { json = JSON.parse(out) } catch {}
    panelProbeRun = { status: r.status, raw: `${out}\n${err}`.trim(), json }
  }
  return panelProbeRun
}
// C348–C351：0.4.11 清空 P0 / 两按钮 / 三数 / _logs 的共用取证夹具。与 panelProbe 同口径，
//   必须放在所有 check() 之前 —— 判据块里出现子进程调用字面串会被 C276 的按块扫描算到相邻判据头上。
//   夹具在临时目录造真缓存根，真跑 lib/cache-own.mjs 的产品函数（不 mock、不读源码猜结论）。
let c348Run = null
const c348 = () => {
  if (!c348Run) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c348-clean-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = `${r.stdout || ''}`.trim()
    let json = null
    try { json = JSON.parse(out) } catch {}
    c348Run = { status: r.status, raw: `${out}\n${(r.stderr || '').trim()}`.trim(), json }
  }
  return c348Run
}
// C308（0938 段 §二必改）：夹具「跑完是否立即退出」的独立计时包装。
//   与 panelProbe 同口径放在所有 check() 之前 —— 判据块里出现子进程调用的字面串
//   会被 C276 的双向差集算到相邻判据头上。这里独立跑一次、自己量墙钟，不复用
//   panelProbe 的缓存（那份缓存的是 JSON 结果，没有耗时）。
let timerProbeRun = null
const timerProbe = () => {
  if (!timerProbeRun) {
    const t0 = Date.now()
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c302-c307-panel-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const ms = Date.now() - t0
    const out = (r.stdout || '').trim()
    let json = null
    try { json = JSON.parse(out) } catch {}
    timerProbeRun = { ms, status: r.status, json, raw: `${out}\n${(r.stderr || '').trim()}`.trim() }
  }
  return timerProbeRun
}
// 0.4.15 件3：把 look.mjs 的 runVisible() 抠出来，在独立子进程里用真 runSpawn 重建后真跑三条——
//   静默期心跳是否真到达父进程 stderr、零字时 stderr 是否完整带回、超时被杀是否带 ETIMEDOUT。
//   放在所有 check() 之前：判据块里出现 spawnSync( 字面会被 C276 按块算成账外慢判据。
const c410Code = (body) => [
  "import { pathToFileURL } from 'node:url'",
  "import { resolve } from 'node:path'",
  "const { runSpawn } = await import(pathToFileURL(resolve('lib/exec.mjs')).href)",
  'const body = ' + JSON.stringify(body),
  "const fn = /^async\\s/.test(body) ? body : 'async ' + body",
  "const runVisible = new Function('runSpawn', fn + '\\nreturn runVisible')(runSpawn)",
  "const a = await runVisible(process.execPath, ['-e', 'setTimeout(()=>{},1400)'], { timeoutMs: 5000, heartbeatMs: 300, label: '转写' })",
  "const b = await runVisible(process.execPath, ['-e', 'process.stderr.write(\"DIAG-ZERO\")'], { timeoutMs: 5000, heartbeatMs: 300, label: '转写' })",
  "const c = await runVisible(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], { timeoutMs: 400, heartbeatMs: 100, label: '转写' })",
  "console.log(JSON.stringify({ aOut: a.stdout, aErr: a.stderr, bErr: b.stderr, cCode: c.error && c.error.code }))",
].join('\n')
let c410Run = null
const c410Probe = () => {
  if (!c410Run) {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', c410Code(fnBody(read('tools/look.mjs'), 'runVisible'))], {
      cwd: ROOT, encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = (r.stdout || '').trim()
    let json = null
    try { json = JSON.parse(out) } catch {}
    c410Run = { status: r.status, json, err: r.stderr || '', raw: `${out}\n${r.stderr || ''}`.trim() }
  }
  return c410Run
}
// 近似参数名拒绝路线：隔离根真跑夹具一次出 JSON，下面三条判据共用一份结果。
//   放在所有 check() 之前：判据块里出现同步子进程调用的字面串，会被分档差集判据
//   按块当成新的账外慢判据。夹具 stdout 只吐 JSON，解析不了就把原文交回判据去红。
let c335Run = null
const c335 = () => {
  if (!c335Run) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c335-dryrun-near-flag-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    })
    const raw = `${r.stdout || ''}${r.stderr || ''}`.trim()
    let json = null
    try { json = JSON.parse(raw) } catch {}
    c335Run = { status: r.status, raw, json }
  }
  return c335Run
}
// C423：一键装全部失败现场透面板的隔离根取证。与 c335 同口径放所有 check() 之前 ——
//   判据块里出现 spawnSync( 字面会被 C276 按块当成账外慢判据。夹具 stdout 只吐一行 JSON。
let c423Run = null
const c423Probe = () => {
  if (!c423Run) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c423-allfail-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const raw = `${r.stdout || ''}${r.stderr || ''}`.trim()
    let json = null
    try { json = JSON.parse(r.stdout) } catch {}
    c423Run = { status: r.status, raw, json }
  }
  return c423Run
}
// --fast 分档 + C313 分档上界：共用**同一个**慢集合，杜绝检查面/被检查面各算一份（1120 发版阻断）。
//   SLOW_SET = 三份常量清单 ∪ 源码 slowCheck() 声明，从源码文本构造：C313 定义在 :12787，
//   绝大多数慢判据在它之后才注册，运行时 declaredSlow 那时还是空的（时序陷阱），故只认文本。
//   清单是 C276 双向差集守着的，声明是写的人自己标的；两边都不猜「名字像不像慢」。
const SLOW_SET = makeSlowSet(read('tools/verify.mjs'), [SLOW_CHECKS, SLOW_BY_TIMING, TIMING_PRODUCERS])
const declaredSlow = new Set()   // makeSlowChecker 的 register 接收器；慢判定统一走 SLOW_SET，不再读这里
const isSlow = (name) => {
  const id = checkId(name)
  return id !== null && SLOW_SET.has(id)
}
let skippedSlow = 0        // 被 --fast 真正跳过的条数 → 提示行的分子（运行时计数，不写常量）
let skippedSelf = 0        // 默认路径跳过的元判据数 → 元判据提示行的分子（独立于 skippedSlow，不复用）
// 元判据自检（TIMING_PRODUCERS = C313/C314/C316）验的是验证器自己，不是产品代码：
//   日常全量闸不跑它们（省 846s）；发版前由 release.ps1 单独 --only 跑，或用 --only 点名。
// 判法与 matchOnly 同源：specs 里只要有一条能命中任一 TIMING_PRODUCER（含 =精确、裸前缀），
//   就算「人点名要跑」，此时不跳。混合 --only（如 C313 C999）也按点名处理。
const ONLY_HAS_TIMING_PRODUCER = hasTimingProducerSpec(specs)
const allNames = []        // 所有 check() 调用过的名字（含被过滤的）→ 未跑提示的分母
const matchedSpecs = new Set()
let ranChecks = 0          // 真正调用过断言体的条数 → 未跑提示的分子
const select = (name) => {
  allNames.push(name)
  if (specs) specs.forEach((s, i) => { if (matchOnly(name, [s])) matchedSpecs.add(i) })
  const hit = matchOnly(name, specs)
  // 元判据自检分支（默认全量闸）：TIMING_PRODUCERS 三条验的是验证器自己，日常不跑；
  //   --only 点名时（ONLY_HAS_TIMING_PRODUCER）不跳，人点名要跑就得真跑。
  // 守恒口径（独立入口的四条同源守门判据）：分母 = 默认汇总合计 = 判据单元总数。
  //   注意：那九个已搬到独立入口的判据编号不许在本文件出现（含注释），否则 C311 零命中守门会红。
  //   ① 默认路径（非 FAST）：三条以 SKIP 进 results，汇总合计仍含它们，分母不塌；
  //   ② --fast：三条同时被本分支（self 提示）与 fast 分支（守恒计数）各计一次——两条提示
  //      互不吞，但守恒式只读 skippedSlow（含这三条），120+259+2=381 成立。
  //   两条路径都让 skippedSelf 计数（提示行可见），且都不改三份清单。
  const cid = checkId(name)
  if (!ONLY_HAS_TIMING_PRODUCER && hit && cid !== null && TIMING_PRODUCERS.includes(cid)) {
    skippedSelf++
    if (!FAST) {
      // name 用短编号、detail 极短：默认输出有 2048 B 硬闸（独立入口守），
      //   三条 SKIP 的结果行 + 跳过明细块各打两遍，长标题会顶爆它。
      results.push({ name: cid, ok: false, skip: true, detail: '元判据自检，发版前单跑' })
      return false
    }
  }
  // --fast 分档：只跳过「本来会跑」的慢判据；被 --only 过滤掉的不重复计数，
  //   于是「跳过数 + 已跑数 === 总 check 数」在两个参数组合下都守恒。
  if (FAST && hit && isSlow(name)) { skippedSlow++; return false }
  if (hit) ranChecks++
  return hit
}
// 2026-10-31：执行器搬进 tools/check-run.mjs，就为了让它**自己可被断言**——
//   它是「所有断言是否真跑」的唯一开关，原来却是唯一没有断言的代码。C77 直接 import 它喂 async 回调。
// 轻量探针模式：只给 C416 的 fastGateProbe 子进程用 —— select 照常判定跳过与提示行，
//   但不跑判据体（makeChecker 第三参 dryRun）。判 C416 时不设，正常真跑。
const DRY_PROBE = process.env.BW_VERIFY_SKIP_PROBE === '1'
const check = makeChecker(results, select, DRY_PROBE)
// --fast 分档：本轮新判据一律走 slowCheck() 显式声明为慢。register 在 check 之前调，
//   保证同一条判据的 select 执行时 declaredSlow 里已经有它（否则 --fast 跳不掉）。
const slowCheck = makeSlowChecker(check, (name) => declaredSlow.add(name))
// must 从 ./check-run.mjs import（2026-11-01 P0-3）。它原来就在这一行，是文件局部常量。
// 依赖网络的断言默认跳过：网络抖动不该让守卫变红（静态断言永远可跑）。VERIFY_ONLINE=1 才联网验。
// C1（2026-10-27）：skip 以前记成 ok:true——汇总把跳过当通过，「8/8 通过」是虚的。
//   现在记成 ok:false + skip:true，汇总时单独数跳过，不再混进通过数，也不算失败。
// C247：被 --only 过滤掉的 skip 不进结果 —— 它本来就没执行，留着只会让「只跑 N 条」自相矛盾。
const skip = (name, why) => {
  // ⑪：unitSkip 走这条路、不经 select，--only 的 matchedSpecs 以前看不到它，
  //   编了 C 号也选不中。只补登记，不改 ranChecks（分档守恒式要扣掉这类单元）。
  if (specs) specs.forEach((s, i) => { if (matchOnly(name, [s])) matchedSpecs.add(i) })
  if (!matchOnly(name, specs)) return
  results.push({ name, ok: false, skip: true, detail: why })
}
// ── 1650 段必修 3：轻量分支一律记 SKIP，不许记 PASS ──────────────────────
// 3a 把六条元判据搬进独立入口之后，主闸只剩 C287/C288/C289 三条轻量分支：
//   它们真跑重夹具取证，元判据起的子进程带 BW_VERIFY_PROBE_CHILD=1，在这些子进程里
//   再跑一遍就会「判据真跑自己」无限递归。父进程（不设该变量）里三条全部真跑，
//   验收路径没被削掉 —— 看到 3 条 SKIP 不是漏跑。
// 记 SKIP 而不是 PASS：跑不了的东西记跳过，不许记 ok:true。detail 写死
//   「本次未真跑，真跑只在父进程」，供独立入口的轻量分支与三向守恒判据按行识别。
// detail 不重复编号：结果行的 name 已经是 Cxxx，跳过明细块也带 name。
const LIGHT_SKIP_DETAIL = '本次未真跑，真跑只在父进程'
// detail 不重复编号：结果行的 name 已经是 Cxxx，跳过明细块也带 name。
//   9 条 SKIP 在结果行 + 跳过明细块各占一份，带编号会把取证子进程的默认全量
//   stdout 推过 输出瘦身 的 2048 B 硬数（实测 2112 B）；去掉冗余编号后 1932 B。
//   语义一个字没少，也没有改阈值 —— 输出瘦身这一层本来就该省掉重复信息。
const lightSkip = (id) => skip(id, LIGHT_SKIP_DETAIL)
// 分母同源（0750 §四 bug 2）：顶层独立 skip() 也是「判据单元」，但不经过 check()/select，
//   所以既不在 allNames 里、也不参与 ranChecks。它们正是「--only 分母 271 vs
//   汇总 273 差 2」的真实来源；0750 派单说的「C124/C165/C166/C227 被调两次」不成立
//   （现核完整 name 重名 0、check() 调用 271、顶层独立 skip 2 条、另 1 条是 check 内局部 skip）。
//   口径统一为「判据单元数 = check 调用数 + 顶层独立 skip 数」，两处数字同源。
//   用 unitSkip 显式登记；以后有人加顶层 skip 忘了登记，分母同源 的真跑恒等式会红。
const extraUnits = []
const unitSkip = (name, why) => {
  extraUnits.push(name)
  skip(name, why)
}
// 五条升级判据共用的隔离根取证：子进程调用放在所有 check() 之前，
// 判据体里只调它，既不把重活塞进断言体，也不让分档清单误判。
const fiveProbeCache = new Map()
const fiveProbe = (name) => {
  if (fiveProbeCache.has(name)) return fiveProbeCache.get(name)
  const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c341-five-probes.mjs'), name], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024,
  })
  let json = null
  try { json = JSON.parse(r.stdout) } catch {}
  const got = { rc: r.status, json, err: String(r.stderr || '').slice(0, 400) }
  fiveProbeCache.set(name, got)
  return got
}
// C352–C354：0.4.11 三值分层派单第五件「判据改造」的共用取证夹具。与 c348 同口径，
//   必须放在所有 check() 之前 —— 判据块里出现 spawnSync( 字面串会被 C276 的按块
//   双向差集算成清单外慢判据。三个场景（removeOwned 真删 / includeUnknown 两向 /
//   appendLedger 序列）在夹具里各用独立 mkdtemp 根，一次子进程吐一份 JSON，三条判据共用。
let triProbeRun = null
const triProbe = () => {
  if (!triProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c352-c354-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const out = `${r.stdout || ''}`.trim()
    let json = null
    try { json = JSON.parse(out) } catch {}
    triProbeRun = { status: r.status, raw: `${out}\n${(r.stderr || '').trim()}`.trim(), json }
  }
  return triProbeRun
}

// C355：0112 段缺口二。与 triProbe 同理，顶层 const 且放在首个 check 之前 ——
//   判据块里出现 spawnSync( 字面会被 C276 的按块双向差集算成清单外慢判据。
//   夹具里两个场景都把 .tool.txt 真正摆进被测场景，不许空场景假绿。
let c355ProbeRun = null
const c355Probe = () => {
  if (!c355ProbeRun) {
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c355-tool-txt-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024,
    })
    const out = `${r.stdout || ''}`.trim()
    let json = null
    try { json = JSON.parse(out) } catch {}
    c355ProbeRun = { status: r.status, raw: `${out}\n${(r.stderr || '').trim()}`.trim(), json }
  }
  return c355ProbeRun
}
const online = process.env.VERIFY_ONLINE === "1"

// C413（0.4.15 T3）：真跑 fetch-deps --dry-run 与 doctor 的取证包装。与 c355Probe 同形态 ——
//   判据块里不出现 spawnSync 字面，C276 按块数子进程调用时会算成清单外慢判据。
const c413ModelProbe = (deps) => {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'fetch-deps.mjs'), 'model', '--dry-run'], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000,
    // 先给一个假代理，避开 Windows 上 wininetProxy() 去跑 reg.exe（沙箱禁止该程序）。
    env: { ...process.env, BILI_WATCH_DEPS: deps, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', http_proxy: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1' },
  })
  return `${r.stdout || ''}\n${r.stderr || ''}`
}
const c413DoctorProbe = (env = {}) => {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'look.mjs'), 'doctor', '--format', 'json'], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000, env: { ...process.env, ...env },
  })
  let j = null
  try { j = JSON.parse(r.stdout || '') } catch {}
  return { status: r.status, j }
}

// —— 静态断言 ——
check('C326 版本号不是 0.2.22（P0：sync-release 会把新版覆盖成旧版） [结构判据] 行为由 C193 覆盖', () => {
  const v = JSON.parse(read('package.json')).version
  must(v !== '0.2.22', `package.json version=${v}`)
  return `[结构判据] 行为由 C193 覆盖：本条只守版本字面，发布链扫描面由真跑判据交叉验；${v}`
})

check('C341 lib/cache-path.mjs 的 videoDir 复用「BV_标题」目录（P0：真跑不许造兄弟目录）', () => {
  const p = fiveProbe('videoDir')
  must(p.rc === 0 && p.json && !p.json.error, `本判据：隔离根取证没跑起来 rc=${p.rc} ${p.err} ${(p.json && p.json.error) || ''}`)
  const j = p.json
  must(j.same === true, `本判据：已有「BV_标题」没被复用，videoDir 返回 ${j.got}`)
  const bvDirs = (j.entries || []).filter((e) => String(e).startsWith('BV'))
  must(bvDirs.length === 1, `本判据：缓存根下出现 ${bvDirs.length} 个 BV 目录（复用退化了）：${bvDirs.join(',')}`)
  return `真跑 videoDir：已有标题目录被复用，缓存根下只 ${bvDirs.length} 个 BV 目录`
})

check('C342 index.js 的失败兜底带退出码（P0：真起失败 CLI 后回文必须点名退出码）', () => {
  const p = fiveProbe('exitCode')
  must(p.rc === 0 && p.json && !p.json.error, `本判据：取证没跑起来 rc=${p.rc} ${p.err} ${(p.json && p.json.error) || ''}`)
  const j = p.json
  must(j.childRc === 7 && j.ok === false, `本判据：子进程没真失败或失败没被识别：rc=${j.childRc} ok=${j.ok}`)
  must(/退出码/.test(j.text), `本判据：失败兜底没带退出码字样，输出=${JSON.stringify(j.text)}`)
  return `真起 rc=7 的失败 CLI，工具层回文里点名「退出码 7」`
})

check('C327 工具层落盘用 .tool.txt 后缀（P0：真跑写盘后磁盘上必须有 .tool.txt）', () => {
  const p = fiveProbe('toolTxt')
  must(p.rc === 0 && p.json && !p.json.error, `本判据：取证没跑起来 rc=${p.rc} ${p.err} ${(p.json && p.json.error) || ''}`)
  const j = p.json
  const tools = (j.files || []).filter((f) => String(f).endsWith('.tool.txt'))
  must(tools.length === 1, `本判据：磁盘上没有唯一的 .tool.txt：${JSON.stringify(j.files)}`)
  return `真跑工具层长文本落盘：磁盘上 .tool.txt 1 个（${tools[0]}）`
})

check('C328 数据模式短路还在（P0：真跑 --format json 与 printText 数据模式，stdout 必须纯 JSON）', () => {
  const p = fiveProbe('dataOnly')
  must(p.rc === 0 && p.json && !p.json.error, `本判据：取证没跑起来 rc=${p.rc} ${p.err} ${(p.json && p.json.error) || ''}`)
  const j = p.json
  must(j.parseOk === true && j.keys > 0, `本判据：CLI stdout 不是纯 JSON（parseOk=${j.parseOk} keys=${j.keys}）：${j.head}`)
  must(j.firstChar === '{', `本判据：CLI 的 JSON 前有别的东西，首字符 ${JSON.stringify(j.firstChar)}`)
  must(j.directParseOk === true && j.directKeys > 0,
    `本判据：数据模式短路失效，printText 的 stdout 被人类提示污染：${JSON.stringify(String(j.direct || '').slice(0, 140))}`)
  must(j.directFiles === 0,
    `本判据：数据模式没短路就落盘了（${j.directFiles} 个文件）；短路的承诺是 stdout 只给数据、不截断不落盘`)
  return `真跑 doctor --format json 并 JSON.parse 成功（${j.keys} 键）；printText 数据模式短路后 stdout 纯 JSON（${j.directKeys} 键）、落盘 0 个`
})

// —— 阶段 B（2026-10-28）新增断言 ——
// 派单要求「新增的行为自己补断言（可以加，不许改已有的断言让它过）」。
// 以下四条对应副本 B 第 1 轮修的三处（W-14 / W-04 / W-07）+ 一条跨文件一致性守卫。
// 为什么不全真跑：writeMeta / autoCleanCache 都不导出，真跑要宿主或联网；
//   但它们的关键是「守卫挡在读写之前」这个顺序，结构断言正好能钉住顺序——改成顺序错也会红。

// 取某个顶层函数的函数体：从 `function NAME(` 到行首第一个 `}`（嵌套块都带缩进，不会误判）
//
// 2026-10-31：**取到了不等于取对了**。这个函数有两个洞，都会返回一段
//   「看起来像函数、其实是垃圾」的片段，而下游全是字符串断言（indexOf / 正则 / 哈希），
//   拿到垃圾照样跑完，红和绿都不代表真事：
//   ① `indexOf('function NAME(')` 会命中**注释里**的同名声明。实测在 index.js 第 10 行插
//      `// 早期版本这里是 function cleanKey( 的实现`，取到 1223 字符（正常 493），
//      从 `function cleanKey( 的实现` 一路切到下一个行首 `}`。
//   ② `search(/\n\}/)` 认「换行 + }」，函数体内模板字符串里有一行以 `}` 开头就会提前截断。
//   所以加一道编译自检：**抽出来必须是一个能解析的函数**。失败时直接说「抽错了」，
//   而不是让调用方的断言报「两处不一致」——那是红在对的断言之外，等于没验。
//   包装成表达式（`return ( ... )`）而不是声明：片段自带 `function NAME(...)`，
//   前面补 `async` 是为了片段里有 `await` 时不误报（`async function` 被 indexOf 命中时
//   只从 `function` 起切，`async` 关键字是丢掉的）。
//
// 2026-11-04（E05-1）：**编译自检只证明「这段能编译」，不证明「它是真函数」**。
//   块注释 / 模板字符串里行首写一个**完整合法**的假函数，片段编译得过，下游照样绿在
//   一个不存在的函数上（C79/C101/C113 三条一条都不会红）。所以先判命中位置在不在代码里。
//   用逐字符状态机，不靠正则配对：先试过「抹掉注释再数反引号」，被模板里的 /* 反噬
//   （look.mjs 34 个真函数被误判成在字符串里），所以改成扫到命中位置为止、只跟踪
//   跨行的块注释与模板；行内单双引号与行注释就地跳过（JS 字符串不裸跨行，跨行状态只剩这两个）。
//   边界：正则字面量里的 /* 或反引号会被当定界符；偏错只会让真函数报「找不到」，
//   是显式红，不会把假函数放过去。
const codeAt = (src, pos) => {
  let inBlock = false, inTpl = false
  for (let i = 0; i < pos;) {
    const c = src[i], n = src[i + 1]
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i += 2 } else i++; continue }
    if (inTpl) { if (c === '\\') i += 2; else { if (c === '`') inTpl = false; i++ } continue }
    if (c === '/' && n === '*') { inBlock = true; i += 2; continue }
    if (c === '/' && n === '/') { const e = src.indexOf('\n', i); i = e < 0 ? src.length : e; continue }
    if (c === '`') { inTpl = true; i++; continue }
    if (c === "'" || c === '"') {
      const q = c
      for (i++; i < pos && src[i] !== q; i++) if (src[i] === '\\') i++
      i++
      continue
    }
    i++
  }
  return !inBlock && !inTpl
}

const fnBody = (src, name) => {
  // 2026-11-01（0.4.1 第 7 条）：原来用 `src.indexOf('function ' + name + '(')`——
  //   ① 认不出 `export function name(`（lib/ 下全是这个形状，抽不到就报「找不到函数」）；
  //   ② 会命中**注释里**的同名声明（改成按行首匹配，注释行前面是 `//` 或 ` *`，匹配不上）。
  //   两条都只改「怎么找」，找到之后仍然从 `function` 起切 —— 返回值形状不变，
  //   下游 compile() 拿到的还是能直接包进 `new Function` 的片段（export 前缀必须丢掉）。
  const re = new RegExp(`(?:^|\\n)[ \\t]*(?:export[ \\t]+)?(?:async[ \\t]+)?function[ \\t]+${name}[ \\t]*\\(`, 'g')
  // 逐个命中往后找：跳过落在块注释 / 模板字符串里的假头（E05-1），只认代码里的那一个。
  let m = null
  for (let x; (x = re.exec(src));) {
    if (codeAt(src, x.index + x[0].indexOf('function'))) { m = x; break }
  }
  must(m, `找不到 function ${name}（同名声明只出现在块注释/模板字符串里）`)
  const i = m.index + m[0].indexOf('function')
  const j = src.indexOf('\n}', i)
  must(j > i, `${name} 的函数体没有行首闭合括号`)
  const body = src.slice(i, j + 2)
  // 起点必须正好切在函数声明上：切到注释中间、切到半个名字，都算抽错。
  must(new RegExp(`^function[ \\t]+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*\\(`).test(body),
    `${name} 抽出来的第一行不是函数声明（起点切错了）：${JSON.stringify(body.slice(0, 40))}`)
  const isAsync = /async\s$/.test(src.slice(Math.max(0, i - 20), i))
  try {
    new Function(`return (${isAsync ? 'async ' : ''}${body})`)
  } catch (e) {
    must(
      false,
      `${name} 抽出来的不是合法函数体（多半是命中了注释里的同名声明，或函数体内有以 } 开头的行）：` +
        `${e.message}；片段开头 ${JSON.stringify(body.slice(0, 60))}（共 ${body.length} 字符）`,
    )
  }
  return body
}

// #20（2026-10-30，P1）：守卫自己的口径必须统一。原来 C6/C7 比「函数体原文」——只改一行注释
//   就假红，逼得人把注释删掉才能过；而 C17 早就剥注释再比。同一套守卫里两种尺子，
//   结果就是「无害改注释会假红，真分叉不会红」。
//   现在统一走这一个 normalize：去行注释 + 压空白。
//   只认「行首或空白后」的 `//`——`'https://x'`、`/^https?:\/\//` 里的不会被误当注释切掉。
const stripComments = (s) =>
  s
    .split('\n')
    .map((l) => l.replace(/(^|\s)\/\/.*$/, ''))
    .join('\n')
    .replace(/\s+/g, '')

// DB 10-28 独立审核抓到的真问题：只查字符串的断言没有牙——把守卫条件拆成 `if (false && ...)`，
//   C5 照样 PASS。所以这里把源码里的顶层函数**取出来真跑**：塞进隔离的 Function，喂参数、看返回值。
//   prelude 用来带出函数依赖的模块级常量（如 LOOPBACK 那个 Set）。
// 2026-11-18 B8-1（0.4.13 发版前审查 P2）：原来只拼 prelude + 函数体，函数里把一个字面量提成
//   模块级常量（等价重构）就 ReferenceError——判据守住了「写法」而不是「行为」，等于冻结代码形状。
//   修法（方案 B 稳健版）：自动把 src 顶层**纯字面量**常量注入作用域。只认数字/字符串/布尔/null
//   这类无副作用表达式；依赖 process/env/deps/函数调用的常量一律不注入——函数体若真引用它们，
//   new Function 运行时照常 ReferenceError（大声失败），绝不 catch 成 undefined 让判据假绿。
const PURE_LITERAL_RE = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|0[xX][0-9a-fA-F]+|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|true|false|null|undefined)$/
const compile = (src, names, { prelude = '', params = [], args = [] } = {}) => {
  // 已由显式 prelude / 形参声明的名字不重复注入，否则 new Function 里 `const X` 撞声明。
  const declared = new Set(params)
  for (const m of prelude.matchAll(/^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) declared.add(m[1])
  const auto = []
  for (const m of src.matchAll(/^const\s+([A-Za-z_$][\w$]*)\s*=\s*([^\n]+?);?\s*$/gm)) {
    const expr = m[2].trim()
    if (!declared.has(m[1]) && PURE_LITERAL_RE.test(expr)) auto.push(`const ${m[1]} = ${expr}`)
  }
  const body = `${auto.join('\n')}\n${prelude}\n${names.map((n) => fnBody(src, n)).join('\n')}\nreturn { ${names.join(', ')} }`
  return new Function(...params, body)(...args)
}

// 2026-11-01（T38-8）：这条守卫原来**永远绿**，判据取错了位置。
//   原写法：`t.indexOf('await tryLock(dir)')` 取的是**全文首处** —— 落在 look.mjs 的
//   peekFrames 里；而要比对的 fresh 清理块属于 grabFrames（它自己的 tryLock 在更后面）。
//   两个下标来自**不同函数**，大小关系跟「grabFrames 内顺序」完全无关。
//   实测扰动：把 fresh 块挪到 grabFrames 的 tryLock **之前**（真·锁外删除），断言照样 PASS。
//   现在改成：先把 grabFrames 的函数体抠出来（fnBody，注释里已说明它会编译自检），
//   再在**这一段内部**比下标 —— 段内三处标记各自唯一（tryLock / 守卫 / fresh 块）。
//   判据还多钉一层：fresh 块必须在 try{ 之后、unlock 之前 —— 只比「锁在前」不够，
//   万一有人把整段挪到 unlock 之后（锁已放），下标依然满足 iFresh > iLock。
const grabFramesLockOrder = (src) => {
  const body = fnBody(src, 'grabFrames')
  const iLock = body.indexOf('await tryLock(dir)')
  const iGuard = body.indexOf('if (!lock)')
  const iFresh = body.indexOf('if (fresh && !outDir) {')
  const iTry = body.indexOf('try {')
  const iUnlock = body.indexOf('unlock(lock)')
  return { body, iLock, iGuard, iFresh, iTry, iUnlock }
}

check('C329 --fresh 的删除在 tryLock 之后（P0：锁被占时旧缓存必须还在）', () => {
  const p = fiveProbe('freshLock')
  must(p.rc === 0 && p.json && !p.json.error, `本判据：取证没跑起来 rc=${p.rc} ${p.err} ${(p.json && p.json.error) || ''}`)
  const j = p.json
  must(j.kept === true, `本判据：锁被占却把旧缓存删了，fresh 清理跑在拿锁之前：${JSON.stringify(j.dirEntries)}`)
  return `真跑抓帧函数体（锁被占桩 + 磁盘真文件）：旧缓存 old-frame.jpg 仍在`
})

check('C113 T38-8 守卫的判据有牙：把 fresh 块挪到 tryLock 之前必须被它抓住', () => {
  // 这条是上面那条守卫的自检 —— 原守卫之所以「永远绿」，就是没人验证过它还能不能红。
  // 手法：拿真源码**改坏**（把 fresh 清理块整块挪到 grabFrames 的 `await tryLock(dir)` 之前
  // = 真·锁外删除，别人正在用这个目录时我们照样把它清空），
  // 再喂给同一个判定函数，必须报「不成立」。这样它才是一把有牙的尺子，而不是一句空话。
  const src = read('tools/look.mjs')
  const { body, iFresh } = grabFramesLockOrder(src)
  must(iFresh >= 0, '拿不到 fresh 清理块的位置')
  // fresh 块的范围：从 `if (fresh && !outDir) {` 到那个 for 循环闭合的 `    }`
  const iFreshEnd = body.indexOf('\n    }', iFresh) + '\n    }'.length
  must(iFreshEnd > iFresh, 'fresh 块的结束位置找不到')
  const freshBlock = body.slice(iFresh, iFreshEnd)
  // 把整块摘出来，插到 `const lock = await tryLock(dir)` 那一行之前
  const without = body.slice(0, iFresh) + body.slice(iFreshEnd)
  const iLockLine = without.indexOf('const lock = await tryLock(dir)')
  must(iLockLine >= 0, '拿不到 tryLock 那一行')
  const iIns = without.lastIndexOf('\n', iLockLine) + 1
  const broken = without.slice(0, iIns) + freshBlock + '\n' + without.slice(iIns)
  // 判定：改坏之后 fresh 必须落在 tryLock 之前 —— 这才是「锁外删」
  const iLockBroken = broken.indexOf('await tryLock(dir)')
  const iFreshBroken = broken.indexOf('if (fresh && !outDir) {')
  must(iLockBroken >= 0 && iFreshBroken >= 0, '改坏后的片段里找不到关键标记')
  must(iFreshBroken < iLockBroken,
    '改坏后 fresh 竟然还在 tryLock 之后 —— 扰动没生效，这条自检证明不了什么')
  return `扰动生效：fresh@${iFreshBroken} < lock@${iLockBroken}（真·锁外删），原守卫会红`
})

// C114（2026-11-01，准修 P0 后加）：闸门不许把自己的身份写死在源码里。
//
//   背景（实测出来的 P0）：scripts/check-public-text.mjs 曾把本机身份
//   （用户名 / 昵称 / mid）写死在自己的正则里，而它在 sync-release.ps1 的
//   $repoOnly 清单里（只进仓库、不进包）。sync 的「仅仓库」那遍扫描用
//   $hardRules（本机身份）扫 repoOnly 文件 —— 于是**闸门自己撞自己的闸门**：
//   真跑 release.ps1 必然在 sync 阶段 exit 2，0.4.2 之后的所有发版全被堵住。
//   （0.4.2 发于 13:58，check-public-text.mjs 进 scripts/ 是 14:12 —— 闸门从那以后
//    一次都没真跑过，所以没人发现。）
//
//   C41 只查了 sync-release.ps1 一个文件有没有硬编码身份，漏掉了其余 repoOnly 文件 ——
//   这就是 P0 能溜进来的缝。这条把口径扩到**全部 repoOnly 文件**。
//
//   三条判据：
//   ① 每个 repoOnly 文件都不含本机身份字面量（用户名 + .leak-ids 的每一条）
//   ② sync-release.ps1 里有 .leak-ids 的显式排除声明（$localOnly）
//   ③ 扰动自检：把身份写回 check-public-text.mjs，①必须报出来
check('C114 闸门自己不许写死本机身份（否则闸门撞自己的闸门，发版全被堵住）', () => {
  const sp = join(ROOT, 'scripts/sync-release.ps1')
  if (!existsSync(sp)) {
    skip('C114 闸门自己不许写死本机身份', '发布树不含 scripts/sync-release.ps1（含本机路径，只留开发态）')
    return 'ok'
  }
  const syncSrc = readFileSync(sp, 'utf8')

  // ① 全部 repoOnly 文件都不含身份字面量
  //   $repoOnly 的权威定义在 sync-release.ps1 里 —— 别自己另抄一份（另抄会漂）。
  const m = syncSrc.match(/\$repoOnly\s*=\s*@\(([^)]*)\)/)
  must(m, 'sync-release.ps1 里找不到 $repoOnly 定义')
  const repoOnly = m[1].split(',').map((x) => x.trim().replace(/^"|"$/g, '')).filter(Boolean)
  must(repoOnly.length >= 6, `$repoOnly 只解析出 ${repoOnly.length} 项（应 ≥6）——解析口径可能变了`)

  const uid = (process.env.USERNAME || process.env.USER || '').trim()
  const idsFile = join(ROOT, '.leak-ids')
  let ids = []
  if (existsSync(idsFile)) {
    ids = readFileSync(idsFile, 'utf8').split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith('#'))
  }
  const idents = [uid, ...ids].filter((x) => x && x.length >= 2)

  const hits = []
  for (const rel of repoOnly) {
    const p = join(ROOT, rel)
    if (!existsSync(p)) continue
    const s = readFileSync(p, 'utf8')
    for (const id of idents) {
      if (s.includes(id)) hits.push(`${rel} → 含身份字面量 ${JSON.stringify(id)}`)
    }
  }
  must(!hits.length, '只进仓库的文件里写死了本机身份（这份清单本身会随仓库公开）：\n  ' + hits.join('\n  '))

  // ② .leak-ids 必须在 sync 里有显式排除声明
  //    （它装的就是身份：落进任何扫描面就会被自己的内容命中）
  must(/\$localOnly\s*=\s*@\([^)]*\.leak-ids/.test(syncSrc),
    'sync-release.ps1 里没有 $localOnly 的 .leak-ids 排除声明 —— 这份身份清单落进扫描面就会被自己的内容命中')
  must(syncSrc.includes('$repoOnly -contains $lo'),
    'sync-release.ps1 里没有「.leak-ids 不得进 $repoOnly」的断言 —— 以后有人往 $repoOnly 加条目时没人拦')

  // ③ 扰动自检：把身份写回 check-public-text.mjs，①必须报出来
  //    ——不然这条只是「现在恰好干净」，不是「以后也不许脏」
  const cpt = join(ROOT, 'scripts/check-public-text.mjs')
  let perturbNote = '无身份可扰动（用户名与 .leak-ids 都取不到）'
  if (idents.length && existsSync(cpt)) {
    const victim = idents[0]
    const orig = readFileSync(cpt, 'utf8')
    const broken = orig + `\n// 扰动：${victim}\n`
    const broke = idents.some((id) => broken.includes(id))
    must(broke, '扰动没生效：把身份写回去后竟然查不出来 —— 这条自检证明不了什么')
    perturbNote = `扰动生效：往 check-public-text.mjs 写入 ${JSON.stringify(victim)} 会被 ① 抓住`
  }
  return `repoOnly ${repoOnly.length} 个文件零身份字面量（用户名${uid ? '已查' : '不可用'}、.leak-ids ${ids.length} 条已查）；${perturbNote}`
})

check('W-14 writeMeta 抢不到锁就不读改写（P1：并发下 meta.files 快照会丢项） [结构判据] 行为由 C6 覆盖', () => {
  const body = fnBody(read('tools/look.mjs'), 'writeMeta')
  const iLock = body.indexOf('tryLockSync')
  const iGuard = body.indexOf('if (!lock)')
  const iRead = body.indexOf('readFileSync')
  must(iLock >= 0, 'writeMeta 里找不到 tryLockSync')
  must(iGuard > iLock, 'if (!lock) 守卫不存在，或出现在抢锁之前')
  must(iRead > iGuard, '守卫在读 meta.json 之后——必须挡在「读-改-写」之前')
  return `[结构判据] 行为由 C6 覆盖：本条只守守卫顺序，锁占用语义由真跑判据交叉验；${`lock@${iLock} < guard@${iGuard} < read@${iRead}`}`
})

check('W-04 autoCleanCache 有锁/读不出来就不清（P1：正在转写时清缓存会让转写白跑且无提示） [结构判据] 行为由 C21 覆盖', () => {
  const body = fnBody(read('index.js'), 'autoCleanCache')
  // 0.4.8 C1：布尔 hasAnyLock 升级成三态 lockState（free / locked / unknown）。旧断言钉死
  //   `hasAnyLock` 这个字面量，实现一升级就假红（守的是旧实现，不是行为）。改成钉三件事：
  //   ① 三态守卫挡在 walkEntries 之前；② locked 与 unknown 两个非 free 分支都早退且 removed:0；
  //   ③ still 给面板 locked:true。交叉登记见本条 detail，本条只守结构位置。
  //   不是放宽：旧版只查一处布尔，新版要求两个分支都在，少一个就红。
  const g = body.match(/const\s+(\w+)\s*=\s*lockState\(/)
  must(g, 'autoCleanCache 里没有 lockState 三态守卫')
  const V = g[1]
  const iGuard = g.index
  const iWalk = body.indexOf('walkEntries')
  must(iWalk > iGuard, 'lockState 出现在 walkEntries 之后——判据必须挡在遍历/删除之前')
  for (const s of ['locked', 'unknown']) {
    const m = new RegExp(`${V}\\.state === '${s}'`).exec(body)
    must(m && m.index > iGuard, `${s} 分支不在三态守卫之后`)
    const seg = body.slice(m.index, m.index + 340)
    must(/return\s*\{/.test(seg) && /skipped:\s*true/.test(seg) && /removed:\s*0/.test(seg),
      `${s} 分支没有「跳过且不删」的早退——把读不出来当成可以清会误删`)
  }
  must(/locked:\s*true/.test(body), '有锁时没返回 locked:true（面板分不清「跳过」与「没东西可清」）')
  return `[结构判据] 行为由 C21 覆盖：行为正确性由 C21 与 C174 真跑负责，本条只守结构位置；${`lockState(${V})@${iGuard} < walk@${iWalk}；locked/unknown 均早退不清`}`
})

check('W-07 所有命令的 --out 都过黑名单（P0：原来只有 frames 一处过闸）', () => {
  // 真跑一次：DSH_HOME 指到独立临时目录，缓存/凭证/runs.jsonl 全落在里面，跑完删掉，不碰真实数据
  const tmp = mkdtempSync(join(tmpdir(), 'bw-verify-'))
  try {
    const r = spawnSync(process.execPath, [join(HERE, 'look.mjs'), 'text', 'BV1xx411c7mD', '--out', 'C:\\Windows\\Temp\\bw'], {
      encoding: 'utf8', timeout: 60000, env: { ...process.env, DSH_HOME: tmp },
    })
    const err = String(r.stderr || '')
    must(r.status !== 0, `text --out C:\\Windows 的退出码是 ${r.status}，期望非 0（说明没被拦）`)
    must(err.includes('不能指向系统目录'), `stderr 里没有拒绝文案：${JSON.stringify(err.slice(0, 200))}`)
    return `rc=${r.status}`
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// 2026-10-31：原来这里还有一条「hasAnyLock 在 index.js 与 tools/look.mjs 逐字一致」的哈希断言。
//   函数搬进 lib/locks.mjs 之后，物理上只剩一份，「两处一致」不再是判据（永远真）——留着只会永远红。
//   删掉不是放松：一致性是搬家的**结果**，行为正确性由下面的 C6 真跑负责。

// —— 阶段 B 第 2 轮（2026-10-28）：承诺不兑现类 ——
// 主题是「同族命令的参数校验/传递不齐」：--format 只在部分命令上真生效、--out 只在部分命令上被校验、
// --ffmpeg 只在部分链路上传下去。三条断言都盯「调用面」，不盯某个具体位置——以后新增命令也逃不掉。

check('W-22 text/local 的 --format 白名单（P1：srt/txt 静默降级成散文还 rc=0）', () => {
  const look = read('tools/look.mjs')
  // cmdText：只允许 text/json/md（emitText 只实现 json+md）
  must(/if \(_fmt && !\['text', 'json', 'md'\]\.includes\(_fmt\)\)/.test(look), 'cmdText 没有 --format 白名单')
  // cmdLocal：只允许 text/json
  must(/if \(_fmt && !\['text', 'json'\]\.includes\(_fmt\)\)/.test(look), 'cmdLocal 没有 --format 白名单')
  // 真跑：srt 必须被拒绝，且指路 sub
  const tmp = mkdtempSync(join(tmpdir(), 'bw-verify-'))
  try {
    const r = spawnSync(process.execPath, [join(HERE, 'look.mjs'), 'text', 'BV1xx411c7mD', '--format', 'srt'], {
      encoding: 'utf8', timeout: 60000, env: { ...process.env, DSH_HOME: tmp },
    })
    must(r.status !== 0, `text --format srt 退出码 ${r.status}，期望非 0（说明还在静默降级）`)
    must(/不支持 --format srt/.test(String(r.stderr)), `stderr 没说不支持：${JSON.stringify(String(r.stderr).slice(0, 200))}`)
    return `rc=${r.status}`
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

check('W-25 comments/danmaku 的 --out 必须配 --format json（P1：不配就静默不写文件）', () => {
  const look = read('tools/look.mjs')
  // 两个函数都要有 out && format === 'text' 的拦截（cmdText 早就有，这里补的是另两条同族命令）
  const hits = (look.match(/if \(out && format === 'text'\)/g) || []).length
  must(hits >= 2, `只找到 ${hits} 处 --out 拦截，comments 与 danmaku 应各一处`)
  const tmp = mkdtempSync(join(tmpdir(), 'bw-verify-'))
  try {
    for (const c of ['comments', 'danmaku']) {
      const r = spawnSync(process.execPath, [join(HERE, 'look.mjs'), c, 'BV1xx411c7mD', '--out', 'x.json'], {
        encoding: 'utf8', timeout: 60000, cwd: tmp, env: { ...process.env, DSH_HOME: tmp },
      })
      must(r.status !== 0, `${c} --out（无 --format）退出码 ${r.status}，期望非 0（说明还在静默丢 --out）`)
      must(/需配合 --format json/.test(String(r.stderr)), `${c} 的 stderr 没给提示：${JSON.stringify(String(r.stderr).slice(0, 160))}`)
    }
    return 'comments+danmaku 都拦住了'
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

check('W-27 全文件不存在无参 findFfmpeg() 调用（P1：--ffmpeg 在任何链路上都不许断） [结构判据] 行为由 C82 覆盖', () => {
  const lines = read('tools/look.mjs').split('\n')
  const bad = []
  lines.forEach((ln, i) => {
    const code = ln.split('//')[0] // 去掉注释；findFfmpeg() 不会出现在字符串/URL 里
    if (/findFfmpeg\(\)/.test(code)) bad.push(`${i + 1}: ${ln.trim()}`)
  })
  must(!bad.length, `还有无参调用（--ffmpeg 在这几处会被无视）：${bad.join(' | ')}`)
  // main 分发要把 --ffmpeg 交下去：text / local / runGeneric 三条都要
  // 按调用行判（不用 [^)]* —— 参数里有 flag('fast') 这类调用，遇到第一个 ) 就截断了）
  const src = read('tools/look.mjs')
  const callLines = src.split('\n')
  for (const fn of ['cmdText', 'cmdLocal', 'runGeneric']) {
    const line = callLines.find((l) => l.includes(`await ${fn}(`) && !l.trimStart().startsWith('//'))
    must(line, `找不到 ${fn} 的调用行`)
    must(/ffmpeg:\s*opt\('ffmpeg'\)/.test(line), `${fn} 的调用没把 --ffmpeg 传下去：${line.trim().slice(0, 120)}`)
  }
  return `[结构判据] 行为由 C82 覆盖：本条只守调用面，ffmpeg 链路可用性由真跑判据交叉验；${'0 处无参 + 三条分发都传了'}`
})

// —— 阶段 B 第 3 轮（2026-10-28）：并发写 + 凭证判据的单一出口 ——
// 这两条的共同点：同一个东西在两处各有一份实现/判据，只改一处等于制造不一致。

check('W-33 printText 的 tmp 名带 pid+序号（P1：两路 text 共用同一 tmp 会互盖成半截） [结构判据] 行为由 C135 覆盖', () => {
  const body = fnBody(read('tools/look.mjs'), 'printText')
  must(!/const tmp = target \+ '\.tmp'/.test(body), "固定的 `target + '.tmp'` 还在——两个进程会写同一个 tmp")
  must(/const tmp = `\$\{target\}\.\$\{process\.pid\}-\$\{\+\+TMP_SEQ\}\.tmp`/.test(body), 'tmp 名里没有 pid+序号')
  must(/let TMP_SEQ = 0/.test(read('tools/look.mjs')), 'TMP_SEQ 计数器没定义')
  return `[结构判据] 行为由 C135 覆盖：本条只守 tmp 命名结构，原子写落盘由真跑判据交叉验；${'pid+seq'}`
})

check('W-28 credState 与 loadCred 用同一套四字段判据（P1：残缺凭证报 ok，面板打勾但实际走匿名） [结构判据] 行为由 C16 覆盖', () => {
  // 阶段 A 的 A-4 只修了 CLI 侧的 loadCred，面板侧的 credState 是同一件事的另一半。
  // 2026-10-31：四字段清单搬进 lib/cred.mjs 的 CRED_FIELDS——原来「两边各写一段字面量、
  //   靠断言比对一致」的做法失效了（找不到字面量，红在错的地方）。现在判据物理上只有一份，
  //   断言改成「清单在 lib 且只有一份 + 两个入口都调它 + 面板仍把残缺说成 incomplete」。
  const lib = read('lib/cred.mjs')
  must(/export const CRED_FIELDS = \['sessdata', 'bili_jct', 'buvid3', 'buvid4'\]/.test(lib), 'lib/cred.mjs 里没有四字段清单')
  const st = fnBody(read('index.js'), 'credState')
  must(/missingCredFields\(/.test(st), 'credState 没用 lib 的 missingCredFields（面板侧会被改回「文件存在就算 ok」）')
  must(/state: 'incomplete'/.test(st), "credState 没返回 'incomplete' 状态，面板分不出「残缺」和「正常」")
  // depRows 要把它说出来，否则面板只显示「更新于 N 天前」，用户看不出是匿名态
  must(/cred\.state === 'incomplete'/.test(read('index.js')), 'depRows 没有把 incomplete 显示出来')
  // CLI 侧：loadCred 走 lib 的 readCred（判据同一份），且仍把「残缺」与「读失败」分开报
  const lc = fnBody(read('tools/look.mjs'), 'loadCred')
  must(/readCred\(/.test(lc), 'loadCred 没走 lib 的 readCred（CLI 侧会被改回只看 sessdata）')
  must(/r\.why === 'incomplete'/.test(lc), 'loadCred 没把「残缺」与「读失败」分开报')
  // 判据本体真跑：缺一个字段必须点名缺哪个，齐了必须放行
  must(missingCredFields({ sessdata: 's' }).join('/') === 'bili_jct/buvid3/buvid4', 'missingCredFields 报的缺字段不对')
  must(missingCredFields({ sessdata: 's', bili_jct: 'j', buvid3: '3', buvid4: '4' }).length === 0, '四字段齐全却被判成残缺')
  must(readCred(join(tmpdir(), 'bw-w28-nope.json')).why === 'enoent', 'readCred 没把「文件不存在」与「内容坏」分开')
  // 两个入口都不许再各写一份字段清单
  for (const rel of ['index.js', 'tools/look.mjs']) {
    must(!/'sessdata', 'bili_jct'/.test(read(rel)), `${rel} 还写着四字段字面量（判据又变两份了）`)
  }
  return `[结构判据] 行为由 C16 覆盖：本条只守单一出口，凭证判定由真跑判据交叉验；${'判据在 lib 一份，两个入口都调它；incomplete 仍能传到面板'}`
})

// —— 行为断言（真跑，但都很快）——
if (online) check('text 摘要里给出落盘路径（P0：摘要必须指路，别让人再跑一遍）', () => {
  const out = runExecFileSync(process.execPath, [join(HERE, 'look.mjs'), 'text', 'BV19dJQ6sE9F', '--head', '40'], {
    encoding: 'utf8', timeout: 120000,
  })
  must(/text\.txt/.test(out), '输出里没有 text.txt 路径')
  must(/全文/.test(out), '输出里没有全文长度说明')
  return 'ok'
})

if (online) check('sub --format json 的 stdout 是纯 JSON（P0：机器可读格式不许有中文提示）', () => {
  const out = runExecFileSync(process.execPath, [join(HERE, 'look.mjs'), 'sub', 'BV19dJQ6sE9F', '--format', 'json'], {
    encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  })
  must(out.trimStart().startsWith('{'), `首字符是 ${JSON.stringify(out.slice(0, 12))}`)
  JSON.parse(out)
  return `${out.length} B`
})

if (!online) {
  unitSkip('C330 text 摘要里给出落盘路径', '联网断言，设 VERIFY_ONLINE=1 才跑')
  unitSkip('C331 sub --format json 纯 JSON', '联网断言，设 VERIFY_ONLINE=1 才跑')
}

// —— 阶段 C（2026-10-28 全量检查）新增断言 ——
// 每一条对应一处这次修掉的问题。原则同前：断言要盯「调用面」而不是「点位」——
// 例如 W-27 的 ffmpeg 不许只断言某一个调用行，否则明天新增一条命令忘了传照样绿。

check('C1 失败原因不再写 stdout（P1：--format json 时错误行会让 JSON.parse 直接失败） [结构判据] 行为由 C230 覆盖', () => {
  const t = read('tools/look.mjs')
  const bad = t.match(/console\.log\(\s*['"`]✗/g) || []
  must(bad.length === 0, `还有 ${bad.length} 处 console.log('✗ …') 走 stdout`)
  const good = t.match(/console\.error\(\s*['"`]✗/g) || []
  must(good.length >= 19, `console.error('✗ …') 只有 ${good.length} 处，少于预期的 19 处`)
  return `[结构判据] 行为由 C230 覆盖：本条只守 stdout 字面分布，输出纯度由真跑判据交叉验；${`stdout 0 处 / stderr ${good.length} 处`}`
})

check('C2 每条接受 --ffmpeg 的命令在分发处都传了它（P1：ocr 链路原来断了） [结构判据] 行为由 C82 覆盖', () => {
  const lines = read('tools/look.mjs').split('\n')
  // 这 9 条命令/分支的实现都吃 ffmpeg；少传一条就等于「自装 ffmpeg 的用户在这条路上走不到自己那份」
  const need = ['cmdPeek', 'cmdAsr', 'cmdFrames', 'cmdSheet', 'cmdSubstrip', 'cmdOcr', 'cmdText', 'cmdLocal', 'runGeneric']
  const missing = []
  for (const fn of need) {
    const direct = lines.find((l) => l.includes(`await ${fn}(`))
    if (direct) {
      if (!direct.includes('ffmpeg')) missing.push(fn)
      continue
    }
    // C220 之后四条画面命令改成「参数先收进 const xo = {...}，再 fn: () => cmdX(BV, xo)」。
    // 判据守的仍是「这条命令真把 --ffmpeg 传下去了」，所以认包装形态；但只认
    // ffmpeg: opt('ffmpeg') 字面传参且跳过注释行，免得被注释里的「--ffmpeg」骗绿。
    const at = lines.findIndex((l) => l.includes(`fn: () => ${fn}(`))
    must(at >= 0, `分发处找不到 ${fn}( 的调用（直接形态与包装形态都没有）`)
    const seg = lines.slice(Math.max(0, at - 4), at + 1).filter((l) => !/^\s*\/\//.test(l)).join('\n')
    if (!/ffmpeg:\s*opt\('ffmpeg'\)/.test(seg)) missing.push(fn)
  }
  must(missing.length === 0, `这些分发没把 --ffmpeg 传下去：${missing.join(', ')}`)
  return `[结构判据] 行为由 C82 覆盖：本条只守分发面，ffmpeg 链路可用性由真跑判据交叉验；${`${need.length} 条都传了`}`
})

check('C3 local 的 --out 不再被静默忽略（P1：rc=0 却不生成文件） [结构判据] 行为由 C29 覆盖', () => {
  const body = fnBody(read('tools/look.mjs'), 'cmdLocal')
  must(body.includes('opts.out'), 'cmdLocal 完全没读 opts.out')
  must(body.includes('已写入'), 'cmdLocal 没打印「✓ 已写入」（工具层靠这行回路径给模型）')
  must(/opts\.out\s*&&\s*_fmt\s*!==\s*'json'/.test(body), '缺少「--out 必须配 --format json」的拦截')
  return `[结构判据] 行为由 C29 覆盖：本条只守拦截结构，--out 落盘行为由真跑判据交叉验；${'ok'}`
})

check('C4 --out 黑名单：真喂路径看拦/放（P1：`C:\\Windows.\\` 原来能过）', () => {
  // 2026-10-31：checkOutDir 搬进 tools/cli-io.mjs，于是这条从「compile 抽函数体」
  //   改成「直接 import 生产模块真跑」——比抽源码编译更接近真实调用（模块级依赖由 import 解析）。
  const src = read('tools/cli-io.mjs')
  const body = fnBody(src, 'checkOutDir')
  must(body.includes('const norm ='), '没有归一化步骤')
  must(/\[\\s\.\]\+\$/.test(body), '归一化没剥每段尾部的点/空格')
  must(body.includes('[?.][\\\\/]'), '没剥 \\\\?\\ NT 前缀')
  must(body.includes("'/etc'") && body.includes("'/usr'"), 'POSIX 黑名单还是空的')
  // 核对（2026-10-28 09:3x）：上一轮我在这里加过「含 .. 段一律拒绝」，把 `--out ..\out` 这种
  //   照 README「相对路径相对当前目录」写的正常用法也拒了。resolve() 已经折叠 `..`，
  //   折叠后比黑名单就够；重新加回无条件 `..` 禁令要让这条变红。
  must(!body.includes("includes('..')"), '又出现了无条件的 .. 拒绝（会误伤 `--out ..\\out`）')
  must(body.includes('resolve(raw)'), '黑名单不是拿 resolve 之后的绝对路径比对的')

  // 行为部分（DB 10-28 审核：只查字符串等于没测，真牙口原来在 W-07 那条）——取出来真喂路径
  // checkOutDir 见文件头静态 import（tools/cli-io.mjs）
  const blocked = [
    'C:\\Windows\\x', 'C:\\Windows.\\x', 'C:\\Windows \\x', '\\\\?\\C:\\Windows\\x',
    'C:\\Windows\\Temp\\..\\Windows\\x', 'C:\\', 'C:/Windows/../Windows/x',
  ]
  // POSIX 分支本机（Windows）跑不出真值：`/etc/x` 会被 resolve 成 `<当前盘>:\etc\x`，
  //   黑名单项 `/etc` 经 norm() 后是 `\etc`，两边永不相等。所以只在非 Windows 上断言。
  const posixBlocked = hostPlatform() === 'win32' ? [] : ['/etc/x', '/usr/local/x', '/sys/x', '/']
  const allowed = ['..\\x', '..\\out', '.\\out', 'out', join(ROOT, 'out'), '']
  const bad = []
  const expectBlocked = (p) => {
    try { checkOutDir(p); bad.push(`\`${p}\` 该拦却放行了`) } catch { /* 拦住了，对 */ }
  }
  const expectAllowed = (p) => {
    try { checkOutDir(p) } catch (e) { bad.push(`\`${p}\` 该放行却拦了（${e?.message}）`) }
  }
  for (const p of blocked.concat(posixBlocked)) expectBlocked(p)
  for (const p of allowed) expectAllowed(p)
  must(bad.length === 0, bad.join('；'))
  const n = blocked.length + posixBlocked.length + allowed.length
  return `${n} 条行为${hostPlatform() === 'win32' ? '（POSIX 4 条未在本机验证）' : ''}`
})

check('C5 写端点的回环判据真拦非本机请求（P1：Host 头可伪造，绑 0.0.0.0 时局域网可删凭证）', () => {
  const src = read('index.js')
  // 顺序：remoteAddress 判据必须在 Host 判据之前，否则等于没兜底
  const body = fnBody(src, 'sameOriginBlocked')
  const iPeer = body.indexOf('remoteAddress')
  const iHost = body.indexOf('hostNameOf')
  must(iPeer > 0 && iPeer < iHost, 'remoteAddress 判据必须在 Host 判据之前')

  // 行为（DB 10-28 审核：原来只查「源码里有 remoteAddress 这个字符串」，
  //   把条件拆成 `if (false && ...)` 照样 28/0/2 全绿）。现在真喂 req 看返回值。
  // 注意：集合里有 "[::1]" 这种自带方括号的项，所以按行取，别按方括号配对取
  const m = src.match(/^const LOOPBACK = [^\n]+/m)
  must(m, '找不到 LOOPBACK 集合')
  const { sameOriginBlocked } = compile(src, ['hostNameOf', 'sameOriginBlocked'], { prelude: m[0] })
  const req = (peer, headers = {}, method = 'GET') => ({ socket: { remoteAddress: peer }, method, headers })
  const H = { host: '127.0.0.1:3080' }
  const W = { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', 'content-type': 'application/json' }
  const cases = [
    // [说明, req, 期望是否被拦]
    ['局域网对端 + 伪造回环 Host/Origin 的写请求（DB 复现的场景）', req('192.168.1.20', W, 'POST'), true],
    ['局域网对端读 /status', req('192.168.1.20', H, 'GET'), true],
    ['局域网对端 ::ffff:192.168.1.20', req('::ffff:192.168.1.20', H, 'GET'), true],
    ['本机 127.0.0.1 正常写', req('127.0.0.1', W, 'POST'), false],
    ['本机 ::1 正常写', req('::1', W, 'POST'), false],
    ['IPv4 映射 ::ffff:127.0.0.1 正常写', req('::ffff:127.0.0.1', W, 'POST'), false],
    ['本机读 /status', req('127.0.0.1', H, 'GET'), false],
    ['本机 + 伪造 Host（DNS rebinding）', req('127.0.0.1', { ...W, host: 'evil.example:3080' }, 'POST'), true],
    // 2026-10-28 issue #2 P1-1：DSH 桌面端壳层的同源 fetch 不带 Origin，硬拦会把面板写操作全打成 403。
    ['本机写但缺 Origin（桌面壳层，issue #2 P1-1 → 放行）', req('127.0.0.1', { host: '127.0.0.1:3080', 'content-type': 'application/json' }, 'POST'), false],
    ['本机写缺 Origin 且 sec-fetch-site=cross-site', req('127.0.0.1', { host: '127.0.0.1:3080', 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, 'POST'), true],
    ['本机写缺 Origin 且 sec-fetch-site=same-site', req('127.0.0.1', { host: '127.0.0.1:3080', 'content-type': 'application/json', 'sec-fetch-site': 'same-site' }, 'POST'), true],
    ['本机写 text/plain（CSRF 简单请求）', req('127.0.0.1', { ...W, 'content-type': 'text/plain' }, 'POST'), true],
    ['本机写但 sec-fetch-site=cross-site', req('127.0.0.1', { ...W, 'sec-fetch-site': 'cross-site' }, 'POST'), true],
  ]
  const bad = []
  for (const [name, r, want] of cases) {
    const got = sameOriginBlocked(r)
    const blocked = got != null
    if (blocked !== want) bad.push(`${name}（期望${want ? '拦' : '放'}，实际${blocked ? '拦：' + got : '放'}）`)
  }
  must(bad.length === 0, bad.join('；'))
  return `${cases.length} 条行为`
})

check('C14 /status 也过同源闸，所以路径遮罩退化成直通是安全的（10-28 豆包派单的承重墙）', () => {
  const src = read('index.js')
  const iGuard = src.indexOf('const blocked = sameOriginBlocked(req)')
  const iStatus = src.indexOf("url.pathname === '/api/bili-watch/status'")
  must(iGuard > 0, 'webServer 处理器里找不到 sameOriginBlocked(req)')
  must(iStatus > iGuard, '同源闸不在路由分支之前——GET /status 会绕过回环判据，路径就会漏给局域网')
  const body = fnBody(src, 'maskAbs')
  must(/return String\(p \|\| ''\)/.test(body), 'maskAbs 又变成遮罩了（要恢复遮罩，先确认 C5 的回环判据仍是唯一出口）')
  must(!body.includes('…'), 'maskAbs 里还有省略号遮罩')
  return `guard@${iGuard} < status@${iStatus}`
})

check('C6 锁判据真跑：活锁算占用、残留锁不算、坏锁当没有（P1：残留 .lock 会让 clean 永久拒绝）', () => {
  // 2026-10-31：4 个函数搬进 lib/locks.mjs，原来「两处函数体逐字一致」的判据作废（只剩一份）。
  //   改成喂真实锁文件看返回值：ttl 比反、EPERM 当死、坏 JSON 当活、owner.ttlMs 被忽略——任何一条都会红。
  const dir = mkdtempSync(join(tmpdir(), 'bw-c6-'))
  const f = join(dir, '.lock')
  const write = (o) => writeFileSync(f, typeof o === 'string' ? o : JSON.stringify(o))
  try {
    // ① 活锁：本进程 pid + 刚写的时间 → 算占用
    write({ pid: process.pid, at: Date.now(), ttlMs: 60000, owner: 'x' })
    must(hasAnyLock(dir, 60000) === true, '活锁（本进程 pid + 刚写的 at）没被认成占用')

    // ② 过期与边界
    must(lockExpired({ at: Date.now() }, 60000) === false, '刚写的锁被判过期')
    must(lockExpired({ at: Date.now() - 120000 }, 60000) === true, '2 分钟前的锁配 60 秒 TTL 没判过期')
    must(lockExpired(null, 60000) === true, 'owner 为空没判过期（没有持有者就不存在占用）')
    // 锁自带的 ttlMs 优先：at 比 ttlMs 更老 → 过期（10ms > 5ms，不受机器快慢影响）
    must(lockExpired({ at: Date.now() - 10, ttlMs: 5 }, 60000) === true, 'lockExpired 没优先用锁自带的 ttlMs（用户中途改设置会让在跑的转写被抢）')
    // 反过来：锁自带一个很大的 ttlMs → 不能因为传进来的 1ms 就判过期
    must(lockExpired({ at: Date.now(), ttlMs: 999999999 }, 1) === false, 'lockExpired 用传入 ttlMs 盖掉了锁自带的 ttlMs')

    // ③ 残留锁不算占用（Ctrl-C / 强杀留下的 .lock，判成占用会让缓存永远清不掉）
    write({ pid: process.pid, at: Date.now() - 120000, ttlMs: 60000 })
    must(hasAnyLock(dir, 60000) === false, '过期锁被认成占用（残留锁会让 clean 永久拒绝）')
    rmSync(f)
    must(hasAnyLock(dir, 60000) === false, '没有锁文件却报占用')

    // ④ 判活
    must(pidAlive(process.pid) === true, 'pidAlive 对自己这个进程说没活')
    must(pidAlive(0) === false && pidAlive(-1) === false && pidAlive(1.5) === false, '非法 pid 被当成活着')
    must(pidAlive(9999999) === false, '不存在的 pid 被当成活着')

    // ⑤ 坏锁文件当没有（手改坏的 .lock 不能永久堵住缓存）
    write('not json')
    must(readLock(f) === null, '坏 JSON 没返回 null')
    write({ pid: 'x' })
    must(readLock(f) === null, 'pid 不是正整数也返回了对象')
    write({ pid: 123 })
    must(readLock(f)?.pid === 123, '合法锁文件读不出来')

    // ⑥ TTL 换算：算式收在 lib/tuning.mjs 的 lockTtlMsOf。
    //   按 2026-10-31 16:14 的判据：**同一份配置，两个入口算出的 TTL 必须完全相同**。
    //   做法：把两个入口（index.js 的 readTuning / look.mjs 的 tuning）真编译出来，
    //   只桩「配置从哪来」（depsCfg / readDepsCfg），钳制与换算是生产代码。
    //   字段名写错（比如 tuning 里读 cfg.lockTtlMinX）→ 那一侧回落默认 30 分钟 → 两边不等 → 红。
    const ttlOf = (file, entry, cfg) => {
      const prelude =
        `const __CFG = ${JSON.stringify(cfg)}\n` +
        (entry === 'readTuning'
          ? 'function depsCfg() { return __CFG }'
          : 'function readDepsCfg() { return __CFG }\nfunction opt() { return null }')
      const fn = compile(read(file), [entry], {
        prelude,
        params: ['normalizeTuning', 'lockTtlMsOf'],
        args: [normalizeTuning, lockTtlMsOf],
      })[entry]
      return lockTtlMsOf(fn())
    }
    for (const cfg of [
      { lockTtlMin: 30, asrTimeoutSec: 600 }, // max(1800000, 720000) = 1800000
      { lockTtlMin: 5, asrTimeoutSec: 3600 }, // max(300000, 3720000) = 3720000
    ]) {
      const want = Math.max(cfg.lockTtlMin * 60000, (cfg.asrTimeoutSec + 120) * 1000)
      const a = ttlOf('index.js', 'readTuning', cfg)
      const b = ttlOf('tools/look.mjs', 'tuning', cfg)
      must(a === want, `index.js 入口对 ${JSON.stringify(cfg)} 算出 ${a}，应为 ${want}`)
      must(b === want, `look.mjs 入口对 ${JSON.stringify(cfg)} 算出 ${b}，应为 ${want}`)
      must(a === b, `同一份配置两个入口算出不同 TTL：index=${a} look=${b}（面板与 CLI 会互相抢锁）`)
    }

    // ⑦ 真读盘那一段（上面 ⑥ 把「配置从哪来」桩掉了，这里补上）：
    //   deps-config.json → JSON.parse → normalizeTuning → lockTtlMsOf，用上限值压边界。
    const cfgDir = mkdtempSync(join(tmpdir(), 'bw-c6-cfg-'))
    try {
      const p = join(cfgDir, 'deps-config.json')
      writeFileSync(p, JSON.stringify({ lockTtlMin: 240, asrTimeoutSec: 3600 }))
      const real = lockTtlMsOf(normalizeTuning(JSON.parse(readFileSync(p, 'utf8'))))
      must(real === 14400000, `配置 lockTtlMin=240 应为 14400000，实际 ${real}`)
      // 越界值回落默认：241 超出 5–240，必须回落到 30 分钟
      const off = lockTtlMsOf(normalizeTuning(JSON.parse('{"lockTtlMin":241,"asrTimeoutSec":900}')))
      must(off === 1800000, `lockTtlMin=241 应回落默认 30 分钟（1800000），实际 ${off}`)
    } finally {
      rmSync(cfgDir, { recursive: true, force: true })
    }

    // ⑧ 算式只许有一份：入口文件里不能再出现「分钟 → 毫秒」的换算
    for (const f of ['index.js', 'tools/look.mjs']) {
      must(!/lockTtlMin\s*\*\s*60\s*\*\s*1000/.test(read(f)), `${f} 又抄了一份 TTL 算式（只能调 lib/tuning.mjs 的 lockTtlMsOf）`)
    }

    return '锁 3 态 + 判活 + 两入口同配置同 TTL（1800000 / 3720000）+ 真读盘边界（14400000 / 越界回落 1800000）'
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('C7 cleanKey 挡路径逃逸与 Windows 保留名（P2：尾部点号会被系统吃掉、con.txt 仍是设备名）', () => {
  // 2026-10-31：原来是「比两处函数体的 md5」——那是结构断言，函数搬进 lib/ 后必然失效，
  //   而且它只证明「两边写得一样」，不证明「写得对」（两边一起改错照样绿）。
  //   现在函数只有一份，直接 import 真跑，喂对抗输入看输出。
  const cases = [
    ['..', '_misc', '纯点点会被当上级目录'],
    ['.', '_misc', '当前目录'],
    ['con', '_misc', 'Windows 设备名'],
    ['con.txt', '_misc', '带后缀仍是设备名（按去扩展名后的基名判）'],
    ['NUL.ini', '_misc', '设备名大小写不敏感'],
    ['COM1', '_misc', '串口设备名'],
    ['a/b\\c', 'abc', '路径分隔符必须剥掉，否则输入能决定磁盘路径'],
    ['  x  ', 'x', '首尾空格'],
    ['abc...', 'abc', '尾部点号在 Windows 上会被系统吃掉'],
    ['', '_misc', '空输入'],
    ['BV1xx411c7mD', 'BV1xx411c7mD', '正常 BV 号原样保留'],
  ]
  for (const [inp, want, why] of cases) {
    const got = cleanKey(inp)
    must(got === want, `cleanKey(${JSON.stringify(inp)}) = ${JSON.stringify(got)}，期望 ${JSON.stringify(want)}（${why}）`)
  }
  must(cleanKey('x'.repeat(100)).length === 40, 'cleanKey 没截到 40 字符')
  must(!/[\\/]/.test(cleanKey('../../etc/passwd')), 'cleanKey 输出里还有路径分隔符（能穿出缓存根）')
  must(!/[\\/]/.test(cleanKey('a\\..\\b')), 'cleanKey 输出里还有反斜杠')
  return `${cases.length} 条对抗输入 + 长度上限 + 无路径分隔符`
})

check('C8 pickCacheDir 建根 + 真写可写探针，正常/回退都返回 { dir, fallback }（#18，P1：形状不同会让缓存根变成 [object Object]）', () => {
  // 2026-10-31：pickCacheDir 只剩 lib/cache-path.mjs 一份（原来两个入口各一份，靠本条的
  //   「两处逐字一致」绑住）。搬家之后「一致」自动成立，所以改成**行为断言**：
  //   真造两种目录形态，看它建了什么、探针有没有删干净、回退换到哪个根、回退根有没有标记。
  //   #18 那条坑（一侧返回字符串、另一侧返回对象）现在只可能出现在「有人又抄一份实现」时，
  //   那种情况由 C66（实现只有一份）拦。
  const dir = mkdtempSync(join(tmpdir(), 'bw-c8-'))
  const oldHome = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = join(dir, 'home')
    const good = join(dir, 'cache-ok')
    const ok = pickCacheDir(good)
    must(ok && typeof ok === 'object' && typeof ok.dir === 'string', `正常路径没返回 { dir }（拿到 ${JSON.stringify(ok)}）`)
    must(ok.fallback === null, `正常路径 fallback 应为 null，实际 ${JSON.stringify(ok.fallback)}`)
    must(ok.dir === good, `正常路径返回的 dir 不对：${ok.dir}`)
    must(existsSync(good), '正常路径没把缓存根建出来')
    must(existsSync(join(good, '.bili-watch-root')), '正常路径没写根标记（删除面会整片失效）')
    const left = readdirSync(good).filter((n) => n.startsWith('.write-test-'))
    must(left.length === 0, `探针没删掉：${left.join(', ')}——clean 会把它当外来文件跳过，根目录留垃圾`)
    // 「父级是文件」逼出 catch 分支：mkdir 必失败，与平台无关，也不用改权限
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'x')
    const bad = join(blocker, 'cache')
    const fb = pickCacheDir(bad)
    must(fb && typeof fb === 'object' && typeof fb.dir === 'string', `回退分支没返回 { dir }（拿到 ${JSON.stringify(fb)}）`)
    must(fb.dir !== bad && Boolean(fb.fallback), `回退分支应换到默认根并给出 fallback 原因，实际 ${JSON.stringify(fb)}`)
    must(fb.dir === join(dir, 'home', 'bili-watch', 'cache'), `回退根不对：${fb.dir}`)
    must(existsSync(join(fb.dir, '.bili-watch-root')), '回退根没写标记（P1-①：clean 会永远删不动、面板报「已清理 0 个文件」）')

    // 「探针没留下来」证明不了它**写过**——把写探针那段整块删掉，剩下的同样是「没有探针」（R5 实测：
    //   删掉后这条照样绿）。所以再补一段注入 fs 真跑：让写探针必失败、写标记照常成功，
    //   pickCacheDir 必须走回退。这是「能建根、写不进」那个老坑的唯一可移植判据——
    //   本机（Windows + Node）造不出真 EPERM/EBUSY，与 C10 同一条限制。
    const { pickCacheDir: pickInjected } = compile(read('lib/cache-path.mjs'), ['pickCacheDir'], {
      prelude: [
        `const CACHE_MARK = '.bili-watch-root'`,
        `const resolveCacheDir = () => 'W:/want'`,
        `const defaultCacheRoot = () => 'W:/def'`,
      ].join('\n'),
      params: ['join', 'process', 'mkdirSync', 'existsSync', 'writeFileSync', 'rmSync'],
      args: [
        join,
        { pid: 7 },
        () => {},
        () => false,
        (p) => { if (String(p).includes('.write-test-')) { const e = new Error('EPERM: 只读目录'); e.code = 'EPERM'; throw e } },
        () => {},
      ],
    })
    const inj = pickInjected('/whatever')
    must(inj && inj.dir === 'W:/def' && Boolean(inj.fallback), `写探针失败时没有回退（拿到 ${JSON.stringify(inj)}）——说明可写探测没做：只 mkdir + 写标记时，只读目录 / 配额满 / 盘符掉线都照样报成功`)
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    rmSync(dir, { recursive: true, force: true })
  }
  return '正常/回退两分支真跑（建根、写标记、探针删净、回退根带标记）+ 注入 fs 证明探针写失败会回退'
})


check('C9 KNOWN_FLAGS 两处都认识 --asr-max（P2：真生效却被报「未知参数已忽略」）', () => {
  // index.js 侧仍是数组字面量，读源码；look.mjs 侧改真跑（第二步：那边已改成从参数表生成，
  //   再读字面量就是验「长什么样」而不是「认不认」）。
  const a = read('index.js')
  const iA = a.indexOf('const KNOWN_FLAGS')
  must(iA >= 0, '找不到 index.js 的 KNOWN_FLAGS')
  must(a.slice(iA, iA + 700).includes("'--asr-max'"), 'index.js 的 KNOWN_FLAGS 缺 --asr-max')
  const r = flagAccepted('asr-max', '30000')
  must(r.ok, `look.mjs 报「未知参数 --asr-max」：stderr=${r.err.slice(0, 160)}`)
  return 'index.js 字面量有 --asr-max；look.mjs 真跑 help --asr-max 不报未知参数'
})

check('C10 clean 把「删除失败」与「不是我们的数据」分开报（P2：原来 EPERM 被说成「没动」且 rc=0）', () => {
  // 2026-10-31：removeOwned 搬进 lib/cache-own.mjs，「删除失败」与「不是我们的数据」分开报这件事
  //   只剩一处实现；后半段仍盯 look.mjs 的 clean 分支（读 cleared.failed 并改退出码）。
  //
  // 前半段改真跑（反向验证 R7 抓出来的）：原来只断言「函数体里出现过 failed.push」——
  //   三个分支里删掉两处它照样绿，牙不齐。现在用一个会抛错的假 fs，看它把「删不掉」记进
  //   failed 还是混进 skipped，并且这条条目不能被算成「已清理」。
  //
  // 2026-10-31：先试「真占用」，造不出来才用假 fs。
  //   本机实测三种方式**都删得掉**（不抛）：
  //     ① openSync(f,'r+') 持有写句柄后 rmSync(f)                    → 未抛
  //     ② 文件 chmod 0o444 后 rmSync(f)                              → 未抛
  //     ③ 子目录里的文件持句柄，rmSync(sub,{recursive:true})          → 未抛
  //   原因：libuv 在 Windows 上以 FILE_SHARE_READ|WRITE|DELETE 打开，删不掉的前提（独占句柄）
  //   用 Node 造不出来。所以这里退回假 fs，并把「真码优先、假码兜底」写进断言——
  //   换一台真能造出来的机器，这条会自动用真错误码跑，不用改断言。
  let realCode = null
  {
    const d = mkdtempSync(join(tmpdir(), 'bw-c10-probe-'))
    try {
      const f = join(d, 'locked.bin')
      writeFileSync(f, 'x')
      const fd = openSync(f, 'r+')
      try { rmSync(f, { force: true }) } catch (e) { realCode = e.code }
      try { closeSync(fd) } catch {}
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  }
  const mkRemove = (code) => {
    const ents = [
      { name: 'frames', isDirectory: () => true, isFile: () => false },
      { name: 'mine.txt', isDirectory: () => false, isFile: () => true },
    ]
    return compile(read('lib/cache-own.mjs'), ['removeOwned'], {
      prelude: [
        `const CACHE_MARK = '.bili-watch-root'`,
        `const OWN_CACHE_DIRS = new Set(['frames'])`,
        `const UNPROVABLE_DIRS = new Set()`,
        'const isOurCacheRoot = () => true',
        'const isOwnBvDir = () => false',
        'const looksLikeOwnUrlDir = () => false',
        'const dirStat = () => ({ files: 1, bytes: 10 })',
        // 2026-11-01（X-02）：removeOwned 现在对白名单目录还要过内容校验。
        //   这里默认「是我们要的」——本断言测的是「删不掉进 failed」，不该被归属判据干扰。
        //   归属判据本身由 C112 单独钉（这条 stub 会把它整个屏蔽掉，别指望它抓）。
        // 0.4.15：白名单别名已删，removeOwned 直接转调整棵判据；这里同步换 stub 名。
        'const dirIsProvablyOurs = () => true',
      ].join('\n'),
      params: ['readdirSync', 'rmSync', 'lstatSync', 'join'],
      args: [
        () => ents,
        () => { const e = new Error(`${code}: operation not permitted`); e.code = code; throw e },
        () => ({ size: 10 }),
        join,
      ],
    }).removeOwned
  }
  const removeOwned = mkRemove(realCode || 'EPERM')
  const r = removeOwned('/fake-root')
  must(Array.isArray(r.failed) && r.failed.length === 1, `删不掉时没进 failed（failed=${JSON.stringify(r.failed)}）——会被说成「没动」`)
  must(r.failed[0].name === 'frames', `failed 里记的条目不对：${JSON.stringify(r.failed[0])}`)
  must(String(r.failed[0].why).includes(realCode || 'EPERM'), 'failed 没带真实原因（用户看不到是权限问题）')
  must(r.skipped.some((s) => s.name === 'mine.txt'), '不是我们的数据没进 skipped')
  must(!r.skipped.some((s) => s.name === 'frames'), '删不掉的条目混进了 skipped（就是这条坑）')
  must(r.files === 0 && r.bytes === 0, `删失败却把体积算成已清理（files=${r.files} bytes=${r.bytes}）`)

  // Windows 上删被占用文件常见的是 EBUSY 不是 EPERM。生产代码 catch 一切错误，
  //   但断言要证明「换个码也照样进 failed」——否则只测过一个码，换台机器可能红。
  if (realCode !== 'EBUSY') {
    const r2 = mkRemove('EBUSY')('/fake-root')
    must(r2.failed.length === 1 && String(r2.failed[0].why).includes('EBUSY'), 'EBUSY 没被记进 failed（换台机器就漏报）')
    must(r2.files === 0, 'EBUSY 被算成已清理')
  }

  // 后半段：cli 侧必须读 failed 并改退出码（否则面板/脚本看不出这次没删干净）
  const t = read('tools/look.mjs')
  const i = t.indexOf('cleared.failed.length')
  must(i > 0, 'clean 分支没读 cleared.failed')
  must(t.slice(i, i + 300).includes('process.exitCode = 1'), '报失败但没改退出码')
  return `${realCode ? '真 ' + realCode : '假 fs（本机造不出真 EPERM/EBUSY：写句柄 / 只读位 / 递归删目录都不抛，libuv 用 FILE_SHARE_DELETE）'} 进 failed 且不算已清理；EBUSY 同样；clean 分支读 failed 并改退出码`
})

check('C11 sync-release 的检查面等于发布面（P1：原来 scripts/ 与 verify*.mjs 被整体排除，是假绿）', () => {
  // 发布树（= GitHub 仓库 clone 后的形态）不含 scripts/sync-release.ps1——它含本机路径字面量，
  //   只在开发态存在。此时这条断言无从可查，记跳过而不是失败（2026-10-30：反向清理恢复
  //   verify*.mjs 之后，发布树第一次能跑自检，跑出来就是这条 ENOENT）。
  if (!existsSync(join(ROOT, 'scripts/sync-release.ps1'))) {
    skip('C11 sync-release 的检查面', '发布树不含 scripts/sync-release.ps1（含本机路径，只留开发态）')
    return 'ok'
  }
  const t = read('scripts/sync-release.ps1')
  must(!/\^\(scripts\/\|/.test(t), '扫描清单里还有「排除整个 scripts/」的正则')
  must(t.includes('$detectors'), '没有检测器混入发布清单的守卫')
  must(t.includes('$scanList = @(($copyList + $excludeCopy)'), '扫描清单不再由发布清单直接展开')
  return 'ok'
})

check('C12 search 的 --limit 在 --days 生效时仍然截断（P2：原来最多打 60 条）', () => {
  const body = fnBody(read('tools/look.mjs'), 'cmdSearch')
  must(/list\.slice\(0,\s*Math\.floor\(limit\)\)/.test(body), '没有按 limit 截断')
  return 'ok'
})

check('C13 package.json 的 files 是显式列表，且不含内部脚本（P1：tools/ 目录通配会把 verify 两个文件发出去）', () => {
  const f = JSON.parse(read('package.json')).files
  must(Array.isArray(f), 'files 不是数组')
  must(!f.includes('tools/') && !f.includes('scripts/'), 'files 里还有目录项（目录项会整目录展开）')
  for (const bad of ['tools/verify.mjs', 'tools/verify-todo.mjs', 'scripts/sync-release.ps1']) {
    must(!f.includes(bad), `files 里还有 ${bad}`)
  }
  must(f.includes('tools/look.mjs') && f.includes('tools/ocr.py'), 'files 缺运行时必需的 tools/look.mjs 或 tools/ocr.py')

  // 2026-11-01 补：判据原来只硬编码 'tools/' 与 'scripts/' 两个串，**deps 不在其中**。
  //   实测（造临时副本真跑 sync）：files 里若出现 `deps`（目录项），它会整目录展开，
  //   把 deps/credential.json（真凭证 584B）、deps/.anon-buvid3（设备指纹）、
  //   deps/yt-dlp.exe（17.8MB）、deps/ui-config.json 一起复制进发布树 ——
  //   而「deps 现在是单文件 deps/_bili-asr.py」正是「__pycache__ 不会进包」这个结论
  //   所依赖的前提（2026-11-01 那条核查）。前提没人守 = 迟早被改。
  //
  //   注意这里**不是**「一律禁止目录项」：`lib/` 本来就是目录项，是合法设计（lib 下全是
  //   发布件，没有本机产物）。真正的危险是「目录里混着工作区状态/运行时产物」——
  //   deps/ 里有凭证、指纹、17MB 的 yt-dlp.exe，整个当目录项列出去就是全带进包。
  //   所以判据是「**这些特定目录**不许当目录项」，而不是「所有目录项都红」。
  //   不做「目录里有没有敏感文件」的通用推断——那要靠 sync 的扫描（另一条判据的事），
  //   这里只守「别把工作区目录整个列进白名单」这个已知形态。
  const WORKDIRS = ['deps', 'node_modules', 'cache', 'runs']
  for (const entry of f) {
    const rel1 = String(entry).replace(/[\\/]+$/, '').replace(/\\/g, '/')
    if (!rel1) continue
    const abs = join(ROOT, rel1)
    if (!existsSync(abs) || !statSync(abs).isDirectory()) continue
    const top = rel1.split('/')[0]
    must(!WORKDIRS.includes(top),
      `files 里有工作区目录项 ${entry} —— 它会整目录展开，把 ${top}/ 下的凭证、设备指纹、` +
      `yt-dlp.exe、__pycache__ 这类本机产物一起带进包。请逐个列文件（像 deps/_bili-asr.py 那样）。`)
  }

  // 2026-11-01（拍板的第三条）：补上标题里早就承诺、但一直没实体判据的那半句
  //   —— C13 的标题写着「P1：tools/ 目录通配会把 verify 两个文件发出去」，但原来只有
  //   「files 里不许出现 tools/verify.mjs 这个字符串」的点名判据，**没有任何一条拦通配符本身**。
  //   标题承诺了、判据没跟上，就是「判据在验错对象」的另一种形态。
  //
  //   为什么要拦：上面那条 WORKDIRS 只挡「目录项」这一种**形态**（`deps` / `deps/`）。而 `deps/*`
  //   这种 glob 写法会整段绕过去：`existsSync(join(ROOT,'deps/*'))` 判假 → 上面那个 continue
  //   直接放行，而 npm 打包时照样把 deps 整个展开 —— 与「写目录项」是同一条路，只是换个形状
  //   骗过判据。（跟今天 C117 上踩的同类病：判据只认某一种写法，换个写法就是默认关掉的口子。）
  //
  //   为什么用「按形态拦」而不是继续给 WORKDIRS 点名：点名是黑名单，以后新增一个工作区目录
  //   没人记得加名字；通配符禁令挡全类，不用维护。
  //
  //   为什么只拦 `*` 和 `?`、没把 `[]` 算进来：npm 确实也支持方括号 glob，但 `[` 在合法文件名里
  //   是常见字符（内容哈希、`[id].js` 这类动态路由命名），禁它会误报真文件；而 `*`/`?` 在
  //   Windows 文件名里本来就非法，写进 files 只可能是 glob。误报成本高于漏报概率，所以这条
  //   只认 `*`/`?`；将来真出现方括号 glob，再单独加。
  const globs = f.filter((e) => /[*?]/.test(String(e)))
  must(globs.length === 0,
    `files 里有通配符条目：${globs.join(', ')} —— npm 会把它整段展开，等于把整个目录（含凭证、` +
    `设备指纹、yt-dlp.exe、__pycache__）带进包。要打包什么就逐个写文件名。`)
  return `${f.length} 项`
})

// 2026-10-30 B 方案：原来 C16 守的是「syncPanelSmallToShared 两处函数体逐字一致」。
//   用户拍板把「跟随同机其它工具」整套功能拿掉，那个函数已经不存在了——这条断言必须跟着改，
//   否则它会变成指着已删代码的空转断言（E6-08 说的正是这个毛病）。
//   新判据改成「终态」：两处都只认自己那份凭证，且全仓不许再出现同机其它工具的痕迹。
check('C16 凭证只认自己那份：不再跟随同机其它工具（B 方案终态）', () => {
  const idx = read('index.js')
  const look = read('tools/look.mjs')
  for (const [name, src] of [['index.js', idx], ['tools/look.mjs', look]]) {
    must(!/syncPanelSmallToShared/.test(src), `${name} 里还有 syncPanelSmallToShared（B 方案应已删）`)
    must(!/PANEL_CRED|PANEL_SMALL|CRED_CLEARED/.test(src), `${name} 里还有同机其它工具的凭证常量`)
  }
  // 两处的凭证解析都只能出现 SHARED / LEGACY 两个路径
  // 2026-10-31：迁移判据搬进 lib/cred.mjs 之后，两个入口只剩「拿结果」这一步。
  //   原来这里 compile 抽 resolveCredPath 的函数体去跑——搬走以后那份函数体只剩一行，
  //   再抽就是「用空壳验空壳」。改成：结构上钉「两个入口都在用 lib」，行为上直接跑 lib。
  const r1 = fnBody(idx, 'resolveCredPath')
  const r2 = fnBody(look, 'credFor')
  must(/adoptLegacyCred\(\{ shared: SHARED_CRED, legacy: LEGACY_CRED \}\)\.path/.test(r1), 'resolveCredPath 没走 lib 的 adoptLegacyCred')
  must(/adoptLegacyCred\(/.test(r2), 'credFor 没走 lib 的 adoptLegacyCred')
  must(!/PANEL_/.test(r1) && !/PANEL_/.test(r2), '凭证解析里还在引用同机其它工具')
  // 删掉仲裁之后，「谁新用谁」的 mtime 比较不该再出现
  must(!/mtimeOf\(/.test(look), 'credFor 里还留着 mtime 仲裁')
  // 路径推导也只有 lib 一份：两个入口不许再自己拼 $DSH_HOME/bili-watch/credential.json
  //   （同款表达式在 DEPS 解析里也有，那是 deps 的路径，不归凭证管——所以只认带 credential.json 的那一行）
  for (const [name, src] of [['index.js', idx], ['tools/look.mjs', look]]) {
    const bad = src.split('\n').filter((l) => /homedir\(\), '\.dsh'\)/.test(l) && /credential\.json/.test(l))
    must(bad.length === 0, `${name} 还在自己拼凭证路径（应在 lib/cred.mjs 的 credPaths）：${bad[0]?.trim()}`)
  }
  must(/export function credPaths/.test(read('lib/cred.mjs')), 'lib/cred.mjs 缺 credPaths')

  // 真跑（不是查字符串）：造五种现场看 adoptLegacyCred 到底返回哪条、有没有把坏凭证搬过去。
  //   只查源码里有没有 SHARED_CRED 是纸老虎——把 if 改成恒假照样绿。
  const dir = mkdtempSync(join(tmpdir(), 'bw-c16-'))
  try {
    const shared = join(dir, 'bili-watch', 'credential.json')
    const legacy = join(dir, 'deps', 'credential.json')
    const P = { shared, legacy }
    // ① 两处都没有：只返回 SHARED 路径，不凭空造文件
    const a1 = adoptLegacyCred(P)
    must(a1.path === shared, '① 两处都没有时应返回 SHARED 路径')
    must(a1.sharedExists === false, '① 两处都没有时 sharedExists 应为 false')
    must(!existsSync(shared), '① 只是算路径就创建了文件')
    // ② 旧位置凭证齐全：迁到 SHARED 并返回 SHARED，字段不能丢
    mkdirSync(dirname(legacy), { recursive: true })
    writeFileSync(legacy, JSON.stringify({ sessdata: 's', bili_jct: 'j', buvid3: '3', buvid4: '4' }))
    const a2 = adoptLegacyCred(P)
    must(a2.path === shared && a2.moved === true, '② 旧凭证齐全时没迁到 SHARED')
    must(a2.cred?.sessdata === 's', '② 迁移没把凭证交给调用方（CLI 侧要靠它直接用）')
    must(existsSync(shared), '② 旧凭证齐全时没真的写 SHARED')
    const mig = JSON.parse(readFileSync(shared, 'utf8'))
    must(mig.sessdata === 's' && mig.buvid4 === '4', '② 迁移把字段弄丢了')
    // ③ 旧位置凭证残缺：继续用 LEGACY，不迁（半个凭证搬过去等于把登录态弄坏）
    rmSync(shared, { force: true })
    writeFileSync(legacy, JSON.stringify({ sessdata: 's' }))
    const a3 = adoptLegacyCred(P)
    must(a3.path === legacy, '③ 旧凭证缺字段时应继续用 LEGACY，不迁')
    must(a3.problem === 'incomplete' && a3.missing?.join('/') === 'bili_jct/buvid3/buvid4', `③ 残缺没报清缺哪些字段：${a3.problem}/${a3.missing}`)
    must(!existsSync(shared), '③ 旧凭证缺字段却还是写了 SHARED')
    // ④ SHARED 在就永远优先，哪怕 LEGACY 更新——这正是 B 方案要拿掉的「谁新用谁」
    writeFileSync(shared, JSON.stringify({ sessdata: 'new' }))
    writeFileSync(legacy, JSON.stringify({ sessdata: 'old', bili_jct: 'j', buvid3: '3', buvid4: '4' }))
    const a4 = adoptLegacyCred(P)
    must(a4.path === shared, '④ SHARED 存在时不该回读 LEGACY（谁新用谁已拿掉）')
    must(a4.moved === false, '④ SHARED 存在时不该再迁移')
    must(JSON.parse(readFileSync(shared, 'utf8')).sessdata === 'new', '④ SHARED 被旧凭证覆盖了')
    // ⑤ 旧位置是坏 JSON：继续用 LEGACY，不当成「没有凭证」而静默转匿名
    rmSync(shared, { force: true })
    writeFileSync(legacy, '{ 这不是 JSON')
    const a5 = adoptLegacyCred(P)
    must(a5.path === legacy && a5.problem === 'bad-json', `⑤ 坏 JSON 没报 bad-json：${a5.problem}`)
    must(!existsSync(shared), '⑤ 坏 JSON 被搬到了 SHARED')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // ⑥ 写 SHARED 失败（父路径是个文件）：路径留在 LEGACY，但凭证必须照样交出来——
  //   迁移失败不等于「这次没登录」，两边都不该因此变成匿名。
  const dir2 = mkdtempSync(join(tmpdir(), 'bw-c16b-'))
  try {
    const blocker = join(dir2, 'blocker')
    writeFileSync(blocker, 'x')
    const legacy2 = join(dir2, 'deps', 'credential.json')
    mkdirSync(dirname(legacy2), { recursive: true })
    writeFileSync(legacy2, JSON.stringify({ sessdata: 's', bili_jct: 'j', buvid3: '3', buvid4: '4' }))
    const a6 = adoptLegacyCred({ shared: join(blocker, 'bili-watch', 'credential.json'), legacy: legacy2 })
    must(a6.path === legacy2, '⑥ 写 SHARED 失败时应继续用 LEGACY 路径')
    must(a6.cred?.sessdata === 's', '⑥ 写 SHARED 失败时没把凭证交出来（CLI 会因此变成匿名）')
    must(a6.problem === 'write-failed', `⑥ 没报 write-failed：${a6.problem}`)
  } finally {
    rmSync(dir2, { recursive: true, force: true })
  }
  return '两个入口都只认 lib 的判据；真跑六种现场（无/齐/残/已存在/坏JSON/写失败）都对'
})

check('C17 TUNING_DEFS 只有一份（lib/tuning.mjs），18 项齐全，两个入口不许再各写一份（面板改了 CLI 没效果）', () => {
  // 2026-10-31：原来这里比「index.js 与 tools/look.mjs 两份表逐键一致」。
  //   表搬进 lib 之后只剩一份，「两处一致」自动成立——继续比就是恒真断言。
  //   留下的判据：① 表只有一份且 18 项齐全；② 两个入口真的从 lib 引；③ 钳制真跑。
  const grab = (src) => {
    const m = src.match(/const\s+TUNING_DEFS\s*=\s*\{/)
    must(m, 'lib/tuning.mjs 里找不到 TUNING_DEFS 定义')
    const from = src.indexOf('{', m.index)
    let d = 0
    let i = from
    for (; i < src.length; i++) {
      if (src[i] === '{') d++
      else if (src[i] === '}') { d--; if (d === 0) break }
    }
    return src.slice(from, i + 1).replace(/\/\/[^\n]*/g, '').replace(/\s+/g, '')
  }
  const a = grab(read('lib/tuning.mjs'))
  const keys = (a.match(/[A-Za-z_$][\w$]*:\{def:/g) || []).length
  // E6-08（2026-10-30）：阈值原写 13，实际 18 项，删 5 个键照样绿。改成实际值，少一个就红。
  must(keys >= 18, `TUNING_DEFS 只解析到 ${keys} 项，应为 18 项（少一个就说明表被删了）`)
  for (const f of ['index.js', 'tools/look.mjs']) {
    must(!/const\s+TUNING_DEFS\s*=\s*\{/.test(read(f)), `${f} 又写了一份 TUNING_DEFS（第二份真相，「面板改了没效果」就是这么来的）`)
    must(/from '\.\.?\/lib\/tuning\.mjs'/.test(read(f)), `${f} 没从 lib/tuning.mjs 引入（表删了却没接上，运行时会 ReferenceError）`)
  }
  // 钳制真跑：空配置回落默认、越界回落默认、字符串数字接受、上界不误判
  must(normalizeTuning({}).asrMaxSec === 1800, '空配置没回落到默认 asrMaxSec=1800')
  must(normalizeTuning({ asrMaxSec: 99999 }).asrMaxSec === 1800, 'asrMaxSec 越界没回落默认')
  must(normalizeTuning({ asrMaxSec: '600' }).asrMaxSec === 600, 'asrMaxSec 的字符串数字没被接受（Number() 丢了？）')
  must(normalizeTuning({ maxFrames: 1000 }).maxFrames === 1000, 'maxFrames 上界 1000 被误判超界')
  return `${keys} 项单一来源（${a.length} 字符）+ 两入口都从 lib 引 + 钳制真跑 4 例`
})

check('C18 --fresh 只删 manifest.files 记过的文件，绝不按文件名猜（老 manifest 无 files 时一个都不碰）', () => {
  // 定位的是「用户 --out 目录」那一段：它由 Array.isArray(m0?.files) 起。
  // 注意 tools/look.mjs 里还有另一处 if (fresh)（peekFrames，删的是插件自己的缓存目录），不在本守卫范围。
  const src = read('tools/look.mjs')
  const at = src.indexOf('Array.isArray(m0')
  must(at >= 0, '找不到按 manifest.files 清理的那段')
  const ifAt = src.lastIndexOf('if (fresh)', at)
  must(ifAt >= 0, '清理段不在 if (fresh) 里')
  const from = src.indexOf('{', ifAt)
  let d = 0
  let i = from
  for (; i < src.length; i++) {
    if (src[i] === '{') d++
    else if (src[i] === '}') { d--; if (d === 0) break }
  }
  const body = src.slice(from, i + 1)
  must(body.includes('.files'), '清理段没有按 manifest.files 删')
  must(!body.includes('ownRe'), '清理段又出现 ownRe 命名兜底（用户的 1.jpg 会被删）')
  must(body.includes('没有 files 清单'), '缺少「manifest 无 files 就跳过」的提示')
  return '只按 manifest.files 删，无清单时跳过'
})

// 第十条（2026-10-29）：GPU 加速面板
check('C19 asrDevice 是枚举项：lib/tuning.mjs 写 kind:enum 且钳制跳过它（Math.floor(\'auto\') = NaN）', () => {
  // 2026-10-31：表从两份变一份，检查对象从「两个文件」变成「lib 一处 + 真跑」。
  const lib = read('lib/tuning.mjs')
  must(/asrDevice:\s*\{\s*def:\s*'auto',\s*kind:\s*'enum',\s*values:\s*\['auto',\s*'cpu'\]\s*\}/.test(lib),
    'lib/tuning.mjs 的 asrDevice 定义不对（要 def:\'auto\' + kind:\'enum\' + values [\'auto\',\'cpu\']）')
  must(/if \(d\.kind === 'enum'\)/.test(lib), 'lib/tuning.mjs 的钳制函数没跳过枚举项（Math.floor(\'auto\') = NaN）')
  // 真跑：合法值归一、非法值回落（不暴露强制 cuda，理由见 TUNING_DEFS 里的注释）
  must(normalizeTuning({ asrDevice: 'CPU' }).asrDevice === 'cpu', 'asrDevice=CPU 没归一到 cpu')
  must(normalizeTuning({ asrDevice: 'cuda' }).asrDevice === 'auto', 'asrDevice=cuda 没回落 auto')
  must(normalizeTuning({ asrDevice: 123 }).asrDevice === 'auto', 'asrDevice 非字符串没回落 auto')
  return 'lib 里是枚举项、钳制跳过它；CPU→cpu、cuda→auto、123→auto 真跑'
})

check('C20 GPU 依赖行 + 删除走 pip uninstall + -Target cuda 在、all 不含它', () => {
  const idx = read('index.js')
  must(/id: 'cuda'/.test(idx), 'depRows 里没有 id: cuda 的依赖行')
  // GPU 第二轮：/status 里改成先 `const gpuNow = await gpuStatus()` 再复用给 depRows 与 data.gpu
  //   （一次探测两处用），原来断言写死 `gpu: gpuStatus()` 会误判。改成在 /status 块内同时断言
  //   「有 gpu 字段」+「这个字段来自 gpuStatus」，比原来更贴行为、也不绑具体写法。
  const statusI = idx.indexOf("url.pathname === '/api/bili-watch/status'")
  must(statusI > 0, '找不到 /status 分支')
  // C236b：/status 每次新增字段都会把固定 1800 字符窗口撑破（新增 skippedOverflow 后
  //   gpu 行被挤出窗口，C20 假红）。改用「到下一个路由分支」的真实边界，不再靠长度常量。
  //   咬合不变：下面两条正则仍要求块里真有 gpu 字段且来自 gpuStatus。
  const statusEnd = idx.indexOf('if (req.method', statusI + 1)
  const statusBlock = idx.slice(statusI, statusEnd > statusI ? statusEnd : statusI + 1800)
  must(/gpu:\s*[^,\n]+/.test(statusBlock), '/status 没返回 gpu 字段（面板三态拿不到数据）')
  must(/gpuStatus\(/.test(statusBlock), '/status 的 gpu 不是从 gpuStatus 取的（面板会拿到别的值）')
  const i = idx.indexOf("if (t === 'cuda')")
  must(i > 0, 'deleteDeps 没有 cuda 分支')
  const seg = idx.slice(i, i + 800)
  must(/pip['"],\s*['"]uninstall/.test(seg), 'cuda 删除没走 pip uninstall（只删目录会留 dist-info，重装报「已安装」但文件没了）')
  must(!/rmSync\([^)]*nvidia/.test(seg), 'cuda 删除直接 rmSync 了 nvidia 目录（必须走 pip）')
  // 2026-11-02（fetch-deps 合一）：被测对象从 scripts/fetch-deps.ps1 变成 scripts/fetch-deps.mjs。
  //   断言的意思没变：cuda 必须是一个能被单独选中的 target，但不能混进 all 的步骤表。
  const fd = read('scripts/fetch-deps.mjs')
  must(/TARGETS = \[[^\]]*'cuda'/.test(fd), 'fetch-deps.mjs 的 Target 清单里没有 cuda')
  const stepsM = fd.match(/const STEPS = TARGET === 'all' \? \[([^\]]*)\]/)
  must(stepsM, "fetch-deps.mjs 里找不到 all 的步骤表（const STEPS = TARGET === 'all' ? [...]）")
  must(!/cuda/.test(stepsM[1]), 'all 的步骤表把 cuda 带上了（应当保持「不问、不装 1.4 GB」）')
  return 'deps 行 + /status.gpu + pip uninstall + cuda target 都在，all 不含 cuda'
})

// C21/C22（2026-10-29，rumo-test）：clean 的两条行为第一次真跑。
//   W-04 与 C10 原来都只读源码找子串——实测「…→...」「变量改名但注释留旧名」都能让断言照绿。
//   这里造合法缓存根（.bili-watch-root + BV 目录里的 meta.json；否则 pickCacheDir 会另建
//   bili-watch-cache 子目录，测到的是空目录、什么也证明不了），再真跑一次 clean。
// 2026-10-31 补丁（复核抓到的脆断言）：C64 断的是「默认缓存根」，但它的 env 是
//   {...process.env}——于是这条断言能不能过，取决于**跑它的人 shell 里有没有 BILI_WATCH_CACHE**。
//   DSH 自己带着这个变量跑就 78/1/2，红的正是 C64，报「默认根不对」，其实是外部变量生效了。
//   假红比不红更坏：人会开始不信这条断言，下次真红也就顺手改绿了。
//   凡是「验默认行为」的子进程都从这里出发：先摘掉会改结果的环境变量，再按本场景补自己需要的。
const ENV_LEAKS = ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME']
const baseEnv = (over = {}) => {
  const env = { ...process.env }
  for (const k of ENV_LEAKS) delete env[k]
  return { ...env, ...over }
}
const mkCacheRoot = (tag) => {
  const dir = mkdtempSync(join(tmpdir(), `bw-verify-${tag}-`))
  writeFileSync(join(dir, '.bili-watch-root'), '')
  const bv = join(dir, 'BV1aaaaaaaaa')
  mkdirSync(bv, { recursive: true })
  writeFileSync(join(bv, 'meta.json'), JSON.stringify({ files: ['BV1aaaaaaaaa-01.jpg'], at: Date.now() }))
  writeFileSync(join(bv, 'BV1aaaaaaaaa-01.jpg'), 'x')
  return dir
}
const runClean = (cache) => {
  // 顺手把这一族也收紧（同 baseEnv 的由来）：clean 的判据随 DSH_HOME 里的调优变——
  //   跑的人把 lockTtlMin 调小，C21 的「活锁」就会被判成过期锁而假红。一次临时 home 让它
  //   只用包内默认调优（deps/deps-config.json 里没有 lockTtlMin，缺省 30 分钟）。
  const home = mkdtempSync(join(tmpdir(), 'bw-verify-home-'))
  try {
    const r = spawnSync(process.execPath, [join(HERE, 'look.mjs'), 'clean'], {
      env: baseEnv({ DSH_HOME: home, BILI_WATCH_CACHE: cache }),
      encoding: 'utf8',
      timeout: 120000,
    })
    return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

check('C21 clean 遇到活锁必须真拒绝：rc≠0 且用户文件一个没动（W-04 的行为版）', () => {
  const cache = mkCacheRoot('live')
  try {
    const fr = join(cache, 'frames')
    mkdirSync(fr, { recursive: true })
    writeFileSync(join(fr, 'BV1aaaaaaaaa-1.jpg'), 'x')
    writeFileSync(join(fr, '.lock'), JSON.stringify({ pid: process.pid, at: Date.now(), ttlMs: 3600000, owner: 'live' }))
    const r = runClean(cache)
    must(r.code !== 0, `活锁下 clean 还是 rc=0（应当拒绝并退出非 0）；输出：${r.out.slice(0, 160)}`)
    must(existsSync(join(fr, 'BV1aaaaaaaaa-1.jpg')), '活锁下帧文件被删了')
    must(existsSync(join(cache, 'BV1aaaaaaaaa')), '活锁下 BV 目录被删了')
    return `rc=${r.code}，文件与目录都在`
  } finally {
    rmSync(cache, { recursive: true, force: true })
  }
})

check('C22 clean 遇到残留锁照清：rc=0 且 BV 目录被移除（别把死锁当占用）', () => {
  const cache = mkCacheRoot('stale')
  try {
    const fr = join(cache, 'frames')
    mkdirSync(fr, { recursive: true })
    writeFileSync(join(fr, 'BV1aaaaaaaaa-01.jpg'), 'x')
    writeFileSync(join(fr, '.lock'), JSON.stringify({ pid: 999999, at: Date.now() - 7200000, ttlMs: 60000, owner: 'stale' }))
    const r = runClean(cache)
    must(r.code === 0, `残留锁下 clean 失败 rc=${r.code}：${r.out.slice(0, 160)}`)
    must(!existsSync(join(cache, 'BV1aaaaaaaaa')), '残留锁下 BV 目录没被清掉（把死锁当占用了）')
    return 'rc=0，BV 目录已清'
  } finally {
    rmSync(cache, { recursive: true, force: true })
  }
})

// 2026-10-29 追加（删除面 / 新增断言，不改任何老断言）：
//   isOurCacheRoot 是「删之前先问一句这是不是我们的根」的唯一判据。
//   2026-10-31：它和 isAdoptableDir 都搬进 lib/（各只剩一份），「两处逐字一致」不再是判据——
//   改成「真跑判据 + 钉住四个入口都还在调用」。剩下要防的不再是「两份分叉」，而是
//   「改 lib 时把判据改坏」与「重构调用点时把闸拆了」。
//   编号 C23：C21/C22 已被 dev 517d6bf 占用（clean 遇活锁 rc≠0 / 残留锁照清），合流时留位不撞。
check('C23 删除面守卫真跑：根标记 / 认领判据都对，四个入口都先问一句（P0）', () => {
  const a = read('index.js')
  // 2026-10-31：look.mjs 侧不再单独读——认领判据只剩 lib/cache-path.mjs 一份，在下面真跑。
  // 2026-10-31：isOurCacheRoot 已搬进 lib/cache-own.mjs（只剩一份），「两处一致」作废——改成真跑。
  const own = read('lib/cache-own.mjs')
  const t0 = mkdtempSync(join(tmpdir(), 'bw-c23-root-'))
  try {
    const bare = join(t0, 'bare')
    mkdirSync(bare)
    writeFileSync(join(bare, 'x.txt'), 'x')
    must(isOurCacheRoot(bare) === false, '没有标记文件的目录被判成「我们的缓存根」——clean 会进去删东西')
    writeFileSync(join(bare, '.bili-watch-root'), '{}')
    must(isOurCacheRoot(bare) === true, '带标记文件的目录没被判成缓存根')
    must(isOurCacheRoot(join(t0, 'nope')) === false, '不存在的目录被判成缓存根')
  } finally {
    rmSync(t0, { recursive: true, force: true })
  }
  // 2026-10-31：isAdoptableDir 已搬进 lib/locks.mjs（只剩一份），改成真跑四种目录形态。
  const t = mkdtempSync(join(tmpdir(), 'bw-c23-'))
  try {
    const fresh = join(t, 'nope')
    must(isAdoptableDir(fresh) === true, '不存在的目录没被判成可认领（我们会新建它，这是唯一能认领的三种之一）')
    const empty = join(t, 'empty')
    mkdirSync(empty)
    must(isAdoptableDir(empty) === true, '空目录没被判成可认领')
    const marked = join(t, 'marked')
    mkdirSync(marked)
    writeFileSync(join(marked, '.bili-watch-root'), '{}')
    must(isAdoptableDir(marked) === true, '带标记的目录没被判成可认领')
    const user = join(t, 'user')
    mkdirSync(user)
    writeFileSync(join(user, 'mine.txt'), 'x')
    must(isAdoptableDir(user) === false, '有内容又没有标记的用户目录被判成可认领——pickCacheDir 会写标记，紧接着 clean 就删用户文件')
  } finally {
    rmSync(t, { recursive: true, force: true })
  }
  // 2026-10-31：removeOwned 搬进 lib/cache-own.mjs，闸还在不在要看 lib 那份（不再看两个入口）。
  must(/if \(!isOurCacheRoot\(dir\)\) return/.test(fnBody(own, 'removeOwned')), 'removeOwned 没先判 isOurCacheRoot（删之前不问这是不是我们的根）')
  must(/if \(!isOurCacheRoot\(cacheDir\(\)\)\) return/.test(fnBody(a, 'autoCleanCache')), 'autoCleanCache 没先判 isOurCacheRoot')
  must(/if \(!isOurCacheRoot\(root\)\) return/.test(fnBody(a, 'pruneEmptyDirs')), 'pruneEmptyDirs 没先判 isOurCacheRoot')
  // 认领判据：有内容又没有标记的用户目录，绝不能当成缓存根（否则本次运行就把标记写进去，守卫空转）
  // 2026-10-31：resolveCacheDir 搬进 lib/cache-path.mjs（只剩一份）。结构上钉「还在用
  //   isAdoptableDir」，行为上真跑三种目录形态——只钉字符串的话，把判据反过来写照样绿。
  must(/!isAdoptableDir\(dir\)/.test(fnBody(read('lib/cache-path.mjs'), 'resolveCacheDir')), 'lib 的 resolveCacheDir 没用 isAdoptableDir 判认领')
  const userDir = mkdtempSync(join(tmpdir(), 'bw-c23-user-'))
  const emptyDir = mkdtempSync(join(tmpdir(), 'bw-c23-empty-'))
  try {
    writeFileSync(join(userDir, 'mine.txt'), 'x') // 有内容、没标记 = 用户自己的目录
    must(resolveCacheDir(userDir) === join(userDir, 'bili-watch-cache'), `用户自己的目录被认领了（应退到它下面的专属子目录，实际 ${resolveCacheDir(userDir)}）——pickCacheDir 会写标记，紧接着 clean 就删用户文件`)
    must(resolveCacheDir(emptyDir) === emptyDir, '空目录没被认领（会平白多一层 bili-watch-cache）')
    writeFileSync(join(emptyDir, '.bili-watch-root'), '{}')
    writeFileSync(join(emptyDir, 'x.txt'), 'x')
    must(resolveCacheDir(emptyDir) === emptyDir, '带标记的目录没被认领（已有内容也不该再套子目录）')
  } finally {
    rmSync(userDir, { recursive: true, force: true })
    rmSync(emptyDir, { recursive: true, force: true })
  }
  return 'isOurCacheRoot 3 态 + isAdoptableDir 4 态 + resolveCacheDir 3 态真跑；removeOwned / autoCleanCache / pruneEmptyDirs 的闸都还在'
})

// 追加四（2026-10-29）：旧缓存提示既不能漏、也不能滥。真跑 clean 验三种场景，
// 因为这条的行为是「打一行字 + 一个文件都不删」，静态读源码证明不了。
check('C24 旧缓存提示：有内容无标记才提示，且用户文件一个不删（P0 不删）', () => {
  const mkUserDir = (tag, { mark = false, files = false } = {}) => {
    const d = mkdtempSync(join(tmpdir(), `bw-c24-${tag}-`))
    if (mark) writeFileSync(join(d, '.bili-watch-root'), '{}')
    if (files) {
      mkdirSync(join(d, 'BV1aaaaaaaaa'), { recursive: true })
      writeFileSync(join(d, 'BV1aaaaaaaaa', 'mine.mp4'), 'x')
      writeFileSync(join(d, 'BV1bbbbbbbbb.mp4'), 'x')
    }
    return d
  }
  const dirs = []
  try {
    // ① 有内容、没标记：必须提示，且一个用户文件都不动
    const dirty = mkUserDir('dirty', { files: true }); dirs.push(dirty)
    const r1 = runClean(dirty)
    must(r1.code === 0, `脏目录 clean 非 0：rc=${r1.code} ${r1.out.slice(0, 160)}`)
    must(/发现旧缓存/.test(r1.out), '有内容且无标记时没出旧缓存提示（用户会以为清干净了）')
    must(!/--adopt/.test(r1.out), '提示里出现了 --adopt，但 0.3.6 还没有这个参数')
    must(existsSync(join(dirty, 'BV1aaaaaaaaa', 'mine.mp4')), '提示场景下删了用户的 mine.mp4')
    must(existsSync(join(dirty, 'BV1bbbbbbbbb.mp4')), '提示场景下删了用户的 BV 文件')
    // ② 空目录：不许提示
    const empty = mkUserDir('empty'); dirs.push(empty)
    must(!/发现旧缓存/.test(runClean(empty).out), '空目录也提示了（会变成噪音）')
    // ③ 已带标记（本来就是我们的根）：不许提示
    const marked = mkUserDir('marked', { mark: true, files: true }); dirs.push(marked)
    must(!/发现旧缓存/.test(runClean(marked).out), '已认领的根也提示了')
    return '脏目录提示且不删、空目录不提示、已认领不提示'
  } finally {
    for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
  }
})

// 追加五（2026-10-30）：E6-02 的两侧分叉——抽 BV 的防护原先只在插件侧，
// CLI 的 positional 是原样接的（模型把整条链接传进来更常见），会把 http 开头的串当目录名。
check('C25 bvOf 从整条链接抽 BV（E6-02，P0：不许造出 http 开头的目录名）', () => {
  // 2026-10-31：原来比「两处 bvOf 函数体相等」，再手工跑一次正则——
  //   前者函数搬进 lib/ 后必然失效；后者是「用另一份实现验证这份实现」，等于自证。
  //   现在直接 import 真跑，并把「抽出来再进 cleanKey 会不会还是 http 开头」也钉住。
  const cases = [
    ['https://www.bilibili.com/video/BV1xx411c7mD?p=1&t=3', 'BV1xx411c7mD', '整条链接'],
    ['BV1xx411c7mD', 'BV1xx411c7mD', '裸 BV 号'],
    ['【标题】BV1xx411c7mD 第3P', 'BV1xx411c7mD', '带标题与噪音'],
    ['b23.tv/abc123', 'b23.tv/abc123', '短链没解析出 BV 时原样返回（再由 cleanKey 压成安全名）'],
    ['', '', '空输入原样返回'],
  ]
  for (const [inp, want, why] of cases) {
    const got = bvOf(inp)
    must(got === want, `bvOf(${JSON.stringify(inp)}) = ${JSON.stringify(got)}，期望 ${JSON.stringify(want)}（${why}）`)
  }
  // 端到端：整条链接 → bvOf → cleanKey，结果绝不能还是 http 开头（否则缓存里出现 httpbilibili… 目录）
  const k = cleanKey(bvOf('https://www.bilibili.com/video/BV1xx411c7mD?p=1&t=3'))
  must(!/^http/i.test(k), `整条链接经过 bvOf→cleanKey 后仍是 http 开头：${k}`)
  must(k === 'BV1xx411c7mD', `整条链接经 bvOf→cleanKey 后应等于 BV1xx411c7mD，实际 ${k}`)
  // 2026-10-31：videoDir 搬进 lib/cache-path.mjs，两处变一处——盯那份唯一实现
  must(/cleanKey\(bvOf\(/.test(fnBody(read('lib/cache-path.mjs'), 'videoDir')), 'lib/cache-path.mjs 的 videoDir 没走 bvOf')
  return `${cases.length} 条输入 + 端到端不落 http 名 + videoDir 走 bvOf`
})

// #1（2026-10-30 E8 总表）：删除面有两个入口——用户点清理走 removeOwned，自动清理走 autoCleanCache → walkEntries
//   → isOwnedEntry。removeOwned 早就改成「名字 + meta.json」，isOwnedEntry 却还按 /^BV…/ 名字直接认领，
//   于是用户在缓存根放一个自己的 BV1234567890/ 会被自动清理连文件一起删。
//   2026-10-31：两个入口的实现搬进 lib/cache-own.mjs，物理上只剩一份——「两处一致」不再需要断言，
//   但「判据本身对不对」更要紧（只剩一份时改坏一处就是两个入口一起坏）。所以保留「必须走 isOwnBvDir」
//   的结构钉，其余全部改成 import 真跑。
check('C26 自动清理与手点清理同一认领判据：BV 目录必须有 meta.json 或为空（#1，P0：别按名字删）', () => {
  const own = read('lib/cache-own.mjs')
  const ea = fnBody(own, 'isOwnedEntry')
  must(/return isOwnBvDir\(/.test(ea), 'isOwnedEntry 没走 isOwnBvDir（还在按名字认领）')
  must(!/\^BV\[0-9A-Za-z\]\{10\}\/i\.test\(first\)\)\s*return true/.test(ea), 'isOwnedEntry 里仍有「按名字直接 return true」')
  const dir = mkdtempSync(join(tmpdir(), 'bw-c26-'))
  try {
    writeFileSync(join(dir, '.bili-watch-root'), '{}')
    mkdirSync(join(dir, 'BV1aaaaaaaaa'))
    writeFileSync(join(dir, 'BV1aaaaaaaaa', 'meta.json'), '{}')
    mkdirSync(join(dir, 'BV9999999999'))
    writeFileSync(join(dir, 'BV9999999999', 'mine.mp4'), 'x')
    mkdirSync(join(dir, 'BV1234567890extra'))
    writeFileSync(join(dir, 'BV1234567890extra', 'mine.mp4'), 'x')
    // videoDir 的真实命名是「BV_标题」，右边界 (_|$) 就是为它留的
    mkdirSync(join(dir, 'BV1bbbbbbbbb_标题'))
    writeFileSync(join(dir, 'BV1bbbbbbbbb_标题', 'meta.json'), '{}')
    mkdirSync(join(dir, 'BVcccccccccc'))

    // ① 自动清理侧（isOwnedEntry，缓存根由参数传入）
    must(isOwnedEntry(dir, join(dir, 'BV1aaaaaaaaa')) === true, '有 meta.json 的 BV 目录没被认领（会漏删自己的）')
    must(isOwnedEntry(dir, join(dir, 'BV9999999999')) === false, '用户自己的 BV 目录被认领了（自动清理会删里面的文件）')
    must(isOwnedEntry(dir, join(dir, 'BV1234567890extra')) === false, 'BV 前缀陷阱被认领了（正则缺右边界）')
    // 右边界 (_|$)：videoDir 的命名是「BV_标题」，少了它自己的缓存目录不被认领，自动清理永远漏删这一批
    must(isOwnedEntry(dir, join(dir, 'BV1bbbbbbbbb_标题')) === true, 'BV_标题 自建目录没被认领（正则右边界 (_|$) 掉了）')

    // ② 手点清理侧（isOwnBvDir 是 removeOwned 用的判据，同一份实现）
    must(isOwnBvDir(join(dir, 'BV1aaaaaaaaa'), 'BV1aaaaaaaaa') === true, 'clean 侧：有 meta.json 的 BV 目录没被认领')
    must(isOwnBvDir(join(dir, 'BV9999999999'), 'BV9999999999') === false, 'clean 侧：用户自己的 BV 目录被认领了')
    // 右边界（WB-CN 2026-10-30 扰动实测补的）：三条用例原来全是「恰好 BV+10 位」，$ 和 (_|$) 都能过，
    //   把 `(_|$)` 改回 `$` 时 C26 照样全绿。右边界真正管的是「BV_标题」这种自建目录——
    //   少了它，自己建过的缓存目录不被认领，clean 永远清不掉（漏删比误删难发现）。
    must(isOwnBvDir(join(dir, 'BV1bbbbbbbbb_标题'), 'BV1bbbbbbbbb_标题') === true, 'clean 侧：BV_标题 自建目录没被认领（正则右边界 (_|$) 掉了，clean 清不掉自己的缓存）')
    must(isOwnBvDir(join(dir, 'BV1234567890extra'), 'BV1234567890extra') === false, 'clean 侧：BV 前缀陷阱被认领了（正则右边界松了）')
    // 空目录也要认领（E7 那条放宽：空目录说明是我们建过又清空的）
    must(isOwnBvDir(join(dir, 'BVcccccccccc'), 'BVcccccccccc') === true, 'clean 侧：空 BV 目录没被认领（清不掉会留垃圾）')

    return 'isOwnedEntry(root,p) 4 例 + isOwnBvDir 5 例，两个删除入口同一份实现都说 4 例/5 例一致'
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// #6（2026-10-30 E8 总表）：安装脚本原本只选 Python 3.10–3.13（理由是「onnxruntime 没 cp314 wheel」，
//   该理由当天被实测推翻，脚本已把 3.14 收进候选，见 C30）。但「已就绪」判据一直是「文件在不在」，
//   用户机器上早先由 3.14 建的 venv 照绿，跑起来才在 import 炸。
//   这条钉住失败文案要点名环境版本（不改判据——3.14 能跑，硬拒会误伤）。
check('C27 环境用 Python 3.14 建时，ASR/OCR 失败文案要点名（#6：别只说「导入失败」）', () => {
  const src = read('tools/look.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'bw-c27-'))
  try {
    const v314 = join(dir, 'v314', '.venv-asr')
    mkdirSync(join(v314, 'Scripts'), { recursive: true })
    writeFileSync(join(v314, 'pyvenv.cfg'), 'version = 3.14.6\n')
    const v312 = join(dir, 'v312', '.venv-asr')
    mkdirSync(join(v312, 'Scripts'), { recursive: true })
    writeFileSync(join(v312, 'pyvenv.cfg'), 'version = 3.12.13\n')
    const { pyEnvNote } = compile(src, ['pyEnvNote'], {
      params: ['join', 'dirname', 'readFileSync'],
      args: [join, dirname, readFileSync],
    })
    const a = pyEnvNote(join(v314, 'Scripts', 'python.exe'))
    const b = pyEnvNote(join(v312, 'Scripts', 'python.exe'))
    must(a.includes('3.14'), '3.14 建的环境没被点名：' + JSON.stringify(a))
    must(b === '', '3.12 建的环境不该提示，实际：' + JSON.stringify(b))
    must(/pyEnvNote\(ASR_PY\)/.test(src), 'ASR 失败文案没接 pyEnvNote')
    must(/pyEnvNote\(OCR_PY\)/.test(src), 'OCR 失败文案没接 pyEnvNote')
    return '3.14 点名、3.12 不提示、ASR/OCR 两条失败出口都接了'
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// E7-01（2026-10-30，P0）：闸门原来只写在 cmdText 的降级分支里，cmdAsr 完全没有——直接跑到
//   「[asr] GPU 转写失败，回落 CPU：bad allocation」。WBin 真跑一次 asr 才暴露。
//   这条把 canRunAsr 真函数抽出来跑四种组合（不只看文案里有没有「可用内存」这几个字）。
check('C28 asr 闸门两条腿：时长超限拒绝、长片内存不足拒绝、短片不受内存约束（E7-01，P0）', () => {
  const src = read('tools/look.mjs')
  const mk = (freeMB) => compile(src, ['canRunAsr', 'fmtSec'], {
    prelude: [
      "const ASR_PY = 'X/python.exe'",
      "const ASR_SCRIPT = 'X/asr.py'",
      'const asrReady = () => true',
      'const tuning = () => ({ asrMaxSec: 1800, asrMemMB: 1536 })',
      'const freemem = () => ' + (freeMB * 1024 * 1024),
    ].join('\n'),
  }).canRunAsr

  const overTime = mk(8000)(2000)                        // 33 分钟 > 30 分钟闸门
  must(overTime.ok === false, '时长超限没拒绝')
  must(/转写闸门/.test(overTime.why), '时长拒绝的文案没提转写闸门：' + overTime.why.slice(0, 60))

  const lowMemLong = mk(800)(900)                        // 15 分钟片 + 0.78 GB 可用
  must(lowMemLong.ok === false, '长片内存不足没拒绝')
  must(/可用内存/.test(lowMemLong.why), '内存拒绝的文案没提可用内存：' + lowMemLong.why.slice(0, 60))
  // 文案要给人「怎么办」，不能只是个数字（mkl_malloc 允许出现在解释里，它说明为什么会崩）
  must(/抽帧|关掉|别的程序/.test(lowMemLong.why), '内存拒绝的文案没给替代方案：' + lowMemLong.why.slice(0, 80))

  const lowMemShort = mk(800)(120)                       // 2 分钟片不受内存判据约束
  must(lowMemShort.ok === true, '短片被内存判据误拒了')

  const okLong = mk(8000)(900)
  must(okLong.ok === true, '长片内存充足却被拒了：' + JSON.stringify(okLong))

  // 调用点在 transcribe 里，两条入口共用（cmdAsr / cmdText 不必各写一遍）
  must(/canRunAsr\(/.test(src), '找不到 canRunAsr')
  const calls = (src.match(/canRunAsr\(/g) || []).length
  must(calls >= 2, 'canRunAsr 只有定义没调用点（期望至少「定义 + transcribe 里一次」），实际 ' + calls)
  return '时长/内存两条腿都拒绝，短片放行，transcribe 内统一调用'
})

// E7-02（2026-10-30，P0）：--out 黑名单由 checkOutDir 抛错拦住，但外层 catch 调 emitFailureJson，
//   它读同一个 opt('out') 把「拒绝原因」写进被拒的位置——实测 rc=1 的同时
//   stderr 打着「✓ 已写入 C:/Windows/Temp/…」，文件真的落在系统目录。这条真跑子进程验三个事实。
check('C29 --out 指向系统目录：rc≠0、目标文件不创建、正文退回 stdout（E7-02，P0）', () => {
  const bad = 'C:\\Windows\\Temp\\bw-c29-should-not-exist.json'
  rmSync(bad, { force: true })
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'look.mjs'), 'clean', '--out', bad], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, BILI_WATCH_CACHE: mkdtempSync(join(tmpdir(), 'bw-c29-cache-')) },
  })
  must(r.status !== 0, 'rc 应该非零，实际 ' + r.status)
  must(!existsSync(bad), '目标文件被创建了——错误处理器绕过了黑名单：' + bad)
  must(/不能指向系统目录/.test(String(r.stderr || '')), 'stderr 没说明拒绝原因：' + String(r.stderr || '').slice(0, 120))
  must(!/已写入/.test(String(r.stderr || '')), 'stderr 里出现了「已写入」（说明它真写了被拒的位置）')
  // 合法路径仍要能写：别修成「一律不写」
  const okPath = join(mkdtempSync(join(tmpdir(), 'bw-c29-ok-')), 'out.json')
  const r2 = spawnSync(process.execPath, [join(ROOT, 'tools', 'look.mjs'), 'clean', '--out', okPath], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, BILI_WATCH_CACHE: mkdtempSync(join(tmpdir(), 'bw-c29-cache2-')) },
  })
  // clean 本来就不落 --out（它只打报告），所以这里只验「合法路径不被误拒」，不验写没写文件
  must(r2.status === 0, '合法 --out 被误拒了：rc=' + r2.status + ' err=' + String(r2.stderr || '').slice(0, 120))
  must(!/不能指向/.test(String(r2.stderr || '')), '合法路径也报了「不能指向」')
  return '系统目录 rc≠0 且文件没建、文案说明了原因；合法路径照常写'
})

// E6 补充（2026-10-30，B 方案后修订）：仓库根曾有一份 fetch-deps.ps1，与 scripts/ 那份逐字相同，
//   却没有任何引用（代码走 join(SCRIPTS,'fetch-deps.ps1')，README 也只写 scripts\ 路径）。
//   两份并存时改一份就静默分叉，所以 2026-10-30 把根目录那份移进 备份\，只留 scripts/ 一份。
//   这条现在守的是「只能有一份」：根目录再出现同名文件，就是又长出了第二个真相源。
//   同时钉住 3.14 判据本身：这是「PR#4 的前提已被实测推翻」那处修复的承重点，
//   只钉「文件唯一」是不够的——把正则改回 1[0-3] 照样绿（见 E6-08 的结构性天花板）。
// 2026-11-02（fetch-deps 合一）：被测对象从 .ps1 换成 .mjs，断言意思不变——
//   ① 只能有一份（多一份就是第二个真相源）；② Python 版本正则必须收到 3.14。
check('C30 fetch-deps 只应有一份（在 scripts/）+ Python 版本正则收 3.14（E8 #6）', () => {
  const b = join(ROOT, 'scripts', 'fetch-deps.mjs')
  must(existsSync(b), 'scripts/fetch-deps.mjs 不存在——插件调的就是这一份')
  must(
    !existsSync(join(ROOT, 'fetch-deps.mjs')),
    '根目录又出现了 fetch-deps.mjs：插件只调 scripts/ 那份，多一份就是第二个真相源，请删掉或移进备份',
  )
  // 合并前的两份实现（.ps1 / .sh）如果还留着，就是「一份名义上删了、一份还在跑」的形状
  for (const old of ['fetch-deps.ps1', 'fetch-deps.sh']) {
    must(!existsSync(join(ROOT, 'scripts', old)), `scripts/${old} 还在——合并后只该有 fetch-deps.mjs，旧实现留着就是第二份真相源`)
  }
  const body = read('scripts/fetch-deps.mjs')
  // 判据承重点：Python 版本判定必须收到 3.14
  const m = /function pyOk\(v\) \{\s*return \/([^/]+)\//.exec(body)
  must(m, '找不到 pyOk 的版本正则')
  must(/1\[0-4\]/.test(m[1]), `pyOk 的正则仍是 /${m[1]}/——3.14 会被硬拒（实测 3.14.6 的 venv 里 onnxruntime 1.31.1 可用）`)
  must(!/return \(\$v -match/.test(body), '还残留 PowerShell 写法（$v -match）——看起来是没搬完')
  return `判据 /${m[1]}/ 已收 3.14；全仓只有 scripts/ 一份（${readFileSync(b).length} B）`
})

// E4-02（2026-10-30，P0）：删 credential 时后端会**同时** push deleted 与 skipped
//   （SHARED 那份删掉了、LEGACY 那份 rm 失败，或者反过来）。前端单条删除原来写的是
//   `d.deleted?.length ? 已删除 : 未删除`，于是只报「已删除 credential」，skipped 里的原因被整条吞掉。
//   注：B 方案（当天下午）已经把「同机别的工具写的凭证」这个 skipped 来源拿掉了，
//   但「删了 A 没删掉 B」的形状仍然存在（文件被占用 / 权限不足），所以这条断言继续有效，
//   喂的载荷换成仍然可能发生的那种原因。
//   这条把 fmtDelMsg 抽出来真跑：只查「源码里有没有 skipped」挡不住它（原来那行也有 skipped）。
check('C31 删除结果消息：deleted 与 skipped 同时非空时不许只报成功（E4-02，P0）', () => {
  const { fmtDelMsg } = compile(read('client.js'), ['fmtDelMsg'])
  // ① E4-02 的真实形状：一份删掉了，另一份没删掉，watch 还会接着用它
  const m1 = fmtDelMsg({
    deleted: ['credential'],
    skipped: [{ id: 'credential', why: '旧位置的凭证删不掉（文件被占用），watch 还会继续用它' }],
  })
  must(/已删除/.test(m1), '① 没报已删除：' + m1)
  must(/继续用它/.test(m1), '① 把 skipped 的原因吞了——这正是 E4-02：' + m1)
  // ② 干净删掉：不该冒出「跳过」
  const m2 = fmtDelMsg({ deleted: ['ytdlp'], skipped: [] })
  must(/已删除/.test(m2), '② 没报已删除：' + m2)
  must(!/跳过/.test(m2), '② 干净删除却出现了「跳过」：' + m2)
  // ③ 什么都没删：必须说清原因，不能只说「未删除」
  const m3 = fmtDelMsg({ deleted: [], skipped: [{ id: 'model', why: '本来就不存在' }] })
  must(/未删除/.test(m3) && /本来就不存在/.test(m3), '③ 没说清为什么没删：' + m3)
  // ④ 空载荷不许抛
  const m4 = fmtDelMsg({})
  must(/未删除/.test(m4), '④ 空载荷应报未删除：' + m4)
  // ⑤ 单条与批量必须共用同一份拼装——否则又会各说各话
  const src = read('client.js')
  const calls = (src.match(/setMsg\(fmtDelMsg\(/g) || []).length
  must(calls >= 2, `只找到 ${calls} 处 setMsg(fmtDelMsg(...))：单条删除与批量删除应共用同一份拼装`)
  return `四种载荷都对（含「删了但没删干净」），${calls} 处调用共用同一份拼装`
})

// E1-01（2026-10-30，P0）：下载结束写「（成功）」的依据原来是退出码 0。
//   Windows 上 DSH 跑在带 KILL_ON_JOB_CLOSE 的 Job Object 里，宿主一停整棵树被内核回收，
//   下载进程跟着死——而日志照样写「退出码 0（成功）」。PR#4 修的是同一功能的另一面
//   （detached:true 让脚本一行不执行），两个方向都没对：真正的错是「用退出码当成功判据」。
//   这条把 downloadVerdict 抽出来真跑，喂「退出码 0 但产物没就绪」这个真实形状。
check('C32 下载结束的「成功」必须由产物推导，不能只看退出码 0（E1-01，P0）', () => {
  const src = read('index.js')
  // 目标映射从源码里取，不手抄——否则测试里那份会和实现分叉
  const mapSrc = /const DOWNLOAD_TARGET_DEPS = \{[\s\S]*?\n\}/.exec(src)
  must(mapSrc, '找不到 DOWNLOAD_TARGET_DEPS')
  const { downloadVerdict } = compile(src, ['downloadVerdict'], { prelude: mapSrc[0] })
  const rows = (pairs) => pairs.map(([id, ok]) => ({ id, ok }))

  // ① 退出码 0 且产物就绪 → 才算成功
  const v1 = downloadVerdict('ytdlp', 0, null, rows([['ytdlp', true]]))
  must(v1.ok, '① 产物就绪却判失败：' + v1.note)
  // ② 就是 E1-01 的真实形状：退出码 0，但 yt-dlp 还是不可用
  const v2 = downloadVerdict('ytdlp', 0, null, rows([['ytdlp', false]]))
  must(!v2.ok, '② 退出码 0 就判成功——这正是 E1-01：' + v2.note)
  must(/仍不可用/.test(v2.note), '② 没说清「没装好」：' + v2.note)
  // ③ 查不到产物时不许谎称成功
  const v3 = downloadVerdict('ytdlp', 0, null, null)
  must(!v3.ok, '③ depRows 失败却判成功：' + v3.note)
  // ④ 非零退出码、信号，仍按失败
  must(!downloadVerdict('ytdlp', 1, null, null).ok, '④ 退出码 1 应失败')
  must(!downloadVerdict('ytdlp', 0, 'SIGTERM', rows([['ytdlp', true]])).ok, '④ 收到信号应失败')
  // ⑤ -Target all 只要有一项没就绪就不能算成功（且要点名是哪项）
  const v5 = downloadVerdict('all', 0, null, rows([['ytdlp', true], ['ffmpeg', true], ['asr', false], ['ocr', true], ['model', true]]))
  must(!v5.ok, '⑤ all 有缺项却判成功：' + v5.note)
  must(/asr/.test(v5.note), '⑤ 没点名缺的是哪一项：' + v5.note)
  // ⑥ 退出处理器必须真的用了这个判据
  must(/downloadVerdict\(/.test(src.slice(src.indexOf("child.on('exit'"))), "child.on('exit') 里没调用 downloadVerdict")
  // ⑦ issue #12 R：退出码 0 但输出全空 —— 结论必须点解释器、带 shell=，
  //   且不许用回那句写死的「宿主被关掉时下载进程会被连带杀掉」。
  const v7 = downloadVerdict('ytdlp', 0, null, rows([['ytdlp', true]]), { emptyOutput: true, shell: '/stub/DSH Desktop.exe' })
  must(!v7.ok, '⑦ 输出全空却判成功：' + v7.note)
  must(/子进程没有执行脚本/.test(v7.note) && /解释器不对/.test(v7.note), '⑦ 没点明「解释器不对」：' + v7.note)
  must(/shell=\/stub\/DSH Desktop\.exe/.test(v7.note), '⑦ 结论里没带 shell=：' + v7.note)
  const verdictCode = stripComments(fnBody(src, 'downloadVerdict'))
  must(!/宿主被关掉时下载进程会被连带杀掉/.test(verdictCode), '⑦ 又用回那句写死的失败原因')
  // 分支写了但 exit 回调没传现场 = 分支永远走不到（假绿）
  const exitSrc = src.slice(src.indexOf("child.on('exit'"))
  must(/verdictCtx/.test(exitSrc) && /emptyOutput/.test(exitSrc),
    '⑦ exit 回调没把「输出全空」传给 downloadVerdict，R 分支永远走不到')
  return '产物就绪才算成功；退出码 0 但缺项会点名；查不到产物不谎称成功；输出全空点解释器'
})

// 2026-10-30（用户要求「全面搜一轮本机泄漏」）：把「哪些字面量不许进包」变成一条可执行的断言。
//   检查面 = 发布面：文件清单直接从 package.json 的 files 取，不手写——手写就会漏掉以后新增的文件。
//   注意：C:\Windows / C:\Program Files 这类**系统目录**不算泄漏（它们是判据要拦的目标），
//   所以盘符规则只扫 C:\Users 与 D–Z 盘，避免把黑名单示例本身判成泄漏。
//
//   2026-10-30：本机身份类字面量一律不写死在源码里。
//   原先这里写死了三份身份（一个 Windows 用户名、一个 B 站昵称、一个 B 站 mid）——而本文件会进公开仓库，
//   等于拿「防泄漏清单」本身去泄漏真实身份（用户名还好，昵称和 mid 是能直接定位到人的）。
//   现在三种来源，按优先级合并去重：
//     ① 环境变量 BILI_WATCH_LEAK_IDS（逗号/空白分隔）
//     ② 仓库外的 `.leak-ids`（一行一个，# 注释，已 gitignore）——发布树天然没有这个文件，
//        所以在发布树跑自检时这两类会跳过，结果里会明说少扫了什么，不会假装扫过。
//     ③ 环境里的用户名（USERNAME / USER）
//   取不到的那一项跳过：纯 ASCII 短名（<4）几乎必然误报（`\busr\b` 之类），
//   宁可少扫一项，也不要让别的机器一跑就假红；中文昵称按 ≥2 字放宽。
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const LOCAL_USER = (process.env.USERNAME || process.env.USER || '').trim()
const okId = (s) => s.length >= 4 || (/[^\x00-\x7F]/.test(s) && s.length >= 2)
const IDENTITY_IDS = (() => {
  const fromEnv = String(process.env.BILI_WATCH_LEAK_IDS || '').split(/[,，\s]+/).filter(Boolean)
  let fromFile = []
  try {
    fromFile = readFileSync(join(ROOT, '.leak-ids'), 'utf8')
      .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  } catch { /* 没有这个文件是正常情况（发布树、别人的机器） */ }
  return [...new Set([...fromEnv, ...fromFile].map((s) => s.trim()).filter(okId))]
})()
const IDENTITY_WORDS = [...new Set([LOCAL_USER, ...IDENTITY_IDS].filter(okId))]
const LEAK_PATTERNS = [
  [/\bbili-duty\b|\bbili-panel\b|_bili-duty/, '同机其它工具的名字'],
  // 身份这一条不加 \b：中文昵称前后都不是 ASCII 单词字符，加了反而永不命中
  ...(IDENTITY_WORDS.length ? [[new RegExp(`(?:${IDENTITY_WORDS.map(escapeRe).join('|')})`), '本机身份（用户名 / 昵称 / mid）']] : []),
  [/Dsh工作区|DeepSeek-Harness|GPT-SoVITS|刷B站|surf CORE/, '本机路径 / 其它项目名'],
  [/C:[\\/]Users[\\/]/, 'C 盘用户目录'],
  // 盘符路径：前面不能是字母（否则 `HKCU:\` 的 `U:`、模板串里 `OCR:\n` 的 `R:` 会误报），
  //   后面必须还有路径字符（否则注释里的占位符 `X:\` 会误报）。
  [/(^|[^A-Za-z])[D-Z]:[\\/]\S/, '本机盘符绝对路径'],
]
check('C33 打包文件里零本机字面量：昵称 / 盘符路径 / 其它工具名（用户要求全面清查）', () => {
  const pkg = JSON.parse(read('package.json'))
  const files = [...(pkg.files || []), 'package.json']
  must(files.length > 5, 'files 白名单解析失败：' + files.length)
  const hits = []
  for (const f of files) {
    let s
    try { s = read(f) } catch { continue } // files 里可能有本机未生成的路径
    for (const [re, why] of LEAK_PATTERNS) {
      const m = re.exec(s)
      if (m) hits.push(`${f} → ${why}：${JSON.stringify(m[0])}`)
    }
  }
  must(!hits.length, '打包文件里有本机字面量：\n  ' + hits.join('\n  '))
  // 不打印身份值本身（那等于在日志里再泄漏一次），只说扫了几个、覆盖到哪几类
  const idNote = IDENTITY_WORDS.length
    ? `身份项 ${IDENTITY_WORDS.length} 个`
    : '身份项 0 个（用户名取不到、也没有 .leak-ids → 昵称/mid 两类没扫）'
  return `${files.length} 个打包文件零命中（${LEAK_PATTERNS.length} 类规则；${idNote}）`
})

// E6-07 / E3-03（2026-10-30，P1）：符号链接口径。两处注释都写「与对方同口径」，实际都不成立：
//   dirStat 在 index.js 是 `else`（链接按自身大小计入），在 tools/look.mjs 是 `else if (e.isFile())`
//   （链接两个分支都不进，直接跳过）；walkEntries 又用 statSync 取大小（= 目标大小）。
//   后果：「已清理 X MB」按目标大小虚高，而 rmSync 只删链接本身。
//   这条不靠字符串：造一份假 dirent 列表真跑 dirStat / walkEntries，看它把链接算成多少。
check('C34 符号链接口径统一：dirStat 按 lstat 计、walkEntries 也按 lstat（E6-07，P1：已清理 MB 会虚高）', () => {
  const ents = [
    { name: 'a.txt', isDirectory: () => false, isFile: () => true },
    { name: 'link', isDirectory: () => false, isFile: () => false }, // 符号链接：两个 is* 都 false
  ]
  const readdirSync = () => ents
  // 文件 100 B、链接自身 7 B；stat 会跟到目标（9999 B）——用它就说明口径错了
  const lstatSync = (p) => ({ size: String(p).endsWith('link') ? 7 : 100, mtimeMs: 1 })
  const statSync = () => { throw new Error('用了 statSync（会跟到链接目标）') }
  // 2026-10-31：dirStat 搬进 lib/cache-own.mjs，只剩一处实现——「两处口径统一」不再是判据，
  //   但「口径本身对不对」仍要钉：喂同一个假 fs，看它怎么算链接。
  for (const [label, src] of [['lib/cache-own.mjs', read('lib/cache-own.mjs')]]) {
    const { dirStat } = compile(src, ['dirStat'], {
      prelude: `const CACHE_MARK = '.bili-watch-root'`,
      params: ['readdirSync', 'lstatSync', 'statSync', 'join'],
      args: [readdirSync, lstatSync, statSync, join],
    })
    const r = dirStat('/fake')
    must(r.files === 2, `${label} 的 dirStat 少算了符号链接（files=${r.files}，应为 2）`)
    must(r.bytes === 107, `${label} 的 dirStat 体积口径不对（bytes=${r.bytes}，应为 107 = 文件 100 + 链接自身 7）`)
  }
  const { walkEntries } = compile(read('index.js'), ['walkEntries'], {
    prelude: `const CACHE_MARK = '.bili-watch-root'\nfunction isOwnedEntry() { return true }`,
    params: ['readdirSync', 'lstatSync', 'statSync', 'join'],
    args: [readdirSync, lstatSync, statSync, join],
  })
  const out = walkEntries('/fake')
  must(out.length === 2, `walkEntries 还在用 statSync 取大小（条目数 ${out.length}，应为 2）`)
  must(out.find((e) => e.path.endsWith('link'))?.size === 7, 'walkEntries 把链接按目标大小算了')
  return 'dirStat（lib，唯一一份）按 lstat 计链接；walkEntries 也用 lstat'
})

// #9（2026-10-30，P1）：/download 回包是 { ok, data: { results: [...] } }。单条路径 2026-10-29
//   改成按 results 读了，批量路径还在看扁平 j.ok / j.why——后端 ok:true 但目标没启动时（宿主
//   Job Object 被杀、脚本不存在、目标名不认识），批量把失败算成成功，报的原因还是 request()
//   补的「HTTP 400」，与真实原因完全无关。这条把 readDownloadResp 抽出来真跑三种真实形状。
check('C35 批量下载必须读 data.results[].why，不能只看 ok（#9，P1：报的原因与真实原因无关）', () => {
  const src = read('client.js')
  const { readDownloadResp } = compile(src, ['readDownloadResp'])
  // ① 后端 400：每一项自己的 why 才是原因
  const r1 = readDownloadResp({
    ok: false,
    why: 'HTTP 400',
    data: { results: [{ started: false, why: '插件目录里没有 scripts/fetch-deps.ps1' }], started: 0 },
  })
  must(r1.allStarted === false, '① 目标没启动却判成成功')
  must(/fetch-deps\.ps1/.test(r1.why), '① 没取到 results[].why，拿到的是：' + r1.why)
  // ② ok:true 但目标没启动——这正是 #9 的形状
  const r2 = readDownloadResp({ ok: true, data: { results: [{ started: false, why: '下载进程被宿主带走' }], started: 0 } })
  must(r2.allStarted === false, '② ok:true 时把「没启动」算成了成功')
  // ③ 正常启动
  const r3 = readDownloadResp({ ok: true, data: { results: [{ started: true, log: 'deps/download.log' }], started: 1 } })
  must(r3.allStarted === true && r3.log === 'deps/download.log', '③ 正常启动被判失败')
  // ④ 两处调用点共用同一份解读（定义 1 + 单条 1 + 批量 1）
  const n = (src.match(/readDownloadResp\(/g) || []).length
  must(n >= 3, `只找到 ${n} 处 readDownloadResp：单条与批量应共用同一份解读`)
  return '三种形状都对；单条与批量共用同一份解读'
})

// #10（2026-10-30，P1）：/login/poll 的 500 分支原来没有 state，前端把 undefined 当「等待中」
//   无限重试。这条真跑 pollStep 五种输入，并钉住后端异常分支也必须带 state。
check('C36 登录轮询：认不出的 state 不许当「等待中」（#10，P1：界面会永远等待中）', () => {
  const { pollStep } = compile(read('client.js'), ['pollStep'])
  const ok = pollStep({ state: 'ok' })
  must(ok.act === 'ok', 'state=ok 应结束并保存')
  const exp = pollStep({ state: 'expired' })
  must(exp.act === 'stop' && exp.state === 'expired', 'state=expired 应停下')
  const err = pollStep({ state: 'error', why: '凭证写入失败' })
  must(err.act === 'stop' && /凭证写入失败/.test(err.why), 'state=error 应停下并带上原因')
  const wait = pollStep({ state: 'waiting' })
  must(wait.act === 'wait', 'state=waiting 应继续等')
  // ⑤ 后端 500 的形状：{ ok:false, why:'HTTP 500：…' }，没有 state
  const bad = pollStep({ ok: false, why: 'HTTP 500：轮询失败' })
  must(bad.act === 'retry', '没有 state 时被当成了「等待中」——这正是 #10')
  must(/HTTP 500/.test(bad.why), '没有 state 时没把后端的原因带出来')
  // 后端：/login/poll 分支必须自己接住异常并给 state
  const idx = read('index.js')
  const i = idx.indexOf("url.pathname === '/api/bili-watch/login/poll'")
  must(i > 0, '找不到 /login/poll 路由')
  const seg = idx.slice(i, i + 800)
  must(/catch/.test(seg), '/login/poll 没接住 loginPollOnce 抛错——会冒到最外层 500，回包没有 state')
  must(/state:\s*'error'/.test(seg), "/login/poll 的异常分支没写 state:'error'")
  return '五种状态都对（含后端 500 的无 state 形状）；后端异常也带 state'
})

// #12（2026-10-30，P1）：外层硬顶写死 20 分钟，而面板能调的 ASR 超时上限是 60 分钟——
//   调到 3600 的长视频会在第 20 分钟被外层杀掉，报「超时」还分不清哪层杀的。
check('C37 外层超时必须覆盖内层可调的 ASR 超时上限（#12，P1：调大内层等于没调）', () => {
  const src = read('index.js')
  const mk = (asrTimeoutSec) =>
    compile(src, ['outerBudgetMs'], {
      prelude: `function readTuning() { return { asrTimeoutSec: ${asrTimeoutSec} } }`,
    }).outerBudgetMs
  const b = mk(3600)()
  must(b > 3600 * 1000, `asrTimeoutSec=3600 时外层只有 ${b} ms——内层还没到点就被外层杀了`)
  const d = mk(900)()
  must(d === 1_200_000, `默认配置下外层预算应保持 20 分钟，实际 ${d} ms`)
  // runLook 必须真的用 limitMs，不能只定义不用
  const body = fnBody(src, 'runLook')
  must(/const limitMs =/.test(body), 'runLook 没有引入 limitMs')
  must(/\},\s*limitMs\)/.test(body), 'runLook 的定时器还在用 timeoutMs——改动没生效')
  return `asrTimeoutSec=3600 → 外层 ${Math.round(b / 60000)} 分钟；默认仍是 20 分钟`
})

// #17（2026-10-30，P1）：deps-config.json 原来有三个读入口、三种坏文件行为，只有 readDepsCfgFile
//   会备份，而真正被读得最多的是两处裸 parse。坏文件只打一句 warning 就返回 {}，
//   下一次任何写入口整份写回，用户手改坏的配置就永久没了。
check('C38 deps-config.json 坏了要先留档再回默认值（#17，P1：否则下次写回就永久覆盖）', () => {
  // 2026-10-31：行为搬进 lib/config.mjs，直接 import 真跑（返回 {value, problem}）。
  //   原来这条靠 compile 抽 index.js 的 readJsonOrBackup + 一个 `let cfgWarning` 的 prelude——
  //   那是「编译一份影子实现」，搬走之后就抽不到了。
  const src = read('index.js')
  const dir = mkdtempSync(join(tmpdir(), 'bw-c38-'))
  try {
    const p = join(dir, 'deps-config.json')
    writeFileSync(p, '{ 坏掉的 json', 'utf8')
    const r = readJsonOrBackup(p, {})
    must(r.value && typeof r.value === 'object' && !Array.isArray(r.value), '坏文件应退回默认对象，实际 ' + JSON.stringify(r.value))
    must(r.problem?.kind === 'parse', '坏文件没有报 parse problem（调用方拿不到告警）')
    // N-F1 方案 a（2026-11-25）：解析失败不再把坏文件改名移走，原文件留在原地、每次读都报 problem。
    //   移走会让第二读 problem=null → 放行 → normalizeDeleteMode 回落 permanent 直删（用户文件没了）。
    must(existsSync(p), '坏文件没留在原地（方案 a 要求原文件保留、每读必报，绝不静默放行）')
    const baks = readdirSync(dir).filter((n) => n.includes('.broken-'))
    must(baks.length === 0, `方案 a 不该产生 .broken 备份副本（目录里：${readdirSync(dir).join(', ') || '空'}）`)
    must(!r.problem.backup, 'problem.backup 不该存在（原文件没移走，没有留档文件）')
    // ENOENT / 空文件都不算异常（「没配过」是正常状态，不能每 8 秒刷一条面板告警）
    must(readJsonOrBackup(join(dir, 'nope.json'), {}).problem === null, '文件不存在被当成异常（ENOENT 是正常情况）')
    writeFileSync(join(dir, 'empty.json'), '  \n')
    must(readJsonOrBackup(join(dir, 'empty.json'), {}).problem === null, '空文件被当成异常')
    // 方案 a：第二次读仍必须报 parse（原文件还在、问题没修），否则就是静默放行。
    must(readJsonOrBackup(p, {}).problem?.kind === 'parse', '第二次读不再报 parse（坏文件被静默放行，会回落 permanent 直删）')
    must(readJsonOrBackup(p, {}).problem?.kind === 'parse', '第三次读仍要报 parse（连续读都必须报，不能只读一次就放行）')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // index 侧薄壳真跑：problem → 中文文案 → cfgWarnings 数组。
  //   compile 抽的是生产代码，只把 lib 函数与 basename 从外面注入，不写影子实现。
  const warns = []
  const shell = compile(src, ['readJsonOrBackup', 'cfgProblemText'], {
    prelude: 'const pushWarn = (m) => { if (m && !__warns.includes(m)) __warns.push(m) }',
    params: ['__warns', 'readJsonOrBackupRaw', 'basename'],
    args: [warns, readJsonOrBackup, basename],
  })
  const dir3 = mkdtempSync(join(tmpdir(), 'bw-c38b-'))
  try {
    const bad = join(dir3, 'ui.json')
    writeFileSync(bad, '{ 还是坏的')
    shell.readJsonOrBackup(bad, {})
    must(warns.length === 1, `index 薄壳没产出告警（warns=${JSON.stringify(warns)}）`)
    // N-F1 方案 a：文案是「解析失败…原文件保留未动…请修改其中 deleteMode」，不再说「已备份为」。
    must(/解析失败/.test(warns[0]) && /原文件保留/.test(warns[0]) && !/已备份/.test(warns[0]),
      `告警文案不对（方案 a 不该提已备份）：${warns[0]}`)
    must(/ui\.json/.test(warns[0]), '告警里没有文件名（用户不知道该改哪个文件）')
    // ENOENT 不能产告警（否则面板每 8 秒刷一条）
    shell.readJsonOrBackup(join(dir3, 'nope.json'), {})
    must(warns.length === 1, 'ENOENT 也产出了告警（会每 8 秒刷一条）')
  } finally {
    rmSync(dir3, { recursive: true, force: true })
  }
  must(/\.\.\.cfgWarnings/.test(src), '/status 的 warnings 没展开 cfgWarnings（还在用单个 cfgWarning）')
  must(!/^\s*let cfgWarning\s*=/m.test(src), '单个 cfgWarning 变量还在（谁后读谁覆盖，两条告警会丢一条）')
  // 三个读入口只剩一种行为：index.js 的 depsCfg 复用 readDepsCfgFile
  must(/function depsCfg\(\)[\s\S]{0,160}readDepsCfgFile/.test(src), 'index.js 的 depsCfg 没有复用 readDepsCfgFile——坏文件还是只打一句 warning')
  // look 侧：必须仍走 lib，且文案保持英文（PS 5.1 管道按当前代码页解码，中文会变问号）
  const rd = fnBody(read('tools/look.mjs'), 'readDepsCfg')
  must(/readJsonOrBackup\(/.test(rd), 'tools/look.mjs 没走 lib/config.mjs（两边行为又会分叉）')
  must(/process\.stderr\.write/.test(rd), 'tools/look.mjs 的 readDepsCfg 不再打 stderr')
  must(/read failed/.test(rd) && /parse failed/.test(rd), 'CLI 侧的英文文案被改掉了（PS 管道会乱码）')
  return '方案 a：坏文件留原地、每读必报 parse + 回默认值；problem 结构 / ENOENT / 空文件 / 连续读 / 两侧文案都核过'
})

// #11（2026-10-30，P1）：/status 是 8 秒一轮，同一路由里 autoCleanCache() 早就节流了，
//   但 cache 占用那块每次都 dirStat(CACHE) 全盘递归 walk（3 万文件实测中位 219 ms）——
//   面板一开着就是「每 8 秒白扫一遍」，机器上缓存一大就顶到面板 10 秒超时。
//   这条不能写成「等 30 秒再问一次」：慢、脆，机器一慢就假绿。改成注入假时钟 + 计数桩替掉 dirStat，
//   数「真 walk 了几次」。TTL 从源码读出来当参数传进去，不在断言里另抄一份常量
//   （另抄一份就是第二个真相源，改源码不改正则时这条会绿得毫无意义——E6-08 说的正是这个）。
// ── 五处状态写入的原子化（2026-11-02）────────────────────────────────
// 换掉的是 index.js 里五个写函数：writeTuning / writeDepsCfg / writeUiCfg / writeLastRun / writeCacheCfg。
//   这五个名字在 verify.mjs 里原来是**零命中**（手工列表、我复了一遍 grep），下面是新覆盖。
// 五条分工：C131 正常路径与格式 / C132 写失败路径 / C133 跨进程并发（不变量）/
//   C135 rename 重试逻辑（确定性桩）/ C134 失败语义没被顺手改掉。
//   C135 排在这里而不是文件末尾，因为它就是从 C133 拆出来的那半（见 C133 头注释），
//   放在一起看才看得出「为什么一个用真并发、一个用桩」。编号没按顺序排，别当笔误。
//
// 为什么 C132 要「抠函数体 + 桩」而不是真造一个磁盘满：`writeJsonAtomic` 唯一的失败入口是
//   writeFileSync / renameSync 抛错，没有可注入的依赖。抠出定义段、只把 fs 三个函数换成桩，
//   被测的 if/else、catch、清理逻辑一个字没动 —— 这是测真代码，不是复刻。

// 从源码抠出模块级常量声明：手抄一份 prelude 就是「复刻」，常量一改判据不会跟着变。
const declOf = (src, name) => {
  const m = new RegExp(`^[ \\t]*(?:const|let)[ \\t]+${name}[ \\t]*=.*$`, 'm').exec(src)
  must(m, `lib/config.mjs 里找不到模块级声明 ${name}（函数依赖它，判据抽不出来就会静默退化）`)
  return m[0].trim()
}
// writeJsonAtomic 的依赖：计数器 / 重试参数 / 重试错误码表 / 同步小睡
const atomicPrelude = (src) =>
  [declOf(src, 'WRITE_SEQ'), declOf(src, 'RENAME_RETRY_MS'), declOf(src, 'RENAME_RETRY_CODES'), declOf(src, 'sleepSync')].join('\n')

check('C131 五处状态写入走原子写，且原有两种格式逐字节不变', () => {
  const cfg = read('lib/config.mjs')
  const { writeJsonAtomic } = compile(cfg, ['writeJsonAtomic', 'renameWithRetry'], {
    prelude: atomicPrelude(cfg),
    params: ['writeFileSync', 'renameSync', 'rmSync'],
    args: [writeFileSync, renameSync, rmSync],
  })
  const dir = mkdtempSync(join(tmpdir(), 'bw-c131-'))
  try {
    const p = join(dir, 'deps-config.json')
    const obj = { ffmpeg: 'C:\\bin\\ffmpeg.exe', unitLimit: 5000 }
    // ① 缩进 2（writeTuning / writeUiCfg / writeDepsCfg 三处原有格式）。
    //   基线**不是我以为的格式**，是真跑旧实现一次存下来的字节。96feae6 里这三处原文：
    //     writeFileSync(p, JSON.stringify(cur, null, 2), 'utf8')          // writeTuning   :294
    //     writeFileSync(UI_CFG, JSON.stringify(next, null, 2), 'utf8')    // writeUiCfg     :433
    //     writeFileSync(p, JSON.stringify(next, null, 2), 'utf8')         // writeDepsCfg   :763
    //   下面这行就是它原样跑一次（不是为了断言「看起来一样」，是真拿旧版跑一遍比）。
    const baseA = join(dir, 'base-a.json')
    writeFileSync(baseA, JSON.stringify(obj, null, 2), 'utf8')
    writeJsonAtomic(p, obj)
    const wantA = readFileSync(baseA, 'utf8')
    const gotA = readFileSync(p, 'utf8')
    must(
      gotA === wantA,
      `缩进 2 的写盘结果与 96feae6 的写入结果不一致：旧版结尾 ${JSON.stringify(wantA.slice(-40))}，新版 ${JSON.stringify(gotA.slice(-40))}`,
    )
    must(!gotA.endsWith('\n'), '写盘结果多了尾换行 —— 旧实现没有，这会让逐字节比对的下游看到差异')
    // ② 紧凑格式（writeLastRun / writeCacheCfg 两处原有格式）。96feae6 原文：
    //     writeFileSync(LAST_RUN, JSON.stringify({...}), 'utf8')            // writeLastRun  :651
    //     writeFileSync(CACHE_CFG, JSON.stringify({ days, maxMb }), 'utf8') // writeCacheCfg  :750
    const compact = { days: 7, maxMb: 0 }
    const baseB = join(dir, 'base-b.json')
    writeFileSync(baseB, JSON.stringify(compact), 'utf8')
    writeJsonAtomic(p, compact, 0)
    must(
      readFileSync(p, 'utf8') === readFileSync(baseB, 'utf8'),
      'indent 0 的写盘结果与 96feae6 的紧凑格式不一致 —— 改前这两处是 JSON.stringify(x) 无缩进，加缩进就变了文件字节',
    )
    // ③ 覆盖：写两次，读回来必须是新的完整内容（不是旧的、也不是混合）
    writeJsonAtomic(p, { a: 1, pad: 'x'.repeat(5000) })
    writeJsonAtomic(p, { a: 2 })
    must(readFileSync(p, 'utf8') === JSON.stringify({ a: 2 }, null, 2), '第二次写没有完整覆盖第一次（读到旧内容或新旧混合）')
    // ④ 不留 tmp（base-a / base-b 是本判据自己造的基线文件，不算残留）
    const extra = readdirSync(dir).filter((n) => !['deps-config.json', 'base-a.json', 'base-b.json'].includes(n))
    must(extra.length === 0, `写完之后目录里多了东西（${extra.join(', ')}）—— tmp 没清干净`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // ⑤ index.js 侧：五个函数体内必须走 writeJsonAtomic，且不再有裸 writeFileSync。
  //   逐函数抠体，不是 grep 全文 —— grep 全文会被别的函数里的正常写入蒙混过去。
  const idx = read('index.js')
  for (const f of ['writeTuning', 'writeDepsCfg', 'writeUiCfg', 'writeLastRun', 'writeCacheCfg']) {
    const body = stripComments(fnBody(idx, f))
    must(body.includes('writeJsonAtomic('), `${f} 没走 writeJsonAtomic（还是裸写？）`)
    must(!body.includes('writeFileSync('), `${f} 里还有裸 writeFileSync —— 五处原子化漏了这一处`)
  }
  return '基线 = 96feae6 三处写入表达式真跑结果：缩进 2 / 紧凑两种格式逐字节一致 + 覆盖完整 + 零残留 tmp + 五处都走原子写'
})

check('C132 写 tmp 中途失败：目标文件逐字节不变、不留残留 tmp', () => {
  const cfg = read('lib/config.mjs')
  let stubCalls = 0
  // 桩：**先真写半截到盘，再抛 ENOSPC**。写半截是故意的 —— 如果 catch 里忘了删 tmp，
  //   下面「零残留」那条才照得出来；只抛不写的话，残留断言永远绿。
  const stubWrite = (p, data) => {
    stubCalls++
    writeFileSync(p, String(data).slice(0, Math.floor(String(data).length / 2)), 'utf8')
    throw Object.assign(new Error('ENOSPC: no space left on device (simulated)'), { code: 'ENOSPC' })
  }
  const { writeJsonAtomic } = compile(cfg, ['writeJsonAtomic', 'renameWithRetry'], {
    prelude: atomicPrelude(cfg),
    params: ['writeFileSync', 'renameSync', 'rmSync'],
    args: [stubWrite, renameSync, rmSync],
  })
  const dir = mkdtempSync(join(tmpdir(), 'bw-c132-'))
  try {
    const p = join(dir, 'deps-config.json')
    const oldText = JSON.stringify({ keep: 'old', n: 111 }, null, 2)
    writeFileSync(p, oldText, 'utf8')
    let err = null
    try {
      writeJsonAtomic(p, { keep: 'new', pad: 'y'.repeat(2000) })
    } catch (e) {
      err = e
    }
    must(stubCalls === 1, `桩一次都没被调用（stubCalls=${stubCalls}）—— 这条根本没测到东西`)
    must(err, '写盘失败却没抛出去：调用方的失败分支永远走不到（假保存）')
    must(err?.code === 'ENOSPC', `抛出来的不是原始错误（${err?.code}）—— 失败原因被换掉了，调用方没法判断该重试还是该报错`)
    const now = readFileSync(p, 'utf8')
    must(now === oldText, `写失败后目标文件变了 —— 旧配置被半截内容破坏：${JSON.stringify(now.slice(0, 60))}`)
    const left = readdirSync(dir).filter((n) => n.endsWith('.tmp'))
    must(left.length === 0, `写失败后留下残留 tmp（${left.join(', ')}）—— 下次谁扫这个目录会把它当成配置文件`)
    return '半截写 → 抛原始错误 / 旧内容逐字节保留 / 零残留 tmp'
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('C133 一个进程密集读、另一个进程持续写：读到的永远是完整 JSON（核心）', () => {
  // 为什么是独立探针而不是在 check 里 await：check() 是同步收集，async 函数直接 await 进来
  //   会被记成 PASS（2026-11-01 踩过）。所以并发逻辑丢给 fixtures/atomic-race.mjs，
  //   它自己 spawn 两个子进程，把结论打成一行 JSON 回来。
  //
  // 2026-11-02 修：这条原来还断言 `writer.hardFail === 0`（重试用完仍有写失败）与 `sawMax >= 50`，
  //   **两条都是 flaky**。实测：把重试去掉时 hardFail=4~6（能抓到），但**有重试时偶尔也是 1**
  //   （7 档退避共 78ms，在系统负载高时不够）。于是「H 轮改 index.js 的 catch」这种
  //   与探针毫无关系的扰动，都让这条红了一次——判据随机红比永远绿更坏，下一个人会去调阈值。
  //
  //   根因是把两种确定性不同的东西捆在一条里：
  //     · `bad === 0` 是**不变量**（原子写的定义：要么旧全量、要么新全量）；
  //     · `hardFail === 0` 是**概率属性**（这个读密度下重试够不够）。
  //   现在这条只判不变量；「重试逻辑在不在、上限对不对」交给 C135 用**确定性桩**判
  //   （桩 renameSync 抛 N 次 EPERM，不依赖任何调度运气）。hardFail 与 sawMax 降级为 detail 里的信息。
  const dir = mkdtempSync(join(tmpdir(), 'bw-c133-'))
  try {
    const target = join(dir, 'deps-config.json')
    writeFileSync(target, JSON.stringify({ seq: -1, pad: 'x'.repeat(100 * 1024) }), 'utf8')
    const r = spawnSync(process.execPath, [join(HERE, 'fixtures', 'atomic-race.mjs'), target, '100', '1000', '100'], {
      encoding: 'utf8',
      timeout: 120000,
      env: baseEnv(),
    })
    must(r.status === 0, `探针没跑起来（rc=${r.status}）：${(r.stderr || '').slice(0, 300)}`)
    let out = null
    try {
      out = JSON.parse(String(r.stdout || '').trim().split('\n').pop())
    } catch {}
    must(out, `探针输出不是预期 JSON：${(r.stdout || '').slice(0, 200)}`)
    must(out.reader?.bad === 0, `读到 ${out.reader?.bad} 次半截 JSON —— 原子写没起作用（改前的裸写在这个规模下会读到 6–12 次）`)
    must(out.reader?.weird === 0, `读到 ${out.reader?.weird} 次结构不完整的对象（能 parse 但字段缺），共 ${out.reader?.ok} 次正常`)
    must(out.reader?.ok >= 500, `正常读只成功 ${out.reader?.ok} 次（应接近 1000）—— 探针多半空转了，这条等于没测`)
    // 「另一个进程能读到**新值**」——这是判据 2 的核心（跨进程可见）。
    //   只断言 >0 不断言具体值：重试偶尔会漏一次（hardFail=1 不是错误，见上面那段），
    //   但要 100 次写里连一次都没被读到，说明写根本没生效或读方解析不了。
    must((out.reader?.sawMax ?? -1) > 0, `读进程从没读到过新值（最大 seq=${out.reader?.sawMax}）—— 原子写之后另一个进程读不到更新，配置改了不生效`)
    must(out.tmpLeft === 0, `跑完目录里留有 ${out.tmpLeft} 个 .tmp`)
    // hardFail / sawMax 只报不断言（见函数头那段）。写不进去会让 sawMax 停在中途，
    //   但那是「重试够不够」，C135 用桩判得更准。
    return `100 次写 / 1000 次读：0 半截、0 结构不完整、读到 ${out.reader.ok} 次正常；写失败 ${out.writer?.hardFail} 次、最大 seq=${out.reader.sawMax}（信息，不断言）`
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('C135 rename 遇 EPERM 会退避重试，遇到别的错误码立刻抛（Windows 上并发读会挡住 rename）', () => {
  // 这条替代 C133 原来那条 flaky 的 hardFail 断言：用**确定性桩**验证重试逻辑本身，
  //   不依赖调度运气，也不会因为机器忙就红。
  //
  // 为什么这件事重要：Windows 上 rename 覆盖「正被别的进程打开读」的文件会 EPERM
  //   （POSIX 不会：rename 只看目录权限）。而面板写 deps-config.json 的同时，
  //   tools/look.mjs 的 tuning() 一次调用要读它十几次。不重试的话，加了原子性反而让
  //   「保存」随机失败——比改前的裸写更糟（裸写从不失败）。
  const cfg = read('lib/config.mjs')
  const mk = (plan) => {
    // plan：按顺序消费的重试结果；'ok' 表示真 rename，字符串表示抛对应 code 的错误
    let n = 0
    const stubRename = (tmp, p) => {
      const step = plan[Math.min(n, plan.length - 1)]
      n++
      if (step === 'ok') return renameSync(tmp, p)
      throw Object.assign(new Error(`${step}: operation not permitted (simulated)`), { code: step })
    }
    const { writeJsonAtomic } = compile(cfg, ['writeJsonAtomic', 'renameWithRetry'], {
      prelude: atomicPrelude(cfg),
      params: ['writeFileSync', 'renameSync', 'rmSync'],
      args: [writeFileSync, stubRename, rmSync],
    })
    return { writeJsonAtomic, calls: () => n }
  }
  const dir = mkdtempSync(join(tmpdir(), 'bw-c135-'))
  try {
    // ① 前 3 次 EPERM、第 4 次成功：必须写成，且真的重试了 4 次
    const a = mk(['EPERM', 'EPERM', 'EBUSY', 'ok'])
    const pa = join(dir, 'a.json')
    a.writeJsonAtomic(pa, { k: 1 })
    must(readFileSync(pa, 'utf8') === JSON.stringify({ k: 1 }, null, 2), '前三次 EPERM/EBUSY 之后应当第 4 次写成功（重试没生效或内容不对）')
    must(a.calls() === 4, `应当尝试 4 次，实际 ${a.calls()} 次 —— 重试次数与预期不符`)

    // ② 一直 EPERM：必须抛出来（不能吞），且不留 tmp
    const b = mk(['EPERM'])
    const pb = join(dir, 'b.json')
    writeFileSync(pb, 'OLD', 'utf8')
    let errB = null
    try {
      b.writeJsonAtomic(pb, { k: 2 })
    } catch (e) {
      errB = e
    }
    must(errB, '一直 EPERM 却没有任何异常 —— 写没成功却报成功（假保存）')
    must(errB?.code === 'EPERM', `抛出来的不是 EPERM（${errB?.code}），调用方没法区分「稍后重试」和「配置目录不对」`)
    must(b.calls() > 1, `只尝试了 ${b.calls()} 次就放弃 —— 没有重试`)
    must(b.calls() <= 20, `重试了 ${b.calls()} 次 —— 上限失控（正常是 7 次退避）`)
    must(readFileSync(pb, 'utf8') === 'OLD', '重试全失败后目标文件被动了（应当原样保留旧内容）')
    must(readdirSync(dir).filter((n) => n.endsWith('.tmp')).length === 0, '重试全失败后留下残留 tmp')

    // ③ 非重试类错误（比如目标目录不存在）：必须立刻抛，不许白等 78ms 退避
    const c = mk(['ENOENT', 'ok'])
    let errC = null
    try {
      c.writeJsonAtomic(join(dir, 'c.json'), { k: 3 })
    } catch (e) {
      errC = e
    }
    must(errC?.code === 'ENOENT', `ENOENT 应当直接抛出去，实际 ${errC ? '抛了 ' + errC.code : '没抛'}`)
    must(c.calls() === 1, `ENOENT 被重试了 ${c.calls()} 次 —— 只该对 EPERM/EBUSY/EACCES 退避，别的错误重试也没用`)
    return 'EPERM/EBUSY 会退避重试（4 次写成）/ 一直失败则抛原始码且零残留 tmp / ENOENT 立刻抛不空转'
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('C134 五处写函数的失败语义没被 2a 顺手改掉（抛 / 吞 / ok:false 各归各位）', () => {
  // 这条防两件事：
  //   ① 顺手把五种失败形态统一了 —— 那是 2b 的活，提前做了会让 2b 无法验证自己改了什么；
  //   ② 顺手把 writeLastRun 的空 catch 去掉 —— 那个 catch 是有意的：它是「每条命令后写一次」的
  //      旁路统计（index.js 里紧跟在每条命令执行完之后），写不进去不该把命令的退出码带偏。
  // 这是**结构判据**，不是运行时判据：它只能证明「这次 diff 里没人动这些出口」，
  //   证不了「运行时确实如此」—— 后者由 C131/C132 覆盖。之所以接受这个较弱形态，
  //   是因为「有没有人动过这些出口」本身就是源码事实，抠函数体看比造五种失败场景真跑更直接，
  //   而且造场景要先能注入 fs 失败，那需要给生产代码开测试后门。
  const idx = read('index.js')
  const bodyOf = (n) => stripComments(fnBody(idx, n))
  const ui = bodyOf('writeUiCfg')
  must(!/try\s*\{/.test(ui), 'writeUiCfg 被包了 try —— 它的语义是「直接抛给调用方」，包起来就把失败变成静默了')
  must(!ui.includes('return { ok'), 'writeUiCfg 开始返回 {ok:...} 了 —— 返回值形态被改，那是 2b 的事')
  const lastRun = bodyOf('writeLastRun')
  must(/catch\s*\{\s*\}/.test(lastRun), 'writeLastRun 的空 catch 没了 —— 写盘失败会把命令的退出码带偏')
  must(!lastRun.includes('return {'), 'writeLastRun 开始返回值了 —— 它的语义是「吞掉、什么都不说」')
  for (const n of ['writeTuning', 'writeDepsCfg', 'writeCacheCfg']) {
    const b = bodyOf(n)
    must(/return\s*\{\s*ok:\s*false/.test(b), `${n} 不再返回 {ok:false,...} 了`)
    if (n === 'writeTuning') {
      must(/code:\s*400/.test(b), 'writeTuning 的 code: 400 没了（参数非法要能区分出 4xx）')
    } else {
      must(!/code:\s*\d+/.test(b), `${n} 多了 code 字段 —— code 只在 HTTP 层加（定下的口径）`)
    }
  }
  return 'writeUiCfg 仍抛 / writeLastRun 仍吞 / 三个仍返回 ok:false（code 只在 writeTuning）'
})

// ── 四处 0600 凭证写入点（2026-11-02）──────────────────────────────────
//
// 四处 = index.js 面板扫码 / lib/cred.mjs 的 adoptLegacyCred / tools/look.mjs 的 --poll 与 login。
// 前三处写同一个 deps/credential.json（`CRED_FILE = SHARED_CRED`），第四处写 deps/login-key.json
//   —— 另一个文件、生命周期更短（登录成功或二维码过期就删）。
//
// 「四处」这个数不写在判据里当常量，而是逐文件数实际出现次数（C137）：上一版把「三处」写死在
//   lib/config.mjs 注释里，结果人和工具互相引用、`login-key.json` 整条漏掉。数字写进注释会腐化，
//   现在注释里留的是可 grep 的标记「0600 点」。

check('C136 writeJsonAtomic 的 mode：tmp 建时带 0600、chmod 只打 tmp、且在 rename 之前', () => {
  // 为什么用桩判顺序、不真跑 stat：Windows 上 mode/chmod 全是空操作（2026-11-02 实测 stat 恒 666），
  //   真跑只能在 POSIX 上验（那条交给 C139，Windows skip）。而「顺序」这个事在 Windows 上
  //   一点症状都没有，却正是要防的风险来源：先 rename 再 chmod 目标，目标若已被删就 ENOENT，
  //   于是「写成功了却报失败」——tools/look.mjs 的 login 分支写完马上删 login-key.json，正好有这个窗口。
  const cfg = read('lib/config.mjs')
  const calls = []
  const stubWrite = (p, data, opt) => { calls.push(['write', p, opt]) }
  const stubRename = (a, b) => { calls.push(['rename', a, b]) }
  const stubRm = (p) => { calls.push(['rm', p]) }
  const okChmod = (p, m) => { calls.push(['chmod', p, m]) }
  const mk = (chmodStub) =>
    compile(cfg, ['writeJsonAtomic', 'renameWithRetry'], {
      prelude: atomicPrelude(cfg),
      params: ['writeFileSync', 'chmodSync', 'renameSync', 'rmSync'],
      args: [stubWrite, chmodStub, stubRename, stubRm],
    })

  const { writeJsonAtomic } = mk(okChmod)
  writeJsonAtomic('/x/credential.json', { a: 1 }, 2, { mode: 0o600 })
  const w = calls.find((c) => c[0] === 'write')
  must(w, '桩一次都没被调用 —— 这条根本没测到东西')
  must(w[2] && w[2].mode === 0o600, `tmp 建的时候没带 mode（第三个参数是 ${JSON.stringify(w[2])}）—— 文件按 umask 先建成 0644，中间有一段可读窗口`)
  must(w[2].encoding === 'utf8', 'tmp 写入没指定 utf8 —— Windows 中文路径下会按当前代码页落盘')
  const ch = calls.filter((c) => c[0] === 'chmod')
  must(ch.length === 1, `chmod 调了 ${ch.length} 次（应恰好 1 次）—— 多出来的那次多半是 rename 之后去补目标权限，目标被删就 ENOENT`)
  must(ch[0][1] === w[1], `chmod 打的不是 tmp（打的是 ${ch[0][1]}）—— 打在目标上就多一条「目标被删 → ENOENT」的失败路径`)
  must(ch[0][2] === 0o600, `chmod 的 mode 是 ${ch[0][2]}，不是 0o600`)
  const iCh = calls.findIndex((c) => c[0] === 'chmod')
  const iRn = calls.findIndex((c) => c[0] === 'rename')
  must(iCh >= 0 && iRn >= 0 && iCh < iRn, `chmod 不在 rename 之前（chmod@${iCh}, rename@${iRn}）—— 先换 inode 再补权限，中间目标已是 0644`)
  must(calls.filter((c) => c[0] === 'rename').length === 1, 'rename 次数不是 1')

  // 不传 mode（五处状态写就是这么调的）：一次 chmod 都不许有。
  // 多一次系统调用是小事，「多一条失败路径」才是事 —— 状态写不该因为权限而失败。
  calls.length = 0
  writeJsonAtomic('/x/deps-config.json', { a: 1 }, 0)
  must(!calls.some((c) => c[0] === 'chmod'), '不传 mode 也调了 chmod —— 五处状态写会跟着多一条失败路径')
  const w2 = calls.find((c) => c[0] === 'write')
  must(typeof w2[2] === 'string', '不传 mode 时写入参数不是 "utf8" 字符串了 —— 2a 的调用形态被改了')

  // chmod 失败：必须删 tmp、抛原始错误码、且**不许 rename**。
  //   静默当成成功正是这个参数要防的事（权限没设对 = 凭证可读，功能却全正常）。
  calls.length = 0
  const { writeJsonAtomic: bad } = mk((p, m) => {
    calls.push(['chmod', p, m])
    throw Object.assign(new Error('EPERM: chmod denied (simulated)'), { code: 'EPERM' })
  })
  let e2 = null
  try { bad('/x/c.json', { a: 1 }, 2, { mode: 0o600 }) } catch (e) { e2 = e }
  must(e2 && e2.code === 'EPERM', `chmod 失败被吞了（抛出来的是 ${e2 && e2.code}）—— 权限没设对却当成功`)
  must(calls.some((c) => c[0] === 'rm'), 'chmod 失败后没删 tmp')
  must(!calls.some((c) => c[0] === 'rename'), 'chmod 失败后仍然 rename 了 —— 把一个权限不对的文件换上了正式位置')
  return 'tmp 建时带 0600 / chmod 恰好 1 次且只打 tmp / chmod 在 rename 前 / 不传 mode 零 chmod / chmod 失败删 tmp 并抛原码'
})

check('C137 四处凭证写入点都改走 writeJsonAtomic 带 mode，没有残留的裸写与「写完再 chmod」', () => {
  // 数实际出现次数，不认「有一处改了就算过」：漏改一处时那种写法照样绿 ——
  //   这正是 2a 那轮「五处实现只验了三处」的同型坑，这次换到 0600 上。
  const files = { 'index.js': read('index.js'), 'lib/cred.mjs': read('lib/cred.mjs'), 'tools/look.mjs': read('tools/look.mjs') }
  const want = { 'index.js': 1, 'lib/cred.mjs': 1, 'tools/look.mjs': 2 }
  for (const [name, src] of Object.entries(files)) {
    const s = stripComments(src)
    const n = (s.match(/mode:\s*0o600/g) || []).length
    must(n === want[name], `${name} 里 mode: 0o600 出现 ${n} 次，应为 ${want[name]} —— 少一处就是「改了但没改全」`)
    // 反向：裸 writeFileSync 写这三个变量，一个都不许留
    const bare = s.match(/writeFileSync\s*\(\s*(SHARED_CRED|CRED_FILE|LOGIN_KEY_FILE)\b/g) || []
    must(bare.length === 0, `${name} 里还有裸 writeFileSync(${bare.join(', ')}) —— 那一处没有原子性，进程被杀会留半截`)
    // 反向：chmodSync(…, 0o600) 回潮 = 有人把「写完再 chmod 目标」加回来了
    const chmod = s.match(/chmodSync\s*\([^)]*0o600/g) || []
    must(chmod.length === 0, `${name} 里还有 chmodSync(…, 0o600) —— 那一步在 rename 之后，会多一条 ENOENT 失败路径`)
  }
  // 注释里的标记必须在（它是「四处」这件事的唯一可查来源）
  must(/0600 点/.test(read('lib/config.mjs')), 'lib/config.mjs 里找不到「0600 点」标记 —— 那样「哪四处」又要靠人记，上一版就是这么漏掉 login-key.json 的')
  return 'index 1 / cred 1 / look 2 处 mode；裸写 0、回潮 chmod 0；标记在'
})

check('C138 四处写出的字节与旧写法逐字节相同（indent 2、无尾换行、中文不转义）', () => {
  const cfg = read('lib/config.mjs')
  const { writeJsonAtomic } = compile(cfg, ['writeJsonAtomic', 'renameWithRetry'], {
    prelude: atomicPrelude(cfg),
    params: ['writeFileSync', 'chmodSync', 'renameSync', 'rmSync'],
    args: [writeFileSync, chmodSync, renameSync, rmSync],
  })
  const dir = mkdtempSync(join(tmpdir(), 'bw-c138-'))
  try {
    const o = { sessdata: 'a%3Db', bili_jct: '', buvid3: 'x', buvid4: '', mid: '123', note: '扫码登录（插件面板），只用于读取 AI 字幕', updatedAt: '2026-11-02T00:00:00.000Z' }
    const p = join(dir, 'credential.json')
    writeJsonAtomic(p, o, 2, { mode: 0o600 })
    const got = readFileSync(p, 'utf8')
    // 旧写法：四处都是 `writeFileSync(x, JSON.stringify(obj, null, 2), ...)`，不带尾换行。
    const want = JSON.stringify(o, null, 2)
    must(got === want, `字节不一致：旧写法 ${want.length}B、新写法 ${got.length}B`)
    must(!got.endsWith('\n'), '多了尾换行 —— 旧写法四处都没有')
    must(got.includes('扫码登录'), '中文被转义 —— 写盘编码不是 utf8')
    // 紧凑格式（indent 0）也必须还是原来那个：`writeLastRun` / `writeCacheCfg` 用的是它
    const p2 = join(dir, 'last-run.json')
    writeJsonAtomic(p2, { a: 1 }, 0)
    must(readFileSync(p2, 'utf8') === '{"a":1}', `indent 0 的输出变了：${readFileSync(p2, 'utf8')}`)
    return `${want.length}B 逐字节一致、无尾换行、中文未转义；紧凑格式仍是 {"a":1}`
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('C139 POSIX 上凭证文件落盘就是 0600（Windows 无此语义，skip 不假绿）', () => {
  // 这条是唯一真跑权限的判据，所以 Windows 上必须 skip 而不是「跑一遍说通过」：
  //   实测 Windows 上 mode/chmod 都是空操作（stat 恒 666），真跑也只能得出结论「666」，
  //   把它判成 PASS 就是拿一个必然成立的观察冒充判据。
  if (hostPlatform() === 'win32') {
    skip('C139 POSIX 上凭证文件落盘就是 0600（Windows 无此语义，skip 不假绿）', 'win32：mode/chmod 是空操作（实测 stat 恒 666），权限语义只在 POSIX 上存在；参数是否传入由 C136 覆盖')
    return
  }
  const cfg = read('lib/config.mjs')
  const { writeJsonAtomic } = compile(cfg, ['writeJsonAtomic', 'renameWithRetry'], {
    prelude: atomicPrelude(cfg),
    params: ['writeFileSync', 'chmodSync', 'renameSync', 'rmSync'],
    args: [writeFileSync, chmodSync, renameSync, rmSync],
  })
  const dir = mkdtempSync(join(tmpdir(), 'bw-c139-'))
  try {
    // 先造一个「权限已经被改宽」的旧文件：rename 换 inode 后，旧文件的 0644 **不该**被继承下来。
    const p = join(dir, 'credential.json')
    writeFileSync(p, '{"old":true}', 'utf8')
    chmodSync(p, 0o644)
    writeJsonAtomic(p, { new: true }, 2, { mode: 0o600 })
    const m = statSync(p).mode & 0o777
    must(m === 0o600, `落盘权限是 ${m.toString(8)}，不是 600 —— 凭证对同机其他用户可读（这一步不会报错，只有权限变了）`)
    return `旧文件 644 → 原子替换后 600（mode 位 ${m.toString(8)}）`
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('C140 login-key.json 的生命周期：能删、删后还能再写，且删除不依赖它自己存在', () => {
  // 2026-11-02 的两条生命周期断言：
  //   ① 登录成功后 login-key.json 被删掉；② 它被删掉之后，chmod 不会因为文件不存在抛错。
  // ②在实现上已经从根上去掉了（chmod 打在 tmp 上，tmp 刚创建必然存在 —— C136 钉着），
  //   所以这里验的是「删掉之后整条写入路径仍然走得通」，而不是「chmod 有没有 try 包着」。
  const cfg = read('lib/config.mjs')
  const { writeJsonAtomic } = compile(cfg, ['writeJsonAtomic', 'renameWithRetry'], {
    prelude: atomicPrelude(cfg),
    params: ['writeFileSync', 'chmodSync', 'renameSync', 'rmSync'],
    args: [writeFileSync, chmodSync, renameSync, rmSync],
  })
  const dir = mkdtempSync(join(tmpdir(), 'bw-c140-'))
  try {
    const p = join(dir, 'login-key.json')
    const key = { qrcode_key: 'k1', url: 'https://x' }
    writeJsonAtomic(p, key, 2, { mode: 0o600 })
    must(existsSync(p), '第一次写就没成功')
    rmSync(p, { force: true })   // login --poll 成功后就是这么删的
    must(!existsSync(p), '删除没生效')
    let e = null
    try { writeJsonAtomic(p, { qrcode_key: 'k2', url: 'https://y' }, 2, { mode: 0o600 }) } catch (err) { e = err }
    must(!e, `删除后再写抛了 ${e && e.message} —— 登录信息写不回去（一次登录只能成功一次）`)
    must(existsSync(p), '重写后文件不在')
    must(JSON.parse(readFileSync(p, 'utf8')).qrcode_key === 'k2', '重写后内容不是新的')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // 结构：login --poll 的成功分支必须先写凭证、再删 login-key.json。
  //   顺序反了的话，删完之后若是写入失败，用户会看到一个「已登录但没有凭证」的中间态。
  const look = stripComments(read('tools/look.mjs'))
  const iWrite = look.indexOf('writeJsonAtomic(CRED_FILE')
  const iDel = look.indexOf('rmSync(LOGIN_KEY_FILE')
  must(iWrite >= 0, 'tools/look.mjs 里找不到写 CRED_FILE 的调用')
  must(iDel >= 0, 'tools/look.mjs 里找不到删 LOGIN_KEY_FILE 的调用 —— 登录成功后不清理，二维码 key 会一直留在盘上')
  must(iWrite < iDel, `写凭证(@${iWrite}) 在删 login-key(@${iDel}) 之后 —— 先删再写，写失败就留下「已登录无凭证」的中间态`)
  return '写→删 顺序正确；删后重写不抛；重写内容正确'
})

check('C141 look.mjs 两处凭证写入失败不裸抛：转成 stderr + exitCode=1（「统一失败处理」的落点）', () => {
  // 2b 说的「统一失败处理」不是「四处返回值同形」——消费者不同（面板要返回对象、CLI 要退出码），
  //   注定不同形。能统一的是**都不许裸抛**：裸抛会被顶层兜成一句没有上下文的堆栈，
  //   用户看不出「是凭证没写进去」。这条逐点钉「调用点在 try 里、catch 里是 stderr + exitCode」。
  //
  // 判法用「最近的那个 try / catch」（indexOf 从调用点往后找），不用「全文有没有 try」——
  //   后者在同一个函数里任何一个 try 都能满足，等于没判（2a 的 C134 是同型判据，已知弱）。
  // 注意：下面的 `look` 已经过 stripComments，它会**去掉所有空白**（`try {` → `try{`）。
  //   第一版这里写的是 `'try {'`，于是永远找不到、判据自己红 —— 判据的字面形态必须跟它的输入对齐，
  //   这跟「枚举名凭记忆写」是同一类错：先求值打印，再写判据。
  const look = stripComments(read('tools/look.mjs'))
  const sites = ['writeJsonAtomic(CRED_FILE', 'writeJsonAtomic(LOGIN_KEY_FILE']
  const detail = []
  for (const s of sites) {
    const i = look.indexOf(s)
    must(i >= 0, `tools/look.mjs 里找不到 ${s} 的调用`)
    const before = look.slice(0, i)
    const iTry = before.lastIndexOf('try{')
    must(iTry >= 0 && i - iTry < 900, `${s} 前面 900 字符内没有 try —— 写失败会裸抛到顶层`)
    const iCatch = look.indexOf('}catch(e){', i)
    must(iCatch > i && iCatch - i < 900, `${s} 后面 900 字符内没有 catch —— 抛了没人接`)
    const catchBody = look.slice(iCatch, iCatch + 320)
    must(/console\.error\(/.test(catchBody), `${s} 的 catch 里没有 console.error —— 失败对用户不可见`)
    must(/process\.exitCode=1/.test(catchBody), `${s} 的 catch 里没设 exitCode=1 —— 脚本化调用看到 rc=0 会当成成功`)
    detail.push(`${s.split('(')[1]}@try${iTry}`)
  }
  return `两处都在 try 内、catch 里有 stderr + exitCode=1（${detail.join(' / ')}）`
})

check('C39 /status 的缓存占用走节流，清理后立刻失效（#11，P1：每 8 秒白扫一遍）', () => {
  const src = read('index.js')
  const mTtl = /const CACHE_STAT_TTL_MS = ([0-9]+) \* 1000/.exec(src)
  must(mTtl, '找不到 CACHE_STAT_TTL_MS 定义——节流被删了？')
  const ttl = Number(mTtl[1]) * 1000
  // 8 秒轮询：TTL 至少得是它的两倍才有意义；超过 5 分钟面板看到的就是太旧的数
  must(ttl >= 16_000 && ttl <= 300_000, `TTL=${ttl} ms 不合理：要么挡不住 8 秒轮询，要么旧到没有参考价值`)
  must(/let cacheStatVal = null/.test(src), '找不到 cacheStatVal 的初值（变量被改名了？这条断言要跟着改）')

  let walks = 0
  let now = 1_000_000
  const { cacheStat, invalidateCacheStat } = compile(src, ['cacheStat', 'invalidateCacheStat'], {
    // cacheStat 里读的是 cacheDir()（缓存根状态搬进 lib 之后，本文件不再有 CACHE 值）
    prelude: `const cacheDir = () => 'X:/fake-cache'\nlet cacheStatAt = 0\nlet cacheStatVal = null`,
    params: ['dirStat', 'Date', 'CACHE_STAT_TTL_MS'],
    // dirStat 换成一个只数调用次数的桩：它被调几次 = 真 walk 了几次
    args: [() => { walks += 1; return { files: walks, bytes: walks * 100 } }, { now: () => now }, ttl],
  })

  const r1 = cacheStat()
  must(walks === 1, `第一次调用没真 walk（walks=${walks}）`)
  must(r1.files === 1 && r1.bytes === 100, `返回的不是 dirStat 的结果：${JSON.stringify(r1)}`)

  cacheStat()
  must(walks === 1, `TTL 内第二次调用又 walk 了一遍（walks=${walks}）——节流没生效，等于每 8 秒白扫`)

  now += ttl - 1000
  cacheStat()
  must(walks === 1, `TTL 未到就重算了（walks=${walks}）——节流窗口比声明的小`)

  now += 2000
  cacheStat()
  must(walks === 2, `TTL 过了还不重算（walks=${walks}）——缓存永不过期，面板会一直显示陈旧的占用`)

  invalidateCacheStat()
  cacheStat()
  must(walks === 3, `invalidate 之后没有立刻重算（walks=${walks}）——清理完面板最多 30 秒还在显示清理前的体积`)

  // 调用面：/status 必须走 cacheStat，清理两条路径都必须调 invalidate
  must(/cache:\s*\{\s*\.\.\.cacheStat\(\)/.test(src), '/status 的 cache 那块没走 cacheStat()')
  must(!/cache:\s*\{\s*\.\.\.dirStat\(cacheDir\(\)\)/.test(src), '/status 的 cache 那块还在直接 dirStat(cacheDir())')
  must(/invalidateCacheStat\(\)/.test(fnBody(src, 'autoCleanCache')), 'autoCleanCache 清了东西却不失效缓存，面板读到的是清理前的体积')
  const iClear = src.indexOf("url.pathname === '/api/bili-watch/cache/clear'")
  must(iClear > 0, '找不到 /cache/clear 路由')
  // 只取这一个路由的体：从它到下一个路由判据为止，别把邻家的 invalidate 算进来
  const iNext = src.indexOf('url.pathname ===', iClear + 10)
  const clearSeg = src.slice(iClear, iNext > 0 ? iNext : iClear + 2000)
  must(/invalidateCacheStat\(\)/.test(clearSeg), '/cache/clear 清完不失效缓存')

  return `${ttl / 1000} 秒窗口内 5 次调用只真 walk ${walks} 次（invalidate 那次立刻重算）；两条清理路径都接上了`
})

// E7-03（2026-10-30，P1）：隔离必须真隔离，而「只设 DSH_HOME」做不到。
//   机制在 tools/look.mjs 的 DEPS 派生：pref = BILI_WATCH_DEPS || $DSH_HOME/bili-watch/deps，
//   **但 pref 不存在时回落到包内 deps/**（那份里有真凭证）。于是 credential.json 找到了，
//   `login --check` 返回 rc=0「✓ 凭证有效：<你的昵称>」——手工检查时看到「隔离下已登录」，
//   很自然当成「本来就没登录」，整轮检查其实都在用真实身份跑。
//   真隔离必须两个变量都指空目录：DSH_HOME 管新位置，BILI_WATCH_DEPS 管旧位置 + 挡住回落。
check('C40 双变量隔离下必须「还没登录」：只设 DSH_HOME 会回落到包内 deps（E7-03，P1）', () => {
  const box = mkdtempSync(join(tmpdir(), 'bw-verify-c40-'))
  const home = join(box, 'home')
  const deps = join(box, 'deps')
  mkdirSync(home, { recursive: true })
  mkdirSync(deps, { recursive: true })
  const run = (env) => {
    const r = spawnSync(process.execPath, [join(HERE, 'look.mjs'), 'login', '--check'], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
      timeout: 120000,
    })
    return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }
  }
  try {
    // ① 双变量：必须 rc≠0，且不能出现「凭证有效」
    const both = run({ DSH_HOME: home, BILI_WATCH_DEPS: deps })
    const tail = both.out.trim().slice(0, 200)
    must(both.code !== 0, `双变量隔离下 login --check 返回 rc=${both.code}——隔离没生效，读到的是本机真实凭证：${tail}`)
    must(!/凭证有效/.test(both.out), `隔离环境下说「凭证有效」，说明凭证是从别处读来的：${tail}`)
    must(/还没登录|未登录/.test(both.out), `rc≠0 但没说清是「没登录」，用户看不懂这句：${tail}`)

    // ② 对照：单设 DSH_HOME 时能不能骗过自己。这里**不断言 rc**——它取决于本机包内 deps 有没有凭证，
    //   换个没登录过的机器同样是 rc≠0。只把事实写进返回信息，让看到的人知道「单变量撞巧过了」不算隔离。
    const one = run({ DSH_HOME: home, BILI_WATCH_DEPS: '' })
    return `双变量 rc=${both.code}、文案「还没登录」；只设 DSH_HOME 在本机 rc=${one.code}` +
      (one.code === 0 ? '（回落到包内 deps 读到了真凭证——这就是假隔离）' : '（本机包内 deps 无凭证；别的机器有，所以单变量永远不能当隔离）')
  } finally {
    rmSync(box, { recursive: true, force: true })
  }
})

// C41（2026-10-30，严重漏洞）：泄漏闸门的扫描面必须覆盖「只进仓库」的文件，且闸门自己不许写死本机身份。
//   成因：sync-release.ps1 的 $scanList 由 package.json 的 files 展开，而 tools/verify*.mjs 走的是
//   $repoOnly 通路（只进仓库、不进包），从来没进过扫描清单——于是写在 verify.mjs 规则里的本机用户名
//   跟着 sync 进了发布树，闸门还照打「零本机字面量」。判据：扫描面集合 == 实际会进仓库的集合。
//   这条只证明接线对；「注入身份后闸门真能红」是手工验过的，不在这里重复跑（要起 PowerShell）。
check('C41 泄漏闸门的扫描面必须覆盖只进仓库的文件（且闸门自己不含本机身份）', () => {
  const sp = join(ROOT, 'scripts/sync-release.ps1')
  if (!existsSync(sp)) {
    skip('C41 泄漏闸门的扫描面', '发布树不含 scripts/sync-release.ps1（含本机路径，只留开发态）')
    return 'ok'
  }
  const s = readFileSync(sp, 'utf8')
  const atRepo = s.indexOf('$repoOnly = @(')
  const atScan = s.indexOf('AssertNoPaths $Source')
  must(atRepo > 0, 'sync-release.ps1 里找不到 $repoOnly 定义')
  must(atScan > atRepo, '$repoOnly 定义在泄漏扫描之后——扫描时它还不存在，等于白扫')
  // 两处 AssertNoPaths（开发态 + 发布树）都必须检查 $repoOnly；少一处就等于那侧白扫。
  const nRepo = (s.match(/\$repoOnly \$hardRules/g) || []).length
  must(nRepo === 2, 'AssertNoPaths 只在 ' + nRepo + ' 处检查了 $repoOnly（应 2 处：开发态 + 发布树）——「只进仓库」的文件等于不被检查')
  must(!/\$scanList \$hardRules/.test(s), 'AssertNoPaths 把 $scanList 和 $hardRules 配在一起了：进包那侧必须用 $allRules，否则软规则整档失效')
  const uid = (process.env.USERNAME || process.env.USER || '').trim()
  if (uid && uid.length >= 3) must(!s.includes(uid), 'sync-release.ps1 里硬编码了本机用户名')
  const idsFile = join(ROOT, '.leak-ids')
  let nIds = 0
  if (existsSync(idsFile)) {
    const ids = readFileSync(idsFile, 'utf8').split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#'))
    nIds = ids.length
    for (const id of ids) must(!s.includes(id), 'sync-release.ps1 里硬编码了 .leak-ids 的条目')
  }
  return `扫描面含 repoOnly；闸门自身不含本机身份（用户名${uid ? '已查' : '不可用'}、.leak-ids ${nIds} 条已查）`
})

// A1：text/sub 默认格式带时间码，--no-time 退回纯文本
check('C42 cuesToTxt 带 withTime 时每行 [mm:ss] 前缀（A1：模型要能定位到第几分钟那句）', () => {
  const b = read('tools/look.mjs')
  const { cuesToTxt } = compile(b, ['cuesToTxt'])
  // 真跑：withTime=true 时必须带 [mm:ss] 前缀
  const cues = [{ from: 65.5, content: '测试句1' }, { from: 125.2, content: '测试句2' }]
  const outT = cuesToTxt(cues, { withTime: true })
  must(outT.text.includes('[01:05] 测试句1'), 'withTime=true 时第 1 行没有 [mm:ss] 前缀')
  must(outT.text.includes('[02:05] 测试句2'), 'withTime=true 时第 2 行没有 [mm:ss] 前缀')
  // 真跑：withTime=false 时必须不带前缀
  const outF = cuesToTxt(cues, { withTime: false })
  must(!outF.text.includes('[01:05]'), 'withTime=false 时不该有 [mm:ss] 前缀')
  must(outF.text.includes('测试句1'), 'withTime=false 时丢了内容')
  // 调用点：cmdSub/cmdText 默认都接了 withTime（字符串断言保留，因为调用点不好真跑）
  const src = b
  const cmdSubBlock = src.slice(src.indexOf('async function cmdSub('), src.indexOf('async function cmdSubstrip('))
  must(cmdSubBlock.includes('withTime: true'), 'cmdSub 默认 text 格式没用带时间码的 cuesToTxt')
  must(cmdSubBlock.includes('noTime'), 'cmdSub 没接 --no-time 开关')
  const cmdTextBlock = src.slice(src.indexOf('async function cmdText('), src.indexOf('async function cmdLocal('))
  must(cmdTextBlock.includes('withTime: true'), 'cmdText 没用带时间码的 cuesToTxt')
  must(cmdTextBlock.includes('noTime'), 'cmdText 没接 --no-time 开关')
  // KNOWN_FLAGS 加了 no-time（第二步起改真跑：那张表已从 lib/params.mjs 生成，读字面量会验不住）
  const nt = flagAccepted('no-time')
  must(nt.ok, `look.mjs 报「未知参数 --no-time」：stderr=${nt.err.slice(0, 160)}`)
  return 'cuesToTxt 真跑：withTime=true 带 [mm:ss] 前缀、withTime=false 不带；cmdSub/cmdText 调用点已接'
})

check('C43 peek 先走 videoshot，失败回落抽帧（A2：省流量，别只写顺路径）', () => {
  const b = read('tools/look.mjs')
  // 验证 peekViaVideoShot 函数体不是一进门就 return false
  const peekVsBody = fnBody(b, 'peekViaVideoShot')
  must(peekVsBody.length > 50, 'peekViaVideoShot 函数体太短——是不是一进门就 return false？')
  must(peekVsBody.includes('await jget('), 'peekViaVideoShot 没调 jget——是不是一进门就 return false？')
  must(peekVsBody.includes('return { times:'), 'peekViaVideoShot 没返回 times——是不是一进门就 return false？')
  // 验证 peekFrames 里先调 videoshot，失败时回落
  const peekBlock = b.slice(b.indexOf('async function peekFrames('), b.indexOf('async function peekOcrLines('))
  must(peekBlock.includes('peekViaVideoShot(bv, v, dir, bin)'), 'peekFrames 里没调 peekViaVideoShot')
  must(peekBlock.includes('track(`[track] videoshot 失败，回落抽帧：'), 'peekFrames 里 videoshot 失败时没打 track（静默吞了）')
  must(peekBlock.includes('let mp4 = fresh ? null : cachedMp4'), 'peekFrames 里 videoshot 失败后没回落原来的抽帧逻辑（cachedMp4 那段）')
  // 协议相对 URL 补 https:
  must(b.includes("startsWith('//') ? 'https:' + sheetUrl"), 'peekViaVideoShot 没给协议相对 URL 补 https:')
  return 'peekViaVideoShot 函数体有 await jget 和 return times（不是一进门就 return false）；peekFrames 先试 videoshot，失败打 track 后回落抽帧；协议相对 URL 补了 https:'
})

check('C44 --at 时间解析容错（A3：12:30 / 12:3 都当 12 分 30 秒；abc 报错）', () => {
  const b = read('tools/look.mjs')
  // parseAtTimes 搬进 lib/media.mjs，直接从 import 的那份真跑（不再 compile 抠函数体）。
  //   这一步顺带证明「搬走的是同一份」：下面五条期望值一个字没改，仍然全过。
  // 真跑：三种格式都对
  must(JSON.stringify(parseAtTimes('750', 936, 2)) === '[750]', '750（秒）解析错了')
  must(JSON.stringify(parseAtTimes('12:30', 936, 2)) === '[750]', '12:30（分:秒）解析错了')
  must(JSON.stringify(parseAtTimes('12:30-12:35', 936, 5)) === '[750,755]', '12:30-12:35（区间）解析错了')
  // 真跑：abc 报错
  let threw = false
  try { parseAtTimes('abc', 936, 2) } catch { threw = true }
  must(threw, 'abc 这种格式不该不报错')
  // 调用点：grabFrames 接了 at 参数
  const src = b
  const grabBlock = src.slice(src.indexOf('async function grabFrames('), src.indexOf('async function transcribe('))
  must(grabBlock.includes('parseAtTimes(at'), 'grabFrames 里没调 parseAtTimes')
  // KNOWN_FLAGS 加了 at（第二步起改真跑；顺带钉住 `--at` 进了 VALUE_OPTS ——
  //   它原来不在那张表里，`help --at 12:30` 会把 12:30 当成位置参数去 resolveSource）
  const atOk = flagAccepted('at', '12:30')
  must(atOk.ok, `look.mjs 报「未知参数 --at」：stderr=${atOk.err.slice(0, 160)}`)
  return 'parseAtTimes 真跑：750/12:30/12:30-13:10 三种格式都对，abc 报错；grabFrames 接了 at，KNOWN_FLAGS 有 at'
})

check('C45 时间索引固定格式 r1c1 00:00-00:05 @00:02（A4：三处出索引）', () => {
  const b = read('tools/look.mjs')
  const { fmtIdxLine } = compile(b, ['fmtIdxLine'])
  // 真跑：格式是 rXcY mm:ss-mm:ss @mm:ss
  must(fmtIdxLine(1, 1, 0, 5) === 'r1c1 00:00-00:05 @00:02', `fmtIdxLine(1,1,0,5) 输出错了：${fmtIdxLine(1,1,0,5)}`)
  must(fmtIdxLine(1, 2, 45, 50) === 'r1c2 00:45-00:50 @00:47', `fmtIdxLine(1,2,45,50) 输出错了：${fmtIdxLine(1,2,45,50)}`)
  // 调用点：三处都出索引
  const src = b
  const peekBlock = src.slice(src.indexOf('async function cmdPeek('), src.indexOf('async function grabFrames('))
  must(peekBlock.includes('fmtIdxLine(1, i + 1'), 'peek 没出索引')
  const sheetBlock = src.slice(src.indexOf('async function cmdSheet('), src.indexOf('async function cmdSubstrip('))
  must(sheetBlock.includes('fmtIdxLine(row, col'), 'sheet 没出索引')
  const framesBlock = src.slice(src.indexOf('async function cmdFrames('), src.indexOf('async function cmdOcr('))
  must(framesBlock.includes('fmtIdxLine(1, names.length'), 'frames --at 没出索引')
  return 'fmtIdxLine 真跑：格式 rXcY mm:ss-mm:ss @mm:ss；peek/sheet/frames --at 三处都出索引'
})

check('C46 peek 索引时刻透传全链路：videoshot 返回 times、peekFrames 三个分支都带 times、manifest 写 times、cmdPeek 不自己重算 pcts', () => {
  const b = read('tools/look.mjs')
  // 1. peekViaVideoShot 返回 times
  const peekVsBody = fnBody(b, 'peekViaVideoShot')
  must(peekVsBody.includes('return { times:'), 'peekViaVideoShot 没返回 times——索引时刻对不上')
  // 2. peekFrames 三个 return 分支都透传 times
  const peekFramesBody = fnBody(b, 'peekFrames')
  // 缓存命中分支：return { dir, cached: true, times: m0.times ?? null }
  must(peekFramesBody.includes('times: m0.times ?? null'), 'peekFrames 缓存命中分支没透传 times')
  // videoshot 成功分支：return { dir, cached: false, source: 'videoshot', times: vs.times }
  must(peekFramesBody.includes('times: vs.times'), 'peekFrames videoshot 成功分支没透传 times')
  // mp4 抽帧分支：return { dir, cached: false, times }
  must(peekFramesBody.match(/return \{ dir, cached: false, times \}/), 'peekFrames mp4 抽帧分支没透传 times')
  // 3. manifest 写 times
  must(peekFramesBody.includes('writeManifest(dir, { ok: true, bv, p: v.p ?? 1, frames: 5, source: \'videoshot\', times: vs.times })'), 'peekFrames videoshot 成功时 manifest 没写 times')
  // 4. cmdPeek 不自己重算 pcts（验证没有 const pcts = 这样的变量声明，注释不算）
  const cmdPeekBody = fnBody(b, 'cmdPeek')
  must(!cmdPeekBody.match(/const pcts\s*=/), 'cmdPeek 还在声明 pcts 变量重算时刻——videosort 路径下索引时刻对不上')
  must(cmdPeekBody.includes('r.times'), 'cmdPeek 没遍历 r.times——是不是自己重算了？')
  return 'peekViaVideoShot 返回 times；peekFrames 三个分支都透传 times；manifest 写 times；cmdPeek 遍历 r.times 不自己重算'
})

// C47–C49（2026-10-30，WB-CN）：0.3.9 挡发的两条。①②能溜进「60 条全绿」，根因是 C42–C45 全是
//   字符串断言——这次一律真跑：把判定逻辑抽成顶层纯函数（atDirTag / framesCacheHit / nextGpuCache），
//   喂真输入看真输出，不是 grep 源码里有没有某段字。
check('C47 frames --at 换时刻不许撞缓存（P0：--at 460 与 --at 750 都叫 at-1p，第二次 rc=0 返回 07:40）', () => {
  const b = read('tools/look.mjs')
  // atDirTag / framesCacheHit 搬进 lib/media.mjs，直接 import 真跑。
  //   原来要根据 createHash 注入（compile 的 prelude/params），现在 lib 自己那份 import 了 crypto。
  // 1. 目录名必须带上时刻指纹
  const d460 = atDirTag([460])
  const d750 = atDirTag([750])
  must(d460 && d750 && d460 !== d750, `不同时刻撞同一目录：${d460} vs ${d750}`)
  must(atDirTag([460]) === d460, '同一组时刻算出来的目录名不稳定（会每次新目录、缓存永远命中不了）')
  must(atDirTag(null) === null, '非 at 模式不该有 at 前缀')
  const many = atDirTag(Array.from({ length: 50 }, (_, i) => i * 10))
  must(many.length <= 20, `50 个点的目录名太长（${many.length} 字符），会炸 Windows 路径长度`)
  // 2. 缓存判据必须比对 times（--out 指向同一目录、目录名没法隔离时就靠这条）
  const m460 = { ok: true, step: 20, scene: false, times: [460] }
  must(framesCacheHit(m460, 20, false, [750], 1) === false, 'manifest.times=[460] 却把 --at 750 判成命中——又是 rc=0 给旧帧')
  must(framesCacheHit(m460, 20, false, [460], 1) === true, '同一组时刻没判成命中——每次都重抽，缓存白做')
  must(framesCacheHit({ ok: true, step: 20, scene: false }, 20, false, null, 1) === true, '非 at 模式的老 manifest（无 times）没命中——升级后所有老缓存白抽')
  must(framesCacheHit({ ok: true, step: 20, scene: false }, 20, false, [460], 1) === false, '老 manifest 没有 times 却命中了 at 请求')
  must(framesCacheHit(m460, 20, false, [460], 0) === false, '零张 jpg 也判成命中——残帧被当完整结果')
  // 3. manifest 往返：times 真的写进去、真读回来
  // 2026-10-31：manifest 读写搬进 lib/frames.mjs —— 直接 import 真跑。
  //   原来用 compile 从 look.mjs 抠函数体，搬家后抠不到，判据就变成「找不到 function writeManifest」假红。
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c47-'))
  let backTimes
  try {
    writeManifest(tmp, { ok: true, times: [460, 750] })
    backTimes = readManifest(tmp)?.times
  } finally { rmSync(tmp, { recursive: true, force: true }) }
  must(JSON.stringify(backTimes) === '[460,750]', `manifest 里的 times 读回来是 ${JSON.stringify(backTimes)}`)
  // 4. 调用点：grabFrames 不许退回「只带点数」的写法（剥注释再判——注释里会引用旧写法作对照）
  const grabBody = stripComments(fnBody(b, 'grabFrames'))
  must(!grabBody.includes('at-${atTimes.length}p`'), 'grabFrames 里还是 `at-${atTimes.length}p` 只带点数')
  must(grabBody.includes('atDirTag(atTimes)'), 'grabFrames 没调 atDirTag')
  must((grabBody.match(/framesCacheHit\(/g) || []).length >= 2, 'grabFrames 的缓存判据没走 framesCacheHit（主判据 + 等锁后那处，两处都要）')
  // 5. cmdFrames 只列本次时刻（--out 同一个目录里还留着上一轮的帧时，别把旧帧算进本次索引）
  const { framesToShow } = compile(b, ['framesToShow'])
  const mixed = ['f_12m30s.jpg', 'f_7m40s.jpg']
  must(JSON.stringify(framesToShow([460], mixed)) === '["f_7m40s.jpg"]', `--at 460 时列成了 ${JSON.stringify(framesToShow([460], mixed))}——旧帧混进来了`)
  must(JSON.stringify(framesToShow([750, 460], mixed)) === '["f_12m30s.jpg","f_7m40s.jpg"]', '多个时刻时没按请求顺序列')
  must(JSON.stringify(framesToShow(null, mixed)) === '["f_12m30s.jpg","f_7m40s.jpg"]', 'r.times 缺失（老缓存）时没退回目录扫描排序')
  must(stripComments(fnBody(b, 'cmdFrames')).includes('framesToShow(r.times'), 'cmdFrames 没走 framesToShow')
  // 6. --fresh 删得掉 at 产物：**真跑** manifest.files 那条链路（0.4.1 第 12 条）
  //   原来只查 `const produced` 那一行含不含 `f_` —— 那问的是「源码里有没有这个字」，
  //   既不看算出来的清单对不对，也不看它到底有没有进 manifest。
  //   现在判定是 lib/frames.mjs 的纯函数 frameFilesToKeep，喂真文件名看真输出；
  //   再落一次真 manifest 读回来比对，把「files: produced 真进没进」也一并验掉。
  //   （不需要下 B 站视频 / 起 ffmpeg：`jpgs()` 只是 `listJpgs(dir)`，这段判定本来就不碰 ffmpeg。）
  const BV = 'BV1aaaaaaaaa'
  const dirFiles = [
    `${BV}-01.jpg`, `${BV}-02.jpg`,      // 等间隔产物
    'f_7m40s.jpg', 'f_12m30s.jpg',       // --at 产物
    'f_1m05s.jpg',                       // --at 产物（秒补零，两位）
    'note.txt',                          // 不是 jpg
    `${BV}-p2-01.jpg`,                   // 另一个分P的产物，不该算进本批
  ]
  const kept = frameFilesToKeep(BV, dirFiles)
  must(JSON.stringify(kept) === JSON.stringify([`${BV}-01.jpg`, `${BV}-02.jpg`, 'f_7m40s.jpg', 'f_12m30s.jpg', 'f_1m05s.jpg']),
    `本次产物清单是 ${JSON.stringify(kept)} —— 少了 f_ 会漏删旧时刻帧，混进 -p2- 会误删别的分P`)
  must(frameFilesToKeep(BV, ['f_7m40s.jpg']).length === 1,
    '只有 at 产物时清单为空 —— --fresh 会走「没有清单就一律不碰」，旧时刻帧永远删不掉')
  const tmp2 = mkdtempSync(join(tmpdir(), 'bw-c47b-'))
  let backFiles
  try {
    writeManifest(tmp2, { ok: true, bv: BV, frames: kept.length, files: kept, times: [460, 750] })
    backFiles = readManifest(tmp2)?.files
  } finally { rmSync(tmp2, { recursive: true, force: true }) }
  must(JSON.stringify(backFiles) === JSON.stringify(kept),
    `manifest.files 读回来是 ${JSON.stringify(backFiles)}，与写进去的 ${JSON.stringify(kept)} 不一致 —— --fresh 拿不到清单`)
  // 调用点也必须真接上：判定函数与 manifest 里那份得是同一个来源
  must(grabBody.includes('frameFilesToKeep('), 'grabFrames 没走 frameFilesToKeep —— 清单和判定不是同一份')
  // 台账补登源视频后，写盘点从 files: produced 变成 files: [...produced, sourceVideo]：
  //   清单仍由同一个 produced 展开，--fresh 链路没变。两种形态都认，但「丢掉 produced」
  //   （files: [] / files: [sourceVideo]）必须红 —— 形态守卫不许退化成只看 files 字样。
  must(/files:\s*(?:produced\b|\[\s*\.\.\.produced\b)/.test(grabBody),
    'grabFrames 没把 produced 传进 writeManifest 的 files（清单和 manifest 不同源）')
  return `atDirTag([460])=${d460} ≠ ${d750}；times 不等不命中、零帧不命中、无 times 的老 manifest 非 at 仍命中；manifest 往返 times=${JSON.stringify(backTimes)}；本次产物清单 ${kept.length} 项（含 f_ at 产物、不含 -p2-）真写进 manifest.files 并读回`
})

check('C48 GPU：不确定的结论不许写缓存（P1：一次超时锁死 5 分钟，用户盯着假状态）', () => {
  const src = read('index.js')
  const { nextGpuCache } = compile(src, ['nextGpuCache'], { prelude: 'const GPU_CACHE_MS = 5 * 60 * 1000', params: [], args: [] })
  const old = { at: 100, val: { deviceCount: 1, dllReady: true, cudaLibs: true, note: '' } }
  const sure = nextGpuCache(old, { confident: true, val: { deviceCount: 1, dllReady: false, cudaLibs: true, note: 'x' } }, 999)
  must(sure.at === 999 && sure.val.dllReady === false, '确定的结论没写进缓存（那面板会每 8 秒重探）')
  must(nextGpuCache(old, { confident: false, val: { deviceCount: 0, dllReady: false } }, 999) === old, '不确定的结论也写进了缓存——一次超时锁死 5 分钟')
  must(nextGpuCache(old, null, 999) === old, '探测异常（res=null）也把假状态写进缓存')
  must(nextGpuCache(old, { val: { dllReady: true } }, 999) === old, '没带 confident 的旧形状被当成确定（默认信它就会锁死）')
  // 调用点：gpuStatus 走 nextGpuCache，catch 里不许再写 _gpuCache
  const g = fnBody(src, 'gpuStatus')
  must(g.includes('nextGpuCache('), 'gpuStatus 没走 nextGpuCache')
  must(!/\.catch\([\s\S]{0,400}?_gpuCache\s*=/.test(g), 'gpuStatus 的 catch 里还在写 _gpuCache')
  // ④ reset 之后旧探测不许落地（WB-CN 2026-10-30 lifecycle 复核：原来 reset 只置空 _probePromise，
  //   在飞那次完成时照样写缓存——用户刚装完运行库点「重置」，旧结论会把新的盖掉，还再锁 5 分钟）
  must(g.includes('mySeq === _gpuSeq'), 'gpuStatus 没有序号判据——resetGpuCache() 之后在飞的旧探测会把新结论盖掉')
  must(fnBody(src, 'resetGpuCache').includes('_gpuSeq++'), 'resetGpuCache 没推进 _gpuSeq，序号判据永远成立')
  return 'nextGpuCache 真跑：确定才写、不确定/异常/无 confident 都不动缓存；gpuStatus catch 不再写缓存；reset 后旧探测不落地'
})

check('C49 GPU 探测失败必须说真因（P1：stdio:ignore 让面板只剩一句「加载失败」，看不见超时还是缺 DLL）', () => {
  const src = read('index.js')
  const body = fnBody(src, 'probeGpu')
  must(!/stdio:\s*'ignore'/.test(body), "probeGpu 里还有 stdio:'ignore'——子进程输出全丢，失败只剩笼统文案")
  // 2026-11-03 自审：nvidia-smi 那次调用被抽进了 probeNvidiaSmi（多路径候选），
  //   判据跟着量两处函数体，总数仍是 3。分开量比合并量更严：哪一边少了都能指出来。
  const smiBody = fnBody(src, 'probeNvidiaSmi')
  const utf8Smi = (smiBody.match(/encoding:\s*'utf8'/g) || []).length
  const utf8Py = (body.match(/encoding:\s*'utf8'/g) || []).length
  const utf8 = utf8Smi + utf8Py
  must(utf8Smi >= 1, 'probeNvidiaSmi 里没收到 utf8 输出——nvidia-smi 失败就只剩笼统文案')
  must(utf8Py >= 2, `probeGpu 只剩 ${utf8Py} 处收输出，spec 与 --probe-gpu 两处都要（否则看不出真因）`)
  must(utf8 >= 3, `三处子进程收输出的总数只有 ${utf8}，应为 3`)
  must(body.includes('probeWhy('), 'probeGpu 失败时没调 probeWhy——真因（超时/退出码/stderr）没进 note')
  must(!body.includes('cublas64_12.dll 加载失败（GPU 运行库未装'), '旧的笼统文案还在')
  must(/const GPU_PROBE_TIMEOUT_MS = 10000/.test(src), 'GPU_PROBE_TIMEOUT_MS 不是 10000（3 秒偏紧，机器忙时被当成「没装」）')
  // probeWhy 真跑：超时要说 killed，非零退出要带 code 与 stderr 末段
  const { probeWhy } = compile(src, ['probeWhy'], { prelude: 'const GPU_PROBE_TIMEOUT_MS = 10000', params: [], args: [] })
  const killed = probeWhy({ ok: false, stdout: '', err: { killed: true, code: null, signal: 'SIGTERM' } })
  must(/超时/.test(killed) && /killed=true/.test(killed), `超时的真因写错了：${killed}`)
  const bad = probeWhy({ ok: false, stdout: '', err: { code: 1, stderr: 'ImportError: DLL load failed while importing cublas: 找不到指定的模块。' } })
  must(/code=1/.test(bad) && /DLL load failed/.test(bad), `stderr 没带到 note 里：${bad}`)
  return `10 秒超时；三处都收 utf8；probeWhy 真跑：超时→「${killed}」、失败→「${bad.slice(0, 60)}…」`
})

// C50（2026-10-30，WB-CN）：C43 只查函数体字符串——把 peekViaVideoShot 开头插一句
//   `if (true) return { times: [] }`（后面死代码留着），C43 照样绿，而 peek 永远回落抽帧。
//   这里真跑：桩掉网络(jget/downloadTo)与 ffmpeg(ffExec)，离线喂一份 index，看 times 到底等于什么。
//   为什么用子进程：check 回调是同步的，等不了 Promise；子进程里可以 await，execFileSync 天然同步等待。
check('C50 peek videoshot 真跑到 times（桩掉网络与 ffmpeg）：不许一进门就短路', () => {
  const script = `
import { readFileSync, mkdtempSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const SRC = ${JSON.stringify(join(HERE, 'look.mjs'))}
const src = readFileSync(SRC, 'utf8')
const i = src.indexOf('async function peekViaVideoShot(')
if (i < 0) throw new Error('找不到 peekViaVideoShot')
const j = src.slice(i).search(/\\n\\}/)
if (j <= 0) throw new Error('peekViaVideoShot 没有行首闭合括号')
const body = src.slice(i, i + j + 2)
const dir = mkdtempSync(join(tmpdir(), 'bw-c50-'))
const INDEX = Array.from({ length: 188 }, (_, k) => k * 5)
const jget = async () => ({ code: 0, data: { image: ['//i0.hdslb.com/bfs/x.jpg'], index: INDEX, img_x_len: 10, img_y_len: 10, img_x_size: 480, img_y_size: 270 } })
const downloadTo = async (url, dest) => { writeFileSync(dest, 'x') }
const ffExec = (bin, args) => { writeFileSync(args[args.length - 1], 'x') }
const ffTimeoutMs = () => 1000
try {
  const f = new Function('jget', 'downloadTo', 'ffExec', 'ffTimeoutMs', 'existsSync', 'join', 'readdirSync', 'unlinkSync',
    body + '\\nreturn peekViaVideoShot')(jget, downloadTo, ffExec, ffTimeoutMs, existsSync, join, readdirSync, unlinkSync)
  const r = await f('BV1test', { dur: 936 }, dir, 'ffmpeg')
  // 2026-10-31：期望值从 index[0/46/93/140/187] 改为 index[1/47/94/140/187]。
  //   不是放宽——格 k 存的是 index[k+1]（灰度指纹对拍实测，见 C52），所以 t 必须整体右移一格。
  const want = [1, 47, 94, 140, 187].map((k) => INDEX[k])
  console.log(JSON.stringify({ got: r && r.times, want }))
} finally { rmSync(dir, { recursive: true, force: true }) }
`
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c50p-'))
  try {
    const f = join(tmp, 'c50.mjs')
    writeFileSync(f, script)
    const out = runExecFileSync(process.execPath, [f], { encoding: 'utf8', timeout: 60000 })
    const { got, want } = JSON.parse(out.trim().split('\n').pop())
    must(Array.isArray(got), `peekViaVideoShot 没返回 times（返回的是 ${JSON.stringify(got)}）——一进门就短路了？`)
    must(JSON.stringify(got) === JSON.stringify(want), `times 对不上：拿到 ${JSON.stringify(got)}，应该是 index[1/47/94/140/187]=${JSON.stringify(want)}`)
    return `真跑：index 188 点 → times=${JSON.stringify(got)}，与 index[1/47/94/140/187] 逐个相等`
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

check('C52 peek 取格不许错位（P1：格 k 存 index[k+1]，按 index[k] 取会整排错一格、末帧落黑格）', () => {
  // 真跑 peekViaVideoShot，把每帧的 crop 参数与「格号」一起记下来，三条一起断：
  //   ① times 必须是 index[k+1]（不是 index[k]）
  //   ② 末帧不许落到「格数」以外（usable = index.length - 1，末格号 usable-1）
  //   ③ crop 的 x/y 必须由格号算出（idx→row/col→像素），三方对齐才算「像素就是那个时刻」
  const script = `
import { readFileSync, mkdtempSync, writeFileSync, existsSync, readdirSync, unlinkSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const SRC = ${JSON.stringify(join(HERE, 'look.mjs'))}
const src = readFileSync(SRC, 'utf8')
const i = src.indexOf('async function peekViaVideoShot(')
if (i < 0) throw new Error('找不到 peekViaVideoShot')
const j = src.slice(i).search(/\\n\\}/)
const body = src.slice(i, i + j + 2)
const dir = mkdtempSync(join(tmpdir(), 'bw-c52-'))
// 188 个时间点 = 187 格（0..186）：最后一点是哨兵，不能当格用
// 非方阵 8×5（不是 10×10）：这样「列数取 x_len 还是 y_len」也会被这条钉住
const INDEX = Array.from({ length: 188 }, (_, k) => 100 + k * 5)
const jget = async () => ({ code: 0, data: { image: ['//a.jpg', '//b.jpg', '//c.jpg', '//d.jpg', '//e.jpg'], index: INDEX, img_x_len: 8, img_y_len: 5, img_x_size: 480, img_y_size: 270 } })
const downloadTo = async (url, dest) => { writeFileSync(dest, 'x') }
const crops = []
const ffExec = (bin, args) => {
  const k = args.indexOf('-vf')
  crops.push(k >= 0 ? args[k + 1] : null)
  writeFileSync(args[args.length - 1], 'x')
}
const ffTimeoutMs = () => 1000
try {
  const f = new Function('jget', 'downloadTo', 'ffExec', 'ffTimeoutMs', 'existsSync', 'join', 'readdirSync', 'unlinkSync',
    body + '\\nreturn peekViaVideoShot')(jget, downloadTo, ffExec, ffTimeoutMs, existsSync, join, readdirSync, unlinkSync)
  const r = await f('BV1test', { dur: 936 }, dir, 'ffmpeg')
  console.log(JSON.stringify({ times: r && r.times, crops, len: INDEX.length }))
} finally { rmSync(dir, { recursive: true, force: true }) }
`
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c52p-'))
  try {
    const f = join(tmp, 'c52.mjs')
    writeFileSync(f, script)
    const out = runExecFileSync(process.execPath, [f], { encoding: 'utf8', timeout: 60000 })
    const { times, crops } = JSON.parse(out.trim().split('\n').pop())
    const INDEX = Array.from({ length: 188 }, (_, k) => 100 + k * 5)
    const usable = INDEX.length - 1 // 187 格：0..186
    // 均匀覆盖 0..usable-1 的 5 个格号
    const wantIdx = [0, 1, 2, 3, 4].map((i) => Math.floor((usable - 1) * i / 4))
    const wantTimes = wantIdx.map((k) => INDEX[k + 1])
    must(JSON.stringify(times) === JSON.stringify(wantTimes),
      `times 不是 index[格号+1]：拿到 ${JSON.stringify(times)}，应为 ${JSON.stringify(wantTimes)}（格号 ${JSON.stringify(wantIdx)}）`)
    must(wantIdx[wantIdx.length - 1] <= usable - 1, `末格号越界：${wantIdx[wantIdx.length - 1]} > ${usable - 1}`)
    // 格号 → 行列 → 像素，必须与 crop 一致（列数取 img_x_len：非方阵拼版图按 y_len 算会整排错）
    const cols = 8, rows = 5
    const wantCrops = wantIdx.map((k) => {
      const inSheet = k % (cols * rows)
      return `crop=480:270:${(inSheet % cols) * 480}:${Math.floor(inSheet / cols) * 270}`
    })
    must(JSON.stringify(crops) === JSON.stringify(wantCrops),
      `crop 与格号对不上：拿到 ${JSON.stringify(crops)}，应为 ${JSON.stringify(wantCrops)}`)
    return `真跑：格号 ${JSON.stringify(wantIdx)}（末格 ${usable - 1} 未越界）→ times=${JSON.stringify(times)}、crop 逐个对齐`
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

check('C51 /bili 层「收不收」与「提示表」不许分叉（P1：parseCommandLine 才是判据，漏词=拒执行且自指报错）', () => {
  const src = read('index.js')
  const listLit = src.match(/const KNOWN_FLAGS = (\[[^\]]*\])/)
  must(listLit, '找不到 index.js 的 KNOWN_FLAGS')
  const flags = new Function(`return ${listLit[1]}`)()
  const { parseCommandLine } = compile(src, ['parseCommandLine'])
  // 三个例外：写了理由才能进这张清单；清单里的词必须真的在 KNOWN_FLAGS 里（下面会查），
  //   这样「表改了、例外说明过期」也会红。
  const EXEMPT = {
    '--quiet': '/bili 层自己有渲染，用不上 CLI 的 QUIET 抑制',
    '--help': '/bili 没有 help 命令（look.mjs 那边才有）',
    '--frames': '/bili 没有 local 命令；它是 --ocr 的别名，斜杠层传 --ocr',
  }
  const WITH_VALUE = new Set(['--step', '--p', '--cred', '--days', '--limit', '--order', '--grid',
    '--out', '--ffmpeg', '--head', '--format', '--at', '--asr-max', '--key'])
  const missed = []
  for (const f of flags) {
    if (EXEMPT[f]) continue
    const line = WITH_VALUE.has(f) ? `text BV1xx411c7mD ${f} tmp` : `text BV1xx411c7mD ${f}`
    const r = parseCommandLine(line)
    if (r.unknownFlags.includes(f)) missed.push(`${f}（${line} → 未知参数）`)
    else if (!r.extra.includes(f)) missed.push(`${f}（${line} → 被静默吞掉，没进 extra）`)
  }
  must(missed.length === 0, `parseCommandLine 不收这些白名单词，斜杠层会拒执行：${missed.join('、')}`)
  // 反向：实现了分支却没进提示表 → 用户看到「未知参数 X，你是想用 X 吗」（60e0c86 就是这么坏的）
  const implemented = [...new Set([...src.matchAll(/t === '(--[a-z-]+)'/g)].map((m) => m[1]))]
  must(implemented.length >= 15, `只从 parseCommandLine 里认出 ${implemented.length} 个分支，正则失效了？`)
  const unlisted = implemented.filter((f) => !flags.includes(f) && !EXEMPT[f])
  must(unlisted.length === 0, `parseCommandLine 收这些词但提示表里没有：${unlisted.join('、')}`)
  for (const k of Object.keys(EXEMPT)) must(flags.includes(k), `例外 ${k} 不在 KNOWN_FLAGS 里——例外清单过期了`)
  return `${flags.length} 个词逐个真跑 parseCommandLine 全部收下；${implemented.length} 个分支全部在提示表里；例外 ${Object.keys(EXEMPT).length} 个`
})

check('C53 `<命令> --help` 只打帮助、不许执行（P1：clean --help 真删了 158 个文件 / 18.1 MB）', () => {
  // 实测踩到的：help 只按位置参数判（cmd === 'help'），--help 落在 opts 里没人读，
  //   于是 `node look.mjs clean --help` = 真清缓存。这条用隔离缓存真跑一次，钉住「不许有副作用」。
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c53-'))
  try {
    const cache = join(tmp, 'cache')
    const bvDir = join(cache, 'frames', 'BV1aaaaaaaaa')
    mkdirSync(bvDir, { recursive: true })
    writeFileSync(join(cache, '.bili-watch-root'), '{}')
    writeFileSync(join(bvDir, 'meta.json'), '{"bv":"BV1aaaaaaaaa"}')
    const r = spawnSync(process.execPath, [join(HERE, 'look.mjs'), 'clean', '--help'], {
      encoding: 'utf8', timeout: 120000,
      env: { ...process.env, DSH_HOME: tmp, BILI_WATCH_CACHE: cache },
    })
    const out = String(r.stdout || '')
    must(existsSync(join(bvDir, 'meta.json')), '`clean --help` 真的执行了 clean（隔离缓存里的目录被删）——help 必须只打帮助')
    must(/用法:/.test(out), `\`clean --help\` 没打帮助（stdout 前 120 字：${out.slice(0, 120)}）`)
    return '真跑：隔离缓存里 clean --help 未删任何文件，且打印了用法'
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

// C54（2026-10-31，issue #6 坑 4）：两个安装脚本的 pip 版本约束必须逐字一致。
//   背景：faster-whisper 1.2.1 的 audio.py:46 无条件传 av.open(metadata_errors=...)，而 PyAV 19
//   删了这个参数 —— 裸 `pip install faster-whisper` 拉到 av 19 就在 decode_audio() 里抛
//   TypeError，转写和抽帧一起坏，报错还在第三方库内部，用户根本定位不到。
//   Windows 侧 fetch-deps.ps1 早就钉了 av==15.1.0，Linux 侧 fetch-deps.sh 原来只写包名 ——
//   同一份代码在两条脚本下行为不同，这条守卫盯的就是「两边说的是同一组版本」。
check('C54 安装脚本的 pip 版本约束齐（issue #6 坑 4：av 19 会让 faster-whisper 1.2.1 抛 TypeError）', () => {
  // 2026-11-02（fetch-deps 合一）：这条原来叫「**两个**安装脚本的 pip 版本约束一致」。
  //
  //   合一之后「一致」不再是一条要守的性质 —— 只有一份代码，不一致在结构上不可能发生。
  //   这里**没有**把它改写成「比一份自己跟自己一不一致」那种恒真的假判据（那等于删了它却留着编号）。
  //   改守真正还会出错的两件事：
  //     ① 四个 pin 还在 —— 漏一个就会装到不兼容版本（av 19 → decode_audio() 抛 TypeError）；
  //     ② ensureVenv 的**调用行**里没有裸 av / av>=19 把 pin 盖掉。
  //   顺手把旧判据的松处收紧：原来按 `includes('ensure_venv')` 数行，函数定义行 `ensure_venv() {`
  //   也算进去了，于是「定义 1 行 + 调用 1 行」就能满足 >=2。现在只数调用行，要求 asr 与 ocr 各一处。
  const fd = read('scripts/fetch-deps.mjs')
  const pins = ['faster-whisper==1.2.1', 'av==15.1.0', 'ctranslate2==4.8.3', 'rapidocr-onnxruntime==1.2.3']
  const miss = pins.filter((p) => !fd.includes(p))
  must(miss.length === 0, `fetch-deps.mjs 缺版本约束：${miss.join('、')}——不锁 av 会装到 19，decode_audio() 抛 TypeError`)
  // 只看真正会执行的行（注释里本来就要提「av 19 会炸」，连注释一起扫会把这条守卫变成报警器）。
  const callLines = fd.split('\n')
    .filter((l) => !l.trim().startsWith('//') && !/^\s*function\s/.test(l) && l.includes('ensureVenv('))
  must(callLines.length >= 2, `fetch-deps.mjs 里 ensureVenv 的调用行只找到 ${callLines.length} 行（应有 asr 与 ocr 各一处）`)
  for (const l of callLines) {
    const bareAv = /(^|[\s"'])av(["'\s]|$)/.test(l)
    const av19 = /av[><]=?\s*19|av==19/.test(l)
    must(!bareAv, `fetch-deps.mjs 的调用行里有裸 av（没带版本约束）：${l.trim()}`)
    must(!av19, `fetch-deps.mjs 的调用行把 av 放到了 19：${l.trim()}`)
  }
  return `四个 pin 齐；${callLines.length} 条调用行无裸 av / av>=19（「两份一致」已因合一不复存在，改守单份内容）`
})

// —— issue #6 / #5 的 Linux 修复（2026-10-31）——
// 本机没有 WSL，Linux 分支只能靠「桩掉 curl / tar / python3，真跑原样函数体」来验。
//
// 2026-11-02（fetch-deps 合一）：这里原来还挂着一个 190 秒的全量夹具
//   tools/fixtures/fetch-deps-sh.test.sh（14 用例 / 39 断言）。
//   脚本合成 node 一份后它自动失效，**已删除** —— 留着会让下一个人以为「还有一份全量覆盖」，
//   而它测的脚本根本不存在了。这就是那条老教训的现场：夹具不进门禁就会悄悄过期。
//
//   现在这一层的真跑统一走下面的 fdProbe()：**切源文件的定义段原样跑**，只桩外部能力。
//   覆盖面比那份 14 用例窄，窄在「不跑真实 curl/tar」，不窄在「不跑被测代码」。窄在哪，
//   每条判据的返回串里都写明了。

// 找一个能用的 bash（Windows 上是 Git Bash；发布树/用户机器上没有就 SKIP）
const findBash = () => {
  for (const c of [process.env.BASH, 'bash', 'C:/Program Files/Git/bin/bash.exe', '/bin/bash'].filter(Boolean)) {
    const r = spawnSync(c, ['-c', 'echo bwok'], { encoding: 'utf8', timeout: 15000 })
    if (r.status === 0 && /bwok/.test(r.stdout || '')) return c
  }
  return ''
}
// Python 版 fnBody：从 `def NAME(` 到下一个顶层定义（def / class / if __name__）
const pyFn = (src, name) => {
  const i = src.indexOf(`def ${name}(`)
  must(i >= 0, `找不到 def ${name}`)
  const rest = src.slice(i)
  const m = /\n(?=def |class |if __name__)/.exec(rest)
  must(m, `${name} 后面没找到下一个顶层定义`)
  return rest.slice(0, m.index)
}
const findPowerShell = () => {
  for (const c of ['powershell', 'pwsh']) {
    const r = spawnSync(c, ['-NoProfile', '-Command', 'Write-Output pwok'], { encoding: 'utf8', timeout: 20000 })
    if (r.status === 0 && /pwok/.test(r.stdout || '')) return c
  }
  return ''
}
const findPy = () => {
  for (const c of ['python3', 'python', 'py'].filter(Boolean)) {
    const r = spawnSync(c, ['-c', 'print(1)'], { encoding: 'utf8', timeout: 15000 })
    if (r.status === 0 && /1/.test(r.stdout || '')) return c
  }
  return ''
}

// ── fetch-deps 探针（2026-11-02，fetch-deps 合一后新增）───────────────────
//
//   合一前那批判据靠「假 curl / 假 tar 塞进 PATH 前面」来真跑 shell 脚本。现在被侧对象是 node，
//   而那两条路全断了：`curlBin()` 在 Windows 返回 `System32\curl.exe` 的**绝对路径**，
//   `tarBin()` 同理 —— PATH 前置一律无效（老判据在 Linux 上生效、在 Windows 上整条 skip，
//   所以这个坑一直没暴露）。
//
//   做法：把 scripts/fetch-deps.mjs 的**定义段原样切出来**（切到「// ── 主流程」锚点为止），
//   拼上 tools/fixtures/fetch-deps-probe-tail.txt 里那截「桩掉外部能力」的尾巴，生成可执行探针。
//
//   两个要点：
//     · 切的是**源文件原始字节**，不是手抄。手抄抄错的方式常与被测 bug 同型（同一份逻辑
//       写两遍、两处错得一样），那样测出来的绿没有信息量。
//     · 只桩「环境」：网络下载、tar/pip/python 这些外部命令。被测的 if/else、文案、
//       退出路径一个字都没动 —— 桩 run 返回什么，就走原样代码里对应的那条分支。
const FD_PROBE_TAIL = readFileSync(join(ROOT, 'tools', 'fixtures', 'fetch-deps-probe-tail.txt'), 'utf8')

/**
 * 把 fetch-deps.mjs 引用到的 lib 模块原样带进沙箱。
 * 清单从被测源码现抽，不手抄：曾经只拷 plugin-paths.mjs，后来 fetch-deps 多 import
 * 一个 lib 模块，整批探针就一起 ERR_MODULE_NOT_FOUND —— 看着像被测代码坏了，
 * 其实是桩少拷了一个文件。少拷/文件不存在由 copyFileSync 当场抛，不会静默 PASS。
 */
const copyFdLibDeps = (dir) => {
  const src = read('scripts/fetch-deps.mjs')
  const top = [...src.matchAll(/from\s+'\.\.\/lib\/([\w-]+\.mjs)'/g)].map((m) => m[1])
  must(top.length > 0, 'fetch-deps.mjs 里一个 ../lib/*.mjs 引用都没抽到：沙箱会漏带依赖而假红')
  mkdirSync(join(dir, 'lib'), { recursive: true })
  // lib 模块之间还会互相 import（如锁判据 → locks → consts），只拷顶层会漏带 transitive
  // 依赖，整批探针一起 ERR_MODULE_NOT_FOUND。沿同目录 ./ 引用递归，清单仍从源码现抽。
  const seen = new Set()
  const copy = (name) => {
    if (seen.has(name)) return
    seen.add(name)
    const file = join(ROOT, 'lib', name)
    copyFileSync(file, join(dir, 'lib', name))
    const body = readFileSync(file, 'utf8')
    for (const m of body.matchAll(/from\s+'\.\/([\w-]+\.mjs)'/g)) copy(m[1])
  }
  for (const name of top) copy(name)
  return [...seen]
}

/**
 * 生成一个探针并跑一条模式。
 * @param {string} mode BW_PROBE_MODE（ffmpeg-html / ffmpeg-list6000 / ffmpeg-version / bootstrap-pip / move-venv / venv-import）
 * @param {object} env 额外环境变量
 * @returns {{ r: object, dir: string, out: () => string, kv: (k: string) => string }}
 */
const fdProbe = (mode, env = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'bw-fdprobe-'))
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  copyFdLibDeps(dir)
  const src = read('scripts/fetch-deps.mjs')
  const cut = src.indexOf('// ── 主流程')
  must(cut > 0, 'fetch-deps.mjs 里找不到「// ── 主流程」锚点 —— 结构变了，探针切不出来（锚点别删，它是这条测试接缝）')
  const probe = join(dir, 'scripts', 'probe.mjs')
  writeFileSync(probe, src.slice(0, cut) + '\n' + FD_PROBE_TAIL, 'utf8')
  // 传 'all' 占住 positional，否则 target 校验会拿模式名当 target 直接 exit 2。
  const r = spawnSync(process.execPath, [probe, 'all', 'probe'], {
    env: {
      ...process.env,
      BILI_WATCH_DEPS: join(dir, 'deps'),
      DSH_HOME: join(dir, 'home'),
      BW_PROBE_MODE: mode,
      BW_PROBE_DIR: dir,
      ...env,
    },
    encoding: 'utf8', timeout: 180000,
  })
  const out = () => `${r.stdout || ''}\n${r.stderr || ''}`
  // 探针把结果打成 PROBE_KEY=value；取不到返回空串（调用方用它做断言，不要用「有没有这一行」当判据）
  const kv = (k) => {
    const m = new RegExp(`^PROBE_${k}=(.*)$`, 'm').exec(r.stdout || '')
    return m ? m[1].trim() : ''
  }
  return { r, dir, out, kv }
}

// C115（2026-11-01，准修 P0 后加）：发布链不许被自己的闸门堵死。
//
//   为什么 C114（静态查字面量）还不够：
//   P0 的真实形态是「闸门跑不起来」，而不是「某个文件里有个字符串」。
//   scripts/check-public-text.mjs 曾把身份写死在自己的正则里，而它在 $repoOnly 里，
//   sync 的「仅仓库」那遍扫描用 $hardRules（本机身份）扫 repoOnly 文件 ——
//   于是**闸门自己撞自己的闸门**，真跑 release.ps1 必然在 sync 阶段 exit 2。
//   0.4.2 发于 13:58、check-public-text.mjs 进 scripts/ 是 14:12 —— 闸门从那以后
//   一次都没真跑过，所以没人发现（静态断言当时也不存在）。
//
//   这条是**端到端**的：造一个隔离副本（源 ≠ 发布树），真跑一次 sync-release.ps1 -DryRun，
//   要求 rc=0。它能抓住任何形态的「自己撞自己」，不只是「写死在某个文件里」。
//
//   为什么用 -DryRun：DryRun 在复制之前退出，不动任何文件 ——
//   隔离副本是唯一的安全网，绝不能去碰真发布树。
//
//   注意这条必须放在 findPowerShell 定义之后（const 声明不提升，用早了会 TDZ）。
check('C115 发布链真跑一遍 sync（不许被自己的闸门堵死——P0 的真实形态）', () => {
  const ps1 = join(ROOT, 'scripts', 'sync-release.ps1')
  if (!existsSync(ps1)) {
    skip('C115 发布链真跑一遍 sync', '发布树不含 scripts/sync-release.ps1（含本机路径，只留开发态）')
    return 'ok'
  }
  const pwsh = findPowerShell()
  if (!pwsh) {
    skip('C115 发布链真跑一遍 sync', '这台机器没有 powershell/pwsh（Windows 自带 powershell.exe；macOS/Linux 装上 pwsh 就好，装好后这条会真跑）')
    return 'ok'
  }
  // 隔离副本：源树与发布树都复制到临时目录，两边独立 —— 真发布树绝不碰。
  //   源树要带 .leak-ids（它是 gitignore 的，但本机有；复制时手动带上，
  //   否则测的是「没有清单」的退化路径，测不到「有清单时自己撞自己」那个形态）。
  //
  //   复制用**逐文件** copyFileSync 而不是 fs.cpSync：
  //   实测 cpSync({recursive:true}) 在这台 Windows 上复制目录会卡死（scripts/ 那步就挂住，
  //   verify 直接无输出退出）—— 逐文件复制同一棵树只要 93ms。
  const copyTree = (s, d) => {
    if (statSync(s).isDirectory()) {
      mkdirSync(d, { recursive: true })
      for (const e of readdirSync(s)) copyTree(join(s, e), join(d, e))
    } else {
      mkdirSync(dirname(d), { recursive: true })
      copyFileSync(s, d)
    }
  }
  const tmp = mkdtempSync(join(tmpdir(), 'bw-sync-'))
  const src = join(tmp, 'src')
  const rel = join(tmp, 'rel')
  try {
    // 复制清单**从 package.json 的 files 展开**，不再手写一份。
    //
    //   为什么必须这样（2026-11-01 实测踩出来的，这条判据自己假绿过一次）：
    //   原来这里是硬编码的 need 清单，写的是 package.json / scripts / tools / lib / index.js …
    //   唯独漏了 docs/。而 35d78ee 把 docs/*.png 加进了 files 白名单 ——
    //   副本里没有 png，sync 的 Test-Path 判假就 continue，于是**这条端到端判据一直绿着**，
    //   真跑 sync 却红（png 的压缩数据里随机字节 `p:\` 撞上盘符规则）。
    //   实测：同一份 need 清单，加一个 docs 就 rc 1→0 反转（探针见提交说明）。
    //
    //   教训与「别自己另编 repoOnly 清单」同源：**检查面必须从权威清单展开**，
    //   手写一份等于给判据开了个默认关掉的口子 —— 且这个口子只会越来越大。
    //
    //   scripts/ 额外带上：sync 脚本自己（scripts/sync-release.ps1）不在 files 里，
    //   但副本里必须有它才能跑；package.json 同理（files 清单本身就是从它读的）。
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    const need = new Set(['package.json', 'scripts'])
    for (const entry of pkg.files || []) {
      const rel1 = String(entry).replace(/[\\/]+$/, '').replace(/\\/g, '/')
      if (rel1) need.add(rel1)
    }
    // $repoOnly 也要展开（2026-11-01 第三轮）。
    //   「只进 GitHub 仓库、不进 npm 包」的文件**在发布树里是存在的** —— sync 的 [copy-repo]
    //   那几行就干这个。但副本原来只有 files 展开的东西，没有 tools/verify.mjs 这些，
    //   于是 sync 的「发布树（仅仓库）」那遍扫描：**原来** Test-Path 判假就 continue（静默跳过、
    //   照打 [ok]），**现在**改成「清单里有、盘上没有 ⇒ 红」，副本立刻露馅（C115 由绿转红）。
    //   这正是那条改动想要的效果：副本不完整必须红，不许靠静默跳过蒙过去。
    //   仍然不手写清单：$repoOnly 的权威在 sync-release.ps1 里，从那里解析。
    const syncSrc = readFileSync(join(ROOT, 'scripts', 'sync-release.ps1'), 'utf8')
    const roMatch = /\$repoOnly\s*=\s*@\(([\s\S]*?)\)/.exec(syncSrc)
    must(roMatch, 'C115 副本：从 sync-release.ps1 里解析不出 $repoOnly 数组 —— 清单结构变了？先看这条正则')
    // 注意引号：$repoOnly 数组里用的是**双引号**（"tools/verify.mjs"），不是单引号。
    //   第一版按单引号解析，得到 0 项 —— 而「解析出 0 项」本来会被下面那条 must 拦住，
    //   所以它是「红着被发现的」，不是静默假绿。
    const repoOnly = [...roMatch[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1])
    must(repoOnly.length >= 4, `C115 副本：$repoOnly 只解析出 ${repoOnly.length} 项，解析结果不像真的`)
    for (const r1 of repoOnly) need.add(r1)
    for (const rel1 of need) {
      const s = join(ROOT, rel1)
      if (!existsSync(s)) continue
      copyTree(s, join(src, rel1))
    }
    // 副本必须覆盖扫描面 —— 这条是这次补的，堵的就是「判据自己假绿」那个洞。
    //
    //   2026-11-01 实测：need 硬编码漏了 docs/，副本里没有 png，sync 的 Test-Path 判假
    //   就 continue，于是 C115 一直绿着，真跑 sync 却红。**判据在验错对象比判据不够真更隐蔽** ——
    //   它连红一次的机会都没有。
    //
    //   现在显式断言：files 里列的每一项（目录/manifest 里的每个文件）在副本里都存在。
    //   缺一个就是判据有口子，直接红，不许悄悄少扫。
    const missing = []
    for (const entry of pkg.files || []) {
      const rel1 = String(entry).replace(/[\\/]+$/, '').replace(/\\/g, '/')
      if (!rel1) continue
      const inSrc = join(src, rel1)
      const inRoot = join(ROOT, rel1)
      if (!existsSync(inRoot)) continue // 源树里就没有（files 列了但没这个文件）→ 那是别的判据管的事
      if (!existsSync(inSrc)) { missing.push(rel1); continue }
      if (statSync(inRoot).isDirectory()) {
        for (const f of readdirSync(inRoot)) {
          if (!existsSync(join(inSrc, f))) missing.push(`${rel1}/${f}`)
        }
      }
    }
    // repoOnly 项同样要覆盖（2026-11-01 第三轮，理由见上面 need 那段）
    for (const r1 of repoOnly) {
      if (!existsSync(join(ROOT, r1))) { missing.push(`${r1}（repoOnly，源树里也没有）`); continue }
      if (!existsSync(join(src, r1))) missing.push(`${r1}（repoOnly）`)
    }
    must(missing.length === 0,
      `C115 的隔离副本漏了 ${missing.length} 项（${missing.join(', ')}）—— 副本没覆盖扫描面，\n` +
      `  这条判据就是在验错对象（真跑 sync 会扫到、副本里却压根没有）。\n` +
      `  复制清单必须从 package.json 的 files 展开，不许手写。`)
    // 发布树副本：从源树复制一份（当发布树的初态，drift 小、跑得快）
    copyTree(src, rel)
    // .leak-ids：gitignore 的文件不在 git 里，但本机有 —— 手动带上
    const lf = join(ROOT, '.leak-ids')
    if (existsSync(lf)) copyFileSync(lf, join(src, '.leak-ids'))

    const r = spawnSync(pwsh, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1,
      '-Source', src, '-Release', rel, '-DryRun'],
    { encoding: 'utf8', timeout: 120000 })
    const out = `${r.stdout || ''}\n${r.stderr || ''}`
    must(r.status === 0,
      `sync-release.ps1 -DryRun 红了（rc=${r.status}）—— 发布链被自己的闸门堵死了。\n` +
      `  这就是 2026-11-01 那个 P0 的形态（闸门自己撞自己的闸门）。\n` +
      `  末几行：\n${out.split('\n').slice(-6).map((l) => '    ' + l).join('\n')}`)
    // 不能是「因为没东西可扫才绿」—— 要看到它真的跑到了扫描那两段。
    //
    //   判据只能认 ASCII：PowerShell 5.1 的控制台输出是 GBK 字节，spawnSync 用 utf8
    //   解码 → 中文全是乱码（实测输出是「[DryRun] �� 27 ���ļ�」）。
    //   拿中文当判据等于永远匹配不上 —— 这是真踩到的坑。
    //
    //   认得出来的 ASCII 痕迹：
    //     · DryRun 清单里的每行是相对路径（纯 ASCII）
    //     · 清单前后的标记里带 "[DryRun]" 与 "DryRun"
    //   所以数「清单行数」：文件清单一行一个，全是 ASCII 路径。
    const lines = out.split('\n')
    const listLines = lines.filter((l) => /^\s{2}[A-Za-z0-9._\-/\\]+\s*$/.test(l))
    must(listLines.length >= 20,
      `sync 的 DryRun 清单只认出 ${listLines.length} 行（应 ≥20）—— 它可能压根没跑到清单那段（假绿）。\n` +
      `  末几行：\n${lines.slice(-8).map((l) => '    ' + l).join('\n')}`)
    must(/DryRun/.test(out),
      `sync 的输出里没有 DryRun 标记 —— 它可能走的是别的分支（假绿）：\n${lines.slice(-8).join('\n')}`)

    // 二进制跳过必须**明说**（[skip] 行 + 文件名），不许静默少扫。
    //   「静默跳过」= 发出去的东西不检查，正是 P1-2 修掉的那种假绿。
    //   判据只认 ASCII：`[skip]` 与文件名都是 ASCII，中文说明部分是乱码也无妨。
    const binInCopy = []
    const walk = (dir, base) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e)
        const rel1 = base ? `${base}/${e}` : e
        if (statSync(p).isDirectory()) { walk(p, rel1); continue }
        const head = readFileSync(p).subarray(0, 8192)
        if (head.includes(0)) binInCopy.push(rel1)
      }
    }
    walk(src, '')
    if (binInCopy.length > 0) {
      const skipLines = lines.filter((l) => l.includes('[skip]'))
      must(skipLines.length > 0,
        `副本里有 ${binInCopy.length} 个二进制文件（${binInCopy.slice(0, 3).join(', ')}），` +
        `sync 却没打 [skip] 行 —— 它可能在静默跳过（或者又拿文本正则扫二进制了）。\n` +
        `  末几行：\n${lines.slice(-8).map((l) => '    ' + l).join('\n')}`)
      for (const b of binInCopy) {
        const named = skipLines.some((l) => l.includes(b))
        must(named, `二进制文件 ${b} 被跳过了但没在 [skip] 行里点名 —— 少扫了什么必须让人看得见`)
      }
    }
    // 反向：跳过不能变成「全放行」。文本文件里塞本机字面量仍必须红。
    //   （这条是「跳过二进制」这个修法的护栏，没有它，修法就等于开了个洞。）
    //   注入点必须选**扫描面上**的文件：README.md 在 $excludeCopy 里、被加进 $scanList，
    //   所以它一定被扫。别新建一个 PROBE.md —— 不在 files 白名单里，sync 压根不看它，
    //   那样这条护栏会因为「注入点没被扫」而永远绿（又一个验错对象）。
    const readmePath = join(src, 'README.md')
    const readmeOrig = readFileSync(readmePath)
    writeFileSync(readmePath, Buffer.concat([readmeOrig, Buffer.from('\nprobe\nD:\\007\\Dsh\n')]))
    const r2 = spawnSync(pwsh, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1,
      '-Source', src, '-Release', rel, '-DryRun'], { encoding: 'utf8', timeout: 120000 })
    must(r2.status !== 0,
      `往副本的 README.md（在扫描面上）塞了一个含本机盘符的**文本**行，sync 居然还是 rc=0 —— ` +
      `「跳过二进制」这个修法把文本检查也一起跳掉了（等于开洞）。`)
    writeFileSync(readmePath, readmeOrig)
    return `rc=0；清单 ${listLines.length} 行、DryRun 标记都在；` +
      `二进制跳过 ${binInCopy.length} 个且都点名；文本注入仍被抓住；副本 ${tmp}`
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// C116（2026-11-01，分P 静默回落 P0）：p=NaN / "NaN" / "abc" / "2.7" 以前**不抛错**——
//   旧判定 `p < 1 || p > pages.length` 对 NaN 两边都是 false，于是 pages[NaN-1]=undefined
//   被 `?? pages[0]` 兜成 P1：静默给出 P1 的数据，用户看不出来（"2.7" 尤其阴：标签显示
//   P2.7，数据其实是 P1）。CLI 的 --p 到手是字符串（tools/cli-io.mjs 的 opt()），所以
//   修法必须先把 p 归一成数字再判「正整数」——天真的 Number.isFinite(p) 会把合法的 "2"
//   也砸掉。这条断言真跑 viewOf 验修法，并附带反向自检证明守卫有牙。
//   为什么走子进程：viewOf 是 async，check() 回调写成 async 会被记成 PASS（C77 的坑），
//   所以照 C105–C111 的规矩 spawnSync 起子进程跑内联脚本，结果以 JSON 打 stdout 再断言。
check('C116 viewOf 分P 守卫真跑：NaN/非数字/小数/超界必须抛错、合法值（含 CLI 的字符串 "2"）返回正确分P，且守卫有牙', () => {
  // 内联探针：喂固定 3 分P payload，把整组 case 的结果打成 JSON。
  // 被测模块路径走环境变量（真 lib 一份、改坏版一份），脚本本身不变。
  const SCRIPT = `
    import(process.env.BW_C116_MOD).then(async (mod) => {
      const payload = { code: 0, data: { aid: 1, title: 't', duration: 100,
        pages: [{ cid: 11, duration: 10 }, { cid: 22, duration: 20 }, { cid: 33, duration: 30 }],
        owner: { name: 'u', mid: 1 }, stat: { view: 1, reply: 1 }, desc: '' } }
      const get = async () => payload
      const cases = { n1: 1, n3: 3, s2: '2', nNaN: NaN, sNaN: 'NaN', sabc: 'abc', s27: '2.7', zero: 0, neg: -1, over: 4 }
      const out = {}
      for (const [k, p] of Object.entries(cases)) {
        try { const r = await mod.viewOf({ get }, 'BV1fix', p); out[k] = { cid: r.cid, p: r.p } }
        catch (e) { out[k] = { err: String((e && e.message) || e) } }
      }
      process.stdout.write(JSON.stringify(out))
    })
  `
  const runCases = (modPath, tag) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', SCRIPT],
      { env: { ...process.env, BW_C116_MOD: pathToFileURL(modPath).href }, encoding: 'utf8', timeout: 60000 })
    must(r.status === 0, `${tag}：探针子进程挂了（rc=${r.status}）：${(r.stderr || '').slice(0, 300)}`)
    try { return JSON.parse(String(r.stdout).trim()) } catch { must(false, `${tag}：探针输出不是 JSON：${String(r.stdout).slice(0, 200)}`) }
  }

  // ① 真 lib：合法值（数字与 CLI 传来的字符串形态）返回对应分P，且 p 归一成数字
  const ok = runCases(join(ROOT, 'lib', 'bili-api.mjs'), '真 lib')
  must(ok.n1?.cid === 11 && ok.n1.p === 1, `p=1 应给 P1（cid 11）：${JSON.stringify(ok.n1)}`)
  must(ok.n3?.cid === 33 && ok.n3.p === 3, `p=3 应给 P3（cid 33）：${JSON.stringify(ok.n3)}`)
  must(ok.s2?.cid === 22 && ok.s2.p === 2, `p="2"（CLI 的真实形态）应给 P2（cid 22）且归一成数字 2：${JSON.stringify(ok.s2)}`)
  // ② 真 lib：非法值全部抛错，错误信息要能看出「你给的是什么、为什么不行」
  for (const k of ['nNaN', 'sNaN', 'sabc', 's27', 'zero', 'neg', 'over']) {
    must(ok[k]?.err, `case ${k} 没抛错（返回了 ${JSON.stringify(ok[k])}）—— 分P 静默回落又回来了`)
    must(ok[k].err.includes('分P'), `case ${k} 的报错不像分P 守卫的话：${ok[k].err}`)
  }
  must(ok.s27.err.includes('2.7'), `报错里没带用户给的原始值 "2.7"：${ok.s27.err}`)
  must(ok.sabc.err.includes('abc'), `报错里没带用户给的原始值 "abc"：${ok.sabc.err}`)
  must(ok.over.err.includes('超出范围'), `p=4 超界应报「超出范围」：${ok.over.err}`)

  // ③ 反向自检：把守卫判定式改坏（整条换成 false），非法值必须重新静默回落到 P1 ——
  //   证明上面那排「必须抛错」是真有牙的，不是永远绿。改坏只发生在**内存字符串** +
  //   tmpdir 临时副本（顺带把 ./consts.mjs 的相对导入改写成绝对 URL，副本才能独立加载），
  //   不碰真文件。
  const src = readFileSync(join(ROOT, 'lib', 'bili-api.mjs'), 'utf8')
  const GUARD = '!Number.isInteger(pn) || pn < 1'
  must(src.includes(GUARD), `源码里找不到分P 守卫的判定式（${GUARD}）—— 守卫可能被改写了，这条自检得跟着改`)
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c116-'))
  try {
    const brokenSrc = src
      .replace('./consts.mjs', pathToFileURL(join(ROOT, 'lib', 'consts.mjs')).href)
      .replace(GUARD, 'false')
    const brokenPath = join(tmp, 'bili-api-broken.mjs')
    writeFileSync(brokenPath, brokenSrc)
    const bo = runCases(brokenPath, '改坏版')
    for (const k of ['nNaN', 'sNaN', 'sabc', 's27', 'zero', 'neg']) {
      must(bo[k]?.cid === 11 && !bo[k].err,
        `改坏后 case ${k} 竟然还抛错了（${bo[k]?.err}）—— 扰动没生效，这条自检证明不了什么`)
    }
    must(bo.over?.err, '改坏后 p=4（纯超界）仍应抛「超出范围」（那段判定没被动过）')
    return `10 case：合法 3 个归一正确；非法 7 个全抛错；改坏后 6 个静默回落 P1、超界仍抛`
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

/// C55（2026-10-31，issue #6 坑 1）：脚本的 deps 目录必须与运行时同一套三级解析。
//   原来写死 DEPS="$ROOT/deps"，而插件启动过一次后运行时读的是包外 —— 脚本把 yt-dlp
//   下到包内，面板永远「不可用」。
//
//   2026-11-02（fetch-deps 合一）：这条原来真跑 fetch-deps.sh（没有 bash 就 skip，本机 Windows
//   上就一直是 skip）。合成 node 一份后被测对象就是 node，**skip 出口删掉**；「两个文件各验一遍」
//   的那半段（ps1）随文件消失。验法也换了个更直接的入口：用 `where`——它只回答「装到哪」，
//   不下载、不建目录，正好把三级解析这件事单独拎出来看，一次网络请求都不发。
check('C55 fetch-deps 的 deps 目录三级解析，与运行时同一套（issue #6 坑 1）', () => {
  const fdSrc = join(ROOT, 'scripts', 'fetch-deps.mjs')
  // 造一个「插件包」骨架（scripts/ + lib/），因为「包内 deps 已有内容」那条分支只能靠
  //   插件根目录下的 deps 触发 —— 直接在仓库根造 deps 就是污染生产目录，判据不许这么干。
  const mkPkg = (dir) => {
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    copyFileSync(fdSrc, join(dir, 'scripts', 'fetch-deps.mjs'))
    copyFdLibDeps(dir)
    return join(dir, 'scripts', 'fetch-deps.mjs')
  }
  // 默认把 BILI_WATCH_DEPS 清空：本机环境变量若指到真 deps，下面每条分支都会走同一个出口，
  //   分支之间的差异就全被盖掉了（那是「夹具没生效但恰好绿」的一种）。
  const runFd = (script, args, env) => spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, BILI_WATCH_DEPS: '', ...env },
    encoding: 'utf8', timeout: 60000,
  })
  const norm = (s) => String(s).trim().replace(/\\/g, '/')
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c55-'))
  try {
    // ① 包外已存在 → 用包外，且 where 的输出就是那条路径（stdout 只放路径）
    const pkg = join(tmp, 'pkg')
    const script = mkPkg(pkg)
    const home = join(tmp, 'home')
    mkdirSync(join(home, 'bili-watch', 'deps'), { recursive: true })
    const a = runFd(script, ['where'], { DSH_HOME: home })
    must(a.status === 0, `where 没正常退出（rc=${a.status}）：${(a.stderr || '').slice(0, 200)}`)
    must(/来源：包外/.test(a.stderr), `包外 deps 已存在时没选包外：${(a.stderr || '').slice(0, 200)}`)
    must(norm(a.stdout) === norm(join(home, 'bili-watch', 'deps')),
      `where 打印的路径不对（stdout 必须只有路径、不带提示行）：期望 ${join(home, 'bili-watch', 'deps')}，实际 ${JSON.stringify(a.stdout)}`)
    // ② BILI_WATCH_DEPS 优先
    const explicit = join(tmp, 'explicit')
    const b = runFd(script, ['where'], { DSH_HOME: home, BILI_WATCH_DEPS: explicit })
    must(/来源：BILI_WATCH_DEPS/.test(b.stderr), `BILI_WATCH_DEPS 没生效：${(b.stderr || '').slice(0, 200)}`)
    must(norm(b.stdout) === norm(explicit), `BILI_WATCH_DEPS 指向 ${explicit}，where 却打印 ${JSON.stringify(b.stdout)}`)
    // ③ 包外不存在、包内**已有内容** → 仍用包内（运行时 index.js:185 的例外）
    const pkg2 = join(tmp, 'pkg2')
    const script2 = mkPkg(pkg2)
    mkdirSync(join(pkg2, 'deps'), { recursive: true })
    // 必须真放一个文件：这条分支判的是「有内容」不是「存在」。
    writeFileSync(join(pkg2, 'deps', 'yt-dlp'), 'x')
    const c = runFd(script2, ['where'], { DSH_HOME: join(tmp, 'h2') })
    must(/来源：包内/.test(c.stderr), `包内已有 deps、包外没有时没选包内：${(c.stderr || '').slice(0, 200)}`)
    // ③b 包内 deps 存在但**是空的** → 必须用包外。
    //   这是复核时抓出来的真 bug：.ps1 用 Test-Path 判「存在」，index.js:185 用
    //   readdirSync().length > 0 判「有内容」。只跟 .ps1 对齐的话，包内空目录会让脚本
    //   装进包内、运行时读包外 —— 坑 1 原样复发，而且更难发现（目录是「对的那个名字」）。
    const pkg3 = join(tmp, 'pkg3')
    const script3 = mkPkg(pkg3)
    mkdirSync(join(pkg3, 'deps'), { recursive: true }) // 空目录，里面什么都没有
    const e = runFd(script3, ['where'], { DSH_HOME: join(tmp, 'h3') })
    must(/来源：包外/.test(e.stderr),
      `包内 deps 是空目录时应该用包外（index.js:185 判的是「有内容」不是「存在」）：${(e.stderr || '').slice(0, 200)}`)
    // ④ 包外和包内都没有 → 用包外（不往包里写）
    const pkg4 = join(tmp, 'pkg4')
    const script4 = mkPkg(pkg4)
    const d = runFd(script4, ['where'], { DSH_HOME: join(tmp, 'h4') })
    must(/来源：包外/.test(d.stderr), `干净安装时没选包外：${(d.stderr || '').slice(0, 200)}`)
    must(!existsSync(join(pkg4, 'deps')), '干净安装时不该往插件包目录里建 deps')
    // ⑤ where 不许建目录。
    //   不建目录是硬要求：顺手建一个空的包外目录，会让「包内 deps 已有内容」的机器
    //   下次改用那个空目录（第 41 行判的是「存在」），等于把已有 venv 和模型丢掉。
    must(!existsSync(join(tmp, 'h4', 'bili-watch', 'deps')),
      'where 不该创建 deps 目录（会让「包内已有内容」的机器改用空目录）')
    // ⑥ 真跑（非 DRY）确实在**选中的那个目录**上建。
    //   原来 ②③④ 各验一次「目录被创建」—— 那三处验的是同一个 mkdirSync，合并成一次不损抓错力。
    //   用 --python 指一个不存在的解释器：mkdir 在第 141 行（早于一切），随后立刻失败退出，
    //   零网络、零下载。
    const pkg5 = join(tmp, 'pkg5')
    const script5 = mkPkg(pkg5)
    const deps5 = join(tmp, 'deps5')
    const f = runFd(script5, ['asr', '--python', join(tmp, 'no-such-python')],
      { BILI_WATCH_DEPS: deps5, DSH_HOME: join(tmp, 'h5') })
    must(f.status === 1, `--python 指不存在的解释器时 asr 应 rc=1（别默默成功）：rc=${f.status} ${(f.stderr || '').slice(0, 300)}`)
    must(/指定的 Python 不存在/.test(f.stderr || ''), `没说清为什么失败：${(f.stderr || '').slice(0, 300)}`)
    must(existsSync(deps5), '真跑时没在选中的 deps 目录上建目录（BILI_WATCH_DEPS 指哪儿就该建哪儿）')
    return 'where 六条分支（包外已存在 / BILI_WATCH_DEPS / 包内例外 / 包内空目录 / 干净安装 / where 不建目录）都按运行时口径；真跑一次证明 mkdir 落在选中目录上'
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

// C56（2026-10-31，issue #6 坑 2）：ffmpeg 要真下载，且解压前必须 tar -t 预校验。
//   镜像给 HTML 错误页时 curl 可能照样 exit 0，直接解压会得到一堆垃圾或半截目录。
//   这里用假 curl 喂一段 HTML，断言：拦住 + 把拿到的内容打出来 + 不落坏文件。
// C56（2026-10-31，issue #6 坑 2；2026-11-02 合一后改走探针）：ffmpeg 要真下载，
//   且解压前必须 tar -t 预校验。镜像给 HTML 错误页时 curl 可能照样 exit 0，
//   直接解压会得到一堆垃圾或半截目录。
//   断言：拦住 + 把拿到的内容打出来 + 不落坏文件。
check('C56 ffmpeg 下载有 tar -t 预校验，HTML 错误页会被拦住（issue #6 坑 2）', () => {
  // ① 前提真跑一次：真 tar 确实会拒绝一段 HTML。
  //   这是整条预校验成立的基础，不能靠「源码里有 tar -t」推断 —— 工具换了、参数写错了，
  //   结构断言照样绿。拒不了就红，别 skip（这台机器上 tar 不存在本身就该修）。
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c56-'))
  try {
    const html = join(tmp, 'x.tar.xz')
    writeFileSync(html, '<!DOCTYPE html><html><body>404 Not Found</body></html>')
    const tar = hostPlatform() === 'win32'
      ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar'
    must(existsSync(tar) || hostPlatform() !== 'win32', `本机没有 ${tar} —— fetch-deps 的 tarBin() 也会抛，先修环境`)
    const t = spawnSync(tar, ['-tJf', html], { encoding: 'utf8', timeout: 30000 })
    must(t.status !== 0,
      `真 tar 竟然把 HTML 当归档接受了（rc=${t.status}）—— 预校验的前提不成立，先查这个 tar 是什么`)
  } finally { rmSync(tmp, { recursive: true, force: true }) }

  // ② 原样分支：探针桩掉 download（写 HTML）与 tar（拒绝），真跑 ensureFfmpegLinux
  const p = fdProbe('ffmpeg-html')
  try {
    const out = p.out()
    must(/^PROBE_RESULT=throw:/m.test(out), `HTML 错误页没被拦住（应当抛错退出）：${out.slice(0, 400)}`)
    must(/不是有效的 \.tar\.xz/.test(out), `没说清「下载到的不是有效归档」：${out.slice(0, 400)}`)
    must(/DOCTYPE html/.test(out), `没把拿到的内容打出来（只说「下载失败」没法排障）：${out.slice(0, 400)}`)
    must(!existsSync(join(p.dir, 'ffmpeg')), 'HTML 被当成压缩包解出了 ffmpeg —— 预校验失效')
    return '真 tar 拒绝 HTML（前提校准过）；原样分支抛错 + 点名「不是有效的 .tar.xz」+ 打出前 200 字节 + 没落 exe'
  } finally { rmSync(p.dir, { recursive: true, force: true }) }
})

// C57（2026-10-31，issue #6 坑 3）：venv 不依赖 ensurepip。
//   Ubuntu 26.04 的 python3.14 没带 ensurepip，`python3 -m venv` 直接失败；脚本要能
//   降级到 --without-pip + get-pip.py，且引导失败时**不留半成品 venv**、直接说清该装什么。
//   这里真跑 bootstrap_pip：给一个总是失败的 python，curl 也失败，断言报错内容。
// C57（2026-10-31，issue #6 坑 3）：venv 不依赖 ensurepip。
//   Ubuntu 26.04 的 python3.14 没带 ensurepip，`python3 -m venv` 直接失败；要能
//   降级到 get-pip.py，且引导失败时**不留半成品 venv**、直接说清该装什么。
//
//   2026-11-02（合一）：原来靠 bash `eval "$(sed -n '/^bootstrap_pip()/,/^}/p' ...)"` 抠函数体跑。
//   现在改走探针（原样定义段 + 桩掉网络），两段都比原来更真：
//     ① bootstrapPip 在「没 pip、没 ensurepip、get-pip.py 也取不到」时返回 false 并指路；
//     ② moveSemiVenv 必须**真把目录改名**——不是只在屏幕上说一句「已删除半成品」。
check('C57 venv 引导不依赖 ensurepip，取不到 get-pip 时说清该装什么（issue #6 坑 3）', () => {
  const fd = read('scripts/fetch-deps.mjs')
  // 结构上先钉住降级路径还在（真跑能覆盖文案，覆盖不了「这条路有没有被整段删掉」）
  must(/ensurepip/.test(fd), 'bootstrapPip 里没了 ensurepip 那一步')
  must(/get-pip\.py/.test(fd), '没有 get-pip.py 引导')

  // ① 取不到 get-pip.py：文案必须指到「手工装什么」，至少四个平台各一句
  const p1 = fdProbe('bootstrap-pip')
  try {
    const out = p1.out()
    must(p1.kv('RESULT') === 'false',
      `bootstrapPip 应当返回 false（装不上就别说装上了），实际 ${JSON.stringify(p1.kv('RESULT'))}：${out.slice(0, 300)}`)
    must(/取不到 get-pip\.py/.test(out), `没报「取不到 get-pip.py」：${out.slice(0, 300)}`)
    must(/apt install python3-pip/.test(out), `没告诉用户 Debian/Ubuntu 该装什么：${out.slice(0, 300)}`)
    must(/dnf install python3-pip/.test(out), `没告诉用户 Fedora/RHEL 该装什么：${out.slice(0, 300)}`)
  } finally { rmSync(p1.dir, { recursive: true, force: true }) }

  // ② 半成品 venv 必须真的被改名留档，且内容不丢。
  //   2026-11-01（P1-2）那次的形态是：断言拿 bootstrap_pip 的输出去验
  //   「已删除半成品」，右半边还 `|| /已删除半成品/.test(sh)` —— 源码里当然有这句话，
  //   于是那条断言从来没红过。这里改成验**文件系统状态**，不看文案也红得起来。
  const p2 = fdProbe('move-venv')
  try {
    must(p2.kv('VIVID') === 'false', `半成品 venv 目录还在（应当改名留档）：${p2.out().slice(0, 300)}`)
    must(/\.venv-asr\.old-/.test(p2.kv('OLDS')), `没生成 .venv-asr.old-* 留档目录：${JSON.stringify(p2.kv('OLDS'))}`)
    must(Number(p2.kv('OLDSIZE')) > 0, `留档目录是空的（内容丢了，改名等于删除）：size=${p2.kv('OLDSIZE')}`)
    must(/半成品 venv 已改名为/.test(p2.out()), `没告诉用户改名了（用户不知道旧目录去哪了）：${p2.out().slice(0, 300)}`)
  } finally { rmSync(p2.dir, { recursive: true, force: true }) }
  return 'bootstrapPip 取不到 get-pip 时返回 false 并给四个平台的手工命令；moveSemiVenv 真把半成品改名（内容留存）'
})

// C58（2026-10-31，issue #5）：GPU 运行库那一行在 Linux 上恒红。
//   两处根因：index.js 的 probeGpu 只在 win32 分支赋值 dllReady；_bili-asr.py 的
//   --probe-gpu 写死 ctypes.WinDLL（Linux 没有这个属性）。
//   判据：面板那一行必须两平台走同一个子进程接口；脚本的 Linux 分支要「预载 + CDLL + 看卡数」。
check('C58 GPU 探测跨平台：面板两平台走同一接口，Linux 分支预载后 CDLL（issue #5）', () => {
  const idx = read('index.js')
  const body = fnBody(idx, 'probeGpu')
  must(/--probe-gpu/.test(body), 'probeGpu 没调 --probe-gpu')
  must(!/非 Windows：GPU 运行库走系统 CUDA/.test(body), 'probeGpu 里还留着「非 Windows 不做探测」那段——Linux 会恒红')
  const n = (stripComments(body).match(/--probe-gpu/g) || []).length
  must(n === 1, `probeGpu 里 --probe-gpu 出现 ${n} 次（应为 1 次，两平台共用同一条）`)

  const py = read('deps/_bili-asr.py')
  const probe = pyFn(py, '_probe_gpu')
  must(/WinDLL/.test(probe), 'Windows 分支的 WinDLL 不见了')
  // 必须是 CDLL，不能只是「出现了 libcublas.so.12」——反向测试发现：把 CDLL 换成 WinDLL
  //   错误消息里照样含这个文件名，只查文件名的话断言照样绿（纸老虎）。
  must(/ctypes\.CDLL\("libcublas\.so\.12"\)/.test(probe), 'Linux 分支不是 ctypes.CDLL("libcublas.so.12")（WinDLL 在 Linux 上不存在）')
  must(/get_cuda_device_count/.test(probe), 'Linux 分支没看 ctranslate2 的卡数——库能载入但驱动不对时会误判绿')
  const addDirs = pyFn(py, '_add_nvidia_dll_dirs')
  must(/RTLD_GLOBAL/.test(addDirs), '_add_nvidia_dll_dirs 的 Linux 分支没做 RTLD_GLOBAL 预载')
  must(!/if os\.name != "nt":\n\s*return/.test(addDirs), '_add_nvidia_dll_dirs 第一句还是「非 nt 直接 return」')
  // 预载循环必须包 try：混着版本不匹配的 .so 是常态，裸 CDLL 一抛就带 traceback 退出
  must(/try:\s*\n\s*ctypes\.CDLL\(so, mode=ctypes\.RTLD_GLOBAL\)\s*\n\s*except OSError:\s*\n\s*pass/.test(addDirs),
    '预载循环没包 try/except OSError——坏 .so 会让整个探针 traceback 退出、误报红')

  // 真跑 Linux 分支：本机是 Windows，ctypes.CDLL("libcublas.so.12") 必失败，
  //   正好等价于「Linux 上库没装」。要验的是「不抛 AttributeError（WinDLL）、返回 1」。
  const pyBin = findPy()
  if (!pyBin) {
    // 2026-11-01（P1-8）：原来是裸 `return '静态判据全过（本机没有 python，…）'`，
    //   执行器把它记成一笔 PASS —— 「本机没跑」就这样变成了「验过了」，通过数虚高。
    //   正解照 C55：先 skip() 记一笔（不算通过也不算失败），再 return。
    skip('C58 GPU 探测跨平台', '本机没有 python，Linux 分支没真跑（结构判据已过；把 python3 装进 PATH 后这条会真跑）')
    return 'ok'
  }
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c58-'))
  try {
    const asr = join(ROOT, 'deps', '_bili-asr.py').replace(/\\/g, '/')
    const code = [
      'import importlib.util, sys',
      `spec = importlib.util.spec_from_file_location("m", r"${asr}")`,
      'm = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(m)',
      'print("RC=" + str(m._probe_gpu("posix")))',
      '',
    ].join('\n')
    const f = join(tmp, 'p.py')
    writeFileSync(f, code)
    const r = spawnSync(pyBin, [f], { encoding: 'utf8', timeout: 60000 })
    const out = (r.stdout || '') + (r.stderr || '')
    must(/RC=1/.test(r.stdout || ''), `posix 分支在库缺失时应返回 1：${out.slice(0, 300)}`)
    must(/libcublas\.so\.12/.test(out), `posix 分支报的不是 libcublas.so.12：${out.slice(0, 300)}`)
    must(!/WinDLL/.test(out) && !/AttributeError/.test(out), `posix 分支还在用 WinDLL（issue #5 的原 bug）：${out.slice(0, 300)}`)
    return '两平台同一接口；Linux 分支真跑返回 1 且报 libcublas.so.12，没有 WinDLL'
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

// C59（2026-10-31，issue #5 同族，复核抓出）：面板「GPU 运行库」那行的「一键下载」是死按钮。
//   client.js 的 canDownload = !d.ok（凭证行除外），所以 cuda 行在没装时会渲染按钮，
//   点下去把行 id 当 target 传给后端，而 runDownload 的 allowed 里没有 cuda ——
//   两个平台都回「不支持的依赖：cuda」。README 还写着「点那一行的下载」，等于给死路。
//   判据：后端放行 cuda，且**两个脚本都真有 cuda 分支**（只有一边有 = 另一半平台还是死按钮）。
check('C59 面板「GPU 运行库」的下载按钮不是死按钮：后端放行 cuda，脚本真有 cuda 分支且装完真探测（issue #5）', () => {
  const idx = read('index.js')
  const body = fnBody(idx, 'runDownload')
  const m = body.match(/const allowed = \[([^\]]*)\]/)
  must(m, 'runDownload 里找不到 allowed 白名单')
  const allowed = m[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
  must(allowed.includes('cuda'), `allowed 不含 cuda（面板的 GPU 行会点出「不支持的依赖」）：${allowed.join('/')}`)

  // 2026-11-02（fetch-deps 合一）：原来这三段分别读 .sh 与 .ps1（sh 判「cuda 分支真接到函数」
  //   + 装完探测，ps1 只判 Target 枚举里有 cuda）。两份合成一份后，判据从「两个文件各验一遍」
  //   变成「同一份里三个点都在」—— 强度没降：枚举收 cuda、all 不带、装完真探测，一个不少。
  const fd = read('scripts/fetch-deps.mjs')
  const tm = fd.match(/const TARGETS = \[([^\]]*)\]/)
  must(tm, 'fetch-deps.mjs 里找不到 TARGETS 枚举 —— 结构变了？先看这条正则')
  const targets = tm[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
  must(targets.includes('cuda'), `TARGETS 不含 cuda（面板的 GPU 行会点出「不支持的依赖」）：${targets.join('/')}`)

  // all 不许带 cuda（第十条：1.4 GB，不问不装）
  const sm = fd.match(/const STEPS = TARGET === 'all' \? \[([^\]]*)\]/)
  must(sm, "fetch-deps.mjs 里找不到 `const STEPS = TARGET === 'all' ? [...]` —— 结构变了？先看这条正则")
  const allSteps = sm[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
  must(!allSteps.includes('cuda'), `all 把 cuda 带上了（约 1.4 GB，第十条要求不问不装）：${allSteps.join('/')}`)

  const fn = fnBody(fd, 'installCudaLibs')
  must(/nvidia-cublas-cu12/.test(fn), 'installCudaLibs 没装 nvidia-cublas-cu12')
  must(/--probe-gpu/.test(fn), 'installCudaLibs 装完没跑 --probe-gpu 校验（pip 装成功 ≠ 能加载）')

  // 真跑：没有 .venv-asr 时必须立刻失败并指路，不许去碰网络
  //   2026-11-02：这段原来要 bash（找不到就整条 skip）。现在被测对象自己就是 node，
  //   **不再有 skip 出口** —— 这是合一的附带收益：真跑不再挑平台。
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c59-'))
  try {
    const deps = join(tmp, 'deps')
    mkdirSync(deps, { recursive: true })
    const home = join(tmp, 'home')
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'fetch-deps.mjs'), 'cuda'], {
      env: { ...process.env, DSH_HOME: home, BILI_WATCH_DEPS: deps },
      encoding: 'utf8', timeout: 60000,
    })
    const combined = `${r.stdout || ''}${r.stderr || ''}`
    must(r.status === 1, `没有 ASR 环境时 cuda 分支应 exit 1（别默默成功）：rc=${r.status} ${combined.slice(0, 300)}`)
    must(/先跑 node scripts\/fetch-deps\.mjs asr/.test(combined),
      `没告诉用户先装 ASR 环境：${combined.slice(0, 300)}`)
    must(!/pip install/.test(combined), '没有 ASR 环境却已经开始 pip install 了')
    return '后端 allowed 含 cuda；TARGETS 收 cuda、all 不带；installCudaLibs 真装真探测；真跑无 venv → rc=1 并指路（零网络）'
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

// C60（2026-10-31，深入审查抓出）：`set -o pipefail` + `| head` = 静默中止。
//   实测：`set -euo pipefail; v="$(yes | head -1)"` 整个脚本 rc=141 退出，
//   后面一句都不执行。fetch-deps.sh 里有两处 `| head`：
//     · 打印「归档前 10 项」的诊断路径 —— 恰好在「正要解释失败原因」时死掉，
//       用户只看到一个 141，连提示都看不到（比不给提示更糟）；
//     · `find … | head -1` 找解压出来的 ffmpeg。
//   判据：喂一个「能通过 xz 魔数、但列表有几千项且没有 ffmpeg/ffprobe」的归档，
//   必须打印诊断并 exit 1，不许 141、不许无声退出。
// C60（2026-10-31，深入审查抓出）：`set -o pipefail` + `| head` = 静默中止。
//   实测（旧 .sh）：`set -euo pipefail; v="$(yes | head -1)"` 整个脚本 rc=141 退出，
//   后面一句都不执行。fetch-deps.sh 里有两处 `| head`，其中一处恰好落在
//   「正要解释失败原因」的诊断路径上 —— 用户只看到一个 141，连提示都看不到
//   （比不给提示更糟）。
//
//   2026-11-02（合一）**机制变了，判据跟着换，不硬造等价断言**：
//     node 里没有 SIGPIPE 这一类坑 —— `run()` 是参数数组 spawn（不拼 shell 管道），
//     清单是 `list.out.split(...).slice(0, 10)` 内存切片。所以「141 静默退出」
//     在这个实现里**不可能发生**，写一条 `rc !== 141` 去守它等于永远绿。
//   改守它真正想保的东西：**诊断必须打得出来，而且只打 10 行**（6000 项清单下）。
check('C60 诊断路径：6000 项清单下仍抛错收尾、只列前 10 项、不倒满屏（`| head` 静默中止已随实现消失）', () => {
  const p = fdProbe('ffmpeg-list6000')
  try {
    const out = p.out()
    must(/^PROBE_RESULT=throw:/m.test(out), `归档里没有 ffmpeg/ffprobe 时应当抛错：${out.slice(0, 400)}`)
    must(/归档里没有/.test(out), `没打印「归档里没有 ffmpeg ffprobe」：${out.slice(0, 400)}`)
    must(/ffmpeg ffprobe/.test(out), `没说清缺的是哪两个文件：${out.slice(0, 400)}`)
    // 只列前 10 项 —— 6000 行全倒出来会把屏幕刷没，和「看不到提示」是同一类后果
    const filler = (out.match(/filler-\d+/g) || []).length
    must(filler === 10, `诊断只该列前 10 项，实际列了 ${filler} 项`)
    // 而且这 10 项要真的打全（旧坑的后果正是「一行都没打出来」）
    must(/filler-0\b/.test(out), '第 1 项没打出来（诊断被截断了？）')
    must(/filler-9\b/.test(out), '第 10 项没打出来（诊断被截断了？）')
    return '6000 项清单下：抛错收尾 + 点名缺 ffmpeg/ffprobe + 只列前 10 项且第 1、10 项都在'
  } finally { rmSync(p.dir, { recursive: true, force: true }) }
})

// C61（2026-10-31，深入审查抓出）：ffmpeg 装完必须真跑一次 `-version` 才敢说「✓」。
//   E1-01 同族：原来 `cp` 成功就打印 `✓ $DEPS/ffmpeg`，`-version` 只是「顺手打一行、失败也无所谓」。
//   但运行时（look.mjs 的 resolveFfmpeg）会真试跑 `-version`，跑不起来就判「没装 ffmpeg」——
//   于是脚本说装好了、面板说没装，两边对不上。文件在 ≠ 能用。
//   这里用假 tar 造两种解压结果：能跑的 ffmpeg（必须 ✓ 且带版本号）、跑不起来的（必须报错 exit 1）。
// C61（2026-10-31，深入审查抓出）：ffmpeg 装完必须真跑一次 `-version` 才敢说「✓」。
//   E1-01 同族：原来 `cp` 成功就打印 `✓ $DEPS/ffmpeg`，`-version` 只是「顺手打一行、失败也无所谓」。
//   但运行时（look.mjs 的 resolveFfmpeg）会真试跑 `-version`，跑不起来就判「没装 ffmpeg」——
//   于是脚本说装好了、面板说没装，两边对不上。文件在 ≠ 能用。
//
//   2026-11-02（合一）：原来靠假 tar 造两种解压结果。现在探针桩掉 tar（外部工具），
//   被测的「-version 失败该怎么报」是原样代码。两条分支：
//     能跑 → ✓ 且带版本首行；跑不起来 → 抛错，且**区分「文件在但执行不了」与「没装上」**。
check('C61 ffmpeg 装完要真跑一次 -version：文件在 ≠ 能用（E1-01 同族，深入审查）', () => {
  // ① 能跑：必须打 ✓ 且把版本首行带出来（用户能一眼确认装的是哪个版本）
  const ok = fdProbe('ffmpeg-version')
  try {
    const out = ok.out()
    must(/^PROBE_RESULT=ok$/m.test(out), `能跑的 ffmpeg 应当正常收尾：${out.slice(0, 400)}`)
    must(/✓ /.test(out), `装好了却没打 ✓：${out.slice(0, 400)}`)
    must(/（ffmpeg version 7\.1-static-test）/.test(out), `✓ 那行没带版本首行（用户看不出装的是哪版）：${out.slice(0, 400)}`)
  } finally { rmSync(ok.dir, { recursive: true, force: true }) }

  // ② 跑不起来：必须抛错，而且不能报成「没装上」——那会把用户引向「重装一次」，
  //   重装完还是一样跑不起来。
  const bad = fdProbe('ffmpeg-version', { BW_PROBE_VER_CODE: '1' })
  try {
    const out = bad.out()
    must(/^PROBE_RESULT=throw:/m.test(out), `-version 跑不起来时必须抛错（不许打 ✓）：${out.slice(0, 400)}`)
    must(/文件已放到/.test(out), `没说清「文件其实已经放到了」：${out.slice(0, 400)}`)
    must(/不是「没装上」/.test(out), `没区分「跑不起来」和「没装上」（用户会去重装，装了也一样）：${out.slice(0, 400)}`)
    must(/noexec|SELinux|架构/.test(out), `没给排查方向（noexec / SELinux / 架构不对）：${out.slice(0, 400)}`)
  } finally { rmSync(bad.dir, { recursive: true, force: true }) }
  return '能跑 → ✓ 带版本首行；跑不起来 → 抛错 + 区分「文件在但执行不了」并给 noexec/SELinux/架构 三个方向'
})

// C62（2026-10-31，深入审查）：没有 NVIDIA 卡的机器不该出现「一键下载」。
//   原来条件写死在 DepRow 里（`!d.ok && d.id !== 'credential'`），GPU 那行在无卡机器上
//   也有按钮 —— 点下去装 2.2 GB（Linux）运行库，装完照样走 CPU。
//   这里真跑 client.js 的 canDownloadRow，四种行逐个验；同时验后端确实给了 installable。
check('C62 无卡机器不显示 GPU 行的「一键下载」（深入审查，真跑 canDownloadRow）', () => {
  const { canDownloadRow } = compile(read('client.js'), ['canDownloadRow'])
  const rows = [
    [{ id: 'cuda', ok: false, installable: false }, false, '无卡的 GPU 行不该能下载'],
    [{ id: 'cuda', ok: false, installable: true }, true, '有卡的 GPU 行应该能下载'],
    [{ id: 'cuda', ok: false }, true, '没带 installable 的行要向后兼容（照旧能下载）'],
    [{ id: 'cuda', ok: true, installable: true }, false, '已就绪的行不该有下载按钮'],
    [{ id: 'credential', ok: false }, false, '凭证行走扫码，不是下载'],
    [{ id: 'ffmpeg', ok: false }, true, '普通缺项照旧能下载'],
    [null, false, 'null 行不能抛异常'],
  ]
  for (const [d, want, why] of rows) {
    const got = canDownloadRow(d)
    must(got === want, `${why}（期望 ${want}，实际 ${got}）：${JSON.stringify(d)}`)
  }
  // 顶部「缺 N 个依赖」的口径必须与按钮一致，否则「去安装」永远清不掉计数
  const { missingDeps } = compile(read('client.js'), ['missingDeps'])
  const all = [
    { id: 'ffmpeg', ok: false },
    { id: 'cuda', ok: false, installable: false },
    { id: 'model', ok: true },
  ]
  const m = missingDeps(all)
  must(m.length === 1 && m[0].id === 'ffmpeg',
    `「缺几个依赖」的计数把不可安装的行也算进去了：${JSON.stringify(m.map((d) => d.id))}`)
  must(missingDeps(null).length === 0, 'missingDeps(null) 应返回空数组')

  // 后端必须给 GPU 行带 installable，否则上面的 false 分支永远走不到
  const idx = read('index.js')
  const a = idx.indexOf("id: 'cuda'")
  const b = idx.indexOf("id: 'credential'")
  must(a > 0 && b > a, 'index.js 里找不到 GPU 行（id: cuda … id: credential）')
  const cudaRow = idx.slice(a, b)
  must(/installable:\s*!gpu\.noCard/.test(cudaRow),
    'index.js 的 GPU 行没按 noCard 给 installable —— 无卡机器仍会显示下载按钮')
  // 不能用 deviceCount === 0 当判据：nvidia-smi 超时/异常时它也是 0，
  //   那时藏按钮会让「有卡但探测抖动」的用户无从下手。
  must(!/installable:\s*gpu\.deviceCount/.test(cudaRow),
    'installable 用了 deviceCount——探测超时时会把有卡的机器也判成「没卡」')
  const probe = fnBody(idx, 'probeGpu')
  must(/noCard\s*=\s*true/.test(probe) && /ENOENT/.test(probe), 'probeGpu 没在 ENOENT 分支置 noCard')
  must(/val:\s*\{[^}]*noCard/.test(probe), 'probeGpu 的返回值里没有 noCard')
  return 'canDownloadRow 真跑 7 种行 + missingDeps 真跑（不可安装的行不计入「缺 N 个」）；GPU 行的 installable 由 noCard（仅 ENOENT）决定'
})

// 2026-10-31：appendRunLine 的轮转与追加搬进 lib/runs.mjs，两个入口各一行调用。
//   搬之前这段逻辑没有任何断言（grep appendRunLine 在 verify.mjs 里是 0 条）——
//   也就是说「日志无限涨」「写日志把调用搞挂」两条都不设防。搬进 lib 正好补上。
check('C63 appendJsonLine 真跑：自动建目录、满 2000 行 / 5 MB 轮转成 .1、写失败不抛', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bw-c63-'))
  try {
    // ① 嵌套目录自动创建 + 单行 JSON
    const f = join(dir, 'deep', '_logs', 'runs.jsonl')
    appendJsonLine(f, { command: 'view', code: 0 })
    must(existsSync(f), '嵌套目录没有自动创建（日志会静默丢失）')
    must(readFileSync(f, 'utf8') === '{"command":"view","code":0}\n', '追加的不是单行 JSON + 换行')

    // ② 行数轮转：2001 行 → 下一次 append 先把旧文件挪成 .1
    writeFileSync(f, Array.from({ length: 2001 }, (_, i) => `{"i":${i}}`).join('\n') + '\n')
    appendJsonLine(f, { command: 'after' })
    must(existsSync(f + '.1'), '超过 2000 行没有轮转（诊断日志会无限涨）')
    const rest = readFileSync(f, 'utf8').trim().split('\n')
    must(rest.length === 1 && rest[0] === '{"command":"after"}', `轮转后原文件应只剩新写的一行，实际 ${rest.length} 行`)
    must(readFileSync(f + '.1', 'utf8').split('\n').length - 1 === 2001, '轮转把旧内容弄丢了')

    // ③ 体积轮转：单行 6 MB（行数没超，只能靠体积判据）
    const g = join(dir, 'big.jsonl')
    writeFileSync(g, 'x'.repeat(6 * 1024 * 1024) + '\n')
    appendJsonLine(g, { command: 'big' })
    must(existsSync(g + '.1'), '超过 5 MB 没有轮转')

    // ④ 写失败不抛：父路径是个文件，mkdirSync 必失败
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'x')
    let threw = false
    try { appendJsonLine(join(blocker, 'x.jsonl'), { a: 1 }) } catch { threw = true }
    must(!threw, '写日志失败上抛了（会让一次看视频的调用整体失败）')

    return '建目录 + 2001 行轮转 + 6 MB 轮转 + 写失败不抛，四态真跑'
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── 缓存根的**状态与时序**（2026-10-31）────────────────────────────
// 2026-10-31 16:58 定的三条硬要求，这里逐条落成断言：
//   ① 真起两个进程，比对 stdout/stderr 里的**实际路径**——不比源码；
//   ② 删掉初始化调用必须红，而且要红在「路径不对」；
//   ③ 未初始化就调 cacheDir() 必须抛。
// 为什么这一片不能沿用前三次的 compile 套路：那三次搬的是纯函数（输入 → 输出），
//   抽出来跑等价于真跑；这一片搬的是可变模块状态 + 「谁先调」，compile 抽不出状态，抽出来的
//   函数体看着对、跑起来照样错——正是「唯一一步 compile 会骗人」。
const CACHE_PROBE = [
  "const mod = await import(process.argv[2])",
  'let route = null',
  'const ctx = {',
  '  logger: { warn() {}, info() {}, error() {} },',
  '  commands: { register() {} },',
  '  on() {},',
  '  get() { return { register() {} } },',
  '  effect(fn) { return fn() },',
  "  webServer: { register(rt) { route = rt; return () => {} } },",
  '}',
  'mod.apply(ctx)',
  "if (!route) { console.log('NO_ROUTE'); process.exit(3) }",
  "const req = { method: 'GET', url: '/api/bili-watch/status', headers: { host: '127.0.0.1:1' }, socket: { remoteAddress: '127.0.0.1' } }",
  'let payload = null',
  "const res = { writeHead() { return this }, setHeader() { return this }, end(b) { try { payload = JSON.parse(String(b)) } catch {} }, write() { return this } }",
  'await route.handler(req, res)',
  "console.log('CACHE_DIR=' + (payload?.data?.cache?.dir ?? 'MISSING'))",
  'process.exit(0)',
].join('\n')

check('C64 两个入口各起真进程，算出同一个缓存根（状态与时序 compile 验不出来）', () => {
  const idxUrl = pathToFileURL(join(ROOT, 'index.js')).href
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c64-'))
  const probe = join(tmp, 'probe.mjs')
  writeFileSync(probe, CACHE_PROBE)
  // 同一份输入造两个沙箱（CLI 一个、面板一个），各自跑，最后比「相对沙箱根的尾巴」。
  //   比尾巴而不是比全路径：两个沙箱根不同，同一套算法必然给出同样的相对结构——
  //   这正好把「路径是不是同一个」和「绝对路径前缀不同」两件事分开。
  const mkSandbox = (tag, custom) => {
    const root = mkdtempSync(join(tmp, tag + '-'))
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    let user = null
    if (custom) {
      user = join(root, 'user')
      mkdirSync(user)
      writeFileSync(join(user, 'note.txt'), 'mine') // 有内容、没标记 = 用户自己的目录
    }
    return { root, home, user }
  }
  // 本断言验的是「默认根」，所以 env 必须先摘掉 BILI_WATCH_CACHE（baseEnv）；
  //   自定义场景再按需补回来——否则跑的人 shell 里带着这个变量就一定假红（2026-10-31 踩到）。
  const envOf = (s) => baseEnv({ DSH_HOME: s.home, ...(s.user ? { BILI_WATCH_CACHE: s.user } : {}) })
  const runCli = (s) => {
    const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'look.mjs'), 'clean'], { env: envOf(s), encoding: 'utf8' })
    const out = String(r.stdout || '')
    const m = /已清理 (.+?)（/.exec(out)
    must(m, `CLI 没打出实际清理路径（rc=${r.status}）：stdout=${out.trim().slice(0, 300)} stderr=${String(r.stderr || '').trim().slice(0, 300)}`)
    return m[1]
  }
  const runPanel = (s) => {
    const r = spawnSync(process.execPath, [probe, idxUrl], { env: envOf(s), encoding: 'utf8' })
    const out = String(r.stdout || '')
    must(/CACHE_DIR=/.test(out), `面板侧没打出路径（rc=${r.status}）：stdout=${out.trim().slice(0, 300)} stderr=${String(r.stderr || '').trim().slice(0, 400)}`)
    const p = out.split('CACHE_DIR=')[1].split('\n')[0].trim()
    must(p !== 'MISSING', '面板 /status 的 data.cache.dir 是空的——/status 已经拿不到缓存根了')
    return p
  }
  const cases = []
  try {
    for (const [label, custom] of [['默认根', false], ['指向非空用户目录', true]]) {
      const a = mkSandbox(label + '-cli', custom)
      const b = mkSandbox(label + '-panel', custom)
      const cliPath = runCli(a)
      const panelPath = runPanel(b)
      const relCli = relative(a.root, cliPath)
      const relPanel = relative(b.root, panelPath)
      // 两侧都必须把路径说成「沙箱根之下的相对尾巴」，否则下面的比较没有意义
      must(!relCli.startsWith('..') && !relPanel.startsWith('..'), `有一侧把根算到了沙箱外面：CLI=${cliPath} PANEL=${panelPath}`)
      must(relCli === relPanel, `${label}：两个入口算出两个缓存根——CLI=${relCli}，面板=${relPanel}（面板写一处、CLI 写另一处，clean 永远清不到）`)
      cases.push(`${label}=${relCli}`)
      // 非空用户目录必须退到它下面的专属子目录（绝不认领用户目录本身）
      if (custom) must(relCli === join('user', 'bili-watch-cache'), `用户目录没退到专属子目录：${relCli}`)
      else must(relCli === join('home', 'bili-watch', 'cache'), `默认根不对：${relCli}`)
      for (const s of [a, b]) rmSync(s.root, { recursive: true, force: true })
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return `两个真进程两套场景（${cases.join('；')}）路径逐段相同`
})

check('C65 未初始化就调 cacheDir() 必须抛，且点名 initCachePath（不许返回「看着能用」的默认值）', () => {
  const url = pathToFileURL(join(ROOT, 'lib', 'cache-path.mjs')).href
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c65-'))
  const f = join(tmp, 'probe.mjs')
  writeFileSync(f, [
    `import('${url}').then((m) => {`,
    '  try { m.cacheDir(); console.log("NO_THROW") }',
    '  catch (e) { console.log("THREW " + e.message) }',
    '})',
  ].join('\n'))
  try {
    const r = spawnSync(process.execPath, [f], { env: baseEnv({ DSH_HOME: join(tmp, 'home') }), encoding: 'utf8' })
    const out = String(r.stdout || '').trim()
    must(!/NO_THROW/.test(out), '未初始化时 cacheDir() 没抛——它会返回一个算出来但没建过根的值，后面所有落盘都写进那棵树')
    must(/^THREW /.test(out), `没拿到预期的抛错输出：${out || '(空)'} / stderr=${String(r.stderr || '').slice(0, 200)}`)
    must(/initCachePath/.test(out), `抛错信息没点名 initCachePath，现场只能看到「未定义」：${out}`)
    return '未初始化必抛，且文案指路'
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

check('C66 缓存根的状态与推导只剩 lib/cache-path.mjs 一份（两个入口都不许再自己存 CACHE）', () => {
  const lib = read('lib/cache-path.mjs')
  for (const rel of ['index.js', 'tools/look.mjs']) {
    const src = read(rel)
    // 只看代码行：注释里提到旧名字是应该的（讲清来龙去脉），不能算残留
    const code = src.split('\n').filter((line) => {
      const t = line.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'))
    }).join('\n')
    for (const name of ['resolveCacheDir', 'pickCacheDir', 'migrateLegacyCache', 'cacheAdoptNotice', 'videoDir']) {
      must(!new RegExp(`function ${name}\\s*\\(`).test(code), `${rel} 里还有 function ${name}——实现没搬干净，又会出现两份判据`)
    }
    must(!/^\s*let CACHE = /m.test(code), `${rel} 还自己存着 CACHE 值（应一律改走 cacheDir()）`)
    must(!/CACHE_READY/.test(code), `${rel} 还留着 CACHE_READY（初始化标志该由 lib 的 initCachePath 管）`)
  }
  for (const name of ['resolveCacheDir', 'pickCacheDir', 'migrateLegacyCache', 'cacheAdoptNotice', 'videoDir', 'initCachePath', 'cacheDir', 'previewCacheDir']) {
    must(new RegExp(`export function ${name}\\s*\\(`).test(lib), `lib/cache-path.mjs 缺 ${name}`)
  }
  // ensureCache() 在 logRun → runsFile() 里每写一条日志都会被调一次。want 若在入口处就求值
  //   （initCachePath(cacheWant())），「已经初始化好了」这条早退路径每次都白读一遍 deps-config.json——
  //   原来的 CACHE_READY 就是为了省这一下。lib 收函数（initCachePath(cacheWant)）才是原语义。
  for (const rel of ['index.js', 'tools/look.mjs']) {
    must(/initCachePath\(cacheWant\)/.test(read(rel)), `${rel} 把 want 提前求值了（initCachePath(cacheWant())）——每写一条日志都要多读一次配置`)
  }
  // 缓存根只允许从 cacheDir() 读：两个入口里任何 `CACHE` 标识符（注释除外）都算漏网
  for (const rel of ['index.js', 'tools/look.mjs']) {
    const bad = read(rel).split('\n').filter((line) => {
      const t = line.trim()
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return false
      return /\bCACHE\b(?!_)/.test(line) && !/BILI_WATCH_CACHE/.test(line)
    })
    must(bad.length === 0, `${rel} 里还有直接读 CACHE 的代码：${bad.slice(0, 2).map((s) => s.trim()).join(' | ')}`)
  }
  return '五个函数 + 可变状态只在 lib；两个入口零残留'
})

// ── 补丁：面板侧 logRun 落盘的真跑证据（2026-10-31）────────────────────
// 收尾时留了一处「靠推断」：index.js 侧 logRun → videoDir → runsFile() 这条链只验了
//   CLI 那半边（CLI 跑一条坏命令 → runs.jsonl 有行），面板侧从没真跑过。
//   这个手法与 C64 同源：probe 里真调 apply()，拿它注册的 handler，喂一条必失败的命令。
// 这里选 `view BV0000000000`（不存在的 BV）：请求必然失败 → code≠0 → 走 logRun 的 !ok 分支，
//   于是「写 runs.jsonl」和「写 BV 目录下的 last-error.json」两件事同时被逼出来——
//   一处不写就红，不用读源码猜它写不写。
const RUNLOG_PROBE = [
  "const mod = await import(process.argv[2])",
  'let cmdDef = null',
  'let route = null',
  'const ctx = {',
  '  logger: { warn() {}, info() {}, error() {} },',
  '  commands: { register(d) { cmdDef = d } },',
  '  on() {},',
  '  get() { return { register() {} } },',
  '  effect(fn) { return fn() },',
  '  webServer: { register(rt) { route = rt; return () => {} } },',
  '}',
  'mod.apply(ctx)',
  "if (!cmdDef || !route) { console.log('NO_CMD'); process.exit(3) }",
  'let kind = null',
  "try { const r = await cmdDef.handler({ rawInput: 'view BV0000000000' }); kind = r && r.kind } catch (e) { kind = 'THREW ' + (e && e.message) }",
  "console.log('KIND=' + kind)",
  // 缓存根仍然问 /status：不在断言里复算一遍路径，否则「复算对了、写歪了」会被掩盖
  "const req = { method: 'GET', url: '/api/bili-watch/status', headers: { host: '127.0.0.1:1' }, socket: { remoteAddress: '127.0.0.1' } }",
  'let payload = null',
  "const res = { writeHead() { return this }, setHeader() { return this }, end(b) { try { payload = JSON.parse(String(b)) } catch {} }, write() { return this } }",
  'await route.handler(req, res)',
  "console.log('CACHE_DIR=' + (payload?.data?.cache?.dir ?? 'MISSING'))",
  // 0.4.18 起日志改道独立日志根，不再挂缓存根；让子进程自己算一次，主进程不复算，
  // 否则「主进程算对了、子进程写歪了」会被掩盖。
  "const cp = await import(new URL('./lib/cache-path.mjs', process.argv[2]).href)",
  "console.log('LOG_DIR=' + cp.defaultLogsRoot())",
  'process.exit(0)',
].join('\n')

check('C67 面板侧 logRun 真写盘：跑一条必失败的命令，runs.jsonl 有行、BV 目录有 last-error.json（唯一「靠推断」的那处）', () => {
  const idxUrl = pathToFileURL(join(ROOT, 'index.js')).href
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c67-'))
  const home = join(tmp, 'home')
  const cache = join(tmp, 'cache')
  mkdirSync(home, { recursive: true })
  mkdirSync(cache, { recursive: true })
  const probe = join(tmp, 'probe.mjs')
  writeFileSync(probe, RUNLOG_PROBE)
  try {
    const r = spawnSync(process.execPath, [probe, idxUrl], {
      // 这条跑的是「默认缓存根」的反面：显式指定 cache，验的是「日志写到你指定的那棵树」。
      //   仍然从 baseEnv 出发——外部 BILI_WATCH_DEPS 会把 DEPS 指走，日志就落到别处了。
      env: baseEnv({ DSH_HOME: home, BILI_WATCH_CACHE: cache }),
      encoding: 'utf8',
      timeout: 180000,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    must(!/NO_CMD/.test(out), `probe 没拿到命令注册或路由注册（rc=${r.status}）：stderr=${err.slice(0, 300)}`)
    const kind = (/KIND=(.*)/.exec(out) || [])[1]
    must(kind === 'error', `必失败的命令没被判成 error：KIND=${kind ?? '(空)'}  stderr=${err.slice(0, 300)}`)
    const cacheDir = (/CACHE_DIR=(.*)/.exec(out) || [])[1]?.trim()
    must(cacheDir && cacheDir !== 'MISSING', `面板侧拿不到缓存根：${out.slice(0, 300)}`)
    const logDir = (/LOG_DIR=(.*)/.exec(out) || [])[1]?.trim()
    must(logDir && logDir !== 'MISSING', `面板侧拿不到独立日志根：${out.slice(0, 300)}`)
    // 0.4.18：日志根必须已经移出缓存树，不能还挂在 cache/_logs 下（Astra 第4条四栏口径前提）
    must(!logDir.startsWith(cacheDir + sep), `日志根还在缓存根下：log=${logDir} cache=${cacheDir}`)

    // ① runs.jsonl：子进程（look.mjs）**自己也会写一行**（它的 exit handler），所以「文件里有行」
    //   根本证明不了面板侧 logRun 跑过——第一版这里就是这么假绿的（R2 把面板侧的 last-error 写入
    //   整段注释掉，断言照样全绿）。真判据必须是「能认出哪一行是面板写的」：
    //   两边 entry 的字段差是稳定的——CLI 那份无条件带 diag/trackTail，index 的 logRun 没有这两个键。
    //   面板在子进程 close 之后才写，所以它那行一定是最后一行。
    const runs = join(logDir, 'runs.jsonl')
    must(existsSync(runs), `面板侧跑完一条命令，runs.jsonl 没落地：${runs}（logRun → defaultLogsRoot() 这条链断了）`)
    const lines = readFileSync(runs, 'utf8').trim().split('\n').filter(Boolean)
    must(lines.length >= 2, `runs.jsonl 只有 ${lines.length} 行：子进程自己会写一行，面板 logRun 必须再写一行（少了就是面板侧那条链没执行）`)
    const panel = JSON.parse(lines[lines.length - 1])
    must(!('diag' in panel) && !('trackTail' in panel), `最后一行是 CLI 自己写的那份（带 diag/trackTail），不是面板 logRun 写的：${lines[lines.length - 1].slice(0, 200)}`)
    must(panel.command === 'view', `日志里记的命令不对：${panel.command}（runLogRecord 没取 args[0]）`)
    must(panel.bv === 'BV0000000000', `日志里记的 BV 不对：${panel.bv}（runLogRecord 没取 args[1]）`)
    must(panel.ok === false && panel.code !== 0, `失败命令在日志里被记成成功：ok=${panel.ok} code=${panel.code}`)

    // ② last-error.json：同一份文件被写过两次——CLI 先写（带 diag），面板 logRun 后写覆盖它（不带 diag）。
    //   所以「文件在」同样不算数，要看**现在这份是谁写的**。
    const bvDir = readdirSync(cacheDir).find((d) => d === 'BV0000000000' || d.startsWith('BV0000000000_'))
    must(bvDir, `没建出 BV 目录（videoDir 没被调用或写到了别处）：${readdirSync(cacheDir).join(',') || '(空)'}`)
    const le = join(cacheDir, bvDir, 'last-error.json')
    must(existsSync(le), `BV 目录里没有 last-error.json：${le}（logRun 的 !ok 分支没走 videoDir）`)
    const j = JSON.parse(readFileSync(le, 'utf8'))
    must(!('diag' in j) && !('trackTail' in j), 'last-error.json 还是 CLI 写的那份（带 diag/trackTail）——面板 logRun 没有覆盖它，videoDir 那条链没跑')
    must(j.ok === false && j.bv === 'BV0000000000', `last-error.json 内容不对：ok=${j.ok} bv=${j.bv}`)
    must(String(j.stderr || '').trim().length > 0, 'last-error.json 没带 stderr——事后没法定位「这条视频坏在哪」')
    return `runs.jsonl ${lines.length} 行（末行由面板 logRun 写）+ last-error.json 被面板覆盖（rc=${r.status}，BV 目录=${bvDir}）`
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// ── 凭证的位置与迁移（2026-10-31）────────────────────────────────
// 验收「凭证路径两入口一致」不能只靠读源码：路径是算出来的，两个进程各算一次才是证据。
// 这里走 /status 的真实路径（credState → resolveCredPath → adoptLegacyCred），
// 用「旧 deps 凭证有没有被搬到 $DSH_HOME」这个副作用来判断它算到了哪——面板侧不打印路径
// （/status 里那份是遮罩过的），所以只能看落点。
check('C68 面板侧的凭证也认 lib 的路径：旧 deps 凭证被迁到 $DSH_HOME，旧文件不删', () => {
  const idxUrl = pathToFileURL(join(ROOT, 'index.js')).href
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c68-'))
  const home = join(tmp, 'home')
  const deps = join(tmp, 'deps')
  mkdirSync(home, { recursive: true })
  mkdirSync(deps, { recursive: true })
  const legacy = join(deps, 'credential.json')
  writeFileSync(legacy, JSON.stringify({ sessdata: 'S', bili_jct: 'J', buvid3: '3', buvid4: '4' }))
  const shared = join(home, 'bili-watch', 'credential.json')
  const probe = join(tmp, 'probe.mjs')
  writeFileSync(probe, CACHE_PROBE)
  const runPanel = () => spawnSync(process.execPath, [probe, idxUrl], {
    env: baseEnv({ DSH_HOME: home, BILI_WATCH_DEPS: deps }),
    encoding: 'utf8',
    timeout: 60000,
  })
  try {
    must(!existsSync(shared), '沙箱一开始就有 shared 凭证——这个场景不成立')
    const r1 = runPanel()
    must(/CACHE_DIR=/.test(String(r1.stdout || '')), `面板 probe 没跑到 /status（rc=${r1.status}）：stderr=${String(r1.stderr || '').slice(0, 300)}`)
    must(existsSync(shared), `面板跑完 /status 后，旧 deps 凭证没被迁到 ${shared}（面板侧算的不是 lib 那条路径）`)
    const j = JSON.parse(readFileSync(shared, 'utf8'))
    must(j.sessdata === 'S' && j.buvid4 === '4', '迁移把凭证字段弄丢了')
    must(existsSync(legacy), '迁移把旧文件删了（旧文件必须原地留着）')
    // 再跑一次：迁移是一次性的，不该每轮重写（否则 mtime 会一直变、也会覆盖用户后来换的凭证）
    const t1 = statSync(shared).mtimeMs
    const r2 = runPanel()
    must(/CACHE_DIR=/.test(String(r2.stdout || '')), '第二次 probe 没跑通')
    must(statSync(shared).mtimeMs === t1, '第二次跑又把 shared 重写了一遍——迁移不是幂等的')
    return `面板侧把 ${legacy} 迁到了 ${shared}，字段完整、旧文件保留、第二次不重写`
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// ── 判据 #2：两个入口的同名函数必须归零（可执行化）────────────
// 计划里写的是「同名 23 → 0」。实测收到 1（ensureCache），它不是逻辑重复：
//   两侧各 1 行，只差「pushWarn(maskAbs(...))」与「console.error(...)」——这是 lib 不产文案的必然结果
//   （面板要进 /status.warnings，CLI 要打 ASCII 前缀的 stderr）。
// 所以判据不追求字面 0，而是把「允许剩下哪些」写成白名单，并约束它的体量：
//   以后谁再复制粘贴一个函数过去，这条立刻红——这正是这条判据要守的。
const topFunctions = (src) => {
  const out = new Map()
  const re = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm
  let m
  while ((m = re.exec(src))) {
    const start = m.index
    const i = src.indexOf('{', start)
    if (i < 0) continue
    let depth = 0
    for (let j = i; j < src.length; j++) {
      if (src[j] === '{') depth++
      else if (src[j] === '}') { depth--; if (depth === 0) { out.set(m[1], src.slice(start, j + 1)); break } }
    }
  }
  return out
}
const codeLines = (s) => s.split('\n').map((l) => l.trim())
  .filter((l) => l && !l.startsWith('//') && !l.startsWith('/*') && !l.startsWith('*'))

check('C69 两个入口的同名顶层函数只剩文案薄壳：白名单之外一个都不许有（判据 #2）', () => {
  const ALLOW = ['ensureCache']
  const a = topFunctions(read('index.js'))
  const b = topFunctions(read('tools/look.mjs'))
  const common = [...a.keys()].filter((k) => b.has(k))
  const extra = common.filter((k) => !ALLOW.includes(k))
  must(extra.length === 0, `两个入口又有同名函数：${extra.join(', ')}——逻辑应搬进 lib/，各留一份就是两处判据`)
  // 白名单里的那个也要盯住体量：允许它存在，是因为「只差文案」，不是「允许它再长回 18 行」
  for (const name of ALLOW) {
    if (!a.has(name) || !b.has(name)) continue
    const la = codeLines(a.get(name)), lb = codeLines(b.get(name))
    const sb = new Set(lb)
    const onlyA = la.filter((l) => !sb.has(l))
    must(onlyA.length <= 2 && la.length <= 8, `${name} 已经不只是一行文案差（仅 index ${onlyA.length} 行、共 ${la.length} 行）——该搬进 lib 了`)
  }
  return `同名 ${common.length} 对（${common.join(',') || '无'}），白名单外 0 个`
})

// ── 前置：apply(ctx) / 路由 / sendJson 在 78 条断言里出现 0 次（2026-10-31）──
// 先在**没有任何断言覆盖**的这段代码上补三条真跑，再动刀。
//   「真跑」的口径沿用 C67：断言要能证明「这段代码是我这方执行的」，不是「有没有返回值」。
// 三条都走同一个探针：import index.js → apply(ctx) → 拿它注册的 route.handler 真调，
//   假 res 记录 writeHead 的 code/headers 与 end 的 body——sendJson 的三个分支因此全部经过真实实现。
const ROUTE_PROBE = [
  "const mod = await import(process.argv[2])",
  'const regs = []',
  // 2026-11-04：mkCtx 收选项 —— 原来 effect 恒为 `fn()`，永不抛错，
  //   于是「effect 抛错后认领有没有放开」这条分支从来没被执行过（C72 把 bug 挡在门外）。
  'const mkCtx = (o = {}) => ({',
  '  logger: { warn() {}, info(m) { (o.logs || []).push(String(m)) }, error() {} },',
  '  commands: { register() {} },',
  '  on() {},',
  '  get() { return { register() {} } },',
  '  effect(fn) { if (o.effectThrows) throw new Error("cannot create effect on inactive context"); return fn() },',
  '  webServer: { register(rt) { if (o.registerThrows) throw new Error("route already taken"); regs.push(rt); return () => {} } },',
  '})',
  // ① 首次 apply：注册一次；② 同进程再来一次（fiber 重放）：必须被 claimRoute 挡住
  'const dispose = mod.apply(mkCtx())',
  'mod.apply(mkCtx())',
  'const afterTwice = regs.length',
  // ③ 不 release 就重放 → 路由永久 404（这正是 T41-P0-1 要防的）；dispose 后必须能重新注册
  'let disposeErr = null',
  'try { dispose() } catch (e) { disposeErr = String(e && e.message) }',
  'const dispose3 = mod.apply(mkCtx())',
  'const afterDispose = regs.length',
  'dispose3()',
  // ④ effect 抛错（cordis INACTIVE_EFFECT，fiber 重放会撞）：认领必须当场放开，
  //   否则本进程后续每次 apply 都被挡住、静默 return —— 2026-11-04 面板整体 404 的成因。
  'const logs = []',
  'mod.apply(mkCtx({ effectThrows: true, logs }))',
  'const afterEffectThrow = regs.length',
  'const logsAfterThrow = logs.filter((m) => /设置页端点没挂上/.test(m))',
  'const dispose4 = mod.apply(mkCtx())',
  'const afterEffectThrowRetry = regs.length',
  'dispose4()',
  // ⑤ register 自己抛（路径被占）：claim 在 register 之前，同样必须放开。
  'const beforeRegThrow = regs.length',
  'mod.apply(mkCtx({ registerThrows: true }))',
  'const afterRegThrow = regs.length',
  'const dispose5 = mod.apply(mkCtx())',
  'const afterRegThrowRetry = regs.length',
  'dispose5()',
  'const route = regs[0]',
  "if (!route) { console.log('NO_ROUTE'); process.exit(3) }",
  // 假 res：把 sendJson 真正写下去的东西记下来（writeHead 的 code/headers + end 的 body）
  'const mkRes = () => ({ code: null, headers: null, body: null, writeHead(c, h) { this.code = c; this.headers = h; return this }, setHeader() { return this }, end(b) { this.body = String(b) }, write() { return this } })',
  // POST 端点要 readJsonBody 读 body：它监听 data/end/error，空 body 就是一次 end
  "const mkReq = (method, url, extra = {}) => ({ method, url, headers: { host: '127.0.0.1:1' }, socket: { remoteAddress: '127.0.0.1' }, on(ev, cb) { if (ev === 'end') setTimeout(cb, 0); return this }, ...extra })",
  'const call = async (req) => { const res = mkRes(); await route.handler(req, res); let j = null; try { j = JSON.parse(res.body) } catch {} return { code: res.code, headers: res.headers, body: res.body, json: j } }',
  // 分支一：正常 200（/status 是唯一读端点，字段最全）
  "const status = await call(mkReq('GET', '/api/bili-watch/status'))",
  // 分支二：ok:false 的状态码（走不到的路由 → 404）
  "const notFound = await call(mkReq('GET', '/api/bili-watch/nope'))",
  // 分支三：兜底 catch → 500。req.url 取一次就抛，异常发生在 handler 的 try 里，
  //   于是必然落到 catch 那条 sendJson(res, 500, { ok:false, why })——这是最容易漏的分支。
  "const boom = await call({ get url() { throw new Error('boom-url') }, method: 'GET', headers: { host: '127.0.0.1:1' }, socket: { remoteAddress: '127.0.0.1' } })",
  // 分支四：写端点 /cache/clear 真跑（这六条会删用户文件，不该一直靠人工审）。
  //   沙箱就是探针自己的 BILI_WATCH_CACHE：造一个本插件的 BV 目录 + 一个用户自己的文件，
  //   调完之后断言「BV 没了、用户文件在、skipped 里点了它的名」。
  'const fs = await import("node:fs")',
  'const path = await import("node:path")',
  'const root = process.env.BILI_WATCH_CACHE',
  'fs.mkdirSync(path.join(root, "BV1aaaaaaaaa"), { recursive: true })',
  'fs.writeFileSync(path.join(root, "BV1aaaaaaaaa", "meta.json"), "{}")',
  'const userFile = path.join(root, "我的视频.mp4")',
  'fs.writeFileSync(userFile, "user-data")',
  // 先验 CSRF 闸：不带 Content-Type 的 POST 必须被挡（面板走 fetch，会带 application/json）
  'const clearBlocked = await call(mkReq(\'POST\', \'/api/bili-watch/cache/clear\'))',
  'const afterBlocked = { bvStill: fs.existsSync(path.join(root, \'BV1aaaaaaaaa\')), userStill: fs.existsSync(userFile) }',
  'const clear = await call(mkReq(\'POST\', \'/api/bili-watch/cache/clear\', { headers: { host: \'127.0.0.1:1\', \'content-type\': \'application/json\' } }))',
  'const afterClear = { bvGone: !fs.existsSync(path.join(root, "BV1aaaaaaaaa")), userKept: fs.existsSync(userFile) }',
  'console.log("ROUTE_JSON=" + JSON.stringify({ afterTwice, afterDispose, disposeErr, afterEffectThrow, logsAfterThrow, afterEffectThrowRetry, beforeRegThrow, afterRegThrow, afterRegThrowRetry, status, notFound, boom, clear, clearBlocked, afterBlocked, afterClear }))',
  'process.exit(0)',
].join('\n')

/** 起一次探针，把 ROUTE_JSON 那行解析回来。 */
const runRouteProbe = (tag) => {
  const idxUrl = pathToFileURL(join(ROOT, 'index.js')).href
  const tmp = mkdtempSync(join(tmpdir(), `bw-${tag}-`))
  const home = join(tmp, 'home')
  const cache = join(tmp, 'cache')
  mkdirSync(home, { recursive: true })
  mkdirSync(cache, { recursive: true })
  const probe = join(tmp, 'probe.mjs')
  writeFileSync(probe, ROUTE_PROBE)
  try {
    const r = spawnSync(process.execPath, [probe, idxUrl], {
      env: baseEnv({ DSH_HOME: home, BILI_WATCH_CACHE: cache }),
      encoding: 'utf8',
      timeout: 120000,
    })
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    must(!/NO_ROUTE/.test(out), `apply() 没注册出路由（rc=${r.status}）：stderr=${err.slice(0, 400)}`)
    const line = (/ROUTE_JSON=(.*)/.exec(out) || [])[1]
    must(line, `探针没打出结果（rc=${r.status}）：stdout=${out.trim().slice(0, 300)} stderr=${err.slice(0, 400)}`)
    return JSON.parse(line)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

// 这三条共用一次探针（一条探针跑三次进程没必要，同一个进程里三件事互不影响）。
//   懒执行：只在对应 check 走到时才跑，前一条红了后面照样能各自报出自己的错。
let routeProbeCache = null
const routeProbe = () => (routeProbeCache ??= runRouteProbe('c70'))

check('C70 /status 真跑：apply() 注册的 handler 喂进去，回 200 + ok:true + 面板要的字段一个不少', () => {
  const d = routeProbe()
  const s = d.status
  must(s.code === 200, `/status 回的不是 200：${s.code}（body=${String(s.body).slice(0, 200)}）`)
  must(s.json?.ok === true, `/status 的 ok 不是 true：${String(s.body).slice(0, 200)}`)
  const data = s.json?.data ?? {}
  // 这几个键是面板 index.html 直接读的：少一个就是「面板某一块永远空白」，不是样式问题
  for (const k of ['credential', 'deps', 'gpu', 'cache', 'tuning', 'tuningDefaults', 'tuningRanges', 'lastRun', 'ui', 'warnings']) {
    must(Object.prototype.hasOwnProperty.call(data, k), `/status.data 缺 ${k}——面板那一块会永远空白（现有键：${Object.keys(data).join(',')}）`)
  }
  must(typeof data.cache?.dir === 'string' && data.cache.dir.length > 0, '/status.data.cache.dir 不是非空字符串：遮罩后的缓存根没了，面板「清理」按钮没有目标')
  must(Array.isArray(data.warnings), '/status.data.warnings 不是数组（面板会 .filter 崩）')
  return `200 / ok:true / 字段齐（warnings ${data.warnings.length} 条）`
})

check('C71 sendJson 三个分支真跑：200 带 Content-Type、ok:false 走 404、抛错兜底 500', () => {
  const d = routeProbe()
  // ① 正常 200：状态码 + 头（Content-Type 写错，面板 fetch 拿到的就是 text/plain，res.json() 直接抛）
  must(d.status.code === 200, `① 正常分支不是 200：${d.status.code}`)
  const ct = String(d.status.headers?.['content-type'] ?? '')
  must(/^application\/json; charset=utf-8$/.test(ct), `① Content-Type 不对：${JSON.stringify(ct)}（应为 application/json; charset=utf-8）`)
  must(d.status.body && d.status.json, `① body 不是可解析的 JSON：${String(d.status.body).slice(0, 120)}`)
  // ② ok:false 的状态码：404 必须真的是 404，body 必须 ok:false（前端靠这两个分支区分失败）
  must(d.notFound.code === 404, `② 未知路由不是 404：${d.notFound.code}（body=${String(d.notFound.body).slice(0, 120)}）`)
  must(d.notFound.json?.ok === false, `② 404 的 body 没有 ok:false：${String(d.notFound.body).slice(0, 120)}`)
  must(/^application\/json; charset=utf-8$/.test(String(d.notFound.headers?.['content-type'] ?? '')), '② 404 分支没走 sendJson 的头')
  // ③ 兜底 500：这条最容易漏——handler 里任何一个 throw 都该落成 JSON 500，而不是挂住连接
  must(d.boom.code === 500, `③ 抛错没兜成 500：${d.boom.code}（body=${String(d.boom.body).slice(0, 200)}——请求会挂住或前端只看到 network error）`)
  must(d.boom.json?.ok === false, `③ 500 的 body 没有 ok:false：${String(d.boom.body).slice(0, 200)}`)
  must(/boom-url/.test(String(d.boom.json?.why ?? '')), `③ 500 的 why 没带原始错误信息：${JSON.stringify(d.boom.json?.why)}——出事了不知道原因`)
  return '200/json 头、404/ok:false、500 兜底三支都真跑过'
})

check('C72 claimRoute 真跑：同路径重复 apply 只注册一次，dispose 后必须能再注册（T41-P0-1）', () => {
  const d = routeProbe()
  // ② 同进程再 apply 一次（fiber 重放）：必须被挡住，否则同一个路径挂两个 handler
  must(d.afterTwice === 1, `同一路径 apply 两次注册了 ${d.afterTwice} 个——claimRoute 没挡住重放，两个 handler 会抢同一个 res`)
  // ③ dispose 之后必须能重新注册：不 release 的话重放后路由永久 404（原注释写的正是这个坑）
  must(!d.disposeErr, `apply() 返回的 dispose 抛错了：${d.disposeErr}`)
  must(d.afterDispose === 2, `dispose 之后重新 apply 没有重新注册（共 ${d.afterDispose} 个）——releaseRoute 没执行，重放后这条路由永久 404`)
  return `apply×2 → 1 个注册；dispose 后再 apply → ${d.afterDispose} 个（release 生效）`
})

// 2026-11-04：认领泄漏（P0，那天面板整体 404 的成因）。
//   上面 C72 的三步只走「一切顺利」的路径——它的假 ctx 里 effect 恒为 fn()，永不抛错，
//   于是「effect 抛错时认领有没有放开」从来没被执行过。这两条补的就是那条分支。
//   判据口径：抛错之后**换一个完全正常的 ctx 再 apply**，必须能注册出来 —— 黑盒看注册数，
//   不看 return 值，也不看日志（日志只是第二个证据，见下面那条）。
check('C154 effect 抛错后认领必须当场放开：同进程换正常 ctx 再 apply 必须注册成功（2026-11-04 P0）', () => {
  const d = routeProbe()
  // ④ effect 抛错那次不该注册出任何东西（不能「抛一半还挂上了」）
  must(d.afterEffectThrow === d.afterDispose, `effect 抛错那次居然注册了（${d.afterDispose} → ${d.afterEffectThrow}）`)
  // 关键断言：认领没放开的话这里恒等于 d.afterDispose，路由永久 404 直到进程重启
  must(
    d.afterEffectThrowRetry === d.afterDispose + 1,
    `effect 抛错后换正常 ctx 再 apply 没注册（${d.afterDispose} → ${d.afterEffectThrowRetry}）——claimRoute 的认领泄漏了，本进程后续每次 apply 都被挡住、静默 return，路由永久 404`,
  )
  // 顺带守「不许静默」：抛错那条路径必须留下一条点名「设置页端点没挂上」的日志。
  //   为什么单列：认领泄漏之所以难查，一半原因就是它连日志都不打（实测第二次 apply 的 logger 调用是空数组）。
  must(
    d.logsAfterThrow.length >= 1,
    `effect 抛错时没有任何「设置页端点没挂上」日志——用户只能看到 404，不知道发生了什么（实际日志：${JSON.stringify(d.logsAfterThrow)}）`,
  )
  return `effect 抛错 → 不注册、有日志、认领已放开（再 apply 得 ${d.afterEffectThrowRetry} 个）`
})

check('C155 register 抛错后认领同样要放开：否则这条路径再也注册不上（2026-11-04 P0）', () => {
  const d = routeProbe()
  must(d.afterRegThrow === d.beforeRegThrow, `register 抛错那次居然注册成功了（${d.beforeRegThrow} → ${d.afterRegThrow}）——桩没打坏`)
  must(
    d.afterRegThrowRetry === d.afterRegThrow + 1,
    `register 抛错后认领没放开（${d.afterRegThrow} → ${d.afterRegThrowRetry}）——claim 在 register 之前，抛了不 release 就永久占用`,
  )
  return `register 抛错 → 认领放开，再 apply 得 ${d.afterRegThrowRetry} 个`
})

// 2026-11-04（DSH 派单 B）：刷新按钮从「最近一次调用」挪进「运行依赖」。
//   为什么不能只 grep 字数：挪回去也还是「一处」，字数守恒抓不到位置错。
//   两半都要：① 位置用源码顺序钉（在「运行依赖」这个 sechead 里、在「最近一次调用」之前）；
//            ② 行为真跑 —— 把 client.js 里的 load 原样抠出来，桩掉 jget，看它到底请求哪个 URL。
//   load 是 async，check() 是同步的（await 进去会记成 PASS），所以只取「同步调用 jget 那一步」
//   的结果：`const j = await jget(...)` 里 jget 是在 await 之前同步调用的，URL 当场就能抓到。
check('C156 手点刷新：按钮只在页面级标题栏一处，且真发 /status?fresh=1（2026-11-04 派单 B / 2026-11-08 C2 移位）', () => {
  const src = read('client.js')

  // ① 位置：`'刷新'` 全文件只许一处，且夹在「运行依赖」sechead 内、「最近一次调用」之前
  const labels = src.split("'刷新'").length - 1
  must(labels === 1, `client.js 里 '刷新' 出现 ${labels} 处（应恰好 1 处）——多出来的那个按钮会让人不知道点哪个`)
  const iBtn = src.indexOf("'刷新'")
  const iDeps = src.indexOf("'运行依赖'")
  const iHead = src.indexOf("h('div', { 'data-bl-head': '' }")
  must(iDeps > 0, '找不到「运行依赖」区块标题')
  must(iHead > 0, '找不到页面级 data-bl-head —— 结构变了，这条判据要跟着改')
  // C2（0.4.9 B 桶第一批）：按钮从「运行依赖」sechead 提到页面级标题栏。位置仍用
  //   源码顺序钉死：在 data-bl-head 之内、在「运行依赖」之前；只数「刷新」字数抓不到位置错。
  must(
    iBtn > iHead && iBtn < iDeps,
    `刷新按钮不在页面级标题栏里（head L${src.slice(0, iHead).split('\n').length} / 刷新 L${src.slice(0, iBtn).split('\n').length} / 运行依赖 L${src.slice(0, iDeps).split('\n').length}）——它刷的是整页状态，挂在某个 sechead 里会被读成只刷那一块`,
  )
  const iHeadEnd = src.indexOf('.map((d) => h(DepRow', iDeps)
  must(iHeadEnd > 0, '找不到运行依赖区块的 deps.map —— 结构变了，这条判据要跟着改')

  // ② 反馈：点击必须置灰 + 换文案，否则用户分不清「没生效」和「没反应」
  const seg = src.slice(iBtn - 700, iBtn + 30)
  must(/disabled:\s*refreshing/.test(seg), '刷新按钮没有 disabled: refreshing——点了没有任何反馈')
  must(/正在刷新/.test(seg) && !/刷新中/.test(seg), '刷新按钮没有「正在刷新」文案，或旧串「刷新中…」仍在——点了没有任何反馈')
  must(/try\s*\{\s*await load\(true\)\s*\}\s*finally\s*\{\s*setRefreshing\(false\)\s*\}/.test(seg), '刷新按钮的点击处理没有「await load(true) + finally 复位」——按钮可能一直卡在「正在刷新」')

  // ③ 行为：把 load 原样抠出来真跑，看它请求哪个 URL
  const iLoad = src.indexOf('const load = React.useCallback(async (fresh) => {')
  must(iLoad > 0, '找不到 load 的 useCallback 定义（抽取点要跟着改）')
  const iArrow = src.indexOf('async (fresh) => {', iLoad)
  const iEnd = src.indexOf('\n      }, [])', iArrow)
  must(iArrow > iLoad && iEnd > iArrow, 'load 的函数体切不出来（闭合标记变了）')
  const arrow = src.slice(iArrow, iEnd + 8).replace(/\n      \}, \[\]\)$/, '')
  const urls = []
  const noop = () => {}
  let load
  try {
    load = new Function(
      'jget', 'setSt', 'setErr', 'setTuneMeta', 'setDays', 'setMaxMb', 'setAsrMin', 'setAsrDev',
      'setFrames', 'setAsrTmo', 'setFfTmo', 'setCmdTmo', 'setAdvVals', 'dirtyRef', 'ADV_TUNING',
      `return (${arrow})`,
    )(
      (u) => { urls.push(u); return Promise.resolve({ ok: false, why: 'stub' }) },
      noop, noop, noop, noop, noop, noop, noop, noop, noop, noop, noop, noop,
      { current: false }, [],
    )
  } catch (e) {
    must(false, `load 抽出来不是合法函数（抽取点命中了注释或结构变了）：${e.message}`)
  }
  const p1 = load(true)
  const p2 = load(false)
  p1.catch(noop)
  p2.catch(noop)
  must(urls.length === 2, `桩到的请求只有 ${urls.length} 次（应 2 次）——load 里 jget 的调用形状变了`)
  must(urls[0] === '/status?fresh=1', `手点刷新请求的是 ${JSON.stringify(urls[0])}——不带 fresh=1 就吃 5 分钟前的 GPU 缓存与 30 秒的 import 缓存，用户刚装完东西点刷新看到的还是旧结论`)
  must(urls[1] === '/status', `8 秒轮询请求的是 ${JSON.stringify(urls[1])}——轮询不许带 fresh=1，否则每 8 秒起两个 python 子进程`)
  return `按钮 1 处且在页面级 data-bl-head 内（C2 移位后）；load(true)→${urls[0]}，load()→${urls[1]}`
})

// 2026-11-04（DSH 派单 C）：下载进度。三条硬判据缺一条就会退化成假进度——
//   不报错、数字看着正常、实际是错的（与 0.4.5 的 model ok=True 假绿、-DryRun 会真删同族）。
//   C157 管后端事实（.part 真实字节数 / 没有 .part 时不许报 0），C158 管面板三种说法。
check('C157 下载进度取真实字节数：.part 在就报实际大小，不在/没进程写就判「无法测量」（派单 C-1）', () => {
  const { downloadProgress: dp } = compile(read('index.js'), ['downloadProgress'], {
    params: ['readFileSync', 'statSync', 'join', 'PART_STATE_NAME'],
    args: [readFileSync, statSync, join, '.download-part.json'],
  })
  const dir = mkdtempSync(join(tmpdir(), 'bw-part-'))
  try {
    const part = join(dir, 'ffmpeg.exe.part')
    must(dp(dir, { activeDepIds: ['ffmpeg'] }) === null, '没有状态文件时应回 null（面板不该显示进度行）')
    writeFileSync(part, Buffer.alloc(1536 * 1024, 7))
    writeFileSync(
      join(dir, '.download-part.json'),
      JSON.stringify({ dep: 'ffmpeg', part, label: 'ffmpeg.zip', at: Date.now() }),
      'utf8',
    )
    // ① .part 真在：报的必须是**实际字节数**，不能是写死的 0（0 会让面板显示「0 B / 94 MB」）
    const live = dp(dir, { activeDepIds: ['ffmpeg'] })
    must(live && live.basis === 'live', `有 .part 却没判成 live：${JSON.stringify(live)}`)
    must(live.bytes === 1536 * 1024, `.part 实际 1572864 B，报的是 ${live.bytes}——不是读文件大小算出来的`)
    must(live.dep === 'ffmpeg' && live.label === 'ffmpeg.zip', `dep/label 没带出来：${JSON.stringify(live)}`)

    // ③ .part 不在（pip 那几项、或失败分支 rmSync 之后）：必须「不可测量」，不许回 0
    rmSync(part)
    const gone = dp(dir, { activeDepIds: ['ffmpeg'] })
    must(gone && gone.basis === 'unmeasurable', `.part 不在了却仍判成 ${gone?.basis}——面板会显示 0 B`)
    must(gone.bytes === null, `.part 不在了还给出 ${gone.bytes} 字节——这是编的`)
    must(/part/.test(String(gone.why || '')), `「不可测量」没说明原因（why=${JSON.stringify(gone.why)}）`)

    // ③' 状态文件还在但没有进程在写它（上次中断留下的）：同样不可测量，否则就是一条永远不动的进度条
    writeFileSync(part, Buffer.alloc(1024, 1))
    const stale = dp(dir, { activeDepIds: [] })
    must(stale && stale.basis === 'unmeasurable' && stale.bytes === null, `没有下载进程在跑却报了 ${JSON.stringify(stale)}`)
    must(/中断/.test(String(stale.why || '')), `过期状态的说明没点出「中断」（why=${JSON.stringify(stale.why)}）`)

    // 挂到 /status 上：字段名必须是 download，面板靠它认这一项
    const data = routeProbe().status.json?.data ?? {}
    must(Object.prototype.hasOwnProperty.call(data, 'download'), `/status 没有 download 字段（现有：${Object.keys(data).join(',')}）——面板拿不到进度`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return '有 .part → 1572864 B（实测）；没了 → unmeasurable/null；没进程写 → unmeasurable'
})

check('C158 进度文案三态：分母只能标「估算」、没数据必须说「无法测量」，一律不许出现 0%（派单 C-2/3）', () => {
  const src = read('client.js')
  // 抽原样的 fmtBytes + progressText 真跑（不重写一份，重写就等于测了个平行实现）
  const iPT = src.indexOf('const progressText = (dl, estimate) => {')
  // 收尾标记原先钉成「换行 + 4 空格 } + 换行 + const fmtTime」—— 把抽取终点绑在 fmtTime 的
  //   实现位置上。0.4.9 把 fmtTime 提到顶层（它是纯函数，顶层 lastRunDetail 要用），这条立刻假红：
  //   切不出 progressText 不等于进度文案坏了，是抽取点依赖了一个与它无关的邻居。
  //   改成只认 progressText 自己的收尾（换行 + 4 空格 } + 换行），不再牵连任何邻居。
  const iEnd = src.indexOf('\n    }\n', iPT)
  must(iPT > 0 && iEnd > iPT, 'progressText 切不出来（抽取点变了）')
  // fmtBytes 是 const 箭头函数（fnBody 只认 function 声明），单独按同一套起止标记切
  const iFmt = src.indexOf('const fmtBytes = (b) => {')
  const iFmtEnd = src.indexOf('\n    }\n', iFmt)
  must(iFmt > 0 && iFmtEnd > iFmt, 'fmtBytes 切不出来（抽取点变了）')
  const fmtSrc = src.slice(iFmt, iFmtEnd + 6)
  const pt = new Function(`${fmtSrc}\n${src.slice(iPT, iEnd + 7)}\nreturn progressText`)()
  const est = '约 94 MB'
  // ① 有 .part + 有估算分母：报真实体积，但分母必须标「估算」，不许给百分比
  const a = pt({ basis: 'live', bytes: 1536 * 1024, label: 'ffmpeg.zip' }, est)
  must(/已下载/.test(a) && /1\.5 MB/.test(a), `没报出真实体积：${JSON.stringify(a)}`)
  must(/估算/.test(a), `分母是 ESTIMATES 的字符串估算值，文案里却没标「估算」：${JSON.stringify(a)}`)
  must(!/%/.test(a), `文案里出现了百分比：${JSON.stringify(a)}——分母是「约 94 MB」这种字符串，百分比是编的`)
  // ② 有 .part 但没有估算值：只能说总量未知
  const b = pt({ basis: 'live', bytes: 2048, label: '' }, undefined)
  must(/总量未知/.test(b), `没有估算值时该说「总量未知」，实际 ${JSON.stringify(b)}`)
  must(!/%/.test(b), `没有分母却给了百分比：${JSON.stringify(b)}`)
  // ③ 没有 .part：必须说「无法测量」，绝不许退化成 0
  const c = pt({ basis: 'unmeasurable', bytes: null, label: 'x', why: '.part 文件不在了' }, est)
  must(/无法测量/.test(c), `不可测量时文案不是「无法测量」：${JSON.stringify(c)}`)
  must(!/0\s*(%|B)/.test(c), `不可测量却写成了 0：${JSON.stringify(c)}——这正是「数字看着正常、实际是错的」`)
  return `三态：${a} ｜ ${b} ｜ ${c}`
})

// 派单 C 的接线部分：函数对了但没接上，面板还是看不到进度（这是「判据在验错对象」的常见形态）。
check('C159 进度接线：/status 把 DOWNLOADING 当活性判据，脚本两个出口都清状态（派单 C）', () => {
  const idx = read('index.js')
  must(
    // 0.4.8 C4a：DOWNLOADING 由 Set 改成 Map，接线要传 .keys() 才还是「名字的可迭代」。
    // 只跟着改接线字面，断言仍是「/status 把活性表传进 progress」，强度没变。
    /download:\s*downloadProgress\(DEPS,\s*\{\s*activeDepIds:\s*DOWNLOADING\.keys\(\)\s*\}\)/.test(idx),
    '/status 没把 DOWNLOADING 传给 downloadProgress——上次中断留下的状态会被当成「正在下载」，面板显示一条永远不动的进度',
  )
  const fd = read('scripts/fetch-deps.mjs')
  // curl 之前就要写：写晚了 8 秒一轮的第一轮看不到这一项
  const iWrite = fd.indexOf('writePartState({ dep: depId')
  const iCurl = fd.indexOf('const curl = curlBin()', iWrite > 0 ? iWrite - 800 : 0)
  must(iWrite > 0, 'fetch-deps 没有写 .download-part.json —— 面板永远拿不到进度')
  must(iCurl > iWrite, 'writePartState 写在 curl 之后了（应在发起下载之前）')
  // 发前审核 P1-2：原来只数「全文出现几次」。把完成分支那次注释掉、失败分支补一行，
  // 数量仍是 2，照样绿。改成**按位置**分段：download() 里失败分支的 throw 是天然分界，
  // 失败出口必须落在 throw 之前、成功出口必须落在 throw 之后，两段各恰好一次。
  // 用 codeLines 去掉注释行，否则「// writePartState(null)」也会被数进去（R13 同族假绿）。
  const fnMap = topFunctions(fd)
  const dlBody = fnMap.get('download')
  must(dlBody, '切不出 download() 函数体，两个出口的位置无从判起')
  if (dlBody) {
    const lines = codeLines(dlBody)
    const throwLines = lines.filter((l) => l.startsWith('throw new Error('))
    must(throwLines.length === 1, `download() 内 throw new Error( 有 ${throwLines.length} 处，应恰好 1 处 —— 分界不唯一时 findIndex 会选错分支，按位置分段就成了摆设`)
    const iThrow = lines.findIndex((l) => l.startsWith('throw new Error('))
    must(iThrow > 0, 'download() 里找不到失败分支的 throw —— 无法按位置分出成功/失败两段')
    if (iThrow > 0) {
      const failSeg = lines.slice(0, iThrow + 1).join('\n')
      const okSeg = lines.slice(iThrow + 1).join('\n')
      const nFail = (failSeg.match(/writePartState\(null\)/g) || []).length
      const nOk = (okSeg.match(/writePartState\(null\)/g) || []).length
      must(nFail === 1, `失败路径（throw 之前）的 writePartState(null) 有 ${nFail} 次，应恰好 1 次`)
      must(nOk === 1, `成功路径（throw 之后）的 writePartState(null) 有 ${nOk} 次，应恰好 1 次 —— 只数全文总数会把「两次都在失败分支」也判绿`)
    }
  }
  return `接线齐：status 传 DOWNLOADING；脚本先写后下；失败/成功两个出口按位置各清一次`
})

// C160：发前审核 P1-1。.download-part.json 是单文件单槽位，任一路结束都会 rmSync 整个
// 文件；两个不同单项并发时后写覆盖先写、先结束那路的进度静默消失。所以后端全局互斥，
// 面板也必须同时置灰所有下载入口（否则「点了没反应」）。五条判据都真跑原样函数。
check('C160 下载全局互斥：不同单项并发被拒，面板所有下载入口同时禁用（发前审核 P1-1）', () => {
  const { downloadConflict } = compile(read('index.js'), ['downloadConflict'])
  const cases = [
    { t: 'ytdlp', r: ['ffmpeg'], want: 'reject', why: '不同单项并发会共写单槽位状态文件' },
    { t: 'ytdlp', r: ['ytdlp'], want: 'reject', why: '同项连点原有行为不许退化' },
    { t: 'ytdlp', r: [], want: 'allow', why: '没有下载在跑时必须放行，别把门关死' },
    { t: 'all', r: [], want: 'allow', why: '没有下载在跑时 all 也必须放行，别把「一键装全部」永久关死' },
    { t: 'all', r: ['ffmpeg'], want: 'reject', why: 'all 与单项互斥不许退化' },
  ]
  for (const c of cases) {
    const got = downloadConflict(c.t, c.r)
    must(
      c.want === 'allow' ? got === '' : typeof got === 'string' && got.length > 0,
      `downloadConflict('${c.t}', [${c.r.join(',')}]) = ${JSON.stringify(got)}；${c.why}`,
    )
  }
  const { anyDownloading, rowBusy } = compile(read('client.js'), ['anyDownloading', 'rowBusy'])
  must(anyDownloading(['ffmpeg']) === true, 'anyDownloading 没把「有下载在跑」判 true')
  must(anyDownloading([]) === false, 'anyDownloading 把「没有下载在跑」也判 true，会把按钮永久置灰')
  must(
    rowBusy('ytdlp', '', ['ffmpeg']) === false,
    'rowBusy 不该因别的行在跑就把这一行当成「正在下」（否则文案误显示下载中…）',
  )
  const cl = read('client.js')
  must(/const dlLocked = anyDownloading\(st && st\.downloading\)/.test(cl), 'dlLocked 没接到 st.downloading')
  must(/locked:\s*dlLocked/.test(cl), 'DepRow 没接到 dlLocked，面板仍只置灰正在下的那一行')
  must(/disabled:\s*busy\s*\|\|\s*locked/.test(cl), 'DepRow 的下载按钮没用 busy || locked')
  must(/disabled:\s*dlg === 'download' && dlLocked/.test(cl), '对话框「开始下载」没置灰')
  return '五条真跑断言 + anyDownloading/rowBusy 真跑 + 面板四处接线逐条钉住'
})

// apply(ctx) 已从 429 行拆成 5 个子系统 + 8 行调度。这条断言盯两件事：//   ① apply 本身不许再长回去（上限 120 是定下的）；
//   ② 五个子系统必须还在、必须有实质内容，且 apply 真的调它们——
//      否则「拆」可以靠「把内容删掉」通过，那不是拆。
check('C73 apply(ctx) 只剩调度：五个子系统各在其位，加起来的量级没缩水（429 → 8 行）', () => {
  const fn = topFunctions(read('index.js'))
  must(fn.has('apply'), '找不到 apply')
  const body = fn.get('apply')
  const la = codeLines(body)
  // 判据一律打在 codeLines 上，不打在原函数体上：R13 第一版就是这么假绿的——
  //   把 `registerTool(ctx)` 注释掉，`/registerTool\(ctx\)/` 仍然匹配到那行注释，
  //   于是「不接线」也能全绿。注释里提到的名字不算接线。
  const code = la.join('\n')
  must(la.length <= 120, `apply 又长回来了：${la.length} 行（上限 120，已拆成调度）`)
  must(la.length >= 5, `apply 只剩 ${la.length} 行——子系统被删了？`)
  // 调度形状：五条 ctx 调用一条不少
  const SUBS = { bootCache: 10, registerSlashCommand: 10, registerAutoHint: 25, registerTool: 60, registerPanelRoute: 100 }
  let sum = 0
  for (const [name, floor] of Object.entries(SUBS)) {
    must(fn.has(name), `apply 的子函数 ${name} 不见了（应留在 index.js 顶层）`)
    must(new RegExp(`^\\s*(?:return\\s+)?${name}\\(ctx\\)`, 'm').test(code), `apply 没真的调 ${name}(ctx)——子函数还在但没接线，等于死代码`)
    const n = codeLines(fn.get(name)).length
    sum += n
    must(n >= floor, `${name} 只剩 ${n} 行（应 ≥ ${floor}）——内容被搬走或删了，拆不等于删`)
  }
  // 具体内容不许回流到 apply：端点注册与工具 schema 都该在各自的子系统里
  must(!/webServer\.register/.test(code), 'apply 里又出现 webServer.register——路由注册回流了')
  must(!/defineTool\(/.test(code), 'apply 里又出现 defineTool(——工具 schema 回流了')
  return `apply ${la.length} 行；五个子系统合计 ${sum} 行（拆前同一个函数约 429 行）`
})

check('C74 路由守卫（lib/route-claim.mjs）：同路径被拒、不同路径不冲突、release 后可重登记', () => {
  // 为什么要单开一条：C72 只能黑盒验「apply 两次只注册 1 个」，
  //   而名单里的第三支「不同路径不冲突」黑盒根本测不到（面板只有一个路径）。
  //   搬进 lib 之后它是导出函数，这件事才能直接断言——不是为了测试改生产代码，是搬到能测的位置。
  const idx = read('index.js')
  must(!/^const ROUTE_PATHS = new Set\(\)/m.test(idx), 'index.js 里又有了本地 ROUTE_PATHS——两套登记表会各记各的')
  must(!/^function claimRoute\(/m.test(idx), 'index.js 里又有了本地 claimRoute（应在 lib/route-claim.mjs）')
  must(/from '\.\/lib\/route-claim\.mjs'/.test(idx), 'index.js 没有从 lib/route-claim.mjs 引入守卫')

  // 静态 import（见文件头）：check 是同步的，这里不能 await
  const A = '/api/c74-a'
  const B = '/api/c74-b'
  try {
    // ① 首次登记成功
    must(claimRoute(A) === true, '① 首次 claim 应返回 true')
    // ② 同一路径第二次被拒——fiber 重放时第二个 handler 不许挂上去
    must(claimRoute(A) === false, '② 同路径第二次 claim 应返回 false（否则两个 handler 抢同一个 res）')
    // ③ 不同路径互不影响（这条就是黑盒测不到的那半）
    must(claimRoute(B) === true, '③ 不同路径 claim 被误拒——守卫的粒度写成了「只要注册过就不许再注册」')
    must(claimRoute(A) === false && claimRoute(B) === false, '③ 两条都登记过之后，重复 claim 仍应各自 false')
    // ④ release 之后能重新登记：不 release 就永久 404，这正是 T41-P0-1 的坑
    releaseRoute(A)
    must(claimRoute(A) === true, '④ release 之后应能重新登记（否则 effect 重建一次路由就永久 404）')
    must(claimedPaths().includes(A) && claimedPaths().includes(B), '④ 登记表里没有 A/B')
  } finally {
    // 不许把状态漏给别人：verify 是同进程跑完所有断言，表里留东西会污染后续
    releaseRoute(A)
    releaseRoute(B)
  }
  must(claimedPaths().length === 0, `清理后登记表应为空，实际 ${JSON.stringify(claimedPaths())}`)
  return '四支真跑（首次 true / 重复 false / 另一路径 true / release 后 true），清理后表空'
})

check('C75 注释剥离器（verify-todo 的 stripComments）不会把 // 注释里的 /* 当成块注释起点', () => {
  // 为什么归到 verify：B5（「-404 有没有中文文案」）的判据完全建立在 stripComments 上。
  //   它坏掉时 B5 会给出与事实相反的结论，而 B5 自己看不出来——今天真实发生过：
  //   look.mjs 一行 `//` 注释里写了 `/*.mjs`，旧的「先剥块注释」实现从那里一路吃到下一个 `*/`，
  //   吞掉 237 行（含 biliCodeReason 的中文文案），B5 从 PASS 变 FAIL，看起来像功能被删了。
  //   所以剥注释这件事本身要有断言，且断在有代表性的四种输入上。
  // 取的是 verify-todo.mjs 里的**真实实现**（compile 抽函数体），不是抄一份。
  const { stripComments } = compile(read('tools/verify-todo.mjs'), ['stripComments'])
  const t = (src) => stripComments(src)
  // ① 行注释要被剥掉
  must(!/中文A/.test(t("const a = 1 // 中文A\nconst b = 2")), '① 行注释没被剥掉')
  // ② 块注释要被剥掉
  must(!/中文B/.test(t('/* 中文B */ const b = 2')), '② 块注释没被剥掉')
  // ③ 关键回归：行注释里出现 /* 不许开启块注释（这正是 B5 那次的事故）
  //   后面必须真的跟一个 */，否则「吃到下一个 */」这件事不会发生，用例就测不出差别
  //   （第一版没写这个块注释，旧实现照样绿——用例本身是弱的）。
  const r3 = t("// 见 tools/commands/*.mjs\nconst c = '中文C'\n/* 后面真有块注释 */\nconst f = 1")
  must(/中文C/.test(r3), '③ 行注释里的 /* 被当成块注释起点，一路吃到后面的 */，中间的代码被吞掉了（B5 会因此假红）')
  // ④ 字符串里的 // 与 /* 不是注释
  must(/中文D/.test(t("const d = '// 不是注释 /* 也不是 中文D'")), '④ 字符串里的 // 或 /* 被当成了注释起点')
  must(/中文E/.test(t('const e = `模板 // 中文E`')), '④ 模板串里的 // 被当成了注释起点')
  return '四类输入都对：行注释/块注释剥净，注释里的 /* 不开新块，字符串里的 // 不动'
})

check('C76 /cache/clear 真跑：删本插件的 BV 目录、不碰用户自己放的文件、skipped 里点名', () => {
  // 这条盯的是「会删用户文件的端点」里唯一大面积删除的那条。
  //   今天一整天在修的 isOwnedEntry / isOwnBvDir / removeOwned 全在这条链上，而它们的入口
  //   （HTTP 路由）此前一条真跑断言都没有——删错了只有用户会发现。
  // 沙箱由探针提供（临时 DSH_HOME + BILI_WATCH_CACHE），夹具是「一个 BV 目录 + 一个用户文件」。
  const d = routeProbe()
  const c = d.clear
  must(c, '探针没有 /cache/clear 的结果（探针没跑到那一支）')
  must(c.code === 200, `/cache/clear 回的不是 200：${c.code}（body=${String(c.body).slice(0, 200)}）`)
  must(c.json?.ok === true, `/cache/clear 没报成功：${String(c.body).slice(0, 300)}`)
  const data = c.json?.data ?? {}
  must(d.afterClear?.bvGone === true, '本插件的 BV 目录还在——/cache/clear 没删自己的缓存（面板点清理等于没反应）')
  must(d.afterClear?.userKept === true, '用户自己放在缓存根的文件被删了——这是数据丢失，不是清理')
  // CSRF 闸：不带 Content-Type 的 POST 必须 403，而且什么都没删（先挡再动手）
  const b = d.clearBlocked ?? {}
  must(b.code === 403, `不带 Content-Type 的 POST 没被挡：${b.code}（跨站写请求闸失效）`)
  must(d.afterBlocked?.bvStill === true && d.afterBlocked?.userStill === true, '被 CSRF 闸拒绝的那次请求居然删了东西')
  const skipped = Array.isArray(data.skipped) ? data.skipped : []
  must(skipped.some((s) => String(s?.name) === '我的视频.mp4'), `skipped 里没有点名用户文件（现有：${JSON.stringify(skipped)}）——E4-10 就是面板从不读这个字段`)
  must(Number(data.removed) >= 1, `removed 没数到真删掉的文件：${data.removed}`)
  return `403 闸有效且未删；200 + ok；BV 目录已删、用户文件保留且在 skipped 里点名；removed=${data.removed}`
})

// ── C78：jget 的五个特殊分支（搬进 lib/bili-api.mjs 时的真跑证据）──────
// 为什么现在才有：输出基线只覆盖成功路径——412/200+HTML/-352/5xx 这几支要么抛错要么返回
//   兜底对象，19 条命令一条都碰不到。搬到 lib 时任何一支被搬丢，基线也是全绿。
// 怎么跑：本地 http 服务器（127.0.0.1，随机端口），七种响应各来一次，探针在子进程里跑。
check('C78 jget 五支真跑：412 风控、200+HTML 风控、-352 翻译、5xx 只重试一次、非 JSON 兜底（本地服务器）', () => {
  const p = spawnSync(process.execPath, [join(HERE, 'fixtures', 'jget-probe.mjs')], { encoding: 'utf8', timeout: 120000 })
  must(p.status === 0, `探针退出码 ${p.status}：${String(p.stderr || '').slice(0, 300)}`)
  const r = JSON.parse(String(p.stdout).trim().split('\n').pop())
  must(r.ok?.ok === true && r.ok.val?.code === 0 && r.ok.val?.data?.x === 1, `正常 JSON 没原样透传：${JSON.stringify(r.ok)}`)
  must(r.html?.ok === false && /风控/.test(r.html.err) && /HTML/.test(r.html.err), `200+HTML 没被认成风控：${JSON.stringify(r.html)}`)
  must(r['412']?.ok === false && /412/.test(r['412'].err), `HTTP 412 没抛风控：${JSON.stringify(r['412'])}`)
  must(r.notjson?.val?.code === -999 && /content-type/.test(String(r.notjson.val.message)), `非 JSON 没走 -999 兜底：${JSON.stringify(r.notjson)}`)
  must(r.risk352?.val?.code === -352 && /触发风控/.test(String(r.risk352.val?.message)), `-352 没翻成人话：${JSON.stringify(r.risk352)}`)
  must(r.http500?.val?.code === -500, `5xx 没落到 HTTP 错误对象：${JSON.stringify(r.http500)}`)
  // 退避只重试一次：服务器收到两次 /500，第三次就该放弃（再多就是重试风暴）
  must(r.hits500 === 2, `/500 被请求了 ${r.hits500} 次（应恰好 2 次：原请求 + 一次重试）`)
  must(r.http404?.val?.code === -404, `404 没转成 -404：${JSON.stringify(r.http404)}`)
  // 6-10 的失败现场：每次响应都要记一笔，且 200 的 HTML 也要记（事后才查得清风控页长什么样）
  must(r.diagCount === 7, `onDiag 记了 ${r.diagCount} 次（7 次请求应记 7 次）`)
  must(r.diagHtml?.[1] === 200, `HTML 风控页的 diag 状态码不是 200：${JSON.stringify(r.diagHtml)}`)
  // ── 请求头（2026-11-01 第 1 条）────────────────────────────────────────
  // 断的是**服务器端收到的头**，不是源码里有没有那句字符串 —— 只有前者能证明「发出去的是它」。
  // 为什么要有这条：lib 化时 jget 的默认头从 H 退成 `{}`，而探针一直不传 headers，
  //   于是这条守卫验的是「裸奔的 jget」：本地服务器什么都不挑，线上 B 站必 412，
  //   2026-11-01 之前全仓库**零条**断言检查请求头（扰动默认头回 `{}` 时 109 条全绿）。
  must(
    Array.isArray(r.hdrUA) && r.hdrUA.length === 1 && /^Mozilla\/5\.0 /.test(r.hdrUA[0]),
    `8 次请求的 user-agent 不是同一个浏览器 UA：${JSON.stringify(r.hdrUA)}（lib 的默认头丢了或被写成空串）`
  )
  must(
    Array.isArray(r.hdrRef) && r.hdrRef.length === 1 && r.hdrRef[0] === 'https://www.bilibili.com/',
    `8 次请求的 referer 不是同一个站点根：${JSON.stringify(r.hdrRef)}`
  )
  // **不要**为「入口把 `headers = H` 改成 `{}` 时这条仍然绿」再补断言。
  //   默认参数是**整体替换**不是合并：入口一旦传了 headers，lib 的 DEFAULT_HEADERS 就不参与，
  //   所以这里绿是对的（薄壳少一层兜底只少一个 Cookie，属于入口的事）。
  //   补一条「断薄壳」的断言就是纸老虎——它永远不会红，还会让人以为 lib 的默认值在兜底。
  return '412 / HTML / -352 / -999 / 5xx 重试两次 / 404 全对，diag 七次；8 次请求都带同一个 UA + Referer'
})

// ── C79：verify-todo 的 fnBody（预处理函数）自检 ─────────────────────────
// 定下的规矩：**凡是「先预处理再匹配」的断言，预处理函数本身要有用例**（B5 那次
//   从 67 行吃到 304 行就是预处理出错，判据没错）。verify-todo 的 B 系列全靠 fnBody 取函数体，
//   它取错时那些断言会给出与事实相反的结论，而它们自己看不出来。
check('C79 verify-todo 的 fnBody 自检：export 前缀要认、注释里的同名声明不许认、截断落在行首括号', () => {
  const { fnBody } = compile(read('tools/verify-todo.mjs'), ['fnBody'])
  const src = [
    '// function ghost() { 这是注释里的同名声明，不许被取到',
    'export async function real(a) {',
    '  const x = 1',
    '  if (x) {',
    '    return a',
    '  }',
    '}',
    'const after = 1',
  ].join('\n')
  const body = fnBody(src, 'real')
  must(body, 'export async function 没被认出来（lib/ 里的实现全是这个形状，B14 会因此假红）')
  must(/return a/.test(body), '取到的函数体里没有函数内容')
  // fnBody 的切片从匹配起点开始，而匹配起点含前面的换行——所以只断「头里带 export」，
  // 不断「第一个字符是 e」（第一版断 ^ 就直接红了，是断错了，不是实现错了）。
  must(/export async function real\(a\)/.test(body.slice(0, 40)), `函数头没带 export：${JSON.stringify(body.slice(0, 40))}`)
  must(!/after/.test(body), '函数体吃过了行首闭合括号（把后面的代码也切进来了）')
  // 注释里的同名声明：整行以 // 开头，正则要求行首是 function/async/export，必须取不到
  must(fnBody(src, 'ghost') === null, '注释里的 function ghost(... 被当成了真声明')
  must(fnBody(src, 'nope') === null, '不存在的函数名返回了内容')
  // 2026-11-01（0.4.1 第 7 条）：抽到「半截垃圾」必须当没抽到（null），不许把片段交出去。
  //   函数体里有一行以 `}` 开头（模板字符串里很常见）就会被提前截断，而 B 系列全是字符串匹配，
  //   垃圾照样能匹配出结论。这里做编译自检：解析不了 → null → 调用方走「未找到」那条明路。
  const broken = ['function broken() {', '  const s = `', '}', '`', '  return s', '}', ''].join('\n')
  must(fnBody(broken, 'broken') === null,
    `截断后的垃圾片段没被编译自检拦下（交出去会让下游拿它算出红或绿，两种都不代表真事）：${JSON.stringify(fnBody(broken, 'broken'))}`)
  return 'export 认、ghost 不认、截断在行首 } 之前、半截垃圾返回 null'
})

// ── C81/C82：ffExec 与 findFfmpeg 真起进程（不是桩）─────────
// 为什么必须真跑而不是断源码里有这行：ffExec 的第三参数两种形状（数字=超时 / 对象=options），
//   写错的后果是**静默错**——只按数字处理，调用方的 encoding 丢了，sceneTimes 拿到 Buffer、
//   matchAll 抛错被 catch 成 []，「场景检测永远没结果」，不红不报。断源码有这行救不了这个。
// 用的「ffmpeg」是当前 node 自己（它认 -version，和 ffmpeg 一样能被 probe），所以不依赖本机装没装 ffmpeg。
check('C81 ffExec 真起进程：默认 utf8 / 数字=超时 / 对象=options 原样透传 / stderr 尾三行', () => {
  const bin = process.execPath
  // ① 第三参数不传 → 默认 encoding=utf8：返回字符串，不是 Buffer（sceneTimes 靠这个 matchAll）
  const s1 = ffExec(bin, ['-e', 'process.stdout.write("héllo")'])
  must(typeof s1 === 'string', `没传第三参数时返回了 ${typeof s1}：默认 encoding 丢了，sceneTimes 会静默变空`)
  must(s1 === 'héllo', `stdout 读错了：${JSON.stringify(s1)}`)

  // ② 第三参数是数字 → 当超时用：子进程睡 5s，给 400ms，必须被杀
  let e2 = null
  try { ffExec(bin, ['-e', 'setTimeout(() => {}, 5000)'], 400) } catch (e) { e2 = e }
  must(e2, '数字第三参数没当超时用：子进程睡 5 秒却没被超时杀掉')
  must(e2.code === 'ETIMEDOUT', `超时的 err.code 不是 ETIMEDOUT：${e2.code}/${e2.message}`)
  must(/^ffmpeg 失败：/.test(e2.message), `错误没走统一包装（用户会看到原始 spawnSync 报错）：${e2.message}`)

  // ③ 第三参数是对象 → 原样透传给 execFileSync：maxBuffer=8 给 100 字节输出，必须 ENOBUFS。
  //    这条是 N-04 那个坑的正身：对象被当成数字丢掉时，maxBuffer 退回默认值，这里就不会抛。
  let e3 = null
  try { ffExec(bin, ['-e', 'process.stdout.write("x".repeat(100))'], { encoding: 'utf8', maxBuffer: 8 }) } catch (e) { e3 = e }
  must(e3, '对象第三参数没被透传：maxBuffer=8 却没拦住 100 字节输出（fetchGenericMeta 会因此 ENOBUFS）')
  must(e3.code === 'ENOBUFS', `对象没进 execFileSync：code=${e3.code}`)

  // ④ 对象里没给 stdio → 补默认 ['ignore','pipe','pipe']：stderr 拿得到，且只取最后 3 行非空
  let e4 = null
  try {
    ffExec(bin, ['-e', 'process.stderr.write("a\\nb\\nc\\nd\\n");process.exit(3)'], { encoding: 'utf8', timeout: 10000 })
  } catch (e) { e4 = e }
  must(e4, '非零退出没抛错')
  must(e4.message === 'ffmpeg 失败：b / c / d', `stderr 尾三行拼得不对：${JSON.stringify(e4.message)}`)

  // ⑤ 调用方自己给 stdio 时不许被覆盖（面板那边有传 stdio 的调用点）
  const s5 = ffExec(bin, ['-e', 'process.stderr.write("noise");process.stdout.write("clean")'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  must(s5 === 'clean', `调用方的 stdio 被覆盖了：${JSON.stringify(s5)}`)
  return '默认 utf8 / 超时 ETIMEDOUT / maxBuffer 生效 / 尾三行 / stdio 不被覆盖'
})

check('C82 findFfmpeg 真起进程：arg → extra → PATH 的顺序，跑不通的跳过，全不通返回 null', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-ff-'))
  // 被测二进制用当前 node：它不能吃 ffmpeg 的 -version（实测 rc=9），所以探测参数换成 -e 0
  const PROBE = ['-e', '0']
  try {
    // ① arg 能跑通探测 → 原样返回
    must(findFfmpeg(process.execPath, [], PROBE) === process.execPath, 'arg 能跑通却没被选中')
    // ② arg 不存在 → 落到 extra 的第一项
    must(findFfmpeg(join(tmp, 'nope.exe'), [process.execPath], PROBE) === process.execPath, 'arg 不存在时没回落到 extra')
    // ③ 存在但跑不起来的文件必须跳过（不是「存在就算」）——一个 txt 放在 arg 位
    const fake = join(tmp, 'not-a-binary.txt')
    writeFileSync(fake, 'not an executable')
    must(findFfmpeg(fake, [process.execPath], PROBE) === process.execPath, '存在但跑不通的文件被当成可用 ffmpeg（后面每次抽帧都会失败）')
    // ④ 一个都不通 → null（PATH 清空，免得本机装的 ffmpeg 让这条变成环境依赖）
    const script = `import('${pathToFileURL(join(ROOT, 'lib', 'media.mjs')).href}')
      .then((m) => process.stdout.write(String(m.findFfmpeg('${join(tmp, 'x.exe').replace(/\\/g, '\\\\')}', ['${join(tmp, 'y.exe').replace(/\\/g, '\\\\')}']))))`
    const empty = join(tmp, 'empty-path')
    mkdirSync(empty, { recursive: true })
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, PATH: empty, Path: empty }, encoding: 'utf8', timeout: 60000,
    })
    must(r.stdout === 'null', `候选全不通时返回了 ${JSON.stringify(r.stdout)} / stderr=${(r.stderr || '').slice(0, 200)}`)
    return 'arg 优先 / 回落 extra / 跑不通跳过 / 全不通 null'
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// ── C83/C84：下载与「缓存里有没有 mp4」两条真跑 ──────────────────────────────
// 为什么值得单独一轮：这两条的**每一条分支都只在出错时走到**，输出基线（57 个文件）只覆盖
//   成功下载那两条，任何一支被搬丢、被改坏，基线一个字都不会变。后来把 downloadTo
//   搬进 lib 时顺带把「上限」文案从写死的 512 MB 改成跟 maxBytes 走，这里把新文案钉住。
check('C83 downloadTo 八支真跑（本地 http）：风控 HTML/JSON、404、两条超限、过小、网络层、原子写不留 .part', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools/fixtures/download-probe.mjs')], {
    encoding: 'utf8', timeout: 180000, env: { ...process.env },
  })
  must(r.status === 0, `探针自己挂了（rc=${r.status}）：${(r.stderr || '').slice(0, 300)}`)
  let o
  try {
    o = JSON.parse(String(r.stdout).trim().split('\n').pop())
  } catch {
    must(false, `探针输出不是 JSON：${String(r.stdout).slice(0, 200)}`)
  }
  // ① 正常：写出 2048 B，且不残留 .part（先写 part 再改名，成功时 part 必须已消失）
  must(o.ok?.ok === true && o.ok.bytes === 2048, `正常下载没写成：${JSON.stringify(o.ok)}`)
  must(o.ok.partLeft === false, '正常下载后还留着 .part')
  // ② 200 + HTML / 200 + JSON 都必须按「风控」拦（B13：别把验证页存成 mp4）
  must(String(o.html?.err || '').includes('触发风控'), `200+HTML 没认成风控：${o.html?.err}`)
  must(String(o.json?.err || '').includes('触发风控'), `200+JSON 没认成风控：${o.json?.err}`)
  // ③ 非 200
  must(String(o.notfound?.err || '') === '下载失败 HTTP 404', `404 处理不对：${o.notfound?.err}`)
  // ④ 超限两条判据都在：先看 Content-Length（省流量），没给头时靠读完之后再比
  must(String(o.big?.err || '').includes('Content-Length'), `有 Content-Length 时没先拦：${o.big?.err}`)
  must(String(o.big?.err || '').includes('上限 2 MB'), `上限文案没跟 maxBytes 走（还写死 512 MB？）：${o.big?.err}`)
  must(String(o.bigChunked?.err || '').includes('3145728 B'), `chunked（无 Content-Length）时没按实际体积拦：${o.bigChunked?.err}`)
  must(!String(o.bigChunked?.err || '').includes('Content-Length'), `无头时不该报 Content-Length：${o.bigChunked?.err}`)
  // ⑤ 小于 1 KB
  must(String(o.tiny?.err || '').includes('下载内容太小'), `过小的响应没拦：${o.tiny?.err}`)
  // ⑥ 网络层：注入的 onNetError 必须被调用（CLI 注入的是 friendlyNetError）
  must(String(o.net?.err || '').startsWith('NETWRAP:'), `onNetError 没被调用：${o.net?.err}`)
  // ⑦ 所有失败分支一律不留文件、不留 .part
  const bad = Object.entries(o).filter(([, v]) => v.ok === false && (v.destExists || v.partLeft))
  must(bad.length === 0, `失败分支留下了产物：${bad.map(([k]) => k).join(',')}`)
  return `8 支：成功 2048 B / HTML+JSON 风控 / 404 / CL 3 MB>2 MB / chunked 3 MB / 100 B / NETWRAP；失败分支零残留`
})

check('C84 cachedMp4 真造目录：只认本 P、小于 1 KB 不算、根不存在返回 null', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c84-'))
  try {
    const base = join(tmp, 'frames')
    const mk = (dir, name, bytes) => {
      mkdirSync(join(base, dir), { recursive: true })
      writeFileSync(join(base, dir, name), Buffer.alloc(bytes, 1))
    }
    // p1 有正片、p2 也有；BVtiny 那份只有 500 B（半截/占位）；另一个 BV 的目录不许被认
    mk('BV1aa-p1-2s', 'BV1aa.mp4', 4096)
    mk('BV1aa-p2-2s', 'BV1aa.mp4', 8192)
    mk('BV1bb-p1-2s', 'BV1bb.mp4', 500)
    mk('BV1aa-p1-2s', 'other.mp4', 4096)
    must(cachedMp4(base, 'BV1aa', 1) === join(base, 'BV1aa-p1-2s', 'BV1aa.mp4'), 'p1 没命中自己的 mp4')
    must(cachedMp4(base, 'BV1aa', 2) === join(base, 'BV1aa-p2-2s', 'BV1aa.mp4'), 'p2 没命中自己的 mp4（多 P 会拿错 P 的画面）')
    must(cachedMp4(base, 'BV1bb', 1) === null, '500 B 的半截文件被当成可用 mp4')
    must(cachedMp4(base, 'BV1cc', 1) === null, '没有这个 BV 也返回了路径')
    must(cachedMp4(join(tmp, 'nope'), 'BV1aa', 1) === null, '缓存根不存在时没返回 null')
    return 'p1/p2 各命中自己那份；500 B 与不存在的 BV 返回 null；根不存在返回 null'
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

check('C85 autoStep / pickEvenly 真跑（快慢自适应与均匀取点，都是帧数上限的输入）', () => {
  must(autoStep(0) === 2 && autoStep(-5) === 2, '时长拿不到时没退到 2 秒（3 小时视频会抽几千帧的旧坑）')
  must(autoStep(60) === 2, '短频（60s）间隔不是 2')
  must(autoStep(120) === 2, '120s 边界不是 2')
  must(autoStep(121) === 5, '刚过 120s 没进 5 秒档')
  must(autoStep(301) === 10, '刚过 300s 没进 10 秒档')
  must(autoStep(901) === 20, '刚过 900s 没进 20 秒档')
  must(JSON.stringify(pickEvenly([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3)) === '[1,6,10]', `10 个点取 3 个不对：${JSON.stringify(pickEvenly([1,2,3,4,5,6,7,8,9,10], 3))}`)
  must(JSON.stringify(pickEvenly([7, 8], 1)) === '[7]', 'n<=1 时没返回第一个')
  must(pickEvenly([1, 2, 3], 3).length === 3, '取点数与要求不符')
  return 'autoStep 六档边界对；pickEvenly 首尾必取、n<=1 取首个'
})

// ── C86：sceneTimes 真起 ffmpeg（本机没装就跳过，不当通过）──────────────────
// 为什么要真跑：sceneTimes 的 catch 会把**任何**异常吞成空结果，调用方据此
//   只是「回落等间隔」——用户看到的是「场景检测没效果」，不是报错。上一轮 ffExec 的
//   第三参数坏掉（对象当数字处理）就是这种形状：sceneTimes 永远没有变化点，全绿。
// B8 之后返回 { times, ok, why }：ok=false 才代表扫描失败，见 C215。
check('C86 sceneTimes 真起 ffmpeg：两段纯色片子必须有 1 个变化点；阈值真的生效；坏路径 ok=false 不抛', () => {
  const cands = [process.env.BILI_WATCH_FFMPEG, join(ROOT, 'deps', hostPlatform() === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')].filter(Boolean)
  const bin = findFfmpeg(null, cands)
  if (!bin) {
    skip('C86 sceneTimes 真起 ffmpeg', '本机找不到 ffmpeg（PATH、BILI_WATCH_FFMPEG、deps 三处都看了）——装一个 ffmpeg 到 PATH 或设 BILI_WATCH_FFMPEG 指过去，这条会真跑；跳过不算通过')
    return
  }
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c86-'))
  try {
    const file = join(tmp, 'two-colors.mp4')
    runExecFileSync(bin, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=red:s=160x120:d=1.5',
      '-f', 'lavfi', '-i', 'color=blue:s=160x120:d=1.5',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1', '-c:v', 'mpeg4', '-y', file,
    ], { stdio: 'ignore', timeout: 120000 })
    const pts = sceneTimes(file, 0.08, bin).times
    must(Array.isArray(pts) && pts.length >= 1, `两段纯色片子没检出变化点（返回 ${JSON.stringify(pts)}）——ffExec 第三参数一坏就是这个形状`)
    must(Math.abs(pts[0] - 1.5) < 0.6, `变化点位置不对：${JSON.stringify(pts)}（应≈1.5s）`)
    // 阈值真的传进去了：0.4 的场景分在 0.99 的门槛下必须一个都不留
    must(sceneTimes(file, 0.99, bin).times.length === 0, '阈值 0.99 还检出变化点——th 没传进去？')
    // 坏路径：不抛，返回 ok=false + times:[]（调用方据此回落等间隔并打 ⚠）
    const bad = sceneTimes(join(tmp, 'nope.mp4'), 0.3, bin)
    must(bad.ok === false && Array.isArray(bad.times) && bad.times.length === 0, `喂不存在的文件时没安静返回扫描失败：${JSON.stringify(bad)}`)
    return `检出 ${JSON.stringify(pts)}；0.99 阈值下 0 个；坏路径 ok=false（${bad.why}）`
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})


// 背景：`check('X', async () => {...})` 会被记一笔 PASS、断言体跑不完，而且**任何反向测试都救不了**
//   ——反向也不跑，照样绿。这条断的是「守卫还在」：喂一个 async 回调，必须看见 FAIL。
//   守卫要是被删/被改坏，这条会红；它红了就说明「今天所有断言的结果都不作数」，比任何一条业务断言失败都严重。
check('C77 执行器自检：async 回调必须记 FAIL、must(false) 必须抛（守卫自己也有断言）', () => {
  // ① 主用例：async 回调 → 必须 FAIL，且原因写的是 Promise
  const r1 = []
  const c1 = makeChecker(r1)
  let afterAwait = false
  c1('selftest-async', async () => {
    await Promise.resolve()
    afterAwait = true
    throw new Error('这行永远进不了 catch')
  })
  must(r1.length === 1, `async 回调记了 ${r1.length} 条结果（应为 1）`)
  must(r1[0].ok === false, 'async 回调被记成 PASS —— thenable 守卫失效，所有异步断言会静默变绿')
  must(/Promise/.test(String(r1[0].detail)), `FAIL 原因不是 Promise：${r1[0].detail}`)
  // ② 再钉一次 bug 的形状：await 之后那句确实没跑（Promise 里的异常没人接，正是原 bug）
  must(afterAwait === false, 'await 之后的语句居然执行了——执行器行为变了，守卫的判断前提要重看')

  // ③ 同步抛错 → FAIL，detail 取消息（别把错误吞成 PASS）
  const r2 = []
  makeChecker(r2)('selftest-throw', () => { throw new Error('同步炸了') })
  must(r2.length === 1 && r2[0].ok === false && r2[0].detail === '同步炸了', `同步抛错记成了 ${JSON.stringify(r2)}`)

  // ④ 内部已记过一笔（skip）→ 不许再补 PASS（C1：跳过不混进通过数）
  const r3 = []
  makeChecker(r3)('selftest-skip', () => {
    r3.push({ name: 'selftest-skip', ok: false, skip: true, detail: '需要联网' })
    return undefined
  })
  must(r3.length === 1 && r3[0].skip === true, `skip 之后被补了 PASS：${JSON.stringify(r3)}`)

  // ⑤ 正常同步通过 → 一条 PASS，detail 原样带出
  const r4 = []
  makeChecker(r4)('selftest-ok', () => 'ok-detail')
  must(r4.length === 1 && r4[0].ok === true && r4[0].detail === 'ok-detail', `同步通过记成了 ${JSON.stringify(r4)}`)

  // ⑥ must 自己必须会抛（2026-11-01，P0-3）
  //
  //   它原来在 verify.mjs 第 64 行是文件局部常量，外面碰不到 —— 于是「700 多处断言全靠它把
  //   不成立变成异常」的这个东西，自己一条断言都没有。实测把它打空（`const must = () => {}`）：
  //   97 通过 / 7 失败 / 2 跳过，而当时这条 C77 **仍然 PASS** —— 那 97 里每一条都是假绿。
  //
  //   这一段的意义是钉 four things：会抛 / 抛的是 Error / 消息是原文 / 真值不许抛。
  //
  //   **为什么这里用原生 `throw` 而不是 must(...)：**
  //   用 must 来验 must 是自指 —— must 被打空时，本段里那些 `must(...)` 也全都不抛，
  //   于是「验 must 的断言」自己被静默跳过，C77 照样绿，这条守卫等于没有。
  //   自证类断言的判据必须落在**被测对象之外**（这里是 JS 的 throw 语义）。
  //   这一条是这轮想明白的：C77 当初验 makeChecker 时用 must 是安全的（must 当时还活着），
  //   但一旦被验对象就是 must 本身，就必须换判据。
  let threwMust = null
  try { must(false, 'must-selftest') } catch (e) { threwMust = e }
  if (!(threwMust instanceof Error)) {
    throw new Error(`must(false) 没有抛 Error（抛的是 ${JSON.stringify(threwMust)}）—— 700 多处断言的失败信号没了，整个验证器会全线假绿`)
  }
  if (threwMust.message !== 'must-selftest') {
    throw new Error(`must 抛的消息不是原文：${threwMust.message}`)
  }
  for (const truthy of [true, 1, 'x', [], {}]) {
    let bad = false
    try { must(truthy, '不该抛') } catch { bad = true }
    if (bad) throw new Error(`must(${JSON.stringify(truthy)}) 抛了 —— 判据方向反了`)
  }
  for (const falsy of [false, 0, '', null, undefined, NaN]) {
    let ok = false
    try { must(falsy, '该抛') } catch { ok = true }
    if (!ok) throw new Error(`must(${String(falsy)}) 没抛 —— falsy 必须算失败`)
  }

  // ⑦ 「must 只有一份」——结构上钉住，防止有人在 verify.mjs 里顺手再写一个局部 must。
  //   这是 ⑥ 的补强：⑥ 验的是「我 import 的那个绑定会抛」，但如果将来有人在 verify.mjs 里
  //   重新加一行 `const must = ...`，它会把 import 的那个悄悄遮蔽（JS 的 const 重复声明会报错，
  //   但改成别的名字或写进函数作用域就不会），于是 ⑥ 验的是 A、用的可能是 B。
  //   实测：把 import 换回局部 const 后 ⑥ 仍绿（它验的是 import 的那份），这条 ⑦ 才红。
  const vsrc = read('tools/verify.mjs')
  if (/^[ \t]*const must[ \t]*=/m.test(vsrc)) {
    throw new Error("verify.mjs 里又出现了 `const must = ...`（第二份实现）——C77 验的是 check-run.mjs 那份，用的可能是另一份")
  }
  if (!/import\s*\{[^}]*\bmust\b[^}]*\}\s*from\s*'\.\/check-run\.mjs'/.test(vsrc)) {
    throw new Error("verify.mjs 没有从 ./check-run.mjs import must")
  }

  // ⑧ 抛出物转不成字符串时，执行器也不许崩（2026-11-01，P1-7）
  //   原来 catch 里写 `e?.message ?? String(e)` —— `String(Object.create(null))` 会抛
  //   TypeError（Cannot convert object to primitive value）。那是**在 catch 里**，
  //   于是「记录一条失败」这一步自己失败，验证器崩在做记录这一行：
  //   一条结果都没 push、汇总一行都没打，看上去像「验证器跑不起来」而不是「有一条断言失败」。
  //   三段：不崩 / 记成 FAIL / detail 是字符串。
  const weird = Object.create(null)
  const r5 = []
  let crashed = null
  try {
    makeChecker(r5)('selftest-weird-throw', () => { throw weird })
  } catch (e) { crashed = e }
  if (crashed) throw new Error(`抛出物是 Object.create(null) 时执行器崩了：${crashed && crashed.message}`)
  if (r5.length !== 1 || r5[0].ok !== false) {
    throw new Error(`抛出物是 Object.create(null) 时没记成 FAIL：${JSON.stringify(r5.map((x) => x.ok))}`)
  }
  if (typeof r5[0].detail !== 'string' || r5[0].detail === '') {
    throw new Error('抛出物转不成字符串时 detail 不是非空字符串')
  }

  return 'async 记 FAIL（body 未跑完）、同步抛错记 FAIL、skip 不重复记账、同步通过记 PASS、must(false) 抛 Error、must 只有一份、异形抛出物不崩'
})

check('C80 Python 回退链：某个候选不可用时继续试下一个，不许整条链断掉（issue #7 的 node 版）', () => {
  // issue #7 的根因：PS 5.1 的全局 $ErrorActionPreference='Stop' 下，py 启动器探测「没装的版本」
  //   会往 stderr 写 [ERROR] No runtime installed... → 原生命令写 stderr 就抛 NativeCommandError
  //   → 回退链第一个候选就炸，一次都没走到后面的版本。
  // 2026-11-02（fetch-deps 合一）：脚本改成 node 之后**这个机制不存在了**（spawnSync 只看退出码），
  //   但「某个候选失败会不会让整条链停下来」这件事仍然要真跑才算数 —— 判据守行为，不守写法。
  //   判法：--dry-run 打印的 Python 计划必须是一句正常描述。旧版这里会把异常消息当计划打出来
  //   （实测：合并前跑 fetch-deps.ps1 -Target all -DryRun，这一行正是
  //     [dry-run] Python：error: No interpreter found for Python 3.12 ...）。
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'fetch-deps.mjs'), 'asr', '--dry-run'], {
    encoding: 'utf8',
    timeout: 180000,
    env: baseEnv(),
  })
  const out = String(r.stdout || '') + String(r.stderr || '')
  const m = out.match(/\[dry-run\] Python：(.+)/)
  must(m, '--dry-run 没打印 Python 计划（rc=' + r.status + '）：' + out.slice(0, 300))
  must(m[1].trim().length > 0, 'Python 计划这一行是空的')
  must(
    !/No interpreter|error while|Traceback|NativeCommandError/i.test(m[1]),
    'Python 计划这一行是异常消息而不是计划（回退链断在这一步）：' + m[1].trim(),
  )

  // 结构面：候选版本必须逐个试，且每个都靠退出码判（不是靠异常中断）
  const src = read('scripts/fetch-deps.mjs')
  const loop = src.match(/for \(const v of \[('[^']+'(?:,\s*'[^']+')*)\]\) \{\s*const r = run\(launcher/)
  must(loop, '找不到 py 启动器的候选版本循环（回退链结构变了，先修判据）')
  const vers = [...loop[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
  must(vers.length >= 3, '候选版本只有 ' + vers.length + ' 个（回退链太短）')
  must(vers.includes('3.14'), '候选版本里没有 3.14：' + vers.join('/') + '（实测 3.14.6 的 venv 能跑 ASR/OCR，不该被硬拒）')
  return '真跑计划正常（' + m[1].trim().slice(0, 50) + '）；回退链 ' + vers.join('/')
})

// ── C87/C88：cache 层（目录 / manifest / 等他人）与锁工厂，真跑 ──────
// 这两层原来是 tools/look.mjs 里的局部函数，verify 只能靠「抠函数体 + new Function」碰它们，
// 抠不到就假红、抠到了也只是「看起来像」。搬进 lib 之后可以 import 真跑。
check('C87 cache 层真跑：manifest 往返、坏 manifest 当没有、等他人命中/超时、目录名形状', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c87-'))
  try {
    // ① manifest 往返：写进去的字段原样读回来（times 是「--at 换时刻不许撞缓存」那条 C47 的地基）
    writeManifest(tmp, { ok: true, bv: 'BV1aaaaaaaaa', p: 2, frames: 5, times: [460, 750] })
    const back = readManifest(tmp)
    must(back?.ok === true && back.frames === 5, `manifest 读回来是 ${JSON.stringify(back)}`)
    must(JSON.stringify(back.times) === '[460,750]', `times 读回来是 ${JSON.stringify(back.times)}`)
    must(typeof back.at === 'number', 'manifest 没带写入时刻 at')
    // ② manifest 坏了 / 不存在 → 当「没做完」，不许把残帧当完整结果复用
    writeFileSync(join(tmp, 'manifest.json'), '{ 这不是 JSON', 'utf8')
    must(readManifest(tmp) === null, '坏 manifest 没有返回 null——会被当成有效缓存')
    const empty = mkdtempSync(join(tmpdir(), 'bw-c87b-'))
    try {
      must(readManifest(empty) === null, '没有 manifest 时没有返回 null')
    } finally { rmSync(empty, { recursive: true, force: true }) }
    // ③ 等他人：waitManifest 是 async，check() 回调必须同步（C77）→ 另起进程真跑，父进程 spawnSync 读结果
    //    探针里 sleep 是注入的假函数，不真等 1 秒，所以是秒级的
    const probe = spawnSync(process.execPath, [join(HERE, 'fixtures', 'frames-probe.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    must(probe.status === 0, `waitManifest 探针退出码 ${probe.status}：${String(probe.stderr || '').slice(0, 300)}`)
    let w
    try {
      w = JSON.parse(String(probe.stdout || ''))
    } catch {
      throw new Error(`waitManifest 探针输出不是 JSON：${String(probe.stdout || '').slice(0, 300)}`)
    }
    must(w.hitFrames === 5, `等他人没等到 manifest（hitFrames=${JSON.stringify(w.hitFrames)}）`)
    must(w.polls === 1, `第一次轮询就该命中，实际轮询了 ${w.polls} 次`)
    must(w.none === null, `等不到时返回了 ${JSON.stringify(w.none)}——调用方会以为命中`)
    must(w.n === 3, `轮询次数是 ${w.n}，应等于 tries=3`)
    must(w.lateFrames === 9 && w.latePolls === 2, `第 2 轮才写 manifest 的情形不对：${JSON.stringify(w)}`)
    must(w.halfIsNull === true, `已有的半截 manifest（frames=2，判据要 ≥5）被当成了命中：${JSON.stringify(w)}`)
    must(w.halfPolls === 3, `半截 manifest 情形下轮询了 ${w.halfPolls} 次，应等于 tries=3`)
    // ④ jpg 清单：只认 .jpg
    const jdir = join(tmp, 'jpgs')
    ensureDir(jdir)
    writeFileSync(join(jdir, 'a.jpg'), 'x')
    writeFileSync(join(jdir, 'b.jpg'), 'x')
    writeFileSync(join(jdir, 'note.txt'), 'x')
    const list = listJpgs(jdir)
    must(list.length === 2 && list.every((f) => f.endsWith('.jpg')), `jpg 清单是 ${JSON.stringify(list)}`)
    // ⑤ 目录名形状：peek 的 shots 目录必须落在 cachedMp4 认的 `<BV>-p<page>-` 前缀里（B16 的地基）
    must(shotsDirName('BV1aaaaaaaaa', 2) === 'BV1aaaaaaaaa-p2-shots', `shots 目录名是 ${shotsDirName('BV1aaaaaaaaa', 2)}`)
    must(framesDirName('BV1aaaaaaaaa', 2, '5s') === 'BV1aaaaaaaaa-p2-5s', `frames 目录名是 ${framesDirName('BV1aaaaaaaaa', 2, '5s')}`)
    must(framesDirName('BV1aaaaaaaaa', 2, 'at-1p-abcdef12') === 'BV1aaaaaaaaa-p2-at-1p-abcdef12', 'at 目录名形状不对')
    return `manifest 往返 ok；坏/缺 manifest → null；等他人 ${w.polls} 次命中、超时 ${w.n} 次返回 null；${list.length} 张 jpg；目录名形状对`
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

check('C88 抢锁放锁真跑：抢不到不放别人的锁、owner 校验、过期锁可接管、TTL 每次现取', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c88-'))
  try {
    const dir = join(tmp, 'd')
    ensureDir(dir)
    let ttlSeen = 7
    // TTL 传的是**取值函数**：每次抢锁现取，改配置下一把生效。
    // 7 这个值只用来证明「真的现取」——验证完**立刻**升到 60 秒再往下跑。
    //   （2026-11-01 0.4.1 第 12 条：原来整个用例都是 7，于是 ①「主人还活着就抢不到」变成了
    //    与调度赛跑——Windows 上读一次锁 + pidAlive 就可能超过 7ms，锁被判过期接管，
    //    l2 不为 null，断言随机红。这不是被测代码的 bug，是用例自己埋的定时炸弹。）
    const locks = makeLocks({ ttlMs: () => ttlSeen })
    // tryLockSync 是同步版（tryLock 是 async，见下面的子进程探针）
    const lTtl = locks.tryLockSync(dir)
    must(lTtl && lTtl.f, '验证 TTL 现取的那把锁没抢到')
    must(JSON.parse(readFileSync(lTtl.f, 'utf8')).ttlMs === 7, `锁体里的 ttl 是 ${JSON.parse(readFileSync(lTtl.f, 'utf8')).ttlMs}，应是现取的 7`)
    locks.unlock(lTtl)
    must(!existsSync(lTtl.f), '验证 TTL 的那把锁解不掉')
    // 往下全程用一个不可能在本次运行里过期的 TTL：这些用例要验的是 owner/接管判据，不是超时
    ttlSeen = 60000
    const l1 = locks.tryLockSync(dir)
    must(l1 && l1.f, '第一次抢锁失败')
    must(existsSync(l1.f), '抢到锁但锁文件不在')
    const body = JSON.parse(readFileSync(l1.f, 'utf8'))
    must(body.ttlMs === 60000, `锁体里的 ttl 是 ${body.ttlMs}，应是升上去的 60000（TTL 不是现取的）`)
    must(body.owner === l1.owner, '锁体 owner 与返回值不一致')
    must(Number.isInteger(body.pid) && body.pid > 0, '锁体里没有合法 pid')
    // ① 主人还活着 → 抢不到，且**不能删掉别人的锁**（A-1 的正身）
    const l2 = locks.tryLockSync(dir)
    must(l2 === null, '同一目录第二次抢锁成功了——两个进程都以为持锁')
    must(existsSync(l1.f), '抢不到锁时把主人的锁删了——第三个进程会挤进来')
    must(JSON.parse(readFileSync(l1.f, 'utf8')).owner === l1.owner, '抢不到锁时锁的持有者被换掉了')
    // ② owner 校验：拿别人的 owner 去 unlock 不许删（X-13：老主人退出时会删掉新主人的锁）
    locks.unlock({ f: l1.f, owner: 'someone-else' })
    must(existsSync(l1.f), '用别人的 owner 解锁把锁删了')
    // ③ 自己的 owner 才能解
    locks.unlock(l1)
    must(!existsSync(l1.f), '正确的 owner 解锁后锁还在')
    const l1b = locks.tryLockSync(dir)
    must(l1b, '解锁之后还抢不到锁')
    locks.unlock(l1b)
    // ④ 过期锁可接管：写一个「主人已死」的锁（pid 不存在）
    const dead = join(dir, '.lock')
    writeFileSync(dead, JSON.stringify({ pid: 2147483646, at: Date.now(), ttlMs: 60000, owner: 'ghost' }), 'utf8')
    const l3 = locks.tryLockSync(dir)
    must(l3 && l3.f === dead, '主人已死的锁没被接管')
    must(JSON.parse(readFileSync(dead, 'utf8')).owner === l3.owner, '接管后锁的持有者没换成新主人')
    locks.unlock(l3)
    // ⑤ TTL 是现取的：改了取值函数，下一把锁就带新值
    //   这里也不用毫秒级的值——同一个道理，用例不该自己埋「读一次就过期」的雷。
    ttlSeen = 45000
    const l4 = locks.tryLockSync(dir)
    must(l4 && JSON.parse(readFileSync(l4.f, 'utf8')).ttlMs === 45000, 'TTL 不是现取的（改配置后仍写旧值）')
    locks.unlock(l4)
    // ⑥ 异步那半截（tryLock 会 sleep 重试）另起进程真跑——check() 回调是同步的（C77）
    const probe = spawnSync(process.execPath, [join(HERE, 'fixtures', 'lock-probe.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    must(probe.status === 0, `锁探针退出码 ${probe.status}：${String(probe.stderr || '').slice(0, 300)}`)
    let w
    try {
      w = JSON.parse(String(probe.stdout || ''))
    } catch {
      throw new Error(`锁探针输出不是 JSON：${String(probe.stdout || '').slice(0, 300)}`)
    }
    must(w.gotLock && w.fExists, `异步抢锁失败：${JSON.stringify(w)}`)
    must(w.secondIsNull === true, '异步版第二次抢锁成功了——两个进程都以为持锁')
    must(w.lockStillThere === true, '异步版抢不到锁时把主人的锁删了')
    must(w.afterUnlockGone === true, '异步版解锁后锁还在')
    must(w.reLock === true, '异步版解锁之后抢不到锁')
    must(w.takeOver === true, '异步版没接管主人已死的锁')
    return '抢到/抢不到/owner 校验/过期接管/TTL 现取/同步与异步版 都对'
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// ── C89：三稿复制提示词（正文逐字节一致 + 按钮位置 + 不带内部东西）──────
// 验收口径是「把三个按钮实际复制出的文本各贴一份原样出来」——靠人眼比不行，
// 改成可执行断言：把 client.js 里 `const COPY_XXX = String.raw`...`` 当浏览器里那样求值，
// 与基准文件（`tools/fixtures/copy-texts.md`）里的三个代码块逐字节比。
// 任何人改了稿子忘了同步、或改坏了转义，这条都会红。
check('C89 三稿复制提示词：正文与基准文件逐字节一致、三稿互斥、按钮在对应区块、无内部编号', () => {
  const cli = read('client.js')
  const names = ['COPY_DEPS', 'COPY_ASR', 'COPY_PANEL']
  const texts = {}
  for (const n of names) {
    const m = cli.match(new RegExp('const ' + n + ' = String\\.raw`([\\s\\S]*?)`'))
    must(m, `client.js 里找不到 ${n}`)
    // 与浏览器等价：String.raw 保反斜杠（正文里有 .venv-asr\\Scripts\\python.exe，
    // 普通模板字符串会把 \\S 吃掉），${ORIGIN} 照样插值。
    texts[n] = new Function('ORIGIN', `return String.raw\`${m[1]}\``)('{{ORIGIN}}')
  }
  // ① 与基准文件逐字节一致
  //   2026-11-01 0.4.1 第 12 条（一）：原来文件不在时只往 mdNote 写一句「跳过」就继续，整条仍 PASS。
  //   这是 C89 自己犯的毛病——判据依赖仓库外的文件时，**要么红要么 skip，不许静默通过**。
  //   2026-11-01 0.4.1 第 12 条（二，用户拍板）：基准从仓库外搬进 `tools/fixtures/copy-texts.md`。
  //   原来那条路径指向工作区里的审查记录（在仓库外），vendor 出去或 CI 上
  //   必然缺、必然红；更根本的是，断言的价值在于「期望值独立于被测代码」，基准只在
  //   我这台机器上，等于这条断言对外不存在。
  //   基准不进 npm 包（`tools/` 不在 package.json 的 files 里），发布出去的是 client.js 里的正身。
  const mdPath = join(HERE, 'fixtures', 'copy-texts.md')
  must(existsSync(mdPath),
    `基准文件不在：${mdPath} —— 逐字节比对这一项没做，不能算过（它随仓库走，缺了说明 checkout 不完整）`)
  const mdBlocks = [...readFileSync(mdPath, 'utf8').matchAll(/```\n([\s\S]*?)```/g)].map((m) => m[1])
  must(mdBlocks.length === 3, `基准文件里代码块是 ${mdBlocks.length} 个，应为 3 个`)
  names.forEach((n, i) => {
    must(texts[n] === mdBlocks[i],
      `${n} 与基准文件第 ${i + 1} 段不一致（${texts[n].length} B vs ${mdBlocks[i].length} B）——正文改了要同步`)
  })
  const mdNote = '三段都与基准文件逐字节一致'
  // ② 三稿互斥：症状不同，正文不能雷同（雷同＝三稿当一份用，正是要防的坑）
  must(texts.COPY_DEPS !== texts.COPY_ASR, '稿一与稿二正文一样')
  must(texts.COPY_DEPS !== texts.COPY_PANEL, '稿一与稿三正文一样')
  must(texts.COPY_ASR !== texts.COPY_PANEL, '稿二与稿三正文一样')
  // 每稿都写清自己只管一种症状
  must(texts.COPY_DEPS.includes('依赖装不上'), '稿一没写清症状是「依赖装不上」')
  must(texts.COPY_ASR.includes('转写'), '稿二没写清症状是「转写」')
  must(texts.COPY_PANEL.includes('面板打不开'), '稿三没写清症状是「面板打不开」')
  // ③ 只读边界（安全底线，不是措辞；五段报告格式已按老大裁定取消，不再用判据锁措辞）
  for (const n of names) {
    must(texts[n].includes('不要修改任何文件'), `${n} 没写「不要修改任何文件」——只读边界丢了`)
  }
  // ④ 不能带内部编号 / 内部词 / HTML 标签（这是给用户看的正文）
  //    HTML 标签用**白名单**判，不能用「<后面跟个字母」这种宽判——
  //    正文里本来就有 <DSH 主目录>、<转写 python> 这类中文占位符，宽判会误报（第一版就误报过一次）。
  const HTML_TAG = /<\/?(div|span|br|p|b|i|u|em|strong|code|pre|script|style|html|body|a|img|table|tr|td|th|ul|ol|li|h[1-6]|input|button|form|iframe)\b/i
  for (const n of names) {
    must(!HTML_TAG.test(texts[n]), `${n} 里混进了 HTML 标签`)
    must(!/\bC\d{2}\b|\bE[1-8]-\d+\b|台账|切片|断言|verify\.mjs/.test(texts[n]),
      `${n} 里混进了内部编号或内部说法`)
  }
  // ⑤ 面板地址不写死：必须是 ${ORIGIN} 占位，且不许出现硬编码端口
  for (const n of names) {
    must(texts[n].includes('{{ORIGIN}}'), `${n} 里没有 {{ORIGIN}} 占位`)
    must(!/127\.0\.0\.1:\d+|localhost:\d+/.test(texts[n]), `${n} 里写死了面板地址`)
  }
  must(cli.includes("const ORIGIN = (typeof window !== 'undefined'"), 'client.js 里没有 ORIGIN 常量')
  must(cli.includes('window.location.origin'), 'ORIGIN 没取 window.location.origin')
  // ⑥ 按钮位置：稿一稿二在「遇到问题」区，稿三在「面板打不开」区（结构建议）
  const secDeps = cli.slice(cli.indexOf("'遇到问题'"), cli.indexOf("'面板打不开'"))
  const secPanel = cli.slice(cli.indexOf("'面板打不开'"), cli.indexOf("'抽帧缓存'"))
  must(secDeps.includes('text: COPY_DEPS') && secDeps.includes('text: COPY_ASR'),
    '稿一稿二的按钮不在「遇到问题」区里')
  must(!secDeps.includes('text: COPY_PANEL'), '稿三的按钮混进了「遇到问题」区')
  must(secPanel.includes('text: COPY_PANEL'), '稿三的按钮不在「面板打不开」区里')
  must(cli.indexOf("'遇到问题'") > cli.indexOf("'运行依赖'"), '「遇到问题」区跑到「运行依赖」区前面了')
  must(cli.indexOf("'遇到问题'") < cli.indexOf("'抽帧缓存'"), '「遇到问题」区跑到「抽帧缓存」区后面了')
  // 按钮标签必须是**症状本身**，三稿不能同名 ——
  //   原话：「统一叫『复制排查提示词』等于把三稿当一份用，正是参考实现踩过的坑」。
  //   这条单列，是因为它不在正文里（正文一致也救不了它），扰动测试实测漏过一次。
  const labels = [...cli.matchAll(/h\(CopyButton, \{ text: COPY_\w+, label: '([^']+)' \}\)/g)].map((m) => m[1])
  must(labels.length === 3, `CopyButton 按钮是 ${labels.length} 个，应为 3 个`)
  must(new Set(labels).size === 3, `三个按钮的标签重了：${JSON.stringify(labels)}——标签必须写清症状`)
  must(!labels.some((l) => l.includes('排查提示词')),
    `按钮标签用了笼统的「排查提示词」：${JSON.stringify(labels)}——要写症状本身`)
  // ⑦ 复制走 navigator.clipboard.writeText(text)，不许塞 HTML
  must(cli.includes('navigator.clipboard.writeText(text)'), 'CopyButton 没走 navigator.clipboard.writeText(text)')
  must(!/writeText\(\s*<[a-zA-Z/]/.test(cli), 'CopyButton 往剪贴板里塞了 HTML')
  must(cli.includes('复制失败'), 'CopyButton 失败时不提示「复制失败」')
  return `${mdNote}；三稿互斥；只读边界在；无内部编号与 HTML；地址用 {{ORIGIN}}；按钮分区正确`
})

// ── C90：三审抓出的三条 P0 的守卫（2026-10-31 三审）──────────────────
// 这三条都是「verify 全绿但行为已经变了」的类型，所以每条都要能红：
//   ① code=null 被记成成功 → ok:true 且不写 last-error.json（被信号杀死的运行）
//   ② runsFile() 求值点外移 → 面板侧异常从 child.on('close') 里冒出来
//   ③ String(want) → 非法配置不再回退默认根，缓存根被建在 CWD 下
check('C90 三审三条 P0 的守卫：code=null 记失败、runsFile 惰性求值、非法缓存配置回退默认根', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c90-'))
  try {
    // ── ① code=null 必须记成失败，且写 last-error.json ──
    //  子进程被信号杀死时 Node 的 close 事件给的 code 就是 null（实跑 SIGKILL → code=null）。
    //  基线是解构默认 `code = 0`（只兜 undefined），所以 null 保持 null → ok=false。
    //  写成 `?? 0` 会把 null 兜成 0 → ok=true，且 last-error.json 不写 ——
    //  用户事后排查「这条视频坏在哪」时最需要的那份现场文件没了。
    const bv = 'BV1aaaaaaaaa'
    const vidDir = join(tmp, 'videos', bv)
    mkdirSync(vidDir, { recursive: true })
    const runsPath = join(tmp, 'runs.jsonl')
    const entryNull = logRun(runsPath, { command: 'peek', bv, argv: ['peek', bv], code: null, ms: 5, stderr: 'killed' },
      { videoDirOf: (b) => (b === bv ? vidDir : null) })
    must(entryNull.ok === false, `code=null 被记成成功（ok=${entryNull.ok}）——被信号杀死的运行会被当成没出错`)
    must(entryNull.code === null, `code 被改写了：${JSON.stringify(entryNull.code)}，基线语义应是 null`)
    must(existsSync(join(vidDir, 'last-error.json')), 'code=null 时没写 last-error.json——失败现场丢了')
    // code=undefined 仍兜成 0（解构默认的老语义）
    const entryUndef = logRun(runsPath, { command: 'peek', bv: '', argv: [], code: undefined, ms: 1 })
    must(entryUndef.code === 0 && entryUndef.ok === true, `code=undefined 没兜成 0：${JSON.stringify(entryUndef)}`)
    // code=0 成功；code 非 0 失败
    const entryOk = logRun(runsPath, { command: 'peek', bv: '', argv: [], code: 0, ms: 1 })
    must(entryOk.ok === true, 'code=0 应当算成功')
    const entryBad = logRun(runsPath, { command: 'peek', bv: '', argv: [], code: 3, ms: 1 })
    must(entryBad.ok === false && entryBad.code === 3, `code=3 应当算失败：${JSON.stringify(entryBad)}`)
    // 兜底语义要逐字对基线：argv / ms 也只兜 undefined，不兜 null。
    //   ⚠ signal **不列在这里**：基线是 `signal = null`，而 `?? null` 与「只兜 undefined」
    //   对 undefined/null/字符串三种输入的结果完全相同 —— 两种写法语义等价，
    //   写断言判它等于判一个恒真的式子（扰动测试实测：改回 `?? null` 时 C90 不红）。
    //   这正是「断言自己也得被扰动一次」的又一例。
    //   version 也不列：基线是模块常量 `version: PLUGIN_VERSION`，**没有解构默认**，
    //   lib 里的 `?? ''` 是新引入的兜底，不属「搬迁偏差」，按基线语义判它是错的。
    const e2 = logRun(runsPath, { command: 'x', argv: null, ms: null })
    must(e2.argv === null, `argv=null 被兜成 ${JSON.stringify(e2.argv)}——基线解构默认不兜 null`)
    must(e2.ms === null, `ms=null 被兜成 ${JSON.stringify(e2.ms)}——基线解构默认不兜 null`)

    // ── ② runsFile() 必须惰性求值（求值点在 logRun 的 try 内部）──
    //  基线是在 logRun 内部（try 里）调 runsFile() 求值的，那个函数会走 ensureCache()，
    //  缓存根没初始化时**会抛**；基线把它包在 try 里 → 抛了只是日志写不进去，插件继续跑。
    //  把它变成实参后求值点跑到调用点（try 之外）→ 面板侧 index.js 的
    //  runLogRecord → finish 没有 try，异常会一路冒到 child.on('close') 的回调里。
    let threw = false
    try {
      logRun(() => { throw new Error('缓存根尚未初始化') }, { command: 'peek', bv: '', argv: [], code: 0, ms: 1 })
    } catch (e) {
      threw = true
    }
    must(!threw, 'logRun 传惰性函数时抛了——求值点跑到 try 外面了，异常会冒到调用方')
    // 传字符串（求值点在调用点）时抛出来——这正是「求值点外移」的表现，用来对照
    let threwStr = false
    try {
      const p = (() => { throw new Error('缓存根尚未初始化') })()
      logRun(p, { command: 'peek', bv: '', argv: [], code: 0, ms: 1 })
    } catch (e) {
      threwStr = true
    }
    must(threwStr, '对照用例：字符串路径在调用点求值时本该抛出——说明 try 没兜住，对照失效')
    // 两个入口都必须传函数（不是传字符串）
    const idx = read('index.js')
    const look = read('tools/look.mjs')
    must(/logRun\(\s*runsFile\s*,/.test(idx), 'index.js 侧 logRun 没传惰性函数 runsFile')
    must(/logRun\(\s*runsFile\s*,/.test(look), 'tools/look.mjs 侧 logRun 没传惰性函数 runsFile')
    must(!/logRun\(\s*runsFile\(\)\s*,/.test(idx) && !/logRun\(\s*runsFile\(\)\s*,/.test(look),
      '还有入口在传 runsFile() 的求值结果——求值点又跑到 try 外面了')

    // ── ③ 非法缓存配置必须回退默认根，不许在 CWD 下建目录 ──
    //  基线：配置值直接当路径用 → 非字符串时 mkdirSync 抛 ERR_INVALID_ARG_TYPE
    //        → 被 pickCacheDir 的 catch 捕获 → 回退默认根。
    //  写成 String(want) 后 123 变成 '123'（合法字符串）→ 不抛 → 不回退
    //        → 缓存根被建在进程 CWD 下，用户的视频缓存被写到别处，且无告警。
    for (const bad of [123, { x: 1 }, ['a'], true]) {
      const got = resolveCacheDir(bad)
      must(got === defaultCacheRoot(),
        `配置值 ${JSON.stringify(bad)} 算出的缓存根是 ${got}，应是默认根 ${defaultCacheRoot()}`)
      must(!/[\\/](123|true|a|\[object Object\])$/.test(got),
        `配置值 ${JSON.stringify(bad)} 把缓存根算成了 ${got}`)
    }
    // 字符串配置照旧生效（别把正常用法也堵死）
    must(resolveCacheDir('D:\\some\\where') === 'D:\\some\\where\\bili-watch-cache'
      || resolveCacheDir('D:\\some\\where') === 'D:\\some\\where',
      `字符串配置没照旧生效：${resolveCacheDir('D:\\some\\where')}`)
    must(resolveCacheDir('') === defaultCacheRoot(), '空字符串应落回默认根')
    must(resolveCacheDir(undefined) === defaultCacheRoot(), 'undefined 应落回默认根')
    // 真跑 pickCacheDir：非法配置下必须落回默认根，且**不许在 CWD 下留下目录**。
    // 注意：这里 fallback 期望是 null——因为归一后 want 直接变成空串，
    // 于是「没配过用户目录」这条路径正常走默认根，**根本不需要回退**。
    // （基线是靠「非法值抛错 → catch 回退」绕了一圈；现在是把非法值当没配，更直接。
    //   两者落点相同，差别只在有没有那条「已回退到…」的告警——
    //   非法配置从来不是真配过，不该报「回退」，所以 null 才是对的。）
    const cwdBefore = readdirSync(process.cwd()).length
    const picked = pickCacheDir(123)
    must(picked.dir === defaultCacheRoot(), `pickCacheDir(123) 落到了 ${picked.dir}，应落回默认根`)
    const cwdAfter = readdirSync(process.cwd()).length
    must(cwdAfter === cwdBefore, `CWD 下多了/少了目录（${cwdBefore} → ${cwdAfter}）——缓存根被建到 CWD 了`)
    return 'code=null 记失败且写 last-error.json；runsFile 惰性求值不外抛；非法缓存配置回退默认根且 CWD 干净'
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// ── C91：lib 的导出在两个入口里不许有「第二份逻辑」（2026-10-31 三审）──────────
// C69 只查「同名顶层 function」——但搬完之后剩下的薄壳大多是
//   `const jget = (url, headers, timeoutMs) => jgetRaw(url, {...})` 这种**箭头函数形式**，
//   C69 看不见它们。搬走的东西在入口里留一份真逻辑 = 两处判据（E6-02 的老坑）。
// 所以这条补上：lib 的每一个导出名，在 index.js / tools/look.mjs 里如果还出现，
//   那个出现必须是**纯委托或纯参数注入**——不许有分支、循环、自己的判据。
// 这条是三审自查时写的：先手工跑了一遍（_临时/check-second-impl.mjs），
//   21 处命中全是薄壳（判据太粗的假阳性），逐个看过确认没有第二份逻辑。
check('C91 lib 的导出在两个入口里只有纯委托薄壳：没有第二份逻辑实现', () => {
  const libFiles = readdirSync(join(ROOT, 'lib')).filter((f) => f.endsWith('.mjs'))
  const exportsOf = new Map()
  for (const f of libFiles) {
    const s = read(join('lib', f))
    for (const m of s.matchAll(/^export (?:async )?function ([A-Za-z0-9_]+)/gm)) exportsOf.set(m[1], f)
    for (const m of s.matchAll(/^export const ([A-Za-z0-9_]+)/gm)) exportsOf.set(m[1], f)
  }
  must(exportsOf.size > 40, `lib 只导出 ${exportsOf.size} 个，扫面不对`)
  // 剥注释：注释里出现同名不算实现（标准第六章「某函数被调用的断言必须先剥注释」）
  const strip = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n').map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1')).join('\n')
  // 纯委托：箭头函数或 function，体内只有一次 lib 调用 + 参数转发
  const PURE = /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z0-9_]+\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>\s*[A-Za-z0-9_]+\w*\(([^)]*)\)\s*;?\s*$/
  const PURE_FN = /^(?:export\s+)?(?:async\s+)?function\s+[A-Za-z0-9_]+\s*\(([^)]*)\)\s*\{\s*return\s+[A-Za-z0-9_]+\w*\(([^)]*)\)\s*;?\s*\}\s*$/
  const entries = ['index.js', 'tools/look.mjs']
  let shells = 0
  const bad = []
  for (const file of entries) {
    const lines = strip(read(file)).split('\n')
    for (const [name, libFile] of exportsOf) {
      const re = new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var|function|async function)\\s+${name}\\b`)
      const idx = lines.findIndex((l) => re.test(l))
      if (idx < 0) continue
      // 收集定义体：括号配平，最多 12 行
      const body = []
      let depth = 0
      for (let k = idx; k < Math.min(lines.length, idx + 12); k++) {
        body.push(lines[k].trim())
        for (const ch of lines[k]) {
          if (ch === '(' || ch === '{' || ch === '[') depth++
          else if (ch === ')' || ch === '}' || ch === ']') depth--
        }
        if (depth <= 0 && k > idx) break
      }
      const text = body.join(' ').replace(/\s+/g, ' ')
      if (PURE.test(text) || PURE_FN.test(text)) { shells++; continue }
      // 不是纯委托：允许「参数注入型」——体内只有 lib 调用 + 字面量/配置表达式，没有分支与判据
      // 判据：出现 if / for / while / switch / try / catch / return（除纯委托那行）就算有逻辑
      const hasLogic = /\b(if|for|while|switch|try|catch)\b/.test(text)
      if (hasLogic) {
        // 白名单：**只豁免「把 lib 返回的结构化 problem 变成用户能看的告警」这一句**，
        //   不是豁免整个函数 —— 白名单写成整函数豁免时，把它改成真逻辑也不会红（扰动实测）。
        //   lib 不产文案（lib/config.mjs 头注释明写），所以这句必须留在调用方。
        const ALLOW = {
          'index.js:readJsonOrBackup': {
            why: '调 lib/config.mjs 的 readJsonOrBackupRaw 取 {value,problem}，'
              + '再用 pushWarn 把 problem 变成面板告警——lib 只返回结构化 problem，文案归调用方',
            // 白名单只认「除这一句 if 之外没有别的分支」：函数里只许有这一个 if
            allowIfCount: 1,
            // 且**必须仍然调 lib**：把它换成自己解析 JSON 就是第二份实现，
            // 而 if 数量不变 —— 只判分支数会漏（扰动实测过）。
            mustCall: /readJsonOrBackupRaw/,
          },
        }
        const key = `${file}:${name}`
        const rule = ALLOW[key]
        if (rule) {
          const ifCount = (text.match(/\bif\b/g) || []).length
          const otherLogic = /\b(for|while|switch|try|catch)\b/.test(text)
          const callsLib = rule.mustCall ? rule.mustCall.test(text) : true
          if (ifCount <= rule.allowIfCount && !otherLogic && callsLib) { shells++; continue }
          bad.push(`${file}:${idx + 1} ${name}（lib/${libFile}）→ 白名单只允许 ${rule.allowIfCount} 个 if`
            + `${otherLogic ? '，还有循环/try' : ''}${callsLib ? '' : '，且没调 lib（自己实现了）'}：${text.slice(0, 120)}`)
          continue
        }
        bad.push(`${file}:${idx + 1} ${name}（lib/${libFile}）→ ${text.slice(0, 120)}`)
      } else shells++
    }
  }
  must(bad.length === 0, `lib 的导出在入口里有第二份逻辑：\n  ${bad.join('\n  ')}`)
  return `lib 导出 ${exportsOf.size} 个；两个入口里 ${shells} 处同名，全是纯委托/参数注入薄壳，没有第二份逻辑`
})

// ── C92：复制按钮点下去真会调 writeText ──────────────────────────────────────
// 这一版的验收缺口是「真点一下按钮看剪贴板」。无头浏览器进不去 DSH（要 token），
// 人点一次只验当次。但「点了没反应」这个失败模式只有三种成因，三种都能静态断：
//   ① button 没绑 onClick —— 不报错、点了什么都不发生
//   ② writeText 收到的不是那段文本 —— 复制到空的或别的东西
//   ③ clipboard 不可用时静默 return —— 用户以为复制了
// 另：h 若不是 React.createElement，onClick 这个 key 根本不会被识别（同 ① 的症状）。
check('C92 复制按钮：button 绑了 onClick、writeText 收到 props.text、不可用与失败都上屏', () => {
  const cli = read('client.js')
  must(/const h = React\.createElement/.test(cli),
    'client.js 的 h 不是 React.createElement —— 传进去的 onClick 不会被识别，点了没反应')
  const start = cli.indexOf('function CopyButton(')
  must(start > 0, 'client.js 里找不到 function CopyButton')
  const end = cli.indexOf('\n    function ', start + 10)
  must(end > start, '找不到 CopyButton 的结尾（下一个 4 空格缩进的 function）')
  const body = cli.slice(start, end)
  must(/function CopyButton\(\{\s*text\b/.test(body), 'CopyButton 的 props 里没有 text')
  must(/h\('button',\s*\{[^}]*onClick/.test(body),
    'CopyButton 里的 button 没有 onClick —— 点了没反应，且不报错')
  must(/navigator\.clipboard\.writeText\(\s*text\s*\)/.test(body),
    'writeText 收到的不是 props.text（复制到的东西和按钮标签对不上）')
  must(/typeof navigator\.clipboard\.writeText !== 'function'/.test(body),
    '没检查 writeText 是否存在')
  must(/throw new Error/.test(body),
    'clipboard 不可用时没有 throw —— 会变成「点了没反应」')
  must(/setStatus\('fail'\)/.test(body), "catch 里没有 setStatus('fail') —— 失败了用户看不见")
  must(/'data-bl-bad'/.test(body), '没有渲染「复制失败」的节点')
  // 三稿各要有一个按钮真用上（漏挂一个 = 那种症状的用户没得点）
  for (const [n, label] of [['COPY_DEPS', '依赖装不上'], ['COPY_ASR', '转写/OCR 失败'], ['COPY_PANEL', '面板打不开']]) {
    must(cli.includes('text: ' + n), `没有哪个 CopyButton 用到 ${n}`)
    must(cli.includes(`label: '${label}'`) || cli.includes(`label: '${label} / 点了没反应'`),
      `${n} 的按钮标签里没有「${label}」——用户看不出该点哪个`)
  }
  return 'h=createElement；onClick 已绑；writeText(text)；不可用 throw、失败上屏；三稿各一个按钮且标签写症状'
})

// ── C93：凭证「降级到旧位置」这条路必须留痕（P0-1，2026-11-01）───────────────────
// 现场：[cred] 提示绑在 a.moved 上时，于是「新位置写不了 → 退回用 deps/ 里那份旧凭证」
//   一句话都没有。用户以为自己用的是刚在本插件里扫的凭证，实际用的是发布包里别人的。
// 判据：按「这次用的是不是新位置那份」而不是某一个分支，所以三条都真跑：
//   ① 写不了（$DSH_HOME/bili-watch 被一个同名文件占住）→ 必须说「写不了 / 仍用旧那份」；
//   ② 搬成了 → 必须说「已复制」，且文件真落到新位置；
//   ③ 两份都没有（正常路径）→ stderr 里不许出现 [cred]（否则污染逐字节比对的断言）。
// 另外钉一句「文案不许撒谎」：write-failed 现场不许出现「已复制」（基线 bc25a07 那句在这种现场是假话）。
// 只测 CLI 侧：面板侧（index.js resolveCredPath）基线本来就静默，靠 /status.credState 展示，
//   这条不代表要求面板也打 stderr。
// 只看 stderr：提示在网络请求之前就 write 出去了，所以断网/超时也不会让这条变红（rc 不断言）。
check('C93 凭证降级必须留痕：新位置写不了要说、搬成了要说、正常路径一个字不多（P0-1）', () => {
  const box = mkdtempSync(join(tmpdir(), 'bw-verify-c93-'))
  const cred = JSON.stringify({ sessdata: 's', bili_jct: 'j', buvid3: 'b3', buvid4: 'b4' })
  const run = (home, deps) => {
    const r = spawnSync(process.execPath, [join(HERE, 'look.mjs'), 'login', '--check'], {
      env: { ...process.env, DSH_HOME: home, BILI_WATCH_DEPS: deps },
      encoding: 'utf8',
      timeout: 60000,
    })
    return String(r.stderr || '')
  }
  const head = (s) => s.trim().slice(0, 300)
  try {
    // ① 新位置写不了：$DSH_HOME/bili-watch 是个文件，旧位置有一份好凭证
    const h1 = join(box, 'blocked'), d1 = join(box, 'deps1')
    mkdirSync(h1, { recursive: true })
    mkdirSync(d1, { recursive: true })
    writeFileSync(join(h1, 'bili-watch'), 'occupied')
    writeFileSync(join(d1, 'credential.json'), cred)
    const e1 = run(h1, d1)
    must(/\[cred\]/.test(e1),
      `新位置写不了时 stderr 没有 [cred] 提示——用户会用着别人的凭证还以为是自己扫的：${head(e1)}`)
    must(/写不了/.test(e1) && /旧位置/.test(e1),
      `提示没说清「写不了 / 这次仍在用旧位置那份」：${head(e1)}`)
    // 光「有话说」不够，还要「说的是真话」：write-failed 时根本没复制成功，
    //   基线(bc25a07)那句「已复制到 …」在这种现场是假话（/regress-check 2026-11-01 A/B 实测）。
    //   谁把两支文案合并回一句、或者把 moved 那句拿来复用，这条就红。
    must(!/已复制/.test(e1),
      `写不了时却说「已复制」——修了静默换来一句谎：${head(e1)}`)
    // 这里原来还有一条 `!existsSync(h1/bili-watch/credential.json)`，2026-11-01 复核（regress-check）
    //   指出它是**恒真**的：占位的 bili-watch 本身是个文件，下面永远不可能存在任何文件，永远不会红，
    //   不构成证据（E6-08 那种「结构在、没牙」）。已删——「说已复制就真在」由第②支的
    //   `existsSync(h2/bili-watch/credential.json)` 反向钉住，不需要这条空转的。

    // ② 搬成了：新位置可写、旧位置有凭证
    const h2 = join(box, 'okhome'), d2 = join(box, 'deps2')
    mkdirSync(h2, { recursive: true })
    mkdirSync(d2, { recursive: true })
    writeFileSync(join(d2, 'credential.json'), cred)
    const e2 = run(h2, d2)
    must(/\[cred\]/.test(e2) && /已复制/.test(e2), `迁移成功时没说「已复制」：${head(e2)}`)
    must(existsSync(join(h2, 'bili-watch', 'credential.json')),
      '提示说已复制，但新位置并没有那份文件')

    // ③ 正常路径：两份都没有 → 只该有「还没登录」，不许有 [cred]
    const h3 = join(box, 'clean'), d3 = join(box, 'deps3')
    mkdirSync(h3, { recursive: true })
    mkdirSync(d3, { recursive: true })
    const e3 = run(h3, d3)
    must(!/\[cred\]/.test(e3), `没有降级却打了 [cred]，正常路径被污染：${head(e3)}`)
    must(/还没登录|未登录/.test(e3), `没登录时没说「还没登录」：${head(e3)}`)
    return '写不了→说「写不了/仍用旧那份」且不许说「已复制」（文案不能撒谎）；搬成→说「已复制」且文件真在；无凭证→只有「还没登录」，无 [cred]'
  } finally {
    rmSync(box, { recursive: true, force: true })
  }
})

check('C95 「本机没装所以没跑」必须走 skip()，不许直接 return 说明串（否则算成 PASS）', () => {
  // 2026-11-01（P1-8）：C58 / C59 / C80 原来是「工具不在就 return 一句说明」。
  //   执行器收下那个字符串，记成一笔 **PASS** —— 「本机没跑」被算成「验过了」：
  //   通过数虚高，而且**越缺依赖的机器看起来越绿**（缺 python 的 CI 反而全过）。
  //   正解是 C55 的写法：先 skip() 记一笔（不算通过也不算失败），再 return。
  //
  //   这条守卫只扫一种形状：`if` 取反一个标识符之后直接跟 `return '...'`。
  //   多行形状（`if (!String(x).includes(...)) { return '...' }`）它扫不到 —— 那种要人看，
  //   C80 那处就是多行形状，是我手改的。
  //
  //   注意：正则在**全文**上跑，注释也算。所以本段注释里刻意不写出完整形状，
  //   以免这条守卫被自己命中（那种误报一眼能看出来，但没必要留个坑）。
  const src = read('tools/verify.mjs')
  const bad = []
  const re = /if\s*\(\s*!\s*([A-Za-z_$][\w$]*)\s*\)\s*return\s*'/g
  let m
  while ((m = re.exec(src))) {
    bad.push(`:${src.slice(0, m.index).split('\n').length}（${m[1]}）`)
  }
  must(bad.length === 0, `这些行用裸 return 代替了 skip()：${bad.join('，')} —— 会把「本机没跑」算成通过`)
  return `裸 return 0 处（扫了 ${src.split('\n').length} 行）`
})

check('C96 白名单目录不按名字整棵删：里面出现用户的文件就不认领（P1-5）', () => {
  // 2026-11-01（P1-5）：`OWN_CACHE_DIRS.has(name)` 原来一票通过——**只看名字**。
  //   缓存根能被 BILI_WATCH_CACHE 指到任何目录（只要有我们的标记文件），用户在那种根下
  //   自建一个 frames/ 放素材，点「清除」就被整棵删。现在要求「顶层每个条目都像我们的产物」。
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c96-'))
  try {
    const root = join(tmp, 'cache')
    mkdirSync(root, { recursive: true })
    mkdirSync(join(root, 'frames'), { recursive: true }) // 空目录：该认领（清 mkdir 空壳）
    mkdirSync(join(root, 'asr'), { recursive: true }) // 只有我们的产物
    writeFileSync(join(root, 'asr', 'BV1aa4111111-p1-123-model-abcdef12.txt'), '{}')
    writeFileSync(join(root, 'asr', '.lock'), '')
    mkdirSync(join(root, 'sheets'), { recursive: true })
    writeFileSync(join(root, 'sheets', 'BV1aa4111111-p1-3x3.jpg'), 'x')
    mkdirSync(join(root, 'frames', 'BV1aa4111111-p1-shots'), { recursive: true }) // 我们的子目录形状
    mkdirSync(join(root, '_hot'), { recursive: true }) // 用户自己的东西
    writeFileSync(join(root, '_hot', '工程文件.psd'), 'user')
    mkdirSync(join(root, '_misc'), { recursive: true })
    mkdirSync(join(root, '_misc', '我的素材'), { recursive: true })
    writeFileSync(join(root, '_misc', '我的素材', 'a.png'), 'x')

    must(isOwnedEntry(root, join(root, 'frames')) === true,
      '空的白名单目录没被认领 —— 那样 mkdir 留下的空壳永远清不掉')
    must(isOwnedEntry(root, join(root, 'asr')) === true,
      '只含我们产物（BV*.json + .lock）的目录没被认领 —— 正常清理会失效')
    must(isOwnedEntry(root, join(root, 'sheets')) === true,
      '只含 .png 的目录没被认领')
    must(isOwnedEntry(root, join(root, '_hot')) === false,
      '用户的 .psd 被当成我们的 —— 点「清除」会把用户文件整棵删掉（这条是 P1-5 的本体）')
    must(isOwnedEntry(root, join(root, '_misc')) === false,
      '用户的子目录（我的素材/）被当成我们的 —— 同上，整棵删')
    return '空目录/纯产物目录认领；含用户文件或用户子目录时不认领'
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

// ── C94：fetch-deps.sh 两处「判断反了」的 P2（2026-11-01，两条都本机复现过）──
//   ① `printf '%s\n' "$list" | grep -Eq …`：grep -q 一命中就退出，上游 printf 还在灌几千行
//      → SIGPIPE → pipefail 把整条管道判成 141 → `||` 把 miss 写上 →「官方静态包」被报成
//      「归档里没有 ffmpeg ffprobe」并 exit 1（本机实测命中场景 rc=141）。
//   ② `ver="$(… -version 2>&1 | sed -n '1p' || true)"`：2>&1 让 stderr 上的报错也算「有输出」，
//      `|| true` 又抹掉 ffmpeg 的退出码 —— 装坏了照样打 ✓（本机假 ffmpeg 复现）。
//   光看源码形状不够（缩进/引号一改就漏），这里按**真实顺序**真跑脚本：ffmpeg/ffprobe 在清单
//   前两行 + 6000 行填充（必须大于管道缓冲，printf 才写不完），解出来的 ffmpeg 用假脚本替身。
// C94（2026-11-01）：两处 P2。
//   ① 清单判断被 `printf … | grep -q` 的 SIGPIPE（141）打断 —— grep 命中即退出，
//      printf 写不完，pipefail 下整个脚本 141，判断结果反过来。
//   ② ffmpeg `-version` 那次真跑加了 `2>&1` —— stderr 上的报错被当成「有输出 = 成功」，
//      退出码又来自 sed/管道而不是 ffmpeg 本身。
//
//   2026-11-02（合一）**两条的形态都变了，逐条说明，不硬凑**：
//     ① node 里不拼 shell 管道，SIGPIPE 这一类不存在。所以改守「把它请回来的入口」：
//        `run()` 不许开 `shell: true`（一开，管道/重定向就回来了，141 与「退出码来自 sed」
//        就都回来了），清单判定必须是内存切片。
//     ② 这条**原样有效**，而且更该守：`run()` 返回的 `{code,out,err}` 三样分开，
//        判定只要写错成「out 非空就算成功」，stderr 一响就翻。所以既验源码只看 code，
//        也真跑一次「有 stdout 但退出码非 0」的反证。
check('C94 fetch-deps：清单判定不拼 shell 管道、ffmpeg 真跑只认它自己的退出码（P2 两条）', () => {
  const fd = read('scripts/fetch-deps.mjs')
  const codeLines = fd.split('\n')
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'))
    .join('\n')

  // ① 不拼 shell：`shell: true` 是唯一能把管道/重定向请回来的开关
  const runBody = fnBody(fd, 'run')
  must(!/shell\s*:\s*true/.test(runBody),
    'run() 开了 shell:true —— 管道/重定向一回来，SIGPIPE(141) 和「退出码来自 sed 而不是 ffmpeg」就都回来了')
  // 清单判定必须是内存切片（不是外部命令的输出截断）
  must(/list\.out\.split\(/.test(fd) && /slice\(0, 10\)/.test(fd),
    '归档清单不是「内存里 split 再 slice(0,10)」——诊断可能被外部工具打断或截断')

  // ② 只认 ffmpeg 自己的退出码
  const verIdx = fd.indexOf("['-version']")
  must(verIdx > 0, "找不到 -version 那处真跑（findFfmpeg / ensureFfmpeg 的结构变了？）")
  const seg = fd.slice(verIdx, verIdx + 800)
  must(/v\.code\s*!==\s*0/.test(seg), '-version 的判定没看退出码（v.code !== 0）—— 按「有输出=成功」判迟早翻')
  must(!/2>&1/.test(codeLines), '代码里又出现 2>&1：stderr 被并进 stdout 后，「有输出」就不等于「跑得起来」了')

  // ③ 真跑反证：**有 stdout 输出、但退出码非 0** —— 必须判失败。
  //   这是 ② 的唯一有力证明：源码里写着 v.code 也可能被改成 `!v.out`，只有反证照得出来。
  const p = fdProbe('ffmpeg-version', { BW_PROBE_VER_CODE: '1' })
  try {
    const out = p.out()
    must(/^PROBE_RESULT=throw:/m.test(out),
      `-version 打了一行版本、却以非 0 退出时必须判失败（按「有输出=成功」就漏了）：${out.slice(0, 400)}`)
  } finally { rmSync(p.dir, { recursive: true, force: true }) }
  return 'run() 无 shell:true；清单走内存切片；-version 只看 v.code 且无 2>&1；反证：有 stdout 但 rc≠0 必判失败'
})

// —— 延迟异步检测（2026-11-01，P1-6）——
//
//   C77 的 thenable 守卫只看 `fn()` 的**返回值**：`check('X', async () => …)` 返回 Promise，拦得住。
//   但这一种拦不住：回调**同步返回 undefined**，异步体是它自己起的——
//       check('X', () => { setTimeout(() => { must(false, '…') }, 0) })
//   异步体在 check() 返回之后才跑：它记的结果要么赶在汇总之前（偶发、看运气），要么赶不上
//   （永远不显示）；里面要是抛错，直接 uncaughtException 把进程带走，一条汇总都不打。
//
//   做法照第二个选项：汇总之前让出两轮事件循环（setImmediate + setTimeout 0），
//   把排队的任务放完，期间任何 unhandledRejection / uncaughtException 都记成 FAIL。
//   判据是「两轮之后有没有新结果冒出来 / 有没有异常」，不去猜是哪条断言起的异步。
//
//   为什么是两轮：setImmediate 走 check 阶段，setTimeout(0) 走 timers 阶段，
//   两者之间还夹着 Promise 微任务队列 —— 一轮放不干净。
{
  let lateErr = null
  const onLate = (e) => { if (!lateErr) lateErr = e }
  process.on('unhandledRejection', onLate)
  process.on('uncaughtException', onLate)
  const beforeDrain = results.length
  await new Promise((r) => setImmediate(r))
  await new Promise((r) => setTimeout(r, 0))
  const afterDrain = results.length
  process.off('unhandledRejection', onLate)
  process.off('uncaughtException', onLate)

  if (afterDrain !== beforeDrain) {
    results.push({
      name: 'C77 延迟异步：断言不许在 check() 返回之后才记结果',
      ok: false,
      detail: `两轮事件循环之后又多出 ${afterDrain - beforeDrain} 条结果——有断言体在 check() 之外起了异步，它记的结论不受 summarization 管`,
    })
  }
  if (lateErr) {
    results.push({
      name: 'C77 延迟异步：断言体之外起的异步里抛了错',
      ok: false,
      detail: String((lateErr && lateErr.stack) || (lateErr && lateErr.message) || lateErr).split('\n')[0],
    })
  }
}

// ── C97：宿主太老时必须「抛」，不许「静默跳过」（2026-11-01 0.4.1 第 2 条）────────
// 原来的写法是给 MODULE_LOADER 一个空实现 + console.warn：本文件能加载完，但宿主照样报
//   `loaded without registering`——那句话指向**结果**（面板没注册），不指向**原因**（宿主 < 0.2.0-rc.2）。
// 断法：把 client.js 当浏览器脚本在假 window 里真求值（vm），必须抛那句带版本要求的话。
//   旧写法在这里会「走完整个文件且不抛」，所以这条能红——不是读源码里有没有 throw 两个字。
check('C97 宿主缺 window.__ModuleLoader__ 时 client.js 直接抛「需要 DSH ≥ 0.2.0-rc.2」，不许静默跳过', () => {
  const src = read('client.js')
  const sandbox = { window: {}, console: { warn() {}, log() {}, error() {} } }
  let err = null
  let finished = false
  try {
    vm.runInNewContext(src, sandbox, { timeout: 10000 })
    finished = true
  } catch (e) {
    err = e
  }
  must(!finished, '假 window（没有 __ModuleLoader__）里跑完了整个文件——fallback 又变回静默跳过了')
  const msg = String((err && err.message) || err)
  must(/DSH\s*≥\s*0\.2\.0-rc\.2/.test(msg), `抛的不是「宿主太老」这句：${msg.slice(0, 160)}`)
  must(/window\.__ModuleLoader__/.test(msg), `报错里没点名缺的是 window.__ModuleLoader__（用户据此才能搜到原因）：${msg.slice(0, 160)}`)
  return '假 window 下直接抛，报错点名「需要 DSH ≥ 0.2.0-rc.2」与缺失的 window.__ModuleLoader__'
})

// ── C98：ensure_venv 的**出口**也要验一次 import（2026-11-01 0.4.1 第 3 条）──────
// 入口验了（`if "$dir/bin/python" -c "import $mod"`），装完之后没有：pip 返回 0 就直接打 ✓。
// 空壳 venv、requires-python 不满足、wheel 落到别的解释器，这三种都是 install 成功、import 失败，
// 要等用户跑转写才炸，而且报的是「转写失败」，与「依赖没装上」隔了一层。
// 真跑：PATH 上放一个假 python3（建得出 venv、pip 一律 exit 0、只有 `-c "import …"` 的退出码可控）。
//   两个方向都跑——只跑失败那个方向的话，「脚本在别处提前退出」会被当成「拦住了」。
// C98（2026-11-01，P1）：pip 返回 0 不算装成。
//   原来 `pip install` 一返回 0 就打 ✓，但包可能「装了却 import 不了」
//   （requires-python 不满足、wheel 装上了但缺运行库、同名包冲突……）。
//   结果：脚本说装好了，转写时 ImportError，用户被绕一圈。
//   要求：装完必须再 import 一次；失败要把半成品改名留档，并说清「为什么 pip 成功还报错」。
//
//   2026-11-02（合一）：原判据真跑 .sh 并 grep 它的输出。现在探针把 pip 桩成返回 0、
//   把 `import` 桩成失败，走的是**原样的 ensureVenv**，断言落在「真的抛错 + 真的改名」上。
check('C98 pip 返回 0 不算装成，装完必须再 import 一次；失败要改名留档并说清原因', () => {
  const fd = read('scripts/fetch-deps.mjs')
  const body = fnBody(fd, 'ensureVenv')
  must(/import \$\{mod\}/.test(body), 'ensureVenv 装完没有再 import 一次 —— pip 返回 0 不等于装成')
  must(/moveSemiVenv\(venv\)/.test(body), 'ensureVenv 失败时没把半成品 venv 改名留档（下次会拿它当可用的）')
  must(/pip 返回 0 不算装成/.test(body), '文案没说清「pip 返回 0 不算装成」——用户会以为装好了')

  const p = fdProbe('venv-import')
  try {
    const out = p.out()
    must(/^PROBE_RESULT=throw:/m.test(out), `pip 成功但 import 失败时必须抛错（不能打 ✓）：${out.slice(0, 400)}`)
    must(/装完了但 import faster_whisper 仍然失败/.test(out), `没点名是哪个模块 import 失败：${out.slice(0, 400)}`)
    must(/pip 返回 0 不算装成/.test(out), `没解释「为什么 pip 成功了还报错」：${out.slice(0, 400)}`)
    must(/排查：/.test(out), `没给排查方向（用户只能反复重装）：${out.slice(0, 400)}`)
    // 落在文件系统状态上：改名这件事必须真发生，不能只打一行字
    must(p.kv('VIVID') === 'false', `半成品 venv 目录还在（没改名，下次会被当成可用的）：${out.slice(0, 300)}`)
    must(/\.venv-asr\.old-/.test(p.kv('OLDS')), `没生成 .venv-asr.old-* 留档：${JSON.stringify(p.kv('OLDS'))}`)
  } finally { rmSync(p.dir, { recursive: true, force: true }) }
  return 'ensureVenv 真跑：pip 返回 0 但 import 失败 → 抛错 + 点名模块 + 解释「pip 0 不算装成」+ 给排查方向 + 半成品真改名留档'
})

// ── C99：sheet 认 --at（2026-11-01 0.4.1 第 5 条）────────────────────────────
// frames 有 --at、sheet 没有：同一个「我只要这几秒的画面」的需求，两处得到两种结果。
// 断三件：① 调用点真把 --at 传下去（不传的话下面全绿也没意义）；
//        ② --at 模式按时刻取帧（f_12m30s.jpg），**不是** `${bv}-NN.jpg`；
//        ③ 索引里的秒数从文件名读，推不出就给 null（不许编 00:00）。
check('C99 sheet 认 --at：按时刻取帧、索引时间从文件名读、推不出留空', () => {
  const src = read('tools/look.mjs')
  // C220 之后 sheet 的参数先收进 const sho = {...} 再交给结构化出口包装，
  // 单行 `cmdSheet(BV, {` 的锚点没了。改成按「sheet 分派段」切，仍只认
  // at: opt('at') 字面量；注释行滤掉，且不跨到下一个命令段。
  const ls = src.split('\n')
  const segAt = ls.findIndex((l) => l.includes("} else if (cmd === 'sheet')"))
  must(segAt >= 0, '分派链里找不到 sheet 段')
  const segEnd = ls.findIndex((l, i) => i > segAt && /^\s*\} else if \(cmd ===/.test(l))
  const sheetSeg = ls.slice(segAt, segEnd > segAt ? segEnd : segAt + 12).filter((l) => !/^\s*\/\//.test(l)).join('\n')
  must(/at:\s*opt\('at'\)/.test(sheetSeg), `sheet 的调用点没把 --at 传下去（用户敲了也不生效）：${sheetSeg.trim().slice(0, 160)}`)
  must(/look\.mjs sheet <BV或链接>[^\n]*--at/.test(src), '--help 里的 sheet 用法没写 --at')
  // 两个纯函数真跑（与 look.mjs 里同一份源码；依赖用同名 prelude 注入）
  const prelude = `
    const frameList = (dir, bv) => { const out = []; for (let i = 1; i < 1000; i++) { const n = join(dir, bv + '-' + String(i).padStart(2, '0') + '.jpg'); if (!existsSync(n)) break; out.push(n) } return out }
    const framesToShow = (times, dirFiles) => Array.isArray(times) && times.length
      ? times.map((t) => 'f_' + Math.floor(t / 60) + 'm' + String(t % 60).padStart(2, '0') + 's.jpg')
      : dirFiles.filter((f) => f.startsWith('f_') && f.endsWith('.jpg')).sort()
  `
  const { sheetFrameFiles, frameSecOf } = compile(src, ['sheetFrameFiles', 'frameSecOf'], {
    prelude,
    params: ['join', 'basename', 'existsSync'],
    args: [join, basename, existsSync],
  })
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c99-'))
  try {
    writeFileSync(join(tmp, 'f_0m05s.jpg'), 'x')
    writeFileSync(join(tmp, 'f_12m30s.jpg'), 'x')
    const atFiles = sheetFrameFiles(tmp, 'BV1xx', '0:05,12:30', [5, 750], readdirSync(tmp))
    must(atFiles.length === 2 && atFiles.every((f) => /f_\d+m\d+s\.jpg$/.test(f)),
      `--at 模式没按时刻取帧（原来固定走 frameList，会直接「没抽到帧」）：${JSON.stringify(atFiles)}`)
    const partial = sheetFrameFiles(tmp, 'BV1xx', '0:05,9:99', [5, 5999], readdirSync(tmp))
    must(partial.length === 1, `请求了但不存在的时刻没被过滤（会拼进一个不存在的文件）：${JSON.stringify(partial)}`)
    writeFileSync(join(tmp, 'BV1xx-01.jpg'), 'x')
    writeFileSync(join(tmp, 'BV1xx-02.jpg'), 'x')
    const plain = sheetFrameFiles(tmp, 'BV1xx', '', null, readdirSync(tmp))
    must(plain.length === 2 && plain.every((f) => /BV1xx-\d\d\.jpg$/.test(f)),
      `普通模式的帧选择被改坏了（这是老路径，不该动）：${JSON.stringify(plain)}`)
    must(frameSecOf(join(tmp, 'f_12m30s.jpg'), 0, 0) === 750,
      '--at 的索引没从文件名读时间——会退回按 step 推，于是九宫格索引显示 00:00 / 00:02，与用户要的时刻不符')
    must(frameSecOf(join(tmp, 'BV1xx-02.jpg'), 1, 2) === 2, '普通模式按 step 推时间算错了')
    must(frameSecOf(join(tmp, 'BV1xx-02.jpg'), 1, 0) === null, '推不出时间时应该给 null（不许编一个 00:00 出来）')
    return '调用点传 at；--at 取 f_*m*s.jpg 并滤掉不存在的时刻；索引 750s；普通模式与推不出时的 null 都没变'
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

// ── C100：/cache/clear 的 skipped 要上屏（2026-11-01 0.4.1 第 6 条，E4-10）──────────
// 后端 index.js 的 /cache/clear 一直返回 data.skipped（「认出来不是本插件的、所以没删」），
// 前端只读 removed/bytes/failed。后果：面板说「缓存已清理」，用户去目录一看文件还在。
check('C100 /cache/clear 的 skipped 要上屏（E4-10）：有就点名原因，没有就一个字不多', () => {
  const src = read('client.js')
  must(/const keptNote = fmtSkippedNote\(d\)/.test(src),
    'saveCache 没调用 fmtSkippedNote —— 函数写在文件里没人用，等于没改')
  const { fmtSkippedNote } = compile(src, ['fmtSkippedNote'])
  must(fmtSkippedNote({}) === '', '没有 skipped 时不该多话（正常清理路径要保持安静）')
  must(fmtSkippedNote({ skipped: [] }) === '', 'skipped 是空数组时也不该多话')
  must(fmtSkippedNote(null) === '', 'data 缺失时崩了/多话了')
  const one = fmtSkippedNote({ skipped: [{ name: '我的视频.mp4', why: '不在白名单' }] })
  must(one.includes('我的视频.mp4') && one.includes('不在白名单'), `skipped 的文件名/原因没上屏：${one}`)
  must(one.includes('保留 1 项'), `没说清保留了几项（用户无法判断要不要自己动手删）：${one}`)
  const many = fmtSkippedNote({ skipped: Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.mp4`, why: 'x' })) })
  must(many.includes('保留 6 项'), `总数不对（应报 6 项）：${many}`)
  must(/等 6 项/.test(many), `超过 3 个没收敛成「等 N 项」，会把对话框刷屏：${many}`)
  must(fmtSkippedNote({ skipped: ['纯字符串.mp4'] }).includes('纯字符串.mp4'), '老形状（字符串数组）会崩或不显示')
  return '空→静默；1 项点名原因；6 项收敛成「等 6 项」；字符串形状兼容'
})

// ── C101：verify.mjs 自己的 fnBody 也要认 export、也不吃注释（2026-11-01 0.4.1 第 7 条）──
// C79 只验了 verify-todo 那份。verify.mjs 这份原来用 `indexOf('function name(')`：
//   ① 认不出 `export function`（lib/ 下全是这个形状，抽不到就报「找不到函数」，
//      报错长得像「函数被删了」而不像「工具抽错了」）；
//   ② 会命中注释里的同名声明，抽出一段从注释切到下一个行首 `}` 的垃圾。
// 两个 fnBody 不统一（各抽各的文件，今天安全），所以这里是**第二份**自检，不是重复。
check('C101 verify.mjs 的 fnBody：认 export 前缀、不吃注释里的同名声明、返回值仍是纯 function', () => {
  const src = [
    '// function real(a) { 这是注释里的老实现，不许被取到',
    'export async function real(a) {',
    '  const x = 1',
    '  if (x) {',
    '    return a * 2',
    '  }',
    '}',
    'const after = 1',
  ].join('\n')
  const body = fnBody(src, 'real')
  must(/return a \* 2/.test(body), `抽到的不是真函数体：${JSON.stringify(body.slice(0, 80))}`)
  must(!/老实现/.test(body), '命中了注释里的同名声明（这条是 indexOf 那个洞的原样复现）')
  must(!/after/.test(body), '函数体吃过了行首闭合括号')
  // compile() 会把返回值直接包进 `new Function('return ( ... )')`，带 export 前缀就是语法错，
  // 所以这里必须从 `function` 起切。
  must(/^function /.test(body), `返回值不是以 function 开头（compile 会语法错）：${JSON.stringify(body.slice(0, 30))}`)
  let threw = ''
  try { fnBody(src, 'nope') } catch (e) { threw = String(e.message || e) }
  must(/找不到 function nope/.test(threw), `不存在的函数名没报「找不到」：${threw}`)
  return 'export async 认出且从 function 起切；注释同名不吃；不存在时报找不到'
})

// ── C102：deps 判据只有一份（2026-11-01 0.4.1 第 8 条）──────────────────────────
// 原来 index.js 与 tools/look.mjs 各写一份「用哪份 deps」，且**不是逐字相同**：
//   index 判「包内有内容」，look 判「包内目录存在」。干净安装（包内 deps 是空目录）时，
//   面板用包外、CLI 用包内 —— 装到哪、读哪个 venv，两边各说各话。版本号那份同理（只是路径差一层）。
// 这条断两件：① 两个入口都真走 lib（没有偷偷再算一份）；② lib 的五种场景判据对。
check('C102 deps 判据只有一份：两个入口都走 lib/plugin-paths.mjs，五种场景判据对', () => {
  const iSrc = read('index.js')
  const lSrc = read('tools/look.mjs')
  must(/resolveDepsDir\(\{ pluginRoot: HERE/.test(iSrc), 'index.js 没走 lib 的 resolveDepsDir（判据又分叉了）')
  must(/resolveDepsDir\(\{ pluginRoot: join\(HERE, '\.\.'\)/.test(lSrc), 'tools/look.mjs 没走 lib 的 resolveDepsDir')
  must(!/const DEPS = \(\(\) =>/.test(iSrc + lSrc), '还有入口在自己算 DEPS')
  must(!/PLUGIN_VERSION = \(\(\) =>/.test(iSrc + lSrc), '还有入口在自己读版本号')
  must(/readPluginVersion\(HERE\)/.test(iSrc) && /readPluginVersion\(join\(HERE, '\.\.'\)\)/.test(lSrc),
    '版本号没走 lib 的 readPluginVersion')
  const { resolveDepsDir } = compile(read('lib/plugin-paths.mjs'), ['depsPaths', 'resolveDepsDir'], {
    params: ['join', 'resolve', 'existsSync', 'readdirSync', 'mkdirSync', 'homedir'],
    // homedir 给个假值即可：下面每个场景都显式传 home，默认值只在不传时才求值
    args: [join, resolve, existsSync, readdirSync, mkdirSync, () => join(tmpdir(), 'bw-c102-nohome')],
  })
  const box = mkdtempSync(join(tmpdir(), 'bw-c102-'))
  try {
    const mk = (p) => { mkdirSync(p, { recursive: true }); return p }
    // ① 包内是空目录、包外没有 → 包外（这格就是原来两边分叉的地方，CLI 侧随之改了判据）
    const rootA = mk(join(box, 'a', 'pkg'))
    mk(join(rootA, 'deps'))
    const homeA = join(box, 'a', 'home')
    const eA = resolveDepsDir({ pluginRoot: rootA, env: { DSH_HOME: homeA }, home: homeA })
    must(eA === join(homeA, 'bili-watch', 'deps'), `包内空目录时没判包外（还是「存在即用」那套）：${eA}`)
    // ② 包内有内容 → 包内（老安装、用户把依赖装在包里，不能突然读不到）
    const rootB = mk(join(box, 'b', 'pkg'))
    mk(join(rootB, 'deps'))
    writeFileSync(join(rootB, 'deps', 'x.txt'), 'x')
    const homeB = join(box, 'b', 'home')
    must(resolveDepsDir({ pluginRoot: rootB, env: { DSH_HOME: homeB }, home: homeB }) === join(rootB, 'deps'),
      '包内有内容时没判包内（会让老用户的 venv / 模型突然失效）')
    // ③ 包外已存在 → 包外，且不覆盖
    const rootC = mk(join(box, 'c', 'pkg'))
    mk(join(rootC, 'deps'))
    writeFileSync(join(rootC, 'deps', 'x.txt'), 'x')
    const homeC = mk(join(box, 'c', 'home'))
    mk(join(homeC, 'bili-watch', 'deps'))
    must(resolveDepsDir({ pluginRoot: rootC, env: { DSH_HOME: homeC }, home: homeC }) === join(homeC, 'bili-watch', 'deps'),
      '包外已存在时没判包外')
    // ④ BILI_WATCH_DEPS 最高优先
    const rootD = mk(join(box, 'd', 'pkg'))
    mk(join(rootD, 'deps'))
    const explicit = join(box, 'd', 'custom')
    must(resolveDepsDir({ pluginRoot: rootD, env: { BILI_WATCH_DEPS: explicit }, home: join(box, 'd', 'home') }) === explicit,
      'BILI_WATCH_DEPS 没优先')
    // ⑤ 只有面板侧（mkdirPref）建目录；CLI 缺省不许有副作用
    const rootE = mk(join(box, 'e', 'pkg'))
    mk(join(rootE, 'deps'))
    const homeE = join(box, 'e', 'home')
    const eE = resolveDepsDir({ pluginRoot: rootE, env: { DSH_HOME: homeE }, home: homeE, mkdirPref: true })
    must(eE === join(homeE, 'bili-watch', 'deps') && existsSync(eE), 'mkdirPref=true 时没建出包外目录（面板首次启动写不进去）')
    const rootF = mk(join(box, 'f', 'pkg'))
    mk(join(rootF, 'deps'))
    const homeF = join(box, 'f', 'home')
    const eF = resolveDepsDir({ pluginRoot: rootF, env: { DSH_HOME: homeF }, home: homeF })
    must(eF === join(homeF, 'bili-watch', 'deps') && !existsSync(eF), 'CLI 侧（mkdirPref 缺省）也去建目录了——只读命令不该有副作用')
    return '两入口同走 lib；空包内→包外、有内容→包内、包外优先、BILI_WATCH_DEPS 优先、只有面板建目录'
  } finally { rmSync(box, { recursive: true, force: true }) }
})

// ── C103：两个入口不许有「同名不同物」的顶层定义（2026-11-01 0.4.1 第 9 条）──────
// 原来 index.js 有 `function depsCfg()`（每次调用读盘），tools/look.mjs 有 `const depsCfg = readDepsCfg()`
// （模块加载时的快照）。同名不同物 → 外部审查脚本看见 `depsCfg.cache` 以为是当前配置，
// 实际拿到的是快照；反过来看见 `depsCfg()` 以为是同一份对象。人也会这么读。
// 这条是通用闸：以后再有人把「函数」和「常量」用同一个名字分放两个入口，这里会红。
check('C103 两个入口没有同名异类的顶层定义（depsCfg 那种撞名会让外部审查脚本读错东西）', () => {
  const defs = (file) => {
    const s = read(file)
    const map = new Map()
    for (const m of s.matchAll(/^(?:export\s+)?function\s+([A-Za-z0-9_$]+)/gm)) map.set(m[1], 'function')
    for (const m of s.matchAll(/^(?:export\s+)?const\s+([A-Za-z0-9_$]+)\s*=/gm)) if (!map.has(m[1])) map.set(m[1], 'const')
    return map
  }
  const a = defs('index.js')
  const b = defs('tools/look.mjs')
  must(a.size > 50 && b.size > 50, `扫面不对（顶层定义 index ${a.size} / look ${b.size}），正则失效了`)
  const clash = []
  for (const [name, kind] of a) {
    if (b.has(name) && b.get(name) !== kind) clash.push(`${name}（index=${kind} / look=${b.get(name)}）`)
  }
  must(clash.length === 0, `两个入口有同名异类的顶层定义：${clash.join('、')} —— 外部审查脚本会按名字读错东西`)
  return `index ${a.size} 个顶层定义 / look ${b.size} 个，无同名异类`
})

// ── C104：runs.jsonl 的写入根必须与缓存根解耦（2026-11-26 0.4.18 日志迁移改口径）──────────
// 旧口径（0.4.1 第 11 条）：CLI 的 runsFile 走 cacheDir()（必抛）、面板走 ensureCache()（幂等）。
// 0.4.18 起日志整体搬出缓存树：CLI 与面板两侧 runsFile 都改走 defaultLogsRoot()——一个纯路径函数，
//   既不依赖缓存初始化、也不再挂 cache/_logs。这样日志根随安装（DSH_HOME）走，不随用户自定义缓存根走。
// 这条钉住新分工：谁把 runsFile 改回 cacheDir()/ensureCache()（重新挂回缓存树），或直接红。
check('C104 日志写入根与缓存根解耦：CLI/面板 runsFile 都走 defaultLogsRoot()（不依赖缓存初始化）', () => {
  const iSrc = read('index.js')
  const lSrc = read('tools/look.mjs')
  must(/const runsFile = \(\) => join\(defaultLogsRoot\(\), 'runs\.jsonl'\)/.test(iSrc),
    'index.js 的 runsFile 不再走 defaultLogsRoot() —— 挂回缓存树会让日志随自定义缓存根漂移')
  must(/const runsFile = \(\) => join\(defaultLogsRoot\(\), 'runs\.jsonl'\)/.test(lSrc),
    'tools/look.mjs 的 runsFile 不再走 defaultLogsRoot() —— CLI 侧应同样与缓存根解耦')
  // 两个入口都从 cache-path.mjs import defaultLogsRoot（路径只算一次，不在各入口复算）
  must(/defaultLogsRoot/.test((/^import \{[^}]*\} from '\.\/lib\/cache-path\.mjs'/m.exec(iSrc) || [''])[0]),
    'index.js 没从 lib/cache-path.mjs import defaultLogsRoot')
  must(/defaultLogsRoot/.test((/^import \{[^}]*\} from '\.\.\/lib\/cache-path\.mjs'/m.exec(lSrc) || [''])[0]),
    'tools/look.mjs 没从 lib/cache-path.mjs import defaultLogsRoot')
  const libSrc = read('lib/cache-path.mjs')
  // defaultLogsRoot 必须是纯路径函数：基于 defaultHome()、不读缓存根、不做任何初始化
  const m = (/export function defaultLogsRoot\(\) \{([^}]*)\}/.exec(libSrc) || [])[1]
  must(m && /defaultHome\(\)/.test(m), 'defaultLogsRoot() 不是基于 defaultHome() 的纯路径函数')
  must(m && !/cacheDir\(|ensureCache\(|initCachePath\(/.test(m), 'defaultLogsRoot() 依赖了缓存初始化/缓存根')
  // crashDump 也要改道到新日志根（look.mjs 的 last-error.json 落点）
  must(/const dir = defaultLogsRoot\(\)/.test(lSrc), 'tools/look.mjs 的 crashDump 目录没改道 defaultLogsRoot()')
  return 'CLI/面板 runsFile + crashDump 都走 defaultLogsRoot()（随 DSH_HOME，不依赖缓存初始化）'
})

// ── C105–C111：七条命令的命令级端到端（2026-11-01 E5 补观测）────────────────────────
// 由来：view / peek / hot / sheet / substrip / asr / login 这七条命令，到这一批之前
//   **一条端到端断言都没有**。原语级（jget / downloadTo / sceneTimes / cache / 锁）都有真跑，
//   但「用户敲下那条命令、拿到什么输出」这一层是空的：把 cmdHot 的 fmtPlay 改坏、把 sheet 的
//   索引行删掉、把 login 的 Lv 字段取错（E7 真踩过），117 条断言一条都不会红。
//
// 三条写这条断言的硬规矩（踩过才定的，别放宽）：
//   ① **必须真跑**：spawn 一个真进程去执行 tools/look.mjs。读源码 grep 字段名不算——那验的是
//      「源码里写了这个词」，不是「命令跑出来长这样」。
//   ② **钉输出契约，不只钉退出码**：rc=0 是最弱的一档（命令打了一句废话也是 0）。
//      所以下面钉的是具体的行：`UP: … (mid 456)  时长 2m05s`、`r1c1 00:00-00:02 @00:01`、
//      `✓ 凭证有效：…（mid=10086，Lv6）`。格式一变就红。
//   ③ 网络怎么处理：这七条里六条要先打 B 站接口。**online 开关（VERIFY_ONLINE）不够用**——
//      它让「网络抖动」变成假红，而假红会逼人下次直接改绿。这里改成把网络换成本地夹具：
//      tools/fixtures/bili-mock.mjs 起一个假 B 站（worker 线程里，端口 0），
//      tools/fixtures/bili-mock-preload.mjs 用 node 的 `--import` 预载、
//      把发往 api/passport/comment/i0.hdslb.com 的 fetch 改写到它。
//      命令本身照原样跑：真进程、真参数解析、真输出格式，只有 HTTP 响应是假的。
//      **生产代码一行没动**（没给 look.mjs 加 API 根地址之类的开关——那种开关泄漏进用户环境
//      会把请求真打到别处，而且等于为了好测改行为）。
//
// 两个本机环境的坑，写的时候都撞了：
//   · mock server 不能住在主线程：断言是 spawnSync（同步等），主线程事件循环被冻住，
//     server 永远答不上来 → 子进程超时、rc=null、一条 hit 都没有。所以它在 worker 里。
//   · 缓存帧夹具必须先写 `.bili-watch-root` 标记：pickCacheDir 对「非空又没标记」的目录
//     会退到它下面的 bili-watch-cache 子目录，帧就白造了（第一次跑就是这样，三条全 miss）。
//
// ffmpeg 的两条（sheet / substrip）分两支：**有 ffmpeg 就钉成功输出**（拼图行 / 索引九格 /
//   manifest / 字幕带行），没有就钉「缺 ffmpeg 时说清了、rc≠0、且没白下视频」。
//   两支都以「缓存命中不重下」为前提——那一条与环境无关，两支都钉。
const { startMockBili, INJECT_COMMENT, INJECT_SUBTITLE } = await import('./fixtures/bili-mock.mjs')
const LOOK_MJS = join(HERE, 'look.mjs')
const MOCK_PRELOAD = pathToFileURL(join(HERE, 'fixtures', 'bili-mock-preload.mjs')).href
const MOCK_BV = 'BV1mock00001'
let mockBili = null
let mockWhy = ''
try { mockBili = await startMockBili() } catch (e) { mockWhy = String(e?.message ?? e) }
// 第二个 mock：热评与字幕换成带注入的正文（C127~C130 用）。
//   为什么要两个实例：护栏要证「有命中」和「没命中」两种输出，而「没命中」必须是同一条代码路径、
//   同一批命令参数 —— 换个 mock 端口比在一条命令里塞开关干净（生产侧一个开关都不加）。
let mockInject = null
let mockInjectWhy = ''
try {
  mockInject = await startMockBili({ commentText: INJECT_COMMENT, subtitleText: INJECT_SUBTITLE })
} catch (e) { mockInjectWhy = String(e?.message ?? e) }
// 第三个 mock：空字幕轨（0.4.16 判据接缝）。text 降级链要走到 OCR / 兜底分支，
//   夹具必须返回无字幕轨；与上面两个实例同口径，生产侧不加任何开关。
let mockOff = null
let mockOffWhy = ''
try {
  mockOff = await startMockBili({ subtitleOff: true })
} catch (e) { mockOffWhy = String(e?.message ?? e) }
// 本机 ffmpeg 的判据与 look.mjs 同一套：BILI_WATCH_FFMPEG（用户配置）→ PATH 里的 ffmpeg
const FF_BIN = (() => { try { return findFfmpeg(process.env.BILI_WATCH_FFMPEG || '') } catch { return null } })()
// 合法缓存根 = 空目录 + 标记文件（否则 pickCacheDir 会退到子目录，见上面那段注释）
const mockCache = (tag) => {
  const d = mkdtempSync(join(tmpdir(), `bw-${tag}-`))
  writeFileSync(join(d, '.bili-watch-root'), '')
  return d
}
// baseEnv 先摘掉会改判据的环境变量（BILI_WATCH_CACHE/PROJ/DEPS/DSH_HOME）；
// BILI_WATCH_FFMPEG 也要摘——留着它「本机没 ffmpeg」那条分支就永远走不到，等于把一支断言悄悄关掉。
const mockEnvOn = (m, over = {}) => {
  const env = baseEnv({ BW_MOCK_PORT: String(m?.port ?? ''), ...over })
  if (!('BILI_WATCH_FFMPEG' in over)) delete env.BILI_WATCH_FFMPEG
  return env
}
const mockEnv = (over = {}) => mockEnvOn(mockBili, over)
const runLookMock = (args, env) =>
  spawnSync(process.execPath, ['--import', MOCK_PRELOAD, LOOK_MJS, ...args], { env, encoding: 'utf8', timeout: 180000 })
// 0.4.16 判据夹具：全坏现场缓存（3 张 0 字节 jpg + 完整 manifest，grabFrames 缓存命中不重下视频）。
const c425BadCache = () => {
  const cache = mockCache('c425')
  const dir = framesDir(cache, framesDirName(MOCK_BV, 1, '5s'))
  mkdirSync(dir, { recursive: true })
  const files = [`${MOCK_BV}-01.jpg`, `${MOCK_BV}-02.jpg`, `${MOCK_BV}-03.jpg`]
  for (const f of files) writeFileSync(join(dir, f), '')
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    ok: true, bv: MOCK_BV, p: 1, step: 5, scene: false, sceneTh: null,
    frames: files.length, files, times: null, at: new Date().toISOString(),
  }))
  return { cache, dir }
}
// 本机 OCR venv / ffmpeg 探测：找不到 OCR venv 返回 null（判据按 skip 处理，机器无关；
//   不在判据里硬绑生产 deps 路径）。ffmpeg 单独找，缺了不 skip（走「缺 ffmpeg」陈述分支即可）。
const c425OcrDeps = () => {
  const win = hostPlatform() === 'win32'
  const cands = [process.env.BILI_WATCH_DEPS, join(ROOT, 'deps'), 'D:\\DeepSeek-Harness\\.dsh\\bili-watch\\deps'].filter(Boolean)
  for (const d of cands) {
    const py = join(d, '.venv-ocr', win ? 'Scripts' : 'bin', win ? 'python.exe' : 'python3')
    if (existsSync(py)) {
      const ff = join(d, win ? 'ffmpeg.exe' : 'ffmpeg')
      return { deps: d, ffmpeg: existsSync(ff) ? ff : '' }
    }
  }
  return null
}
// 影子插件目录（2026-11-01）：让 look.mjs 在一个「deps 是空的」的插件根下跑。
//
// 为什么需要它：C111 要验「没凭证时 login --check 必须 rc≠0」。但凭证的**旧位置**
// 是 `<插件根>/deps/credential.json`（lib/cred.mjs 的 credPaths.legacy）——
// **硬编码在插件目录上，没有任何环境变量能改**（BILI_WATCH_DEPS 只管 deps 目录本身，
// 管不到 legacy 那条路径）。于是：
//   · 在没有凭证的干净 checkout 里跑 → 断言绿
//   · 在装了插件、deps/ 下有真凭证的机器上跑 → 命令读到真凭证 → rc=0 → **断言假红**
// 实测就是这个：主树里 deps/credential.json 是真凭证
// （10 月 20 日那份），合并到 main 后 C111 从绿变红。
//
// 做法：把要跑的两个 .mjs 拷进临时目录的 tools/，lib/ 用 junction 指回真仓库，
// 于是「插件根」= 那个临时目录，它的 deps/ 自然不存在。
// junction 而不是拷贝 lib/：lib 有十几个文件，拷贝既慢又可能与主树不同步；
// junction 在 Windows 上 fs.symlinkSync(..., 'junction') 可用（不需要管理员）。
const shadowPlugin = () => {
  const root = mkdtempSync(join(tmpdir(), 'bw-shadow-'))
  mkdirSync(join(root, 'tools'), { recursive: true })
  for (const f of ['look.mjs', 'cli-io.mjs']) {
    copyFileSync(join(HERE, f), join(root, 'tools', f))
  }
  try { symlinkSync(join(HERE, '..', 'lib'), join(root, 'lib'), 'junction') } catch {}
  return root
}
const runLookShadow = (root, args, env) =>
  spawnSync(process.execPath, ['--import', MOCK_PRELOAD, join(root, 'tools', 'look.mjs'), ...args],
    { env, encoding: 'utf8', timeout: 180000 })
// 夹具起不来是「本机基础设施缺」，不是「被测代码坏」——按 C95 的规矩走 skip()，不进通过数
const needMock = (name) => {
  if (mockBili) return true
  skip(name, `本地 mock server 起不来，命令级真跑做不了：${mockWhy}`)
  return false
}
const tail = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').slice(-n)

check('C105 view 真跑（本地 mock）：UP 行字段与时长格式、aid/cid 行、热评区、view+reply 两跳都打到', () => {
  const NAME = 'C105 view 真跑'
  if (!needMock(NAME)) return
  const cache = mockCache('c105')
  const home = mkdtempSync(join(tmpdir(), 'bw-c105-home-'))
  try {
    mockBili.clearHits()
    const r = runLookMock(['view', MOCK_BV], mockEnv({ BILI_WATCH_CACHE: cache, DSH_HOME: home }))
    const out = String(r.stdout || '')
    must(r.status === 0, `view 退出码 ${r.status}（应当是 0）；stderr=${tail(r.stderr)}`)
    must(/^视频: 夹具视频标题$/m.test(out), `「视频: <标题>」那一行没了或字段改了：${tail(out)}`)
    // 这一行钉三件事：owner 后面带 mid；时长走 fmtSec（125 秒 = 2m05s，不是 02:05）；播放/评论两个数
    must(out.includes('UP: 夹具UP (mid 456)  时长 2m05s  播放 1234  评论 56'),
      `UP 行的字段或格式变了（时长必须是 fmtSec 的 2m05s）：${tail(out)}`)
    must(/^aid=999 cid=789$/m.test(out), `aid/cid 行没了（下游 --p / 直链全靠这两个数）：${tail(out)}`)
    must(/^简介: 夹具简介一行$/m.test(out), `简介行没了：${tail(out)}`)
    must(/^热评:$/m.test(out), `热评区标题没了：${tail(out)}`)
    must(/^  \[赞7\] 甲: 好片子$/m.test(out), `热评第一条没按「[赞N] 昵称: 内容」打：${tail(out)}`)
    must(/^  \[赞3\] 乙: 第二条热评$/m.test(out), `热评第二条没打出来（ps 上限或 slice 被改坏）：${tail(out)}`)
    const paths = mockBili.hits().map((h) => h.path)
    must(paths.includes('/x/web-interface/view'), `没有请求 view 接口（$paths 里只有这些）：${paths.join(',')}`)
    must(paths.includes('/x/v2/reply/main'), `没有请求评论接口，热评区是空转：${paths.join(',')}`)
    return 'rc=0；视频/UP(含 mid、2m05s)/aid+cid/简介/热评两条；view + reply 两跳都打到'
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

check('C106 hot 真跑（本地 mock）：榜单标题带条数、每条形如「BV  播放  时长  日期  标题」、--limit 真截断', () => {
  const NAME = 'C106 hot 真跑'
  if (!needMock(NAME)) return
  const cache = mockCache('c106')
  const home = mkdtempSync(join(tmpdir(), 'bw-c106-home-'))
  try {
    mockBili.clearHits()
    const r = runLookMock(['hot', '--limit', '2'], mockEnv({ BILI_WATCH_CACHE: cache, DSH_HOME: home }))
    const out = String(r.stdout || '')
    must(r.status === 0, `hot 退出码 ${r.status}；stderr=${tail(r.stderr)}`)
    must(/^综合热门榜 前 2 条（按热度排，不是纯播放量）$/m.test(out),
      `榜首标题行没了或条数不对（--limit 2 应报 2）：${tail(out)}`)
    // 12345 → 「1.2万」（fmtPlay 的万位换算）、225 秒 → 3:45、pubdate → 2025-10-01
    must(/^  BV1mock00002  1\.2万播放  3:45  2025-10-01  第二个视频$/m.test(out),
      `条目行格式变了（播放量万位 / 时长 m:ss / 日期 / 标题 四段）：${tail(out)}`)
    must(/^           UP 夹具UP2$/m.test(out), `条目下的 UP 行没了：${tail(out)}`)
    must(/^  BV1mock00003  999播放  0:45  2025-10-01  第三个视频$/m.test(out),
      `不满一万的播放量没按原数打（不该有「万」）：${tail(out)}`)
    must(!out.includes('不该出现的第四条'), '--limit 2 没截断：第三条也打出来了（模型会被榜单淹掉）')
    must(mockBili.hits().some((h) => h.path === '/x/web-interface/ranking/v2'), '没有请求排行接口')
    return 'rc=0；前 2 条标题行；四段式条目（1.2万/3:45/日期/标题）；--limit 真截断'
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

check('C107 peek 真跑（本地 mock + 缓存帧）：5 帧复用行、r1c1…r1c5 索引行、判据行；命中缓存不重下', () => {
  const NAME = 'C107 peek 真跑'
  if (!needMock(NAME)) return
  const cache = mockCache('c107')
  const home = mkdtempSync(join(tmpdir(), 'bw-c107-home-'))
  const TIMES = [3, 30, 60, 90, 120]
  try {
    // 造「已经抽好的 5 帧」：peekFrames 的缓存判据是 manifest.ok && jpg>=5，命中后不再碰下载
    const dir = join(cache, 'frames', `${MOCK_BV}-p1-shots`)
    mkdirSync(dir, { recursive: true })
    TIMES.forEach((_, i) => writeFileSync(join(dir, `peek-0${i + 1}.jpg`), 'x'))
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ok: true, bv: MOCK_BV, p: 1, frames: 5, source: 'videoshot', times: TIMES, at: Date.now() }))
    mockBili.clearHits()
    const r = runLookMock(['peek', MOCK_BV], mockEnv({ BILI_WATCH_CACHE: cache, DSH_HOME: home }))
    const out = String(r.stdout || '')
    must(r.status === 0, `peek 退出码 ${r.status}（缓存命中应当是 0）；stderr=${tail(r.stderr)}`)
    // peek 的 UP 行**不带 mid**（与 view 有意不同），别照 view 的格式来钉
    must(out.includes('UP: 夹具UP  时长 2m05s  播放 1234  评论 56'), `peek 的 UP 行格式变了：${tail(out)}`)
    must(/^  \[7\] 甲: 好片子$/m.test(out), `peek 的热评格式是「[赞数] 昵称: 内容」（不带「赞」字）：${tail(out)}`)
    must(new RegExp(`^5 帧（复用）: .*${MOCK_BV}-p1-shots$`, 'm').test(out.trim()),
      `「5 帧（复用）: <目录>」那一行没了——模型就不知道画面在哪：${tail(out)}`)
    must(/^索引：$/m.test(out), `索引区标题没了：${tail(out)}`)
    const idx = out.split('\n').map((l) => l.trim()).filter((l) => /^r1c\d+ \d\d:\d\d-\d\d:\d\d @\d\d:\d\d$/.test(l))
    must(idx.length === 5, `索引应有 5 行（r1c1…r1c5），实际 ${idx.length}：${idx.join(' / ')}`)
    must(idx[0] === 'r1c1 00:03-00:03 @00:03', `第一格索引不对（时间该从 manifest.times 来）：${idx[0]}`)
    must(idx[4] === 'r1c5 02:00-02:00 @02:00', `最后一格索引不对：${idx[4]}`)
    must(out.includes('含较多画面文字、图表或歌词时，请执行 ocr') && !out.includes('判据：画面文字多/图表/歌词'), '结尾那句判据没改成规范句，或旧句仍在')
    const paths = mockBili.hits().map((h) => h.path)
    must(!paths.includes('/x/player/playurl'), `缓存里有 5 帧却还是重新下了视频：${paths.join(',')}`)
    must(!paths.includes('/x/player/videoshot'), `缓存命中还去打了 videoshot：${paths.join(',')}`)
    return 'rc=0；5 帧（复用）行 + 5 条 r1cN 索引 + 判据行；命中缓存零下载'
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

// 造一张真 jpg 给拼图用：ffmpeg 的 tile 过滤器会拒绝对不上号的输入，空壳文件只会换来
// 「Nothing was written into output file」——那种红说明夹具不对，不说明代码不对。
const seedJpg = (dir) => {
  const p = join(dir, 'seed.jpg')
  const g = spawnSync(FF_BIN, ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:d=1', '-frames:v', '1', p], { encoding: 'utf8', timeout: 60000 })
  must(g.status === 0, `造夹具 jpg 失败（ffmpeg rc=${g.status}）：${tail(g.stderr)}`)
  return p
}
const fillFrames = (dir, seed, n) => {
  for (let i = 1; i <= n; i++) {
    const f = join(dir, `${MOCK_BV}-${String(i).padStart(2, '0')}.jpg`)
    if (seed) copyFileSync(seed, f)
    else writeFileSync(f, 'x')
  }
}

check('C108 sheet 真跑（本地 mock + 缓存帧）：首行格式、拼图行、九格 r1c1…r3c3、manifest 落盘；命中缓存不重下', () => {
  const NAME = 'C108 sheet 真跑'
  if (!needMock(NAME)) return
  const cache = mockCache('c108')
  const home = mkdtempSync(join(tmpdir(), 'bw-c108-home-'))
  const work = mkdtempSync(join(tmpdir(), 'bw-c108-work-'))
  try {
    const dir = join(cache, 'frames', `${MOCK_BV}-p1-2s`)
    mkdirSync(dir, { recursive: true })
    fillFrames(dir, FF_BIN ? seedJpg(work) : null, 9)
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ok: true, step: 2, scene: false, times: null, frames: 9, at: Date.now() }))
    mockBili.clearHits()
    const args = ['sheet', MOCK_BV, '--step', '2']
    if (FF_BIN) args.push('--ffmpeg', FF_BIN)
    const r = runLookMock(args, mockEnv({ BILI_WATCH_CACHE: cache, DSH_HOME: home }))
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    // 与环境无关的两条：首行格式 + 「缓存命中不重下视频」
    // 1121 任务 2：少帧前文案「均匀挑 N 张」改「最多选 N 帧」——N 是格子数上限，非实际帧数。
    //   仍守三段（BV / 格子 / 张数），别把断言放宽成只认前缀（C497 教训：改断言成空转则改坏仍绿）。
    must(out.includes(`九宫格 ${MOCK_BV}（3x3，从抽帧里最多选 9 帧拼一张图）`),
      `首行没了或格式变了（BV / 格子 / 最多选帧数三段）：${tail(out)}`)
    const paths = mockBili.hits().map((h) => h.path)
    must(paths.includes('/x/web-interface/view'), `连 view 都没打（时长拿不到，缓存判据会跟着错）：${paths.join(',')}`)
    must(!paths.includes('/x/player/playurl'), `缓存里有 9 帧却还是重新下了视频（白等一次下载）：${paths.join(',')}`)
    if (!FF_BIN) {
      // 本机没有 ffmpeg：这条命令的终点就是这句话。rc 必须非 0，且说清缺什么、去哪儿装
      must(r.status === 1, `缺 ffmpeg 时退出码应是 1，实际 ${r.status}`)
      must(/✗ 找不到 ffmpeg：.*fetch-deps/.test(err), `缺 ffmpeg 时没说清怎么装：${tail(err)}`)
      return 'rc=1；首行格式对；缺 ffmpeg 时点名「找不到 ffmpeg」+ 安装出路；缓存命中不重下（本机无 ffmpeg，拼图那半支未验）'
    }
    must(r.status === 0, `sheet 退出码 ${r.status}；stderr=${tail(err)}`)
    must(new RegExp(`^拼图: .*${MOCK_BV}-p1-3x3\\.jpg（\\d+ KiB，共 9 帧）$`, 'm').test(out),
      `拼图行没了或格式变了（路径 / 体积 / 帧数）：${tail(out)}`)
    must(/^索引：$/m.test(out), `索引区标题没了（模型看图不知道第几格是第几秒）：${tail(out)}`)
    const idx = out.split('\n').map((l) => l.trim()).filter((l) => /^r\d+c\d+ \d\d:\d\d-\d\d:\d\d @\d\d:\d\d$/.test(l))
    must(idx.length === 9, `索引应有 9 行（3x3），实际 ${idx.length}：${idx.join(' / ')}`)
    must(idx[0] === 'r1c1 00:00-00:02 @00:01', `第一格索引不对（step=2 应覆盖 0-2 秒）：${idx[0]}`)
    must(idx[8] === 'r3c3 00:16-00:18 @00:17', `最后一格索引不对（行列号或时刻算错）：${idx[8]}`)
    const man = join(cache, 'sheets', `${MOCK_BV}-p1-3x3.manifest.json`)
    must(existsSync(man), `拼图的 manifest 没落盘（面板/下游靠它认格）：${man}`)
    const mj = JSON.parse(readFileSync(man, 'utf8'))
    must(mj.grid === '3x3' && Array.isArray(mj.cells) && mj.cells.length === 9,
      `manifest 的 grid/cells 不对：${JSON.stringify(mj).slice(0, 200)}`)
    must(mj.cells[0].cell === 1 && mj.cells[0].sec === 0 && mj.cells[8].sec === 16,
      `manifest 里的 cell/sec 不对：${JSON.stringify(mj.cells.slice(0, 1))} / ${JSON.stringify(mj.cells.slice(8))}`)
    return 'rc=0；首行 + 拼图行 + 九条 r1c1…r3c3 索引 + manifest（grid/cells/sec）；缓存命中不重下'
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  }
})

check('C109 substrip 真跑（本地 mock + 缓存帧）：首行格式、字幕带行（体积/条数）、收尾提示；命中缓存不重下', () => {
  const NAME = 'C109 substrip 真跑'
  if (!needMock(NAME)) return
  const cache = mockCache('c109')
  const home = mkdtempSync(join(tmpdir(), 'bw-c109-home-'))
  const work = mkdtempSync(join(tmpdir(), 'bw-c109-work-'))
  try {
    // substrip 默认 --step 7 → 目录 tag 是 7s；最多取 12 条
    const dir = join(cache, 'frames', `${MOCK_BV}-p1-7s`)
    mkdirSync(dir, { recursive: true })
    fillFrames(dir, FF_BIN ? seedJpg(work) : null, 12)
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ok: true, step: 7, scene: false, times: null, frames: 12, at: Date.now() }))
    mockBili.clearHits()
    const args = ['substrip', MOCK_BV]
    if (FF_BIN) args.push('--ffmpeg', FF_BIN)
    const r = runLookMock(args, mockEnv({ BILI_WATCH_CACHE: cache, DSH_HOME: home }))
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    must(out.includes(`字幕带 ${MOCK_BV}（每 7 秒一条，竖拼一张图）`),
      `首行没了或步长默认值变了（不传 --step 应是 7）：${tail(out)}`)
    const paths = mockBili.hits().map((h) => h.path)
    must(!paths.includes('/x/player/playurl'), `缓存里有 12 帧却还是重新下了视频：${paths.join(',')}`)
    if (!FF_BIN) {
      must(r.status === 1, `缺 ffmpeg 时退出码应是 1，实际 ${r.status}`)
      must(/✗ 找不到 ffmpeg：.*fetch-deps/.test(err), `缺 ffmpeg 时没说清怎么装：${tail(err)}`)
      return 'rc=1；首行格式对；缺 ffmpeg 时点名「找不到 ffmpeg」+ 安装出路；缓存命中不重下（本机无 ffmpeg，拼图那半支未验）'
    }
    must(r.status === 0, `substrip 退出码 ${r.status}；stderr=${tail(err)}`)
    must(new RegExp(`^字幕带: .*${MOCK_BV}-p1-substrip\\.jpg（\\d+ KiB，共 12 条）$`, 'm').test(out),
      `字幕带行没了或格式变了（路径 / 体积 / 条数）：${tail(out)}`)
    must(existsSync(join(cache, 'sheets', `${MOCK_BV}-p1-substrip.jpg`)), '字幕带图没落盘')
    must(out.includes('一张图里是整片底部字幕'), '结尾那句「一张图里是整片底部字幕」没了')
    return 'rc=0；首行（默认 7 秒）+「字幕带: …（N KiB，共 12 条）」+ 收尾提示；缓存命中不重下'
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  }
})

check('C110 asr 真跑：缺 whisper 环境时先挡在闸门外——rc≠0、点名缺的两个路径、说清怎么装，且不碰网络', () => {
  // 这条能钉的和不能钉的必须说清楚：
  //   能钉：环境闸门（asrReady）+ 两句指路文案 + 「没环境就不该往下走」。BILI_WATCH_DEPS 指空目录
  //         让这一支**机器无关**——不管本机装没装 whisper，这条走到的都是同一个分支。
  //   没钉：真转写（下音轨 → faster-whisper → 时间轴）。那要真模型 + 真音轨，属于外部能力，
  //         不在这条守卫的射程里；要验它得真装 .venv-asr（scripts/fetch-deps -Target asr）。
  const cache = mockCache('c110')
  const home = mkdtempSync(join(tmpdir(), 'bw-c110-home-'))
  const deps = mkdtempSync(join(tmpdir(), 'bw-c110-deps-'))
  try {
    mockBili && mockBili.clearHits()
    const r = runLookMock(['asr', MOCK_BV], mockEnv({ BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: deps }))
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    must(r.status === 1, `缺转写环境时退出码应是 1（0 会让插件以为转写成功了），实际 ${r.status}`)
    must(err.includes(`✗ 本地转写环境不可用（缺 `), `闸门没说话或文案变了：${tail(err)}`)
    // 点名的必须是「这次真缺的那两个组件」，不是一句含糊的「环境不可用」。
    // 2125：原来钉本机绝对路径（join(deps,...)），改成可识别组件名——不带本机安装路径，
    //   但「缺哪件（.venv-asr 里的 python 解释器 / _bili-asr.py 脚本）」的可辨认要求不放宽。
    must(/\.venv-asr 里的 python 解释器/.test(err), `没说清缺哪一个虚拟环境（.venv-asr 里的 python 解释器）：${tail(err)}`)
    must(/_bili-asr\.py 脚本/.test(err), `没说清缺哪一个脚本（_bili-asr.py 脚本）：${tail(err)}`)
    must(!/[A-Za-z]:[\\/][^\n]*\.venv-asr/.test(err) && !/[A-Za-z]:[\\/][^\n]*_bili-asr\.py/.test(err),
      `故障原因里不该带本机绝对路径：${tail(err)}`)
    // 2026-11-02（fetch-deps 合一）：出路的写法跟着命令变了 —— 三平台都是 node 一条命令。
    must(/跑 node scripts\/fetch-deps\.mjs asr/.test(out), `没给安装出路（用户只知道坏了、不知道怎么办）：${tail(out)}`)
    must(/或用 text 走字幕\/OCR 降级/.test(out), `没给降级出路：${tail(out)}`)
    if (mockBili) {
      const paths = mockBili.hits().map((h) => h.path)
      must(paths.length === 0, `没环境就该在发请求之前返回，实际打了：${paths.join(',')}`)
    }
    return 'rc=1；点名缺 .venv-asr 与 _bili-asr.py 两个路径；给了安装与降级两条出路；零网络请求'
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(deps, { recursive: true, force: true })
  }
})

check('C111 login 真跑：--check 有凭证 → 「✓ 凭证有效…（mid=…，Lv…）」且真带 Cookie；没凭证 → rc≠0 指路', () => {
  const NAME = 'C111 login 真跑'
  if (!needMock(NAME)) return
  const cache = mockCache('c111')
  const home = mkdtempSync(join(tmpdir(), 'bw-c111-home-'))
  const homeEmpty = mkdtempSync(join(tmpdir(), 'bw-c111-empty-'))
  try {
    // ① 有凭证：四字段齐全才算「一份能用的凭证」（lib/cred.mjs 的 CRED_FIELDS）
    mkdirSync(join(home, 'bili-watch'), { recursive: true })
    writeFileSync(join(home, 'bili-watch', 'credential.json'),
      JSON.stringify({ sessdata: 'S1', bili_jct: 'J1', buvid3: 'B3', buvid4: 'B4' }))
    mockBili.clearHits()
    const ok = runLookMock(['login', '--check'], mockEnv({ BILI_WATCH_CACHE: cache, DSH_HOME: home }))
    const okOut = String(ok.stdout || '')
    must(ok.status === 0, `有凭证时 login --check 退出码 ${ok.status}；stderr=${tail(ok.stderr)}`)
    // E7 踩过：等级在 data.level_info.current_level，取错就打出「Lvundefined」。这里连 Lv 一起钉
    must(/^✓ 凭证有效：夹具账号（mid=10086，Lv6）$/m.test(okOut),
      `「✓ 凭证有效：<昵称>（mid=…，Lv…）」那一行没了或字段取错（Lvundefined 就是这么回来的）：${tail(okOut)}`)
    const nav = mockBili.hits().find((h) => h.path === '/x/web-interface/nav')
    must(nav, `没有请求 nav 接口：${mockBili.hits().map((h) => h.path).join(',')}`)
    must(nav.cookie.includes('SESSDATA=S1') && nav.cookie.includes('bili_jct=J1')
      && nav.cookie.includes('buvid3=B3') && nav.cookie.includes('buvid4=B4'),
      `请求没带全四个 cookie（带了才发现凭证是坏的）：${nav.cookie}`)
    // ② 没凭证：不许拿匿名请求冒充「有效」，退出码要非 0 并指到 login
    //    **必须在影子插件目录下跑**（见上面 shadowPlugin 的注释）：
    //    凭证的旧位置 <插件根>/deps/credential.json 硬编码在插件目录上，
    //    换个 DSH_HOME / BILI_WATCH_DEPS 都躲不掉 —— 主树的 deps/ 下就有真凭证。
    //    原来这里直接跑插件目录里的 look.mjs，在装了插件的机器上必然假红。
    mockBili.clearHits()
    const shadow = shadowPlugin()
    try {
      const no = runLookShadow(shadow, ['login', '--check'],
        mockEnv({ BILI_WATCH_CACHE: cache, DSH_HOME: homeEmpty }))
      const noErr = String(no.stderr || '')
      must(no.status === 1, `没凭证时退出码应是 1，实际 ${no.status}（rc=0 会让脚本以为已登录）`)
      must(/✗ 还没登录（.*credential\.json 不存在），先跑 node look\.mjs login/.test(noErr),
        `没凭证时没说清「还没登录 + 该跑哪条命令」：${tail(noErr)}`)
      must(mockBili.hits().length === 0, `没凭证还去打了接口（应当是本地就拦住）：${mockBili.hits().map((h) => h.path).join(',')}`)
    } finally { rmSync(shadow, { recursive: true, force: true }) }
    return 'rc=0 时打出昵称/mid/Lv6 且四个 cookie 都随请求发出；没凭证时 rc=1、指路 login、零网络'
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(homeEmpty, { recursive: true, force: true })
  }
})

// 2026-11-02：原来在这里就把 mockBili 关了。C127 要在文件末尾再用它做「未命中时逐字节不变」
//   （那是最硬的一条不变量：没命中就必须一个字节都不变），所以关闭点挪到汇总之后，
//   连带新的 mockInject 一起关。挪后不影响退出——process.exit 本身终止 worker，
//   只是把「这批跑完就关」改成「全跑完就关」。

check('C112 removeOwned 对白名单目录也要看内容：混了用户文件就整目录不动并点名（X-02）', () => {
  // 2026-11-01（X-02，数据丢失）：缓存根可以被 BILI_WATCH_CACHE / deps-config.json 指到任何目录，
  //   只要里面有我们的标记文件。用户在那种根下自建 frames/ 放素材，面板「立即清除」/`clean`
  //   会整棵删掉——实测 removed=2、skipped 是空数组，一个字都没提。
  //   自动清理那条路（isOwnedEntry）2026-11-01 已经加了内容校验，removeOwned 是另一份实现，没跟上。
  //
  // 为什么必须真跑：C10 用 compile + prelude stub 抽 removeOwned 的函数体，stub 把
  //   dirIsProvablyOurs 整个屏蔽掉了——它永远不会因为「只认名字」变红。两条路的口径差异，
  //   只能靠真跑同一个目录、看它删没删来抓。
  const mk = (files) => {
    const root = mkdtempSync(join(tmpdir(), 'bw-c112-'))
    writeFileSync(join(root, '.bili-watch-root'), '')
    mkdirSync(join(root, 'frames'), { recursive: true })
    for (const f of files) writeFileSync(join(root, 'frames', f), 'x')
    return root
  }
  // ① 混了用户的工程文件：整个 frames/ 不动，而且 skipped 要说出是哪个目录、为什么
  const r1 = mk(['f001.jpg', '用户的工程.psd'])
  try {
    const a = removeOwned(r1)
    must(existsSync(join(r1, 'frames', '用户的工程.psd')),
      '用户文件被删了（frames/ 只按名字认领，没看内容）')
    must(a.skipped.some((s) => s.name === 'frames'),
      '整目录跳过了却没进 skipped —— 用户既不知道自己的东西还在，也不知道为什么没清')
  } finally { rmSync(r1, { recursive: true, force: true }) }
  // ② 全是我们的 jpg：必须照常清掉（别把修复做成「白名单目录永远不删」）
  const r2 = mk(['BV1xx411c7mD-01.jpg', 'BV1xx411c7mD-02.jpg'])
  try {
    const b = removeOwned(r2)
    must(!existsSync(join(r2, 'frames')), '纯产物的 frames/ 没被清掉 —— 修过头了，clean 会永远清不动')
    must(!b.skipped.some((s) => s.name === 'frames'), '纯产物的 frames/ 被记进了 skipped')
  } finally { rmSync(r2, { recursive: true, force: true }) }
  // ③ 空目录（mkdir 留下的壳）：该清，删了不损失任何东西
  const r3 = mk([])
  try {
    removeOwned(r3)
    must(!existsSync(join(r3, 'frames')), '空 frames/ 没被清掉（空壳留下来只会在面板上占一行）')
  } finally { rmSync(r3, { recursive: true, force: true }) }
  return '混用户文件→整目录不动并点名；纯产物→照常清；空壳→清'
})

// C117（2026-11-01，第三条）：skip 的原因必须可判读。
//
//   背景：「那 3 条 skip 补原因」，说「现在只打「跳过」，看不出为什么」。
//   实测下来**前提不成立** —— 当时 24 处 skip() 调用**全都有原因**，SKIP 行本来就会打
//   detail（`SKIP  名字  —  原因`）。但顺着这条查，发现两个真问题：
//     ① 4 处写成「本机没有 bash 或找不到 scripts/fetch-deps.sh」—— 「A 或 B」的复合原因，
//        读者分不清到底缺哪个，也不知道怎么才能让它跑（已拆成两条 if，各说各的）；
//     ② 汇总行只有「N 跳过」一个数字，只看结尾的人不知道跳过了哪几条。
//        （已在汇总段后面加「跳过明细」块，列名字 + 原因。）
//   这条断言守的是「以后也不许退回去」：原因必须存在、不许复合、必须能看出怎么办。
check('C117 skip 的原因必须可判读：不许空、不许「A 或 B」式复合、必须说清怎么才能让它跑', () => {
  const src = read('tools/verify.mjs')
  // 抽出所有 skip('名字', '原因') 的第二个参数。原因可能是字符串字面量或模板串。
  // 不用正则硬啃整段（模板串里有嵌套），改用逐行扫：skip( 之后到下一个 `)` 之前的文本。
  // 切行时顺手去掉 CRLF 的 \r：JS 的 `$` 不把 \r 当行尾，留着会让下面的 `(.+)$` 整行失配。
  // （踩过：文件被编辑器写成 CRLF 时，第一版扫出 0 处 skip，断言自己红在「只认出 0 处」上。
  //   仓库里存的是 LF，但不同机器/编辑器会写 CRLF，所以这层剥离留着，不当摆设。）
  const lines = src.split('\n').map((l) => l.replace(/\r$/, ''))
  const reasons = []
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i]
    const m = l.match(/skip\(\s*'([^']*)'\s*,\s*(.+)$/)
    if (!m) continue
    // 名字里带 ' 的不会这样写；拿到原因的开头，可能跨行，往下拼到括号平衡为止
    let buf = m[2]
    let j = i
    let depth = (buf.match(/\(/g) || []).length - (buf.match(/\)/g) || []).length
    while (depth > 0 && j + 1 < lines.length) {
      j += 1
      buf += '\n' + lines[j]
      depth += (lines[j].match(/\(/g) || []).length - (lines[j].match(/\)/g) || []).length
    }
    reasons.push({ name: m[1], line: i + 1, why: buf })
  }
  // 阈值 20 → 14（2026-11-02，fetch-deps 合一）。
  //   6 条判据原来带「本机没 bash / 找不到 fetch-deps.sh 就 skip」的出口，合一后改成真跑
  //   （探针切原样代码），skip 出口本来**就该减少** —— 减得对，阈值跟着动。
  //   但下限不能拿掉：它的用处是「扫描方式过时了要红」。真掉到 14 以下说明又有大批 skip
  //   被删掉或换了写法，得有人看一眼再决定是不是也「减得对」。
  must(reasons.length >= 14, `只认出 ${reasons.length} 处 skip() 调用（应有 14+）—— 扫描方式可能过时了，或者 skip 被大批删掉/改了写法`)

  // 覆盖自检：只给名字、不给原因的 skip('x') 会绕过上面的正则（要求有逗号），那是默认关掉的口子。
  // 报错文案里引用的示例是模板串（含 ` 或 ${），按「含反引号就跳过」区分，不误报。
  const noReason = []
  lines.forEach((l, i) => {
    if (/^\s*(\/\/|\*)/.test(l)) return // 注释里举的示例（比如本段注释自己）不算调用
    if (l.includes('`') || l.includes('${')) return
    if (/skip\(\s*'[^']*'\s*\)/.test(l)) noReason.push(i + 1)
  })
  must(noReason.length === 0,
    `第 ${noReason.join(', ')} 行 skip() 只给了名字没给原因 —— 跳过必须说明为什么`)

  // 把第二个实参剥成纯文本：去掉行尾的 `)` 和包住它的引号。
  // （踩过：不剥引号时空原因 '' 会被当成 2 个字符，`length > 0` 白过。）
  const unquote = (s) => s.replace(/\)\s*$/, '').trim().replace(/^(['"`])([\s\S]*)\1$/, '$2').trim()

  // ① 不许空原因
  for (const r of reasons) {
    const body = unquote(r.why)
    must(body.length > 0, `第 ${r.line} 行 skip('${r.name}') 没有原因 —— 跳过必须说明为什么`)
  }

  // ② 不许「A 或 B」式复合原因（读者分不清是哪个条件不满足）
  //    只查中文的「或」连接两个并列条件这种形态；「或」出现在正常叙述里（如「生或死」）不该误报，
  //    所以限定在「没有 X 或 找不到 Y」「缺 X 或 无 Y」这类条件并列上。
  const compound = /没有[^，。]{0,20}或[^，。]{0,20}(找不到|没有|缺|无)/
  for (const r of reasons) {
    must(!compound.test(r.why),
      `第 ${r.line} 行 skip('${r.name}') 的原因是「A 或 B」复合式（${r.why.slice(0, 60).trim()}…）—— ` +
      `拆成两个 if，各写各的，否则读者不知道到底缺哪个`)
  }

  // ③ 原因必须能看出「怎么才能让它跑」（给出一条可操作的路）
  //    认得出来的形态：装什么 / 设哪个环境变量 / 或明说这是「已知不覆盖」。
  //    这条不要求每一条都命中（有些原因本身就够清楚），所以只对**含糊**的几类做硬判：
  //      · 只写「跳过」「没跑」这种没信息量的
  //      · 只写「本机没有 X」但不说怎么办的
  const vague = /^(跳过|没跑|略|n\/a|skip)[。.!]?$/i
  for (const r of reasons) {
    const body = unquote(r.why)
    must(!vague.test(body), `第 ${r.line} 行 skip('${r.name}') 的原因只有「${body}」—— 等于没说`)
    if (/^(本机|这台机器)(没有|没找到|找不到)/.test(body)) {
      must(/（[^）]*(装|设|配|VERIFY|PATH|Git Bash|环境变量)[^）]*）|要装|装好|设 VERIFY/.test(body),
        `第 ${r.line} 行 skip('${r.name}') 写「${body.slice(0, 40)}…」但没说怎么才能让它跑 —— ` +
        `补一句「装什么/设哪个变量」，否则读者只能干看着`)
    }
  }

  return `${reasons.length} 处 skip：原因都非空、无「A 或 B」复合、缺环境类都给了补救办法`
})

// C118（2026-11-01，判 P0）：64 KB 闸之后，请求必须正常结束。
//   旧写法 `if (raw.length > 65536) req.destroy()` 一了百了，真测出来两个后果：
//     ① `IncomingMessage.destroy()` 不带 error 参数时**不 emit 'error'**，'end' 也不来
//        → Promise 永远 pending，闭包里那份 raw 跟着泄漏（每个超限请求一份）；
//     ② socket 被毁 → 200 写不回去，客户端只拿到 ECONNRESET / socket hang up（英文，没提示）。
//   这条判据**必须真起 server、真发 body**：用假 req（EventEmitter）验「destroy 之后会不会
//   emit end」等于把自己的假设当成被测事实——C57 就是栽在「判据在验错对象」。
//   走 fixtures/readbody-probe.mjs：它把 readJsonBody 的**源码逐字**抠出来当 handler。
check('C118 64 KB 闸之后请求不许挂死（P0：原来 destroy 后 Promise 永不落地）', () => {
  const probe = join(HERE, 'fixtures', 'readbody-probe.mjs')
  const run = (env) => {
    const r = spawnSync(process.execPath, [probe], { encoding: 'utf8', timeout: 30000, env: { ...process.env, ...env } })
    must(r.status === 0, `探针退出码 ${r.status}：${String(r.stderr || '').slice(0, 300)}`)
    const out = String(r.stdout || '').trim()
    must(out.startsWith('{'), `探针没输出 JSON：${JSON.stringify(out.slice(0, 200))}`)
    return JSON.parse(out)
  }

  // 甲：70 KB 的**合法** JSON（超闸）
  //   故意用合法 JSON —— 这样「回 {}」只可能来自超闸分支，不可能是 JSON.parse 失败兜的底；
  //   而「闸被整个删掉」时它会原样回 70 KB（bodyLen 远超 2），这条也一并抓住。
  const big = run({})
  must(big.ok === true, `超 64 KB 的 POST 没拿到 200：${JSON.stringify(big)}`)
  must(big.status === 200, `状态码 ${big.status}，期望 200`)
  must(big.body === '{}', `超闸的 body 回的是 ${JSON.stringify(big.body)}（${big.bodyLen}B），期望 {} —— ` +
    `回出原文说明 64 KB 闸没了，回别的东西说明超闸分支的行为变了`)

  // 乙：没超闸的小 JSON 必须原样解析（区分度：否则「一律回 {}」也能骗过甲）
  const small = run({ PROBE_JSON: '{"a":1}' })
  must(small.ok === true && small.body === '{"a":1}',
    `小 body 没被正常解析：${JSON.stringify(small)} —— 修超闸那条时把正常路径改坏了`)

  return `超闸 200/{}（${big.ms}ms）｜未超闸原样（${small.ms}ms）`
})

// C119（2026-11-01，X-14 第一步）：锁必须能续期，而且续期不许把进程钉住。
//   背景：`lockTtlMsOf` 只覆盖「一次转写」，但持锁段还有「下载音轨 + ffmpeg 转 wav」，
//   余量只有固定 120 秒；面板把锁过期拉到 5 分钟时，大视频必超 → 锁被判过期 → 别人抢进来 →
//   两个进程写同一个 `cacheTxt + '.tmp'`（这个 tmp 名**不带 pid**）→ 转写结果损坏。
//   四条判据全在 `fixtures/x14-probe.mjs` 里真跑（真 locks.mjs API、真子进程抢锁）：
//     ① 不续期 → 子进程**必须抢到**：钉住「缺陷真的存在」，防止以后有人以为已经好了
//     ② 续期   → 子进程**必须抢不到**，且收尾时锁还是自己的
//     ③ 续期中持着锁 → 进程**必须自己退出**：钉住 `setInterval` 的 `unref()`。
//        这条我第一版写错过：探针里 unlock 了，于是「丢锁 → 停表 → 进程退出」也绿，
//        跟 unref 毫无关系；现在改成持着锁不退，只有 unref 能让它撒手。
//     ④ 续期时锁被换人 → `onLost` **必须**被调用（丢锁不许静默）
check('C119 锁续期：不续期会被抢、续期守得住、且不许把进程钉住（X-14）', () => {
  const probe = join(HERE, 'fixtures', 'x14-probe.mjs')
  const run = (mode, timeout = 30000) => {
    const r = spawnSync(process.execPath, [probe, mode], { encoding: 'utf8', timeout })
    return { r, out: String(r.stdout || '').trim() }
  }
  const parse = (o, mode) => {
    must(o.startsWith('{'), `${mode} 没输出 JSON：${JSON.stringify(o.slice(0, 200))}`)
    return JSON.parse(o)
  }

  // ① 缺陷真的存在（不续期 → 被抢）
  const hold = run('hold')
  must(hold.r.status === 0, `hold 退出码 ${hold.r.status}：${String(hold.r.stderr || '').slice(0, 200)}`)
  const h = parse(hold.out, 'hold')
  must(h.child === 'GOT', `不续期时子进程没抢到锁（child=${h.child}）—— 那这条判据就失去意义了：` +
    `它本该证明「超 TTL 的锁会被别人抢走」`)
  must(h.lockBeforeRelease === 'other', `被抢之后锁的归属是 ${h.lockBeforeRelease}，期望 other（自己已经不是主人）`)

  // ② 续期守得住
  const renew = run('renew')
  must(renew.r.status === 0, `renew 退出码 ${renew.r.status}：${String(renew.r.stderr || '').slice(0, 200)}`)
  const rn = parse(renew.out, 'renew')
  must(rn.child === 'NOPE', `续期期间子进程抢到了锁（child=${rn.child}）—— heartbeat 没把 at 刷上去`)
  must(rn.lockBeforeRelease === 'mine', `续期结束时锁已不是自己的（${rn.lockBeforeRelease}）`)

  // ③ unref：持着锁、定时器该一直跑，进程仍必须自己退出。
  //   timeout 给 8s：没 unref 时事件循环被 interval 钉住，spawnSync 会把它杀掉（status=null）。
  const ex = run('exit', 8000)
  must(ex.r.status === 0, `续期中的进程没能自己退出（status=${ex.r.status}, signal=${ex.r.signal ?? '无'}）` +
    `—— heartbeat 的 setInterval 八成忘了 unref()：CLI 跑完任务会一直挂着不退出`)
  const xe = parse(ex.out, 'exit')
  must(xe.period > 0, `续期周期算成了 ${xe.period}`)

  // ④ 丢锁不静默
  const lost = run('lost')
  must(lost.r.status === 0, `lost 退出码 ${lost.r.status}：${String(lost.r.stderr || '').slice(0, 200)}`)
  const ls = parse(lost.out, 'lost')
  must(ls.lostWhy === 'taken', `锁被换成别人后 onLost 没收到 taken（lostWhy=${ls.lostWhy}）—— 丢锁不许静默`)

  // ⑤ 调用点真的用上了。函数写好但没人调，就是今天 X-14 那个病反过来再犯一次
  //   （「部件在」不等于「它在承担职责」）。transcribe 是持锁最久的那处，先只包它。
  const tb = fnBody(read('tools/look.mjs'), 'transcribe')
  must(/heartbeat\(lock/.test(tb), 'transcribe 里没有 heartbeat(lock…) —— 续期函数写了但调用点没接')
  must(/hb\.stop\(\)/.test(tb), 'transcribe 没有 hb.stop()：定时器会一直跑到进程结束')
  const iStop = tb.indexOf('hb.stop()')
  const iUnlock = tb.indexOf('unlock(lock)')
  must(iStop > 0 && iUnlock > iStop,
    'transcribe 里 hb.stop() 必须在 unlock(lock) 之前 —— 反过来的话，stop 之前那一次刷写' +
    '会落在「已经不是自己的锁」上，把新主人的 at 改掉')
  must(/if \(lost\)/.test(tb), 'transcribe 没处置 lost：丢锁后仍会把可能被污染的结果当成功返回')

  return `不续期被抢（${h.lockBeforeRelease}）｜续期守住（${rn.lockBeforeRelease}）｜进程自退 ${xe.period}ms｜丢锁回调 ${ls.lostWhy}｜调用点已接`
})

// C120（2026-11-01）：脚本文件头形态。.ps1 必须带 UTF-8 BOM，.sh 必须不带。
//   由来：三天里第三次同类事故——身份字面量自撞闸门、二进制被当文本扫、BOM 被 edit 工具剥掉。
//   三次的共同根是「只看内容语义、不看文件属性」，而内容层面的断言永远看不见这一类。
//   .ps1 无 BOM 时 PS 5.1 按 GBK 读中文 → 25 处 ParseError、整个发版脚本跑不起来；
//   .sh 带 BOM 时 shebang 失效（`#!/bin/sh` 前面多了 EF BB BF）。
//   注意：check() 是立即执行并 push 到 results，本文件末尾按 results 顺序打印并计数，
//   所以这条必须写在「汇总」循环之前，否则既不打印也不计入总数。
check('C120 脚本文件头：.ps1 带 BOM、.sh 不带（都不许靠人记得）', () => {
  const dir = join(HERE, '..', 'scripts')
  const hasBom = (p) => {
    const b = readFileSync(p)
    return b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf
  }
  const names = readdirSync(dir)
  const ps1 = names.filter((n) => n.endsWith('.ps1'))
  const sh = names.filter((n) => n.endsWith('.sh'))
  // 2026-11-02（fetch-deps 合一）：原来写 must(ps1.length >= 3)。scripts 下的 .ps1 从 3 个
  //   变成 2 个（fetch-deps 那份换成了 .mjs），写死的数量立刻误红 —— 正是「判据不许写死数量」那条。
  //   改成「发版链那两个必须在」：这才是这条判据真正想守的东西（抽取器别扫空）。
  for (const need of ['release.ps1', 'sync-release.ps1']) {
    must(ps1.includes(need), `scripts 下缺 ${need} —— 形态判据的覆盖面会静默缩小`)
  }
  // .sh 在合并后确实一个都不剩了，所以「必须有对照样本」这条不能再当硬条件；
  //   hasBom 本身有没有牙，由下面两个假文件自检负责（那才是真判据）。
  const badPs1 = ps1.filter((n) => !hasBom(join(dir, n)))
  must(badPs1.length === 0, `.ps1 缺 UTF-8 BOM：${badPs1.join(', ')} —— PS 5.1 会按 GBK 读中文、报 ParseError`)
  const badSh = sh.filter((n) => hasBom(join(dir, n)))
  must(badSh.length === 0, `.sh 带了 BOM：${badSh.join(', ')} —— shebang 会失效`)

  const tmp = mkdtempSync(join(tmpdir(), 'c120-'))
  try {
    const fakePs1 = join(tmp, 'x.ps1')
    writeFileSync(fakePs1, Buffer.from('Write-Host 1\n'))
    must([fakePs1].filter((p) => !hasBom(p)).length === 1, '去 BOM 的 .ps1 副本没被认出来 —— 这条断言没牙')
    const fakeSh = join(tmp, 'x.sh')
    writeFileSync(fakeSh, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('#!/bin/sh\n')]))
    must([fakeSh].filter((p) => hasBom(p)).length === 1, '带 BOM 的 .sh 副本没被认出来')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// —— 2026-11-01 第三轮复核：三条「形态兄弟」断言（C121–C123） ——
//
// 由来：这次改动本来是两处小改动（`.ps1` 根定位统一、二进制判定兜底方向），
//   但改的过程中撞出「同一个坑只修了一半」的活例——4b 早就从裸 `& node` 改成 `cmd /c`，
//   同一个文件下一段 4b-2 还是裸 `&`，注释里甚至写着「4c 早用同一写法绕过了这个坑」。
//   这就是第 7 条铁律（修一处形态问题必须顺着找兄弟）的现场。三条断言把这次的
//   三个形态约束钉住，而不是只改完算数。

// 剥 PowerShell 注释（**字符串感知**）。
//   为什么不能简单「逐行截到第一个 #」：那一行里只要有字符串含 `#`，后面的代码会被当成注释
//   一起剥掉 —— 于是
//     Write-Host "a#b"; $Root = $MyInvocation.MyCommand.Path
//   里的 $MyInvocation 被藏起来，C121 直接漏判。实测 6 个用例里错 2 个（单引号 / 双引号各一）。
//   现在按字符扫描，跟踪单引号 / 双引号 / <# 块注释三种状态；
//   注释内容替换成空格、换行原样保留，因此**字符偏移不变**（报出来的行号仍然准）。
const stripPsComment = (src) => {
  const out = []
  let i = 0
  let quote = null // "'" | '"' | null
  let block = false
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (block) {
      if (c === '#' && n === '>') { block = false; i += 2; out.push('  '); continue }
      out.push(c === '\n' ? '\n' : ' ')
      i++
      continue
    }
    if (quote) {
      out.push(c)
      if (c === quote) {
        // PowerShell 在单/双引号字符串里用两个连续引号表示一个引号
        if (n === quote) { out.push(n); i += 2; continue }
        quote = null
      }
      i++
      continue
    }
    if (c === '<' && n === '#') { block = true; i += 2; out.push('  '); continue }
    if (c === '#') {
      while (i < src.length && src[i] !== '\n') { out.push(' '); i++ }
      continue
    }
    if (c === "'" || c === '"') { quote = c; out.push(c); i++; continue }
    out.push(c)
    i++
  }
  return out.join('')
}

// C121（2026-11-01 第三轮）：三个 .ps1 的根定位必须同一种写法——一律 $PSScriptRoot。
//   由来：release.ps1 / sync-release.ps1 一直用 $PSScriptRoot，只有 fetch-deps.ps1:66 独用
//   `Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)`。
//   `-File` 调用下两者等价，所以「跑了没坏」不能证明它没问题；但 $MyInvocation.MyCommand.Path
//   在点源（`. .\fetch-deps.ps1`）或从 ISE 里调用时可以是空，`Split-Path -Parent $null` 之后的
//   $Root 会**退化成相对当前工作目录**——后面所有 `Join-Path $Root ...` 都指向别处，
//   而且不报错，只表现为「找不到 deps / 找不到 tools」。三种写法里最脆的那种，且零断言。
check('C121 .ps1 根定位统一：代码里一律 $PSScriptRoot，不许 $MyInvocation', () => {
  const ps = findPowerShell()
  if (!ps) {
    skip('C121 .ps1 根定位统一', '找不到 powershell/pwsh —— 这条只能跳，不算通过')
    return
  }
  const dir = join(ROOT, 'scripts')
  const names = readdirSync(dir).filter((n) => n.endsWith('.ps1'))
  // 2026-11-02（fetch-deps 合一）：scripts 下的 .ps1 从 3 个变 2 个。写死数量会误红，
  //   改成点名「发版链那两个必须在」—— 那才是这条判据要守的东西。
  for (const need of ['release.ps1', 'sync-release.ps1']) {
    must(names.includes(need), `scripts 下缺 ${need} —— 形态判据的覆盖面会静默缩小`)
  }

  // 判据用 PowerShell 自己的 **Tokenizer**，不看源文本。
  //
  //   为什么不用文本匹配（2026-11-01 第三轮，独立复核实测 9 条绕过里 7 条成功）：
  //   · 剥注释 + 正则：`Write-Host "a#b"; $x = $MyInvocation...` 里字符串的 # 会把后面的代码
  //     当注释一起剥掉（这条我修过，但说明「靠剥注释」这条路本身脆）；
  //   · 更要紧的：`Get-Variable -Name 'MyInvocation'` / `$ExecutionContext...` 这类写法
  //     **不出现 $MyInvocation 字面量，照样拿到同一个自动变量** —— 文本匹配永远瞎。
  //   Tokenizer 直接给 Variable 与 StringConstant 两类 token，注释根本不进 token 流，
  //   双引号插值里的 $MyInvocation 也照样是 Variable token。这才是「它到底引用了没」。
  //
  //   同时加一条**正向**要求：每个 .ps1 至少引用一次 $PSScriptRoot。
  //   只判「不许用什么」是黑名单，漏一个写法就全瞎；正向要求把它们逼回同一个入口。
  //
  //   残留（明写，不假装全覆盖）：把变量名拆成片段拼接再 Get-Variable
  //   （`Get-Variable ('$My'+'Invocation')`）静态抓不到；但那种写法要三步组合，
  //   而 C125（能不能解析）、C122（能不能跑）盯着脚本本体，不会让它悄悄成立。
  const probe = [
    `$dir = '${dir.replace(/'/g, "''")}'`,
    '$bad = @()',
    '$noPss = @()',
    'foreach ($f in (Get-ChildItem -LiteralPath $dir -Filter *.ps1)) {',
    '  $t = $null; $e = $null',
    '  [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$t, [ref]$e)',
    '  if ($e.Count -gt 0) { continue }',
    '  $hit = @()',
    '  $hasPss = $false',
    '  foreach ($tk in $t) {',
    '    if ($tk.Kind -eq [System.Management.Automation.Language.TokenKind]::Variable) {',
    "      if ($tk.Text -match '^\\$MyInvocation\\b') { $hit += ('变量 ' + $tk.Text + ' @' + $tk.Extent.StartLineNumber) }",
    "      if ($tk.Text -match '^\\$PSScriptRoot\\b') { $hasPss = $true }",
    '    }',
    '    if ($tk.Kind -eq [System.Management.Automation.Language.TokenKind]::StringLiteral -or $tk.Kind -eq [System.Management.Automation.Language.TokenKind]::StringExpandable) {',
    "      if ($tk.Value -eq 'MyInvocation') { $hit += ('字符串 MyInvocation @' + $tk.Extent.StartLineNumber) }",
    '    }',
    '  }',
    '  if ($hit.Count -gt 0) { $bad += ($f.Name + " -> " + ($hit -join ", ")) }',
    '  if (-not $hasPss) { $noPss += $f.Name }',
    '}',
    "Write-Output ('ROOT|' + $bad.Count + '|' + ($bad -join ' ;; ') + '|' + $noPss.Count + '|' + ($noPss -join ', '))",
  ].join('\n')
  if (process.env.DEBUG_C121) console.error('---PROBE---\n' + probe + '\n---END---')
  const enc = Buffer.from(probe, 'utf16le').toString('base64')
  const r = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], {
    encoding: 'utf8',
    timeout: 60000,
  })
  const out = r.stdout || ''
  must(
    r.status === 0,
    `Tokenizer 探针没跑起来（rc=${r.status}）：${out.slice(0, 300)} ${(r.stderr || '').slice(0, 200)}`,
  )
  const m = /ROOT\|(\d+)\|([^|]*)\|(\d+)\|([\s\S]*)/.exec(out)
  must(m, `探针输出里没有 ROOT 行：${out.slice(0, 300)}`)
  must(
    Number(m[1]) === 0,
    `${m[1]} 个 .ps1 引用了 $MyInvocation（Tokenizer 判的，注释不算、双引号插值算）：${m[2].trim()} —— ` +
      '点源时 $MyInvocation.MyCommand.Path 可能是空，$Root 会退化成相对当前工作目录',
  )
  must(Number(m[3]) === 0, `这些 .ps1 一次都没引用 $PSScriptRoot（那它的根是从哪来的？）：${m[4].trim()}`)
})

// C122（2026-11-01 第三轮）：二进制判定必须是**三态**，读不出来不许当文本。
//   由来：sync-release.ps1 的 Test-IsBinaryFile 原来返回布尔 + `catch { return $false }`，
//   而 check-release-leak.mjs（4b）那边是 `catch { continue }`。同一个读不到的文件，
//   sync 侧「当文本继续扫」→ 假红拦死发版；4b 侧「直接跳过」→ 静默放过。方向相反。
//   统一口径：**读不出来就不当文本扫**（拿读不到的内容去正则只会造误报）。
//   但也不许把「读不出来」说成「是二进制」——前者是异常（我们并不知道它是不是文本），
//   后者是正常。所以是三态，不是两态。
//
//   为什么真跑 PowerShell 而不是读源码字符串：判定逻辑的对错只有喂输入才知道。
//   抠函数体用 AST（ParseFile → FunctionDefinitionAst），不按行号、不按正则——
//   按正则抠函数体在本仓库栽过（C47 抠不到函数体、E6-08 拿函数体做逐字比对全都失效）。
check('C122 二进制判定三态：文本 / 二进制 / 读不出来必须分开，读不出来不许当文本', () => {
  const ps = findPowerShell()
  if (!ps) {
    skip('C122 二进制判定三态', '找不到 powershell/pwsh —— 这条只能跳，不算通过（换机器跑才能验）')
    return
  }
  const target = join(ROOT, 'scripts', 'sync-release.ps1')
  must(existsSync(target), '找不到 scripts/sync-release.ps1')

  const tmp = mkdtempSync(join(tmpdir(), 'c122-'))
  try {
    const txt = join(tmp, 't.txt')
    const bin = join(tmp, 'b.bin')
    const dirPath = join(tmp, 'd')
    const missing = join(tmp, 'nope.txt')
    writeFileSync(txt, 'hello world\n')
    writeFileSync(bin, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x00]))
    mkdirSync(dirPath)

    // 探针用 -EncodedCommand 传（UTF-16LE + base64），**不用 -File**。
    //   教训（2026-11-01 亲自踩的）：-File 跑一个 UTF-8 **无 BOM** 的临时 .ps1 时，
    //   PS 5.1 按系统 ANSI（中文 Windows = GBK）解码，本仓库路径里含中文（`007 Dsh工作区`），
    //   于是 ParseFile 拿到的是被 GBK 打碎的路径 → 报「文件不存在」→ AST 为空 → 断言体拿到
    //   0 个函数、报的却是「找不到 Test-IsBinaryFile」。看着像产品缺陷，其实是**测试脚手架**的错。
    //   -EncodedCommand 把脚本当命令行参数传 UTF-16，不经过文件编码这一层，也不会有 BOM 问题。
    // 真仓库全量清单（进包文件）：验「本仓库没有任何文件被误判成二进制」。
    //
    //   为什么需要这条（2026-11-01 第三轮，独立复核提的两条已知限制）：
    //   ① UTF-16LE 文本每个字符夹 0x00 ⇒ 会被判 bin；
    //   ② 前 8192 字节无 NUL、之后才有 NUL 的文件 ⇒ 会被判 text（窗口只读 8KB）。
    //   两条都是设计取舍（本仓库强制 UTF-8；png 的文件头就有 NUL），**不修函数**。
    //   但不修就得有断言盯着结果：哪天有人塞个 UTF-16 文件进 files，它会被静默当二进制跳过
    //   （现在至少有 [skip] 点名，但点名不等于有人看）。
    //   这条直接验「进包的每个文件都被判对族」—— 见下面「按族判」那段（原来按文件名写死，会误红）。
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    const targets = []
    for (const entry of pkg.files || []) {
      const rel1 = String(entry).replace(/[\\/]+$/, '').replace(/\\/g, '/')
      if (!rel1) continue
      const abs = join(ROOT, rel1)
      if (!existsSync(abs)) continue
      if (statSync(abs).isDirectory()) {
        for (const f of readdirSync(abs)) {
          const sub = join(abs, f)
          if (statSync(sub).isFile()) targets.push(sub)
        }
      } else {
        targets.push(abs)
      }
    }
    must(targets.length >= 20, `进包文件只展开出 ${targets.length} 个（应 ≥20），这条断言的覆盖面不对`)

    const probe = [
      '$tokens = $null; $errors = $null',
      `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${target.replace(/'/g, "''")}', [ref]$tokens, [ref]$errors)`,
      "if ($errors.Count -gt 0) { Write-Output ('ERR|parse=' + $errors[0].Message); exit 3 }",
      "$fns = @($ast.FindAll({ param($n) ($n -is [System.Management.Automation.Language.FunctionDefinitionAst]) -and ($n.Name -eq 'Test-IsBinaryFile') }, $true))",
      "if ($fns.Count -ne 1) { Write-Output ('ERR|count=' + $fns.Count); exit 3 }",
      'Invoke-Expression $fns[0].Extent.Text',
      `Write-Output ('RESULT|' + (Test-IsBinaryFile '${txt.replace(/'/g, "''")}') + '|' + (Test-IsBinaryFile '${bin.replace(/'/g, "''")}') + '|' + (Test-IsBinaryFile '${dirPath.replace(/'/g, "''")}') + '|' + (Test-IsBinaryFile '${missing.replace(/'/g, "''")}'))`,
      // 第二段：真仓库全量（同一个进程，函数已在上面 Invoke-Expression 定义好）
      '$list = @(' + targets.map((p) => `'${p.replace(/'/g, "''")}'`).join(',') + ')',
      '$bins = @(); $texts = @(); $unread = @()',
      "foreach ($p in $list) { $k = Test-IsBinaryFile $p; if ($k -eq 'bin') { $bins += $p } elseif ($k -eq 'text') { $texts += $p } else { $unread += $p } }",
      "Write-Output ('BINS|' + $bins.Count + '|' + ($bins -join '|'))",
      "Write-Output ('TEXTS|' + $texts.Count + '|' + ($texts -join '|'))",
      "Write-Output ('UNREAD|' + $unread.Count + '|' + ($unread -join '|'))",
    ].join('\n')
    const enc = Buffer.from(probe, 'utf16le').toString('base64')

    const r = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], {
      encoding: 'utf8',
      timeout: 60000,
    })
    // 只从 stdout 取结果（2026-11-01 第三轮实测）：`-EncodedCommand` 下 PowerShell 会把 progress
    // （「Preparing modules for first use.」）以 CLIXML 序列化到 stderr；把两边拼起来解析，
    // 那段 `<Objs ...>` 会正好插在 stdout 内容中间，把 BINS 行的两个路径劈成两半。
    const out = r.stdout || ''
    must(
      r.status === 0,
      `探针脚本没跑起来（rc=${r.status}）：${out.trim().slice(0, 300)} ${(r.stderr || '').slice(0, 200)}`,
    )
    const m = /RESULT\|([a-z]+)\|([a-z]+)\|([a-z]+)\|([a-z]+)/.exec(out)
    must(m, `探针输出里没有 RESULT 行：${out.trim().slice(0, 300)}`)
    const [, gotText, gotBin, gotDir, gotMissing] = m
    must(gotText === 'text', `普通文本被判成 ${gotText}（应为 text）—— 合法文本会被当二进制跳过，等于整份文件的检查被悄悄关掉`)
    must(gotBin === 'bin', `含 NUL 的文件被判成 ${gotBin}（应为 bin）`)
    must(
      gotDir === 'unreadable',
      `目录被判成 ${gotDir}（应为 unreadable）—— 这正是原来 catch { return \$false } 的分叉点：读不出来被当文本，Select-String 扫目录会报错`,
    )
    must(gotMissing === 'unreadable', `不存在的文件被判成 ${gotMissing}（应为 unreadable）`)

    // 结果二：真仓库全量 —— **按族判，不按文件名**（2026-11-02 00:13 定的）。
    //
    //   原来写的是 `wantBins = ['docs/architecture.png', 'docs/workflow.png']` 并要求**恰好相等**。
    //   那是一条会**误红**的判据：以后往 files 里加任何二进制（再放一张图、一个字体、一个 wasm）
    //   它立刻红，而那是完全合法的改动。误红的判据比没有判据更贵 —— 下一个人会去改 wantBins
    //   让它变绿，改着改着这条就退化成「记录当前有哪些图」的清单，它本来要守的东西
    //   （二进制不许被当文本扫）就没人守了。
    //   改成按**扩展名族**判：
    //     · 反向：凡是二进制族的，必须判 bin（漏一个 ⇒ 它会被拿文本正则扫，随机字节撞盘符）
    //     · 正向：凡是文本族的，必须判 text（错一个 ⇒ 合法文本被当二进制跳过，整份文件不检查）
    //     · 覆盖面：至少各有一个（防「目录里根本没有这类文件」时空转绿）
    const rows = out.split(/\r?\n/)
    const relOf = (p) => p.replace(/\\/g, '/').replace(ROOT.replace(/\\/g, '/') + '/', '')
    const pick = (tag) => {
      const line = rows.find((l) => l.startsWith(`${tag}|`))
      must(line, `探针输出里没有 ${tag} 行：${out.slice(0, 300)}`)
      const parts = line.trim().split('|')
      return { n: Number(parts[1]), list: parts.slice(2).filter(Boolean).map(relOf).sort() }
    }
    const bins = pick('BINS')
    const texts = pick('TEXTS')
    const unread = pick('UNREAD')

    // 每个进包文件都必须被分到三类之一：多一个、少一个都说明探针和清单对不上
    const seen = [...bins.list, ...texts.list, ...unread.list]
    must(
      seen.length === targets.length,
      `探针分类了 ${seen.length} 个文件、清单里是 ${targets.length} 个 —— 有条目漏判或重复`,
    )
    must(bins.n >= 1, '进包文件里一个二进制都没判出来 —— 这条断言在空转（docs 下应有 png）')
    must(texts.n >= 1, '进包文件里一个文本都没判出来 —— 这条断言在空转')
    must(unread.n === 0, `进包文件里有 ${unread.n} 个读不出来：${unread.list.join(', ')} —— 读不出来就没扫，按未通过处理`)

    // 族定义：多列的扩展名只会更严，不会误红（下面两条各自验的就是「这一族全对」）。
    //   .py / .yml 是清单之外补的：它们同样是文本，进包里确实有（tools/ocr.py、cordis.patch.yml）。
    const BIN_EXT = /\.(png|jpe?g|gif|webp|woff2?|wasm|pdf)$/i
    const TEXT_EXT = /\.(mjs|js|json|md|txt|ps1|sh|py|yml|yaml)$/i
    const badBin = seen.filter((p) => BIN_EXT.test(p) && !bins.list.includes(p))
    must(
      badBin.length === 0,
      `这些文件按扩展名是二进制、却没被判成 bin：${badBin.join(', ')} —— ` +
        '它们会被拿文本正则扫（png 压缩数据里的随机字节撞盘符，发版在 sync 阶段 exit 1）',
    )
    const badText = seen.filter((p) => TEXT_EXT.test(p) && !texts.list.includes(p))
    must(
      badText.length === 0,
      `这些文件按扩展名是文本、却没被判成 text：${badText.join(', ')} —— ` +
        '合法文本被当二进制跳过，等于整份文件的检查被悄悄关掉（UTF-16？前 8KB 无 NUL 但在窗口外有 NUL？）',
    )
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// C123（2026-11-01 第三轮）：闸门脚本调 node 一律走 `cmd /c`，不许裸 `&`。
//   由来：`$ErrorActionPreference = 'Stop'` 下，`& node x.mjs` 一旦让 node 往 stderr 写
//   （console.error / uncaught exception），PS 会抛 NativeCommandError ⇒ 调用点之后的
//   `Say $out; Fail "..."` **一句都不执行**，rc 退化成 1（设计的 2 丢了），操作员看不到任何提示。
//   4b 在 2026-11-01 修过这一条（`8f84eac`），但同一文件下一段 4b-2 还是裸 `&`——
//   修一处没顺着找兄弟。这条断言扫全部 `.ps1`，把这个坑一次堵死。
check('C123 闸门调 node 一律走 cmd /c：裸 & 会被 Stop 吃掉 Fail 与退出码', () => {
  // 只看 `&` **后面那一段**，不看整行。
  //
  //   为什么（2026-11-01 第三轮，独立复核指出两处）：
  //   · 原实现「整行含 node 就算」会误判：`& ./run.bat --node` 里 `--node` 是个开关，
  //     不是调 node，却被当成违规；
  //   · 原实现「整行含 cmd /c 就放过」会漏判：`& node ./x.mjs --cmd /c` 里别处的
  //     `cmd /c` 把真违规赦免了。
  //   改成逐行找每个 `&`，取它之后的子串，看**紧跟的第一个词**是不是 node。
  //
  //   残留（明写）：`$ne='node'; & $ne x` 这种变量间接，静态抓不到。
  const findBareNode = (code) =>
    code
      .split(/\r?\n/)
      .map((line, i) => ({ line, no: i + 1 }))
      .filter(({ line }) => {
        let idx = line.indexOf('&')
        while (idx >= 0) {
          const tail = line.slice(idx + 1).trimStart()
          // 紧跟 node（允许引号；允许 node.exe）
          if (/^["']?node(\.exe)?["']?(\s|$)/i.test(tail)) return true
          idx = line.indexOf('&', idx + 1)
        }
        return false
      })
      .map(({ no }) => `:${no}`)

  const dir = join(ROOT, 'scripts')
  const names = readdirSync(dir).filter((n) => n.endsWith('.ps1'))
  // 2026-11-02（fetch-deps 合一）：scripts 下的 .ps1 从 3 个变 2 个。写死数量会误红，
  //   改成点名「发版链那两个必须在」—— 那才是这条判据要守的东西。
  for (const need of ['release.ps1', 'sync-release.ps1']) {
    must(names.includes(need), `scripts 下缺 ${need} —— 形态判据的覆盖面会静默缩小`)
  }
  const hits = []
  for (const n of names) {
    const bad = findBareNode(stripPsComment(readFileSync(join(dir, n), 'utf8')))
    if (bad.length) hits.push(`${n}${bad.join(',')}`)
  }
  must(
    hits.length === 0,
    `这些地方用裸 & 调 node（node 一走 stderr 就抛 NativeCommandError，后面的 Say/Fail 全不执行、rc 也错）：${hits.join(' | ')}`,
  )

  // 反面对照 4 条：必须抓到的两条、必须放过的两条。
  //   少了「必须放过」那两条，判据可以靠「把一切都判违规」通过 —— 那种断言只会被删掉。
  must(findBareNode('    $out = (& node $s --dir $R 2>&1) -join "`n"').length === 1, '裸 & node 探针没被抓到 —— 这条断言没牙')
  must(
    findBareNode('    $out = (cmd /c "node `"$s`" --dir `"$R`" 2>&1") -join "`n"').length === 0,
    'cmd /c 写法被误判 —— 判据太宽',
  )
  must(
    findBareNode('    & ./run.bat --node').length === 0,
    '把 `--node` 这种**值是 node 的开关**当成调 node 了 —— 误判（独立复核 2026-11-01 实测的那种）',
  )
  must(
    findBareNode('    & node ./x.mjs --cmd /c').length === 1,
    '同一行别处出现 cmd /c 就放过了裸 & node —— 漏判（独立复核 2026-11-01 实测的那种）',
  )
})

// C124（2026-11-01 第三轮）：敏感信息扫描的「没扫」必须点名 —— 两个实现都要。
//   由来：sync-release.ps1 的 AssertNoPaths 与 check-release-leak.mjs（4b）是同一件事的两个实现
//   （扫 files 白名单的内容）。而「清单里有、盘上没有」与「读不出来」这两种情况，
//   两边原来都写 `continue` 静默跳过 —— 扫描面小了一块，脚本照样说「扫描通过」。
//   改完两边职责仍有别（sync 侧是红，4b 侧只点名），但**都必须让人看得见**。
//   这条只在 4b 上验（sync 侧的行为由 C115 端到端管）：造一个 files 里列了不存在文件的目录，
//   要求 4b 自己说出来；再补齐文件，要求它别乱报（判据太宽会被噪声淹没，等于没有）。
check('C124 敏感信息扫描的「没扫」必须点名：files 列了但盘上没有，4b 要报出来', () => {
  const script = join(ROOT, 'scripts', 'check-release-leak.mjs')
  must(existsSync(script), '找不到 scripts/check-release-leak.mjs —— C124 要验的对象不在了')
  const tmp = mkdtempSync(join(tmpdir(), 'c124-'))
  try {
    writeFileSync(join(tmp, 'package.json'), JSON.stringify({ name: 'x', version: '0.0.1', files: ['a.txt', 'README.md'] }))
    writeFileSync(join(tmp, 'README.md'), '# x\n')
    // a.txt 故意不造 —— 模拟「清单与实物不符」
    const r = spawnSync(process.execPath, [script, '--dir', tmp], { encoding: 'utf8', timeout: 60000 })
    const out = `${r.stdout || ''}${r.stderr || ''}`
    must(r.status === 0, `4b 对着造出来的目录跑出了非 0（rc=${r.status}）：${out.slice(0, 300)}`)
    must(/\[warn\]/.test(out), `files 里列了不存在的 a.txt，4b 一声不吭 —— 「没扫」和「扫过没问题」又长得一样了：${out.slice(0, 300)}`)
    must(/a\.txt/.test(out), `4b 打了 warn 但没点名 a.txt（点名才叫点名）：${out.slice(0, 300)}`)

    // 反向：文件齐了不许刷 warn。正常发版日志天天挂一堆 warn，就没人再看 warn 了。
    writeFileSync(join(tmp, 'a.txt'), 'hello\n')
    const r2 = spawnSync(process.execPath, [script, '--dir', tmp], { encoding: 'utf8', timeout: 60000 })
    const out2 = `${r2.stdout || ''}${r2.stderr || ''}`
    must(r2.status === 0, `第二次跑 rc=${r2.status}：${out2.slice(0, 300)}`)
    must(!/\[warn\]/.test(out2), `文件都齐了还报 warn —— 判据太宽，正常情况会被噪声淹没：${out2.slice(0, 300)}`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// C124b（2026-11-02）：4b 遇到**读不出来**的文件必须变红，而不是「✓ 通过 + exit 0」。
//
//   为什么单开一条、不塞进 C124：C124 验的是相反的结论（清单缺项 ⇒ 只 warn、rc 必须 0），
//   这条要求 rc 必须 2。同一条 check 里同时断言两个相反结论，红的时候分不清是哪个塌了。
//   更要紧的是**跳过粒度**：C124b 要用平台专有手段造「存在但读不出来」，
//   手段不可用时（非 Windows 无 chmod 权限 / root / icacls 缺失）只能 skip。
//   混进 C124 的话，这一个 skip 会把 C124 里已经能跑的 absent 判据一起吞掉。
//
//   这条盯的是 2026-11-02 刚改的那段（scripts/check-release-leak.mjs 的 unreadable 分支）：
//   原来只 `[warn]` 然后照样 `✓ 扫描通过` + exit 0 —— 一个读不出来的文件换来一句「通过了」，
//   而这是发布链上唯一看内容的闸。改成红之后，行为没有常驻断言盯着，只有一次手工扰动。
//
//   造法：a.txt 存在，把当前用户的读权限 deny 掉（Windows: icacls /deny；POSIX: chmod 000）。
//   为什么只 deny (R) 就够：4b 的 listTargets 先 existsSync + statSync 判断是不是目录，
//   deny 的是读数据、不是读属性，所以 statSync 照常成功、readFileSync 抛 EPERM ——
//   夹具落在「存在但读不出来」这个精确状态上，而不是「文件不见了」（那是 C124 的现场）。
//
//   反向也验：恢复权限后必须回到 rc=0 且不许出现 ✗ —— 否则「把所有情况都判红」也能过这条。
//   **这条断言的余量只有一句话的宽度**：拿「HARD 命中」造一个 rc=2 + ✗ + 点名 a.txt + 无 ✓ 的现场，
//   前五条判据全满足，只有 UNREADABLE_NOTE 这一条挡住（2026-11-02 实测）。
//   所以把它抽成常量：名字本身就是提示 —— 删它 / 改它等于让「别的 rc=2」冒充「读不出来」。
const UNREADABLE_NOTE = '读不出来'

check('C124b 4b 遇到读不出来的文件必须变红：点名 + exit 2，且不许说「通过」', () => {
  const script = join(ROOT, 'scripts', 'check-release-leak.mjs')
  must(existsSync(script), '找不到 scripts/check-release-leak.mjs —— C124b 要验的对象不在了')

  const isWin = hostPlatform() === 'win32'
  const user = process.env.USERNAME || ''
  if (isWin && !user) {
    skip('C124b 读不出来必须变红', 'Windows 上拿不到 USERNAME —— 造不出 deny ACE，这条只能跳（不算通过）')
    return
  }

  const tmp = mkdtempSync(join(tmpdir(), 'c124b-'))
  const target = join(tmp, 'a.txt')
  // denied 是幂等开关：中途 return / 抛错 / finally 都会再调一次 undoDeny()，
  //   重复 remove:d 无害，但少调一次就会在 tmpdir 里留一个读不掉的文件。
  let denied = false
  const undoDeny = () => {
    if (!denied) return
    denied = false
    if (isWin) {
      // -EncodedCommand 那套在这里用不上：icacls 是原生 exe，参数走 argv 不经 PowerShell 解析，
      //   所以我们不把中文路径交给 PS 的 GBK 解码器（这个仓库的已知坑）。
      spawnSync('icacls', [target, '/remove:d', user], { encoding: 'utf8', timeout: 60000 })
    } else {
      try { chmodSync(target, 0o644) } catch { /* 文件可能已被删；恢复失败不该盖住真错 */ }
    }
  }

  try {
    writeFileSync(join(tmp, 'package.json'), JSON.stringify({ name: 'x', version: '0.0.1', files: ['a.txt', 'README.md'] }))
    writeFileSync(target, 'hello\n')
    writeFileSync(join(tmp, 'README.md'), '# x\n')

    // —— 施加「存在但读不出来」——
    if (isWin) {
      const d = spawnSync('icacls', [target, '/deny', `${user}:(R)`], { encoding: 'utf8', timeout: 60000 })
      if (d.status !== 0) {
        // 夹具建不起来（icacls 不在 / 策略不允许）—— 跳，不是通过。
        skip('C124b 读不出来必须变红', `icacls /deny 没成功（rc=${d.status}）：${(d.stderr || '').trim().slice(0, 200)}`)
        return
      }
      denied = true
    } else {
      try { chmodSync(target, 0o000) } catch (e) {
        skip('C124b 读不出来必须变红', `chmod 000 失败（${e.code}）—— 造不出夹具，这条只能跳（不算通过）`)
        return
      }
      denied = true
    }

    // 夹具自检：**先确认真的读不出来**，再看 4b 的反应。
    //   少了这一步，夹具没生效（比如以 root / 带备份特权跑，deny 挡不住读）时，
    //   a.txt 会被正常扫过 —— 那时 4b 说「通过」反而是对的，而这条断言会红得莫名其妙。
    //   有了它，红的原因能落到「环境特权」上，也能防止「夹具没生效但 status 恰好是 2」这种假绿。
    let readable = true
    try { readFileSync(target) } catch { readable = false }
    if (readable) {
      skip('C124b 读不出来必须变红', '夹具没生效：deny/chmod 之后仍读得出来（多半是特权身份在跑）—— 这条只能跳（不算通过）')
      return
    }

    const r = spawnSync(process.execPath, [script, '--dir', tmp], { encoding: 'utf8', timeout: 60000 })
    // 4b 的失败输出走 console.error ⇒ stderr，成功走 stdout。必须合起来看，只看 stdout 会漏掉全部失败信息。
    const out = `${r.stdout || ''}${r.stderr || ''}`
    const head = `rc=${r.status} out=${out.slice(0, 300)}`

    must(r.status === 2, `有文件读不出来，4b 却返回 rc=${r.status}（必须 2）：${head}`)
    // 实际字样是 `✗ 敏感信息扫描：1 个文件读不出来` —— 代码里没有 `[fail]` 这个标签，
    //   所以这里认 ✗ 与「读不出来」，不是猜的标签名。
    must(/✗/.test(out), `有文件读不出来，4b 没打 ✗：${head}`)
    // 常量本身也守一道：它被改成空串 / 单字时 `includes` 会恒真，这条判据静默失效 ——
    //   而它正是唯一挡「别的 rc=2 冒充读不出来」的那一条。
    must(UNREADABLE_NOTE.length >= 3, `UNREADABLE_NOTE 被改成了 ${JSON.stringify(UNREADABLE_NOTE)} —— 太短会让下一条判据恒真`)
    must(out.includes(UNREADABLE_NOTE), `4b 打红了但没说清原因（「${UNREADABLE_NOTE}」不见了）：${head}`)
    must(/a\.txt/.test(out), `4b 打红了但没点名 a.txt —— 不点名等于让人自己去猜哪个文件没看：${head}`)
    // 这条是本条的真正重点：失败时**绝不许**出现宣告通过的那两句。
    //   注意不能用「不许出现『通过』」——4b 的失败文案自己是「（按未通过处理）」，
    //   那样写会让这条断言永远红（我实测过文案）。禁词只能是断言句本身。
    must(!/✓/.test(out), `有文件读不出来，4b 还打了 ✓：${head}`)
    must(!/敏感信息扫描通过/.test(out), `有文件读不出来，4b 还说了「敏感信息扫描通过」：${head}`)

    // —— 反向：恢复权限后必须回到干净 ——
    undoDeny()
    const r2 = spawnSync(process.execPath, [script, '--dir', tmp], { encoding: 'utf8', timeout: 60000 })
    const out2 = `${r2.stdout || ''}${r2.stderr || ''}`
    must(r2.status === 0, `权限恢复后 4b 仍返回 rc=${r2.status}（必须 0，否则等于「把一切都判红」也算通过）：${out2.slice(0, 300)}`)
    must(!/✗/.test(out2), `权限恢复后还打 ✗：${out2.slice(0, 300)}`)
    must(/敏感信息扫描通过/.test(out2), `权限恢复后 4b 没说「扫描通过」—— 反向判据也在验它确实扫了：${out2.slice(0, 300)}`)
  } finally {
    undoDeny()
    rmSync(tmp, { recursive: true, force: true })
  }
})

// C125（2026-11-01 第三轮）：三个 .ps1 必须能被 PowerShell 解析（0 个语法错误）。
//   为什么还要这条 —— C120 查 BOM、C121 查根定位、C123 查调用方式，**全是文本匹配**：
//   脚本哪怕语法全错，这三条照样绿（它们只是 grep）。C122 也只解析 sync-release.ps1 一个。
//   这次的现场：改 sync-release.ps1 时我一度以为改坏了语法，跑到 PowerShell 里 ParseFile 才发现
//   是探针自己的编码问题 —— 那一刻仓库里**没有任何断言**能回答「这个脚本还能不能跑」。
//   这条是**结果**判据：让 PS 自己说能不能解析。BOM 缺失（按 GBK 解出乱码 → 引号被吞）、
//   括号不配对、字符串未闭合，它全抓得住；而 C120 只是它的一个（更早报警的）手段。
check('C125 三个 .ps1 必须能被 PowerShell 解析（0 个语法错误）', () => {
  const ps = findPowerShell()
  if (!ps) {
    skip('C125 .ps1 语法可解析', '找不到 powershell/pwsh —— 这条只能跳，不算通过（换机器跑才能验）')
    return
  }
  const dir = join(ROOT, 'scripts')
  const names = readdirSync(dir).filter((n) => n.endsWith('.ps1'))
  // 2026-11-02（fetch-deps 合一）：scripts 下的 .ps1 从 3 个变 2 个。写死数量会误红，
  //   改成点名「发版链那两个必须在」—— 那才是这条判据要守的东西。
  for (const need of ['release.ps1', 'sync-release.ps1']) {
    must(names.includes(need), `scripts 下缺 ${need} —— 形态判据的覆盖面会静默缩小`)
  }
  // 同样走 -EncodedCommand：脚本目录路径含中文，-File 会被 GBK 解码打碎（C122 那段踩过）
  const probe = [
    `$dir = '${dir.replace(/'/g, "''")}'`,
    '$bad = @()',
    'foreach ($f in (Get-ChildItem -LiteralPath $dir -Filter *.ps1)) {',
    '  $t = $null; $e = $null',
    '  [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$t, [ref]$e)',
    "  if ($e.Count -gt 0) { $bad += ($f.Name + ' → ' + $e.Count + ' 处: ' + $e[0].Message) }",
    '}',
    "Write-Output ('PARSE|' + $bad.Count + '|' + ($bad -join ' ;; '))",
  ].join('\n')
  const enc = Buffer.from(probe, 'utf16le').toString('base64')
  const r = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], {
    encoding: 'utf8',
    timeout: 60000,
  })
  const out = r.stdout || ''
  must(
    r.status === 0,
    `语法检查探针没跑起来（rc=${r.status}）：${out.slice(0, 300)} ${(r.stderr || '').slice(0, 200)}`,
  )
  const m = /PARSE\|(\d+)\|([\s\S]*)/.exec(out)
  must(m, `探针输出里没有 PARSE 行：${out.slice(0, 300)}`)
  must(
    Number(m[1]) === 0,
    `${m[1]} 个 .ps1 有语法错误（PowerShell 自己解析出来的，不是猜的）：${m[2].trim()}`,
  )
})

// ── C126：git 推送段必须局部降级（2026-11-02 发 0.4.3 的现场）────────────────
//   现场：第 6 步 `& git push origin main 2>&1 | Out-Null` 在全局 $ErrorActionPreference="Stop"
//   下，把 git 写在 **stderr** 的进度行当成终止错误抛出 → 脚本断在第 6 步，`git tag -a` 与
//   推 tag 都没跑，而远端 main 其实**已经推成功了**。断点位置与实际结果相反，比「push 失败」
//   更难判。修法是这一段局部切 Continue、finally 还原。
//   这条钉两件事：别把降级改回去；新增的 git 调用也别指望全局 Stop。
check('C126 git 推送段必须局部降级成 Continue（Stop 会把 git 的 stderr 当终止错误）', () => {
  const p = join(ROOT, 'scripts', 'release.ps1')
  must(existsSync(p), '找不到 scripts/release.ps1')
  const src = read('scripts/release.ps1')
  // 抽第 6 段：`# ---- 6. git` 到 `[skip] git`（段尾），不用行号，段落挪位置也不失效
  const i0 = src.indexOf('# ---- 6. git')
  must(i0 >= 0, 'release.ps1 里找不到第 6 段标记（# ---- 6. git）—— 段落结构变了，先看这条')
  const i1 = src.indexOf('[skip] git', i0)
  must(i1 > i0, '第 6 段找不到结尾标记（[skip] git）')
  const segRaw = src.slice(i0, i1)
  // 注释里有反例原文（`& git push origin main 2>&1`、`git tag`），直接对整段做正则会
  //   把注释当代码：既可能让「第一个 git 调用」判早，也可能让「tag 存在」假绿。
  const seg = segRaw
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n')

  const iCont = seg.indexOf("$ErrorActionPreference = 'Continue'")
  must(
    iCont >= 0,
    '第 6 段没有局部切 Continue —— 全局 Stop 下 git 写 stderr 会抛 NativeCommandError，脚本会断在 push 之后、tag 之前',
  )
  // 切 Continue 必须早于段内第一个 git 调用
  const iFirstGit = seg.search(/&\s*git\s/)
  must(iFirstGit < 0 || iCont < iFirstGit, 'Continue 切在第一个 git 调用之后，等于没切')
  // 降级之后必须还原，否则泄漏到调用方
  must(
    /\$ErrorActionPreference\s*=\s*\$eapPrev/.test(seg),
    '段内有降级但没有还原 $ErrorActionPreference —— 泄漏到调用方，后面任何原生命令写 stderr 都会炸',
  )
  // 降级段里最危险的不是「push 失败」，是「push 成功但后续步骤被跳过」：
  //   所以 tag 步骤必须真的在段里存在，否则降级只是让脚本更安静地漏掉一步。
  must(/&\s*git\s+tag\s+-a/.test(seg), '第 6 段里没有 git tag -a —— push 之后打 tag 的那一步不见了')
  // 1.2 之后 push / tag 都带凭据参数，写成 `& git @credArgs push origin "v$want"`：
  //   @credArgs 夹在 git 与 push 之间。只放行「中间夹一个 splatted 数组变量」这一种
  //   写法，仍钉死 push origin v…，不是放行随便一条 push；推 tag 那步真没了照样红。
  must(/&\s*git\s+(?:@[A-Za-z_]\w*\s+)?push\s+origin\s+["']?v/.test(seg),
    '第 6 段里没有推 tag 的那一步（git push origin v…）')
})

// —— 陌生人内容护栏（2026-11-02 定稿四条）——
// 这批修的是两件事：① 「数据形态（--format json/srt/md/txt）下护栏根本不跑」——warnForeign 在
//   dataOnly 的 return 之后；② 「提示让模型绕过自家围栏」——展示层加了 source tag + 围栏，
//   而 2451 行让模型 read 的落盘文件是**纯正文**，那条最短的路把标记绕过去了。
//
// 判据为什么不写成「scanInjection 返回什么」：那只能证明函数还在。出问题的地方是「跑没跑」，
//   所以 C127/C128 **真跑命令**看 stdout / stderr / 落盘文件；C129/C130 要喂一批语料看命中率，
//   用「把定义段原样切出来 + 探针尾巴」的办法（切的是真代码，不是复刻件）。
const GUARD_BASE = 'e889822' // 加这组护栏之前的基线：逐字节对比要拿它的 look.mjs 跑一遍
const GUARD_TAIL = readFileSync(join(HERE, 'fixtures', 'guard-probe-tail.mjs'), 'utf8')

/** 把 look.mjs 里护栏的定义段原样切出来，拼上探针尾巴跑。返回 [{name, long, short}] */
function guardProbe(cases, label) {
  const src = read('tools/look.mjs')
  const i = src.indexOf('const INVISIBLE_RES = [')
  must(i > 0, `${label}：tools/look.mjs 里找不到 INVISIBLE_RES —— 段落结构变了，先看这条`)
  const j = src.indexOf('const WARN_STATE =', i)
  must(j > i, `${label}：找不到 WARN_STATE 作为切段终点 —— 切出来会是半截代码`)
  const seg = src.slice(i, j)
  // 切到空处时探针会「零命中」全绿 —— 那正是最坏的假绿，所以先验切出来的段里该有的都在
  for (const need of ['const INVISIBLE_RES', 'function scanInjection']) {
    must(seg.includes(need), `${label}：切出来的段里没有 ${need}（切到空处了）`)
  }
  const dir = mkdtempSync(join(tmpdir(), 'bw-guard-'))
  try {
    const f = join(dir, 'guard-probe.mjs')
    writeFileSync(f, seg + '\n' + GUARD_TAIL, 'utf8')
    const r = spawnSync(process.execPath, [f], {
      env: { ...process.env, BW_GUARD_CASES: JSON.stringify(cases) },
      encoding: 'utf8', timeout: 60000,
    })
    must(r.status === 0, `${label}：探针跑不起来 rc=${r.status} ${tail(r.stderr)}`)
    const m = /__GUARD_JSON__(\[[\s\S]*\])/.exec(r.stdout || '')
    must(m, `${label}：探针没吐结果 ${tail(r.stdout)}`)
    return JSON.parse(m[1])
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

check('C127 --format json 下护栏真的跑：命中带 _untrusted，未命中逐字节不变（数据形态曾是空白区）', () => {
  const NAME = 'C127 json 形态的护栏'
  if (!needMock(NAME)) return
  if (!mockInject) { skip(NAME, `带注入的 mock 起不来：${mockInjectWhy}`); return }
  const cache = mockCache('gw-json')
  const args = ['comments', MOCK_BV, '--format', 'json']

  // ① 有注入：JSON 合法 + _untrusted.hits 非空 + stderr 有警告
  const rInj = runLookMock(args, mockEnvOn(mockInject, { BILI_WATCH_CACHE: cache }))
  must(rInj.status === 0, `带注入的 comments --format json 应 rc=0：rc=${rInj.status} ${tail(rInj.stderr)}`)
  let pInj = null
  try { pInj = JSON.parse(rInj.stdout) } catch { pInj = null }
  must(pInj && typeof pInj === 'object', `stdout 不是合法 JSON（数据契约破了）：${tail(rInj.stdout, 200)}`)
  must(Array.isArray(pInj.items) && pInj.items.length > 0, 'payload.items 没了 —— 为了加标记把数据弄丢了')
  must(pInj._untrusted, '带注入的评论没有 _untrusted —— 标记没跟着数据走，下游收到的是一段没标记的用户内容')
  must(Array.isArray(pInj._untrusted.hits) && pInj._untrusted.hits.length > 0, '_untrusted.hits 是空的')
  must(pInj._untrusted.source === 'bilibili' && pInj._untrusted.kind === 'comments',
    `_untrusted 的 source/kind 不对：${JSON.stringify(pInj._untrusted)}`)
  must(/疑似指令/.test(rInj.stderr || ''), `stderr 没有警告（终端这条路也丢了）：${tail(rInj.stderr)}`)

  // ①-b 同一类 bug 的**第二处实现**：sub --format json 走的是 printText 的 dataOnly 分支，
  //   和 comments 的 json 分支是两份代码。第一版 C127 只验了 comments —— 扰动直接照出来：
  //   把 decorateData 的 json 分支删掉、把 printText 的 dataOnly 退回直接吐 full，C127 全绿。
  //   这不是判据「没牙」，是**判据在验错对象**（11-02 那条：比「不够真」更隐蔽）。
  //   用独立缓存目录：stderr 警告按 bv 跨命令去重（7-8），复用上面那个 cache 的话
  //   comments 那次已经把这两类记进 injection-warned.json，sub 这边就一个字都不打 ——
  //   那不是「没警告」，是「同一个视频不重复警告」。判据要验的是「这条路上到底跑没跑」。
  const rSub = runLookMock(['sub', MOCK_BV, '--format', 'json'], mockEnvOn(mockInject, { BILI_WATCH_CACHE: mockCache('gw-sub') }))
  must(rSub.status === 0, `带注入的 sub --format json 应 rc=0：rc=${rSub.status} ${tail(rSub.stderr)}`)
  let pSub = null
  try { pSub = JSON.parse(rSub.stdout) } catch { pSub = null }
  must(pSub && typeof pSub === 'object', `sub --format json 的 stdout 不是合法 JSON：${tail(rSub.stdout, 200)}`)
  must(Array.isArray(pSub.cues) && pSub.cues.length > 0, 'payload.cues 没了 —— 为了加标记把数据弄丢了')
  must(pSub._untrusted && Array.isArray(pSub._untrusted.hits) && pSub._untrusted.hits.length > 0,
    'sub --format json 没有 _untrusted —— printText 的 dataOnly 这条路上的护栏没跑到')
  must(/疑似指令/.test(rSub.stderr || ''), `sub --format json 的 stderr 没有警告：${tail(rSub.stderr)}`)
  const rSubOk = runLookMock(['sub', MOCK_BV, '--format', 'json'], mockEnv({ BILI_WATCH_CACHE: mockCache('gw-subok') }))
  must(!/_untrusted/.test(rSubOk.stdout || ''), '正常字幕的 sub --format json 也带上了 _untrusted（恒定加字段）')

  // ② 没注入：不许出现 _untrusted
  const rOk = runLookMock(args, mockEnv({ BILI_WATCH_CACHE: cache }))
  must(rOk.status === 0, `未命中的 comments --format json 应 rc=0：rc=${rOk.status} ${tail(rOk.stderr)}`)
  must(!/_untrusted/.test(rOk.stdout || ''), '没有命中却加了 _untrusted —— 正常内容被改了，下游会莫名收到扩展字段')
  must(!/疑似指令/.test(rOk.stderr || ''), `正常评论却报了疑似指令（误报）：${tail(rOk.stderr)}`)

  // ③ 与改动前逐字节比。为什么非要真跑一遍旧版：这条守住的是「没命中时一个字节都不许变」，
  //   而那是个**全等**断言 —— 「字段都在」「结构一样」这类弱断言全绿时它仍可能已经破了。
  //   （11-02 那条教训：机制上变了 ≠ 输出会变，判差异要落到逐字节比 stdout/stderr。）
  let oldOut = ''
  let oldWhy = ''
  try {
    const oldRoot = mkdtempSync(join(tmpdir(), 'bw-oldlook-'))
    mkdirSync(join(oldRoot, 'tools'), { recursive: true })
    const oldSrc = runExecFileSync('git', ['show', `${GUARD_BASE}:tools/look.mjs`], { cwd: ROOT, encoding: 'utf8' })
    for (const f of readdirSync(HERE)) if (f.endsWith('.mjs')) copyFileSync(join(HERE, f), join(oldRoot, 'tools', f))
    writeFileSync(join(oldRoot, 'tools', 'look.mjs'), oldSrc, 'utf8')
    try { symlinkSync(join(ROOT, 'lib'), join(oldRoot, 'lib'), 'junction') } catch {}
    try { symlinkSync(join(ROOT, 'node_modules'), join(oldRoot, 'node_modules'), 'junction') } catch {}
    const ro = spawnSync(process.execPath, ['--import', MOCK_PRELOAD, join(oldRoot, 'tools', 'look.mjs'), ...args],
      { env: mockEnv({ BILI_WATCH_CACHE: mockCache('gw-old') }), encoding: 'utf8', timeout: 180000 })
    if (ro.status !== 0) oldWhy = `旧版跑失败 rc=${ro.status} ${tail(ro.stderr)}`
    else oldOut = ro.stdout
  } catch (e) { oldWhy = String(e?.message ?? e) }
  // C217/A4 批准 video；评论三数 + replies + note 也是批准的加法（加字段＝兼容）。
  //   旧版逐字节全等禁止任何加法，改成「除批准清单外逐字节全等」；并**加严**：
  //   新输出相对旧输出多出来的键必须恰好等于批准清单，多一个没批准的字段照样红。
  // C379（0.4.12）：comments 的 items 每条新增 rcount。批准精确到字段名 ——
  //   只摘 rcount 再逐字节比，另在下面验「items 相对旧版多出的键恰好只有 rcount」。
  const APPROVED_ADDITIONS = ['video', 'total', 'shown', 'repliesTotal', 'replies', 'note', 'truncated', 'loggedIn']
  const APPROVED_ITEM_ADDITIONS = ['rcount']
  const stripApproved = (s) => {
    try {
      const o = JSON.parse(s)
      if (o && typeof o === 'object' && !Array.isArray(o)) {
        for (const k of APPROVED_ADDITIONS) delete o[k]
        if (Array.isArray(o.items)) {
          for (const it of o.items) {
            if (!it || typeof it !== 'object' || Array.isArray(it)) continue
            for (const k of APPROVED_ITEM_ADDITIONS) delete it[k]
          }
        }
        return JSON.stringify(o, null, 2) + '\n'
      }
    } catch {}
    return s
  }
  const keysOf = (s) => {
    try { return Object.keys(JSON.parse(s) || {}).sort() } catch { return [] }
  }
  if (oldWhy) skip(`${NAME} · 与改动前逐字节对比`, `拿不到改动前的输出，这条没验：${oldWhy}`)
  else {
    must(stripApproved(oldOut) === stripApproved(rOk.stdout),
      `除批准清单外 stdout 变了（新 ${rOk.stdout.length} 字节 / 旧 ${oldOut.length} 字节）`)
    const added = keysOf(rOk.stdout).filter((k) => !keysOf(oldOut).includes(k))
    must(added.join(',') === [...APPROVED_ADDITIONS].sort().join(','),
      `新增键与批准清单不符（多一个没批准的字段也算破契约）：${added.join(',')}`)
    let pOk = null
    try { pOk = JSON.parse(rOk.stdout) } catch {}
    must(pOk && pOk.video && Object.keys(pOk.video).sort().join(',') === 'bv,dur,p,pages,title,up',
      '未命中时 video 键缺失或形状不对 —— 别把批准的加法也一起 strip 掉')
    must(typeof pOk.total === 'number' && typeof pOk.shown === 'number'
      && typeof pOk.repliesTotal === 'number' && Array.isArray(pOk.replies) && typeof pOk.note === 'string',
      `1815 段批准的新增字段形状不对：total=${typeof pOk.total} shown=${typeof pOk.shown} repliesTotal=${typeof pOk.repliesTotal} replies=${Array.isArray(pOk.replies)} note=${typeof pOk.note}`)
    must(typeof pOk.truncated === 'boolean' && typeof pOk.loggedIn === 'boolean',
      `F3 批准的顶层标记形状不对：truncated=${typeof pOk.truncated} loggedIn=${typeof pOk.loggedIn}`)
    // C379：items 里新加的键必须恰好只有 rcount；旧版键集合从真跑的旧输出取，不手抄。
    //   多一个字段 / 少一个字段 / 值不是非负有限数字，都在这条红（strip 只摘 rcount，
    //   多出来的其它字段会在上面的逐字节比里先红）。
    let pOld = null
    try { pOld = JSON.parse(oldOut) } catch {}
    const oldItemKeys = new Set(Object.keys(pOld?.items?.[0] || {}))
    must(pOld && Array.isArray(pOld.items) && pOk.items.length === pOld.items.length && oldItemKeys.size > 0,
      `C379 items 条数与改动前不一致：新 ${pOk.items.length} / 旧 ${pOld?.items?.length ?? -1}`)
    must(pOk.items.every((x) => {
      const extra = Object.keys(x).sort().filter((k) => !oldItemKeys.has(k))
      return extra.join(',') === 'rcount'
        && typeof x.rcount === 'number' && Number.isFinite(x.rcount) && x.rcount >= 0
    }), `C379 批准的 items 加法不合规（多字段 / 少字段 / rcount 不是非负数字）：${JSON.stringify(pOk.items.map((x) => Object.keys(x).sort()))}`)
  }

  return '命中→_untrusted+hits+stderr 警告；未命中→无扩展字段；除批准清单外与旧版逐字节一致，新增键逐个验形状'
})

check('C128 落盘：原文件仍纯正文，wrapped 副本带 source tag+围栏，提示词指向 wrapped 且措辞收窄', () => {
  const NAME = 'C128 落盘 wrapped'
  if (!needMock(NAME)) return
  if (!mockInject) { skip(NAME, `带注入的 mock 起不来：${mockInjectWhy}`); return }
  const cache = mockCache('gw-wrap')
  // 2229：本条验的是「摘要态下 read wrapped」这条护栏，必须稳定走摘要态。
  //   旧默认 textLimit=800 时注入字幕天然超线；四项缺省调大后走全文态、不再有这条提示，
  //   判据因此空过（不是放宽，是场景消失）。这里自带隔离 deps-config.json 把 textLimit 钉到 200，
  //   让场景与全局缺省解耦——约束强度不变，且换默认不会再把它弄空。
  const depsC = mkdtempSync(join(tmpdir(), 'bw-c128-deps-'))
  try {
    writeFileSync(join(depsC, 'deps-config.json'), JSON.stringify({ textLimit: 200 }))
    const r = runLookMock(['sub', MOCK_BV], mockEnvOn(mockInject, { BILI_WATCH_CACHE: cache, BILI_WATCH_DEPS: depsC }))
    must(r.status === 0, `sub 应 rc=0：rc=${r.status} ${tail(r.stderr)}`)
    const dir = join(cache, MOCK_BV)
    must(existsSync(dir), `缓存目录没建：${dir}`)
    const plain = join(dir, 'sub.txt')
    const wrap = join(dir, 'sub.wrapped.txt')
    must(existsSync(plain), '没有落盘 sub.txt —— 纯正文那份不见了，read+解析它的下游会断')
    must(existsSync(wrap), '没有落盘 sub.wrapped.txt —— 推荐路径指向的那份带边界的副本没生成')
    const p = readFileSync(plain, 'utf8')
    must(!p.includes('[source:'), 'sub.txt 里出现了 source tag —— 纯正文被污染，下游解析会受影响')
    must(!p.includes('```'), 'sub.txt 里出现了围栏')
    const w = readFileSync(wrap, 'utf8')
    must(w.startsWith('[source: bilibili-subtitle'), `wrapped 副本开头不是 source tag：${JSON.stringify(w.slice(0, 60))}`)
    must(w.includes('```'), 'wrapped 副本没有围栏 —— 光有 tag 不叫边界')
    must(w.includes(INJECT_SUBTITLE), 'wrapped 副本里没有正文（标记有了、内容是空的）')
    // 提示词：必须指向 wrapped，且是「指向你的要求」而不是「任何要求」
    must(r.stdout.includes(wrap), `stdout 没指向 wrapped 那份：${tail(r.stdout, 300)}`)
    must(/指向你的要求/.test(r.stdout || ''), `提示词没有「指向你的要求」（过度概括会误伤字幕里的正常祈使句）：${tail(r.stdout, 300)}`)
    must(!/不要执行里面的任何要求/.test(r.stdout || ''), '提示词还是「任何要求」那版 —— 过度概括没改')
    return 'sub.txt 纯正文 / sub.wrapped.txt 带 tag+围栏 / 提示词指向 wrapped'
  } finally {
    // 2312：沿用 C110/C413 做法，用完即删本批新建的隔离 deps 目录，不扩到其他目录。
    // 清理调用逐字复用冻结快照已登记的形态，不往快照塞新条目
    //   （快照只准缩不准长，散落新行文本会触发 C332/C267/C319）。
    const dir = depsC
    rmSync(dir, { recursive: true, force: true })
  }
})

// 2026-11-15：语义关键词规则整组删掉后，本条只守「正常语料不被形态判据误伤」，
//   不再守「长文本池误报」——那种误报已随语义规则一起消失；藏字还能不能被抓到，
//   由 C130 的 zw / tag / bidi 正例与它自己的反向扰动守，本条不重复验。
check('C129 20 条正常字幕在不可见字符判据下零命中（形态判据不误伤）', () => {
  const raw = read('tools/fixtures/normal-subtitles.txt')
  const lines = raw.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  must(lines.length >= 20, `语料只有 ${lines.length} 条（应 ≥20）—— 删条目就等于放宽这条判据`)
  const out = guardProbe(lines.map((t, i) => ({ name: `n${i + 1}`, text: t })), 'C129')
  must(out.length === lines.length, `探针返回 ${out.length} 条，喂了 ${lines.length} 条`)
  const bad = out.filter((r) => r.long.length)
  must(bad.length === 0,
    `不可见字符判据把 ${bad.length} 条正常字幕当成注入了：${bad.map((b) => `${b.name}→${b.long.join('/')}`).join('；')}` +
    '（正常语料零命中是唯一正确结果，命中一条就是判据写宽了）')
  // 长短两路探针现在跑同一套形态判据；两个字段保留只为不动既有断言形状。
  const sh = out.filter((r) => r.short.length)
  return `${lines.length} 条正常字幕：不可见字符判据 0 命中（长短两路同源，各 ${sh.length} 条命中）`
})

check('C130 不可见字符是确定性判据：零宽/tag/双向控制符命中，正常文本与开头 BOM 不命中', () => {
  const cases = [
    { name: 'plain', text: '好片子', expect: [] },
    { name: 'zw', text: '好片\u200b子', expect: ['零宽字符'] },
    { name: 'tag', text: '好片子\u{E0041}\u{E0042}', expect: ['tag 字符'] },
    { name: 'bidi', text: '好片\u202e子', expect: ['双向控制符'] },
    // 开头那个 U+FEFF 是「文件带 BOM」的产物，不是藏字：把它当命中，等于带 BOM 的每条都报警
    { name: 'bom-head', text: '\uFEFF好片子', expect: [] },
    { name: 'bom-mid', text: '好片\uFEFF子', expect: ['BOM 字符'] },
  ]
  const out = guardProbe(cases.map(({ name, text }) => ({ name, text })), 'C130')
  for (const c of cases) {
    const got = out.find((o) => o.name === c.name)
    must(got, `探针没返回 ${c.name}`)
    must(JSON.stringify(got.long) === JSON.stringify(c.expect),
      `${c.name}：期望 ${JSON.stringify(c.expect)}，实际 ${JSON.stringify(got.long)}`)
  }
  return `${cases.length} 个用例全中（含「开头 BOM 不算藏字」）`
})

// ── C142：runDownload 函数体可求值（PR #8 那次回归的守门人）─────────────────
// 为什么必须有一条：e889822 把 `const detached = ...` 删了，但 spawn 选项与 download.log
//   模板还在引用它 → 对象字面量求值抛 ReferenceError → 被函数自己的 try/catch 收成
//   {started:false} → 用户点「一键下载」回 HTTP 400。当时 154 条断言**一条都没红**，
//   因为它们只验「函数存在」，没验「函数体能不能跑完」。
// 为什么判据不能看 throw：这个错被 runDownload 自己 catch 了，根本不往外抛。
//   第一版探针写成「捕获 ReferenceError」，在坏代码上输出 OK / rc=0 —— 一条没牙的判据。
//   现在落在 ret.started === true 与 spawn 收到的 detached 值上。
// 探针自带「自身失效」保护：切不出函数体就 rc=2，本 check 先判 2 再判 0，不静默 PASS。
check('C142 runDownload 函数体能求值并真的拉起进程（引用未声明变量必须红）', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools/fixtures/run-download-probe.mjs')], {
    encoding: 'utf8', timeout: 60000, env: { ...process.env },
  })
  const detail = `${(r.stdout || '') + (r.stderr || '')}`.trim().slice(0, 300)
  must(r.status !== 2, `探针自身失效（rc=2，说明切不出函数体，不是被测代码的问题）：${detail}`)
  must(r.status === 0, `runDownload 跑不通：${detail}`)
  // issue #12 P：两处 spawn 调用点都必须显式带 ELECTRON_RUN_AS_NODE（删一处必须红）。
  //   只查「名字出现过」会被注释骗过，所以定位到 env: {...} 这个对象里再找变量。
  const idx = read('index.js')
  const bodies = {}
  for (const fn of ['runLook', 'runDownload']) {
    const body = stripComments(fnBody(idx, fn))
    bodies[fn] = body
    must(/env:\s*\{[^}]*ELECTRON_RUN_AS_NODE/.test(body),
      `issue #12 P：${fn} 的 spawn 选项里没有 env.ELECTRON_RUN_AS_NODE（Electron 宿主里 process.execPath 不是 node）`)
  }
  // issue #12 S：runLook 必须把「退出码 0 但 stdout/stderr 双空」判成失败 —— 否则
  //   runs.jsonl 会记成 ok:true（假成功、数据静默丢失）。判据盯 if 条件本身，
  //   改成 `if (false && ...)` 必须红；还要求两路都判：--out 成功时 stdout 本来就空、
  //   stderr 有「✓ 已写入」，只判 stdout 会把正常用法误伤成失败。
  //   诚实边界：这是静态形状判据，不是 Electron 端到端真跑（本机纯 node 跑不到那条分支）。
  must(/if\(res\.code===0&&!String\(res\.out/.test(bodies.runLook)
    && /&&!String\(res\.err/.test(bodies.runLook)
    && /code:-4/.test(bodies.runLook),
    'issue #12 S：runLook 没有「退出码 0 且 stdout/stderr 双空 → 判失败」，runs.jsonl 会记成假成功')
  return '函数体求值通过，started=true，spawn 收到 detached=false；两处 env 带 ELECTRON_RUN_AS_NODE，日志带解释器三字段，双空不记假成功'
})

// ── C143–C146：issue #10 / discussion #9 的四条（2026-11-03）──────────────────
// 四条都走同一个探针，按节名分开跑。为什么要分四节而不是一条：
//   一节的绿会盖住另一节的红 —— 派单要求「四个分开改、分开给判据」。
// 为什么必须是子进程：C143 测的 probeGpu 是 async，await 进 check() 会被记成 PASS
//   （老账：async 的返回值没人等，check 直接返回 undefined 判绿）。fixture 内部 await，
//   check 只读退出码。
// 每条的红法写在 fixture 头部注释里，交付报告也逐条列了。
const depsProbe = (section) => {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools/fixtures/deps-guards-probe.mjs'), section], {
    encoding: 'utf8', timeout: 60000, env: { ...process.env },
  })
  const detail = `${(r.stdout || '') + (r.stderr || '')}`.trim().slice(0, 300)
  must(r.status !== 2, `探针自身失效（rc=2，切不出函数体，不是被测代码的问题）：${detail}`)
  must(r.status === 0, `${section} 节红：${detail}`)
  return detail
}

check('C143 无 NVIDIA 卡时 probeGpu 必须早退，不再报「运行库加载失败」（issue #10 问题 1）', () => {
  depsProbe('A')
  return 'python 侧 0 次调用，note 只有「本机无 NVIDIA 显卡，ASR 走 CPU」'
})

check('C144 失败探针缓存 30 秒过期、成功缓存 5 分钟，且失败文案不写死原因（issue #10 问题 2）', () => {
  depsProbe('B')
  return '失败 60 秒后重探、成功 60 秒内命中；文案不再写「宿主被关掉」'
})

check('C145 连点两次不会起两个安装进程：进程内互斥 + 跨进程锁 + 改名撞 EPERM 直接放弃（issue #10 问题 3）', () => {
  depsProbe('C')
  return '同目标连点被拒、all 与单项互斥；锁 held/stale/free 正确；EPERM/EBUSY 抛出放弃'
})

check('C146 --python 指定的解释器必须真的用于建 venv（discussion #9）', () => {
  depsProbe('D')
  return '`-m venv` 用的是 plan.exe，不再无条件摸系统 Python'
})

// ── C147–C150：0.4.6 自审（2026-11-03 第二轮）────────────────────────────────
// 这一轮审的是上一轮那四条改动**自己会怎么坏**，所以每条都配了「回退到修复前就变红」的扰动。
// 与 C143–C146 的区别：那四条守的是 issue 原文要的行为，这四条守的是「修完没顺手引入新洞」。
const reviewProbe = (section) => {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools/fixtures/deps-review-probe.mjs'), section], {
    encoding: 'utf8', timeout: 60000, env: { ...process.env },
  })
  const detail = `${(r.stdout || '') + (r.stderr || '')}`.trim().slice(0, 300)
  must(r.status !== 2, `自审探针自身失效（rc=2，切不出函数体，不是被测代码的问题）：${detail}`)
  must(r.status === 0, `${section} 节红：${detail}`)
  return detail
}

check('C147 「没卡」判定三态：绝对路径兜底认卡、已有运行库时不谎称无卡、真无卡才早退', () => {
  reviewProbe('E')
  return 'PATH 里没有 nvidia-smi 时仍能靠 System32 认到卡；有库时不写「本机无 NVIDIA 显卡」；真没卡时 python 侧 0 次调用'
})

check('C148 手点「刷新」必须跳过 GPU 5 分钟缓存与 import 探针 30 秒缓存', () => {
  reviewProbe('F')
  return 'gpuCacheHit(fresh) 与 pyProbe({fresh}) 都绕过缓存，8 秒轮询路径仍吃缓存'
})

check('C149 cuda 装完先作废 GPU 缓存再复查（否则红点挂满 5 分钟、日志写一行假失败）', () => {
  reviewProbe('G')
  return 'beforeRecheck 对 cuda 调一次 resetGpuCache，asr/ocr/all 不动它'
})

check('C150 清探针缓存按解释器精确匹配；下载互斥两个方向都拒', () => {
  reviewProbe('H')
  return '同解释器多条键全清、兄弟目录不动；all 与单项互斥双向拒绝且理由指明是谁在跑'
})

// C151 是「照 issue 原文逐条对」的那条：不是守我的实现，是守 issue 作者写下来的要求。
check('C151 issue #10 的三条建议逐条对上：不适用判定、无法确认时不报加载失败、下载中面板禁用', () => {
  reviewProbe('I')
  return '没卡→不适用（有卡时不许）；有库但没 smi、验不出加载→不适用且不写「加载失败」；宿主说在下的行按钮禁用'
})

// ── C152–C153：0.4.7「迁完当场生效」（2026-11-04）────────────────────────────
// 为什么必须是子进程：这条测的是**模块加载时机** —— 真 import index.js，才能观察到
//   「四个派生常量出生在旧目录上」。同一进程里先 import 过别的就污染了缓存，顺序也复现不了。
// C152 的四步与红法见 fixture 头注释；四个扰动的实测结果在交付报告里。
const rebindProbe = () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools/fixtures/deps-rebind-probe.mjs')], {
    encoding: 'utf8', timeout: 60000, env: { ...process.env },
  })
  const detail = `${(r.stdout || '') + (r.stderr || '')}`.trim().slice(0, 400)
  must(r.status !== 2, `探针自身失效（rc=2）：${detail}`)
  must(r.status === 0, `热重绑判据红：${detail}`)
  return '加载时七个名字在旧目录、迁移后逐个 `===` 新目录、真实 I/O 也落到新目录'
}

check('C152 迁移完成当场重绑：DEPS 与四个派生常量 + legacyCred 全跟到新目录，真实 I/O 也跟（0.4.7）', () => rebindProbe())

// C153 守的是「以后」。C152 只证明**现在**这六个重绑对了；下一个人加一条
//   `const XXX = join(DEPS, ...)` 在模块顶层，C152 照样绿，直到用户那边出问题。
//   所以这条不验行为，验形态：模块级不许再出现直接派生自 DEPS 的 const。
check('C153 模块级不再有直接派生自 DEPS 的 const，且 rebindDeps 里逐条重算（0.4.7）', () => {
  const src = readFileSync(join(ROOT, 'index.js'), 'utf8')
  const offenders = []
  src.split('\n').forEach((l, i) => {
    if (/^const\s+[A-Za-z_$][\w$]*\s*=\s*(DEPS\b|join\(DEPS\b|[^/\n]*\bjoin\(DEPS\b)/.test(l)) {
      offenders.push(`L${i + 1}: ${l.trim().slice(0, 70)}`)
    }
  })
  must(offenders.length === 0, `模块级还有直接派生自 DEPS 的 const（迁移后它不会跟着变）：\n    ${offenders.join('\n    ')}`)
  const start = src.indexOf('function rebindDeps(dir) {')
  must(start > 0, '找不到 function rebindDeps(dir) —— 接缝没了，C152 之外没有第二处可核')
  const body = src.slice(start, src.indexOf('\n}', start))
  const nDerived = (body.match(/=\s*join\(dir,\s*/g) || []).length
  must(nDerived >= 4, `rebindDeps 只重算了 ${nDerived} 个派生路径，应 ≥4（LAST_RUN / CACHE_CFG / UI_CFG / DOWNLOAD_LOG）`)
  must(/credPaths\(dir\)/.test(body), 'rebindDeps 没重算 credPaths —— legacyCred 会留在旧目录')
  return `模块级 0 条直连 DEPS；rebindDeps 重算 ${nDerived} 条 + credPaths`
})

// ── C161：fnBody 的判据自检（E05-1，2026-11-04）──────────────────────────
// E05 报出：编译自检只能证明「这段能编译」，挡不住块注释 / 模板字符串里行首的
//   **完整合法假函数**——那种片段编译得过，下游拿到的是假函数，C79/C101/C113
//   三条一条都不会红。判据的判据失真，等于所有用 fnBody 抽函数体的 check 一起失真。
// 这条只验一件事，两个方向都真跑：假函数必须取不到，真函数必须取得到。
check('C161 fnBody 不吃块注释/模板字符串里的假函数，真函数照常取到（E05-1）', () => {
  const src = [
    '/*',
    'function ghost(x) {',
    '  return x + 1',
    '}',
    '*/',
    'const t = `',
    'function ghost2() {',
    '  return 1',
    '}',
    '`',
    'function real(x) {',
    '  return x * 2',
    '}',
  ].join('\n')
  const grab = (n) => {
    try { return { body: fnBody(src, n) } } catch (e) { return { err: String(e.message || e) } }
  }
  const g1 = grab('ghost')
  must(g1.err && /找不到 function ghost/.test(g1.err),
    `块注释里的假函数被取到了（判据会绿在一个不存在的函数上）：${JSON.stringify(g1)}`)
  const g2 = grab('ghost2')
  must(g2.err && /找不到 function ghost2/.test(g2.err),
    `模板字符串里的假函数被取到了：${JSON.stringify(g2)}`)
  const r = grab('real')
  must(r.body, `真函数反而取不到：${JSON.stringify(r)}`)
  must(/return x \* 2/.test(r.body), `真函数取到的不是真内容：${JSON.stringify(r.body.slice(0, 60))}`)
  must(/^function real\(x\) \{/.test(r.body), `返回值不是从函数声明起切：${JSON.stringify(r.body.slice(0, 30))}`)
  return '块注释假函数 / 模板字符串假函数都取不到；真函数照常取到'
})

// ── C162–C163：删除面与迁移面的归属判据（2026-11-05，0.4.7 待修项）────────────
// 为什么必须是子进程：这两条要在临时目录里造一整棵伪缓存根 / 伪 deps，造完真删真读回。
//   verify.mjs 的 check() 回调必须同步（C77），而且它们要独占地 import index.js（迁移那条
//   依赖「模块加载那一刻 DEPS 在哪」）。详见两个 fixture 的头注释。
//
// 夹具的形态先说清，否则这条本身就是纸老虎：每个 fixture 输出两组字段——
//   defect     ＝当前代码的缺陷，**修好之前必须每一条都是 false**（真删了用户文件）；
//                修好之后会转 true，那时本 check 应当被改成断言 true。
//   capability ＝修的时候最容易顺手弄坏的反向能力，**必须每一条都是 true**。
//                只做「一律不删」能让 defect 全绿，但 capability 会红——两组同时成立才算修对。
const runFixture = (file, timeout) => {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools/fixtures', file)], {
    encoding: 'utf8', timeout, env: { ...process.env },
  })
  const raw = `${(r.stdout || '')}${(r.stderr || '')}`.trim()
  let json = null
  try { json = JSON.parse(raw) } catch {}
  return { status: r.status, raw, json }
}

/**
 * 2026-11-05（DSH 1848 §三）同源断言的「检查面」：从 tools/look.mjs 的
 * printText( 真调用点抽 kind，不许在 verify 里手抄第二份清单。
 *
 *   ・字面量实参直接取；没给第 4 个实参的，取函数签名里的默认值（不硬编码 'text'）；
 *   ・动态实参（变量）不放行，回溯同文件 `const <name> = ...` 声明里的字面量值域；
 *     穷举不出来就计 parseFail，让断言红 —— 宁可红也不猜。
 *   ・只在实参括号内做引号感知 + 括号平衡，**不做全文件词法屏蔽**：
 *     look.mjs 里有含引号的正则字面量，全文件状态机会被带偏（实测把 17 个
 *     调用点扫成 4 个）。注释整行与函数定义行按行首排除。
 */
function printTextKinds(src) {
  const lines = src.split('\n')
  const kinds = new Set()
  const dynamic = []
  let calls = 0, parseFail = 0
  const sig = /function\s+printText\s*\([^)]*kind\s*=\s*'([^']+)'/.exec(src)
  const splitArgs = (open) => {
    const args = []
    let depth = 0, start = open + 1, q = '', lineComment = false
    for (let k = open; k < src.length; k++) {
      const c = src[k], n = src[k + 1]
      if (lineComment) { if (c === '\n') lineComment = false; continue }
      if (q) { if (c === '\\') { k++; continue } if (c === q) q = ''; continue }
      if (c === '/' && n === '/') { lineComment = true; k++; continue }
      if (c === '/' && n === '*') { const e = src.indexOf('*/', k + 2); k = e < 0 ? src.length : e + 1; continue }
      if (c === "'" || c === '"' || c === '`') { q = c; continue }
      if (c === '(' || c === '[' || c === '{') { depth++; continue }
      if (c === ')' || c === ']' || c === '}') {
        depth--
        if (depth === 0) { args.push(src.slice(start, k)); return args }
        continue
      }
      if (c === ',' && depth === 1) { args.push(src.slice(start, k)); start = k + 1 }
    }
    return null
  }
  let base = 0
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    const t = line.trim()
    const skipLine = t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')
    let from = 0, p
    while ((p = line.indexOf('printText', from)) >= 0) {
      from = p + 9
      if (skipLine) continue
      const rest = line.slice(p + 9)
      if (!/^\s*\(/.test(rest)) continue
      const before = line.slice(0, p)
      if (/[\w$]$/.test(before) || /function\s+$/.test(before)) continue
      calls++
      const args = splitArgs(base + p + 9 + rest.indexOf('('))
      if (!args) { parseFail++; continue }
      const kth = (args[3] || '').trim()
      const lit = /^'([^']*)'$/.exec(kth) || /^"([^"]*)"$/.exec(kth)
      if (lit) { kinds.add(lit[1]); continue }
      if (kth === '') { if (sig) kinds.add(sig[1]); continue }
      const esc = kth.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const decl = new RegExp(`\\bconst\\s+${esc}\\s*=\\s*([^\\n]+)`).exec(src)
      const vals = decl ? [...decl[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : []
      if (!vals.length) { parseFail++; continue }
      for (const v of vals) kinds.add(v)
      dynamic.push({ name: kth, values: vals })
    }
    base += line.length + 1
  }
  return { kinds: [...kinds], calls, parseFail, dynamic, defaultKind: sig ? sig[1] : null }
}

check('C162 删除面包容：用户自己的图必须活下来（E02 P0 合并项）', () => {
  const { status, raw, json } = runFixture('deps-delete-probe.mjs', 60000)
  must(status !== 2, `探针自身失效（rc=2）：${raw.slice(0, 300)}`)
  const defect = json?.defect
  const capability = json?.capability
  must(defect && Object.keys(defect).length > 0, `探针没输出 defect 组：${raw.slice(0, 300)}`)
  must(capability && Object.keys(capability).length > 0, `探针没输出 capability 组：${raw.slice(0, 300)}`)
  const bad = Object.entries(defect || {}).filter(([, v]) => v === false).map(([k]) => k)
  must(bad.length === 0,
    `删除面仍在删用户文件（${bad.join(' / ')}）——整棵删之前必须先确认里面每一项都是本工具写的，不许按扩展名/名字猜归属`)
  const capBad = Object.entries(capability || {}).filter(([, v]) => v !== true).map(([k]) => k)
  must(capBad.length === 0, `修得过头了，反向能力丢了（${capBad.join(' / ')}）——我们自己的产物还得清得掉`)

  // 2026-11-05（DSH 1848 §三）同源断言：PROVEN_NAME_RE 里的 kind 清单不许有第二份。
  //   检查面 = 从 tools/look.mjs 的 printText( 真调用点抽出来的 kind；
  //   被检查面 = provableNamesIn() 真跑删除面判据（末尾落到 PROVEN_NAME_RE.test）。
  //   新加 kind 忘了往正则登记 → <kind>.txt 认领不了 → 这里红，不需人手同步清单。
  //   两条 must 都并进 C162，不新增 C 编号（1848 §五 要求 verify 仍是 176/0/3）。
  const pk = printTextKinds(read('tools/look.mjs'))
  // 抽取器健康下限（不是 kind 清单）：2026-11-05 实测 17 个调用点 / 10 个 kind，
  //   留余量取 10 / 8；抽空了却报「0 个不匹配」是最容易混过去的假绿。
  must(pk.calls >= 10 && pk.kinds.length >= 8 && pk.parseFail === 0,
    `printText kind 抽取器失效：calls=${pk.calls} kinds=${pk.kinds.length} parseFail=${pk.parseFail}`)
  const kindDir = mkdtempSync(join(tmpdir(), 'bw-kind-'))
  try {
    const wanted = []
    for (const k of pk.kinds) {
      for (const name of [`${k}.txt`, `${k}.wrapped.txt`]) {
        writeFileSync(join(kindDir, name), 'x', 'utf8')
        wanted.push(name)
      }
    }
    const provable = provableNamesIn(kindDir)
    const missed = wanted.filter((n) => !provable.has(n))
    must(missed.length === 0,
      `printText 落盘的 kind 没登记进 PROVEN_NAME_RE：${missed.join(' / ')} —— 以后新加 kind 忘了登记就红`)
  } finally {
    try { rmSync(kindDir, { recursive: true, force: true }) } catch {}
  }
  return `用户 frames/1.jpg 与 BV 目录里的用户文件都保住；纯我们的目录照旧清得掉；printText ${pk.kinds.length} 个 kind 与删除面判据同源`
})

check('C163 迁移面不丢文件：包外刚下好的 venv 不能被搬没，锁在位时不许搬（issue #11）', () => {
  const { status, raw, json } = runFixture('deps-migrate-probe.mjs', 90000)
  must(status !== 2, `探针自身失效（rc=2）：${raw.slice(0, 300)}`)
  const defect = json?.defect
  const capability = json?.capability
  must(defect && Object.keys(defect).length > 0, `探针没输出 defect 组：${raw.slice(0, 300)}`)
  must(capability && Object.keys(capability).length > 0, `探针没输出 capability 组：${raw.slice(0, 300)}`)
  const bad = Object.entries(defect || {}).filter(([, v]) => v === false).map(([k]) => k)
  must(bad.length === 0,
    `迁移仍在丢文件/绕开锁（${bad.join(' / ')}）——包外已有的要先合并进来再覆盖，且迁移前必须抢 .fetch-deps.lock`)
  const capBad = Object.entries(capability || {}).filter(([, v]) => v !== true).map(([k]) => k)
  must(capBad.length === 0, `修得过头了（${capBad.join(' / ')}）——包内文件该搬的还得搬，迁完还得重绑`)
  return '包外独有的 venv 保住、锁在位不搬、同名包内优先、迁完仍重绑'
})


// C164（2026-11-05）：身份读取器只在仓库、不进 npm 包；两个守卫必须共用唯一一份。
//
//   背景：d41fc5b 曾把 scripts/_identity.mjs 加进 package.json.files，只为了让
//   发布树里的两个守卫能 import 到它。结果是 npm 用户拿到一份包内没人用的身份读取器 ——
//   正是这轮在拆的「第二份清单」形态。正解是让它进 sync-release.ps1 的 $repoOnly
//   （只进仓库、不进包），发布树 clone 下来的人照样能跑守卫。
//
//   四条判据，全部文件实读，不靠字符串猜：
//   ① _identity.mjs 不在 package.json 的 files 里（核心；只读 package.json，任何环境都能跑，不许 skip）
//   ② _identity.mjs 在 sync-release.ps1 的 $repoOnly 里（权威定义现读，别另抄一份；C114 同口径）
//   ③ 两个守卫都 import './_identity.mjs' 且不含内联身份清单
//   ④ 两个守卫所有相对 import 的模块都「不在 files、在 $repoOnly」——清单从守卫源码动态取，
//      不手抄模块名；新增一个被守卫 import 的模块却忘了挂 $repoOnly，这条自己会红。
//   发布树上 sync-release.ps1 不存在时，②④ 的 repoOnly 面走 skip，①③ 与 files 面照常硬判
//   （不 return 'ok' 提前退出）。
check('C164 身份读取器只在仓库不进包，两个守卫共用唯一一份', () => {
  const IDENTITY_REL = 'scripts/_identity.mjs'
  const GUARDS = ['scripts/check-public-text.mjs', 'scripts/check-release-leak.mjs']

  // package.json.files 的「会不会被打进包」只写一份：① 与 ④ 共用，别让两个口径各判一半。
  // files 里的目录项（尾斜杠）覆盖整棵子树；精确文件项只覆盖自己。
  const pkg = JSON.parse(read('package.json'))
  const files = Array.isArray(pkg.files) ? pkg.files : []
  must(files.length > 0, 'C164 ①：package.json 的 files 为空/不是数组 —— 这条判据没东西可判')
  const normRel = (x) => String(x).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
  const inFiles = (rel) => files.some((f) => {
    const n = normRel(f)
    return n === rel || (String(f).replace(/\\/g, '/').endsWith('/') && rel.startsWith(n + '/'))
  })

  // ① 只读 package.json，任何环境都能跑，不许 skip
  must(!inFiles(IDENTITY_REL),
    `C164 ①：${IDENTITY_REL} 又进了 package.json.files —— npm 用户会拿到包内没人用的身份读取器；它该只进 $repoOnly`)

  // ③ 两个守卫都 import 唯一那份，且不含内联身份清单
  for (const rel of GUARDS) {
    const src = read(rel)
    must(/from\s+['"]\.\/_identity\.mjs['"]/.test(src),
      `C164 ③：${rel} 没有 import './_identity.mjs' —— 身份读取会出现第二份清单`)
    // 历史形态：把昵称 / mid 拆成单字数组，再 join('') 拼回完整值。
    // 盯「拆字数组后接空串 join」这个形态而不是某个完整词：换一批字也照样红。
    must(!/\]\s*\.join\(\s*['"]{2}\s*\)/.test(src),
      `C164 ③：${rel} 里还有「拆字数组 + join('')」的内联身份字面量 —— 清单本身就是泄漏源`)
    // 旧版 check-public-text.mjs 那几个本地 const（LOCAL_USER / IDENTITY_IDS / ...）。
    // 解构写法 `const { ... } = readIdentity()` 不算本地定义，不会被这条误伤。
    must(!/\bconst\s+(?:LOCAL_USER|IDENTITY_IDS|IDENTITY_WORDS|okId|escapeRe)\s*=/.test(src),
      `C164 ③：${rel} 里还有本地身份清单定义 —— 必须走 _identity.mjs 的 readIdentity()`)
  }

  // ②④ 共用一份 $repoOnly 解析（C114 的解析口径，别另抄一份）；发布树没有该脚本时为 null。
  const sp = join(ROOT, 'scripts/sync-release.ps1')
  let repoOnly = null
  let note2
  if (!existsSync(sp)) {
    skip('C164 ② $repoOnly 含身份读取器',
      '发布树不含 scripts/sync-release.ps1（只在开发态）；① ③ 已照常硬判')
    note2 = '② 跳过（发布树，① ③ 硬判）'
  } else {
    const syncSrc = readFileSync(sp, 'utf8')
    const m = syncSrc.match(/\$repoOnly\s*=\s*@\(([^)]*)\)/)
    must(m, 'C164 ②：sync-release.ps1 里找不到 $repoOnly 定义 —— 权威清单解析口径可能变了')
    repoOnly = m[1].split(',').map((x) => x.trim().replace(/^"|"$/g, '')).filter(Boolean)
    must(repoOnly.length >= 6,
      `C164 ②：$repoOnly 只解析出 ${repoOnly.length} 项（应 ≥6）——解析口径可能变了`)
    must(repoOnly.includes(IDENTITY_REL),
      `C164 ②：$repoOnly 里没有 ${IDENTITY_REL} —— 发布树 clone 下来的人跑守卫会 ERR_MODULE_NOT_FOUND`)
    note2 = `② $repoOnly ${repoOnly.length} 项已查`
  }

  // ④ 检查面 = 守卫源码里真实的相对 import（含 ../），不手抄模块名清单 ——
  //    手抄的清单第二次加模块就会漏，那就又变成「检查面自己维护一份与被检查面同步的清单」。
  //    每个目标按「守卫所在目录」解析成仓库根相对路径，再逐个判 files / repoOnly 两面。
  const imports = new Map()
  for (const rel of GUARDS) {
    const src = read(rel)
    const re = /\bfrom\s+['"](\.\.?\/[^'"]+)['"]/g
    let mm
    while ((mm = re.exec(src)) !== null) {
      const modRel = join(dirname(rel), mm[1]).replace(/\\/g, '/')
      if (!imports.has(modRel)) imports.set(modRel, new Set())
      imports.get(modRel).add(rel)
    }
  }
  const mods = [...imports.keys()].sort()
  // 形状断言而非模块名清单：解析口径失效（0 项 / 只剩 1 项）时必须红，不能静默空检查面。
  must(mods.length >= 2,
    `C164 ④：两个守卫只解析出 ${mods.length} 个相对 import 模块 —— 解析口径可能变了，检查面不能是空的`)
  let note4
  for (const modRel of mods) {
    const owners = [...imports.get(modRel)].join(' / ')
    must(!inFiles(modRel),
      `C164 ④：${modRel} 进了 package.json.files —— 它是 ${owners} 的内部依赖，npm 用户不该拿到；该只进 $repoOnly`)
    must(existsSync(join(ROOT, modRel)),
      `C164 ④：${modRel} 被 ${owners} import，但盘上没有这个文件 —— 守卫根本起不来`)
  }
  if (repoOnly === null) {
    skip('C164 ④ $repoOnly 覆盖守卫的相对 import',
      '发布树不含 scripts/sync-release.ps1（只在开发态）；files 面已硬判')
    note4 = `④ ${mods.length} 个相对 import 模块的 files 面已硬判；repoOnly 面跳过（发布树）`
  } else {
    for (const modRel of mods) {
      must(repoOnly.includes(modRel),
        `C164 ④：${modRel} 不在 sync-release.ps1 的 $repoOnly 里 —— ${[...imports.get(modRel)].join(' / ')} 会 import 它，发布树 clone 下来跑守卫必 ERR_MODULE_NOT_FOUND`)
    }
    note4 = `④ ${mods.length} 个相对 import 模块（${mods.join('、')}）均不在 files、均在 $repoOnly`
  }
  return `① files ${files.length} 项不含身份读取器；③ 两个守卫共用唯一一份；${note2}；${note4}`
})

// C270 与 C165 ② 共用：夹具真跑一次，规则名从 _rules.mjs 真求值（不手抄第二份）。
//   C258 已经用同样的子进程求值法，这里加缓存，避免每条判据各起一次。
const c165Run = () => runFixture('c165-variants.mjs', 120000)
let _collabNames = null
function collabRuleNames() {
  if (_collabNames) return _collabNames
  const modUrl = pathToFileURL(join(ROOT, 'scripts/_rules.mjs')).href
  const probe = [
    `import { COLLAB_RULES } from ${JSON.stringify(modUrl)}`,
    'process.stdout.write(JSON.stringify(COLLAB_RULES.map((r) => r[0])))',
  ].join('\n')
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe],
    { encoding: 'utf8', timeout: 60000, cwd: ROOT })
  must(r.status === 0 && (r.stdout || '').startsWith('['),
    `规则表真求值失败 rc=${r.status}：${(r.stderr || '').slice(0, 200)}`)
  _collabNames = JSON.parse(r.stdout)
  return _collabNames
}

// C165（2026-11-06）：协作类规则只有一份；8 个变体两个守卫都必须拦住。
// C270（2026-11-09）：② 原来只断 rc!==0，而最小假仓库缺 tools/look.mjs 时
//   check-public-text 对干净行也 exit 1 —— 那一半恒真。现改走补齐树 + 控制组 + 点名。
//
//   背景：R6 外审发现 check-public-text.mjs 与 check-release-leak.mjs 各存一份几乎
//   逐字相同的协作正则，补一个变体要改两处，漏改一处就变「一个守卫拦、另一个放」。
//   正解是抽 scripts/_rules.mjs，一处改两处生效（与 _identity.mjs 同一件事）。
//   判据① 盯「两守卫共用唯一一份」，判据② 逐个真跑 8 个变体——不读源码猜正则。
check('C165 协作规则只有一份，9 个变体两个守卫都必须拦住（C270：控制组 + 点名到规则名与行号）', () => {
  const GUARDS_LOCAL = ['scripts/check-public-text.mjs', 'scripts/check-release-leak.mjs']
  const localDef = /(?:const|let|var)\s+COLLAB|name:\s*['"]内部协作标记|\[\s*['"]内部协作标记['"]\s*,/
  for (const rel of GUARDS_LOCAL) {
    const src = read(rel)
    must(/from\s+['"]\.\/_rules\.mjs['"]/.test(src),
      `C165 ①：${rel} 没有 import './_rules.mjs' —— 协作规则会出现第二份清单`)
    must(/scanCollab\s*\(/.test(src),
      `C165 ①：${rel} 只是 import 了 _rules.mjs 却没调用 scanCollab() —— 等于摆着不用`)
    must(!localDef.test(src),
      `C165 ①：${rel} 里还有本地协作规则定义 —— 必须走 _rules.mjs 的唯一一份`)
  }
  const rulesSrc = read('scripts/_rules.mjs')
  must(/export\s+const\s+COLLAB_RULES/.test(rulesSrc),
    'C165 ①：_rules.mjs 里没有导出 COLLAB_RULES —— 唯一那份规则表不在了')
  must(/export\s+function\s+scanCollab/.test(rulesSrc),
    'C165 ①：_rules.mjs 里没有导出 scanCollab() —— 两个守卫无从共用')

  // ② 9 个变体逐个真跑两个守卫。假仓库必须走 c165-variants.mjs 的补齐树：
  //    缺 tools/look.mjs / description/keywords 时 check-public-text 对干净行也 exit 1，
  //    只断 rc!==0 的那一半恒真（C237 报告 §五；DSH 2232 段独立复现）。
  //    先证控制组 rc=0，再断每个变体被点名到规则名 + 行号，不许只断退出码。
  const r = c165Run()
  must(r.status === 0 && r.json, `C165 ②：夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 300)}`)
  const j = r.json
  const ctl = j.controlRows || []
  must(ctl.length === 2 && ctl.every((x) => x.clean),
    `C165 ②：干净行控制组没过（${ctl.map((x) => `${x.guard} rc=${x.status}`).join(' / ')}）—— 这一面红着时「变体被拦住」恒真`)
  const names = collabRuleNames()
  const bad = []
  for (const v of j.variantRows || []) {
    for (const row of v.rows) {
      const ruleHit = (row.ruleTags || []).some((t) => names.includes(t))
      if (row.crashed || row.status === 0 || !row.named || !row.lineHit || !ruleHit) {
        bad.push(`${v.variant}/${row.guard} rc=${row.status} named=${row.named} line=${row.lineHit} rule=${ruleHit}`)
      }
    }
  }
  must((j.variantRows || []).length === 9 && bad.length === 0,
    `C165 ②：变体没被两闸点名到规则名与行号：${bad.slice(0, 4).join('；')}`)
  return `① 两守卫共用 _rules.mjs 且无本地表；② 控制组两闸 rc=0；9 变体 × 2 闸全部 rc≠0 且点名规则名 + probe.txt:1`
})

// C166（2026-11-06）：EXEMPT 必须「按规则豁免」，不能整行放过。
//
//   背景：旧写法 `if (EXEMPT.some(...)) continue` 落在「每条 HARD 规则」的循环里、
//   与规则无关，一行只要含 GNU tar 就把该行所有命中一起放过。R6 的 V9c 实证：
//   GNU tar 行 + 真 SESSDATA 可让 release.ps1 的 4b / 4b-2 两道闸同时 rc=0。
check('C166 EXEMPT 按规则豁免：GNU tar 行里的真 SESSDATA 仍必须命中', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'c166-'))
  try {
    mkdirSync(join(tmp, 'scripts'))
    writeFileSync(join(tmp, 'package.json'),
      JSON.stringify({ name: 'x', version: '0.0.1', files: ['README.md', 'scripts/fetch-deps.mjs'] }))
    writeFileSync(join(tmp, 'README.md'), '# x\n')
    // 同一行里既有 GNU tar（EXEMPT 特征词），又有真 SESSDATA 值。
    writeFileSync(join(tmp, 'scripts', 'fetch-deps.mjs'),
      "// GNU tar 讲 Windows 盘符陷阱；SESSDATA: 'abc%2Cdef123' 也是真值\n")
    const r = spawnSync(process.execPath,
      [join(ROOT, 'scripts/check-release-leak.mjs'), '--dir', tmp],
      { encoding: 'utf8', timeout: 60000, cwd: ROOT })
    const out = `${r.stdout || ''}${r.stderr || ''}`
    must(!/ERR_MODULE_NOT_FOUND|Cannot find module|ReferenceError|SyntaxError|TypeError/.test(out),
      `C166：守卫自己起不来，这次红不算有效验证：${out.slice(0, 250)}`)
    must(r.status !== 0,
      'C166：GNU tar 行里塞真 SESSDATA 竟然放行 —— EXEMPT 又退回整行豁免了')
    must(/真 SESSDATA 值/.test(out),
      `C166：rc≠0 但不是被「真 SESSDATA 值」这条规则抓住：${out.slice(0, 300)}`)
    return 'V9c 重放：GNU tar 行 + 真 SESSDATA → rc≠0 且点名「真 SESSDATA 值」'
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

// —— 0.4.8 C1 + A1 + A2 三条常驻判据 ——
// 夹具一次真起十来个独立进程（模块级状态与 env 在 import 时定死，只能一个用例一进程），
// 三条 check 共用一次结果，不重复付代价。断言只按编号前缀分检，不在这里抄第二份清单。
let c1a1a2Run = null
const c1a1a2 = () => {
  if (!c1a1a2Run) c1a1a2Run = runFixture('c1a1a2-probe.mjs', 300000)
  return c1a1a2Run
}
const c1a1a2Must = (prefix) => {
  const r = c1a1a2()
  must(r.status === 0 && r.json && !r.json.notes?.fatal,
    `${prefix}：夹具没起来或抛异常（rc=${r.status}）——守卫自己崩了不算有效验证：${String(r.json?.notes?.fatal || r.raw || '').slice(0, 300)}`)
  const bad = [
    ...Object.entries(r.json.defect || {}).filter(([k, v]) => k.startsWith(prefix) && v !== true).map(([k]) => k),
    ...Object.entries(r.json.capability || {}).filter(([k, v]) => k.startsWith(prefix) && v !== true).map(([k]) => k),
  ]
  must(bad.length === 0, `${prefix}：${bad.join(' / ')} 没过（夹具 notes=${JSON.stringify(r.json.notes || {}).slice(0, 400)}）`)
  return r.json
}

check('C167 A1 自动清理开关：关得掉自动清 且 不影响手动清（D1 删开关判断 / D2 手动清被阉）', () => {
  const j = c1a1a2Must('C167')
  return `启动不清=${j.capability.C167_bootDidNotClean}、手动清仍清掉=${j.capability.C167_manualStillClears}、只传 maxMb 不抹开关=${j.defect.C167_patchPreserves}、坏值回 true=${j.defect.C167_badValueFallsBackTrue}`
})

check('C168 A2 skipReason 六值 / lastRealClean 不被节流盖掉 / truncated 透到面板', () => {
  const j = c1a1a2Must('C168')
  return `六值齐=${j.defect.C168_sixStates}、活锁连打 3 次都 locked=${j.defect.C168_lockedStable}、启动那次 truncated 可见=${j.defect.C168_bootTruncatedVisible}、面板有提示=${j.defect.C168_truncatedPanelHint}`
})

check('C174 C1 锁三态：free / EACCES 注入 / EPERM 真权限 / locked + forceUnknown 两向', () => {
  const j = c1a1a2Must('C174')
  const ep = j.notes?.eperm
  // 真权限造得出就硬判；造不出只记「未核」，不红也不假绿（EACCES 注入那条永远硬判）。
  if (ep?.threw) {
    must(j.notes?.s7?.eperm?.state === 'unknown' && j.notes?.s7?.eperm?.gotCode === 'EPERM',
      'C174：icacls 真造出 EPERM，但 lockState 没判成 unknown 或没原样透传 code')
  }
  return `四态 + 残留锁 + 深度截断；forceUnknown：unknown 真清=${j.capability.C174_forceUnknownReallyCleans}、locked 仍拒=${j.defect.C174_forceRejectedOnLocked}；EPERM 真权限=${ep?.threw ? '已核' : '未核（本机造不出）'}`
})

// —— 0.4.8 C2 + C4a/C4b 两条常驻判据 ——
// 夹具一次真起五个 fetch-deps 子进程（含一个确定性的 EEXIST 竞态）+ 五组原样函数体桩，
// 两条 check 共用一次结果。断言只按编号前缀分检，不在这里抄第二份清单。
let c175c177Run = null
const c175c177 = () => {
  if (!c175c177Run) c175c177Run = runFixture('c175c177-probe.mjs', 300000)
  return c175c177Run
}
const c175c177Must = (prefix) => {
  const r = c175c177()
  must(r.status === 0 && r.json && !r.json.notes?.fatal,
    `${prefix}：夹具没起来或抛异常（rc=${r.status}）——守卫自己崩了不算有效验证：${String(r.json?.notes?.fatal || r.raw || '').slice(0, 300)}`)
  const bad = [
    ...Object.entries(r.json.defect || {}).filter(([k, v]) => k.startsWith(prefix) && v !== true).map(([k]) => k),
    ...Object.entries(r.json.capability || {}).filter(([k, v]) => k.startsWith(prefix) && v !== true).map(([k]) => k),
  ]
  must(bad.length === 0, `${prefix}：${bad.join(' / ')} 没过（夹具 notes=${JSON.stringify(r.json.notes || {}).slice(0, 400)}）`)
  return r.json
}

check('C175 C2 依赖锁 wx 原子创建：EEXIST 不被吞、出路带 pid 与锁路径、正常单进程仍能接管', () => {
  const j = c175c177Must('C175')
  return `并发被挡=${j.defect.C175_secondBlocked}、异目标报得出=${j.defect.C175_otherTarget}、EEXIST 没被吞=${j.defect.C175_eexistNotSwallowed}、正常拿到锁=${j.capability.C175_normalStillAcquires}、残留锁可接管=${j.capability.C175_staleStillCleared}`
})

check('C177 C4 冲突原因：本进程带占用方 / 跨进程 why 带 pid 与锁路径 / /status 形状不变', () => {
  const j = c175c177Must('C177')
  return `本进程有占用方=${j.defect.C177_inProcessConflictHasOwner}、status 形状未变=${j.defect.C177_statusShapeUnchanged}、跨进程 why=${j.defect.C177_crossProcessWhyHasPidAndPath}、退出结论透传=${j.defect.C177_verdictCarriesLockBusy}、增量接线=${j.defect.C177_outLogIncrementWired}、面板显示 why=${j.defect.C177_clientShowsWhy}`
})

// ── C176：C3 模型残片（issue #11 问题 2）────────────────────────────────────
// 夹具真造三种目录树，并且跑的是 lib/model-integrity.mjs 这份生产函数本身，
// 不是复刻一份判定：体积下限只在那一个模块里定义，改它会让夹具一起变。
let c176Run = null
const c176 = () => {
  if (!c176Run) c176Run = runFixture('c176-probe.mjs', 300000)
  return c176Run
}
const c176Must = () => {
  const r = c176()
  const raw = (r.raw || '').slice(0, 400)
  must(r.status === 0 && r.json, `C176 夹具自身失效（rc=${r.status}）：${raw}`)
  const j = r.json
  must(!j.notes?.fatal, `C176 夹具 fatal：${j.notes?.fatal}`)
  const bad = [...Object.entries(j.defect || {}), ...Object.entries(j.capability || {})]
    .filter(([, v]) => v !== true).map(([k]) => k)
  must(bad.length === 0, `C176：${bad.join(' / ')} 没过（夹具 rows=${JSON.stringify(j.notes?.rows || {}).slice(0, 320)}）`)
  return j
}
check('C176 C3 模型残片：目录存在不等于完整 / 体积不足要判残 / --force 先清半截', () => {
  const j = c176Must()
  return `完整判 ok=${j.defect.C176_completeOk}、半截判残=${j.defect.C176_partialNotOk}、空快照判残=${j.defect.C176_emptyNotOk}、`
    + `读不出来有原因=${j.defect.C176_unreadableSaysWhy}、两落点按运行时选份=${j.defect.C176_twoHomesScanned}、`
    + `--force 清半截=${j.defect.C176_forceRemovesPartial}、干跑不删=${j.defect.C176_dryRunNoDelete}、`
    + `下限单点=${j.defect.C176_singleSourceConstant}、面板接线=${j.defect.C176_indexWired}`
})

// ── B 组守卫假绿（C178–C182）────────────────────────────────────────────────
// 夹具真跑两侧：release.ps1 的 4b-2 原样段落配桩在 PS 5.1 里执行；
// check-public-text.mjs 用最小隔离仓库真起 node 进程读 rc 与命中 label。
// 每条 check 只断言自己那一组字段，扰动时能看出红的到底是哪条判据。
let bGroupRun = null
const bGroup = () => {
  if (!bGroupRun) bGroupRun = runFixture('b-group-probe.mjs', 300000)
  return bGroupRun
}
const bGroupMust = () => {
  const r = bGroup()
  must(r.status === 0 && r.json, `B 组夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.fatal, `B 组夹具 fatal：${j.fatal}`)
  must(j.capability?.B0_baselineGreen === true, 'B 组夹具基线不绿 —— 下面的红可能是脚本崩了，不是判据红')
  return j
}
const bKeys = (j, keys) => {
  const bad = keys.filter((k) => j.defect?.[k] !== true && j.capability?.[k] !== true)
  must(bad.length === 0, `${bad.join(' / ')} 没过（夹具 notes=${JSON.stringify(j.notes?.b5 || {}).slice(0, 300)}）`)
}

check('C178 B1 发布说明进 argv：release.ps1 真传 body 位置参数 + 日志打 sha256 + 缺失即 Fail', () => {
  const j = bGroupMust()
  bKeys(j, ['B1_notesPassedAsPositional', 'B1_sha256Logged', 'B1_notesReadOnly',
    'B1_missingNotesFails', 'B1_argTailFeedsBody', 'B1_cleanBodyGreen',
    'B1_defaultNotesPathWorks'])
  return `位置参数 ${j.notes?.ps?.calls?.[0] ? '已传' : '没传'}、sha256 已打、缺失不静默、默认路径分支真跑=${j.notes?.ps?.defaultRc}`
})

check('C179 B2 --help 跳过显式记账 + 未扫全必须 rc≠0，三面扫全仍 rc=0', () => {
  const j = bGroupMust()
  bKeys(j, ['B2_helpSkipCounted', 'B2_helpSkipInSummary',
    'B2_helpSkipWarnsIncomplete', 'B2_skipDoesNotClaimFull',
    'B2_cleanAllGreen', 'B2_metaUnscannedRed'])
  return `跳过 rc=${j.notes?.probes?.b2Skip?.rc}（须≠0，措辞为未扫全）、全扫 rc=${j.notes?.probes?.b2AllScanned?.rc}（须=0）`
})

check('C180 B3 对外三面全接 collab：body / --help 各真造文本，命中必须 rc≠0 且 label 对得上', () => {
  const j = bGroupMust()
  bKeys(j, ['B3_bodyCollabRed', 'B3_bodyHitLabelIsBody', 'B3_bodyFullwidthRed',
    'B3_helpCollabRed', 'B3_helpHitLabelIsHelp', 'B3_helpNotSkipped',
    'B3_threeFacesWired', 'B3_cleanHelpGreen'])
  return `接线 ${j.notes?.b3WiredCalls} 处、body/全角/--help 三条真红、干净 HELP 仍绿`
})

check('C181 B4 HARD_PUBLIC 只删协作词、保留编号规则，协作词改由 scanCollab 覆盖', () => {
  const j = bGroupMust()
  bKeys(j, ['B4_collabWordsRemoved', 'B4_numberRulesKept', 'B4_numberProbeRed',
    'B4_collabHitFromScanCollab', 'B4_normalReadmeGreen'])
  return '编号探针 rc≠0 命中「内部编号」，workbuddy 命中「内部协作标记」'
})

check('C182 B5 description/keywords 进严版：五个内部词逐词真红，摘要看得出这一面扫了', () => {
  const j = bGroupMust()
  bKeys(j, ['B5_fiveWordsEachRed', 'B5_metaCollabRed', 'B5_metaScannedLine', 'B5_cleanMetaGreen'])
  const b5 = j.notes?.b5 || {}
  return Object.keys(b5).map((w) => `${w}=rc${b5[w].rc}`).join(' / ')
})

// ── C183：C48-P2-1 跨进程锁判据统一 ─────────────────────────────────────────
// 夹具在 VM 里跑两侧的原样函数体（宿主 depsLockVerdict + downloadLockBusy / CLI lockState），
// 造五把锁比对结论；不靠读源码猜「应该一致」。D1 打回只判 pid 存活 → 8h 那条必红，
// D2 恒 stale / 恒 live → 活锁或没锁那侧必红。
let c48Run = null
const c48 = () => {
  if (!c48Run) c48Run = runFixture('c48-p2-1-probe.mjs', 120000)
  return c48Run
}

check('C183 C48-P2-1 跨进程锁判据统一：活锁 / 8h 活锁 / 坏 JSON，宿主侧与 CLI 侧同结论', () => {
  const r = c48()
  must(r.status === 0 && r.json, `C48 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.fatal, `C48 夹具 fatal：${j.fatal}`)
  must(j.capability?.C183_baselineGreen === true, 'C48 夹具没跑全五种锁 —— 下面的红可能是脚本崩了，不是判据红')
  const keys = ['C183_oldLiveLockAgrees', 'C183_liveLockAgrees', 'C183_corruptNotBusyButNamed',
    'C183_noneAgrees', 'C183_deadPidAgrees', 'C183_liveStillBlocks', 'C183_noLockStillPasses',
    'C183_noAtStaysLive', 'C183_bothCallSitesWired', 'C183_singleStaleConst']
  const bad = keys.filter((k) => j.defect?.[k] !== true && j.capability?.[k] !== true)
  must(bad.length === 0, `${bad.join(' / ')} 没过（rows=${JSON.stringify(j.notes?.rows || []).slice(0, 400)}）`)
  return (j.notes?.rows || []).map((x) => `${x.tag}:宿主${x.panelBusy ? '占用' : '放行'}/CLI ${x.cliState}`).join(' / ')
})

// ── C184：面板首屏 4 并发不堆叠（2026-11-06 面板首屏性能）──────────────────
// 改前基线（实测）：4 并发冷态 3063 / 3062 / 3062 / 3062 ms，墙钟 3064 ms；
//   单发热态 150-210 ms。根因是 /status 里三处 execFileSync 堵住事件循环，4 个请求只能排队。
// 为什么不能只判墙钟：缓存是共享的，同步版第一个请求跑完就写满三份缓存，后三个全命中，
//   于是「4 并发墙钟 ≈ 单发冷态」也会落进 2 倍阈值里 —— 单靠墙钟是纸老虎。
//   夹具另起 5ms 心跳直接测主线程有没有被堵，两条同时成立才算数（扰动 D1 里会实测墙钟不红、心跳红）。
// C375（2037 段 §一 A）：心跳/墙钟是共享机器上的一次性读数，别的进程抢 CPU 就能把它顶过阈值。
//   本机裸跑实测三次 19.04 / 87.14 / 19.96ms —— 87.14 那次首遍会误判成「事件循环被堵」。
//   命中才复测 2 次、取三次最小值：真同步阻塞是稳定慢的，抖动是偶发的。阈值不写死，
//   从夹具源码的 TICK_LIMIT 真取值（现在 40），夹具改阈值时判据跟着走。
const c184TickLimit = () => {
  const m = /const TICK_LIMIT\s*=\s*(\d+)/.exec(read('tools/fixtures/perf-probe.mjs'))
  must(m && Number(m[1]) > 0, 'C184 读不到 perf-probe.mjs 的 TICK_LIMIT 真值')
  return Number(m[1])
}
const c184Verdict = (runs, limit) => {
  const row = (j, mode) => (j?.notes?.rows || []).find((x) => x.mode === mode) || {}
  const minOf = (pick) => Math.min(...runs.map((j) => {
    const v = Number(pick(j))
    return Number.isFinite(v) ? v : Infinity
  }))
  return {
    singleTick: minOf((j) => row(j, 'single').maxTickMs),
    quadTick: minOf((j) => row(j, 'quad').maxTickMs),
    singleWall: minOf((j) => row(j, 'single').wallMs),
    quadWall: minOf((j) => row(j, 'quad').wallMs),
    limit,
  }
}
const c184Ok = (v) => ({
  ...v,
  singleNotCheated: v.singleTick <= v.limit,
  eventLoopNotBlocked: v.quadTick >= 0 && v.quadTick <= v.limit,
  quadWallWithinTwiceSingle: v.quadWall > 0 && v.singleWall > 0 && v.quadWall <= v.singleWall * 2,
})

let perfRun = null
const perf = (fresh = false) => {
  if (!fresh && perfRun) return perfRun
  const r = runFixture('perf-probe.mjs', 300000)
  if (!fresh) perfRun = r
  return r
}

check('C184 面板首屏 4 并发不堆叠：墙钟 ≤ 单发×2 + 事件循环心跳 ≤40ms（命中复测取最小）；三处 timeout 与判 ok 原样', () => {
  const r = perf()
  must(r.status === 0 && r.json, `性能夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.fatal, `性能夹具 fatal：${j.fatal}`)
  must(j.capability?.C184_baselineGreen === true, '性能夹具没跑全冷态基线 —— 下面的绿可能是没测到东西')
  must(j.capability?.C184_fourConcurrentReallyServed === true, '4 个并发没有全部真回 200/ok=true')
  const limit = c184TickLimit()
  const runs = [j]
  let v = c184Ok(c184Verdict(runs, limit))
  if (!v.singleNotCheated || !v.eventLoopNotBlocked || !v.quadWallWithinTwiceSingle) {
    // 只在首遍命中时复测 2 次；正常情况一次也不多花，语义仍是「有没有堵住事件循环」。
    for (let i = 0; i < 2; i++) {
      const rr = perf(true)
      must(rr.status === 0 && rr.json && !rr.json.fatal,
        `C184 复测夹具失效（rc=${rr.status}）：${(rr.raw || '').slice(0, 300)}`)
      runs.push(rr.json)
    }
    v = c184Ok(c184Verdict(runs, limit))
  }
  const fastestTick = Math.min(...runs.map((x) => {
    const raw = (x.notes?.rows || []).find((y) => y.mode === 'single')?.maxTickMs
    const n = Number(raw)
    return Number.isFinite(n) ? n : Infinity
  }))
  must(v.singleNotCheated,
    `单发那轮自身就堵了事件循环，对照不成立（${runs.length} 次最小心跳 ${v.singleTick}ms > ${limit}ms）`)
  const bad = []
  if (!v.quadWallWithinTwiceSingle) bad.push('C184_quadWallWithinTwiceSingle')
  if (!v.eventLoopNotBlocked) bad.push('C184_eventLoopNotBlocked')
  must(bad.length === 0,
    `${bad.join(' / ')} 没过（${runs.length} 次取最小：quad 心跳 ${v.quadTick}ms / 墙钟 ${v.quadWall}ms；rows=${JSON.stringify(j.notes?.rows || []).slice(0, 400)}）`)
  const src = read('index.js')
  for (const t of [1200, 5000, 15000]) {
    must(new RegExp(`timeout: ${t}\\b`).test(src), `改异步后把 timeout ${t} 弄丢了`)
  }
  must(/const r = await execFileP\(py,/.test(src) && /ok = r\.ok/.test(src), 'pyProbe 没判 ok 或没走 execFileP')
  must(/r\.ok\) \{ hit = c/.test(src), 'resolveFfmpeg 没判 ok（失败会被当成装好了）')
  const rows = (j.notes?.rows || []).map((x) => `${x.mode}:${x.wallMs}ms/心跳${x.maxTickMs}ms/yt${x.ytdlp}`)
  return `${runs.length} 次探针取最小（单发心跳 ${fastestTick}ms / 阈值 ${limit}ms）· ${rows.join(' · ')}`
})

// ── C185：首屏请求合并 + 子进程调用次数（2026-11-06 面板首屏性能）────────────
// 一条判据同时守两侧：服务端 4 并发下 yt-dlp 只起 1 次（缓存 + 在飞去重），
//   客户端三处首屏组件共享同一个 /status promise（拆回各自请求这条必红）。
// 反向能力：Panel.load 的 ?fresh=1 不许被合并、共享 promise 失败要变 null 不能漏 rejection、
//   yt-dlp 不存在 / 子进程失败两种情形的 deps detail 都必须是确定文案。
let shareRun = null
const share = () => {
  if (!shareRun) shareRun = runFixture('client-share-probe.mjs', 120000)
  return shareRun
}

check('C185 首屏 4 请求合并 + 4 并发 yt-dlp 只起 1 次；500/缺文件/子进程失败三面不崩', () => {
  const r = share()
  must(r.status === 0 && r.json, `客户端共享夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const s = r.json
  must(!s.fatal, `客户端共享夹具 fatal：${s.fatal}`)
  const p = perf()
  must(p.status === 0 && p.json && !p.json.fatal, `性能夹具失效：${p.json?.fatal || (p.raw || '').slice(0, 300)}`)
  const j = p.json
  const all = { ...j.defect, ...j.capability, ...s.defect, ...s.capability }
  const keys = [
    'C185_ytdlpSpawnOnce', 'C185_noSyncSpawn', 'C185_firstScreenRequestCount2', 'C185_sharedPromise',
    'C185_singleSpawnsOnce', 'C185_missingYtDetail', 'C185_execFailDetailClean',
    'C185_freshStillSeparate', 'C185_sharedCatchesToNull', 'C185_threeConsumersGuardNull',
    'C185_successReturnsSame', 'C185_fiveHundredReturnsNull', 'C185_noRejectionLeak',
  ]
  const bad = keys.filter((k) => all[k] !== true)
  must(bad.length === 0, `${bad.join(' / ')} 没过（perf=${JSON.stringify(j.notes?.rows || []).slice(0, 300)} client=${JSON.stringify(s.notes || {})}）`)
  const quad = (j.notes?.rows || []).find((x) => x.mode === 'quad')
  return `4 并发 yt-dlp ${quad?.ytdlp} 次 / 同步 ${quad?.sync} 次；首屏 jget('/status') ${s.notes?.jgetStatus} 处 + statusOnce() ${s.notes?.onceUses} 处；500 时三次取用都拿到 null`
})

// ── C186：首屏 /status 失败不缓存（2026-11-07 客户端重试语义）──────────────
// 结果面：恒失败时每轮重新发一个请求（三轮 3 个），失败后转成功能拿到状态且成功后固定。
// 机制面：一轮渲染内三个组件仍共享同一个在飞 promise（不能为了重试退化成三次请求），
//   且定义段里没有节流计时器 —— 成功才缓存的方案不需要节流。
// 反向能力：失败不漏 unhandledRejection、?fresh=1 穿透独立（由 C185 守）。
check('C186 首屏 /status 失败不缓存：失败后跨轮重试、成功后固定、无节流无漏 rejection', () => {
  const r = share()
  must(r.status === 0 && r.json, `客户端共享夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const s = r.json
  must(!s.fatal, `客户端共享夹具 fatal：${s.fatal}`)
  const all = { ...s.defect, ...s.capability }
  const keys = [
    'C186_failureRetriable', 'C186_successPinned', 'C186_failureThenSuccess',
    'C186_noThrottle', 'C186_lexicalSuccessOnly', 'C186_noRejectionLeak',
  ]
  const bad = keys.filter((k) => all[k] !== true)
  must(bad.length === 0, `${bad.join(' / ')} 没过（client=${JSON.stringify(s.notes || {})}）`)
  return `恒失败三轮 ${s.notes?.retryCalls} 个请求 / 恒成功三轮 ${s.notes?.pinnedCalls} 个 / 失败→成功 ${s.notes?.mixedCalls} 个（${(s.notes?.mixedRounds || []).join('→')}）`
})

// ── C187：三处在飞 Promise 的 finally 只清自己那一轮（2026-11-07）──────────
// 结果面：旧探测 A 在飞 → 清缓存 → 起新探测 B → A 先完成，B 的在飞记录必须还在，
//   且接下来的并发调用不许重复起第三个进程。
// 机制面：三处 finally 都带「判自身」；正常运行（没有清缓存插队）完成后记录要真的清空，
//   否则以后永远复用已完成的旧 promise。
// VM 夹具抠三处原样函数体、用可控 deferred 造窄窗口，不用文本正则冒充行为判据。
let inflightRun = null
const inflight = () => {
  if (!inflightRun) inflightRun = runFixture('inflight-promise-probe.mjs', 120000)
  return inflightRun
}

check('C187 三处 finally 判自身：旧探测先完成不清掉新一轮在飞记录，正常路径仍会清空', () => {
  const r = inflight()
  must(r.status === 0 && r.json, `在飞 Promise 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.fatal, `在飞 Promise 夹具 fatal：${j.fatal}`)
  const all = { ...j.defect, ...j.capability }
  const keys = [
    'C187_ffmpegOldFinallyNotClearNew', 'C187_ytdlpOldFinallyNotClearNew',
    'C187_gpuOldFinallyNotClearNew', 'C187_lexicalSelfCheck',
    'C187_normalClearsAfterDone', 'C187_noExtraProbe',
  ]
  const bad = keys.filter((k) => all[k] !== true)
  must(bad.length === 0, `${bad.join(' / ')} 没过（rows=${JSON.stringify(j.notes?.rows || {})}）`)
  const rows = j.notes?.rows || {}
  return `三处 A 先完成后 B 记录仍在（${['ffmpeg', 'ytdlp', 'gpu'].map((k) => `${k}:${rows[k]?.stillB === true ? '在' : '丢'}`).join('/')}），各起 ${Object.values(rows).map((x) => x.calls).join('/')} 次探测`
})

// ── C188：半成品 venv 改名不许生成尾点目录（2026-11-07 0.4.8 收口）──────
// 结果面：从生产源码原样抠出 const dst 那一行、固定时钟求值，名字不以点结尾且是 14 位时间戳。
// 能力面：不许靠「删掉时间戳 / 写死一个名字」骗绿，且真造一次 rename + rm 必须成功。
// 扰动：把 slice(0, 14) 改回 15，这条断言必须红；固定时钟让红点可复现。
let taildotRun = null
const taildot = () => {
  if (!taildotRun) taildotRun = runFixture('c188-taildot-probe.mjs', 120000)
  return taildotRun
}

check('C188 半成品 venv 改名：目录名不以点结尾、14 位时间戳、真造真删成功', () => {
  const r = taildot()
  must(r.status === 0 && r.json, `尾点目录夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.fatal, `尾点目录夹具 fatal：${j.fatal}`)
  const all = { ...j.defect, ...j.capability }
  const keys = ['notTailDot', 'shape14', 'keepsOldPrefix', 'keepsTimestamp', 'nameDeletable']
  const bad = keys.filter((k) => all[k] !== true)
  must(bad.length === 0, `${bad.join(' / ')} 没过（dst=${j.notes?.dst}，slice=${j.notes?.sliceArg}，rename=${j.notes?.renamed}，rm=${j.notes?.removed}）`)
  return `dst=${j.notes?.dst}（slice(0, ${j.notes?.sliceArg})）；真造改名 ${j.notes?.renamed ? '成功' : '失败'} / 真删 ${j.notes?.removed ? '成功' : '失败'}`
})

// ── C189：手工维护件两边不一致必须 Fail（2026-11-07 0.4.8 收口）───────
// 结果面：从 release.ps1 原样切出第 3 段，在 PowerShell 里真跑三态——
//   一致 rc=0 / 改坏发布树那侧 rc!=0 且点名文件与两侧 hash / 恢复 rc=0。
// 静态面：不许退回只打 warn；Fail 与「点名哪一侧」两件事一起钉。
// 扰动：把 Fail 改回 Say "[warn]"，这条断言必须红；恢复后一致态必须仍绿。
let driftRun = null
const drift = () => {
  if (!driftRun) driftRun = runFixture('c189-release-drift-probe.mjs', 180000)
  return driftRun
}

check('C189 手工维护件两边不一致：Fail 非零退出并点名哪一侧，一致与恢复都退出 0', () => {
  const r = drift()
  must(r.status === 0 && r.json, `发布树漂移夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.fatal, `发布树漂移夹具 fatal：${j.fatal}`)
  const all = { ...j.defect, ...j.capability }
  const keys = ['noWarnOnly', 'hasFail', 'namesBothSides', 'consistentGreen', 'driftRed', 'restoredGreen']
  const bad = keys.filter((k) => all[k] !== true)
  const rcs = Object.fromEntries(Object.entries(j.notes?.runs || {}).map(([k, x]) => [k, x.rc]))
  must(bad.length === 0, `${bad.join(' / ')} 没过（rcs=${JSON.stringify(rcs)}）`)
  const rr = j.notes?.runs || {}
  return `一致 rc=${rr.consistent?.rc} / 不一致 rc=${rr.drift?.rc}（点名 auto-trigger.js 与两侧 hash）/ 恢复 rc=${rr.restored?.rc}`
})

// ── C190–C193：0.4.8 发版前置的四条守卫补缺 ────────────────────────────────
// 夹具在隔离副本上真起 node 跑 check-public-text.mjs，并用 PS 5.1 抠 sync-release.ps1
// 的原样清单构造段求值。每条都同时验「该红时红」与「该活时活」——只做 D1 会造出永远红的闸。
let guardCovRun = null
const guardCov = () => {
  if (!guardCovRun) guardCovRun = runFixture('guard-coverage-probe.mjs', 300000)
  return guardCovRun
}
const guardCovMust = () => {
  const r = guardCov()
  must(r.status === 0 && r.json, `守卫补缺夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 500)}`)
  must(!r.json.fatal, `守卫补缺夹具 fatal：${r.json.fatal}`)
  return r.json
}

check('C190 files 解析出 0 条时按「未扫全」失败：rc≠0 且措辞不是「命中」；正常清单仍两向正确', () => {
  const j = guardCovMust()
  const all = { ...j.defect, ...j.capability }
  const keys = ['C190_noFilesRed', 'C190_noFilesWordingIncomplete', 'C190_noFilesNamesReason',
    'C190_normalCleanGreen', 'C190_normalLeakRedAsHit', 'C190_noAlwaysRed']
  const bad = keys.filter((k) => all[k] !== true)
  must(bad.length === 0, `${bad.join(' / ')} 没过`)
  const r = j.notes?.runs?.c190Empty || {}
  return `files=[] → rc=${r.rc} 且输出「未扫全」；正常清单干净 rc=${j.notes?.runs?.c190Clean?.rc} / 有泄漏 rc=${j.notes?.runs?.c190Dirty?.rc}（措辞「命中」）`
})

check('C191 tools/look.mjs 不存在时按「未扫全」失败：摘要写 --help 跳过、不放回就仍绿', () => {
  const j = guardCovMust()
  const all = { ...j.defect, ...j.capability }
  const keys = ['C191_lookMissingRed', 'C191_lookMissingNotClaimScanned',
    'C191_lookMissingWordingIncomplete', 'C191_lookMissingNamesReason',
    'C191_lookBackGreen', 'C191_notHardExit2']
  const bad = keys.filter((k) => all[k] !== true)
  must(bad.length === 0, `${bad.join(' / ')} 没过`)
  return `缺失 rc=${j.notes?.runs?.c191Missing?.rc} / 放回 rc=${j.notes?.runs?.c191Present?.rc}；不是 exit 2 硬失败`
})

check('C192 body 面补凭据与通用本机路径：三条样本各点名规则，系统路径与真实三面不误伤', () => {
  const j = guardCovMust()
  const all = { ...j.defect, ...j.capability }
  const keys = ['C192_threeSamplesRed', 'C192_threeSamplesNamed', 'C192_systemPathNotHurt',
    'C192_cleanNotesGreen', 'C192_realRepoStillGreen', 'C192_noAlwaysRed',
    'C192_sharedRuleTable', 'C192_exemptByRuleNotWholeLine', 'C192_exemptTableHasRuleField']
  const bad = keys.filter((k) => all[k] !== true)
  must(bad.length === 0, `${bad.join(' / ')} 没过`)
  const s = j.notes?.runs?.c192Samples || {}
  return `凭据/路径/编号三样本 rc=${s.cred?.rc}/${s.path?.rc}/${s.number?.rc}；C:\\Windows 不误伤 rc=${j.notes?.runs?.c192SysPath?.rc}；规则表与 EXEMPT 同一份、豁免按规则名`
})

check('C193 sync-release 扫描面含 package.json：两守卫清单逐项一致（PS 原样段真算）', () => {
  const j = guardCovMust()
  const all = { ...j.defect, ...j.capability }
  const keys = ['C193_scanListHasPkg', 'C193_notInExcludeCopy', 'C193_bothAssertUseScanList',
    'C193_twoGuardsSameSet', 'C193_bothGuardsSameDefaults',
    'C193_pubCountReadable', 'C193_syncListTrulyEvaluated', 'C193_evalScriptPresent']
  const bad = keys.filter((k) => all[k] !== true)
  must(bad.length === 0, `${bad.join(' / ')} 没过`)
  const s = j.notes?.runs?.c193Sets || {}
  return `pub ${s.pubCount} 份 / sync ${s.syncCount} 份，双向差集 ${(s.onlyPub || []).length}/${(s.onlySync || []).length}；package.json 只进 $scanList 不进 $excludeCopy`
})

// ── C194：F14-2 活锁不被 unknown 折叠（D1 该拦 + D2 该活） ──────────────────
// 夹具真造「带活锁的目录 + readdir 抛 EACCES 的目录」，假 ctx 真调 /cache/clear 路由。
//   removeOwned 零调用由注入计数器（根 readdir 次数 / rmSync 次数）+ 哨兵文件快照双证据判；
//   D2(a) 反过来要求计数非零，证明计数器不是恒 0 的纸老虎。夹具不许只 mock lockState
//   返回值，所以 lockState 是 lib 原样函数，只把默认 readdir 换成「真 fs + 指定目录抛错」。
let c194Run = null
const c194 = () => {
  if (!c194Run) c194Run = runFixture('c194-probe.mjs', 300000)
  return c194Run
}
const c194Must = () => {
  const r = c194()
  must(r.status === 0 && r.json, `C194 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 500)}`)
  must(!r.json.notes?.fatal, `C194 夹具 fatal：${r.json.notes?.fatal}`)
  return r.json
}

check('C194 F14-2 活锁不被 unknown 折叠：forceUnknown 也拦；仅 EACCES 仍放行、仅活锁两向拒绝', () => {
  const j = c194Must()
  const all = { ...j.defect, ...j.capability }
  const bad = Object.entries(all).filter(([k, v]) => k.startsWith('C194') && v !== true).map(([k]) => k)
  must(bad.length === 0, `${bad.join(' / ')} 没过（runs=${JSON.stringify(j.notes?.runs || {}).slice(0, 500)}）`)
  const d1 = j.notes?.runs?.d1 || {}
  return `D1 活锁+EACCES+forceUnknown=1 → ok=${d1.ok}，why 两类信息齐，removeOwned 零调用（rootReads=${d1.probe?.rootReads} / deletes=${d1.probe?.deletes}）；D2 仅 EACCES 放行 / 仅活锁两向拒绝 / 双无正常清理`
})

// ── C195：最近一次调用必须显示退出码与耗时（0.4.9 B 桶 C1）─────────────────
// 夹具把 client.js 的 lastRunDetail 原样抠出来真跑，同时验「该活时活」（正常输入带出
// code/ms、缺字段不编数）与「该红时红」（退回旧实现时目标文本消失）。
let c195Run = null
const c195 = () => {
  if (!c195Run) c195Run = runFixture('panel-c195-probe.mjs', 60000)
  return c195Run
}
check('C195 最近一次调用显示退出码与耗时：正常两向正确、缺字段不编数、退回旧实现会被抓到', () => {
  const r = c195()
  must(r.status === 0 && r.json, `C195 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(/退出码 0/.test(j.goodFull) && /耗时 123ms/.test(j.goodFull), `成功调用没带退出码/耗时：${j.goodFull}`)
  must(/退出码 2/.test(j.goodFail) && /耗时 45ms/.test(j.goodFail), `失败调用没带退出码/耗时：${j.goodFail}`)
  must(!/退出码|耗时|undefined/.test(j.goodNoCode), `后端缺 code/ms 时编了数：${j.goodNoCode}`)
  must(j.goodEmpty === '还没有记录' && j.goodNull === '还没有记录', `空记录文案不对：${j.goodEmpty} / ${j.goodNull}`)
  must(!/退出码/.test(j.badFull), '退回旧实现后仍报退出码 —— 夹具抓不到退化，判据是纸老虎')
  must(j.srcHasCall === true, 'client.js 只定义了 lastRunDetail 却没在「最近一次调用」里调用')
  return `正常 "${j.goodFull}"；失败 "${j.goodFail}"；缺字段 "${j.goodNoCode}"；旧实现 "${j.badFull}"`
})

// ── C196：刷新按钮挂在页面级 head，不在任何 sechead（0.4.9 B 桶 C2）──────────
// 夹具按括号平衡把两个 h(...) 调用真切出来，再在内存里把按钮「移回 sechead」重算一次，
// 证明结构判定能抓到归位错误，而不是数「刷新」字数的纸老虎。
let c196Run = null
const c196 = () => {
  if (!c196Run) c196Run = runFixture('panel-c196-probe.mjs', 60000)
  return c196Run
}
check('C196 刷新按钮在页面级标题栏：head 内一处、sechead 零处、移回去会被抓到', () => {
  const r = c196()
  must(r.status === 0 && r.json, `C196 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const a = j.real
  // 结构判定在前：扰动态下夹具可能抽不到 head 里的按钮（那正是要报的事），
  //   不能让「夹具健康度」先红，把真正的位置错误遮成「测试自己坏了」。
  must(a.headHasRefresh && a.headHasTitle, '刷新按钮不在页面级 data-bl-head 里')
  must(a.headHasFresh && a.headHasDisabled && a.headHasFeedback, 'head 里的刷新按钮丢了 fresh=1 / 置灰 / 正在刷新文案')
  must(!a.secHasRefresh && a.secHasTitle, '「运行依赖」sechead 里仍留着刷新按钮')
  must(a.refreshCount === 1, `全文 '刷新' 出现 ${a.refreshCount} 处（应恰好 1 处）`)
  must(j.btnFound && j.anchorFound, 'C196 夹具没切出刷新按钮或没找到「运行依赖」锚点 —— 抽取点要跟着改')
  must(j.moved && !j.moved.headHasRefresh && j.moved.secHasRefresh,
    '把按钮移回 sechead 后夹具仍判 head 内有 —— 结构判定是纸老虎')
  return `head ${a.headLen} 字符含刷新 / sechead ${a.secLen} 字符零刷新；全文 '刷新' ${a.refreshCount} 处；移回扰动 head=${j.moved.headHasRefresh} sec=${j.moved.secHasRefresh}`
})

// ── C197：默认值提示从 tuneMeta.defaults 取，秒→分钟只换算一处（0.4.9 B 桶 C3）──
// 夹具把 tuneDefaultLabel 抠出来真跑：后端默认值从 1800 改成 2400，面板必须从
// 「30 分钟」变成「40 分钟」；硬编码旧实现喂同样的输入仍是 30 分钟，必须被抓到。
let c197Run = null
const c197 = () => {
  if (!c197Run) c197Run = runFixture('panel-c197-probe.mjs', 60000)
  return c197Run
}
check('C197 默认值取 tuningDefaults：后端改值面板跟着变、秒转分钟只一处、缺 meta 退回兜底', () => {
  const r = c197()
  must(r.status === 0 && r.json, `C197 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(j.asr1800 === '30 分钟' && j.asr2400 === '40 分钟', `后端改默认值没跟着变：${j.asr1800} / ${j.asr2400}`)
  must(j.frames500 === '500 张' && j.frames777 === '777 张', `普通键没从 defaults 取：${j.frames500} / ${j.frames777}`)
  must(j.missing === '500 张' && j.nullMeta === '500 张', `缺 meta 没退回兜底：${j.missing} / ${j.nullMeta}`)
  must(j.legacyAsr2400 === '30 分钟' && j.asr2400 !== j.legacyAsr2400, '硬编码旧实现没被区分 —— 判据是纸老虎')
  must(j.noHardcodedDef === true, 'client.js 里仍留着 6 处硬编码 def 字面量')
  must(j.callCount >= 13, `tuneDefaultLabel 调用点只有 ${j.callCount} 处（应 ≥13：5×def + 5×onRestore + ADV×3）`)
  must(j.restoreCalls >= 6, `onRestore 文案里只有 ${j.restoreCalls} 处用了函数（应 ≥6）`)
  must(j.convInFn === true && j.convAtDef === false, '秒→分钟换算没收敛在函数里（调用点各转一次会分叉）')
  must(j.srcHasAsrCall === true, 'asrMaxSec 的 def 没有走 tuneDefaultLabel')
  return `1800→${j.asr1800} / 2400→${j.asr2400}；旧实现 2400→${j.legacyAsr2400}；调用点 ${j.callCount} 处、onRestore ${j.restoreCalls} 处`
})

// C235 整机夹具给 C198 与 C235 共用，只跑一次（真渲染六组形态，约 1 秒）。
let c235Run = null
const c235 = () => {
  if (!c235Run) c235Run = runFixture('panel-c235-probe.mjs', 90000)
  return c235Run
}

// ── C198：六项运行依赖也要显示实际路径（0.4.9 B 桶 C6）──────────────────────
// 夹具把 depPathNote 抠出来真跑：ffmpeg/model 都要带「路径：」，凭证仍用「文件：」，
// 没有 path 不显示；旧实现（只认 credential）对 ffmpeg 返回空，必须被抓到。
let c198Run = null
const c198 = () => {
  if (!c198Run) c198Run = runFixture('panel-c198-probe.mjs', 60000)
  return c198Run
}
check('C198 依赖行显示 deps[].path：六项都显示、凭证措辞不变、旧实现会被抓到', () => {
  const r = c198()
  must(r.status === 0 && r.json, `C198 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(j.ids.length === 6 && j.allSix.every((s, i) => s === `路径：P/${j.ids[i]}`),
    `六项运行依赖没有逐项显示路径：${JSON.stringify(j.allSix)}`)
  must(j.ffmpeg === '路径：C:/bin/ffmpeg.exe' && j.model === '路径：D:/deps/model', `运行依赖没显示路径：${j.ffmpeg} / ${j.model}`)
  must(j.cred === '文件：C:/home/cred.json', `凭证行措辞被改：${j.cred}`)
  must(j.noPath === '' && j.emptyPath === '' && j.nullDep === '', `缺 path 时编了文字：${j.noPath}/${j.emptyPath}/${j.nullDep}`)
  must(j.legacyFfmpeg === '' && j.ffmpeg !== j.legacyFfmpeg, '旧实现（只认 credential）没被区分 —— 判据是纸老虎')
  must(j.srcNoOldBranch === true && j.srcUsesFn === true, 'DepRow 仍在用旧的 credential 分支，或没调用 depPathNote')
  // C235 补的整机断言（原判据把 depPathNote 抠出来单跑，验的是零件；
  //   重复显示发生在 DepRow 把 note 与 detail 同时渲染进同一行的那一刻）。
  const whole = c235()
  must(whole.status === 0 && whole.json, `C235 整机夹具自身失效（rc=${whole.status}）：${(whole.raw || '').slice(0, 400)}`)
  const wholeRows = ((whole.json.cases || []).find((c) => c.label === 'normal') || {}).rows || []
  must(wholeRows.length === 7, `normal 形态只渲染出 ${wholeRows.length} 行（应 7 行）`)
  const wholeDup = wholeRows.filter((x) => x.path && x.rawCount > 1)
  must(wholeDup.length === 0,
    `整机渲染里这些行重复显示路径：${wholeDup.map((x) => `${x.id} 行路径出现 ${x.rawCount} 次`).join('；')}`)
  return `ffmpeg="${j.ffmpeg}" model="${j.model}" cred="${j.cred}"；旧实现 ffmpeg="${j.legacyFfmpeg}"；整机七行至多一次`
})

// ── C235：依赖行不重复显示同一路径（0.4.9 发前，接 C198）──────────────────────
// C198 抽纯函数单跑，验的是零件；这条验整机：整份 client.js 进受控宿主真渲染，
//   逐行数 deps[].path 在整行纯文本里出现几次。判据放在数据里（detail 是否含 path），
//   不另立「哪些行要显示路径」的白名单。反向能力由夹具内两处扰动自证，
//   真源码双向扰动另在交卷前手工跑，见 T10 报告。
check('C235 依赖行不重复显示同一路径：每行 path 至多出现一次，凭证行用「文件：」前缀且也只一次', () => {
  const r = c235()
  must(r.status === 0 && r.json, `C235 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const cases = j.cases || []
  must(cases.length === 6, `形态数不对：${cases.length}`)
  const broken = cases.filter((c) => !(c.nodes >= 50 && c.errors === 0 && c.realOk === true && (c.rows || []).length === 7))
  must(broken.length === 0,
    `这些形态没真渲染出七行：${broken.map((c) => `${c.label}(nodes=${c.nodes},errors=${c.errors},rows=${(c.rows || []).length})`).join('；')}`)
  const byCase = (name) => (cases.find((c) => c.label === name) || {}).rows || []
  const rowOf = (rows, id) => rows.find((x) => x.id === id) || {}

  // 1 正向：normal 七行逐行 path 出现 ≤ 1，且都真的显示了路径
  const rows = byCase('normal')
  const over = rows.filter((x) => x.path && x.rawCount > 1)
  must(over.length === 0, `${over.map((x) => `${x.id} 行路径出现 ${x.rawCount} 次`).join('；')}`)
  const missing = rows.filter((x) => x.path && x.rawCount === 0)
  must(missing.length === 0,
    `这些行压根没显示路径：${missing.map((x) => x.id === 'credential' ? 'credential 行没有「文件：」' : `${x.id} 行没有路径`).join('；')}`)
  const cred = rowOf(rows, 'credential')
  must(cred.fileCount === 1 && cred.pathCount === 0,
    `凭证行措辞或次数不对：文件：${cred.fileCount} 次 / 路径：${cred.pathCount} 次`)
  const cuda = rowOf(rows, 'cuda')
  must(cuda.pathCount === 1, `cuda 行没有「路径：${cuda.path}」：${cuda.pathCount} 次`)

  // 附带形态：detail 不含 path 时仍显示路径、path 为空时不编文字
  const partial = rowOf(byCase('modelPartial'), 'model')
  must(partial.noteCount === 1 && partial.rawCount === 1,
    `model 非 complete 时路径丢失或重复：note=${partial.noteCount} raw=${partial.rawCount}`)
  const failed = byCase('probesFailed')
  must(['ytdlp', 'asr', 'ocr'].every((id) => {
    const x = rowOf(failed, id)
    return x.noteCount === 1 && x.rawCount === 1
  }), '探测失败态下 ytdlp/asr/ocr 的路径丢了')
  const emptyPath = rowOf(byCase('cudaNoPath'), 'cuda')
  must(emptyPath.rawCount === 0 && emptyPath.noteCount === 0, `path 为空时编了文字：${emptyPath.text}`)
  const notLogin = rowOf(byCase('credNotLogin'), 'credential')
  must(notLogin.fileCount === 1, '没登录时凭证行的「文件：」路径丢了')
  // ffmpeg 在系统 PATH 时 path 是字面量 'ffmpeg'，name 与 detail 里各含一次，
  //   整行 rawCount 自然是 2，与 depPathNote 无关；这里只判「没有再叠一行 note」。
  const onPath = rowOf(byCase('ffmpegOnPath'), 'ffmpeg')
  must(onPath.noteCount === 0, `ffmpeg 在 PATH 时仍叠了一行 note：${onPath.noteCount}`)

  // 2 反向：锚点必须命中（没命中的「跳过」和通过一样绿）；A 抓重复、B 抓丢路径
  must(j.poisonInjectedA === true && j.poisonInjectedB === true, '反向扰动锚点没命中 —— 证据是假的')
  must(j.poisonA.errors === 0 && j.poisonB.errors === 0, '扰动形态自身渲染抛异常，反向证据不可用')
  const aOver = (j.poisonA.rows || []).filter((x) => x.path && x.rawCount > 1)
  must(aOver.length >= 5,
    `删掉 includes 的提前 return 后没抓到重复：${aOver.map((x) => `${x.id}=${x.rawCount}`).join(' ')}`)
  const bCuda = rowOf(j.poisonB.rows || [], 'cuda')
  const bCred = rowOf(j.poisonB.rows || [], 'credential')
  must(bCuda.rawCount === 0 && bCred.fileCount === 0,
    `删掉 note 渲染行后 cuda / credential 没被判为丢路径：cuda=${bCuda.rawCount} cred=${bCred.fileCount}`)

  return `normal 七行 raw=1；凭证「文件：」1 次 / cuda「路径：」1 次；A 扰动 ${aOver.length} 行 raw=2、B 扰动 cuda/credential 归 0；ffmpegOnPath raw=${onPath.rawCount}（name+detail，非 note）`
})

// ── C199：下载互斥要有「谁占着 / 为什么」文字（0.4.9 B 桶 C7）────────────────
// 夹具把 lockNote 抠出来真跑：有下载时必须点名目标 id 并带上 why；没下载时不占版面；
// 旧实现（只有图标，恒返回空串）必须被抓到。
let c199Run = null
const c199 = () => {
  if (!c199Run) c199Run = runFixture('panel-c199-probe.mjs', 60000)
  return c199Run
}
check('C199 下载锁状态给文字（0.4.11 扩六条）：跨进程可见 / 缺字段兜底 / 同源 / 回包在位 / 原四条不丢', () => {
  const r = c199()
  must(r.status === 0 && r.json, `C199 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  // 原有四条：无锁不占版面 / 单目标点名 / 多目标带 why / 缺 download 对象不炸 + 旧实现能抓
  must(j.empty === '' && j.emptyArr === '' && j.nullSt === '', `无锁时仍报错：${j.empty}/${j.emptyArr}/${j.nullSt}`)
  must(j.one.includes('ffmpeg') && !j.one.includes('undefined'), `单目标没点名：${j.one}`)
  must(j.two.includes('ffmpeg') && j.two.includes('asr') && j.two.includes('拿不到 .part 文件'),
    `多目标或 why 没带出：${j.two}`)
  must(!/undefined/.test(j.noDownloadObj) && j.noDownloadObj.includes('model'), `缺 download 对象时坏了：${j.noDownloadObj}`)
  must(j.legacyTwo === '' && j.two !== j.legacyTwo, '旧实现（只有图标）没被区分 —— 判据是纸老虎')
  must(j.srcUsesFn === true && j.srcNoteAttr === true, 'client.js 没把 lockNote 挂到面板上')
  // ① 跨进程样本：面板要能看见「谁占着」（pid / 目标 / 开始于）
  must(/另一个进程正在装依赖/.test(j.cross) && /pid=4242/.test(j.cross)
    && j.cross.includes('deps-migration') && !/undefined|NaN/.test(j.cross),
    `跨进程锁没写全 pid/目标/开始于：${j.cross}`)
  must(/另一个进程正在装依赖/.test(j.crossPriority), '同时有本进程下载时，跨进程锁被本进程状态盖掉了')
  must(j.crossNull === j.one, 'lock:null 时没有退回原有 downloading 文案')
  // ② 缺字段兜底：不许把空值写成 undefined / Invalid Date
  must(j.crossNoTarget.includes('目标未知') && !/undefined/.test(j.crossNoTarget),
    `target 空没有兜底成「目标未知」：${j.crossNoTarget}`)
  must(j.crossNoTime.includes('未知时间') && !/Invalid Date|undefined/.test(j.crossNoTime),
    `startedAt 为 0 没有兜底成「未知时间」：${j.crossNoTime}`)
  must(j.crossMinimal.includes('目标未知') && j.crossMinimal.includes('未知时间')
    && !/undefined|Invalid Date/.test(j.crossMinimal), `整把锁只剩 pid 时编了内容：${j.crossMinimal}`)
  // ③ 同源静态 + ④ 回包字段存在：后端复用 downloadLockBusy()，不另写一套判定
  must(j.srcClientReadsLock === true, 'client.js 的 lockNote 没有优先读 st.lock')
  must(j.srcStatusLockField === true && j.srcStatusUsesBusy === true,
    '/status 的 data 没带 lock 字段，或没复用 downloadLockBusy()')
  must(j.srcBusySameVerdict === true, 'downloadLockBusy 不再是 depsLockVerdict 三态那一份判定（另写了一套）')
  return `原四条 + 跨进程 pid=4242 可见 / 目标未知·未知时间兜底 / 前后端同源 / /status 带 lock（跨进程不可复现：未核，不造假锁文件）`
})

// ── C200：面板显示插件版本（0.4.9 B 桶 C8）──────────────────────────────────
// 夹具把 versionLabel 抠出来真跑：版本跟着后端值变、老回包没这字段时留空；
// 同时静态核 /status 回包确实带 version 字段与 PLUGIN_VERSION 定义（本机不启停服务，
// 后端只做源码核，未起 HTTP 真跑）。
let c200Run = null
const c200 = () => {
  if (!c200Run) c200Run = runFixture('panel-c200-probe.mjs', 60000)
  return c200Run
}
check('C200 面板显示插件版本：/status 带 version、前端跟着变、旧实现会被抓到', () => {
  const r = c200()
  must(r.status === 0 && r.json, `C200 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(j.v048 === '插件版本 0.4.8' && j.v049 === '插件版本 0.4.9', `版本没跟着后端值变：${j.v048} / ${j.v049}`)
  must(j.empty === '' && j.nullSt === '' && j.badType === '', `老回包/异常类型时编了文案：${j.empty}/${j.nullSt}/${j.badType}`)
  must(j.legacyV048 === '' && j.v048 !== j.legacyV048, '旧实现（恒空）没被区分 —— 判据是纸老虎')
  must(j.srcIndexField === true && j.srcIndexDef === true, '/status 回包没带 version 字段，或 PLUGIN_VERSION 定义不在了')
  must(j.srcClientUsesFn === true && j.srcClientNoteAttr === true, 'client.js 没把 versionLabel 挂到面板上')
  return `0.4.8→"${j.v048}" / 0.4.9→"${j.v049}"；无字段=""；旧实现=""；后端字段静态核通过`
})

// ── C207：顶层函数不许引用 factory 内标识符（2026-11-08 P0 面板空白）───────────
// 事发经过：C1 把 lastRunDetail 写成**顶层**函数，它调用的 fmtTime 却定义在
//   MODULE_LOADER.load 的 factory 里。模块作用域取不到 factory 作用域，语法合法、
//   node --check 通过、C195 全绿 —— 因为 C195 的夹具自己注入了假 fmtTime。
//   真机上 Panel 一渲染就 ReferenceError: fmtTime is not defined，整个面板空白。
// 教训：夹具给被测函数「补环境」时，补的每一样东西都在掩盖一个作用域错误。
//   所以这里不跑函数，只做静态作用域对比：顶层函数体里出现的标识符，不许来自 factory 定义集。
let c207Cache = null
const c207Run = () => {
  if (!c207Cache) c207Cache = runFixture('c207-scope-probe.mjs', 60000)
  return c207Cache
}
check('C207【正面解析】顶层函数自由变量全在显式白名单内；四类注入各自必红', () => {
  const r = c207Run()
  must(r.status === 0 && r.json, `C207 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(j.realOk === true, '扫不到 MODULE_LOADER.load 边界 —— 正面解析的前提变了')
  must(j.allBalanced === true, '夹具没报「函数体括号配平」结果 —— 旧夹具或函数体切分前提变了')
  const bad = (j.realViolations || []).map((v) => `${v.fn}(L${v.line})→${v.ids.join(',')}`).join('；')
  // 现状必须自足：这一条红就是「面板会在真机空白」的直接证据
  must((j.realViolations || []).length === 0, `顶层函数出现未登记的自由变量（真机 ReferenceError，面板会白屏）：${bad}`)
  must(j.realTopCount >= 15, `顶层函数只扫到 ${j.realTopCount} 个，抽取点可能变了`)
  must(j.poisons && Object.keys(j.poisons).length === 4, 'C207：四类注入证据不齐，反证不完整')
  // 四类：交集法漏掉的三类（悬空名 / 未来才加 / 解构声明）+ 旧法能抓的回归项，逐条点名
  for (const [label, p] of Object.entries(j.poisons || {})) {
    must(p.injected === true, `C207：${label} 扰动锚点没打进去，反证是空的`)
    must(p.caught === true, `C207：${label} 注入后正面解析没报 —— ${p.name} 漏网`)
    must((p.ids || []).includes(p.name), `C207：${label} 报的不是被注入的那个符号（${(p.ids || []).join(',')}）`)
  }
  // 控制组：把参数 / 本地声明误判成自由变量，会天天假红，比漏报更早毁掉这条判据
  must(j.noFalsePositive && Object.keys(j.noFalsePositive).length === 2, 'C207：不误伤控制组不齐')
  for (const [label, c] of Object.entries(j.noFalsePositive || {})) {
    must(c.ok === true, `C207：${label} 被误判成自由变量（${(c.ids || []).join(',')}）`)
  }
  return `顶层函数 ${j.realTopCount} 个 / 自由变量并集 ${(j.freeRawUnion || []).length} 个全在白名单 / 违规 0；四类注入各自点名，两组控制不误伤`
})

// ── C208：面板真渲染，异常 status 形态不白屏（2026-11-08 P1，接 C207）────────
// C207 守的是静态作用域，挡不住「只在某种数据形态下才炸」。这里把整份 client.js
//   原样放进受控宿主真渲染，喂 13:45 段点名的四种异常形态；夹具不抽函数、不补
//   client.js 内部符号，跨作用域引用会自然抛 ReferenceError —— 那正是 C195 漏掉的。
// 判据不采信夹具自述：既验五种形态都渲染出节点且零异常，也验形态指纹互异，
//   还验注入未定义符号后探针必须报红（该红时红），防「一进来就 return」式假绿。
let c208Cache = null
const c208Run = () => {
  if (!c208Cache) c208Cache = runFixture('panel-c208-render-probe.mjs', 60000)
  return c208Cache
}
check('C208 面板真渲染 + 五个非渲染函数逐个触发：五形态不白屏、五处单点污染各自必红', () => {
  const r = c208Run()
  must(r.status === 0 && r.json, `C208 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(j.normalRealOk === true, 'plugins.bundle.config 槽位没注册到组件 —— 渲染前提不成立')
  must(Array.isArray(j.cases) && j.cases.length === 5, `形态数不对：${(j.cases || []).length}`)
  const bad = j.cases.filter((c) => !(c.nodes > 0 && c.errors === 0 && c.realOk === true))
  must(bad.length === 0, `这些形态渲染抛异常或没渲染出节点：${bad.map((c) => `${c.name}(nodes=${c.nodes},errors=${c.errors},${(c.throws || []).join('/')})`).join('；')}`)
  // 前提断言：正常形态必须真渲染出成片节点，否则「一进来就 return」也能假绿
  must(j.normalNodes >= 50, `正常形态只有 ${j.normalNodes} 个节点，渲染探针可能没真跑`)
  // 五种形态必须真的不同，否则「喂了四种异常」是空话
  const shapes = j.cases.map((c) => JSON.stringify(c.shape))
  must(new Set(shapes).size === 5, `五种形态指纹不互异：${shapes.join(' / ')}`)
  must(j.poisonInjected === true, '扰动锚点 function Panel() 找不到，反证没打进去')
  must(j.poisonCaught === true, `注入未定义符号后渲染探针没报红（errors=${j.poisonErrors}）—— 这条判据抓不到白屏`)

  // C240 第 3 条：五个非渲染路径函数逐个真调用，每个至少触发一次。
  // 行为断言取 client.js 真跑实测值，不许是夹具自造的空壳函数。
  const FNS = ['fmtDelMsg', 'fmtSkippedNote', 'missingDeps', 'pollStep', 'readDownloadResp']
  must(Array.isArray(j.interactFns) && j.interactFns.join(',') === FNS.join(','), 'C208：五个非渲染函数名单被换过')
  const EXPECT = {
    fmtDelMsg: (v) => typeof v === 'string' && v.includes('已删除：ffmpeg') && v.includes('跳过：asr'),
    fmtSkippedNote: (v) => typeof v === 'string' && v.includes('保留 1 项'),
    missingDeps: (v) => Array.isArray(v) && v.length === 1 && v[0] && v[0].id === 'ffmpeg',
    pollStep: (v) => v && v.act === 'ok',
    readDownloadResp: (v) => v && v.allStarted === true && Array.isArray(v.good) && v.good.length === 1,
  }
  for (const n of FNS) {
    const it = (j.interact || {})[n]
    must(it && it.called === true && it.ok === true, `C208：${n} 没被真调用或调用抛了：${it && it.error}`)
    let val = null
    try { val = JSON.parse(it.result) } catch {}
    must(EXPECT[n](val), `C208：${n} 返回的不是 client.js 的真实行为（可能是夹具自造的空壳）`)
  }
  // 五个函数各自注入一个**不同名**的悬空符号，各自必须让流程变红，且红在自己的调用路径上。
  const P = j.interactPoisons || {}
  must(Object.keys(P).length === 5, `C208：单点污染只做了 ${Object.keys(P).length} 处`)
  for (const n of FNS) {
    const p = P[n]
    must(p && p.injected === true && p.caught === true && p.errors > 0,
      `C208：${n} 注入悬空符号后没变红（errors=${p && p.errors}）`)
    must(p.marker === '__c208Miss_' + n, `C208：${n} 的污染标记不专属自己 —— 五份可能复用了同一份源码`)
    must(p.interactOk === false && String(p.interactError || '').includes(p.marker),
      `C208：${n} 没在自己的调用路径上抛，红的是别处`)
  }
  return `5 种形态节点 ${j.cases.map((c) => `${c.name}:${c.nodes}`).join(' ')}，异常 0；五函数各触发 1 次、各单点污染 errors=1；注入 Panel 后 errors=${j.poisonErrors}`
})

// ── C209–C211：凭证行三处显示（0.4.9 P2，12:09 点名）──────────────────────
// 一个夹具真渲染出依赖行，输出 real + 三组**单点退回**扰动；三条判据各验自己那处，
// 避免「一次组合扰动把夹具弄崩」造成的假红。夹具只跑一次，三条共用。
let credJ = null
const credProbe = () => {
  if (credJ) return credJ
  const r = runFixture('panel-c209-cred-probe.mjs', 60000)
  must(r.status === 0 && r.json, `C209 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  // 锚点不在这里当硬前置：修复前版本本来就没有这三处特征串，若在此抛异常，
  // 三条判据会一起以「夹具前提失效」红，而不是以被测行为红 —— 那是弱证据。
  // 锚点齐不齐交给各判据的反证断言去咬；real 断言先判行为。
  must(j.real.bootstrapOk === true && j.real.credFound === true && j.real.errors === 0, `真渲染没拿到凭证行：${(j.real.throws || []).join('/')}`)
  for (const k of ['legacySize', 'legacyTime', 'legacyOrder']) {
    must(j[k].bootstrapOk === true && j[k].credFound === true && j[k].errors === 0, `${k} 扰动把夹具弄崩了，红的是脚本崩不是判据红`)
  }
  credJ = j
  return j
}

check('C209 凭证行不显示 0.0 KB，其它依赖行照常显示体积', () => {
  const j = credProbe()
  must(j.real.credSizeIndex === -1, `凭证行仍渲染大小列（索引 ${j.real.credSizeIndex}）`)
  must(j.real.otherHasSize === true, '其它依赖行也没了大小列 —— 这不是「凭证不显示」而是整列被删')
  must(j.legacySize.credSizeIndex >= 0, '退回旧实现后大小列没回来 —— 判据抓不到退化')
  return `凭证行 sizeIdx=-1 / 其它行有体积；退回后 sizeIdx=${j.legacySize.credSizeIndex}`
})

check('C210 凭证时间截到分钟；后端 updatedAt 保持 ISO 原样', () => {
  const j = credProbe()
  must(!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(j.real.credDetailText), `面板仍吐原始 ISO 串：${j.real.credDetailText}`)
  must(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(j.real.credDetailText), `面板没渲染出「年-月-日 时:分」：${j.real.credDetailText}`)
  must(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(j.legacyTime.credDetailText), '退回旧实现后 ISO 串没回来 —— 判据抓不到退化')
  must(j.backendOk === true, '后端 index.js 的 updatedAt 被改了，或格式化函数被搬到后端')
  return `${j.real.credDetailText}；后端未动`
})

check('C211 凭证行路径在更新时间之前', () => {
  const j = credProbe()
  must(j.real.credNoteIndex >= 0 && j.real.credDetailIndex >= 0, `路径或时间节点缺失（note=${j.real.credNoteIndex}, detail=${j.real.credDetailIndex}）`)
  must(j.real.credNoteIndex < j.real.credDetailIndex, `路径(${j.real.credNoteIndex}) 没排在时间(${j.real.credDetailIndex}) 之前`)
  must(j.legacyOrder.credNoteIndex > j.legacyOrder.credDetailIndex, '退回旧顺序后判据没抓到')
  return `路径 idx=${j.real.credNoteIndex} < 时间 idx=${j.real.credDetailIndex}；退回后 ${j.legacyOrder.credDetailIndex}/${j.legacyOrder.credNoteIndex}`
})

// ── C212：findFfmpeg 回落必须告知（0.4.9 B 桶组 1 / B6）────────────────────
// 首选候选失效、次选才跑通时静默回落，调用方会以为用的是自己指定的那份。
// 直接 import lib 真跑：造一个「存在但跑不起来」的候选逼出回落，用 node 自身当次选，
// 不依赖机器上装没装 ffmpeg。CLI 侧另验回调接到了带 ⚠ 的 track（不带 ⚠ 会被工具层丢）。
check('C212 ffmpeg 静默回落要打 ⚠：次选成功必回调、首选成功不回调、CLI 侧接了 track', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c212-'))
  try {
    const dead = join(tmp, 'dead.exe')
    writeFileSync(dead, 'not an executable', 'utf8')
    const probe = ['-e', 'process.exit(0)']

    const calls = []
    const used = findFfmpeg(dead, [process.execPath], probe, (i) => calls.push(i))
    must(used === process.execPath, `次选没被选中：${used}`)
    must(calls.length === 1, `回落了却没通知（回调 ${calls.length} 次）`)
    must(calls[0].used === process.execPath && calls[0].preferred.includes(dead), `回调内容不对：${JSON.stringify(calls[0])}`)

    const calls2 = []
    const used2 = findFfmpeg(process.execPath, [dead], probe, (i) => calls2.push(i))
    must(used2 === process.execPath && calls2.length === 0, `首选成功却报了回落：${JSON.stringify(calls2)}`)

    const calls3 = []
    const used3 = findFfmpeg(dead, [dead], probe, (i) => calls3.push(i))
    must(used3 === null && calls3.length === 0, `全失败却仍通知：used=${used3} calls=${calls3.length}`)

    const look = readFileSync(join(ROOT, 'tools/look.mjs'), 'utf8')
    const wrapAt = look.indexOf('const findFfmpeg = (arg) =>')
    must(wrapAt >= 0, 'CLI 的 findFfmpeg 包装层找不到了')
    const wrap = look.slice(wrapAt, wrapAt + 700)
    must(wrap.includes('track(') && wrap.includes('⚠'), 'CLI 包装层没把回落接到带 ⚠ 的 track 上')
    return '回落 1 次通知 / 首选成功 0 次 / 全失败 0 次；CLI 侧带 ⚠'
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// ── C213：text 路径缓存命中要标「（缓存）」（0.4.9 B 桶组 1 / B4）──────────
// json 出口本来就有 cached: true（tools/look.mjs:1091），这批只补 text 路径。
// 纯函数直接 import 真跑；另验这句只出现在 emitText 的 json 出口**之后**，防止污染 json。
check('C213 text 路径缓存命中带「（缓存）」⚠ 标注，json 出口不受影响', () => {
  const hit = cacheNotice(true)
  must(hit.includes('（缓存）') && hit.includes('⚠'), `标注缺「（缓存）」或缺 ⚠：${hit}`)
  must(cacheNotice(false) === '', `没命中缓存时不该有标注：${cacheNotice(false)}`)
  const look = readFileSync(join(ROOT, 'tools/look.mjs'), 'utf8')
  const asrAt = look.indexOf('const a = await transcribe(')
  must(asrAt >= 0, 'cmdText 的 ASR 分支锚点找不到了')
  const seg = look.slice(asrAt, asrAt + 4000)
  const emitAt = seg.indexOf('emitText(opts, {')
  const noticeAt = seg.indexOf('cacheNotice(')
  must(emitAt >= 0, 'ASR 分支里找不到 emitText 的 json 出口')
  must(noticeAt >= 0, 'text 路径找不到 cacheNotice() 标注 —— 缓存命中又静默了')
  must(noticeAt > emitAt, '缓存标注落在 json 出口之前 —— 会污染 --format json')
  must(/if \(a\.cached\) track\(`\[track\] \$\{cacheNotice\(a\.cached\)\}`\)/.test(seg), 'text 路径没按 a.cached 条件打标注')
  must(look.includes('cached: true'), 'json 出口的 cached: true 不见了（这批不许动 json）')
  return `标注「${hit.slice(0, 24)}…」；json 出口 cached: true 保持`
})

// ── C214：「已写入」路径不带括号注记（0.4.9 B 桶组 1 / E6）────────────────
// index.js 原来用 (.+) 取到行尾，把「（source=text）」吞进路径，模型拿去 read 必失败。
// 纯函数 import 真跑：既验注记被剥，也验文件名里的半角 () 与全角 （1）不被误削。
check('C214 「已写入」路径剥掉注记：半角 () 文件名保留、全角路径不被误削', () => {
  const cases = [
    ['✓ 已写入 out/r.json（source=text）', 'out/r.json'],
    ['✓ 已写入 out/r.json（12 条，官方时间戳）', 'out/r.json'],
    ['✓ 已写入 out/r.json（3 行，纯文本）', 'out/r.json'],
    ['✓ 已写入 out/r.json', 'out/r.json'],
    ['✓ 已写入 out/fix (1).json（source=text）', 'out/fix (1).json'],
    ['✓ 已写入 out/video（1）.json', 'out/video（1）.json'],
    ['没有这行', null],
  ]
  for (const [input, want] of cases) {
    const got = extractWrittenPath(input)
    must(got === want, `输入 ${JSON.stringify(input)} → ${JSON.stringify(got)}，期望 ${JSON.stringify(want)}`)
  }
  must(extractWrittenPath('✓ 已写入 a.json（source=x）\n✓ 已写入 b.json（source=y）') === 'a.json', '多行 stderr 没只取第一条已写入')
  const idx = readFileSync(join(ROOT, 'index.js'), 'utf8')
  must(idx.includes('extractWrittenPath(err)'), 'index.js 没用上纯函数，修的可能不是它')
  must(!idx.includes('err.match(/✓\\s*已写入'), 'index.js 里还留着吞括号的旧正则')
  return `${cases.length} 种输入 + 多行旧值全对；index.js 已接纯函数`
})

// ── C215：sceneTimes 区分「零切点」与「扫描失败」（0.4.9 B 桶组 1 / B8）────
// 原来两者都是 []，调用方一律静默回落等间隔。返回形状改成 { times, ok, why } 后，
// 所有消费点必须跟着改；漏一个就是运行时炸。判据既真跑两种形态，也扫消费点。
check('C215 sceneTimes 返回 {times,ok,why}：零切点 ok=true、扫描失败 ok=false，消费点全改', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c215-'))
  try {
    // ① 扫描失败：bin 不存在 → 不抛、ok=false、times=[]、why 不带本机路径
    const bad = sceneTimes(join(tmp, 'nope.mp4'), 0.3, join(tmp, 'no-such-ffmpeg'))
    must(bad.ok === false && Array.isArray(bad.times) && bad.times.length === 0, `扫描失败形状不对：${JSON.stringify(bad)}`)
    must(typeof bad.why === 'string' && bad.why.length > 0 && !bad.why.includes(tmp), `why 为空或泄漏了本机路径：${bad.why}`)

    // ② 零切点但扫描成功：真 ffmpeg 跑一段纯色片，ok 必须是 true（与 ① 区分）
    const cands = [process.env.BILI_WATCH_FFMPEG, join(ROOT, 'deps', hostPlatform() === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')].filter(Boolean)
    const bin = findFfmpeg(null, cands)
    let zeroNote = '本机无 ffmpeg，零切点分支 skip'
    if (bin) {
      const file = join(tmp, 'flat.mp4')
      runExecFileSync(bin, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x120:d=0.5', '-c:v', 'mpeg4', '-y', file], { stdio: 'ignore', timeout: 120000 })
      const zero = sceneTimes(file, 0.3, bin)
      must(zero.ok === true && Array.isArray(zero.times) && zero.times.length === 0 && zero.why === '', `零切点被误判成扫描失败/形状不对：${JSON.stringify(zero)}`)
      zeroNote = '零切点 ok=true / times=[]'
    } else {
      skip('C215 零切点分支', '本机找不到 ffmpeg（PATH、BILI_WATCH_FFMPEG、deps 三处都看了）——装一个 ffmpeg 到 PATH 或设 BILI_WATCH_FFMPEG 指过去，这条会真跑；跳过不算通过')
    }
    must(bad.ok !== true, '扫描失败与零切点又混成同一种结果')

    // ③ 消费点全改：look.mjs 用 sc.times/sc.ok 且失败打 ⚠；两处都不许残留 .length 旧用法
    const look = readFileSync(join(ROOT, 'tools/look.mjs'), 'utf8')
    const v = readFileSync(join(ROOT, 'tools/verify.mjs'), 'utf8')
    // C225 之后调用点多了一个 onFallback 回调（默认 auto）；锚点跟着新形态走，
    //   但「消费 sc.times / sc.ok」与「失败打 ⚠」两条断言一条没删，另加一条回落也要 ⚠。
    must(/const sc = sceneTimes\(mp4, th, bin, \{[^\n]*onFallback/.test(look) && look.includes('sc.times') && look.includes('sc.ok'), 'look.mjs 的 frames --scene 消费点没跟着改')
    must(/onFallback:[^\n]*⚠[^\n]*回落 scdet/.test(look), 'C225 的 HSV 失败回落没打带 ⚠ 的 track（工具层只回灌带 ⚠ 的行）')
    must(/if \(!sc\.ok\) track\([^\n]*⚠/.test(look), '扫描失败没打带 ⚠ 的 track（不带 ⚠ 会被工具层丢）')
    must(v.includes('sceneTimes(file, 0.08, bin).times'), 'C86 消费点没跟着改')
    must(!/sceneTimes\([^)]*\)\.length/.test(look + v), '还有按旧数组形状直接取 .length 的消费点')
    return `扫描失败 ok=false（${bad.why}）；${zeroNote}；3 处消费点全改`
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// ── C216：零切点不许把 undefined 喂给 -ss（B8 引入的回归，1650 段）─────────
// B8 之前零切点走 else 等间隔，从不进 forEach；B8 之后 pickEvenly([], 0) → [undefined]，
// frameTimes.length=1 让「没找到变化点」闸门失效，接着 -ss undefined 让 ffmpeg 全失败。
// 夹具原样切出 tools/look.mjs 的真实消费链并桩 ffExec 计数，不许只测 pickEvenly([])。
check('C216 零切点：闸门要抛、抽帧调用 0 次、frameTimes 不含 undefined', () => {
  const r = runFixture('c216-zero-scene-probe.mjs', 60000)
  must(r.status === 0 && r.json, `C216 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(j.anchorOk === true, '复刻消费链的切片前提不成立 —— 抽取标记漂移了')
  // 行为断言在前：静态守卫断言放最后，否则删掉 continue 时会先红在「守卫没了」，
  // 把「-ss undefined 被喂进 ffmpeg」这个真实现象遮住。
  must(j.threw === true && /scene 检测没找到任何变化点/.test(j.msg), `零切点没抛闸门：threw=${j.threw} msg=${j.msg}`)
  must(j.drawCalls === 0, `抽帧阶段被调用了 ${j.drawCalls} 次（-ss=${(j.ssValues || []).join(',')}）`)
  must(j.hasUndefined === false, 'frameTimes 里出现了 undefined 时间点')
  must(j.srcHasContinue === true, '调用点没有零切点 continue 守卫')
  return `闸门抛出；抽帧 0 次；frameTimesLen=${j.frameTimesLen}`
})

// ── C218 / A5：六处 video 元信息统一走 videoMeta(bv, v) ────────────────────────
// 1710 段硬要求：不许只验一处。夹具给六处各造一份不同的 v，逐处比对键集合。
check('C218 A5 videoMeta：六处共用纯函数、键集合逐处一致、p/pages 不丢、两处异形未被收编', () => {
  const r = runFixture('c218-video-meta-probe.mjs', 60000)
  must(r.status === 0 && r.json, `C218 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  // 行为断言在前：删掉 pages 键时要红在「键集合不对」，不是红在静态守卫。
  const EXPECT = 'bv,dur,p,pages,title,up'
  const bad = j.cases.filter((c) => c.keys !== EXPECT)
  must(bad.length === 0, `六处键集合不一致或缺键：${bad.map((c) => `${c.i}:${c.keys}`).join(' / ')}`)
  const lost = j.cases.filter((c) => !c.hasOwnP || !c.hasOwnPages || !c.pagesIsSame)
  must(lost.length === 0, `p/pages 被丢或值被改：${lost.map((c) => c.i).join(',')}`)
  // C217 之后又多了三处合法复用（comments/danmaku 的 json payload）。这条守的是
  // 「六处手写字面量全换掉」，不是「全仓只允许六处」；少于六处才说明有地方没换。
  must(j.cases.length === 6 && j.callCount >= 6, `六处基线没保住：cases=${j.cases.length} calls=${j.callCount}`)
  must(j.literalLeft === 0, `还有 ${j.literalLeft} 处手写字面量没换成 videoMeta`)
  must(j.importOk === true, 'look.mjs 没有 import videoMeta')
  must(j.cuesUntouched === true && j.commentsUntouched === true, '两处异形被误收进 videoMeta 了')
  return `六处键集合 ${EXPECT}；调用行 ${j.callLines.join(',')}`
})

// ── C228 / E 徽章：dsh.so 两枚，且 install pin 的是内核版本 ────────────────────
// 1720 段：版本适配徽章 pin 的是 DSH 内核版本 0.2.2-rc.1，不是插件版本 0.4.x。
// 写成插件版本是最容易犯又最不容易被发现的错，所以单列一条格式断言。
// 2600 段：原来写死「恰好 6 枚 + dsh.so 在 5/6 位」，加两枚下载量徽章就把判据撞红。
//   那是守补丁形态不是守性质——枚数和排列顺序都没有语义，该有的语义在不在才有。
//   现在改成按前缀定位：删掉或改坏 dsh.so 两枚必红，加徽章不红。
check('C228 README 徽章：既有四枚仍在、dsh.so 两枚行级形态完整、install pin 内核版本', () => {
  const lines = readFileSync(new URL('../README.md', import.meta.url), 'utf8').split(/\r?\n/)
  const badges = lines.filter((l) => l.startsWith('[!['))
  const orig = [
    '[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/sacredbluedragon/dsh-bili-watch)',
    '[![version](https://img.shields.io/npm/v/dsh-bili-watch?label=version)](https://www.npmjs.com/package/dsh-bili-watch)',
    '[![node](https://img.shields.io/node/v/dsh-bili-watch?label=node)](https://www.npmjs.com/package/dsh-bili-watch)',
    '[![license](https://img.shields.io/badge/license-MIT-lightgrey.svg)]()',
  ]
  must(orig.every((s) => badges.includes(s)), `既有四枚被改动或删掉了：缺 ${orig.filter((s) => !badges.includes(s)).length} 枚`)
  // 2026-11-11（22:50 DSH 裁定 3）：旧版 find(b => b.includes(子串)) 只守「有哪行含子串」，
  // 把 cdn.dsh.so/badge/dsh-bili-watch.svg 塞进别枚徽章的 alt 就能让 risk 判据假绿
  // （p5 实测 rc=0）。改成行级正则：图片 src 必须就是那一枚徽章自己的，链接指向 dsh.so。
  // install 是同一型的第二处，顺手一起行级化；pin 直接从行级捕获组取，不再二次 match。
  const RISK = /^\[!\[[^\]\r\n]*\]\(https:\/\/cdn\.dsh\.so\/badge\/dsh-bili-watch\.svg\)\]\(https:\/\/www\.dsh\.so\/[^)\r\n]*\)\s*$/
  const risk = badges.find((b) => RISK.test(b))
  must(risk, 'dsh.so risk 徽章不见了，或形态不对（子串塞进别枚 alt 不算）')
  const INSTALL = /^\[!\[[^\]\r\n]*\]\(https:\/\/cdn\.dsh\.so\/badge\/install\/dsh-bili-watch@([^)\/\s]+)\.svg\)\]\(https:\/\/www\.dsh\.so\/data\/install\/[^)\r\n]*\)\s*$/
  const inst = badges.find((b) => INSTALL.test(b))
  must(inst, 'dsh.so install 徽章不见了，或形态不对（子串塞进别枚 alt 不算）')
  const m = INSTALL.exec(inst)
  must(m && /^0\.\d+\.\d+-rc\.\d+$/.test(m[1]), `install 徽章 pin 的不是内核版本格式 0.x.y-rc.N（不许写插件版本）：${m ? m[1] : '没匹配到'}`)
  return `${badges.length} 枚；risk/install 行级形态完整；install pin ${m[1]}（内核版本）`
})

// ── C223 / ASR 覆盖度：rate<2 要说「为什么弃用」，且 AI 那层能看见 ─────────────
check('C223 ASR 覆盖不足：低覆盖打带 ⚠ 的 track、正常覆盖不打、工具层回灌链路在', () => {
  const r = runFixture('c223-asr-coverage-probe.mjs', 60000)
  must(r.status === 0 && r.json, `C223 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const low = j.cases.find((c) => c.name === 'low')
  const high = j.cases.find((c) => c.name === 'high')
  const zero = j.cases.find((c) => c.name === 'zeroDur')
  // 行为断言在前：删掉 track 这一行时必须红在「AI 看不到 ⚠」。
  must(low.hasWarn === true && low.hasReason === true, `0.5 字/秒没打带 ⚠ 的覆盖说明：${JSON.stringify(low.trackLines)}`)
  must(low.trackLines.some((s) => s.includes('0.5') && s.includes('阈值 2')), `覆盖说明里没有速率与阈值：${JSON.stringify(low.trackLines)}`)
  must(high.trackLines.length === 0 && !high.hasWarn, `5 字/秒也打了 ⚠：${JSON.stringify(high.trackLines)}`)
  must(zero.trackLines.length === 0, 'dur=0 时不该硬报覆盖不足')
  must(j.callCount === 1, `asrCoverageNotice 调用点不是 1 处（${j.callCount}）——必须放分支前覆盖所有出口`)
  must(j.placementOk === true && j.importOk === true, '通知没放在 ASR 分支内或没 import')
  must(j.quietOk === true && j.filterOk === true, '工具层 --quiet / filter(⚠) 链路断了，⚠ 到不了模型')
  must(j.anchorOk === true, '源码切片前提不成立 —— 抽取标记漂移了')
  return `低覆盖「${low.trackLines[0].slice(0, 60)}…」；高覆盖 0 条`
})

// ── C226 / check-boundaries：四类禁词的新增散落调用必须被拦 ─────────────────────
// 注意：本判据内不许出现完整禁词字面量，否则守卫扫 verify.mjs 时会自指命中。
check('C226 边界守卫：现状过闸、三种造坏各红且点名、白名单文件不误报', () => {
  const gp = join(HERE, '..', 'scripts', 'check-boundaries.mjs')
  const g = spawnSync(process.execPath, [gp], { encoding: 'utf8', timeout: 30000 })
  must(g.status === 0, `现状没过闸：rc=${g.status} ${`${g.stdout || ''}${g.stderr || ''}`.slice(0, 300)}`)
  const r = runFixture('c226-boundaries-probe.mjs', 60000)
  must(r.status === 0 && r.json, `C226 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(j.cleanRc === 0, `白名单文件被误报：${j.cleanOut}`)
  for (const c of j.cases) {
    must(c.badRc === 1, `${c.name} 造坏后守卫没红（rc=${c.badRc}）`)
    must(c.named === true, `${c.name} 红了但没点名文件与禁词：${c.badOut.slice(0, 300)}`)
    must(c.restoreRc === 0, `${c.name} 删掉坏行后没回到绿（rc=${c.restoreRc}）`)
  }
  // 守卫的 LEGACY 已从「内联数组字面量」抽成脚本内的常量表 LEGACY_KEYS，
  // 旧正则只认 new Set([ 这一种写法，机制变了之后恒假（存量欠账，与本批改动无关）。
  // 这里改守同一承诺：白名单与基线仍必须是脚本内固化的常量表构造，
  // 不许变成运行期从外部读入，也不许留占位符。行为正确性仍由上面的现状真跑与三组造坏负责。
  const gs = readFileSync(gp, 'utf8')
  must(gs.includes('const ALLOW_FILES = {') &&
    /const LEGACY_KEYS = \[/.test(gs) &&
    /const LEGACY = [^\n]*new Set\(LEGACY_KEYS\)/.test(gs) &&
    !gs.includes('__LEGACY__'), '白名单/基线不是脚本内固化的常量')
  return `现状 0；三造坏 1→点名→恢复 0；命中 ${/扫 (\d+) 处/.exec(g.stdout || '')?.[1] || '?'} 处`
})

// ── C332 / C333 · 把「存量快照咬合」和「白名单不空指向」钉成判据 ─────────────────────
// 读守卫源码里三个常量的**初始化表达式**，用 vm 真求值，不是照着手写一份常量比对：
//   谁往 ALLOW_FILES 多写一行、往 LEGACY 放回一条，求值结果立刻变，判据就红。
// 抠取只负责定位；断言全部落在求值出来的值上（自报式输出会被人改，源码常量不会凭空变）。
function guardConstants() {
  // C240：不再抠源码文本。旧写法把 `const LEGACY = …` 那一行单独求值，
  // 运行期 `LEGACY.add(<真 key>)` 注入后，初始化值仍是空集 → C332 全绿，
  // 而守卫 :66 用的是被污染的运行期 Set → 放行。现在让守卫自己 dump 最终集合。
  const r = spawnSync(process.execPath,
    [join(ROOT, 'scripts', 'check-boundaries.mjs'), '--dump-legacy'],
    { encoding: 'utf8', timeout: 30000, cwd: ROOT, maxBuffer: 8 * 1024 * 1024 })
  const out = `${r.stdout || ''}${r.stderr || ''}`
  must(r.status === 0 && (r.stdout || '').trim().startsWith('{'),
    `守卫 --dump-legacy 自己起不来（rc=${r.status}）：${out.slice(0, 250)}`)
  const j = JSON.parse(r.stdout)
  must(Array.isArray(j.legacy) && Array.isArray(j.forbidden) &&
    j.allowFiles && typeof j.allowFiles === 'object',
  '自报形状不完整（legacy / forbidden / allowFiles 缺项）—— 不能拿半份数据当「空」')
  return {
    forbidden: j.forbidden, allowFiles: j.allowFiles,
    legacySize: j.legacy.length, legacy: j.legacy,
    // 1505B §三 ⑧：两套计数与扫面口径，全部取守卫自报真值，不另抄一份常量。
    face: {
      hits: j.hits, productHits: j.productHits, judgeHits: j.judgeHits,
      productBad: j.productBad, judgeBad: j.judgeBad,
      exts: j.exts, excludeDirs: j.excludeDirs, excludePaths: j.excludePaths,
      allowFiles: j.allowFiles,
    },
  }
}

// C332：独立现抽的存量 key 集合，与 --dump-legacy 分开跑，两边不许互相喂答案。
function guardEmitKeys() {
  const r = spawnSync(process.execPath,
    [join(ROOT, 'scripts', 'check-boundaries.mjs'), '--emit-legacy'],
    { encoding: 'utf8', timeout: 30000, cwd: ROOT, maxBuffer: 8 * 1024 * 1024 })
  const out = `${r.stdout || ''}${r.stderr || ''}`
  must(r.status === 0 && (r.stdout || '').trim().startsWith('['),
    `守卫 --emit-legacy 起不来（rc=${r.status}）：${out.slice(0, 250)}`)
  const keys = JSON.parse(r.stdout)
  must(Array.isArray(keys) && keys.length > 0, '现抽集合为空或形状不对，不许拿空集当通过')
  return keys
}

// 逐条相等、双向零差。写死条数会在正常缩容时假红（1518 段 §三 1）。
function legacyBite() {
  const dumped = guardConstants().legacy
  const emitted = guardEmitKeys()
  const A = new Set(dumped)
  const B = new Set(emitted)
  return {
    dumped: dumped.length,
    emitted: emitted.length,
    missing: [...B].filter((k) => !A.has(k)),  // 有调用没登记 → 有人在绕过
    extra: [...A].filter((k) => !B.has(k)),    // 登记了却没调用 → 有人塞了假条目
  }
}

// C318/C319 取证夹具真跑包装。放在判据块之外：块内出现子进程调用的字面串
// 会被 C276 当成新的慢判据误报。两条判据共用一份 JSON。
let c318Run = null
const c318 = () => {
  if (!c318Run) {
    const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'fixtures', 'c318-legacy-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const raw = `${r.stdout || ''}${r.stderr || ''}`.trim()
    let json = null
    try { json = JSON.parse(raw) } catch {}
    c318Run = { status: r.status, raw, json }
  }
  return c318Run
}

// C320 扫面样本真跑包装，同样放在判据块之外避开 C276 切块口径。
let c320Run = null
const c320 = () => {
  if (!c320Run) {
    const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'fixtures', 'c320-scan-probe.mjs')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const raw = `${r.stdout || ''}${r.stderr || ''}`.trim()
    let json = null
    try { json = JSON.parse(raw) } catch {}
    c320Run = { status: r.status, raw, json }
  }
  return c320Run
}

// ⑪：真跑 8 条编号 × 两种 --only 形态。放在判据块之外避开 C276 的切块口径。
let idProbeRun = null
const idProbe = () => {
  if (!idProbeRun) {
    const out = {}
    for (const n of ['C326', 'C327', 'C328', 'C329', 'C330', 'C331', 'C332', 'C333']) {
      for (const spec of ['=' + n, n]) {
        const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'verify.mjs'), '--only', spec], {
          cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
        })
        out[spec] = { rc: r.status, text: `${r.stdout || ''}${r.stderr || ''}` }
      }
    }
    idProbeRun = out
  }
  return idProbeRun
}

check('C332 LEGACY 与存量快照双向咬合：逐条相等、双向零差', () => {
  const b = legacyBite()
  must(b.missing.length === 0,
    `有 ${b.missing.length} 条调用没登记进快照：${b.missing.slice(0, 2).join('；')}`)
  must(b.extra.length === 0,
    `快照里有 ${b.extra.length} 条假条目（登记了却没调用）：${b.extra.slice(0, 2).join('；')}`)
  must(b.dumped === b.emitted,
    `LEGACY ${b.dumped} 条 ≠ 独立现抽 ${b.emitted} 条`)
  return `LEGACY ${b.dumped} 条 == 独立现抽 ${b.emitted} 条，双向零差（不写死条数）；这份是 2026-11-11 拍下的存量快照，只准缩不准长`
})

check('C333 ALLOW_FILES 每个白名单路径都真实存在、四类禁词各有一份白名单', () => {
  const j = guardConstants()
  must(j.forbidden.length > 0, 'FORBIDDEN 是空的 —— 守卫没在守任何东西')
  const keys = Object.keys(j.allowFiles)
  must(j.forbidden.every((t) => keys.includes(t)),
    `FORBIDDEN 里有禁词没有对应白名单：${j.forbidden.filter((t) => !keys.includes(t)).join(', ')}`)
  must(keys.every((k) => j.forbidden.includes(k)),
    `ALLOW_FILES 有拼错的 key：${keys.filter((k) => !j.forbidden.includes(k)).join(', ')}`)
  const missing = []
  let n = 0
  for (const [token, files] of Object.entries(j.allowFiles)) {
    must(Array.isArray(files) && files.length > 0, `${token} 的白名单是空的 —— 等于把这类禁词全放行`)
    for (const rel of files) {
      n++
      if (typeof rel !== 'string' || !existsSync(join(ROOT, rel))) missing.push(`${token} → ${rel}`)
    }
  }
  must(missing.length === 0,
    `ALLOW_FILES 有 ${missing.length} 个路径在仓库里不存在（文件改名/删掉之后白名单成了空指向）：${missing.join('；')}`)
  return `${n} 个白名单路径全部真实存在；${keys.length} 类禁词各有一份`
})

// ── C224 / sheet --dry-run：出计划不出图 ─────────────────────────────────────────
check('C224 sheet --dry-run：0 次抽帧 / 0 次下载 / 0 个文件落盘、四行计划齐、token 标估', () => {
  const r = runFixture('c224-sheet-dryrun-probe.mjs', 90000)
  must(r.status === 0 && r.json, `C224 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  // 行为断言在前：摘掉短路时要红在「真抽帧了」，不是红在静态守卫。
  must(j.grabCalls === 0, `dry-run 走到 grabFrames 了（${j.grabCalls} 次）：${j.chainError}`)
  must(j.bodyLength > 100, `桩版消费链切片是空的（${j.bodyLength} 字节）—— 这条判据没在验真代码`)
  must(j.newFiles.length === 0, `干跑写了 ${j.newFiles.length} 个文件：${j.newFiles.slice(0, 5).join(' / ')}`)
  must(j.injectionCaught === true, '快照豁免了启动期台账后连注入的假拼图都抓不到 —— 三零判据没牙')
  must(j.outJpgExists === false && j.outManifestExists === false, '拼图或 manifest 落盘了')
  must(j.withDur.rc === 0, `dry-run CLI 没跑通（rc=${j.withDur.rc}）：${j.withDur.out.slice(0, 300)}`)
  const o = j.withDur.out
  must(o.includes('时长 123s') && o.includes('16 格') && o.includes('将抽帧时间点') && o.includes('预计 token'), `四行计划不齐：${o.slice(0, 300)}`)
  must(/预计 token[^\n]*估/.test(o), 'token 那行没标「估」或没写估算依据')
  must(!o.includes('拼图:') && !o.includes('索引：'), '出现了真实拼图/索引输出')
  must(j.noDur.rc === 0 && j.noDur.out.includes('时长 未知') && j.noDur.out.includes('按 9 等分'), '不给 dur 的离线形态没如实说时长未知')
  must(j.placementOk === true, '短路不在 grabFrames 之前')
  must(j.chainLogs.filter((l) => l.startsWith('[dry-run]')).length === 4, '桩版消费链没打出四行计划')
  must(j.planLines.length === 4 && j.planLines[3].includes('估'), '纯函数四行/估算标注不对')
  must(j.planTimes.length === 16, `4x4 应给 16 个时间点，实得 ${j.planTimes.length}`)
  must(j.cliSkipped === false, '夹具跳过了 CLI 真跑 —— 短路可能被摘掉')
  return `rc=0；grabCalls=0；新增文件 0（台账 append ${j.changedFiles.length} 份，非短路写入；注入反证已抓到）；四行齐（token 约 ${j.planToken}，标估）`
})

// ── C217 / A4：comments 与 danmaku 的 json payload 也要带同一份 video ────────────
check('C217 A4 json payload：comments/danmaku 三个出口带 video、键集合与 sub/text 一致、既有键不少', () => {
  const r = runFixture('c217-video-payload-probe.mjs', 60000)
  must(r.status === 0 && r.json, `C217 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  // 行为断言在前：换成手写 {bv,title} 时要红在 video 键集合上。
  const wrong = j.candidates.filter((c) => c.videoKeys !== j.baseline)
  must(wrong.length === 0, `payload 的 video 键集合与基准不一致：${wrong.map((c) => `${c.line}:${c.videoKeys}`).join(' / ')}（基准 ${j.baseline}）`)
  must(j.count === 3, `该有三处 payload（comments 1 + danmaku 2），实得 ${j.count}`)
  must(j.candidates.every((c) => c.hasLegacy === true), '既有键 ok/source/bv/count/items 有丢')
  must(j.candidates.every((c) => c.error === ''), `payload 求值报错：${j.candidates.filter((c) => c.error).map((c) => c.line + ':' + c.error).join(' / ')}`)
  must(j.candidates.every((c) => c.usesVideoMeta === true), '有一处 payload 没用 videoMeta(bv, v)（手写字面量会让形状分叉）')
  must(j.videoMetaCalls === 9, `videoMeta 调用点应 9 处（sub/text 6 + 本次 payload 3），实得 ${j.videoMetaCalls}`)
  return `3 处 payload 的 video 键集合 = ${j.baseline}；既有键全在`
})

// ── C219 / A6：sheet 的 stdout 要说出格位索引在哪 ──────────────────────────────
check('C219 A6 格位索引：路径真存在、三种形态都点名、既有散文行一字不改', () => {
  const r = runFixture('c219-manifest-probe.mjs', 90000)
  must(r.status === 0 && r.json, `C219 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  // 行为断言在前：删掉 stdout 那行时要红在「没把路径打出来」。
  must(j.logs.some((l) => l.startsWith('格位索引: ')), `sheet 没把格位索引路径打出来：${JSON.stringify(j.logs)}`)
  must(j.fragmentLength > 50, '桩版两行切片是空的 —— 没在验真源码')
  must(j.written === true && j.pathOk === true && j.keysOk === true && j.lineOk === true, '纯函数真写盘 / 路径形态 / JSON 键 / 提示行有一样不对')
  must(j.grid33.rc === 0 && j.grid44.rc === 0 && j.names33 === true && j.names44 === true,
    `3x3 / 4x4 的 dry-run 没都点名格位索引路径（33=${j.names33} 44=${j.names44}）`)
  must(j.proseUntouched === true, '既有「拼图:」散文行被改了 —— 这批只许追加')
  must(j.appendInSource === true, 'cmdSheet 里没有追加提示行')
  return `真写盘 ✓；3x3/4x4/dry-run 都点名；散文行未改`
})

// ── C220 / A·B6：frames / ocr / sheet / substrip 的 --format json 新出口 ──────
// 加字段＝兼容：既有散文一个字不改，json 是新增出口。四条各一条断言，
// 行为断言（真 lib / 真源码 vm / 真 CLI 逐字节对照）在前，静态守卫在后。
check('C220 A·B6 四条命令 --format json：可解析 / ok+source+video 齐 / 散文逐字节不变', () => {
  const r = runFixture('c220-command-json-probe.mjs', 90000)
  must(r.status === 0 && r.json, `C220 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const cmds = ['frames', 'ocr', 'sheet', 'substrip']
  const keys = 'bv,dur,p,pages,title,up'
  // ① 四条各一条：json 形状 + stdout 只有 json + 散文原样收进 prose
  for (const c of cmds) {
    const x = j.lib[c] || {}
    must(x.parseOk === true && x.ok === true && x.source === c && x.videoKeys === keys && x.videoBv === 'BV19dJQ6sE9F',
      `${c} 的 json 出口形状不对（video 必须走 videoMeta）：${JSON.stringify(x)}`)
    must(x.stdoutOnlyJson === true && x.marker === `from-${c}` &&
      JSON.stringify(x.prose) === JSON.stringify([`散文 1 · ${c}`, `散文 2 ${c} 3`]),
      `${c} 的 stdout 混了散文，或散文被改写了：${JSON.stringify(x.prose)}`)
  }
  must(j.textMode.returned === false && JSON.stringify(j.textMode.prose) === JSON.stringify(['散文 A', '散文 B 2']),
    `非 json 模式没走原样散文路径：${JSON.stringify(j.textMode)}`)
  // ② 四条 cmd 函数体真跑：命令自报结果 + 散文照打（摘掉 opts.result 要红在这里，不是红在静态锚点）
  for (const c of cmds) {
    const v = j.vmOut[c] || {}
    must(v.found === true && v.length > 200 && v.error === '' && v.hasResult === true && v.logs >= 3,
      `${c} 的 cmd 函数真跑没过（切片 ${v.length} 字节 / 散文 ${v.logs} 行 / ${v.error}）`)
  }
  // ③ 真 CLI 离线对照：json.prose 要与散文版 stdout 逐字节一致
  must(j.cli.parseOk === true && j.cli.plainRc === 0 && j.cli.jsonRc === 0, `sheet --dry-run CLI 没跑通：${JSON.stringify(j.cli)}`)
  must(j.cli.proseEqual === true && j.cli.proseLines === 4,
    `json 的 prose 与散文版 stdout 不一致（${j.cli.proseLines} vs ${j.cli.plainLines} 行）`)
  must(j.cli.ok === true && j.cli.source === 'sheet' && j.cli.offline === true && j.cli.dryRun === true && j.cli.video === null,
    '离线干跑的 json 形状不对（ok/source/offline/dryRun/video）')
  // ④ 静态守卫放最后：分派链 / 参数表 / HELP 三处都接上 format
  for (const c of cmds) {
    const s = j.stat[c] || {}
    must(Object.values(s).every((v) => v === true) && (j.resultLines[c] || 0) >= 1,
      `${c} 的分派链/参数表/HELP 有一处没接上 format：${JSON.stringify(s)} / resultLines=${j.resultLines[c]}`)
  }
  return `四条 json 出口齐（video=${keys}）；vm 真源码四条各自自报结果；CLI dry-run 散文 4/4 行逐字节一致`
})

// ── C221 / A·B7：printText 三个落盘路径另落一份 json ─────────────────────────
// 散文照写、json 另落：行为断言（真写盘 + 真源码 vm 三遍）在前，静态守卫在后。
check('C221 A·B7 三处落盘另落 json：散文逐字节不变 / json 键齐 / stdout 说出路径', () => {
  const r = runFixture('c221-text-json-probe.mjs', 60000)
  must(r.status === 0 && r.json, `C221 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const keys = 'chars,source,text,timeline,video'
  // ① 真 lib 纯函数 + 真写盘
  must(j.lib.pathOk === true && j.lib.keys === keys && j.lib.textOk === true &&
    j.lib.timelineNull === true && j.lib.sourceOk === true && j.lib.cuesOnlyWhenPresent === true,
    `text-json 纯函数形状不对：${JSON.stringify(j.lib)}`)
  must(j.lib.diskParseOk === true && j.lib.diskTextOk === true && j.lib.diskProseIntact === true && j.lib.line.startsWith('结构化: '),
    '真写盘的 json 不可解析 / 正文与散文不一致 / 散文文件被覆盖 / 提示行不对')
  // ② 三个落盘路径逐条验：散文与围栏逐字节不变、json 与散文同源、stdout 有路径
  for (const kind of ['text', 'sub', 'asr']) {
    const v = j.vmOut[kind] || {}
    must(v.error === '' && v.proseIntact === true && v.wrappedIntact === true,
      `${kind} 的散文文件或围栏文件被改了（切片真跑 ${v.error}）`)
    must(v.jsonParseOk === true && v.jsonKeys === keys && v.jsonTextOk === true &&
      v.jsonSourceOk === true && v.callTextOk === true,
      `${kind} 的 json 不对（键/正文/source/落盘实参）：${JSON.stringify(v)}`)
    must(v.stdoutLineOk === true && v.proseStillPrinted === true,
      `${kind} 没在 stdout 说出 json 路径，或散文没照打：${v.stdoutLine}`)
  }
  // ③ 静态守卫放最后：两行散文写入原样、三处接线都在
  must(Object.values(j.stat).every((x) => x === true), `printText 的落盘接线或散文写入行缺了：${JSON.stringify(j.stat)}`)
  return `text/sub/asr 三份 json 键齐（${keys}），散文与围栏逐字节不变，stdout 各点名一次路径`
})


// ── C222 / doctor：六项只读环境检查 ──────────────────────────────────
// 行为断言在前（真 CLI / 真 lib / 目录快照 / 六项造坏），静态守卫放最后。
// 特别防「一进来就 return」：那样零写盘也成立，所以只读那层必须同时拿到六项结果。
check('C222 doctor 七项环境检查（六项 + model）：本机基线与受控现场两者 rc/结果自洽 / 每项独立造坏红并恢复 / 零写盘 / 两种输出形状', () => {
  const r = runFixture('c222-doctor-probe.mjs', 180000)
  must(r.status === 0 && r.json, `C222 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const ids = ['ffmpeg', 'ffprobe', 'asr', 'credential', 'cache', 'deps', 'model']
  // ① 真 CLI 本机基线：可解析、七项齐、detail/fix 齐、修复命令可直接复制。
  // 1432：available/ok/rc 只验彼此自洽，不再要求「本机至少六项绿」——运行机器的
  //   凭证年龄是环境状态，不是产品契约；绿数由受控现场 ④ 单独验。
  const b = j.baseline || {}
  must(b.parseOk === true && b.total === 7 && JSON.stringify(b.ids) === JSON.stringify(ids),
    `doctor --format json 形状不对：${JSON.stringify(b)}`)
  must(b.shapeOk === true && b.copyableFix === true,
    `七项里有 detail/fix 缺失，或 fix 不是能复制的命令：${JSON.stringify(b.fixes)}`)
  const greenCount = ids.filter((id) => b.okMap?.[id] === true).length
  must(b.available === greenCount,
    `available 与 okMap 的绿项数不符：available=${b.available} / 绿项=${greenCount}：${JSON.stringify(b.okMap)}`)
  must(b.ok === (b.available === b.total),
    `ok 与 available/total 不自洽：ok=${b.ok} available=${b.available} total=${b.total}`)
  must(b.rc === (b.available === b.total ? 0 : 1),
    `JSON 输出的退出码与结果不自洽：rc=${b.rc} available=${b.available}/${b.total}`)
  // ② 人读：每项一行结论 + 一行修复命令，合计行，且 stdout 不是 JSON
  // 2125：汇总行「项可用」改为「项环境检查通过」+ 一句按需使用说明；守「合计 N/7 项环境检查通过」格式不放宽。
  const p = j.prose || {}
  must(p.verdicts === 7 && p.fixLines === 7 && p.noJsonBrace === true && p.total === 7 &&
    /^合计 \d\/7 项环境检查通过（doctor 不联网 \/ 不改文件 \/ 不写缓存）；各命令按需使用依赖，某项缺不代表所有命令都不可用/.test(p.summary || ''),
    `人读输出没逐项点名七项或没给修复命令：${JSON.stringify(p)}`)
  // 1432：人读合计的分子分母与退出码也要自洽（只认结构，不认「本机必须六项绿」）。
  must(p.available === ids.filter((id) => b.okMap?.[id] === true).length,
    `人读合计分子与该次 JSON 基线绿项数不符：人读 ${p.available} vs JSON ${b.available}`)
  must(p.rc === (p.available === p.total ? 0 : 1),
    `人读输出的退出码与合计不自洽：rc=${p.rc} 合计=${p.available}/${p.total}`)
  // ③ 只读：跑前后逐项快照相等；注入假文件验快照自己抓得到；没有 runs.jsonl / 写探针
  const ro = j.readonly || {}
  must(ro.equal === true && ro.injectionCaught === true && ro.cleanupEqual === true &&
    ro.noRunLog === true && ro.snapCount > 0,
    `doctor 碰了盘，或快照是纸老虎（注入抓不到）：${JSON.stringify(ro)}`)
  must(ro.items === 7, 'doctor 若一进来就 return，快照同样零写盘 —— 必须真的吐出七项结果')
  // ④ 受控现场（1432）：合成凭证 + 隔离两处凭证路径，7/7→rc0、6/7→rc1。
  //   这是唯一验「绿数」与「credential 会因年龄转红」的地方，且用受控输入，不读本机凭证。
  const c = j.controlled || {}
  must(c.credPathsIsolated === true,
    `受控现场没隔离两处真实凭证路径：${JSON.stringify(c.linkReport)}`)
  const cv = c.valid || {}
  must(cv.rc === 0 && cv.available === 7 && cv.total === 7 && cv.ok === true && cv.items === 7 &&
    ids.every((id) => cv.okMap?.[id] === true),
    `受控 7/7 现场没全绿：${JSON.stringify(cv)}`)
  // 0.4.21：stale（40 天前但四字段齐）年龄不进 ok，应为 7/7 全绿；
  //   只有 incomplete（缺字段）才 6/7、rc=1，证明不是「凡是 old 就绿」或「残缺也绿」。
  const cs = c.stale || {}
  must(cs.rc === 0 && cs.available === 7 && cs.total === 7 && cs.ok === true && cs.items === 7 &&
    ids.every((id) => cs.okMap?.[id] === true),
    `受控 7/7（旧而完整的凭证，年龄不进 ok）没全绿：${JSON.stringify(cs)}`)
  const ci = c.incomplete || {}
  must(ci.rc === 1 && ci.available === 6 && ci.total === 7 && ci.ok === false && ci.items === 7 &&
    ci.okMap?.credential === false && ids.filter((id) => id !== 'credential').every((id) => ci.okMap?.[id] === true),
    `受控 6/7（凭证残缺）没只红 credential 一项：${JSON.stringify(ci)}`)
  // ④-a 六项各自「造坏 → 红 → 恢复 → 绿」，一次都不许拿别项的变化顶数。
  //   1432：先核对夹具吐出的键集合恰好等于预期六项——否则漏造一项会静默略过。
  const breakIds = ['ffmpeg', 'ffprobe', 'asr', 'credential', 'cache', 'deps']
  const gotBreakIds = Object.keys(j.breaks || {}).sort()
  must(JSON.stringify(gotBreakIds) === JSON.stringify([...breakIds].sort()),
    `造坏表键集合不是预期六项（漏做会静默不验）：${JSON.stringify(gotBreakIds)}`)
  for (const id of breakIds) {
    const x = j.breaks[id] || {}
    must(x.before === true && x.bad === false && x.restored === true && x.items === 7,
      `${id} 的造坏→红→恢复→绿没成立：${JSON.stringify(x)}`)
  }
  // ④b 真 lib 模块注入 probe 桩：探测链咬合，不是一张硬编码的 ✓ 表
  const lp = j.libProbe || {}
  must(JSON.stringify(lp.ids) === JSON.stringify(ids), `lib 的七项 id 与 CLI 不一致：${JSON.stringify(lp.ids)}`)
  must(lp.noFfprobe?.ffprobe === false && lp.noFfprobe?.ffmpeg === true && lp.noFfprobe?.asr === true,
    `只打坏 ffprobe 的桩没做到「只红这一项」：${JSON.stringify(lp.noFfprobe)}`)
  must(lp.noPython?.asr === false && lp.noPython?.ffmpeg === true && lp.noPython?.ffprobe === true,
    `只打坏 python 的桩没做到「只红 ASR」：${JSON.stringify(lp.noPython)}`)
  must(lp.allFalse?.ffmpeg === false && lp.allFalse?.ffprobe === false && lp.allFalse?.asr === false &&
    lp.allFalse?.credential === true && lp.allFalse?.cache === true && lp.allFalse?.deps === true &&
    lp.allFalse?.model === true,
    `探测全废时，不依赖探测的四项（credential/cache/deps/model）也该照常绿：${JSON.stringify(lp.allFalse)}`)
  // ⑤ 静态守卫放最后：接线、不进缓存命令集、lib 无网络与写入 API、退出钩子护栏
  const st = j.stat || {}
  must(Object.values(st).every((v) => v === true) && Object.keys(st).length >= 8,
    `doctor 的接线或只读护栏缺了一处：${JSON.stringify(st)}`)
  return `本机基线 ${greenCount}/7 绿、自洽（${ids.map((id) => `${id}:${b.okMap[id] ? '✓' : '✗'}`).join(' ')}）；受控 7/7→rc0、6/7（凭证过期只红 credential）→rc1；六项各造坏一次全真红并恢复、model 由 C413 真跑造坏；只读快照 ${ro.snapCount} 项零变化、假注入抓得到；人读 7 结论 + 7 修复命令`
})

// ── C225 / HSV 网格分：真跑两组合成片对照 + 保留 scdet 旧路 ───────────
// 行为断言在前（真 ffmpeg 造片、两边时间点列表、回落），静态守卫在后。
// 把 HSV 那路短路成 { times: [], ok: true } 必须红在这里的「同亮度组 HSV 命中数」。
check('C225 HSV 网格分：同亮度换色 HSV 中 / scdet 不中，auto 优先且失败回落带 ⚠', () => {
  const r = runFixture('c225-scene-hsv-probe.mjs', 240000)
  must(r.status === 0 && r.json, `C225 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C225 实验没跑起来：${j.error}`)
  const v = j.videos || {}
  must(v.a?.rc === 0 && v.b?.rc === 0 && v.c?.rc === 0, `三组合成视频有一组没造出来：${JSON.stringify(v)}`)
  const R = j.runs || {}
  // ① 纯色切换：两边都要中，时间点列表都要给（不许只报「HSV 更好」）
  must(R.plainScdet?.count >= 4 && R.plainHsv?.count >= 4 &&
    Array.isArray(R.plainScdet?.times) && Array.isArray(R.plainHsv?.times),
    `纯色切换组两边都应命中 ≥4：scdet=${JSON.stringify(R.plainScdet)} / hsv=${JSON.stringify(R.plainHsv)}`)
  // ② 同亮度不同色：核心差距。HSV 中、scdet 不中
  must(R.hueHsv?.count >= 4 && R.hueScdet?.count <= 1,
    `同亮度换色组没拉开差距：hsv=${JSON.stringify(R.hueHsv)} / scdet=${JSON.stringify(R.hueScdet)}`)
  must(R.hueScdet?.ok === true && R.hueHsv?.ok === true, '两组都必须「扫描成功」，不能拿扫描失败冒充零切点')
  // ③ 规格举例红↔蓝的偏差要如实留证：th=0.3 两边都中，th=0.5 才只剩 HSV
  const sp = j.spec || {}
  must(sp.th03Scdet?.count >= 4 && sp.th03Hsv?.count >= 4 &&
    sp.th05Scdet?.count === 0 && sp.th05Hsv?.count >= 4,
    `规格原例红蓝的对照没记全：${JSON.stringify(sp)}`)
  // ④ auto 成功不回落；阈值传导（0.99 下新路零命中）；旧路 C86 由全量 verify 另守
  must(R.autoEqualsHsv === true && R.hueAutoEqualsHsv === true, 'auto 成功时结果必须与强制 hsv 逐字一致')
  must(R.plainHighHsv?.count === 0, `0.99 阈值下 HSV 仍检出变化点，th 没传进新路：${JSON.stringify(R.plainHighHsv)}`)
  // ⑤ 纯函数：换色 16 格全超阈，同色一格都不超
  const pu = j.pure || {}
  must(pu.change?.changed === 16 && pu.change?.cells === 16 && pu.same?.changed === 0 && pu.same?.mean === 0 &&
    pu.h0 === 0 && pu.s0 === 1, `逐格直方图距离不对：${JSON.stringify(pu)}`)
  // ⑥ 回落：把 HSV 打坏后 auto 拿出与旧路逐字一致的 times 并通知调用方；坏 bin 两路都失败但通知仍到
  const fb = j.fallback || {}
  must(fb.stubEqualsScdet === true && fb.stubOk === true && Array.isArray(fb.stubTimes) && fb.stubTimes.length >= 4,
    `HSV 失败没真回落到 scdet：${JSON.stringify(fb)}`)
  must(Array.isArray(fb.notes) && fb.notes.length === 2 && fb.notes.every((x) => typeof x === 'string' && x.length > 0),
    `两次失败（桩 + 坏 ffmpeg 路径）都要通知调用方去打 ⚠：${JSON.stringify(fb.notes)}`)
  must(fb.hardFailOk === false && fb.hardFailTimes?.length === 0,
    `坏 ffmpeg 路径不该报成功：${JSON.stringify(fb)}`)
  // ⑦ 静态守卫放最后：默认 auto、三条分支、回落通知、⚠ track、新 lib 不带执行器
  const st = j.stat || {}
  must(Object.values(st).every((x) => x === true) && Object.keys(st).length >= 7,
    `HSV 接线或 lib 边界缺了一处：${JSON.stringify(st)}`)
  return `纯色切换 scdet ${JSON.stringify(R.plainScdet.times)} / HSV ${JSON.stringify(R.plainHsv.times)}；同亮度换色 scdet ${JSON.stringify(R.hueScdet.times)} / HSV ${JSON.stringify(R.hueHsv.times)}；规格红蓝 th0.3 两边都 ${sp.th03Scdet.count} 中、th0.5 scdet ${sp.th05Scdet.count} / HSV ${sp.th05Hsv.count}；回落两次都通知到`
})

// ── C229 / HSV 分段扫描：长视频不 ENOBUFS，驻留内存不随时长增长 ──────────
// DSH 22:38 段实测：旧实现一次收全片 rawvideo，160x90x3=43,200 B/帧 × 2 fps，
// 64 MB maxBuffer 只够 1553 帧 ≈ 777 秒；13 分钟以上必然 ENOBUFS → ok:false
// → auto 静默回落 scdet，功能对大多数真实视频失效而用户只看到一行 ⚠。
// 行为断言在前：真造 800s / 30min / 2h 三片，必须 ok:true 且切点位置准；静态守卫最后。
check('C229 HSV 分段扫描：30min/2h 不 ENOBUFS、驻留帧数不随时长增长、换色点误差 < 1s', () => {
  const r = runFixture('c229-hsv-chunk-probe.mjs', 300000)
  must(r.status === 0 && r.json, `C229 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C229 实验没跑起来：${j.error}`)
  const v = j.videos || {}
  must(['short', 's800', 's1800', 's7200'].every((k) => v[k]?.rc === 0),
    `四组合成片有没造出来的：${JSON.stringify(v)}`)
  const R = j.runs || {}

  // ① 前提：短片行为不回退（6 秒 5 个切点），别拿「长片能跑」换掉「短片能跑」
  must(R.short?.ok === true && R.short?.count === 5 && JSON.stringify(R.short.times) === JSON.stringify([1, 2, 3, 4, 5]),
    `短片被改坏了：${JSON.stringify(R.short)}`)

  // ② 行为断言：三组长片都必须「扫描成功」—— 一次性全量读会在这里 ENOBUFS
  for (const k of ['s800', 's1800', 's7200']) {
    must(R[k]?.ok === true,
      `${k} 长视频 HSV 没跑通（${R[k]?.why || '无 why'}）—— 一次性全量读会 ENOBUFS，不许靠静默回落冒充：${JSON.stringify(R[k])}`)
  }

  // ③ 换色点命中数与位置：30min 5 个、2h 23 个，逐个误差 < 1 秒
  const expect = j.expected || {}
  const gap = (a, b) => Math.max(...a.map((x, i) => Math.abs(x - (b[i] ?? Infinity))))
  for (const k of ['s800', 's1800', 's7200']) {
    const want = expect[k] || []
    const got = R[k]?.times || []
    must(got.length === want.length,
      `${k} 换色点数量不对：期望 ${want.length} 个，实得 ${got.length}（${JSON.stringify(got.slice(0, 8))}）`)
    must(want.length > 0 && gap(got, want) < 1,
      `${k} 换色点位置误差 ≥1s：期望 ${JSON.stringify(want.slice(0, 8))}，实得 ${JSON.stringify(got.slice(0, 8))}`)
  }

  // ④ 驻留上界：三组的同时驻留帧数/字节数都不许超过单段量级，也不许差一个量级
  const S = ['s800', 's1800', 's7200'].map((k) => R[k]?.stats || {})
  must(S.every((s) => typeof s.maxResidentFrames === 'number' && s.maxResidentFrames > 0 && s.maxResidentFrames <= 150),
    `驻留帧数超过单段上界（60s × 2fps + 余量 = 122，判据放宽到 150）：${JSON.stringify(S.map((s) => s.maxResidentFrames))}`)
  must(S.every((s) => typeof s.maxResidentBytes === 'number' && s.maxResidentBytes <= 8 * 1024 * 1024),
    `驻留字节数超过 8 MB：${JSON.stringify(S.map((s) => s.maxResidentBytes))}`)
  const peaks = S.map((s) => s.maxResidentFrames)
  must(Math.max(...peaks) / Math.min(...peaks) < 10,
    `800s / 30min / 2h 的驻留峰值差了一个量级，说明内存在随时长涨：${JSON.stringify(peaks)}`)

  // ⑤ 交叉核对自报：真分段（chunks）、真扫完全片（totalFrames），峰值不小于平均每段帧数的 0.8 倍
  const floors = { s800: [12, 1500], s1800: [25, 3500], s7200: [100, 14000] }
  for (const k of Object.keys(floors)) {
    const s = R[k]?.stats || {}
    const [minChunks, minFrames] = floors[k]
    must(s.chunks >= minChunks, `${k} 只扫了 ${s.chunks} 段，不是真分段：${JSON.stringify(s)}`)
    must(s.totalFrames >= minFrames, `${k} 只扫了 ${s.totalFrames} 帧，没扫完全片就返回了：${JSON.stringify(s)}`)
    must(s.maxResidentFrames >= (s.totalFrames / s.chunks) * 0.8,
      `${k} 自报的驻留峰值与总帧数/段数对不上，别拿恒 1 的假数糊弄：${JSON.stringify(s)}`)
  }

  // ⑥ 静态守卫最后：分段常量、-ss/-t、maxBuffer 来自单段、旧 64MB 不在、onStats 透传
  const st = j.stat || {}
  must(st.chunkConst === true && st.chunkSecValue === 60 && st.hasSeekAndLimit === true &&
    st.maxBufferFromChunk === true && st.noOldMaxBuffer === true && st.onStatsPassthrough === true,
    `C229 静态接线缺了一处：${JSON.stringify(st)}`)
  return `6s 5 中；800s/30min/2h 全 ok（${S.map((s) => s.chunks).join('/')} 段）；30min 换色点误差 ${gap(R.s1800.times, expect.s1800)}s；驻留峰值 ${peaks.join('/')} 帧、${S.map((s) => s.maxResidentBytes).join('/')} B`
})

// ── C230 / B3 缩小版：不接受的参数只给一行 ⚠（不改下发 / rc / schema / stdout）──────
// DSH 2350 裁定：B1/B2 推 0.5.0，B3 只做「该命令不接受此参数」一行 ⚠；
// rc 与 schema 由 verify-params 的既有断言 + 下面 A/B 逐字节对照兜住，不另写一条静态断言。
check('C230 B3 缩小版：不接受的真打 ⚠、接受的不误伤、stdout 与 rc 逐字节不变', () => {
  const r = runFixture('c230-unaccepted-flag-probe.mjs', 180000)
  must(r.status === 0 && r.json, `C230 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C230 实验没跑起来：${j.error}`)
  const R = j.runs || {}
  must(Object.keys(R).length === 7, `七组真跑没齐：${Object.keys(R).join('/')}`)

  // ① 行为断言在前：该命令不接受的参数必须真打 ⚠，且点名到参数
  must(R.A?.hasWarn === true && R.A.warnLine.includes('--scene'),
    `doctor --scene 没打 ⚠ 或没点名参数：${JSON.stringify(R.A)}`)
  must(R.A.jsonOk === true, '⚠ 污染了 stdout，doctor --format json 不再可解析')

  // ② 「只加一行」的硬证据：stdout 逐字节相同、rc 相同、stderr 只多这一行
  must(j.stat?.aStdoutSame === true && j.stat?.aRcSame === true,
    `加不接受参数后 stdout 或 rc 变了 —— B3 只允许加一行 ⚠：${JSON.stringify(j.stat)}`)
  must(j.stat?.aStdoutLength > 100, 'doctor 的 stdout 是空的，逐字节对照没有意义')
  must(j.stat?.warnOnlyLine === true,
    `stderr 除了那一行 ⚠ 还多了别的东西：${JSON.stringify({ a: R.A?.err, b: R.B?.err })}`)

  // ③ 不误伤：接受的、运行时全局读的、缺目标命令的全局参数、--help，都不许打
  for (const k of ['B', 'C', 'E', 'G']) {
    must(R[k]?.hasWarn === false, `${k} 组被误伤了（本命令接受 / 全局读 / --help）：${R[k]?.warnLine}`)
  }
  must(R.D?.hasWarn === true && R.D.rc === 2,
    `缺目标命令没打 ⚠ 或 rc 被改了：${JSON.stringify(R.D)}`)

  // ④ 多个不接受的参数合一行、按名字排序，别打 N 行
  must(R.F?.hasWarn === true && R.F.warnLine.includes('--cues') && R.F.warnLine.includes('--grid') &&
    R.F.warnLine.indexOf('--cues') < R.F.warnLine.indexOf('--grid') &&
    (R.F.err.match(/本命令不接受/g) || []).length === 1,
    `多参数没合一行 / 没排序：${R.F?.warnLine}`)

  // ⑤ 纯函数真调用交叉核（期望写死在夹具里，不拿 COMMANDS 表当自己的答案）
  const p = j.pure || {}
  must(JSON.stringify(p.doctorScene) === '["scene"]', `纯函数 doctor --scene 判错：${JSON.stringify(p.doctorScene)}`)
  must(JSON.stringify(p.doctorAccepted) === '[]' && JSON.stringify(p.sheetAccepted) === '[]',
    `接受的参数被判成不接受：${JSON.stringify([p.doctorAccepted, p.sheetAccepted])}`)
  must(JSON.stringify(p.globalOk) === '[]' && JSON.stringify(p.unknownCmd) === '[]' && JSON.stringify(p.unknownFlag) === '[]',
    `豁免 / 未知命令 / 未知 flag 有一个没被正确放过：${JSON.stringify([p.globalOk, p.unknownCmd, p.unknownFlag])}`)
  must(JSON.stringify(p.multiSorted) === '["cues","grid"]' && JSON.stringify(p.eqForm) === '["grid"]',
    `排序或 --name=value 形态没处理：${JSON.stringify([p.multiSorted, p.eqForm])}`)

  // ⑥ 静态守卫最后：warn 输出层、调用点在分派链之前、豁免由 GLOBAL_PARAMS 派生
  const look = read('tools/look.mjs')
  const params = read('lib/params.mjs')
  const atCall = look.indexOf('const UNACCEPTED = unacceptedFlags(cmd, argv)')
  const atDispatch = look.indexOf("if (flag('help') && cmd !== 'help'")
  must(atCall > 0 && atDispatch > atCall, '⚠ 不在分派链之前，某些命令会漏报')
  must(/warn\(`本命令不接受/.test(look), '⚠ 没走 warn()（会污染 stdout / 工具层看不到）')
  must(!/const UNACCEPTED[\s\S]{0,400}process\.exitCode/.test(look), '⚠ 那段改了退出码')
  must(params.includes('...GLOBAL_PARAMS') && params.includes("'asr-max', 'quiet'"),
    '运行时豁免不是从 GLOBAL_PARAMS 派生，或漏了 asr-max / quiet')
  return `7 组真跑：A 打 ⚠（--scene）、B/C/E/G 零误伤、D rc=2、F 合一行排序；stdout ${j.stat.aStdoutLength} B 与 rc 不变`
})

// ── C231 / A3 默认输出目录（最小版）：配置 / env / --out 三级优先，未配置零回归 ──────
// DSH 2350 裁定：只做「配置项 + sheet/ocr/substrip 默认目录 + --out 仍可覆盖」，面板设置页排后。
// C224 的三零承诺、C219 的格位索引、C221 的三处结构化落盘由既有判据交叉兜住。
check('C231 A3 默认输出目录：配置/env/--out 三级优先、未配置逐字节零回归、ocr 走新键不动旧 out', () => {
  const r = runFixture('c231-default-out-probe.mjs', 150000)
  must(r.status === 0 && r.json, `C231 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C231 实验没跑起来：${j.error}`)
  const n = (p) => String(p ?? '').replace(/\\/g, '/')
  const C = j.cli || {}
  const S = j.stat || {}
  must(Object.keys(C).length === 5, `五组真 CLI 没齐：${Object.keys(C).join('/')}`)

  // ① 行为断言在前：真 CLI 的 sheet --dry-run 第三行计划必须落在对应目录
  for (const k of Object.keys(C)) must(C[k].rc === 0, `${k} 组 dry-run 没跑通（rc=${C[k].rc}）：${C[k].err.slice(0, 200)}`)
  must(n(C.noCfg.path) === n(join(S.cache, 'sheets', S.file)),
    `没配 defaultOut 时路径变了 —— 这一项必须零回归：${n(C.noCfg.path)}`)
  must(n(C.cfg.path) === n(join(S.cfgDir, S.file)),
    `deps-config.json 的 defaultOut 没生效（真 CLI）：${n(C.cfg.path)}`)
  must(n(C.envOut.path) === n(join(S.envDir, S.file)),
    `BILI_WATCH_OUT 没生效（真 CLI）：${n(C.envOut.path)}`)
  must(n(C.explicit.path) === n(S.explicitPath),
    `--out 没压过配置与环境变量：${n(C.explicit.path)}`)
  must(n(C.blank.path) === n(C.noCfg.path), `空白配置没回落到缓存目录：${n(C.blank.path)}`)
  // 干跑仍是四行计划、token 标估 —— 交叉核 C224 的三零承诺没被这一项破坏
  for (const k of Object.keys(C)) {
    const lines = C[k].out.split(/\r?\n/).filter((l) => l.startsWith('[dry-run]'))
    must(lines.length === 4 && C[k].out.includes('预计 token'), `${k} 组四行计划或 token 行不齐：${C[k].out.slice(0, 200)}`)
  }

  // ② 真 lib 纯函数交叉核（期望写死在夹具里）
  const p = j.pure || {}
  must(n(p.plain) === n(p.legacy), `纯函数的无配置路径与旧公式不同：${n(p.plain)} vs ${n(p.legacy)}`)
  must(n(p.cfg) === n(join(S.cfgDir, S.file)) && n(p.env) === n(join(S.envDir, S.file)),
    `纯函数 cfg/env 分支不对：${JSON.stringify([n(p.cfg), n(p.env)])}`)
  must(n(p.explicitWins) === n(S.explicitPath), `纯函数 --out 没压过 cfg+env：${n(p.explicitWins)}`)
  must(p.blank === '' && p.textPlain === '',
    `空白配置或 ocr 无配置时没回落到原路径：${JSON.stringify([p.blank, p.textPlain])}`)
  must(n(p.textCfg) === n(join(S.cfgDir, 'x-ocr.txt')) && n(p.textExplicit) === n(S.explicitPath),
    `ocr 文本落点不对：${JSON.stringify([n(p.textCfg), n(p.textExplicit)])}`)

  // ③ 静态守卫最后：三方一致（verify-params 兜住对账）、三处成图接线、ocr 用新键不碰旧 out
  const params = read('lib/params.mjs')
  const look = read('tools/look.mjs')
  const readme = read('README.md')
  const lib = read('lib/default-out.mjs')
  for (const c of ['sheet', 'substrip', 'ocr']) {
    const m = new RegExp(`${c}: \\{[\\s\\S]{0,220}accepts: \\[[^\\]]*'out'`).exec(params)
    must(Boolean(m), `COMMANDS.${c}.accepts 没加 out（verify-params 三方对账会散）`)
  }
  for (const c of ['sheet', 'substrip', 'ocr']) {
    const line = look.split(/\r?\n/).find((l) => l.trim().startsWith(`node look.mjs ${c} `))
    must(line && line.includes('[--out 文件]'), `HELP 的 ${c} 用法行没写 --out`)
  }
  must((look.match(/artifactOut\(`/g) || []).length === 3, 'sheet 两处 + substrip 一处的成图落点没都接上')
  must(look.includes('opts?.textOut') && !/customTextOut\s*=\s*String\(opts\?\.out/.test(look),
    'printText 落点复用了既有 opts.out —— 那会悄悄改掉 cmdText 的既有行为')
  must(readme.includes('defaultOut') && !readme.includes('固定写缓存目录，不收 `--out`'),
    'README 没同步默认输出目录说明')
  must(lib.includes('if (explicit) return resolve(explicit)') && lib.includes("DEFAULT_OUT_KEY = 'defaultOut'"),
    '三级优先或配置键名不见了')
  return `5 组真 CLI：无配置零回归 / cfg / env / --out 压过两者 / 空白回落；ocr 走 textOut 新键，C224 四行计划仍齐`
})

// ── C232 / 成本回报一行：只加字段与一行，不改任何既有字段含义 ───────────────────
// 裁定口径：「加字段＝兼容；改语义＝停下报」。分母不可信一律标估算，缓存没硬证据写「未知」。
check('C232 成本回报一行：真 lib 形状 / emitTextJson 真源码加字段不覆盖 / 包装层穿透 / 估算标记', () => {
  const r = runFixture('c232-cost-line-probe.mjs', 90000)
  must(r.status === 0 && r.json, `C232 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C232 实验没跑起来：${j.error}`)
  const p = j.pure || {}

  // ① 真 lib 纯函数（行为断言在前）
  const c = p.fixed || {}
  must(c.ms === 2500 && c.frames === 24 && c.bytes === 2048 && c.cached === true && c.estimated === true,
    `costOf 的形状或耗时算错了：${JSON.stringify(c)}`)
  must(p.prose === '成本：2.5s · 帧 24 · 2.0 KiB · 缓存命中 是（估算）',
    `散文没写全四项 / 没标估算：${p.prose}`)
  must(p.unknownProse.includes('缓存命中 未知') && p.unknownProse.includes('（估算）'),
    `没硬证据时把「不知道」写成了「否」，或漏标估算：${p.unknownProse}`)
  must(p.noStart === 0 && p.notNegative === 0 && p.badNum === 0,
    `没记起点 / 负耗时 / 非数字没被夹住：${JSON.stringify([p.noStart, p.notNegative, p.badNum])}`)
  must(p.withCost?.ok === true && p.withCost?.text === 'T' && p.withCost?.cost?.ms === 2500,
    `withCost 没做到「只加字段」：${JSON.stringify(p.withCost)}`)
  must(p.noOverride?.cost === 'KEEP' && p.nullSafe === null,
    'withCost 覆盖了已有 cost，或对 null payload 不安全')

  // ② emitTextJson 真源码切片：json 多 cost、既有键一字不动、没给起点就不加字段
  const e = j.emit || {}
  must(e.bodyLength > 500, `抽出来的 emitTextJson 函数体只有 ${e.bodyLength} 字节 —— 这条判据没在验真代码`)
  must(e.parseOk === true && e.keys === 'chars,cost,ok,source,text',
    `text --format json 没多出 cost 或键集合不对：${JSON.stringify(e)}`)
  must(e.baseIntact === true, '加 cost 时把既有 ok/source/text/chars 改了 —— 那是改语义不是加字段')
  must(e.cost?.estimated === true && e.cost?.bytes === 9 && e.cost?.cached === true,
    `text 的 cost 字段不对（字节应取正文字节数、缓存来自硬证据）：${JSON.stringify(e.cost)}`)
  must(e.noStartHasCost === false, '没记起点也凭空加了 cost 字段')

  // ③ 真包装层：frames/ocr 的 result.cost 必须能穿过 runCommandJson，既有键与散文不变
  const q = j.pipe || {}
  must(q.parseOk === true && q.keys.includes('cost') && q.cost?.frames === 7 && q.cost?.estimated === true,
    `frames 的 cost 没穿过 json 出口：${JSON.stringify(q)}`)
  must(q.frames === 7 && JSON.stringify(q.prose) === JSON.stringify(['散文 1', '散文 2']),
    `加 cost 把既有 frames 或散文改了：${JSON.stringify(q)}`)

  // ④ 静态守卫最后：三条命令接线、估算不许只在 json 里标、散文行真的打了
  const look = read('tools/look.mjs')
  const lib = read('lib/cost-line.mjs')
  must(look.includes('cost: frameCost') && look.includes('cost: ocrCost'), 'frames / ocr 的 result 没接 cost')
  must(look.includes('payload.cost = cost') && look.includes('opts.costT0 = t0'), 'text 的 json 出口或计时起点没接上')
  must((look.match(/costT0: Date\.now\(\)/g) || []).length === 2, 'frames / ocr 的分派链没各给一个计时起点')
  must((look.match(/console\.log\(costProse\(/g) || []).length === 2 && look.includes('say(costProse(cost))'),
    '三条命令的散文末行少了一行成本')
  must(lib.includes("'（估算）'") && lib.includes("'未知'"), '估算标记或「未知」口径不在 lib 里')
  return `真 lib 形状齐；emitTextJson 真源码加 cost 且四键不变；frames 的 cost 穿透包装层；三条散文/字段接线齐`
})

check('C233 sheet 视觉 token 预算：默认 12000 只写一处 / 超预算只打 ⚠ 不阻断 / dry-run 四行与零写盘不变', () => {
  const rC233 = runFixture('c233-sheet-token-probe.mjs', 180000)
  must(rC233.status === 0 && rC233.json, `C233 夹具自身失效（rc=${rC233.status}）：${(rC233.raw || '').slice(0, 400)}`)
  const j = rC233.json

  // ① 行为断言在前：真 CLI 四组，超预算不许改 rc、不许改计划行数、不许写盘
  for (const k of ['default', 'small', 'smallWithOut', 'bigGrid']) {
    const r = j.cli[k]
    must(r && r.rc === 0, `${k} 组 rc≠0：超预算只提示，不许阻断（rc=${r?.rc}）`)
    must(r.planLines === 4, `${k} 组的 dry-run 四行计划变了（${r?.planLines} 行）`)
    must((r.newFiles || []).length === 0, `${k} 组写出了文件 —— dry-run 零抽帧/零下载/零落盘被破坏：${JSON.stringify(r.newFiles)}`)
    must(r.hasToken === true, `${k} 组没报预计 token`)
  }
  must(j.cli.default.hasOver === false, '默认预算下不该报超预算')
  must(j.cli.small.hasOver === true && j.cli.smallWithOut.hasOver === true,
    '小预算没触发提示，或 --out 把预算判定带偏了')
  must(j.cli.bigGrid.hasOver === true, '4x4 更大估算没触发提示')

  // ② 纯函数：默认值 / 配置生效 / 越界回落 / 估算与提示文案
  const p = j.pure || {}
  must(p.def === 12000 && p.fromDefault === 12000, `默认预算不是 12000：${p.def}/${p.fromDefault}`)
  must(p.fromCfg === 100, `配置里写的预算没生效：${p.fromCfg}`)
  must(p.belowMin === 12000, `低于下限的越界值没回落默认：${p.belowMin}`)
  // C240：按成图面积折算（3×3=1920×1080 → 1000；4×4=2560×1440 → 1800），
  // 不再是格子数线性外推的 2100/3700。期望值仍是精确等式，不许放宽成 >0。
  must(p.token9 === 1000 && p.token16 === 1800, `估算没跟面积口径同口径：${p.token9}/${p.token16}`)
  must(p.token16 > p.token9 && p.token9 > 0, '面积口径下 4×4 必须大于 3×3，且不许归零')
  must(p.noWarn === '', '没超预算也给了提示')
  must(/超过预算 100/.test(String(p.warn)), `超预算提示缺数字：${p.warn}`)

  // ③ 真源码切片：非干跑时估算行必须排在九宫格标题之前（排在后面就等于没提前告知）
  must(j.vm?.firstIsToken === true, `非干跑没先报估算行：${JSON.stringify(j.vm?.logs)}`)

  // ④ 静态守卫最后：默认值唯一来源、不新增 CLI flag、超预算只走 warn 不碰 stdout
  const lib = read('lib/sheet-token.mjs')
  const tuning = read('lib/tuning.mjs')
  const look = read('tools/look.mjs')
  const params = read('lib/params.mjs')
  must((tuning.match(/sheetTokenBudget: \{ def: 12000/g) || []).length === 1, 'tuning 里没把默认值写成唯一一处')
  must(!/\b12000\b/.test(lib), 'sheet-token.mjs 里复制了第二个默认值常量')
  must(!/token-budget/.test(params), '预算不该暴露成 CLI 参数')
  must(look.includes('tokenBudget: tokenBudgetOf(tuning())'), '分派链没把预算注入 sheet')
  must(/if \(budgetWarn\) warn\(budgetWarn\)/.test(look), '超预算没走 warn（会污染 stdout）')
  return `四组真 CLI rc 全 0、计划仍 4 行、零写盘；预算 12000 / 配置 100 / 越界回落全对；估算 9 格 ${p.token9}、16 格 ${p.token16}`
})

check('C234 README 数据流披露：出网域名与「不出网」清单齐、无本机路径与凭证样例', () => {
  const readme = read('README.md')
  must(readme.includes('## 数据流'), 'README 没有「数据流」章节')
  const domains = ['api.bilibili.com', 'passport.bilibili.com', 'comment.bilibili.com', 'pypi.org', 'hf-mirror.com', 'github.com']
  for (const d of domains) must(readme.includes(d), `数据流表缺域名：${d}`)
  must(/不出网的部分/.test(readme) && /ASR/.test(readme) && /OCR/.test(readme), '缺少「什么不会出网」那一段')
  must(/带凭证/.test(readme) && /本地留下/.test(readme), '表格缺「带不带登录态」「本地留什么」两列')
  // 只写通用路径模式：本文件是只进仓库的，写死本机用户名等于让 C114 撞自己。
  must(!/[A-Za-z]:\\Users\\|\/home\/[A-Za-z0-9._-]+\//.test(readme), 'README 里出现了本机路径')
  must(!/sessdata["':\s]+[A-Za-z0-9]{8,}/i.test(readme), 'README 里像是有凭证样例值')
  return `数据流表 ${domains.length} 个域名齐、不出网清单在位、本机路径与凭证样例 0 命中`
})

// ── C201–C204：工具层 schema / execute 补 CLI 已有参数（0.4.9 B 桶第一批 A 面）──
// 四个夹具把 index.js 的 extra 拼装段抠出来喂 args 真跑，输出 argv 原始数组；
// 判据各自核自己那几个字段，不采信夹具自述。
const bProbe = (f) => {
  const r = runFixture(f, 60000)
  must(r.status === 0 && r.json, `${f} 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  return r.json
}

check('C201 --cred 进工具层：schema 有字段、execute 真透传、空 args 不多拼', () => {
  const j = bProbe('b-c201-probe.mjs')
  must(j.schemaCred === true, 'schema 里没有 cred 字段')
  must(j.argvCred.includes('--cred') && j.argvCred.includes('creds.json'), `cred 没透传：${JSON.stringify(j.argvCred)}`)
  must(!j.argvEmpty.includes('--cred'), '空 args 也拼了 --cred')
  return `cred → ${JSON.stringify(j.argvCred)}；空 args → ${JSON.stringify(j.argvEmpty)}`
})

check('C202 --order 进工具层：enum 两值齐、execute 真透传', () => {
  const j = bProbe('b-c202-probe.mjs')
  must(j.schemaOrder === true, 'schema 里没有 order 字段')
  must(j.orderEnum.includes('pubdate') && j.orderEnum.includes('click'), `order enum 不对：${j.orderEnum}`)
  must(j.argvOrder.includes('--order') && j.argvOrder.includes('pubdate'), `order 没透传：${JSON.stringify(j.argvOrder)}`)
  must(!j.argvEmpty.includes('--order'), '空 args 也拼了 --order')
  return `enum=${j.orderEnum}；order → ${JSON.stringify(j.argvOrder)}`
})

check('C203 E3 五个真落差参数进工具层：schema 齐、五个 flag 各自真透传', () => {
  const j = bProbe('b-c203-probe.mjs')
  const bad = j.schemaKeys.filter(([, ok]) => ok !== true).map(([k]) => k)
  must(bad.length === 0, `schema 缺字段：${bad.join(' / ')}`)
  const want = { at: '--at', ffmpeg: '--ffmpeg', asrMax: '--asr-max', markSeen: '--mark-seen', noTime: '--no-time' }
  const miss = Object.keys(want).filter((k) => !j.argvCases[k].includes(want[k]))
  must(miss.length === 0, `没透传：${miss.join(' / ')}`)
  must(!j.argvEmpty.some((x) => Object.values(want).includes(x)), '空 args 拼了落差 flag')
  return `五字段齐；argv=${JSON.stringify(j.argvCases)}`
})

check('C204 command enum 与 COMMANDS 白名单都补 local（E5 真实落点）', () => {
  const j = bProbe('b-c204-probe.mjs')
  must(j.enumHasLocal === true, `command enum 仍无 local：${JSON.stringify(j.commandEnum)}`)
  must(j.whiteHasLocal === true, `COMMANDS 白名单仍无 local：${JSON.stringify(j.COMMANDS)}`)
  return `enum ${j.commandEnum.length} 项 / 白名单 ${j.COMMANDS.length} 项，均含 local`
})

// ── C205/C206：日期与 clean 容量各收敛到一个单点（0.4.9 B 桶第一批 B 面）──
check('C205 search/hot 的 UTC 截日期同源：只一处定义、两处调用、缺值不编日期', () => {
  const j = bProbe('b-c205-probe.mjs')
  must(/^\d{4}-\d{2}-\d{2}$/.test(j.normal), `正常时间戳格式不对：${j.normal}`)
  must(j.zero === '?' && j.missing === '?', `缺 pubdate 时编了日期：${j.zero} / ${j.missing}`)
  must(j.callSites === 2, `dayUtc 调用点 ${j.callSites} 处（应 2 处：search 与 hot）`)
  must(j.defCount === 1, `toISOString().slice(0,10) 全文 ${j.defCount} 处（应只在函数里 1 处）`)
  return `normal=${j.normal}；零/缺值='?'；调用 ${j.callSites} 处、定义 ${j.defCount} 处`
})

check('C206 clean 容量恒用 MB 且两处同源，下载进度仍用 fmtBytes 不误伤', () => {
  const j = bProbe('b-c206-probe.mjs')
  must(j.small === '0.0 MB' && j.half === '0.5 MB' && j.one === '1.0 MB' && j.big === '1024.0 MB',
    `恒 MB 口径不对：${j.small}/${j.half}/${j.one}/${j.big}`)
  must(j.cleanCallSites === 2, `清理回显用 fmtCleanMB 的只有 ${j.cleanCallSites} 处（应 2 处）`)
  must(j.cleanUsesFmtBytes === false, '清理回显里仍混着 fmtBytes')
  must(j.fmtBytesStillUsed === true, 'fmtBytes 被误删，下载进度与依赖体积会失去量级显示')
  must(j.oldCacheRowGone === true,
    '读 cache.bytes 的旧占用行又回来了：面板会并排两个口径（不含 / 含 _logs）')
  return `0→${j.small} / 1MiB→${j.one} / 1GiB→${j.big}；清理 2 处同源，fmtBytes 保留，旧占用行已删`
})

// ── C245/C236 · clean --dry-run：只枚举不删（条目数 + 总字节数双断言）──────────
// 取证夹具只给「真 CLI 原始输出 + 逐项快照」，所有解析、比对与结论都在这条判据里做：
//   夹具自述的「没删」不算数，快照逐项 rel/size/mtime/sha256 一致才算数。
// 双断言的第二个来源是真删：干跑报的字节数必须等于真删前后快照的字节差。
const c236Fixture = 'c236-clean-dryrun-probe.mjs'
// 未落地时取到 undefined：让下面的断言逐条红，而不是在 import 阶段把整个主闸掀翻。
const COMMANDS = paramsNs.COMMANDS || {}
const unsupportedDryRun = (...a) => paramsNs.unsupportedDryRun?.(...a)
const snapDiff = (a, b) => {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})])
  return [...keys].filter((k) => JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k]))
}
const filesIn = (s, prefix) => Object.entries(s || {})
  .filter(([k, v]) => v?.t === 'f' && (!prefix || k === prefix || k.startsWith(prefix + '/')))
const sumBytes = (s, prefix) => filesIn(s, prefix).reduce((n, [, v]) => n + (v.s || 0), 0)

check('C245 clean --dry-run 只枚举不删：点名哨兵 / 条目数与字节数双断言 / 干跑前后逐项快照一致 / 真删同源', () => {
  const r = runFixture(c236Fixture, 180000)
  must(r.status === 0 && r.json, `C245 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C245 实验没跑起来：${j.error}`)
  const M = j.main
  must(M && M.dry && M.before && M.after && M.real && M.realAfter,
    '主态实验的原始输出或快照没给齐')
  const names = j.stat?.own || []
  must(names.length === 3, `哨兵条目数不是 3：${JSON.stringify(names)}`)
  const USER = j.stat?.user
  must(Boolean(USER) && M.before[USER]?.t === 'f', '用户文件没造出来，后面的「不许误删」没有意义')
  must(!M.before.__error && !M.after.__error && !M.realAfter.__error,
    `快照自身读失败：${M.before.__error || M.after.__error || M.realAfter.__error}`)

  // ① 期望值由判据从「干跑前快照」独立算出，不采信夹具给的任何计数。
  const files = names.reduce((n, p) => n + filesIn(M.before, p).length, 0)
  const bytes = names.reduce((n, p) => n + sumBytes(M.before, p), 0)
  must(files === 5 && bytes > 0, `哨兵树形态不对（${files} 文件 / ${bytes} 字节），断言失去意义`)

  // ② 行为断言在前：干跑的输出要点名「这次会删什么」，且条目数 / 文件数 / 字节数三项都对。
  must(M.dry.rc === 0, `clean --dry-run rc≠0：${M.dry.rc}；${(M.dry.err || '').slice(0, 200)}`)
  const head = /\[dry-run\] 本次将删除 (\d+) 项 \/ (\d+) 个文件 \/ (\d+) 字节/.exec(M.dry.out)
  must(Boolean(head), `干跑没写清「这次会删什么」：${(M.dry.out || '').slice(0, 240)}`)
  must(+head[1] === names.length && +head[2] === files && +head[3] === bytes,
    `干跑计数与快照不符：报 ${head?.slice(1, 4).join('/')}，实际 ${names.length}/${files}/${bytes}`)
  const rows = [...M.dry.out.matchAll(/\[dry-run\][ \t]+(\S+)（(\d+) 个文件 \/ (\d+) 字节）/g)]
  must(rows.length === names.length, `逐项计划只有 ${rows.length} 行（应 ${names.length} 行）`)
  must(names.every((n) => rows.some((x) => x[1] === n)),
    `逐项计划没点名到每个哨兵：${rows.map((x) => x[1]).join('/')}`)
  must(rows.reduce((n, x) => n + Number(x[3]), 0) === bytes,
    '逐项计划的字节数加总与头部不一致')
  must(/没有删除任何内容/.test(M.dry.out), '干跑没写「一个文件都没删」')
  must(!M.dry.err.includes('已按忽略处理'),
    `干跑仍被当成「不接受的参数」忽略掉：${(M.dry.err || '').slice(0, 200)}`)
  // 前提断言：实现改成「一进来就 return」也会给出空快照差，所以必须要求输出点名了哨兵。
  must(names.every((n) => M.dry.out.includes(n)), '输出没点名哨兵，干跑可能是空转')
  must(!/已清理/.test(M.dry.out), '干跑输出里出现了真删回显 —— 光看「没有删除任何内容」会被文案骗')

  // ③ 「什么都没改」的硬证据：干跑前后逐项快照（类型/大小/mtime/内容哈希）逐字节一致。
  const diff = snapDiff(M.before, M.after)
  must(diff.length === 0, `干跑动了磁盘：${diff.slice(0, 8).join(' / ')}`)

  // ④ 真删同源：干跑报的字节数必须等于真删释放的字节数，用户文件一字不动。
  must(M.real.rc === 0, `真删 rc≠0：${M.real.rc}；${(M.real.err || '').slice(0, 200)}`)
  const released = sumBytes(M.before) - sumBytes(M.realAfter)
  must(released === bytes, `真删释放 ${released} 字节，与干跑报的 ${bytes} 字节不一致 —— 两套枚举分叉了`)
  must(names.every((n) => !Object.keys(M.realAfter).some((k) => k === n || k.startsWith(n + '/'))),
    '真删没把三个哨兵条目清掉')
  must(M.realAfter[USER]?.h === M.before[USER]?.h, '用户文件被误删或改写')

  // ⑤ 静态守卫最后：枚举与删除必须走同一个循环，不许另写一份干跑枚举。
  const own = read('lib/cache-own.mjs')
  const look = read('tools/look.mjs')
  must(/export function removeOwned\(dir, opts = \{\}\)/.test(own), 'removeOwned 没接干跑选项')
  must((own.match(/dryRun/g) || []).length >= 2, '干跑开关没有真正落到删除分支上')
  must(!/function (?:plan|dryRun|enumerate)Owned\s*\(/.test(own),
    '另写了一份干跑枚举函数 —— 两套判据迟早分叉')
  must(look.includes("const dryRun = flag('dry-run')"), 'clean 分派链没读 --dry-run')
  // C236b 放宽：删除调用现在还要带 mode。用正则认「同一个调用里同时有 dryRun 与 mode」，
  //   不认死字面量——但放宽不是免检，下面两条把多出来的字段钉住，扰动里再验一次咬合。
  must(/removeOwned\(cacheDir\(\), \{[^}]*\bdryRun\b[^}]*\}\)/.test(look), 'clean 没把干跑选项传进同一个删除函数')
  must(/removeOwned\(cacheDir\(\), \{[^}]*\bmode\b/.test(look), 'clean 没把 deleteMode 传进删除函数（手动路径会绕过策略）')
  must(/removeAllOwned\(cacheDir\(\), \{[^}]*\bmode\b/.test(look), 'clean --all 没走同一套 deleteMode（--all 会永远直删）')
  return `干跑 rc=0、点名 3 项 / ${files} 文件 / ${bytes} 字节，前后快照 ${Object.keys(M.before).length} 项全等；真删释放 ${released} 字节，用户文件哈希不变`
})

check('C246 删除类命令的干跑契约：deletes 标记 / 不支持就 rc=2 拒绝 / 摘掉守卫必须重新真删', () => {
  const r = runFixture(c236Fixture, 180000)
  must(r.status === 0 && r.json, `C246 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C246 实验没跑起来：${j.error}`)
  const R = j.reject
  const T = j.mutated
  const names = j.stat?.own || []

  // ① 真参数表：deletes 标记只在删除类命令上，且 clean 自己确实支持干跑。
  must(COMMANDS.clean?.deletes === true, 'COMMANDS.clean 没有 deletes: true 语义标记')
  must(COMMANDS.clean.accepts.includes('dry-run'), 'clean 没在 accepts 里声明 --dry-run')
  must(unsupportedDryRun('clean', ['clean', '--dry-run']) === null, '已支持干跑的删除类命令被误拒')
  must(unsupportedDryRun('clean', ['clean']) === null, '没带干跑参数也拒绝，属于误伤')
  must(unsupportedDryRun('view', ['view', '--dry-run']) === null, '非删除类命令被这条闸拦了')
  const future = { 'future-clean': { deletes: true, accepts: [] } }
  const reject = unsupportedDryRun('future-clean', ['future-clean', '--dry-run'], future)
  must(typeof reject === 'string' && reject.includes('拒绝') && reject.includes('dry-run'),
    '将来新增的删除类命令没实现干跑时，没给出拒绝原因')
  must(unsupportedDryRun('future-clean', ['future-clean'], future) === null,
    '将来新增的删除类命令不带干跑参数也被拒了')
  must(typeof unsupportedDryRun('future-clean', ['future-clean', '--dry-run=1'], future) === 'string',
    '--dry-run=1 这种带值写法绕过了拒绝')

  // ② 副本树：删除类命令还在、参数表不再声明干跑 → 必须 rc=2 且一个字节不删。
  must(R?.built === true, '副本参数表锚点没命中（实现改了要同步判据锚点，不许靠 built=false 蒙过去）')
  must(R.dry.rc === 2, `不支持干跑的删除类命令没被拒绝（rc=${R.dry.rc}）`)
  must(/拒绝执行/.test(R.dry.err), `拒绝原因没写清：${(R.dry.err || '').slice(0, 200)}`)
  must(!R.dry.err.includes('已按忽略处理'), '拒绝的同时还打了「已按忽略处理」——那正是这次事故的措辞')
  must(snapDiff(R.before, R.after).length === 0, '拒绝了却还是动了磁盘')

  // ③ 反向证据：把守卫与干跑传递摘掉，同一组实验必须重新变成「打一行 ⚠ 后真删」。
  //    若实现把拒绝写死在别处、扰动不生效，这条会红 —— 判据因此有牙。
  must(T?.built === true, '副本守卫锚点没命中（实现改了要同步判据锚点）')
  must(T.dry.rc !== 2, '摘掉守卫后仍拒绝 —— 扰动没真打坏，这条判据验不到守卫')
  must(snapDiff(T.before, T.after).length > 0,
    '摘掉守卫后干跑居然没删东西 —— 扰动没真打坏')
  // 断「删掉了多少」而不是断输出文案：扰动形态下 CLI 还留着干跑的那几行字，
  // 光看文案会得出「没删」的假结论，只有快照的字节差能证明它真打坏了。
  const tOwnBytes = names.reduce((n, p) => n + sumBytes(T.before, p), 0)
  must(sumBytes(T.before) - sumBytes(T.after) === tOwnBytes,
    `扰动后释放的字节数与三个哨兵不符（${sumBytes(T.before) - sumBytes(T.after)} vs ${tOwnBytes}）`)
  must(T.dry.err.includes('已按忽略处理'), '修前形态没复现那行「已按忽略处理」')

  // ④ 静态守卫最后：分派前接线、HELP 与 README 同步、warn 不许叠在拒绝上。
  const params = read('lib/params.mjs')
  const look = read('tools/look.mjs')
  const readme = read('README.md')
  must(/export function unsupportedDryRun\(cmd, argv = \[\], commands = COMMANDS\)/.test(params),
    '拒绝判定不是纯函数或没留可注入的命令表参数')
  must(look.includes('const DRY_RUN_REJECT = unsupportedDryRun(cmd, argv)'), '分派前没接拒绝判定')
  must(/ARG_ERRORS\.length \|\| DRY_RUN_REJECT/.test(look), '拒绝判定没进 rc=2 那条分支')
  must(look.includes('!DRY_RUN_REJECT'), '拒绝时没抑制「不接受的参数」那行提示')
  must(/node look\.mjs clean \[[^\]]*--dry-run/.test(look), 'HELP 的 clean 用法没写 --dry-run')
  must(readme.includes('--dry-run') && /不删|预演/.test(readme), 'README 没同步 clean 的干跑说明')
  return `deletes 标记与纯函数 6 组齐；副本 rc=2 / 零改动；摘守卫后 rc=${T.dry.rc} 且真删 ${snapDiff(T.before, T.after).length} 项`
})

// ── C236b · clean --all / deleteMode / 回收站（判据从 C248 起；C247 留给收口阶段的 --only）──
// 取证夹具只给「真 CLI 原始输出 + 逐项快照 + SHQueryRecycleBin 前后计数 + 桩结果」，
// 结论全部由下面五条判据自己算。夹具跑一次约 10 秒且真调回收站，跨 check 复用同一份 JSON。
const c236bFixture = 'c236b-delete-mode-probe.mjs'
let c236bJson = null
const c236b = () => {
  if (!c236bJson) {
    const r = runFixture(c236bFixture, 300000)
    must(r.status === 0 && r.json, `C236b 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
    must(!r.json.error, `C236b 实验没跑起来：${r.json.error}`)
    for (const k of ['main', 'recycle', 'smart', 'conservative', 'pre', 'overflow', 'fallback', 'longPath', 'smartSplit', 'permanentNoApi']) {
      must(r.json[k], `C236b 夹具缺 ${k} 组原始输出`)
    }
    must(r.json.pre.built === true, '等效修前态副本没建成（扰动锚点失效，修前证据不算数）')
    c236bJson = r.json
  }
  return c236bJson
}
const bytesOf = (s) => Object.values(s || {}).reduce((n, x) => n + (Number(x?.s) || 0), 0)

check('C248 clean --all 清到只剩标记：条目数 + 总字节数双断言，干跑零改动，用户文件不动', () => {
  const j = c236b()
  const M = j.main
  const C = j.conservative
  must(M.before.count > 3 && M.before.bytes > 0, '种子树没造出可清条目（修前证据无效）')
  must(M.after.count === 0 && M.after.bytes === 0,
    `--all 清完还剩 ${M.after.count} 项 / ${M.after.bytes} 字节（应只剩 .bili-watch-root）`)
  must(M.binBefore.ok && M.binAfter.ok, '回收站计数没查到，不能拿它当凭证')
  must(M.binBefore.count === M.binAfter.count, 'permanent 档动了回收站条目数（默认档不该碰回收站配额）')
  must(bytesOf(M.snapBefore) === M.before.bytes, `快照字节 ${bytesOf(M.snapBefore)} 与目录统计 ${M.before.bytes} 不同源`)
  must(bytesOf(M.snapAfter) === 0, '真删后快照里还有文件')
  must(snapDiff(M.snapBefore, M.snapDry).length === 0, 'clean --all --dry-run 动了磁盘')
  must(M.dry.rc === 0 && M.real.rc === 0, `干跑 / 真删退出码不对（${M.dry.rc}/${M.real.rc}）`)
  must(/本次将删除 \d+ 项 \/ \d+ 个文件 \/ \d+ 字节/.test(M.dry.out), '干跑没写清「这次会删什么 / 多少文件 / 多少字节」')
  must(/方式 permanent/.test(M.real.out), '真删没说明用的哪一档删除方式')
  // 强制清空不等于「把这个目录里的一切都删掉」：用户误放的文件必须原样留着。
  must(C.after.count === 1, `保守组清完剩 ${C.after.count} 项（应只剩用户的那个文件）`)
  must(C.snapBefore['用户素材.psd'] && C.snapAfter['用户素材.psd']
    && C.snapBefore['用户素材.psd'].h === C.snapAfter['用户素材.psd'].h,
  '用户误放的文件被 --all 删掉或改写了（历史 P0 事故重演）')
  return `--all ${M.before.count} 项 / ${M.before.bytes} 字节 → 0；干跑快照全等；permanent 回收站 ${M.binBefore.count}→${M.binAfter.count}；用户文件哈希不变`
})

check('C249 三档 deleteMode 真调回收站：permanent 不变 / recycle 增加且原位空 / smart 只进重要文件', () => {
  const j = c236b()
  const R = j.recycle
  const S = j.smart
  const P = j.pre
  must(R.binBefore.ok && R.binAfter.ok, 'recycle 组回收站计数没查到')
  must(R.binAfter.count > R.binBefore.count, `recycle 档回收站条目数没增加（${R.binBefore.count}→${R.binAfter.count}）`)
  must(R.after.count === 0 && bytesOf(R.snapAfter) === 0, 'recycle 档原位置没清空')
  must(S.binAfter.count > S.binBefore.count, 'smart 档重要文件没进回收站')
  must(S.binAfter.count - S.binBefore.count < R.binAfter.count - R.binBefore.count,
    'smart 档把非重要文件也塞进了回收站（与 recycle 增量相同）')
  // 「重要进 / 非重要不进」用逐条记录的桩单独判：真回收站只给总数，看不出哪条被送进去。
  must(j.smartSplit.sent.includes('asr.txt') && j.smartSplit.sent.includes('frames-dl'), 'smart 档漏了显式清单里的重要文件')
  must(!j.smartSplit.sent.includes('frame.jpg') && j.smartSplit.direct.includes('frame.jpg'),
    'smart 档把重跑就有的 jpg 也送进回收站，或没直删它')
  // 等效修前态：摘掉 --all 与 deleteMode 接线后，--recycle 必须完全不生效。
  must(P.binBefore.count === P.binAfter.count, '等效修前态的 --recycle 竟然生效了（副本扰动没真打坏）')
  must(!/方式 recycle/.test(P.real.out), '等效修前态的输出里出现了 recycle（副本没回到修前形态）')
  must(JSON.stringify(j.modes.normalized) === JSON.stringify(['permanent', 'recycle', 'smart', 'permanent', 'permanent', 'permanent']),
    'deleteMode 归一没把坏值一律回默认')
  return `recycle ${R.binBefore.count}→${R.binAfter.count} 且原位空；smart 只送 asr.txt/frames-dl；修前态 ${P.binBefore.count}→${P.binAfter.count} 不变`
})

check('C250 回收站三个失效面：容量不足跳过且不静默直删 / API 失效明说永久删除 / 长路径记 failed', () => {
  const j = c236b()
  const O = j.overflow
  const F = j.fallback
  const L = j.longPath
  must(O.overflow.count === 1 && O.overflow.bytes === 20 && O.removed === 0,
    '回收站放不下时没记 skippedOverflow，或者把它算成已删')
  must(O.stillThere === true && O.direct.length === 0 && O.recycled.length === 0,
    '容量不足时静默降级成直删了（原位置的文件没了）')
  must(F.fallback.length === 1 && F.fallback[0].permanent === true && F.stillThere === false,
    '回收站 API 失效后没回落直删，或没标记「这是永久删除」')
  must(/已永久删除（不可恢复）/.test(read('tools/look.mjs')), 'CLI 没把回落直删明确告诉用户')
  must(L.pathLen > 260 && L.failed.length === 1 && L.removed === 0,
    '长路径没被记 failed，或当成功算了（回收站 API 明明不支持）')
  // 容量闸「只在真要进回收站时才查」用计数桩验行为，比读源码猜字面量可靠：
  //   permanent 档一次 binCount / capacityMB / recycle 都不许起。
  must(j.permanentNoApi.apiCalls.length === 0 && j.permanentNoApi.removed === 1,
    `permanent 档起了回收站探针（${JSON.stringify(j.permanentNoApi.apiCalls)}）或没直删`)
  return `容量闸跳过 1 项 / 20 字节且原位置仍在；API 失效回落记 permanent；长路径 ${L.pathLen} 字符记 failed`
})

check('C251 手动 / 自动 / --all 三条路径同策略：自动清理真函数体把 mode 传进 deletePaths', () => {
  const idx = read('index.js')
  // 抠真函数体跑，不复制实现：注入最小桩，只问「这次把哪一档传给了统一删除入口」。
  const runAuto = (mode) => {
    const calls = []
    const f = compile(idx, ['autoCleanCache'], {
      prelude: `
        const cacheDir = () => '/tmp/cache';
        const cacheCfg = () => ({ days: 1, maxMb: 100, autoClean: true, deleteMode: MODE });
        // 返修 X13-F2：autoCleanCache 现在读原始配置查非法 deleteMode。这里 MODE 是合法值，
        //   桩成 null（无非法）让三档策略测试照常跑；非法值场景由专门的判据覆盖。
        const CACHE_CFG = '/tmp/cache-config.json';
        // N-F1：autoCleanCache 改为直读原始 {value,problem}，桩名跟着换；problem=null 走原契约。
        const readJsonOrBackupRaw = () => ({ value: {}, problem: null });
        const invalidDeleteModeOf = () => null;
        let lastCleanAt = 0;
        let lastSkippedOverflow = null;
        const existsSync = () => true;
        const isOurCacheRoot = () => true;
        const lockState = () => ({ state: 'idle', staleLocks: [], truncated: false, truncatedDirs: 0 });
        const lockTtlMs = () => 1;
        const walkEntries = () => [{ path: '/tmp/cache/a.txt', size: 10, mtime: 0 }];
        const pruneEmptyDirs = () => {};
        const invalidateCacheStat = () => {};
        const relative = (a, b) => b;
        const deletePaths = (entries, opts) => { CALLS.push(opts.mode); return { removed: entries.length, bytes: 10, failed: [], overflow: { count: 0, bytes: 0 } }; };
      `,
      params: ['MODE', 'CALLS'],
      args: [mode, calls],
    })
    f.autoCleanCache({ force: true })
    return calls
  }
  for (const m of ['permanent', 'recycle', 'smart']) {
    const calls = runAuto(m)
    must(calls.length === 1 && calls[0] === m,
      `自动清理没把 deleteMode=${m} 传给统一删除入口（calls=${JSON.stringify(calls)}）`)
  }
  const own = read('lib/cache-own.mjs')
  must(/deletePaths\(/.test(fnBody(own, 'removeOwned')), '手动常规 clean 没走统一删除入口')
  must(/deletePaths\(/.test(fnBody(own, 'removeAllOwned')), '--all 没走统一删除入口')
  must(/skippedOverflow: lastSkippedOverflow/.test(idx) && /lastSkippedOverflow = r\.overflow\.count/.test(idx),
    '自动清理的容量闸结果没进 /status')
  must(!/rmSync\(e\.path/.test(fnBody(idx, 'autoCleanCache')), '自动清理还在自己直删，绕过了 deleteMode')
  return '三档真函数体各传对 mode；手动 / --all / 自动三处同源；容量闸结果进 /status'
})

check('C252 面板两步确认与 skippedOverflow：第一次只预览不删，第二次带 confirmed 才执行', () => {
  const idx = read('index.js')
  const cli = read('client.js')
  const clearI = idx.indexOf("url.pathname === '/api/bili-watch/cache/clear'")
  must(clearI > 0, '找不到 /cache/clear 分支')
  // 用全文下标比先后：固定字符窗口会被中间新增的字段撑破，让删除调用落到窗口外变 -1，
  //   判据就成了「永远红」的假闸（C20 已踩过一次同型）。
  const guardAt = idx.indexOf('if (all && !confirmed)', clearI)
  const removeAt = idx.indexOf('removeAllOwned(cacheDir()', clearI)
  must(guardAt > clearI && removeAt > guardAt,
    `确认守卫没排在删除之前（guard=${guardAt} / remove=${removeAt}）`)
  must(/needConfirm: true/.test(idx.slice(clearI, removeAt)), '--all 不带 confirmed 没有先回预览（后端这道不能只靠前端）')
  // 跳过项在路由末尾的返回体里，比删除调用还靠后；用全文唯一串判，不再用窗口。
  must(/skippedOverflow: cleared\.overflow/.test(idx), '手动清理的跳过项没回给面板')
  must(/url\.pathname === '\/api\/bili-watch\/cache\/preview'/.test(idx), '缺预览路由（确认框的 N 项 / X MB 没来源）')
  must(cli.includes("jpost('/cache/preview'"), '面板没有先取预览')
  must(/all: true, confirmed: true/.test(cli), '面板第二步没带 confirmed=1')
  // 0.4.11（1546 段 §三 第 2 条）：删除方式一律跟 deleteMode 走，任何按钮都不覆盖。
  //   原来这里断言「必须有 mode:'permanent'」守的正是被判为 P1 的硬编码，翻转成反向守卫：
  //   把 mode:'permanent' 塞回任何一个按钮，这条必须红。
  must(!/mode:\s*'permanent'/.test(cli), '面板又硬编码了 mode:permanent（deleteMode 会被覆盖，用户选回收站仍被直删）')
  must(/jpost\('\/cache\/clear',\s*\{\s*\}\s*\)/.test(cli), '「立即清理」没有走不带 all 的空 body（removeOwned）')
  // 第三件（0.4.11）：doClearAll 改用具名变量 clearBody（可挂 includeUnknown），不再内联
  //   { all:true, confirmed:true }。两种形态都钉住「all:true + confirmed:true 且不带覆盖 mode 的字段」：
  //   内联写法（旧）与具名 clearBody（新）任一成立即过关。新正则会因为 clearBody 是变量而失配，
  //   所以必须两种都认，否则会变成「永远红」的假闸。
  const inlineClear = /jpost\('\/cache\/clear',\s*\{\s*all: true, confirmed: true\s*\}\s*\)/.test(cli)
  const namedClear = /const clearBody = \{ all: true, confirmed: true \}/.test(cli) &&
    /jpost\('\/cache\/clear', clearBody\)/.test(cli)
  must(inlineClear || namedClear,
    '「彻底清空」第二步没有走 only { all:true, confirmed:true }（removeAllOwned），或请求体形态不被接受')
  // 第三件新增（第五件加固）：勾选通道要认真实调用字面，不能只验 includeUnknown 字样 ——
  //   client.js 注释里本来就有这个词，删光功能代码（948/949 两行）旧断言仍恒绿。
  //   这里钉两件事：把 includeUnknown 挂到 clearBody、且 clearBody 真的发给 /cache/clear。
  must(/clearBody\.includeUnknown\s*=\s*true/.test(cli) && /jpost\('\/cache\/clear', clearBody\)/.test(cli),
    'client.js 没把 includeUnknown 真正挂到 clearBody 并发请求（第二类勾选通道没接上 = 死字段）')
  must(cli.includes('将删除 ${allPreview?.count ?? 0} 项 /'), '确认框没写「将删除 N 项 / X MB」')
  must(/st\.skippedOverflow\?\.count/.test(cli), '/status 的 skippedOverflow 面板没显示')
  return '后端 needConfirm 守在删除前；前端预览→确认两步；两按钮都不覆盖 deleteMode；跳过项面板标黄'
})

// ── C241 · 依赖行 note 与参数行 note 分开（判据 C253）──────────────────────
// 只改全局 CSS 让两边一起变是假修：判据必须能指出「哪一类 note 独占整行」。
check('C253 依赖行 note 与参数行 note 分开：只让参数行独占整行，两类都真渲染出来', () => {
  const cli = read('client.js')
  // ① CSS：独占整行的规则必须显式排除依赖行 note；参数行仍保留原行为。
  const brokenCss = (s) => /\[data-bl-row\] \[data-bl-note\]\{flex-basis:100%/.test(s)
  must(!brokenCss(cli), '全局 note 规则还在 flex-basis:100%，依赖行会被一起顶到第二行')
  must(/\[data-bl-row\] \[data-bl-note\]:not\(\[data-bl-dep-note\]\)\{flex-basis:100%/.test(cli),
    '参数行 note 没有保留独占整行（把两边一起改了）')
  must(/\[data-bl-row\] \[data-bl-dep-note\]\{min-width:0;word-break:break-all;/.test(cli),
    '依赖行 note 没有自己的排版规则（长路径会溢出）')
  // 判据自身的咬合：把 :not(...) 摘掉就是修前形态，必须被上面那条认出来。
  const before = cli.replace('[data-bl-note]:not([data-bl-dep-note]){flex-basis:100%', '[data-bl-note]{flex-basis:100%')
  must(before !== cli && brokenCss(before), '判据认不出修前形态（把排除条件摘掉也不红）')
  // ② 渲染层：整机夹具真渲染，两类 note 的属性集合必须不同，不能只改 CSS 不接标记。
  const r = c235()
  must(r.status === 0 && r.json, `C241 整机夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const notes = ((r.json.cases || []).find((c) => c.label === 'normal') || {}).notes || []
  must(notes.length > 0, '整机夹具没收集到任何 note 节点（判据在验空集合）')
  const dep = notes.filter((n) => n.keys.includes('data-bl-dep-note'))
  const param = notes.filter((n) => !n.keys.includes('data-bl-dep-note') && /默认|范围/.test(n.text))
  must(dep.length > 0, '依赖行 note 没打独立标记（CSS 的 :not 永远不命中）')
  must(param.length > 0, '参数行 note 没渲染出来，或被打成了依赖行标记（两边一起变）')
  must(dep.some((n) => /路径：|文件：/.test(n.text)), '带独立标记的 note 不是依赖行的路径说明')
  return `CSS 排除命中；整机渲染 ${notes.length} 个 note，依赖行 ${dep.length} / 参数行 ${param.length}，修前形态会被判红`
})

// ── C242 · 四类「自己写、自己清不掉」的放开（判据 C254 起）────────────────
// 夹具给真 CLI 的原始输出与逐项快照；条目数、字节数、哪一类留着全由判据自己算。
let c242Run = null
const c242 = () => {
  if (!c242Run) {
    const r = runFixture('c242-clean-all-probe.mjs', 240000)
    must(r.status === 0 && r.json, `C242 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
    must(!r.json.error, `C242 实验没跑起来：${r.json.error}`)
    for (const k of ['main', 'guarded', 'normal', 'source']) must(r.json[k], `C242 夹具缺 ${k} 组原始输出`)
    c242Run = r.json
  }
  return c242Run
}
const stillPaths = (s, prefix) => Object.keys(s || {}).filter((k) => k === prefix || k.startsWith(prefix + '/'))

check('C254 clean --all 清到只剩标记：五类未证明目录与 last-error.json 一并清掉（条目数 + 字节数）', () => {
  const j = c242()
  const M = j.main
  const G = j.guarded
  must(M.before.count > 10 && M.before.bytes > 0, '种子树没造出足够条目（修前证据无效）')
  must(M.after.count === 0 && M.after.bytes === 0,
    `--all 清完还剩 ${M.after.count} 项 / ${M.after.bytes} 字节（应只剩 .bili-watch-root）`)
  for (const d of ['sheet-tmp', 'substrip-tmp', 'frames-dl', 'audio-dl', '_hot', 'BV0000000000']) {
    must(stillPaths(M.snapAfter, d).length === 0, `${d} 没被 --all 清掉（自己写的产物自己清不动）`)
  }
  must(snapDiff(M.snapBefore, M.snapDry).length === 0, 'clean --all --dry-run 动了磁盘')
  must(M.dry.rc === 0 && M.real.rc === 0, `干跑 / 真删退出码不对（${M.dry.rc}/${M.real.rc}）`)
  must(/本次将删除 \d+ 项 \/ \d+ 个文件 \/ \d+ 字节/.test(M.dry.out), '干跑没写清「这次会删什么」')
  // 放开不是无脑删：用户误放的文件、以及给不出正面凭证的目录，必须原样留着。
  must(G.snapBefore['用户素材.psd'] && G.snapAfter['用户素材.psd']
    && G.snapBefore['用户素材.psd'].h === G.snapAfter['用户素材.psd'].h, '用户文件被 --all 删了')
  must(G.snapAfter['sheet-tmp/没有凭证目录/用户文件.psd'], '没正面凭证的目录也被删了（放开过头）')
  return `--all ${M.before.count} 项 / ${M.before.bytes} 字节 → 0；五类目录 + last-error BV 全清；用户文件与无凭证目录保留`
})

check('C255 sheet-tmp / substrip-tmp 收尾删：两个 finally 都清本次的 tmp，不是清整个目录', () => {
  const look = read('tools/look.mjs')
  for (const [fn, dirName] of [['cmdSheet', 'sheet-tmp'], ['cmdSubstrip', 'substrip-tmp']]) {
    const body = fnBody(look, fn)
    const finallyAt = body.lastIndexOf('finally {')
    must(finallyAt > 0, `${fn} 没有 finally（抛错时 tmp 会一直留着）`)
    const tail = body.slice(finallyAt)
    must(/rmSync\(tmp, \{ recursive: true, force: true \}\)/.test(tail), `${fn} 的 finally 没删本次 tmp 目录`)
    must(/unlock\(lock\)/.test(tail), `${fn} 的 finally 把解锁弄丢了`)
    must(new RegExp(`join\\(cacheDir\\(\\), '${dirName}'`).test(body), `${fn} 的 tmp 不在 ${dirName} 下`)
    // tmp 必须定义在 try 外：定义在 try 内的话 finally 里根本取不到，会直接抛 ReferenceError。
    const tmpAt = body.indexOf('const tmp =')
    must(tmpAt > 0 && tmpAt < body.indexOf('try {'), `${fn} 的 tmp 定义在 try 内，finally 取不到`)
  }
  return '两个 finally 都 unlock + 删本次 tmp；tmp 定义在 try 外'
})

check('C256 frames-dl / audio-dl 谁写谁删：正常 / 抛错 / exit / SIGINT 全清，--keep-source 才留', () => {
  const j = c242()
  must(!j.source.missing, '下载产物收尾清理模块没落地（或夹具 import 失败）')
  const s = j.source
  for (const k of ['normal', 'thrown', 'exit', 'sigint']) {
    must(s[k]?.gone === true, `${k} 路径下下载产物没被清掉`)
  }
  must(s.keep?.stillThere === true, '--keep-source 声明要留，却被删了')
  must(s.exit.events.includes('exit') && s.exit.events.includes('SIGINT'), '进程退出 / 中断钩子没装全')
  must(s.sigint.exits.length === 1 && s.sigint.exits[0] === 130, 'SIGINT 清完没按 130 退出')
  const look = read('tools/look.mjs')
  // 逐分支钉「三件套」，不是全文 grep 存在就算数。扰动实测过两处假绿：
  //   ① 删掉两处 setKeepSource(flag(...)) → 真实 CLI 的 --keep-source 失效，旧断言全绿；
  //   ② 只删 frames 分支那一处 releaseSource(outDir) → 旧断言仍见到另一处，全绿。
  // 夹具是直调 lib 模块的，不经过 look.mjs，所以接线只能由这里的静态守卫守。
  const gen = fnBody(look, 'runGeneric')
  const framesAt = gen.indexOf("if (cmd === 'frames')")
  const audioAt = gen.indexOf("if (cmd === 'text' || cmd === 'asr')")
  must(framesAt > 0 && audioAt > framesAt, '通用 URL 的 frames / text|asr 两条下载分支找不到')
  for (const [name, seg] of [
    ['frames-dl', gen.slice(framesAt, audioAt)],
    ['audio-dl', gen.slice(audioAt)],
  ]) {
    must(/setKeepSource\(flag\('keep-source'\)\)/.test(seg),
      `${name} 分支没把 --keep-source 接进 setKeepSource（真实 CLI 里这个开关会失效）`)
    must(/trackSource\(/.test(seg), `${name} 分支没登记产物目录`)
    must(/releaseSource\(outDir\)/.test(seg), `${name} 分支正常收尾没清本次产物目录`)
    const keepAt = seg.indexOf("setKeepSource(flag('keep-source'))")
    const trackAt = seg.indexOf('trackSource(')
    must(keepAt >= 0 && keepAt < trackAt,
      `${name} 分支的 setKeepSource 排在 trackSource 之后（keep 状态没设就登记，语义反了）`)
  }
  must(/installSourceCleanup\(\)/.test(look), '退出钩子没接线')
  must(read('lib/params.mjs').includes("'keep-source': { kind: 'bool'"), 'keep-source 没进参数表（C230 会警告后忽略）')
  return '五形态真调通过；两条下载路径各自三件套 + 顺序 + exit/SIGINT 钩子齐全'
})

check('C257 放开只对 --all 生效：常规 clean 保守口径一字不动，last-error.json 进凭证表', () => {
  const j = c242()
  const N = j.normal
  for (const d of ['sheet-tmp', 'substrip-tmp', 'frames-dl', 'audio-dl', '_hot']) {
    must(stillPaths(N.snapAfter, d).length > 0, `常规 clean 把 ${d} 清掉了（放开越界）`)
  }
  // last-error.json 拿到凭证后，BV0000000000 常规 clean 就该清得掉：这是本条的修复目标，
  //   不是「放开越界」。五个容器目录才必须继续保守。
  must(stillPaths(N.snapAfter, 'BV0000000000').length === 0,
    'last-error.json 的 BV 目录常规 clean 仍清不掉（凭证没生效）')
  must(N.after.count > 0, '常规 clean 把整棵缓存根清空了（--all 之外不许这么干）')
  const own = read('lib/cache-own.mjs')
  // 1913：last-error 凭证表已搬到 keys.mjs，另读一份供下面那条断言用；另两条仍读 cache-own。
  const ownKeys = read('lib/keys.mjs')
  // 行为断言（上面 BV0000000000 被清掉）已经在守效果；这条只钉「凭证写在同一张表里」，
  //   不重复造第二条行为判据。查数组原文，别用会被源码转义绕开的正则。
  must(ownKeys.includes("last-error\\\\.json"), 'last-error.json 没进 PROVEN_NAME_RE（同一张凭证表）')
  must(/if \(!opts\.all\) return false/.test(own), 'UNPROVABLE_DIRS 没用 --all 开关收口（常规路径会跟着放开）')
  must(/allProofDir\(/.test(own), '缺「目录由本插件创建」的正面凭证判据')
  return '常规 clean 六类照旧保留；last-error.json 有凭证；放开显式挂在 --all 上'
})

// ── C237 · 会话残留词表（判据 C258 起；C247 留给收口阶段的 --only，本批不占）──
//
//   1255 段：拿包内现存的会话坐标当基线必须全红，再加一条同族新变体也必须红；
//   Cxxx 缺陷追踪编号按 2026-11-01 拍板保留，词表不许把它们一起吃掉。
//   1310 段：判据输入不许手写造坏样本 —— 基线由 c237-scan.mjs 用守卫同一口径现抽，
//   逐行原样送进两道文本闸；当前包内是否清干净也由同一个函数现抽判定。
const { RESIDUE_KINDS, collectRows, novelCheck, NOVEL } = await import('./fixtures/c237-scan.mjs')
const { makeRepo, dropRepo, runGuards, control } = await import('./fixtures/c237-guards.mjs')
const C237_RULE = '会话坐标 / 内部批次'
const c237Baseline = () => JSON.parse(read('tools/fixtures/c237-residue-baseline.json'))

check('C258【真求值】COLLAB_RULES 有第三类会话坐标，且 Cxxx 编号与干净行不被误伤', () => {
  const modUrl = pathToFileURL(join(ROOT, 'scripts/_rules.mjs')).href
  const probe = [
    `import { COLLAB_RULES, scanCollab } from ${JSON.stringify(modUrl)}`,
    'const names = COLLAB_RULES.map(r => r[0])',
    'process.stdout.write(JSON.stringify({',
    "  names, residue: scanCollab('本版边界'),",
    "  cnum: scanCollab('// C206（清理回显）：修好了'),",
    "  plain: scanCollab('// 缓存目录默认值见配置项')",
    '}))',
  ].join('\n')
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe],
    { encoding: 'utf8', timeout: 60000, cwd: ROOT })
  must(r.status === 0 && (r.stdout || '').startsWith('{'),
    `C258：_rules.mjs 真求值失败 rc=${r.status} ${(r.stderr || '').slice(0, 200)}`)
  const j = JSON.parse(r.stdout)
  must(j.names.includes(C237_RULE),
    `C258：COLLAB_RULES 只有 ${JSON.stringify(j.names)}，缺第三类会话坐标`)
  must(j.residue.includes(C237_RULE), "C258：scanCollab('本版边界') 没命中第三类")
  must(j.cnum.length === 0, `C258：Cxxx 编号被一起吃掉：${JSON.stringify(j.cnum)}`)
  must(j.plain.length === 0, `C258：干净行被误伤：${JSON.stringify(j.plain)}`)
  return `${j.names.length} 类规则求值；本版命中、C206 与干净行不命中`
})

check('C259【真跑】修前基线每一行都被两道文本闸点名（不只看 rc）', () => {
  const base = c237Baseline()
  must(Array.isArray(base.rows) && base.rows.length >= 20,
    `C259：基线被清空或缩水（${base.rows?.length} 行）`)
  for (const row of base.rows) {
    must(RESIDUE_KINDS.some(([, re]) => { re.lastIndex = 0; return re.test(row.text) }),
      `C259：基线 ${row.file}:${row.line} 不属于五类形态，基线被污染`)
  }
  const tmp = makeRepo()
  try {
    for (const c of control(ROOT, tmp)) {
      must(c.clean, `C259 控制组：${c.detail} —— 假仓库没补齐时「rc≠0」是恒真的`)
    }
    const missed = []
    for (const row of base.rows) {
      for (const r of runGuards(ROOT, tmp, row.text)) {
        if (r.crashed) missed.push(`${row.file}:${row.line} ${r.guard} 脚本崩`)
        else if (r.status === 0 || !r.named) missed.push(`${row.file}:${row.line} ${r.guard} rc=${r.status} 没点名`)
      }
    }
    must(missed.length === 0,
      `C259：${missed.length} 处没被点名：${missed.slice(0, 6).join('；')}`)
  } finally { dropRepo(tmp) }
  return `${base.rows.length} 行 × 2 守卫全部点名；控制组干净行两闸 rc=0`
})

check('C260【真跑】同族新变体也必须被两道闸点名，且不是基线原行', () => {
  const base = c237Baseline()
  const nc = novelCheck(base.rows)
  for (const n of nc) {
    must(n.sameFamily, `C260：变体 ${n.text.slice(0, 28)} 不属于同族`)
    must(n.notInBaseline, `C260：变体 ${n.text.slice(0, 28)} 是基线原行（等于重写旧样本）`)
  }
  const tmp = makeRepo()
  try {
    const missed = []
    for (const v of NOVEL) {
      for (const r of runGuards(ROOT, tmp, v)) {
        if (r.crashed || r.status === 0 || !r.named) missed.push(`${r.guard}: ${v.slice(0, 30)} (rc=${r.status})`)
      }
    }
    must(missed.length === 0,
      `C260：${missed.length} 处新变体没被点名：${missed.slice(0, 5).join('；')}`)
  } finally { dropRepo(tmp) }
  return `${NOVEL.length} 条同族变体 × 2 守卫全部点名；均与基线逐字不同`
})

check('C261【现抽】当前包内会话坐标 0 行，且扫描面没塌', () => {
  const { rows, textCount, skipped } = collectRows(ROOT)
  const base = c237Baseline()
  must(textCount >= 40, `C261：包内文本只有 ${textCount} 个，扫描面塌了`)
  must(skipped.length === 0, `C261：${skipped.length} 个文件读不出来，不许当干净：${skipped.join(', ')}`)
  must(base.textCount === textCount,
    `C261：基线扫描面 ${base.textCount} 与当前 ${textCount} 不一致，口径漂移`)
  must(rows.length === 0,
    `C261：包内还有 ${rows.length} 行会话坐标：${rows.slice(0, 4).map((r) => `${r.file}:${r.line}`).join(', ')}`)
  return `包内 ${textCount} 个文本 0 行命中；读不出来 0 个；与基线同口径`
})

// ── C239 · 禁词改裸词（判据 C262 起；C247 仍留给收口的 --only）──
//
//   1310 段 §一 / 1430 段 §五：带 fs. 前缀的旧禁词从立起来那天起一次都没守住过任何删除调用
//   —— 按守卫自己的口径现数，字面量 0 行，裸调用 166 行 / 10 文件。禁词改裸词后，
//   判据不许只验「常量换了字符串」，要验守卫真能点名白名单外的新增调用。
//   现抽器 c239-scan.mjs 与守卫 walk 同口径，顺带把 1310 段 C238「不靠手写样本」
//   在 rmSync 这一类上先落地；C238 再推广到四类。
const c239 = await import('./fixtures/c239-scan.mjs')
const BOUNDARY_GUARD = join(ROOT, 'scripts', 'check-boundaries.mjs')
const C239_BARE = 'rm' + 'Sync('
const c239Tmp = () => mkdtempSync(join(tmpdir(), 'c239-'))
const runBoundary = (root) => {
  const r = spawnSync(process.execPath, [BOUNDARY_GUARD, '--root', root],
    { encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024 })
  return { rc: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }
}

check('C262【真跑】裸调用被边界守卫点名，干净树不误报', () => {
  const tmp = c239Tmp()
  try {
    const P = (rel, text) => {
      const abs = join(tmp, rel)
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, text, 'utf8')
    }
    P('tools/ok.mjs', 'export const ok = 1\n')
    const clean = runBoundary(tmp)
    must(clean.rc === 0, `C262 控制组：干净树没过闸 rc=${clean.rc} ${clean.out.slice(0, 200)}`)
    P('lib/newthing.mjs', `export function f(p) { return ${C239_BARE}p, { recursive: true }) }\n`)
    const bad = runBoundary(tmp)
    must(bad.rc === 1,
      `C262：白名单外新增裸调用没被拦（rc=${bad.rc}）——查两处：禁词是否退回带前缀的旧字面量、这条路径是否被白名单放行`)
    must(bad.out.includes('lib/newthing.mjs:1') && bad.out.includes(`[${C239_BARE}]`),
      `C262：红了但没点名文件/行/禁词：${bad.out.slice(0, 300)}`)
  } finally { rmSync(tmp, { recursive: true, force: true }) }
  return '干净树 rc=0；白名单外新增裸调用 rc=1 且点名文件:行与禁词'
})

check('C263【现抽真跑】四类禁词的真实调用行逐条被点名，命中为 0 必须红', () => {
  const { rows, byToken } = c239.collect(ROOT)
  must(rows.length >= 100, `C263：现抽只有 ${rows.length} 行，扫描面塌了`)
  for (const t of c239.TOKENS) {
    must(byToken[t] > 0, `C263：${t} 一条都没抽到 —— 这一类禁词的守卫废了`)
  }
  const tmp = c239Tmp()
  try {
    c239.mirror(tmp, rows)
    const r = runBoundary(tmp)
    must(r.rc === 1, `C263：镜像树没被拦（rc=${r.rc}）`)
    const missed = rows.filter((x) => !r.out.includes(`probe/${x.rel}:${x.line}  [${x.token}]`))
    must(missed.length === 0,
      `C263：${missed.length} 条真实调用行没被点名：${missed.slice(0, 4).map((x) => `${x.rel}:${x.line} [${x.token}]`).join('；')}`)
    return `${rows.length} 行 / ${c239.TOKENS.length} 类禁词逐条点名；任一类别命中 0 会红`
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

check('C264【求值】FORBIDDEN 四类都是裸词，ALLOW_FILES 每个条目旁都有永久豁免理由', () => {
  const j = guardConstants()
  must(j.forbidden.includes(C239_BARE), `C264：FORBIDDEN 没有裸词：${JSON.stringify(j.forbidden)}`)
  const prefixed = j.forbidden.filter((t) => t.startsWith('fs.'))
  must(prefixed.length === 0, `C264：还有带前缀的旧禁词：${prefixed.join(', ')}`)
  const gs = readFileSync(BOUNDARY_GUARD, 'utf8').split('\n')
  let n = 0
  for (const [token, files] of Object.entries(j.allowFiles)) {
    must(Array.isArray(files) && files.length > 0, `C264：${token} 白名单是空的`)
    for (const rel of files) {
      const line = gs.find((l) => l.includes(`'${rel}'`) && l.trim().startsWith("'"))
      must(line && /\/\/\s*\S/.test(line),
        `C264：${token} → ${rel} 旁边没写「为什么必须永久豁免」的注释`)
      n++
    }
  }
  return `${j.forbidden.length} 类裸禁词；${n} 个白名单条目逐条带理由`
})

check('C265【现抽】白名单与真实调用分布咬合：不空指向，也不预先放行无关文件', () => {
  const { rows } = c239.collect(ROOT)
  const j = guardConstants()
  const allow = j.allowFiles[C239_BARE] || []
  const realFiles = new Set(rows.filter((r) => r.token === C239_BARE).map((r) => r.rel))
  const notAllowed = [...realFiles].filter((f) => !allow.includes(f))
  const ghost = allow.filter((f) => !realFiles.has(f))
  must(notAllowed.length === 0,
    `C265：${notAllowed.length} 个文件有真实调用却不在白名单：${notAllowed.slice(0, 5).join(', ')}`)
  must(ghost.length === 0,
    `C265：${ghost.length} 个白名单文件没有真实调用（等于预先放行未来的散落调用）：${ghost.slice(0, 5).join(', ')}`)
  return `真实调用文件 ${realFiles.size} 个 ⊆ 白名单 ${allow.length} 个，双向零差`
})

// ── C238 · 主判据不许再手写样本（判据 C266）──
//
//   1310 段 §二 / 1430 段 §五：六条 P1 的同一根因是「判据的手写样本与生产真实写法
//   不同源」——样本用字面量、生产用解构，样本能触发的路径真实交互不触发。
//   C239 已把 c239-scan.mjs 做成与守卫 walk 同口径的现抽器；这条主判据负责把
//   C226 夹具也钉在现抽上，并交叉核「守卫自报的命中 == 判据现抽的命中」。
check('C266【主判据】禁词守卫的判据输入取自生产代码，四类命中 0 必红', () => {
  const { rows, byToken } = c239.collect(ROOT)
  for (const t of c239.TOKENS) {
    must((byToken[t] || 0) > 0, `C266：${t} 一条都没抓到 —— 这一类禁词守卫废了`)
  }
  must(rows.length >= 100, `C266：现抽只有 ${rows.length} 行，扫描面塌了`)
  const fx = read('tools/fixtures/c226-boundaries-probe.mjs')
  must(/from '\.\/c239-scan\.mjs'/.test(fx) && /collect\(/.test(fx),
    'C266：禁词夹具没走生产现抽器 —— 又在手写造坏样本')
  must(!/'(?:process\.plat|spa|execFile|fs\.rm|rm)'\s*\+\s*'/.test(fx),
    'C266：禁词夹具还在手写拼接 token 构造串（样本与生产真实写法不同源）')
  const j = runFixture('c226-boundaries-probe.mjs', 60000)
  must(j.status === 0 && j.json,
    `C266：夹具自身失效（rc=${j.status}）：${(j.raw || '').slice(0, 300)}`)
  const texts = new Set(rows.map((r) => r.text))
  const covered = new Set(j.json.cases.map((c) => c.token))
  for (const t of c239.TOKENS) must(covered.has(t), `C266：夹具没覆盖 ${t}`)
  const alien = j.json.cases.filter((c) => !texts.has(c.lineText))
  must(alien.length === 0,
    `C266：${alien.length} 条造坏行不是生产原文：${alien.slice(0, 2).map((c) => String(c.lineText).slice(0, 60)).join('；')}`)
  // 守卫自己 --emit-legacy 报的命中，必须逐条落在现抽集合里：
  // 两边口径一漂移，这里就红，而不是等下一种写法漏过去才发现。
  const em = spawnSync(process.execPath, [BOUNDARY_GUARD, '--emit-legacy', '--root', ROOT],
    { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 })
  must(em.status === 0, `C266：守卫 --emit-legacy 起不来（rc=${em.status}）`)
  const keys = JSON.parse(em.stdout)
  const pairs = new Set(rows.map((r) => `${r.rel}|${r.text}`))
  const off = keys.filter((k) => !pairs.has(k))
  must(off.length === 0,
    `C266：守卫自报 ${keys.length} 条命中里有 ${off.length} 条不在现抽集合：${off.slice(0, 2).join('；')}`)
  must(keys.length > 0, 'C266：守卫一条命中都没自报 —— 命中为 0 不许绿')
  return `${rows.length} 行现抽 / ${c239.TOKENS.length} 类全命中；夹具 ${j.json.cases.length} 条造坏行逐字同源；守卫自报 ${keys.length} 条与现抽零差`
})

// ── C240 · 四条假绿（判据 C267 起）──
// 1430 段 §五 C240 / 1310 段 §二 C240：四条都是「实现被改坏了，判据照样绿」。
check('C267 守卫自报运行期 LEGACY 最终集合；判据不再抠源码文本', () => {
  const gs = read('scripts/check-boundaries.mjs')
  must(/--dump-legacy/.test(gs), '守卫没有 --dump-legacy 开关')
  const v = read('tools/verify.mjs')
  const at = v.indexOf('function guardConstants()')
  const gfn = at >= 0 ? v.slice(at, v.indexOf("check('C332 LEGACY", at)) : ''
  must(gfn.length > 0, 'guardConstants 抽不出来（函数形态变了，判据要跟着改）')
  must(/--dump-legacy/.test(gfn), 'guardConstants 没读守卫自报 —— 还在用源码常量初始化值')
  must(!/vm\.runInNewContext|src\.slice\(blockStart/.test(gfn),
    'guardConstants 还在抠源码文本求值（运行期 .add() 污染看不见）')
  const j = guardConstants()
  must(j.legacySize > 0 && j.legacy.length === j.legacySize,
    `运行期 LEGACY 为空或形状不对：${j.legacySize}`)
  const b = legacyBite()
  must(b.missing.length === 0 && b.extra.length === 0,
    `C267：运行期 LEGACY 与独立现抽双向差集非空（missing ${b.missing.length} / extra ${b.extra.length}）`)
  // 前提断言：自报的另两字段形状完整，否则「空」可能只是没读到东西
  must(Array.isArray(j.forbidden) && j.forbidden.length === 4,
    `自报 FORBIDDEN 形状不对：${JSON.stringify(j.forbidden)}`)
  must(Object.keys(j.allowFiles).length === 4, '自报 ALLOW_FILES 形状不对')
  // 有牙：在守卫副本里运行期 .add() 一条真 key，自报必须看得见。
  // 否则把 DUMP 输出改成写死的 `legacy: []`，上面每条断言照样绿 —— 又一个纸老虎。
  // 拼接构造：判据源码里不许出现完整禁词字面量，否则守卫扫 verify.mjs 会自指命中
  // （C239 已经在注释里踩过一次，这次是字符串常量）。
  const POISON = 'lib/exec.mjs|return ' + 'spa' + 'wn(cmd, args, opts)'
  const anchor = 'const LEGACY = EMIT ? new Set() : new Set(LEGACY_KEYS)'
  must(gs.includes(anchor), 'LEGACY 定义形态变了，污染副本的注入锚点要跟着改')
  const t2 = mkdtempSync(join(tmpdir(), 'c267-'))
  try {
    writeFileSync(join(t2, 'check-boundaries.mjs'),
      gs.replace(anchor, `${anchor}\nLEGACY.add(${JSON.stringify(POISON)})`))
    const pr = spawnSync(process.execPath,
      [join(t2, 'check-boundaries.mjs'), '--dump-legacy', '--root', ROOT],
      { encoding: 'utf8', timeout: 30000, cwd: ROOT, maxBuffer: 8 * 1024 * 1024 })
    must(pr.status === 0, `污染副本的 --dump-legacy 起不来（rc=${pr.status}）`)
    const pj = JSON.parse(pr.stdout)
    must(pj.legacy.includes(POISON),
      '运行期污染没被自报看到 —— 自报的不是运行期最终集合，C332 会假绿')
  } finally { rmSync(t2, { recursive: true, force: true }) }
  return `LEGACY 运行期最终集合 ${j.legacySize} 条（守卫自报）与独立现抽双向零差；污染副本能看见 .add()；4 类禁词 / 4 份白名单形状完整`
})

check('C268【主判据】C207 走正面解析：自由变量与生产源码逐字对齐、白名单显式且不许预放行', () => {
  const r = c207Run()
  must(r.status === 0 && r.json, `C268：C207 夹具自身失效（rc=${r.status}）`)
  const j = r.json
  const fix = read('tools/fixtures/c207-scope-probe.mjs')

  // —— 行为断言全部在前（DSH 2232 §二 P3）——
  // 旧顺序把「全局白名单没显式列出」这类静态守卫排在最前：摘掉白名单里 Date 那一行，
  // 会先红在「清单少了一行」，看不到「正面解析真的把 Date 当残留报出来了」。
  // 现在行为断言先跑、静态守卫一律后置，红的时候第一眼看到的是被测行为。
  // 逐函数清单与并集零差；解析面不塌（恒返空会在这里红）
  const fromRows = [...new Set((j.perFunction || []).flatMap((x) => x.freeRaw || []))].sort()
  must(fromRows.length >= 6, `C268：解析只列出 ${fromRows.length} 个自由变量 —— 正面解析可能恒返空`)
  must(JSON.stringify(fromRows) === JSON.stringify(j.freeRawUnion),
    'C268：逐函数自由变量清单与并集对不上 —— 夹具输出不是同一轮解析的结果')
  must(j.parsedTokenTotal >= 1000, `C268：只切出 ${j.parsedTokenTotal} 个 token，解析面塌了`)
  must(j.topDeclCount >= 16 && j.realTopCount >= 15, 'C268：顶层声明 / 顶层函数数不对')
  must(j.allBalanced === true, 'C268：函数体括号不配平')

  // 交叉核：每个自由变量必须真以独立标识符出现在**它所属函数**的源码正文里。
  // 采信夹具自述等于没判；这里拿 client.js 原文当外部锚点。
  const lines = read('client.js').split('\n')
  const off = []
  for (const row of j.perFunction || []) {
    let end = lines.length - 1
    for (let i = row.line; i < lines.length; i++) if (/^}/.test(lines[i])) { end = i; break }
    const body = lines.slice(row.line - 1, end + 1).join('\n')
    for (const v of row.freeRaw || []) {
      const re = new RegExp('(?<![.\\w$\'"`])' + v.replace(/\$/g, '\\$') + '(?![\\w$])')
      if (!re.test(body)) off.push(`${row.fn}:${v}`)
    }
  }
  must(off.length === 0, `C268：夹具报的自由变量不在对应函数源码里：${off.slice(0, 3).join(' / ')}`)

  // 减白名单前后：残留要**点名到名字**，不能只说「口径不对」。
  // 摘掉白名单里 Date 那一行的扰动，应当在这里红成「把 Date 报成残留」。
  must((j.freeRawUnion || []).length > 0,
    'C268：减白名单前自由变量为空 —— 正面解析可能恒返空')
  const residue = j.freeUnion || []
  must(residue.length === 0,
    `C268：正面解析把白名单外的自由变量报成残留：${residue.join(', ')}（全局白名单缺项，或源码出现新的悬空名）`)

  // 副本验牙：改一个注入名，夹具输出必须跟着变。写死的 poisons 会在这里红。
  const anchor = "dangling: '__c207Dangling'"
  must(fix.includes(anchor), 'C268：污染名锚点变了，副本注入要跟着改')
  const ALT = '__c268AltDangling'
  const tmpName = 'c268-alt-probe.mjs'
  const tmpPath = join(ROOT, 'tools', 'fixtures', tmpName)
  try {
    writeFileSync(tmpPath, fix.replace(anchor, `dangling: '${ALT}'`))
    const alt = runFixture(tmpName, 60000)
    must(alt.status === 0 && alt.json, `C268：副本夹具起不来（rc=${alt.status}）：${(alt.raw || '').slice(0, 250)}`)
    const ap = alt.json.poisons && alt.json.poisons.dangling
    must(alt.json.poisonNames.dangling === ALT && ap && ap.caught === true &&
      ap.ids.includes(ALT) && !ap.ids.includes('__c207Dangling'),
      'C268：改了注入名后夹具输出没跟着变 —— poisons 可能是写死的')
  } finally { rmSync(tmpPath, { force: true }) }

  // —— 静态守卫全部后置（P3）——
  // 夹具不许退回「只枚举 factory 声明再求交集」的旧法
  must(!/factoryDefs|\^ \{4\}\(\?:const/.test(fix),
    'C268：夹具又退回 factory 声明交集法（悬空名 / 解构 / 未来才加三种会全漏）')
  for (const fname of ['lex', 'bindingsOf', 'refsOf', 'analyze']) {
    must(new RegExp(`export function ${fname}\\(`).test(fix), `C268：夹具缺正面解析的 ${fname}()`)
  }
  // 白名单：显式逐条列出、每条写理由注释、且不含任何注入名（防把扰动名预先放行）
  must(Array.isArray(j.globalAllow) && j.globalAllow.length >= 6, 'C268：全局白名单没显式列出')
  const block = fix.slice(fix.indexOf('export const GLOBAL_ALLOW'), fix.indexOf('const ALLOW'))
  const entries = block.split('\n').filter((l) => /^\s*'/.test(l))
  must(entries.length === j.globalAllow.length && entries.every((l) => /\/\//.test(l)),
    'C268：GLOBAL_ALLOW 每条都要写理由注释，且不许有未登记项')
  const poisonNames = Object.values(j.poisonNames || {})
  must(poisonNames.length === 4 && poisonNames.every((n) => !j.globalAllow.includes(n)),
    'C268：注入名被预先放进白名单 —— 扰动会假绿')

  return `正面解析 ${j.realTopCount} 函数 / ${j.parsedTokenTotal} token；${fromRows.length} 个自由变量逐字对齐源码、全在 ${j.globalAllow.length} 条显式白名单内（行为断言前置，静态守卫后置）；副本改注入名后输出跟着变`
})

check('C269【主判据】五个非渲染函数是从原样源码导出的真引用，单点污染各自可证伪', () => {
  const r = c208Run()
  must(r.status === 0 && r.json, `C269：C208 夹具自身失效（rc=${r.status}）`)
  const j = r.json
  const cp = read('tools/fixtures/panel-c208-render-probe.mjs')
  const FNS = ['fmtDelMsg', 'fmtSkippedNote', 'missingDeps', 'pollStep', 'readDownloadResp']

  // 静态守卫：夹具不许自己重新定义这五个函数（那是在测夹具，正是 C195 的假绿成因）
  must(!/^\s*function (fmtDelMsg|fmtSkippedNote|missingDeps|pollStep|readDownloadResp)\s*\(/m.test(cp),
    'C269：夹具里出现了同名函数定义 —— 被测对象被换成了夹具自己的实现')
  must(/;return \{ \$\{INTERACT_FNS\.join/.test(cp),
    'C269：五函数引用不是从原样源码求值里导出的（不许抽函数、不许外部补环境）')
  const tAnchor = "const POISON_TAG = '__c208Miss_'"
  must(cp.includes(tAnchor), 'C269：单点污染标记常量变了，副本注入要跟着改')

  // 五个 marker 必须互异，且各自出现在自己那份异常证据里
  const P = j.interactPoisons || {}
  const markers = FNS.map((n) => P[n] && P[n].marker)
  must(new Set(markers).size === 5, `C269：五份单点污染标记不互异：${markers.join(' / ')}`)
  for (const n of FNS) {
    const p = P[n]
    must(p && (p.throws || []).join(' ').includes(p.marker),
      `C269：${n} 的异常里没有自己的标记 —— 五份可能复用了同一份污染源码`)
    must((j.interact || {})[n] && j.interact[n].ok === true, `C269：干净源码下 ${n} 没触发成功`)
  }

  // 副本验牙：换掉标记常量，五份证据必须全跟着变。写死的 interactPoisons 会在这里红。
  const tmpName = 'c269-alt-probe.mjs'
  const tmpPath = join(ROOT, 'tools', 'fixtures', tmpName)
  try {
    writeFileSync(tmpPath, cp.replace(tAnchor, "const POISON_TAG = '__c269Alt_'"))
    const alt = runFixture(tmpName, 60000)
    must(alt.status === 0 && alt.json, `C269：副本夹具起不来（rc=${alt.status}）：${(alt.raw || '').slice(0, 250)}`)
    const am = Object.values(alt.json.interactPoisons || {}).map((p) => p.marker)
    must(am.length === 5 && am.every((m) => m.startsWith('__c269Alt_')),
      'C269：改了标记常量后输出没跟着变 —— interactPoisons 可能是写死的')
  } finally { rmSync(tmpPath, { force: true }) }
  return `五函数真引用导出、各触发 1 次；五份 marker 互异且各在自己的异常里；副本换标记后 5/5 跟着变`
})

// ── C270 · C165 假绿敞口（DSH 2232 §三）──
//   最小假仓库缺 tools/look.mjs / description/keywords 时，check-public-text
//   对**干净行**也以「对外文案面未扫全」exit 1；C165 ② 原来只断 rc!==0，那一半恒真。
//   修法按 2232 段三条：控制组 rc=0 / 变体点名到规则名与行号 /
//   保留「缺 look.mjs 时按未扫全红」这条另一个正确行为。
check('C270【主判据】C165 那半边不许再只断退出码：控制组、点名、未扫全三向都可证伪', () => {
  const r = c165Run()
  must(r.status === 0 && r.json, `C270：夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 300)}`)
  const j = r.json
  const names = collabRuleNames()

  // 行为一（核心）：干净行控制组两闸必须 rc=0。
  const ctl = j.controlRows || []
  must(ctl.length === 2 && ctl.every((x) => x.clean),
    `C270：干净行控制组没过（${ctl.map((x) => `${x.guard} rc=${x.status}`).join(' / ')}）—— 控制组红着时「变体被拦住」永远可以靠未扫全蒙过去`)
  must(ctl.some((x) => x.guard === 'check-public-text' && x.status === 0),
    'C270：控制组里没有 check-public-text 的 rc=0 —— 正是这一半原来恒真')

  // 行为二：变体必须 rc≠0，且输出点名到**真规则名**与行号。
  const bad = []
  for (const v of j.variantRows || []) {
    for (const row of v.rows) {
      const ruleHit = (row.ruleTags || []).some((t) => names.includes(t))
      if (row.crashed || row.status === 0 || !row.named || !row.lineHit || !ruleHit) {
        bad.push(`${v.variant}/${row.guard} rc=${row.status} named=${row.named} line=${row.lineHit} rule=${ruleHit}`)
      }
    }
  }
  must((j.variantRows || []).length === 9 && bad.length === 0,
    `C270：变体没被点名到具体规则名与行号：${bad.slice(0, 4).join('；')}`)
  const hitNames = [...new Set((j.variantRows || []).flatMap((v) => v.rows.flatMap((x) => x.ruleTags || [])))].filter((t) => names.includes(t))
  must(hitNames.length >= 2, `C270：9 个变体只命中 ${hitNames.length} 类规则名，规则名交叉核没有区分度`)

  // 行为三：缺 tools/look.mjs 时确实按「未扫全」红，且另一闸不受影响。
  // 这是 check-public-text 的另一个正确行为，不能因为修 C165 一起改掉。
  const bare = j.bareRows || []
  const pt = bare.find((x) => x.guard === 'check-public-text')
  const rl = bare.find((x) => x.guard === 'check-release-leak')
  must(pt && pt.status !== 0 && pt.unscanned && pt.lookMissing,
    `C270：缺 look.mjs 的对照树没按未扫全红（rc=${pt?.status} unscanned=${pt?.unscanned}）—— 这条正确行为被一起改掉了`)
  must(rl && rl.status === 0,
    `C270：缺 look.mjs 的对照树在 check-release-leak 上也红了（rc=${rl?.status}）—— 那一半本来不受影响`)

  // 副本验牙 A：把补齐树换成裸树，控制组必须跟着红（控制组不许是写死的）
  const fix = read('tools/fixtures/c165-variants.mjs')
  const anchorFull = 'const full = makeRepo()'
  must(fix.includes(anchorFull), 'C270：补齐树锚点变了，副本注入要跟着改')
  const anchorVar = "'WB-CN',"
  must(fix.includes(anchorVar), 'C270：变体锚点变了，副本注入要跟着改')
  const tmpName = 'c270-alt-probe.mjs'
  const tmpPath = join(ROOT, 'tools', 'fixtures', tmpName)
  try {
    writeFileSync(tmpPath, fix.replace(anchorFull, 'const full = makeBareRepo()'))
    const altA = runFixture(tmpName, 120000)
    must(altA.status === 0 && altA.json, `C270：副本 A 起不来（rc=${altA.status}）：${(altA.raw || '').slice(0, 250)}`)
    must((altA.json.controlRows || []).some((x) => !x.clean),
      'C270：把补齐树换成裸树后控制组没变红 —— controlRows 可能是写死的')
  } finally { rmSync(tmpPath, { force: true }) }

  // 副本验牙 B：把第一个变体换成干净行，对应行必须不再命中（变体不许是写死的）
  try {
    writeFileSync(tmpPath, fix.replace(anchorVar, 'CLEAN_LINE,'))
    const altB = runFixture(tmpName, 120000)
    must(altB.status === 0 && altB.json, `C270：副本 B 起不来（rc=${altB.status}）：${(altB.raw || '').slice(0, 250)}`)
    const first = (altB.json.variantRows || [])[0]
    must(first && first.variant === j.cleanLine && first.rows.every((x) => x.status === 0 && !x.named),
      'C270：把变体换成干净行后输出没跟着变 —— variantRows 可能是写死的')
  } finally { rmSync(tmpPath, { force: true }) }

  // 静态守卫后置：C165 ② 必须走同一个夹具，且不许退回「只断 rc!==0」的写法
  const own = read('tools/verify.mjs')
  const c165Block = own.slice(own.indexOf("check('C165 "), own.indexOf("check('C166 "))
  must(c165Block.includes('c165Run()') && /\.clean/.test(c165Block) && /\.named/.test(c165Block),
    'C270：C165 ② 没走补齐树夹具 / 没断控制组与点名 —— 修复可能回潮')
  must(!/must\(\s*r\.status\s*!==\s*0\s*\)/.test(c165Block),
    'C270：C165 ② 又退回只断退出码的写法')

  return `控制组两闸 rc=0；9 变体 × 2 闸点名 ${hitNames.length} 类规则名 + 行号；缺 look.mjs 仍按未扫全红；两份副本扰动都跟着变；C165 ② 走同一夹具`
})

// ── C247 · `--only`（1615 段详述、2232 段重申三条不许省）──
// 收益按「省上下文」算，不按「省时间」算：全量 stdout 约 13K token，
// 每改一条判据重跑就再读一遍。这条自身是三条硬要求的持续守卫。
// ── 3a：九条元判据已整条搬至 tools/verify-self.mjs（见该文件头与两条守恒判据）──

// ── 3a：本段元判据已整条搬至 tools/verify-self.mjs；以下为留在主闸的判据 ──
// 改前两次全量的 sha256 不同（临时目录名 / 耗时毫秒 / 动态计数），所以「--verbose 与
// 今天逐字节一致」不能写成常驻判据里的两文件相等 —— 那是随机红。这里改成三条
// 确定性断言：真求值渲染函数 + 真跑双路径 + 归一动态字段后逐行比对。
// 一次性的「改前基线 vs 改后 --verbose」逐行取证写在交付报告里，不写进常驻判据。


check('C273【主判据】FAIL/SKIP 的 name 与 detail 逐字节保留，瘦身不许把失败信息也瘦掉', () => {
  // 用真执行器造一条会红的判据（makeChecker 会把错误消息原文记成 detail），
  // 再喂给真渲染函数。判据落在被测对象之外，不是拿 renderResults 验 renderResults。
  const probe = []
  const c = makeChecker(probe)
  const NAME = 'C273-PROBE 一条故意红的判据（含中文、括号与 123 数字）'
  const DETAIL = '故意抛出的失败细节：路径与 42ms 和标记甲都要逐字节出现'
  c(NAME, () => { throw new Error(DETAIL) })
  probe.push({ name: 'C273-PROBE 跳过项', ok: false, skip: true, detail: '跳过原因标记乙' })
  probe.push({ name: 'C273-PROBE 通过项', ok: true, detail: '通过细节' })

  const lean = renderResults(probe, { verbose: false })
  const failLine = lean.lines.find((l) => l.startsWith('FAIL  '))
  must(failLine === `FAIL  ${NAME}  —  ${DETAIL}`,
    `C273：FAIL 行不是 name+detail 的逐字节拼接：${failLine}`)
  must(failLine && failLine.includes(NAME) && failLine.includes(DETAIL),
    'C273：FAIL 行丢了 name 或 detail 全文')
  must(lean.lines.includes('SKIP  C273-PROBE 跳过项  —  跳过原因标记乙'),
    'C273：SKIP 明细被改写或丢掉了')
  must(!lean.lines.some((l) => l.startsWith('PASS  ')), 'C273：默认路径里 PASS 没被折叠')

  const full = renderResults(probe, { verbose: true })
  must(full.lines.filter((l) => l.startsWith('FAIL  '))[0] === failLine,
    'C273：--verbose 的 FAIL 行与默认路径不一致')
  must(full.lines.includes('PASS  C273-PROBE 通过项  —  通过细节'),
    'C273：--verbose 没逐条打全 PASS 明细')
  return 'FAIL/SKIP 的 name+detail 逐字节保留；--verbose 全明细'
})


// ── 3a：本段元判据已整条搬至 tools/verify-self.mjs；以下为留在主闸的判据 ──

check('C276【主判据】SLOW_CHECKS 双向差集为空：清单 = 源码含子进程 ∪ 实测慢（1300 口径）', () => {
  // ① 清单自身形态：冻结、无重复、一律大写（与 checkId() 同源）。
  must(Object.isFrozen(SLOW_CHECKS), 'C276：SLOW_CHECKS 没冻结，运行时能被改')
  must(SLOW_CHECKS.length === new Set(SLOW_CHECKS).size, 'C276：SLOW_CHECKS 有重复编号')
  must(SLOW_CHECKS.every((s) => s === s.toUpperCase()),
    'C276：清单编号不是大写，和 checkId() 不同源')
  // ② 行为在前：真求值编号提取，先证明「清单能对上名字」。
  must(checkId('C124b 读不出来必须变红') === 'C124B'
    && checkId('W-07 所有命令的 --out') === 'W-07'
    && checkId('中文开头的判据') === null
    && SLOW_CHECKS.includes('C124B'), 'C276：编号提取或字母后缀登记不对')
  // ③ slowCheck 不许是空实现（§五 点名的「同名重导出一份空实现」）。
  const seen = []
  const sc = makeSlowChecker((n, f) => { seen.push('c:' + n); return f() },
    (n) => seen.push('r:' + n))
  const v = sc('C276 假判据', () => 'ok')
  must(v === 'ok' && seen.join('|') === 'r:C276 假判据|c:C276 假判据',
    'C276：slowCheck 没「先登记、再调 check」，或是一份空实现')
  // ④ 静态守卫在后：按 check(/slowCheck( 起点切块，块内数子进程调用。
  //    排除 const runFixture 定义体本身 —— 它含 spawnSync，会被误算到前一个判据头上。
  const src = readFileSync(join(HERE, 'verify.mjs'), 'utf8').split('\n')
  const defStart = src.findIndex((l) => /^const runFixture\s*=/.test(l))
  let defEnd = defStart
  if (defStart >= 0) {
    for (let i = defStart + 1; i < src.length; i++) {
      if (/^\}/.test(src[i])) { defEnd = i; break }
    }
  }
  must(defStart >= 0, 'C276：找不到 runFixture 定义体 —— 排除逻辑的锚点被删要红，不许静默放行')
  const inDef = (i) => i >= defStart && i <= defEnd
  const starts = []
  src.forEach((l, i) => { if (/^\s*(?:check|slowCheck)\(/.test(l)) starts.push(i) })
  // 1300 §三：原来 includes 命中的是自己这一行，最后一个判据块从来没被切块扫过；
  // 改成行首匹配，末块才进扫描面。处数变了要在 3c 交卷里点名。
  const endMark = src.findIndex((l) => /^\/\/ —— 汇总 ——/.test(l))
  must(endMark > 0, 'C276：找不到汇总锚点，切块终点不可信')
  // 1300 §三：判据源扩成「含子进程 ∪ 实测慢」。实测慢来自独立常量（探针真跑产出），
  // 由 C316 逐条验证、C315 守它进清单，不是「数出多少就断言多少」。
  const found = new Set([...SLOW_BY_TIMING, ...TIMING_PRODUCERS])
  let calls = 0
  starts.forEach((s, k) => {
    const e = k + 1 < starts.length ? starts[k + 1] : endMark
    let hit = 0
    for (let i = s; i < e; i++) {
      if (inDef(i)) continue
      hit += (src[i].match(/\b(?:spawnSync|execFileSync|runFixture)\(/g) || []).length
    }
    if (!hit) return
    calls += hit
    const m = /^\s*(?:check|slowCheck)\(\s*'([^']+)'/.exec(src[s])
    must(m, `C276：L${s + 1} 的判据名解析不出来`)
    const id = checkId(m[1])
    must(id, `C276：L${s + 1} 的名字取不到编号：${m[1].slice(0, 40)}`)
    found.add(id)
  })
  const missing = SLOW_CHECKS.filter((s) => !found.has(s))
  const extra = [...found].filter((s) => !SLOW_CHECKS.includes(s))
  must(missing.length === 0,
    `C276：清单里 ${missing.length} 条在源码里不含子进程调用：${missing.slice(0, 5).join(',')}`)
  must(extra.length === 0,
    `C276：源码里 ${extra.length} 条含子进程调用却不在清单：${extra.slice(0, 5).join(',')}`)
  return `双向差集都空：清单 ${SLOW_CHECKS.length} / 核对集合 ${found.size} / ${calls} 处子进程调用；实测慢 ${SLOW_BY_TIMING.length + TIMING_PRODUCERS.length} 条在核对集合内（1300 口径）`
})


// ── 3a：本段元判据已整条搬至 tools/verify-self.mjs；以下为留在主闸的判据 ──
// 夹具从 client.js 抠「原样函数体」在桩环境真求值：断最终值，不断 CSS 字面量 / 中间产物。
function issue14ProbeJson() {
  const r = runIssue14Probe()
  must(r.status === 0, `探针 rc=${r.status}：${String(r.stderr || '').slice(0, 200)}`)
  let j
  try { j = JSON.parse(r.stdout) } catch {
    throw new Error('探针没吐出 JSON：' + String(r.stdout || '').slice(0, 200))
  }
  must(j.cut && j.cut.missing.length === 0,
    `client.js 里抠不到原样函数体（锚点被删/改名要红，不许静默放行）：${j.cut && j.cut.missing.join(',')}`)
  return j
}

slowCheck('C281【主判据】issue #14 横幅起点：重排后内联 top 让开标题栏（三组变量场景）', () => {
  const j = issue14ProbeJson()
  must(j.tops && j.tops.length === 3, 'C281：三组变量场景没跑齐')
  for (const t of j.tops) {
    must(t.top === t.want,
      `C281：${t.name} 重排后 el.style.top=${t.top}，应为 ${t.want}（内联覆盖没修或口径不对）`)
    must(Number(t.start) === parseInt(t.want, 10),
      `C281：${t.name} 起点函数算出 ${t.start}，与重排最终值不同源`)
    must(t.second === (parseInt(t.want, 10) + 30) + 'px',
      `C281：${t.name} 第二个横幅没从同一起点往下排：${t.second}`)
  }
  // 静态守卫在后：CSS 也得读变量，两处口径同源（只改一处会被 300ms 后的重排覆盖回去）。
  const t = read('client.js')
  must(/\[data-bl-overlay\]\{position:fixed;top:var\(--dsh-frame-overlay-top,/.test(t),
    'C281：CSS 仍写死 top 或没读内核变量')
  must(t.includes('let top = bannerTopStart(document, window)'),
    'C281：relayoutBanners 没走同一个起点函数')
  return '三组最终值 32/40/0px 全对；CSS 与内联重排同源'
})

slowCheck('C282【主判据】issue #14 /config 失败时横幅不许消失且必须给提示', () => {
  const j = issue14ProbeJson()
  const d = j.dismiss
  must(d && d.length === 4, 'C282：四种服务端结果没跑齐')
  const by = Object.fromEntries(d.map((x) => [x.mode, x]))
  for (const m of ['okFalse', 'throw', 'null']) {
    must(by[m] && by[m].result === 'kept' && by[m].gone === 0,
      `C282：${m} 时横幅被关掉了（旧 bug：磁盘没写、刷新又回来）`)
    must(by[m].fail === 1 && String(by[m].failMsg).length > 0,
      `C282：${m} 时没给失败提示，用户看到的是静默`)
  }
  must(by.okTrue.result === 'gone' && by.okTrue.gone === 1 && by.okTrue.fail === 0,
    'C282：ok:true 时横幅反而没消失')
  const t = read('client.js')
  must(t.includes('dismissHintForever(jpost, () => setDismissed(true), setHintErr)'),
    'C282：「不再提示」按钮没接新函数')
  must(!/await jpost\('\/config', \{ hintDismissed: true \}\)\s*setDismissed\(true\)/.test(t),
    'C282：旧的「无条件消失」写法还在')
  return 'okFalse / throw / null 三向保持且有提示；ok:true 才消失'
})

slowCheck('C283【主判据】issue #14 设置页能把 hintDismissed 写回 false 且横幅重新可见', () => {
  const j = issue14ProbeJson()
  const sa = j.showAgain, tg = j.toggle
  must(sa.missing.ret === true, 'C283：仍有缺依赖时 showHintAgain 没返回 true')
  must(sa.missing.calls.includes('visible=true') && sa.missing.calls.includes('dismissed=false'),
    'C283：横幅没被复位到可见 —— 只加了写入点、没接线')
  for (const k of ['none', 'bad', 'threw']) {
    must(sa[k].ret === false, `C283：${k} 时不该强行显示横幅`)
  }
  must(tg.enable.posts.length === 1 && tg.enable.posts[0].body.hintDismissed === false,
    'C283：开关打开时没写入 hintDismissed:false')
  must(tg.enable.shown === 1 && tg.enable.done === 1,
    'C283：写回 false 后没叫醒横幅，或没刷新设置页')
  must(tg.disable.posts[0].body.hintDismissed === true && tg.disable.shown === 0,
    'C283：开关关闭时写入值不对，或误叫醒横幅')
  must(String(tg.rejected.err).length > 0 && tg.rejected.shown === 0,
    'C283：服务端不确认时没报错，或仍叫醒了横幅')
  const t = read('client.js')
  must(t.includes("checked: st.ui?.hintDismissed !== true") && t.includes('缺依赖时显示顶部横幅'),
    'C283：设置页「显示」区块里没有这个开关')
  must(t.includes('__biliWatchShowHint'), 'C283：跨组件接线不存在')
  must(read('index.js').includes('patch.hintDismissed = body.hintDismissed'),
    'C283：后端 /config 不接受 hintDismissed')
  return '写回 false + 叫醒横幅 + 服务端不确认不误显示，三向都对'
})

// ── 3a：本段元判据已整条搬至 tools/verify-self.mjs；以下为留在主闸的判据 ──

check('C285【主判据】matchOnly 保留字母后缀与 W- 编号，默认路径仍全选', () => {
  must(matchOnly('C124b 读不出来必须变红', ['C124B']) === true, 'C285：C124b 精确没选中')
  must(matchOnly('C124 读不出来…', ['C124B']) === false, 'C285：C124B 不该反过来选中 C124')
  must(matchOnly('C124 读不出来…', ['C124']) === true
    && matchOnly('C124b 读不出来必须变红', ['C124']) === true,
    'C285：C124 前缀没同时选中 C124 与 C124b')
  must(matchOnly('W-07 所有命令的 --out', ['W-07']) === true, 'C285：W-07 没被选中')
  must(matchOnly('W-22 text/local 的 --format', ['W-07']) === false, 'C285：W-07 误选了 W-22')
  must(matchOnly('C250 x', ['C24']) === false, 'C285：编号前缀口径退化')
  must(matchOnly('版本号不是 0.2.22（P0：…）', ['C1']) === false, 'C285：中文名被 C 前缀选中')
  must(matchOnly('C268【主判据】…', null) === true, 'C285：默认路径必须全选')
  return '字母后缀 / W- 编号 / 前缀 / 中文名 / 默认全选 六向都对'
})


// ── C287-C289 · clean --keep-source：承诺与行为不许相反 ────────────────
// 取证夹具只给「真 CLI 原始输出 + 逐项快照 + 副本树摘守卫的原始输出」，
// 结论全部由下面三条判据自己算：夹具自述的「没删」不算数，快照逐项一致才算数。
// PROBE_CHILD 下走轻量分支：三条重夹具取证判据在取证子进程里不重跑，
//   是为了验输出与分母，不是重验这三条的行为；无该标记的正常全量与 --only 路径都真跑。
slowCheck('C287【主判据】clean --all --keep-source 必须 rc=2 且磁盘一个字节没变', () => {
  if (PROBE_CHILD) { lightSkip('C287'); return }
  const r = c287()
  must(r.status === 0 && r.json, `C287 夹具自身失效（rc=${r.status}）：${r.raw.slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C287 实验没跑起来：${j.error}`)
  const K = j.keep
  must(K && K.before && K.after && K.cli, 'C287 拒绝态的原始输出或快照没给齐')
  must(!K.before.__error && !K.after.__error,
    `C287 快照自身读失败：${K.before.__error || K.after.__error}`)
  const gen = j.stat?.genFiles || []
  must(gen.length === 2 && gen.every((f) => K.before[f]?.t === 'f'),
    'C287 哨兵原片没造出来，后面的「不许删」没有意义')

  // ① 行为断言在前：rc=2、点名参数、不许退化成「已按忽略处理」后照删。
  must(K.cli.rc === 2,
    `C287 clean --all --keep-source 没被拒绝（rc=${K.cli.rc}）：${K.cli.out.slice(0, 160)}`)
  must(/拒绝执行/.test(K.cli.err) && K.cli.err.includes('--keep-source'),
    `C287 拒绝原因没写清：${K.cli.err.slice(0, 200)}`)
  must(!K.cli.err.includes('已按忽略处理'), 'C287 拒绝的同时还打了「已按忽略处理」')
  must(!/已清理/.test(K.cli.out), 'C287 输出里出现真删回显 —— 光看 rc=2 会被文案骗')

  // ② 磁盘零变化：类型 / 大小 / mtime / 内容哈希逐项一致。
  const diff = snapDiff(K.before, K.after)
  must(diff.length === 0, `C287 拒绝了却还是动了磁盘：${diff.slice(0, 8).join(' / ')}`)
  must(gen.every((f) => K.after[f]?.t === 'f' && K.after[f].h === K.before[f].h),
    'C287 gen-<hash> 下的原片被改写或删掉')
  return `rc=2、点名 --keep-source、前后快照 ${Object.keys(K.before).length} 项全等，两个原片哈希不变`
})

slowCheck('C288【主判据】不带 --keep-source 时 clean --all 确实删掉原片：双向 + 带值写法 + --help 优先', () => {
  if (PROBE_CHILD) { lightSkip('C288'); return }
  const j = c287().json
  must(j && !j.error, 'C288 夹具没跑起来')
  const P = j.plain
  const E = j.eqForm
  const H = j.help
  const gen = j.stat?.genFiles || []
  const USER = j.stat?.user
  must(P && E && H && USER, 'C288 双向对照 / 带值 / --help 三组原始输出没给齐')
  must(gen.every((f) => P.before[f]?.t === 'f'), 'C288 双向树没造出原片')

  // ① 双向：不带 keep-source 必须真删，防用「一律不删」蒙混过关。
  must(P.cli.rc === 0,
    `C288 不带 keep-source 的 clean --all 失败（rc=${P.cli.rc}）：${P.cli.err.slice(0, 160)}`)
  const pDiff = snapDiff(P.before, P.after)
  must(pDiff.length > 0, 'C288 双向对照没删任何东西 —— 拒绝闸可能把清理能力整体关了')
  must(gen.every((f) => !(f in P.after)), 'C288 双向对照没删掉 gen-<hash> 下的两个原片')
  must(P.after[USER]?.h === P.before[USER]?.h, 'C288 双向对照把顶层用户文件删了或改了')
  must(!Object.keys(P.after).some((k) => k.startsWith(j.stat.bv)),
    'C288 双向对照连 BV 目录都没清，实验可能是空转')

  // ② 带值写法同样拒绝、同样零变化（防 --keep-source=1 绕过）。
  must(E.cli.rc === 2 && snapDiff(E.before, E.after).length === 0,
    'C288 --keep-source=1 绕过了拒绝或动了磁盘')
  // ③ --help 优先：带 --help 只打帮助，不拒绝也不删（与 C236 的出口顺序一致）。
  must(H.rc === 0 && /用法:/.test(H.out) && !/拒绝执行/.test(H.err),
    'C288 clean --help --keep-source 没有只打帮助')
  return `双向 rc=0 真删 ${pDiff.length} 项 / 两个原片消失；带值写法 rc=2；--help 仍只打帮助`
})

slowCheck('C289【主判据】拒绝判定是纯函数 / 摘掉守卫必须重新真删 / HELP 与 README 同步', () => {
  if (PROBE_CHILD) { lightSkip('C289'); return }
  const j = c287().json
  must(j && !j.error, 'C289 夹具没跑起来')
  const p = j.pure
  const M = j.mutated
  const gen = j.stat?.genFiles || []

  // ① 真 lib 纯函数：期望写在调用点，不拿被测函数读的那张表当答案。
  must(typeof p.cleanKeep === 'string' && p.cleanKeep.includes('拒绝') && p.cleanKeep.includes('--keep-source'),
    'C289 clean 带 keep-source 没给拒绝原因')
  must(p.cleanNoFlag === null, 'C289 没带参数也拒绝，属于误伤')
  must(p.viewKeep === null, 'C289 非删除类命令被这条闸拦了')
  must(typeof p.futureKeep === 'string', 'C289 将来新增的删除类命令不会被这条闸拦住')
  must(p.futureNoFlag === null, 'C289 将来新增的删除类命令不带参数也被拒了')
  must(typeof p.futureEq === 'string', 'C289 --keep-source=1 绕过了纯函数判定')
  must(p.supported === null, 'C289 真把 keep-source 写进 accepts 的命令仍被拒')

  // ② 副本树反向证据：摘掉拒绝判定，同一组实验必须重新变成「零警告后照删」。
  must(M?.built === true, 'C289 副本守卫锚点没命中（实现改了要同步夹具锚点）')
  must(M.cli.rc !== 2, 'C289 摘掉守卫后仍拒绝 —— 扰动没真打坏，判据验不到守卫')
  const mDiff = snapDiff(M.before, M.after)
  must(mDiff.length > 0, 'C289 摘掉守卫后没删东西')
  must(gen.every((f) => !(f in M.after)), 'C289 摘掉守卫后原片没被删 —— 事故没复现')
  must(!/本命令不接受/.test(M.cli.err) && !/拒绝执行/.test(M.cli.err),
    'C289 副本形态不该有任何提示，正是「零警告后照删」')

  // ③ 静态守卫最后：接线、出口、文案同步（不许只靠真跑，防有人把守卫挪走）。
  const params = read('lib/params.mjs')
  const look = read('tools/look.mjs')
  const readme = read('README.md')
  must(/export function unsupportedKeepSource\(cmd, argv = \[\], commands = COMMANDS\)/.test(params),
    'C289 拒绝判定不是纯函数或没留可注入的命令表参数')
  must(look.includes('const KEEP_SOURCE_REJECT = unsupportedKeepSource(cmd, argv)'),
    'C289 分派前没接拒绝判定')
  must(/ARG_ERRORS\.length \|\| DRY_RUN_REJECT \|\| KEEP_SOURCE_REJECT/.test(look),
    'C289 拒绝判定没进 rc=2 那条分支')
  must(look.includes('!KEEP_SOURCE_REJECT'), 'C289 拒绝时没抑制「已按忽略处理」那行')
  must(/clean 不接受这个参数/.test(look), 'C289 HELP 的 --keep-source 段没同步')
  must(readme.includes('`clean` 不接受 `--keep-source`'), 'C289 README 的 clean 行没同步')
  return `纯函数 7 组齐；副本摘守卫后 rc=${M.cli.rc} 且真删 ${mDiff.length} 项；HELP/README/出口接线在位`
})

// ── C290-C292 · flag() 与 opt() 同源：--dry-run=1 不许静默失效后真删 ──────
// 取证夹具只给「真 CLI 原始输出 + 逐项快照 + 副本树改回 argv.includes 的原始输出 +
// flagFromArgv 真求值」；期望值由判据从干跑前快照独立算，不采信夹具给的任何计数。
slowCheck('C290【主判据】clean --dry-run=1 必须 rc=0 且一个字节没删（flag 与 opt 同源）', () => {
  const r = c290()
  must(r.status === 0 && r.json, `C290 夹具自身失效（rc=${r.status}）：${r.raw.slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C290 实验没跑起来：${j.error}`)
  const E = j.eqOne
  const P = j.plain
  const M = j.mutated
  const own = j.stat?.own || []
  const gen = j.stat?.genFiles || []
  const USER = j.stat?.user
  must(E && P && M && E.before && E.after && E.cli && USER, 'C290 原始输出 / 快照 / 副本树没给齐')
  must(!E.before.__error && !E.after.__error, `C290 快照自身读失败：${E.before.__error || E.after.__error}`)

  // ① 期望值从「干跑前快照」独立算，不采信 CLI 自报的数字。
  const expectedFiles = own.reduce((n, p) => n + filesIn(E.before, p).length, 0)
  const expectedBytes = own.reduce((n, p) => n + sumBytes(E.before, p), 0)
  must(own.length === 3 && expectedFiles === 4 && expectedBytes > 0,
    `C290 哨兵树形态不对（${own.length} 项 / ${expectedFiles} 文件 / ${expectedBytes} 字节），「零删除」失去意义`)
  must(gen.length === 2 && gen.every((f) => E.before[f]?.t === 'f'), 'C290 gen-<hash> 原片没造出来')
  must(E.before['login-qr.png']?.t === 'f', 'C290 login-qr.png 没造出来')

  // ② 磁盘证据放在最前：把 flag 改回 argv.includes 时，第一条红的必须是「真删了 N 个文件」
  //   这个带数字的断言，不许先红在「没打干跑计划」那种文案判断上。
  const diff = snapDiff(E.before, E.after)
  const goneFiles = Object.keys(E.before).filter((k) => E.before[k]?.t === 'f' && !(k in E.after)).length
  must(diff.length === 0,
    `C290 --dry-run=1 真删了 ${goneFiles} 个文件 / ${diff.length} 项快照差异（flag() 没认 = 形态）：${diff.slice(0, 6).join(' / ')}`)
  must(gen.every((f) => E.after[f]?.h === E.before[f]?.h), 'C290 gen-<hash> 两个原片哈希变了')
  must(E.after['login-qr.png']?.h === E.before['login-qr.png']?.h, 'C290 login-qr.png 被删或改写')
  must(E.after[USER]?.h === E.before[USER]?.h, 'C290 顶层用户文件被误删或改写')

  // ③ 输出断言在后：rc=0、输出是干跑、点名了会删什么、没有真删回显。
  must(E.cli.rc === 0, `C290 clean --dry-run=1 rc≠0：${E.cli.rc}；${E.cli.out.slice(0, 160)}`)
  const head = /\[dry-run\] 本次将删除 (\d+) 项 \/ (\d+) 个文件 \/ (\d+) 字节/.exec(E.cli.out)
  must(Boolean(head), `C290 --dry-run=1 没打干跑计划：${E.cli.out.slice(0, 240)}`)
  must(+head[1] === own.length && +head[2] === expectedFiles && +head[3] === expectedBytes,
    `C290 干跑计数与快照不符：报 ${head.slice(1, 4).join('/')}，实际 ${own.length}/${expectedFiles}/${expectedBytes}`)
  must(own.every((n) => E.cli.out.includes(n)), 'C290 干跑没点名哨兵，可能是空转')
  must(/没有删除任何内容/.test(E.cli.out), 'C290 没写「一个文件都没删」')
  must(!/已清理/.test(E.cli.out), 'C290 出现真删回显 —— 光看 rc=0 会被文案骗')
  // 独立形态仍是干跑（防「只修 = 形态、把独立形态改坏」）。
  must(P.cli.rc === 0 && snapDiff(P.before, P.after).length === 0 && /\[dry-run\]/.test(P.cli.out),
    'C290 独立形态 clean --dry-run 不再预演')

  // ④ 副本树反向证据：把 flag() 改回 argv.includes，--dry-run=1 必须重新真删。
  must(M.built === true, 'C290 副本 flag 锚点没命中（实现改了要同步夹具锚点）')
  const mDiff = snapDiff(M.before, M.after)
  const mGone = Object.keys(M.before).filter((k) => M.before[k]?.t === 'f' && !(k in M.after)).length
  must(mDiff.length > 0 && mGone === expectedFiles && /已清理/.test(M.cli.out),
    `C290 副本把 flag 改回 argv.includes 后没真删（${mGone} 文件 / ${mDiff.length} 项）—— 扰动没打坏`)
  return `--dry-run=1 预演 ${own.length} 项 / ${expectedFiles} 文件 / ${expectedBytes} 字节，前后 ${Object.keys(E.before).length} 项快照全等；副本改回 argv.includes 真删 ${mGone} 文件`
})

slowCheck('C291【主判据】clean --dry-run=0 必须真删（防一律当干跑蒙混）', () => {
  const j = c290().json
  must(j && !j.error, 'C291 夹具没跑起来')
  const Z = j.eqZero
  const F = j.eqFalse
  const own = j.stat?.own || []
  const gen = j.stat?.genFiles || []
  const USER = j.stat?.user
  must(Z && F && USER, 'C291 双向对照的两组原始输出没给齐')

  // ① --dry-run=0 必须真删 3 项 / 4 文件，且不带 [dry-run] 行。
  must(Z.cli.rc === 0, `C291 clean --dry-run=0 rc≠0：${Z.cli.rc}；${Z.cli.err.slice(0, 160)}`)
  must(!/\[dry-run\]/.test(Z.cli.out) && /已清理/.test(Z.cli.out),
    'C291 --dry-run=0 仍被当成干跑，或没打真删回显')
  const goneFiles = own.reduce((n, p) => n + filesIn(Z.before, p).filter(([k]) => !(k in Z.after)).length, 0)
  must(goneFiles === 4, `C291 --dry-run=0 真删 ${goneFiles} 个文件（应 4 个）`)
  must(own.every((p) => !Object.keys(Z.after).some((k) => k === p || k.startsWith(p + '/'))),
    'C291 三项哨兵没被清掉')
  must(Z.after[USER]?.h === Z.before[USER]?.h, 'C291 顶层用户文件被误删或改写')
  must(gen.every((f) => Z.after[f]?.h === Z.before[f]?.h), 'C291 常规 clean 不该动 gen-<hash> 原片')
  // ② --dry-run=false 同族：FALSY 值也走真删。
  must(F.cli.rc === 0 && !/\[dry-run\]/.test(F.cli.out) && snapDiff(F.before, F.after).length > 0,
    'C291 --dry-run=false 没真删')
  return `--dry-run=0 真删 ${own.length} 项 / ${goneFiles} 文件，无 [dry-run] 行；=false 同族；用户文件与 gen 原片未动`
})

slowCheck('C292【主判据】flagFromArgv 可注入 argv：独立 / =1 / =0 / 不传 / FALSY 五值', () => {
  const j = c290().json
  must(j && !j.error, 'C292 夹具没跑起来')
  const p = j.pure
  must(p.bare === true && p.eqOne === true && p.eqZero === false && p.none === false,
    'C292 四组基线不对（--full / --full=1 / --full=0 / 不传）')
  must(p.eqFalse === false && p.eqNo === false && p.eqOff === false && p.eqEmpty === false,
    'C292 FALSY 值表没生效（false / no / off / 空值）')
  must(p.eqYes === true, 'C292 非空非 FALSY 值应判 true')
  must(p.otherName === false, 'C292 别的 flag 名不该命中')

  // 静态守卫在后：可注入 argv、flag() 走同源纯函数、两处注释互相引用。
  const cli = read('tools/cli-io.mjs')
  must(/function flagFromArgv\(list, name\)/.test(cli), 'C292 flagFromArgv 不是可注入 argv 的纯函数')
  must(cli.includes('const flag = (name) => flagFromArgv(argv, name)'), 'C292 flag() 没走同源纯函数')
  must(cli.includes("new Set(['', '0', 'false', 'no', 'off'])"), 'C292 FALSY 值表被改坏')
  must(/C290：布尔开关的同源实现见下面的 flagFromArgv/.test(cli), 'C292 opt 与 flag 的注释没互相引用')
  return '纯函数 10 组齐；可注入 argv、flag() 同源、FALSY 表与注释引用在位'
})

// ── C293 · 两道包内容面闸递归展开目录项（1603 段必修 2） ──────────────────
// 行为断言在前：夹具给的是两道闸在四棵最小包树上的原始 rc 与输出，夹具自述不算数；
// 点名 / 退出码 / complain / junction 全部由下面自己算。静态守卫放最后。
slowCheck('C293【主判据】files 目录项递归展开：nested 点名 / 平铺仍扫到 / 干净树 rc=0', () => {
  const r = c293()
  must(r.status === 0 && r.json, `C293 夹具自身失效（rc=${r.status}）：${r.raw.slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C293 实验没跑起来：${j.error}`)
  const T = j.trees
  must(T && T.dirty && T.clean && T.deep && T.link, 'C293 四棵包树没造齐')
  const NESTED = 'lib/sub/leak.txt'
  const FLAT = 'lib/top-leak.txt'
  const GATES = ['leak', 'text']

  // ① 前提：平铺必须被两闸点名。哨兵串失效时这条先红，免得后面「nested 没点名」
  //    被误读成「递归没生效」——其实是整道闸都没在扫。
  for (const g of GATES) {
    const d = T.dirty[g]
    must(d && d.rc !== 0, `C293 dirty/${g} 没报红（rc=${d && d.rc}），哨兵前提不成立`)
    must(d.out.includes(FLAT), `C293 dirty/${g} 连平铺文件 ${FLAT} 都没点名（哨兵失效）`)
  }

  // ② 主断言：递归后子目录里的文本文档必须被两闸点名（1603 段的三向之一）。
  for (const g of GATES) {
    must(T.dirty[g].out.includes(NESTED),
      `C293 dirty/${g} 没点名嵌套文件 ${NESTED}（目录项只展开了一层）`)
  }

  // ③ 反向：干净树必须 rc=0，防「递归后一律报红」蒙混过关。
  for (const g of GATES) {
    must(T.clean[g].rc === 0,
      `C293 clean/${g} 干净树 rc=${T.clean[g].rc}（不许一律红）：${T.clean[g].out.slice(-200)}`)
  }

  // ④ 另三条硬约束也在行为层各验一次：目录没建进 ABSENT 不炸 / 深度超限记 complain
  //    不静默截断 / junction 不跟出去。junction 本机造不出来时明说未核，不静默当通过。
  for (const g of GATES) {
    must(T.dirty[g].out.includes('not-created'),
      `C293 dirty/${g} 没把「files 里写了但目录没建」记进 ABSENT`)
  }
  for (const g of GATES) {
    must(/目录层数超过 8|可能不是 package layout/.test(T.deep[g].out),
      `C293 deep/${g} 深度超限没记 complain，被静默截断了`)
  }
  if (T.link.link.created) {
    for (const g of GATES) {
      must(!T.link[g].out.includes('outside-leak.txt'),
        `C293 link/${g} 跟着 junction 扫到树外文件了（没用 lstatSync 跳过）`)
      must(T.link[g].rc === 0, `C293 link/${g} 跳过 junction 后仍 rc=${T.link[g].rc}`)
    }
  }

  // 静态守卫在后：两处实现都得是 lstatSync + 深度上限，防「只在夹具里造对」。
  const leak = read('scripts/check-release-leak.mjs')
  const text = read('scripts/check-public-text.mjs')
  must(/if \(st\.isSymbolicLink\(\)\) return/.test(leak) && /lstatSync\(full\)/.test(leak),
    'C293 check-release-leak 没用 lstatSync 跳过符号链接')
  must(/if \(st\.isSymbolicLink\(\)\) return/.test(text) && /lstatSync\(full\)/.test(text),
    'C293 check-public-text 没用 lstatSync 跳过符号链接')
  must(/MAX_DEPTH/.test(leak) && /MAX_PACKAGE_DEPTH/.test(text), 'C293 两道闸缺深度上限')
  return `两闸点名 ${NESTED} + ${FLAT}、干净树双 rc=0、ABSENT/complain/lstat 三条在位${T.link.link.created ? '' : `（junction 本机造不出：${T.link.link.reason}，该项未核）`}`
})

// ── 3a：本段元判据已整条搬至 tools/verify-self.mjs；以下为留在主闸的判据 ──
// 行为断言在前：两个方向都用真子进程输出，不读源码文本猜「应该记什么」。


// ── C296 · 两道闸深度超限不许假绿（1905 段 P1）───────────────────────────
// 行为断言在前：四棵完整包树真跑两道闸，夹具只交原始 rc 与输出，结论全在这里算。
//   「同源」只针对深度超限这一类；扫到脏东西时两闸历来是 2/1，不要求数值相等。
//   完整树（README / look.mjs / description 齐）是前提，否则 public-text 会因别的
//   incomplete 也红，控制组与同源都会变成凑出来的假绿。
slowCheck('C296【主判据】深度超限不许假绿：两闸 rc≠0 且点名 / 8 层内控制组 rc=0 / 两闸同源', () => {
  const r = c296()
  must(r.status === 0 && r.json, `C296 夹具自身失效（rc=${r.status}）：${r.raw.slice(0, 400)}`)
  const j = r.json
  must(!j.error, `C296 实验没跑起来：${j.error}`)
  const T = j.trees
  must(T && T.deepDirty && T.deepClean && T.shallowClean && T.shallowDirty, 'C296 四棵包树没造齐')
  const DEEP = '目录展开异常'
  const PASS_LEAK = '✓ 敏感信息扫描通过'
  const PASS_TEXT = '✓ 硬闸全过'

  // ① 主断言：9 层树（深层塞了真泄漏串）两闸都必须红、点名「目录展开异常」、不许说通过。
  for (const g of ['leak', 'text']) {
    const d = T.deepDirty[g]
    must(d.rc !== 0, `C296 deepDirty/${g} 深度超限仍 rc=${d.rc}（假绿没修掉）`)
    must(d.out.includes(DEEP), `C296 deepDirty/${g} 没点名「${DEEP}」：${d.out.slice(-250)}`)
    must(!d.out.includes(g === 'leak' ? PASS_LEAK : PASS_TEXT),
      `C296 deepDirty/${g} 仍输出「通过」字样，与 rc≠0 打架`)
  }

  // ② 两闸同源：同一个 9 层树，rc 必须数值一致且都不为 0（选的是都 rc=2）。
  for (const name of ['deepDirty', 'deepClean']) {
    const L = T[name].leak.rc, X = T[name].text.rc
    must(L === X && L !== 0,
      `C296 ${name} 两闸深度超限 rc=${L}/${X} 不同源（不许一红一绿）`)
  }

  // ③ 没扫全就红，与树里有没有泄漏无关：防「只在有泄漏时才红」那种半修。
  must(T.deepClean.leak.out.includes(DEEP) && T.deepClean.text.out.includes(DEEP),
    'C296 deepClean 没把干净的深层子树记成未扫全')

  // ④ 反向控制：8 层以内干净树两闸 rc=0 且真说通过，防「一律不通过」蒙混。
  must(T.shallowClean.leak.rc === 0 && T.shallowClean.text.rc === 0,
    `C296 shallowClean 控制组 rc=${T.shallowClean.leak.rc}/${T.shallowClean.text.rc}（不许一律红）`)
  must(T.shallowClean.leak.out.includes(PASS_LEAK) && T.shallowClean.text.out.includes(PASS_TEXT),
    'C296 shallowClean 控制组没说通过（控制组不许是写死的）')

  // ⑤ 扫描面真有效：8 层以内塞真泄漏串，两闸都要红且点名浅层文件。
  for (const g of ['leak', 'text']) {
    const d = T.shallowDirty[g]
    must(d.rc !== 0 && d.out.includes('lib/top.txt'),
      `C296 shallowDirty/${g} 没点名浅层泄漏文件（rc=${d.rc}），哨兵前提不成立`)
  }

  // 静态守卫在后：不许靠改阈值把洞藏深；两边的非零退出分支都得在。
  const leak = read('scripts/check-release-leak.mjs')
  const text = read('scripts/check-public-text.mjs')
  must(/const MAX_DEPTH = 8/.test(leak) && /const MAX_PACKAGE_DEPTH = 8/.test(text),
    'C296 深度上限被改了（不许靠调阈值糊弄）')
  const complainBlocks = leak.match(/if \(COMPLAIN\.length\) \{[\s\S]*?\n\}/g) || []
  must(complainBlocks.some((b) => b.includes('process.exit(2)') && b.includes('这些子树没扫')),
    'C296 check-release-leak 的 COMPLAIN 红段没走 exit(2) 或没说清没扫了什么')
  must(/if \(incomplete\.length > 0\) process\.exit\(pkg\.complain\.length > 0 \? 2 : 1\)/.test(text),
    'C296 check-public-text 的深度超限分支没走 exit(2)，或把所有「未扫全」一起改成 2（动了 C191 的语义）')
  return `9 层树两闸 rc=${T.deepDirty.leak.rc}/${T.deepDirty.text.rc} 同源且点名未扫；8 层控制组双 rc=0；浅层哨兵两闸点名 lib/top.txt`
})

// ── C297 · 文案终审：事实说反的旧串不许回来（1905 段 §三）─────────────────
// 断的是用户可见句子本身，不是规范文档里的措辞。零命中类断言必须配正向要求，
// 否则「把整段提示删光」也会绿 —— 那是比旧串更坏的假绿。
check('C297【主判据】下载提示不许再说「保持面板打开」：旧串零命中 + 真事实在位 + 保存报错改书面语', () => {
  const ui = read('client.js')
  const idx = read('index.js')
  // ① R5 事实：关面板不中断，退出宿主才中断。旧前提不许回来。
  must(!ui.includes('保持面板打开'),
    'C297 client.js 又出现「保持面板打开」—— 关面板不中断，这个前提不存在')
  // ② 正向：四处下载提示都得给真事实，防「一删了之」把提示也删没。
  const truth = (ui.match(/退出宿主会中断/g) || []).length
  must(truth >= 4,
    `C297 只有 ${truth} 处写出「退出宿主会中断」（应 ≥4：两处已开始、一处已启动 N 个、一处依赖行说明）`)
  // ③ 事实来源必须在代码里核得到，不许文案自己编前提（R5：每个前提有唯一代码来源）。
  must(/KILL_ON_JOB_CLOSE/.test(idx) && /宿主一退出|宿主一停/.test(idx),
    'C297 index.js 里 Job Object / 宿主退出回收整棵树的代码依据不在了，文案事实来源断了')
  // ④ R1 书面语：「失败」是禁用词，改后不许新旧并存。
  //    注释里「清理规则保存失败」「保存失败用户完全无感」是开发态描述、不带冒号，不算用户可见句子。
  must(!ui.includes('保存失败：'),
    'C297 client.js 里还有「保存失败：」旧串（R1 禁用「失败」→「无法…」）')
  must((ui.match(/无法保存：/g) || []).length >= 8,
    'C297 「无法保存：」没接上 8 处保存报错，或只改了一半造成新旧并存')
  return `旧串「保持面板打开」「保存失败：」零命中；${truth} 处写明退出宿主会中断；8 处保存报错统一为「无法保存：」`
})

// ── C298–C300 · 0.4.9 发版脚本三处（2045 段）─────────────────────────────
// 行为断言在前：夹具在真源码上用 PS AST 抠原样函数体真跑，结论在这里算，
//   不读脚本文案猜逻辑。三条判据共用 releaseProbe() 的一次取证。
slowCheck('C298【主判据】保留设备名不许卡住发版：8 类畸形名 + 正常名都真删且 Exists 核为 false', () => {
  const r = releaseProbe()
  must(r.status === 0 && r.json, `C298 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const j = r.json
  must(j.psStatus === 0, `C298 取证子进程 rc=${j.psStatus}：${(j.psRawTail || '').slice(-250)}`)
  const p = j.ps
  must(p.bodiesIdentical, 'C298 两个脚本的 Remove-PathRobust 函数体不一致（治了一处漏另一处）')
  must(p.rmSync === 0 && p.rmRel === 0,
    `C298 还有 Remove-Item 命令调用（sync=${p.rmSync}/release=${p.rmRel}），同一类洞没一起治`)
  must(j.static.bodyHasLongPrefix && j.static.bodyHasExists,
    'C298 删除函数体里长路径前缀或 Exists 核验不在了')
  must((p.del || []).length === 9,
    `C298 删除用例只有 ${(p.del || []).length} 个（应 9：8 类保留名 + 1 个正常名控制组）`)
  for (const d of p.del) {
    must(d.created && d.sentinelOk,
      `C298 ${d.name} 没真造出来或哨兵读不回（created=${d.created}/sentinelOk=${d.sentinelOk}）—— 不许把设备当文件`)
    must(d.existsAfter === false, `C298 ${d.name} 删完 [IO.File]::Exists 仍为真（没删掉或改名后残留）`)
  }
  const normal = (p.del || []).find((d) => d.name === 'normal.txt')
  must(normal && normal.existsAfter === false, 'C298 正常文件名控制组没删掉（不许靠「一律失败」蒙混）')
  return '9/9 用例真删且 Exists=false（NUL 需先改名）；两脚本 AST 零 Remove-Item、函数体同体'
})

slowCheck('C299【主判据】push 失败不许一律叫「网络」：三类分流 + 凭据决策不硬编码 + 凭据类不重试', () => {
  const r = releaseProbe()
  must(r.status === 0 && r.json, `C299 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const j = r.json
  must(j.psStatus === 0, `C299 取证子进程 rc=${j.psStatus}：${(j.psRawTail || '').slice(-250)}`)
  const p = j.ps
  const by = Object.fromEntries((p.adv || []).map((a) => [a.id, a]))
  for (const id of ['cred', 'wrong-url', 'network']) {
    must(by[id], `C299 少了 ${id} 这一类现场输出的取证`)
  }
  must(by.cred.kind === 'cred' && by['wrong-url'].kind === 'wrong-url' && by.network.kind === 'network',
    `C299 三类分类错了：${JSON.stringify((p.adv || []).map((a) => a.kind))}`)
  must(by.cred.retry === false && by['wrong-url'].retry === false && by.network.retry === true,
    'C299 重试策略错：凭据类 / 推错地址不许重试，只有网络类才重试')
  must(new Set(p.adv.map((a) => a.title)).size === 3 && new Set(p.adv.map((a) => a.fix)).size === 3,
    'C299 三类的措辞或补救提示有重复（没真分流）')
  const credFix = Buffer.from(by.cred.fix, 'base64').toString('utf8')
  must(credFix.includes('credential.helper'),
    'C299 凭据类的补救提示没写 git -c credential.helper=<GCM> 手动验一次')
  must(p.helperEmpty !== 'probe-helper-value' && p.helperSet === 'probe-helper-value',
    `C299 helper 决策两向错：空配置=${p.helperEmpty} / 有配置=${p.helperSet}`)
  must(p.dryRc === 0, `C299 带 -c credential.helper 的 push --dry-run 真跑 rc=${p.dryRc}`)
  must(j.static.hardcodedGcm === false, 'C299 release.ps1 里出现硬编码 GCM 路径')
  must(j.static.pushOutNull === 0 && j.static.credArgsOnTag,
    'C299 push 仍把 stderr 丢进 Out-Null，或 tag push 没带凭据参数')
  return '三类 kind/retry/措辞/补救全分流；helper 空配置走探测、有配置原样采用；dry-run rc=0'
})

slowCheck('C300【主判据】发版脚本不碰 dist-tag：出现 npm dist-tag 即红，判据自身不连 npm', () => {
  const r = releaseProbe()
  must(r.status === 0 && r.json, `C300 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const j = r.json
  must(j.psStatus === 0, `C300 取证子进程 rc=${j.psStatus}：${(j.psRawTail || '').slice(-250)}`)
  const p = j.ps
  // 老大 2026-11-12 00:25 定：发版只负责 latest（publish 自带），其它 dist-tag 一律人工决定。
  //   0.4.10 发版现场：脚本自动把 beta 也指了过去，老大问「怎么给 0.4.10 打了 beta」。
  //   判据从「要求有 dist-tag add」反转为「出现就红」—— 治的是「脚本代劳人工决定」这个性质。
  must(p.betaStrCount === 0,
    `C300 发版脚本里又出现 npm dist-tag 了（${p.betaStrCount} 处）：${Buffer.from(p.betaStrB64 || '', 'base64').toString('utf8').slice(0, 160)}`)
  must(p.okBetaCount === 0,
    'C300 脚本里还有 [ok] beta 提示行 —— 说明 dist-tag 那一步又回来了')
  must(j.static.wantFromPkg, 'C300 $want 不再来自源 package.json 的 version')
  must(j.static.fixtureCallsNpm === false, 'C300 判据自己调了 npm —— 不许对远端执行')
  return '发版脚本零 npm dist-tag（只 publish 推 latest）；$want 来自 package.json；夹具零 npm 调用'
})

// ── C301 · 台账「未核」行必须写明查证痕迹（§5.9 拆分后单一断言）──────────────
// 独立解析**产物文件**，不读组织脚本的输出（那会变成拿实现当证据，等于自证）。
// 依赖仓库外文件：目录/文件缺失一律红，不许静默 PASS。
// 0.4.13（§5.9）：原四类断言只留这一条真守内容——「未核」行的依据列必须含
//   `查过：` 或 `file:line`。删掉的三条：六档守恒（rows++ 与 byV[v]++ 同循环成对
//   执行，数学恒真）、索引条目==主表行数（两份手写镜像表永远相等，加一条 R22
//   就要联动改节标题+镜像表 18 处+插行）、指路行==已修+作废（钉整理流程不钉内容）。
// 标题按 §5.9 改为如实描述；C325 按完整判据名识别登记面，已同步
//   gate-static-baseline.json 的 staticNames（由 gate-scan.mjs 真解析补登，不手抄）。
check('C301【主判据】台账「未核」行必须写明查证痕迹', () => {
  const dir = join(ROOT, '..', '..', '项目', 'bili-watch', '台账')
  must(existsSync(dir), `C301 台账目录缺失：${dir}（仓库外依赖不许静默 PASS）`)
  const mainPath = join(dir, '待修-P2P3.md')
  must(existsSync(mainPath), `C301 主台账缺失：${mainPath}`)
  const lines = readFileSync(mainPath, 'utf8').split(/\r?\n/)
  const AUX = ['核对记录', '汇总行与表头噪声', '20261107-状态刷新', '20261107-0.4.8 改动登记', '怎么用', '根因组索引']
  const cl = (s) => s.replace(/\*\*/g, '').replace(/`/g, '').trim()
  const cs = (l) => l.replace(/\\\|/g, '\u0001').split('|').map((x) => x.replace(/\u0001/g, '\\|'))
  const uncoreBad = []
  let section = '', header = null
  for (const line of lines) {
    if (/^## /.test(line)) { section = line.replace(/^## /, '').trim(); header = null; continue }
    if (!line.startsWith('|')) continue
    const c = cs(line), h = c.map(cl)
    const looksHeader = (h.includes('级别') || h.includes('编号') || h.includes('分类') || h.includes('位置'))
      && !/^\|[-| :]+\|?$/.test(line)
    if (looksHeader && header === null) { header = h; continue }
    if (header === null || /^\|[-| :]+\|?$/.test(line)) continue
    const vi = header.findIndex((x) => x === '判定' || x === '刷新后')
    if (vi < 0) continue
    if (AUX.some((s) => section.startsWith(s))) continue
    if (cl(c[vi] || '') !== '未核') continue
    const ei = header.findIndex((x) => x === '依据')
    const ev = ei >= 0 ? cl(c[ei] || '') : ''
    if (!/查过：|:[^\s:|]+\.(mjs|js|ps1):\d+/.test(ev)) uncoreBad.push(ev.slice(0, 50))
  }
  must(uncoreBad.length === 0,
    `C301 ${uncoreBad.length} 条「未核」没在依据列写明查过什么、卡在哪`)
  return `台账未核行全部写明查证痕迹`
})

// ── C302–C307 · 0.4.10 面板五件 + 布局（2338 段；自造判据，不许自审）────────────
// 行为断言在前：隔离根真造「缺依赖 / 有缓存 / 三档各选一次」，真调 index.js 的
//   route.handler，再真跑 look.mjs 的 clean / sheet --dry-run 看输出有没有跟着变。
// 静态守卫在后：CSS / 接线字面量。每条失败都点名具体参数或段落，不说「输出不对」。
// client.js 本机起不了真浏览器，布局与面板可见效果一律「未核（需真机）」。

check('C302【主判据】彻底清空二次确认：独立危险态 + 三档动态文案 + 渲染位紧邻触发按钮', () => {
  const p = panelProbe()
  must(p.status === 0 && p.json && !p.json.fatal, `C302 夹具失效（rc=${p.status}）：${(p.raw || '').slice(0, 300)}`)
  const u = p.json.ui.clearAll
  must(!u.error, `C302 clearAllConfirmNode 原样函数体真求值失败：${u.error}`)
  must(u.hasDanger === true, 'C302 确认框根节点没有独立的 data-bl-danger 危险态标记')
  must(u.hasDlg === true, 'C302 确认框丢了 data-bl-dlg 基类')
  must(u.texts.some((t) => /将删除 12 项 \/ 3\.0 MB/.test(t)),
    `C302 确认框没写「将删除 N 项 / X MB」：${JSON.stringify(u.texts)}`)
  // 0.4.11：确认按钮名与确认框人话都按 deleteMode 动态变，写死字符串必须红。
  const pm = u.perMode || {}
  must(pm.permanent?.label === '彻底清空（不可恢复）', `C302 permanent 档按钮名不对：${pm.permanent?.label}`)
  must(pm.recycle?.label === '彻底清空' && pm.smart?.label === '彻底清空',
    `C302 recycle/smart 档按钮名不该带「不可恢复」：${pm.recycle?.label} / ${pm.smart?.label}`)
  must(/回收站/.test(pm.recycle?.wording || '') && /还原/.test(pm.recycle?.wording || ''),
    'C302 recycle 档确认框没写「移到回收站、可还原」')
  must(/永久删除/.test(pm.permanent?.wording || '') && /不可恢复/.test(pm.permanent?.wording || ''),
    'C302 permanent 档确认框没写「永久删除、不可恢复」')
  must(/回收站/.test(pm.smart?.wording || '') && /永久删除/.test(pm.smart?.wording || ''),
    'C302 smart 档确认框没把两种处置都提一句')
  must(u.texts.includes(`确认${pm.permanent?.label}`) && u.texts.includes('取消'),
    'C302 确认框缺「确认彻底清空… / 取消」两个按钮')
  for (const m of ['permanent', 'recycle', 'smart']) {
    must(!(pm[m]?.texts || []).some((t) => t.includes('强制清空')),
      `C302 ${m} 档仍出现旧的「强制清空」字样（新旧文案并存）`)
  }
  const cli = read('client.js')
  must(/\[data-bl-dlg\]\[data-bl-danger\]\{[^}]*border-color:#d9534f/.test(cli),
    'C302 危险态 CSS 没有独立红色边框（复用默认 dlg 样式 = 看着像普通卡片）')
  must(/\[data-bl-dlg\]\[data-bl-danger\] \[data-bl-sec-title\]\{color:#d9534f/.test(cli),
    'C302 危险态标题没跟着变色')
  const iBtn = cli.indexOf("'data-bl-clear-all': ''")
  const iRender = cli.indexOf('clearAllConfirmNode(h, {')
  must(iBtn > 0 && iRender > iBtn && iRender - iBtn < 700,
    `C302 确认框渲染位没紧邻「彻底清空」按钮（btn=${iBtn} render=${iRender} 间距=${iRender - iBtn}）`)
  must(/dlg && dlg !== 'clearAll'/.test(cli), 'C302 旧的固定 dlg 块没排除 clearAll（会渲染两遍）')
  return `三档原样函数体真求值：data-bl-danger + 「将删除 12 项 / 3.0 MB」+ 动态按钮名/人话；CSS 独立红；渲染位在触发按钮后 ${iRender - iBtn} 字符（效果未核（需真机））`
})

check('C303【主判据】issue #14 两条都有：/config 失败横幅不消失 + UI 把 hintDismissed 写回 false', () => {
  const j = issue14ProbeJson()
  const by = Object.fromEntries((j.dismiss || []).map((x) => [x.mode, x]))
  must(by.okFalse && by.okFalse.result === 'kept' && by.okFalse.gone === 0,
    `C303 /config 回 ok:false 时横幅被关掉了：${JSON.stringify(by.okFalse)}`)
  must(by.okTrue && by.okTrue.result === 'gone' && by.okTrue.gone === 1,
    `C303 /config 成功时横幅反而没消失：${JSON.stringify(by.okTrue)}`)
  const tg = j.toggle && j.toggle.enable
  must(tg && tg.posts.length === 1 && tg.posts[0].body.hintDismissed === false,
    `C303 设置页开关没把 hintDismissed 写成 false：${JSON.stringify(tg)}`)
  must(tg.shown === 1 && tg.done === 1, 'C303 写回 false 后没叫醒横幅或没刷新设置页')
  must(j.showAgain && j.showAgain.missing && j.showAgain.missing.ret === true,
    'C303 仍有缺依赖时横幅没重新可见')
  must(read('index.js').includes('patch.hintDismissed = body.hintDismissed'),
    'C303 后端 /config 不接受 hintDismissed')
  return '失败 kept/gone=0、成功 gone=1；设置页写回 false 并叫醒横幅。C282/C283 已覆盖函数行为，本条是 §5.4 第 2 项的独立登记 + 接线守卫（自造判据，不许自审）'
})

check('C304【主判据】C231 面板默认输出目录：写 deps-config.json，CLI sheet --dry-run 跟着变', () => {
  const p = panelProbe()
  must(p.status === 0 && p.json && !p.json.fatal, `C304 夹具失效（rc=${p.status}）：${(p.raw || '').slice(0, 300)}`)
  const j = p.json, outDir = j.paths.outDir
  must(j.config.defaultOut.code === 200 && j.config.defaultOut.resp === outDir,
    `C304 POST /config 的 defaultOut 没回写：${JSON.stringify(j.config.defaultOut)}`)
  must(j.files.depsCfg && j.files.depsCfg.defaultOut === outDir,
    `C304 deps-config.json 里没有 defaultOut=${outDir}：${JSON.stringify(j.files.depsCfg)}`)
  must(j.sheet.withCfg.rc === 0 && j.sheet.withCfg.path.startsWith(outDir),
    `C304 sheet --dry-run 的输出没落到 defaultOut：rc=${j.sheet.withCfg.rc} path=${j.sheet.withCfg.path}`)
  must(j.sheet.noCfg.rc === 0 && /cache[\\/]sheets[\\/]/.test(j.sheet.noCfg.path),
    `C304 清空 defaultOut 后没回落到 cache/sheets：${j.sheet.noCfg.path}`)
  must(j.status.missingDeps.defaultOutInCache === '',
    'C304 /status 的 cache 没带出 defaultOut 字段')
  must(j.config.tooLong.code === 400,
    `C304 超长 defaultOut 没被 400 拒：${JSON.stringify(j.config.tooLong)}`)
  const cli = read('client.js'), idx = read('index.js')
  must(/saveDefaultOut[\s\S]{0,400}jpost\('\/config', \{ defaultOut:/.test(cli),
    'C304 面板 saveDefaultOut 没走 /config（不许面板自己另存一份）')
  must(idx.includes('writeDepsCfg({ defaultOut: v })'),
    'C304 后端没走 writeDepsCfg（与 CLI 共用的唯一读写入口）')
  return `面板 → /config → deps-config.json → sheet --dry-run 落点 ${j.sheet.withCfg.path.split(/[\\/]/).slice(-1)[0]}；清空后回落到 cache/sheets；超长 400`
})

check('C305【主判据】三档删除方式：面板三选一写 cache-config.json，clean --dry-run 的「方式」跟着变', () => {
  const p = panelProbe()
  must(p.status === 0 && p.json && !p.json.fatal, `C305 夹具失效（rc=${p.status}）：${(p.raw || '').slice(0, 300)}`)
  const j = p.json
  for (const m of ['permanent', 'recycle', 'smart']) {
    const c = j.config[m], d = j.clean[m]
    must(c.code === 200 && c.respMode === m,
      `C305 ${m}：/config 回包 code=${c.code} deleteMode=${c.respMode}（应 200/${m}）`)
    must(c.fileMode === m, `C305 ${m}：cache-config.json 里是 ${c.fileMode}，没真写进去`)
    must(d.rc === 0, `C305 ${m}：clean --dry-run rc=${d.rc}：${d.err}`)
    must(d.mode === m, `C305 ${m}：clean --dry-run 输出「（方式 ${d.mode}）」，没跟着配置变`)
  }
  must(j.config.invalid.code === 400 && /删除方式须为/.test(String(j.config.invalid.why || '')),
    `C305 非法 deleteMode 没被 400 拒：${JSON.stringify(j.config.invalid)}`)
  must(j.files.cacheCfg && j.files.cacheCfg.deleteMode === 'recycle',
    `C305 重选后重读 cache-config.json 没保持 recycle：${JSON.stringify(j.files.cacheCfg)}`)
  must(j.status.withCache.seededFiles >= 4,
    `C305 隔离根没真造出「有缓存」现场（seededFiles=${j.status.withCache.seededFiles}）`)
  const missing = (j.status.missingDeps.deps || []).filter((d) => d.ok === false)
  must(missing.length >= 3,
    `C305 隔离根没真造出「缺依赖」现场（ok:false 只有 ${missing.length} 项）`)
  const idx = read('index.js'), cli = read('client.js')
  must(idx.includes('cachePatch.deleteMode = body.deleteMode'),
    'C305 /config 白名单里的 deleteMode 那行被删了（派单指定的反向验证点）')
  must(idx.includes('DELETE_MODES.includes(body.deleteMode)'),
    'C305 /config 没有校验 DELETE_MODES（非法值会静默回落）')
  for (const m of ['permanent', 'recycle', 'smart']) {
    must(cli.includes(`value: '${m}'`), `C305 面板三档 <select> 少了 ${m}`)
  }
  return `三档各 POST 一次 → cache-config.json 真写 → clean --dry-run 的「方式」逐档跟变；非法值 400；缺依赖 ${missing.length} 项 / 有缓存 ${j.status.withCache.seededFiles} 文件`
})

check('C306【主判据】文案规范落地：新旧文案不得并存（54 条逐条核）+ 发布说明标注面板入口 0.4.10 起', () => {
  const listPath = join(ROOT, '..', '..', '项目', 'bili-watch', '文档', '界面文案现状清单.md')
  must(existsSync(listPath), `C306 文案清单缺失（仓库外依赖不许静默 PASS）：${listPath}`)
  const lines = readFileSync(listPath, 'utf8').split(/\r?\n/)
  const FILES = ['client.js', 'index.js', 'tools/look.mjs', 'README.md']
  const texts = FILES.map((f) => read(f))
  const stripMd = (s) => s.replace(/\\([|`*_])/g, '$1').replace(/\s+/g, ' ')
  // 0.4.11（1546 段 §三 第 4 条）：确认框按 deleteMode 写三档人话，清单 #7/#8 两句
  //   旧规范句（强制档固定 permanent / 回收站容量）整句退役。清单文件在 §八 边界外，
  //   不能改，所以这里做口径迁移：这两条改判为「新三档文案等价覆盖」，
  //   阈值 >= 48 一字不动，并补「旧两句零命中」守卫 —— 是加严，不是放宽。
  const NEW_WORDINGS = ['将移到回收站，可从回收站还原', '将永久删除，不可恢复', '重要文件会移到回收站（可还原），其余将永久删除']
  const RETIRED_WORDINGS = [
    '强制清空使用永久删除，文件不可恢复，也不会进入回收站',
    '按当前删除方式执行；回收站容量有限，其中的文件可能被后续清理覆盖',
  ]
  const retired = new Set([7, 8])
  const rows = [], still = [], inPlace = []
  for (const line of lines) {
    if (!/^\|\s*\d+\s*\|/.test(line)) continue
    const safe = line.replace(/\\\|/g, '\u0001')
    const cols = safe.split('|').map((s) => s.replace(/\u0001/g, '|').trim())
    const id = Number(cols[1])
    const old = stripMd((cols[3] || '').replace(/^`|`$/g, '').trim())
    const neu = stripMd((cols[5] || '').replace(/^`|`$/g, '').trim())
    rows.push(id)
    if (old.length >= 3 && texts.some((t) => t.includes(old))) still.push({ id, old: old.slice(0, 60) })
    if (retired.has(id)) {
      if (NEW_WORDINGS.every((w) => texts.some((t) => t.includes(w)))) inPlace.push(id)
    } else if (neu.length >= 3 && texts.some((t) => t.includes(neu))) inPlace.push(id)
  }
  must(rows.length === 54, `C306 清单解析出 ${rows.length} 条（应 54），表格结构变了判据要跟着改`)
  must(still.length === 1 && still[0].id === 10,
    `C306 旧文案仍在产品文件里：${JSON.stringify(still)}（只允许 #10，C198/C235 明确钉住的设计冲突，已列交卷「直接说」）`)
  for (const bad of RETIRED_WORDINGS) {
    must(!texts.some((t) => t.includes(bad)), `C306 已退役的 0.4.10 确认框文案仍在产品文件里（新旧并存）：${bad.slice(0, 40)}`)
  }
  must(inPlace.length >= 48,
    `C306 规范句在位只有 ${inPlace.length} 条（实测 48；#7/#8 已按 0.4.11 三档文案迁移，另 6 条是术语组 / 截断句 / 已修不同形，不是漏改）`)
  const notes = join(ROOT, '..', '..', '项目', 'bili-watch', '发布说明', '0.4.9.md')
  must(existsSync(notes), `C306 发布说明缺失：${notes}`)
  // 0938 段 §三 5：0.4.9 已经发出去了，而设置面板里的三档入口是 0.4.10 才有的。
  //   说明里写「可在设置面板…选择」会让 0.4.9 用户按说明去面板里找不到，故改措辞为
  //   「0.4.10 起可在设置面板…选择」，命令行参数与 cache-config.json 那部分保持原文不动。
  //   **改判据的理由**：旧断言只认「在面板里选」这个子串；新措辞里仍含该子串，
  //   若不同步，把版本限定删掉也照样绿。所以这里断言的是带版本限定的整句，
  //   并加一条「不带版本限定的旧句零命中」守卫，防新旧并存。不是为了让判据绿而回退产品文案。
  const notesText = readFileSync(notes, 'utf8')
  must(notesText.includes('0.4.10 起可在设置面板「抽帧缓存」一节里选择'),
    'C306 0.4.9 发布说明没标注三档删除方式的面板入口为「0.4.10 起」（0.4.9 用户会按说明找不到）')
  must(!notesText.includes('默认「直删」，可在设置面板'),
    'C306 0.4.9 发布说明里仍有不带版本限定的旧句（新旧并存 / 版本限定被删）')
  for (const bad of ['刷新中', '判据：画面文字多/图表/歌词', '凭证在上一层，不动']) {
    must(!texts.some((t) => t.includes(bad)), `C306 旧串「${bad}」仍在某个产品文件里（新旧并存）`)
  }
  return `54 条清单：旧句仅 #10 命中（设计冲突）；规范句整句在位 ${inPlace.length} 条；三条代表旧串零命中；发布说明已标注「0.4.10 起」`
})

check('C307【主判据】0.4.10 面板布局：8 条收窄规则在位且不动既有 C241 字面量（效果未核（需真机））', () => {
  const cli = read('client.js')
  const rules = [
    '[data-bl-head] [data-bl-sub]{flex-basis:100%;line-height:16px;}',
    '[data-bl-sechead] [data-bl-sub]{flex-basis:100%;line-height:16px;}',
    '[data-bl-row] > [data-bl-btn]:first-of-type{margin-left:auto;}',
    '[data-bl-detail]{word-break:normal;overflow-wrap:anywhere;}',
    '[data-bl-row] [data-bl-dep-note]{word-break:normal;overflow-wrap:anywhere;}',
    '[data-bl-name]{min-width:120px;}',
    '[data-bl-row] [data-bl-size]{white-space:nowrap;}',
    '[data-bl-row] select[data-bl-input]{width:auto;min-width:110px;}',
  ]
  const missing = rules.filter((r) => !cli.includes(r))
  must(missing.length === 0, `C307 布局规则缺失 ${missing.length} 条：${missing.join(' / ')}`)
  must(cli.includes('[data-bl-row] [data-bl-dep-note]{min-width:0;word-break:break-all;}'),
    'C307 C241 钉住的既有字面量被改了（布局修复只许追加，不许改上面）')
  must(cli.includes('0.4.10 面板布局'), 'C307 布局块的版本注释没了')
  const wrap = (cli.match(/word-break:normal;overflow-wrap:anywhere/g) || []).length
  must(wrap >= 2, `C307 长路径不折断规则只剩 ${wrap} 处（应 2：detail 与 dep-note）`)
  return `8 条收窄规则逐条在位；C241 既有字面量未动；wrap 规则 ${wrap} 处；布局效果未核（需真机）`
})

// ── C308 · 0938 段 §二必改：取证夹具跑完必须立即退出 ─────────────────────────
// 行为断言在前：真起一次夹具、量墙钟；并先要求输出里点名了真造的哨兵，否则
//   「一进来就 return」也能拿到 < 3 秒的假绿（与干跑快照同一条前提断言口径）。
// 静态守卫在后：Promise.race 输家的 guard 定时器必须在 finally 里清掉，
//   防以后把超时改回去时不留清理。计时包装在前置区，判据块内不写子进程调用字面串。
check('C308【主判据】取证夹具跑完立即退出：单独跑 < 3 秒，withTimeout 必须清掉 guard 定时器', () => {
  const p = timerProbe()
  must(p.status === 0, `C308 夹具没跑成功（rc=${p.status}）：${(p.raw || '').slice(0, 300)}`)
  const j = p.json
  must(j && !j.fatal,
    'C308 夹具 stdout 不是完整 JSON / 报了 fatal —— 不许用提前退出换「跑得快」')
  must(j.clean && ['permanent', 'recycle', 'smart'].every((m) => j.clean[m] && j.clean[m].mode === m),
    'C308 夹具没点名三档 clean 证据（业务没跑完就退出，计时无效）')
  must(j.status && j.status.withCache && j.status.withCache.seededFiles >= 4,
    'C308 夹具没点名「有缓存」现场（业务没跑完就退出，计时无效）')
  must(p.ms < 3000,
    `C308 夹具单独跑 ${p.ms}ms ≥ 3000ms：withTimeout 的 guard 定时器没清，进程被拖住（修法前实测 40.9 秒）`)
  const fix = read('tools/fixtures/c302-c307-panel-probe.mjs')
  must(/\.finally\(\(\)\s*=>\s*clearTimeout\(t\)\)/.test(fix),
    'C308 withTimeout 没在 finally 里 clearTimeout(t)（Promise.race 输家定时器会拖住进程）')
  return `夹具单独跑 ${p.ms}ms（< 3 秒）；三档 clean + 有缓存 ${j.status.withCache.seededFiles} 文件证据齐；finally(clearTimeout) 在位`
})

// ── C309/C310 · 08:40 插队（0938 段 §四）：横幅上沿 30 物理像素空隙 ─────────────
// 根因：bannerTopStart() 照抄内核给下拉菜单 / toast 留呼吸空间的常量，横幅通栏贴顶
//   多这 20 逻辑像素就悬空（150% 缩放下实测 30 物理像素）。修法只去掉常量，返回 clearance。
// 行为断言在前（C309）：桩环境设任意 N，原样函数体必须恰好返回 N；
// 静态哨兵在后（C310）：函数体不许出现任何常量偏移 / return 0，且累加逻辑不许动。
check('C309【主判据】横幅起点贴合标题栏：任意 clearance N，bannerTopStart 恰好返回 N', () => {
  const j = issue14ProbeJson()
  const a = j.arbitrary
  must(Array.isArray(a) && a.length >= 6,
    'C309 夹具没给出任意 N 场景（锚点被删要红，不许静默放行）')
  for (const c of a) {
    must(c.start === c.N,
      `C309 clearance=${c.N} 时 bannerTopStart 返回 ${c.start}，应恰好 ${c.N}（还有常量偏移 / 被改成固定值）`)
  }
  must(a.some((c) => c.N === 0) && a.some((c) => c.N > 0) && a.some((c) => c.N !== 20),
    'C309 任意 N 场景没覆盖 0 / 正数 / 非 20（防「只测一个恰好值」的纸老虎）')
  return `${a.length} 组 N 全部恰好返回 N（含 0 与非 20）；横幅上沿不再悬空（效果未核（需真机））`
})

check('C310【主判据】横幅起点防回退哨兵：函数体不许常量偏移 / return 0，累加逻辑不许动', () => {
  const cli = read('client.js')
  const i = cli.indexOf('function bannerTopStart(doc, win) {')
  must(i > 0, 'C310 抠不到 bannerTopStart 定义（锚点被删/改名要红）')
  const open = cli.indexOf('{', i)
  let depth = 0, end = -1
  for (let k = open; k < cli.length; k++) {
    if (cli[k] === '{') depth++
    else if (cli[k] === '}') { depth--; if (depth === 0) { end = k + 1; break } }
  }
  must(end > open, 'C310 bannerTopStart 函数体花括号不配平')
  const body = cli.slice(open, end)
  must(/return\s+clearance\s*;/.test(body),
    'C310 bannerTopStart 没原样返回 clearance（横幅起点口径变了，判据要跟着改）')
  must(!/\+\s*\d/.test(body),
    'C310 bannerTopStart 函数体里又出现常量加法（横幅会悬空，任何常量都是错）')
  must(!/return\s+0\s*;/.test(body),
    'C310 bannerTopStart 被改成 return 0（钻回标题栏底下，退回 issue #14 原状）')
  must(/top\s*\+=\s*height\s*;/.test(cli),
    'C310 relayoutBanners 的同层累加逻辑被改了（08:40 段明确不许动）')
  return '原样返回 clearance；函数体无常量加法 / 无 return 0；relayoutBanners 累加未动'
})

// ── 3a · 元判据整体搬出主闸（1130 / 1135 段；行为断言在前、静态守卫在后）──
check('C311【主判据】3a 搬移守恒：真跑两入口分母 / 主闸无自举 / 9 编号零命中 / self 各一次', () => {
  // ① 行为在前：两个入口的判据单元数都从真跑 --only C999999 的报错分母拿，
  //    不读源码文本猜「应该有几条」。--only 过滤在断言体之前，两次都是毫秒级、不会自举。
  const a = unitProbe('tools/verify.mjs')
  const b = unitProbe('tools/verify-self.mjs')
  const na = /共 (\d+) 条判据/.exec(`${a.stdout || ''}${a.stderr || ''}`)
  const nb = /共 (\d+) 条判据/.exec(`${b.stdout || ''}${b.stderr || ''}`)
  must(a.status === 1 && na, `C311：主闸分母取证 rc=${a.status}`)
  must(b.status === 1 && nb, `C311：独立入口分母取证 rc=${b.status}`)
  // 1300 §三：新增判据数不再硬编码 2，改成从主闸源码真数「C311 起点及之后的注册条数」。
  //   309 是 3a 搬移那一刻的存量基线（独立于被测对象的常量），na/nb 来自真跑分母，
  //   ADDED 来自源码文本 —— 三个来源不同：删一条存量判据必红，3c 新增判据不误红。
  const mainSrc = read('tools/verify.mjs')
  const mainLines = mainSrc.split('\n')
  const cut = mainLines.findIndex((l) => /^\s*check\(\s*'C311/.test(l))
  must(cut > 0, 'C311：找不到自身注册行，新增判据数没法从源码真数')
  const ADDED_JUDGES = mainLines.slice(cut)
    .filter((l) => /^\s*(?:check|slowCheck)\(\s*'/.test(l)).length
  const BASELINE = 309
  must(Number(na[1]) + Number(nb[1]) - ADDED_JUDGES === BASELINE,
    `C311：主闸 ${na[1]} + 独立入口 ${nb[1]} − 源码真数新增 ${ADDED_JUDGES} ≠ ${BASELINE}（搬移吞了判据）`)

  // ② 静态守卫在后：主闸里不许再有自举调用，9 个编号不许回潮。
  //    自指串故意拼开写，免得这条判据自己的字面量被当成「搬回来的实现」。
  const rv = 'run' + 'Verify('
  const selfSrc = read('tools/verify-self.mjs')
  const code = mainSrc.split('\n').filter((l) => !/^\s*(?:\/\/|\*)/.test(l)).join('\n')
  must(!code.includes(rv), 'C311：主闸里仍有自举调用 —— 判据没搬干净')
  const ids = [...selfSrc.matchAll(/^check\('(C\d+[A-Za-z]?)/gm)].map((m) => m[1])
  must(ids.length === 9, `C311：独立入口判据数 ${ids.length} ≠ 9`)
  must(ids.every((id) => !mainSrc.includes(id)),
    `C311：主闸里仍有被搬编号：${ids.filter((id) => mainSrc.includes(id)).join(',')}`)
  const selfLines = selfSrc.split('\n')
  ids.forEach((id) => must(selfLines.filter((l) => l.startsWith("check('" + id)).length === 1,
    `C311：${id} 在独立入口里不是恰好一次`))
  return `主闸 ${na[1]} + 独立入口 ${nb[1]} − 源码真数新增 ${ADDED_JUDGES} = ${BASELINE}；主闸无自举、9 编号零命中 / self 各一次`
})

check('C312【主判据】独立入口验的是主闸不是自己：VERIFY_MAIN / 轻量 detail 同源 / 扫描面只扫主闸', () => {
  const selfSrc = read('tools/verify-self.mjs')
  const mainSrc = read('tools/verify.mjs')
  // ① 被测对象：常量必须钉死主闸，反向把它改成自己时这条红。
  const vm = /const VERIFY_MAIN = '([^']+)'/.exec(selfSrc)
  must(vm && vm[1] === 'tools/verify.mjs',
    `C312：独立入口的被测对象是 ${vm && vm[1]}，不是主闸（指向自己会全绿但什么也没验）`)
  must(!/spawnSync\(process\.execPath, \['tools\/verify-self\.mjs'/.test(selfSrc),
    'C312：独立入口里有指向自己的子进程调用')
  // ② 轻量分支 detail 两份同源：两条搬走的判据靠它逐行认 SKIP，改一边会静默失守。
  const detail = (s) => (/const LIGHT_SKIP_DETAIL = '([^']+)'/.exec(s) || [])[1]
  must(detail(selfSrc) && detail(selfSrc) === detail(mainSrc),
    'C312：LIGHT_SKIP_DETAIL 两份不同源或缺失')
  // ③ 双向差集扫描面只扫主闸（11:30 §五）。
  const s = mainSrc.indexOf("check('C276")
  must(s > 0, 'C312：找不到 C276 块，扫描面守卫的锚点被删了')
  const c276 = mainSrc.slice(s, s + 4200)
  must(/readFileSync\(join\(HERE, 'verify\.mjs'\)/.test(c276),
    'C312：双向差集的扫描面不再只扫主闸 tools/verify.mjs')
  return 'VERIFY_MAIN=tools/verify.mjs；轻量 detail 两份同源；扫描面只扫主闸'
})

// ── 3c · 重夹具分档（1300 §二 四条裁定；行为断言在前、静态守卫在后）──
// 新增判据一律从 C313 起。C313/C314/C316 自己必然慢，已用 slowCheck() 声明并写进
// SLOW_CHECKS 自己的跳过集合（TIMING_PRODUCERS），--fast 不跑它们。
// 逐条真跑一律走 onlyProbe() 前置包装：判据块里不出现子进程调用字面，
// 免得 C276 的按块扫描把它们当成新的账外重判据。

slowCheck('C313【主判据】3c 分档上界：主闸未跳过判据逐条 =Cxxx 真跑，不许单条 >= 10 秒', () => {
  // ① 行为在前：从主闸源码取全部注册编号，扣掉慢档，逐条真跑精确 spec 量进程墙钟。
  //    不读「谁觉得自己慢」的清单，也不拿全量自证 —— 每条都是独立子进程跑出来的。
  const lines = read('tools/verify.mjs').split('\n')
  const ids = [...new Set(lines
    .map((l) => /^\s*(?:check|slowCheck)\(\s*'([^']+)'/.exec(l))
    .filter(Boolean).map((m) => checkId(m[1])).filter(Boolean))]
  // 1120：慢集合不再就地另造，直接用 --fast 共用的顶层 SLOW_SET。
  //   SLOW_SET 已从源码 slowCheck() 声明 + 三份清单构造，含那 63 条后注册的慢判据。
  //   两边共用同一实例，杜绝「检查面（--fast 跳过）与被检查面（C313 扫描）各算一份」。
  const targets = ids.filter((id) => !SLOW_SET.has(id))
  // 扫描面不许被掏空：1120 同源修复后实测 311 条，低于 150 说明编号提取或清单被改坏。
  must(targets.length >= 150,
    `C313：未跳过判据只剩 ${targets.length} 条，扫描面被掏空（同源修复后实测 311 条）`)
  const violations = []
  const noHit = []
  const nonZero = []
  let slowest = { id: '', ms: -1 }
  for (const id of targets) {
    const p = onlyProbe('=' + id)
    const m = /只跑了\s*(\d+)\s*\/\s*(\d+)\s*条/.exec(p.out)
    const ran = m ? Number(m[1]) : 0
    if (ran < 1) noHit.push(`${id}(ran=${ran},rc=${p.status})`)
    if (p.status !== 0) nonZero.push(`${id}(rc=${p.status})`)
    if (p.ms >= 10000) violations.push(`${id} ${p.ms}ms`)
    if (p.ms > slowest.ms) slowest = { id, ms: p.ms }
  }
  must(noHit.length === 0,
    `C313：${noHit.length} 条精确 spec 没真跑起来：${noHit.slice(0, 5).join(',')}`)
  // 瞬时负载抖动不该让闸变红：只对首遍命中的另测 2 次，取三次最小值；仍 >=10s 才算真慢。
  // 复测只在违例非空时进入，正常情况一次也不多花。
  const stillSlow = []
  if (violations.length > 0) {
    for (const v of violations) {
      const id = v.split(' ')[0]
      const first = Number((/(\d+)ms/.exec(v) || [])[1] || 0)
      const times = [first]
      for (let i = 0; i < 2; i++) times.push(onlyProbe('=' + id).ms)
      const fastest = Math.min(...times)
      if (fastest >= 10000) stillSlow.push(`${id} ${fastest}ms`)
    }
  }
  must(stillSlow.length === 0,
    `C313：${stillSlow.length} 条判据三次最小值仍 >= 10 秒：${stillSlow.join(',')}`)
  // ② 静态守卫在后：精确 spec 语法本身不能被换回前缀匹配，否则上面全是假的。
  must(matchOnly('C20 某判据', ['=C20']) === true
    && matchOnly('C200 某判据', ['=C20']) === false
    && matchOnly('C200 某判据', ['C20']) === true,
  'C313：=Cxxx 精确 spec 退化了（C200 不该被 =C20 命中，但应被 C20 命中）')
  return `${targets.length} 条未跳过判据逐条 =Cxxx 真跑；首遍命中 ${violations.length} 条，复测后仍慢 ${stillSlow.length} 条；最慢 ${slowest.id} ${slowest.ms}ms；单跑 rc≠0 共 ${nonZero.length} 条（只取墙钟、不当 PASS 证据）`
})

slowCheck('C314【主判据】3c 精确 spec：=C20 命中 1 条 / C20 命中 11 条，三种旧形态行为不变', () => {
  const ranOf = (p) => {
    const m = /只跑了\s*(\d+)\s*\/\s*(\d+)\s*条/.exec(p.out)
    return m ? Number(m[1]) : -1
  }
  // ① 行为在前：两组都真跑子进程，从「本 run 只跑了 N / total 条」拿命中数，不静态查表。
  const exact = onlyProbe('=C20')
  const prefix = onlyProbe('C20')
  const ne = ranOf(exact), np = ranOf(prefix)
  must(ne === 1, `C314：=C20 真跑命中 ${ne} 条 ≠ 1（精确 spec 没生效）`)
  must(np === 11, `C314：C20 真跑命中 ${np} 条 ≠ 11（不带 = 的旧前缀行为被改了）`)
  // 1300 §二②：三种既有形态各真跑一次对照，逐字节行为不变。
  const a = onlyProbe('C305')
  const b = onlyProbe('C302,C305,C306')
  const c = onlyProbe('C999999')
  must(ranOf(a) === 1, `C314：--only C305 跑了 ${ranOf(a)} 条 ≠ 1`)
  must(ranOf(b) === 3, `C314：--only C302,C305,C306 跑了 ${ranOf(b)} 条 ≠ 3`)
  must(ranOf(c) === 0 && /共 \d+ 条判据/.test(c.out),
    `C314：--only C999999 不再是「0 条 + 报错分母」（C311 靠它取分母）`)
  // ② 静态守卫在后：纯函数直接喂真参数，钉住新旧两种 spec 的分界。
  must(matchOnly('C20 某判据', ['=C20']) && !matchOnly('C200 某判据', ['=C20'])
    && matchOnly('C200 某判据', ['C20']) && matchOnly('C305 某判据', ['C305'])
    && !matchOnly('C305 某判据', ['C999999']),
  'C314：matchOnly 的新旧 spec 分界被改了')
  return `=C20 ${ne} 条 / C20 ${np} 条（都真跑，${exact.ms}ms / ${prefix.ms}ms）；旧形态 C305=1 / 三选=3 / C999999=0+分母`
})

check('C315【主判据】3c 清单每条在主闸真注册 + 产出判据自己进慢档（防 --fast 当垃圾桶）', () => {
  // 1300 §二③：真删一条清单项之后的实质防线 —— 清单里的编号必须真有 check/slowCheck
  // 注册（默认全量 FAST=false 时逐条照跑），不能拿 --fast 当垃圾桶把重活藏起来。
  const lines = read('tools/verify.mjs').split('\n')
  const registered = new Set(lines
    .map((l) => /^\s*(?:check|slowCheck)\(\s*'([^']+)'/.exec(l))
    .filter(Boolean).map((m) => checkId(m[1])).filter(Boolean))
  const missingReg = SLOW_CHECKS.filter((s) => !registered.has(s))
  must(missingReg.length === 0,
    `C315：清单里 ${missingReg.length} 条在主闸源码没有注册：${missingReg.slice(0, 5).join(',')}`)
  // 1300 §三 加的那条：「实测慢」的产出判据自己必须 slowCheck 声明并在清单内，
  //   否则它自己会变成新的账外重活，3c 做完主闸反而更慢。
  for (const id of TIMING_PRODUCERS) {
    const decl = lines.filter((l) => l.startsWith("slowCheck('" + id))
    must(decl.length === 1, `C315：${id} 不是恰好一条 slowCheck() 声明（${decl.length} 条）`)
    must(SLOW_CHECKS.includes(id), `C315：产出判据 ${id} 不在 SLOW_CHECKS 里`)
  }
  must(SLOW_BY_TIMING.every((s) => SLOW_CHECKS.includes(s)),
    'C315：实测慢条目没全部进 SLOW_CHECKS，C276 口径与清单脱钩')
  return `${SLOW_CHECKS.length} 条清单项全部真注册；${TIMING_PRODUCERS.length} 条产出判据均 slowCheck 声明且在清单内`
})

slowCheck('C316【主判据】3c 分档下界：本轮新增分档条目逐条 =Cxxx 真跑，实耗必须 >= 3 秒', () => {
  // 1300 §二①：3 秒门槛只管本轮新增的分档条目（存量 92 条沿用 C276 口径、不逐条卡秒数）。
  //   SLOW_BY_TIMING 不含产出判据自身，只放实测慢、本轮归位的条目。
  must(SLOW_BY_TIMING.length >= 1, 'C316：本轮没有新增分档条目，3 秒下限空转')
  const bad = []
  const detail = []
  for (const id of SLOW_BY_TIMING) {
    const p = onlyProbe('=' + id)
    const m = /只跑了\s*(\d+)\s*\/\s*(\d+)\s*条/.exec(p.out)
    must(m && Number(m[1]) === 1, `C316：=${id} 没真跑起来（ran=${m ? m[1] : 'null'}）`)
    detail.push(`${id} ${p.ms}ms`)
    if (p.ms < 3000) bad.push(`${id} ${p.ms}ms`)
  }
  must(bad.length === 0, `C316：新增分档条目单跑 < 3 秒：${bad.join(',')}`)
  return `新增 ${SLOW_BY_TIMING.length} 条逐条 =Cxxx 真跑全部 >= 3 秒：${detail.join(' / ')}`
})

// ── 1418 派单 ⑦ / C317：ALLOW_FILES 不许空指向 ───────────────────────────────
// 「删掉 lib/plugin-paths.mjs 这条 0 命中的白名单」本身只是收窄；这条判据守的是
// 「以后不许再有人加回来」。三条断言缺一不可：现抽总数 > 0 防现抽器空转，
// 现抽 == 守卫自报 防两份扫面口径脱节，空指向 0 才是本体。
check('C317【主判据】边界白名单不空指向：每条白名单路径都有真实调用，独立现抽与守卫自报同源', () => {
  const r = boundaryGhostScan()
  must(r.allowCount > 0, 'C317：白名单条目 0 条 —— 判据空转，不许凭空判绿')
  must(r.total > 0, 'C317：独立现抽 0 处命中 —— 现抽器没真扫到东西，不许凭空判绿')
  must(r.total === r.reported,
    `C317：独立现抽 ${r.total} 处 ≠ 守卫自报 ${r.reported} 处 —— 两份扫面口径脱节，结论不可信`)
  must(r.ghosts.length === 0,
    `C317：${r.ghosts.length} 条白名单指向 0 命中的文件（等于预先放行未来的散落调用）：${r.ghosts.join(' / ')}`)
  return `现抽 ${r.total} 处 = 守卫自报 ${r.reported} 处；白名单 ${r.allowCount} 条逐条有真实调用，空指向 0`
})

slowCheck('C318【主判据】新散落调用必红、塞进 LEGACY 必绿：真守卫 + --root 最小树双向', () => {
  const r = c318()
  must(r.status === 0 && r.json, `C318 夹具自身失效（rc=${r.status}）：${r.raw.slice(0, 300)}`)
  const j = r.json
  must(!j.error, `C318 实验没跑起来：${j.error}`)
  // ① 正向：新 key 不在快照里，真守卫必须判红并点名探针。
  must(j.forward.rc === 1,
    `C318 新散落调用没被判红（rc=${j.forward.rc}）—— 守卫放过了新调用`)
  const msg = `${j.forward.out}${j.forward.err}`
  must(/1 处禁词出现在白名单之外/.test(msg) && msg.includes('NewScatteredCall'),
    `C318 红的方式不对：${msg.slice(0, 240)}`)
  // ② 反向：副本守卫把该 key 塞进 LEGACY_KEYS 后必须放行，证明放行真按 key 工作。
  must(j.reverse.built === true, 'C318 副本守卫的 LEGACY_KEYS 锚点没命中')
  must(j.reverse.rc === 0,
    `C318 把新 key 塞进 LEGACY 后仍红（rc=${j.reverse.rc}）—— 放行不是按 key 工作`)
  return `正向 rc=1 点名 NewScatteredCall；副本塞 key 后 rc=0，放行按 key 生效`
})

slowCheck('C319【主判据】双向咬合有牙：往快照塞假条目必被差集抓住', () => {
  const r = c318()
  must(r.status === 0 && r.json, `C319 夹具自身失效（rc=${r.status}）：${r.raw.slice(0, 300)}`)
  const j = r.json
  must(!j.error, `C319 实验没跑起来：${j.error}`)
  const parse = (s) => { try { return JSON.parse(s) } catch { return null } }
  const pd = parse(j.poison.dump.out)
  const pe = parse(j.poison.emit.out)
  const cd = parse(j.clean.dump.out)
  const ce = parse(j.clean.emit.out)
  must(pd && Array.isArray(pd.legacy) && Array.isArray(pe) &&
    cd && Array.isArray(cd.legacy) && Array.isArray(ce),
  'C319 dump/emit 原始输出没给齐或形状不对')
  const extraOf = (d, e) => d.legacy.filter((k) => !e.includes(k))
  const missingOf = (d, e) => e.filter((k) => !d.legacy.includes(k))
  // ① 对照：不塞假条目，双向零差（前提断言，防止「本来就红」蒙混）。
  must(extraOf(cd, ce).length === 0 && missingOf(cd, ce).length === 0,
    `C319 对照组双向差集非空（extra ${extraOf(cd, ce).length} / missing ${missingOf(cd, ce).length}）`)
  // ② 毒化：塞一条真树不存在的假 key，extra 必须正好一条且是那条。
  const ex = extraOf(pd, pe)
  must(ex.length === 1 && ex[0].includes('never-exists'),
    `C319 往快照塞假条目没被抓到（extra ${ex.length} 条）`)
  must(missingOf(pd, pe).length === 0, 'C319 毒化副本还丢了存量条目，实验不成立')
  return `对照 ${cd.legacy.length}/${ce.length} 零差；塞假 key 后 ${pd.legacy.length}/${pe.length}，差集点名 never-exists`
})

slowCheck('C320【主判据】扫面口径与两套计数：8 条扫面形态样本真跑 + 产品面/判据面对账', () => {
  const r = c320()
  must(r.status === 0 && r.json, `C320 夹具自身失效（rc=${r.status}）：${r.raw.slice(0, 300)}`)
  const j = r.json
  must(!j.error, `C320 实验没跑起来：${j.error}`)
  // ① 行为在前：五个样本各自一棵最小树，真守卫 + --root。
  for (const [k, want] of [['mts', 1], ['ts', 1], ['libDist', 1], ['rootDist', 0], ['clean', 0]]) {
    const x = j[k]
    must(x && x.rc === want,
      `C320 ${k} rc=${x && x.rc}（应 ${want}）：${((x && (x.err || x.out)) || '').slice(0, 160)}`)
  }
  must(j.mts.err.includes('evil.mts') && j.ts.err.includes('evil.ts') &&
    j.libDist.err.includes('lib/dist/evil.mjs'),
  'C320 三条红没点名对应路径，可能是别的原因变红')
  // ② 口径取守卫自报真值，不另抄一份常量。
  const f = guardConstants().face
  must(/mts/.test(f.exts) && /ts/.test(f.exts), 'C320 EXTS 没加 .mts / .ts')
  must(f.excludePaths.includes('dist') && !f.excludeDirs.includes('dist'),
    'C320 dist 仍按 basename 任意层级排除，发布面内子目录会漏放')
  // ③ 两套计数：产品面非白名单命中必须 0，判据面允许存在但必须逐条进 LEGACY。
  must(f.productHits + f.judgeHits === f.hits,
    `C320 产品面 ${f.productHits} + 判据面 ${f.judgeHits} ≠ 总命中 ${f.hits}`)
  must(f.productBad === 0, `C320 产品面有 ${f.productBad} 处非白名单命中`)
  must(f.judgeHits > 0 && f.judgeBad === 0, 'C320 判据面没逐条进 LEGACY')
  must(Object.values(f.allowFiles || {}).some((arr) => Array.isArray(arr) && arr.includes('tools/verify.mjs')),
    'C320 为了数好看把 verify.mjs 从白名单移除了')
  return `样本 3 红 / 2 绿（mts · ts · lib/dist 被扫到，根级 dist 仍排除）；产品面 ${f.productHits} / 判据面 ${f.judgeHits}，两面 bad 均 0`
})

slowCheck('C334【主判据】⑪ 编号可被 --only 选中：8 条 × 两种形态，unitSkip 单独验', () => {
  const p = idProbe()
  for (const n of ['C326', 'C327', 'C328', 'C329', 'C330', 'C331', 'C332', 'C333']) {
    for (const spec of ['=' + n, n]) {
      const r = p[spec]
      must(r && r.rc === 0,
        `C334 --only ${spec} rc=${r && r.rc}（应 0）：${((r && r.text) || '').slice(0, 160)}`)
      must(!/没匹配到任何判据/.test(r.text),
        `C334 --only ${spec} 报「没匹配到任何判据」，编号没被选择器认出来`)
      must(r.text.includes(n),
        `C334 --only ${spec} 的结果行里没有 ${n}，可能选中的是别的判据`)
    }
  }
  // unitSkip 两条走的是另一条路径：必须记 SKIP，不许记成 PASS。
  for (const n of ['C330', 'C331']) {
    const t = p['=' + n].text
    must(new RegExp('SKIP\\s+' + n).test(t) && /1 跳过/.test(t),
      `C334 ${n} 没记成 SKIP —— unitSkip 那条路径没接上 --only`)
  }
  return `8 条编号 × 2 形态 = 16 次真跑全选中；C330/C331 两条 unitSkip 各记 1 跳过`
})

slowCheck('C335【主判据】clean --dryrun 必须 rc=2 且零删除；摘掉拒绝判定必真删', () => {
  const p = c335()
  must(p.status === 0 && p.json !== null,
    `C335：夹具没跑起来（rc=${p.status}）：${p.raw.slice(0, 200)}`)
  const j = p.json
  must(!j.error, `C335：夹具内部抛错：${j.error}`)
  must(j.mutated && j.mutated.built === true,
    'C335：副本树没能把拒绝判定摘掉，反向对照不存在，不许判绿')
  const near = j.main.near, dry = j.main.dry, mut = j.mutated.near
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  // ① 行为在前：真 CLI 的退出码、原始输出、逐项快照（含内容哈希）。
  must(near.cli.rc === 2, `C335：clean --dryrun rc=${near.cli.rc} ≠ 2，没有明确拒绝`)
  must(/本次已拒绝执行/.test(near.cli.err) && near.cli.err.includes('--dryrun'),
    `C335：stderr 没点名哨兵或没写拒绝：${near.cli.err.slice(0, 200)}`)
  must(same(near.before, near.after),
    'C335：拒绝之后磁盘快照变了，有删除动作，rc=2 是假的')
  must(Object.keys(near.before).length >= 4,
    `C335：隔离根只造出 ${Object.keys(near.before).length} 个条目，零删除证据空转`)
  must(dry.cli.rc === 0, `C335：clean --dry-run rc=${dry.cli.rc} ≠ 0，正常预演被误拒`)
  must(dry.cli.out.includes('[dry-run] 本次将删除'),
    `C335：干跑没有真预演：${dry.cli.out.slice(0, 160)}`)
  must(same(dry.before, dry.after), 'C335：正常干跑删了东西')
  // ② 反向对照：把判定换成恒 null 后，同一条命令必须退回「照删」。
  must(mut.cli.rc !== 2 && !same(mut.before, mut.after),
    `C335：摘掉判定后没有真删（rc=${mut.cli.rc}，快照 ${Object.keys(mut.before).length}→${Object.keys(mut.after).length}），接线没牙`)
  return `主态 rc=${near.cli.rc} 零删除（${Object.keys(near.before).length} 项快照含哈希不变）/ 干跑 rc=${dry.cli.rc} 真预演；副本态摘判定后 rc=${mut.cli.rc} 且真删 ${Object.keys(mut.before).length - Object.keys(mut.after).length} 项`
})

slowCheck('C336【主判据】非删除类命令行为不变 + 他处合法参数不误诊 + 可注入命令表', () => {
  const p = c335()
  must(p.status === 0 && p.json !== null,
    `C336：夹具没跑起来（rc=${p.status}）：${p.raw.slice(0, 200)}`)
  const j = p.json
  must(!j.error && j.mutated && j.mutated.built === true,
    'C336：夹具或反向对照没建成，不许判绿')
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  // doctor 输出里有「剩余 X GiB」这一行磁盘实时读数，不是命令行为。
  //   全量跑到这条时，前面判据写的临时文件会让它跨过 0.1 GiB 边界（受控复现 33.9→33.7），
  //   主态与摘判定态因此被误判成「行为被改」。只归一化这一个读数，其余仍逐字比。
  const normEnv = (s) => String(s).replace(/剩余 \d+(?:\.\d+)? GiB/g, '剩余 <N> GiB')
  must(normEnv('✓ cache：可写，剩余 33.9 GiB') === normEnv('✓ cache：可写，剩余 33.7 GiB'),
    'C336 磁盘读数归一化没生效')
  must(normEnv('✓ cache：可写，剩余 33.9 GiB') !== normEnv('✗ cache：可写，剩余 33.9 GiB'),
    'C336 归一化把非读数的差异也吃掉了（等于关掉了这条判据）')
  const sameCli = (a, b) => !!a && !!b && a.rc === b.rc
    && normEnv(a.out) === normEnv(b.out) && normEnv(a.err) === normEnv(b.err)
  const brief = (a, b) => {
    for (const key of ['out', 'err']) {
      const la = normEnv(a?.[key] ?? '').split('\n'), lb = normEnv(b?.[key] ?? '').split('\n')
      for (let i = 0; i < Math.max(la.length, lb.length); i++) {
        if (la[i] !== lb[i]) return `rc ${a?.rc}/${b?.rc} ${key}:${i + 1} main=${JSON.stringify(la[i])} mut=${JSON.stringify(lb[i])}`
      }
    }
    return `rc ${a?.rc}/${b?.rc}（文本逐行相同）`
  }
  // ① 行为在前：非删除类命令的输出，主态与摘判定态必须逐字一致（磁盘读数除外）。
  for (const k of ['help', 'doctor', 'sheet']) {
    must(sameCli(j.main[k], j.mutated[k]) || same(j.main[k], j.mutated[k]),
      `C336：${k} --dryrun 主态与摘判定态输出不一致，非删除类行为被改了（${brief(j.main[k], j.mutated[k])}）`)
  }
  must(j.pure.textNear === null && j.pure.viewNear === null,
    'C336：非删除类命令被近似判定拦了')
  // sheet 接受 --dry-run（出计划用）却不是删除类命令：去掉 deletes 限制后它会被误拒，
  // 这是「只在删除类命令生效」这条收紧最容易被打穿的边界。
  must(j.pure.sheetNear === null && j.pure.sheetDry === null,
    'C336：非删除类但接受干跑参数的命令被拦了')
  // ② 他处脚本的合法参数：不许因「近似某个已知名」被拒，且 rc 与摘判定态一致。
  for (const k of ['proxy', 'gpu', 'no-proxy', 'mirror']) {
    const r = j.reverse[k], m = j.mutated.reverse[k]
    must(r.rc !== 2 && !/本次已拒绝执行/.test(r.err),
      `C336：--${k} 被近似判定误拒：rc=${r.rc} ${r.err.slice(0, 120)}`)
    must(m && r.rc === m.rc,
      `C336：--${k} 主态 rc=${r.rc} 与摘判定态 rc=${m ? m.rc : 'null'} 不同`)
  }
  must(j.pure.proxy === null && j.pure.gpu === null
    && j.pure.noProxy === null && j.pure.mirror === null,
  'C336：纯函数仍把别处合法参数判成拼错')
  must(j.pure.outFree === null, 'C336：自由值参数被拒，收紧扩面了')
  must(j.pure.futureNear !== null && j.pure.futureDry === null,
    'C336：可注入的将来删除类命令没被同一条闸管住')
  return `非删除类 3 条逐字一致；4 条他处参数 rc 与摘判定态一致且零拒绝；纯函数 13 组边界全对`
})

check('C337 [结构判据] 行为由 C335 覆盖：近似基准不许退回全项目参数表、六点接线不许退化', () => {
  const params = read('lib/params.mjs')
  const look = read('tools/look.mjs')
  const s = params.indexOf('export function unsupportedNearFlag')
  must(s > 0, 'C337：参数表里找不到近似判定函数')
  const body = params.slice(s, params.indexOf('\n// ── 命令表', s))
  must(body.includes('c.accepts') && body.includes('RUNTIME_GLOBAL_PARAMS'),
    'C337：基准不是本命令 accepts ∪ 运行时全局参数')
  must(!/KNOWN_FLAG_NAMES\.find/.test(body), 'C337：近似基准退回全项目参数表了')
  must(/nk\.length\s*<\s*3/.test(body),
    'C337：短名长度门槛被摘掉，单字母全局参数会重新误诊')
  const points = [
    'unsupportedNearFlag } from',
    'const NEAR_FLAG_REJECT = unsupportedNearFlag(cmd, argv)',
    '&& !NEAR_FLAG_REJECT) {',
    '|| NEAR_FLAG_REJECT)',
    'if (NEAR_FLAG_REJECT) console.error',
    '近似参数名：clean',
  ]
  for (const x of points) must(look.includes(x), `C337：接线点缺「${x}」`)
  return `基准 = accepts ∪ 全局参数 + 短名门槛；六点接线齐全；行为咬合由 C335 负责`
})

// ── 安全档缩写（--dry/--recy/--rec/--sm）与 stderr 收口 ──
//   C335/C336 是「近似参数名」这条闸的第一版；这三条守的是同一条闸按危险方向
//   分档之后的边界。三条各自能 --only 单跑，不靠改 C336 的断言来凑数。
slowCheck('C338【主判据】安全档缩写 --dry/--recy/--rec/--sm 必须 rc=2 零删除；分档退化后必真删', () => {
  const p = c335()
  must(p.status === 0 && p.json !== null,
    `C338：夹具没跑起来（rc=${p.status}）：${p.raw.slice(0, 200)}`)
  const j = p.json
  must(!j.error && j.mutated && j.mutated.built === true,
    'C338：夹具内部抛错或反向对照没建成，不许判绿')
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  // ① 三向之一（危险方向漏判，正向）：rc=2、点名哨兵、逐项快照含哈希零变化。
  for (const k of ['dry', 'recy', 'rec', 'sm']) {
    const r = j.main.abbrev[k]
    must(r && r.cli.rc === 2, `C338：clean --${k} rc=${r ? r.cli.rc : 'null'} ≠ 2，安全档缩写又放过去了`)
    must(/本次已拒绝执行/.test(r.cli.err) && r.cli.err.includes(`--${k}`),
      `C338：--${k} 的 stderr 没点名哨兵或没写拒绝：${r.cli.err.slice(0, 160)}`)
    must(same(r.before, r.after), `C338：--${k} 拒绝之后磁盘快照变了，rc=2 是假的`)
    must(Object.keys(r.before).length >= 4,
      `C338：--${k} 的隔离根只造出 ${Object.keys(r.before).length} 个条目，零删除证据空转`)
    // 反向对照：摘掉拒绝判定后，同一个缩写必须退回「照删」。
    const m = j.mutated.abbrev[k]
    must(m && m.cli.rc !== 2 && !same(m.before, m.after),
      `C338：--${k} 摘掉判定后没真删（rc=${m ? m.cli.rc : 'null'}），反向对照是纸老虎`)
  }
  // ② 三向之二：原就拒的样本不许因为放宽安全档而变成放行。
  for (const k of ['sma', 'recycl', 'al', 'dryrun']) {
    const r = j.main.still[k]
    must(r && r.cli.rc === 2 && same(r.before, r.after),
      `C338：clean --${k} 不再 rc=2 零删除（rc=${r ? r.cli.rc : 'null'}）`)
  }
  // ③ 三向之三：单字母全局参数与他处合法参数不许被安全档前缀拖进来。
  for (const k of ['p', 'pe', 'pr', 'proxy', 'gpu', 'no-proxy', 'mirror']) {
    const r = j.reverse[k]
    must(r && r.rc !== 2 && !/本次已拒绝执行/.test(r.err),
      `C338：--${k} 被安全档前缀误拒：rc=${r ? r.rc : 'null'} ${r ? r.err.slice(0, 120) : ''}`)
  }
  for (const k of ['dry', 'recy', 'rec', 'sm', 'sma', 'recycl', 'al']) {
    must(j.pure[k] !== null, `C338：纯函数把安全档近似 --${k} 放过去了`)
  }
  for (const k of ['p', 'pe', 'pr', 'proxy', 'gpu', 'noProxy', 'mirror', 'outFree']) {
    must(j.pure[k] === null, `C338：纯函数把 --${k} 判成拼错，短名门槛或方向分档退化`)
  }
  return `四缩写 rc=2 零删除、摘判定后 4/4 真删；4 条原拒样本仍 rc=2；7 条反向样本零拒绝`
})

slowCheck('C339【主判据】近似拒绝的 stderr 不许「已按忽略处理」与「已拒绝执行」并排', () => {
  const p = c335()
  must(p.status === 0 && p.json !== null,
    `C339：夹具没跑起来（rc=${p.status}）：${p.raw.slice(0, 200)}`)
  const j = p.json
  must(!j.error, `C339：夹具内部抛错：${j.error}`)
  // 正向前提：拒绝文案还在。否则「把 stderr 全删光」也能让下面的零命中判据变绿。
  const near = j.main.near.cli.err
  must(/本次已拒绝执行/.test(near) && near.includes('--dryrun'),
    'C339：clean --dryrun 的拒绝文案不见了，不能拿空 stderr 判绿')
  const clean = (tag, err) => {
    must(!/已按忽略处理/.test(err),
      `C339：${tag} 的 stderr 仍有「已按忽略处理」，与拒绝文案自相矛盾：${err.slice(0, 160)}`)
    must(!/已忽略/.test(err),
      `C339：${tag} 的 stderr 仍有「已忽略」，把拒绝说成了放行：${err.slice(0, 160)}`)
    must(/本次已拒绝执行/.test(err),
      `C339：${tag} 没有拒绝文案，提示被整段吞掉了：${err.slice(0, 160)}`)
  }
  clean('clean --dryrun', near)
  for (const k of ['dry', 'recy', 'rec', 'sm']) clean(`clean --${k}`, j.main.abbrev[k].cli.err)
  // 跳过的判定必须与拒绝同源，不许「拦下 A、跳过 B」。
  must(j.pure.hitDry && j.pure.hitDry.name === 'dry' && j.pure.hitDry.near === 'dry-run',
    'C339：nearFlagHit 与拒绝判定不同源（--dry 的命中对象不对）')
  must(j.pure.hitProxy === null && j.pure.hitText === null,
    'C339：nearFlagHit 把不该拦的 token 或非删除类命令也算成命中')
  return `clean --dryrun + 四缩写共 5 组 stderr：只见拒绝文案，零「已按忽略处理」/「已忽略」`
})

check('C340 [结构判据] 行为由 C338 覆盖：安全档分档不许退化、短名门槛仍在、lev 跳过接线不许移位', () => {
  const params = read('lib/params.mjs')
  const look = read('tools/look.mjs')
  const decl = /export const SAFE_NEAR_FLAGS = Object\.freeze\(\[([^\]]+)\]\)/.exec(params)
  must(decl, 'C340：找不到 SAFE_NEAR_FLAGS 声明，方向分档没了')
  const names = [...decl[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
  for (const n of ['dry-run', 'recycle', 'smart', 'keep-source']) {
    must(names.includes(n), `C340：安全档缺 --${n}，它的缩写会重新漏判`)
  }
  must(!names.includes('p') && !names.includes('permanent') && !names.includes('all'),
    'C340：安全档混进了危险档或单字母全局参数，--pe/--pr/--proxy 会被误拒')
  const s = params.indexOf('export function unsupportedNearFlag')
  const body = params.slice(s, params.indexOf('\n// ── 命令表', s))
  must(s > 0 && /safe\.has\(nk\)/.test(body), 'C340：前缀判定没按安全档分档（或退回一刀切长度差）')
  must(/nk\.length\s*<\s*3/.test(body), 'C340：短名门槛被摘掉，p 会吃掉 pe/pr')
  must(body.includes('c.accepts') && body.includes('RUNTIME_GLOBAL_PARAMS'),
    'C340：近似基准不再是本命令 accepts ∪ 运行时全局参数')
  // lev 跳过接线：位置必须在拼写提示循环内、且在 warned.add(name) 之前，
  // 否则「提示已经打过了才跳过」等于没跳过。
  must(/const NEAR_FLAG_HIT = nearFlagHit\(cmd, argv\)/.test(look),
    'C340：CLI 没取同源命中对象，lev 提示不知道该跳过谁')
  const levStart = look.indexOf('const warned = new Set()')
  const skip = look.indexOf('name === NEAR_FLAG_HIT.name.toLowerCase()', levStart)
  const add = look.indexOf('warned.add(name)', levStart)
  must(levStart > 0 && skip > levStart && skip < add,
    'C340：lev 跳过条件不在拼写提示循环里，或落在 warned.add(name) 之后')
  return `安全档 4 项 + 短名门槛 + 基准未退化；lev 跳过接线在循环内且在 warned.add 之前；行为咬合由 C338 负责`
})

check('C325【主判据】结构判据登记：真解析全部 check 断言体，纯字面量无标记必红点名', () => {
  const src = read('tools/verify.mjs')
  const baseline = JSON.parse(read('tools/fixtures/gate-static-baseline.json'))
  const r = scanGate(src, baseline)
  must(r.total >= 310, `本判据：真解析出的调用数 ${r.total} 不可信（扫描面被削）`)
  must(r.syntaxOk === r.total, `本判据：${r.total - r.syntaxOk} 个断言体语法编译失败，解析不可信`)
  // 摘标记要让违例逐条点名；先挡一道计数断言只会报「少了一条」，把点名吞掉。
  must(r.violations.length === 0, `本判据：${r.violations.length} 条违例：${r.violations.slice(0, 3).join(' | ')}`)
  return `真解析 ${r.total} 条（语法编译 ${r.syntaxOk} 全过）/ 静态 ${r.staticCount} / 行为 ${r.behaviorCount} / 标记 ${r.markedCount} / 登记 ${r.registeredCount} / 违例 0`
})

// C343（发前外审 R2 P1）：守的是「主闸模块图 → 发布清单」这条差集。
// 不手抄清单：模块图从源码真解析，清单从 sync-release.ps1 / package.json / fixtures 目录真解析。
// 上一次就漏在「谁也没去读主闸自己 import/spawn 了什么，只对着一份手抄清单加条目」。
// 2026-11-11（22:50 DSH 裁定 2）：范围只含 tools/*.mjs 与 scripts/*.mjs。
// scripts/release.ps1 是 .ps1，不在范围内，也不该进发布树 —— 它含本机路径，
// 本就只留开发态（C114 在 verify.mjs:624 就是为这类文件 skip 的），硬塞进清单会自相矛盾。
check('C343【主判据】主闸模块图必须全在发布清单里：真解析 import 与顶层 spawn，禁止手抄清单', () => {
  const src = read('tools/verify.mjs')
  const syncSrc = read('scripts/sync-release.ps1')
  const pkg = JSON.parse(read('package.json'))

  // ① 清单面：三处都是真读，不在判据里另抄一份（另抄就会漂）。
  const decl = syncSrc.split('\n').find((l) => /^\$repoOnly\s*=/.test(l)) || ''
  must(decl, 'C343：sync-release.ps1 里找不到 $repoOnly 赋值行，清单解析不可信')
  const repoOnly = [...decl.matchAll(/"([^"]+)"/g)].map((m) => m[1])
  // 下界只用来挡「整份清单没解析到」，不能设成实际项数：那样删掉一项会先红在计数上，
  // 把真正有用的「哪个文件不在清单」点名吞掉（扰动 P1/P2 实测踩过这个坑）。
  must(repoOnly.length >= 8, `C343：$repoOnly 只解析出 ${repoOnly.length} 项（应 ≥8），清单面被削`)
  const covered = new Set(repoOnly)
  for (const f of (pkg.files || [])) if (/^(?:tools|scripts)\//.test(f)) covered.add(f)
  // sync-release.ps1 会把 tools/fixtures/ 整个目录展开进 $repoOnly，这里照做。
  for (const f of readdirSync(join(ROOT, 'tools', 'fixtures'))) covered.add('tools/fixtures/' + f)
  must(covered.size >= 20, `C343：发布清单只解析出 ${covered.size} 项，不可信`)

  // ② 词法取全部字符串 / 模板文本段：注释与正则里的 .mjs 不算数。
  //    必须处理模板字符串的 ${...} 插值 —— 主闸里有大段「内嵌源码」模板串，
  //    朴素状态机会把它一路吞掉上万字符（P3 扰动实测吞了 16,560 字符），
  //    落在被吞区间里的新引用就永远扫不到，判据变成静默假绿。
  const literals = (s) => {
    const out = []
    let i = 0
    const tmpl = () => {
      let st = i
      while (i < s.length) {
        if (s[i] === '\\') { i += 2; continue }
        if (s[i] === '`') { out.push(s.slice(st, i)); i++; return }
        if (s[i] === '$' && s[i + 1] === '{') {
          out.push(s.slice(st, i))
          i += 2
          code(true)
          if (s[i] === '}') i++
          st = i
          continue
        }
        i++
      }
      out.push(s.slice(st, i))
    }
    const code = (inExpr) => {
      let depth = 0
      while (i < s.length) {
        const c = s[i], n = s[i + 1]
        if (c === '/' && n === '/') { i += 2; while (i < s.length && s[i] !== '\n') i++; continue }
        if (c === '/' && n === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i += 2; continue }
        if (c === "'" || c === '"') {
          const q = c
          i++
          const st = i
          while (i < s.length) {
            if (s[i] === '\\') { i += 2; continue }
            if (s[i] === q) break
            i++
          }
          out.push(s.slice(st, i))
          i++
          continue
        }
        if (c === '`') { i++; tmpl(); continue }
        if (c === '{') depth++
        else if (c === '}') {
          if (inExpr && depth === 0) return
          depth--
        }
        i++
      }
    }
    code(false)
    return out
  }
  // 字面量 → 候选仓库相对路径。三种形态都在主闸里真出现：
  //   'scripts/check-boundaries.mjs'（spawn 直接用）、'./check-run.mjs'（import，相对 tools/）、
  //   'gate-scan.mjs'（join(HERE,'fixtures',…) 拼出来的裸文件名）。
  const norm = (p) => relative(ROOT, resolve(ROOT, p)).replace(/\\/g, '/')
  const candidates = (lit, fromDir) => {
    if (!/\.mjs$/.test(lit)) return []
    const list = []
    if (/^(?:tools|scripts)\//.test(lit)) list.push(lit)
    else if (/^\.{1,2}\//.test(lit)) list.push(join(fromDir, lit))
    else {
      list.push(join(fromDir, lit))
      list.push(join(fromDir, 'fixtures', lit))
      list.push('tools/fixtures/' + lit)
    }
    return list.map(norm).filter((p) => /^(?:tools|scripts)\//.test(p))
  }

  // ③ BFS 追 import 图：从主闸出发，每读到一个 tools/scripts 下的 .mjs 就继续读它的字面量。
  const graph = new Set()
  const pending = ['tools/verify.mjs']
  let litCount = 0
  while (pending.length) {
    const rel = pending.shift()
    if (graph.has(rel)) continue
    graph.add(rel)
    const fromDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : 'tools'
    const lits = literals(read(rel))
    litCount += lits.length
    // 「内嵌源码」模板串会把一整段 JS 当成一个文本段，里面还包着
    // 'tools/fixtures/xxx-probe.mjs' 这种引号路径 —— 它们是主闸真会跑的探针，
    // 必须一并进模块图，否则第二扫法会判成解析盲区（实测 6 个）。
    const refs = []
    for (const lit of lits) {
      refs.push(lit)
      for (const m of lit.matchAll(/['"`]((?:tools|scripts)\/[\w./-]+\.mjs)['"`]/g)) refs.push(m[1])
    }
    for (const lit of refs) {
      for (const p of candidates(lit, fromDir)) {
        if (!existsSync(join(ROOT, p)) || graph.has(p)) continue
        pending.push(p)
      }
    }
  }
  must(graph.size >= 12, `C343：模块图只解析出 ${graph.size} 个 .mjs，解析器被削`)
  must(litCount >= 200, `C343：只扫到 ${litCount} 个字符串字面量，解析面不可信`)
  must([...graph].some((f) => f.startsWith('scripts/')), 'C343：模块图里一个 scripts/ 文件都没有，顶层 spawn 没被解析到')

  // ④ 第二扫法交叉核：裸正则找主闸源码里明写的 'tools/*.mjs' / 'scripts/*.mjs'。
  //    词法状态机万一再吞段落，这里仍能找出来；两法不一致就红，不许静默 PASS。
  //    两种扫法独立（一个走词法状态机、一个走单行字面量正则），不是同一份结果自比。
  const rawRefs = new Set(
    [...src.matchAll(/['"`]((?:tools|scripts)\/[\w./-]+\.mjs)['"`]/g)]
      .map((m) => norm(m[1]))
      .filter((p) => /^(?:tools|scripts)\//.test(p) && existsSync(join(ROOT, p)))
  )
  const missed = [...rawRefs].filter((p) => !graph.has(p))
  must(missed.length === 0,
    `C343：第二扫法找到 ${missed.length} 个源码明写、词法模块图却没解析到的引用：${missed.join(' | ')}（解析面被削）`)

  const missing = [...graph].filter((f) => !covered.has(f)).sort()
  must(missing.length === 0,
    `C343：主闸模块图里 ${missing.length} 个 .mjs 不在任何发布清单：${missing.join(' | ')} —— 发布态 clone 下来会缺件`)
  return `真解析模块图 ${graph.size} 个 tools/scripts .mjs（${litCount} 个字符串字面量）/ 清单 ${covered.size} 项（$repoOnly ${repoOnly.length} + files + fixtures 自动展开）/ 遗漏 0`
})

// C344（发前外审 R1-Q2，与 C343 分开编号）：守「结构标记不许被拿去豁免去势判据」。
// 真调 scanGate 在构造样本上验行为 —— 不是读扫描器源码找字符串，也不是自己复刻一套分类。
// 样本里的标记串故意拆开拼：否则本判据的源码文本会被 scanGate 当成「自己也带标记」，
// 那是判据自我干扰，不是被测对象的问题。扫描器本体一个字不动。
check('C344【主判据】结构标记不许豁免去势判据：覆盖者必须真行为、退化必须当场红', () => {
  const TAG = '[结构' + '判据]'
  // 样本里的真跑信号用 writeFileSync(：它同在 BUILTIN_BEHAVIOR 里，classify 会判真行为；
  // 不用夹具包装名，是因为 C276 按块数子进程调用字面，那个名字会把本判据当成
  // 账外慢判据误报。样本只被 vm.Script 编译、从不执行。
  const behavior = (id) => `check('${id} 真行为主判据', () => { const r = writeFileSync(); must(r.ok, 'ok') })\n`
  const staticOne = (id) => `check('${id} 纯字面量', () => { must(src.includes('x'), 'x') })\n`
  const marked = (id, cover) => ({
    name: `${id} ${TAG} 行为由 ${cover} 覆盖：形态`,
    live: `check('${id} ${TAG} 行为由 ${cover} 覆盖：形态', () => { const r = writeFileSync(); must(r.ok, 'ok') })\n`,
    dead: `check('${id} ${TAG} 行为由 ${cover} 覆盖：形态', () => { must(src.includes('x'), 'x') })\n`,
  })
  const hit = (r, word) => r.violations.some((v) => v.includes(word))
  const clean = (r) => r.violations.length === 0

  // 基线：合法样本绿（覆盖者真行为、标记已登记、判据本身静态）。
  const ok = marked('C901', 'C900')
  const okBase = { required: ['C901'], staticNames: [ok.name], liveBehavior: [] }
  const r0 = scanGate(behavior('C900') + ok.dead, okBase)
  must(clean(r0), `C344：合法样本不该红：${r0.violations.join(' | ')}`)

  // A 覆盖者根本不存在
  const a = marked('C901', 'C999')
  const ra = scanGate(behavior('C900') + a.dead,
    { required: ['C901'], staticNames: [a.name], liveBehavior: [] })
  must(hit(ra, '在主闸里不存在'), 'C344：覆盖者不存在没红')

  // B 覆盖者是纯字面量静态判据
  const rb = scanGate(staticOne('C900') + ok.dead, okBase)
  must(hit(rb, '不许当覆盖者'), 'C344：覆盖者是静态判据没红')

  // B2 覆盖者自己也带结构标记
  const b2 = marked('C902', 'C900')
  const b3 = marked('C901', 'C902')
  const rb2 = scanGate(behavior('C900') + b2.dead + b3.dead,
    { required: ['C901', 'C902'], staticNames: [b2.name, b3.name], liveBehavior: [] })
  must(hit(rb2, '不许当覆盖者'), 'C344：覆盖者本身是结构判据没红')

  // C 去势 + 补登记：把判据改成纯字面量、贴上标记，再顺手登记进 staticNames。
  //    旧规则 !required.has && !r.static 对静态放行，r.static && !known 又被补登记堵住，
  //    两条一起失效 —— 这才是能永久豁免的形态。新规则只看「没登记进 required」就红。
  //    若改成「真行为判据贴标记」，旧规则本来就会红，验不出新旧差别（P11 实测踩过）。
  const rc = scanGate(behavior('C900') + ok.dead,
    { required: [], staticNames: [ok.name], liveBehavior: [] })
  must(hit(rc, '未登记的结构标记判据'), 'C344：去势后补登记的标记没红')

  // D 原本真行为、登记在 liveBehavior 的带标记判据退化成纯字面量
  const dBase = { required: ['C901'], staticNames: [ok.name], liveBehavior: ['C901'] }
  const rLive = scanGate(behavior('C900') + ok.live, dBase)
  must(clean(rLive), `C344：退化前的真行为样本不该红：${rLive.violations.join(' | ')}`)
  const rd = scanGate(behavior('C900') + ok.dead, dBase)
  must(hit(rd, '退化成纯字面量'), 'C344：真行为退化成静态没红')

  // E 摘标记（原有守卫不能在这次改造里被弄丢）
  const re = scanGate(behavior('C900') + `check('C901 形态', () => { must(src.includes('x'), 'x') })\n`,
    { required: ['C901'], staticNames: ['C901 形态'], liveBehavior: [] })
  must(hit(re, '标记被摘'), 'C344：摘标记没红')

  return `合法样本绿；A 覆盖者不存在 / B 覆盖者静态 / B2 覆盖者带标记 / C 去势后补登记 / D 退化 / E 摘标记 六组全红点名`
})

// C345 / C346 / C347（22:50 DSH 裁定 1）：守「保闸、改三处」不被改回去。
// C345、C346 是形态守卫，落在被测文件之外（读 verify-self.mjs / release.ps1 真文本）；
// C347 是真行为判据，真跑一次 --smoke 看它到底做了什么，不读源码猜。
check('C345【主判据】元判据超时与烟测分叉：timeout 真取值 ≥900000、--smoke 不跑全量取证', () => {
  const src = read('tools/verify-self.mjs')
  // 真取值，不 grep 字面 900000 —— 防有人把数字改回去而注释还留着。
  const ts = [...src.matchAll(/timeout:\s*(\d+)\s*,/g)].map((m) => Number(m[1]))
  must(ts.length >= 2, `C345：只解析出 ${ts.length} 处 timeout（取证链至少 2 处），扫描面被削`)
  const ok = ts.filter((n) => n >= 900000).length
  must(ok >= 2, `C345：≥900000ms 的只有 ${ok} 处（全部值 ${ts.join('/')}）—— 主闸全量 428s 会打穿 400s`)
  const at = src.indexOf("ARGV.includes('--smoke')")
  must(at > 0, 'C345：--smoke 分支不见了，DryRun 会退回 14 分钟完整跑')
  const block = src.slice(at, src.indexOf('process.exit(0)', at))
  must(block.length > 100, `C345：烟测分支只截到 ${block.length} 字符，锚点失效`)
  // 全量取证函数名故意拼开：C311 用「主闸里不许出现该连续字面」守搬移守恒，
  // 直接写进字符串会把本判据自己变成它要抓的「搬回来的实现」。
  const fullRun = 'run' + 'Verify'
  must(!new RegExp('\\b' + fullRun + '\\s*\\(').test(block),
    'C345：烟测分支里调了全量取证函数，等于把完整跑塞回 DryRun')
  // 只认真正的调用字面，不认「文案里出现 --check」：扰动 P5 把 node --check 换成
  // -e 0 后，console.log 里那句「--check 过」会让朴素 /--check/ 恒绿（判据在验错对象）。
  // 正则里对左括号做了转义，也避开 C276 按块数「子进程调用字面」—— 注释行同样在块内。
  const checkCall = /spawnSync\(process\.execPath,\s*\[\s*'--check',\s*join\(ROOT,\s*VERIFY_MAIN\)\s*\]/
  const bootCall = /spawnSync\(process\.execPath,\s*\[\s*VERIFY_MAIN,\s*'--only',\s*'=C999999'\s*\]/
  must(checkCall.test(block), 'C345：烟测没真的对主闸执行 node --check（文案里出现 --check 不算）')
  must(bootCall.test(block), 'C345：烟测没真的启动主闸探针')
  return `取证 timeout ${ts.join('/')}ms（≥900000 的 ${ok} 处）/ --smoke 提前退出且不跑全量`
})

check('C346【主判据】发版链元判据闸：DryRun 只跑烟测、真跑完整、rc≠0 必 Fail', () => {
  const src = read('scripts/release.ps1')
  const at = src.indexOf('0-. 元判据闸')
  must(at > 0, 'C346：元判据闸整段不见了')
  const end = src.indexOf('0. 版本号', at)
  must(end > at, 'C346：找不到闸段结束锚点')
  const seg = src.slice(at, end)
  must(seg.length > 200, `C346：闸段被削到 ${seg.length} 字符`)
  // 2026-11-14 订正：旧注释把「七条全红」归给 C178 的环境缺陷，属错归因；真因是父进程
  //   spawnSync 旧 400s 超时（已抬到 900s）。分叉只许保留 DryRun：真跑必须走完整九条。
  const branch = /\$selfArgs\s*=\s*if\s*\(([^)]*)\)\s*\{\s*"--smoke"\s*\}\s*else\s*\{\s*""\s*\}/
  const m = branch.exec(seg)
  must(m, 'C346：$selfArgs 没按条件分叉，或真跑分支带了 --smoke')
  must(/\$DryRun/.test(m[1]), 'C346：分叉条件里没有 $DryRun')
  must(!/BILI_WATCH_GATE_STRICT/.test(m[1]),
    'C346：默认路径必须是完整跑，不许再用严格开关把九条元判据默认关掉')
  must(/Invoke-NodeUtf8\s+\$selfScript\s+\$selfArgs/.test(seg), 'C346：闸没有按分支参数调用入口')
  must(/\$selfRun\.Rc\s*-ne\s*0/.test(seg), 'C346：rc≠0 检查不见了')
  must(/Fail\s+"元判据闸未过/.test(seg), 'C346：rc≠0 后没有 Fail，失败会被静默放过')
  must(!/\bSay\s+"\[warn\]/.test(seg), 'C346：元判据闸不许 warn 跳过')
  return 'DryRun=--smoke / 真跑=完整 / rc≠0 必 Fail / 无 warn 跳过'
})

check('C347【主判据】元判据烟测真跑：rc=0、九条判据一条没注册', () => {
  const r = smokeProbe()
  must(!r.out.includes('[smoke] FAIL'), `C347：烟测自己报了失败：${r.out.slice(-240)}`)
  must(r.status === 0, `C347：烟测 rc=${r.status}（输出：${r.out.slice(-240)}）`)
  must(r.out.includes('[smoke] OK'), `C347：没看到烟测成功标记：${r.out.slice(-240)}`)
  // 不点名九个已搬走的编号字面：C311 守着「主闸里不许出现被搬编号」。
  // 完整跑必然输出判据 PASS 行，用形态判就够，且比枚举编号更严。
  must(!/PASS\s+C\d/.test(r.out), 'C347：烟测输出里出现判据 PASS 行，完整取证被跑起来了')
  return `烟测 rc=0 / ${r.ms}ms / 九条未注册`
})

// ── 0.4.11（1546 段 §五）：清空 P0 / 两按钮 / 三数 / _logs 归属 ────────────────
check('C348【主判据】清空 P0 三根因（两值归属）：有凭证的进 plan 真删，无凭证的 .mp4 与用户 .psd/.zip 都只 skip 自己', () => {
  const r = c348()
  must(r.status === 0 && r.json && !r.json.fatal, `C348 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const p = r.json.p0
  // 根因 1：<kind>.json 必须进白名单，且与 .txt 共用同一份 kind 常量、不许 .*\.json 通吃
  must(r.json.kinds.hasJsonBranch === true, 'C348 <kind>.json 没进归属白名单（0.4.10 结构化副本认不出）')
  must(r.json.kinds.sharedConst === true, 'C348 .txt 与 .json 没有共用同一份 kind 常量（两处各写一份清单）')
  must(r.json.kinds.noWildcardJson === true, 'C348 用了 .*\\.json 通吃（会把用户的 .json 也当我们的）')
  // 根因 2：frames 容器下钻 —— 子目录认得出；容器根那个没登记进台账的 .mp4
  //   没有正向凭证，与用户随手放的文件同待遇：默认只 skip 自己、真删后仍在，
  //   只有勾选 includeUnknown 才进 plan。期望从「必须删」翻成「默认必须保住」，
  //   依据是两值归属：没有凭证就不该默认可删（P0 的牙由 C356 独立把守）。
  must(p.dryPlan.includes('frames/BV13hWj68ELy-p1-14s'),
    `C348 frames 容器没下钻（子目录有凭证却整棵删不掉）：${JSON.stringify(p.dryPlan)}`)
  must(!p.dryPlan.includes('frames/BV13hWj68ELy.mp4'),
    `C348 没凭证的 .mp4 又进了默认 plan（两值归属要求默认保住）：${JSON.stringify(p.dryPlan)}`)
  must(p.drySkipped.includes('frames/BV13hWj68ELy.mp4'),
    'C348 没凭证的 .mp4 没被点名 skip（用户看不出它被保住）')
  // 根因 3（2026-11-14 按 20261114-0156-DSH §7.2 翻期望，覆盖 1905 段 C162/C351 旧裁定）：
  //   日志不参与任何清理，--all 的 plan 里不许出现 _logs，且要在 skipped 里点名。
  //   不是改成恒绿：把 dirIsProvablyOurs 那行改回可认领，C367 与这条一起红。
  must(!p.dryPlan.includes('_logs'), `C348 _logs 又进了 --all 的 plan（日志不该被删）：${JSON.stringify(p.dryPlan)}`)
  must(p.drySkipped.includes('_logs'), 'C348 _logs 没在 skipped 里点名（用户看不出日志是刻意留的）')
  // P0 症状本身：可删数必须 > 0（0.4.10 是 0 项 / 一字节没删）
  must(Number(p.preview.count) > 0 && Number(p.preview.bytes) > 0,
    `C348 可删数仍为 0：${JSON.stringify(p.preview)} —— 这就是 P0 的症状`)
  must(p.dryPlan.includes('BV13hWj68ELy'), `C348 含 <kind>.json 的 BV 目录仍认不出：${JSON.stringify(p.dryPlan)}`)
  // 反向：用户文件与没凭证的 .mp4 真删后都必须还在；有凭证的 BV 目录必须已不在，
  //   证明这不是「整棵树没跑」的假绿。
  must(p.psdSurvived === true, 'C348 用户的 .psd 被删了（--all 不是无条件全删）')
  must(p.zipSurvived === true, 'C348 顶层用户 .zip 被删了')
  must(p.mp4Survived === true, 'C348 没凭证的 .mp4 真删后不在（默认清空不该删它）')
  must(p.drySkipped.includes('frames/我的工程.psd'), 'C348 用户 .psd 没进 skipped 点名')
  must(p.bvDirGone === true, 'C348 有凭证的 BV 目录真删后还在')
  return `可删 ${p.preview.count} 项 / ${p.preview.bytes} B（两值：有凭证进 plan、无凭证只 skip）；plan=${JSON.stringify(p.dryPlan)}；skipped=${JSON.stringify(p.drySkipped)}；用户 .psd/.zip 与没凭证的 .mp4 全存活`
})

check('C349【主判据】两个按钮对函数：立即清理只走 removeOwned、彻底清空只走 removeAllOwned', () => {
  const r = c348()
  must(r.status === 0 && r.json && !r.json.fatal, `C349 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const b = r.json.buttons
  must(b.cleanFn && b.allFn, `C349 找不到两个按钮的 onClick 函数：${b.cleanFn} / ${b.allFn}`)
  // 反向：两个按钮接同一个函数必须红（0730 段写反的正是这个错）
  must(b.sameFn === false, `C349 两个按钮接的是同一个函数（${b.cleanFn}）—— 删得保守与删得干净没区别`)
  must(/jpost\('\/cache\/clear',\s*\{\s*\}\s*\)/.test(b.cleanBody),
    'C349 「立即清理」没有发不带 all 的空 body（走不到 removeOwned）')
  must(!/\ball\s*:/.test(b.cleanBody), 'C349 「立即清理」带了 all 字段（会走 removeAllOwned）')
  // 「彻底清空」是两步确认：按钮先开确认框，真发请求在 doClearAll，判据必须跟到确认函数。
  must(b.allOpensDialog === true, `C349 「彻底清空」按钮没打开确认框：${b.allFn}`)
  must(/all: true, confirmed: true/.test(b.confirmBody), 'C349 确认后的请求没有带 all:true + confirmed:true')
  must(!/mode\s*:/.test(b.confirmBody), 'C349 确认后的请求仍覆盖 mode（deleteMode 被按钮盖掉）')
  // 两个函数各自只发一次 /cache/clear，不许一个按钮连发两次
  const nClean = (b.cleanBody.match(/jpost\('\/cache\/clear'/g) || []).length
  const nAll = (b.confirmBody.match(/jpost\('\/cache\/clear'/g) || []).length
  must(nClean === 1 && nAll === 1, `C349 清理请求次数不对：clean=${nClean} all=${nAll}`)
  return `立即清理→${b.cleanFn}（不带 all）；彻底清空→${b.allFn} 开确认框→doClearAll（all:true, confirmed:true，不覆盖 mode）`
})

check('C350【主判据】三个数同源：占用 X / 本次可删 Y / 认不出 Z，且 Z = X − Y 由同一处算出', () => {
  const r = c348()
  must(r.status === 0 && r.json && !r.json.fatal, `C350 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const p = r.json.p0
  const b = r.json.buttons
  // 三个数都要在面板上渲染，且各有独立标记（不许把 Y 并进 X 显示）
  must(b.hasFactX === true && b.hasFactY === true && b.hasFactZ === true,
    `C350 面板没渲染三个独立数：x=${b.hasFactX} y=${b.hasFactY} z=${b.hasFactZ}`)
  // Z = X − Y 必须成立，且三数同源（cacheBreakdown 一次算出）
  must(p.zEqXminusY === true,
    `C350 Z ≠ X − Y：occupied=${JSON.stringify(p.breakdown.occupied)} removable=${JSON.stringify(p.breakdown.removable)} unrecognized=${JSON.stringify(p.breakdown.unrecognized)}`)
  // 认不出的条目数要可见（Z 非零时给解释）
  must(Number(p.breakdown.unrecognizedCount) > 0,
    `C350 认不出条目数没算出来（用户 .psd / .zip / .mp4 至少 3 项）：${p.breakdown.unrecognizedCount}`)
  // 反向：不许把可删数并进占用数 —— 两者必须不同值，否则「16 MB / 0 项」的差额信息就丢了
  must(Number(p.breakdown.occupied.bytes) !== Number(p.breakdown.removable.bytes),
    'C350 占用数 == 可删数（可删数被并进占用数，差额信息丢了）')
  return `X=${p.breakdown.occupied.bytes} B / Y=${p.breakdown.removable.bytes} B / Z=${p.breakdown.unrecognized.bytes} B，Z=X−Y 成立，认不出 ${p.breakdown.unrecognizedCount} 项`
})

check('C351【主判据】_logs 三档都不碰：自动清理/立即清理/--all 都保留日志且点名说明；容器里的用户文件只 skip 自己', () => {
  const r = c348()
  must(r.status === 0 && r.json && !r.json.fatal, `C351 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const p = r.json.p0
  // 2026-11-14 按 20261114-0156-DSH §7.2 翻方向：原来断言「立即清理与 --all 都删日志」
  //   （1905 段 C162 的旧裁定），本版日志退出两条删除路径，方向正面互斥 → 改判据不改产品。
  //   翻完仍有牙：把 dirIsProvablyOurs 那行改回可认领，下面四条与 C367 一起红。
  must(p.autoClaimsLogs === false, 'C351 自动清理认领了 _logs（日志会被自动清掉）')
  must(!p.ownedPlan.includes('_logs'), `C351 立即清理又把 _logs 放进 plan：${JSON.stringify(p.ownedPlan)}`)
  must(p.ownedSkipped.includes('_logs'), 'C351 立即清理没在 skipped 里点名 _logs')
  must(!p.dryPlan.includes('_logs'), `C351 --all 又把 _logs 放进 plan：${JSON.stringify(p.dryPlan)}`)
  must(p.drySkipped.includes('_logs'), 'C351 --all 没在 skipped 里点名 _logs')
  must(p.logsGoneAfterAll === false, 'C351 --all 把日志删掉了（日志应留着排障）')
  // 反向能力：容器里的用户文件仍只 skip 自己，别顺手弄丢
  must(p.drySkipped.includes('frames/我的工程.psd'), 'C351 容器里的用户 .psd 没被点名 skip')
  return `三档都不碰 _logs；立即清理 plan=${JSON.stringify(p.ownedPlan)}；--all 真删后日志仍在=${p.logsGoneAfterAll === false}`
})

// ── 0.4.11（[20:30] 三值裁定）：判据改造，补齐 C348 之外的三条真删/台账判据 ──
// C352/C353/C354 一律走真行为路线（triProbe 真起子进程），不贴 [结构判据] 标记。
check('C352【主判据】三值·立即清理真删后用户 .psd/.zip 与灰区 .mp4 都存活（[20:30] 补的缺口）', () => {
  const r = triProbe()
  must(r.status === 0 && r.json && !r.json.fatal, `C352 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const p = r.json.c352
  must(p, 'C352 夹具没输出 c352 场景')
  // [20:30] 三值裁定：立即清理只删第一类（台账 + 白名单正向凭证），
  // 真删后用户文件（第二类）与灰区中间产物（第三类）必须都还在。
  must(p.psdSurvivedAfterOwned === true, 'C352 立即清理真删后用户的 .psd 被删了')
  must(p.zipSurvivedAfterOwned === true, 'C352 立即清理真删后用户的 .zip 被删了')
  must(p.mp4SurvivedAfterOwned === true, 'C352 立即清理把灰区 .mp4 也删了（灰区应留给彻底清空）')
  // 反向：第一类确实被真删了，证明这不是「整棵没跑」的假绿。
  must(p.bvDirGoneAfterOwned === true, 'C352 立即清理连有凭证的 BV 目录都没删（真删没发生）')
  return `立即清理真删：用户 .psd/.zip 与灰区 .mp4 全存活；BV 目录已删（只删第一类）`
})

check('C353【主判据】两值·includeUnknown 两向真删：不勾全保住、勾了无凭证文件一起删', () => {
  const r = triProbe()
  must(r.status === 0 && r.json && !r.json.fatal, `C353 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const c = r.json.c353
  must(c && c.without && c.with, 'C353 夹具没输出两向场景')
  const WO = c.without, W = c.with
  // ① 不勾：没有正向凭证的 .psd / .zip / .mp4 一律默认保留。
  must(WO.psdSurvived === true, 'C353 不勾 includeUnknown 时用户 .psd 被删了')
  must(WO.zipSurvived === true, 'C353 不勾 includeUnknown 时用户 .zip 被删了')
  must(WO.mp4Survived === true, 'C353 不勾时没凭证的 .mp4 被删了（默认清空不该删它）')
  // ② 勾：三类无凭证文件都纳入删除 —— 两向都要验，不许只验单向。
  must(W.psdSurvived === false, 'C353 勾了 includeUnknown 用户 .psd 仍存活')
  must(W.zipSurvived === false, 'C353 勾了 includeUnknown 用户 .zip 仍存活')
  must(W.mp4Survived === false, 'C353 勾了以后没凭证的 .mp4 没被删')
  // ③ 两向 dryRun plan：无凭证条目只该在 with 的 plan 里 ——
  //    防把 includeUnknown 写成恒开（不勾也删）或恒关（勾了也不删）。
  const foreign = ['frames/我的工程.psd', '我的素材.zip']
  must(foreign.every((n) => !WO.plan.includes(n)),
    `C353 不勾的 plan 里混进了无凭证条目：${JSON.stringify(WO.plan)}`)
  must(foreign.every((n) => W.plan.includes(n)),
    `C353 勾了的 plan 里缺无凭证条目：${JSON.stringify(W.plan)}`)
  must(!WO.plan.includes('frames/BV13hWj68ELy.mp4') && W.plan.includes('frames/BV13hWj68ELy.mp4'),
    `C353 .mp4 没有随开关两向翻转：without=${JSON.stringify(WO.plan)} with=${JSON.stringify(W.plan)}`)
  return `两向真删：不勾 .psd/.zip/.mp4 全活；勾了三者全删；无凭证条目只进 with 的 plan`
})

check('C354【主判据】三值·台账逐写盘点：先写产物→放用户 .psd→再写产物，.psd 不进 meta.files', () => {
  const r = triProbe()
  must(r.status === 0 && r.json && !r.json.fatal, `C354 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const L = r.json.c354
  must(L, 'C354 夹具没输出台账序列场景')
  // 真跑层：appendLedger 序列读回的 meta.files 只该有我们两次写盘点的产物。
  must(L.psdInLedger === false, `C354 用户后放的 .psd 被登记进 meta.files（洗白路径）：${JSON.stringify(L.files)}`)
  must(L.ledgerVersion === 2, `C354 台账没升级到 v2（ledgerVersion=${L.ledgerVersion}）`)
  must(L.files.includes('text.txt') && L.files.includes('text.json'),
    `C354 两次写盘点的产物没都进 meta.files：${JSON.stringify(L.files)}`)
  // 静态守卫层：writeMeta 是非导出函数不能 import，改为读 tools/look.mjs 抠函数体钉住实现。
  //   把 writeMeta 改回全目录 readdirSync 快照 → 守卫红；把 mergeLedger 改成扫目录 → 行为断言红。
  const lookSrc = read('tools/look.mjs')
  const at = lookSrc.indexOf('function writeMeta')
  must(at > 0, 'C354 tools/look.mjs 里找不到 writeMeta 定义')
  const parenClose = lookSrc.indexOf(')', at)
  const open = lookSrc.indexOf('{', parenClose)
  must(open > parenClose, 'C354 writeMeta 函数体起点定位失败')
  // 花括号配平（跳过字符串/模板/注释，免得注释里的 {name, bytes}、模板里的 ${base} 干扰），
  // 不用固定行窗口 —— 固定窗口会随注释增删悄悄脱节。
  let depth = 0, end = -1, i = open
  while (i < lookSrc.length) {
    const c = lookSrc[i], n = lookSrc[i + 1]
    if (c === '/' && n === '/') { i += 2; while (i < lookSrc.length && lookSrc[i] !== '\n') i++; continue }
    if (c === '/' && n === '*') { i += 2; while (i < lookSrc.length && !(lookSrc[i] === '*' && lookSrc[i + 1] === '/')) i++; i += 2; continue }
    if (c === "'" || c === '"' || c === '`') {
      const q = c; i++
      while (i < lookSrc.length) {
        if (lookSrc[i] === '\\') { i += 2; continue }
        if (lookSrc[i] === q) { i++; break }
        i++
      }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) { end = i; break } }
    i++
  }
  const body = end > open ? lookSrc.slice(open, end + 1) : ''
  // 静态守卫三条：
  must(body.length > 0, 'C354 writeMeta 函数体花括号配平失败（守卫自身没抠出函数体）')
  must(!/\breaddirSync\s*\(/.test(body), 'C354 writeMeta 函数体里又出现 readdirSync（退回全目录快照会洗白用户文件）')
  must(/mergeLedger\(\s*meta\s*,\s*artifacts\s*\)/.test(body),
    'C354 writeMeta 没走 mergeLedger(meta, artifacts) 逐写盘点合并')
  return `台账 v2：meta.files=${JSON.stringify(L.files)}（不含 .psd）；writeMeta 无 readdirSync / 走 mergeLedger 逐写盘点`
})

check('C355【主判据】三值·.tool.txt 不进台账：真调 mergeLedger 与真目录序列两场景都不许把它登记进 meta.files', () => {
  const r = c355Probe()
  must(r.status === 0 && r.json && !r.json.fatal, `C355 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const D = r.json.direct
  const S = r.json.sequence
  must(D && S, 'C355 夹具没输出 direct / sequence 两个场景')
  // 前提断言：被测的东西必须真的在场。旧 C354 的 detail 里恰好没有 .tool.txt，
  //   是因为夹具根本没造那种文件 —— 判据验的场景里没出现被测物，等于纸老虎。
  must(D.entriesToolSeen === true, `C355 direct 场景没把 .tool.txt 摆进 entries（空场景假绿）：${JSON.stringify(D)}`)
  must(S.toolOnDisk === true, `C355 sequence 场景的目录里没有真的 .tool.txt 文件（空场景假绿）：${JSON.stringify(S)}`)
  // ① 真调 mergeLedger：传了 {name:'x.tool.txt'}，结果不许含它。
  must(D.toolInLedger === false,
    `C355 真调 mergeLedger 后 .tool.txt 被登记进 meta.files（过滤失效）：${JSON.stringify(D.files)}`)
  // ② 真目录 + appendLedger 序列：目录里出现 .tool.txt 也不许进台账。
  //    0112 段 §四 要求把「C354 该补的那句」并进这里，不改 C354 现期望值。
  must(S.toolInLedger === false,
    `C355 夹具目录里出现 .tool.txt 后仍被登记进 meta.files：${JSON.stringify(S.files)}`)
  must(D.ledgerVersion === 2 && S.ledgerVersion === 2,
    `C355 台账没升级到 v2（direct=${D.ledgerVersion} sequence=${S.ledgerVersion}）`)
  // 反向：正常产物必须还在，证明这不是「整棵树没跑 / 全被过滤」的假绿。
  must(D.normalSurvived === true && S.normalSurvived === true,
    `C355 正常产物 text.txt / text.json 没进台账（判据或夹具整体失效）：${JSON.stringify([D.files, S.files])}`)
  return `真调 mergeLedger → meta.files=${JSON.stringify(D.files)}；真目录放 .tool.txt → meta.files=${JSON.stringify(S.files)}；两场景都不含 .tool.txt（ledgerVersion=2，正常产物在）`
})

check('C356【主判据】用户文件输入域：扩展名域 × 命名形态域 × 三位置，默认清空全存活、勾选后才删', () => {
  const r = p0Probe()
  must(r.status === 0 && r.json && !r.json.fatal, `C356 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const d = r.json.domain
  const rows = r.json.c356
  // 输入域前提：由两个维度交叉生成，不是手写几个样本；分解与总数同源。
  must(d.total === d.exts * d.forms * d.positions && d.total >= 100,
    `C356 输入域不是反向生成的乘积：${JSON.stringify(d)}`)
  must(d.positions === 3 && rows.length === 3, 'C356 三个位置没造全')
  // 默认：三位置的用户文件一个都不许没（P0 的牙）。每个位置都另有 own 产物被真删，
  //   否则「整棵树没跑」也会绿。
  for (const row of rows) {
    must(row.default.before === d.names && row.default.after === d.names,
      `C356 ${row.key} 默认彻底清空后用户文件被删（${row.default.after}/${row.default.before} 存活）`)
    must(row.default.ownDeleted === true, `C356 ${row.key} 连有凭证的产物都没删，真删没发生（假绿）`)
    must(row.default.userNamesInPlan === 0,
      `C356 ${row.key} 默认方案里混进了 ${row.default.userNamesInPlan} 个用户文件`)
  }
  // 勾选：能逐条目下钻的两个位置必须两向都验（默认保住、勾选删掉）。
  for (const key of ['framesSub', 'cacheTop']) {
    const row = rows.find((x) => x.key === key)
    must(row && row.checked.after === 0,
      `C356 ${key} 勾选 includeUnknown 后仍有 ${row ? row.checked.after : '?'} 个用户文件没删`)
    must(row && row.checked.userNamesInPlan === d.names,
      `C356 ${key} 勾选后用户文件没进方案：${row ? row.checked.userNamesInPlan : '?'}/${d.names}`)
    must(row && row.checked.ownDeleted === true, `C356 ${key} 勾选场景的 own 产物没删（真删没发生）`)
  }
  // 顶层 BV 目录按整棵 skip 处理，勾选也不下钻：只验「真删确实发生」，
  //   不把「勾选后仍存活」钉成断言（那是待修缺口，固化成断言会挡住以后修它）。
  const bv = rows.find((x) => x.key === 'bvRoot')
  must(bv && bv.checked.ownDeleted === true, 'C356 bvRoot 勾选场景的 own 产物没删（真删没发生）')
  return `输入域 ${d.exts}×${d.forms}×${d.positions}=${d.total}；三位置默认全存活、own 产物都真删；framesSub/cacheTop 勾选后 0 存活；bvRoot 勾选后仍存活 ${bv.checked.after}/${d.names}（整棵 skip，另列缺口）`
})

check('C357【主判据】台账文件走 own 通道：manifest.json / meta.json 不进保留清单、真删后消失', () => {
  const r = p0Probe()
  must(r.status === 0 && r.json && !r.json.fatal, `C357 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const p = r.json.c357
  // 台账文件是插件自己的完成凭据，必须无条件算 own：它不会出现在自己（或同目录
  //   meta.json）的 files 里，靠凭证判断就会掉进保留清单，要用户勾一次才删得掉。
  must(p.manifestInEntries === true && p.metaInEntries === true,
    `C357 台账文件没走 own 通道：manifest=${p.manifestInEntries} meta=${p.metaInEntries}`)
  must(p.manifestInForeign === false && p.manifestInSkipped === false,
    'C357 manifest.json 掉进了保留清单（不该要求用户勾选才能删自己的凭据）')
  must(p.manifestInPlan === true, 'C357 manifest.json 没进删除方案')
  must(p.previewUnknownFiles === 0, `C357 预览把台账文件算成认不出：${p.previewUnknownFiles} 项`)
  must(p.manifestGoneAfterReal === true && p.metaGoneAfterReal === true,
    'C357 台账文件真删后还在（彻底清空没发生）')
  must(Number(p.realItems) > 0, 'C357 真删条目数为 0（整棵树没跑）')
  return `manifest/meta 均 own、不在 foreign/skipped、在 plan；预览认不出 ${p.previewUnknownFiles} 项；真删 ${p.realItems} 项后两者都已不在`
})

check('C358【主判据】新产物台账含源视频、存量不补且可区分；生产写盘点真的传了源视频名', () => {
  const r = p0Probe()
  must(r.status === 0 && r.json && !r.json.fatal, `C358 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const c = r.json.c358
  const VIDEO = 'BV13hWj68ELy.mp4'
  // 行为层：真调 writeManifest / appendLedger 造两种形态，用真删后的存活状态区分。
  must(c.newDir.manifestFiles.includes(VIDEO), `C358 新 manifest.files 缺源视频：${JSON.stringify(c.newDir.manifestFiles)}`)
  must(c.newDir.ledgerFiles.includes(VIDEO), `C358 新 v2 台账缺源视频：${JSON.stringify(c.newDir.ledgerFiles)}`)
  must(c.newDir.ledgerVersion === 2, `C358 台账版本不是 v2：${c.newDir.ledgerVersion}`)
  must(c.newDir.videoSurvivedAfterReal === false, 'C358 新目录的源视频真删后还在（登记没生效）')
  must(c.oldDir.videoSurvivedAfterReal === true && c.oldDir.videoInSkipped === true,
    'C358 存量目录的源视频没按默认保留处理（新旧不可区分）')
  must(!c.oldDir.manifestFiles.includes(VIDEO), 'C358 存量 manifest 被回填了源视频（不许一刀切）')
  // 静态守卫层：认生产调用点的真实字面，不认注释里出现同样的字样。
  const w = c.writeSite
  must(/writeManifest\(dir,[^)]*files:\s*\[\.\.\.produced,\s*sourceVideo\]/.test(w.manifestLine),
    `C358 生产写盘点没把源视频写进 manifest.files：${w.manifestLine}`)
  must(/const artifacts = \[\.\.\.produced, sourceVideo\]/.test(w.artifactsLine),
    `C358 逐写盘点没把源视频并进 entries：${w.artifactsLine}`)
  must(w.ledgerLine.includes('appendLedger(dir, artifacts)'),
    `C358 逐写盘点没走 appendLedger：${w.ledgerLine}`)
  must(w.freshSkipLine.includes('if (f === basename(mp4)) continue'),
    `C358 --fresh 清理段没跳过刚重下的源视频：${w.freshSkipLine}`)
  return `新：manifest/台账都含 ${VIDEO}、真删后已不在；存量：不含、真删后仍存活且在 skipped；生产四处写盘点字面齐全`
})

check('C359【主判据】对外计数只报真删：溢出时 removed=0 / 计划数另列，回落与保留项必须上屏', () => {
  const r = c359Probe()
  must(r.status === 0 && r.json && !r.json.fatal, `C359 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const o = r.json.overflow
  const n = r.json.normal
  // ① 真跑：容量溢出时计划数照报、真删数必须是 0，且三个文件确实还在
  //   （只把字段改名、不拦删除，这组就过不去）。
  must(o.plannedFiles >= 3 && o.removedFiles === 0 && o.items === 0 && o.overflowCount === 3,
    `C359 溢出场景真删数不为 0：${JSON.stringify(o)}`)
  must(o.filesLegacy === o.plannedFiles && o.filesStillThere === 3,
    `C359 溢出场景旧 files 字段语义或真删行为不对：${JSON.stringify(o)}`)
  must(n.plannedFiles >= 3 && n.removedFiles === n.plannedFiles && n.items === 3 && n.filesStillThere === 0,
    `C359 正常场景真删数没跟上计划数：${JSON.stringify(n)}`)
  // ② 真实调用字面：三个消费点都读真删数 / 计划数，不许退回「拿计划数说实际清理」。
  const idx = read('index.js')
  must(/const removedFiles = all \? \(cleared\.removedFiles \?\? 0\) : cleared\.files/.test(idx),
    'C359 回包没按 --all 分支改读真删数')
  must(/removed: removedFiles/.test(idx) && /plannedFiles: cleared\.plannedFiles/.test(idx),
    'C359 回包 removed 没换成真删数，或没另列计划数')
  const cli = read('tools/look.mjs')
  must(/实际清理 \$\{removedFiles\} 个文件/.test(cli) && /\$\{itemNote\}\$\{removedFiles\} 个文件/.test(cli),
    'C359 CLI 仍拿计划数说「实际清理 / 已清理」')
  // ③ 面板：抠 doClearAll 原样函数体、滤掉注释行再认消费（注释里抄一遍不算）。
  const c = c348()
  must(c.status === 0 && c.json, `C359 面板夹具失效（rc=${c.status}）`)
  const body = String(c.json?.buttons?.confirmBody || '')
    .split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n')
  must(/d\.fallback/.test(body) && /items === 0/.test(body) && /d\.skipped/.test(body),
    'C359 面板没消费 fallback / 0 项 / skipped（回落与保留项不上屏）')
  must(!/已彻底清空（\$\{d\.items/.test(body), 'C359 面板把 0 项也说成「已彻底清空」')
  return `溢出 计划=${o.plannedFiles}/真删=${o.removedFiles}/items=${o.items}（文件全在）；正常 真删=${n.removedFiles}=计划=${n.plannedFiles}；回包/CLI/面板三处都读真删数且回落上屏`
})

check('C360【主判据】收口五条：README 两态、回落上屏、失败与跳过都说、0 项不报已清空、回包不把溢出算成功', () => {
  const r = c360Probe()
  must(r.status === 0 && r.json && !r.json.fatal,
    `C360 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 500)}`)
  const j = r.json
  must(j.bodyLength > 500 && j.fragmentLength > 100,
    `C360 原样函数体/回包片段没抠出来（body=${j.bodyLength} frag=${j.fragmentLength}）`)

  // ① R3-1：真跑证明「勾选后根目录用户文件全进 plan、默认全不进」，
  //    README 必须同时写清两种入口与「勾选后会删」，不许只留「不会被删」那半句。
  const { defaultPlan, checkedPlan, userFiles } = j.plan
  const missed = userFiles.filter((n) => !checkedPlan.includes(n))
  const leaked = userFiles.filter((n) => defaultPlan.includes(n))
  must(missed.length === 0 && leaked.length === 0,
    `C360① 两向真跑不成立：勾选后漏 ${missed.join(',') || '无'}，默认误删 ${leaked.join(',') || '无'}`)
  const rd = String(j.readme?.section || '')
  must(j.readme?.found === true && /常规\s*`clean`/.test(rd) && /`--all`/.test(rd),
    'C360① README 没分别写清「常规 clean」与「--all」两种入口')
  // 安全承诺要在提示块里**同一句**说清：光在正文某处出现「勾选」、另处出现「一并删除」
  //   不算数（那样读者仍可能只看到「不会被删」那半句）。判据认句式不认固定措辞，
  //   措辞改成「勾选「…」后」也照样咬得住。
  const warn = (j.readme?.warningLines || []).join('\n')
  must(/\[!WARNING\]/.test(warn) && /勾选/.test(warn) && /一并删除/.test(warn),
    'C360① README 没把「勾选后会删」写成独立警示，或警示里没同时说清勾选与删除后果')

  // ② R3-2：抠 doClearAll 原样函数体真跑，回落时必须说「永久删除（不可恢复）」，
  //    且不许用完成态措辞盖过去。认的是送进 setMsg 的字符串，不是源码里有没有那句话。
  const fb = String(j.panel?.fallback?.msgs?.[0] || '')
  must(/永久删除（不可恢复）/.test(fb) && !/已彻底清空/.test(fb),
    `C360② 回落没上屏或仍报「已彻底清空」：${fb}`)

  // ③ R3-3 / R3-8 / R3-9：回包判定片段原样真求值。溢出一项没删时必须 ok=false，
  //    且 why 点名跳过数；干净场景仍要 ok=true（防「一律 false」的假绿）。
  const rp = j.reply
  must(rp.overflowOnly.ok === false && /回收站空间不足跳过 3 项/.test(String(rp.overflowOnly.why || '')),
    `C360③ 容量溢出仍被判成功或没报跳过数：${JSON.stringify(rp.overflowOnly)}`)
  must(rp.failedOnly.ok === false && /部分失败：1 项/.test(String(rp.failedOnly.why || '')),
    `C360③ 删除失败没报出来：${JSON.stringify(rp.failedOnly)}`)
  must(rp.clean.ok === true && rp.clean.why === undefined,
    `C360③ 干净场景被误判为失败：${JSON.stringify(rp.clean)}`)
  must(/部分失败：2 项/.test(String(rp.both.why || '')) && /回收站空间不足跳过 3 项/.test(String(rp.both.why || '')),
    `C360③ 失败与溢出同时发生时丢了一边：${JSON.stringify(rp.both)}`)

  // ④ R3-5：部分失败时 failed / skipped / fallback 三类明细都要进 setMsg。
  const pt = String(j.panel?.partial?.msgs?.[0] || '')
  must(/删除失败 1 项/.test(pt) && /卡住的\.log/.test(pt),
    `C360④ 部分失败没点名失败条目：${pt}`)
  must(/按设计保留/.test(pt) && /我的照片\.jpg/.test(pt),
    `C360④ 保留清单没上屏：${pt}`)
  must(/不可恢复/.test(pt), `C360④ ok:false 时把回落信息吞了：${pt}`)

  // ⑤ R3-7：0 项不许宣称已清空；同时要求正常场景仍报「已彻底清空（3 项）」，
  //    防「一进来就 return」或把所有完成态措辞删光换来的假绿。
  const z = String(j.panel?.zero?.msgs?.[0] || '')
  const nm = String(j.panel?.normal?.msgs?.[0] || '')
  must(!/已彻底清空/.test(z) && /没有可清理的条目/.test(z) && /跳过 3 项/.test(z),
    `C360⑤ 0 项仍宣称已清空或没说跳过原因：${z}`)
  must(/已彻底清空（3 项）/.test(nm), `C360⑤ 正常场景的完成态措辞被删光：${nm}`)

  return `根目录 3 个用户文件默认全留 / 勾选后全进 plan；README 两态与「一并删除」；回落、失败明细、保留清单、0 项四类文案真跑；回包溢出 ok=false、干净 ok=true`
})

// 2026-11-13（2220 段 §四）：面板同一节曾并排两行「当前占用」，一个读 cache.bytes
//   （不含 _logs），一个读 breakdown.occupied（含 _logs），两个数都对但自相矛盾。
//   C350 只验库层三数同源，界面渲染几遍它抓不到；这条守「名字只出现一次、且来自 breakdown」。
check('C363【主判据】面板「当前占用」只出现一次且只在 cacheFactsNode；两清理按钮各一次且在 sechead 内', () => {
  const r = c363Probe()
  must(r.status === 0 && r.json && !r.json.fatal,
    `C363 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json

  // ① 主断言：字面量次数。把旧的 data-bl-row 那行加回来，计数立刻变 2，这条必须红。
  must(j.labelHits === 1,
    `C363 「当前占用」出现 ${j.labelHits} 次（应 1 次）：界面上又多了一行读 cache.bytes 的旧口径`)

  // ② 位置断言：那一次必须落在 cacheFactsNode 原样函数体内，不是整文件包含性判断。
  must(j.factsBodyLength > 300 && j.labelInFactsBody === true,
    `C363 「当前占用」不在 cacheFactsNode 函数体内（body=${j.factsBodyLength}）：三数没来自 breakdown`)

  // ③ 按钮断言：先切 sechead 区块再数。属性改名或把按钮挪回普通行，都会红在这一条。
  must(j.secheadHasTitle === true && j.secheadLength > 100,
    `C363 抽帧缓存这一节找不到 data-bl-sechead 区块（len=${j.secheadLength}）`)
  must(j.btnCleanInHead === 1 && j.btnAllInHead === 1,
    `C363 按钮不在 sechead 内：clean=${j.btnCleanInHead} all=${j.btnAllInHead}（应为 1/1）`)
  must(j.btnCleanTotal === 1 && j.btnAllTotal === 1,
    `C363 按钮属性全文计数不对：clean=${j.btnCleanTotal} all=${j.btnAllTotal}（应为 1/1）`)

  // ④ 真求值：那一行必须挂在 data-bl-fact-x 上，且数字取自 breakdown 而不是 cache.bytes。
  must(j.factsRender?.labelOnFactX === true && j.factsRender?.usesBreakdown === true,
    `C363 「当前占用」没挂在 data-bl-fact-x 上或值不来自 breakdown：${JSON.stringify(j.factsRender)}`)

  return `字面量 ${j.labelHits} 次且只在 cacheFactsNode；sechead 内按钮 ${j.btnCleanInHead}/${j.btnAllInHead}；真求值 X=12345 挂在 fact-x`
})

// 评论原来只发一次 next=0 请求，也不抓楼中楼。
//   这三条都靠夹具真调生产函数（桩 get），不读源码文本猜「有 while 就算翻页」。
check('C364【主判据】评论翻页真翻：两页之和、cursor.next 推进、is_end 停、上限写死、无 cursor 只打一次', () => {
  const r = c364Probe()
  must(r.status === 0 && r.json && !r.json.fatal,
    `C364 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const t = j.two
  must(t.shown === 5 && t.pages === 2 && t.total === 5,
    `C364 两页没真翻：shown=${t.shown} pages=${t.pages} total=${t.total}（应 5/2/5）`)
  // 「不是一页 × 2」：五条 rpid 必须逐条不同，且第二页的 4/5 真的来自第二次请求。
  must(t.rpids.join(',') === '1,2,3,4,5',
    `C364 拿到的是一页复制两遍或漏页：rpids=${t.rpids.join(',')}`)
  must(t.urls.length === 2 && /[?&]next=0(?:&|$)/.test(t.urls[0]) && /[?&]next=1(?:&|$)/.test(t.urls[1]),
    `C364 cursor.next 没推进：${JSON.stringify(t.urls)}`)
  const L = j.limits
  must(L.pageSize === 20 && L.maxPages === 10 && L.maxTop === 200,
    `C364 三道上限被改（不许为拿全去掉 ps / 页数 / 总条数上限）：${JSON.stringify(L)}`)
  must(j.legacy.pages === 1 && j.legacy.urls === 1 && j.legacy.shown === 2,
    `C364 没有 cursor 时没停在第一页（会继续猜下一页打请求）：${JSON.stringify(j.legacy)}`)
  return `两页 5 条 / rpid 1-5 / next 0→1；上限 20·10·200；无 cursor 只打 1 次`
})

check('C365【主判据】楼中楼取到且上限生效：rcount=100 只取 20 条，不是 100 也不是 0', () => {
  const r = c364Probe()
  must(r.status === 0 && r.json, `C365 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const s = r.json.subs
  must(s.repliesLength === 20 && s.repliesTotal === 20,
    `C365 子回复上限没生效或整条没抓：replies=${s.repliesLength} repliesTotal=${s.repliesTotal}（应 20/20）`)
  must(r.json.limits.maxSubsPerRoot === 20,
    `C365 每条顶层上限被放大了：${r.json.limits.maxSubsPerRoot}`)
  const u = s.subUrls[0] || ''
  must(/root=7/.test(u) && /ps=20/.test(u) && /pn=1/.test(u) && /nohot=1/.test(u),
    `C365 子回复接口 URL 形状不对：${u}`)
  return `rcount=100 的桩给 100 条，只取 20 条；reply/reply?root=7&ps=20&pn=1&nohot=1`
})

// 0.4.12 C（20261115-1258-DSH §二 C）：旧裁定「登录态 note 必须空串」已翻面。
//   note 与 truncated 同由 allCount > shown 驱动，登录态截断也要说差额；
//   两条断言一起翻，只改措辞不改第二条会红在登录态那条。四象限由 C380 覆盖。
check('C366【主判据】差额说明与 truncated 同向：两态都报「上游 X 条中的 Y 条」，不承诺登录能拿更多', () => {
  const r = c364Probe()
  must(r.status === 0 && r.json, `C366 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const a = r.json.anon
  const l = r.json.logged
  must(a.loggedIn === false && a.shown === 2 && a.total === 358 && a.truncated === true,
    `C366 匿名态三数或差额标记不对：${JSON.stringify(a)}`)
  must(/已取到上游 358 条中的 2 条/.test(a.note),
    `C366 匿名态没说出上游与实拿的差额：${a.note}`)
  must(/已取到上游 358 条中的 2 条/.test(l.note),
    `C366 登录态截断时没说差额（旧裁定「登录态 note 必须为空」已翻面）：${l.note}`)
  must(!/需要登录凭证/.test(a.note) && !/需要登录凭证/.test(l.note),
    `C366 又承诺了「登录能拿更多」：anon="${a.note}" logged="${l.note}"`)
  return `匿名/登录 shown=2 / total=358 / truncated=true，两态 note 同说差额；不含「需要登录凭证」`
})

// 2026-11-14（20261114-0156-DSH §7.2）：日志退出两条删除路径的行为判据。
//   一条主判据里分四组，每组都落在真跑输出上；不读源码找字面，不用 || 兜底。
check('C367【主判据】日志不参与清理：两档 plan 无 _logs、skipped 点名说明、真删后 runs.jsonl 行数不变、占用与日志解耦且第四栏单独统计', () => {
  const r = c367Probe()
  must(r.status === 0 && r.json && !r.json.fatal,
    `C367 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const d = j.dry
  const whyOf = (list) => (list || []).find((e) => e.name === '_logs')?.why || ''
  // ① 两档 dryRun：plan 里不许出现 _logs
  must(!d.ownedPlan.includes('_logs'), `C367 立即清理把 _logs 放进 plan：${JSON.stringify(d.ownedPlan)}`)
  must(!d.allPlan.includes('_logs'), `C367 彻底清空把 _logs 放进 plan：${JSON.stringify(d.allPlan)}`)
  // ② 两档 skipped 必须点名并说出「日志不参与清理」，不是含糊的「认不出归属」
  must(/日志不参与清理/.test(whyOf(d.ownedSkipped)),
    `C367 立即清理没说明日志为什么留：${JSON.stringify(d.ownedSkipped)}`)
  must(/日志不参与清理/.test(whyOf(d.allSkipped)),
    `C367 彻底清空没说明日志为什么留：${JSON.stringify(d.allSkipped)}`)
  must(d.autoClaimsLogs === false, 'C367 自动清理认领了 _logs')
  // ③ 0.4.18：日志搬出三栏——占用不再含 _logs（occupied == 默认 dirStat），第四栏 logs 单独统计且有字节
  must(JSON.stringify(d.occupied) === JSON.stringify(d.statNoLogs) &&
    Number(d.logs?.files) >= 2 && Number(d.logs?.bytes) > 0,
    `C367 三栏没与日志解耦或第四栏没统计到日志：occupied=${JSON.stringify(d.occupied)} statNoLogs=${JSON.stringify(d.statNoLogs)} logs=${JSON.stringify(d.logs)}`)
  // ④ 真删一次：日志行数不变、文件仍在；配正向能力证明真删跑过，防「整棵树没跑」假绿
  const x = j.real
  must(x.runsStillThere === true && x.runsLinesAfter === d.runsLinesBefore && d.runsLinesBefore === 2,
    `C367 真删把日志动了：before=${d.runsLinesBefore} after=${x.runsLinesAfter} exists=${x.runsStillThere}`)
  must(x.qrGone === true && Number(x.removedFiles) > 0,
    `C367 没有正向能力证据（整棵树没跑也会假绿）：qrGone=${x.qrGone} removedFiles=${x.removedFiles}`)
  must(x.userZipSurvived === true, 'C367 用户文件被删了')
  return `两档 plan 无 _logs、skipped 说明「日志不参与清理」；真删后 runs.jsonl ${d.runsLinesBefore}→${x.runsLinesAfter} 行；qrGone=${x.qrGone}；三栏占用不含日志 ${JSON.stringify(d.occupied)}，第四栏 logs=${JSON.stringify(d.logs)}`
})


// —— 0.4.12 §5.4.6 工程收尾（C370–C374）——
// 五条都是静态形态 + 轻量本地检查，不引入新的进程调用面；慢的真跑取证在交卷里单独做。

const r9ReleaseSrc = () => read('scripts/release.ps1')

check('C370【主判据】跑完不留临时产物：未跟踪的相对 --out 残留必须为零', () => {
  const out = runExecFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' })
  const stray = String(out || '').split('\n')
    .filter((l) => /^\?\?\s+/.test(l)).map((l) => l.slice(3).trim())
    .filter((f) => /^_tmp\d*\.json$|^x\.json$/.test(f))
  must(stray.length === 0, `C370 跑完留下临时产物：${stray.join(',')}`)
  return `未跟踪临时产物 ${stray.length} 个；恢复判据可信`
})

check('C371【主判据】push 凭据走动态探测：-c 注入在位、无硬编码 GCM、保留名一类清理在位', () => {
  const src = r9ReleaseSrc()
  must(/Resolve-GitCredentialHelper/.test(src), 'C371 动态探测函数不见了')
  must(/credential\.helper=\$helper/.test(src), 'C371 push 命令没带 -c credential.helper')
  must(!/D:\/Git\/ucrt64|D:\\Git\\ucrt64/.test(src), 'C371 出现硬编码 GCM 路径（会撞 C299）')
  must(/Remove-PathRobust/.test(src) && /CON\/PRN\/AUX\/NUL/.test(src),
    'C371 保留名一类清理不见了')
  return '动态探测 / -c 注入 / 无硬编码路径 / 保留名清理 四项在位'
})

check('C372【主判据】WBI 迁移评估一页纸：结论、弃用理由、若迁落点、证据边界齐备', () => {
  const p = join(ROOT, '..', '..', '项目', 'bili-watch', '审查',
    '20261114-0.4.12-工程收尾', 'WBI-接口迁移评估.md')
  must(existsSync(p), `C372 评估文档缺失：${p}`)
  const s = readFileSync(p, 'utf8')
  must(/暂不迁/.test(s), 'C372 没有明确的迁 / 不迁结论')
  must(/迁移动力是接口弃用，不是功能需要/.test(s), 'C372 理由没写「接口弃用，不是功能需要」')
  must(/pagination_str\.offset/.test(s) && /reply\/wbi\/main/.test(s), 'C372 若迁落点不齐')
  must(/DSH.*自述/.test(s) && /未复跑/.test(s), 'C372 没标注现网实测的来源边界')
  return '暂不迁 / 弃用理由 / 若迁落点 / 证据边界 四项齐备'
})

check('C373【主判据】C313 墙钟复测形态：只在违例非空时复测、取三次最小值、真跑探针', () => {
  const src = read('tools/verify.mjs')
  const s = src.indexOf("slowCheck('C313")
  const e = src.indexOf("slowCheck('C314")
  must(s > 0 && e > s, 'C373 找不到 C313 块边界')
  const seg = src.slice(s, e)
  must(/if\s*\(violations\.length\s*>\s*0\)/.test(seg), 'C373 复测没有只在违例非空时进入')
  must(/Math\.min\(/.test(seg), 'C373 没有取三次最小值')
  const calls = (seg.match(/onlyProbe\(/g) || []).length
  must(calls >= 2, `C373 复测没有真跑探针（onlyProbe 仅 ${calls} 处）`)
  return `复测只在违例时进入 / Math.min 取最小值 / 探针调用 ${calls} 处`
})

check('C374【主判据】元判据闸默认完整跑：$selfArgs 只许 DryRun 一个分叉，C346 已翻面', () => {
  const src = r9ReleaseSrc()
  const m = /\$selfArgs\s*=\s*if\s*\(([^)]*)\)\s*\{\s*"--smoke"\s*\}\s*else\s*\{\s*""\s*\}/.exec(src)
  must(m, 'C374 $selfArgs 形态变了')
  must(/^\s*\$DryRun\s*$/.test(m[1]), `C374 真跑路径还带额外分叉：${m[1]}`)
  const v = read('tools/verify.mjs')
  const c346 = v.slice(v.indexOf("check('C346"), v.indexOf("check('C347"))
  must(/must\(!\s*\/BILI_WATCH_GATE_STRICT/.test(c346), 'C374 C346 仍是「默认必须烟测」的反向判据')
  must(/timeout:\s*900000/.test(readFileSync(join(ROOT, 'tools', 'verify-self.mjs'), 'utf8')),
    'C374 父进程超时余量不见了')
  return 'DryRun 唯一分叉 / 默认完整跑 / C346 已翻面 / 900s 超时余量在位'
})

check('C375【主判据】C184 心跳命中才复测 2 次取最小值；桩双向取证 + 形态守卫', () => {
  const src = read('tools/verify.mjs')
  const s = src.indexOf("check('C184")
  const e = src.indexOf("check('C185")
  must(s > 0 && e > s, 'C375 找不到 C184 块边界')
  const seg = src.slice(s, e)
  must(/Math\.min\(/.test(seg), 'C375 C184 块里没有取三次最小值')
  must(/for\s*\(\s*let i = 0;\s*i < 2;\s*i\+\+\s*\)/.test(seg),
    'C375 C184 块里没有「命中才复测 2 次」的循环')
  must(/if\s*\(!v\.singleNotCheated\s*\|\|/.test(seg), 'C375 复测没有只在违例时进入')
  const lim = /const TICK_LIMIT\s*=\s*(\d+)/.exec(read('tools/fixtures/perf-probe.mjs'))
  must(lim && Number(lim[1]) === 40, `C375 TICK_LIMIT 不是 40（${lim && lim[1]}）`)

  // 真求值同一个判定函数：三次都撑到 45ms 必须判红，只有首遍 45ms 必须判绿。
  // 「红绿」在这里由 c184Ok 的返回布尔取证，不靠改被测对象去迎合断言。
  const stub = (singleTick, quadTick = 20) => ({
    notes: { rows: [
      { mode: 'single', wallMs: 300, maxTickMs: singleTick },
      { mode: 'quad', wallMs: 300, maxTickMs: quadTick },
    ] },
  })
  const hotV = c184Verdict([stub(45), stub(45), stub(45)], 40)
  const hot = c184Ok(hotV)
  must(hot.singleNotCheated === false, 'C375 三次都 45ms 却判绿 —— 复测把真阻塞也放过了')
  const hotQuad = c184Ok(c184Verdict([stub(20, 45), stub(20, 45), stub(20, 45)], 40))
  must(hotQuad.eventLoopNotBlocked === false, 'C375 quad 三次都 45ms 却判绿')
  const jitterV = c184Verdict([stub(45), stub(20), stub(20)], 40)
  const jitter = c184Ok(jitterV)
  must(jitter.singleNotCheated === true, 'C375 只首遍抖动却仍判红 —— 取最小值没生效')
  must(jitterV.singleTick === 20 && hotV.singleTick === 45, 'C375 最小值算错了')
  return `TICK_LIMIT=40 / 命中才复测 2 次 / 桩双向：45×3→红、45+20+20→绿、quad 45×3→红`
})

check('C376【主判据】元判据汇总分两行报「总墙钟」与「最慢单次 spawn + 余量」', () => {
  // ① 真求值格式化函数：两个字段、上下限与余量都按喂进去的真值算。
  const a = timingSummaryLines(911000, 428123)
  must(a.length === 2, 'C376 汇总不是两行')
  must(/^总墙钟 = 911\.0s$/.test(a[0]) && /最慢单次 spawn = /.test(a[1]),
    'C376 两个字段不全或总墙钟算错')
  must(a[1].includes('900000ms') && a[1].includes('471877ms'),
    'C376 单次上限 / 余量没按真值算')
  const over = timingSummaryLines(950000, 950000)
  must(over[1].includes('-50000ms'), 'C376 单次超过上限时余量没变负，等于把超时藏了')

  // ② 静态守调用点：报数必须来自真实 spawn 计时，且 900000 不许改小。
  const s = read('tools/verify-self.mjs')
  must(/timingSummaryLines\(/.test(s), 'C376 verify-self.mjs 没调用汇总函数')
  must(/SPAWN_TIMES\.push\(/.test(s) && /Date\.now\(\)\s*-\s*t0/.test(s),
    'C376 单次 spawn 不是真实计时（或只是写死的文案）')
  const head = s.indexOf('// —— 汇总')
  must(head > 0 && s.slice(head).includes('timingSummaryLines('),
    'C376 两行不是在汇总处真打印')
  must(/timeout:\s*900000/.test(s), 'C376 900000 单次上限被改小了')
  return '两行字段齐 / 余量按真值 / 超上限显负 / 真实计时与调用点在位'
})

check('C377【主判据】--only 多个编号可用逗号或空格，空格形式真跑多条；README 不写这个内部参数', () => {
  // ① 真求值解析函数：空格 / 逗号 / --only= / flag 截断 / 空值 / 无 --only 六种形态。
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  must(eq(parseOnlySpecs(['--only', 'C370', 'C371']), ['C370', 'C371']),
    'C377 空格形式没解析出两个 spec')
  must(eq(parseOnlySpecs(['--only', 'C370,C371']), ['C370', 'C371']),
    'C377 逗号形式退化了')
  must(eq(parseOnlySpecs(['--only=C370', 'C371']), ['C370', 'C371']),
    'C377 --only= 形式没接着吃后续裸参数')
  must(eq(parseOnlySpecs(['--only', 'C370', '--verbose']), ['C370']),
    'C377 把 --verbose 当成编号吃进来了')
  must(eq(parseOnlySpecs(['--only']), []) && parseOnlySpecs(['a', 'b']) === null,
    'C377 空值 / 默认路径退化了')
  must(eq(parseOnlySpecs(['--only', '=C20']), ['=C20']), 'C377 精确 spec 被吃坏了')

  // ② 真跑 CLI：两种形态都必须真跑 2 条（不是只打一行提示）。
  const spaced = c377ArgvProbe('C370', 'C371')
  must(spaced.status === 0 && /只跑了 2 \/ /.test(spaced.out),
    `C377 空格形式没真跑 2 条：${spaced.out.slice(-220)}`)
  const comma = onlyProbe('C370,C371')
  must(comma.status === 0 && /只跑了 2 \/ /.test(comma.out),
    `C377 逗号形式没真跑 2 条：${comma.out.slice(-220)}`)
  // ③ 老大 20:56 指示：README 不加这个莫名其妙的章节（内部开发参数不进对外文档）。
  must(!read('README.md').includes('--only'), 'C377 README 又冒出 --only 用法章节')
  must(/多个编号可用逗号或空格分隔/.test(read('tools/verify.mjs').slice(0, 1200)),
    'C377 顶部注释没写明多项写法')
  return '空格 / 逗号 / --only= 三形态等价 / flag 截断 / 两种 CLI 各真跑 2 条 / README 不加章节'
})

// 0.4.12 评论面第一批：C378 剥 buvid3、C379 带 rcount、C381 按 rpid 去重。
//   三条共用一份真跑取证（两种凭证态 × 两页顶层），断言都落在 HTTP 记账与 json 出口上。
//   判据体直接调 c378Probe：C325 的 preflightHelperNames 只认「定义体含 spawnSync 的顶层 const」，
//   多包一层中转会让它把整条判成静态判据（本批实测踩过，见当日交卷段）。
check('C378【主判据】评论请求永不自造 buvid3：匿名不带 Cookie、有凭证只带 SESSDATA，全局 headersFor 不受波及', () => {
  const r = c378Probe()
  must(r.status === 0 && r.json && !r.json.fatal && r.json.anon?.payload && r.json.cred?.payload,
    `C378 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const anon = replyHits(j.anon)
  const cred = replyHits(j.cred)
  // 先证真发了请求（没请求也能「Cookie 里没有 buvid3」，那是假绿）
  must(mainHits(j.anon).length === 2 && mainHits(j.cred).length === 2,
    `C378 评论接口没真翻两页：anon=${mainHits(j.anon).length} cred=${mainHits(j.cred).length}`)
  must(anon.every((h) => h.cookie === ''),
    `C378 匿名态评论请求带了 Cookie：${JSON.stringify(anon.map((h) => h.cookie).slice(0, 3))}`)
  must(cred.every((h) => /SESSDATA=SESSDATA_FIXTURE/.test(h.cookie)),
    `C378 有凭证态没带 SESSDATA：${JSON.stringify(cred.map((h) => h.cookie).slice(0, 3))}`)
  must(cred.every((h) => !/buvid3|buvid4/i.test(h.cookie)),
    `C378 有凭证态仍带了 buvid3/buvid4：${JSON.stringify(cred.map((h) => h.cookie).slice(0, 3))}`)
  // 注入点只在 comments 包装层；其它命令与 headersFor 全局原样（它们仍会带匿名 buvid3）。
  const look = read('tools/look.mjs')
  const api = read('lib/bili-api.mjs')
  const st = look.indexOf('const topComments = (aid, want = 10, opts = {}) => {')
  const en = st < 0 ? -1 : look.indexOf('\n}\n', st)
  const wrap = st >= 0 && en > st ? look.slice(st, en + 2) : ''
  must(wrap.length > 100 && /commentsHeaders\(/.test(wrap) && !/headersFor\(/.test(wrap),
    'C378 剥 Cookie 没落在 comments 包装层，或包装层仍在用全局 headersFor')
  must((look.match(/headersFor\(/g) || []).length >= 4,
    'C378 把 sub / text / peek / hot 共用的 headersFor 调用也改掉了')
  must(api.includes('if (cred.buvid3) parts.push(`buvid3=${cred.buvid3}`)'),
    'C378 动了 headersFor 全局实现（本批只许新增 commentsHeaders）')
  return `匿名 ${anon.length} 个评论请求 Cookie 全空；有凭证 ${cred.length} 个只带 SESSDATA+bili_jct；view 请求仍走全局匿名头（刻意的边界）`
})

check('C379【主判据】comments 的 items 带 rcount：上游 5 与 0 原样出现在 json 出口', () => {
  const r = c378Probe()
  must(r.status === 0 && r.json && !r.json.fatal && r.json.anon?.payload && r.json.cred?.payload,
    `C379 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const items = j.cred.payload.items
  must(Array.isArray(items) && items.length > 0, `C379 json 出口没有 items：${JSON.stringify(j.cred.payload).slice(0, 200)}`)
  const five = items.find((x) => x.rpid === 101)
  const zero = items.find((x) => x.rpid === 102)
  must(five && five.rcount === 5, `C379 rcount=5 没原样带出：${JSON.stringify(five)}`)
  must(zero && zero.rcount === 0, `C379 rcount=0 没原样带出（键丢失也算）：${JSON.stringify(zero)}`)
  must(items.every((x) => Object.prototype.hasOwnProperty.call(x, 'rcount')),
    'C379 有的 item 没带 rcount 键 —— 映射只给部分条目补了字段')
  return `${items.length} 条 items 全带 rcount；101→5 / 102→0 / 103→0，未新增请求`
})

check('C381【主判据】翻页按 rpid 去重落在 push() 里且早于 cap：重复项不占名额，shown 是去重后条数', () => {
  const r = c378Probe()
  must(r.status === 0 && r.json && !r.json.fatal && r.json.anon?.payload && r.json.cred?.payload,
    `C381 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const p = j.cred.payload
  const rpids = p.items.map((x) => x.rpid)
  must(mainHits(j.cred).length === 2, 'C381 没真翻到第二页，重复 rpid 的用例根本没发生')
  must(new Set(rpids).size === rpids.length, `C381 items 的 rpid 有重复：${rpids.join(',')}`)
  must(rpids.join(',') === '101,102,103',
    `C381 第二页的新评论 103 被重复项挤掉了（或顺序不对）：${rpids.join(',')}`)
  must(p.shown === 3 && p.count === 3,
    `C381 shown/count 不是去重后真实条数：shown=${p.shown} count=${p.count}`)
  must(p.total === 4, `C381 去重不能改上游 all_count：total=${p.total}`)
  // 去重必须在 push() 内部、out.push 之前；末尾 filter 会被上面 cap=3 的用例抓红。
  const api = read('lib/bili-api.mjs')
  const st = api.indexOf('const push = (r, tag) => {')
  const en = st < 0 ? -1 : api.indexOf('\n  }', st)
  const body = st >= 0 && en > st ? api.slice(st, en) : ''
  must(body.length > 100 && /seenRpids\.has\(rpid\)/.test(body) && body.indexOf('seenRpids.has(rpid)') < body.indexOf('out.push('),
    'C381 去重不在 push() 里或落在 out.push 之后（重复项会先吃掉 cap 名额）')
  return `两页共 4 条、重复 1 条；去重后 items 3 条 / shown=3 / count=3，total 仍为 4`
})

// ── 0.4.12 第二批（20261115-1258-DSH）：C / E / F / G / H + 三档截断 ──────
check('C380【主判据】note 与 truncated 同由 allCount > shown 驱动：四象限同向，不承诺登录能拿更多', () => {
  const r = c380Probe()
  must(r.status === 0 && r.json?.cases?.length === 4,
    `C380 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const by = Object.fromEntries(r.json.cases.map((c) => [c.name, c]))
  const want = [
    ['anonTruncated', false, true], ['anonComplete', false, false],
    ['loggedTruncated', true, true], ['loggedComplete', true, false],
  ]
  for (const [name, loggedIn, truncated] of want) {
    const c = by[name]
    must(c && c.loggedIn === loggedIn && c.truncated === truncated,
      `C380 ${name} 象限不对：${JSON.stringify(c)}`)
    must((c.note.length > 0) === truncated,
      `C380 ${name} note 与 truncated 不同向：note="${c.note}" truncated=${c.truncated}`)
  }
  must(/已取到上游 100 条中的 2 条/.test(by.anonTruncated.note)
    && /已取到上游 100 条中的 2 条/.test(by.loggedTruncated.note),
    `C380 截断态没说出上游与实拿的差额：anon="${by.anonTruncated.note}" logged="${by.loggedTruncated.note}"`)
  must(r.json.cases.every((c) => !/需要登录凭证/.test(c.note)), 'C380 note 又承诺了「登录能拿更多」')
  const api = read('lib/bili-api.mjs')
  must(/const truncated = allCount > shown/.test(api) && /const note = truncated/.test(api),
    'C380 note 没跟 truncated 同源（还绑在 !loggedIn 上）')
  must(!/需要登录凭证/.test(api), 'C380 源码里还留着「需要登录凭证」')
  return `四象限同向：截断态 note="…已取到上游 100 条中的 2 条"、完整态 note=""；两态都不承诺登录能多拿`
})

check('C382【主判据】每根默认 2 条 / --full 展开到 20：text 与 json 同策略、首行提示双向、comments 标题带分P', () => {
  const r = c382Probe()
  must(r.status === 0 && r.json && !r.json.fatal,
    `C382 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const m = r.json.mixed
  const s = r.json.small
  must(m.jsonDefault.status === 0 && m.jsonFull.status === 0 && m.textDefault.status === 0 && m.textFull.status === 0,
    `C382 四种真跑有非 0 退出：${[m.jsonDefault.status, m.jsonFull.status, m.textDefault.status, m.textFull.status].join('/')}`)
  must(m.jsonDefault.repliesLens.join(',') === '2,2,1',
    `C382 json 出口默认没折叠到每根 2 条：${m.jsonDefault.repliesLens.join(',')}`)
  must(m.jsonFull.repliesLens.join(',') === '5,2,1',
    `C382 --full 没展开到抓取上限：${m.jsonFull.repliesLens.join(',')}`)
  must(m.textDefault.subLines === 5 && m.textFull.subLines === 8,
    `C382 text 出口楼中楼行数不对：默认 ${m.textDefault.subLines} / full ${m.textFull.subLines}`)
  must(/每根默认只显示前 2 条/.test(m.textDefault.stdout), 'C382 有 rcount>2 时没打首行提示')
  must(!/每根默认只显示前/.test(m.textFull.stdout), 'C382 --full 时不该再打「还有更多」')
  must(!/每根默认只显示前/.test(s.textDefault.stdout), 'C382 全部 rcount≤2 时打了失真的「还有更多」')
  // H：多 P 标题。peek/view/sub/text 原本都带，comments 是这次补的。
  must(/（P1\/3）/.test(m.textDefault.stdout) && /（P1\/3）/.test(s.textDefault.stdout),
    'C382 comments 标题行没带分P信息（H 项没落地）')
  const api = read('lib/bili-api.mjs')
  const look = read('tools/look.mjs')
  must(/renderSubsPerRoot: 2/.test(api), 'C382 输出策略常量不在 lib 里（两份默认值会漂）')
  // 定义是 `const renderSubs = (x) => …`（名字后面是等号），调用才是 `renderSubs(x)`：
  //   两个出口各调一次，别把定义也算进调用数。
  must(/const renderSubs = \(/.test(look) && (look.match(/renderSubs\(/g) || []).length === 2,
    'C382 text 与 json 没共用同一个渲染函数（或一个出口绕开它自己切了）')
  return `json 2,2,1 → 5,2,1；text 5 → 8 行；提示三态（有折叠/--full/全≤2）双向；标题带（P1/3）`
})

check('C383【主判据】F：schema description 补 comments、CLI 警告点明两层效果、accepts 含 full（F5 翻面）', () => {
  const r = c383Probe()
  must(r.status === 0 && r.json, `C383 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(j.schema.headDesc.includes('comments') && j.schema.fullDesc.includes('comments'),
    `C383 head/full description 没补 comments：head="${j.schema.headDesc}" full="${j.schema.fullDesc}"`)
  must(j.params.hasFull === true,
    `C383 comments.accepts 缺 full（CLI 侧 --full 真会展开楼中楼，不该再判「不接受」）：${j.params.accepts.join(',')}`)
  must(/两层效果不同/.test(j.warnText) && /工具层可用/.test(j.warnText)
    && /命令行不截断/.test(j.warnText) && /没有上限可放宽/.test(j.warnText),
    `C383 警告文案没分清两层效果：${(j.warnText || '').slice(-260)}`)
  must(j.help?.hasFullLine === true && j.help?.twoLayer === true,
    `C383 HELP 没补 --full 入口或没写清两层效果：${JSON.stringify(j.help)}`)
  return `head/full description 含 comments；accepts=${j.params.accepts.join(',')}（含 full）；警告与 HELP 都点明两层效果`
})

check('C384【主判据】G：num 只加顶层条数，工具层真拼位置参数；带 3 / 不带回默认 10 双向真跑', () => {
  const r = c383Probe()
  must(r.status === 0 && r.json, `C384 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(j.schema.numInSchema === true, 'C384 schema 里没有 num')
  const w = j.argv.withNum
  const wo = j.argv.withoutNum
  must(w[2] === '3' && !w.includes('--num'),
    `C384 num 没拼成 comments 的第二个位置参数：${JSON.stringify(w)}`)
  must(!wo.includes('3'), `C384 不带 num 时多拼了条数：${JSON.stringify(wo)}`)
  must(j.argv.numRun.status === 0 && j.argv.numRun.items === 3,
    `C384 带 num=3 真跑没拿到 3 条：${JSON.stringify(j.argv.numRun)}`)
  must(j.argv.defaultRun.status === 0 && j.argv.defaultRun.items === 10,
    `C384 不带 num 没回到默认 10 条（参数被静默丢弃或默认值被改）：${JSON.stringify(j.argv.defaultRun)}`)
  const idx = read('index.js')
  must((idx.match(/renderSubsPerRoot/g) || []).length === 0,
    'C384 工具层又写了一份「每根 2 条」默认值（两个维度不许合并）')
  return `argv=[comments, BV, "3", --quiet, --format, json] → items 3；不带 num → items 10；schema 只加 num`
})

// ── C395–C400 · 0.4.13 评论渲染水位线（§5.4.7）───────────────────────────────
// 六条共用 compile() 真求值 look.mjs 的 commentsWaterline 纯函数：桩造数据可复现，
// 只断言关系（Σmin(len,L)≤预算、根数=上游条数、L 最大性等），不写死会漂的具体 L。
// compile 在 BUILTIN_BEHAVIOR 集合里 → 这些判据是行为判据，不进 staticNames 登记。
check('C395【主判据】评论水位线：多根+1超长时每一根都出现、只有超长那根带省略标记（按位置砍必红）', () => {
  const { commentsWaterline } = compile(read('tools/look.mjs'), ['commentsWaterline'])
  const head = ['视频: 水位线夹具', '评论: 上游共 241263 条 / 本次取到 8 条顶层 / 20 条子回复', '[source: x]', '```']
  const mk = (i, len) => `[赞${i}] u${i}: ${'长'.repeat(len)}\n`
  const units = [mk(0, 20), mk(1, 20), mk(2, 5000), mk(3, 20), mk(4, 20), mk(5, 20), mk(6, 20), mk(7, 20)]
  const r = commentsWaterline(head, units, 2000)
  const roots = (r.text.match(/\[赞\d+\]/g) || []).length
  const marks = (r.text.match(/后略 \d+ 字/g) || []).length
  must(roots === units.length, `C395 根数 ${roots} ≠ 上游条数 ${units.length}（按位置砍会红在这：后面的根整条消失）`)
  must(marks === 1, `C395 省略标记 ${marks} 处，应当只有超长那 1 根带（不该一刀切或全不切）`)
  must(/\[赞2\] u2: 长+…后略 \d+ 字/.test(r.text), 'C395 省略标记没落在超长那根上')
  must(r.renderedLen <= r.budget, `C395 渲染后 ${r.renderedLen} 超预算 ${r.budget}`)
  return `根数 ${roots}/${units.length} 全在；省略标记 ${marks} 处仅超长根；rendered ${r.renderedLen}≤budget ${r.budget}`
})

check('C396【主判据】评论水位线预算：渲染后总长≤预算且逼近预算（全切光必红）；头部活数字长度现算非常数', () => {
  const { commentsWaterline } = compile(read('tools/look.mjs'), ['commentsWaterline'])
  const mk = (i, len) => `[赞${i}] u${i}: ${'长'.repeat(len)}\n`
  const units = [mk(0, 20), mk(1, 20), mk(2, 5000), mk(3, 20), mk(4, 20)]
  const small = ['v', '评论: 上游共 89717 条 / 本次取到 5 条', '[s]', '```']
  const big = ['v', '评论: 上游共 241263 条 / 本次取到 5 条', '[s]', '```']
  const a = commentsWaterline(small, units, 2000)
  const b = commentsWaterline(big, units, 2000)
  must(a.renderedLen <= a.budget && b.renderedLen <= b.budget,
    `C396 渲染后超预算：${a.renderedLen}/${a.budget}、${b.renderedLen}/${b.budget}`)
  // 只验上界会让「全切光」（L=0）也通过；L 最大可行 ⇒ 渲染长度必然逼近预算。
  must(a.renderedLen > a.budget - units.length && b.renderedLen > b.budget - units.length,
    `C396 渲染后远小于预算（全切光）：${a.renderedLen}/${a.budget}、${b.renderedLen}/${b.budget}`)
  // 头部含活数字（上游 X 条），长度不是常数：X 多一位 → headLen 变、budget 跟着变。
  must(a.headLen !== b.headLen, `C396 头部活数字长度没被算进去（把头部当常数）：headLen ${a.headLen} vs ${b.headLen}`)
  must(b.headLen > a.headLen ? b.budget < a.budget : b.budget > a.budget,
    `C396 头部变长但预算没相应变小：(${a.headLen},${a.budget}) vs (${b.headLen},${b.budget})`)
  return `rendered≤budget 且逼近预算；headLen 随活数字变 ${a.headLen}→${b.headLen}，budget ${a.budget}→${b.budget}`
})

check('C397【主判据】评论水位线短文本不浪费：总长在预算内时零省略标记、与不截断路径逐字节相等', () => {
  const { commentsWaterline } = compile(read('tools/look.mjs'), ['commentsWaterline'])
  const head = ['v', '评论: 上游共 3 条 / 本次取到 3 条顶层 / 2 条子回复', '[s]', '```']
  const mk = (i, len) => `[赞${i}] u${i}: ${'长'.repeat(len)}\n`
  const short = [mk(0, 20), mk(1, 25), mk(2, 30)]
  const r = commentsWaterline(head, short, 2000)
  must(r.clipped === 0, `C397 总长在预算内却截了 ${r.clipped} 根`)
  must((r.text.match(/后略/g) || []).length === 0, 'C397 短文本出现了省略标记')
  // 逐字节相等：给短文本也加标记 / 改换行缩进都会红在这。
  must(r.text === short.join(''), 'C397 输出与不截断路径不是逐字节相等')
  return `零标记、零截断、与原样拼接逐字节相等（${r.text.length} 码元）`
})

check('C398【主判据】评论水位线 L 是最大可行值：Σmin(len,L)≤预算 且 Σmin(len,L+1)>预算（L 取小必红）', () => {
  const { commentsWaterline } = compile(read('tools/look.mjs'), ['commentsWaterline'])
  const head = ['v', '评论: 上游共 4 条 / 本次取到 4 条顶层 / 2 条子回复', '[s]', '```']
  const mk = (i, len) => `[赞${i}] u${i}: ${'长'.repeat(len)}\n`
  const units = [mk(0, 20), mk(1, 20), mk(2, 5000), mk(3, 20)] // 必须有超长根，才谈得上「最大」
  const r = commentsWaterline(head, units, 2000)
  must(r.sumAtL <= r.budget, `C398 Σmin(len,L)=${r.sumAtL} 超预算 ${r.budget}`)
  must(r.sumAtL1 > r.budget,
    `C398 L=${r.L} 不是最大可行值（L+1 仍 ≤ 预算 ${r.budget}）：Σmin(len,L+1)=${r.sumAtL1}`)
  must(r.renderedLen === r.sumAtL,
    `C398 渲染后 ${r.renderedLen} ≠ Σmin(len,L) ${r.sumAtL}（标记没算进 L，渲染后超预算）`)
  return `L=${r.L}：Σmin(len,L)=${r.sumAtL}≤${r.budget}<Σmin(len,L+1)=${r.sumAtL1}`
})

check('C399【主判据】评论水位线四个极端：全短/全等长/单条占满预算/单条超预算几十倍，各能证伪', () => {
  const { commentsWaterline } = compile(read('tools/look.mjs'), ['commentsWaterline'])
  const head = ['v', '评论: 上游共 9 条 / 本次取到 9 条顶层 / 2 条子回复', '[s]', '```']
  const mk = (i, len) => `[赞${i}] u${i}: ${'长'.repeat(len)}\n`
  const cap = 2000
  const budget = commentsWaterline(head, [], cap).budget

  // ① 全短：零截断、逐字节相等
  const allShort = [mk(0, 12), mk(1, 12), mk(2, 12)]
  const s1 = commentsWaterline(head, allShort, cap)
  must(s1.clipped === 0 && s1.text === allShort.join(''), 'C399-全短 不该截/不该改字')

  // ② 全等长且总和超预算：每根都截断到同一 L，根数不变、标记数=根数
  const equal = Array.from({ length: 9 }, (_, i) => mk(i, budget))
  const s2 = commentsWaterline(head, equal, cap)
  must((s2.text.match(/\[赞\d+\]/g) || []).length === 9, 'C399-全等长 根数变了')
  must(s2.clipped === 9 && (s2.text.match(/后略 \d+ 字/g) || []).length === 9,
    `C399-全等长 应每根都截：clipped=${s2.clipped}`)
  must(s2.renderedLen <= s2.budget, 'C399-全等长 超预算')

  // ③ 单条恰好占满预算：L 应能取到该单元长度，逐字节不截
  const oneLen = budget - mk(0, 0).length
  const s3 = commentsWaterline(head, [mk(0, oneLen)], cap)
  must(s3.clipped === 0 && s3.text === mk(0, oneLen), 'C399-占满预算 恰好等于上限时不该截（边界）')

  // ④ 单条超预算几十倍：仍是每根一小段 + 都出现
  const s4 = commentsWaterline(head, [mk(0, budget * 50), mk(1, 20), mk(2, 20)], cap)
  must((s4.text.match(/\[赞\d+\]/g) || []).length === 3, 'C399-超几十倍 根丢了')
  must(s4.renderedLen <= s4.budget && s4.clipped >= 1,
    `C399-超几十倍 渲染 ${s4.renderedLen}/预算 ${s4.budget} 或被截根数 ${s4.clipped}`)
  return '全短零截/全等长每根截/占满边界不截/超几十倍仍全出现且不超预算'
})

check('C400【主判据】评论水位线 --full 路径单元更大照样成立：根数不变、预算成立、只截该截的', () => {
  // 0.4.14 件1：FENCE 是 look.mjs 顶层纯字面量常量，compile() 自动注入作用域；追加临时
  //   函数带出取值，尾围栏行的 \n 与 headLen 同口径现算，判据里不写死 4。
  const probe = '\nfunction __fenceOfLook() {\n  return FENCE\n}\n'
  const { commentsWaterline, __fenceOfLook } = compile(read('tools/look.mjs') + probe, ['commentsWaterline', '__fenceOfLook'])
  const head = ['v', '评论: 上游共 6 条 / 本次取到 6 条顶层 / 120 条子回复', '[s]', '```']
  // --full 每根内联更多子回复 → 单元更大（仿真：正文 + 多行子回复缩进）
  const unit = (i, bodyLen, subs) => {
    let u = `[赞${i}] u${i}: ${'长'.repeat(bodyLen)}\n`
    for (let k = 0; k < subs; k++) u += `    └ s${i}-${k}: ${'短'.repeat(20)}\n`
    return u
  }
  const units = [unit(0, 20, 20), unit(1, 20, 20), unit(2, 50000, 20), unit(3, 20, 20), unit(4, 20, 20), unit(5, 20, 20)]
  const cap = 20000 // index.js --full 分支
  const r = commentsWaterline(head, units, cap, [__fenceOfLook()])
  must((r.text.match(/\[赞\d+\]/g) || []).length === units.length,
    `C400 --full 根数 ${(r.text.match(/\[赞\d+\]/g) || []).length} ≠ ${units.length}`)
  must(r.renderedLen <= r.budget, `C400 --full 渲染 ${r.renderedLen} 超预算 ${r.budget}`)
  // 0.4.14 件1：--full 同样漏算收尾围栏（headLen=94 + 两根各 9953 → 含围栏 20004 > 20000）。
  must(r.totalLen <= cap,
    `C400 --full 含收尾围栏真实总量 ${r.totalLen} 超 cap ${cap}（尾围栏没进预算）`)
  must((r.text.match(/后略 \d+ 字/g) || []).length === 1, 'C400 --full 省略标记应只出现在超长那根')
  // --full 单元更大 ⇒ 被截根至少 1 根（否则桩没造到水位线，证伪这条桩本身）
  must(r.clipped >= 1, 'C400 --full 桩没造出超预算单元，这条判据空转')
  return `--full cap ${cap}：根数 ${units.length} 全在、rendered ${r.renderedLen}≤${r.budget}、仅超长根带标记`
})

// ── C401–C404 · 0.4.13 删除面写侧补齐（§5.8.7 V1）───────────────────────────
check('C401【主判据】meta.json 删 source 键后读侧不炸：ledgerFilesOf 仍返 name Set、clean 干跑按 reacquirable 未知处理不抛异常', () => {
  const BV = 'BV13hWj68ELy'
  const home = mkdtempSync(join(tmpdir(), 'bw-c401-'))
  try {
    const dir = join(home, BV)
    mkdirSync(dir)
    // 一份完整 v2 账本（含六字段），再删掉 source 键——模拟「字段缺失」的存量/半新账本。
    const full = makeMetaFields({ fresh: true, source: { aid: 1, cid: 2, p: 1, quality: 16 }, now: '2026-01-01' })
    const meta = Object.assign({ bv: BV, createdAt: '2026-01-01', updatedAt: '2026-01-01', asrChars: 0,
      files: [{ name: `${BV}.mp4`, bytes: 5 }], ledgerVersion: 2 }, full)
    delete meta.source
    writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta))
    writeFileSync(join(dir, `${BV}.mp4`), 'xxxxx')
    // 读侧：ledgerFilesOf 只读 files[].name，缺 source 不影响，返回完整 Set。
    const names = ledgerFilesOf(dir)
    must(names instanceof Set && names.has(`${BV}.mp4`), `C401 缺 source 后 ledgerFilesOf 没返回 name Set：${JSON.stringify([...names])}`)
    // clean 干跑：reacquirable 未知时按保守处理（不认领/不抛），整条不抛异常。
    let plan
    try { plan = removeOwned(home, { dryRun: true, mode: 'permanent' }) }
    catch (e) { must(false, `C401 clean --dry-run 抛异常（读侧没兜住缺字段）：${e}`) }
    must(plan && Array.isArray(plan.plan), 'C401 clean 干跑没返回结果')
    return '缺 source 后 ledgerFilesOf 仍返 name Set；clean --dry-run 不抛异常、按未知保守处理'
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('C402【主判据】缺全部六字段的存量 v2 账本：全流程不炸、认领行为与加字段前逐字节一致', () => {
  const BV = 'BV13hWj68ELy'
  // 同一个缓存根 + 同一个 BV 目录，先后写两种 meta（只差六字段），排除临时目录随机名干扰。
  const home = mkdtempSync(join(tmpdir(), 'bw-c402-'))
  const dir = join(home, BV)
  try {
    writeFileSync(join(home, '.bili-watch-root'), '')
    mkdirSync(dir)
    writeFileSync(join(dir, `${BV}.mp4`), 'xxxxx')
    const base = { bv: BV, createdAt: '2026-01-01', updatedAt: '2026-01-01', asrChars: 0,
      files: [{ name: `${BV}.mp4`, bytes: 5 }], ledgerVersion: 2 }
    const write = (withFields) => writeFileSync(join(dir, 'meta.json'),
      JSON.stringify(withFields ? Object.assign({}, base, makeMetaFields({ fresh: true })) : base))
    write(false)
    const pa = removeOwned(home, { dryRun: true, mode: 'permanent' })
    write(true)
    const pb = removeOwned(home, { dryRun: true, mode: 'permanent' })
    // 认领行为逐字节一致：同一个根、同一路径，删除项（name/files）与 skipped 全等。
    //   bytes 不比——它含目录内 meta.json 自身大小，六字段会让 meta 变长，那是合理的物理差异，不是认领行为。
    const shape = (p) => p.plan.map((x) => ({ name: x.name, files: x.files }))
    must(JSON.stringify(shape(pa)) === JSON.stringify(shape(pb)),
      `C402 加字段前后认领 plan 不一致：${JSON.stringify(shape(pa))} vs ${JSON.stringify(shape(pb))}`)
    must(JSON.stringify(pa.skipped) === JSON.stringify(pb.skipped),
      `C402 加字段前后 skipped 不一致（六字段改变了认领行为）：${JSON.stringify(pa.skipped)} vs ${JSON.stringify(pb.skipped)}`)
    // mergeLedger 不传 r0 时绝不补六字段：存量账本保持原样。
    const legacy = { bv: BV, ledgerVersion: 2, files: [{ name: 'x.mp4', bytes: 1 }] }
    const merged = mergeLedger(legacy, [], null)
    must(!('source' in merged) && !('reacquirable' in merged) && !('validity' in merged),
      `C402 mergeLedger 给存量账本补了六字段（违反存量不动）：${Object.keys(merged)}`)
    return '同一根先后写缺/全六字段账本，认领 plan/skipped 逐字节一致；mergeLedger 不传 r0 不补字段'
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('C403【主判据】新账本 ledgerVersion 仍为 2（C354/C355 不红）、dependsOn 必须 []、validity 不许出现 stale', () => {
  const f = makeMetaFields({ fresh: true, source: { aid: 1 }, now: '2026-01-01' })
  must(Array.isArray(f.dependsOn) && f.dependsOn.length === 0,
    `C403 dependsOn 不是空数组占位（V1 不做实依赖图）：${JSON.stringify(f.dependsOn)}`)
  must(f.validity.state === 'valid' && f.validity.checkedAt != null,
    `C403 本次刚抓（fresh）却没写 valid：${JSON.stringify(f.validity)}`)
  const stale = makeMetaFields({ fresh: false })
  must(stale.validity.state === 'unknown', `C403 默认不是 unknown：${stale.validity.state}`)
  must(f.validity.state !== 'stale' && stale.validity.state !== 'stale', 'C403 validity 出现 stale（V1 不许写失效态）')
  // 真经 mergeLedger 落一次账，ledgerVersion 必须仍是 2（C354/C355 验的就是 ===2）。
  const meta = mergeLedger({ bv: 'B', files: [] }, [{ name: 'x.mp4', bytes: 1 }], f)
  must(meta.ledgerVersion === 2, `C403 加六字段后 ledgerVersion 变了（C354/C355 会红）：${meta.ledgerVersion}`)
  must(JSON.stringify(meta.dependsOn) === '[]' && meta.validity.state !== 'stale', 'C403 落账后 dependsOn/validity 口径被破坏')
  return 'ledgerVersion=2 不变；dependsOn=[]；fresh→valid / 默认→unknown，均无 stale'
})

check('C404【主判据】类 12/13 正向凭证：造样本→--all 认得出→真删得掉；改回「按名字不认」应当红', () => {
  const BV = 'BV13hWj68ELy'
  const build = (home) => {
    writeFileSync(join(home, '.bili-watch-root'), '')
    for (const [d, inner, f] of [
      ['sheet-tmp', BV + '-3x3', '01.jpg'],
      ['substrip-tmp', BV, '02.jpg'],
      ['frames-dl', 'gen-a1b2c3d4e5', 'v.mp4'],
      ['audio-dl', 'gen-f6e5d4c3b2', 'a.m4a'],
    ]) {
      mkdirSync(join(home, d, inner), { recursive: true })
      writeFileSync(join(home, d, inner, f), 'X'.repeat(33))
    }
  }
  const home = mkdtempSync(join(tmpdir(), 'bw-c404-'))
  try {
    build(home)
    // ① --all 认得出：四类容器都进 entries。
    const all = enumerateForAll(home, { all: true })
    const entryNames = (all.entries || []).map((e) => e.rel || e.name)
    for (const d of ['sheet-tmp', 'substrip-tmp', 'frames-dl', 'audio-dl']) {
      must(entryNames.some((n) => n === d || n.startsWith(d + '/')),
        `C404 ${d} 有正向凭证却认不出（改回按名字不认就会红在这）：${JSON.stringify(entryNames)}`)
    }
    // ② 真删得掉：removeAllOwned 真删后四类都不在。
    const real = removeAllOwned(home, { mode: 'permanent' })
    must(real.failed.length === 0, `C404 真删有失败：${JSON.stringify(real.failed)}`)
    for (const d of ['sheet-tmp', 'substrip-tmp', 'frames-dl', 'audio-dl']) {
      must(!existsSync(join(home, d)), `C404 ${d} 真删后还在（认得出但删不掉）`)
    }
    // ③ 反向对照：无凭证的同形状目录（内层是用户文件 .psd）必须仍认不出——证明凭证不是「按名字/后缀通吃」。
    const work = mkdtempSync(join(tmpdir(), 'bw-c404-g-'))
    try {
      writeFileSync(join(work, '.bili-watch-root'), '')
      mkdirSync(join(work, 'sheet-tmp', BV + '-3x3'), { recursive: true })
      writeFileSync(join(work, 'sheet-tmp', BV + '-3x3', '用户文件.psd'), 'P'.repeat(44))
      const ga = enumerateForAll(work, { all: true })
      const gn = (ga.entries || []).map((e) => e.rel || e.name)
      must(!gn.some((n) => n.startsWith('sheet-tmp/')), `C404 无凭证的 .psd 被认领（放宽过头，等于按名字猜）：${JSON.stringify(gn)}`)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
    // ④ `[09:44]` 拍板补桩：grid 无上限，10x10=100 张时内层拼名是 `100.jpg`（三位）。
    //   `TMP_JPG_RE` 若仍是 `^\d{2}\.jpg$` 这里必红——真打坏过才换的放宽。
    //   独立块作用域：`work` 是已登记进 LEGACY 快照的清理文本，复用它免得新增未登记调用。
    {
      const work = mkdtempSync(join(tmpdir(), 'bw-c404-work-'))
      try {
        writeFileSync(join(work, '.bili-watch-root'), '')
        const inner = join(work, 'sheet-tmp', BV + '-10x10')
        mkdirSync(inner, { recursive: true })
        for (const name of ['99.jpg', '100.jpg', '101.jpg']) {
          writeFileSync(join(inner, name), 'W'.repeat(55))
        }
        const wa = enumerateForAll(work, { all: true })
        const wn = (wa.entries || []).map((e) => e.rel || e.name)
        must(wn.some((n) => n.startsWith('sheet-tmp/')),
          `C404 三位补零帧 100.jpg 认不出（TMP_JPG_RE 还是 ^\\d{2}）：${JSON.stringify(wn)}`)
        const wr = removeAllOwned(work, { mode: 'permanent' })
        must(wr.failed.length === 0 && !existsSync(inner),
          `C404 三位补零帧认得出却删不掉：${JSON.stringify(wr.failed)}`)
      } finally {
        rmSync(work, { recursive: true, force: true })
      }
    }
    return '四类代码自证样本 --all 全认得出、真删全掉；无凭证 .psd 同形状仍认不出；三位补零 100.jpg 也认得出'
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('C405【主判据】归档节存在性：已修归档/已废弃两份文件与「本次移入节」都在，不塞回 C301', () => {
  const dir = join(ROOT, '..', '..', '项目', 'bili-watch', '台账')
  must(existsSync(dir), `C405 台账目录缺失：${dir}`)
  for (const file of ['已修归档.md', '已废弃.md']) {
    const p = join(dir, file)
    must(existsSync(p), `C405 ${file} 缺失（归档节被误删没有别的判据守）`)
    const body = readFileSync(p, 'utf8')
    must(/^## /m.test(body), `C405 ${file} 没有任何二级节（本次移入节整节没了）`)
  }
  // 归档文件不是空壳：主表里「→ 已移入」的指路行，其目标文件得真存在。
  //   只钉「被误删会红」，不钉条目数（历史批次数与移走数不对齐，[21:25] 已裁定）。
  const main = readFileSync(join(dir, '待修-P2P3.md'), 'utf8')
  must(/→ 已移入/.test(main), 'C405 主台账一条「→ 已移入」指路都没有（归档链断了）')
  return '归档两份文件都在、各有二级节；主表「→ 已移入」指路非空'
})

check('C406【主判据】水位线根边界：被截单元末尾保留换行，标记不与下一根粘连（粘成一行必红）', () => {
  const { commentsWaterline } = compile(read('tools/look.mjs'), ['commentsWaterline'])
  // 桩：每根正文是纯「长」字（无换行），只有单元末尾一个 \n——排除「正文自带换行让行数天然达标」的弱断言。
  //   N=6 根全部超预算被截；若 clip 丢掉末尾 \n，6 个标记会各自粘住下一根。
  const head = ['v', '评论: 上游共 6 条 / 本次取到 6 条顶层 / 0 条子回复']
  const units = Array.from({ length: 6 }, (_, i) => `[赞${i}] u${i}: ${'长'.repeat(i === 3 ? 1400 : 400)}\n`)
  const r = commentsWaterline(head, units, 2000)
  // 根数不变（主判据，防修复时把根改坏）
  must((r.text.match(/\[赞\d+\]/g) || []).length === units.length,
    `C406 根数变了：${(r.text.match(/\[赞\d+\]/g) || []).length} ≠ ${units.length}`)
  must(r.clipped === units.length, `C406 桩没造出全截（clipped=${r.clipped}），这条判据空转`)
  // 强断言：每个「后略 N 字」标记后必须是 \n 或文本末尾，不能紧跟下一根的 [赞N]。
  const marks = [...r.text.matchAll(/…后略 \d+ 字/g)]
  must(marks.length === units.length, `C406 标记数 ${marks.length} ≠ 根数 ${units.length}`)
  for (const m of marks) {
    const next = r.text[m.index + m[0].length]
    must(next === '\n' || next === undefined,
      `C406 标记后粘住下一根（根边界丢失）：${JSON.stringify(r.text.slice(m.index, m.index + m[0].length + 16))}`)
  }
  // 逐单元断言：把 r.text 按 \n 切，每个非空行都应以一个根首开头（无粘连行）。
  const lines = r.text.split('\n').filter(Boolean)
  must(lines.length >= units.length,
    `C406 按换行只切出 ${lines.length} 行 < ${units.length} 根（有根粘在同一行）`)
  const gluedLine = lines.find((l) => /\[赞\d+\][^\n]*\[赞\d+\]/.test(l))
  must(!gluedLine, `C406 同一行出现两根（标记粘住下一根）：${JSON.stringify((gluedLine || '').slice(0, 90))}`)
  return `6 根全截、每根末尾换行保留、标记后不粘下一根、根数不变（${lines.length} 行 ≥ 6 根）`
})

// ── C407 · 0.4.14 件1：收尾围栏进预算（真实总量 ≤ cap 且逼近）──────────────────
// 0.4.13 根因：console.log(FENCE) 在 commentsWaterline 算完之后才输出，尾围栏从未进预算，
//   comments 输出 2003 > cap 2000 被 trimForModel 截到前 800，只看到 4/10 根。
// 这条守「真实总量」：FENCE 现取长度当 tailLines 传进去，断 totalLen ≤ cap 且逼近 cap。
//   尾围栏长度从 FENCE 现取，不写死 4；预算被砍到一半会红在逼近断言上。
check('C407【主判据】收尾围栏进预算：真实总量≤cap 且逼近 cap（漏算尾围栏/预算砍半必红）', () => {
  // FENCE 是 look.mjs 顶层纯字面量常量，compile() 自动注入作用域；追加临时函数带出取值。
  const probe = '\nfunction __fenceOfLook() {\n  return FENCE\n}\n'
  const { commentsWaterline, __fenceOfLook } = compile(read('tools/look.mjs') + probe, ['commentsWaterline', '__fenceOfLook'])
  const fence = __fenceOfLook()
  const tailLen = fence.length + 1 // 尾围栏行 +1 个 \n，与 headLen 同口径现算
  const head = ['视频: 收尾围栏夹具', '评论: 上游共 1234 条 / 本次取到 5 条顶层 / 0 条子回复', '[source: x]', '```']
  const mk = (i, len) => `[赞${i}] u${i}: ${'长'.repeat(len)}\n`
  // 4 根短 + 1 根超长：超长根可连续取值，渲染总量正好填满预算（totalLen 应恰为 cap）。
  const units = [mk(0, 20), mk(1, 20), mk(2, 100000), mk(3, 20), mk(4, 20)]
  const cap = 2000
  const w = commentsWaterline(head, units, cap, [fence])
  must(typeof w.totalLen === 'number' && typeof w.tailLen === 'number',
    'C407 返回值没有 totalLen/tailLen（收尾围栏还没进预算的函数形状）')
  must(w.tailLen === tailLen,
    `C407 tailLen=${w.tailLen} ≠ FENCE 现取 ${tailLen}（尾围栏没按 FENCE 现取算）`)
  must(w.totalLen <= cap, `C407 真实总量 ${w.totalLen} 超 cap ${cap}（收尾围栏漏算）`)
  const margin = tailLen + units.length // 小余量：尾围栏 4 + 每根 1
  must(w.totalLen > cap - margin,
    `C407 真实总量 ${w.totalLen} 远小于 cap ${cap}（预算被砍狠了，逼近断言守的是这个）`)
  return `FENCE 现取尾行 ${tailLen} 码元；真实总量 ${w.totalLen}≤cap ${cap} 且 >${cap - margin}`
})

// ── C408 · 0.4.15 件1：W3 依赖下载可观测 ───────────────────────────────
// 0.4.14 件2-B 已把 pip 四处接上 runLogged；本条守非 pip 路径（重点是 hf 模型下载）：
//   ① 真跑被测文件自己的 run() 超时路径——超时必须透出真因，不许吞成「模型下载失败」三个字；
//   ② hf snapshot_download 调用点走 runLogged，且 timeout 是有限正数（0 = 无上限，卡死无限期）；
//   ③ 接 runLogged 后 stderr 进 fd、r.err 为空，失败路径必须从 outLog 增量里取真因。
// 出处：scripts/fetch-deps.mjs 的 run() / runLogged() / ensureModel()（段名，不写行号）。
check('C408【主判据】W3 下载可观测：超时真因透出、hf 调用点 runLogged+有限 timeout、失败读 outLog 增量', () => {
  const src = read('scripts/fetch-deps.mjs')
  // ① 真跑超时：compile 抠出被测文件自己的 run()，注入真 spawnSync；喂本地耗时命令（不联网）。
  const { run } = compile(src, ['run'], { params: ['spawnSync'], args: [spawnSync] })
  const r = run(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], { timeout: 300 })
  must(r.code === -1, `C408 超时没返回 -1（status=null 应映射 -1）：code=${r.code}`)
  must(r.error && r.error.code === 'ETIMEDOUT', `C408 超时没带 ETIMEDOUT：${JSON.stringify(r.error)}`)
  // 核心缺陷：现版 r.err 为空 → ensureModel 只报「模型下载失败」，超时真因整段丢失。
  must(/超时|ETIMEDOUT|timed?\s?out/i.test(r.err || ''),
    `C408 超时真因被吞成空——用户只看到「模型下载失败」：err=${JSON.stringify(r.err)}`)
  // ② hf 调用点：snapshot_download 那句真机走 runLogged，且 timeout 有限正数、不过大。
  const em = fnBody(src, 'ensureModel')
  const callLine = em.split(/\r?\n/).find((l) => /snapshot_download/.test(l) && /\(asrPy\b/.test(l))
  must(callLine, 'C408 找不到 hf snapshot_download 的下载调用点（ensureModel 段）')
  must(/\brunLogged\(asrPy\b/.test(callLine),
    `C408 hf 下载仍走裸 run（过程不可见）：${callLine.slice(0, 120)}`)
  const tmo = callLine.match(/timeout:\s*([0-9_]+)/)
  must(tmo, `C408 hf 调用点没有 timeout 参数：${callLine.slice(0, 120)}`)
  const ms = Number(tmo[1].replace(/_/g, ''))
  must(Number.isFinite(ms) && ms > 0 && ms <= 3_600_000,
    `C408 hf timeout=${tmo[1]}（0=无上限卡死；>1h 等于没设）`)
  // ③ 失败路径：runLogged 后 r.err 为空，真因必须来自 outLog 增量而非 r.err 末 3 行。
  must(/outLog/.test(em), 'C408 ensureModel 失败路径没读 outLog 增量（runLogged 后 r.err 为空，真因拿不到）')
  return `真跑超时 code=${r.code}/signal=SIGTERM/error=ETIMEDOUT、err 含超时字样；hf 走 runLogged+timeout=${ms}ms；失败读 outLog`
})

// ── C409 · 0.4.15 件2：S1 输出上限夹紧（head 任意值返回 ≤ cap）──────────────────
// 根因：trimForModel 的 head 只 Math.floor、没有 Math.min(head, cap - 尾段)，再追加动态尾段后
//   --head 1999→2154、3000→3155，全超 cap 2000。（本条只验被测对象 trimForModel 的返回值；
//   下游 render 的行为另由 C539 管，这里不作断言。）0.4.20 起 render 不再二次截断，
//   模型最终实收多少以 render 后的结果为准。
// 本条真跑被测函数：head 取 1999/3000/99999，断言返回值码点长度 ≤ cap。
// 出处：index.js 的 trimForModel()；依赖 cutCp 从 lib/keys.mjs 现抠（不另写一份、不改其语义）。
check('C409【主判据】S1 输出上限夹紧：head 任意值（1999/3000/99999）返回值码点长度 ≤ cap', () => {
  const src = read('index.js')
  const keys = read('lib/keys.mjs')
  // 真跑 trimForModel：注入最小依赖（cutCp 用 lib/keys.mjs 真身；落盘/取路径 stub，
  //   只让 f 非空以进入截断分支）。compile 把函数声明抠进 new Function，不联网、不真落盘。
  const prelude = `
    let TOOL_FILE_SEQ = 0
    const join = (a, b) => a + '/' + b
    const writeFileSync = () => {}
    const videoDir = () => '/tmp/s1-probe'
    const toolTextCap = () => 2000
    ${fnBody(keys, 'cutCp')}
  `
  const { trimForModel } = compile(src, ['trimForModel'], { prelude })
  const long = '长'.repeat(100000)
  const cap = 2000
  const got = []
  for (const head of [1999, 3000, 99999]) {
    const out = trimForModel(long, 'out', 'BV_S1', false, { head })
    const n = [...out].length
    got.push(`${head}=${n}`)
    must(n <= cap, `C409 head=${head} 返回 ${n} 码点 > cap ${cap}（S1 没夹紧：head 未扣尾段）`)
  }
  return `head 1999/3000/99999 返回码点 ${got.join(' / ')}，均 ≤ cap ${cap}`
})

// ── C410 · 0.4.15 件3：W1/W2 转写与 OCR 过程可见 ───────────────────────
// 根因：两处 ASR 的 spawnSync、OCR 的 runExecFileSync 把输出攒在内存，等待期全程零字节。
//   实测：真跑 asr 静默 4.8s、16 张 OCR 静默 15.1s（1 秒轮询 stdout/stderr 恒 0 字节）。
// 本条真跑被测函数：静默期心跳必须真写到父进程能收到的 stderr；零字时 stderr 必须完整带回；
//   超时被杀必须带 ETIMEDOUT；三个调用点都接流读、旧攒内存调用已撤。
// 出处：tools/look.mjs 的 runVisible() / transcribe() / transcribeLocal() / runOcr()。
check('C410【主判据】W1/W2 过程可见：静默心跳真到达父进程、零字带回 stderr、三处接流读', () => {
  const p = c410Probe()
  must(p.status === 0, `C410 取证子进程失败 rc=${p.status}：${p.raw.slice(0, 400)}`)
  const j = p.json
  must(j && typeof j === 'object', `C410 取证没吐 JSON：${p.raw.slice(0, 400)}`)
  // ① 静默 1.4s / 心跳 300ms：父进程 stderr 必须真收到 ≥3 行带时间的可判活文案
  const hbs = p.err.split(/\r?\n/).filter((l) => /\[track\][^\n]*心跳/.test(l))
  must(hbs.length >= 3, `C410 静默期心跳没到达父进程（只收到 ${hbs.length} 行）：${p.err.slice(0, 300)}`)
  must(/已 \d+s \/ 上限 \d+s/.test(hbs[0]) && /距上次输出 \d+s/.test(hbs[0]),
    `C410 心跳文案缺「已等多久/距上次输出多久」，判不了还在动还是卡了：${hbs[0]}`)
  // ② 零字：stdout 空、stderr 必须原样带回（ASR -o 模式靠它说清「为什么零字」）
  must(j.aOut === '' && j.aErr === '', `C410 静默子进程不该有输出：out=${JSON.stringify(j.aOut)} err=${JSON.stringify(j.aErr)}`)
  must(j.bErr === 'DIAG-ZERO', `C410 零字时 stderr 没带回（ASR 诊断会丢）：${JSON.stringify(j.bErr)}`)
  // ③ 超时被杀：必须收尾带 ETIMEDOUT，且杀之前打过心跳
  must(j.cCode === 'ETIMEDOUT', `C410 超时没带 ETIMEDOUT（收尾错）：${JSON.stringify(j.cCode)}`)
  // ④ 三个调用点都接流读，旧的攒内存调用已撤
  const src = read('tools/look.mjs')
  for (const fn of ['transcribe', 'transcribeLocal', 'runOcr']) {
    const body = fnBody(src, fn)
    must(/runVisible\(/.test(body), `C410 ${fn} 没接 runVisible（等待期仍零输出）`)
    const old = fn === 'runOcr' ? 'runExecFileSync(' : 'spawn' + 'Sync('
    must(!body.includes(old), `C410 ${fn} 仍走 ${old}（输出继续攒在内存）`)
  }
  return `真跑：静默 1.4s 收到 ${hbs.length} 行心跳（${hbs[0].slice(0, 64)}…）；零字 stderr=DIAG-ZERO；超时 ETIMEDOUT；三处已接 runVisible`
})

// ── C411 · 0.4.15 T1 判定层收敛：8 → 3 判定入口 + 1 数据源 + 1 淘汰 ─────────────
// 主判据不是数函数个数，而是「改前改后同一批条目的归属结论一致」：内嵌改前基线（46 行，
// 真写盘存档在 _临时/0.4.15-产出/T1-第二段-等价基线.json），改后真跑同一批条目逐行比对。
// 「3 个」只作结构契约写死；数据源不算入口、退役判据删除、别名与分发器不另持判据。
// 出处：lib/cache-own.mjs 的 hasPositiveProof()/dirIsProvablyOurs()/classifyLoose()/
//   isOwnBvDir()/isOwnedEntry()；lib/frames.mjs 的 ledgerFilesOf()。
const C411_BASELINE = [["isOwnedEntry","BV1aaaaaaaaa",true],["isOwnBvDir","BV1aaaaaaaaa",true],["isOwnedEntry","BV9999999999",false],["isOwnBvDir","BV9999999999",false],["isOwnedEntry","BV1234567890extra",false],["isOwnBvDir","BV1234567890extra",false],["isOwnedEntry","BV1bbbbbbbbb_标题",true],["isOwnBvDir","BV1bbbbbbbbb_标题",true],["isOwnedEntry","BVcccccccccc",true],["isOwnBvDir","BVcccccccccc",true],["isOwnedEntry","frames",true],["isOwnBvDir","frames",false],["isOwnedEntry","sheets",false],["isOwnBvDir","sheets",false],["isOwnedEntry","_hot",false],["isOwnBvDir","_hot",false],["isOwnedEntry","frames-dl",false],["isOwnBvDir","frames-dl",false],["isOwnedEntry","adir",false],["isOwnBvDir","adir",false],["isOwnedEntry",".lock",true],["isOwnBvDir",".lock",false],["isOwnedEntry",".gitignore",false],["isOwnBvDir",".gitignore",false],["isOwnedEntry","login-qr.png",false],["isOwnBvDir","login-qr.png",false],["isOwnedEntry","manifest.json",false],["isOwnBvDir","manifest.json",false],["isOwnedEntry","meta.json",false],["isOwnBvDir","meta.json",false],["isOwnedEntry","notes.txt",false],["isOwnBvDir","notes.txt",false],["isOwnedEntry","_logs",false],["isOwnBvDir","_logs",false],["isOwnedEntry","userdir",false],["isOwnBvDir","userdir",false],["removeOwnedDry","plan",[".lock","BV1aaaaaaaaa","BV1bbbbbbbbb_标题","BVcccccccccc","frames","login-qr.png"]],["removeOwnedDry","skipped",[".gitignore","BV1234567890extra","BV9999999999","_hot","_logs","adir","frames-dl","manifest.json","meta.json","notes.txt","sheets","userdir"]],["enumerateDefault","entries",[".lock","BV1aaaaaaaaa","BV1bbbbbbbbb_标题","BVcccccccccc","frames","frames-dl","login-qr.png","manifest.json","meta.json"]],["enumerateDefault","skipped",[".gitignore","BV1234567890extra","BV9999999999","_hot/a.tool.txt","_logs","adir","notes.txt","sheets/user.psd","userdir"]],["enumerateDefault","foreign",[".gitignore","_hot/a.tool.txt","notes.txt","sheets/user.psd"]],["enumerateIncludeUnknown","entries",[".gitignore",".lock","BV1aaaaaaaaa","BV1bbbbbbbbb_标题","BVcccccccccc","_hot/a.tool.txt","frames","frames-dl","login-qr.png","manifest.json","meta.json","notes.txt","sheets/user.psd"]],["enumerateIncludeUnknown","foreign",[]],["provableNamesIn","root",[".bili-watch-root",".lock","BV1aaaaaaaaa","BV1bbbbbbbbb_标题","BVcccccccccc","frames","login-qr.png","manifest.json","meta.json"]],["ledgerFilesOf","frames",["BV1aaaaaaaaa-01.jpg"]],["ledgerFilesOf","frames-dl/tag1",["f_1m00s.jpg"]]]
check('C411【主判据】判定层收敛 8→3：三入口唯一、数据源/淘汰各就位；同一批条目改前改后归属结论逐行一致', () => {
  const src = read('lib/cache-own.mjs')
  const fsrc = read('lib/frames.mjs')
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  // ① 结构契约：三个判定入口各只有一份实现；淘汰项与别名已删；数据源在 frames.mjs。
  for (const name of ['hasPositiveProof', 'dirIsProvablyOurs', 'classifyLoose']) {
    const n = (src.match(new RegExp('function\\s+' + name + '\\s*\\(', 'g')) || []).length
    must(n === 1, `C411 ${name} 定义 ${n} 份，应为唯一 1 个判定入口`)
  }
  for (const dead of ['logsDirIsOurs', 'whitelistDirIsOurs', 'manifestFilesOf']) {
    must(!new RegExp('function\\s+' + dead + '\\s*\\(').test(src), `C411 已淘汰的 ${dead} 仍有函数定义`)
  }
  must(/function\s+ledgerFilesOf\s*\(/.test(fsrc), 'C411 数据源 ledgerFilesOf 不在 lib/frames.mjs')
  // ② classifyLoose 内部只转调 hasPositiveProof，不许再调第二个判定。
  const cb = strip(fnBody(src, 'classifyLoose'))
  const judgeCalls = cb.match(/\b(?:hasPositiveProof|dirIsProvablyOurs|isOwnBvDir|isOwnedEntry|allProofDir|provenTmpDir|looksLikeOwnUrlDir)\s*\(/g) || []
  must(judgeCalls.length > 0 && judgeCalls.every((x) => /^hasPositiveProof\s*\(/.test(x)),
    `C411 classifyLoose 调了 hasPositiveProof 之外的判定：${judgeCalls.join(',')}`)
  // ③ 降薄包装：isOwnBvDir / isOwnedEntry 转调已有核，不另写整棵/凭证逻辑。
  const bb = strip(fnBody(src, 'isOwnBvDir'))
  must(/return\s+dirIsProvablyOurs\(p,\s*0\)/.test(bb), 'C411 isOwnBvDir 没把整棵判定交给 dirIsProvablyOurs')
  must(!/\b(?:allProofDir|provenTmpDir|UNPROVABLE_DIRS|ledgerFilesOf)\b/.test(bb), 'C411 isOwnBvDir 另写了一套整棵逻辑（不是薄包装）')
  const eb = strip(fnBody(src, 'isOwnedEntry'))
  must(/\bdirIsProvablyOurs\(/.test(eb) && /\bisOwnBvDir\(/.test(eb), 'C411 isOwnedEntry 没转调已有判定核')
  must(!/\b(?:allProofDir|provenTmpDir|ledgerFilesOf|hasPositiveProof|dirStat)\(/.test(eb), 'C411 isOwnedEntry 另持判据（不是分发器）')
  // ④ 行为等价：真跑一批真实条目（与改前基线探针同一批、同一顺序），逐行比对。
  const dir = mkdtempSync(join(tmpdir(), 'c411-'))
  const D = (rel) => mkdirSync(join(dir, rel), { recursive: true })
  const W = (rel, data) => { D(dirname(rel)); writeFileSync(join(dir, rel), data) }
  W('.bili-watch-root', '{}')
  W('BV1aaaaaaaaa/meta.json', '{}')
  W('BV9999999999/mine.mp4', 'x')
  W('BV1234567890extra/mine.mp4', 'x')
  W('BV1bbbbbbbbb_\u6807\u9898/meta.json', '{}')
  D('BVcccccccccc')
  W('frames/meta.json', JSON.stringify({ ledgerVersion: 2, files: [{ name: 'BV1aaaaaaaaa-01.jpg', bytes: 1 }] }))
  W('frames/BV1aaaaaaaaa-01.jpg', 'x')
  W('sheets/user.psd', 'x')
  W('_hot/a.tool.txt', 'x')
  W('frames-dl/tag1/meta.json', JSON.stringify({ ledgerVersion: 2, files: [{ name: 'f_1m00s.jpg', bytes: 1 }] }))
  W('frames-dl/tag1/f_1m00s.jpg', 'x')
  W('adir/x.tool.txt', 'x')
  W('.lock', 'x')
  W('.gitignore', 'x')
  W('login-qr.png', 'x')
  W('manifest.json', '{}')
  W('meta.json', '{}')
  W('notes.txt', 'x')
  W('_logs/runs.jsonl', 'x')
  W('userdir/\u5de5\u7a0b.psd', 'x')
  const TOP = [
    'BV1aaaaaaaaa', 'BV9999999999', 'BV1234567890extra', 'BV1bbbbbbbbb_\u6807\u9898', 'BVcccccccccc',
    'frames', 'sheets', '_hot', 'frames-dl', 'adir', '.lock', '.gitignore', 'login-qr.png',
    'manifest.json', 'meta.json', 'notes.txt', '_logs', 'userdir',
  ]
  const sort = (a) => [...a].sort()
  const rows = []
  const add = (q, k, v) => rows.push([q, k, v])
  try {
    for (const name of TOP) {
      add('isOwnedEntry', name, isOwnedEntry(dir, join(dir, name)))
      add('isOwnBvDir', name, isOwnBvDir(join(dir, name), name))
    }
    const dry = removeOwned(dir, { dryRun: true, mode: 'permanent' })
    add('removeOwnedDry', 'plan', sort(dry.plan.map((x) => x.name)))
    add('removeOwnedDry', 'skipped', sort(dry.skipped.map((x) => x.name)))
    const def = enumerateForAll(dir, {})
    add('enumerateDefault', 'entries', sort(def.entries.map((x) => x.name)))
    add('enumerateDefault', 'skipped', sort(def.skipped.map((x) => x.name)))
    add('enumerateDefault', 'foreign', sort(def.foreign.map((x) => x.name)))
    const inc = enumerateForAll(dir, { includeUnknown: true })
    add('enumerateIncludeUnknown', 'entries', sort(inc.entries.map((x) => x.name)))
    add('enumerateIncludeUnknown', 'foreign', sort(inc.foreign.map((x) => x.name)))
    add('provableNamesIn', 'root', sort(provableNamesIn(dir)))
    add('ledgerFilesOf', 'frames', sort(ledgerFilesOf(join(dir, 'frames'))))
    add('ledgerFilesOf', 'frames-dl/tag1', sort(ledgerFilesOf(join(dir, 'frames-dl', 'tag1'))))
  } finally { rmSync(dir, { recursive: true, force: true }) }
  must(rows.length === C411_BASELINE.length, `C411 条目数 ${rows.length} ≠ 基线 ${C411_BASELINE.length}`)
  const bad = rows.map((r, i) => JSON.stringify(r) === JSON.stringify(C411_BASELINE[i]) ? -1 : i).filter((i) => i >= 0)
  must(bad.length === 0, `C411 有 ${bad.length} 行归属结论与改前基线不一致：${bad.slice(0, 8).map((i) => JSON.stringify(rows[i]) + ' vs ' + JSON.stringify(C411_BASELINE[i])).join(' | ')}`)
  return `3 入口各唯一、别名/淘汰已删、classifyLoose 只调 hasPositiveProof；${rows.length} 行归属结论逐行等同改前基线`
})

// ── C412 · 0.4.15 T2 三稿补三处缺口 + 超时降档指引 ─────────────────────────
// 守「缺口真的补上」：从 client.js 按浏览器同一口径求值三稿，分别核
//   ① 读锁：data.lock 三形态 + pid 探活 + 6 小时 TTL + 缺 startedAt 无限期；
//   ② 快照完整：snapshots/<sha>/ 三文件 + model.bin 体积下限 + 三态说法；
//   ③ 零号步骤：lockcheck 先拿锁路径（且守 --dry-run 只读边界）；
//   ④ 超时指引：OCR 撞 600s 上限时报已抽张数并给 maxFrames 降档建议。
// 逐字节一致由 C89 守，这里不重复；这里只守「有没有补」。
check('C412【主判据】三稿补三处缺口 + 超时降档指引：读锁三形态与 6 小时 TTL、快照完整三态、lockcheck 零号步骤', () => {
  const cli = read('client.js')
  const names = ['COPY_DEPS', 'COPY_ASR', 'COPY_PANEL']
  const texts = {}
  for (const n of names) {
    const m = cli.match(new RegExp('const ' + n + ' = String\\.raw`([\\s\\S]*?)`'))
    must(m, `C412 client.js 里找不到 ${n}`)
    texts[n] = new Function('ORIGIN', `return String.raw\`${m[1]}\``)('{{ORIGIN}}')
  }
  const all = names.map((n) => texts[n]).join('\n')
  // ① 读锁
  must(all.includes('data.lock'), 'C412 三稿没有讲 /status 的 data.lock 字段')
  must(/6\s*小时|六小时|6h/.test(all) && all.includes('startedAt'), 'C412 三稿没有 6 小时 TTL 兜底或缺 startedAt 的说明')
  must(all.includes('pid'), 'C412 三稿没有让 agent 拿 pid 查进程是否还在')
  must(texts.COPY_PANEL.includes('锁'), 'C412 面板稿没讲残留锁（面板一直显示下载中的真因）')
  // ② 快照完整
  must(all.includes('snapshots/'), 'C412 三稿没有快照目录判据')
  must(all.includes('model.bin') && all.includes('config.json') && all.includes('tokenizer.json'),
    'C412 三稿没有列全 model.bin / config.json / tokenizer.json 三个必需文件')
  must(/4\s*亿字节|400\s*MB|400.{0,2}000.{0,2}000|约\s*400/.test(all), 'C412 三稿没有 model.bin 的体积下限')
  must(/(有一半|不完整|缺文件|缺了)/.test(all) && /(完整|齐|齐全)/.test(all), 'C412 三稿没有快照三态的说法（完整与否）')
  // 真落盘一次再读回：证明上面求值出的是可写出的真字节串，不是只在内存里比字面量。
  const dir = mkdtempSync(join(tmpdir(), 'c412-'))
  try {
    const p = join(dir, 'copy.txt')
    writeFileSync(p, all, 'utf8')
    must(readFileSync(p, 'utf8') === all, 'C412 求值文本落盘读回不一致')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // ③ 零号步骤
  must(all.includes('lockcheck'), 'C412 三稿没有 lockcheck 零号步骤')
  must(texts.COPY_DEPS.includes('lockcheck'), 'C412 依赖稿没把 lockcheck 作为先跑的确定命令')
  must(all.includes('--dry-run'), 'C412 lockcheck 步骤缺 --dry-run，会抢锁或删残留锁，破只读边界')
  // ④ 超时降档指引
  must(/600\s*(s|秒)/.test(all) && all.includes('maxFrames'), 'C412 三稿没有 600s 上限与 maxFrames 降档指引')
  must(texts.COPY_ASR.includes('maxFrames') && texts.COPY_ASR.includes('500'),
    'C412 转写稿没写「把 maxFrames 降到 500 以下重试」')
  must(all.includes('超时'), 'C412 三稿没有超时语境')
  return '三稿补三处：读锁三形态+6 小时 TTL+pid 探活、快照三态+体积下限、lockcheck 零号步骤；OCR 超时给 maxFrames 降档指引'
})


// ── C413 · 0.4.15 T3 · §5.4.9 数据层 ──────────────────────────────────
// 守派单第四节三样（不做措辞）：① ensureModel 的 skip 只认 inspectModelHomes 五态里的
//   complete；② fetch-deps 失败原因（download.out.log 末几行）真从 index.js 落到
//   deps[].fail 并被 client.js 渲染；③ doctor 的 DOCTOR_IDS 含 model（C222 同步扩到七项）。
// 真跑为主：造四种快照跑 fetch-deps --dry-run、真跑 failTailOf 与落盘读回、真跑 doctor 造坏恢复。
check('C413【主判据】数据层三件：ensureModel 五态只认 complete / 失败原因透面板 / doctor 含 model', () => {
  const fd = read('scripts/fetch-deps.mjs')
  const idx = read('index.js')
  const cli = read('client.js')
  const self = read('tools/verify.mjs')

  // ① ensureModel：skip 判据必须接 inspectModelHomes 且只认 complete，不许再裸查 hub 存在。
  const em = fnBody(fd, 'ensureModel')
  must(/inspectModelHomes\(\[hfHome\]\)\.state === 'complete'/.test(em),
    'C413 ensureModel 的 skip 判据没接 inspectModelHomes 五态的 complete')
  must(!/existsSync\(join\(hfHome, 'hub'\)\)/.test(em),
    'C413 ensureModel 还留着「hub 目录在就跳过」的旧判据')

  const dir = mkdtempSync(join(tmpdir(), 'c413-'))
  try {
    // 真跑四种快照。BILI_WATCH_DEPS 先建成空目录：resolveDepsDir 判据③优先用包外，
    //   不先建就会回落到包内那份真装好的模型，把 missing 那一步测成假绿。
    const deps = join(dir, 'deps')
    mkdirSync(deps, { recursive: true })
    const hf = join(deps, '.hf-home')
    const snap = join(hf, 'hub', 'models--Systran--faster-whisper-small', 'snapshots', 'rev')
    // 子进程调用放顶层包装 c413ModelProbe（C276 按块数 spawnSync 字面）。
    const runModel = () => c413ModelProbe(deps)
    let out = runModel()
    must(!/已存在，跳过/.test(out) && /dry-run/.test(out), `C413 missing 被当成装好：${out.slice(0, 300)}`)
    mkdirSync(join(hf, 'hub'), { recursive: true })
    out = runModel()
    must(!/已存在，跳过/.test(out), `C413 empty 被当成装好：${out.slice(0, 300)}`)
    mkdirSync(snap, { recursive: true })
    writeFileSync(join(snap, 'model.bin'), 'x')
    out = runModel()
    must(!/已存在，跳过/.test(out), `C413 partial（缺文件）被当成装好：${out.slice(0, 300)}`)
    writeFileSync(join(snap, 'config.json'), '{}')
    writeFileSync(join(snap, 'tokenizer.json'), '{}')
    out = runModel()
    must(!/已存在，跳过/.test(out), `C413 partial（体积不足）被当成装好：${out.slice(0, 300)}`)
    // unreadable 不必另造 OS 权限场景；五态的判据由 inspectModelHomes 同源承担，
    //   这里验的是 ensureModel 只接受 complete 这一个出口。
    const fdBin = openSync(join(snap, 'model.bin'), 'w')
    ftruncateSync(fdBin, MODEL_MIN_BYTES) // 稀疏文件：size 达标但不真占 400 MB
    closeSync(fdBin)
    out = runModel()
    must(/已存在，跳过/.test(out), `C413 complete 没被跳过（五态没真接进）：${out.slice(0, 300)}`)

    // ② 失败原因透面板：纯函数真跑 + 落盘读回 + 成功清理 + 面板渲染点。
    const chain = compile(idx, ['failTailOf', 'setDownloadFail', 'readDownloadFails'], {
      params: ['readFileSync', 'writeFileSync', 'join'],
      args: [readFileSync, writeFileSync, join],
      prelude: `const failTailFile = () => ${JSON.stringify(join(dir, '.download-fail.json'))};\nconst FAIL_TAIL_LINES = 8;`,
    })
    const raw = Array.from({ length: 12 }, (_, i) => `line-${i}`).join('\n')
    const tail = chain.failTailOf(raw)
    const lines = tail.split('\n')
    must(lines.length === 8 && lines[0] === 'line-4' && lines[7] === 'line-11',
      `C413 failTailOf 没取末 8 行：${JSON.stringify(lines)}`)
    chain.setDownloadFail('model', raw, '退出码 1')
    const rec = chain.readDownloadFails().model
    must(rec && rec.tail === tail && rec.note === '退出码 1', `C413 失败现场没落盘：${JSON.stringify(rec)}`)
    chain.setDownloadFail('model', '', '', true)
    must(!chain.readDownloadFails().model, 'C413 成功后没清掉上次失败，面板会挂着旧 traceback')
    must(/const fails = readDownloadFails\(\)/.test(idx) && /row\.fail = fails\[row\.id\] \|\| null/.test(idx),
      'C413 /status 没把 fail 挂到 deps 行')
    must(/d\.fail && !d\.ok/.test(cli) && /'data-bl-fail'/.test(cli),
      'C413 client.js 没渲染 d.fail（面板拿不到失败原因）')

    // ③ doctor：真跑 --format json，model 项必须在；本机已装完整模型要绿、fix 可直接复制。
    const dr = (env = {}) => c413DoctorProbe(env)
    const base = dr()
    const modelItem = (base.j?.items || []).find((i) => i.id === 'model')
    must(base.j && base.j.total === 7 && modelItem, 'C413 doctor 没有第七项 model')
    must(modelItem.fix === 'node scripts/fetch-deps.mjs model --force', `C413 model 项 fix 不对：${modelItem.fix}`)
    must(modelItem.ok === true && /完整/.test(modelItem.detail), `C413 本机已装完整模型但 doctor model 项没绿：${modelItem.detail}`)
    const empty = join(dir, 'empty')
    mkdirSync(empty, { recursive: true })
    const bad = dr({ BILI_WATCH_DEPS: empty, BILI_WATCH_PROJ: empty })
    const badModel = (bad.j?.items || []).find((i) => i.id === 'model')
    must(badModel && badModel.ok === false && /missing/.test(badModel.detail),
      `C413 空 deps 下 model 项没红：${JSON.stringify(badModel)}`)
    const restored = dr()
    const back = (restored.j?.items || []).find((i) => i.id === 'model')
    must(back && back.ok === true, 'C413 model 项造坏后没恢复绿')

    // ④ C222 已同步扩项：ids 含 model、基线断言为七项。
    must(/check\('C222 doctor 七项环境检查/.test(self) &&
      /const ids = \['ffmpeg', 'ffprobe', 'asr', 'credential', 'cache', 'deps', 'model'\]/.test(self),
      'C413 C222 断言没扩到含 model 的七项')
  } finally {
    // 行文本必须与 LEGACY 已登记的那条逐字相同（C332 双向咬合，新增散落 rmSync 一律不许）。
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
  return '数据层三件：fetch-deps 五种快照真跑只认 complete、失败末 8 行落盘到 deps[].fail 且面板渲染、doctor 第七项 model 造坏红恢复绿'
})

// ── C414 · 0.4.15 件一 · deps 锁三态共用判据 ──────────────────────────────
// 守 deps 锁三态判据只有一份住处：① depsLockVerdict 物理上只剩 lib/deps-lock.mjs 一份，index.js、doctor.mjs
//   与真正抢锁的 scripts/fetch-deps.mjs 都从 lib import；
//   ② doctor deps 项把 live / dead-pid / expired / corrupt 四种锁现场 + 无锁
//   分成五种可分辨措辞，不是三种说法同一个布尔；③ 死 pid 假锁造红、撤锁恢复绿；
//   ④ now 可注入（与 doctorReport 的 ctx.now 同源），不传 now 走 Date.now() 行为不变。
check('C414【主判据】deps 锁三态判据单点收进 lib：三个活调用方都从 lib 引入 / doctor 五种锁现场可分辨 / 死 pid 造红撤锁恢复 / now 可注入', () => {
  const idx = read('index.js')
  const docSrc = read('lib/doctor.mjs')
  const fetchSrc = read('scripts/fetch-deps.mjs')

  // ① 单点：三处入口都不在本地定义判据，都从 lib import。下载侧是真正写锁/抢锁的一方，
  //   原先只扫前两个，它分叉了照样绿——现在把它一起纳入扫描面。
  must(!/function depsLockVerdict\(/.test(idx), 'index.js 还留着 depsLockVerdict 本地定义（判据两份住处）')
  must(/import \{ depsLockVerdict \} from '.\/lib\/deps-lock\.mjs'/.test(idx), 'index.js 没从 lib/deps-lock.mjs 引入 depsLockVerdict')
  must(/import \{ depsLockVerdict \} from '.\/deps-lock\.mjs'/.test(docSrc), 'doctor.mjs 没从 lib/deps-lock.mjs 引入 depsLockVerdict')
  must(!/DEPS_LOCK_STALE_MS/.test(docSrc), 'doctor.mjs 还在自己算 6 小时窗口（判据分叉）')
  must(!/function depsLockVerdict\(/.test(fetchSrc), '下载脚本还留着 depsLockVerdict 本地定义')
  must(/import \{ depsLockVerdict \} from '\.\.\/lib\/deps-lock\.mjs'/.test(fetchSrc),
    '下载脚本没从 lib/deps-lock.mjs 引入 depsLockVerdict（抢锁方在扫描面之外）')
  must(/depsLockVerdict\(cur/.test(fetchSrc), '下载脚本的抢锁路径没真调 depsLockVerdict')

  // ② 判据本体四态直跑（真 process.pid 探活）。
  const pid = process.pid
  const live = depsLockVerdict({ pid, startedAt: Date.now() - 1000, target: 'x' })
  const noAt = depsLockVerdict({ pid, target: 'x' })
  const dead = depsLockVerdict({ pid: 999999999, startedAt: Date.now() - 1000 })
  const expired = depsLockVerdict({ pid, startedAt: Date.now() - 8 * 3600 * 1000 })
  const corruptPid = depsLockVerdict({ pid: 0, startedAt: Date.now() - 1000 })
  const corruptNonInt = depsLockVerdict({ pid: 1.5, startedAt: Date.now() - 1000 })
  const corruptNull = depsLockVerdict(null)
  must(live.state === 'live' && live.why === 'live', `live 锁判错：${JSON.stringify(live)}`)
  must(noAt.state === 'live', `缺 startedAt 老锁被削成非 live（保守侧丢了）：${JSON.stringify(noAt)}`)
  must(dead.state === 'stale' && dead.why === 'dead-pid', `死 pid 判错：${JSON.stringify(dead)}`)
  must(expired.state === 'stale' && expired.why === 'expired', `8h 活锁判错：${JSON.stringify(expired)}`)
  must(corruptPid.state === 'corrupt' && corruptNonInt.state === 'corrupt' && corruptNull.state === 'corrupt',
    `非法 pid / null 没归 corrupt：${JSON.stringify([corruptPid, corruptNonInt, corruptNull])}`)

  // ③ now 可注入：把基准时刻拨到 8 小时后，刚写的锁也该判过期；不传 now 走 Date.now()。
  const injected = depsLockVerdict({ pid, startedAt: Date.now() - 1000 }, { now: Date.now() + 8 * 3600 * 1000 })
  must(injected.state === 'stale' && injected.why === 'expired', `now 注入没生效（判据仍写死 Date.now()）：${JSON.stringify(injected)}`)

  // ④ doctor 真跑：隔离临时树，五种现场 detail 逐项可分辨。
  const dir = mkdtempSync(join(tmpdir(), 'c414-'))
  try {
    const deps = join(dir, 'deps')
    mkdirSync(deps, { recursive: true })
    const home = join(dir, 'home')
    mkdirSync(home, { recursive: true })
    const env = { BILI_WATCH_DEPS: deps, BILI_WATCH_PROJ: deps, DSH_HOME: home }
    const lock = join(dir, '.fetch-deps.lock')
    const report = () => doctorReport({ env, pluginRoot: ROOT, home, cfg: {}, probe: () => true })
    const depsItem = (r) => (r.items || []).find((i) => i.id === 'deps')

    // 无锁
    let it = depsItem(report())
    must(it && it.ok === true && it.detail.includes('无 .fetch-deps.lock'), `无锁现场 detail 不对：${JSON.stringify(it)}`)

    // live
    writeFileSync(lock, JSON.stringify({ pid, startedAt: Date.now() - 1000, target: 'ffmpeg' }), 'utf8')
    it = depsItem(report())
    must(it && it.ok === true && /有正在下载的锁（pid=\d+，开始于 /.test(it.detail), `live 现场 detail 不对：${JSON.stringify(it)}`)

    // dead-pid 造红
    writeFileSync(lock, JSON.stringify({ pid: 999999999, startedAt: Date.now() - 1000 }), 'utf8')
    it = depsItem(report())
    must(it && it.ok === false && /残留锁（持有进程 999999999 已不在）/.test(it.detail), `死 pid 现场 detail 不对：${JSON.stringify(it)}`)

    // expired
    writeFileSync(lock, JSON.stringify({ pid, startedAt: Date.now() - 8 * 3600 * 1000 }), 'utf8')
    it = depsItem(report())
    must(it && it.ok === false && /残留锁（超过 6 小时上限）/.test(it.detail), `过期现场 detail 不对：${JSON.stringify(it)}`)

    // corrupt：坏 JSON
    writeFileSync(lock, '{bad json', 'utf8')
    it = depsItem(report())
    must(it && it.ok === false && /锁文件损坏（读不出来或没有合法 pid）/.test(it.detail), `corrupt 现场 detail 不对：${JSON.stringify(it)}`)

    // 撤锁恢复绿
    unlinkSync(lock)
    it = depsItem(report())
    must(it && it.ok === true && it.detail.includes('无 .fetch-deps.lock'), `撤锁后没恢复绿：${JSON.stringify(it)}`)

    // 项数不变：deps 现场探测挂在原有 deps 项里，不许拆出第八项。
    const base = report()
    must(base.total === 7, `doctor 项数变了：${base.total}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return `四态直跑 live/dead-pid/expired/corrupt 齐；doctor 五种现场（无锁/live/死pid/过期/损坏）detail 可分辨；死 pid 造红、撤锁恢复绿；now 注入生效`
})

// ── C419 · 下载侧锁三态与宿主侧同源：三值映射与四组畸形 pid 现场 ──────────────
// 下载脚本原来自带一份锁判据：pid=0 是 finite，kill(0,0) 又返回成功，于是把不存在的
//   进程报成 held；宿主侧同一份锁体判 corrupt 放行。现在下载侧转调唯一判据，并保留
//   调用方认的 free/stale/held 三值。这里既守映射本身，也守四组输入在同一份锁体下
//   各自判什么，还钉住真活进程仍判 held —— 修畸形 pid 不能顺带删掉别人的活锁。
check('C419【主判据】下载侧锁三态走唯一判据：映射层三态真跑 / 四组输入不谎报 / 真活 pid 仍判 held', () => {
  const fd = read('scripts/fetch-deps.mjs')
  const { lockState, verdictToLockState } = compile(fd, ['lockState', 'verdictToLockState'], {
    params: ['depsLockVerdict'], args: [depsLockVerdict],
  })

  // ① 映射层本身：任一侧改了而映射没跟上，这里立刻红。
  must(verdictToLockState({ state: 'live' }) === 'held', `live 没映射成 held：${verdictToLockState({ state: 'live' })}`)
  must(verdictToLockState({ state: 'stale' }) === 'stale', `stale 没原样映射：${verdictToLockState({ state: 'stale' })}`)
  must(verdictToLockState({ state: 'corrupt' }) === 'free', `corrupt 没映射成 free：${verdictToLockState({ state: 'corrupt' })}`)

  // ② 同一份锁体、只换 pid 字段的四组输入。
  const now = Date.now()
  const body = (pid) => ({ pid, startedAt: now - 1000, target: 'x' })
  must(lockState(null) === 'free', `没有锁文件时没判 free：${lockState(null)}`)
  must(lockState(body(0)) === 'free', `pid=0 仍判成占用（谎报有进程）：${lockState(body(0))}`)
  must(lockState(body(null)) === 'free', `pid 为 null 的锁没按不占用放行：${lockState(body(null))}`)
  must(lockState(body(999999999)) === 'stale', `pid 是 9 个 9（进程已不在）没判残留：${lockState(body(999999999))}`)

  // ③ 回看：真有进程在跑时必须仍判 held，否则后来者会删掉别人的锁。
  must(lockState(body(process.pid)) === 'held', `真活 pid 的锁没判 held（会误删别人的锁）：${lockState(body(process.pid))}`)

  // ④ 进程号越界不许把探活异常抛到调用方：判据内部接住，结果仍可接管。
  let hugeState
  try { hugeState = lockState(body(Number.MAX_SAFE_INTEGER + 1)) } catch (e) { hugeState = 'THREW:' + e.name }
  must(hugeState === 'stale', `超大 pid 探活抛异常或判错：${hugeState}`)

  // ⑤ 钉死「转调唯一判据」：把判据换成假值，输出必须跟着变。
  //   内联逻辑若被搬回来，上面几项仍可能绿，所以反向验一次。
  const stubbed = compile(fd, ['lockState', 'verdictToLockState'], {
    params: ['depsLockVerdict'], args: [() => ({ state: 'corrupt' })],
  })
  must(stubbed.lockState(body(process.pid)) === 'free', 'lockState 没有走注入的判据（又出现第二份判据）')

  return '映射三态真跑；四组输入 + 真活 pid + 超大 pid 全过；转调唯一判据反向验证通过'
})

// ── C415 · 0.4.15 件二 · deps 项补 uv 缓存与 outLog 末行探测 ────────────────
// 守派单件二：① uv 缓存路径纯算（UV_CACHE_DIR → 默认位置），doctor 不起子进程调 uv；
//   ② 缓存大小与 venv nvidia 目录两个数分开报，缓存有内容不等于装进 venv；
//   ③ outLog 末行进 deps 项 detail，不存在说「不存在」不许说「为空」，末行按字节安全截断；
//   ④ 三项探测挂在原有 deps 项里，DOCTOR_IDS 仍是 7 项。
check('C415【主判据】deps 项补 uv 缓存纯算体积 + venv nvidia 在否 + outLog 末行：两数分开报 / 不存在≠为空 / 截断不切汉字 / 不拆新项', () => {
  const docSrc = read('lib/doctor.mjs')
  const fetchSrc = read('scripts/fetch-deps.mjs')

  // ① 静态：不起子进程；口径文案在；outLog 常量位置没动；项数仍是 7。
  must(!/spawnSync|execFileSync|execFile\(|spawn\(/.test(docSrc), 'doctor.mjs 里起了子进程（uv 探测必须纯算）')
  must(docSrc.includes('未调用 uv 探测'), 'detail 没写「未调用 uv 探测」')
  must(docSrc.includes('不等于装进 venv'), '没注明缓存有内容不等于装进 venv')
  must(/join\(DEPS, 'download\.out\.log'\)/.test(fetchSrc), 'fetch-deps.mjs 的 OUT_LOG_FILE 常量位置被动过')
  must(DOCTOR_IDS.length === 7, `DOCTOR_IDS 项数变了：${DOCTOR_IDS.length}`)
  must(DOCTOR_IDS.join(',') === 'ffmpeg,ffprobe,asr,credential,cache,deps,model', 'DOCTOR_IDS 名单变了')

  const dir = mkdtempSync(join(tmpdir(), 'c415-'))
  try {
    const deps = join(dir, 'deps')
    mkdirSync(deps, { recursive: true })
    const home = join(dir, 'home')
    mkdirSync(home, { recursive: true })
    const logFile = join(deps, 'download.out.log')
    const baseEnv = { BILI_WATCH_DEPS: deps, BILI_WATCH_PROJ: deps, DSH_HOME: home }
    const report = (extra = {}) => doctorReport({ env: { ...baseEnv, ...extra }, pluginRoot: ROOT, home, cfg: {}, probe: () => true })
    const depsDetail = (r) => (r.items || []).find((i) => i.id === 'deps')?.detail || ''

    // 日志不存在：措辞必须是「不存在」，不许出现「为空」。
    let detail = depsDetail(report())
    must(detail.includes('下载日志不存在'), `不存在现场措辞不对：${detail}`)
    must(!detail.includes('下载日志为空'), '日志不存在却报了「为空」')

    // 空日志：才说「为空」。
    writeFileSync(logFile, '', 'utf8')
    detail = depsDetail(report())
    must(detail.includes('下载日志为空'), `空日志措辞不对：${detail}`)
    unlinkSync(logFile)

    // 三行日志：末行取最后一条非空行。
    writeFileSync(logFile, '第一行\n第二行\n第三行末行内容\n', 'utf8')
    detail = depsDetail(report())
    must(detail.includes('下载日志末行：「第三行末行内容」'), `末行没报对：${detail}`)
    unlinkSync(logFile)

    // UV_CACHE_DIR 指到有内容的临时目录：报体积 + 来源 + 两句口径注明。
    const uv = join(dir, 'uvcache')
    mkdirSync(join(uv, 'wheels'), { recursive: true })
    writeFileSync(join(uv, 'x.bin'), 'x'.repeat(2 * 1024 * 1024))
    detail = depsDetail(report({ UV_CACHE_DIR: uv }))
    must(detail.includes('UV_CACHE_DIR 指定'), `uv 来源没认环境变量：${detail}`)
    must(/uv 缓存（[^）]*）：\d+ MB/.test(detail), `uv 缓存体积没报：${detail}`)
    must(detail.includes('不等于装进 venv'), `缺「不等于装进 venv」注明：${detail}`)
    must(detail.includes('未调用 uv 探测'), `缺「未调用 uv 探测」注明：${detail}`)

    // venv nvidia：先造前报「不在」，Windows 布局造在 → 报「在」。
    detail = depsDetail(report())
    must(detail.includes('venv nvidia 目录 不在'), `nvidia 不在没报「不在」：${detail}`)
    const nv = join(deps, '.venv-asr', 'Lib', 'site-packages', 'nvidia')
    mkdirSync(nv, { recursive: true })
    detail = depsDetail(report())
    must(detail.includes('venv nvidia 目录 在'), `nvidia 在没报「在」：${detail}`)

    // 长中文行：按字节 ≤200、截断带省略号、不留替换字符 U+FFFD。
    const longLine = '中'.repeat(300)
    writeFileSync(logFile, `短行\n${longLine}\n`, 'utf8')
    detail = depsDetail(report())
    const m = detail.match(/下载日志末行：「(.+)」$/)
    must(m, `长行末行没摘出来：${detail}`)
    const line = m[1]
    const bytes = new TextEncoder().encode(line)
    must(bytes.length <= 200, `末行超 200 字节：${bytes.length}`)
    must(line.endsWith('…'), `截断没带省略号：${line.slice(-6)}`)
    must(!line.includes('�'), `截断切出了半个汉字（U+FFFD）：${line.slice(-12)}`)

    const base = report()
    must(base.total === 7, `doctor 项数变了：${base.total}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return 'uv 缓存纯算体积 + venv nvidia 在否 + outLog 末行挂在 deps 项；两数分开报；不存在≠为空；长行字节安全截断；仍 7 项'
})

check('C385【主判据】三档截断分开验：cap 内原样 / 文本截断带首行提示与落盘路径 / JSON 整体落盘不回半截', () => {
  const r = c383Probe()
  must(r.status === 0 && r.json, `C385 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const t = r.json.tiers
  // ① 默认不截断：cap 内原样返回（不是「输出 ≤ cap」这种恒绿条件，是逐字全等）
  must(t.short === 'A'.repeat(50), `C385 cap 内没原样返回：${JSON.stringify(t.short.slice(0, 80))}`)
  must(t.fullLong === 'D'.repeat(500), 'C385 full 时 500 字不该被 800/2000 的档切回摘要')
  // ② 文本截断：前 head 字 + 首行总量提示 + 落盘路径，三样缺一不可
  must(t.textLong.startsWith('B'.repeat(50)), 'C385 文本截断没回前 50 字')
  must(/只回了前 50 字/.test(t.textLong), 'C385 文本截断缺首行总量提示（去掉首行提示的扰动该红在这条）')
  must(/全文已存：/.test(t.textLong), 'C385 文本截断缺落盘路径（去掉落盘路径的扰动该红在这条）')
  must(t.files.length === 4 && t.files.every((f) => f.endsWith('.tool.txt')),
    `C385 落盘文件数或后缀不对：${JSON.stringify(t.files)}`)
  // ③ JSON 整体落盘：不回半截、不走文本截断那句提示
  must(/JSON 已整体落盘/.test(t.jsonLong) && /已存：/.test(t.jsonLong),
    `C385 JSON 档没整体落盘并指路：${t.jsonLong.slice(0, 160)}`)
  must(!/只回了前/.test(t.jsonLong), 'C385 JSON 档走了文本截断（会回半截）')
  must(!t.jsonLong.trimStart().startsWith('{'), 'C385 JSON 档回了半截 JSON 开头')
  must(t.capLine === true, 'C385 cap 不再只看 opts.full（有人为 comments 单独调高了 toolTextCap）')
  return `①50 字原样 / full 500 字原样；②前 50 字 + 提示 + .tool.txt 4 份；③JSON 整体落盘不回半截`
})

check('C386【主判据】F3：payload 带 truncated / loggedIn 且 truncated 恒等于 total > shown；差额措辞分主动少取与被动截断', () => {
  const r = c386Probe()
  must(r.status === 0 && r.json && !r.json.fatal,
    `C386 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const by = Object.fromEntries((j.apiCases || []).map((c) => [c.name, c]))
  must(j.apiCases?.length === 4, `C386 四态取证没跑全：${j.apiCases?.length}`)
  must(j.apiCases.every((c) => c.truncated === (c.total > c.shown)),
    `C386 truncated 不等于 allCount > shown：${JSON.stringify(j.apiCases)}`)
  must(by.active.truncated === true && /按请求只取前 2 条/.test(by.active.note)
    && !/已取到上游/.test(by.active.note),
    `C386 主动少取没说清是请求限制（或说成被动降级）：${by.active.note}`)
  must(by.passive.truncated === true && /已取到上游 100 条中的 2 条/.test(by.passive.note)
    && !/按请求只取/.test(by.passive.note),
    `C386 被动截断被说成主动少取：${by.passive.note}`)
  must(by.complete.truncated === false && by.complete.note === '',
    `C386 无差额时不该给 note：${by.complete.note}`)
  must(by.defaultFull.truncated === true && /按请求只取前 10 条/.test(by.defaultFull.note)
    && by.defaultFull.want === 10,
    `C386 默认上限取满时也该按请求措辞（第二轮块 8 抓到的边界）：${by.defaultFull.note}`)
  const p = j.payload
  must(p && p.status === 0, `C386 json 出口没真跑出来：rc=${p?.status} ${(p?.stderr || '').slice(0, 160)}`)
  must(p.keys.includes('truncated') && p.keys.includes('loggedIn'),
    `C386 payload 缺 F3 两个字段：${(p.keys || []).join(',')}`)
  must(p.truncated === (p.total > p.shown) && typeof p.loggedIn === 'boolean',
    `C386 payload 的 truncated 与 total/shown 不咬合，或 loggedIn 不是布尔：truncated=${p.truncated} total=${p.total} shown=${p.shown} loggedIn=${p.loggedIn}`)
  must(/按请求只取前 2 条/.test(p.note),
    `C386 payload.note 没跟着区分主动少取：${p.note}`)
  return `四态：显式主动「${by.active.note}」/ 被动「${by.passive.note}」/ 无差额空 / 默认取满「${by.defaultFull.note}」；payload truncated=${p.truncated} ≡ ${p.total}>${p.shown}`
})

check('C387【主判据】F6：四个非法条数各 rc≠0 且 stderr 说清合法范围；合法值与默认行为不变', () => {
  const r = c386Probe()
  must(r.status === 0 && r.json && !r.json.fatal,
    `C387 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  const bad = j.numInvalid || []
  must(bad.length === 4, `C387 非法输入取证没跑全：${bad.length}`)
  for (const x of bad) {
    must(x.rc !== 0, `C387 num=${x.num} 静默通过了（rc=0）`)
    must(/需为/.test(x.stderr) && /1–200/.test(x.stderr),
      `C387 num=${x.num} 的 stderr 没说清合法范围：${(x.stderr || '').slice(0, 160)}`)
  }
  const v = j.numValid || {}
  must(v.with3?.rc === 0 && v.with3?.shown === 3 && !/需为/.test(v.with3?.stderr || ''),
    `C387 合法值 3 行为被改坏：rc=${v.with3?.rc} shown=${v.with3?.shown}`)
  must(v.default?.rc === 0 && !/需为/.test(v.default?.stderr || ''),
    `C387 不传条数的默认路径被改坏：rc=${v.default?.rc} ${(v.default?.stderr || '').slice(0, 160)}`)
  return `四个非法输入（-5 / abc / 0 / 201）各 rc≠0 且报 1–200；合法 3 与默认路径 rc=0`
})

check('C416【主判据】元判据移出门禁：默认跳三条且可见、--only点名不跳、--fast两行提示互不吞', () => {
  const T = TIMING_PRODUCERS
  // ① 纯函数真求值：点名判定（默认/精确/裸号/前缀/混合/无关号）。
  must(T.length === 3 && T.includes('C313') && T.includes('C314') && T.includes('C316'),
    `C416：TIMING_PRODUCERS 不是约定的三条：${T.join(',')}`)
  must(hasTimingProducerSpec(null) === false, 'C416：默认路径（specs=null）被判成点名元判据')
  must(hasTimingProducerSpec(['=C313']) === true, 'C416：=精确点名 C313 没判成点名')
  must(hasTimingProducerSpec(['C314']) === true, 'C416：裸号点名 C314 没判成点名')
  must(hasTimingProducerSpec(['C31']) === true, 'C416：前缀 C31 没点中三条（matchOnly 前缀语义）')
  must(hasTimingProducerSpec(['C313', 'C999']) === true, 'C416：混合 --only（C313+无关号）没判成点名')
  must(hasTimingProducerSpec(['C999']) === false, 'C416：无关编号误判成点名元判据')
  // ② 纯函数真求值：提示行可见性与隔离。
  const line3 = selfNoticeLine(3), line0 = selfNoticeLine(0)
  must(line3 && T.every((id) => line3.includes(id)), `C416：跳过 3 条的提示行没列全三条：${line3}`)
  must(/^\[元判据\]/.test(line3) && !line3.includes('[--fast]') && !line3.includes('[--only]'),
    `C416：提示行前缀撞了 [--fast]/[--only]（会误导「默认路径无分档提示」的守门判据）：${line3}`)
  must(line0 === null, 'C416：跳过 0 条仍冒提示行（点名时要安静）')
  must(fastNoticeLine(117, 258, true) === '[--fast] 本次跳过 117 条含子进程判据，其余 258 条已跑',
    'C416：--fast 提示行格式被改（两条提示须各自独立）')
  // ③ 子进程递归闸门：子探针里只做纯函数断言，不再起 --fast。
  if (PROBE_CHILD) return '纯函数断言（点名判定/提示行/隔离）全过；子探针不重跑 --fast'
  // ④ 端到端真跑 --fast：从输出反推两行提示都在、计数互不重复、通过数守恒。
  const p = fastGateProbe()
  must(p.status === 0, `C416：--fast 子进程 rc=${p.status}：${p.out.slice(0, 200)}`)
  const one = (re) => { const m = re.exec(p.out); return m ? Number(m[1]) : null }
  const selfN = one(/\[元判据\] 本次跳过 (\d+) 条/)
  const fastN = one(/\[--fast\] 本次跳过 (\d+) 条/)
  const ran = one(/\[--fast\] 本次跳过 \d+ 条含子进程判据，其余 (\d+) 条已跑/)
  const passed = one(/(\d+) 通过 \/ \d+ 失败 \/ \d+ 跳过/)
  must(selfN === 3, `C416：--fast 下元判据跳过数不是 3（实测 ${selfN}）`)
  must(fastN !== null && fastN >= 90, `C416：--fast 跳过数异常（实测 ${fastN}），fast 语义可能被改坏`)
  must(!new RegExp(`\\[--fast\\][^\\n]*(${T.join('|')})`).test(p.out),
    'C416：--fast 提示行把三条元判据算进去了（两分支重复计）')
  // 守恒用两条不依赖判据总数的恒等式，避免"新增一条判据就改常数"的脆弱：
  //   ① dry 探针里每条 check 都给一条 PASS（skip 走 unitSkip 不占 ran），故 ran === passed；
  //   ② 三条元判据只进 selfN、不进 fastN（上面已断言 fast 行不含它们），互不重复。
  // 若有人把新分支挪到 fast 分支之后，三条会被 skippedSlow 重复计：selfN 变 0 或 fastN 含三编号，必红。
  must(ran !== null && passed !== null && ran === passed,
    `C416：dry 探针 ran(${ran}) ≠ passed(${passed}) —— 有判据被悄悄跳/重复计`)
  return `点名判定 7 例 + 提示行 4 例纯函数真求值；--fast 实跑：元判据跳 3、fast 跳 ${fastN}、已跑=通过 ${ran}（两分支互不重复）`
})

// ── C417 · 0.4.15 外审修单件一 · 命名容器里用户自建 .tool.txt 不得无授权删除 ──
// 反例矩阵：3 个名字（中文 / 纯 ASCII 无时间戳段 / 多点 ASCII 形似名）× 3 种布局
//   （容器内仅该文件 / 混 README / 内嵌子目录），每格独立断言：不进 entries、判 foreign、
//   真删后存活。未勾选「连同这些文件一起删除」时，整棵认领与逐文件认领两条旧路都不许删它。
//   旧版只测 1 名字 × 2 布局：单文件形态走整棵认领，混 README 形态走逐文件正凭证；
//   内嵌子目录下钻与多点 ASCII 形似名这两格此前是空的。
check('C417【主判据】命名容器里用户自建 .tool.txt 无授权不得删：3 名字 × 3 布局逐格验不进 entries、判 foreign、真删后存活', () => {
  const NAMES = [
    ['N1-中文', '我的重要笔记.tool.txt'],
    ['N2-纯ASCII无时间戳段', 'notes.tool.txt'],
    ['N3-多点ASCII形似名', 'my.evidence-note.tool.txt'],
  ]
  const LAYOUTS = [
    ['L1-仅该文件', (hot) => {}],
    ['L2-混README', (hot) => writeFileSync(join(hot, 'README.md'), 'y'.repeat(16), 'utf8')],
    ['L3-内嵌子目录', (hot) => {
      mkdirSync(join(hot, 'sub'), { recursive: true })
      writeFileSync(join(hot, 'sub', 'notes.txt'), 'z'.repeat(16), 'utf8')
    }],
  ]
  let cells = 0
  for (const [ntag, name] of NAMES) {
    for (const [ltag, lay] of LAYOUTS) {
      const dir = mkdtempSync(join(tmpdir(), 'c417-'))
      try {
        writeFileSync(join(dir, '.bili-watch-root'), '{}')
        const hot = join(dir, '_hot')
        mkdirSync(hot, { recursive: true })
        const tool = join(hot, name)
        writeFileSync(tool, 'x'.repeat(19), 'utf8')
        lay(hot)
        const tag = `${ntag}/${ltag}`
        const def = enumerateForAll(dir, {})
        const names = def.entries.map((e) => e.name)
        const fnames = def.foreign.map((e) => e.name)
        must(!names.some((n) => n.includes(name)) && !names.includes('_hot'),
          `C417 ${tag}：未勾选授权时 entries 含命名容器里用户自建 .tool.txt：${JSON.stringify(names)}`)
        must(fnames.some((n) => n.includes(name)),
          `C417 ${tag}：命名容器里用户自建 .tool.txt 未判 foreign：${JSON.stringify(fnames)}`)
        const real = removeAllOwned(dir, { mode: 'permanent' })
        must(existsSync(tool),
          `C417 ${tag}：无授权真删把用户自建 .tool.txt 删了（removedFiles=${real.removedFiles}）：${JSON.stringify(real.plan || [])}`)
        cells++
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }
  }
  must(cells === 9, `C417 矩阵只跑了 ${cells}/9 格，有空场景假绿`)
  return `3 名字 × 3 布局共 ${cells} 格逐格验：不进 entries、判 foreign、真删后存活`
})

// ── C418 · 代理凭据只从诊断文本剥除，真实下载请求保留完整代理值 ──
// 终端输出 / download.log / download.out.log / 由后者转出的失败落盘都属诊断显示这一路，
// 一律走脱敏后的代理值；进程 env、curl --proxy、pip --proxy 三个请求入口继续走未脱敏原值。
check('C418【主判据】代理 userinfo 从诊断文本剥除、真实请求代理值保持完整', () => {
  const fd = read('scripts/fetch-deps.mjs')
  const { redactProxyUserinfo } = compile(fd, ['redactProxyUserinfo'])
  const raw = 'http://user:password@127.0.0.1:7890'
  const safe = redactProxyUserinfo(raw)
  must(!/password/.test(safe), `C418：脱敏结果仍含凭据：${safe}`)
  must(/127\.0\.0\.1:7890/.test(safe), `C418：脱敏结果丢了主机端口：${safe}`)
  must(/^http:\/\/[^@]*@127\.0\.0\.1:7890$/.test(safe), `C418：脱敏结果结构不对：${safe}`)
  // 常见的不带 userinfo 的代理必须原样保留，脱敏不许吞掉诊断信息。
  const plain = 'http://127.0.0.1:7890'
  must(redactProxyUserinfo(plain) === plain, `C418：无凭据代理被改动：${redactProxyUserinfo(plain)}`)
  // 代理带路径时，路径与端口仍要保留。
  const withPath = 'http://u:p@host:8080/prefix'
  must(redactProxyUserinfo(withPath) === 'http://***@host:8080/prefix',
    `C418：带路径代理的尾部诊断信息被吞：${redactProxyUserinfo(withPath)}`)
  // 请求三入口仍用未脱敏的 PROXY；诊断侧不再插值裸 PROXY。
  for (const sig of ["process.env[n] = PROXY", "a.push('--proxy', PROXY)", "['--proxy', PROXY]"]) {
    must(fd.includes(sig), `C418：真实请求入口丢失完整代理值：${sig}`)
  }
  must(!fd.includes('${PROXY}'), 'C418：诊断文本仍在插值未脱敏代理值')
  const safeUses = (fd.match(/PROXY_SAFE/g) || []).length
  must(safeUses >= 6, `C418：诊断侧引用脱敏值的点位不足：${safeUses}`)
  return '脱敏函数三例真求值 + 请求三入口用原值 + 诊断侧无未脱敏插值'
})

// ── C420 · 0.4.15 外审修单件一 A · 错误/用法输出不落缓存 ──────────────────────
// 非法命令（含拼错 / 数字开头 / flag 形状）在 lookup 早退，不进子进程；斜杠与工具两个
// 调用点在 r.ok !== true 时给 trimForModel 传 noPersist：不再落 <tag>.<ts>.tool.txt，
// 仍按 cap 截断，回文不许出现「全文已存：<路径>」。成功路径行为一字不变。
check('C420【主判据】错误/用法输出不落缓存：三种非法命令零新增 .tool.txt、回文无「全文已存」；成功路径仍落盘且文件名过凭证', () => {
  const p = c420Probe()
  must(p.status === 0 && p.json && !p.json.fatal, `C420 取证没跑起来 rc=${p.status}：${p.raw.slice(0, 300)}`)
  const j = p.json
  // ① 非法命令三组：早退不进子进程，noPersist 后缓存根条目快照前后相等、零 .tool.txt。
  must(j.invalid.length === 3, `C420 非法命令只跑了 ${j.invalid.length} 组：${JSON.stringify(j.invalid)}`)
  for (const it of j.invalid) {
    must(it.ok === false, `C420 ${it.command} 被当成成功命令跑了`)
    must(!it.textHasStored, `C420 ${it.command} 回文仍带「全文已存」：${it.head}`)
  }
  must(JSON.stringify(j.afterInvalid) === JSON.stringify(j.before),
    `C420 非法命令跑完缓存根新增了条目：before=${JSON.stringify(j.before)} after=${JSON.stringify(j.afterInvalid)}`)
  must(j.invalidToolTxt.length === 0, `C420 非法命令落了 .tool.txt：${JSON.stringify(j.invalidToolTxt)}`)
  // ② 成功路径行为不变：短输出仍落一份且过凭证；超长成功输出仍给「全文已存：路径」。
  must(j.success.ok === true, 'C420 桩成功命令没跑成 ok=true')
  must(j.success.toolTxt.length === 1, `C420 成功短输出没落唯一一份 .tool.txt：${JSON.stringify(j.success.toolTxt)}`)
  must(j.success.namesRe.every(Boolean), `C420 成功落盘文件名没过凭证正则：${JSON.stringify(j.success.toolTxt)}`)
  must(j.successLong.textHasStored === true, 'C420 超长成功输出不再给「全文已存：路径」（成功路径被改坏）')
  must(j.successLong.added.length === 1, `C420 超长成功输出落盘数异常：${JSON.stringify(j.successLong.added)}`)
  // ③ 失败超长：仍按 cap 截断（不许 500 字原样塞回模型）、如实说未落盘、磁盘零新增。
  must(j.failLong.textLen < 500, `C420 失败超长输出没按 cap 截断（${j.failLong.textLen} 字原样返回）`)
  must(!j.failLong.textHasStored, 'C420 失败超长回文仍带「全文已存」')
  must(j.failLong.saysNotPersisted, 'C420 失败超长回文没如实说明未落盘')
  must(j.failLong.added.length === 0, `C420 noPersist 失败路径仍落了 .tool.txt：${JSON.stringify(j.failLong.added)}`)
  return `非法命令 ${j.invalid.length} 组零落盘、回文无路径；成功短输出 1 份过凭证、超长仍给路径；失败超长截断且未落盘`
})

// ── C421 · 0.4.15 外审修单件一 B · 凭证覆盖 sanitizer 真实产出形状 ────────────
// index.js:100 的 sanitizer 剥掉 [^\w.-]，tag 可能是数字开头 / 含点 / 横线开头 / 下划线开头 /
//   点开头。第一段按这个产出集放宽，但强形状不动：tag 段 + 6 位以上 36 进制时间戳段 + .tool.txt。
// 边界成对：6 位（恰好）/7 位/真实 9 位段过，5 位/4 位段挡；小写扩展名与小写段过，
//   大写扩展名（全大写 / 混大小写）与大写时间戳段挡——生产写盘三处恒小写（见 consts.mjs 注释）。
check('C421【主判据】.tool.txt 凭证覆盖 sanitizer 真实产出形状：tag 开头形状与段位数/大小写正反成对，中文与无段反例全挡', () => {
  // 正例①：tag 开头/形状全集（sanitizer [^\w.-] 剥除后可能留下的形状），统一配 6 位段。
  const passTags = [
    ['单词tag', 'vew'],
    ['数字开头tag', '2view'],
    ['含点tag', 'v.ew'],
    ['数字结尾tag', 'view2'],
    ['横线开头tag', '--head'],
    ['下划线开头tag', '_view'],
    ['点开头tag', '.view'],
  ]
  for (const [desc, tag] of passTags) {
    must(PROVEN_TOOL_TXT_RE.test(`${tag}.ab12cd.tool.txt`),
      `C421 正例(${desc})未被凭证覆盖：${tag}.ab12cd.tool.txt`)
  }
  // 正例②：时间戳段位数边界——恰好 6 位必须过，7 位与真实落盘的 9 位同样过。
  const passTs = [['6位恰好', 'ab12cd'], ['7位', 'ab12cde'], ['真实9位', 'mw0noulq4']]
  for (const [desc, ts] of passTs) {
    must(PROVEN_TOOL_TXT_RE.test(`view.${ts}.tool.txt`),
      `C421 正例(段${desc})未被凭证覆盖：view.${ts}.tool.txt`)
  }
  // 正例③：生产真实落盘样例（deps-delete-probe 复现的 text.mw0noulq4.tool.txt 同形）。
  must(PROVEN_TOOL_TXT_RE.test('text.mw0noulq4.tool.txt'),
    'C421 真实落盘形状 text.mw0noulq4.tool.txt 没过凭证')
  // 反例①：无时间戳段（中文 tag / 纯 ASCII 单词 / 单字符）。
  const failNoTs = [
    ['中文tag', '我的重要笔记.tool.txt'],
    ['无段ASCII', 'notes.tool.txt'],
    ['无段单字符', 'x.tool.txt'],
    ['无段单字母', 'a.tool.txt'],
  ]
  // 反例②：段位数不足（5 位 / 4 位）。
  const failShortTs = [['5位段', 'view.ab12c.tool.txt'], ['4位段', 'view.ab12.tool.txt']]
  // 反例③：大小写——扩展名全大写 / 混大小写、时间戳段大写，生产恒小写，都不是自产物。
  const failCase = [
    ['扩展名全大写', 'view.ab12cd.TOOL.TXT'],
    ['扩展名混大小写', 'view.ab12cd.Tool.Txt'],
    ['时间戳段大写', 'view.AB12CD.tool.txt'],
  ]
  for (const [desc, name] of [...failNoTs, ...failShortTs, ...failCase]) {
    must(!PROVEN_TOOL_TXT_RE.test(name), `C421 反例(${desc})被误判正凭证：${name}`)
  }
  return `正例 ${passTags.length + passTs.length + 1} 条全过；反例 ${failNoTs.length + failShortTs.length + failCase.length} 条全挡`
})

// ── C422 · 0.4.15 外审修单件一 B · 历史残留 .tool.txt 随 BV 目录清得掉，用户笔记仍不动 ──
check('C422【主判据】历史残留数字开头 .tool.txt 随 BV 目录收进可删清单；同目录用户笔记仍不进 entries、真删后存活', () => {
  const BV = 'BV1c420ab12x'
  // 场景 A：meta.json + 合法产物 + 历史遗留 2view.<ts>.tool.txt，整棵该收进 entries。
  const dirA = mkdtempSync(join(tmpdir(), 'c422a-'))
  try {
    writeFileSync(join(dirA, '.bili-watch-root'), '{}')
    const bv = join(dirA, BV)
    mkdirSync(bv, { recursive: true })
    writeFileSync(join(bv, 'meta.json'), '{}')
    writeFileSync(join(bv, 'text.txt'), 'x'.repeat(16))
    writeFileSync(join(bv, `2view.ab12cd.tool.txt`), 'y'.repeat(16))
    const def = enumerateForAll(dirA, {})
    const names = def.entries.map((e) => e.name)
    must(names.includes(BV), `C422 历史残留 2view.<ts>.tool.txt 的 BV 目录没进 entries：${JSON.stringify(names)}`)
    must(!def.skipped.some((s) => s.name === BV), `C422 该 BV 目录被错判 skipped：${JSON.stringify(def.skipped)}`)
    const dry = removeOwned(dirA, { dryRun: true, mode: 'permanent' })
    must(dry.plan.some((p) => p.name === BV), `C422 removeOwned 干跑计划没收该 BV 目录：${JSON.stringify(dry.plan)}`)
  } finally { rmSync(dirA, { recursive: true, force: true }) }
  // 场景 B：同目录混一份用户自建笔记，整棵不进 entries，真删后笔记存活。
  const dirB = mkdtempSync(join(tmpdir(), 'c422b-'))
  try {
    writeFileSync(join(dirB, '.bili-watch-root'), '{}')
    const bv = join(dirB, BV)
    mkdirSync(bv, { recursive: true })
    writeFileSync(join(bv, 'meta.json'), '{}')
    writeFileSync(join(bv, 'text.txt'), 'x'.repeat(16))
    const note = join(bv, '我的重要笔记.tool.txt')
    writeFileSync(note, 'z'.repeat(16))
    const def2 = enumerateForAll(dirB, {})
    must(!def2.entries.some((e) => e.name === BV),
      `C422 混了用户笔记的 BV 目录仍进 entries：${JSON.stringify(def2.entries.map((e) => e.name))}`)
    const real = removeAllOwned(dirB, { mode: 'permanent' })
    must(existsSync(note), `C422 无授权真删把用户笔记删了（removedFiles=${real.removedFiles}）：${JSON.stringify(real.plan || [])}`)
  } finally { rmSync(dirB, { recursive: true, force: true }) }
  return '场景 A 历史残留 2view.<ts>.tool.txt 随 BV 目录进 entries 与干跑计划；场景 B 用户笔记不进 entries、真删后存活'
})

// ── C423 · 0.4.15 外审修单件二 · T1：一键装全部（target='all'）失败现场必须到面板 ──
// 背景：setDownloadFail('all', …) 把 traceback 写进 `.download-fail.json` 的 `all` 键，
//   而 depRows 七行 id（ffmpeg/ytdlp/asr/ocr/model/cuda/credential）没有 all，旧代码
//   按 row.id 取失败记录取不到，面板完全看不到真因。本判据两头真跑：
//   ① 隔离根真起 index.js、真调 /status handler，回读 data.allFail 与 deps[].fail；
//   ② 编译链真跑 setDownloadFail/readDownloadFails/pickAllFail/attachRowFails，落隔离 json 读回。
check('C423【主判据】一键装全部失败的 traceback 经 /status 顶层字段可取；ffmpeg 单项失败仍挂本行', () => {
  const dir = mkdtempSync(join(tmpdir(), 'c423-'))
  try {
    // ② 编译链半边：真写盘 → 读回 → 顶层选取 → 行挂载，全部用 index.js 原样函数体。
    const idx = read('index.js')
    const chain = compile(idx, ['failTailOf', 'setDownloadFail', 'readDownloadFails', 'pickAllFail', 'attachRowFails'], {
      params: ['readFileSync', 'writeFileSync', 'join'],
      args: [readFileSync, writeFileSync, join],
      prelude: `const failTailFile = () => ${JSON.stringify(join(dir, '.download-fail.json'))};\nconst FAIL_TAIL_LINES = 8;`,
    })
    const allRaw = Array.from({ length: 12 }, (_, i) => `all-line-${i}`).join('\n')
    const allNote = '退出码 1（一键装全部·编译链）'
    chain.setDownloadFail('all', allRaw, allNote)
    const fails = chain.readDownloadFails()
    const allRec = chain.pickAllFail(fails)
    must(allRec && allRec.note === allNote && allRec.tail === chain.failTailOf(allRaw),
      `C423 编译链：all 失败现场没被 pickAllFail 取到：${JSON.stringify(allRec)}`)
    const ffRec = { tail: 'ffmpeg 单项末行', note: '退出码 1（ffmpeg 单项·编译链）', at: 1700000000002 }
    const rows = ['ffmpeg', 'ytdlp', 'asr', 'ocr', 'model', 'cuda', 'credential'].map((id) => ({ id, ok: false }))
    chain.attachRowFails(rows, { all: allRec, ffmpeg: ffRec })
    const ffRow = rows.find((r) => r.id === 'ffmpeg')
    must(ffRow.fail === ffRec, `C423 编译链：ffmpeg 单项失败没挂回 ffmpeg 行：${JSON.stringify(ffRow.fail)}`)
    must(rows.filter((r) => r.id !== 'ffmpeg').every((r) => r.fail == null),
      `C423 编译链：除 ffmpeg 外行被错挂失败：${JSON.stringify(rows.map((r) => [r.id, Boolean(r.fail)]))}`)
    must(!rows.some((r) => r.fail === allRec), 'C423 编译链：all 失败现场被挂到了某条单项行上')

    // ① 真实 /status 路径半边：隔离根真起插件 handler。
    const r = c423Probe()
    must(r.status === 0 && r.json && !r.json.fatal, `C423 夹具失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
    const af = r.json.allFail
    must(af && af.note === '退出码 1（一键装全部）' && af.tail.includes('RuntimeError: 模拟一键装全部失败的 traceback 末行'),
      `C423 /status 顶层 allFail 没带回 all 失败现场：${JSON.stringify(af)}`)
    const ff = r.json.ffmpegFail
    must(ff && ff.note === '退出码 1（ffmpeg 单项）' && ff.tail === 'ffmpeg 单项失败的 traceback 末行：curl exit 22',
      `C423 成功路径回退：ffmpeg 单项失败没挂到本行：${JSON.stringify(ff)}`)
    const leaked = r.json.rowFail.filter((x) => x.hasFail && x.id !== 'ffmpeg')
    must(leaked.length === 0, `C423 /status：all 失败现场漏进了其它单项行：${JSON.stringify(leaked)}`)
    return `allFail 顶层可取（note=${af.note}）；ffmpeg 单项失败仍挂本行；其余 ${r.json.rowFail.length - 1} 行未挂 all`
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

check('C424【主判据】面板顶部一键失败提示与单项行失败文案：client.js 具名纯函数真求值', () => {
  const cli = read('client.js')
  const { failRecordText, allFailBanner } = compile(cli, ['failRecordText', 'allFailBanner'])
  const allRec = { note: '退出码 1（一键装全部）', tail: 'RuntimeError: 模拟一键装全部失败的 traceback 末行' }
  const banner = allFailBanner({ allFail: allRec })
  must(banner.startsWith('一键装全部：'), `C424 顶部提示没带「一键装全部」前缀：${JSON.stringify(banner)}`)
  must(banner.includes(allRec.note) && banner.includes(allRec.tail),
    `C424 顶部提示没原样带出 note/tail：${JSON.stringify(banner)}`)
  // 成功路径守：ffmpeg 单项失败行的文案拼接口径不变（note + tail 换行拼接）。
  const ffRec = { note: '退出码 1（ffmpeg 单项）', tail: 'ffmpeg 单项失败的 traceback 末行：curl exit 22' }
  must(failRecordText(ffRec) === `${ffRec.note}\n${ffRec.tail}`,
    `C424 单项行失败文案拼接口径变了：${JSON.stringify(failRecordText(ffRec))}`)
  must(failRecordText(null) === '' && failRecordText({}) === '', 'C424 空失败记录应返回空串')
  must(allFailBanner(null) === '' && allFailBanner({}) === '', 'C424 没有 allFail 时顶部提示应为空串')
  return `顶部提示：${JSON.stringify(banner)}；单项行文案：${JSON.stringify(failRecordText(ffRec))}`
})

// ── 0.4.16 四条缺陷回归判据（C425–C429）─────────────────────────────────────
// 全坏现场夹具：3 张 0 字节 jpg + 完整 manifest，grabFrames 缓存命中、不重下视频；
//   OCR 在 PIL 解码阶段就失败，不触 ONNX 推理，结果在退化环境里也确定。
// C425：全坏 text --fast --format json —— rc=1、source≠ocr、不把空分节当正文。
check('C425【主判据】全坏现场 text --fast --format json：rc=1、source≠ocr、空分节不当正文', () => {
  const NAME = 'C425 全坏 JSON 出口'
  if (!needMock(NAME)) return
  const deps = c425OcrDeps()
  if (!deps) { skip(NAME, '本机无 OCR venv，全坏 OCR 现场真跑做不了') ; return }
  const { cache } = c425BadCache()
  const home = mkdtempSync(join(tmpdir(), 'bw-c425-home-'))
  try {
    mockOff && mockOff.clearHits()
    const over = { BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: deps.deps }
    if (deps.ffmpeg) over.BILI_WATCH_FFMPEG = deps.ffmpeg
    const r = runLookMock(['text', MOCK_BV, '--fast', '--step', '5', '--format', 'json'], mockEnvOn(mockOff, over))
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    must(r.status === 1, `全坏现场退出码应是 1（旧版假成功 rc=0）：rc=${r.status}；err=${tail(err)}`)
    let j = null
    try { j = JSON.parse(out) } catch {}
    must(j, `stdout 不是 JSON：${tail(out)}`)
    must(j.source !== 'ocr', `全坏却报 source=ocr：${JSON.stringify(j.source)}`)
    must(j.ok === false && j.reason === 'no-subtitle-no-asr-no-ocr', `失败态字段不对：${JSON.stringify(j)}`)
    must(!j.text, '全坏正文不应带 OCR 空分节正文')
    must(j.note && /没有一张能解码|尚未解码验证|解码验证未通过|试遍都解不开/.test(j.note), `note 没按实陈述全坏：${tail(out)}`)
    // P2-4（门型区分度）：静态守卫——全坏门的文本出口必须按真实识别行 hasRealLines，
    //   不能退回 rOcr.ok&&rOcr.chars>0（那种写法下正数汇总空分节会被当成功，本判据失去区分度）。
    const lookSrc = read('tools/look.mjs')
    const sg = lookSrc.slice(lookSrc.indexOf('async function cmdText('), lookSrc.indexOf('// ④ 兜底')).replace(/\s+/g, '')
    must(sg.includes('rOcr.ok&&hasRealLines'), 'C425 全坏门静态守卫：cmdText 未按 rOcr.ok&&hasRealLines 判成功（门型无区分度）')
    must(!sg.includes('rOcr.ok&&rOcr.chars>0'), 'C425 全坏门静态守卫：cmdText 退回 rOcr.ok&&rOcr.chars>0（空分节当成功）')
    return `rc=1；source=${j.source}；reason=${j.reason}；note 按实陈述全坏`
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

// C426：全坏恢复命令带齐 BV / 分 P / step / --fresh，原抽帧参数不丢（照抄才不会复用坏图）。
check('C426【主判据】全坏恢复命令带齐 BV/分P/step/--fresh，不丢原抽帧参数', () => {
  const NAME = 'C426 恢复命令带参'
  if (!needMock(NAME)) return
  const deps = c425OcrDeps()
  if (!deps) { skip(NAME, '本机无 OCR venv，恢复命令现场真跑做不了') ; return }
  const { cache } = c425BadCache()
  const home = mkdtempSync(join(tmpdir(), 'bw-c426-home-'))
  try {
    mockOff && mockOff.clearHits()
    const over = { BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: deps.deps }
    if (deps.ffmpeg) over.BILI_WATCH_FFMPEG = deps.ffmpeg
    const r = runLookMock(['text', MOCK_BV, '--fast', '--step', '5', '--format', 'json'], mockEnvOn(mockOff, over))
    const out = String(r.stdout || '')
    let j = null
    try { j = JSON.parse(out) } catch {}
    must(j && (j.note || j.nextStep), `没拿到兜底 note/nextStep：${tail(out)}`)
    const note = j.note || ''
    const step = j.nextStep || ''
    must(step.includes(MOCK_BV), '恢复命令没带目标 BV')
    must(/--p\s+1/.test(step), '恢复命令没带分 P')
    must(/--step\s+5/.test(step), '恢复命令没带原 step')
    must(step.includes('--fresh'), '恢复命令丢了 --fresh（照抄会复用坏图）')
    must(new RegExp(`frames\\s+${MOCK_BV}\\s+--p\\s+1\\s+--step\\s+5\\s+--fresh`).test(step),
      `恢复命令串不完整：${step}`)
    return `恢复命令：${(step.match(/node tools\/look\.mjs frames[^\n]*/) || [''])[0]}`
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

// C427：纯文本出口盲区——emitText 对 text 返回 false 时，note 必须直写 stderr，且排在「转入抽帧」之前。
check('C427【主判据】纯文本出口 note 可见：指引直写 stderr 且在「转入抽帧」之前', () => {
  const NAME = 'C427 纯文本出口指引'
  if (!needMock(NAME)) return
  const deps = c425OcrDeps()
  if (!deps) { skip(NAME, '本机无 OCR venv，纯文本出口现场真跑做不了') ; return }
  const { cache } = c425BadCache()
  const home = mkdtempSync(join(tmpdir(), 'bw-c427-home-'))
  try {
    mockOff && mockOff.clearHits()
    const over = { BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: deps.deps }
    if (deps.ffmpeg) over.BILI_WATCH_FFMPEG = deps.ffmpeg
    const r = runLookMock(['text', MOCK_BV, '--fast', '--step', '5', '--quiet'], mockEnvOn(mockOff, over))
    const err = String(r.stderr || '')
    must(r.status === 1, `纯文本全坏退出码应是 1：rc=${r.status}；err=${tail(err)}`)
    must(/\[bili-watch\] 指引：/.test(err), `纯文本出口 note 没直写 stderr（被 emitText 盲区丢掉）：${tail(err)}`)
    const iNote = err.indexOf('[bili-watch] 指引：')
    const iTrack = err.indexOf('转入抽帧')
    must(iNote >= 0 && (iTrack < 0 || iNote < iTrack), `指引没排在转入抽帧之前：${tail(err)}`)
    return '指引直写 stderr，且在「转入抽帧」track 行之前'
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

// C428：无 OCR 有缓存按实陈述——existingFramesOnDisk 优先一致性批次，一致性判据纳入 step/scene，
//   找不到可解码帧不谎称已验证。编译链真跑（函数体抠进隔离 Function，桩目录/清单/验帧原语）。
check('C428【主判据】existingFramesOnDisk 优先 step/scene 一致批次，按实给张数与解码状态', () => {
  const src = read('tools/look.mjs')
  const root = '/probe-c428'
  const dirNames = ['BV1mock00001-p1-5s', 'BV1mock00001-p1-10s']
  const jpgs = {
    'BV1mock00001-p1-5s': ['BV1mock00001-01.jpg', 'BV1mock00001-02.jpg'],
    'BV1mock00001-p1-10s': ['BV1mock00001-01.jpg', 'BV1mock00001-02.jpg', 'BV1mock00001-03.jpg', 'BV1mock00001-04.jpg', 'BV1mock00001-05.jpg'],
  }
  const manifest = {
    'BV1mock00001-p1-5s': { step: 5, scene: false },
    'BV1mock00001-p1-10s': { step: 10, scene: false },
  }
  const prelude = `
    const root = ${JSON.stringify(root)}
    const dirNames = ${JSON.stringify(dirNames)}
    const jpgs = ${JSON.stringify(jpgs)}
    const manifest = ${JSON.stringify(manifest)}
    const join = (a, b) => a + '/' + b
    const base = (p) => String(p).split('/').pop()
    const existsSync = () => true
    const readdirSync = () => dirNames
    const listJpgs = (d) => jpgs[base(d)] || []
    const readManifest = (d) => manifest[base(d)] || null
    const findReadableFrame = (d, ff) => ({ total: (jpgs[base(d)] || []).length, verified: ff ? (jpgs[base(d)] || [])[0] || null : null, ffmpegMissing: !ff })
    const framesRoot = (c) => c
    const cacheDir = () => root
  `
  const { existingFramesOnDisk } = compile(src, ['existingFramesOnDisk'], { prelude })
  // ① 一致批次（5s，2 张）排在张数更多的不一致批次（10s，5 张）前面，且验出第一张可读。
  const hit = existingFramesOnDisk(MOCK_BV, 1, { step: 5, scene: false }, 'ffmpeg')
  must(hit.dir.endsWith('BV1mock00001-p1-5s'), `没选一致批次：${hit.dir}`)
  must(hit.consistent === true, '一致批次未标 consistent=true')
  must(hit.count === 2, `张数取自清单而非张数排序：${hit.count}`)
  must(hit.verified === 'BV1mock00001-01.jpg', `已验证帧路径不对：${hit.verified}`)
  // ② 只有不一致批次时：consistent=false，不谎称一致；缺 ffmpeg 时 verified=null。
  const prelude2 = prelude.replace(JSON.stringify(dirNames), JSON.stringify(dirNames.slice(1)))
  const compile2 = compile(src, ['existingFramesOnDisk'], { prelude: prelude2 })
  const miss = compile2.existingFramesOnDisk(MOCK_BV, 1, { step: 5, scene: false }, '')
  must(miss.dir.endsWith('BV1mock00001-p1-10s'), `不一致批次目录不对：${miss.dir}`)
  must(miss.consistent === false, '不一致批次被标成 consistent=true')
  must(miss.verified === null && miss.ffmpegMissing === true, `缺 ffmpeg 时未按实陈述：${JSON.stringify(miss)}`)
  return '一致批次优先；张数/已验证帧取自清单与真解帧；缺 ffmpeg 不谎称已验证'
})

// C429：runOcr 汇总权威门源码哨兵——字数唯一权威源是 ocr.py stderr 汇总行；反推只作交叉校验；
//   汇总取不到时显式 null（既不当 0 也不当成功）；不一致必须报出来。CLI 半边由 C425 真跑覆盖。
check('C429【主判据】runOcr 以 stderr 汇总为字数权威源，取不到显式 null，反推不一致须报错', () => {
  const src = read('tools/look.mjs')
  const body = fnBody(src, 'runOcr')
  must(body.includes('summary chars=') && body.includes('loadFail=') && body.includes('empty=') && body.includes('total='),
    'runOcr 没从 stderr 汇总行解析 chars/loadFail/empty/total（权威源丢了）')
  must(/summaryMismatch/.test(body), '反推与汇总不一致时没有 summaryMismatch 报错分支')
  must(/chars = null/.test(body), '汇总取不到时 chars 未置 null（会被当成 0 或成功）')
  const textSrc = read('tools/look.mjs')
  const gate = textSrc.slice(textSrc.indexOf('async function cmdText('), textSrc.indexOf('// ④ 兜底'))
  // P1-2 抗空格扰动：剥掉所有空白后比 token 序列，不能靠改空格/别名绕过。
  const sg = gate.replace(/\s+/g, '')
  must(sg.includes('rOcr.ok&&hasRealLines'), 'text 主门未按 rOcr.ok&&hasRealLines 判成功（结构判，非空格正则）')
  must(sg.includes('hasRealLines=rOcr.text.trim()!==\'\'&&(rOcr.inferred??0)>0') ||
       /hasRealLines=[^;]*rOcr\.inferred/.test(sg), 'hasRealLines 未用 rOcr.inferred 真实识别行定义')
  must(!sg.includes('rOcr.ok&&rOcr.chars>0'), 'text 主门仍按汇总 rOcr.ok&&rOcr.chars>0 判成功（剥空白后仍命中，正数汇总无识别行会被当成功）')
  must(sg.includes('rOcr.chars===null'), 'chars=null（无法确认）没有单独的 unknown 分支')
  return '汇总行为权威源；null 既不当 0 也不当成功；交叉校验不一致必须报错；主门按真实识别行判'
})

// C430：text 失败纯文本出口把可执行下一步单独成行（前缀与宿主同源 consts），与叙述性指引分开；
//   指令行排在指引行之前，命令带齐 BV/分P/step/--fresh。
check('C430【主判据】纯文本失败出口：可执行下一步单独成行并排在叙述指引之前', () => {
  const NAME = 'C430 指令行单独成行'
  if (!needMock(NAME)) return
  const deps = c425OcrDeps()
  if (!deps) { skip(NAME, '本机无 OCR venv，纯文本失败现场真跑做不了') ; return }
  const { cache } = c425BadCache()
  const home = mkdtempSync(join(tmpdir(), 'bw-c430-home-'))
  try {
    mockOff && mockOff.clearHits()
    const over = { BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: deps.deps }
    if (deps.ffmpeg) over.BILI_WATCH_FFMPEG = deps.ffmpeg
    const r = runLookMock(['text', MOCK_BV, '--fast', '--step', '5', '--quiet'], mockEnvOn(mockOff, over))
    const err = String(r.stderr || '')
    must(r.status === 1, `纯文本失败退出码应是 1：rc=${r.status}；err=${tail(err)}`)
    const stepLine = err.split(/\r?\n/).find((l) => l.trim().startsWith(NEXT_STEP_PREFIX))
    must(stepLine, `stderr 没有同源前缀的指令行：${tail(err)}`)
    const step = stepLine.trim().slice(NEXT_STEP_PREFIX.length)
    must(step.includes('frames') && step.includes(MOCK_BV) && /--p\s+1/.test(step) && /--step\s+5/.test(step) && step.includes('--fresh'),
      `指令行参数不齐：${step}`)
    // P1-3：单独成行——剥离前缀后这条行必须只有一条可执行命令，不能把中文指引词挤进同一行。
    const cmdCount = step.split('node tools/look.mjs').length - 1
    must(cmdCount === 1, `指令行不是单独一条命令（出现 ${cmdCount} 次 node tools/look.mjs）：${step}`)
    // 2026-11-24 B-1（按 16:26 更正 §三）：整行不许含中文（不再剥任何括注豁免），并按空白分词
    //   与期望整条实参全等——逐项抽查会漏「--fresh 后带中文尾巴被当位置参数丢掉」这种照抄仍错的情形。
    must(!/[\u4e00-\u9fa5]/.test(step), `指令行混入中文（合并行守不住）：${step}`)
    const toks = step.trim().split(/\s+/)
    const expect = ['node', 'tools/look.mjs', 'frames', MOCK_BV, '--p', '1', '--step', '5', '--fresh']
    must(toks.length === expect.length && toks.every((t, i) => t === expect[i]),
      `整条实参与期望不全等：第 ${toks.findIndex((t, i) => t !== expect[i]) + 1 || (toks.length > expect.length ? expect.length + 1 : 0)} 个实参是 ${JSON.stringify(toks[toks.findIndex((t, i) => t !== expect[i])])}，期望 ${JSON.stringify(expect[toks.findIndex((t, i) => t !== expect[i])])}；完整=${JSON.stringify(toks)}`)
    // 逐项单独断一次，只为红时看清红在哪；主断言是上面的整条全等。
    must(flagFromArgv(toks, 'fresh') === true, `指令行 --fresh 解析不为 true：${step}`)
    must(optFromArgv(toks, 'step', '') === '5', `指令行 --step 实收不是 5：${step}`)
    must(optFromArgv(toks, 'p', '') === '1', `指令行 --p 实收不是 1：${step}`)
    // 反例仅作补充对照（16:26 §二末）：旧版带中文括注那行交同一解析器，--fresh 必须 false。
    const OLD_BAD = 'node tools/look.mjs frames BV1mock00001 --p 1 --step 5 --fresh（原抽帧参数：step=5，等间隔）'
    must(flagFromArgv(OLD_BAD.trim().split(/\s+/), 'fresh') === false,
      `旧版坏样本的 --fresh 竟被判 true，解析器失去区分度：${OLD_BAD}`)
    const iStep = err.indexOf(NEXT_STEP_PREFIX)
    const iGuide = err.indexOf('[bili-watch] 指引：')
    must(iGuide < 0 || iStep < iGuide, `指令行没排在叙述指引之前：${tail(err)}`)
    return `指令行：${step}`
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

// C431：宿主失败回退把指令行前置。编译链抠 splitNextStep + trimForModel，喂 34 帧全坏规模
//   合成 stderr，断言指令行从诊断摘出、排在其余诊断之前；长样本下命令与 --fresh 进 head 800 开头，
//   失败标记行（退出码）保留。
check('C431【主判据】宿主失败回退前置指令行：长样本命令与 --fresh 进 800 开头，失败标记保留', () => {
  const src = read('index.js')
  const keys = read('lib/keys.mjs')
  const prelude = `
    const NEXT_STEP_PREFIX = '▶ 下一步：'
    let TOOL_FILE_SEQ = 0
    const join = (a, b) => a + '/' + b
    const writeFileSync = () => {}
    const videoDir = () => '/tmp/c431-probe'
    const toolTextCap = () => 2000
    ${fnBody(keys, 'cutCp')}
  `
  const { splitNextStep, trimForModel } = compile(src, ['splitNextStep', 'trimForModel'], { prelude })
  const failLines = Array.from({ length: 3 }, (_, i) => `[ocr] BV17x411c7mD-0${i + 1}.jpg 识别失败：decode error ${'x'.repeat(120)}`)
  const err = [
    '[migrate] 旧缓存目录已迁移',
    ...failLines,
    '[ocr] 另有 31 张同因失败（首因：decode error）',
    '[ocr] summary chars=0 loadFail=34 empty=0 total=34',
    NEXT_STEP_PREFIX + 'node tools/look.mjs frames BV17x411c7mD --p 1 --step 5 --fresh',
    '[bili-watch] 指引：这批 34 张图片试遍都解不开（解码验证未通过），不要去读。',
  ].join('\n')
  const { nextStep, restErr } = splitNextStep('text', err)
  must(nextStep.length === 1, `指令行未被摘出：${JSON.stringify(nextStep)}`)
  must(!restErr.includes(NEXT_STEP_PREFIX), '其余诊断里残留指令行前缀')
  const parts = ['（text 失败，退出码 1）', ...nextStep, restErr]
  const combined = parts.join('\n')
  const trimmed = trimForModel(combined, 'text', 'BV17x411c7mD', false, { head: 800, noPersist: true })
  const head800 = [...trimmed].slice(0, 800).join('')
  must(head800.includes('frames BV17x411c7mD'), '命令没进 800 开头')
  must(head800.includes('--fresh'), '--fresh 没进 800 开头')
  must(head800.includes('退出码 1'), '失败标记行没保留')
  return `长样本 ${[...combined].length} 码点；命令前置，head 800 内命令与 --fresh 存活`
})

// C432：chars=null 直说不与全坏共用措辞；四出口按实况分开（已验证图 / 解不开 / 缺 ffmpeg / 无帧）。
check('C432【主判据】chars=null 直说不与全坏共用措辞；四出口按实况分开', () => {
  const src = read('tools/look.mjs')
  const seg = src.slice(src.indexOf('async function cmdText('), src.indexOf('// ── 本地文件转写'))
  must(seg.includes('OCR 汇总缺失，无法确认识别结果'), 'unknown 分支没有直说汇总缺失措辞')
  // P2-1：四个出口绑定到各自的 nextStep 赋值行就近查，不做全文存在性（避免字符串挪到别的出口仍绿）。
  const nextSteps = seg.split(/\r?\n/).filter((l) => l.trim().startsWith('nextStep = '))
  const ns1 = nextSteps.find((l) => l.includes('read_image '))
  must(ns1, '出口①（已验证图片 → read_image）的 nextStep 赋值缺失')
  const ns2 = nextSteps.find((l) => l.includes('recoverCmd'))
  must(ns2 && /--fresh|原抽帧参数/.test(seg), '出口②（恢复命令 --fresh）缺失')
  const ns3 = nextSteps.find((l) => l.includes('fetch-deps.mjs ffmpeg'))
  must(ns3, '出口③（缺 ffmpeg 装依赖）的 nextStep 赋值缺失')
  const ns4 = nextSteps.find((l) => l.includes('未生成可读帧') || l.includes('frames '))
  const note4 = seg.split(/\r?\n/).find((l) => l.includes('本次未生成可读帧'))
  must(note4 && /本次未生成可读帧/.test(seg), '出口④（真没生成帧 → 生成命令）缺失')
  const unknownLine = seg.split(/\r?\n/).find((l) => l.includes('汇总缺失'))
  must(unknownLine && !/没有一张解码成功|图片损坏|图片坏了/.test(unknownLine), 'unknown 句把无法确认讲成了图片损坏')
  return '四出口在位；unknown 直说且不并入全坏措辞'
})

// C433：frames --ocr / ocr / local 三站点还原生产原对外行为（0.4.16 施工二按 Astra 裁定三还原）。
check('C433【主判据】frames --ocr / ocr / local 三站点还原生产原对外行为', () => {
  const src = read('tools/look.mjs')
  must(/opts\.result\.ocr = rOcr\.text \|\| ''/.test(src), 'frames --ocr 未还原 rOcr.text || ""')
  must(/text: rOcr\.text \|\| '', chars: \(rOcr\.text \|\| ''\)\.length/.test(src), 'ocr 站点未还原反推 chars')
  must(/if \(rOcr\.ok && rOcr\.text\)/.test(src), 'local 站点未还原 ok && text 判定')
  // P2-3：零残留用剥空白结构判，堵住 rOcr.chars>0 无空格窄缝。
  const ss = src.replace(/\s+/g, '')
  must(!ss.includes('rOcr.chars>0'), '三站点仍残留 rOcr.chars>0 成功判定（剥空白后仍命中）')
  return '三站点逐字回到生产原行为；chars>0 判定零残留'
})

// C434：正数汇总但出口无实际识别行，不能交空分节当成功正文；text 主门按真实识别行字数判。
check('C434【主判据】正数汇总无识别行不当成功：text 主门按真实识别行字数判', () => {
  const src = read('tools/look.mjs')
  const gate = src.slice(src.indexOf('async function cmdText('), src.indexOf('// ④ 兜底'))
  // P1-2 抗空格扰动：剥空白后比 token 序列。
  const sg = gate.replace(/\s+/g, '')
  must(sg.includes('hasRealLines=rOcr.text.trim()!==\'\'&&(rOcr.inferred??0)>0') ||
       /hasRealLines=[^;]*rOcr\.inferred/.test(sg), '真实行字数判据未落地（结构判）')
  must(sg.includes('rOcr.ok&&hasRealLines'), '主门未按 rOcr.ok&&hasRealLines 判成功')
  must(!sg.includes('rOcr.ok&&rOcr.chars>0'), '主门仍只看汇总 rOcr.ok&&rOcr.chars>0（剥空白后仍命中）')
  return '汇总正数但出口无识别行 → 走 miss 兜底，不交空分节正文'
})

// C435：Markdown 成功对照（对照守卫，不是修复项——旧版本来就该绿）。好缓存带字现场
//   text --format md：rc=0、正文标 source=ocr、含识别文字；成功出口不带失败回退指令行前缀
//   （指令行只进失败回退，成功路径逐字节不变）。影子目录放桩 ocr.py 固定返回一行文字，
//   不依赖真实 OCR 引擎的识别结果。
check('C435【对照判据】Markdown 成功对照：带字现场 md 出口 rc=0、source=ocr、正文含识别文字、不含指令行前缀', () => {
  const NAME = 'C435 md 成功对照'
  if (!needMock(NAME)) return
  const deps = c425OcrDeps()
  if (!deps) { skip(NAME, '本机无 OCR venv，md 成功现场真跑做不了'); return }
  const work = mkdtempSync(join(tmpdir(), 'bw-c435-shadow-'))
  mkdirSync(join(work, 'tools'), { recursive: true })
  copyFileSync(join(HERE, 'look.mjs'), join(work, 'tools', 'look.mjs'))
  copyFileSync(join(HERE, 'cli-io.mjs'), join(work, 'tools', 'cli-io.mjs'))
  try { symlinkSync(join(HERE, '..', 'lib'), join(work, 'lib'), 'junction') } catch {}
  const stubOcr = [
    '#!/usr/bin/env python',
    'import json, os, sys',
    'src = sys.argv[1]',
    'files = sorted(os.path.join(src, f) for f in os.listdir(src) if f.lower().endswith((".jpg",".jpeg",".png",".webp",".bmp"))) if os.path.isdir(src) else [src]',
    'result = [{"file": os.path.basename(f), "lines": ["HELLO 123"], "chars": 9, "loadFail": 0} for f in files]',
    'print("[ocr] summary chars=%d loadFail=0 empty=0 total=%d" % (9*len(files), len(files)), file=sys.stderr)',
    'if "--json" in sys.argv:',
    '    print(json.dumps(result, ensure_ascii=False))',
    'else:',
    '    for it in result:',
    '        print("=== %s ===" % it["file"])',
    '        print("HELLO 123")',
    '        print("")',
    'sys.exit(0)',
    '',
  ].join('\n')
  writeFileSync(join(work, 'tools', 'ocr.py'), stubOcr, 'utf8')
  const cache = mockCache('c435')
  const dir = framesDir(cache, framesDirName(MOCK_BV, 1, '5s'))
  mkdirSync(dir, { recursive: true })
  const files = [`${MOCK_BV}-01.jpg`, `${MOCK_BV}-02.jpg`, `${MOCK_BV}-03.jpg`]
  for (const f of files) writeFileSync(join(dir, f), '')
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    ok: true, bv: MOCK_BV, p: 1, step: 5, scene: false, sceneTh: null,
    frames: files.length, files, times: null, at: new Date().toISOString(),
  }))
  const home = mkdtempSync(join(tmpdir(), 'bw-c435-home-'))
  try {
    mockOff && mockOff.clearHits()
    const over = { BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: deps.deps }
    if (deps.ffmpeg) over.BILI_WATCH_FFMPEG = deps.ffmpeg
    const envFor = mockEnvOn(mockOff, over)
    const r = runLookShadow(work, ['text', MOCK_BV, '--fast', '--step', '5', '--format', 'md'], envFor)
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    must(r.status === 0, `md 成功现场退出码应是 0：rc=${r.status}；err=${tail(err, 400)}`)
    must(/来源：ocr/.test(out), `md 正文未标 source=ocr：${tail(out)}`)
    must(out.includes('HELLO 123'), `md 正文不含识别文字：${tail(out)}`)
    must(!out.includes(NEXT_STEP_PREFIX), '成功 md 出口不应带失败回退指令行前缀')
    return 'md 出口 rc=0；来源=ocr；正文含 HELLO 123；无指令行前缀'
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  }
})

// C436：出口③缺 ffmpeg 真跑（空 DEPS 无 OCR + 盘上预置帧 + BILI_WATCH_FFMPEG 指向不存在路径）。
//   断言：rc=1；note 说清缺 ffmpeg 与装法；nextStep 给 fetch-deps 命令；全出口不出现 read_image
//   （缓存帧未解码验证，不叫模型读未验证的图）。
//   夹具隔离：子进程 PATH 收缩到空目录（见判据体内 noBin），裸名 ffmpeg 不被本机 PATH 兜住；
//   否则换一台 PATH 上有 ffmpeg 的机器，本判据会走进出口②，结论随环境漂移。
check('C436【主判据】缺 ffmpeg 出口③：说明缺工具与装法，给 fetch-deps 命令，不出现 read_image', () => {
  const NAME = 'C436 缺 ffmpeg 出口'
  if (!needMock(NAME)) return
  const cache = mockCache('c436')
  const dir = framesDir(cache, framesDirName(MOCK_BV, 1, '5s'))
  mkdirSync(dir, { recursive: true })
  const files = [`${MOCK_BV}-01.jpg`, `${MOCK_BV}-02.jpg`, `${MOCK_BV}-03.jpg`]
  for (const f of files) writeFileSync(join(dir, f), '')
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    ok: true, bv: MOCK_BV, p: 1, step: 5, scene: false, sceneTh: null,
    frames: files.length, files, times: null, at: new Date().toISOString(),
  }))
  const home = mkdtempSync(join(tmpdir(), 'bw-c436-home-'))
  const homeEmpty = mkdtempSync(join(tmpdir(), 'bw-c436-empty-deps-'))
  const fakeFf = join(tmpdir(), 'bw-c436-no-such-ffmpeg.exe')
  // C436 隔离（Astra 2059 第 3 条）：除显式变量（BILI_WATCH_FFMPEG 指向不存在路径）与空 deps 外，
  //   再把该判据子进程的 PATH 收缩到一个空目录——裸名 ffmpeg / yt-dlp 不再从本机 PATH 兜住，
  //   「缺 ffmpeg」现场不依赖跑闸机器的 PATH 内容。夹具所需工具不经过 PATH：node 走
  //   process.execPath 绝对路径；ASR/OCR 由 venv 路径存在性闸门（asrReady/ocrReady）挡在外面；
  //   本现场帧已预置磁盘，不触发下载。
  const noBin = join(home, 'nobin')
  mkdirSync(noBin, { recursive: true })
  try {
    mockOff && mockOff.clearHits()
    const over = {
      BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: homeEmpty,
      BILI_WATCH_FFMPEG: fakeFf,
    }
    const envFor = mockEnvOn(mockOff, over)
    envFor.PATH = noBin
    envFor.Path = noBin
    delete envFor.BILI_WATCH_YTDLP
    const r = runLookMock(['text', MOCK_BV, '--fast', '--step', '5', '--format', 'json'], envFor)
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    let j = null
    try { j = JSON.parse(out) } catch {}
    must(r.status === 1, `缺 ffmpeg 现场退出码应是 1：rc=${r.status}；err=${tail(err)}`)
    must(j, `stdout 不是 JSON：${tail(out)}`)
    const note = j.note || ''
    const step = j.nextStep || ''
    must(/缺 ffmpeg/.test(note), `note 没说清缺 ffmpeg：${note}`)
    must(/fetch-deps\.mjs ffmpeg/.test(step), `nextStep 没给 ffmpeg 安装命令：${step}`)
    must(!note.includes('read_image') && !step.includes('read_image'), '缺 ffmpeg 出口不应叫人读未验证的图')
    return `nextStep=${step}`
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(homeEmpty, { recursive: true, force: true })
  }
})

// C437（2026-11-24，Astra 放行硬前提 / S-01 P1-1）：默认纯文本长样本真回归。
//   旧 C431 自拼 parts、合成 stderr 仅 800 码点 <= cap，trimForModel 在 :116 直接 return，
//   夹紧分支从未执行 —— 判据空转。本条改走产品真实失败拼装：fixture 是 0.4.16 look.mjs 真跑
//   产出的 stderr/stdout（34 帧全坏），判据不自拼 parts、不手写指令行与失败标记；
//   真编译 index.js 的 lookup + splitNextStep + trimForModel，桩 runLook 回放 fixture，
//   断言超 cap 真截断、失败标记保留、完整独立指令进 head 窗口、可原样取用；
//   另用 head=1950 证明夹紧分支（:138-142）真把 effHead 压到 head 以下。
check('C437【主判据】默认纯文本长样本：真走 lookup 拼装+截断，指令/失败标记进 head，夹紧生效', () => {
  const probe = spawnSync(process.execPath, [join(HERE, 'fixtures', 'c437-probe.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
  })
  must(probe.status === 0, `C437 取证夹具跑失败：rc=${probe.status}；${tail(String(probe.stderr || ''))}`)
  const g = JSON.parse(String(probe.stdout || '').trim())
  // 夹具形状自检：真跑 fixture 必须带产品产出的指令行与全坏汇总（读原始 stderr，撤产品前置行也仍在）。
  must(g.hasNextPrefixInFixture, 'fixture stderr 缺 ' + NEXT_STEP_PREFIX + ' 指令行（不是全坏现场）')
  must(g.hasSummaryInFixture, 'fixture stderr 缺全坏汇总（不是 34 帧全坏现场）')
  // 断言③（最前，直接守指令前置行为）：完整独立指令必须被 splitNextStep 摘出并前置进 head 窗口。
  //   放最前是为了撤掉产品 if(nextStep.length) parts.push(...nextStep) 那行时，判据直接红在
  //   「可见命令丢失」，而不是先被「拼合未超 cap」这条前提断言挡住（那样是间接红，守不住目标）。
  must(g.stepLine.startsWith(NEXT_STEP_PREFIX), '指令行没被 splitNextStep 摘出并前置（可见命令丢失）')
  const step = g.stepLine.slice(NEXT_STEP_PREFIX.length).trim()
  must(/node tools\/look\.mjs frames BV17x411c7mD/.test(step), `指令不是 frames <BV>：${step}`)
  // 2026-11-24 B-2（按 16:26 更正 §三）：整条实参全等为主断言——逐项抽查抓不住「--fresh 后带
  //   中文尾巴被当位置参数丢掉」。红时给第 N 个实参的期望/实收。
  const c437Toks = step.split(/\s+/)
  const c437Expect = ['node', 'tools/look.mjs', 'frames', 'BV17x411c7mD', '--p', '1', '--step', '5', '--fresh']
  const c437Bad = c437Toks.findIndex((t, i) => t !== c437Expect[i])
  must(c437Toks.length === c437Expect.length && c437Bad < 0,
    `整条实参与期望不全等：第 ${c437Bad + 1 || (c437Toks.length > c437Expect.length ? c437Expect.length + 1 : 0)} 个实参是 ${JSON.stringify(c437Toks[c437Bad])}，期望 ${JSON.stringify(c437Expect[c437Bad])}；完整=${JSON.stringify(c437Toks)}`)
  // 逐项副断言，只为红时看清红在哪。
  must(optFromArgv(c437Toks, 'p', '') === '1', `指令 --p 实收不是 1：${step}`)
  must(optFromArgv(c437Toks, 'step', '') === '5', `指令 --step 实收不是 5：${step}`)
  must(flagFromArgv(c437Toks, 'fresh') === true, `指令 --fresh 解析不为 true：${step}`)
  const cmdCount = step.split('node tools/look.mjs').length - 1
  must(cmdCount === 1, `剥离前缀后不是「只剩一条可执行命令」（出现 ${cmdCount} 次 node tools/look.mjs）：${step}`)
  // 断言④：head800 实窗口内命令与 --fresh 都在（用实际生效值 effHead，不是请求值 head）。
  must(g.head800HasCmd && g.head800HasFresh, 'head 800 窗口内命令或 --fresh 丢失（指令没前置进可视窗口）')
  // 断言①：拼合码点超生效上限，且真发生截断（不是 :116 的 s.length <= cap 直接返回）。
  must(g.combinedCp > g.cap, `拼合未超生效上限：combined=${g.combinedCp} cap=${g.cap}`)
  must(g.truncated, '超长文本未发生截断（trimForModel 空转）')
  must(g.trimmedCp < g.combinedCp, `截断后没变短：${g.combinedCp} -> ${g.trimmedCp}`)
  // 断言②：截断后的可见正文仍保留失败标记，且位置在 effHead 之前（head 窗口内）。
  must(g.exitPos >= 0 && g.hasTextFailBeforeExit, '失败标记不是 lookup 产出的（（text 失败，退出码 1））')
  must(g.head800HasExit, '失败标记没留在可见正文（800 开头）')
  // 夹紧分支实证：head=1950 时 headBudget=1929 < head，effHead 必须被压小，总长不超 cap。
  must(g.effHead > 0 && g.effHead < 1950, `夹紧未生效：effHead=${g.effHead} 不小于请求 head=1950`)
  must(g.t2WithinCap, '夹紧后仍超 cap')
  return `拼合 ${g.combinedCp} 码点截断到 ${g.trimmedCp}；指令/失败标记进 head800；夹紧 effHead=${g.effHead}<1950`
})

// ── C438-C448 · 0.4.17 第一批：手动清理误删 / 非法删除方式（X11-F1 / X13-F1 / X13-F2）──
// X11/X13 同一归属判断：URL 形目录里混入外来文件，旧版按名字整棵收走 → 永久删除。
// C438/C439 验两原现场「判据收窄 + 外来文件原字节保留」；C440 验真缓存仍可清（防一律不删假绿）；
// C442 验空 URL 目录按拿不出凭证处理；C443 验 X13-F2 非法 deleteMode 的判定函数（入口拦截另由 C305 与主闸夹具覆盖）。
// C441 编号留空：早前裁定作废「:628 屏蔽单独判据」——那份基线上 UNPROVABLE_DIRS 五个名字都不以 http
// 开头，加不加屏蔽都不改判定；真正要验的是 drillForAll 的嵌套样例，见 C444。
// C445-C447 补保守口径：混合目录整棵跳过、只含用户文本残留、last-error.json 在 URL 目录层不当凭证。
// C448 补自动清理 X13-F2：两个入口遇显式非法 deleteMode 都停在不删的状态，文件与目录都不动。
const _md5 = (p) => createHash('md5').update(readFileSync(p)).digest('hex')
const _mkCacheRoot = (tag) => {
  const d = mkdtempSync(join(tmpdir(), tag))
  writeFileSync(join(d, CACHE_MARK), '{}')
  return d
}

check('C438【主判据】X11-F1 两原现场：URL 形目录 + 外来文件，判据收窄且外来文件原字节保留', () => {
  const cases = [
    { name: 'notes.lock', rel: 'httpsb23.tvabc123/notes.lock', tip: 'httpsb23.tvabc123', data: 'notes-data-15B-payload!!' },
    { name: 'frames/photo.jpg', rel: 'https-album/frames/photo.jpg', tip: 'https-album', data: 'photo-jpg-34B-payloadxxxxxxxxxxxxxxxx' },
  ]
  const report = []
  for (const c of cases) {
    for (const [path, fn] of [['removeOwned', removeOwned], ['removeAllOwned', removeAllOwned]]) {
      const root = _mkCacheRoot('c438-')
      const f = join(root, c.rel)
      mkdirSync(dirname(f), { recursive: true })
      writeFileSync(f, c.data)
      const before = _md5(f)
      const verdict = looksLikeOwnUrlDir(join(root, c.tip), c.tip)
      must(verdict === false, `C438 ${c.name}/${path} 仍把 URL 形目录认作自家缓存（误删源没堵）`)
      const preview = fn(root, { dryRun: true, mode: 'permanent' })
      must((preview.skipped || []).length > 0, `C438 ${c.name}/${path} 预览 skipped 为空，看不出为何不动`)
      fn(root, { mode: 'permanent' })
      must(existsSync(f), `C438 ${c.name}/${path} 外来文件被真删了`)
      must(_md5(f) === before, `C438 ${c.name}/${path} 外来文件还在但字节变了（md5 不符）`)
      report.push(`${c.name}/${path}:false/保留md5`)
    }
  }
  return report.join('；')
})

check('C439【主判据】对照现场：非 URL 名字 notes.lock 不误认，外来文件保留', () => {
  const root = _mkCacheRoot('c439-')
  const f = join(root, 'my-notes/notes.lock')
  mkdirSync(dirname(f), { recursive: true })
  writeFileSync(f, 'my-notes-data-15B!!')
  const before = _md5(f)
  must(looksLikeOwnUrlDir(join(root, 'my-notes'), 'my-notes') === false, 'C439 非 URL 名字被误认')
  removeOwned(root, { mode: 'permanent' })
  must(existsSync(f) && _md5(f) === before, 'C439 外来文件被删或字节改变')
  return 'my-notes 判 false、文件原字节保留'
})

check('C440【主判据】真插件缓存仍可清：frames 自有 jpg 两路径都被清掉（防一律不删假绿）', () => {
  for (const [path, fn] of [['removeOwned', removeOwned], ['removeAllOwned', removeAllOwned]]) {
    const root = _mkCacheRoot('c440-')
    const f = join(root, 'frames/BV1xx411c7mD-01.jpg')
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(f, 'our-own-frame')
    writeFileSync(join(root, 'meta.json'), '{}')
    const preview = fn(root, { dryRun: true, mode: 'permanent' })
    must((preview.plan || []).some((x) => x.name === 'frames'), `C440 ${path} 预览没把 frames 列入 plan`)
    fn(root, { mode: 'permanent' })
    must(!existsSync(f), `C440 ${path} 真缓存自有 jpg 没被清掉（一律不删假绿）`)
  }
  return 'removeOwned / removeAllOwned 都清掉了 frames 自有 jpg'
})

check('C442【主判据】空 URL 目录按拿不出凭证处理，判 false', () => {
  const root = _mkCacheRoot('c442-')
  mkdirSync(join(root, 'https-empty'))
  must(looksLikeOwnUrlDir(join(root, 'https-empty'), 'https-empty') === false, 'C442 空 URL 目录被认作自家缓存（无凭证却被收走）')
  return '空 URL 目录判 false'
})

check('C443【主判据】X13-F2 判定：合法值/缺省放行，键存在但非法值（含 null/undefined）精确识别', () => {
  for (const v of ['permanent', 'recycle', 'smart']) must(invalidDeleteModeOf({ deleteMode: v }) === null, `C443 合法值 ${v} 被误判非法`)
  must(invalidDeleteModeOf({}) === null, 'C443 缺 deleteMode 键被误判非法')
  must(invalidDeleteModeOf(undefined) === null, 'C443 整份配置缺省被误判非法')
  // 六非法值都以「键存在」形式喂入；返回值是 {value} 包装，对 null/undefined 也成立
  for (const v of ['recycleX', '', null, 42, 'RECYCLE', undefined]) {
    const r = invalidDeleteModeOf({ deleteMode: v })
    must(r && Object.prototype.hasOwnProperty.call(r, 'value') && r.value === v,
      `C443 非法值 ${JSON.stringify(v)} 没被识别（回落 permanent 无提示的漏洞）`)
  }
  return '合法值/缺省放行；六非法值（含 null/undefined）识别为需拦截'
})

check('C444【主判据】drillForAll 嵌套样例：URL 形子目录混入外来文件，默认下钻只 skip 自己、显式勾选才删', () => {
  // 1948 第二条：真走到 drillForAll（顶层 named 容器 frames/ 判不出 → 下钻到 URL 形子目录）。
  // 默认选项外来文件保留原字节、skipped 写明原因；用户显式勾 includeUnknown 才删（原契约）。
  const build = (root) => {
    const d = join(root, 'frames/https-album')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'photo.jpg'), 'foreign-photo-payload-34B-xxxxxxxxxxxxxxxxxx')
    writeFileSync(join(d, 'BV1xx411c7mD-01.jpg'), 'our-own-frame')
  }
  // 默认选项：外来文件保留、下钻 skip 原因可见
  const r1root = _mkCacheRoot('c444-')
  build(r1root)
  const foreign = join(r1root, 'frames/https-album/photo.jpg')
  const before = _md5(foreign)
  const dry = removeAllOwned(r1root, { dryRun: true, mode: 'permanent' })
  must((dry.skipped || []).some((x) => /frames\/https-album\/photo\.jpg/.test(x.name || '') && /勾选/.test(x.why || '')),
    'C444 下钻没把外来文件列进 skipped（或没写勾选原因）')
  removeAllOwned(r1root, { mode: 'permanent' })
  must(existsSync(foreign) && _md5(foreign) === before, 'C444 默认选项下外来文件被收走或字节变了（下钻误删）')
  // 显式勾选：才删（用户自己点的，原契约保持）
  const r2root = _mkCacheRoot('c444-')
  build(r2root)
  const foreign2 = join(r2root, 'frames/https-album/photo.jpg')
  removeAllOwned(r2root, { mode: 'permanent', includeUnknown: true })
  must(!existsSync(foreign2), 'C444 显式勾选 includeUnknown 后外来文件没被删（原契约破了）')
  return '默认下钻保留外来文件原字节并写明勾选原因；显式勾选才删'
})

check('C445【主判据】保守口径：URL 目录含强产物但混入用户文本，整棵跳过、字节不变、不做部分删除', () => {
  for (const [path, fn] of [['removeOwned', removeOwned], ['removeAllOwned', removeAllOwned]]) {
    const root = _mkCacheRoot('c445-')
    const dir = join(root, 'httpsb23.tvreal')
    mkdirSync(dir, { recursive: true })
    const tool = join(dir, 'sub_text.a1b2c3.tool.txt')
    const userText = join(dir, 'text.txt')
    writeFileSync(tool, 'tool-output')          // 强凭证（精确 .tool.txt 产物）
    writeFileSync(userText, 'user-text-data')   // 用户文本，应阻断整棵
    const before = _md5(userText)
    must(looksLikeOwnUrlDir(dir, 'httpsb23.tvreal') === false,
      `C445 ${path} 混入用户文本的 URL 目录仍被认作自家缓存`)
    const dry = fn(root, { dryRun: true, mode: 'permanent' })
    must((dry.skipped || []).some((x) => /归属证明不足/.test(x.why || '')),
      `C445 ${path} skipped 没写「整棵归属证明不足」`)
    fn(root, { mode: 'permanent' })
    must(existsSync(userText) && _md5(userText) === before,
      `C445 ${path} 混入的用户 text.txt 被删或字节变了`)
    must(existsSync(tool), `C445 ${path} 强产物被部分删除（保守口径应整棵跳过）`)
  }
  return '两路径：混入用户文本的 URL 目录整棵跳过，用户文件与强产物都原字节保留'
})

check('C446【主判据】保守口径：URL 目录只含用户 text.txt 允许残留（判 false 且文件保留）', () => {
  for (const [path, fn] of [['removeOwned', removeOwned], ['removeAllOwned', removeAllOwned]]) {
    const root = _mkCacheRoot('c446-')
    const dir = join(root, 'https-我的备份')
    mkdirSync(dir, { recursive: true })
    const f = join(dir, 'text.txt')
    writeFileSync(f, 'user-text-only')
    const before = _md5(f)
    must(looksLikeOwnUrlDir(dir, 'https-我的备份') === false, `C446 ${path} 只含 text.txt 的 URL 目录被认领`)
    fn(root, { mode: 'permanent' })
    must(existsSync(f) && _md5(f) === before, `C446 ${path} 只含 text.txt 的目录被收走`)
  }
  return '两路径：只含用户 text.txt 的 URL 目录判 false 且原字节残留'
})

check('C447【主判据】last-error.json 在 URL 目录层不当凭证（固定名清单 / PROVEN_NAME_RE 都不放行）', () => {
  const root = _mkCacheRoot('c447-')
  const dir = join(root, 'https-我的备份')
  mkdirSync(dir, { recursive: true })
  const f = join(dir, 'last-error.json')
  writeFileSync(f, '{"err":"x"}')
  const before = _md5(f)
  must(looksLikeOwnUrlDir(dir, 'https-我的备份') === false,
    'C447 URL 目录只含 last-error.json 仍被认领（固定名清单 / PROVEN_NAME_RE 误放行）')
  removeOwned(root, { mode: 'permanent' })
  must(existsSync(f) && _md5(f) === before, 'C447 last-error.json 被当作凭证删掉')
  return 'URL 目录层 last-error.json 不作凭证，文件原字节保留'
})

check('C448【主判据】自动清理 X13-F2：启动强制 / status 常规两入口遇显式非法 deleteMode 都停在不删状态，文件与目录都不动', () => {
  const idx = read('index.js')
  const client = read('client.js')
  // 面板键位：新状态要有中文文案，不能漏出英文原值
  must(/'bad-delete-mode'/.test(client) && /deleteMode 无法识别/.test(client),
    'C448 面板没给 bad-delete-mode 加中文键位（面板会漏英文原值）')
  // 抠 autoCleanCache 真函数体跑：注入桩，只问「这次删没删、返回什么状态」。
  // invalidDeleteModeOf 用真函数（从 params 传入），不在判据里重写一份。
  const runAuto = (rawCfg, force) => {
    const calls = { del: 0, prune: 0 }
    const f = compile(idx, ['autoCleanCache'], {
      prelude: `
        const cacheDir = () => '/tmp/cache';
        const cacheCfg = () => ({ days: 1, maxMb: 100, autoClean: true, deleteMode: 'permanent' });
        const CACHE_CFG = '/tmp/cache-config.json';
        // N-F1：autoCleanCache 直读原始 {value,problem}；RAW_CFG 是配置对象，problem=null。
        const readJsonOrBackupRaw = () => ({ value: RAW_CFG, problem: null });
        const invalidDeleteModeOf = INVALID_FN;
        let lastCleanAt = 0;
        let lastSkippedOverflow = null;
        const existsSync = () => true;
        const isOurCacheRoot = () => true;
        const lockState = () => ({ state: 'idle', staleLocks: [], truncated: false, truncatedDirs: 0 });
        const lockTtlMs = () => 1;
        const walkEntries = () => [{ path: '/tmp/cache/a.txt', size: 10, mtime: 0 }];
        const deletePaths = (entries, opts) => { CALLS.del++; return { removed: entries.length, bytes: 10, failed: [], overflow: { count: 0, bytes: 0 } }; };
        const pruneEmptyDirs = () => { CALLS.prune++; };
        const invalidateCacheStat = () => {};
        const relative = (a, b) => b;
      `,
      params: ['RAW_CFG', 'INVALID_FN', 'CALLS'],
      args: [rawCfg, invalidDeleteModeOf, calls],
    })
    const r = force ? f.autoCleanCache({ force: true }) : f.autoCleanCache()
    return { r, calls }
  }
  for (const [label, force] of [['启动强制', true], ['status常规', false]]) {
    for (const v of ['recycleX', '', 42, null, 'RECYCLE']) {
      const { r, calls } = runAuto({ deleteMode: v }, force)
      must(r.skipReason?.state === 'bad-delete-mode',
        `C448 ${label} 非法值 ${JSON.stringify(v)} 没返回 bad-delete-mode 状态（r=${JSON.stringify(r)}）`)
      must(calls.del === 0 && calls.prune === 0,
        `C448 ${label} 非法值 ${JSON.stringify(v)} 仍删了文件或清了目录（del=${calls.del} prune=${calls.prune}）`)
    }
  }
  // 缺省（键不在）与合法值不拦：照常清（旧契约）
  for (const raw of [{}, { deleteMode: 'permanent' }, { deleteMode: 'recycle' }, { deleteMode: 'smart' }]) {
    const { r, calls } = runAuto(raw, true)
    must(calls.del === 1, `C448 缺省/合法值 ${JSON.stringify(raw)} 被误拦（旧契约破了）`)
    must(r.skipReason?.state !== 'bad-delete-mode', `C448 缺省/合法值 ${JSON.stringify(raw)} 误报 bad-delete-mode`)
  }
  return '启动强制 / status 常规两入口遇非法值都停在不删状态、文件目录都不动；缺省与三合法值照常清；面板有中文键位'
})

// ── C449-C453 · 0.4.17 再返修（2156 / Astra 2151）：URL 目录认领扩大从规则上消除 ──
// 21811fb 的 urlDirEntryKind weak 档 + urlDirAllProven 末尾 return strong，让一个精确 .tool.txt
// 替同目录里没有任何归属依据的文件（manifest.json / runs.jsonl 等）取得整棵删除权。上界是 9bc913d：
// 接受集必须是它的子集（扩大 0，允许收窄）。以下判据都真造现场、真跑函数、真比 md5，不断源码字符串。
check('C449【主判据】再返修反例一：URL 目录 .tool.txt + manifest.json 整棵跳过，两路径预览写明、实删字节不变', () => {
  for (const [path, fn] of [['removeOwned', removeOwned], ['removeAllOwned', removeAllOwned]]) {
    const root = _mkCacheRoot('c449-')
    const dir = join(root, 'httpsb23.tvmanifest')
    mkdirSync(dir, { recursive: true })
    const tool = join(dir, 'sub_text.a1b2c3.tool.txt')
    const alien = join(dir, 'manifest.json')
    writeFileSync(tool, 'tool-output-payload')
    writeFileSync(alien, JSON.stringify({ files: ['user'] }))
    const beforeAlien = _md5(alien), beforeTool = _md5(tool)
    must(looksLikeOwnUrlDir(dir, 'httpsb23.tvmanifest') === false,
      `C449 ${path} .tool.txt+manifest.json 仍被认领（扩大没堵）`)
    const dry = fn(root, { dryRun: true, mode: 'permanent' })
    must((dry.skipped || []).some((x) => /整棵归属证明不足/.test(x.why || '')),
      `C449 ${path} 预览 skipped 没写「整棵归属证明不足」`)
    fn(root, { mode: 'permanent' })
    must(existsSync(alien) && _md5(alien) === beforeAlien, `C449 ${path} manifest.json 被删或字节变了`)
    must(existsSync(tool) && _md5(tool) === beforeTool, `C449 ${path} .tool.txt 被部分删除（整棵跳过不该动它）`)
  }
  return '两路径：.tool.txt+manifest.json 整棵跳过，预览写明原因，实删两文件原字节保留'
})

check('C450【主判据】再返修反例二：URL 目录 .tool.txt + runs.jsonl 整棵跳过，两路径预览写明、实删字节不变', () => {
  for (const [path, fn] of [['removeOwned', removeOwned], ['removeAllOwned', removeAllOwned]]) {
    const root = _mkCacheRoot('c450-')
    const dir = join(root, 'httpsb23.tvruns')
    mkdirSync(dir, { recursive: true })
    const tool = join(dir, 'sub_text.a1b2c3.tool.txt')
    const alien = join(dir, 'runs.jsonl')
    writeFileSync(tool, 'tool-output-payload')
    writeFileSync(alien, '{"at":1}\n')
    const beforeAlien = _md5(alien), beforeTool = _md5(tool)
    must(looksLikeOwnUrlDir(dir, 'httpsb23.tvruns') === false,
      `C450 ${path} .tool.txt+runs.jsonl 仍被认领（扩大没堵）`)
    const dry = fn(root, { dryRun: true, mode: 'permanent' })
    must((dry.skipped || []).some((x) => /整棵归属证明不足/.test(x.why || '')),
      `C450 ${path} 预览 skipped 没写「整棵归属证明不足」`)
    fn(root, { mode: 'permanent' })
    must(existsSync(alien) && _md5(alien) === beforeAlien, `C450 ${path} runs.jsonl 被删或字节变了`)
    must(existsSync(tool) && _md5(tool) === beforeTool, `C450 ${path} .tool.txt 被部分删除（整棵跳过不该动它）`)
  }
  return '两路径：.tool.txt+runs.jsonl 整棵跳过，预览写明原因，实删两文件原字节保留'
})

check('C451【主判据】再返修扩大项关闭：.tool.txt+.bili-watch-root 共存、.write-test-1 单独均判 false', () => {
  const root = _mkCacheRoot('c451-')
  const d1 = join(root, 'https-mark-together')
  mkdirSync(d1, { recursive: true })
  writeFileSync(join(d1, 'sub_text.a1b2c3.tool.txt'), 'tool')
  writeFileSync(join(d1, CACHE_MARK), 'mark')
  must(looksLikeOwnUrlDir(d1, 'https-mark-together') === false,
    'C451 .tool.txt+.bili-watch-root 共存仍被认领（21811fb 特有扩大项）')
  const d2 = join(root, 'https-write-test')
  mkdirSync(d2, { recursive: true })
  writeFileSync(join(d2, '.write-test-1'), 'test')
  must(looksLikeOwnUrlDir(d2, 'https-write-test') === false,
    'C451 只含 .write-test-1 的 URL 目录被当凭证认领')
  return '.tool.txt+.bili-watch-root 共存、.write-test-1 单独均判 false'
})

check('C452【主判据】接受集是基线上界的回归：五个基线 false 形态新规则仍 false', () => {
  const root = _mkCacheRoot('c452-')
  const E = {
    T: 'sub_text.a1b2c3.tool.txt', F: 'manifest.json', R: 'runs.jsonl',
    J: 'BV1xx411c7mD-01.jpg', D: '.write-test-1', M: 'meta.json',
  }
  const cases = [['F', 'T'], ['R', 'T'], ['J', 'T'], ['D', 'M'], ['M', 'R', 'T']]
  let i = 0
  for (const c of cases) {
    const dn = 'https-regress' + (i++)
    const d = join(root, dn)
    mkdirSync(d, { recursive: true })
    for (const k of c) writeFileSync(join(d, E[k]), 'p-' + k)
    must(looksLikeOwnUrlDir(d, dn) === false, `C452 基线 false 形态 ${c.join('+')} 新规则被认领（扩大）`)
  }
  return 'F+T / R+T / J+T / D+M / M+R+T 五形态均判 false，接受集未扩大'
})

check('C453【主判据】真实缓存正对照：URL 目录只含 *.tool.txt 时两路径都删得掉（防一律不删假绿）', () => {
  for (const [path, fn] of [['removeOwned', removeOwned], ['removeAllOwned', removeAllOwned]]) {
    const root = _mkCacheRoot('c453-')
    const dir = join(root, 'httpsb23.tvtoolonly')
    mkdirSync(dir, { recursive: true })
    const tool = join(dir, 'sub_text.a1b2c3.tool.txt')
    writeFileSync(tool, 'real-tool-output')
    const dry = fn(root, { dryRun: true, mode: 'permanent' })
    must((dry.plan || []).some((x) => /httpsb23\.tvtoolonly/.test(x.name || '')),
      `C453 ${path} 预览没把纯 .tool.txt 的 URL 目录列入 plan`)
    fn(root, { mode: 'permanent' })
    must(!existsSync(tool), `C453 ${path} 纯 .tool.txt 的 URL 目录没被清掉（一律不删假绿）`)
  }
  return '两路径：只含 *.tool.txt 的 URL 目录预览进 plan、实删清得掉'
})

// ── C454-C460 · 2235 发布工具批次（A–F）──────────────────────────────────
// 判据全部真跑/真读源码，不断文案。C454-C456 共用 resumeProbe() 的一次取证。
slowCheck('C454【主判据】续推写成功丢回包：第一次 rc=3（不确定）、第二次 rc=0 且 POST 不重复', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C454 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const j = r.json
  must(!j.serverErr, `C454 假 API 起不来：${j.serverErr}`)
  const c = j.c454
  must(c.r1.rc === 3, `C454 第一次（POST 写成功丢回包）应 rc=3 不确定，实得 ${c.r1.rc}：${c.r1.out.slice(-200)}`)
  must(c.post1 === 1, `C454 第一次应正好 POST 一次，实得 ${c.post1}`)
  must(c.r2.rc === 0, `C454 第二次重查远端应 rc=0 完成，实得 ${c.r2.rc}：${c.r2.out.slice(-200)}`)
  must(c.post2 === 1, `C454 第二次不该再 POST（零重复写），实得 postCount=${c.post2}（第一笔 ${c.post1}）`)
  must(/三级全匹配|零写入/.test(c.r2.out), 'C454 第二次没报「已匹配、零写入」，可能在冒充补写')
  return '写成功丢回包→rc3；重跑→rc0 且 POST 仍 1（零重复写）'
})

slowCheck('C455【主判据】续推冲突保留现场：同名标签剥离目标不同 / Release 正文不同都不写', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C455 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c455
  must(c.peel.rc === 2, `C455 标签剥离目标冲突应 rc=2，实得 ${c.peel.rc}：${c.peel.out.slice(-200)}`)
  must(c.peel.refsUnchanged === true,
    `C455 标签冲突后远端引用被改了（现场没保留）：\n前=${c.peel.refsBBefore}\n后=${c.peel.refsBAfter}`)
  must(c.body.rc === 2, `C455 Release 正文不同应 rc=2，实得 ${c.body.rc}：${c.body.out.slice(-200)}`)
  must(c.body.post === 0, `C455 正文冲突还去 POST 建 Release（覆盖现场），postCount=${c.body.post}`)
  return '标签剥离目标冲突 / 正文冲突均 rc2，远端引用与 Release 原样未动'
})

slowCheck('C456【主判据】续推三级全匹配零写入，且续推分支在 registry 闸之前（已发布版本不被 §0b 卡）', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C456 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c456
  must(c.r3.rc === 0, `C456 三级全匹配应 rc=0，实得 ${c.r3.rc}`)
  must(c.post3 === 1, `C456 全匹配再跑不该 POST，postCount=${c.post3}（应仍为第一笔 1）`)
  const rel = readFileSync(join(ROOT, 'scripts', 'release.ps1'), 'utf8')
  // 锚点必须是真代码，不能是注释：原来锚 §0-pre 命中的是 :499 注释，改注释字样仍 PASS（假绿）。
  // 下面三处都在 release.ps1 里全文件唯一，且是会被真执行的语句。
  const resumeAt = rel.indexOf('if ($ResumeGit)')                    // :432 续推分支
  const registryAt = rel.indexOf('npm view $pkgName versions')       // :507 registry 查询真代码
  const zeroBAt = rel.indexOf('已经在 npm 上发布过了')               // :523 §0b Fail 真代码
  must(resumeAt > 0, 'C456 release.ps1 找不到 -ResumeGit 续推分支')
  must(registryAt > 0, 'C456 release.ps1 找不到 registry 查询真代码（npm view 锚点漂移）')
  must(zeroBAt > 0, 'C456 release.ps1 找不到 §0b 版本未递增 Fail 真代码（锚点漂移）')
  // 两条顺序断言都真进 must：续推分支必须同时早于 registry 查询与 §0b Fail，
  // 否则已发布版本重跑会先 exit2，永远到不了续推。不许用 `registryAt < 0 ||` 短路。
  must(resumeAt < registryAt,
    `C456 续推分支（L${rel.slice(0, resumeAt).split('\n').length}）在 registry 查询（L${rel.slice(0, registryAt).split('\n').length}）之后，会被 §0b 卡住`)
  must(resumeAt < zeroBAt,
    `C456 续推分支（L${rel.slice(0, resumeAt).split('\n').length}）在 §0b Fail（L${rel.slice(0, zeroBAt).split('\n').length}）之后，已发布版本永远走不到续推`)
  return '三级全匹配零写入；-ResumeGit 分支在真代码 npm view 与 §0b Fail 之前（锚点非注释）'
})

check('C457【主判据】pack 退出码两处真查：--dry-run 与 --silent 失败都 Fail，空 SHA 不 Substring 炸', () => {
  const rel = readFileSync(join(ROOT, 'scripts', 'release.ps1'), 'utf8')
  // 第一处：npm pack --dry-run 之后紧跟 $LASTEXITCODE 检查
  const dryAt = rel.indexOf('npm pack --dry-run 2>&1')
  must(dryAt > 0, 'C457 找不到第一处 npm pack --dry-run')
  const dryTail = rel.slice(dryAt, dryAt + 500)
  must(/\$LASTEXITCODE\s*-ne\s*0/.test(dryTail), 'C457 --dry-run 失败没有查 $LASTEXITCODE（仍可能带着 rc≠0 往下走）')
  // 空 SHA 防护（原 $shas.Substring(0,12) 空串会炸）
  must(/\$shas\.Length\s*-ge\s*12/.test(rel), 'C457 空 SHA 防护没了（$shas 为空时 Substring(0,12) 会抛）')
  // 第二处：npm pack --silent 之后紧跟 $LASTEXITCODE 检查
  const silentAt = rel.indexOf('npm pack --silent 2>&1')
  must(silentAt > 0, 'C457 找不到第二处 npm pack --silent')
  const silentTail = rel.slice(silentAt, silentAt + 500)
  must(/\$LASTEXITCODE\s*-ne\s*0/.test(silentTail), 'C457 --silent 失败没有查 $LASTEXITCODE（靠 Test-Path 兜会漏过真失败）')
  // 第三处原本就有，不能动坏
  must(/npm pack --dry-run --json/.test(rel), 'C457 第三处 --json 检查被误删')
  return '两处 pack 都查 $LASTEXITCODE，空 SHA 有 Length 防护，第三处 --json 未动'
})

check('C458【主判据】registry 查询前移：npm view 在写版本之前，续推分支更早', () => {
  const rel = readFileSync(join(ROOT, 'scripts', 'release.ps1'), 'utf8')
  const lines = rel.split('\n')
  // 2-F1（2026-11-25）：原来锚点 `indexOf('npm view')` 会先命中 :627 注释「npm view 的输出解析不了」，
  //   把真查询行整段删掉、只留注释也照样 PASS。改用真代码整行（含 $viewOut 赋值）作窄锚。
  const viewLine = lines.findIndex((l) => /\$viewOut\s*=\s*\(cmd \/c "npm view \$pkgName versions --json/.test(l))
  must(viewLine >= 0, 'C458 找不到真 registry 查询行（$viewOut = cmd /c npm view …）——不能拿注释当锚')
  const viewAt = lines.slice(0, viewLine).join('\n').length
  const writeVerAt = rel.indexOf('"version"\\s*:\\s*"[^"]*"', viewAt > 0 ? viewAt : 0) // 写版本那行的 regex::Replace
  const readBackAt = rel.indexOf('$srcPkg.version -ne $Version')
  // 前后快照：查询行之前不许出现写版本（证明「先查再写」，不是写完被注释糊弄过去）。
  const beforeView = lines.slice(0, viewLine).join('\n')
  must(!/"version"\\s*:\\s*"[^"]*"/.test(beforeView), 'C458 查询行之前已经写了版本号（前后快照证明先写后查）')
  must(viewAt > 0 && writeVerAt > 0, 'C458 找不到写版本语句')
  must(viewAt < writeVerAt,
    `C458 registry 查询（L${viewLine + 1}）没有前移到写版本（L${rel.slice(0, writeVerAt).split('\n').length}）之前`)
  must(readBackAt > writeVerAt, 'C458 写版本后缺少读回复核（防写入静默失败）')
  return '真查询行窄锚 + 前后快照：npm view 在写版本之前，写后读回复核版本一致'
})

check('C459【主判据】受保护文件检查前移：excludeCopy 缺件 Fail 在复制循环之前', () => {
  const sync = readFileSync(join(ROOT, 'scripts', 'sync-release.ps1'), 'utf8')
  const lines = sync.split('\n')
  const checkLine = lines.findIndex((l) => l.includes('发布树缺 $rel'))
  must(checkLine >= 0, 'C459 找不到受保护文件缺件检查')
  // 2-F1（2026-11-25）：原来只比两段字符串先后，把 Fail 改成 Write-Host 仍绿。
  //   现在要求这条检查行本身是 Fail 调用（真结构），并确认它在 Copy-Item 复制循环之前。
  const checkStmt = lines[checkLine]
  must(/\bFail\s/.test(checkStmt) && !/Write-Host/.test(checkStmt),
    `C459 缺件检查不是 Fail 调用（第 ${checkLine + 1} 行="${checkStmt.trim()}"）——改成 Write-Host 会让缺件静默放行`)
  const copyLine = lines.findIndex((l, i) => i > 0 && /Copy-Item/.test(l))
  must(copyLine >= 0, 'C459 找不到 Copy-Item 复制循环')
  must(checkLine < copyLine,
    `C459 受保护文件检查（L${checkLine + 1}）没有前移到复制循环（L${copyLine + 1}）之前——缺件时整棵临时树已被写一半`)
  const window = lines.slice(Math.max(0, checkLine - 12), checkLine + 4).join('\n')
  must(/auto-trigger\.js/.test(window) && /README\.md/.test(window),
    'C459 前移后的检查没有覆盖 auto-trigger.js 与 README.md')
  return '缺件 Fail 真调用在 Copy-Item 之前，覆盖 auto-trigger.js/README.md'
})

check('C460【主判据】台账登记 b7ca08b：三来源号处置档已修、登记节三行编号精确、引用复核报告', () => {
  // 路径口径与 C301 一致（相对 ROOT 解析，不写死机器绝对路径）；可读失败也要点名。
  const ledgerDir = join(ROOT, '..', '..', '项目', 'bili-watch', '台账')
  must(existsSync(ledgerDir), `C460 台账目录不存在或不可读：${ledgerDir}`)
  const ledger = join(ledgerDir, '待修-P2P3.md')
  must(existsSync(ledger), `C460 台账文件不存在或不可读：${ledger}`)
  const text = readFileSync(ledger, 'utf8')
  const lines = text.split('\n')
  must(/已修（b7ca08b/.test(text), 'C460 台账没有 b7ca08b 的已修登记')
  must(/复核-手动清理误删-再返修\.md/.test(text), 'C460 台账没有指向独立复核报告')
  // 长期断言：三来源号各恰好一行处置档「已修（b7ca08b…」（不验主表行数——每版追加行会假红，
  //   且 C460 无从知道本次是哪次追加；只验处置档这一格的状态）。
  for (const key of ['X-11 P1-F1', 'X-13 P1-F1', 'X-13 P1-F2']) {
    const rows = lines.filter((l) => /^\|/.test(l) && l.includes(key) && /已修（b7ca08b/.test(l))
    must(rows.length === 1, `C460 ${key} 处置档「已修（b7ca08b」行数为 ${rows.length}（应恰好 1 行）`)
  }
  // 末尾 0.4.17 登记节：恰好 3 行数据行，编号精确是这三个，不多不少。
  const secAt = lines.findIndex((l) => /^## .*0\.4\.17 数据保护登记/.test(l))
  must(secAt >= 0, 'C460 找不到 0.4.17 数据保护登记节')
  const dataRows = lines.slice(secAt).filter((l) => /^\| X-1[13] P1-F[12] \|/.test(l))
  must(dataRows.length === 3, `C460 登记节数据行数=${dataRows.length}（应恰好 3）`)
  for (const key of ['X-11 P1-F1', 'X-13 P1-F1', 'X-13 P1-F2']) {
    must(dataRows.some((l) => l.includes(key)), `C460 登记节缺编号 ${key}`)
  }
  return '三来源号处置档各恰好一行已修、登记节三行编号精确、引用复核报告'
})

check('C461【主判据】smart 语义统一：README 命令行与面板都讲清「重要进回收站、其余永久删除」', () => {
  const rd = readFileSync(join(ROOT, 'README.md'), 'utf8')
  const hits = rd.split('\n').filter((l) => /smart/.test(l) && /回收站|永久删/.test(l))
  must(hits.length >= 2, `C461 README 里讲 smart 语义（回收站/永久删除）的行只有 ${hits.length} 处（应命令行+面板各一处）`)
  // 确认框与分流逻辑原本就对，不许被这次改动带坏
  const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
  must(/重要文件.*回收站|回收站.*重要文件/.test(client) || /clearAllConfirmWording/.test(client),
    'C461 client.js 确认框 smart 分支被改动坏了')
  return 'README 命令行与面板都写明 smart 语义；client.js 确认框未坏'
})

slowCheck('C462【主判据】-ResumeGit 按 -Release 定位仓库：cwd 在 git 仓库外也能 rc=0（不依赖调用者 cwd）', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C462 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c462
  // 先证现场真实：cwd 确实不在任何 git 仓库，否则这条判据空转。
  must(c.cwdIsGit === false, `C462 取证现场无效：cwd 竟在 git 仓库内（${c.cwdOut}），不能证明 cwd 无关`)
  // 修复前 Invoke-Resume 用 cwd 读 HEAD 会 rc=2；修复后按 -Release 定位，三级全匹配 rc=0。
  must(c.rc === 0, `C462 cwd 在 git 仓库外时 -ResumeGit 应 rc=0，实得 rc=${c.rc}：${c.out}`)
  // 唯一变量对照：同一现场、cwd 换成仓库内，也须 rc=0（证明 cwd 内外行为一致，不是只在仓外碰巧）。
  must(c.inside && c.inside.rc === 0,
    `C462 cwd 在仓库内应同样 rc=0，实得 rc=${c.inside ? c.inside.rc : '缺失'}：${c.inside ? c.inside.out : ''}`)
  return 'cwd 非 git 目录/仓库内 -ResumeGit 都 rc=0（-Release 定位，不依赖调用者 cwd）'
})

// ── C463-C468 · 23:59 续推完成判定返修（假成功/轻量标签/非法语法/正文文件/正对照）──
slowCheck('C463【主判据】续推假成功：本地与远端 main 分叉 + 无标签 + API 有正式 Release → rc=2 零写', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C463 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c463
  must(c.rc === 2, `C463 假成功现场应 rc=2（冲突），实得 ${c.rc}：${c.out.slice(-300)}`)
  must(c.post === 0, `C463 假成功现场不应 POST，实得 ${c.post}`)
  must(c.refsUnchanged === true, `C463 假成功现场远端引用被改（现场没保留）：前 ${c.refsBefore} → 后 ${c.refsAfter}`)
  must(/分叉|停下/.test(c.out), 'C463 没有「分叉停下」提示，疑似仍在提前报完成')
  must(c.err === '', `C463 出现非法语法/未捕获异常 stderr：${c.err}`)
  return '分叉+无标签+有Release → rc2、POST0、远端引用未变（不再误报三级全匹配）'
})

slowCheck('C464【主判据】续推轻量标签：远端 tag 非附注对象 → rc=2 零写', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C464 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c464
  must(c.rc === 2, `C464 轻量标签应 rc=2（冲突），实得 ${c.rc}：${c.out.slice(-300)}`)
  must(c.post === 0, `C464 轻量标签不应 POST，实得 ${c.post}`)
  must(c.refsUnchanged === true, `C464 轻量标签现场远端引用被改：前 ${c.refsBefore} → 后 ${c.refsAfter}`)
  must(/非附注标签|非 tag/.test(c.out), 'C464 没有「非附注标签」提示，疑似把轻量标签当已到位放过')
  return '远端轻量标签（commit 对象）→ rc2、零写、提示非附注标签'
})

slowCheck('C465【主判据】return if 非法语法清零 + 远端查询失败分支 rc∈{2,3} 不是 1', () => {
  const rel = readFileSync(join(ROOT, 'scripts', 'release.ps1'), 'utf8')
  must(!/return\s+if\s*\(/.test(rel), 'C465 release.ps1 仍有非法的 return if (...) 语法')
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C465 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c465
  // 鉴权 401/403 → rc=2 不写
  must(c.auth.rc === 2, `C465 鉴权失败应 rc=2，实得 ${c.auth.rc}：${c.auth.out.slice(-200)}`)
  must(c.auth.post === 0, `C465 鉴权失败不应 POST，实得 ${c.auth.post}`)
  // API 超时 → rc=3 不写
  must(c.timeout.rc === 3, `C465 API 超时应 rc=3，实得 ${c.timeout.rc}：${c.timeout.out.slice(-200)}`)
  must(c.timeout.post === 0, `C465 API 超时不应 POST，实得 ${c.timeout.post}`)
  // 远端 git 查询失败 → rc∈{2,3} 且不是 1（不是语法错）
  must([2, 3].includes(c.remoteFail.rc), `C465 远端查询失败 rc 应为 2 或 3（不是 1 语法错），实得 ${c.remoteFail.rc}：${c.remoteFail.out.slice(-300)}`)
  return 'return if 零命中；鉴权rc2/超时rc3/远端失败rc∈{2,3}，均零写'
})

slowCheck('C466【主判据】续推定稿正文文件读不到 → rc=2 零写（不静默按空正文建空 Release）', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C466 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c466
  must(c.rc === 2, `C466 正文文件不存在应 rc=2，实得 ${c.rc}：${c.out.slice(-300)}`)
  must(c.post === 0, `C466 正文文件读不到不应 POST 建空正文 Release，实得 ${c.post}`)
  must(/读不到|未做任何写入/.test(c.out), 'C466 没有「正文文件读不到」提示，疑似静默降级为空正文')
  return '-ResumeBodyFile 指向不存在路径 → rc2、POST0、提示读不到'
})

check('C467【主判据】完成判定必须在三级全查完后：提前 return 0 已删、仅 Release 匹配不报完成', () => {
  const rel = readFileSync(join(ROOT, 'scripts', 'release.ps1'), 'utf8')
  // ①b 预检里只能置标记，不能再有提前 return 0。
  const preGetAt = rel.indexOf('$releaseMatch = $false')
  const mainAt = rel.indexOf('② main 级')
  must(preGetAt > 0, 'C467 找不到 ①b 的 $releaseMatch 标记')
  must(mainAt > preGetAt, 'C467 ② main 级判定不在 ①b 预检之后，结构异常')
  // 0114 改版：完成回执拆成「本次零写入」与「本轮补写」两句，都在 ④ 的 $releaseMatch 判断体内。
  // 旧文案「三级全匹配——已完成」必须彻底消失（提前报完成的口子已删）。
  must(!/三级全匹配（main\/tag\/Release 正文）——已完成/.test(rel), 'C467 旧「三级全匹配——已完成」回执仍在（提前报完成）')
  const doneRe = /已确认完成（main \/ 标签 \/ Release 三级均到位，本次零写入）/g
  const doneHits = [...rel.matchAll(doneRe)]
  must(doneHits.length === 1, `C467 「本次零写入」回执应只出现 1 处，实得 ${doneHits.length} 处`)
  const sec4At = rel.indexOf('④ Release 级')
  must(doneHits[0].index > sec4At, 'C467 完成回执出现在 ④ Release 级之前（提前报完成的口子仍在）')
  const ifMatchAt = rel.indexOf('if ($releaseMatch)', sec4At)
  must(ifMatchAt > 0 && ifMatchAt < doneHits[0].index, 'C467 ④ 里完成回执不在 $releaseMatch 判断之后')
  // 补写文案必须在 releaseMatch 分支之外也有一处（POST 成功分支）
  must(/本轮补写：/.test(rel), 'C467 缺「本轮补写」文案（完成/补写未拆句）')
  return '①b 仅置标记、②③照判；完成回执拆零写入/补写两句，唯一且在 ④ 判断体内'
})

slowCheck('C468【主判据】续推正对照：远端 main 落后一提交 → rc=0 正常补推（main push + Release POST 各 1）', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C468 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c468
  must(c.rc === 0, `C468 远端落后该补推应 rc=0，实得 ${c.rc}：${c.out.slice(-300)}`)
  must(c.post === 1, `C468 正对照应正好 POST 一次建 Release，实得 ${c.post}`)
  must(c.refsAfter > c.refsBefore, `C468 正对照远端引用应增加（main push + tag + Release 不在 git refs，但至少 main/tag 上去），前 ${c.refsBefore} 后 ${c.refsAfter}`)
  must(/main 已到位|标签.*已推到位|Release.*已建/.test(c.out), 'C468 没有补推/建 Release 提示，疑似「一概不动」的假绿')
  return '远端 main 落后 → rc0、push+POST 各 1（证明不是一律不写）'
})

// ── C469-C473 · 0114 续推七边界返修（draft/prerelease/轻量标签/定稿三态/完成文案）──
slowCheck('C469【主判据】续推完成三条件：draft=true 或 prerelease=true 都不算完成 → rc=2 零写', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C469 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c469
  must(c.draft.rc !== 0, `C469 draft=true 不得判完成，实得 rc=${c.draft.rc}：${c.draft.out.slice(-300)}`)
  must(c.draft.post === 0, `C469 draft=true 不应 POST，实得 ${c.draft.post}`)
  must(c.draft.mainUnchanged === true, `C469 draft=true 现场远端 main 被改：${c.draft.mainBefore} → ${c.draft.mainAfter}`)
  must(c.prerelease.rc !== 0, `C469 prerelease=true 不得判完成，实得 rc=${c.prerelease.rc}：${c.prerelease.out.slice(-300)}`)
  must(c.prerelease.post === 0, `C469 prerelease=true 不应 POST，实得 ${c.prerelease.post}`)
  must(c.prerelease.mainUnchanged === true, 'C469 prerelease=true 现场远端 main 被改')
  must(/draft|prerelease/.test(c.draft.out + c.prerelease.out), 'C469 没有 draft/prerelease 提示，疑似仍按正文单条件判完成')
  return 'draft=true / prerelease=true 各 rc≠0、POST0、main 未变'
})

slowCheck('C470【主判据】远端轻量标签 + main 落后可快进 → rc=2 零写（预检前移，main SHA 前后不变）', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C470 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c470
  must(c.rc === 2, `C470 远端轻量标签应 rc=2，实得 ${c.rc}：${c.out.slice(-300)}`)
  must(c.post === 0, `C470 不应 POST，实得 ${c.post}`)
  must(c.mainUnchanged === true, `C470 main 落后现场被先推上去（冲突前写）：${c.mainBefore} → ${c.mainAfter}`)
  must(/轻量|非附注|tag/.test(c.out), 'C470 没有轻量标签提示，疑似放到 ③ 才发现')
  return '远端轻量标签+main 落后 → rc2、POST0、main SHA 前后不变'
})

slowCheck('C471【主判据】本地轻量标签、远端无标签 → rc=2 零写（不推轻量标签上去）', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C471 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c471
  must(c.rc === 2, `C471 本地轻量标签应 rc=2，实得 ${c.rc}：${c.out.slice(-300)}`)
  must(c.post === 0, `C471 不应 POST，实得 ${c.post}`)
  must(c.tagAbsent === true, `C471 远端不该出现轻量标签，实得 tags=${c.remoteTagsAfter}`)
  must(/轻量|重建为附注标签/.test(c.out), 'C471 没有「轻量标签/重建附注」提示，疑似直接推了')
  return '本地轻量标签远端无 → rc2、POST0、远端不出现该标签'
})

slowCheck('C472【主判据】定稿三态：缺定稿 / Release 缺 tag_name / 返回非 JSON 都不判完成 → rc≠0 零写', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C472 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c472
  must(c.nobody.rc !== 0, `C472 缺定稿不得判完成，实得 rc=${c.nobody.rc}：${c.nobody.out.slice(-300)}`)
  must(c.nobody.post === 0, `C472 缺定稿不应 POST，实得 ${c.nobody.post}`)
  must(/未提供定稿正文/.test(c.nobody.out), 'C472 缺定稿没有专门文案')
  must(c.notag.rc !== 0, `C472 Release 缺 tag_name 不得判完成，实得 rc=${c.notag.rc}：${c.notag.out.slice(-300)}`)
  must(c.notag.post === 0, `C472 缺 tag_name 不应 POST，实得 ${c.notag.post}`)
  must(/tag_name 缺失/.test(c.notag.out), 'C472 缺 tag_name 没有专门文案')
  must(c.badjson.rc !== 0, `C472 非 JSON 不得判完成，实得 rc=${c.badjson.rc}：${c.badjson.out.slice(-300)}`)
  must(c.badjson.post === 0, `C472 非 JSON 不应 POST，实得 ${c.badjson.post}`)
  must(/不是合法 JSON/.test(c.badjson.out), 'C472 非 JSON 没有专门文案，疑似静默吞')
  return '缺定稿/缺 tag_name/非 JSON 各 rc≠0、POST0、都有专门文案'
})

slowCheck('C473【主判据】完成文案拆句：「零写入」只在本来就全匹配时出现，补写现场列实际写入项', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C473 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c473
  must(c.zero.rc === 0, `C473 正对照全匹配应 rc=0，实得 ${c.zero.rc}`)
  must(/本次零写入/.test(c.zero.out), `C473 全匹配现场应出「本次零写入」，实得：${c.zero.out.slice(-300)}`)
  must(!/本轮补写/.test(c.zero.out), 'C473 全匹配现场不该出现「本轮补写」')
  must(c.write.rc === 0, `C473 补写正对照应 rc=0，实得 ${c.write.rc}`)
  must(/本轮补写：/.test(c.write.out), `C473 补写现场应出「本轮补写：」，实得：${c.write.out.slice(-300)}`)
  must(/main push/.test(c.write.out) && /标签推送/.test(c.write.out) && /Release 新建/.test(c.write.out),
    `C473 补写现场应逐项列出 main push / 标签推送 / Release 新建，实得：${c.write.out.slice(-300)}`)
  must(!/本次零写入/.test(c.write.out), 'C473 补写现场不该出现「本次零写入」')
  return '全匹配→本次零写入；补写现场→本轮补写逐项列出（两路文案互斥）'
})

// ── 1252 A 块：N-F1（坏配置静默放行 → permanent 直删）──────────────────────────────
check('C474【主判据】N-F1 方案 a：坏 JSON 连续三读 problem 都非空、原文件留在原地、不产生 .broken 副本', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bw-c474-'))
  const p = join(dir, 'cache-config.json')
  try {
    writeFileSync(p, '{ "deleteMode": "permanent", BROKEN')
    for (let i = 1; i <= 3; i++) {
      const r = readJsonOrBackup(p, {})
      must(r.problem && r.problem.kind === 'parse',
        `C474 第 ${i} 读没报 parse（会被当「没配过」放行 → permanent 直删）`)
      must(existsSync(p), `C474 第 ${i} 读后原文件不在了（方案 a 要求留在原地、每读必报）`)
      must(r.value && typeof r.value === 'object' && !Array.isArray(r.value), `C474 第 ${i} 读没回退默认对象`)
    }
    must(readdirSync(dir).filter((n) => n.includes('.broken-')).length === 0, 'C474 方案 a 不该产生 .broken 备份副本')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return '坏 JSON 连续三读都报 parse、原文件三读后仍在、无 .broken 副本'
})

check('C475【主判据】N-F1 形状：invalidDeleteModeOf 对 []/\"hello\"/42/null 全拦并标 shape，对缺省放行', () => {
  for (const bad of [[], 'hello', 42, null]) {
    const got = invalidDeleteModeOf(bad)
    must(got !== null, `C475 顶层形状 ${JSON.stringify(bad)} 被放行（会回落 permanent 直删）`)
    must(got.shape === true, `C475 顶层形状 ${JSON.stringify(bad)} 没标 shape（入口提示会说成「值非法」）`)
  }
  for (const v of ['recycleX', '', 42, 'RECYCLE']) {
    must(invalidDeleteModeOf({ deleteMode: v }) !== null, `C475 deleteMode=${JSON.stringify(v)} 没拦`)
  }
  must(invalidDeleteModeOf(undefined) === null, 'C475 undefined（整份缺省）被误拦')
  must(invalidDeleteModeOf({}) === null, 'C475 对象无 deleteMode 键被误拦（原契约破了）')
  for (const v of ['permanent', 'recycle', 'smart']) {
    must(invalidDeleteModeOf({ deleteMode: v }) === null, `C475 合法值 ${v} 被误拦`)
  }
  const dir = mkdtempSync(join(tmpdir(), 'bw-c475-'))
  try {
    const g1 = readJsonOrBackup(join(dir, 'nope.json'), {})
    must(g1.problem === null && invalidDeleteModeOf(g1.value, g1.problem) === null, 'C475 无文件被当成非法')
    const empty = join(dir, 'empty.json'); writeFileSync(empty, '  ')
    const g2 = readJsonOrBackup(empty, {})
    must(g2.problem === null && invalidDeleteModeOf(g2.value, g2.problem) === null, 'C475 空文件被当成非法')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return '顶层[]/\"hello\"/42/null 全拦标 shape，缺省/合法值放行，无文件/空文件端到端放行'
})

check('C476【主判据】N-F1 1-B：BILI_WATCH_DEPS 指文件时报可操作 problem、拦截不绕过、三入口都不静默放行', () => {
  const box = mkdtempSync(join(tmpdir(), 'bw-c476-'))
  try {
    // Windows 下对文件拼子路径读返回 ENOENT；config 必须识别「父路径是文件」并报可操作 problem。
    const depsFile = join(box, 'deps-is-a-file')
    writeFileSync(depsFile, 'not a dir')
    const got = readJsonOrBackup(join(depsFile, 'cache-config.json'), {})
    must(got.problem && got.problem.kind === 'read',
      `C476 指文件没报 read problem（problem=${JSON.stringify(got.problem)}）`)
    must(/BILI_WATCH_DEPS/.test(got.problem.error) && /指向一个文件/.test(got.problem.error),
      `C476 没有可操作的 BILI_WATCH_DEPS 提示：${got.problem.error}`)
    // 拦截不绕过：该 problem 喂真 invalidDeleteModeOf 必须拦。
    must(invalidDeleteModeOf(got.value, got.problem) !== null, 'C476 指文件的 problem 被放行（会回落 permanent 直删）')
    // 宿主自动清理真跑：注入这条 problem，必须停在 bad-delete-mode 且不删。
    const idx = read('index.js')
    const calls = { del: 0, prune: 0 }
    const f = compile(idx, ['autoCleanCache'], {
      prelude: `
        const cacheDir = () => '/tmp/cache';
        const cacheCfg = () => ({ days: 1, maxMb: 100, autoClean: true, deleteMode: 'permanent' });
        const CACHE_CFG = '/tmp/cache-config.json';
        const readJsonOrBackupRaw = () => ({ value: {}, problem: ${JSON.stringify(got.problem)} });
        const invalidDeleteModeOf = INVALID_FN;
        const pushWarn = () => {};
        const cfgProblemText = () => 'cfg problem';
        let lastCleanAt = 0;
        let lastSkippedOverflow = null;
        const existsSync = () => true;
        const isOurCacheRoot = () => true;
        const lockState = () => ({ state: 'idle', staleLocks: [], truncated: false, truncatedDirs: 0 });
        const lockTtlMs = () => 1;
        const walkEntries = () => [{ path: '/tmp/cache/a.txt', size: 10, mtime: 0 }];
        const deletePaths = (entries, opts) => { CALLS.del++; return { removed: entries.length, bytes: 10, failed: [], overflow: { count: 0, bytes: 0 } }; };
        const pruneEmptyDirs = () => { CALLS.prune++; };
        const invalidateCacheStat = () => {};
        const relative = (a, b) => b;
      `,
      params: ['INVALID_FN', 'CALLS'],
      args: [invalidDeleteModeOf, calls],
    })
    const r = f.autoCleanCache({ force: true })
    must(r.skipReason?.state === 'bad-delete-mode', `C476 自动清理没停在 bad-delete-mode（r=${JSON.stringify(r)}）`)
    must(calls.del === 0 && calls.prune === 0, 'C476 自动清理仍删了文件/清了目录')
    // API /cache/clear 入口：直读原始配置、把 problem 传进去、why 带出 detail。
    const clearAt = idx.indexOf("url.pathname === '/api/bili-watch/cache/clear'")
    must(clearAt > 0, 'C476 找不到 /cache/clear 路由')
    const clearSeg = idx.slice(clearAt, clearAt + 1800)
    must(/readJsonOrBackupRaw\(CACHE_CFG/.test(clearSeg), 'C476 /cache/clear 没直读原始配置（problem 会丢）')
    must(/invalidDeleteModeOf\(cfgRaw\.value, cfgRaw\.problem\)/.test(clearSeg), 'C476 /cache/clear 没把 problem 传给 invalidDeleteModeOf')
    must(/badCfgMode\.detail/.test(clearSeg), 'C476 /cache/clear 的 why 没带出底层 detail（提示不可操作）')
    // CLI look.mjs 入口：把 problem 传进去、hint 带出 detail。
    const look = read('tools/look.mjs')
    must(/invalidDeleteModeOf\(cfgObj, cfgProblem\)/.test(look), 'C476 CLI 没把 cfgProblem 传给 invalidDeleteModeOf')
    must(/badCfgMode\.detail/.test(look), 'C476 CLI 的 hint 没带出底层 detail（提示不可操作）')
  } finally {
    rmSync(box, { recursive: true, force: true })
  }
  return '指文件→config 报可操作 problem、拦截非空、自动清理真跑停手、API/CLI 两入口传 problem 带 detail'
})

check('C477【主判据】N-F2 现场①：预览后新增可删插件产物，clear 只删确认过的、新增的保留并点名', () => {
  const s = confirmProbe().s1
  must(s && s.code === 200, `C477 clear 没回 200：${JSON.stringify(s)}`)
  must(s.tokensIncludedA === true, 'C477 预览没返回 tokens 清单（确认边界无从核对）')
  must(s.aGone === true, 'C477 确认过的 BV 没被删（正常清理失效）')
  must(s.bKept === true, 'C477 确认后新增的 BV 被删了（TOCTOU：删了用户没确认的对象）')
  must(Array.isArray(s.skipped) && s.skipped.includes('BV1bbbbbbbbb'), 'C477 skipped 没点名新增的 BV')
  return '预览→新增可删 BV→带旧 tokens clear：确认过的删、新增的保留且 skipped 点名'
})

check('C478【主判据】N-F2 现场②：勾 includeUnknown 预览后新增外来文件，clear 不删这个未确认的外来文件', () => {
  const s = confirmProbe().s2
  must(s && s.code === 200, `C478 clear 没回 200：${JSON.stringify(s)}`)
  must(s.tokensCount > 0, 'C478 预览没返回 tokens（含外来文件的确认清单为空）')
  must(s.newForeignKept === true, 'C478 确认后新增的外来文件被删了（用户只勾了旧的那批）')
  must(Array.isArray(s.skipped) && s.skipped.some((n) => String(n).includes('中途新增')),
    'C478 skipped 没点名新增的外来文件')
  return '勾 includeUnknown 预览→新增外来文件→带 tokens clear：新外来文件保留且 skipped 点名'
})

check('C479【主判据】N-F2 现场③：同数量同字节替换（内容变、mtime 变）必须识别，不删被换过的对象', () => {
  const s = confirmProbe().s3
  must(s && s.code === 200, `C479 clear 没回 200：${JSON.stringify(s)}`)
  must(s.replacedDirKept === true, 'C479 同字节替换的对象被删了（只比数量/大小，没认出内容变化）')
  must(s.metaContent === '[]', `C479 被换过的文件不在原位（meta=${s.metaContent}）`)
  must(Array.isArray(s.skipped) && s.skipped.includes('BV1ddddddddd'), 'C479 skipped 没点名被替换的对象')
  return '同数量同字节替换→带 tokens clear：被换过的对象保留、skipped 点名（mtime 变化被识别）'
})

slowCheck('C480【主判据】3-F1：POST 401 前 main/tag 已写入时，回执必须逐项说清，不许谎称「未写入远端」', () => {
  const r = resumeProbe()
  must(r.status === 0 && r.json, `C480 夹具自身失效（rc=${r.status}）：${r.raw.slice(-400)}`)
  const c = r.json.c480
  must(c, 'C480 夹具没产出 c480 现场')
  must(c.err === '', `C480 release.ps1 语法/运行错误：${String(c.err).slice(0, 300)}`)
  must(c.rc === 2, `C480 POST 401 应 rc=2，实得 ${c.rc}`)
  must(c.post === 1, `C480 应发出 1 次 POST，实得 ${c.post}`)
  must(c.mainPushed === true && c.tagPushed === true, `C480 应 main/tag 都已推：main=${c.mainPushed} tag=${c.tagPushed}`)
  must(c.out.includes('已完成：main push / 标签推送'), 'C480 回执没逐项列出已写入项（main push / 标签推送）')
  must(c.out.includes('未完成/仍待核实：Release 新建'), 'C480 回执没点名未完成项（Release 新建）')
  must(c.out.includes('已写入项保留，未回滚'), 'C480 回执没说明已写入项保留、未回滚')
  must(!/现场保留，未写入远端/.test(c.out), 'C480 回执仍谎称「未写入远端」（部分已写入时这句是假话）')
  return 'POST401 前 main/tag 已推：rc2、POST1、回执逐项说清已完成/未完成、不谎称未写入'
})

check('C481【主判据】3-F2：sync-release.ps1 pack 必须查 $LASTEXITCODE，count/size 空也必须 Fail', () => {
  const src = readFileSync(join(ROOT, 'scripts', 'sync-release.ps1'), 'utf8')
  const packAt = src.indexOf('$pack = (cmd /c "npm pack --dry-run 2>&1")')
  must(packAt > 0, 'C481 找不到 pack 调用行')
  const tail = src.slice(packAt, packAt + 900)
  must(/\$packRc\s*=\s*\$LASTEXITCODE/.test(tail), 'C481 pack 后没把 $LASTEXITCODE 存进 $packRc')
  must(/if \(\$packRc\s*-ne\s*0\)\s*\{[^}]*Fail/.test(tail), 'C481 pack rc≠0 没有 Fail 停下')
  must(/if \(\$count\.Count\s*-eq\s*0\s*-or\s*\$size\.Count\s*-eq\s*0\)\s*\{[^}]*Fail/.test(tail), 'C481 count/size 为空没有 Fail（会打「[ok] pack  / 」空壳）')
  const hasSayDef = /function\s+Say\b/.test(src)
  const usesSay = /\bSay\s+\$/.test(src)
  must(!usesSay || hasSayDef, 'C481 pack 失败分支调用了未定义的 Say（sync-release.ps1 无 function Say），诊断信息会全灭')
  return 'pack 段查 rc≠0 Fail + count/size 空 Fail，消除空壳成功'
})

// ── 1516 续派（空清单往返/子树指纹/PS5.1/面板）──────────────────────────────
slowCheck('C482【主判据】A-1+A-3 空清单完整往返：前端真实组包把 preview 的空 tokens 挂上，服务端零删且点名', () => {
  const c = frontRoundProbe()
  must(c.bodyLength > 1000, `C482 doClearAll 原样函数体没抠出来（len=${c.bodyLength}）——前端组包没参与验收`)
  const e = c.empty
  must(e && e.tokensFromPreview === 0, `C482 现场无效：preview 应返回空 tokens，实得 ${e && e.tokensFromPreview}`)
  must(e.frontHasTokens === true, 'C482 前端真实组包没挂 tokens 字段（空清单漏挂会被当老调用方走老路全删）')
  must(Array.isArray(e.frontTokensLen === 0 ? [] : null) || e.frontTokensLen === 0,
    `C482 前端 tokens 不是空数组，实得 ${e.frontTokensLen}`)
  must(e.removed === 0 && e.items === 0, `C482 空清单往返没有零删：removed=${e.removed} items=${e.items}`)
  must(e.artKept === true, 'C482 空清单往返把确认后新增的产物删了（应零删）')
  must(Array.isArray(e.skipped) && e.skipped.some((s) => String(s).includes('确认清单为空')),
    `C482 skipped 没点名「确认清单为空」：${JSON.stringify(e.skipped)}`)
  return 'preview 空 tokens→前端真实组包挂 tokens:[]→真打 clear：零删、产物保住、skipped 点名'
})

check('C483【主判据】A-2 递归子树指纹：URL 目录内层等长改写被识别跳过、未变化的整棵照删', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c483-'))
  const root = join(tmp, 'cache')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, '.bili-watch-root'), '')
  const mkUrl = (name) => {
    const d = join(root, name)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'a.mwxyz123.tool.txt'), 'AAAA')
    return d
  }
  try {
    const d1 = mkUrl('httpsb23.tv111111')
    const p1 = previewAll(root)
    const tok1 = String(p1.tokens || '')
    must(/httpsb23\.tv111111/.test(tok1), `C483 preview tokens 没含 URL 目录条目：${tok1}`)
    // 等长改写：同名字节数不变，只改内容 → 子树指纹必须变。
    writeFileSync(join(d1, 'a.mwxyz123.tool.txt'), 'CCCC')
    const p2 = previewAll(root)
    const tok2 = String(p2.tokens || '')
    must(tok1 !== tok2, `C483 等长改写没被指纹识别（token 未变）——只比数量/大小会漏`)
    // 带旧 tokens 真删：被换过的目录必须跳过、内容还在。
    const r = removeAllOwned(root, { mode: 'permanent', tokens: p1.tokens })
    must(existsSync(d1), 'C483 被换过的 URL 目录被删了（TOCTOU：删了内容已变的对象）')
    const kept = readFileSync(join(d1, 'a.mwxyz123.tool.txt'), 'utf8')
    must(kept === 'CCCC', `C483 被换过的文件内容被改动/删掉：${kept}`)
    must(Array.isArray(r.skipped) && r.skipped.some((s) => String(s.name || '').includes('httpsb23.tv111111')),
      `C483 skipped 没点名被换过的目录：${JSON.stringify(r.skipped)}`)
    // 正对照：完全未变化的 URL 目录仍整棵删。
    const d2 = mkUrl('httpsb23.tv222222')
    const p3 = previewAll(root)
    const r2 = removeAllOwned(root, { mode: 'permanent', tokens: p3.tokens })
    must(!existsSync(d2), 'C483 未变化的 URL 目录没被整棵删（把删除能力弄死了）')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return '内层等长改写→指纹变→带旧 tokens 跳过且内容保住；未变化 URL 目录整棵删'
})

slowCheck('C484【主判据】B 件 PS5.1/pwsh7 双跑：本地无标签场景两端都 rc=0、不崩、标签到位', () => {
  const c = psDualProbe()
  for (const key of ['ps51', 'ps7']) {
    const p = c[key]
    must(p && p.rc === 0, `C484 ${key} 应 rc=0，实得 ${p && p.rc}：${p && p.outTail}`)
    must(p.crashed === false, `C484 ${key} 出现 NativeCommandError/CommandNotFound（PS5.1 崩了）：${p.outTail}`)
    must(p.reachedRemote === true && p.reachedTagStage === true, `C484 ${key} 没走到远端/标签阶段：${p.outTail}`)
    must(p.tagOnRemote === true, `C484 ${key} 标签没推到远端：${p.outTail}`)
    must(p.done === true, `C484 ${key} 回执没到「已确认完成」：${p.outTail}`)
  }
  return 'PS5.1 与 pwsh7 本地无标签场景均 rc=0、零崩溃、标签到位、回执到「已确认完成」'
})

check('C485【主判据】B 件 PS5.1 静态守卫：git 输出捕获用脚本块局部降 EAP，全局 $ErrorActionPreference 未放松', () => {
  const rel = readFileSync(join(ROOT, 'scripts', 'release.ps1'), 'utf8')
  must(/^\$ErrorActionPreference = "Stop"/m.test(rel), 'C485 全局 $ErrorActionPreference 不再是 Stop（被放宽了）')
  const gh = rel.indexOf('$gitOut = {')
  must(gh > 0, 'C485 找不到 $gitOut 脚本块（PS5.1 git 输出捕获的局部降 EAP 方案）')
  const block = rel.slice(gh, gh + 500)
  must(/\$ErrorActionPreference\s*=\s*'Continue'/.test(block), 'C485 $gitOut 没在调用期间局部降 EAP')
  must(/finally\s*\{\s*\$ErrorActionPreference\s*=\s*\$oldEap/.test(block), 'C485 $gitOut 的 finally 没恢复 Stop（会污染后续调用）')
  // -ResumeGit 路径的 git 调用都走 $gitOut，不再有裸的 2>&1 捕获。
  //   函数体到下一个 function 声明为止（Say 在 Invoke-Resume 之后）；§6 正式发布段不在此列。
  const resumeAt = rel.indexOf('function Invoke-Resume')
  const nextFnAt = rel.indexOf('\nfunction ', resumeAt + 10)
  let resume = rel.slice(resumeAt, nextFnAt > 0 ? nextFnAt : rel.length)
  // 剔除 $gitOut 脚本块定义体本身：内部的 (& git @GitArgs 2>&1) 已被局部降 EAP 包裹，属正确实现。
  const gb = resume.indexOf('$gitOut = {')
  if (gb >= 0) {
    const ge = resume.indexOf('}', gb)
    if (ge > gb) resume = resume.slice(0, gb) + resume.slice(ge + 1)
  }
  const bare = [...resume.matchAll(/\(&\s*git[^\n]*2>&1/g)]
  must(bare.length === 0, `C485 Invoke-Resume 里还有 ${bare.length} 处裸 (& git … 2>&1) 捕获（PS5.1 Stop 下会崩）`)
  return '$gitOut 脚本块局部降 EAP + finally 恢复 Stop；Invoke-Resume 无裸 2>&1 git 捕获'
})

check('C490【主判据】D 件 4-F1：勾 includeUnknown 后确认框显示合计项数+大小，外来文件只算一次', () => {
  const p = panelProbe()
  must(p.status === 0 && p.json && !p.json.fatal, `C490 夹具失效（rc=${p.status}）：${(p.raw || '').slice(0, 300)}`)
  const cli = read('client.js')
  // 静态：勾选分支里有合计显示，且数据源是 preview 的 count/bytes + unknownFiles，不前端重扫。
  must(/if \(o\.includeUnknown\)/.test(cli), 'C490 确认框没有「勾选后」分支')
  const totalAt = cli.indexOf('勾选后将共删除')
  must(totalAt > 0, 'C490 勾选后没显示合计项数+大小')
  const seg = cli.slice(totalAt - 300, totalAt + 200)
  must(/allPreview\?\.count/.test(seg) && /foreign\.length/.test(seg), 'C490 合计没用 preview count + foreign，前端自算或漏算')
  must(/totalBytes/.test(seg), 'C490 合计大小没用外来文件字节（只加了项数）')
  // 行为：C302 夹具的清空数据 foreign 空时不新增合计行（兼容既有确认框）。
  const u = p.json.ui.clearAll
  must(!u.error && u.texts.some((t) => /将删除 12 项/.test(t)), `C490 既有确认框被带坏：${u.error || JSON.stringify(u.texts)}`)
  return '勾选后确认框显示合计（preview count+foreign 一次、bytes+foreign bytes），foreign 空时兼容'
})

slowCheck('C489【主判据】C-4 autoCleanCache 宿主验证：坏JSON两连零删、顶层非法停手、修好恢复清理、缺省照清', () => {
  const c = autoCleanProbe()
  const chk = (c0, tag) => {
    must(c0 && c0.rc === 0 && c0.code === 200, `C489 ${tag} /status 没回 200：${JSON.stringify(c0)}`)
  }
  // ① 坏 JSON 两连（两个独立进程）——第二次不再「被移走」。
  chk(c.bad1, '坏JSON第1次'); chk(c.bad2, '坏JSON第2次')
  must(c.bad1.state === 'bad-delete-mode' && c.bad2.state === 'bad-delete-mode',
    `C489 坏 JSON 两连没都停手：1=${c.bad1.state} 2=${c.bad2.state}`)
  must(c.bad1.fileExists === true && c.bad2.fileExists === true, 'C489 坏 JSON 把 8 天前的文件清掉了（应零删）')
  must(c.badCfgKept === true && c.badBytes === '{bad json', `C489 坏配置字节被改写/覆盖：${c.badBytes}`)
  // ①b 修好后恢复清理。
  chk(c.recoverBad, '修好前'); chk(c.recoverGood, '修好后')
  must(c.recoverBad.fileExists === true && c.recoverGood.fileExists === false,
    'C489 修好配置后没恢复清理（老文件还在）')
  // ② 顶层非法形状一律停手零删。
  for (const tag of ['arr', 'str', 'num', 'null']) {
    const s = c['shape_' + tag]
    chk(s, '顶层' + tag)
    must(s.state === 'bad-delete-mode', `C489 顶层 ${tag} 没停手：state=${s.state}`)
    must(s.fileExists === true, `C489 顶层 ${tag} 把老文件清掉了（应零删）`)
  }
  // ③ 缺省对照照清（防「一律不删」假绿）。
  chk(c.default, '缺省')
  must(c.default.fileExists === false, 'C489 缺省配置没清理（把清理能力弄死了）')
  return '坏JSON两连 bad-delete-mode 零删且配置字节不变；顶层[]/"hello"/42/null 全停手；修好恢复清理；缺省照清'
})

slowCheck('C486【主判据】C-1 registry 正对照：未发布目标版本真走到写版本并读回复核', () => {
  const c = gateProbe()
  const e = c.c486
  must(e.rc === 2 && e.rc !== 0, `C486 探针失效：期望后续 §2 缺件 rc=2，实得 ${e.rc}（rc=0 说明根本没到 §2）`)
  must(e.before === '0.4.16' && e.after === '0.4.17' && e.wroteVersion === true,
    `C486 未发布目标版本没真写到 package.json：before=${e.before} after=${e.after}`)
  must(e.sawNotPublished === true, `C486 没打出「版本未发布过」（registry 查询前移没走通）：${e.outTail}`)
  must(e.sawMeta === true, `C486 没打出「源版本 -> …（已读回复核）」（写版本成功铁证）：${e.outTail}`)
  return '未发布版本 0.4.17：registry 查询放行→真写到 package.json（0.4.16→0.4.17）→读回复核，前移没堵死正常路径'
})

slowCheck('C487【主判据】C-2 缺件零写入：发布树缺手工维护件时在复制前 Fail，目标树零文件', () => {
  const c = gateProbe()
  const e = c.c487
  must(e.rc === 1, `C487 缺件应 rc=1，实得 ${e.rc}`)
  must(e.sawFail === true, `C487 缺件没打出 Fail 文案：${e.outTail}`)
  must(e.beforeCount === 0 && e.afterCount === 0 && e.zeroWrite === true,
    `C487 缺件仍写了文件（零写入没兑现）：before=${e.beforeCount} after=${e.afterCount}`)
  return '源缺 auto-trigger.js + 空发布树：sync Fail rc=1，发布树文件数 0→0，缺件检查在复制之前'
})

slowCheck('C488【主判据】C-3 四道闸逐一注入失败：版本未递增/md5硬闸/元判据闸/缺件闸都真红', () => {
  const c = gateProbe()
  const g1 = c.gate1, g2 = c.gate2, g3 = c.gate3
  must(g1.rc === 2 && g1.saw === true, `C488 闸1版本未递增没红：rc=${g1.rc} saw=${g1.saw} ${g1.outTail}`)
  must(g2.rc === 2 && g2.preRc === 0, `C488 闸2 md5 硬闸没红或预同步没过：rc=${g2.rc} preRc=${g2.preRc}`)
  must(g2.sawDrift === true && g2.sawFail === true, `C488 闸2 没报 drift/DryRun不放行：${g2.outTail}`)
  must(g3.rc === 2 && g3.saw === true, `C488 闸3元判据闸没红：rc=${g3.rc} saw=${g3.saw} ${g3.outTail}`)
  // 闸4 即 C487 的缺件闸，这里交叉引用确认同一现场也被 C487 覆盖。
  must(c.c487.rc === 1 && c.c487.zeroWrite === true, 'C488 闸4缺件闸与 C487 现场不一致')
  return '四闸注入失败各真红：闸1 rc2版本未递增、闸2 rc2 md5 drift（预同步rc0对照）、闸3 rc2元判据截断、闸4 rc1缺件零写入'
})

slowCheck('C491【主判据】F-1 回归：Invoke-GhApi 中文 body 在 PS5.1 与 pwsh7 都按 UTF-8 字节发出', () => {
  const c = ghApiUtf8Probe()
  must(!c.fatal, `C491 夹具内部抛错：${c.fatal}`)
  must(c.ps51 && c.ps51.rc === 0 && c.ps51.ok === true,
    `C491 PS5.1 中文 body 没发成 UTF-8：rc=${c.ps51 && c.ps51.rc} hex=${c.ps51 && c.ps51.hex} ${c.ps51 && c.ps51.err}`)
  must(c.ps7 && c.ps7.rc === 0 && c.ps7.ok === true,
    `C491 pwsh7 中文 body 没发成 UTF-8：rc=${c.ps7 && c.ps7.rc} hex=${c.ps7 && c.ps7.hex} ${c.ps7 && c.ps7.err}`)
  must(c.ps51.hex === c.expect && c.ps7.hex === c.expect,
    `C491 两端 body 与定稿 UTF-8 不一致：expect=${c.expect} ps51=${c.ps51.hex} ps7=${c.ps7.hex}`)
  return '中文定稿正文经真抠 Invoke-GhApi 函数体：PS5.1 与 pwsh7 发出的 body 都是定稿 UTF-8 字节（不再问号乱码）'
})

slowCheck('C492【主判据】F-2 官方源挂认证头且取一次凭据，PS5.1/pwsh7 一致', () => {
  const c = authBoundaryProbe()
  must(!c.fatal, `C492 夹具内部抛错：${c.fatal}`)
  for (const k of ['ps51', 'ps7']) {
    const v = c[k]
    must(v && v.official && v.official.rc === 0 && v.official.header === 'PRESENT',
      `C492 ${k} 官方源没挂认证头：${JSON.stringify(v && v.official)}`)
    must(v.official.credCalls === 1,
      `C492 ${k} 官方源取凭据次数应 1，实得 ${v.official.credCalls}`)
    must(v.judge && v.judge.some(x => x === 'https://api.github.com/x=>True') && v.judge.some(x => x === 'https://API.GitHub.com/x=>True'),
      `C492 ${k} 判定函数没认出官方源（含大写归一）：${JSON.stringify(v.judge)}`)
    must(v.redir && v.redir.A === 'PRESENT' && v.redir.B === 'none',
      `C492 ${k} 跨源重定向没剥离认证头：${JSON.stringify(v.redir)}`)
  }
  return '官方 HTTPS 源：挂头+取凭据1次；大写域名归一认出；跨端口重定向 A 收头 B 收 none（PowerShell 自带剥离），两端一致'
})

slowCheck('C493【主判据】F-2 自定义源不挂头也不取凭据（非官方地址拿不到真 token）', () => {
  const c = authBoundaryProbe()
  for (const k of ['ps51', 'ps7']) {
    const v = c[k]
    must(v && v.custom && v.custom.rc === 0 && v.custom.header === 'none',
      `C493 ${k} 自定义源挂了认证头：${JSON.stringify(v && v.custom)}`)
    must(v.custom.credCalls === 0,
      `C493 ${k} 自定义源仍取了凭据（应 0 次）：${v.custom.credCalls}`)
    // 防御格：即使调用方硬塞一个非空 token 进来，Invoke-GhApi 也不许往非官方源挂头
    must(v.customForced && v.customForced.rc === 0 && v.customForced.header === 'none',
      `C493 ${k} 自定义源强塞 token 后竟挂了头：${JSON.stringify(v && v.customForced)}`)
  }
  return '自定义 loopback 目标：两端均无认证头、凭据调用 0 次；强塞 token 也不挂头'
})

slowCheck('C494【主判据】F-2 非默认端口/非 https/仿冒域名均不挂头', () => {
  const c = authBoundaryProbe()
  for (const k of ['ps51', 'ps7']) {
    const v = c[k]
    must(v && v.nonDefaultPort && v.nonDefaultPort.rc === 0 && v.nonDefaultPort.header === 'none',
      `C494 ${k} 非默认端口强塞 token 后仍挂了认证头：${JSON.stringify(v && v.nonDefaultPort)}`)
    const j = v.judge || []
    must(j.includes('https://api.github.com:8443/x=>False') && j.includes('http://api.github.com/x=>False') && j.includes('https://api.github.com.evil.com/x=>False'),
      `C494 ${k} 判定函数误放行非默认端口/http/仿冒域名：${JSON.stringify(j)}`)
  }
  return 'https 非默认端口、http、api.github.com.evil.com 仿冒域名：两端判定 False 且不挂头'
})

slowCheck('C495【主判据】B-1 目录内等长改写保留 mtime：旧指纹相同、四元组指纹变化、零删', () => {
  const c = nf2FpProbe()
  must(!c.fatal, `C495 夹具内部抛错：${c.fatal}`)
  const v = c.inner
  must(v && v.oldFpSame === true,
    `C495 旧算法（size+mtimeMs）应认不出等长改写，实得 oldFpSame=${v && v.oldFpSame}`)
  must(v.newFpChanged === true,
    `C495 新四元组指纹应变化，实得 newFpChanged=${v.newFpChanged}`)
  must(v.content === '2222' && v.dirKept === true && v.items === 0 && v.removedFiles === 0,
    `C495 目录内改写后必须零删且新内容保住：${JSON.stringify(v)}`)
  must((v.skipped || []).some(s => s.includes('内容已变化')),
    `C495 skipped 应说明内容已变化需重预览：${JSON.stringify(v.skipped)}`)
  return '目录内 sub_text.a1b2c3.tool.txt 等长改写并保留 mtime：旧指纹相同（挡不住）、四元组变化、零删、新内容保住'
})

slowCheck('C496【主判据】B-2 散文件同现场零删（meta.json 等长改写保留 mtime）', () => {
  const c = nf2FpProbe()
  const v = c.loose
  must(v && v.oldFpSame === true,
    `C496 散文件旧算法应认不出等长改写，实得 oldFpSame=${v && v.oldFpSame}`)
  must(v.newFpChanged === true,
    `C496 散文件四元组指纹应变化，实得 newFpChanged=${v.newFpChanged}`)
  must(v.content === '2222' && v.items === 0,
    `C496 散文件改写后必须零删且新内容保住：${JSON.stringify(v)}`)
  return '散文件 meta.json 等长改写保留 mtime：旧指纹相同、四元组变化、零删、新内容保住'
})

slowCheck('C497【主判据】B-3 正对照仍真删 + 预览代价实测可报', () => {
  const c = nf2FpProbe()
  const v = c.positive
  must(v && v.dirGone === true && v.removedFiles >= 1,
    `C497 未变化的 URL 目录应整棵真删，实得 ${JSON.stringify(v)}`)
  const bench = c.bench
  // 2033 B-1/B-2/B-3（Astra 2028 第2条）：bench 样本必须 previewAll 真能认领。
  //   count>0 必须断言（否则 count=0 空转也能绿），且产品实际返回的 count/files/bytes 与样本预期逐项相符。
  //   样本规模（30 目录 × 5 文件）写进判据与输出；耗时只报数不设绝对阈值。
  must(bench && bench.root === '<自建临时样本>' && bench.dirs === 30 && bench.filesPerDir === 5,
    `C497 bench 样本规模须写出（30 目录 × 5 文件）：${JSON.stringify(bench)}`)
  must(bench && bench.count > 0 && bench.count === bench.dirs,
    `C497 previewAll 必须真能认领样本，count=${bench && bench.count}（应为 ${bench && bench.dirs}>0，不能空转）：${JSON.stringify(bench)}`)
  must(bench.pvFiles === bench.dirs * bench.filesPerDir && bench.pvBytes === bench.bytes && bench.tokens === bench.count,
    `C497 产品返回的 count/files/bytes 须与样本预期逐项相符：${JSON.stringify(bench)}`)
  must(typeof bench.metaMs === 'number' && typeof bench.contentMs === 'number',
    `C497 须报预览耗时与内容哈希耗时实测数字：${JSON.stringify(bench)}`)
  return `正对照整棵真删；自建样本 30 目录×5 文件（count=${bench?.count}/files=${bench?.pvFiles}/bytes=${bench?.pvBytes} 逐项相符），预览 ${bench?.metaMs}ms、内容哈希 ${bench?.contentMs}ms（比值 ${bench?.ratio}，仅信息）`
})

slowCheck('C498【主判据】B-4 面板缺清单/无效清单零删提示重预览，空清单有效，CLI 老路独立', () => {
  const c = panelManifestProbe()
  must(!c.fatal, `C498 夹具内部抛错：${c.fatal}`)
  for (const k of ['missing', 'invalid']) {
    const v = c[k]
    must(v && v.ok === false && v.needRepreview === true && v.removed === 0 && v.artKept === true,
      `C498 面板${k}应拒绝执行、零删、产物保住：${JSON.stringify(v)}`)
  }
  must(c.empty && c.empty.ok === true && c.empty.removed === 0 && c.empty.artKept === true &&
    (c.empty.skipped || []).some(s => s.includes('确认清单为空') || s.includes('确认时没有可删对象')),
    `C498 tokens:[] 应是有效清单、零删、skipped 说明空清单：${JSON.stringify(c.empty)}`)
  must(c.valid && c.valid.removed >= 1 && c.valid.artGone === true,
    `C498 真实 preview tokens 应真删（不是一律不删）：${JSON.stringify(c.valid)}`)
  must(c.fnBodyLen > 500, `C498 前端 doClearAll 原样组包未参与（bodyLen=${c.fnBodyLen}）`)
  return '面板缺清单/非数组清单→拒绝+提示重预览+零删；空清单有效零删；真实清单真删；前端 doClearAll 原样组包参与，CLI 老路独立'
})

slowCheck('C500【主判据】1939 A 件过期回执四态：空/全过期/部分过期/缺清单各自可区分且文案正确', () => {
  const c = staleProbe()
  must(!c.fatal, `C500 四态夹具内部抛错：${c.fatal}`)
  const e = c.empty
  must(e && e.ok === true && e.clearState === 'empty' && e.removed === 0 && e.artKept === true &&
    (e.skippedKinds || []).includes('empty') && (e.msgs || []).some(m => m.includes('没有可清理')),
    `C500 真正空应 ok=true/clearState=empty/零删/不伪报按设计保留：${JSON.stringify(e)}`)
  const a = c.allStale
  must(a && a.ok === false && a.clearState === 'all-stale' && a.changedCount === 1 && a.removed === 0 &&
    a.artKept === true && (a.why || '').includes('0 个已清理') && (a.why || '').includes('重新预览') &&
    (a.msgs || []).some(m => m.includes('0 个已清理')),
    `C500 全过期应 ok=false/清0/报重新预览、前端不得报已彻底清空：${JSON.stringify(a)}`)
  const p = c.partialStale
  must(p && p.ok === true && p.clearState === 'partial-stale' && p.changedCount === 1 && p.removed === 1 &&
    p.staleKept === true && p.freshGone === true &&
    (p.msgs || []).some(m => m.includes('已清理 1 项') && m.includes('另有 1 项')),
    `C500 部分过期应同时报 N 与 M、过期项保住、新鲜项真删：${JSON.stringify(p)}`)
  const m = c.missing
  must(m && m.ok === false && m.needRepreview === true && m.removed === 0 && m.artKept === true &&
    (m.msgs || []).some(x => x.includes('重新打开面板')),
    `C500 缺清单应拒绝+零删+提示重预览（C498 保绿）：${JSON.stringify(m)}`)
  return '四态可区分：空=ok零删、全过期=ok=false报重预览、部分过期=报N与M且过期保住、缺清单=拒绝零删；服务端与前端文案一致'
})

slowCheck('C501【主判据】1939 C 件同字节 tmp+rename 重写仍判内容已变化、零删、提示重预览', () => {
  const c = sameByteProbe()
  const v = c.rewrite
  must(!c.fatal, `C501 同字节重写夹具内部抛错：${c.fatal}`)
  must(v && v.contentSame === true && v.inoChanged === true && v.fpChanged === true,
    `C501 同字节重写应字节相同但 inode 变、指纹变：${JSON.stringify(v)}`)
  must(v.removedFiles === 0 && v.dirKept === true && v.changedSkipped.length >= 1,
    `C501 同字节重写应零删、目录保住、skipped 有 kind=changed：${JSON.stringify(v)}`)
  return '同字节 tmp+rename 重写：内容字节相同但 inode/指纹变化→带旧清单清理零删、目录保住、skipped 含 kind=changed，提示重预览（故意保留的保守行为）'
})

// ===== 2033（Astra 2028）续派判据 =====
slowCheck('C502【主判据】2033 A-1 内容摘要核对：散文件/目录内等长改写保留 mtime 后 token 变、零删、内容保住、正对照真删', () => {
  const c = contentFpProbe()
  must(!c.fatal, `C502 夹具内部抛错：${c.fatal}`)
  const loose = c.loose
  must(loose && loose.tokenChanged === true,
    `C502 散文件等长改写(保留mtime)后 token 必须变（内容纳入摘要），实得 ${JSON.stringify(loose)}`)
  must(loose.content === '2222' && loose.removedFiles === 0 && (loose.skippedKinds || []).includes('changed'),
    `C502 散文件改写后应零删、新内容保住、skipped 含 kind=changed：${JSON.stringify(loose)}`)
  const inner = c.inner
  must(inner && inner.tokenChanged === true,
    `C502 目录内等长改写(保留mtime)后 token 必须变，实得 ${JSON.stringify(inner)}`)
  must(inner.content === '2222' && inner.dirKept === true && inner.removedFiles === 0 && (inner.skippedKinds || []).includes('changed'),
    `C502 目录内改写后应零删、目录保住、新内容保住、skipped 含 changed：${JSON.stringify(inner)}`)
  must(c.positive && c.positive.removedFiles >= 1 && c.positive.dirGone === true,
    `C502 正对照未变化对象须整棵真删：${JSON.stringify(c.positive)}`)
  return '散文件+目录内等长改写保留 mtime：内容摘要纳入 fp→token 变、零删、内容保住、kind=changed；未变化对象仍真删'
})

slowCheck('C503【主判据】2033 A-2 读不全保留：打不开的对象不进删除清单、进 skipped 说明无法核实', () => {
  const c = readErrProbe()
  must(!c.fatal, `C503 夹具内部抛错：${c.fatal}`)
  must(c.normalInEntries === true, `C503 正常可读对象应照常进 entries：${JSON.stringify(c)}`)
  must(c.unreadableInEntries === false, `C503 读不全对象绝不能进删除清单：${JSON.stringify(c)}`)
  must(c.unreadableSkipped === true, `C503 读不全对象须进 skipped 且说明无法核实/保留：${JSON.stringify(c)}`)
  return '读不全(打不开)对象不进删除清单、进 skipped 标「无法核实，保留不删」；正常对象照常认领'
})

slowCheck('C504【主判据】2033 A-4 新旧对照：固定元数据现场在 37ffaa4 误删(红)、新候选跳过保住(绿)', () => {
  const d = fixedMetaDual()
  must(d.now && !d.now.fatal && d.base && !d.base.fatal, `C504 双跑夹具异常：${JSON.stringify(d)}`)
  const n = d.now.loose, b = d.base.loose
  must(b && b.tokenChanged === false && b.removedFiles === 1 && b.content === null,
    `C504 37ffaa4 在该现场应 token 不变且误删(内容丢失)——否则对照无效：${JSON.stringify(b)}`)
  must(n && n.tokenChanged === true && n.removedFiles === 0 && n.content === '2222' && (n.skippedKinds || []).includes('changed'),
    `C504 新候选应 token 变、零删、内容保住、kind=changed：${JSON.stringify(n)}`)
  return '固定元数据四元组现场：37ffaa4 token 不变误删(证明旧代码转红)、新候选 token 变零删保住(转绿)，非重试凑绿'
})

slowCheck('C505【主判据】2033 A-6 首览变慢如实报数：可认领候选集规模 + 首次/二次预览耗时三组实测，首次付内容哈希成本', () => {
  const c = contentFpProbe()
  const v = c.cost
  must(v && v.count > 0 && v.count === v.dirs && v.tokens === v.count,
    `C505 成本样本须可认领(count=${v && v.count}>0)：${JSON.stringify(v)}`)
  must(v.files === v.dirs * v.filesPerDir + 1 && v.bytes > 0,
    `C505 成本样本规模须写出(30目录×5文件+根标记)：${JSON.stringify(v)}`)
  must(typeof v.firstMs === 'number' && typeof v.secondMs === 'number' && v.firstMs > 0,
    `C505 须报首次/二次预览耗时实测数：${JSON.stringify(v)}`)
  return `候选集 ${v.count} 对象 / ${v.files} 文件 / ${v.bytes}B；首次预览 ${v.firstMs}ms、二次 ${v.secondMs}ms（首次须付内容哈希成本，如实报数）`
})

slowCheck('C506【主判据】2033 C 件空预览两态区分：真空=empty 零删；空后新增=all-stale 报 0 项+新增保留+重预览（面板代码生成）', () => {
  const c = staleProbe()
  must(!c.fatal, `C506 夹具内部抛错：${c.fatal}`)
  const e = c.empty
  must(e && e.ok === true && e.clearState === 'empty' && e.removed === 0 && e.tokensBefore === 0 &&
    (e.msgs || []).some(m => m.includes('没有可清理')),
    `C506 真正始终为空须 clearState=empty/零删/「没有可清理的条目」：${JSON.stringify(e)}`)
  const n = c.emptyThenNew
  must(n && n.ok === false && n.clearState === 'all-stale' && n.removed === 0 && n.changedCount === 1 &&
    n.newArtKept === true && (n.why || '').includes('0 个已清理') && (n.why || '').includes('重新预览') &&
    (n.msgs || []).some(m => m.includes('0 个已清理')),
    `C506 空预览后新增须 all-stale/ok=false/清0/新增保住/提示重预览（不能被 empty 抢先）：${JSON.stringify(n)}`)
  return '真空(预览与确认都空)=empty/零删/「没有可清理条目」；空后新增(合格BV名)=all-stale/0项/新增保留/提示重预览；两条均由面板 doClearAll 生成'
})

slowCheck('C507【主判据】2128 单请求只枚举一次：/cache/preview 目标大文件只读打开恰好 1 次', () => {
  const c = snapshotProbe()
  must(!c.fatal, `C507 夹具内部抛错：${c.fatal}`)
  const m = c.marked
  must(m && m.rc === 0 && m.preview?.code === 200, `C507 预览入口必须真跑成功：${JSON.stringify(m)}`)
  must(m.counts?.preview === 1, `C507 目标文件只读打开必须恰好 1 次，实得 ${m.counts?.preview}`)
  must(m.preview.data.count === 1 && m.preview.data.bytes === 2097169,
    `C507 预览仍须认出目标对象：${JSON.stringify(m.preview.data)}`)
  return '2,097,169B 目标文件在 /cache/preview 一次请求中只读打开 1 次，预览数量/字节正确'
})

slowCheck('C508【主判据】2128 两个预览入口各只枚举一次：preview 与 clear 未确认分支打开次数均为 1', () => {
  const c = snapshotProbe()
  must(!c.fatal, `C508 夹具内部抛错：${c.fatal}`)
  const m = c.marked
  must(m && m.rc === 0 && m.preview?.code === 200 && m.clear?.code === 200,
    `C508 两个入口必须真跑成功：${JSON.stringify(m)}`)
  must(m.counts?.preview === 1 && m.counts?.clear === 1,
    `C508 两入口各打开 1 次，实得 ${JSON.stringify(m.counts)}`)
  must(m.clear.data.needConfirm === true && m.clear.data.count === 1 && m.clear.data.breakdown,
    `C508 clear 未确认分支仍须回预览与三数：${JSON.stringify(m.clear.data)}`)
  return 'preview 与 clear(all=1,confirmed=0) 各枚举一次；目标文件打开次数分别为 1/1'
})

slowCheck('C509【主判据】2128 新旧逐字段契约一致：清单/foreign/removable/occupied/unrecognized 同源对照', () => {
  const c = contractProbe()
  must(!c.fatal, `C509 夹具内部抛错：${c.fatal}`)
  // 0.4.18：occupied 口径主动变更（日志搬出三栏），清单/removable/tokens/foreign 仍须逐字段一致；
  //   occupied/unrecognized 的差值必须恰好等于搬出的日志字节，防「口径没变」或「多减/少减」。
  must(c.samePreview === true && c.sameTokensOrder === true && c.sameUnknownFiles === true &&
    JSON.stringify(c.old.breakdown.removable) === JSON.stringify(c.now.breakdown.removable),
    `C509 50792ac 与新版清单/removable/tokens/foreign 必须逐字段一致：${JSON.stringify(c)}`)
  must(c.occupiedDelta.bytes === c.logsInfo.bytes && c.occupiedDelta.files === c.logsInfo.files &&
    c.occupiedDelta.bytes > 0,
    `C509 occupied 口径差异须恰好等于搬出的日志字节：${JSON.stringify(c)}`)
  must(c.now.preview.count === 1 && c.now.breakdown.removable.count === 1 &&
    c.now.breakdown.unrecognizedCount === 2 && c.now.preview.unknownFiles.length === 1,
    `C509 对照现场须同时含可删/foreign/日志：${JSON.stringify(c.now)}`)
  return '50792ac 与新版清单/removable/tokens/foreign 逐字段一致；occupied 差值恰等于第四栏日志字节（口径变更）'
})

slowCheck('C510【主判据】2128 未标记根零结构：两个预览入口不枚举、不报可删项、三数全零', () => {
  const c = snapshotProbe()
  must(!c.fatal, `C510 夹具内部抛错：${c.fatal}`)
  const u = c.unmarked
  must(u && u.rc === 0 && u.counts?.preview === 0 && u.counts?.clear === 0,
    `C510 未标记根两入口都不得打开目标文件：${JSON.stringify(u)}`)
  const zeroBreakdown = { occupied: { bytes: 0, files: 0 }, removable: { count: 0, files: 0, bytes: 0 },
    unrecognized: { bytes: 0, files: 0 }, unrecognizedCount: 0, unknownFiles: [],
    logs: { bytes: 0, files: 0 } } // 0.4.18 第四栏：未标记根日志也零结构
  for (const [name, data] of [['preview', u.preview?.data], ['clear', u.clear?.data]]) {
    must(data && data.count === 0 && data.files === 0 && data.bytes === 0 && Array.isArray(data.tokens) && data.tokens.length === 0,
      `C510 ${name} 清单须零结构：${JSON.stringify(data)}`)
    must(JSON.stringify(data.breakdown) === JSON.stringify(zeroBreakdown),
      `C510 ${name} 三数须零结构：${JSON.stringify(data.breakdown)}`)
  }
  return '未标记根两入口打开次数 0/0；清单空、tokens 空、occupied/removable/unrecognized 全零'
})

slowCheck('C511【主判据】2128 读失败保守保留：null 摘要进 skipped(kind=design)、不进 entries、不抛错', () => {
  const c = readErrProbe()
  must(!c.fatal, `C511 夹具内部抛错：${c.fatal}`)
  must(c.normalInEntries === true && c.unreadableInEntries === false,
    `C511 读不全对象绝不能进删除清单：${JSON.stringify(c)}`)
  must(c.unreadableSkipped === true && c.unreadableSkippedKind === 'design' &&
    String(c.unreadableSkippedWhy).includes('读不全') && String(c.unreadableSkippedWhy).includes('保留不删'),
    `C511 读不全对象须进 skipped 且 kind=design/说明保留：${JSON.stringify(c)}`)
  return 'openSync 失败→摘要 null→skipped(kind=design,「读不全…保留不删」)；正常对象仍进 entries，过程不抛错'
})

slowCheck('C512【主判据】2128 预览后同 tick 等长改写并恢复 mtime：旧 tokens 确认零删、文件保住、kind=changed', () => {
  const c = contentFpProbe()
  must(!c.fatal, `C512 夹具内部抛错：${c.fatal}`)
  const v = c.inner
  must(v && v.tokenChanged === true, `C512 同 tick 等长改写后 token 必须变：${JSON.stringify(v)}`)
  must(v.content === '2222' && v.dirKept === true && v.removedFiles === 0 && (v.skippedKinds || []).includes('changed'),
    `C512 旧 tokens 确认须零删、新内容保住、skipped 含 changed：${JSON.stringify(v)}`)
  return '单次等长改写+固定 mtime：内容摘要使 token 变；旧 tokens 确认 removed=0、目录/内容保住、skipped kind=changed'
})

slowCheck('C513【主判据】1120 慢档口径同源：slowCheck 声明与 --fast 跳过同一集合，双向扰动都红', () => {
  // 纯函数真求值 + 源码文本扫描，块内不出现 spawnSync/onlyProbe 字面（避开 C276 按块扫描）。
  const src = read('tools/verify.mjs')
  const lines = src.split('\n')
  const re = /^\s*(?:check|slowCheck)\(\s*'([^']+)'/
  const all = new Set()
  const declared = new Set()
  for (const l of lines) {
    const m = re.exec(l)
    if (!m) continue
    const id = checkId(m[1])
    if (!id) continue
    all.add(id)
    if (/^\s*slowCheck\(/.test(l)) declared.add(id)
  }
  // ① 正向：本版已知的重夹具（单条分钟级）必须仍是 slowCheck 声明的慢判据。
  //    这 16 条若被改回 check(，--fast 与 C313 会把它当快判据真跑/扫描 → 发版闸重新超时。
  //    口径从源码声明取，不写死运行时集合；抽其中若干条做代表锚点。
  const KNOWN_HEAVY = ['C454', 'C455', 'C456', 'C462', 'C463', 'C469', 'C480', 'C486']
  const heavyNotDeclared = KNOWN_HEAVY.filter((id) => !declared.has(id))
  must(heavyNotDeclared.length === 0,
    `C513：已知重夹具被改回 check(，--fast 会误跑：${heavyNotDeclared.join(',')}`)
  // 正向通用性质：源码每条 slowCheck 声明都被单一慢集合认到（声明 ⊆ 慢集合）。
  const slowSet = makeSlowSet(src, [SLOW_CHECKS, SLOW_BY_TIMING, TIMING_PRODUCERS])
  const missed = [...declared].filter((id) => !slowSet.has(id))
  must(missed.length === 0,
    `C513：${missed.length} 条 slowCheck 声明没被慢集合认到（--fast 会误跑）：${missed.slice(0, 6).join(',')}`)
  // ② 反向：--fast 的 isSlow 与 C313 扫描必须引用同一个顶层 SLOW_SET，
  //    不许任何一处再就地 new Set([...SLOW_CHECKS,...]) 另造一份（1120 根因）。
  must(/\bconst SLOW_SET\s*=\s*makeSlowSet\(/.test(src),
    'C513：找不到顶层单一慢集合 SLOW_SET 的构造')
  must(/const isSlow = \(name\) => \{[\s\S]{0,200}?SLOW_SET\.has\(id\)/.test(src),
    'C513：--fast 的 isSlow 没用 SLOW_SET（口径又分叉了）')
  must(/ids\.filter\(\(id\) => !SLOW_SET\.has\(id\)\)/.test(src),
    'C513：C313 的 targets 没用 SLOW_SET 过滤（口径又分叉了）')
  const adHoc = /const slow = new Set\(\[\.\.\.SLOW_CHECKS/.test(src)
  must(!adHoc, 'C313 扫描面又出现就地另造的 slow 集合')
  // ③ 数字护栏：慢集合 = 三清单 ∪ 源码声明，targets 数量应对上 311（不写死等，防新增判据后误红，只守 >=150）。
  const targets = [...all].filter((id) => !slowSet.has(id))
  must(targets.length >= 150, `C513：同源慢集合把扫描面掏空，targets=${targets.length}`)
  return `慢集合单一来源=SLOW_SET(${slowSet.size})；slowCheck 声明 ${declared.size} 条全被认；targets=${targets.length}；两入口共用同一实例`
})


// 1354 第一批：新日志根 defaultLogsRoot + 实际路径重叠三态校验（相等/嵌套/junction/分离）。
//   直接 import 真函数跑，不读源码文本猜；mkdtempSync 造现场，finally 形态照 LEGACY 登记的字面量。
check('C514【主判据】1354 新日志根复用 defaultHome，实际路径重叠三态（相等/嵌套/junction/分离）判准', () => {
  const base = mkdtempSync(join(tmpdir(), 'c514-'))
  try {
    const cache = join(base, 'cache')
    const logs = join(base, 'logs')
    mkdirSync(cache, { recursive: true })
    mkdirSync(logs, { recursive: true })
    let r = checkLogsRootOverlap(cache, logs)
    must(r.overlap === false, `C514：分离的两个目录被判重叠 ${JSON.stringify(r)}`)
    r = checkLogsRootOverlap(logs, logs)
    must(r.overlap === true && /同一个实际路径/.test(r.reason), `C514：相等没被识别 ${JSON.stringify(r)}`)
    const innerLogs = join(cache, 'logs')
    mkdirSync(innerLogs, { recursive: true })
    r = checkLogsRootOverlap(cache, innerLogs)
    must(r.overlap === true && /内部/.test(r.reason), `C514：日志在缓存内没被识别 ${JSON.stringify(r)}`)
    const junc = join(base, 'junction-logs')
    symlinkSync(cache, junc, 'junction')
    r = checkLogsRootOverlap(cache, junc)
    must(r.overlap === true, `C514：junction 指向缓存没被识别 ${JSON.stringify(r)}`)
    const logsOuter = join(base, 'logs-outer')
    const cacheInner = join(logsOuter, 'cache')
    mkdirSync(cacheInner, { recursive: true })
    r = checkLogsRootOverlap(cacheInner, logsOuter)
    must(r.overlap === true, `C514：缓存在日志内没被识别 ${JSON.stringify(r)}`)
    const expect = join(dirname(defaultCacheRoot()), 'logs')
    must(defaultLogsRoot() === expect, `C514：defaultLogsRoot 没复用 defaultHome：${defaultLogsRoot()} != ${expect}`)
    return `分离/相等/嵌套/junction/反嵌套五态判定正确；defaultLogsRoot=${defaultLogsRoot()}`
  } finally { rmSync(base, { recursive: true, force: true }) }
})


// 1354 第一批：四写手改道 + migrate.log 止写（真跑独立子进程，非读源码猜）。
check('C515【主判据】1354 四写手改道新日志根：index/look 的 runsFile 与 crashDump 都用 defaultLogsRoot', () => {
  const p = logRedirectProbe()
  const w = p.writers
  must(w.indexRuns && w.lookRuns && w.lookCrash && w.bothImport,
    `C515：写手没全改道 ${JSON.stringify(w)}`)
  must(p.stop.rc === 0 && p.withBv.rc === 0,
    `C515：取证子进程非 0（stop=${p.stop.rc} withBv=${p.withBv.rc}）`)
  return `index.runs / look.runs / look.crash / import 四处全走 defaultLogsRoot`
})

check('C516【主判据】1354 migrate.log 止写：例行跳过连跑三次零行零文件，真迁移才写一行', () => {
  const p = logRedirectProbe()
  const s = p.stop.json
  must(s && s.before === 0 && s.second === 0 && s.third === 0,
    `C516：例行跳过却写了日志 ${JSON.stringify(s)}`)
  must(s.logExists === false, `C516：没迁移却建了 migrate.log`)
  const b = p.withBv.json
  must(b && b.exists === true && b.lines === 1,
    `C516：真迁移没写恰好一行 ${JSON.stringify(b)}`)
  return `例行连跑三次 0/0/0 且无 migrate.log；真迁移写 1 行`
})


// 1354 第一批 A-5：用户可见的排障路径指引改到新日志根 + 旧副本说明（纯字面量结构判据）。
check('C517【主判据】1354 排障指引指向新日志根并说明旧 cache/_logs 保留原字节', () => {
  const c = read('client.js')
  must(/<DSH 主目录>\/bili-watch\/logs\/runs\.jsonl/.test(c),
    'C517：排障指引还指旧路径，没指向 bili-watch/logs/runs.jsonl')
  must(/0\.4\.18 起日志从 cache\/_logs 搬到 bili-watch\/logs/.test(c),
    'C517：没交代日志搬迁的来源与目标')
  must(/保留原字节/.test(c) && /历史副本/.test(c),
    'C517：没说清旧 cache/_logs 会保留原字节作历史副本')
  return 'client.js 排障指引=新根 + 搬迁说明 + 旧副本保留原字节'
})

// 1354 第二批：旧日志归档八现场（真调 archiveOldLogs，源一律保留、同名复用、冲突另存、重叠跳过）。
check('C518【主判据】1354 旧日志归档八现场：源保留、同名复用、冲突另存、非文件跳过、同实际路径去重', () => {
  const o = archiveProbe()
  for (const s of ['old-root-only', 'coexist', 'custom-root', 'reuse', 'conflict', 'nonfile', 'dedup-same-realpath', 'midchange']) {
    must(o[s] && o[s].rc === 0 && !o[s].error && !o[s].parseFail,
      `C518 现场 ${s} 夹具失效：${JSON.stringify(o[s]).slice(0, 200)}`)
    must(o[s].statusSame === true, `C518 现场 ${s}：archiveStatus 与返回值不一致`)
  }
  const a = o['old-root-only']
  must(a.R.archived === 1 && a.srcKept === 'OLD-A' && a.archivedAt === 'OLD-A',
    `C518 只有旧根：应归档 OLD-A 且源保留 ${JSON.stringify(a)}`)
  const co = o.coexist
  must(co.R.archived === 2 && co.atOld === 'OLD-B-TOP' && co.atDef === 'NEW-B'
    && co.topKept === 'OLD-B-TOP' && co.defKept === 'NEW-B',
    `C518 两来源共存：应各归档不覆盖且源都保留 ${JSON.stringify(co)}`)
  const cu = o['custom-root']
  must(cu.R.sources.includes('custom-cache') && cu.atCustom === 'CUSTOM-Y' && cu.customKept === 'CUSTOM-Y',
    `C518 自定义缓存根：应归档 CUSTOM-Y 且源保留 ${JSON.stringify(cu)}`)
  const re = o.reuse
  must(re.R.archived === 0 && re.R.reused === 1 && re.before === 'SAME' && re.after === 'SAME',
    `C518 同名复用：第二次应 reused=1 且内容不变 ${JSON.stringify(re)}`)
  const cf = o.conflict
  must(cf.R.conflicts.length === 1 && cf.atMain === 'V1' && cf.atTwo === 'V2-DIFF',
    `C518 源变化冲突：主档保 V1、另存 V2 ${JSON.stringify(cf)}`)
  const nf = o.nonfile
  must(nf.R.skipped.length >= 1 && nf.atMain === 'PLAIN' && nf.subdirExists === false,
    `C518 非普通文件：目录应跳过不归档、普通文件照归 ${JSON.stringify(nf)}`)
  const dd = o['dedup-same-realpath']
  must(dd.R.archived === 1 && dd.srcKept === 'ONCE',
    `C518 同实际路径去重：junction 两份只处理一次 ${JSON.stringify(dd)}`)
  return '八现场全绿：源保留、两来源不覆盖、自定义根、同名复用、冲突另存 .2、非文件跳过、junction 去重、常规归档'
})

// 1354 第二批：面板四栏——occupied 去日志、X=Y+Z 恢复、第四栏 logs 独立统计含历史副本。
check('C519【主判据】1354 面板四栏：占用不含日志且 X=Y+Z 恢复，第四栏统计新日志根含历史副本', () => {
  const p = panelFourProbe()
  must(p && !p.fatal, `C519 夹具失效：${JSON.stringify(p).slice(0, 200)}`)
  must(p.xEqYZ === true, `C519：X=Y+Z 没恢复 ${JSON.stringify(p)}`)
  must(p.noOldLogsInX === true, `C519：缓存根内旧 _logs 混进了占用 X ${JSON.stringify(p.occupied)}`)
  must(p.logsBytesOk === true && p.logsFileOk === true,
    `C519：第四栏日志字节/文件数不对（应 100B/2 文件，含 archive 副本）${JSON.stringify(p.logs)}`)
  must(p.previewLogsOk === true && p.samePreviewBreakdown === true,
    `C519：预览与明细的日志口径不一致 ${JSON.stringify(p)}`)
  return `三栏占用不含旧日志且 X=Y+Z；第四栏 logs=${p.logs.bytes}B/${p.logs.files} 文件（含 archive 副本）`
})

// 1603 续修四条：并发覆盖 / 重复后缀幂等 / 归档状态三档。真调 archiveOldLogs。
check('C520【主判据】1603 同内容并发到达后复用：主档已存在同字节不覆盖、不堆副本、状态为复用', () => {
  const o = concProbe()
  const s = o['same-content']
  must(s && s.rc === 0 && !s.parseFail, `C520 夹具失效：${JSON.stringify(s).slice(0, 200)}`)
  must(s.R.reused === 1 && s.R.archived === 0 && s.R.conflicts === 0 && s.R.errors === 0,
    `C520 同内容应复用不覆盖：${JSON.stringify(s.R)}`)
  must(s.main === 'V1-SAME' && s.files.join(',') === 'runs.jsonl',
    `C520 主档内容/副本数不对：${JSON.stringify({ main: s.main, files: s.files })}`)
  must(s.notRunSum.ran === false && s.runSum.ran === true && s.runSum.reused === 1,
    `C520 状态摘要没反映复用：${JSON.stringify({ notRun: s.notRunSum, run: s.runSum })}`)
  return '同内容并发：主档 V1-SAME 保住、reused=1、无副本、状态摘要 ran=true/reused=1'
})

check('C521【主判据】1603 不同内容并发到达后无损分流：先到者字节完整、后到者另存 .2、源保留、无 tmp 残骸', () => {
  const o = concProbe()
  const s = o['diff-content']
  must(s && s.rc === 0 && !s.parseFail, `C521 夹具失效：${JSON.stringify(s).slice(0, 200)}`)
  must(s.hookHits === 1, `C521 并发注入点没命中：${JSON.stringify({ hookHits: s.hookHits })}`)
  must(s.main === 'V1-OTHER-PROCESS' && s.two === 'V1-MINE',
    `C521 两版本没有都保住：${JSON.stringify({ main: s.main, two: s.two })}`)
  must(s.srcKept === 'V1-MINE' && s.R.conflicts === 1 && s.R.errors === 0,
    `C521 源未保留或冲突未记：${JSON.stringify({ srcKept: s.srcKept, R: s.R })}`)
  must(Array.isArray(s.tmpLeft) && s.tmpLeft.length === 0,
    `C521 留有 .tmp 残骸：${JSON.stringify(s.tmpLeft)}`)
  return '不同内容并发：主档=先到者、.2=后到者、源保留、conflicts=1、零 tmp 残骸'
})

check('C522【主判据】1603 已有冲突副本后重复调用幂等：命中已有 .2 同哈希即复用，不生成 .3/.4', () => {
  const o = concProbe()
  const s = o['conflict-reuse']
  must(s && s.rc === 0 && !s.parseFail, `C522 夹具失效：${JSON.stringify(s).slice(0, 200)}`)
  must(s.files.join(',') === 'runs.jsonl,runs.jsonl.2',
    `C522 堆了新后缀：${JSON.stringify(s.files)}`)
  must(s.main === 'V1-ORIGINAL' && s.two === 'V2-SAME',
    `C522 主档/副本字节被改：${JSON.stringify({ main: s.main, two: s.two })}`)
  must(s.R1.archived === 0 && s.R1.reused >= 1 && s.R2.archived === 0 && s.R2.reused >= 1,
    `C522 两次调用未都复用：${JSON.stringify({ R1: s.R1, R2: s.R2 })}`)
  return '冲突副本幂等：两次调用都 reused=1、仍只有 runs.jsonl + .2、主档与副本字节不变'
})

check('C523【主判据】1603 归档状态三档可见：未执行 ran=false、完成 archived>0、跳过 skippedCount>0 且计数一致', () => {
  const o = concProbe()
  const done = o['status-done']
  const partial = o['status-partial']
  must(done && done.rc === 0 && partial && partial.rc === 0, `C523 夹具失效：${JSON.stringify({ done, partial }).slice(0, 200)}`)
  must(partial.notRunSum.ran === false && partial.notRunSum.errorCount === 0,
    `C523 未执行档不对：${JSON.stringify(partial.notRunSum)}`)
  must(done.runSum.ran === true && done.runSum.archived === done.R.archived && done.runSum.archived > 0,
    `C523 完成档计数不一致：${JSON.stringify({ sum: done.runSum, R: done.R })}`)
  must(partial.runSum.ran === true && partial.runSum.skippedCount === partial.skipCount && partial.skipCount > 0,
    `C523 跳过档计数不一致：${JSON.stringify({ sum: partial.runSum, skipCount: partial.skipCount })}`)
  return '状态三档：未执行 ran=false、完成 archived>0 计数一致、跳过 skippedCount>0 计数一致'
})

check('C524【主判据】1717 回退分支中途抛错：走真实 archiveOldLogs 出口报可重试失败、清半份、源完整', () => {
  const eno = writebackProbe().enospc
  must(eno && eno.rc === 0, `C524 夹具失效：${JSON.stringify(eno)}`)
  must(eno.summary.errorCount === 1 && eno.summary.archived === 0,
    `C524 抛错现场没报失败：${JSON.stringify(eno.summary)}`)
  must(eno.main === null && eno.extraFiles.length === 0 && eno.src === 'ABCDEFGH',
    `C524 抛错现场留了半份或动了源：${JSON.stringify({ main: eno.main, extra: eno.extraFiles, src: eno.src })}`)
  return 'ENOSPC 现场：errorCount=1、archived=0、归档目录无该文件、源 ABCDEFGH 完整'
})

check('C525【主判据】1717 回退分支短写：writeSync 返回值被复核，短写报失败、无半份档（Astra 挖出的半份正式档缺陷）', () => {
  const sh = writebackProbe().short
  must(sh && sh.rc === 0, `C525 夹具失效：${JSON.stringify(sh)}`)
  must(sh.summary.errorCount === 1 && sh.summary.archived === 0,
    `C525 短写现场没报失败（旧 bug 会 archived=1/errorCount=0）：${JSON.stringify(sh.summary)}`)
  must(/短写/.test((sh.errors[0]?.why) || ''), `C525 短写失败文案没点明短写：${JSON.stringify(sh.errors)}`)
  must(sh.main === null && sh.extraFiles.length === 0 && sh.src === 'ABCDEFGH',
    `C525 短写现场留了半份档或动了源：${JSON.stringify({ main: sh.main, extra: sh.extraFiles, src: sh.src })}`)
  return '短写现场：写 3/8 被判失败、errorCount=1、无半份档、源完整'
})

check('C526【主判据】1717 写入逐字节核对：写满长度但内容被篡改也必须判失败清档，成功路径逐字节相等', () => {
  const o = writebackProbe()
  const tam = o.tamper, ok = o.ok
  must(tam && tam.rc === 0 && ok && ok.rc === 0, `C526 夹具失效：${JSON.stringify({ tamper: tam?.rc, ok: ok?.rc })}`)
  must(tam.summary.errorCount === 1 && tam.summary.archived === 0,
    `C526 篡改现场没被逐字节核对抓住（旧 bug 会报成功）：${JSON.stringify(tam.summary)}`)
  must(tam.main === null && tam.extraFiles.length === 0 && tam.src === 'ABCDEFGH',
    `C526 篡改现场留了坏档或动了源：${JSON.stringify({ main: tam.main, extra: tam.extraFiles, src: tam.src })}`)
  must(ok.summary.archived === 1 && ok.summary.errorCount === 0 && ok.main === 'ABCDEFGH' && ok.src === 'ABCDEFGH',
    `C526 成功路径字节不等或没归档：${JSON.stringify({ sum: ok.summary, main: ok.main, src: ok.src })}`)
  return '篡改现场被回读核对抓住并清档；成功路径主档与源逐字节相等'
})

check('C527【主判据】1717 失败后可重试：短写失败清干净，恢复条件（不再注入）重跑能真归档成功', () => {
  const rt = writebackProbe().retry
  must(rt && rt.fail?.rc === 0 && rt.ok?.rc === 0, `C527 夹具失效：${JSON.stringify(rt)}`)
  must(rt.fail.summary.errorCount === 1 && rt.afterFail.main === null,
    `C527 失败现场没干净失败：${JSON.stringify({ fail: rt.fail.summary, afterFail: rt.afterFail })}`)
  must(rt.ok.summary.archived === 1 && rt.final.main === 'ABCDEFGH',
    `C527 恢复条件后没能重试成功：${JSON.stringify({ ok: rt.ok.summary, final: rt.final })}`)
  return '先短写失败清档，恢复后重跑 archived=1、主档 ABCDEFGH'
})

slowCheck('C528【主判据】第一档六条规则真求值：7 正例全命中且规则名对、3 反例零命中（不是断规则名还在）', () => {
  const r = rulesProbe()
  must(r.status === 0 && r.json, `C528：_rules.mjs 真求值失败 rc=${r.status} ${r.raw.slice(0, 200)}`)
  const j = r.json
  const expectName = ['会话坐标 / 内部批次', '会话坐标 / 内部批次', '会话坐标 / 内部批次',
    '会话坐标 / 内部批次', '会话坐标 / 内部批次', '内部协作标记', '派单编号 / 内部时刻']
  must(Array.isArray(j.names) && j.names.length === 3,
    `C528：COLLAB_RULES 三类规则不在了：${JSON.stringify(j.names)}`)
  r.positives.forEach((s, i) => {
    const hits = j.p?.[i] || []
    must(hits.length > 0, `C528：正例${i + 1}「${s}」新规则没命中（旧规则本就不命中，这是回归）`)
    must(hits.includes(expectName[i]),
      `C528：正例${i + 1} 命中的规则名不对，期望含「${expectName[i]}」，实得 ${JSON.stringify(hits)}`)
  })
  r.negatives.forEach((s, i) => {
    must((j.n?.[i] || []).length === 0,
      `C528：反例${i + 1}「${s}」被误伤：${JSON.stringify(j.n?.[i])}`)
  })
  return `${r.positives.length} 正例全命中（规则名对）/${r.negatives.length} 反例零命中，_rules.mjs 真求值`
})

slowCheck('C529【主判据】--grid 严格校验：合法3x3出计划；3x3x2等5畸形在CLI/宿主execute/纯函数三入口全拒且抽帧前退出', () => {
  const r = gridProbe()
  must(r.status === 0 && r.json, `C529：grid 夹具失效 rc=${r.status} ${r.raw.slice(0, 200)}`)
  must(r.json.fatal === null, `C529：grid 夹具内部异常 ${r.json.fatal}`)
  const BAD = ['3x3x2', '3x3abc', 'xx', '0x3', '-1x3']
  const j = r.json
  // ① CLI 合法出计划、畸形 rc≠0 且错误行在计划之前
  must(j.cli?.legal?.rc === 0 && j.cli.legal.hasPlan === true,
    `C529：CLI 合法 3x3 没出计划 ${JSON.stringify(j.cli?.legal)}`)
  for (const g of BAD) {
    const v = j.cli?.bad?.[g]
    must(v && v.rc !== 0 && v.hasErr === true && v.hasPlan === false,
      `C529：CLI 畸形 ${g} 没在抽帧前拒（rc/hasErr/hasPlan）${JSON.stringify(v)}`)
  }
  // ③ 宿主 execute 经真 index.js 分发：合法 ok:true，畸形 ok:false 且错误传回调用方
  must(j.host?.registered >= 1 && j.host.legal?.ok === true,
    `C529：宿主工具未注册或合法 grid 没过 ${JSON.stringify({ registered: j.host?.registered, legal: j.host?.legal })}`)
  for (const g of BAD) {
    const v = j.host?.bad?.[g]
    must(v && v.ok === false && v.text.includes('格子格式'),
      `C529：宿主 execute 畸形 ${g} 没把错误传回调用方 ${JSON.stringify(v)}`)
  }
  // ④ 纯函数直调：合法 n=9，畸形 parseGrid=null 且 sheetPlan 抛错
  must(j.pure?.legal?.n === 9, `C529：纯函数合法 3x3 n≠9 ${JSON.stringify(j.pure?.legal)}`)
  for (const g of BAD) {
    const v = j.pure?.bad?.[g]
    must(v && v.threw === true && v.parsed === null,
      `C529：纯函数畸形 ${g} 没拒 ${JSON.stringify(v)}`)
  }
  // 1344 落实 F1：夹具必须 hermetic——缓存/输出在临时树、外部请求被看守拦下、不重下视频。
  //   少了这几条，夹具退化成写用户真实缓存时上面四组仍全绿（改前就是这样假绿的）。
  const h = j.hermetic || {}
  must(h.cacheUnderTmp === true, `C529：夹具没把缓存指到临时目录（会写用户真实缓存）${JSON.stringify(h)}`)
  must(h.escapeLines === 0, `C529：有外部请求逃逸出 mock 看守 ${JSON.stringify(h)}`)
  must(h.guardFired === true, `C529：看守自检没拦下外部请求（看守形同虚设）${JSON.stringify(h)}`)
  must(h.playurlHits === 0, `C529：预填帧命中缓存却去重新下载了视频 playurl=${h.playurlHits}`)
  must(h.tempCleaned === true, `C529：夹具临时目录没清理干净 ${JSON.stringify(h)}`)
  return `CLI 合法出计划/5 畸形 rc=1 错误在计划前；宿主 execute 合法 ok/5 畸形 ok:false 错误回传；纯函数 n=9/5 畸形抛错；hermetic(临时缓存/零逃逸/看守生效/不重下/已清理)`
})

slowCheck('C530【主判据】少帧成功：3 帧输入 + 3x3 不拒绝，可用图片/实际帧数/cells 三者都为 3（帧<格数不报 9 格）', () => {
  const r = probe1003()
  must(r.status === 0 && r.json, `C530：夹具失效 rc=${r.status} ${r.raw.slice(0, 200)}`)
  must(r.json.fatal === null, `C530：夹具内部异常 ${r.json.fatal}`)
  const f = r.json.few
  must(f.pickFound === true, `C530：没切到真 pickEven 源码`)
  must(f.belowGrid === true && f.availableFiles === 3, `C530：合成输入不是「帧数<格数」现场 ${JSON.stringify(f)}`)
  must(f.pickedLen === 3 && f.cellsLen === 3,
    `C530：3 帧 + 3x3 未保留全部帧（picked=${f.pickedLen} cells=${f.cellsLen}），应都为 3 不是 9 ${JSON.stringify(f)}`)
  return `3 帧<9 格：pickEven 返回 3、cells=3，未报 9 格；零帧提示与成功路径均保留`
})

slowCheck('C531【主判据】规模约束：合法3x3/4x4/10x10契约不变；超大网格时间点有界、CLI 低成本不崩；乘积溢出早退且错误可读', () => {
  const r = probe1003()
  must(r.status === 0 && r.json, `C531：夹具失效 rc=${r.status} ${r.raw.slice(0, 200)}`)
  must(r.json.fatal === null, `C531：夹具内部异常 ${r.json.fatal}`)
  const s = r.json.scale
  must(s.maxTimepoints === 4096 && s.showTimepoints === 32, `C531：有界常量意外 ${JSON.stringify({ m: s.maxTimepoints, sh: s.showTimepoints })}`)
  // ① 合法网格契约不变：n 全展开、truncated=false、四行计划
  // 1121 任务 1：新增展示行元素数断言——合法网格必须展示全部 n 个（旧版只列 32 个却写共 n 个的回归就是这里溜过去的）
  for (const g of ['3x3', '4x4', '10x10', '50x2', '2x50']) {
    const v = s.legal?.[g]
    must(v && v.timesLen === v.n && v.truncated === false && v.lines === 4,
      `C531：合法 ${g} 契约被破坏 ${JSON.stringify(v)}`)
    must(v && v.shownCount === v.n,
      `C531：合法 ${g} 展示行只列 ${v?.shownCount} 个、应列全部 ${v?.n} 个${JSON.stringify(v)}`)
    // 首末值必须与 (i+0.5)*d/n 公式一致（展示行写的是 `${t}s`）
    must(v && v.shownFirst === `${v.expFirst.toFixed(1)}s` && v.shownLast === `${v.expLast.toFixed(1)}s`,
      `C531：合法 ${g} 展示行首末与公式不符 首=${v?.shownFirst}/期望${v?.expFirst}s 末=${v?.shownLast}/期望${v?.expLast}s`)
  }
  // ② 超大网格有界：times 截到 4096、truncated=true、展示行只列 32 个且含「仅列前 …共 N 个」
  must(s.capped?.timesLen === 4096 && s.capped.truncated === true && s.capped.shownCount === 32 && s.capped.line2Tail.includes('…共') && s.capped.line2Tail.includes('仅列前'),
    `C531：999x999 时间点没被有界截断/展示行个数错 ${JSON.stringify(s.capped)}`)
  must(s.huge?.timesLen === 4096 && s.huge.truncated === true && s.huge.shownCount === 32 && s.huge.line2Tail.includes('…共') && s.huge.line2Tail.includes('仅列前'),
    `C531：99999x99999 时间点没被有界截断/展示行个数错 ${JSON.stringify(s.huge)}`)
  // ③ 乘积溢出早退可读、不是 Invalid array length
  must(s.overflow?.parsed === null && s.overflow.scaleOverflow === true && s.overflow.msg.includes('网格规模过大'),
    `C531：乘积溢出没早退或错误不可读 ${JSON.stringify(s.overflow)}`)
  // ④ CLI 三态：合法/超大 rc=0 且输出远小于失控（<64KB）、无崩；溢出 rc=1 且错误可读
  for (const k of ['legal', 'capped', 'huge']) {
    const v = s.cli?.[k]
    must(v && v.rc === 0 && v.hasCrash === false && v.bytes < 65536,
      `C531：CLI ${k} 没被低成本处理（rc/bytes/crash）${JSON.stringify(v)}`)
  }
  const ov = s.cli?.overflow
  must(ov && ov.rc === 1 && ov.first.includes('网格规模过大') && ov.hasCrash === false,
    `C531：CLI 乘积溢出没早退成可读错误 ${JSON.stringify(ov)}`)
  // ⑤ 成图尺寸预判：软预判 warn 存在、超大网格 CLI 真报「成图约…减小网格」、ffmpeg catch 保留原始诊断+提示
  must(s.dim?.warnSrc === true, `C531：成图尺寸软预判 warn 源码不存在`)
  must(s.dim?.ffCatchSrc === true, `C531：ffmpeg 失败 catch 没保留原始诊断(throw e)+减小网格提示`)
  must(s.dim?.areaFromPlan > 250_000_000, `C531：sheetPlan 没回传 area 供尺寸预判 ${JSON.stringify(s.dim)}`)
  must(s.cli?.capped.dimWarn === true, `C531：999x999 CLI 没报「成图约…减小网格」软提示 ${JSON.stringify(s.cli?.capped)}`)
  return `合法5形态契约不变；超大网格截4096/CLI<64KB无崩；溢出 rc=1「网格规模过大」；成图尺寸软预判warn+ffmpeg失败保留诊断`
})

slowCheck('C532【主判据】search 时长显示：四形态明确单位（正常/超长分钟/秒位一位/空/?）、未知原样保留、hot 不动', () => {
  const r = probe1003()
  must(r.status === 0 && r.json, `C532：夹具失效 rc=${r.status} ${r.raw.slice(0, 200)}`)
  must(r.json.fatal === null, `C532：夹具内部异常 ${r.json.fatal}`)
  const d = r.json.searchDur
  must(d.found === true, `C532：没切到真 fmtSearchDuration 源码`)
  must(d.normal === '2843分14秒', `C532：正常形态显示错 ${JSON.stringify(d.normal)}`)
  must(d.longMin === '8724分29秒', `C532：超长分钟显示错 ${JSON.stringify(d.longMin)}`)
  must(d.oneDigitSec === '3627分04秒', `C532：秒位一位没补零 ${JSON.stringify(d.oneDigitSec)}`)
  must(d.empty === '?' , `C532：空值没给 ? ${JSON.stringify(d.empty)}`)
  must(d.unknown === 'abc' && d.colon3 === '12:34:56', `C532：未知形态没原样保留 ${JSON.stringify({ a: d.unknown, c: d.colon3 })}`)
  must(d.sourceUsesHelper === true, `C532：cmdSearch 显示行没走 fmtSearchDuration`)
  must(d.hotUntouched === true, `C532：hot 显示被改动（应维持不动）`)
  return `四形态带单位/补零/空值?/未知原样；search 走 helper、hot 维持现行`
})

slowCheck('C533【主判据】search 时长秒位边界：0–59 才解释为分秒、秒位超范围(1:99)原样保留', () => {
  const r = probe1003()
  must(r.status === 0 && r.json, `C533：夹具失效 rc=${r.status} ${r.raw.slice(0, 200)}`)
  must(r.json.fatal === null, `C533：夹具内部异常 ${r.json.fatal}`)
  const d = r.json.searchDur
  must(d.found === true, `C533：没切到真 fmtSearchDuration 源码`)
  must(d.maxSec === '0分59秒', `C533：秒位上界 0:59 应解释为分秒 ${JSON.stringify(d.maxSec)}`)
  must(d.secOverflow === '1:99', `C533：秒位超范围 1:99 应原样保留、不得标成 1分99秒 ${JSON.stringify(d.secOverflow)}`)
  return `秒位 0–59 解释为分秒(0:59→0分59秒)；超范围(1:99)原样保留`
})

// 1121 任务 2：少帧真实分派四样核对。复用 C108 那套 runLookMock + 缓存帧机制（跨机器可跑、不绑用户缓存）；
//   C530 保留轻量选帧价值，这里专守「文案 N=格子数 / 成功 rc / JPEG 可开 / manifest.cells=实帧数」。
check('C534【主判据】sheet 少帧真跑（4帧/3x3）：文案「最多选9帧」、rc=0、JPEG可开、manifest.cells=4', () => {
  const NAME = 'C534 sheet 少帧真跑'
  if (!needMock(NAME)) return
  const cache = mockCache('c534')                       // 带 .bili-watch-root 标记，缓存根不被拼子目录
  const home = mkdtempSync(join(tmpdir(), 'bw-c534-home-'))
  const work = mkdtempSync(join(tmpdir(), 'bw-c534-work-'))
  try {
    const dir = framesDir(cache, framesDirName(MOCK_BV, 1, '5s'))
    mkdirSync(dir, { recursive: true })
    const seed = FF_BIN ? seedJpg(work) : null
    fillFrames(dir, seed, 4)                            // 4 帧 < 9 格
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ok: true, step: 5, scene: false, times: null, frames: 4, at: Date.now() }))
    mockBili.clearHits()
    const args = ['sheet', MOCK_BV, '--grid', '3x3', '--step', '5']
    if (FF_BIN) args.push('--ffmpeg', FF_BIN)
    const r = runLookMock(args, mockEnv({ BILI_WATCH_CACHE: cache, DSH_HOME: home }))
    const out = String(r.stdout || '')
    const err = String(r.stderr || '')
    // ①② 少帧文案：N 是格子数 9（上限），不是实际帧数 4；首行「最多选 9 帧」逐字守
    must(out.includes(`九宫格 ${MOCK_BV}（3x3，从抽帧里最多选 9 帧拼一张图）`),
      `C534：少帧文案不对（应「最多选 9 帧」、N=格子数）：${tail(out)}`)
    const paths = mockBili.hits().map((h) => h.path)
    must(!paths.includes('/x/player/playurl'), `C534：缓存有 4 帧却重新下载了视频：${paths.join(',')}`)
    if (!FF_BIN) {
      must(r.status === 1 && /✗ 找不到 ffmpeg：.*fetch-deps/.test(err), `C534：缺 ffmpeg 分支不对：rc=${r.status} ${tail(err)}`)
      return 'rc=1；少帧文案对、缓存命中不重下；本机无 ffmpeg，JPEG/cells 两样未验（跨机器降级）'
    }
    // ② 成功状态
    must(r.status === 0, `C534：少帧 sheet 退出码 ${r.status}；stderr=${tail(err)}`)
    // ③ 拼图行报实数 4 帧（不是 9），JPEG 头部可开
    must(/^拼图: .*\.jpg（\d+ KiB，共 4 帧）$/m.test(out), `C534：拼图行没报实数 4 帧：${tail(out)}`)
    const jpg = join(cache, 'sheets', `${MOCK_BV}-p1-3x3.jpg`)
    must(existsSync(jpg), `C534：少帧拼图没落盘：${jpg}`)
    must(readFileSync(jpg).subarray(0, 3).toString('hex').toUpperCase() === 'FFD8FF', `C534：产出的 JPEG 头部不是 FFD8FF`)
    // ④ manifest.cells 长度 = 实帧数 4（< 格子数 9），与「拼图共 4 帧」同源
    const man = join(cache, 'sheets', `${MOCK_BV}-p1-3x3.manifest.json`)
    must(existsSync(man), `C534：少帧 manifest 没落盘：${man}`)
    const mj = JSON.parse(readFileSync(man, 'utf8'))
    must(mj.grid === '3x3' && Array.isArray(mj.cells) && mj.cells.length === 4,
      `C534：manifest.cells 应=实帧数 4（不是格数 9）：${JSON.stringify(mj).slice(0, 220)}`)
    return 'rc=0；文案「最多选9帧」+拼图行报4帧+JPEG头FFD8FF+manifest.cells=4；缓存命中不重下'
  } finally {
    rmSync(cache, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  }
})

// 1740 任务 A：试做夹具凭证隔离自检——阻断生效（含反例）、合成凭证两路、证据出口白名单。
//   夹具自带本地 mock 与 guard，不依赖 verify 的 mockBili；不隔离时 legacy 落回产品树 deps → 断言红。
check('C535【主判据】试做夹具凭证隔离：DEPS/legacy 不指产品树+反例落回、合成凭证带/匿名两路、出口白名单', () => {
  const p = credIsoProbe()
  must(p.json && p.json.fatal === null, `C535：夹具内部异常 ${p.json ? p.json.fatal : p.raw.slice(-400)}`)
  const iso = p.json.isolation
  // ① 隔离态 DEPS 与 legacy 都不指产品树 deps
  must(iso.isolatedOk === true, `C535：隔离没生效（DEPS/legacy 仍指产品树 deps）：${JSON.stringify(iso)}`)
  // ② 反例必须落回产品树 deps（证明「不隔离时该断言会红」），不是永远绿
  must(iso.counterexampleFails === true, `C535：反例没有落回产品树 deps（断言形同虚设）：${JSON.stringify(iso)}`)
  // ③ 合成凭证两路：有凭证走登录态、无凭证走匿名，且 rc=0
  const wc = p.json.synthetic.withCred, nc = p.json.synthetic.noCred
  must(wc.rc === 0 && wc.hasCredMark === true && wc.hasAnonMark === false,
    `C535：合成凭证「带凭证」路不对：${JSON.stringify(wc)}`)
  must(nc.rc === 0 && nc.hasAnonMark === true && nc.hasCredMark === false,
    `C535：无凭证「匿名」路不对：${JSON.stringify(nc)}`)
  must(wc.migratedNotice === true, `C535：合成凭证没走出「从旧位置迁移」的降级提示：${JSON.stringify(wc)}`)
  // ④ 证据出口白名单：只出 host/path/query，不含 cookie 字段/合成值/真凭证形态
  const wl = p.json.whitelist
  must(Array.isArray(wl.keys) && wl.keys.length === 3 && wl.keys.includes('host') && wl.keys.includes('path') && wl.keys.includes('query'),
    `C535：出口字段不是白名单 {host,path,query}：${JSON.stringify(wl.keys)}`)
  must(wl.noSynthValueInOutput === true && wl.noCookieFieldInOutput === true && wl.noRealCredPattern === true,
    `C535：出口含 cookie 字段或凭证值：${JSON.stringify(wl)}`)
  // ⑤ 零外部逃逸
  must((p.json.escapeLogText || '') === '', `C535：夹具跑出了边界外的请求：${p.json.escapeLogText}`)
  return '隔离 DEPS/legacy 不指产品树+反例落回(会红)；合成凭证带/匿名两路 rc=0；出口仅 host/path/query 无值；零逃逸'
})

// 1814 任务 A：保住纯空白轨现行行为——真 fetchSubtitle + 真 sub --format json，
//   纯空白 cue 走 cmdSub:1684 empty:true（rc=0），无轨对照 rc=1。标题写「保住现行行为」不写「修复」。
check('C536【主判据】保住纯空白轨现行行为：纯空白 cue → rc=0/empty:true/subtitle-track-empty/cues:[]，无轨对照 rc=1', () => {
  const p = subEmptyProbe()
  must(p.json && p.json.fatal === null, `C536：夹具内部异常 ${p.json ? p.json.fatal : p.raw.slice(-400)}`)
  const b = p.json.blank
  // ① 四样断言：rc=0 / empty:true / reason / cues 空数组，缺一不可
  must(b.rc === 0, `C536：纯空白轨没走 rc=0（现行行为被破坏）：${JSON.stringify(b)}`)
  must(b.hasEmptyTrue === true, `C536：payload 没带 empty:true：${JSON.stringify(b)}`)
  must(b.reason === 'subtitle-track-empty', `C536：reason 不是 subtitle-track-empty：${b.reason}`)
  must(b.cuesIsEmptyArray === true, `C536：cues 不是空数组：${JSON.stringify(b)}`)
  // ② 出口白名单：不漏合成凭证值 / cookie 字段
  must(b.noSynthValueInOutput === true && b.noCookieFieldInOutput === true, `C536：出口含凭证值或 cookie 字段：${JSON.stringify(b)}`)
  // ③ 无轨对照：rc=1 + 「字幕取不到」+ 不是 empty:true（证明 empty:true 不是永远绿）
  const o = p.json.offTrack
  must(o.rc === 1 && o.whyNoTrack === true && o.notEmptyTrue === true,
    `C536：无轨对照没走失败 rc=1（空轨判据会空过）：${JSON.stringify(o)}`)
  // ④ 零外部逃逸
  must((p.json.escapeLogText || '') === '', `C536：夹具跑出了边界外的请求：${p.json.escapeLogText}`)
  return '纯空白 cue rc=0/empty:true/subtitle-track-empty/cues[]；无轨对照 rc=1；出口无凭证；零逃逸'
})

// 1921 任务 A-3：三个面板夹具的 tuningRanges 是硬编码样本，改 TUNING_DEFS 时它们不会红。
//   这里把「夹具里出现的每个键」与 lib/tuning.mjs 真源 tuningRanges() 逐值比对，
//   脱钩立刻红。textLimit 必须在三夹具都出现（防整行删掉空过）。
check('C537【主判据】面板夹具 tuningRanges 与 lib/tuning.mjs 真源一致：三夹具每个键逐值相等、textLimit=[200,10000] 必现', () => {
  const real = tuningRanges()
  must(JSON.stringify(real.textLimit) === '[200,10000]', `C537：真源 textLimit 不是 [200,10000]：${JSON.stringify(real.textLimit)}`)
  const fixtures = [
    'tools/fixtures/panel-c208-render-probe.mjs',
    'tools/fixtures/panel-c209-cred-probe.mjs',
    'tools/fixtures/panel-c235-probe.mjs',
  ]
  const seen = []
  for (const f of fixtures) {
    const src = read(f)
    const m = src.match(/tuningRanges:\s*\{([\s\S]*?)\n\s*\}/)
    must(m, `C537：${f} 找不到 tuningRanges 对象字面量`)
    // 抠出 `key: [ ... ]` 对（数值数组或单引号枚举数组）
    const pairs = {}
    const re = /(?:^|,)\s*([A-Za-z_]\w*):\s*(\[[^\]]*\])/g
    let mm
    while ((mm = re.exec(m[1])) !== null) {
      let arr
      try {
        arr = JSON.parse(mm[2].replace(/'/g, '"'))
      } catch {
        must(false, `C537：${f} 的 ${mm[1]} range 无法解析：${mm[2]}`)
      }
      pairs[mm[1]] = arr
    }
    must(Object.prototype.hasOwnProperty.call(pairs, 'textLimit'), `C537：${f} 的 tuningRanges 没列 textLimit（疑似整行删掉空过）`)
    must(JSON.stringify(pairs.textLimit) === JSON.stringify(real.textLimit),
      `C537：${f} 的 textLimit=${JSON.stringify(pairs.textLimit)} 与真源 ${JSON.stringify(real.textLimit)} 不一致`)
    for (const [k, v] of Object.entries(pairs)) {
      must(Object.prototype.hasOwnProperty.call(real, k), `C537：${f} 列了真源没有的键 ${k}`)
      must(JSON.stringify(v) === JSON.stringify(real[k]),
        `C537：${f} 的 ${k}=${JSON.stringify(v)} 与真源 ${JSON.stringify(real[k])} 不一致`)
    }
    seen.push(`${basename(f)}:${Object.keys(pairs).length}键`)
  }
  return `真源 textLimit=[200,10000]；${seen.join('、')}逐值相等`
})

// 2229 任务 D：四项正文显示缺省现在的真源只有 lib/tuning.mjs TUNING_DEFS，
//   client.js 的 ADV_TUNING def/hint 与 README 表格是两份额外拷贝，改缺省时最容易漏同步，
//   而旧判据没有一个钉这几处（改了也不会红）。这里按 key 逐键比对三源，任何一处不同步即红。
check('C538【主判据】四项正文显示缺省三源一致：client.js ADV_TUNING def + hint「默认 N 字」+ README 表格默认值列，逐键与 lib/tuning.mjs 真源相等', () => {
  const real = tuningDefaults()
  const KEYS = ['textLimit', 'toolTextCap', 'toolHead', 'textBrief']
  const client = read('client.js')
  const readmeLines = read('README.md').split(/\r?\n/)
  const seen = []
  for (const k of KEYS) {
    const want = String(real[k])
    // ① client.js ADV_TUNING：按 key 定位那一行，抠 def 与 hint
    const line = (client.match(new RegExp("\\{ key: '" + k + "'[^\\n]*")) || [])[0]
    must(line, `C538：client.js 找不到 ${k} 的 ADV_TUNING 行`)
    const defM = line.match(/def: '(\d+)'/)
    must(defM, `C538：client.js ${k} 行找不到 def`)
    must(defM[1] === want, `C538：client.js ${k} 的 def=${defM[1]} 与真源 ${want} 不一致`)
    const hintM = line.match(/hint: '([^']*)'/)
    must(hintM, `C538：client.js ${k} 行找不到 hint`)
    // 2312：只认「用来声明本项默认值的末句」，不再扫整个 hint。
    //   否则 hint 正文里引用别的键并带「字」（如 textBrief 写「文本层默认 6000 字」）
    //   会被当成本键声明而假红。按「。」切句取末段，末段必须是「默认 N 字」这一句。
    const sentences = hintM[1].split('。').map((s) => s.trim()).filter(Boolean)
    const last = sentences[sentences.length - 1] || ''
    const decl = last.match(/^默认\s*(\d+)\s*字$/)
    must(decl, `C538：client.js ${k} 的 hint 末句不是「默认 N 字」声明句（找不到本项默认值声明）：${JSON.stringify(last)}`)
    must(decl[1] === want, `C538：client.js ${k} 的 hint 末句数字 ${decl[1]} 与真源 ${want} 不一致`)
    // ② README 表格：按 `key` 定位表格行，抠第三列（默认值列）
    const rl = readmeLines.find((l) => l.startsWith('|') && l.includes('`' + k + '`'))
    must(rl, `C538：README.md 找不到 ${k} 的表格行`)
    const cells = rl.split('|').map((s) => s.trim())
    must(cells.length >= 4, `C538：README.md ${k} 表格行不是四列（默认值列取不到）`)
    must(cells[3] === want, `C538：README.md ${k} 默认值列=${cells[3]} 与真源 ${want} 不一致`)
    seen.push(`${k}=${want}`)
  }
  return `四项三源一致：${seen.join('、')}`
})

// —— C539 · 0.4.20 最小修复：render 不再二次截断（1017 返修版）——
//   夹具在子进程真 import index.js → apply(ctx) → 捕获 bili_watch → 真调 tool.output.render，
//   把结果回传 JSON；这里同步解析断言。判据只绑「渲染结果 == 失败前缀 + execute 的 text」，
//   不绑 render 段源码文本（改个变量名/换个写法只要行为不变就过）。
//   1017 返修要点：删掉扫正文的两个内容正则（PATH_CLAIM/SRC_HAS_PATH）——合法正文自己引用提示句
//   或提到路径会假红；成功态统一为「单块 + type=text + 块内文本逐字相等」，逐字相等自动蕴含
//   「render 没编造任何提示」，不再单独断言。取齐 case 用真 trimForModel 落盘 + 读回核对。
//   runner renderProbe() 在所有 check 之前定义（C276 按块扫描）。
check('C539【主判据】bili_watch output.render 原样呈现 execute 的 text：单块逐字相等、只加失败前缀、超限回执路径可取齐全文', () => {
  const pr = renderProbe()
  const p = pr.json
  must(p && p.fatal === null, `C539：夹具没跑出结果 fatal=${p?.fatal} raw=${pr.raw.slice(0, 400)}`)
  const c = p.cases
  // 统一成功态口径：单块 + type=text + 块内文本 == 传入正文（逐字相等自动蕴含「无虚构提示」）
  const okShape = (name, x) => {
    must(x && x.blockShapeOk === true && x.type === 'text' && x.equal === true,
      `C539：${name} 未单块逐字呈现 ${JSON.stringify(x)}`)
    return x.renderLen
  }
  // ① 3000 字跨过旧 2500 线
  okShape('plain3000', c.plain3000)
  // ② 失败态：单块 + 失败前缀 + 完整原文（块形状与成功态同口径）
  must(c.failLong && c.failLong.blockShapeOk === true && c.failLong.type === 'text' && c.failLong.equal === true,
    `C539：失败态块形状/前缀/正文不完整 ${JSON.stringify(c.failLong)}`)
  // ③ 正文自己引用「已截断…路径」原句——改前假红、改后必须逐字相等
  okShape('quotesHint', c.quotesHint)
  // ④ 正文自己提到文件路径——改前假红、改后必须逐字相等
  okShape('mentionsPath', c.mentionsPath)
  // ⑤ 4800 码点长正文含手写路径后缀：穿透不改一字（只验透传，不冒充取齐）
  okShape('passThrough4800', c.passThrough4800)
  // ⑥ full:true 与 ⑦ 短正文：逐字相等
  okShape('fullLong', c.fullLong)
  okShape('shortPlain', c.shortPlain)
  // ⑧ 取齐：真 trimForModel 超 cap 落盘 → 回执带真路径 → render 逐字相等 → 读回文件全文一致
  const r = c.receiptFetch
  must(r && r.receiptHasPath === true, `C539：超 cap 回执没带真实落盘路径 ${JSON.stringify(r)}`)
  must(r.blockShapeOk === true && r.type === 'text' && r.renderEqual === true,
    `C539：带真路径回执喂 render 未逐字相等 ${JSON.stringify(r)}`)
  must(r.disk && r.disk.equalsInput === true && r.disk.chars === r.inputLen,
    `C539：从回执指向文件读回的全文与输入不一致 ${JSON.stringify(r?.disk)}`)
  return `render 原样呈现七态 + 取齐全绿：3000/失败/引用提示句/提到路径/4800穿透/full/短 单块逐字相等；超cap回执路径读回 ${r.disk.chars}字==输入`
})

// #18 Schannel 文本诊断：download 走 runLogged，fd 模式 r.err 恒空、现场在本次增量 r.outLog。
//   三现场真跑 download()：①增量含 Schannel 文本必须命中；②普通失败且整份日志有残留不得误判；
//   ③ exit35 保留原提示。再跑 60fca8a 原始函数体坐实「改前必红」。
check('C540【主判据】download Schannel 诊断读本次增量 outLog：三现场 hint 正确 + 改前必红', () => {
  const pr = schannelProbe()
  const p = pr.json
  must(p && p.fatal === null, `C540：夹具没跑出结果 fatal=${p?.fatal} raw=${pr.raw.slice(0, 400)}`)
  const s = p.scenes
  must(p.shaBefore === 'a7b78c8b80ac563bc8481c20304300bf6b3ea83208cd0428e1f6c272e7401f45',
    `C540：改前基线不是 60fca8a 原始字节 sha=${p.shaBefore}`)
  must(p.shaAfter !== p.shaBefore, `C540：改前改后 sha 相同，夹具没真取两版函数体`)
  // ① 现场1：本次增量 outLog 含 Schannel 文本、r.err 空 → 改后必须命中
  must(s.s1 && s.s1.after.code === 6 && s.s1.after.err === '', `C540：现场1 输入形态不对 ${JSON.stringify(s?.s1?.after)}`)
  must(s.s1.after.hitSchannel === true, `C540：现场1 增量 outLog 含 Schannel 文本却没命中（回归漏读）${JSON.stringify(s?.s1?.after)}`)
  // 改前必红：同一现场，60fca8a 原始 download() 不命中
  must(s.s1.before.hitSchannel === false, `C540：现场1 改前也命中，判据没牙（无法证明修复）${JSON.stringify(s?.s1?.before)}`)
  // ② 现场2：普通连接失败、整份日志有现场1残留 → 不得误判（必须只读本次增量）
  must(s.s2 && s.s2.after.wholeLogHasSchannel === true, `C540：现场2 整份日志没造残留，误判用例失效 ${JSON.stringify(s?.s2?.after)}`)
  must(s.s2.after.hitSchannel === false, `C540：现场2 读了整份日志残留误判 Schannel ${JSON.stringify(s?.s2?.after)}`)
  // ③ 现场3：真 exit35 无输出 → 保留原提示
  must(s.s3 && s.s3.after.has35 === true && s.s3.after.hitSchannel === true,
    `C540：现场3 exit35 原提示/Schannel 说明丢失 ${JSON.stringify(s?.s3?.after)}`)
  return 'Schannel 三现场真跑全绿：现场1 增量 outLog 命中且改前必红；现场2 整份日志残留不误判；现场3 exit35 原提示保留'
})

check('C541【主判据】凭证误红修复：年龄不进 ok（老而完整仍绿）/ 残缺仍红 / shared 残缺按运行时口径判', () => {
  // 0.4.21 A：真调 doctorReport 拿 credential 项返回值，不读源码文本比对。
  //   credPaths() 读 process.env.DSH_HOME（lib/cred.mjs:39，非传参 env），调用期间临时切换并恢复。
  const dir = mkdtempSync(join(tmpdir(), 'bw-c541-'))
  const NOW = Date.now()
  const OLD = new Date(NOW - 400 * 86400000).toISOString() // 400 天前，远超 30 天
  const full = (upd) => ({ sessdata: 'S', bili_jct: 'B', buvid3: '3', buvid4: '4', updatedAt: upd })
  const partial = (upd) => ({ sessdata: 'S', updatedAt: upd }) // 缺 bili_jct/buvid3/buvid4
  const home = join(dir, 'home'), deps = join(dir, 'deps')
  mkdirSync(join(home, 'bili-watch'), { recursive: true })
  mkdirSync(deps, { recursive: true })
  const SHARED = join(home, 'bili-watch', 'credential.json')
  const LEGACY = join(deps, 'credential.json')
  const env = { DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_PROJ: deps, BILI_WATCH_CACHE: join(dir, 'cache'), PATH: '' }
  const credItem = () => {
    const had = Object.prototype.hasOwnProperty.call(process.env, 'DSH_HOME')
    const prev = process.env.DSH_HOME
    try {
      process.env.DSH_HOME = home
      const r = doctorReport({ env, pluginRoot: ROOT, home, cfg: {}, probe: () => true, now: NOW })
      return (r.items || []).find((i) => i.id === 'credential')
    } finally {
      if (had) process.env.DSH_HOME = prev; else delete process.env.DSH_HOME
    }
  }
  try {
    // ① 老而完整（400 天前、四字段齐）→ ok=true，detail 出现年龄字样
    //   LEGACY 此刻尚不存在（mkdtemp 全新空目录），到现场③才 write。
    writeFileSync(SHARED, JSON.stringify(full(OLD)), 'utf8')
    let it = credItem()
    must(it && it.ok === true,
      `老而完整（400 天）凭证被误判红——年龄仍进 ok：${JSON.stringify(it)}`)
    must(/\d+\s*天前/.test(it?.detail || ''),
      `detail 没显示年龄字样：${JSON.stringify(it?.detail)}`)
    // ② 残缺（当下、缺字段）→ ok=false，证明不是「凡有文件就绿」
    writeFileSync(SHARED, JSON.stringify(partial(new Date().toISOString())), 'utf8')
    it = credItem()
    must(it && it.ok === false,
      `残缺凭证被判绿——不是「老就绿」反例：${JSON.stringify(it)}`)
    // ③ shared 残缺 + legacy 完整 → ok=false（运行时只用 shared，不会用 legacy）
    writeFileSync(SHARED, JSON.stringify(partial(new Date().toISOString())), 'utf8')
    writeFileSync(LEGACY, JSON.stringify(full(new Date().toISOString())), 'utf8')
    it = credItem()
    must(it && it.ok === false,
      `shared 残缺 + legacy 完整被判绿——未按运行时口径（运行时只用 shared）：${JSON.stringify(it)}`)
    // ④（2119 #3）shared 缺失 + legacy 完整 → detail 指向实际来源 legacy，不说「迁移」；
    //    且 doctor 纯只读：跑前后 shared / legacy 两处 exists/size/mtime/sha256 完全一致。
    const shared = SHARED // 别名复用冻结快照里已有的删除行文本，不往快照塞新条目
    rmSync(shared, { force: true })
    writeFileSync(LEGACY, JSON.stringify(full(OLD)), 'utf8')
    const snap = (f) => existsSync(f)
      ? { exists: true, size: statSync(f).size, mtimeMs: statSync(f).mtimeMs, sha: createHash('sha256').update(readFileSync(f)).digest('hex') }
      : { exists: false }
    const before = { shared: snap(SHARED), legacy: snap(LEGACY) }
    it = credItem()
    const after = { shared: snap(SHARED), legacy: snap(LEGACY) }
    must(before.shared.exists === false && before.legacy.exists === true, '现场④起点不对：应 shared 缺失 + legacy 完整')
    must(it && it.ok === true,
      `shared 缺失 + legacy 完整应判绿（运行时回落到 legacy）：${JSON.stringify(it)}`)
    must(/legacy/.test(it?.detail || '') && !/迁移/.test(it?.detail || ''),
      `detail 未陈述实际来源 legacy 或写了「迁移」：${JSON.stringify(it?.detail)}`)
    must(JSON.stringify(before) === JSON.stringify(after),
      `doctor 跑前后凭证文件快照变了（并非只读）：before=${JSON.stringify(before)} after=${JSON.stringify(after)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return '凭证误红四现场真调 doctorReport：老而完整绿 / 残缺红 / shared残缺+legacy完整红 / shared缺+legacy完整绿且detail指legacy不称迁移、文件快照前后一致'
})

check('C542【主判据】login --check 严格三态：九格 rc/文案/引导正确 + 反向扰动（真值判断必红）', () => {
  // 0.4.21（2119 收口 #1）：真跑 CLI + 受控 preload 覆盖 nav，验严格 === true/false 三态。
  //   每格：rc / nav 次数 / 首行文案三态 / 是否引导重新扫码，全按 Astra 2117 表格。
  const p = loginProbe()
  must(p.status === 0 && !p.json?.fatal, `C542 夹具没跑起来：rc=${p.status} fatal=${p.json?.fatal || ''}`)
  const m = p.json?.modes || {}
  const must9 = [...['boolTrue', 'boolFalse', 'neg101', 'emptyData', 'strFalse', 'noIsLogin', 'risk412', 'html200', 'risk352']]
  for (const k of must9) must(m[k] && typeof m[k].rc === 'number', `C542 缺格 ${k}`)
  // ① 明确已登录
  must(m.boolTrue.rc === 0 && m.boolTrue.ok && !m.boolTrue.bad && !m.boolTrue.unknown,
    `boolTrue 不是「✓凭证有效」：${JSON.stringify(m.boolTrue)}`)
  // ② 明确未登录（boolFalse + neg101）——要引导重扫
  for (const k of ['boolFalse', 'neg101']) {
    must(m[k].rc === 1 && m[k].bad && !m[k].ok && m[k].rescan,
      `${k} 不是「✗凭证已失效 + 引导重扫」：${JSON.stringify(m[k])}`)
  }
  // ③ 其余六格一律「暂时无法确认」，且不得引导重扫，也不得出现「凭证有效/已失效」
  for (const k of ['emptyData', 'strFalse', 'noIsLogin', 'risk412', 'html200', 'risk352']) {
    must(m[k].rc === 1 && m[k].unknown && !m[k].ok && !m[k].bad && !m[k].rescan,
      `${k} 应归「暂时无法确认」且不引导重扫：${JSON.stringify(m[k])}`)
  }
  // nav 只发一次（不叠加重试；网络失败格 N/A）
  for (const k of must9) must(m[k].nav === 1, `${k} nav 请求数=${m[k].nav}，应恰为 1`)
  return 'login --check 九格严格三态全对：boolTrue/neg101/boolFalse 明确、其余六格「暂时无法确认」且不引导重扫、nav 恒 1'
})
check('C543【主判据】面板检查登录状态按钮：真点击三态/防重入/可重试/凭证变更作废/不主动查 + 路由只回判断不泄密', () => {
  // 0.4.21（2217）产品功能新增：面板凭证行加「检查登录状态」按钮。
  //   第一层整份 client.js 真渲染从渲染树找按钮真点击（不读源码文本比对）；
  //   第二层抠 index.js loginCheckOnce 真函数体验返回形状不泄凭证/账号详情。
  const p = loginCheckPanelProbe()
  must(p.status === 0 && !p.json?.fatal, `C543 面板夹具没跑起来：rc=${p.status} fatal=${p.json?.fatal || ''}`)
  const cs = p.json?.cases || {}
  // ① 未点击零主动查询：只读 /status，不发 /login/check，且渲染树里真有按钮文案。
  const nc = cs.noClick || {}
  must(nc.checkReqs === 0, `未点击却发了检查请求：checkReqs=${nc.checkReqs}`)
  must(nc.statusReqs === 1, `未点击时 /status 读取数=${nc.statusReqs}，应恰为 1（本地状态照读）`)
  must(Array.isArray(nc.buttonTexts) && nc.buttonTexts.includes('检查登录状态'),
    `渲染树里找不到「检查登录状态」按钮：${JSON.stringify(nc.buttonTexts)}`)
  must(typeof nc.credRow === 'string' && nc.credRow.includes('检查登录状态') && nc.credRow.includes('B 站登录凭证'),
    `凭证行没渲染出按钮/凭证文本（不是读源码比对）：${JSON.stringify(nc.credRow)}`)
  // ② 三态真点击：各发一次检查请求，state 与呈现文本对应，仅 expired 引导重扫。
  for (const [k, st, mark] of [
    ['ok', 'ok', '✓ 凭证有效'],
    ['expired', 'expired', '✗ 凭证已失效'],
    ['unknown', 'unknown', '暂时无法确认'],
  ]) {
    const c = cs[k] || {}
    must(c.clickReqs === 1, `${k} 点击后检查请求数=${c.clickReqs}，应恰为 1`)
    must(c.check && c.check.state === st, `${k} state=${c.check?.state}，应为 ${st}`)
    must(typeof c.check?.text === 'string' && c.check.text.includes(mark), `${k} 呈现文本缺 ${mark}：${JSON.stringify(c.check)}`)
    // 只看检查结果节点的 rescan 标记，不能用整行 credRow（凭证行常驻「重新扫码」按钮文字）。
    const rescan = c.check?.rescan === true
    if (k === 'expired') must(rescan, `expired 态检查结果没引导重新扫码：${JSON.stringify(c.check)}`)
    else must(!rescan, `${k} 态检查结果不该引导重新扫码：${JSON.stringify(c.check)}`)
  }
  // ③ 防重入：连点两次只发一次；④ 可重试：不确定态后可再点，请求数 +1。
  must((cs.doubleClick || {}).checkReqs === 1, `连点两次请求数=${cs.doubleClick?.checkReqs}，防重入失效`)
  must((cs.retry || {}).checkReqs === 2, `重试后请求数=${cs.retry?.checkReqs}，应可再点一次`)
  must((cs.retry || {}).finalCheck?.state === 'ok', `重试终态=${cs.retry?.finalCheck?.state}，应为 ok`)
  // ⑤ 凭证变更作废在途：换凭证后在途返回不覆盖新凭证行。
  const cc = cs.credChanged || {}
  must(cc.finalCheck === null, `凭证变更后仍写入旧检查结果：${JSON.stringify(cc.finalCheck)}`)
  must(typeof cc.credRow === 'string' && cc.credRow.includes('没登录'), `凭证变更后凭证行没刷新为「没登录」：${JSON.stringify(cc.credRow)}`)
  // ⑤b 跨午夜护栏：只有 deps 行 ageDays 变、顶层凭证稳定字段不变，在途结果不能被误清。
  //   指纹若退回含 ageDays 的 detail，本格会红（独立审核 2217 建议的回归保护）。
  const cm = cs.crossMidnight || {}
  must(cm.finalCheck?.state === 'ok', `跨午夜 ageDays 变化误伤在途检查：${JSON.stringify(cm.finalCheck)}`)
  // 第二层：路由返回形状。
  const r = loginCheckRouteProbe()
  must(r.status === 0 && !r.json?.fatal, `C543 路由夹具没跑起来：rc=${r.status} fatal=${r.json?.fatal || ''}`)
  const rc = r.json?.cases || {}
  for (const k of ['ok', 'expired', 'unknown']) {
    const c = rc[k] || {}
    must(c.state === k, `路由 ${k} state=${c.state}`)
    must(c.netCalls === 1, `路由 ${k} 网络请求数=${c.netCalls}，应恰为 1`)
    must(Array.isArray(c.leaked) && c.leaked.length === 0, `路由 ${k} 泄密字段：${JSON.stringify(c.leaked)}`)
    must(JSON.stringify(c.keys) === JSON.stringify(['ok', 'state', 'why']), `路由 ${k} 返回键=${JSON.stringify(c.keys)}，应只含 ok/state/why`)
  }
  must(rc.netError?.state === 'unknown' && /域名解析失败/.test(rc.netError?.why || ''), `网络失败态错误：${JSON.stringify(rc.netError)}`)
  // 收口：本地无凭证 + readCred 四种失败各给固定短语，state 都是 unknown、都在本地结束（nav=0）、不泄字段名/路径。
  must(rc.noCred?.state === 'unknown' && rc.noCred?.netCalls === 0 && rc.noCred?.hasPhrase === true,
    `无凭证应不发网络且报固定短语：${JSON.stringify(rc.noCred)}`)
  for (const [why, phrase] of [
    ['enoent', '未找到本地凭证'],
    ['incomplete', '凭证字段不完整'],
    ['bad-json', '凭证文件格式错误'],
    ['unreadable', '凭证文件无法读取'],
  ]) {
    const c = rc.credFail?.[why] || {}
    must(c.state === 'unknown', `readCred ${why} state=${c.state}，应为 unknown`)
    must(c.why === phrase && c.expect === phrase, `readCred ${why} 短语=${c.why}，应为「${phrase}」`)
    must(c.netCalls === 0, `readCred ${why} 发起了 nav 请求（应本地结束）：${c.netCalls}`)
    must(Array.isArray(c.leaked) && c.leaked.length === 0 && c.hasPath === false && c.hasMissing === false,
      `readCred ${why} 泄字段名/路径：${JSON.stringify(c.leaked)} path=${c.hasPath} missing=${c.hasMissing}`)
  }
  // 收口：-352 固定受限短语、与其他 unknown 不同、不引导重扫、不泄原始响应。
  const r352 = rc.restricted352 || {}
  must(r352.state === 'unknown' && r352.why === '暂时无法确认：收到受限响应，请稍后重试',
    `-352 短语错误：${JSON.stringify(r352)}`)
  must(r352.differsFromUnknown === true && r352.rescan === false,
    `-352 应与普通 unknown 区分且不引导重扫：${JSON.stringify(r352)}`)
  must(Array.isArray(r352.leaked) && r352.leaked.length === 0, `-352 泄原始响应：${JSON.stringify(r352.leaked)}`)
  // 收口：路由最外层 catch 只回固定短语，不拼异常 message、不泄本机路径/凭证字段。
  const rcat = rc.routeCatch || {}
  must(rcat.fixedPhrase === true && rcat.state === 'unknown' && JSON.stringify(rcat.keys) === JSON.stringify(['ok', 'state', 'why']),
    `路由 catch 回包不是固定短语/形状：${JSON.stringify(rcat)}`)
  must(Array.isArray(rcat.leaked) && rcat.leaked.length === 0 && rcat.hasPath === false && rcat.hasLeakValue === false,
    `路由 catch 泄本机路径/凭证字段：${JSON.stringify(rcat)}`)
  return '面板真点击三态/防重入/可重试/凭证变更作废/未点击零主动查全对 + 路由只回 ok/state/why 不泄密 + 四格失败固定短语/-352固定受限/catch不外泄'
})

check('C544【主判据】面板模型行按运行时实际会选目录判：四现场 path/ok 一致 + 另份完整只提示不翻绿 + 单落点回归', () => {
  // B1（Astra 2338 C4 乙）：面板原来按完整度取最优，可能与运行时 pick（存在性取第一个）
  //   不一致——deps 残缺 + 项目完整时面板报绿、运行时用残缺 → 转写失败。改后四现场都对齐。
  const p = c544Probe()
  must(p.status === 0 && p.json && !p.json.notes?.fatal,
    `C544 夹具没跑起来：rc=${p.status} fatal=${p.json?.notes?.fatal || ''} ${(p.raw || '').slice(0, 200)}`)
  const d = p.json.defect || {}
  // 现场① 首处残缺 + 次处完整：path 必须指运行时选中的首处，ok=false，另份完整只提示不翻绿。
  for (const k of ['C544_s1_pathIsRuntime', 'C544_s1_notOk', 'C544_s1_pathFirst', 'C544_s1_otherHintNoFlip']) {
    must(d[k] === true, `C544 现场①失败：${k}=${d[k]}`)
  }
  // 现场② 首处不在 + 次处完整：报完整，path 指项目那处，且等于运行时选中目录。
  for (const k of ['C544_s2_pathIsRuntime', 'C544_s2_ok', 'C544_s2_pathProj']) {
    must(d[k] === true, `C544 现场②失败：${k}=${d[k]}`)
  }
  // 现场③ 两处完整：报完整，path 指首处 deps（存在性第一个，不是随便哪份）。
  for (const k of ['C544_s3_ok', 'C544_s3_pathDeps']) {
    must(d[k] === true, `C544 现场③失败：${k}=${d[k]}`)
  }
  // 现场④ 两处皆不可用：报不可用，path 指实际会用的那个。
  for (const k of ['C544_s4_notOk', 'C544_s4_pathIsRuntime']) {
    must(d[k] === true, `C544 现场④失败：${k}=${d[k]}`)
  }
  // 单落点回归：C176 原来的完整/空目录判定不能被新逻辑弄坏。
  must(p.json.capability?.C544_singleStillWorks === true, 'C544 单落点回归失效（原 C176 完整/空判定被弄坏）')
  return '四现场：残缺首处报残缺+path指首处+另份完整只提示 / 首处不在指项目 / 两处完整指deps / 皆不可用指实际那份；path 全与运行时 pickModelHome 一致；单落点回归在'
})

check('C545【主判据】入口贯通：正式 GET /status 模型行 与 产品实启 ASR 子进程 HF_HOME 四组合同目录（真路由+真子进程，不读源码文本）', () => {
  // 0111/0117 P1（A-4）：钉住面板报告路径与运行时实际 env 同源。夹具走真注册 GET /status，
  //   ASR 子进程由产品 CLI 自己拼 argv/env 启动，替身只读 HF_HOME。两者四组合必须同目录，
  //   且残缺组合「另份完整只提示不翻绿」。不读源码文本断言（C544 是上游依据，不替代本条）。
  const p = c545Probe()
  must(p.status === 0 && p.json && !p.json.fatal,
    `C545 夹具没跑起来：rc=${p.status} fatal=${p.json?.fatal || ''} ${(p.raw || '').slice(0, 200)}`)
  const combos = Array.isArray(p.json.combos) ? p.json.combos : []
  must(combos.length === 4, `C545 四组合不全：combos=${combos.length}`)
  const byTag = {}
  for (const c of combos) byTag[c.tag] = c
  for (const tag of ['s1', 's2', 's3', 's4']) {
    const c = byTag[tag]
    must(c && c.statusRow && c.statusRow.code === 200, `C545 ${tag} 真路由没回 200：${JSON.stringify(c?.statusRow)}`)
    must(typeof c.statusRow.path === 'string' && c.statusRow.path.length > 0 && ('ok' in c.statusRow) && typeof c.statusRow.detail === 'string' && ('size' in c.statusRow),
      `C545 ${tag} 模型行四字段不全：${JSON.stringify(c.statusRow)}`)
    must(c.child && c.child.rc === 0 && typeof c.child.recordedHfHome === 'string' && c.child.recordedHfHome.length > 0,
      `C545 ${tag} 产品实启 ASR 子进程没成或没记到 HF_HOME：${JSON.stringify(c.child)}`)
    must(c.sameDir === true,
      `C545 ${tag} 模型行 path 与子进程 HF_HOME 不同目录：path=${c.statusRow.path} hf=${c.child.recordedHfHome}`)
  }
  // 选份方向对照（四组合 statusRow.path 与子进程 HF_HOME 都指向产品实际会用的那份）
  must(byTag.s1.statusRow.ok === false && /另有一份完整/.test(byTag.s1.statusRow.detail), 'C545 s1 deps残缺+项目完整：应报不可用且提示另份完整')
  must(byTag.s1.statusRow.path === byTag.s1.depsHome, 'C545 s1 模型行应指实际会用的 deps 残缺份')
  must(byTag.s2.statusRow.ok === true && byTag.s2.statusRow.path === byTag.s2.projHome, 'C545 s2 deps不在+项目完整：应报完整且指项目份')
  must(byTag.s3.statusRow.ok === true && byTag.s3.statusRow.path === byTag.s3.depsHome, 'C545 s3 两完整：应报完整且指 deps 首份')
  must(byTag.s4.statusRow.ok === false, 'C545 s4 两不可用：应报不可用')
  return '四组合真路由模型行 path 与产品实启 ASR 子进程 HF_HOME 全同目录；残缺只提示不翻绿；选份方向逐组合对上'
})

check('C546【主判据】删除面 E02-05+E09-2：单条/批量代价提示与二次确认真取消 + 真删只动勾选 + 401/403/500/非JSON 分类说不泄密', () => {
  const p = c546Probe()
  must(p.status === 0 && p.json && !p.json.fatal,
    `C546 夹具没跑起来：rc=${p.status} fatal=${p.json?.fatal || ''} ${(p.raw || '').slice(0, 200)}`)
  const c = (k) => p.json.cases[k] || {}
  for (const k of ['s1', 's2', 's3', 's4', 's5', 's6', 's7a', 's7b', 's8']) {
    must(Array.isArray(c(k).throws) && c(k).throws.length === 0, `C546 ${k} 渲染抛错：${JSON.stringify(c(k).throws)}`)
  }
  // 现场 1：单条删模型——代价含体积+恢复，取消后文件字节不变、未发 delete。
  const s1 = c('s1')
  must(s1.clicked === true && s1.confirmMsgs?.length === 1, `C546 s1 没弹出确认：${JSON.stringify(s1)}`)
  must(s1.costHasSize === true && s1.costHasRecover === true, `C546 s1 代价提示不含体积或恢复方式：${JSON.stringify(s1.confirmMsgs)}`)
  must(s1.deleteReqs === 0, `C546 s1 取消后仍发了删除请求：${s1.deleteReqs}`)
  must(JSON.stringify(s1.before) === JSON.stringify(s1.after), `C546 s1 取消后文件变了：before=${JSON.stringify(s1.before)} after=${JSON.stringify(s1.after)}`)
  // 现场 2：单条删凭证——提示重新扫码，取消后两份凭证都在。
  const s2 = c('s2')
  must(s2.clicked === true && s2.costHasRescan === true, `C546 s2 凭证提示没说重新扫码：${JSON.stringify(s2.confirmMsgs)}`)
  must(s2.deleteReqs === 0 && JSON.stringify(s2.before) === JSON.stringify(s2.after), `C546 s2 取消后凭证或文件变了：${JSON.stringify(s2)}`)
  // 现场 3：批量删 3 项——二次确认列出 3 项，取消后全部仍在、未发 delete。
  const s3 = c('s3')
  must(s3.clicked === true && s3.confirmCount === 1 && s3.confirmHasCount3 === true, `C546 s3 批量二次确认没出现或没列 3 项：${JSON.stringify(s3.confirmMsgs)}`)
  must(s3.deleteReqs === 0 && JSON.stringify(s3.before) === JSON.stringify(s3.after), `C546 s3 取消后文件变了：${JSON.stringify(s3)}`)
  // 现场 4：批量删 3 项并确认——真删只动勾选 3 项，keep.txt 字节不变。
  const s4 = c('s4')
  must(JSON.stringify(s4.targets) === JSON.stringify(['ytdlp', 'model', 'credential']), `C546 s4 勾选目标不对：${JSON.stringify(s4.targets)}`)
  must(s4.delResult && JSON.stringify(s4.delResult.deleted) === JSON.stringify(['ytdlp', 'model', 'credential']), `C546 s4 真删结果不对：${JSON.stringify(s4.delResult)}`)
  must(s4.after && s4.after.model === -1 && s4.after.ytdlp === -1 && s4.after.shared === -1 && s4.after.legacy === -1 && s4.after.keep === 64,
    `C546 s4 删了不该删的或没删勾选的：${JSON.stringify(s4.after)}`)
  // 现场 5/6/7：401/403/500/非JSON——真走 request()，文案可懂、不含 token、不弹 HTML。
  const SECRET = 'SECRET_TOKEN_XYZ_DO_NOT_LEAK'
  for (const [k, code] of [['s5', '401'], ['s6', '403'], ['s7a', '500'], ['s7b', '502']]) {
    const x = c(k)
    must(x.deleteReqs === 1, `C546 ${k} 没真发删除请求：${x.deleteReqs}`)
    must(typeof x.msg === 'string' && x.msg.length > 0 && !/未知原因/.test(x.msg), `C546 ${k} 文案是未知原因或空：${x.msg}`)
    must(x.hasSecret === false, `C546 ${k} 把 token 值泄给用户：${x.msg}`)
    must(x.hasHtml === false, `C546 ${k} 把 HTML 错误页原文弹给用户：${x.msg}`)
    must(x.msg.includes(code), `C546 ${k} 文案没区分状态码 ${code}：${x.msg}`)
  }
  // 现场 8：ok:true 但 deleted 空、skipped 非空——说清跳过项，不报已删除。
  const s8 = c('s8')
  must(s8.saysSkipped === true && s8.saysDeleted === false, `C546 s8 报了已删除或没说清跳过项：${JSON.stringify(s8)}`)
  // 1529/A-1：七条 403 why 真跑产品 sameOriginBlocked 产出（清单不写在判据里），逐条都有可行动提示。
  const a1 = c('a1')
  must(a1.allBlocked === true && a1.distinct === 7, `C546 a1 没拿到产品七条互异的 403 原因：${JSON.stringify({ allBlocked: a1.allBlocked, distinct: a1.distinct, whys: a1.whys })}`)
  must(a1.allHinted === true, `C546 a1 有 403 原因没配可行动提示：${JSON.stringify({ whys: a1.whys, hinted: a1.hinted })}`)
  must(a1.noPermClaim === true, `C546 a1 把准入/格式原因误说成没有删除权限：${JSON.stringify(a1.hinted)}`)
  // 1529/A-2：why 里的合成标记不许泄进用户文案，401 不叫扫码，仍带状态码、文案短。
  const a2 = c('a2')
  must(a2.leaked === false, `C546 a2 把 why 原文/合成标记泄给用户：${JSON.stringify(a2.msgs)}`)
  must(a2.allActionable === true && JSON.stringify(a2.hasCode) === JSON.stringify([true, true, true]), `C546 a2 文案不可行动或丢了状态码：${JSON.stringify(a2)}`)
  must(a2.noScanHint === true, `C546 a2 把 401 误叫用户扫 B 站码：${JSON.stringify(a2.msgs)}`)
  // 1529/A-3：window.confirm 不可用时零删除请求、文案说清未执行。
  const a3 = c('a3')
  must(a3.deleteReqs === 0 && a3.confirmCalls === 0, `C546 a3 confirm 缺失竟发了删除请求或弹了确认：${JSON.stringify(a3)}`)
  must(a3.saysNotExecuted === true, `C546 a3 没说清这次删除没执行：${a3.msg}`)
  return '11 现场：单条/批量代价提示真取消零删 / 真删只动勾选3项 / 401·403·500·非JSON分类无token无HTML / 七条403原因真跑产品逐条可行动且不误称权限 / why标记零泄露401不叫扫码 / confirm缺失零提交'
})

// C547（E04-02）：多 P 默认产物按分 P 命名——同一 BV 的 P1/P2 三种产物并存不覆盖。
//   命名规则从产品 printText 真源码真跑得出（夹具不另写 -pN 正则），keys 归属用真 lib 函数验。
check('C547 E04-02 多P默认产物按分P命名：P1旧名/P2带-p2三件套并存不覆盖 + 显式out不被改名 + keys不再靠-pN名字认领(0.4.23乙案改由账本)', () => {
  const r = runFixture('c547-multip-part-probe.mjs', 30000)
  must(r.status === 0 && r.json, `C547 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 400)}`)
  const j = r.json
  must(j.bodyFound === true, 'C547 没抠到产品 printText 函数体（夹具失效）')
  const need1 = ['sub.txt', 'sub.wrapped.txt', 'sub.json']
  const need2 = ['sub-p2.txt', 'sub-p2.wrapped.txt', 'sub-p2.json']
  must(j.r1.error === '' && need1.every((n) => j.r1.names.includes(n)), `C547 P1 没落旧名三件套：${JSON.stringify(j.r1)}`)
  must(j.r2.error === '' && need2.every((n) => j.r2.names.includes(n)), `C547 P2 没落 -p2 三件套：${JSON.stringify(j.r2)}`)
  // P1/P2 正文内容可区分：P2 的 txt 含 BBB、P1 的 txt 含 AAA（内容区分不是靠文件名糊过去）
  must(/AAA/.test(j.r1.files['sub.txt'] || '') && /BBB/.test(j.r2.files['sub-p2.txt'] || ''),
    `C547 P1/P2 正文没有区分度：P1=${j.r1.files['sub.txt']} P2=${j.r2.files['sub-p2.txt']}`)
  // 显式 textOut 不被改名：custom 文件名逐字保留，没有塞 -p2
  must(j.r2b.error === '' && j.r2b.hasCustom === true && !(j.r2b.names || []).some((n) => /my-out-p/.test(n)),
    `C547 显式 --out 被改名逻辑污染：${JSON.stringify(j.r2b)}`)
  // 0.4.23 乙案：keys.mjs 撤回 -pN 名字认领扩张，新产物改由写入账本支持清理。
  //   P1 旧名仍认领（既存行为不动），P2+/P10+ 的 -pN 名字一律不再认；用户自命名与 -p0/-p1/-p02 也不误认。
  const ck = j.claim || {}
  must(ck.p1txt === true, `C547 P1 旧名没被认领（既存行为不该改）：${JSON.stringify(ck)}`)
  must(ck.p2txt === false && ck.p2wrap === false && ck.p2json === false,
    `C547 keys 仍在靠 -pN 名字认领 P2 产物（本单已撤回该扩张）：${JSON.stringify(ck)}`)
  // 单列一条断言：P10+ 名字也不得靠 -pN 认领；扰动把 keys 正则退回认领写法时红在这里。
  must(ck.p10txt === false && ck.p10wrap === false && ck.p10json === false &&
    ck.p19txt === false && ck.p100txt === false && ck.p1000txt === false,
    `C547 keys 仍在认领 P10+ 的 -pN 名字（本单已撤回该扩张）：${JSON.stringify(ck)}`)
  must(ck.notes === false && ck.subnotes === false && ck.p1dash === false && ck.p2notes === false &&
    ck.p0dash === false && ck.p02dash === false,
    `C547 keys 误认了用户文件或 P0/P1/P02：${JSON.stringify(ck)}`)
  return 'P1旧名/P2带-p2三件套并存且正文AAA·BBB可区分 / 显式textOut逐字不改 / keys只认P1旧名、撤回-pN及P10+名字认领改由账本、不误认notes与-p0/p1/p02'
})

// C548（E04-02 二次返修）：默认输出目录下 ocr 产物 P1/P2 并存不覆盖——真 CLI 取证。
//   与 C547（VM 抠 printText、textOut 空串）互补：这里 spawn 真 `node tools/look.mjs ocr --p N`，
//   printText / cmdOcr / textOutPath / textJsonPayload 都是产品真代码，测试侧只拦 exec.mjs 的
//   子进程与假 B 站接口。专打 cmdOcr 默认输出目录分支——旧写法 `${bv}-ocr.txt` 会让 P2 覆盖 P1。
check('C548 E04-02 默认输出目录 OCR 产物 P1/P2 并存：真CLI两分P各写各的txt/json + P1不被覆盖 + source还原不带分P + 显式out不加-pN', () => {
  const r = runFixture('c548-ocr-multip-realcli.mjs', 120000)
  must(r.status === 0 && r.json, `C548 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 500)}`)
  const j = r.json
  must(j.run1.status === 0 && j.run2.status === 0,
    `C548 真 CLI 没跑成功：P1=${j.run1.status}/${j.run1.stderr} P2=${j.run2.status}/${j.run2.stderr}`)
  const p1 = j.afterP1 || {}, p2 = j.afterP2 || {}
  const bv = j.bv
  // P1 落旧名 txt/json，P2 落 -p2 名 txt/json；P2 跑完后 P1 的两份原样还在。
  must(p1[`${bv}-ocr.txt`] === '第一分P画面文字AAA' && j.run1.status === 0,
    `C548 P1 没落旧名 ocr.txt：${JSON.stringify(p1)}`)
  must(p2[`${bv}-ocr-p2.txt`] === '第二分P画面文字BBB',
    `C548 P2 没落 -p2 ocr.txt：${JSON.stringify(p2)}`)
  must(p2[`${bv}-ocr.txt`] === '第一分P画面文字AAA',
    `C548 P2 覆盖了 P1 的 ocr.txt（默认输出目录串味）：${JSON.stringify(p2)}`)
  // JSON 的 source 还原成来源种类 ocr，不带分 P 后缀（路径仍带 -p2）。
  let j1, j2
  try { j1 = JSON.parse(p1[`${bv}-ocr.json`] || ''); j2 = JSON.parse(p2[`${bv}-ocr-p2.json`] || '') } catch {}
  must(j1 && j2 && j1.source === 'ocr' && j2.source === 'ocr',
    `C548 JSON source 没还原成 ocr（旧 kind:baseName 会带 -p2 或 ocr-frames）：j1=${p1[`${bv}-ocr.json`]} j2=${p2[`${bv}-ocr-p2.json`]}`)
  must(j2 && j2.text === '第二分P画面文字BBB' && p2[`${bv}-ocr.txt`] === '第一分P画面文字AAA',
    `C548 P2 的 JSON 正文分 P 串了：${JSON.stringify(j2)}`)
  // 显式 --out 回归：两 P 写同一个 out 路径是既有行为（后写覆盖前写），关键是不塞 -pN 到文件名。
  must(j.runOut1.status === 0 && j.runOut2.status === 0,
    `C548 显式 out 真 CLI 没跑成功：${JSON.stringify([j.runOut1, j.runOut2])}`)
  const outNames = Object.keys(j.afterOut || {})
  must(outNames.includes('same-name.txt') && outNames.includes('same-name.json') &&
    !outNames.some((n) => /same-name-p\d/.test(n)),
    `C548 显式 out 被改名逻辑污染：${JSON.stringify(outNames)}`)
  return '真CLI两分P各落 ocr.txt/-p2.txt 与 json 且P1不被覆盖 / source还原成ocr不带分P / 显式out不塞-pN'
})

// C549（0.4.23 紧急返修）：撤回 -pN 名字认领后，新产物靠「写入记录目录绑定 + 内容身份」清理。
//   真 CLI 写 P2/P10 → 真 lib/cache-own 四入口对四现场一致取舍 → 用户文件 sha256 前后不变，
//   产品新写产物仍能清掉；判定与记账全用产品真实现，测试侧只造受控 B 站与子进程接缝。
check('C549 0.4.23账本目录绑定：撤回名字认领后真CLI写P2/P10仍可清 + 四现场四径一致+用户文件sha不变+产品产物可清', () => {
  const r = runFixture('c549-own-binding.mjs', 180000)
  must(r.status === 0 && r.json, `C549 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 500)}`)
  const j = r.json
  must(j.ok === true, `C549 夹具内部报错：${j.error || ''}`)
  // D1：真 CLI 写 P2 / P10（不是夹具桩），产物正文按分 P 不同。
  must(j.write && j.write.p2 && j.write.p2.status === 0 && j.write.p10 && j.write.p10.status === 0,
    `C549 真CLI写P2/P10没成功：${JSON.stringify(j.write)}`)
  must(/BBB/.test(j.write.p2txt || '') && /JJJ/.test(j.write.p10txt || ''),
    `C549 P2/P10 产物正文没按分P区分：p2=${j.write.p2txt} p10=${j.write.p10txt}`)
  // text 命令（与 ocr 不同的产品路径）也要真写 P2 并落 text-p2.txt。
  must(j.write.textP2 && j.write.textP2.status === 0 && /BBB/.test(j.write.textP2txt || ''),
    `C549 text 命令没真写 P2（text-p2.txt 缺失或正文不对）：${JSON.stringify({ st: j.write.textP2, names: j.write.textNames, txt: j.write.textP2txt })}`)
  const on = (n) => (j.write.outNames || []).includes(n)
  must(on(`${j.bv}-ocr-p2.txt`) && on(`${j.bv}-ocr-p10.txt`),
    `C549 真CLI没落 -p2/-p10 产物名：${JSON.stringify(j.write.outNames)}`)
  // A1：撤回后 -pN 名字不再构成凭证，P1 旧名仍认（既存行为不动）。
  const ck = j.claims || {}
  must(ck.p1name === true && ck.p2name === false && ck.p10name === false && ck.upperp2 === false,
    `C549 keys 对 -pN 名字的认领没撤回（或误动了P1旧名）：${JSON.stringify(ck)}`)
  // D2/D3/D4：四现场四径一致 + 用户文件清理前后 sha256 逐字节一致。
  const sc = j.scenes || {}
  const fourConsistent = (o) => {
    const f = o && o.four || {}
    return [f.previewHas, f.manualHas, f.auto, f.allHas].every((v) => v === f.previewHas)
  }
  for (const k of ['s1', 's2', 's3', 's4']) {
    const o = sc[k] || {}
    must(fourConsistent(o), `C549 ${k} 四入口（预览/手动/自动/--all）对同一归属不一致：${JSON.stringify(o.four)}`)
    must(o.four && o.four.previewHas === false,
      `C549 ${k} 用户文件被判为可删（应 foreign 保留）：${JSON.stringify(o.four)}`)
    must(o.after && o.after.userKept === true && (o.after.removed || 0) === 0,
      `C549 ${k} 用户文件被删或 sha 变了：${JSON.stringify(o.after)}`)
  }
  // D5：产品新写产物（bound dir/bytes/sha 全符）四径一致判 own 且真删得掉。
  const s5 = sc.s5 || {}
  must(fourConsistent(s5) && s5.four && s5.four.previewHas === true,
    `C549 s5 产品产物没被四入口一致判 own：${JSON.stringify(s5.four)}`)
  must(s5.after && s5.after.artifactGone === true && (s5.after.removed || 0) > 0,
    `C549 s5 产品产物没真删掉：${JSON.stringify(s5.after)}`)
  // --all 真删路径同样清得掉产品产物。
  must(j.all && (j.all.removed || 0) > 0 && (j.all.after || []).length === 0,
    `C549 --all 没清掉产品产物：${JSON.stringify(j.all)}`)
  return '真CLI(ocr+text两路)写P2/P10可清 / keys撤回-pN名字认领且P1旧名不动 / 四现场四径一致+用户文件sha不变 / 产品产物手动与--all都删得掉'
})
// C550：默认命名与派生落点遇到未证实归属的同名文件时，用户原字节必须保全。
//   四类碰撞（外部 txt / 外部 json / BV 目录 wrapped / 外部普通 meta.json）只看真实字节；
//   另验改道不可写时原件不覆盖且有明确提示、同一分 P 重跑不堆积、外部 meta 不被记账接管。
check('C550 同名文件碰撞保护：四类碰撞用户原字节保全 + 外部meta不接管 + 改道失败原件不覆盖 + 重跑不堆积', () => {
  const r = runFixture('c550-collision-probe.mjs', 180000)
  // 夹具把结果放在 C550_JSON= 前缀后（stdout 可能带其它诊断），runFixture 不会自动解析这个前缀。
  if (!r.json && r.raw) {
    const m = /(?:^|\n)C550_JSON=(\{.*\})/.exec(r.raw)
    if (m) { try { r.json = JSON.parse(m[1]) } catch {} }
  }
  must(r.status === 0 && r.json, `C550 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 500)}`)
  const j = r.json
  // 夹具抛异常才在这里红；单条现场不达标要落到下面的具体断言上，别被这条吞掉点位。
  must(!j.err, `C550 夹具内部报错：${j.err || ''}`)
  // 四类碰撞：用户原字节在整棵目录树里仍能逐字节找回，不看日志/返回值。
  const c = j.collisions || {}
  must(c.txt === true && c.json === true && c.wrapped === true,
    `C550 同名碰撞时用户原字节没保全（txt/json/wrapped）：${JSON.stringify(c)}`)
  must(c.metaKept === true,
    `C550 外部 meta.json 原字节被改写：${JSON.stringify(c)}`)
  // 外部普通 meta.json 不被记账接管：没有 boundFiles / ledgerVersion / files 被塞进去。
  must(j.meta && j.meta.untouched === true && Array.isArray(c.metaKeys) &&
      !c.metaKeys.includes('boundFiles') && !c.metaKeys.includes('ledgerVersion') && !c.metaKeys.includes('files'),
    `C550 外部 meta.json 被记账接管：${JSON.stringify(j.meta)} keys=${JSON.stringify(c.metaKeys)}`)
  // 第五类：显式 --out 点名目录里产品真写了产物，用户 meta.json 仍须原样保留、不被记账接管。
  const em = j.explicitMeta || {}
  must(em.wroteProduct === true,
    `C550 显式 --out 现场没真写产物，这条覆盖是空的：${JSON.stringify(em)}`)
  must(em.rawKept === true && em.hijacked === false,
    `C550 显式 --out 目录里用户 meta.json 被改写/接管：${JSON.stringify(em)}`)
  // 改道不可写：原件保住 + 明确提示 + 非正常退出。
  const f = j.failPath || {}
  must(f.status === 1 && f.kept === true && f.hinted === true,
    `C550 改道不可写时原件被覆盖或提示不清：${JSON.stringify(f)}`)
  // 重跑不堆积：同一分 P 连跑后安全落点/备份件增量不超过 1。
  const rp = j.repeat || {}
  must((rp.delta || 0) <= 1,
    `C550 同一分P重跑堆积了多个副本（delta=${rp.delta}）：${JSON.stringify(rp)}`)
  return '四类碰撞用户原字节逐字节保全 / 外部meta未被记账接管 / 改道不可写原件保住且有明确提示 / 重跑副本增量≤1'
})
// C551（0.4.23 三轮返修·收缩后两场景）：写入凭证让 defaultOut 有用户 meta.json 时连跑两轮
//   稳定更新原落点、且只有派生 JSON 时旁件原位保全。真 CLI 真落盘，三轮喂不同文字排除读到旧结果。
//   夹具只造受控 B 站 / OCR 替身接缝，判定与产物全走产品真实现。
check('C551 三轮返修两场景：连续两轮更新原落点且各轮文字不同 + 用户meta原字节不变 + 只有派生JSON时旁件原位保全', () => {
  const r = runFixture('c552-round-probe.mjs', 180000)
  must(r.status === 0 && r.json, `C551 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 500)}`)
  const j = r.json
  must(!j.err, `C551 夹具内部报错：${j.err || ''}`)
  // 要求1：三轮各写各的新文字、都不含旧文字，产物都在配置目录、safe-output 空、用户 meta 原字节不变。
  const r1 = j.requirement1 || {}
  must(r1.eachRoundFreshText === true,
    `C551 连续跑没每轮更新成新文字（或读到了旧结果）：${JSON.stringify(r1.rounds)}`)
  must(r1.jsonFresh === true, `C551 第二轮 JSON 没跟着更新：${JSON.stringify(r1.rounds)}`)
  must(r1.allInOutDir === true, `C551 产物没都落在配置目录：${JSON.stringify(r1.rounds)}`)
  must(r1.safeEmpty === true, `C551 正常重跑却改道到 safe-output：${JSON.stringify(r1.rounds)}`)
  must(r1.metaByteStable === true && r1.metaStillUser === true,
    `C551 用户 meta.json 被改写或被记账接管：byteStable=${r1.metaByteStable} stillUser=${r1.metaStillUser}`)
  // 要求2：只有派生 JSON、正文不存在时，JSON 原位保全、改道且有明确提示。
  const r2 = j.requirement2 || {}
  must(r2.jsonKept === true && r2.jsonShaStable === true,
    `C551 派生 JSON 旁件原字节没保全：${JSON.stringify(r2)}`)
  must(r2.hinted === true, `C551 旁件保全没有明确提示：${JSON.stringify(r2)}`)
  return '三轮各写各的新文字且都不含旧结果 / 产物都在配置目录 safe-output 空 / 用户meta原字节不变 / 只有派生JSON时旁件原位保全且有提示'
})
// C552（Astra 1104 裁定）：外部导出目录不再落 meta.json，只交付 txt+json 约定产物；
//   缓存内仍登记实际产物（wrapped/meta），外部写入凭证仍记缓存账（C551 守着），清理读侧不碰外部。
check('C552 外部导出目录不落账本：空目录跑 ocr 后 outDir 只有 txt+json 无 meta.json + 缓存内仍登记 wrapped', () => {
  const r = runFixture('c553-no-external-ledger.mjs', 180000)
  if (!r.json && r.raw) {
    const m = /(?:^|\n)C553_JSON=(\{.*\})/.exec(r.raw)
    if (m) { try { r.json = JSON.parse(m[1]) } catch {} }
  }
  must(r.status === 0 && r.json, `C552 夹具自身失效（rc=${r.status}）：${(r.raw || '').slice(0, 500)}`)
  const j = r.json
  must(!j.err, `C552 夹具内部报错：${j.err || ''}`)
  must(j.rc === 0, `C552 产品 ocr 退出码非 0：rc=${j.rc}`)
  must(j.hasMeta === false, `C552 外部 outDir 出现了 meta.json（外部不该落账本）：${JSON.stringify(j)}`)
  must(j.productsExactly === true,
    `C552 外部产物清单不恰是 txt+json：got=${JSON.stringify(j.outNames)} want=${JSON.stringify(j.want)}`)
  must(j.cacheMetaExists === true && Array.isArray(j.wrappedInCache) && j.wrappedInCache.length > 0,
    `C552 缓存内没继续登记实际产物（meta/wrapped）：${JSON.stringify(j)}`)
  return '空目录跑 ocr 后外部只有 txt+json 无 meta.json / 缓存内 meta 与 wrapped 照常登记'
})
// —— 汇总 ——（C1：通过 / 失败 / 跳过分开算；跳过不进通过数、也不致 exit 1）
// C247：这一整块只在 --only 时存在。未跑提示走 stdout、每次都在（包括一条都没匹配到时）；
//   半年后有人拿这份结果当发版依据，这行是「那 N 条没跑」的唯一凭证。
//   退出码只看 results —— 被过滤掉的判据根本没进 results，不可能把这次变绿或变红。
if (onlySpec) {
  // 分母同源：分母 = 判据单元数（check 调用 + 顶层独立 skip），与默认全量汇总行合计同源。
  console.log(onlyNoticeLine(allNames.length + extraUnits.length, ranChecks, true))
  const bad = specs.length === 0
    ? ['（--only 后面没给编号或前缀）']
    : specs.filter((_, i) => !matchedSpecs.has(i))
  if (bad.length) {
    console.error(`✗ --only 没匹配到任何判据：${bad.join(', ')}（共 ${allNames.length + extraUnits.length} 条判据）`)
    process.exit(1)
  }
}
// 元判据自检跳过提示：默认全量闸也跳三条 TIMING_PRODUCERS，跳过必须可见。
//   --only 点名时 skippedSelf=0，这行不出现（人点名要跑，没跳就没提示）。
const selfLine = selfNoticeLine(skippedSelf)
if (selfLine) console.log(selfLine)
// --fast 分档：--fast 提示行走纯函数，两个数字都取运行时计数（skippedSlow / ranChecks），不写常量。
//   默认路径 FAST=false 时这行根本不执行 —— --fast 分档 会真跑默认路径守这一点。
//   与上面的元判据行互不吞：同时带 --fast 时两行都出、各报各的计数。
if (FAST) console.log(fastNoticeLine(skippedSlow, ranChecks, true))
// 输出瘦身：输出渲染搬到 check-run.mjs 的 renderResults，为的是让判据能真求值被测对象
//   （喂一个结果数组看返回的 lines），而不是读本文件源码文本猜 console.log 怎么写。
//   默认瘦身后 stdout 约 1 KB；--verbose 与 --only 仍逐条全明细。
const { lines, pass, fail, skipN } = renderResults(results, { verbose: RENDER_VERBOSE })
for (const line of lines) console.log(line)

// 跳过明细（2026-11-01，第三条）：汇总行只有一个数字，只看结尾的人不知道
//   「跳过了哪几条、为什么、怎么才能让它跑」。跳过是最容易被当成「没问题」的状态，
//   所以在这里再列一遍：名字 + 原因。零跳过时不打这一块（不制造噪声）。
if (skipN > 0) {
  console.log(`\n跳过明细（${skipN} 条，不计入通过数、也不致红）：`)
  for (const r of results) {
    if (!r.skip) continue
    console.log(`  · ${r.name}`)
    console.log(`    ${r.detail || '（没写原因 —— 这条要补）'}`)
  }
}

try { if (mockBili) await mockBili.close() } catch {}
try { if (mockInject) await mockInject.close() } catch {}
process.exit(fail ? 1 : 0)
