/**
 * dsh-bili-watch —— B 站「看内容」的命令与工具入口。
 *
 * 为什么单独做插件：看视频的动作是固定的（取字幕 / 转写 / 抽帧 OCR），
 * 让人敲 /bili 少花推理 token；同时注册一个 bili_watch 工具，模型自己也能调，
 * 不会因为「只做了命令」而变成没人调度。
 *
 * 两侧执行同一份 lookup：spawn 插件自带的只读工具
 *   <插件目录>\tools\look.mjs
 * 只读、匿名，不改任何业务状态。
 */
import { execFile } from 'node:child_process'
// C227-B：平台判定与子进程调用统一走这两个 lib；别名与守卫的禁词不同名。
import { runSpawn, runExecFileSync } from './lib/exec.mjs'
import { SLASH_COMMAND_NAMES, TOOL_COMMAND_NAMES, slashTargetOf } from './lib/host-commands.mjs'
import { isWin, cudaRuntimeSupported } from './lib/platform.mjs'
// issue #23：CUDA 行状态/缺项/安装资格的唯一判定（纯函数）。
import { CUDA_STATES, classifyCudaState, cudaRowFacts } from './lib/cuda-dep.mjs'
// FFmpeg 两阶段施工：候选顺序/来源/探测判定/失败分类统一走 lib/ffmpeg-policy.mjs。
import { isBareCommand, selectFfmpegAsync, sourceText, statusOfExecResult, statusText, classifyProbeFailure, PROBE_STATUS } from './lib/ffmpeg-policy.mjs'
// Python 运行环境：DEPS/PROJ 候选顺序、脚本/模型选择与 import 探测代码统一走 lib/py-env-plan.mjs。
import { resolveProjRoot, pyEnvPlan, ASR_IMPORT_CODE, OCR_IMPORT_CODE, pythonEnvReadiness } from './lib/py-env-plan.mjs'
// 1544：斜杠层的参数表与布尔真假口径都从这里取。lib/params.mjs 是纯数据 + 纯函数，
//   没有 IO 也没有副作用，宿主 import 它不会把 CLI 的顶层读取（argv / 环境 / 退出）带进来。
import { toolLimitDescription } from './lib/list-input.mjs'
import { FLAGS, flagKindOf, boolValueOf, orderError, flagValueError, unacceptedFlagNames, cliOptionArgv } from './lib/params.mjs'
import { toolArgsError, toolOptionEntries } from './lib/tool-args.mjs'
// C07：宿主工具 schema 与斜杠提示里的 format/out 说明由输出契约派生，不在 index.js 手写第二份规则。
import { toolFormatDescription, toolOutDescription, slashOutputHint } from './lib/output-contract.mjs'
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeSync, writeFileSync } from 'node:fs'
// K4-B E05-F02：download.log 受管追加（与 fetch-deps 共用同一阈值/截尾实现）。
import { appendBoundedLog } from './lib/log-tail.mjs'
import { tmpdir, homedir } from 'node:os'
import { dirname, join, relative, basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// 2026-10-31：cleanKey / bvOf / cutCp / looksLikeOwnUrlDir 原来在本文件有一份、
//   tools/look.mjs 里也有一份（逐字相同）。搬进 lib/keys.mjs 后物理上只剩一份，两个进程各 import。
//   依赖只有一个只读常量 OWN_CACHE_DIRS（lib/consts.mjs），不碰可变状态，可以放心共用。
// 2026-10-31：锁判据（pidAlive / readLock / lockExpired / hasAnyLock / isAdoptableDir）
//   同理搬进 lib/locks.mjs；CACHE_MARK 从 lib/consts.mjs 拿。
// 2026-10-31：consts 里的两个常量在本文件已经没人读了——CACHE_MARK 只被 pickCacheDir 用、
//   OWN_CACHE_DIRS 只被 migrateLegacyCache 用，两者都搬进 lib/cache-path.mjs 了。
//   留着 import 会让人以为本文件还在判根标记/子目录归属。
// isAdoptableDir 只被 lib/cache-path.mjs 的 resolveCacheDir 用，本文件不再直接调用。
// 0.4.8 C1：清缓存的三个入口改走 lockState 三态（读不出来 = unknown，不再压成「没锁」）；
//   hasAnyLock 那个布尔薄壳只留给老调用方与 C6 真跑判据。
import { lockState } from './lib/locks.mjs'
// 活锁检查范围：自动清理扫根兜底，手动清理从 tokens 反推 BV 子树/根级 meta 锁精确扫。
import { rootScopes, scopesFromEntryNames, genScopeLockState } from './lib/clean-scopes.mjs'
// 2026-10-31：删除面判据（归属 / 根标记 / 统计 / 清除）搬进 lib/cache-own.mjs。
//   此后 isOwnBvDir 也不再直接调用（isOwnedEntry 在 lib 里用它），这里只留还读得到的四个。
import { dirStat, isOwnedEntry, isOurCacheRoot, removeOwned, removeAllOwned, cachePreview, cacheBreakdown, genUnitPreview, removeGenUnits, bvUnitPreview, removeBvUnits, otherUnitPreview, removeOtherUnits, fullClearRootIdentity, sharedSourceProtected, sourceHasProvenBatchSibling, sourceProvenState, probeSharedSourceDependencies } from './lib/cache-own.mjs'
// 2026-12-10 件C 第三件：autoCleanCache 真接批次成员级核验（verifyBatch），不再自己按文件名猜归属。
import { verifyBatch } from './lib/batch-retire.mjs'
import { readManifest, ledgerFilesOf } from './lib/frames.mjs'
// local 批次成员识别与写侧 frameMembers 同源，
//   不要在 autoCleanCache 里自己拼 <tag>-NN 正则——判据只留一份。
import { frameMembers } from './lib/frame-members.mjs'
// C236b：三档 deleteMode 的唯一实现；手动 / 自动 / --all 三条路径都从这里取策略。
import { manualGate, manualPreview, manualExecution } from './lib/manual-root.mjs'
import { cleanupReceipt, normalizeDeleteMode, deletePaths, DELETE_MODES, invalidDeleteModeOf } from './lib/recycle.mjs'
import { modelRow, MODEL_EXPECTED_MB } from './lib/model-integrity.mjs'
// K1（D-O33/34/G02-F04）：模型只删实际受管的 hub 仓库；混放/链接/另一候选只读报告。
import { inspectManagedModel, removeManagedModel, otherModelCopies, listKeptModelEntries, managedModelRepoPath } from './lib/model-delete.mjs'
import { cleanKey, bvOf, cutCp, looksLikeOwnUrlDir, PROVEN_FIXED_NAMES } from './lib/keys.mjs'
// UA 搬进 lib/consts.mjs —— 原来本文件与 tools/look.mjs 各写一份、
//   逐字相同，而 lib/bili-api.mjs 的 jget 默认头也要它，lib 不能反向 import 入口。
//   本文件里只用于扫码登录那三处（QR_GEN / QR_POLL / fillBuvids）。
import { UA, REF, NEXT_STEP_PREFIX } from './lib/consts.mjs'
// 2026-10-31：调优表与钳制/换算搬进 lib/tuning.mjs。
//   原来本文件与 tools/look.mjs 各写一份 TUNING_DEFS，靠 C17 逐键比对绑在一起；
//   现在物理上只有一份，两个入口只负责「把配置读出来」（depsCfg / readDepsCfg）。
import { TUNING_DEFS, TUNING_KEYS, lockTtlMsOf, normalizeTuning, tuningDefaults, tuningRanges, validateTuningPatch, tuningFallbackProblems } from './lib/tuning.mjs'
// 2026-10-31：runs.jsonl 的轮转 + 追加搬进 lib/runs.mjs（收路径参数，不碰状态）。
import { logRun } from './lib/runs.mjs'
// A 批方案 B 第 2 段：HTTP 失败 why、登录日志与下载日志统一用 lib/diag 的规则。
import { sanitizeLoginLogMessage, sanitizeLogLine, sanitizeWhy, sanitizeWhyFields, sanitizeDiagText, createStreamLineSanitizer } from './lib/diag.mjs'
// deps 路径判据与版本号读取搬进 lib/plugin-paths.mjs（与 tools/look.mjs 同一份）。
import { depsPaths, readPluginVersion, resolveDepsDir, DEPS_LOCK_NAME, depsLockFile } from './lib/plugin-paths.mjs'
// 2026-11-21（0.4.15 件一）：deps 锁三态判据收进 lib/deps-lock.mjs，本文件与 doctor.mjs 共用一份。
import { inspectDepsLockFile } from './lib/deps-lock.mjs'
// 2026-12-23 面板首批（D-O30/G02-F11）：依赖行动作资格与删除回执规则收进 lib/dep-actions.mjs，
//   状态行（/status）、操作时重判（/download、/delete）共用这一份；本文件只做 I/O 与锁。
import { downloadGate, deleteGate, credentialResidue, isCredentialConfirmed, normalizeDeleteTargets, summarizeDeleteResults, makeDeleteResult } from './lib/dep-actions.mjs'
// 2026-10-31：坏配置留档 + 回默认值的行为搬进 lib/config.mjs，返回结构化 problem，
//   文案由本文件组织（CLI 侧是英文，见 tools/look.mjs 的 readDepsCfg）。
import { readJsonOrBackup as readJsonOrBackupRaw, writeJsonAtomic } from './lib/config.mjs'
// 2026-10-31：缓存根的**状态与初始化时序**搬进 lib/cache-path.mjs。
//   前三次搬的是纯函数，compile 抽出来跑等于真跑；这一次搬的是可变模块状态 + 「谁先调」，
//   所以判据也换了（C64 真起两个进程比对实际路径 / C65 未初始化必抛，见 tools/verify.mjs）。
import { archiveStatusSummary, cacheDir, initDiagnostic, initFailureWhy, cacheInitOutcome, defaultLogsRoot, initCachePath, previewCacheDir, videoDir } from './lib/cache-path.mjs'
import { unitDirForTag } from './lib/work-unit.mjs'
import { isSpecialRootName } from './lib/special-root.mjs'
// 2026-12-03 C+D 合并步：旧缓存可见 + 可清理。与 cache-own 物理隔离，发现/规划/清理三件套同源。
import { legacyHome, discover, plan, clear, captureLegacyItem, legacyItemStillMatches, itemId } from './lib/legacy-cache.mjs'
import { randomUUID } from 'node:crypto'
import { getSystemErrorName } from 'node:util'
// 2026-10-31：凭证的位置 / 完整性判据 / 旧路径迁移搬进 lib/cred.mjs。
//   本文件与 tools/look.mjs 原来各有一份迁移逻辑，四字段清单更是散在三处；
//   现在只有一份，两个入口各自把结构化结果翻译成自己的文案（面板静默 → /status，CLI 打 stderr）。
import { adoptLegacyCred, credPaths, fillBuvids, missingCredFields, pickLoginCookies, readCred } from './lib/cred.mjs'
// 0.4.21：面板「检查登录状态」与 CLI login --check 共用同一份严格三态判断与请求头。
import { jget as biliJget, headersFor as biliHeadersFor } from './lib/bili-api.mjs'
import { classifyLoginError, classifyLoginResponse } from './lib/login-check.mjs'
// 2026-10-31：路由守卫搬进 lib/route-claim.mjs（原样不改，只是从私有变导出，
//   好让 C74 直接断言「同路径被拒 / 不同路径不冲突 / release 后可重登记」）。
import { claimRoute, releaseRoute } from './lib/route-claim.mjs'
import { extractWrittenPath } from './lib/written-path.mjs'
// @deepseek-ai/dsh-tools 是可选 peer：桌面版 autoInstallPeers:false，市场安装时不会自动装上。
// 缺了只少一个 bili_watch 工具，/bili 命令、插件面板与路由照常工作，不能因此整块加载失败。
// 工具输出上限：超了就把全文落文件、只回摘要。
// 现行机制（见 trimForModel）：宿主对长返回保留首段（toolHead，与尾行一起计入 cap），尾行给全文落盘路径；
//   JSON 类输出整体落盘、不回半截。缺省值不写在这里，见 lib/tuning.mjs 的 TUNING_DEFS。
// 历史：本组上限最初按「2026-10-26 一段 14 分钟视频字幕 4,449 字挤爆会话」设定，
//   该因果现已无法独立判定（同期记录指向每轮注入面，而非单次工具输出），保留为无法判断。
// 2026-10-28 高级设置放开：两个上限改从 readTuning() 每次取，缺省值随 TUNING_DEFS 走。
// 不能写成模块级 const——index.js 是常驻进程，那样面板改了要重启才生效，和 cacheCfg 踩过的坑一样。
const toolTextCap = () => readTuning().toolTextCap
const toolTextHead = () => readTuning().toolHead

// 进程级路由守卫已搬到 lib/route-claim.mjs（2026-10-31）——收进 lib 后可以直接
//   import 断言「不同路径不冲突 / release 后可重登记」，不必为了测试给生产代码开口子。

// cleanKey / bvOf 已搬到 lib/keys.mjs（2026-10-31）——两处逐字相同的实现只留一份。
// videoDir 已搬到 lib/cache-path.mjs（2026-10-31）——它读缓存根，而缓存根现在住在那个模块里。

// cutCp 已搬到 lib/keys.mjs（2026-10-31）。

let TOOL_FILE_SEQ = 0
// 1712 批次A：search 的工具层结果落 <root>/_search/ 平铺（关键词不参与拼路径，
//   搜索词留在 look.mjs 已输出的普通文本首行里）。其余命令仍走 videoDir(bv)。
//   抽成具名函数，扰动只改这一处即可让 C600 转红。
function searchResultDir() {
  const d = join(cacheDir(), '_search')
  mkdirSync(d, { recursive: true })
  return d
}
/** 长文本 → 落盘 + 摘要；短文本原样返回（不论长短都先落一份到缓存）。
 *  B11：jsonMode（或内容以 {/[ 起头）时，超长不再 slice 硬切——半截 JSON 既不能 JSON.parse，
 *  也会被模型误读成坏 JSON。直接告诉模型「全文已整体落盘，去 read 那个文件」。 */
function trimForModel(text, tag = 'out', bv = '', jsonMode = false, opts = {}) {
  const s = String(text ?? '')
  // A8（2026-10-27）：--full 时工具层不要再截回默认头长——
  //   full 走 20000 固定上限；用户给的 --head N 优先于默认头长；默认头长与默认总字数都从 readTuning() 取（缺省值见 lib/tuning.mjs 的 TUNING_DEFS，不在这里写死）。
  const full = !!opts.full
  const cap = full ? 20000 : toolTextCap()
  const head = (Number.isFinite(opts.head) && opts.head > 0)
    ? Math.floor(opts.head)
    : (full ? 20000 : toolTextHead())
  // noPersist：错误 / 用法输出不落缓存（0.4.15 修单件一 A）。主动不落盘时仍按 cap 截断，
  //   不许把超长错误文本原样塞回模型；与「真写盘失败」分开：失败是 best-effort 原样返回，
  //   noPersist 是明确选择，返回文案里不许再出现「全文已存：<路径>」，也不假装存过。
  const noPersist = opts.noPersist === true
  let f = ''
  let persistFailed = false
  if (!noPersist) {
    try {
      const base = String(tag || 'out').replace(/[^\w.-]/g, '') || 'out'
      // A-2（2026-10-28 阶段A）：同一 BV 下不同模式（--fast/--verify/--full/--head）或不同命令会写同一个
      //   `<tag>.tool.txt`，后写覆盖先写，工具层按旧路径 read 会读到别人的内容。落盘名加「时间戳36进制 + 进程内自增」
      //   绝不覆盖；返回文本里带着绝对路径，调用方照读即可。`${name}.tool.txt` 模板字面量必须保留（verify.mjs:69 断言依赖）。
      const name = `${base}.${Date.now().toString(36)}${(++TOOL_FILE_SEQ).toString(36)}`
      // search 结果进 _search 平铺，其余命令（含 hot 的 _hot）落点不变。
      let dir
      if (tag === 'search') dir = searchResultDir()
      else if (opts.unit?.startsWith('gen-') || opts.unit?.startsWith('local-')) {
        dir = unitDirForTag(cacheDir(), opts.unit)
        mkdirSync(dir, { recursive: true })
      } else dir = videoDir(tag === 'hot' ? '_hot' : opts.unit || bv)
      f = join(dir, `${name}.tool.txt`) // .tool 后缀：别覆盖 CLI 落的同名全文
      writeFileSync(f, s, 'utf8')
    } catch { f = ''; persistFailed = true }
  }
  if (persistFailed) return s // 落盘失败：原样返回，不截断（保护是 best-effort，正确性优先）
  if (s.length <= cap) return s
  // 先剥掉 look.mjs 加的 [source: …] 标签再判：它本身以 [ 开头，会被误判成 JSON 数组（2026-10-26 回归）
  const bare = s.replace(/^\[source:[^\]]*\]\s*/, '')
  const looksJson = jsonMode || /^\s*[{[]/.test(bare)
  if (looksJson) {
    if (noPersist) {
      // 不落盘的 JSON 类超长错误：不承诺存在可读文件，只给缩小输出的下一步。
      return `（全文 ${s.length} 字，超限，本次错误/用法输出未落盘；下面只是截断后的片段，不能按完整 JSON 解析。可换更细的分段命令缩小输出范围，或加 --head 限制行数。）`
    }
    // B11：JSON 类输出超长整体落盘、不回半截（半截 JSON 不能 JSON.parse）
    return `（全文 ${s.length} 字，超限，JSON 已整体落盘；不要按下面内容尝试 JSON.parse，用 read 打开文件看完整结果。已存：${f}）`
  }
  // S1（0.4.15 件2）：head 必须夹紧进 cap。按 0.4.14 件1「尾行必须进预算」口径——
  //   尾段算在 head 之外（是追加的尾行），但计入 cap 总预算：正文上限 = cap - 尾段实际码点长度。
  //   不写死模块级常量：尾段含动态的全文位数 / head 位数 / 落盘绝对路径，写死 155 会低估仍超 cap，
  //   也违背件1「不许在调用点手写 cap-N」；不改签名：尾段依赖本函数内生成的 f 与夹紧后的 head，
  //   调用方无从提供，改签名只会把内聚逻辑外泄。
  const tailOf = noPersist
    ? (n) => `\n\n…（全文 ${s.length} 字，只回了前 ${n} 字；本次错误/用法输出未落盘）\n可换更细的分段命令缩小输出范围，或加 --head 限制行数。`
    : (n) => `\n\n…（全文 ${s.length} 字，只回了前 ${n} 字${f ? '；全文已存：' + f : ''}）\n要看完整版：用 read 工具打开上面的文件（别再跑一遍命令）；或换更细的 command 分段取。`
  // 先用请求 head 量尾段（偏保守）得正文预算；因 digits(effHead) ≤ digits(head)，
  //   尾段只会更短，故一次夹紧后「正文 + 尾段」必 ≤ cap。
  const headBudget = cap - [...tailOf(head)].length
  // 做不到的边界：cap 连尾段都装不下时（如 C385 桩的 cap=100、尾段约 200 字），
  //   夹紧只会把正文砍成 0 且仍超 cap，无意义；此时退回原行为，不制造空正文。
  const effHead = headBudget > 0 ? Math.min(head, headBudget) : head
  return `${cutCp(s, effHead)}${tailOf(effHead)}`
}

let defineTool = null
try {
  ({ defineTool } = await import('@deepseek-ai/dsh-tools'))
} catch {
  defineTool = null
}
import QRCode from 'qrcode'
import { matchSingleVideoLink, textOfUserMessage } from './auto-trigger.js'
// dsh-llm 同样是可选依赖：拿不到 createUserMessage 就只保留「工具描述」这一层，
// 不能因为少一个提示能力让整个插件加载失败（同上方 defineTool 的处理方式）
let createUserMessage = null
let boundContextSummary = null
try {
  ({ createUserMessage, boundContextSummary } = await import('@deepseek-ai/dsh-llm'))
} catch {
  createUserMessage = null
  boundContextSummary = null
}

const HERE = dirname(fileURLToPath(import.meta.url))
const LOOK = join(HERE, 'tools', 'look.mjs')
// 斜杠允许的命令与工具 command.enum 同源于 lib/host-commands.mjs；CLI 18 项全集仍见 lib/params.mjs。
// 斜杠入口允许的参数：一份声明，解析与拼写提示都从它取（1544）。
//   形态（bool / 带值）取自 lib/params.mjs 的 FLAGS —— 与 CLI 同一张表，这里不再抄第二份；
//   布尔值的真假解释也共用 boolValueOf（与 tools/cli-io.mjs 的 flagFromArgv 同源）。
//   这里只决定「斜杠层收哪些」：CLI 专属能力（clean 的 --all/--recycle/…、local 的 --cues/--dur、
//   --quiet/--help/--frames 之类）不自动开放。
//   原来提示表（KNOWN_FLAGS）与真正收不收的 if-else 链两张表各自维护，--quiet/--help/--frames
//   在提示表里却被链拒收，于是 `--quiet` 会回一句「未知参数 --quiet，你是想用 --quiet 吗」。
const SLASH_FLAGS = Object.freeze([
  // 带值（num / enum / path，形态见 FLAGS）
  'step', 'p', 'cred', 'days', 'limit', 'order', 'grid', 'out', 'ffmpeg', 'head', 'format', 'at', 'asr-max', 'key',
  // 布尔
  'full', 'verify', 'fresh', 'ocr', 'poll', 'check', 'fast', 'scene', 'mark-seen', 'no-time',
])
const SLASH_KIND = new Map(SLASH_FLAGS.map((n) => [n, flagKindOf(n)]))
// 提示与实际支持同源：能进 KNOWN_FLAGS 的，parseCommandLine 一定收；反之一定不提示成「你是想用 X」。
const KNOWN_FLAGS = Object.freeze(SLASH_FLAGS.map((n) => `--${n}`))

// 设置页端点读的落点，与 tools/look.mjs 同源（DEPS / CACHE / pickCacheDir / depsCfg 等常量定义处）
// X-30（2026-10-29）：deps 默认放到包目录之外。npm uninstall / 重装包会把包目录整个删掉，
//   用户的参数、两个 venv、460 MB 模型跟着一起没（W-12 只是 README 提醒，没堵住升级路径）。
//   放到 $DSH_HOME\bili-watch\deps 就与包的生命周期解耦；BILI_WATCH_DEPS 可覆盖（测试 / 多实例 / 换盘）。
//   包内旧 deps\ 首次启动搬一次：先 cp 到 deps.migrating 再 rename（同盘原子，不留半截）；
//   任何一步失败都回退用包内那份——功能不能因为搬家失败而哑掉。
let depsWarning = null
// X-30：手写递归复制。Node 22 的 fs.cpSync 在 Windows 中文路径下会进程级崩溃
//   （exit 127、无异常栈，带空格的中文路径必崩），不能用来搬 460 MB 的 deps。
function copyTreeSync(src, dst) {
  const st = statSync(src)
  if (st.isDirectory()) {
    mkdirSync(dst, { recursive: true })
    for (const e of readdirSync(src, { withFileTypes: true })) copyTreeSync(join(src, e.name), join(dst, e.name))
  } else if (st.isFile()) {
    copyFileSync(src, dst)
  }
}
// ── 拷完校验（源树与目标树逐项比对，不通过就不删 bak）──────
// 原来 `if (existsSync(dst)) { try { copyTreeSync(dst, tmp) } catch {} }` 是**局部**吞异常：
//   copyTreeSync 整体递归，一处抛错后面条目全不写进 tmp；异常被吞后照常 rename 上位、删 bak、
//   warning 报「已生效、包内旧 deps 可手动删除」——用户刚下好的文件永久没了，还被劝去删唯一副本。
// 两道一起做，缺一不可：① 局部 catch{} 去掉，异常冒泡；② 拷完校验，兜住「不抛错但少拷」那条路
//   （copyTreeSync 的 else 分支对既非 file 也非 dir 的条目是**静默跳过**）。
/**
 * 不跟随地收集一棵树：相对路径 → {type, size, path}。
 * 用 lstatSync 而不是 copyTreeSync 里的 statSync：后者跟随时断链会抛、特殊条目会静默漏，
 * 校验器若也跟着抛/漏就等于自证。readdirSync 抛错一律冒泡——读不出来不许当空目录。
 * key 手工用 `/` 拼，Windows 的 `sep` 不会让两侧 Map 对不上。symlink 不递归：
 * copyTreeSync 跟随它拷内容，校验只看「目标可达 + tmp 里有对应条目」。
 */
function collectEntries(root) {
  const out = new Map()
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      const r = rel ? `${rel}/${e.name}` : e.name
      const st = lstatSync(p)
      const type = st.isDirectory() ? 'dir' : st.isFile() ? 'file'
        : st.isSymbolicLink() ? 'symlink' : 'other'
      out.set(r, { type, size: st.size, path: p })
      if (type === 'dir') walk(p, r)
    }
  }
  walk(root, '')
  return out
}

/** 校验专用异常：带上「哪几个条目、为什么」，warning 才能点名，用户才有处置线索。 */
class DepsCopyIncompleteError extends Error {
  constructor(issues, extra = []) {
    super(`包外 deps 有 ${issues.length} 个条目无法完整复制`)
    this.name = 'DepsCopyIncompleteError'
    this.issues = issues
    this.extra = extra
  }
  /** warning 里最多列 10 条 + 总数。 */
  describe() {
    const names = this.issues.slice(0, 10).map((i) => `${i.rel}（${i.why}）`)
    const more = this.issues.length > 10 ? `…等共 ${this.issues.length} 个` : ''
    const extra = this.extra.length
      ? `；副本里另有 ${this.extra.length} 个计划外条目（前 3 个：${this.extra.slice(0, 3).join('、')}）`
      : ''
    return `${names.join('、')}${more}${extra}`
  }
}

/**
 * 按类型的差异化判据，缺一不可：
 *   other   → 直接判失败并点名（copyTreeSync 的 else 会静默跳过它，tmp 里根本没有）
 *   symlink → statSync 不抛（目标可达）+ tmp 里对应 rel 存在（不限类型）——断链必红，
 *             有效 blob 链接 / junction 通过。不比类型、不递归比 target 内容，
 *             不给 symlink 定义「齐全」（那是无底洞）。
 *   dir     → tmp 里 rel 存在且 lstat 是 dir
 *   file    → tmp 里 rel 存在、是 file、且 size 相等
 * tmp 里不许出现 dst 没有的条目（:312 阶段严格来说不该有）。
 * 不比字节、不比 mtime（460 MB 比字节太慢）。
 */
function compareDepsEntries(dstEntries, tmp) {
  const tmpEntries = collectEntries(tmp)
  const issues = []
  for (const [rel, d] of dstEntries) {
    const t = tmpEntries.get(rel)
    if (d.type === 'other') { issues.push({ rel, why: '特殊类型，复制会静默跳过' }); continue }
    if (!t) { issues.push({ rel, why: '副本里没有这个条目' }); continue }
    if (d.type === 'symlink') {
      try { statSync(d.path) } catch { issues.push({ rel, why: '链接目标不可达（断链）' }) }
      continue
    }
    if (d.type === 'dir' && t.type !== 'dir') { issues.push({ rel, why: '副本里不是目录' }); continue }
    if (d.type === 'file' && (t.type !== 'file' || t.size !== d.size)) {
      issues.push({ rel, why: '副本不是同名文件或大小不一致' })
    }
  }
  // symlink 被 copyTreeSync 解引用成实体目录时，tmp 里会多出 `<rel>/...` 这些
  //   dst 侧 lstat 看不到的后代——那是「跟随拷贝」的正常结果，不是写到了计划外的地方
  //   （有效链接必须迁移成功，不能因为这条判据把它们一律拒绝）。
  //   其余任何 tmp 独有的条目仍记红并点名。
  const symlinkRels = [...dstEntries].filter(([, d]) => d.type === 'symlink').map(([rel]) => rel)
  const extra = [...tmpEntries.keys()].filter((rel) =>
    !dstEntries.has(rel) && !symlinkRels.some((s) => rel.startsWith(`${s}/`)))
  return { ok: issues.length === 0 && extra.length === 0, issues, extra }
}

/**
 * 把 dst 完整复制进 tmp 并校验。时机必须在「dst 拷完、src 拷之前」：
 *   放到 copyTreeSync(src,tmp) 之后，tmp 会多出包内独有文件，「条目数全等」立刻失效、
 *   只能退化成子集检查（1703 问 1 纠正 1702 的口径）。
 * 链接可达性在 copyTreeSync **之前**先预检：断链 junction 会在 copyTreeSync 里抛 ENOENT，
 *   先判掉才能给用户「哪几个条目、为什么」而不是一句系统错误。
 */
function copyAndVerifyDstToTmp(dst, tmp) {
  const dstEntries = collectEntries(dst)
  const preflight = []
  for (const [rel, d] of dstEntries) {
    if (d.type === 'other') { preflight.push({ rel, why: '特殊类型，复制会静默跳过' }); continue }
    if (d.type === 'symlink') {
      try { statSync(d.path) } catch { preflight.push({ rel, why: '链接目标不可达（断链）' }) }
    }
  }
  if (preflight.length) throw new DepsCopyIncompleteError(preflight)
  copyTreeSync(dst, tmp) // 异常不吞，冒泡到外层整体回滚
  const verdict = compareDepsEntries(dstEntries, tmp)
  if (!verdict.ok) throw new DepsCopyIncompleteError(verdict.issues, verdict.extra)
}
// deps 的三个候选路径与「用哪份」的判据搬进 lib/plugin-paths.mjs。
//   tools/look.mjs 原来有一份「长得像但差一截」的：它只判包内目录**存在**，不判有内容，
//   于是干净安装（包内 deps 是空目录）时面板用包外、CLI 用包内。判据现在只有一份，以本文件为准。
const { pref: DEPS_PREF, local: DEPS_LOCAL, movedMark: DEPS_MOVED_MARK } = depsPaths({ pluginRoot: HERE })
// 当前用哪份——**同步决定、不搬东西**。搬家见下面的 scheduleDepsMigration。
//   mkdirPref：包内外都没内容时顺手建出包外目录（面板要往里写）；CLI 侧不建。
let DEPS = resolveDepsDir({ pluginRoot: HERE, mkdirPref: true })
/**
 * 0.4.7：迁移完成后**当场**把路径绑到新目录，不再等下次启动。
 *
 * 为什么必须收在一个函数里：下面四个派生（`LAST_RUN` / `CACHE_CFG` / `UI_CFG` / `DOWNLOAD_LOG`）
 * 和 `credPaths(DEPS)` 解构出的两个凭据路径，都是**模块级求值**的 —— 原来全是 const，
 * `DEPS` 变了它们不动。于是迁移完那一刻：fetch-deps 子进程往新目录装、宿主仍按旧目录查，
 * 「装新查旧」，退出码 0 也被判失败，用户必须重启宿主才恢复。
 *
 * 纪律：**新增派生路径一律写进这里，不许再在模块顶层写 `const X = join(DEPS, ...)`**。
 *   顶层那一行在加载时就定死了，重绑再也不会碰它 —— 判据
 *   （tools/fixtures/deps-rebind-probe.mjs）逐字段断言的就是这件事。
 */
function rebindDeps(dir) {
  DEPS = dir
  LAST_RUN = join(dir, 'last-run.json')
  CACHE_CFG = join(dir, 'cache-config.json')
  UI_CFG = join(dir, 'ui-config.json')
  DOWNLOAD_LOG = join(dir, 'download.log')
  const c = credPaths(dir)
  SHARED_CRED = c.shared
  LEGACY_CRED = c.legacy
  // 第二阶段：依赖目录换了，所有依赖探测缓存（FFmpeg 选择、GPU、yt-dlp 版本、Python import）
  //   一起作废，包括在飞旧探测；只清 FFmpeg 会让新根下仍沿用旧根的 GPU/import 结论。
  invalidateDepsProbeCaches()
  _depsCfgSig = null
}
/** 只读快照：判据从这里看「这一刻路径到底绑在哪」。生产不读它。 */
function depsPathSnapshot() {
  return {
    dir: DEPS,
    lastRun: LAST_RUN,
    cacheCfg: CACHE_CFG,
    uiCfg: UI_CFG,
    downloadLog: DOWNLOAD_LOG,
    sharedCred: SHARED_CRED,
    legacyCred: LEGACY_CRED,
  }
}
/**
 * 后台把包内 deps 搬到包外，搬完写 .deps-moved。
 * 由 apply() 在插件注册完之后调，3 秒延迟——那时插件已经装好，堵一会儿不影响 cordis 判活。
 * 迁到一半进程被杀：留下 deps.migrating，下次这里开头的 rmSync 会清掉重搬。
 *
 * 0.4.7：搬完立刻 `rebindDeps(DEPS_PREF)` —— 原来写的是「下次启动生效」，
 *   那正是「装新查旧」的来源。三个参数只服务判据，生产调用不传任何参数。
 */
// ── 0.4.7 / issue #11：迁移与下载的互斥（2026-11-05）──────────────────────
// 原来迁移由 setTimeout(3000) 触发、下载是独立 spawn 的进程，两者能同时动同一个 deps：
// 用户刚下好的 yt-dlp.exe / last-bin.json 被 `rmSync` 整棵删掉（CBlazed 的现场日志）。
// 两道一起做，缺一不可：① 迁移前**真抢**这把锁（只检查不占有，挡不住「检查完才开始写」）；
//                      ② 不再删 dst，先合并再换位（合并解决「已经在那里的」）。
let depsMigrationInFlight = false  // 幂等：重试期间不许第二条链并跑同一个 tmp
let depsMigrationRuns = 0          // 判据可观测：真正进入迁移链的次数
let depsMigrationRetries = 0
// C48-P2-1：6 小时过期窗口只留 lib/plugin-paths.mjs 一个定义点，宿主与 CLI 共用。

// 锁的绝对路径只在这里算一次，且**不来自 resolveDepsDir()**。
//   宿主侧后台迁移与 scripts/fetch-deps.mjs 共用 lib 的 depsLockFile()，
//   两边算出同一串；迁移前 / 中 / 后都不变（DEPS 会 rebind，这个不会）。
const DEPS_LOCK_FILE = depsLockFile()
function readDepsLock() {
  try { return JSON.parse(readFileSync(DEPS_LOCK_FILE, 'utf8')) } catch { return null }
}
// 锁的文件级判据统一在 lib/deps-lock.mjs（inspectDepsLockFile：absent/live/stale/pending/corrupt/unreadable），
//   这里与 scripts/fetch-deps.mjs 只保留读写调用点 acquireDepsLock / downloadLockBusy。
// 0.4.14 件2-C（不修，理由留痕）：issue #18 说「锁要 6 小时才判过期」是错的——
//   classifyLock() 第一句就是 pidAlive(owner.pid) && !lockExpired(...)，
//   pidAlive 用 process.kill(pid,0) 探活，6h 只是 TTL 上限（pid 活着却干不完时的兜底）。
//   另担心过 detached 子进程收不到 exit 让 DOWNLOADING 滞留——该前提也不成立：
//   本文件 runDownload 的 detached = !isWin() 在 Windows 恒 false；实测 detached:true
//   父进程照样收 exit/close，清理走 closeOut() 被 error/exit 全覆盖。所以不修的理由是
//   「路径不存在」，不是「场景太窄」。窄洞只剩 pid 无身份校验（PID 复用），留后续版本单独评估。
/**
 * 真抢锁：wx 独占写，拿不到返回 null（由调用方延后重试）。锁体与 scripts/fetch-deps.mjs
 * 的 acquireLock 同形（pid / startedAt / target），所以它那侧读到的就是「有人正在跑」。
 * stale 锁只删「自己刚判定为 stale 的那一份」——删前重读比对，否则两个进程交错时
 * 会把对方刚写的新锁删掉（lib/locks.mjs 记的 A-1 双持事故）。
 * 2026-12-23：target 可传（默认 'deps-migration'）。/delete 在变更窗口里持同一把锁，
 *   写 target='deps-delete'，让 /status、/download 与 fetch-deps 都能看出占用方；
 *   scripts/fetch-deps.mjs 的 TARGET 里没有这个值，但它只看「锁在且 pid 活着」。
 */
function acquireDepsLock(dir, target = 'deps-migration') {
  // 保留：dst 仍需在换位前被建出来（P1-1 的 dstPreexisted 语义、K3 夹具都靠它）。
  try { mkdirSync(dir, { recursive: true }) } catch {}
  // 锁目录与 dst 不一定相同（depsLockFile 落在 deps 的父级），得单独建出来，
  // 否则 writeFileSync(..., 'wx') 会报 ENOENT 而不是「锁被占用」。
  try { mkdirSync(dirname(DEPS_LOCK_FILE), { recursive: true }) } catch {}
  const mine = { pid: process.pid, startedAt: Date.now(), target }
  for (let i = 0; i < 3; i++) {
    try {
      writeFileSync(DEPS_LOCK_FILE, JSON.stringify(mine), { flag: 'wx' })
      return mine
    } catch {}
    // wx 失败不一定是「被占用」：先读文件级状态。pending（正在写）/ unreadable（读不了）
    // 都和 live 一样保守拒绝；只有确定 stale 或 corrupt 才清理后重试。
    const info = inspectDepsLockFile(DEPS_LOCK_FILE)
    if (info.state === 'live' || info.state === 'pending' || info.state === 'unreadable') return null
    if (info.state === 'absent') continue
    try {
      const again = inspectDepsLockFile(DEPS_LOCK_FILE)
      if (again.state === info.state && (again.state === 'stale' || again.state === 'corrupt')) {
        rmSync(DEPS_LOCK_FILE, { force: true })
      }
    } catch {}
  }
  return null
}
/** 只释放自己写的那把：比对 pid + startedAt + target，不动别人的锁。 */
function releaseDepsLock(mine) {
  if (!mine) return
  try {
    const cur = readDepsLock()
    if (cur && cur.pid === mine.pid && cur.startedAt === mine.startedAt && cur.target === mine.target) {
      rmSync(DEPS_LOCK_FILE, { force: true })
    }
  } catch {}
}
/** 只读快照：判据从这里看迁移链状态与 warning。生产不读它。
 *  lockFile 是 1810 判据 L 的宿主侧取值——直接给抢锁真用的那个常量，不是另算一遍。 */
function depsMigrationSnapshot() {
  return {
    warning: depsWarning, inFlight: depsMigrationInFlight,
    runs: depsMigrationRuns, retries: depsMigrationRetries, lockFile: DEPS_LOCK_FILE,
  }
}

function scheduleDepsMigration(opts = {}) {
  const delayMs = Number.isFinite(opts.delayMs) ? opts.delayMs : 3000
  const src = opts.src || DEPS_LOCAL
  const dst = opts.dst || DEPS_PREF
  if (!opts.force && resolve(DEPS) !== resolve(src)) return // 已经在用包外，不用搬
  // 1532：同一时间只跑一条迁移链（含 8 次重试）。apply() 被重复调用，或重试期间又来
  // 一次触发，两条链会同时 copy / rename 同一个 tmp —— 那是新的丢文件路径。
  if (depsMigrationInFlight) return
  depsMigrationInFlight = true
  const tmp = dst + '.migrating'
  const bak = dst + '.migrating.bak'
  const tmp2 = dst + '.migrating.rollback' // P2-1 分阶段复位的中转名
  const retryMs = Number.isFinite(opts.retryMs) ? opts.retryMs : 15000 // 生产 15s × 8 = 2 分钟上界
  const maxAttempts = Number.isFinite(opts.maxAttempts) ? opts.maxAttempts : 8
  let attempt = 0

  /**
   * acquireDepsLock 第一行会 mkdirSync(dst)，失败/放弃后留下一个**空** dst，
   *   resolveDepsDir 判据③ 只看 existsSync(pref) → 下次启动迁移永不触发（第 3 轮 P1）。
   *   只在「自己建的」且「现在仍为空」时撤掉：非空一律不动（可能是 3 秒窗口里别人建的）。
   *   锁文件已不在 dst 里（落在 deps 的父级），但仍在 releaseDepsLock
   *   之后调：失败/放弃出口统一在 finally 收尾，不与抢锁重试交错。
   */
  const cleanupSelfCreatedEmptyDst = (preexisted) => {
    if (preexisted) return
    try {
      if (existsSync(dst) && readdirSync(dst).length === 0) rmdirSync(dst)
    } catch {}
  }

  const run = () => {
    attempt += 1
    // 进 acquireDepsLock **之前**记，不许「建完再看」（那会把恒真写两遍）
    const dstPreexisted = existsSync(dst)
    const lock = acquireDepsLock(dst)
    if (!lock) {
      if (attempt >= maxAttempts) {
        // 不再承诺「下次启动会再试」——判据③ 命中非空 dst 时根本不会触发
        depsWarning = `有下载在跑，本次不迁移（${DEPS_LOCK_NAME} 等 ${attempt} 次 × ${retryMs / 1000}s 仍被占用）；本次继续用包内 deps\\，迁移已停止；下次启动不会再尝试，若要迁移请先关掉正在跑的下载再重启。依赖目前仍放在插件包内，卸载插件会一并删除；包内 deps 正在正常使用`
        depsMigrationInFlight = false // 不许无限重试，插件不能在后台永远转
        cleanupSelfCreatedEmptyDst(dstPreexisted)
        return
      }
      depsWarning = `有下载在跑，本次迁移延后 ${retryMs / 1000}s 重试（第 ${attempt}/${maxAttempts} 次）`
      depsMigrationRetries += 1
      const rt = setTimeout(run, retryMs)
      try { rt.unref?.() } catch {}
      return
    }
    depsMigrationRuns += 1
    let movedOld = false
    let promoted = false      // renameSync(tmp,dst) 是否已成功（P2-1 分界）
    let copyVerified = false  // 拷完校验是否通过（删 bak 的第二条件）
    let succeeded = false     // 成功路径不碰 dst
    try {
      mkdirSync(dirname(dst), { recursive: true })
      try { rmSync(tmp, { recursive: true, force: true }) } catch {} // 上次迁到一半的残留
      try { rmSync(bak, { recursive: true, force: true }) } catch {}
      try { rmSync(tmp2, { recursive: true, force: true }) } catch {}
      // ① 先把包外已有的搬进 tmp —— 3 秒窗口里刚下好的、上一版留在包外的，一个都不能少。
      // ② 再拷包内覆盖同名（包内是权威基线）。顺序不能反：反了是旧副本盖掉刚下好的新文件。
      //    copyTreeSync 用 copyFileSync(src, dst) 且**无 mode 参数** → 同名是覆盖不是跳过
      //    （实现 index.js:161；真跑与端到端证据见《删除面P0补丁与迁移面交付.md》）。
      if (existsSync(dst)) copyAndVerifyDstToTmp(dst, tmp) // P0-1：去吞异常 + 拷完校验
      copyVerified = true
      copyTreeSync(src, tmp)
      // ③ 原目录一个字节都不删：先原子挪到 bak，新目录再上位；中途失败立刻回滚。
      if (existsSync(dst)) { renameSync(dst, bak); movedOld = true }
      renameSync(tmp, dst)
      promoted = true
      writeFileSync(DEPS_MOVED_MARK, JSON.stringify({ at: new Date().toISOString(), from: src }), 'utf8')
      rebindDeps(dst)
      depsWarning = `依赖目录已迁到 ${dst}，本次已生效；包内旧 deps\\ 可手动删除`
      succeeded = true
      // movedOld **与** 校验通过才删 bak。校验失败走 throw，到这里 copyVerified
      //   必然为真；显式写成「与」是为了挡住后来把校验改成「只告警不中断」的人。
      if (movedOld && copyVerified) { try { rmSync(bak, { recursive: true, force: true }) } catch {} }
    } catch (e) {
      if (promoted) {
        // P2-1：renameSync(tmp,dst) 之后失败——物理上新目录已上位、逻辑上
        //   mark 未写 / DEPS 未重绑、bak 还在，而旧 warning 说「继续用包内 deps」。
        //   acquireDepsLock 已建出 dst，所以 promoted 蕴含 movedOld、必有 bak 可还；
        //   万一前提不成立也如实报「无备份可还」，不假装复位成功。
        if (!movedOld || !existsSync(bak)) {
          depsWarning = `依赖目录后台迁移失败：新目录已上位但没有可还原的备份（${String(e?.message || e)}）；包内 deps 正在正常使用，请以本次实际目录状态为准，勿手动删除任何 deps 目录`
        } else {
          let rolledBack = false
          try {
            renameSync(dst, tmp2)
            renameSync(bak, dst)
            rmSync(tmp2, { recursive: true, force: true })
            rolledBack = true
          } catch {}
          if (rolledBack) {
            depsWarning = `依赖目录后台迁移失败，已完整复位到迁移前状态（${String(e?.message || e)}）；本次继续用包内 deps\\，包内 deps 正在正常使用；失败原因已记录。若你已手动处理过，重启即可`
          } else {
            depsWarning = `依赖目录后台迁移失败且自动复位未完成（${String(e?.message || e)}）；原目录备份仍在 ${bak}，新目录暂存于 ${tmp2}，请勿手动删除这两个目录。本次继续用包内 deps\\，包内 deps 正在正常使用`
          }
        }
      } else if (e instanceof DepsCopyIncompleteError) {
        // P0-1 校验不过：不上位、不删 bak（此时 bak 还没生成）、只清 tmp。
        //   三条出路（几个 / 是什么 / 要做什么）+ 掐掉「迁移失败＝功能坏了」。
        //   **不承诺自动重试**：3 秒窗口里 dst 可能被建成非空目录，finally 不会撤，
        //   重启后判据③ 命中它，迁移根本不触发。
        try { rmSync(tmp, { recursive: true, force: true }) } catch {}
        const n = e.issues.length + e.extra.length
        depsWarning = `依赖目录后台迁移已停止：包外 deps 里有 ${n} 个条目无法完整复制（前 10 个：${e.describe()}）；为避免删掉你的文件，本次没有改动任何目录，继续用当前 deps，包内 deps 正在正常使用。请把这些条目移走或修好（断链、被占用、特殊类型）后重启；若包外目录为空，本次已自动移除`
      } else {
        // rename 之前失败（含 copyTreeSync 抛错）：bak 已建则还回去，tmp 清掉，dst 原封不动。
        try { rmSync(tmp, { recursive: true, force: true }) } catch {}
        if (movedOld && !existsSync(dst)) { try { renameSync(bak, dst) } catch {} }
        // 不再指示具体动作，也不承诺下次启动会自动再试。
        depsWarning = `依赖目录后台迁移失败，本次继续用包内 deps\\，包内 deps 正在正常使用；失败原因已记录（${String(e?.message || e)}）。若你已手动处理过，重启即可`
      }
    } finally {
      releaseDepsLock(lock)
      // 只在失败/放弃出口清，成功路径一个字都不碰。
      if (!succeeded) cleanupSelfCreatedEmptyDst(dstPreexisted)
      depsMigrationInFlight = false
    }
  }
  const t = setTimeout(run, delayMs)
  // 别让这个定时器拖住宿主退出；宿主活着它照样会到点
  try { t.unref?.() } catch {}
}
// 本机路径来源：env 优先，其次 deps\deps-config.json（写文件即生效，不必重启），最后 deps 自身。
// 配置文件不进包（deps 只留空目录），发布时无需脱敏。
// 解析失败不写 stdout/stderr（会污染 --format json 与 PowerShell 管道），
// 而是攒进 cfgWarnings，由 /status 的 warnings 带给面板；ENOENT（没配过）不算异常。
// 2026-10-31：原来是 `let cfgWarning = null`，谁后读谁覆盖——两个配置文件同时坏，
//   面板只看得到最后一条。现在攒成数组（去重，同一条不重复堆），读盘行为本身搬进 lib/config.mjs。
const cfgWarnings = []
const pushWarn = (msg) => { if (msg && !cfgWarnings.includes(msg)) cfgWarnings.push(msg) }
// issue #2 P3-3（2026-10-28）：bili_watch 工具没注册成功时原来只 console.warn，桌面端看不到控制台，
// 用户会以为「工具坏了」。改成同时记一条，由 /status 的 warnings 带到面板。
let toolsWarning = null
// #17（2026-10-30，P1）：原来这里是裸 JSON.parse——坏文件只记一条 warning 就返回 {}，
//   下一次任何写入口整份写回，就把用户手改坏的配置永久覆盖掉（正是 X-16a 修过的那个坑，
//   当时只修了 readDepsCfgFile / uiCfg，漏了读得最多的这一处）。
//   现在统一走 readDepsCfgFile：坏文件先改名留档，三个读入口只剩一种行为。
function depsCfg() {
  return readDepsCfgFile(join(DEPS, 'deps-config.json'))
}
/** 第二阶段：外改配置检测。指纹取当前 DEPS、PROJ、三个环境变量与 deps-config.json 原文；
 *  /status 每次先比一次（读一个小文件，代价可忽略），变了就把依赖探测缓存整体失效。 */
let _depsCfgSig = null
function depsCfgSignature() {
  let raw = ''
  try { raw = readFileSync(join(DEPS, 'deps-config.json'), 'utf8') } catch {}
  return `${DEPS}|${process.env.BILI_WATCH_PROJ || ''}|${process.env.BILI_WATCH_FFMPEG || ''}|${process.env.BILI_WATCH_FFPROBE || ''}|${raw}`
}
function syncDepsCfgChange() {
  const sig = depsCfgSignature()
  if (_depsCfgSig !== null && sig !== _depsCfgSig) invalidateDepsProbeCaches()
  _depsCfgSig = sig
  return sig
}
// 参数分层（2026-10-28 阶段B）：面板可调的数值全部并进 deps\deps-config.json，不新开第四份配置文件。
// 表与钳制已搬到 lib/tuning.mjs（2026-10-31）——原来这里与 tools/look.mjs 各写一份，
//   靠 C17 逐键比对绑在一起；现在物理上只剩一份，面板与 CLI 不可能再各读各的默认值。
/** 每次调用都读盘（照 cacheCfg 的写法）：index.js 是常驻进程，存闭包就是「面板改了插件还是老的」。 */
function readTuning() {
  return normalizeTuning(depsCfg())
}
/**
 * 读 deps-config.json，坏文件先备份再退回默认值（X-16a，2026-10-28 N12 §2 头号）。
 *
 * 原来两处写入口都是 `try { cur = JSON.parse(readFileSync(p)) } catch {}`：
 * 解析失败 cur 变 `{}`，下次改**任意一个**参数就整份写回——ffmpeg 路径、cache 目录、
 * proj、17 项调优参数全被擦掉。单写者就能触发，不需要并发，用户只会看到「配置莫名其妙没了」。
 *
 * 现在：文件不存在 → 默认值（正常）；存在但坏了 → 改名成 `.broken-<ts>` 留档 + 默认值 + 一次告警。
 * 留档而不是直接拒绝写，是因为拒绝写会让面板「保存」一直失败、用户也不知道该改哪个文件。
 */
/**
 * B2：坏 JSON 三入口统一。三处原来各写一遍「读不到 → 返回默认值；解析失败 → 改名留档 + 返回默认值」，
 *   现在抽成一个函数。行为以已经改对的那两处为准（uiCfg / cacheCfg）。
 * 留档而不是直接拒绝写，是因为拒绝写会让面板「保存」一直失败、用户也不知道该改哪个文件。
 */
/**
 * 读配置的统一薄壳：行为在 lib/config.mjs（留档 + 回默认值 + 结构化 problem），
 * 这里只负责把 problem 翻成中文文案并攒进 cfgWarnings。
 * 保留原签名（读不到就返回 fallback 本身），三处调用点（deps-config / ui / 缓存策略）不用改。
 */
function readJsonOrBackup(p, fallback) {
  const { value, problem } = readJsonOrBackupRaw(p, fallback)
  if (problem) pushWarn(cfgProblemText(p, problem))
  return value
}
/** problem → 面板上那句中文。文案留在 index.js：CLI 侧要的是 ASCII 前缀的英文（见 tools/look.mjs）。 */
function cfgProblemText(p, problem) {
  const name = basename(p)
  const err = problem.error
  if (problem.kind === 'read') return `${name} 读取失败：${err}，本次按默认值继续，不会删除任何文件`
  // 方案 a（N-F1）：解析失败不再把坏文件改名移走，原文件留在原地、每次读都报 problem。
  //   文案给可操作提示（改 deleteMode），且不再说「已备份」——因为压根没备份。
  if (problem.kind === 'parse') return `${name} 解析失败（${err}），原文件保留未动，本次按默认值继续、不会删除任何文件；请修改其中的 deleteMode`
  return `${name} 读取失败（${String(err || '')}），本次按默认值继续，不会删除任何文件`
}

function readDepsCfgFile(p) {
  const j = readJsonOrBackup(p, {})
  return (j && typeof j === 'object' && !Array.isArray(j)) ? j : {}
}
/**
 * 参数分层专用写入口：一次读盘 → 按白名单改/删 → 整份写回。
 * 不能复用 writeDepsCfg：它是合并写，删键（面板「恢复默认」）在合并写里删不掉。
 * 表外的键不报错（由调用方先按白名单筛）；表内键值非法则整份拒绝（返回 code 400，一个键都不写）。
 */
function writeTuning(body) {
  const p = join(DEPS, 'deps-config.json')
  let cur = readDepsCfgFile(p)
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) cur = {}
  if (!body || typeof body !== 'object') return { ok: true, data: cur }
  // D-01/D-02（2026-10-29）：值非法以前静默忽略还回 ok:true；现在判据与读侧回退提示共用 lib/tuning.mjs 的 evalTuning。
  // 注意 null 仍是合法的「恢复默认」（从文件里删掉该键）。先全量纯校验，有任一非法就一个键都不写。
  const v = validateTuningPatch(body)
  const bad = v.bad
  if (bad.length) return { ok: false, code: 400, why: bad.join('；') }
  let touched = false
  for (const [k, val] of Object.entries(v.patch)) {
    if (val === null) { if (Object.prototype.hasOwnProperty.call(cur, k)) { delete cur[k]; touched = true } }
    else { cur[k] = val; touched = true }
  }
  if (!touched) return { ok: true, data: cur }
  try {
    // 原子写（tmp + rename）。写不出半截文件，失败仍是抛给下面这个 catch。
    writeJsonAtomic(p, cur)
    return { ok: true, data: cur }
  } catch (e) {
    return { ok: false, code: 500, why: String(e?.message || e) }
  }
}
/** C07-F04：把 deps-config.json 中「存在但非法、已回退默认」的调参项翻成面板 warnings；每次现算、不进 cfgWarnings，修好后自动消退。 */
function tuningFallbackWarnings() {
  try { return tuningFallbackProblems(depsCfg()).map((p) => p.message) } catch { return [] }
}
function projDir() { return resolveProjRoot({ deps: DEPS, env: process.env, cfg: depsCfg() }) }
// 凭证路径（2026-10-30 B 方案）：watch 只认自己这一份。
//   以前这里是「两处写入口谁新用谁」的 mtime 仲裁——跟随同机另一个 B 站工具写下的凭证。
//   这套功能整套拿掉，两个理由：
//     ① 它把一个不属于本插件的本机目录概念写进了公开源码（那个目录只在特定机器上存在，
//        于是相关分支在用户侧是死代码，却把本机信息泄露给了所有读源码的人）；
//     ② 「跟随别人写的凭证」本身就不该是 watch 的职责——读谁的号应该由用户在本插件里扫。
//   现在规则只有一条：$DSH_HOME/bili-watch/credential.json；没有就从 deps/credential.json
//   （更旧的 legacy）迁移一次；都没有就是未登录（匿名请求）。
// 0.4.7：解构目标改成 let —— 迁移后由 rebindDeps 重算，const 绑不住新目录。
let { shared: SHARED_CRED, legacy: LEGACY_CRED } = credPaths(DEPS)
// 迁移与校验搬进 lib/cred.mjs（2026-10-31）：这里只要「这次该读哪个路径」。
//   面板侧原本就静默（不打印），所以这里对 problem 一律不翻译——凭证状态由 /status 的 credState 解释。
function resolveCredPath() {
  return adoptLegacyCred({ shared: SHARED_CRED, legacy: LEGACY_CRED }).path
}
// 0.4.7：四个派生路径全部 let —— 它们是模块级求值的，只改 DEPS 改不动，
//   迁移后必须由 rebindDeps 逐个重算（判据逐字段断言，漏一个就红）。
let LAST_RUN = join(DEPS, 'last-run.json')
// 缓存位置：env BILI_WATCH_CACHE > deps\deps-config.json 的 cache > $DSH_HOME/bili-watch/cache。发布版不含本机路径。
// 自定义目录不可写时不让功能哑掉：回退到默认路径（$DSH_HOME/bili-watch/cache），并把原因挂进 /status.warnings。
// 缓存根标记：CACHE_MARK 已搬到 lib/consts.mjs（2026-10-31）——两处同名同值的「身份凭证」只留一份。
// OWN_CACHE_DIRS 已搬到 lib/consts.mjs（2026-10-31）——两处同名同值的常量只留一份。
// isOwnedEntry 已搬到 lib/cache-own.mjs（2026-10-31），签名变成 isOwnedEntry(root, p)——
//   缓存根由调用方传入（CACHE 搬进状态模块时，这里只换实参）。
//   #1（2026-10-30 E8）：BV 目录不能只认名字，否则自动清理会把用户的 BV1234567890/ 连文件一起删；
//   现在的判据与 removeOwned 完全同一套（isOwnBvDir），同族说明见 lib/cache-own.mjs 文件头。
// A-3（2026-10-28 阶段A）：清理前确认「没有任何会写盘的子目录在被占用」。
//   实现已搬到 lib/locks.mjs（2026-10-31）——面板与 CLI 的判据物理上只留一份。
//   判活 + 判过期两条判据的由来见那边的文件头与 hasAnyLock 注释。
// 2026-10-28 高级设置放开：与 tools/look.mjs 同源，从 readTuning().lockTtlMin 取（默认 30 分钟）
// X-14（2026-10-29）：TTL 还必须覆盖一次最长转写——asrTimeoutSec 上限 60 分钟 > 默认 TTL 30 分钟，
//   转写跑满时锁先被判过期、别的进程抢进来 → 双持。所以取两者的较大值（与 CLI 同一判据）。
//   锁判据搬走时它没跟着走（它读盘，而 CLI 侧的对应物叫 tuning()，两个名字），于是
//   lib/locks.mjs 只能收一个 ttlMs 参数。算式后来收到 lib/tuning.mjs 的 lockTtlMsOf：
//   这里只剩「读配置」，两个入口喂给 lockTtlMsOf 的都是 normalizeTuning 的结果，算式不再有第二份。
const lockTtlMs = () => lockTtlMsOf(readTuning())
// 通用 URL 单元的活锁检查按点选范围算（CLI 与面板共用 lib/clean-scopes.mjs::genScopeLockState，
// 不再各自算一次）。TTL 由这里读配置算好传进去，算式仍在 lib/tuning.mjs 一处。
const genScopeLockStateForPanel = (root, tokens) => genScopeLockState(root, tokens, lockTtlMs())
// pidAlive / readLock / lockExpired / hasAnyLock 已搬到 lib/locks.mjs（2026-10-31）。
//   注意签名变了：lockExpired(owner, ttlMs)、hasAnyLock(root, ttlMs)——TTL 由调用方算好传入。
// looksLikeOwnUrlDir 已搬到 lib/keys.mjs（2026-10-31）——两处逐字相同的实现只留一份。
// isAdoptableDir 已搬到 lib/locks.mjs（2026-10-31）。它守住的那条线没变：
//   能认领的只有三种——不存在（我们会新建）/ 空的 / 已经带我们的标记；
//   有内容又没有标记 = 用户自己的目录（素材库、下载目录），绝不认领，否则 pickCacheDir 这次就把标记写进去，
//   紧接着 removeOwned 看到标记就开始按名字删，守卫等于空转（指向素材库跑 clean 会删掉 4 个用户文件）。
// isOurCacheRoot / isOwnBvDir / removeOwned / dirStat 已搬到 lib/cache-own.mjs（2026-10-31）。
//   搬的动机就是「删除面判据只能有一份」：历史上两次删到用户文件（2026-10-29 素材库、
//   2026-10-30 E8 #1 自动清理），根因都是两处判据不同步。三道闸与由来见那边的文件头。
// removeOwned 见上：已搬到 lib/cache-own.mjs（2026-10-31）。
// D98（2026-10-29）：推导缓存根拆成两步——resolveCacheDir() 纯算路径（不 mkdir、不写探针），
//   pickCacheDir() 才落盘 + 可写探测。拆开是因为 pickCacheDir 会往根目录写 .write-test-<pid> 探针，
//   建目录、写探针、删探针三件事都会改根目录 mtime；而「只加载模块、还没真读缓存」的那段时间不该有痕迹。
// 2026-10-31：这两步、以及 CACHE 这个可变状态本身，全部搬进 lib/cache-path.mjs。
//   本文件只剩三个薄壳：读配置 → 交给 lib → 处理回退文案。为什么状态必须搬走：
//   两个入口原来各有一份 `let CACHE` + 各自的 `CACHE_READY`，判据靠人肉对齐——
//   runsFile 在 index.js 里走 ensureCache()、在 look.mjs 里走 cacheDir()，就是这种分叉的产物。
//   现在读取一律走 lib：CLI 侧 cacheDir()（未初始化必抛），忘记初始化当场就炸，不会静默写进错的路径；
//   本文件这侧是 ensureCache()（幂等就地初始化，原因见 runLogRecord 上方的注释）。
//   两边算出来的根相同（lib 的 C64 真起两个进程比过），差别只在「谁负责初始化」——这是有意的。
const cacheWant = () => process.env.BILI_WATCH_CACHE || depsCfg().cache

// 回退告警只报一次：initCachePath 返回的 first 只在「这一次真的初始化了」时为 true，
//   之后都是幂等返回同一个 fallback。/status 每 8 秒轮询，没有 first 判据就会把同一条塞满 warnings。
function ensureCache() {
  const o = cacheInitOutcome(initCachePath(cacheWant))
  if (o.kind === 'failed') pushWarn(`缓存初始化失败，本次不使用缓存目录：${maskAbs(o.detail)}`)
  else if (o.kind === 'fallback') pushWarn(`缓存目录不可写，已回退到 ${maskAbs(o.detail)}`)
  return o.dir
}

// 追加四（2026-10-29，T35-EXT）：旧缓存提示——只说不做；正文与判据在 lib/cache-path.mjs。
// 严格「只提示」：认领旧目录的开关（--adopt）还没做，所以提示里不提任何当前版本不存在的参数。
// 2026-12-03 C+D 合并步：adoptNoticeThrottled / cacheAdoptNotice 已删除。旧位置的
//   可见性统一走 legacyViewThrottled（下面的 legacyStatus），不再单独扫用户目录生成一句话。：旧缓存的 discover/plan 也按 10 分钟节流——它要 stat 两棵缓存树
//   （旧根曾实测 2.8 万文件 664ms），绝不能进 8 秒轮询的每条 /status。
//   配置里自定义缓存根（能读到就列、读不到不猜）作为候选之一传进去；当前写入根由
//   ensureCache 算出，discover 内部排除它，绝不把当前工作根当旧缓存列出来清。
let legacyViewAt = 0
let legacyViewVal = null
function legacyViewThrottled(force = false) {
  const now = Date.now()
  if (!force && now - legacyViewAt < 10 * 60 * 1000 && legacyViewVal) return legacyViewVal
  legacyViewAt = now
  try {
    let currentRoot = null
    try { currentRoot = ensureCache() } catch {}
    const configured = []
    const custom = depsCfg()?.cache
    if (typeof custom === 'string' && custom) configured.push(custom)
    const discovered = discover({ home: legacyHome(), currentRoot, configuredRoots: configured })
    legacyViewVal = { discovered, planned: plan(discovered, { lockTtlMs: lockTtlMs() }) }
  } catch (e) {
    // 整体检查失败：原始异常只留诊断侧（problem），公开结果用受控状态，不把异常文本吐给面板。
    legacyViewVal = { discovered: { home: null, currentRoot: null, found: [], unreadable: [] },
      planned: { items: [], skipped: [], totalBytes: 0, totalFiles: 0, totalItems: 0 },
      checkFailed: true,
      problem: String(e?.message || e) } // 诊断侧，仅供日志/独立字段，不进用户可见文案
  }
  return legacyViewVal
}

// 面板「旧缓存」区的结构化摘要：路径已经 mask，且明说「占用 ≠ 可释放」。
// discover 已经把结果分成有正向证据的 found 与查不清楚的 unreadable；这层只做路径脱敏、
// 关联在用状态、算三种用户可见事实，不再靠 kind 猜哪一档该显示。
const legacyPreviews = new Map()
const LEGACY_PREVIEW_TTL = 15 * 60 * 1000
const LEGACY_PREVIEW_LIMIT = 16
function legacyStatus(mode = null) {
  const v = legacyViewThrottled(mode !== null)
  const skippedRaw = [...(v.planned?.skipped || [])]
  let clearable = v.planned?.items || []
  if (mode !== null) {
    const now = Date.now()
    for (const [id, preview] of legacyPreviews) if (preview.expires <= now) legacyPreviews.delete(id)
    const id = randomUUID()
    const items = new Map()
    for (const it of clearable) {
      const snapshot = captureLegacyItem(it)
      if (snapshot) items.set(it.id, { ...snapshot, confirmToken: `${id}.${randomUUID()}` })
      else skippedRaw.push({ path: it.path, name: it.name, kind: 'unreadable', reason: '本次检查不完整，无法核对清理清单，已保留' })
    }
    legacyPreviews.set(id, { items, mode, expires: now + LEGACY_PREVIEW_TTL })
    if (legacyPreviews.size > LEGACY_PREVIEW_LIMIT) legacyPreviews.delete(legacyPreviews.keys().next().value)
    clearable = [...items.values()]
  }
  // 「发现但目前在用」：found 项在 plan 里因活锁被跳过（kind=locked），它既是发现也是不能用。
  const inUse = new Set(skippedRaw.filter((s) => s.kind === 'locked').map((s) => resolve(s.path)))
  const found = (v.discovered?.found || []).map((c) => ({
    id: itemId(c.path), path: maskAbs(c.path), kind: c.kind, reason: c.reason,
    bytes: c.bytes, files: c.files, inUse: inUse.has(resolve(c.path)),
  }))
  const unreadable = (v.discovered?.unreadable || []).map((u) => ({
    id: itemId(u.path), path: maskAbs(u.path), reason: u.reason,
  }))
  // 整体检查失败（discover/plan 抛异常）必须和「真的没有」分开：
  //   checkFailed 时 clean 恒 false、incomplete 恒 true；原始异常留在 v.problem 不吐给面板。
  //   文案只留前端 legacyStatusNote 一处，服务端只给布尔，不在两处各写一份（P2-1）。
  //   真值表：正常有发现(clean=false/incomplete=false/failed=false)、正常全空(true/false/false，C588)、
  //   局部失败+有效发现(false/true/false)、整体失败(false/true/true)。
  const checkFailed = v.checkFailed === true
  return {
    found,
    unreadable,
    checkFailed,
    facts: {
      found: found.length > 0,
      clean: !checkFailed && found.length === 0 && unreadable.length === 0,
      incomplete: checkFailed || unreadable.length > 0 || skippedRaw.some((s) => s.kind === 'unreadable'),
    },
    clearable: clearable.map((it) => ({
      id: it.id, name: it.name, kind: it.kind, bytes: it.bytes, files: it.files, why: it.why,
      ...(mode !== null ? { confirmToken: it.confirmToken, path: maskAbs(it.path), members: it.members.map((file) => file.name) } : {}),
    })),
    skipped: skippedRaw.map((s) => ({ id: itemId(s.path), name: maskAbs(s.name), reason: s.reason, kind: s.kind || 'design' })),
    totalBytes: clearable.reduce((n, item) => n + item.bytes, 0),
    totalItems: clearable.length,
    currentRoot: maskAbs(v.discovered?.currentRoot || ''),
    note: '占用是该目录实际字节数，不等于清理时可释放量；只有列入「可清理」的项会删，其余保留。',
  }
}

function pyEnv() { return pyEnvPlan({ deps: DEPS, proj: projDir(), pluginRoot: HERE, win: isWin() }) }
function venvAsr() { return pyEnv().asr.python.candidates }
function venvOcr() { return pyEnv().ocr.python.candidates }
let ffmpegPolicyCache = { at: 0, result: null, key: '' }
let _ffmpegProbePromise = null
let _ffmpegProbeSeq = 0
let _ffmpegProbeFresh = false
/** 面板侧的 FFmpeg 探测与 CLI/doctor 同源：候选顺序、来源、探测判定、失败分类都在
 *  lib/ffmpeg-policy.mjs。这里只提供面板自己的预算（1200ms）、缓存和并发合并。
 *  /status 每 8 秒轮询一次，缓存 300s；手点刷新（fresh=1）越过缓存与在飞旧探测。
 *  每次新探测递增 seq，旧探测晚到也不能把更新的结果覆盖掉（seq 不等就只回本次调用方）。
 *  第二阶段：同输入并发合并——fresh 请求遇到在飞的 fresh 探测直接复用，不再各起一套；
 *  缓存键带输入（DEPS / 环境变量 / deps-config.json 里的 ffmpeg），配置被外改后自动失效。 */
function ffmpegInputKey() {
  return `${DEPS}|${process.env.BILI_WATCH_FFMPEG || ''}|${String(depsCfg()?.ffmpeg || '')}`
}
async function ffmpegProbeStatus(candidate) {
  const r = await execFileP(candidate.bin, ['-version'], { stdio: 'ignore', timeout: 1200, windowsHide: true })
  return statusOfExecResult(r)
}
async function resolveFfmpegInfo(opts = {}) {
  const fresh = opts.fresh === true
  const now = Date.now()
  const key = ffmpegInputKey()
  if (!fresh && ffmpegPolicyCache.result && ffmpegPolicyCache.key === key && now - ffmpegPolicyCache.at < 300000) return ffmpegPolicyCache.result
  // 在飞合并：非 fresh 请求可复用任意在飞探测；fresh 请求只在已有在飞 fresh 探测时复用，
  //   否则必须越过旧（非 fresh）探测，重新起一轮并推进 seq 作废旧结果写缓存。
  if (_ffmpegProbePromise && (!fresh || _ffmpegProbeFresh)) return _ffmpegProbePromise
  const seq = ++_ffmpegProbeSeq
  const p = selectFfmpegAsync({
    env: process.env.BILI_WATCH_FFMPEG,
    config: depsCfg().ffmpeg,
    depsDir: DEPS,
    win: isWin(),
  }, { probe: ffmpegProbeStatus })
    .then((result) => {
      // B3：带上本次探测轮次序号——/status 把它给面板，面板据此判断旧探测结果是否晚到，
      //   不再只靠「请求先后」（后发的普通请求可能命中缓存或复用旧探测，内容反而旧）。
      const tagged = { ...result, probeSeq: seq }
      if (seq === _ffmpegProbeSeq) ffmpegPolicyCache = { at: Date.now(), result: tagged, key }
      return tagged
    })
    .finally(() => { if (_ffmpegProbePromise === p) { _ffmpegProbePromise = null; _ffmpegProbeFresh = false } })
  _ffmpegProbePromise = p
  _ffmpegProbeFresh = fresh
  return p
}
function invalidateFfmpegPolicy() {
  ffmpegPolicyCache = { at: 0, result: null, key: '' }
  _ffmpegProbePromise = null
  _ffmpegProbeFresh = false
  _ffmpegProbeSeq++
}
/** 第二阶段：依赖探测缓存的总失效入口。配置外改、依赖目录迁移、安装结束都走这里，
 *  把 FFmpeg 选择、yt-dlp 版本、GPU、Python import 四类缓存一起清掉并推进各自序号。 */
function invalidateDepsProbeCaches() {
  invalidateFfmpegPolicy()
  resetGpuCache()
  invalidateYtdlpVersion()
  invalidateImportProbe()
}
/** 兼容旧调用点：只要选中的可执行文件字符串；来源/尝试明细用 resolveFfmpegInfo()。 */
async function resolveFfmpeg() {
  const info = await resolveFfmpegInfo()
  return info.selected ? info.selected.bin : ''
}
const SCRIPTS = join(HERE, 'scripts')
let CACHE_CFG = join(DEPS, 'cache-config.json')
let UI_CFG = join(DEPS, 'ui-config.json')
const DEFAULT_UI_CFG = { hintDismissed: false, activationSeen: false, showInSettings: true, autoHint: true }

function uiCfg() {
  const raw = readJsonOrBackup(UI_CFG, DEFAULT_UI_CFG)
  return { ...DEFAULT_UI_CFG, ...raw }
}
function writeUiCfg(patch) {
  const cur = uiCfg()
  const next = { ...cur, ...patch }
  // 原子写。**故意仍然不包 try/catch**——这处的失败语义是「抛给调用方」，
  //   这次只换机制不动语义（要不要统一成 {ok,why} 是另一件事）。把它顺手包起来，
  //   就没人能验证「统一失败处理」到底改了什么。
  writeJsonAtomic(UI_CFG, next)
  return next
}
const DEFAULT_CACHE_DAYS = 7
const DEFAULT_CACHE_MAX_MB = 2048
let DOWNLOAD_LOG = join(DEPS, 'download.log')
// 0.4.15 T3：失败原因透面板。fetch-deps 失败时只在 download.log 留一句
//   「失败：model —— 模型下载失败」，真因（Python traceback / curl 错误）在 download.out.log。
//   这里把本次增量末 N 行落成一个小 JSON，由 /status 的 deps 行带给面板；client.js 负责渲染。
// 写成函数而非模块级 const：DEPS 迁移后必须现算，不能把旧目录固化在闭包里（C153）。
function failTailFile() { return join(DEPS, '.download-fail.json') }
const FAIL_TAIL_LINES = 8
/** 只取末 N 个非空行：traceback 的真因在最后，前导噪声不占面板版面。 */
function failTailOf(raw, max = FAIL_TAIL_LINES) {
  return String(raw || '').split(/\r?\n/).map((s) => s.trimEnd()).filter((s) => s.trim()).slice(-max).map((s) => sanitizeLogLine(s)).join('\n')
}
function readDownloadFails() {
  try {
    const j = JSON.parse(readFileSync(failTailFile(), 'utf8'))
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {}
  } catch { return {} }
}
/** ok=true 时清掉该目标的上次失败，免得面板在成功后仍挂着旧 traceback。 */
function setDownloadFail(target, raw, note, ok = false) {
  const all = readDownloadFails()
  if (ok) delete all[target]
  else all[target] = { tail: failTailOf(raw), note: sanitizeLogLine(String(note || '')), at: Date.now() }
  try { writeFileSync(failTailFile(), JSON.stringify(all), 'utf8') } catch {}
}
/** 第二阶段：读取安装器逐项复检结果（fetch-deps.mjs 写的 DEPS/.install-result.json）。
 *  文件不存在或损坏时回空 steps，不影响其它状态字段。 */
function installResultFile() { return join(DEPS, '.install-result.json') }
function readInstallResults() {
  try {
    const j = JSON.parse(readFileSync(installResultFile(), 'utf8'))
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      return {
        at: Number(j.at) || 0,
        lastTarget: String(j.lastTarget || ''),
        steps: (j.steps && typeof j.steps === 'object' && !Array.isArray(j.steps)) ? j.steps : {},
      }
    }
  } catch {}
  return { at: 0, lastTarget: '', steps: {} }
}
/** 只认本次运行（startedAt 之后）且目标匹配的步骤结果；旧文件残留不算本次。 */
function installStepsForRun(store, target, startedAt) {
  const ids = DOWNLOAD_TARGET_DEPS[target] || []
  const out = {}
  const steps = store && store.steps && typeof store.steps === 'object' ? store.steps : {}
  for (const id of ids) {
    const st = steps[id]
    if (!st || typeof st !== 'object') continue
    if ((Number(st.at) || 0) < startedAt) continue
    if (String(st.target || '') !== target) continue
    out[id] = st
  }
  return out
}
/** 第二阶段：按本次安装复检结果把失败记录归因到实际步骤。
 *  - 有逐项结果：ok/skipped 清该 id 的 fail，failed/guide 写该 id 的 fail；all 另留顶层总览。
 *  - 没有逐项结果（锁占用/spawn 错/信号早退）：只写目标级（all/目标）fail，不动子项旧记录。 */
function persistInstallFails(target, outText, v, steps) {
  const ids = DOWNLOAD_TARGET_DEPS[target] || []
  const fails = readDownloadFails()
  const matched = ids.filter((id) => steps && steps[id])
  const missing = ids.filter((id) => !(steps && steps[id]))
  const tail = failTailOf(outText)
  const now = Date.now()
  const put = (id, note) => { fails[id] = { tail, note: sanitizeLogLine(String(note || '')), at: now } }
  const drop = (id) => { delete fails[id] }
  if (!matched.length) {
    if (v.ok) {
      if (target === 'all') drop('all'); else drop(target)
    } else {
      put(target, v.note || '安装失败')
      if (target === 'all') put('all', v.note || '一键安装失败')
      else if (target !== 'all') drop('all')
    }
    try { writeFileSync(failTailFile(), JSON.stringify(fails), 'utf8') } catch {}
    return
  }
  for (const id of matched) {
    const st = steps[id]
    const status = String(st.status || '')
    if (status === 'ok' || status === 'skipped') {
      // B5：CUDA 安装回执 ok 只说明包写入了，最终仍以加载探测为准；探测失败时不能清掉失败现场。
      if (id === 'cuda' && !v.ok) put(id, v.note || 'GPU 运行库已安装，但加载探测未通过')
      else drop(id)
    } else {
      put(id, `${status === 'guide' ? '仅提供指引、未安装成功' : '安装失败'}：${st.note || status || '失败'}`)
    }
  }
  // all 部分失败：只标实际失败的项，成功项已清；未取到结果的项也不能算成功。
  if (!v.ok) {
    for (const id of missing) put(id, `本次安装未取得该步复检结果：${v.note || '安装失败'}`)
  } else {
    for (const id of missing) drop(id)
  }
  if (target === 'all') {
    if (v.ok) drop('all')
    else put('all', v.note || '一键安装失败')
  } else if (v.ok) {
    drop(target)
  }
  try { writeFileSync(failTailFile(), JSON.stringify(fails), 'utf8') } catch {}
}
// 一键下载的预估体积，只给面板显示，不参与逻辑
const ESTIMATES = {
  ffmpeg: '约 94 MB',
  ytdlp: '约 17 MB',
  asr: '约 294 MB（venv）',
  ocr: '约 263 MB（venv）',
  model: `约 ${MODEL_EXPECTED_MB} MB`,
  // issue #7 · Windows：下载约 1.4 GB（cublas 553 MB + cudnn 743 MB + nvrtc 76 MB），
  //   装完 site-packages/nvidia 约 2.0 GB。原来写「约 500 MB」是估的，用户按它算流量会差三倍。
  // issue #5：Linux 那三个 wheel 更大（cublas 817 MB + cudnn 1.2 GB + nvrtc 217 MB，展开约 2.2 GB）。
  cuda: isWin() ? '约 1.4 GB（下载）/ 约 2 GB（装完）' : '约 2.2 GB（pip 三个 wheel，Linux 版更大）',
}

// 面板内扫码登录（与 tools/look.mjs 的 login 同一套接口，凭证落同一个文件）
// UA 已搬到 lib/consts.mjs（2026-11-01 第 1 条），上面 import。
const QR_GEN = 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate?source=main-fe-header'
const QR_POLL = (key) =>
  'https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=' + encodeURIComponent(key) + '&source=main-fe-header'
const SPI = 'https://api.bilibili.com/x/frontend/finger/spi'

const name = 'dsh-bili-watch'
const inject = ['commands', 'webServer', 'agents']

// ── 失败现场落盘（T25-P0-1：一次调用失败后，能只靠磁盘复现）────────────
// 版本号读取搬进 lib/plugin-paths.mjs（2026-11-01 第 8 条）——旁边 CLI 那份逻辑一模一样，只是路径差一层。
const PLUGIN_VERSION = readPluginVersion(HERE)
// D98：缓存根是懒初始化的（ensureCache），这里必须现算——顶层常量会把「未初始化时算出的纯路径」固化下来，
//   万一 pickCacheDir 因不可写回退到默认根，日志就会一直写进那个用不上的旧路径。
// 活跃 runs.jsonl 改到新日志根 $DSH_HOME/bili-watch/logs/，
  //   不再挂缓存根——换缓存根时日志留在安装目录，排障找的是插件日志不是某个缓存目录的日志。
  //   保留惰性函数形态（求值点在 logRun 的 try 里）以维持原有异常边界。
  const runsFile = () => join(defaultLogsRoot(), 'runs.jsonl')
// 轮转、追加、失败现场三件一起搬进 lib/runs.mjs（2026-10-31 搬了追加，随后补齐 logRun）。
//   两处原来逐字相同（18 行 × 2）；真正的差异用参数表达：面板侧没有 diag/trackTail（不传 extra），
//   缓存根由本文件的 ensureCache 决定（传 videoDirOf）。
function runLogRecord(args, code, err, ms) {
  const command = String(args?.[0] || '')
  const bv = ['clean', 'login', 'hot'].includes(command) ? '' : String(args?.[1] || '')
  // runsFile 传**惰性函数**而不是字符串：真要抛的时候，抛点必须在 logRun 的 try 里。
  //   传字符串 = 求值点在调用点（logRun 的 try 之外）→ 异常会冒到 child.on('close') 里。
  //   传函数 = 求值点回到 logRun 内部（try 里）→ 抛了只是日志写不进去，插件继续跑（基线行为）。
  //   2026-10-31 三审抓出并修。
  //   注意：本文件这条路径**平时不会抛** —— `ensureCache()` 是 initCachePath(cacheWant).dir，
  //   幂等，没初始化就当场初始化（见 index.js 的 ensureCache 定义与 lib/cache-path.mjs 头注释）。
  //   会抛的是 lib/cache-path.mjs 的 cacheDir()，那是 tools/look.mjs 走的路径。
  //   「就地初始化」正是面板要的：runLogRecord 可能在 apply() 之前被调到，抛了整条日志就丢了。
  //   这段原来说「缓存根没初始化时这里会抛」，是错的（2026-11-01 第 11 条更正，C104 钉住）。
  logRun(runsFile, { command, bv, argv: args || [], code, ms, stderr: err, version: PLUGIN_VERSION }, { videoDirOf: videoDir })
}

// #12（2026-10-30，P1）：外层硬顶原来写死 20 分钟，而面板能调的内层 ASR 超时上限是 60 分钟。
//   用户把 asrTimeoutSec 调到 3600，长视频转写会在第 20 分钟被外层杀掉，报的是「超时」，
//   分不清是哪一层杀的——调大内层等于没调。
//   现在外层 = max(20 分钟, 内层上限 + 3 分钟余量)：保证内层（更具体的判据）先触发、报得出原因。
function outerBudgetMs() {
  try {
    return Math.max(1_200_000, (readTuning().asrTimeoutSec + 180) * 1000)
  } catch {
    return 1_200_000
  }
}
function runLook(args, { timeoutMs = 0, signal = null } = {}) {
  const limitMs = timeoutMs > 0 ? timeoutMs : outerBudgetMs()
  // 解释器现场只在这里定一次：spawn 的 env 与「假成功」结论共用，
  // 不许日志说 true 而实际没传（issue #12 的定位成本全花在反推宿主上）。
  const runAsNode = '1'
  const isElectron = Boolean(process.versions?.electron)
  return new Promise((resolve) => {
    const t0 = Date.now()
    // C组（T42）：Buffer 分块各自 toString 会把跨 UTF-8 边界的汉字切成 ��；先攒 chunk，finish 时统一 concat 再 toString
    const chunks = []
    const errChunks = []
    const getOut = () => Buffer.concat(chunks).toString('utf8')
    const getErr = () => Buffer.concat(errChunks).toString('utf8')
    let unit, verifiedFrame
    let done = false
    let child
    let timer
    // F组（T43）：Windows 上 child.kill() 只杀直接子进程，ffmpeg/python 变孤儿；用 taskkill /T /F 杀进程树
    // A4（2026-10-27）：按平台分流——win32 走 taskkill /T /F，否则 process.kill(-pid,'SIGKILL')；
    //   catch 不再静默吞（原来杀不掉子进程会让 ffmpeg/yt-dlp 变孤儿空跑），至少打一行。
    const killTree = (c) => {
      if (!c?.pid) return
      try {
        if (isWin()) {
          runExecFileSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { windowsHide: true })
        } else {
          process.kill(-c.pid, 'SIGKILL')
        }
      } catch (e) {
        console.error(`[dsh-bili-watch] killTree 杀 pid=${c.pid} 失败：${e?.message ?? e}`)
      }
    }
    const cleanupTimer = () => { try { clearTimeout(timer) } catch {} }
    // 14-7：模型取消工具调用后，必须在 1 秒内把看视频的子进程杀掉，不能让它空跑十几分钟
    const onAbort = () => {
      killTree(child)
      finish({ code: -3, out: getOut().trim(), err: '已被用户取消' })
    }
    const cleanupAbort = () => { try { signal?.removeEventListener?.('abort', onAbort) } catch {} }
    const finish = (res) => {
      if (done) return
      done = true
      cleanupTimer()
      cleanupAbort()
      const ms = Date.now() - t0
      // issue #12（2026-11-05）：Electron 宿主里 process.execPath 是 DSH Desktop.exe，
      //   子进程抢单例锁后退出码 0、stdout/stderr 全空、脚本一行没执行。不在这里判失败，
      //   runs.jsonl 就会记成 ok:true —— view/search 静默返回空还被当成成功（数据静默丢失）。
      //   只判 stdout 会误伤 --out：那条路径 stdout 本来就空，stderr 有「✓ 已写入 <path>」，
      //   所以要求 stdout 与 stderr 同时为空；且只在 code === 0 时收紧（信号杀死的 code 是 null，
      //   必须保持原样交给 logRun，别把失败形状改掉）。
      let final = res
      if (res.code === 0 && !String(res.out || '').trim() && !String(res.err || '').trim()) {
        final = {
          ...res,
          code: -4,
          // 三个字段与 download.log 的「进程已拉起」行同口径：只带 shell= 时用户反推不了
          // 宿主形态，会误以为是脚本坏了。这里点明进程确实拉起过、只是没执行脚本。
          err: `进程已拉起，但子进程没有执行脚本（解释器不对？）` +
            `shell=${process.execPath} electron=${isElectron} runAsNode=${runAsNode === '1'}` +
            `；详见 deps\\download.out.log`,
        }
      }
      runLogRecord(args, final.code, final.err, ms)
      resolve({ ...final, ms, unit, verifiedFrame })
    }
    try {
      child = runSpawn(process.execPath, [LOOK, ...args], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        // issue #12（2026-11-05）：Electron 宿主里 process.execPath 是 DSH Desktop.exe 而不是 node。
        //   不带这个变量，子进程去抢 Electron 单例锁 → 退出码 0、一行脚本没执行；
        //   纯 node 宿主不认这个变量，spawnSync(execPath,['-e','console.log(1)']) 仍 rc=0。
        //   这一处原来连 env 都没传，两处调用点必须同时带上（C142 的 P 判据盯两处）。
        env: { ...process.env, ELECTRON_RUN_AS_NODE: runAsNode },
        // A-6（2026-10-28 阶段A）：POSIX 下 killTree 用 process.kill(-pid) 杀整个进程组，要求子进程自成进程组。
        //   spawn 未 detached 时 -pid 必抛 ESRCH（子进程不在独立进程组里）。win32 走 taskkill /T /F，不受影响，
        //   故只在非 win32 开 detached。本机是 Windows，这条 POSIX 分支未在本机验证。
        detached: !isWin(),
      })
    } catch (e) {
      finish({ code: -1, out: '', err: `启动失败：${e?.message ?? e}` })
      return
    }
    timer = setTimeout(() => {
      killTree(child)
      // #12：把「哪一层、多少预算」写进错误里。外层预算 = 内层 ASR 超时 + 3 分钟，
      //   所以内层会先触发；真看到这句就说明是外层兜底，不是转写自己超时。
      const mins = Math.round(limitMs / 60000)
      finish({ code: -2, out: getOut().trim(), err: (getErr() + `\n[超时] 整条命令超过 ${mins} 分钟，被插件外层强制结束（不是转写自己报的超时）`).trim() })
    }, limitMs)
    if (signal) {
      if (signal.aborted) {
        killTree(child)
        finish({ code: -3, out: '', err: '已被用户取消' })
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    }
    child.on('message', (message) => {
      if (typeof message?.biliWatchUnit === 'string') unit = message.biliWatchUnit
      if (args[0] === 'text' && typeof message?.biliWatchReadFrame === 'string') verifiedFrame = message.biliWatchReadFrame
    })
    child.stdout.on('data', (d) => {
      chunks.push(d)
    })
    child.stderr.on('data', (d) => {
      errChunks.push(d)
    })
    child.on('error', (e) => {
      finish({ code: -1, out: getOut().trim(), err: String(e?.message ?? e) })
    })
    child.on('close', (code) => {
      finish({ code, out: getOut().trim(), err: getErr().trim() })
    })
  })
}

// ── 面板内扫码登录 ─────────────────────────────────────────────────────────
// pickLoginCookies / fillBuvids 已搬到 lib/cred.mjs（2026-10-31）——两个入口逐字相同，
//   只有 fillBuvids 的超时值不同，那属于各侧的节奏（面板侧与 QR_GEN / QR_POLL 对齐 8 秒）。

// 面板「检查登录状态」——与 CLI login --check 共用同一份严格三态判断
//   （classifyLoginResponse/classifyLoginError，落 lib/login-check.mjs）。
//   本函数是路由的可测点：jgetImpl / headersImpl 可注入（第二层单测喂受控响应），
//   返回**只含判断 + 简短原因**——绝不带账号详情（uname/mid/lv）、凭证字段或原始响应。
//   给浏览器的 why 一律是固定短语：不拼异常 message、不拼原始响应片段、不拼本地路径。
const LOGIN_NAV = 'https://api.bilibili.com/x/web-interface/nav'
const LOGIN_ANON_HEADERS = { 'User-Agent': UA, Referer: REF }
// readCred 的四种失败各给一个固定短语；四种都 state:'unknown'、都在本地结束（不发 nav）。
const CRED_FAIL_WHY = {
  enoent: '未找到本地凭证',
  incomplete: '凭证字段不完整',
  'bad-json': '凭证文件格式错误',
  unreadable: '凭证文件无法读取',
}
async function loginCheckOnce({ jgetImpl = biliJget, headersImpl = biliHeadersFor } = {}) {
  const r = readCred(resolveCredPath())
  if (!r.ok) {
    return { ok: false, state: 'unknown', why: CRED_FAIL_WHY[r.why] || '凭证文件无法读取' }
  }
  const headers = headersImpl(r.value, { ua: UA, ref: REF, anon: LOGIN_ANON_HEADERS })
  let j
  try {
    j = await jgetImpl(LOGIN_NAV, { headers })
  } catch (e) {
    const v = classifyLoginError(e)
    return { ok: false, state: 'unknown', why: `暂时无法确认：${v.why}` }
  }
  const v = classifyLoginResponse(j)
  if (v.state === 'ok') return { ok: true, state: 'ok', why: '凭证有效' }
  if (v.state === 'expired') return { ok: false, state: 'expired', why: '凭证已失效' }
  // 已知受限（-352）与其余 unknown 分开呈现，都是固定短语、都不引导重扫。
  //   与 CLI 同口径直接判 j.code（classifyLoginResponse 的 unknown 不携带 code），
  //   只用来选短语，不把 j.code / j.message 回给浏览器。
  if (j?.code === -352) return { ok: false, state: 'unknown', why: '暂时无法确认：收到受限响应，请稍后重试' }
  // 其余 unknown：只回固定短语，不回 v.why 里拼的 code/message（那是原始响应片段）。
  return { ok: false, state: 'unknown', why: '暂时无法确认：未取得预期的接口数据' }
}

/** 生成扫码登录二维码：返回 qrcode_key 与可直接插进页面的 SVG。 */
async function loginQr() {
  // B-01（2026-10-29）：以前没 signal，DNS 黑洞/TCP 挂死时这个请求永久 pending，
  //   前端就一直转「正在生成二维码…」。8 秒拿不到就当网络问题报错。
  const r = await fetch(QR_GEN, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) })
  const j = await r.json()
  const d = j?.data
  if (!d?.url || !d?.qrcode_key) return { ok: false, why: j?.message || '生成二维码失败' }
  let svg = ''
  try {
    svg = await QRCode.toString(d.url, { type: 'svg', margin: 1, width: 220, errorCorrectionLevel: 'M' })
  } catch (e) {
    return { ok: false, why: `二维码渲染失败：${e?.message ?? e}` }
  }
  return { ok: true, data: { key: d.qrcode_key, url: d.url, svg } }
}

/**
 * 轮询一次扫码结果（前端每 2.5 秒调一次）。
 * 成功时把凭证写进 $DSH_HOME/bili-watch/credential.json——与 tools/look.mjs login --poll 同一个格式。
 */
async function loginPollOnce(key) {
  if (!key) return { ok: false, state: 'error', why: '缺少二维码 key' }
  // B-05（2026-10-29）：轮询同理，没有 signal 时断网会让每次 poll 都挂到 TCP 超时。
  const res = await fetch(QR_POLL(key), { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(8000) })
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  let body = {}
  try {
    body = await res.json()
  } catch {}
  const code = body?.data?.code
  if (code === 0) {
    const jar = await fillBuvids(pickLoginCookies(setCookies), { timeoutMs: 8000, ua: UA, spi: SPI })
    if (!jar.sessdata) return { ok: false, state: 'error', why: '登录成功但响应里没有 SESSDATA' }
    try {
      mkdirSync(dirname(SHARED_CRED), { recursive: true })
      // 改走原子写。mode 由 opts 传，tmp 建时就是 0600（见 lib/config.mjs 的「0600 点」）。
      //   字段一个没动：updatedAt / note 是排查线索（哪个入口、什么时候写的），2026-11-02 定为「只统一失败处理、不统一字段」。
      writeJsonAtomic(
        SHARED_CRED,
        {
          sessdata: jar.sessdata,
          bili_jct: jar.bili_jct || '',
          buvid3: jar.buvid3 || '',
          buvid4: jar.buvid4 || '',
          mid: jar.dedeuserid || '',
          note: '扫码登录（插件面板），只用于读取 AI 字幕',
          updatedAt: new Date().toISOString(),
        },
        2,
        { mode: 0o600 },
      )
    } catch (e) {
      return { ok: false, state: 'error', why: `凭证写入失败：${e?.message ?? e}` }
    }
    return { ok: true, state: 'ok', data: { mid: jar.dedeuserid || '' } }
  }
  const map = { 86101: 'waiting', 86090: 'scanned', 86038: 'expired' }
  return { ok: false, state: map[code] ?? 'error', why: code === undefined ? body?.message || 'poll 返回异常' : '' }
}

// ── 设置页状态（只读端点 + 清缓存按钮）──────────────────────────────────────
function writeLastRun(command, code, ms) {
  try {
    // 原子写，indent 0 保持原来那种紧凑格式（这个文件是给人扫一眼的，不是给人改的）。
    //   空 catch 是有意的：这是「每条命令后写一次」的旁路统计，写不进去不该把命令的退出码带偏。
    writeJsonAtomic(LAST_RUN, { time: new Date().toISOString(), command, code, ok: code === 0, ms: Number.isFinite(ms) ? ms : null }, 0)
  } catch {}
}

function readLastRun() {
  try {
    const j = JSON.parse(readFileSync(LAST_RUN, 'utf8'))
    return { time: j.time ?? null, command: j.command ?? null, code: j.code ?? null, ok: j.ok ?? null, ms: Number.isFinite(j.ms) ? j.ms : null }
  } catch {
    return { time: null, command: null, code: null, ok: null, ms: null }
  }
}

function credState() {
  const p = resolveCredPath()
  if (!existsSync(p)) return { exists: false, state: 'missing', updatedAt: null, ageDays: null }
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'))
    const t = j.updatedAt || statSync(p).mtime.toISOString()
    const ageDays = Math.max(0, Math.floor((Date.now() - new Date(t).getTime()) / 86400000))
    // W-28（2026-10-28 阶段B-③）：与 tools/look.mjs 的 loadCred 四字段判据对齐。
    //   阶段 A 的 A-4 只修了 CLI 侧，面板这半边一直是「文件存在 + 30 天年龄」就算 ok——
    //   残缺凭证（缺 sessdata/bili_jct/buvid3/buvid4）照样报 ok，面板依赖清单打 ✓，
    //   而实际所有请求都在匿名态：用户以为登录了，拿到的却是匿名结果，且看不出哪里不对。
    const missing = missingCredFields(j)
    if (missing.length) return { exists: true, state: 'incomplete', missing, updatedAt: t, ageDays }
    // 0.4.21（B / 2119 收口）：年龄不进 ok——四字段齐就是可读可用（state 一律 'ok'），
    //   更新时间只由 ageDays 表达，不再造 old-but-complete 新枚举（那会坑按 state==='ok' 判定的消费者）。
    //   残缺（incomplete）与不存在（missing）、读失败（unknown）仍是真红态。
    return { exists: true, state: 'ok', updatedAt: t, ageDays }
  } catch {
    return { exists: true, state: 'unknown', updatedAt: null, ageDays: null }
  }
}

// dirStat 已搬到 lib/cache-own.mjs（2026-10-31）——面板「当前占用」与 clean「已清理 X MB」
//   必须同一口径（跳过标记与 _logs、一律 lstat），两处各写一份就是口径对不上的老病根。

// #11（2026-10-30，P1）：/status 是 8 秒一轮，同一路由里 autoCleanCache() 早就按 10 分钟节流了，
//   但 cache 那块占用每次都重新 dirStat(CACHE) 全盘递归 walk（3 万文件中位 219 ms，
//   首跑更慢）。面板一开着就是「每 8 秒白扫一遍」。
//   现在 30 秒节流；清理/清除之后调 invalidateCacheStat() 立刻失效，面板看到的是清完的真实值。
const CACHE_STAT_TTL_MS = 30 * 1000
let cacheStatAt = 0
let cacheStatVal = null
function cacheStat() {
  if (cacheStatVal && Date.now() - cacheStatAt < CACHE_STAT_TTL_MS) return cacheStatVal
  cacheStatVal = dirStat(cacheDir())
  cacheStatAt = Date.now()
  return cacheStatVal
}
function invalidateCacheStat() {
  cacheStatVal = null
  cacheStatAt = 0
}

/**
 * 缓存目录里每个文件的 { path, size, mtime }，用于按天数/总量清理。
 * T35/T40-A1：只遍历插件自己的条目（BV_* / _logs / frames 等白名单）；
 * 根下非白名单目录（共享目录里别人的东西）整棵跳过，不 stat、不删。
 */
function walkEntries(dir) {
  const out = []
  const walk = (d) => {
    let list = []
    try {
      list = readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of list) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        if (isOwnedEntry(dir, p)) walk(p)
      } else {
        if (!isOwnedEntry(dir, p)) continue
        try {
          // E6-07（2026-10-30，P1）：lstat 不是 stat。rmSync 删符号链接只删链接本身，
          //   按 stat 取的是目标大小——「按总量清理」会拿一个虚高的体积去凑阈值，
          //   实际删掉几百字节却以为腾出了几 MB。与 dirStat 同口径。
          const st = lstatSync(p)
          out.push({ path: p, size: st.size, mtime: st.mtimeMs })
        } catch {}
      }
    }
  }
  walk(dir)
  return out
}

function cacheCfg() {
  const j = readJsonOrBackup(CACHE_CFG, {})
  return {
    days: Number.isFinite(j?.days) ? Math.max(1, j.days) : DEFAULT_CACHE_DAYS,
    maxMb: Number.isFinite(j?.maxMb) ? Math.max(100, j.maxMb) : DEFAULT_CACHE_MAX_MB,
    // A1（0.4.8）：坏值一律回 true —— 坏配置不该改变行为，只有用户显式写 false 才关。
    //   老配置没有这个字段 → undefined !== false → true，等于保持现状（自动清理本来就在跑）。
    autoClean: j?.autoClean !== false,
    // C236b：默认 permanent 直删，不占用户的回收站配额；坏值一律回默认。
    deleteMode: normalizeDeleteMode(j?.deleteMode),
  }
}

// 三条清理入口（/cache/clear、/cache/legacy/clear、/cache/gen/clear）共用的删除方式取法。
// 先读原始配置拦非法值（坏 JSON / 顶层形状错 / deleteMode 显式非法都停手，保留文件），
// 用同一次已核验的配置读数决定删除方式；允许覆盖的入口只接受合法的请求值。
// N-F1：problem 必须一并喂 invalidDeleteModeOf，不能让薄壳的 {} 吞掉读取/解析失败；
//   同时自己 pushWarn 保住 /status 告警链路。返回的 why 带出底层 detail，提示可操作。
function clearDeleteModeOf(body, { field = 'mode', allowOverride = true } = {}) {
  const cfgRaw = readJsonOrBackupRaw(CACHE_CFG, {})
  if (cfgRaw.problem) pushWarn(cfgProblemText(CACHE_CFG, cfgRaw.problem))
  const bad = invalidDeleteModeOf(cfgRaw.value, cfgRaw.problem)
  if (bad !== null) {
    const hint = bad.problem
      ? `配置文件读取/解析失败（${bad.problem}${bad.detail ? '：' + bad.detail : ''}），原文件保留未动，请修改其中的 deleteMode`
      : (bad.shape ? `配置顶层必须是对象` : `缓存配置里的删除方式 ${JSON.stringify(bad.value)} 无法识别`)
    return { bad: true, why: `${hint}，已停止清理（没有删除任何文件）。合法值只有 permanent / recycle（旧值 smart 读作 recycle），请修改 cache-config.json 中的 deleteMode 后重试` }
  }
  // 一次性覆盖：只有请求体显式给了合法值才生效；省略、空值或非法值都落回配置里那档。
  //   不能用 normalizeDeleteMode 的非默认结果判断合法性——permanent 本身就是默认档。
  //   复用 invalidDeleteModeOf 判请求体值：合法（含 smart）才覆盖，非法（如 bogus）不抹配置。
  const once = allowOverride ? body?.[field] : undefined
  const cfgMode = normalizeDeleteMode(cfgRaw.value?.deleteMode)
  const onceValid = once !== undefined && once !== null && once !== ''
    && invalidDeleteModeOf({ deleteMode: once }) === null
  const mode = onceValid ? normalizeDeleteMode(once) : cfgMode
  return { bad: false, mode }
}

const fullClearPreviews = new Map()
const FULL_CLEAR_PREVIEW_TTL = 15 * 60 * 1000
const FULL_CLEAR_PREVIEW_LIMIT = 16

function fullClearPreview(mode) {
  const dir = cacheDir()
  const data = cachePreview(dir, { logsDir: defaultLogsRoot() })
  // X-12 P1-F2：枚举失败/被拒的预览不签发凭据——确认框拿不到 previewId 就走
  //   「凭据缺失或已失效」拒绝，不给「将删除 0 个文件」的可继续清空假象。
  const { manualRoot, manualRootSummary } = manualPreview({ ...data, mode }, true, true)
  const report = { manualRoot, manualRootSummary }
  if (data.enumerateError || data.refused) return { ...data, mode, ...report }
  const now = Date.now()
  for (const [id, preview] of fullClearPreviews) if (preview.expires <= now) fullClearPreviews.delete(id)
  const previewId = randomUUID()
  fullClearPreviews.set(previewId, { dir, mode, tokens: new Set(data.tokens), expires: now + FULL_CLEAR_PREVIEW_TTL })
  if (fullClearPreviews.size > FULL_CLEAR_PREVIEW_LIMIT) fullClearPreviews.delete(fullClearPreviews.keys().next().value)
  return { ...data, mode, previewId, ...report }
}

function fullClearConfirmationProblem(body, mode) {
  if (!Array.isArray(body?.tokens)) return '确认清单缺失或格式不对'
  const preview = fullClearPreviews.get(body.previewId)
  if (!preview || preview.expires <= Date.now()) return '清理预览凭据缺失或已失效'
  if (preview.dir !== cacheDir()) return '当前缓存位置与预览不一致'
  if (preview.mode !== mode) {
    const label = (value) => value === 'recycle' ? '移入回收站' : '永久删除'
    return `删除方式在预览后由「${label(preview.mode)}」变为「${label(mode)}」`
  }
  if (body.mode !== undefined && (invalidDeleteModeOf({ deleteMode: body.mode }) !== null ||
    normalizeDeleteMode(body.mode) !== mode)) return '请求中的删除方式与当前配置不一致'
  if (!body.tokens.every((token) => preview.tokens.has(token))) return '确认清单与本次预览不一致'
  return null
}

// N13（2026-10-28）：原来吞异常、无返回值，三处调用都不看结果——「保存规则」写盘失败仍回
// 200 {ok:true}，与 BLK-02 同族（BLK-02 只修了 tuning 那条）。现在把结果交出去，调用方按失败处理。
// A1（0.4.8）：改成 patch 签名。原来是 (days, maxMb) 两字段整体覆写，三个调用点各自得记得
//   把没改的字段补回来 —— 实测 :2759（/config 只传 maxMb 的分支）就会把新加的 autoClean 抹掉。
//   patch 形态下「漏传 = 不改」，天然免疫这类漏点，不用靠人记得改三处。
function writeCacheCfg(patch) {
  const cur = cacheCfg()
  const next = { days: cur.days, maxMb: cur.maxMb, autoClean: cur.autoClean, deleteMode: cur.deleteMode }
  if (Number.isFinite(patch?.days)) next.days = Math.max(1, Math.floor(patch.days))
  if (Number.isFinite(patch?.maxMb)) next.maxMb = Math.max(100, Math.floor(patch.maxMb))
  if (typeof patch?.autoClean === 'boolean') next.autoClean = patch.autoClean
  if (typeof patch?.deleteMode === 'string') next.deleteMode = normalizeDeleteMode(patch.deleteMode)
  try {
    // 原子写，indent 0 保持原格式。失败仍返回 {ok:false,why}，不抛（语义不动）。
    writeJsonAtomic(CACHE_CFG, next, 0)
    return { ok: true }
  } catch (e) {
    return { ok: false, why: String(e?.message || e) }
  }
}

/** 合并写 deps\deps-config.json（只动指定字段，保留用户原有配置）。失败返回 {ok:false,error}，不抛。 */
function writeDepsCfg(patch) {
  const p = join(DEPS, 'deps-config.json')
  const cur = readDepsCfgFile(p)
  const next = { ...cur, ...patch }
  try {
    // 原子写。这个文件是跨进程共享的（面板写、look.mjs 子进程读），
    //   半截 JSON 的后果最重：CLI 读到 parse 失败 → 留档回 {} → 调优配置全回默认值。
    writeJsonAtomic(p, next)
    // 第二阶段：配置一写就作废全部依赖探测缓存（FFmpeg 选择、GPU、yt-dlp 版本、import 探针）
    //   并作废在飞旧探测，下一次 /status 立刻重探；同时刷新外改指纹，避免下一轮重复失效。
    invalidateDepsProbeCaches()
    _depsCfgSig = depsCfgSignature()
    return { ok: true, data: next }
  } catch (e) {
    return { ok: false, why: String(e?.message || e) }
  }
}

/**
 * 弹原生选目录框（Windows）。脚本里只用 ASCII，避免 PS 5.1 按 ANSI 解码中文变乱；
 * 选中的路径经 UTF-8 文件回传，不走 stdout——PS 5.1 的管道输出是当前代码页（中文系统为 GBK），
 * 中文路径经管道会变成问号（带中文的目录名过管道后，中文段全变成 ?）。
 * 取消返回 null；非 Windows 直接报错，让面板提示手填。
 */
function pickFolderDialog() {
  return new Promise((resolve, reject) => {
    if (!isWin()) return reject(new Error('folder picker is Windows only; set the path manually'))
    const outFile = join(tmpdir(), `bili-watch-pick-${Date.now()}.txt`)
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$d.Description = "bili-watch cache folder"',
      'if ($d.ShowDialog() -eq "OK") { [IO.File]::WriteAllText(\'' + outFile + '\', $d.SelectedPath, (New-Object Text.UTF8Encoding($false))) }',
    ].join('; ')
    const ps = runSpawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: false })
    let err = ''
    ps.stderr.on('data', (c) => { err += c })
    ps.on('close', (code) => {
      let picked = ''
      try {
        if (existsSync(outFile)) picked = readFileSync(outFile, 'utf8').trim()
      } catch {}
      try { rmSync(outFile, { force: true }) } catch {}
      if (code !== 0) return reject(new Error(err.trim() || ('powershell exit ' + code)))
      resolve(picked || null)
    })
    ps.on('error', reject)
  })
}

/**
 * 缓存自动清理：先按天数删过期文件，再按总量从最旧删到阈值内。
 * 返回被删统计，供面板显示。
 */
let lastCleanAt = 0
// A2（0.4.8）：/status 每 8 秒来一次，而 autoCleanCache 有 10 分钟节流。直接把本次结果
//   塞给 lastAutoClean，面板在 10 分钟里会看到 74 次「throttled」、只有 1 次真实原因。
//   记住最近一次非 throttled 的结果；只在进程内保留（重启后第一次 /status 就会真跑一次）。
let lastRealClean = null
// C236b：最近一次自动清理因回收站放不下而跳过的条目，/status 每次都带（标黄一行）。
let lastSkippedOverflow = null
let lastSkippedOverflowSource = null

function cleanupProbeOf(ctx) {
  // 隔离判据可注入确定性的回收执行器。Cordis 的代理可能拒绝读取未声明属性。
  try {
    const probe = ctx.biliWatchRecycleProbe
    return probe && typeof probe === 'object' ? { probe } : {}
  } catch { return {} }
}

// A2：记录「最近一次非节流」的结果。必须两处共用（bootCache 的 force:true 与 /status 轮询）——
//   只在 /status 记会漏掉启动那次：bootCache 已经把 lastCleanAt 设了，第一次 /status 必然
//   命中节流，而 lastRealClean 还是 null，面板就只看到「节流中」，启动时的 truncated / locked
//   全被盖掉（面板必须能查到启动那次的真实状态，不阻断但要可见）。
function recordClean(r) {
  if (r?.skipReason?.state !== 'throttled') lastRealClean = r
  return r
}

function autoCleanCache(opts = {}) {
  // A1：开关判断必须是第一行、在 10 分钟节流之前，且**不给 force 豁免**。
  //   force 的语义只是「这次别走节流」（启动清那次），不是「无视用户开关」。
  //   手动清走 /cache/clear → removeOwned，根本不过这里；写 force 豁免会让用户关掉开关后
  //   每次启动仍清一次，开关就成了假开关——所以这里不给 force 开口子。
  const cfg = cacheCfg()
  if (!cfg.autoClean) return { removed: 0, bytes: 0, skipped: true, failed: [], skipReason: { state: 'disabled', at: Date.now() } }
  // 返修 X13-F2（自动清理）：cacheCfg() 已把非法 deleteMode 归一成 permanent，永远看不到非法值。
  //   这里像 /cache/clear 一样单独读原始配置再喂 invalidDeleteModeOf：只有「键存在但值非法」
  //   才拦，缺省与三合法值走原契约。放在节流判断之前，启动强制（force）与 /status 常规两条路径
  //   共用同一保护；提前返回让删除（deletePaths）与清空目录（pruneEmptyDirs）两步都不发生。
  //   经 skipReason 新状态告诉用户改哪项配置，不静默回落成永久删除。
  // N-F1（2026-11-25）：薄壳 readJsonOrBackup 只回 value，坏 JSON / 读失败的 problem 会丢，
  //   于是这里放行、随后按 normalizeDeleteMode 的 permanent 直删。改成直接读原始 {value,problem}，
  //   problem 一并喂 invalidDeleteModeOf；同时自己 pushWarn 保住 /status 告警链路。
  const cacheCfgRaw = readJsonOrBackupRaw(CACHE_CFG, {})
  if (cacheCfgRaw.problem) pushWarn(cfgProblemText(CACHE_CFG, cacheCfgRaw.problem))
  const badMode = invalidDeleteModeOf(cacheCfgRaw.value, cacheCfgRaw.problem)
  if (badMode) return { removed: 0, bytes: 0, skipped: true, failed: [],
    skipReason: { state: 'bad-delete-mode', at: Date.now(), value: badMode.value } }
  // T31-P2-6：面板每 8 秒轮询 /status，不许每次都全量 walk 缓存目录
  if (!opts.force && Date.now() - lastCleanAt < 10 * 60 * 1000) return { removed: 0, bytes: 0, skipped: true, failed: [], skipReason: { state: 'throttled', at: Date.now() } }
  if (!existsSync(cacheDir())) return { removed: 0, bytes: 0, skipped: true, failed: [], skipReason: { state: 'missing-root', at: Date.now() } }
  // 追加一（2026-10-29，P0）：没有根标记就不是我们建过的缓存根，一律不清（CACHE 可以被指到任何目录）
  if (!isOurCacheRoot(cacheDir())) return { removed: 0, bytes: 0, skipped: true, noMark: true, failed: [], skipReason: { state: 'noMark', at: Date.now() } }
  // W-04（2026-10-28 阶段B-①）：有正在跑的转写/抽帧（任何子目录有 .lock）就不自动清，
  //   否则会删掉正在写的 asr/sheet 产物（转写白跑且无提示）。与 /cache/clear 同判据。
  // C1（0.4.8）：升级成三态。读不出来（EPERM/EACCES/…）是 unknown，不是「没有锁」——
  //   自动清一律不清、不给确认；手动清默认拒绝，只有显式 forceUnknown 才放行（见 /cache/clear）。
  // TTL 由这里算好传进去（lib 里的判据不读配置）
  const ls = lockState(cacheDir(), lockTtlMs(), { scopes: rootScopes(cacheDir(), 'auto-root') })
  const parallel = { staleLocks: ls.staleLocks, truncated: ls.truncated, truncatedDirs: ls.truncatedDirs }
  if (ls.state === 'locked') {
    return { removed: 0, bytes: 0, skipped: true, locked: true, failed: [], ...parallel,
      skipReason: { state: 'locked', at: Date.now(), lockPath: ls.lockPath, owner: ls.owner } }
  }
  if (ls.state === 'unknown') {
    return { removed: 0, bytes: 0, skipped: true, unknown: true, failed: [], ...parallel,
      skipReason: { state: 'unknown', at: Date.now(), reason: ls.reason, code: ls.code, path: ls.path } }
  }
  const { days, maxMb } = cfg
  const now = Date.now()
  const cutoff = now - days * 86400000
  const limit = maxMb * 1024 * 1024
  // local 批次候选枚举通道。
  //   walkEntries 到 frames/ 层过 dirIsProvablyOurs 全树判据——混入一个未登记文件整棵不递归，
  //   local 成员回收不能靠它兜。这里在它之外单独发现「符合 local 身份与布局」的候选，
  //   只发现、不授权：每个成员仍送 verdictOf 逐成员过 shaVerified/时间/锁/依赖判定。
  //   旧目录（无版本段）是未认证历史数据，不参与自动清理。
  const walkLocalBatchCandidates = (root) => {
    const out = []
    let dirs
    const frames = join(root, 'frames')
    try {
      // 固定拼出的 frames 层也要检查，直接 readdir 会跟随目录联接。
      if (!lstatSync(frames).isDirectory()) return out
      dirs = readdirSync(frames, { withFileTypes: true })
    } catch { return out }
    for (const d of dirs) {
      if (!d.isDirectory()) continue
      // 只认带版本段的新落点 `<tag>-<Ns>-v2`；旧版裸写目录 `<tag>-<Ns>/` 不在这里发现。
      if (!/-\d+s-v\d+$/.test(d.name)) continue
      const dir = join(frames, d.name)
      const mf = readManifest(dir)
      if (!mf || mf.ok !== true || !mf.tag || mf.step == null) continue // 身份：可信 manifest + tag
      let files
      try { files = readdirSync(dir, { withFileTypes: true }) } catch { continue }
      for (const f of files) {
        if (!f.isFile()) continue
        const p = join(dir, f.name)
        try {
          const st = lstatSync(p)
          out.push({ path: p, size: st.size, mtime: st.mtimeMs })
        } catch {}
      }
    }
    return out
  }
  // BV 批次成员发现通道：
  //   walkEntries 在 BV 目录混入无证文件（notes.txt / 同形无证帧）时过 isOwnedEntry →
  //   dirIsProvablyOurs 整棵 false、不递归，批次全部文件不进 entries，期限淘汰看不到。
  //   这里在它之外单独发现「带可信 manifest 的 BV 批次」，把批次目录内文件加进候选。
  //   只发现、不授权：每个文件仍送 verdictOf 过生产者成员规则（H2）与逐文件 sha256
  //   凭证/时间/锁判定；manifest/meta 由 PROVEN_FIXED_NAMES 保护，无证混入文件落
  //   batch-not-removable / batch-kept-member 保留并记入回执。与 local 通道同一形状。
  const walkBvBatchCandidates = (root) => {
    const out = []
    let bvs
    try { bvs = readdirSync(root, { withFileTypes: true }) } catch { return out }
    for (const b of bvs) {
      if (!b.isDirectory() || !/^BV[0-9A-Za-z]{10}(_|$)/i.test(b.name)) continue
      const frames = join(root, b.name, 'frames')
      let pns
      try {
        if (!lstatSync(frames).isDirectory()) continue
        pns = readdirSync(frames, { withFileTypes: true })
      } catch { continue }
      for (const pn of pns) {
        if (!pn.isDirectory()) continue
        const pnDir = join(frames, pn.name)
        let tags
        try { tags = readdirSync(pnDir, { withFileTypes: true }) } catch { continue }
        for (const tag of tags) {
          if (!tag.isDirectory()) continue
          const dir = join(pnDir, tag.name)
          const mf = readManifest(dir)
          if (!mf || mf.ok !== true || !Array.isArray(mf.files) || !mf.files.length ||
            !Number.isSafeInteger(mf.at) || mf.at <= 0) continue // 身份：可信 manifest 才算批次
          let files
          try { files = readdirSync(dir, { withFileTypes: true }) } catch { continue }
          for (const f of files) {
            if (!f.isFile()) continue
            const p = join(dir, f.name)
            try {
              const st = lstatSync(p)
              out.push({ path: p, size: st.size, mtime: st.mtimeMs })
            } catch {}
          }
        }
      }
    }
    return out
  }
  const entries = walkEntries(cacheDir())
  const seenPaths = new Set(entries.map((e) => e.path))
  for (const cand of walkLocalBatchCandidates(cacheDir())) {
    if (seenPaths.has(cand.path)) continue // 干净目录可能已被 walkEntries 收进，去重
    entries.push(cand)
    seenPaths.add(cand.path)
  }
  for (const cand of walkBvBatchCandidates(cacheDir())) {
    if (seenPaths.has(cand.path)) continue // 整棵可证的干净批次已由 walkEntries 收进，去重
    entries.push(cand)
    seenPaths.add(cand.path)
  }
  // C236b：自动清理跟 deleteMode 走，与手动清除 / clean --all 同一套策略。
  // 接批次成员级核验 ——
  //   有可信 manifest.json 的批次：按 manifest.at 算保留期、只删 verifyBatch.removable
  //   （凭证充分成员），未登记/无凭证成员原字节保留，manifest/meta 凭证先于成员摘出。
  //   生产帧批次的生成时间不可核时整批保留；非批次对象仍用自身 mtime。
  // 两处缺口一起改——
  //  ① 源依赖范围在删除前核实并带进第二轮；② 容量按实际移出量续挑，不预先截断。
  const failed = []
  const expired = []          // 过期项（mtime/at < cutoff），必删
  const fresh = []            // 未过期项，容量不足时按生成时间从旧到新作候选
  // 容量按「自动管理范围」计，不是全部候选条目：
  //   managedFixed     = 受管但不可删：时间不可核批次、凭证文件、被依赖保护的共享源。
  //   managedRemovable = 受管且可删：进了 expired/fresh 队列的成员。
  //   批次内混入物/未登记成员/无可靠绑定成员不计入任何受管账面——它们在 protectedNames 里
  //   继续报原因与实际占用，但不挤占正常缓存的容量预算（这正是 1540 实测的失真根因）。
  //   remainingOverLimit 报受管余超；判停用可消除超额 overflow，不靠 total 降到 limit。
  let managedFixed = 0
  let managedRemovable = 0
  // 2026-12-10（核对点 5）：期限分类与容量排序必须同源。有可信 manifest 的批次 born=manifest.at，
  //   容量候选若仍按文件 mtime 排，就会出现「期限按 at 判、淘汰顺序按 mtime」的口径混用。
  //   这里按 entry 记下实际采用的 born，排序时取同一份，不再各算各的。
  const bornOf = new Map()
  const protectedNames = []   // 件C：verifyBatch 判定要保留的成员（未登记/无凭证/锁）
  const protectedFrames = []  // A节返修：时间不可核的 BV 批次帧（提前声明，循环里就要 push）
  const batchVerdicts = []    // 件C：回执带出的批次级核验结果
  // 批次目录为 <BV 或 BV_标题>/frames/pN/<批次>，兼容根下 frames/pN/<批次>。
  const batchDirOf = (e) => {
    const parts = relative(cacheDir(), e.path).replace(/\\/g, '/').split('/')
    const frames = parts.indexOf('frames') // 目录标题也可能以 _frames 结尾。
    if (frames < 0 || !parts[frames + 1] || !parts[frames + 2]) return null
    // local 落在根下 frames/<tag>-<Ns>[-v2]/<文件>，目录定位保留新旧两种形状。
    if (frames === 0 && parts.length === 3 && /-\d+s(?:-v\d+)?$/.test(parts[1])) {
      return join(cacheDir(), ...parts.slice(0, 2))
    }
    return join(cacheDir(), ...parts.slice(0, frames + 3))
  }
  // local 批次路径判据：与 batchDirOf 的 local 分支同一形状，独立成函数供 verdictOf 复用。
  //   不动 isRealBvBatchEntry 那条 BV 正则——local 走不进 BV 的整批保留分支是设计意图。
  // 版本段 `-v2` 与 batchDirOf 的 local 分支同一形状。
  const isLocalBatchEntry = (e) => /^frames\/[^/]+-\d+s(?:-v\d+)?\/[^/]+$/.test(
    relative(cacheDir(), e.path).replace(/\\/g, '/'))
  // 真实 BV 帧批次路径
  //   cache/<BV>/frames/pN/<tag>/<file> 内，拿不到可信 manifest（时间不可核/核验失败）
  //   的帧不得落回逐文件期限队列或容量删除队列——按 1021「时间不可核保留并说明」整批保留。
  //   local 目录（frames/<tag>-<Ns>/）、顶层杂项、无 BV 归属的散帧都匹配不上这条精确形状，
  //   继续走原策略，不为它们开免死牌。
  // 目录名口径与 lib/work-unit.mjs 的 BV_DIR_RE / cache-own.mjs 的 isOwnBvDir 一致：
  //   BV id 后可带 `_标题`（look.mjs:2921 确认旧 BV_标题 目录原地复用），帧名仍是纯 BV id。
  const isRealBvBatchEntry = (e) => /^BV[0-9A-Za-z]{10}(?:_[^/]*)?\/frames\/[^/]+\/[^/]+\/[^/]+$/.test(
    relative(cacheDir(), e.path).replace(/\\/g, '/'))
  const batchCache = new Map()
  // 1708：时间不可核批次的归属依据缓存。只认原始写入凭证 ledgerFilesOf().shaVerified
  //   （登记名 + 目录绑定 + 字节数 + sha256 全核过），与 verifyBatch 的 hasProof 同源；
  //   不看文件名、不看 mtime、不看残留 meta。同一批次只读一次 meta.json。
  const unknownOwnedCache = new Map()
  const unknownOwnedOf = (dir) => {
    if (!dir) return new Set()
    if (unknownOwnedCache.has(dir)) return unknownOwnedCache.get(dir)
    let owned = new Set()
    try { owned = ledgerFilesOf(dir)?.shaVerified || new Set() } catch {}
    unknownOwnedCache.set(dir, owned)
    return owned
  }
  // 按 manifest 登记名单推断生产者成员规则，不再一律默认 frameMembers('bv')：
  //   peek 批次登记名全为 peek-<NN>.jpg；at 批次全为 f_<m>m<ss>s.jpg（时刻集合来自 manifest.times）。
  //   判据只取 manifest.files / manifest.times 这两份绑定凭证，目录名与单个帧名只提供发现线索、
  //   不参与授权——伪造 manifest 但没有 boundFiles 真 sha256 仍过不了 verifyBatch 的逐成员凭证闸。
  const producerMembersOf = (mf) => {
    const files = Array.isArray(mf?.files) ? mf.files.filter((n) => typeof n === 'string') : []
    if (!files.length) return null
    if (files.every((n) => /^peek-\d+\.jpg$/i.test(n))) return () => frameMembers('peek')
    if (files.every((n) => /^f_\d+m\d+s\.jpg$/i.test(n)) && Array.isArray(mf.times) && mf.times.length) {
      return () => frameMembers('at', { times: mf.times })
    }
    return null // 标准 BV 帧及其他生产者：保持现行为（verifyBatch 默认 frameMembers('bv')）
  }
  const verdictOf = (dir, e) => {
    if (!dir) return null
    if (batchCache.has(dir)) return batchCache.get(dir)
    const mf = readManifest(dir)
    // at 是写清单时的 Unix 毫秒；用同一轮的 now 核时间资格和保留期。
    const trusted = mf && mf.ok === true && Array.isArray(mf.files) && mf.files.length > 0 &&
      Number.isSafeInteger(mf.at) && mf.at > 0 && mf.at <= now
    let v = null
    if (trusted) {
      const bv = mf.bv || (mf.files.find((n) => /^BV[0-9A-Za-z]+/i.test(String(n))) || '').match(/^(BV[0-9A-Za-z]+)/i)?.[1]
      if (bv) {
        try {
          const membersOf = producerMembersOf(mf)
          v = verifyBatch(dir, {
            bv,
            ...(membersOf ? { membersOf } : {}),
            readManifest: () => mf,
            ledgerFilesOf: (d) => ledgerFilesOf(d),
            lockVerdict: () => ls,
          })
        } catch {}
      } else if (e && isLocalBatchEntry(e) && mf.tag) {
        // local 批次 manifest 只写 tag 不写 bv，
        //   推不出 bv 不代表没成员判据——注入 local 识别器（与写侧 frameMembers 同一份），
        //   占位 bv 只过硬约束、不参与成员推导、不写任何持久化状态。
        //   这样 local 帧走和 BV 同一套 verifyBatch 成员级闸：登记+sha256 凭证充分才 removable。
        try {
          const localMembers = frameMembers('local', { tag: mf.tag })
          v = verifyBatch(dir, {
            bv: '__local__',
            readManifest: () => mf,
            membersOf: () => localMembers,
            ledgerFilesOf: (d) => ledgerFilesOf(d),
            lockVerdict: () => ls,
          })
        } catch {}
      }
    }
    // 真实 BV 批次路径 或 local 批次路径内、无可信清单 → 时间未知，整批保留并报原因，
    // 不落回 mtime/容量队列（fef3928 曾在此退化成按 mtime 删帧，与 1021 相反）。
    // local 自己一条判定，不改 BV 的精确正则（别动 isRealBvBatchEntry）。
    if (!v && e && (isRealBvBatchEntry(e) || isLocalBatchEntry(e))) {
      v = { manifestAt: null, removable: [], keep: [], unregistered: [], unproven: [],
        missing: [], keptNoEvidence: [], unknownBatch: true }
    }
    batchCache.set(dir, v)
    return v
  }
  // 1610：pnOf 与共享源核实提前到分类循环之前——分类时要按「受管不可删」把源计入账面，
  //   不能在下面算完 total 才发现源身份。核实必须在删除前做（帧还在时 sourceHasProvenBatchSibling 才认得出）。
  const pnOf = (e) => {
    const rel = relative(cacheDir(), e.path).replace(/\\/g, '/')
    const m = /^(.*\/)?frames\/([^/]+)\//.exec(rel)
    if (!m) return null
    const pnDir = join(cacheDir(), m[1] || '', 'frames', m[2])
    return { pnDir, rel }
  }
  const sharedSourceRels = new Set()       // proven / legacy：认得出的共享源，照旧走受管 + 第二轮删判定
  const sourceStateByRel = new Map()        // rel -> 四态，供 mismatch/unproven 拦截与回执查证
  const isSharedSource = (e) => {
    const p = pnOf(e)
    return p && sharedSourceRels.has(p.rel) ? p : null
  }
  const scopeOf = new Map()   // pnDir -> scope
  for (const e of entries) {
    const p = pnOf(e)
    if (!p) continue
    if (p.rel.endsWith('/source.mp4')) {
      // 1713 源专项 / 1823 边界：四态共用同一份身份依据（pN 目录 meta.json.writes）。
      //   proven   = 本插件真写入且版本吻合 → 认得出，帧清空/重启都仍计入受管；
      //   legacy   = 无版本记录但兄弟批次仍可证 → 旧证沿用，判据一点不改；
      //   mismatch = 有记录但失配（同名换源）→ 不认领，禁止回退兄弟帧名；
      //   unproven = 无记录也无兄弟背书（缺证孤立源）→ 保留、占盘、不进预算、不删。
      // 只在「认不认得出」分叉；删不删的条件（依赖 + 自身到期/容量）完全沿用第二轮原逻辑。
      const st = sourceProvenState(p.pnDir, 1)
      sourceStateByRel.set(p.rel, st)
      if (st === 'proven' || st === 'legacy') sharedSourceRels.add(p.rel)
    }
    if (!scopeOf.has(p.pnDir)) scopeOf.set(p.pnDir, probeSharedSourceDependencies(p.pnDir, cutoff))
  }
  for (const e of entries) {
    const bdir = batchDirOf(e)
    // 1713/1823：mismatch（同名换源失配）/ unproven（缺证孤立源）——一律不认领为已证源。
    //   保留、报实际占用（protectedNames → protectedBatchBytes），但不进 managedFixed
    //   （不冒充受管预算、不报受管余超），也不进 expired/fresh 队列（不删）。
    //   mismatch 一票否决：即便兄弟批次还有帧名，也不许回退认领这份替换件。
    const sp = pnOf(e)
    if (sp && sp.rel.endsWith('/source.mp4') && !sharedSourceRels.has(sp.rel)) {
      const st = sourceStateByRel.get(sp.rel)
      if (st === 'mismatch' || st === 'unproven') {
        protectedNames.push({ name: relative(cacheDir(), e.path), why: `source-${st}-retained` })
        continue
      }
    }
    // 1610：共享源计入受管但不可删的账面——它是依赖方，判停不能靠它的字节（源被保护时删不掉）。
    //   仍进 expired/fresh 队列供第二轮按依赖+自身资格判定是否移出。
    if (isSharedSource(e)) {
      managedFixed += e.size
      bornOf.set(e, e.mtime)
      if (e.mtime < cutoff) expired.push(e)
      else fresh.push(e)
      continue
    }
    const v = verdictOf(bdir, e)
    // 1713 源专项：frames/pN 直属的固定名凭证文件（meta.json 等，含 writes 版本凭据）。
    //   batchDirOf 把它们误当「批次目录」（parts.slice 截到文件名本身）→ verdictOf 读不到
    //   manifest → v=null → 掉到下面 1852 当普通可删项、按 mtime 删。凭据是归属判定的根，
    //   1713「凭证新旧/进程重启都不改变」要求它永不删。只认 pN 直属一级（frames/pN/<basename>）：
    //   批次内帧（frames/pN/<tag>/<file>）与顶层 <BV>/meta.json 都不匹配，判据不受影响。
    const pnCred = pnOf(e)
    if (pnCred && PROVEN_FIXED_NAMES.has(basename(pnCred.rel)) &&
        /^frames\/[^/]+\/[^/]+$/.test(pnCred.rel.slice(pnCred.rel.lastIndexOf('frames/')))) {
      managedFixed += e.size
      continue
    }
    let born = e.mtime
    if (v && Number.isFinite(v.manifestAt)) born = v.manifestAt
    if (v && v.unknownBatch) {
      // 时间不可核的真实 BV/local 帧批次：整批保留并报原因，不落期限队列，也不落容量候选队列。
      // 凭证文件（meta.json 等）本就不在删除队列，不必记 protectedNames。
      if (bdir && batchVerdicts.length < 32 && !batchVerdicts.some((x) => x.dir === relative(cacheDir(), bdir))) {
        batchVerdicts.push({ dir: relative(cacheDir(), bdir), unknownBatch: true,
          why: 'time-unverifiable-batch-retained', removable: [], keep: [],
          unregistered: [], unproven: [], missing: [], keptNoEvidence: [] })
      }
      const base = basename(relative(cacheDir(), e.path))
      if (!PROVEN_FIXED_NAMES.has(base)) {
        protectedNames.push({ name: relative(cacheDir(), e.path), why: 'time-unverifiable-batch-retained' })
        protectedFrames.push(relative(cacheDir(), e.path))
      }
      // 1708：归属与时间分开判。时间不可核只决定「不可删、报原因」，不等于整批都有归属。
      //   只有受管凭证文件与原始写入凭证核过的成员（ledger shaVerified）才计入预算；
      //   混入物（notes.txt）、未登记假帧名、只靠名字/残留 meta 的项排除，不挤正常缓存。
      if (PROVEN_FIXED_NAMES.has(base) || unknownOwnedOf(bdir).has(base)) managedFixed += e.size
      continue
    }
    if (v) {
      // 注意：v 到这里只可能是「有可信 manifest」的核验结果（verdictOf 已核）；
      // 无 manifest 的真实 BV 批次帧在上面 unknownBatch 分支已整批保留并 continue，不会走到这里。
      const dir = bdir
      // 批次级核验结果对每个批次只记一次，且必须在任何 continue 之前——
      // 否则该批只有 keep/凭证成员时（未登记帧被夹入），verdict 永远不进回执，
      // keptNoEvidence 恒为 0、回执看不到「为何保留未删成员」（应报原因与占用）。
      if (dir && batchVerdicts.length < 32 && !batchVerdicts.some((x) => x.dir === relative(cacheDir(), dir))) {
        batchVerdicts.push({ dir: relative(cacheDir(), dir), removable: v.removable, keep: v.keep,
          unregistered: v.unregisteredMembers, unproven: v.unprovenMembers,
          missing: v.missing, keptNoEvidence: v.keptNoEvidence })
      }
      const base = basename(relative(cacheDir(), e.path))
      if (PROVEN_FIXED_NAMES.has(base)) { managedFixed += e.size; continue } // 凭证文件计入受管、永不删
      if (v.keep.includes(base)) {
        // 1610：未登记/无可靠绑定成员——报原因与占用，但不计入受管预算（不挤正常缓存）。
        protectedNames.push({ name: relative(cacheDir(), e.path), why: 'batch-kept-member' })
        continue
      }
      if (!v.removable.includes(base)) {
        // 1610：混入物（notes.txt 等）——同上，只报不算。
        protectedNames.push({ name: relative(cacheDir(), e.path), why: 'batch-not-removable' })
        continue
      }
    }
    // 到这里是批次可删成员或非批次对象：计入受管且可删。
    managedRemovable += e.size
    bornOf.set(e, born)
    if (born < cutoff) expired.push(e)
    else fresh.push(e)
  }
  const toEntry = (e) => ({ path: e.path, name: relative(cacheDir(), e.path),
    rel: relative(cacheDir(), e.path).replace(/\\/g, '/'), files: 1, bytes: e.size })
  // 候选队列：过期项无条件删；容量不足时再按实际生成时间（born=有可信 manifest 者用 at，
  //   否则 mtime）从旧到新追加未过期候选（不预截断到阈值）。核对点 5：期限与容量同源。
  // fresh 必须排序：容量按「最旧优先」淘汰，walkEntries 的 readdir 顺序不保证时间序。
  // 1610：容量口径改成受管总量——受管可删（managedRemovable）+ 受管不可删（managedFixed）。
  //   批次混入物/未登记/无凭证成员既不在队列也不在这里，只以 protectedBatchBytes 报实际占用。
  //   共享源在分类循环里计入 managedFixed（受管不可删）：进队列供第二轮判，但不产生可消除超额。
  //   remainingOverLimit 报「受管余超」= managedTotal - limit，被保护的源不会被移出、留在账上。
  // 一份受管总量、一套判停：overflow = max(0, total-limit)，每次移出与 total 同扣，
  //   正值判断与 total>limit 完全等价，不另设 managedFixed>=limit 的整体停清分支。
  //   fresh 只在 overflow>0 时入队；移出一段减一段，减到 0 即停（达标即停）。
  let total = managedFixed + managedRemovable   // 受管总量，用于 remainingOverLimit 与队列准入
  // 混入物/未登记/无凭证成员不计入 total，不会虚高挤掉正常帧；受管不可删项（保护源、
  //   时间不可核批次）照实计入，remainingOverLimit 如实报受管余超，与 protectedBytes 分口径。
  let overflow = Math.max(0, total - limit)
  fresh.sort((a, b) => (bornOf.get(a) ?? a.mtime) - (bornOf.get(b) ?? b.mtime))
  const capStart = expired.length   // 队列前段=过期项（必删），后段=容量候选（受 overflow 停）
  const queue = [...expired]
  if (overflow > 0) queue.push(...fresh)

  let removed = 0
  let bytes = 0
  let protectedBytes = 0
  const protectedSources = []
  const changed = []
  let directFiles = 0
  let recycledFiles = 0
  const overflowTotal = { count: 0, bytes: 0 }
  const doDelete = (e) => {
    const r = deletePaths([toEntry(e)], { mode: cfg.deleteMode, root: cacheDir() })
    removed += r.removed; bytes += r.bytes
    directFiles += r.direct.length
    recycledFiles += r.recycled.length
    for (const name of r.gone) changed.push({ kind: 'changed', name, why: '处置前已消失' })
    for (const f of r.failed) failed.push(f)
    overflowTotal.count += r.overflow.count || 0
    overflowTotal.bytes += r.overflow.bytes || 0
    // 1610：受管账面与可消除超额都按实际移出扣减（回收站跳过没删成的，bytes 不减、账面不变）。
    total -= r.bytes
    overflow -= r.bytes
  }
  // 第一轮：只处理非源文件。帧一律按自身 mtime 淘汰（expired 必删、fresh 仅在容量不足时
  //   作候选），不再因所属 pN 有新鲜 meta 就整组豁免——新鲜成员只代表有依赖，不构成帧的免死牌。
  //   源一律跳过——必须在批次帧删完之后，第二轮按处置前范围 + 删后实际残留 + 源自身资格判能否放源。
  for (let i = 0; i < queue.length; i++) {
    // 1610：达标即停按 overflow（可消除超额）而非 total——受管账面含不可删项时 total 降不到
    //   limit，旧判停会把 fresh 全删。overflow 由实际移出扣减，减到 0 就停。
    if (i >= capStart && overflow <= 0) break
    const e = queue[i]
    if (isSharedSource(e)) continue    // 源留到第二轮统一判定
    doDelete(e)
  }
  // 第二轮：共享源按三件事合判，全部满足才删——
  //   ① 依赖范围删后已清空（sharedSourceProtected 带处置前 scope 判 identity/活锁/读失败）；
  //   ② 源自身已过期（mtime < cutoff），或仍需靠它回收容量（它在容量候选段且总量仍超限）；
  //   ③ 未被第一轮保护过（seenSources 去重）。
  // 关键：不能只靠 sharedSourceProtected——批次删空后它对「源新鲜」样本也会说 free，
  //   但源自身未过期就不是淘汰对象，不能被容量或依赖判定误伤（组合4）。
  const seenSources = new Set()
  const capStartIdx = capStart
  for (let i = 0; i < queue.length; i++) {
    const e = queue[i]
    const s = isSharedSource(e)
    if (!s || seenSources.has(s.rel)) continue
    seenSources.add(s.rel)
    const verdict = sharedSourceProtected(s.pnDir, scopeOf.get(s.pnDir), cutoff)
    if (verdict.protected) {
      protectedBytes += verdict.bytes
      protectedSources.push({ name: s.rel, why: verdict.why, bytes: verdict.bytes })
      continue
    }
    // ② 源自身资格：过期项(i<capStart)必删；未过期项只在容量候选段且总量仍超限时删。
    const selfExpired = i < capStartIdx
    // 1610：源为容量而删看 overflow（仍有可消除超额），不看 total（含不可删项会虚高）。
    const neededForCapacity = i >= capStartIdx && overflow > 0
    if (!selfExpired && !neededForCapacity) {
      protectedBytes += e.size
      protectedSources.push({ name: s.rel, why: 'fresh-kept', bytes: e.size })
      continue
    }
    doDelete(e)                        // 删完按实际移出量更新总量
  }
  // 放不进回收站的重要文件跳过不删，绝不静默降级成直删；面板标黄一行报数。
  lastSkippedOverflow = overflowTotal.count ? overflowTotal : null
  lastSkippedOverflowSource = overflowTotal.count ? 'auto' : null
  // 清单 1-7：只删文件会留一堆空目录；删完后自底向上清白名单内空目录
  pruneEmptyDirs(cacheDir())
  lastCleanAt = Date.now()
  if (removed) invalidateCacheStat()
  // protectedBytes（因依赖保护保留）与实际剩余超额是不同口径，分开报，不合并。
  const remainingOverLimit = Math.max(0, total - limit)
  // 件C：回执带出批次级核验结果，供面板/判据查证（未登记/无凭证成员为何保留、占用多少）。
  const keptNoEvidence = batchVerdicts.reduce((n, v) => n + (v.keptNoEvidence?.length || 0), 0)
  const protectedBatchBytes = protectedNames.reduce((n, p) => {
    const e = entries.find((x) => relative(cacheDir(), x.path) === p.name)
    return n + (e?.size || 0)
  }, 0)
  // 1713 源专项：四态只读快照随回执带出，供面板/判据查证「认得出/失配/无证」各自为何。
  const sourceStates = [...sourceStateByRel].map(([rel, state]) => ({ rel, state }))
  const receipt = cleanupReceipt({ bytes, failed, directFiles, recycledFiles, overflow: overflowTotal, skipped: changed,
    remainingOverLimit, protectedBytes, protectedSources, protectedBatchBytes, protectedNames, sourceStates }, { removedFiles: removed })
  return { removed, bytes, failed, skippedOverflow: lastSkippedOverflow, deleteMode: cfg.deleteMode, receipt,
    protectedBytes, protectedSources, protectedFrames, remainingOverLimit,
    batchVerdicts, protectedNames, keptNoEvidence, protectedBatchBytes, sourceStates, ...parallel }
}

/** 清理后把插件自己名下（白名单 / BV_*）的空目录也删掉，根目录本身与别人的目录不动。 */
function pruneEmptyDirs(root) {
  // 追加一：不是我们的根，连空目录也别清（clean 会在任何目录里找 frames/asr）
  if (!isOurCacheRoot(root)) return
  const dirs = []
  const collect = (d) => {
    let list = []
    try {
      list = readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of list) {
      if (!e.isDirectory()) continue
      const p = join(d, e.name)
      if (isOwnedEntry(root, p)) {
        collect(p)
        dirs.push(p)
      }
    }
  }
  collect(root)
  for (const d of dirs.reverse()) {
    try {
      rmdirSync(d) // 只删空目录；非空 / 权限问题抛错被吞
    } catch {}
  }
}

/**
 * 取消绝对路径遮罩，面板显示完整路径。
 * 原来按「14-8」把 /status 里的本机绝对路径遮成 `…\basename`，理由是「别把本机路径吐给面板」。
 * 现在这个理由不成立：`/api/bili-watch` 的每个请求（**含 GET /status**）在进路由分支之前
 * 都先过 `sameOriginBlocked(req)`，而它的第一条判据就是 `socket.remoteAddress` 必须是回环——
 * 非本机请求拿不到 /status，遮罩挡的是「本来就读不到的人」。
 * 保留函数（11 处调用点不改名）但退化成直通，方便以后真要遮时只改这一处。
 * 承重墙：verify C5 有行为断言盯着那条回环判据，C14 盯着「闸在路由分支之前」。
 */
function maskAbs(p) {
  return String(p || '')
}

// 14-17：yt-dlp 版本号。depRows 每 8 秒被 /status 轮询一次，版本按文件 size+mtime 缓存，
// 只有真换了二进制才重新 spawn 一次 --version。
let ytdlpVerCache = { key: '', ver: '' }
let _ytdlpVerPromise = null
let _ytdlpVerPromiseKey = ''
let _ytdlpVerPromiseFresh = false
let _ytdlpVerSeq = 0
function invalidateYtdlpVersion() {
  ytdlpVerCache = { key: '', ver: '' }
  _ytdlpVerPromise = null
  _ytdlpVerPromiseKey = ''
  _ytdlpVerPromiseFresh = false
  _ytdlpVerSeq++
}
/** 2026-11-06 面板首屏：改异步 + 在飞 Promise 复用。
 *  键 size:mtimeMs 的缓存在同步时代天然串行、没有竞态；改异步后 4 个并发会同时未命中，
 *  不复用在飞就会同时起 4 个 yt-dlp（单次 1.4 s），比改之前更慢。
 *  execFileP 失败（超时 / ENOENT / 非零退出）一律回空字符串，让 deps 行显示成「没找到」，
 *  绝不把 {ok:false,...} 或 Promise 拼进 detail。
 *  第二阶段：fresh 越过缓存与在飞旧探测；同键并发合并；旧探测晚到不写回新结果（seq 判据）。 */
async function ytdlpVersion(opts = {}) {
  const fresh = opts.fresh === true
  const ytdlp = join(DEPS, isWin() ? 'yt-dlp.exe' : 'yt-dlp')
  if (!existsSync(ytdlp)) return ''
  let key = ''
  try {
    const st = statSync(ytdlp)
    key = `${ytdlp}|${st.size}:${st.mtimeMs}`
  } catch { return '' }
  if (!fresh && ytdlpVerCache.key === key) return ytdlpVerCache.ver
  if (_ytdlpVerPromise && _ytdlpVerPromiseKey === key && (!fresh || _ytdlpVerPromiseFresh)) return _ytdlpVerPromise
  const seq = ++_ytdlpVerSeq
  // 2026-11-07：与 resolveFfmpeg 同形 —— 只清自己那一轮，别让先完成的旧探测抹掉新一轮的在飞记录
  const p = (async () => {
    const r = await execFileP(ytdlp, ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    const ver = r.ok ? String(r.stdout || '').trim().split(/\s+/)[0] : ''
    if (seq === _ytdlpVerSeq) ytdlpVerCache = { key, ver }
    return ver
  })().finally(() => {
    if (_ytdlpVerPromise === p) { _ytdlpVerPromise = null; _ytdlpVerPromiseKey = ''; _ytdlpVerPromiseFresh = false }
  })
  _ytdlpVerPromise = p
  _ytdlpVerPromiseKey = key
  _ytdlpVerPromiseFresh = fresh
  return p
}

// GPU 状态。三个问题分开答，别混成一个布尔：
//   deviceCount——有没有 NVIDIA 卡（nvidia-smi -L 的行数）
//   dllReady——cuBLAS 运行库能不能真加载（不看 pip 包名，真跑一次加载）。
//     Windows 是 ctypes.WinDLL("cublas64_12.dll")，Linux 是先 RTLD_GLOBAL 预载
//     nvidia/*/lib 再 CDLL("libcublas.so.12") —— 两边都下沉到 _bili-asr.py --probe-gpu，
//     这里只读退出码，不分平台写第二份判据（issue #5）。
//   cudaLibs——venv 里有没有 nvidia 包（只作说明，不作 ok 判据）
// 探测要跑两个子进程，/status 每 8 秒轮询一次，所以缓存 5 分钟；删完 GPU 运行库后 resetGpuCache() 立刻作废。
// 原来 probeGpu 是同步 execFileSync，缓存失效那一次会堵住事件循环，
//   而面板 8 秒轮询 + 用户手点刷新很容易同时来两个 /status。改成异步 + 模块级 in-flight Promise：
//   在飞期间所有调用复用同一个 Promise，探测完清空，缓存照旧 5 分钟。
// 面板说运行库未装、手动跑同一个探测却 rc=0：
//   ① 3 秒超时 → 10 秒。探测有 5 分钟缓存，单次慢点没代价；机器忙时 3 秒偏紧，一超时就被当成「没装」。
//   ② 原来 stdio:'ignore' 把子进程输出全丢了，失败时只剩一句笼统的「加载失败」——真因（超时被 kill /
//      退出码 / stderr）看不到。现在统一 encoding:'utf8' 收输出，失败时把真因拼进 note。
//   ③ 只有「结论确定」才写缓存：一次抖动现在会锁死 5 分钟假状态，改成异常/超时只本次返回、下次重探。
const GPU_PROBE_TIMEOUT_MS = 10000
const GPU_CACHE_MS = 5 * 60 * 1000
let _gpuCache = { at: 0, val: null }
let _probePromise = null
// ④（2026-10-30，按 lifecycle 复核补的）：reset 之后，在飞那次探测的结果必须作废。
//   原来 resetGpuCache() 只把 _probePromise 置 null，旧 Promise 完成时照样 .then 写 _gpuCache——
//   用户在面板点了「重置」（比如刚装完 GPU 运行库），旧探测（基于旧环境）落地会把新结论盖掉，
//   而且盖完又有 5 分钟缓存。序号就是「这次结果还算不算数」的凭据。
let _gpuSeq = 0
let _gpuProbeFresh = false
function resetGpuCache() {
  _gpuCache = { at: 0, val: null }
  _probePromise = null
  _gpuProbeFresh = false
  _gpuSeq++
}
/**
 * ③ 只有「结论确定」才进缓存：一次抖动/超时就把假状态锁死 5 分钟，用户会盯着面板上的错结论。
 *   抽成纯函数是为了能被 verify.mjs 真跑（喂「确定 / 不确定 / 异常」三种结果，看缓存到底变不变）。
 *   res 形状：{ val, confident }；confident!==true 或异常(null) → 原样返回旧缓存，本次结论只用不记。
 */
function nextGpuCache(cache, res, now = Date.now()) {
  if (!res || res.confident !== true || !res.val) return cache
  return { at: now, val: res.val }
}
/** 这次 /status 要不要直接吃 5 分钟的 GPU 缓存。
 *  2026-11-03 自审：原来没有这个判断，注释还写着「刷新路径已经改成 resetGpuCache()」——
 *  实际上 resetGpuCache 只在删依赖后调用，**手点刷新根本不跳缓存**，用户刚装完运行库
 *  点刷新，最多还要看 5 分钟的红点。抽成纯函数是为了能真跑断言（C148）。 */
function gpuCacheHit(cache, now, ttl, fresh) {
  if (fresh) return false
  if (!cache || !cache.val) return false
  return now - cache.at < ttl
}

function gpuStatus(fresh) {
  // fresh 只由面板手点「刷新」传（/status?fresh=1）；8 秒轮询永远不带，否则每轮都起两个子进程。
  if (gpuCacheHit(_gpuCache, Date.now(), GPU_CACHE_MS, fresh)) return Promise.resolve(_gpuCache.val)
  // 第二阶段：在飞合并要区分 fresh —— fresh 请求不能被旧的非 fresh 探测挡住（那是旧观察），
  //   但同一轮 fresh 并发（四并发刷新）应复用同一个在飞 fresh 探测；非 fresh 可复用任意在飞探测。
  if (_probePromise && (!fresh || _gpuProbeFresh)) return _probePromise
  const mySeq = ++_gpuSeq
  // 2026-11-07：与另外两处同形 —— resetGpuCache() 会置 null 并起新一轮，
  //   旧一轮先完成时不许清掉新一轮的在飞记录
  const p = probeGpu()
    // ③ 只有「结论确定」才进缓存；不确定（超时/异常）只本次返回，下次重探
    // ④ 期间被 resetGpuCache() 作废过（序号变了）→ 这是过期观察，不写缓存
    .then((res) => { if (mySeq === _gpuSeq) _gpuCache = nextGpuCache(_gpuCache, res); return res.val })
    .catch((e) => {
      // 探测本身抛异常 → 同样不写缓存（否则一次崩溃锁死 5 分钟假状态）
      const obs = {
        platformSupported: cudaRuntimeSupported(),
        smiState: cudaRuntimeSupported() ? 'error' : 'skipped',
        deviceCount: 0, dllReady: false,
        dllState: cudaRuntimeSupported() ? 'untrusted' : 'skipped',
        cudaLibs: false, noCard: false, unknown: false,
        note: `GPU 探测异常，无法确认显卡/运行库状态（${String(e?.message ?? e).slice(0, 120)}）`,
      }
      obs.state = classifyCudaState(obs)
      obs.unknown = obs.state === CUDA_STATES.UNKNOWN
      return obs
    })
    .finally(() => { if (_probePromise === p) { _probePromise = null; _gpuProbeFresh = false } })
  _probePromise = p
  _gpuProbeFresh = Boolean(fresh)
  return p
}
/** execFile 的 Promise 版：不 reject，统一回 {ok, stdout, err}，省得每处都 try。 */
function execFileP(file, args, opts) {
  return new Promise((resolveP) => {
    try {
      execFile(file, args, opts, (err, stdout) => resolveP({ ok: !err, stdout: String(stdout ?? ''), err }))
    } catch (e) {
      resolveP({ ok: false, stdout: '', err: e })
    }
  })
}
/** ② 把子进程失败的真因说清楚：超时被 kill / 退出码 / stderr 末段。别只剩一句「加载失败」。 */
function probeWhy(r, timeoutMs = GPU_PROBE_TIMEOUT_MS) {
  const e = r?.err
  if (!e) return '没有返回'
  if (e.killed) return `超时 ${timeoutMs}ms 被中止（killed=true）`
  const out = []
  if (e.code != null) out.push(`code=${e.code}`)
  if (e.signal) out.push(`signal=${e.signal}`)
  const se = String(e.stderr ?? '').replace(/\s+/g, ' ').trim()
  const so = String(r.stdout ?? '').replace(/\s+/g, ' ').trim()
  const tail = (se || so).slice(-120)
  if (tail) out.push(tail)
  return out.length ? out.join(' ') : String(e.message ?? e).slice(0, 120)
}
/** nvidia-smi 的候选路径：先裸名（走 PATH），再试绝对路径。
 *  2026-11-03 自审（issue #10 问题 1 的回归）：ENOENT 只说明「PATH 里找不到这个命令」，
 *  不等于「机器上没有卡」。宿主进程的 PATH 被裁剪（打包分发、启动器只给最小环境、
 *  安全加固脚本把 System32 摘掉）时，有卡的机器也会 ENOENT —— 原来的早退会把这种机器
 *  判成「本机无 NVIDIA 显卡」，既谎报事实，又把「一键下载」按钮灰掉，比修之前更糟
 *  （修之前至少还会继续探 venv 里的 nvidia 包，有库就能显示绿）。
 *  绝对路径兜底一次 existsSync 的成本，换掉一整类误判。 */
function nvidiaSmiCands() {
  const out = ['nvidia-smi']
  if (isWin()) {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    out.push(join(root, 'System32', 'nvidia-smi.exe'))
  } else {
    out.push('/usr/bin/nvidia-smi', '/usr/local/nvidia/bin/nvidia-smi')
  }
  return out
}

async function probeNvidiaSmi() {
  let last = { ok: false, stdout: '', err: { code: 'ENOENT' } }
  for (const cand of nvidiaSmiCands()) {
    const r = await execFileP(cand, ['-L'], { timeout: GPU_PROBE_TIMEOUT_MS, encoding: 'utf8', windowsHide: true })
    if (r.ok) return r
    last = r
    // 只有「这个候选不存在」才值得换下一个路径。超时/权限/驱动报错是确定的观察，
    //   换个路径重试只会把 8 秒轮询拖成两三倍超时。
    if (r.err?.code !== 'ENOENT') return r
  }
  return last
}

/** ASR 环境里 pip 装的 nvidia 运行库占多少字节（0 = 没装）。
 *  抽成函数有两个用处：depRows 用它算可删体积，probeGpu 用它区分「没卡」与「smi 被藏了」。
 *  刻意不跑 python（只 walk 目录），所以随便调都不会阻塞事件循环。 */
function cudaLibsBytes() {
  try {
    const py = venvAsr().find((p) => existsSync(p)) || ''
    if (!py) return 0
    const venvRoot = dirname(dirname(py))
    // 2026-10-31（issue #5 同族）：原来只认 Windows 布局 <venv>\Lib\site-packages，
    //   Linux 的 site-packages 在 <venv>/lib/pythonX.Y/site-packages，这里原来恒 0。
    if (isWin()) return dirStat(join(venvRoot, 'Lib', 'site-packages', 'nvidia')).bytes
    const libDir = join(venvRoot, 'lib')
    if (!existsSync(libDir)) return 0
    let total = 0
    for (const e of readdirSync(libDir)) {
      if (!e.startsWith('python')) continue
      total += dirStat(join(libDir, e, 'site-packages', 'nvidia')).bytes
    }
    return total
  } catch { return 0 }
}

async function probeGpu() {
  // 平台判定优先：macOS 整体不适用（含 Apple Silicon 与宿主架构转译场景），
  //   不跑 nvidia-smi / Python 探测，也不影响 CPU、ASR 或其他依赖。
  if (!cudaRuntimeSupported()) {
    return {
      val: {
        platformSupported: false, smiState: 'skipped', deviceCount: 0,
        dllReady: false, dllState: 'skipped', cudaLibs: false,
        noCard: false, unknown: false, state: CUDA_STATES.NOT_APPLICABLE,
        note: 'macOS 不支持本插件的 CUDA 运行库安装途径；ASR 使用 CPU，其他依赖不受影响',
      },
      confident: true,
    }
  }
  const notes = []
  let confident = true // 探测过程没被超时/异常打断，结论可信 → 才允许写缓存
  let deviceCount = 0
  let smiState = 'ok'
  let dllState = 'not_run'
  let cudaLibsFound = false
  const smi = await probeNvidiaSmi()
  if (smi.ok) {
    deviceCount = smi.stdout.split('\n').filter((l) => /^\s*GPU\s+\d+:/.test(l)).length
    if (deviceCount === 0) notes.push('nvidia-smi 没有列出 NVIDIA 显卡')
  } else if (smi.err?.code === 'ENOENT') {
    // 所有候选路径都没有 nvidia-smi。这仍然不等于「没有卡」：
    //   PATH 被裁剪、System32 被移出搜索路径、驱动装在非标准位置，都会得到 ENOENT。
    //   不把它当物理无卡证明：没有运行库时记「未检出」；已有运行库时继续探加载能力。
    smiState = 'missing'
    const libs = cudaLibsBytes()
    if (libs > 0) {
      cudaLibsFound = true
      notes.push(`找不到 nvidia-smi（PATH 与常见绝对路径都没有），但 venv 里已有运行库 ${Math.round(libs / 1048576)} MiB；无法确认显卡，已按 CPU 处理`)
    } else {
      const obs = {
        platformSupported: true, smiState, deviceCount: 0, dllReady: false, dllState: 'skipped',
        cudaLibs: false, noCard: false, unknown: false,
        note: '未找到 nvidia-smi（PATH 与常见绝对路径都没有）；无法确认 NVIDIA 显卡状态，不计缺',
      }
      obs.state = classifyCudaState(obs)
      obs.unknown = obs.state === CUDA_STATES.UNKNOWN
      return { val: obs, confident: true }
    }
  } else {
    smiState = 'error'
    if (smi.err?.killed) confident = false
    notes.push(`nvidia-smi 探测失败：${probeWhy(smi)}`)
  }
  const py = venvAsr().find((p) => existsSync(p)) || ''
  let dllReady = false
  if (py) {
    const spec = await execFileP(py, ['-c', 'import importlib.util as u, sys; sys.exit(0 if u.find_spec("nvidia") else 1)'], { timeout: GPU_PROBE_TIMEOUT_MS, encoding: 'utf8' })
    if (spec.ok) cudaLibsFound = true
    if (!spec.ok && spec.err?.killed) {
      confident = false
      dllState = 'untrusted'
      notes.push(`venv 里查 nvidia 包超时：${probeWhy(spec)}`)
    }
    // 判据由新模块选中的 ASR 脚本自己答（与运行时同源，先 DEPS 后 PROJ）：
    // 两个平台统一走 --probe-gpu。缺脚本并不等于缺运行库/无卡：探测无法执行 = 观察不可信
    // 交给共享逻辑判为未知并保留诊断；即使显卡可见，也不能由此推断运行库缺失。
    const asrScript = pyEnv().asr.script
    const asrPy = asrScript.selected
    if (!asrScript.found) {
      dllState = 'untrusted'
      notes.push(`ASR 脚本不存在（${asrPy}），无法探测运行库`)
    } else {
      const dll = await execFileP(py, [asrPy, '--probe-gpu'], { timeout: GPU_PROBE_TIMEOUT_MS, encoding: 'utf8' })
      dllReady = dll.ok
      if (dllReady) {
        dllState = 'ok'
      } else if (dll.err?.killed || dll.err?.signal || typeof dll.err?.code === 'string') {
        // 超时、被信号打断或解释器/脚本起不来：探测不可信，不能据此说缺库，保留诊断后归 unknown。
        confident = false
        dllState = 'untrusted'
        notes.push(`运行库加载探测异常：${probeWhy(dll)}`)
      } else {
        dllState = 'failed'
        // nvidia-smi 本身不可信时不写「加载失败」（避免把探测异常说成缺库/无卡）。
        if (smiState === 'ok') {
          notes.push(`${isWin() ? 'cublas64_12.dll' : 'libcublas.so.12'} 加载失败：${probeWhy(dll)}`)
        }
      }
    }
  } else {
    notes.push('ASR 环境还没装，装完才能判断 GPU 运行库')
  }
  const obs = {
    platformSupported: true, smiState, deviceCount, dllReady, dllState,
    cudaLibs: cudaLibsFound, noCard: false, unknown: false, note: notes.join('；'),
  }
  obs.state = classifyCudaState(obs)
  obs.unknown = obs.state === CUDA_STATES.UNKNOWN
  return { val: obs, confident }
}

// C-04（2026-10-29）：面板以前只看 venv 里的 python.exe 在不在就标绿。缺 VC++ Redist 时
//   import faster_whisper 抛 "DLL load failed: vcruntime140.dll not found"——面板绿着，一跑就崩。
//   这里真跑一次 import。代价是 Windows 上 python 启动 + ctranslate2 import 约 0.5–2 秒，
//   而 /status 每 8 秒轮询一次，不能每次都跑，所以按「python 路径 + 它自己的 mtime + 探针代码」缓存 5 分钟；
//   venv 重装（python.exe 的 mtime 变）会立刻重探。
const IMPORT_TTL_MS = 5 * 60 * 1000
// issue #10 问题 2（2026-11-03）：失败结果也缓存 5 分钟，于是「下载刚装完」之后那 5 分钟里
//   面板照旧红着，用户以为没装上。失败是「现在可能已经不成立」的那种结论，只给 30 秒。
//   成功仍 5 分钟：装好了不会自己坏。
const IMPORT_TTL_FAIL_MS = 30 * 1000
let importCache = {}
// OCR/ASR 的 import 探测代码统一由 lib/py-env-plan.mjs 提供（与 doctor/CLI 同源）。
// 0.4.14 件2-D：半成品 venv 的 detail 要直说「只装了 pip（依赖包未装完）」，
//   别只甩 ModuleNotFoundError —— 用户会以为环境装完了却不能用。只看 site-packages 里
//   有没有 pip 以外的包，不动探针、不新增状态源。
function venvOnlyPip(py) {
  if (!py) return false
  const root = dirname(dirname(py)) // Windows <venv>\Scripts\python.exe / POSIX <venv>/bin/python
  let sps = []
  if (isWin()) sps = [join(root, 'Lib', 'site-packages')]
  else {
    const lib = join(root, 'lib')
    try {
      sps = readdirSync(lib, { withFileTypes: true })
        .filter((e) => e.isDirectory() && /^python\d/.test(e.name))
        .map((e) => join(lib, e.name, 'site-packages'))
    } catch {}
  }
  for (const sp of sps) {
    let names = []
    try { names = readdirSync(sp) } catch { continue }
    const pkgs = names.filter((n) => /\.dist-info$|\.egg-info$/.test(n) || existsSync(join(sp, n, '__init__.py')))
    if (pkgs.length === 0) return false // 连 pip 都没有：不是「只装了 pip」
    return pkgs.every((n) => /^pip[-.]/i.test(n))
  }
  return false
}
async function pyProbe(py, code, opts = {}) {
  if (!py) return { ok: false, why: '没有 python 环境', status: 'missing' }
  const fresh = opts.fresh === true
  let stamp = 0
  try { stamp = statSync(py).mtimeMs } catch {}
  const key = `${py}|${stamp}|${code}`
  // 第二阶段：并发合并/失效状态挂在函数对象上（F 段探针只带函数体与既有全局变量）。
  const st = pyProbe._state || (pyProbe._state = { inflight: {}, epoch: 0 })
  const hit = importCache[key]
  const ttl = hit && hit.ok ? IMPORT_TTL_MS : IMPORT_TTL_FAIL_MS
  // fresh 只由面板手点「刷新」传（/status?fresh=1）：用户刚在终端里 pip install 完，
  //   凭什么还要等 30 秒缓存过期。8 秒轮询永远不带 fresh。
  if (!fresh && hit && Date.now() - hit.at < ttl) return { ok: hit.ok, why: hit.why, status: hit.status || (hit.ok ? 'ok' : ''), cached: true }
  // 同键并发合并：非 fresh 复用任意在飞探测；fresh 只复用同时在飞的 fresh 探测，
  //   否则越过旧探测另起一轮（旧探测完成时已不是当前 entry → 不写缓存、不覆盖新结果）。
  const cur = st.inflight[key]
  if (cur && cur.epoch === st.epoch && (!fresh || cur.fresh)) return cur.promise
  const entry = { fresh, epoch: st.epoch, promise: null }
  const p = (async () => {
    let ok = false
    let why = ''
    let status = ''
    // stdio 必须显式写全：默认会把子进程 stderr 直接透到父进程 stderr，
    // 探测失败时每次都会往 DSH 日志里刷一段 Python traceback。
    // 2026-11-06 面板首屏：execFileSync → execFileP（不 reject，统一回 {ok, stdout, err}）。
    //   缓存逻辑一行没动；超时被 kill 的真因照 probeWhy 的分支写，不另写一套。
    const r = await execFileP(py, ['-B', '-c', code], { timeout: 15000, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    ok = r.ok
    if (ok) status = 'ok'
    else {
      const e = r.err
      if (e?.killed) { why = probeWhy(r, 15000); status = 'timeout' }
      else {
        const raw = String(e?.stderr || e?.message || e)
        why = (raw.split('\n').map((s) => s.trim()).filter(Boolean).slice(-1)[0] || '未知原因').slice(0, 160)
        const codeRaw = e?.code
        const exit = typeof e?.status === 'number' ? e.status : (typeof codeRaw === 'number' ? codeRaw : 0)
        status = (codeRaw === 'ENOENT' || codeRaw === 'ENOTDIR')
          ? 'missing'
          : (codeRaw === 'EACCES' || codeRaw === 'EPERM' || codeRaw === 'ENOEXEC' || codeRaw === 'EISDIR')
            ? 'not_executable'
            : exit !== 0 ? 'nonzero' : 'error'
      }
    }
    // 旧结果迟返保护：只有仍是当前 entry 且未被 invalidateImportProbe 作废的那轮才写回缓存。
    if (st.inflight[key] === entry && entry.epoch === st.epoch) {
      // 按 key 存，不能整体替换：depRows 每轮跑两个探针（asr 的 import faster_whisper、
      //   ocr 的 rapidocr），整体替换会让后跑的挤掉先跑的，两条永远都不命中——5 分钟 TTL 直接失效，
      //   真装了 ctranslate2 的机器上每 8 秒轮询会起 2 个子进程、阻塞事件循环 2–4 秒。
      importCache[key] = { at: Date.now(), ok, why, status }
      // 防涨：key 只可能来自「venv 路径 × python.exe mtime × 探针代码」这几种组合，正常 ≤4 条。
      //   超过 8 条说明 mtime 一直在变（venv 反复重装），清掉旧的、只留当前这条。
      if (Object.keys(importCache).length > 8) importCache = { [key]: importCache[key] }
    }
    return { ok, why, status }
  })()
  entry.promise = p
  st.inflight[key] = entry
  p.then(() => { if (st.inflight[key] === entry) delete st.inflight[key] })
  return p
}
/** 第二阶段：作废全部 Python import 探针缓存与在飞探测（配置外改/迁移/安装结束）。 */
function invalidateImportProbe() {
  importCache = {}
  const st = pyProbe._state
  if (st) { st.inflight = {}; st.epoch++ }
}
/**
 * 丢掉某些解释器名下的 import 探针缓存。key 的形状是 `${py}|${mtime}|${code}`。
 * issue #10 问题 2：下载刚结束就去复查时，探针可能是在 venv 写完之前跑的，那条 false
 *   还躺在缓存里（现在 30 秒，仍可能正好命中）。判失败之后按目标 venv 精确清一次再重探。
 * 抽成纯函数（只依赖传入的缓存表）是为了能真跑断言（C144），不靠「源码里有这行」。
 * @param {Record<string,unknown>} cache 缓存表（就地删）
 * @param {Array<string>} pys 解释器绝对路径
 * @returns {number} 删掉的条数
 */
function dropImportCacheUnder(cache, pys) {
  const list = (pys || []).filter(Boolean)
  if (!list.length || !cache) return 0
  let n = 0
  for (const k of Object.keys(cache)) {
    if (list.some((p) => k.startsWith(`${p}|`))) {
      delete cache[k]
      n++
    }
  }
  return n
}
/** 某个下载目标会碰到的 venv 解释器（只有 asr / ocr 有 import 探针）。 */
function pysForTarget(target) {
  const out = []
  if (target === 'asr' || target === 'all') out.push(venvAsr().find((p) => existsSync(p)))
  if (target === 'ocr' || target === 'all') out.push(venvOcr().find((p) => existsSync(p)))
  return out.filter(Boolean)
}

/** 面板上的依赖行：一条依赖一个状态 + 体积 + 是否需要下载。 */
/** 兼容壳：判定统一在 lib/cuda-dep.mjs（na 只代表平台不支持/不适用）。 */
function cudaRowNa(gpu) {
  return cudaRowFacts(gpu).na
}

/** cuda 行 detail 由状态驱动；诊断原因保留在 unknown/not_detected 的原文里。 */
function cudaRowDetail(gpu) {
  const g = gpu || {}
  const state = classifyCudaState(g)
  if (state === CUDA_STATES.NOT_APPLICABLE) {
    return '不适用：macOS 不支持本插件的 CUDA 运行库安装途径（ASR 使用 CPU；其他依赖不受影响）'
  }
  if (state === CUDA_STATES.READY) {
    const count = g.deviceCount ? `（${g.deviceCount} 块 NVIDIA 显卡）` : ''
    const unconfirmed = g.smiState !== 'ok' ? '；nvidia-smi 未确认显卡数量，加载探针通过不等同于转写实测' : ''
    return `已就绪：运行库可加载${count}${unconfirmed}`
  }
  if (state === CUDA_STATES.MISSING) {
    if (g.deviceCount) return isWin()
      ? `检测到 ${g.deviceCount} 块 NVIDIA 显卡，但运行库未就绪；安装完成后转写速度约为当前的 2 倍`
      : `检测到 ${g.deviceCount} 块 NVIDIA 显卡，但运行库未就绪；请在 ASR 环境中安装 nvidia-cublas-cu12 / nvidia-cudnn-cu12（见 README 的 Linux 安装说明）`
    return g.note || '运行库未就绪'
  }
  if (state === CUDA_STATES.NOT_DETECTED) {
    return g.smiState === 'missing'
      ? '未检出 NVIDIA 显卡：未找到 nvidia-smi（不代表没有显卡）；不计缺、不推荐下载'
      : '未检出 NVIDIA 显卡：nvidia-smi 未列出显卡（不代表没有显卡）；不计缺、不推荐下载'
  }
  const why = g.note || '探测结果不可信'
  return `探测异常，无法确认显卡/运行库状态：${why}；不计缺、不推荐下载`
}

/** 把落盘的失败现场按目标 id 挂到依赖行上。纯函数，便于 verify 真跑断言（C423）。 */
function attachRowFails(rows, fails) {
  for (const row of rows) row.fail = fails[row.id] || null
  return rows
}

/**
 * B4②：失败现场与安装回执按目标（同一行）+ 时间先后对齐。
 *   - 更新的成功回执（ok/skipped）覆盖旧失败现场（终端复检成功 → 旧 fail 不再并排）；
 *   - 更新的失败现场面前，旧成功回执不再当本次结论；
 *   - 其余情况（同时间 / 都是失败）两条都保留。
 * 纯函数，便于 verify 真跑断言。
 */
function alignRowRecords(rows) {
  for (const row of rows) {
    const f = row.fail
    const inst = row.install
    if (!f || !inst) continue
    const failAt = Number(f.at) || 0
    const instAt = Number(inst.at) || 0
    const instOk = inst.status === 'ok' || inst.status === 'skipped'
    // 当前行仍不可用时，成功的安装回执不能抹掉失败现场（B5 中间态：包已写入但加载探测未通过）。
    if (instOk && instAt > failAt && row.ok !== false) row.fail = null
    else if (instOk && failAt > instAt) row.install = null
  }
  return rows
}

/**
 * 一键装全部（target='all'）的失败现场不挂任何单项行：七行 id 里没有 all，
 * 挂不上去；由 /status 顶层字段带给面板顶部独立提示（C423）。纯函数，便于真跑断言。
 */
function pickAllFail(fails) {
  return fails && fails.all ? fails.all : null
}

/** 登录凭证两处位置的残留实况（共享位置 + 旧依赖目录位置）。 */
function credResidueNow() {
  return credentialResidue({ shared: SHARED_CRED, legacy: LEGACY_CRED })
}

/**
 * 删除资格用的事实：这个目标现在有没有「归插件管的残留」。
 * /status 的动作资格与 /delete 的内部判断共用这一份；真实删前 deleteDeps 还会再查一次。
 * model 只看受管安装目录；其它候选位置里的副本算「另有残留」，由删除回执的 remaining 报。
 */
function deleteResidueOf(row, extras = {}) {
  const id = String(row?.id || '')
  if (id === 'ytdlp') {
    const p = join(DEPS, isWin() ? 'yt-dlp.exe' : 'yt-dlp')
    return { present: existsSync(p), absentWhy: '本来就不存在', path: p }
  }
  if (id === 'model') {
    const model = pyEnv().model
    const info = inspectManagedModel(model.installHome)
    if (info.state === 'managed') return { present: true, absentWhy: '', path: info.path }
    const copies = otherModelCopies(model.homes, model.installHome)
    let why
    if (info.state === 'absent') {
      why = copies.length
        ? `受管模型仓库不存在；另一候选位置仍有模型（不在本面板删除范围）：${copies.map((c) => sanitizeDiagText(c.path)).join('；')}`
        : '受管模型仓库本来就不存在'
    } else {
      why = `受管模型仓库未删除：${info.why}`
    }
    return { present: false, absentWhy: why, path: info.path || managedModelRepoPath(model.installHome) }
  }
  if (id === 'cuda') {
    // 与 deleteDeps 操作时同一判据：ASR venv 的 site-packages/nvidia 里真有字节才可删。
    //   行上的 removable 是「装了没」的展示口径（还看 import 探测），删除资格只认可删事实。
    return { present: cudaLibsBytes() > 0, absentWhy: '还没装（或装在系统里，不归插件管），没什么可删的', path: '' }
  }
  if (id === 'credential') {
    const cr = extras.credRes || credResidueNow()
    return { present: cr.present, absentWhy: '两处凭证均不存在，没有可清除的残留', credRes: cr, path: '' }
  }
  return { present: false, absentWhy: row?.removableWhy || '不在插件目录内，不能从这里删', path: '' }
}

/** 进程内正在下载的目标 → 一句忙碌文案；没有则空串。 */
function activeDownloadText(dl) {
  const keys = dl instanceof Map ? Array.from(dl.keys()) : (Array.isArray(dl) ? dl.slice() : (dl ? [String(dl)] : []))
  if (!keys.length) return ''
  const key = keys.includes('all') ? 'all' : keys[0]
  const meta = dl instanceof Map ? dl.get(key) : null
  const label = key === 'all' ? '一键装全部' : key
  const who = meta
    ? `pid=${meta.pid ?? '?'}，目标 ${label}，开始于 ${meta.at ? new Date(meta.at).toLocaleString() : '未知时间'}`
    : `目标 ${label}`
  return `已有下载在跑（${who}），等它结束再试`
}

/** 迁移占用（进程内标志或锁 target=deps-migration）时所有依赖操作都忙。 */
function migrationBusyWhy(ctx = {}) {
  if (depsMigrationInFlight) return '依赖正在迁移中（把依赖目录搬到包外），等它结束再试'
  const lock = ctx.lock
  if (lock && lock.target === 'deps-migration') return '依赖正在迁移中（把依赖目录搬到包外），等它结束再试'
  return ''
}

/** 下载按钮的忙碌原因（状态行展示用；真正点下去由 runDownload 再判一次）。 */
function downloadBusyWhy(ctx = {}) {
  const mig = migrationBusyWhy(ctx)
  if (mig) return mig
  const active = activeDownloadText(ctx.downloading === undefined ? DOWNLOADING : ctx.downloading)
  if (active) return active
  return ctx.lock ? lockBusyText(ctx.lock, DEPS_LOCK_FILE) : ''
}

/**
 * 删除按钮的忙碌原因。
 * 迁移占用时所有目标都忙；普通下载（进程内或跨进程下载锁）只阻塞产物类目标
 * （ytdlp/model/cuda）——登录凭证不经过 fetch-deps，不受普通下载阻塞。
 */
function deleteBusyWhy(id, ctx = {}) {
  const mig = migrationBusyWhy(ctx)
  if (mig) return mig
  if (id === 'credential') return ''
  const active = activeDownloadText(ctx.downloading === undefined ? DOWNLOADING : ctx.downloading)
  if (active) return active
  return ctx.lock ? lockBusyText(ctx.lock, DEPS_LOCK_FILE) : ''
}

/**
 * 给 /status 的每一行挂 actions（下载/删除资格与忙碌）与凭证残留。
 * 锁只读一次；资格规则全部来自 lib/dep-actions.mjs，不在这里另写一份判定。
 */
function attachRowActions(rows, ctx = {}) {
  const lock = ctx.lock === undefined ? downloadLockBusy() : ctx.lock
  const dl = ctx.downloading === undefined ? DOWNLOADING : ctx.downloading
  const busyCtx = { lock, downloading: dl }
  const cr = credResidueNow()
  for (const row of rows) {
    const residue = deleteResidueOf(row, { credRes: cr })
    const dg = downloadGate(row)
    const lg = deleteGate(row, residue.present, residue.absentWhy)
    const dlBusy = row.id === 'credential' ? '' : downloadBusyWhy(busyCtx)
    const delBusy = deleteBusyWhy(row.id, busyCtx)
    row.actions = {
      download: { allowed: dg.allowed, why: dg.why, busy: Boolean(dlBusy), busyWhy: dlBusy ? sanitizeWhy(dlBusy) : '' },
      delete: { allowed: lg.allowed, why: lg.why, residue: lg.residue, busy: Boolean(delBusy), busyWhy: delBusy ? sanitizeWhy(delBusy) : '' },
    }
    if (row.id === 'credential') {
      row.credentialResidue = {
        present: cr.present,
        locations: cr.locations.map((l) => ({ ...l, path: sanitizeDiagText(l.path) })),
      }
    }
  }
  return rows
}

async function depRows(gpuVal, opts = {}) {
  // 0.4.15 T3：带上最近一次下载失败的 outLog 末几行，按目标 id 挂到下面的依赖行上。
  // Read failure records after the asynchronous probes, near the receipt snapshot.
  // W-57：用 resolveFfmpeg()（同 CLI 口径，含 PATH 试跑）而不是 existsSync 硬查文件
  // 2026-11-06：三处探测都改异步，调用方必须 await；漏一个 await 会把 Promise 当值拼进 detail。
  // B3：/status 先取一份 ffInfo 传进来，同一轮探测不跑两遍；没传时自己探。
  const ffInfo = opts.ffInfo || await resolveFfmpegInfo({ fresh: opts.fresh === true })
  const ffmpeg = ffInfo.selected ? ffInfo.selected.bin : ''
  const ffmpegSource = ffInfo.selected ? ffInfo.selected.source : ''
  const ffmpegOnPath = ffmpegSource === 'path'
  const ffmpegIsBare = isBareCommand(ffmpeg)
  const ffmpegSourceLabel = ffmpegSource ? sourceText(ffmpegSource) : ''
  const ffmpegFallback = ffInfo.fallback
    ? `；首选候选未通过，已回落到${sourceText(ffInfo.fallback.used.source)}`
    : ''
  const ffmpegAttemptsText = ffInfo.attempts
    .map((a) => `${sourceText(a.source)} ${statusText(a.status)}`)
    .join('、')
  // 超时/探测异常是「未证实」，不能按缺失报红；面板按 state=unknown 给中性点并展示尝试记录。
  const ffmpegUnknown = !ffmpeg && ffInfo.attempts.some((a) => a.status === 'timeout' || a.status === 'error')
  let ffmpegSize = 0
  try {
    ffmpegSize = (ffmpeg && !ffmpegIsBare) ? statSync(ffmpeg).size : 0
  } catch {}
  const ytdlp = join(DEPS, isWin() ? 'yt-dlp.exe' : 'yt-dlp')
  let ytdlpSize = 0
  try {
    ytdlpSize = existsSync(ytdlp) ? statSync(ytdlp).size : 0
  } catch {}
  const pythonPlan = pyEnv()
  const asrPython = pythonPlan.asr.python.found ? pythonPlan.asr.python.selected : ''
  const ocrPython = pythonPlan.ocr.python.found ? pythonPlan.ocr.python.selected : ''
  // issue #11 问题 2：目录存在 ≠ 模型完整。判定与文案都在 lib/model-integrity.mjs，
  // 模型候选与运行时同源（lib/py-env-plan.mjs 的 model.homes / selected）；前端只读这一行。
  const modelStatus = modelRow(pythonPlan.model.homes, { mask: maskAbs, dirStat })
  // C-04：python.exe 在 ≠ 环境能用。真 import 一次（5 分钟缓存），失败就把原因写进 detail。
  // opts.fresh 由面板手点「刷新」透传（/status?fresh=1），8 秒轮询不带；见 pyProbe 的注释
  const asrProbe = asrPython ? await pyProbe(asrPython, ASR_IMPORT_CODE, opts) : { ok: false, why: '' }
  const ocrProbe = ocrPython ? await pyProbe(ocrPython, OCR_IMPORT_CODE, opts) : { ok: false, why: '' }
  // R1：就绪阶段与 doctor/CLI 共用 lib/py-env-plan.mjs 的同一判据；面板 ASR/OCR 行只看环境，
  //   模型仍由独立 model 行承载（同源 modelRow，互不翻绿）。
  const probePythonStatus = (p) => (p.ok
    ? PROBE_STATUS.OK
    : (p.status === PROBE_STATUS.MISSING || p.status === PROBE_STATUS.NOT_EXECUTABLE ? p.status : ''))
  const asrReady = pythonEnvReadiness({
    kind: 'asr',
    pythonFound: Boolean(asrPython),
    pythonStatus: asrPython ? probePythonStatus(asrProbe) : '',
    scriptFound: pythonPlan.asr.script.found,
    importProbe: asrPython ? asrProbe : null,
    requireModel: false,
  })
  const ocrReady = pythonEnvReadiness({
    kind: 'ocr',
    pythonFound: Boolean(ocrPython),
    pythonStatus: ocrPython ? probePythonStatus(ocrProbe) : '',
    scriptFound: pythonPlan.ocr.script.found,
    importProbe: ocrPython ? ocrProbe : null,
    requireModel: false,
  })
  const asrUnknown = asrReady.stage === 'python_unproven' || asrReady.stage === 'import_unproven'
  const ocrUnknown = ocrReady.stage === 'python_unproven' || ocrReady.stage === 'import_unproven'
  // ytdlpVersion 失败一律回空字符串：detail 里只能是路径或「没找到」，不能是 undefined / [object Promise]
  const ytdlpVer = await ytdlpVersion(opts)
  const rows = [
    {
      id: 'ffmpeg',
      name: 'ffmpeg（抽帧 / 取音轨）',
      ok: Boolean(ffmpeg),
      ...(ffmpegUnknown ? { state: 'unknown', missing: false } : {}),
      detail: ffmpeg
        ? (ffmpegOnPath ? `已就绪，来自${ffmpegSourceLabel}${ffmpegFallback}` : `${maskAbs(ffmpeg)}（来自${ffmpegSourceLabel}${ffmpegFallback}）`)
        : ffmpegUnknown
          ? `未能证实 ffmpeg 是否可用（${ffmpegAttemptsText}）；可通过 --ffmpeg 指定路径，或执行 node scripts/fetch-deps.mjs 安装`
          : `未找到 ffmpeg，抽帧与转写无法执行（${ffmpegAttemptsText}）；可通过 --ffmpeg 指定路径，或执行 node scripts/fetch-deps.mjs 安装`,
      path: ffmpegIsBare ? ffmpeg : maskAbs(ffmpeg),
      source: ffmpegSource,
      removable: false,
      removableWhy: ffmpegOnPath ? '来自系统 PATH，不由本插件管理' : '位于插件目录外，不从此处删除',
      size: ffmpegSize,
      estimate: ESTIMATES.ffmpeg,
    },
    {
      id: 'ytdlp',
      name: 'yt-dlp（通用 URL）',
      ok: existsSync(ytdlp),
      // 2026-10-28：原先 detail 只写「版本 X」，与其它依赖行（detail 都是路径）不一致，
      // 面板上就变成「只有版本号、看不出装在哪」。改成路径，版本拼在括号里。
      detail: (() => {
        if (!existsSync(ytdlp)) return '未找到 yt-dlp，通用 URL 无法处理；可执行 node scripts/fetch-deps.mjs ytdlp 安装'
        return `${maskAbs(ytdlp)}${ytdlpVer ? `（v${ytdlpVer}）` : ''}`
      })(),
      path: maskAbs(ytdlp),
      removable: true,
      size: ytdlpSize,
      estimate: ESTIMATES.ytdlp,
    },
    {
      id: 'asr',
      name: 'ASR 环境',
      ok: asrReady.ok,
      ...(asrUnknown ? { state: 'unknown', missing: false } : {}),
      detail: !asrPython
        ? (pythonPlan.asr.script.found
          ? '未找到 Python 环境，无字幕视频无法转写；可执行 node scripts/fetch-deps.mjs asr 安装'
          : '未找到 Python 环境且缺少 `_bili-asr.py` 脚本，无字幕视频无法转写；可执行 node scripts/fetch-deps.mjs asr 安装')
        : (!pythonPlan.asr.script.found
          ? `缺少 \`_bili-asr.py\` 脚本（${maskAbs(pythonPlan.asr.script.selected)}）；请从插件包 deps/_bili-asr.py 复制到依赖目录（见 README）`
          : (asrProbe.ok ? maskAbs(asrPython)
            : asrUnknown
              ? `未能证实 Python 环境是否可用（导入探测${statusText(asrProbe.status)}：${asrProbe.why || '未知原因'}）；稍后刷新重试`
              : asrReady.stage === 'python_unavailable'
                ? `Python 环境无法执行（${asrProbe.why || statusText(asrProbe.status)}）；可执行 node scripts/fetch-deps.mjs asr --force 重装`
                : venvOnlyPip(asrPython)
                  ? 'venv 存在但只装了 pip（依赖包未装完），跑 node scripts/fetch-deps.mjs asr --force 重装即可'
                  : `Python 环境存在，但无法导入 \`faster_whisper\`：${asrProbe.why || '未知原因'}`)),
      path: maskAbs(asrPython),
      removable: false,
      // P1-2（2026-10-28 全量检查）：文案原来写「在插件目录外」——错的，默认就装在 deps/.venv-asr。
      //   真实理由是这个环境目录不从这里删（删了要重跑 fetch-deps 装回来，代价远大于省下的空间）。
      removableWhy: '环境目录不从这里删（删了要重跑 fetch-deps 装回来）',
      size: asrPython ? dirStat(join(asrPython, '..', '..')).bytes : 0,
      estimate: ESTIMATES.asr,
    },
    {
      id: 'ocr',
      name: 'OCR 环境（画面文字）',
      ok: ocrReady.ok,
      ...(ocrUnknown ? { state: 'unknown', missing: false } : {}),
      detail: !ocrPython
        ? (pythonPlan.ocr.script.found
          ? '未找到 Python 环境，画面文字无法识别；可执行 node scripts/fetch-deps.mjs ocr 安装'
          : '未找到 Python 环境且缺少 OCR 脚本（tools/ocr.py），画面文字无法识别；可执行 node scripts/fetch-deps.mjs ocr 安装')
        : (!pythonPlan.ocr.script.found
          ? `缺少 OCR 脚本（${maskAbs(pythonPlan.ocr.script.selected)}），插件安装不完整；请重新安装或检查插件 tools/ 目录`
          : (ocrProbe.ok ? maskAbs(ocrPython)
            : ocrUnknown
              ? `未能证实 Python 环境是否可用（导入探测${statusText(ocrProbe.status)}：${ocrProbe.why || '未知原因'}）；稍后刷新重试`
              : ocrReady.stage === 'python_unavailable'
                ? `Python 环境无法执行（${ocrProbe.why || statusText(ocrProbe.status)}）；可执行 node scripts/fetch-deps.mjs ocr --force 重装`
                : `Python 环境存在，但无法导入 \`rapidocr\`：${ocrProbe.why || '未知原因'}`)),
      path: maskAbs(ocrPython),
      removable: false,
      removableWhy: '环境目录不从这里删（删了要重跑 fetch-deps 装回来）',
      size: ocrPython ? dirStat(join(ocrPython, '..', '..')).bytes : 0,
      estimate: ESTIMATES.ocr,
    },
    {
      id: 'model',
      name: '转写模型',
      ok: modelStatus.ok,
      detail: modelStatus.detail,
      path: modelStatus.path,
      removable: true,
      size: modelStatus.size,
      estimate: ESTIMATES.model,
    },
  ]
  // 第 7 项 GPU 运行库。ok 判据是「DLL 真能加载」，不是「pip 包在不在」
  //   ——包可能在 site-packages 里而 DLL 在别处（或反之）。removable 只认 pip 装的那份
  //   （系统装的 CUDA Toolkit 不归我们管，面板不给删）。
  const gpu = gpuVal || (await gpuStatus())
  // issue #23：状态 / 缺项计数 / 安装资格都从 lib/cuda-dep.mjs 的唯一判定投影。
  const cudaSize = cudaLibsBytes()
  const cudaFacts = cudaRowFacts(gpu)
  rows.push({
    id: 'cuda',
    name: 'GPU 运行库（cuBLAS + cuDNN）',
    ok: cudaFacts.ok,
    state: cudaFacts.state,
    missing: cudaFacts.missing,
    na: cudaFacts.na,
    detail: cudaRowDetail(gpu),
    path: cudaFacts.ok ? (isWin() ? 'cublas64_12.dll' : 'libcublas.so.12') : '',
    // 支持平台允许显式安装（含未知/未检出时由用户手选）；macOS 不适用，后端也会拒绝。
    installable: cudaFacts.installable,
    // issue #10 问题 1 的副作用（2026-11-03 自审）：无卡早退之后 cudaLibs 恒为 false，
    //   于是「拔了卡但 pip 装的运行库还在」的机器上，这一行会失去「删除」按钮 ——
    //   那些文件白占 1.4 GB 还没法从面板清。cudaSize 是查目录得到的（不跑 python），
    //   拿它当第二个判据：目录里有东西就允许删。
    removable: gpu.cudaLibs || cudaSize > 0,
    removableWhy: gpu.cudaLibs || cudaSize > 0 ? '' : '还没装（或装在系统里，不归插件管），没什么可删的',
    size: cudaSize,
    estimate: ESTIMATES.cuda,
  })
  const cred = credState()
  rows.push({
    id: 'credential',
    name: 'B 站登录凭证',
    ok: cred.state === 'ok',
    // W-28：残缺要说出来，否则面板只显示「更新于 N 天前」，看不出其实走的是匿名
    detail: !cred.exists
      ? '没登录，AI 字幕与部分接口不可用'
      : cred.state === 'incomplete'
        ? `凭证残缺（缺 ${cred.missing.join('/')}），实际走匿名；点登录重新扫码`
        : cred.state === 'unknown'
          ? '凭证读取失败，点登录重新扫码'
          : `本地凭证字段齐全，上次更新于 ${cred.updatedAt ?? '未知时间'}（${cred.ageDays ?? '?'} 天前）；点「检查登录状态」确认是否仍有效`,
    path: maskAbs(resolveCredPath()),
    removable: true,
    size: 0,
    estimate: '扫码登录',
  })
  attachRowFails(rows, readDownloadFails())
  // 第二阶段：每行带上最近一次安装复检结果（只读字段，不改旧字段）；没有则 null。
  const installs = readInstallResults()
  for (const row of rows) row.install = installs.steps[row.id] || null
  alignRowRecords(rows)
  // 2026-12-23 面板首批：每行带动作资格/忙碌原因与凭证残留（只读字段）。放最后，
  //   让资格判定看到的是已对齐后的 row（ok/install/na）。
  attachRowActions(rows, { lock: opts.lock })
  return rows
}

// E1-01（2026-10-30，P0）：「成功」不能由退出码推导，只能由产物推导。
//   现象：日志写「结束，退出码 0（成功）」，而实际什么都没装。
//   根因：Windows 上 DSH 跑在带 KILL_ON_JOB_CLOSE 的 Job Object 里（_dsh-supervise.ps1 的
//   LimitFlags=0x2800），宿主一停，内核回收整棵树；Node 的 spawn 不论 detached 真假都不请求
//   CREATE_BREAKAWAY_FROM_JOB，所以「关掉宿主继续下」在 win32 上从来就没成立过。
//   PR#4 修的是同一个功能的另一面（detached:true 让脚本一行都不执行），两个方向都没对——
//   因为真正的错在于「用退出码当成功判据」，而不是 detached 该怎么设。
//   现在：退出码 0 之后回查 depRows()（真跑 resolveFfmpeg、venv 里真 import），那一行 ok 才算成功。
// issue #10 问题 3（2026-11-03，最严重）：连点两次「一键下载」会把 venv 弄成半成品。
//   原来 runDownload 没有任何 inflight 检查，两个子进程同时「改名旧 venv + 在原目录建新的」，
//   第二个撞 EBUSY/EPERM；改名失败后脚本继续在原目录建，留下半成品。
//   这里只做进程内的互斥（够用且零外部状态）；跨进程用 deps\.fetch-deps.lock（脚本自己抢）。
const DOWNLOADING = new Map()
// One current receipt per allowed target, independent of the lock. A new host has no past in-memory receipts.
const downloadRuns = new Map()
function downloadLaunchWhy(e) {
  const known = { ENOENT: '找不到安装器或解释器', EACCES: '没有执行权限', EPERM: '系统拒绝执行' }
  if (Object.hasOwn(known, e?.code)) return `启动失败：${known[e.code]}（${e.code}）`
  return '启动失败：' + (sanitizeWhy(String(e?.message || ''), 240) || '未取得具体原因')
}
/**
 * 纯函数：这次点击该不该拒。抽出来是为了能真跑断言（C145），而不是「源码里有这行」。
 * 表里的值是 { at, pid }；传数组也认（旧调用方 / 真跑断言只给名字），只是文案里没有占用方细节。
 * @param {string} target 本次目标
 * @param {Iterable<string>|Map<string,{at:number,pid:number}>} running 正在跑的目标
 * @returns {string} 空串 = 放行；非空 = 拒绝理由
 */
function downloadConflict(target, running) {
  const meta = running instanceof Map ? running : null
  const set = Array.from(meta ? meta.keys() : (running || []))
  // 占用方按 fetch-deps 的拒绝口径写：pid / 目标 / 开始时刻，三样都在才有得查。
  const who = (key) => {
    // all 的显示名是既有契约：面板/判据都认「一键装全部」，不能因为带元数据就只写 all。
    const label = key === 'all' ? '一键装全部' : key
    const m = meta?.get(key)
    if (!m) return String(label)
    const since = m.at ? new Date(m.at).toLocaleString() : '未知时间'
    return `pid=${m.pid ?? '?'}，目标 ${label}，开始于 ${since}`
  }
  if (!set.length) return ''
  if (set.includes(target)) return `这个依赖正在下载中（${who(target)}），等这次结束再点`
  // all 与单项必须互相排斥：两者会动同一批 venv，第二个必然撞 EBUSY/EPERM。
  if (target === 'all' || set.includes('all')) {
    return `已有下载在跑（${who(set.includes('all') ? 'all' : set[0])}），等它结束再点`
  }
  // 不同的两个单项（先 ffmpeg 再 ytdlp）上面三条全不命中。
  // 但 .download-part.json 是单文件单槽位，后写覆盖先写，任一路结束时 rmSync 整个文件，
  // 另一路的进度会静默消失。加上两个大文件抢同一条带宽、总时长更长，不是好行为。
  // 所以任意一项在跑就拒，不区分同项/不同项。
  return `已有下载在跑（${who(set[0])}），等它结束再点（同时下两个只会互相抢带宽）`
}
/**
 * 跨进程锁占用的一句话，口径与 scripts/fetch-deps.mjs 的三行拒绝原因一致
 * （pid / 目标 / 开始于 / 锁文件绝对路径）。同步预检与子进程输出的透传共用这一份。
 * @returns {string} 空串 = 没读出占用方
 */
function lockBusyText(cur, lockPath) {
  if (!cur) return ''
  if (cur.state === 'pending') {
    return `安装锁文件刚出现但内容还没写完整，可能有另一个安装进程刚启动；请稍后重试（锁文件：${lockPath}）`
  }
  if (cur.state === 'unreadable') {
    return `安装锁文件存在但读不出来（${cur.code || 'UNKNOWN'}），无法确认是否被占用；请检查文件权限后重试（锁文件：${lockPath}）`
  }
  if (!Number.isFinite(cur.pid)) return ''
  const since = Number.isFinite(cur.startedAt) ? new Date(cur.startedAt).toLocaleString() : '未知时间'
  return `已经有一个安装进程在跑（pid=${cur.pid}，目标 ${cur.target || '?'}，开始于 ${since}）；锁文件：${lockPath}`
}
/**
 * 同步读一次跨进程锁（文件级读数只看 lib/deps-lock.mjs 的 inspectDepsLockFile）：
 *   - live → 返回占用锁体；
 *   - pending（刚出现、内容还没写完整）/ unreadable（文件存在但读不了）→ 返回占用型提示，
 *     保守拒绝操作、不删文件，避免把正在写的锁误判为坏锁后双持；
 *   - stale（残留 / 过期）→ 不挡操作，下一次 acquireDepsLock 会清理后重抢；
 *   - corrupt（可解析但无合法 pid，或超过宽限的坏 JSON）→ 放行，并写 download.log 留痕；
 *     下一次下载/删除/迁移的 acquireDepsLock 会清掉它重写；
 *   - absent → 没锁。
 */
function downloadLockBusy() {
  const info = inspectDepsLockFile(DEPS_LOCK_FILE)
  if (info.state === 'live') return info.cur
  if (info.state === 'pending') return { state: 'pending', why: info.why, target: '', pid: null, startedAt: null }
  if (info.state === 'unreadable') return { state: 'unreadable', code: info.code, why: info.why, target: '', pid: null, startedAt: null }
  if (info.state === 'corrupt') {
    try {
      appendBoundedLog(DOWNLOAD_LOG, `[${new Date().toISOString()}] ${sanitizeLogLine(`跨进程锁损坏（corrupt：${info.why}），按不占用处理；锁文件：${DEPS_LOCK_FILE}`)}`)
    } catch {}
  }
  return null
}
const PART_STATE_NAME = '.download-part.json'
/**
 * 把 fetch-deps 写的 .download-part.json 与真实的 .part 文件
 * 合成「这一项下载到哪了」。三条硬规矩（判据 C157–C159 逐条守）：
 *   ① .part 真在 → 报它的**真实字节数**，不许写死 0；
 *   ② 分母（ESTIMATES）是「约 94 MB」这种字符串估算 → 交给面板标「估算」，这里不编造百分比；
 *   ③ .part 不在 / 没有进程在写它 → basis='unmeasurable'，面板必须显「无法测量」，不许显 0%。
 * 为什么要 ③：pip / huggingface 那几项根本不写 .part，失败分支还会 rmSync 掉——
 *   这两种情况下「磁盘上有个正在长大的文件」不成立，硬报 0 B 就是假进度。
 * io 与 activeDepIds 可注入：判据拿它跑真逻辑，不真起下载。
 */
function downloadProgress(dir, opts = {}) {
  const read = opts.read || ((p) => readFileSync(p, 'utf8'))
  const stat = opts.stat || ((p) => statSync(p))
  let st = null
  try {
    st = JSON.parse(read(join(dir, PART_STATE_NAME)))
  } catch {
    return null
  }
  if (!st || typeof st !== 'object' || !st.part) return null
  const base = { dep: String(st.dep || ''), label: String(st.label || ''), part: String(st.part), since: st.at || null }
  // 进程还活着才叫「进行中」。宿主重启后残留的状态文件如果照着报，就是一条永远不动的进度条。
  if (opts.activeDepIds && base.dep) {
    const active = new Set(Array.from(opts.activeDepIds))
    if (!active.has(base.dep) && !(active.has('all') && base.dep !== 'all')) {
      return { ...base, basis: 'unmeasurable', bytes: null, why: '没有下载进程在写这个文件（上次可能被中断）' }
    }
  }
  let bytes = null
  try {
    bytes = stat(base.part).size
  } catch {
    return { ...base, basis: 'unmeasurable', bytes: null, why: '.part 文件不在了（这项不走断点续传，或已完成/失败时清掉了）' }
  }
  if (!Number.isFinite(bytes) || bytes < 0) {
    return { ...base, basis: 'unmeasurable', bytes: null, why: `读到的体积不是数字（${String(bytes)}）` }
  }
  return { ...base, basis: 'live', bytes }
}
const DOWNLOAD_TARGET_DEPS = {
  ytdlp: ['ytdlp'],
  ffmpeg: ['ffmpeg'],
  asr: ['asr'],
  ocr: ['ocr'],
  model: ['model'],
  cuda: ['cuda'],
  // all 不含 cuda（C20 的约定），装的是这五项
  all: ['ytdlp', 'ffmpeg', 'asr', 'ocr', 'model'],
}

/**
 * 判断一次下载的最终结论。纯函数，便于真跑断言（C32）。
 * @param {string} target 下载目标
 * @param {number|null} code 退出码
 * @param {string|null} signal 终止信号
 * @param {Array<{id:string, ok:boolean}>} rows depRows() 的结果；没查成就传 null
 * @param {{emptyOutput?: boolean, shell?: string, lockBusy?: string}} [ctx] 退出处理器给的现场（issue #12）
 * @returns {{ok:boolean, note:string}}
 */
function downloadVerdict(target, code, signal, rows, ctx = {}) {
  // 锁被别的进程占着时，「退出码 3」什么都说明不了；子进程已经把占用方写进输出，
  // 优先原样透出来（pid / 目标 / 开始时刻 / 锁路径），别让面板只看到一个数字。
  if (ctx.lockBusy) return { ok: false, note: ctx.lockBusy }
  if (signal) return { ok: false, note: `信号 ${signal}` }
  // 退出码为 null 且没有信号 = 子进程根本没起来（spawn 失败也发 close）；不能当成 0 放过去。
  if (code !== 0) {
    const steps = Object.values(ctx.install?.steps || {})
    const why = steps.filter((s) => s.status === 'failed' || s.status === 'guide').map((s) => s.note).filter(Boolean).join('；')
    return { ok: false, note: why ? `${why}（安装器退出码 ${code ?? '未知'}）` : `退出码 ${code ?? '未知'}；安装进程已结束，未取得完整结果，具体原因未知` }
  }
  // issue #12 R：退出码 0、但子进程输出一个字节都没长 —— 这不是「装到一半」也不是
  //   「产物没就绪」，是脚本根本没被执行（Electron 宿主把 execPath 当成了 app 本体）。
  //   结论里带上 shell=，让人第一眼看出解释器不对；不许再写死「宿主被关掉时下载进程
  //   会被连带杀掉」（那句把 issue #10 的排查也引错方向了）。
  if (ctx.emptyOutput) {
    return { ok: false, note: `退出码 0，但子进程没有执行脚本（解释器不对？）shell=${ctx.shell ?? '?'}；详见 deps\\download.out.log` }
  }
  const ids = DOWNLOAD_TARGET_DEPS[target] || []
  // 第二阶段：有本次安装器逐项复检结果时，以它为准判定（PATH/env 可用不能替安装目标证明成功）。
  // B5：只有 ffmpeg / all 用安装回执判成功；其余目标（如 cuda）仍走下面的 depRows 复核。
  const inst = ctx.install && ctx.install.steps ? ctx.install.steps : null
  if (inst && (target === 'ffmpeg' || target === 'all')) {
    const present = ids.filter((id) => inst[id])
    // B4①：退出码 0 不等于装成了——没有本次回执就无法证实，不能拿 PATH/旧副本顶上。
    if (!present.length) {
      return { ok: false, note: `退出码 0，但没有本次安装复检结果（未证实）：${ids.join('、')}；详见 deps\\download.out.log` }
    }
    const bad = present.filter((id) => {
      const s = String(inst[id].status || '')
      return s !== 'ok' && s !== 'skipped'
    })
    const missing = ids.filter((id) => !inst[id])
    if (bad.length) {
      const detail = bad.map((id) => `${id}（${inst[id].status === 'guide' ? '仅指引、未安装' : (inst[id].note || inst[id].status || '失败')}）`).join('、')
      return { ok: false, note: `安装失败：${detail}${code !== 0 ? `（退出码 ${code}）` : ''}` }
    }
    if (missing.length) return { ok: false, note: `退出码 ${code ?? 'null'}，但没有本次安装复检结果：${missing.join('、')}` }
    if ((code ?? 0) !== 0) return { ok: false, note: `退出码 ${code ?? 'null'}` }
    if (ctx.emptyOutput) {
      return { ok: false, note: `退出码 0，但子进程没有执行脚本（解释器不对？）shell=${ctx.shell ?? '?'}；详见 deps\\download.out.log` }
    }
    return { ok: true, note: '安装器逐项复检通过' }
  }
  // 查不到就退一步说「退出码 0」，不谎称成功也不谎称失败——但要把原因写清楚
  if (!Array.isArray(rows)) return { ok: false, note: `退出码 0，但没能复查产物（depRows 失败）` }
  const miss = ids.filter((id) => !((rows.find((r) => r && r.id === id) || {}).ok))
  if (miss.length) {
    // issue #10 问题 2：旧版在这里把原因写死成「宿主被关掉时下载进程…」，
    //   但用户日志里那条失败是「退出码 0、时间戳对不上」，真因是探针跑在 venv 写完之前。
    //   不写死的判据：只陈述「退出码 0 但 X 仍不可用」，把已知几种可能并列，让日志读者自己判。
    // B5：本次安装回执显示 ok/skipped 但当前行仍不可用 → 明确说包已写入但探测未通过。
    const missNote = miss.map((id) => {
      const st = inst && inst[id]
      const instOk = st && (st.status === 'ok' || st.status === 'skipped')
      return instOk ? `${id}（安装包已写入，但${id === 'cuda' ? '加载探测' : ''}未通过）` : id
    }).join('、')
    return { ok: false, note: `退出码 0，但 ${missNote} 仍不可用（可能装到一半被中断、装到了别的解释器，或包装上了但 import 仍失败；详见 deps\\download.out.log）` }
  }
  return { ok: true, note: `退出码 0，产物已复查` }
}

/** 下载结束、复查之前必须做的事。2026-11-03 自审（issue #10 问题 2 的同族，漏在 GPU 行上）：
 *  cuda 装完后，面板那一行仍由 gpuStatus 的 5 分钟缓存给出 —— 于是「装完了」这段时间里
 *  复查照样判失败、download.log 还会写一行假失败。import 探针那套（dropImportCacheUnder）
 *  管不到 GPU 行，必须单独作废。hooks 注入是为了能真跑断言（C147），这段逻辑在事件回调里测不到。 */
function beforeRecheck(target, hooks = {}) {
  if (target === 'cuda' && typeof hooks.resetGpu === 'function') hooks.resetGpu()
  if ((target === 'ffmpeg' || target === 'all') && typeof hooks.resetFfmpeg === 'function') hooks.resetFfmpeg()
}

/** 一键下载：异步拉起插件自带的 fetch-deps 脚本，立刻返回日志路径（不等下载结束）。 */
function runDownload(target) {
  const script = join(SCRIPTS, 'fetch-deps.mjs')
  if (!existsSync(script)) return { started: false, why: '插件目录里没有 scripts/fetch-deps.mjs' }
  // issue #5（2026-10-31）：原来这张表没有 cuda，而面板的「GPU 运行库」行在没装时
  //   会渲染「一键下载」按钮（client.js 的 canDownload = !d.ok），点下去后端直接回
  //   「不支持的依赖：cuda」—— 两个平台都是死按钮，README 却写着「点那一行的下载」。
  //   现在脚本有 cuda 分支，这里放行。
  const allowed = ['ffmpeg', 'ytdlp', 'asr', 'ocr', 'model', 'cuda', 'all']
  if (!allowed.includes(target)) return { started: false, why: `不支持的依赖：${target}` }
  // issue #23：后端复核安装资格 —— 平台不适用时直接拒绝，不占用下载状态、不拉子进程。
  if (target === 'cuda' && !cudaRuntimeSupported()) {
    return { started: false, why: '不适用：macOS 不支持本插件的 CUDA 运行库安装途径（ASR 使用 CPU；其他依赖不受影响）' }
  }
  // issue #10 问题 3：同一目标（或与 all 交叉）重复点击必须直接拒，不能让两个子进程同时动 venv。
  const conflict = downloadConflict(target, DOWNLOADING)
  if (conflict) return { started: false, why: conflict }
  // 跨进程：本进程的 DOWNLOADING 是空的，但磁盘上的锁可能正被另一个宿主/窗口持有。
  // 回包是 targets.map 同步发出的，等不到子进程退出，所以这里同步读一次锁，
  // 能读到占用方就直接放进 results[i].why；锁在 spawn 之后才出现的那一半竞态，
  // 由下面 child.on('close') 读 outLog 本次增量那路兜住（两条路共用 lockBusyText 口径）。
  const busy = downloadLockBusy()
  if (busy) return { started: false, why: lockBusyText(busy, DEPS_LOCK_FILE) }
  DOWNLOADING.set(target, { at: Date.now(), pid: process.pid })
  // 第二阶段：本次安装的起点 —— 收尾只认 at >= startedAt 且 target 匹配的逐项复检结果。
  const startedAt = Date.now()
  const runId = randomUUID()
  downloadRuns.set(target, { runId, state: 'running' })
  // A 批第 2 段：宿主侧下载日志单行脱敏/限长（rules all in lib/diag.mjs）。
  const dlLog = (msg) => {
    try {
      appendBoundedLog(DOWNLOAD_LOG, `[${new Date().toISOString()}] ${sanitizeLogLine(msg)}`)
    } catch {}
  }
  dlLog(`开始下载 ${target}`)
  // 2026-11-02（fetch-deps 合一）：脚本从「Windows 走 powershell -File .ps1 / 其它走 bash .sh」
  //   改成两个平台都用 node 跑同一份 .mjs。
  //   用 process.execPath 而不是裸 'node'：保证子进程用的是同一个解释器；用户机器上
  //   'node' 未必在 PATH 里（尤其是 DSH 打包分发的情况）。
  //   issue #12：但「execPath 一定是 node」这个前提只在纯 node 宿主成立。Electron 宿主里
  //   execPath 是 DSH Desktop.exe，必须靠下面 spawn 显式带 ELECTRON_RUN_AS_NODE 让它以 node 模式启动。
  const cmd = process.execPath
  const args = [script, target]
  // 只在这一处定 runAsNode 的值：spawn 的 env 与 download.log 的解释器判定共用同一个来源，
  //   不许两处各写一份（写两份就会出现「日志说 true、实际没传」）。
  const runAsNode = '1'
  const isElectron = Boolean(process.versions?.electron)
  // G-04（2026-10-29）：那条「win32 下 detached:true 会让 powershell.exe 启动后 0.5 秒内
  //   以 exit code 0 退出、脚本一行都不执行」的坑随 powershell 一起消失了，但这一行**不因合并而改**：
  //   这次只换解释器，不顺带动进程生命周期。非 win32 仍用 detached（与合并前一致）。
  //   注意：不管 detached 与否，宿主在带 KILL_ON_JOB_CLOSE 的 Job Object 里，宿主一退出内核就把
  //   下载进程一起回收。所以面板文案只说「已开始」，不许承诺能跨宿主存活。
  // 2026-11-03（PR #8 回归修复）：这行在 fetch-deps 合一（e889822）时被删掉了，
  //   但下面 spawn 的选项与 download.log 的模板两处还在引用它 → 对象字面量求值就抛
  //   ReferenceError，被 try/catch 收成 {started:false}，路由回 HTTP 400。
  //   口径与 PR #4 一致：win32 必须 false，非 win32 保持 detached。
  //   154 条断言一条都没红 —— 因为它们只验"函数存在"，没验"函数体能求值"。
  const detached = !isWin()
  // A-下载黑洞（2026-10-29 二次修正）：子进程输出不再 stdio:'ignore'，也不再和宿主事件挤同一个文件——
  //   脚本自己的逐行输出写 deps\download.out.log；deps\download.log 只留宿主侧结构化事件
  //   （开始 / pid / detached / 退出码）。fetch-deps 脚本自己也会往 download.log 写关键节点和失败原因，
  //   两个文件合起来看：宿主确实拉起了进程 + 脚本到底跑到哪一步。
  const outLog = join(DEPS, 'download.out.log')
  // issue #12：记下本次 spawn 前 outLog 的大小。outLog 是 append 模式、旧内容一直在，
  //   所以「文件为空」不是判据，「本次一个字节都没长」才是脚本根本没跑起来的形状。
  let outSizeBefore = 0
  try { outSizeBefore = statSync(outLog).size } catch {}
  let outFd = null
  try { outFd = openSync(outLog, 'a') } catch {}
  // Publish one terminal result before releasing the target. No old child may clear its successor.
  const publish = (verdict, outText = '', steps = {}) => {
    const run = downloadRuns.get(target)
    if (run?.runId !== runId || run.state !== 'running') return
    const note = sanitizeWhy(verdict.note, 600)
    try { persistInstallFails(target, outText, { ...verdict, note }, steps) } catch {}
    downloadRuns.set(target, { runId, state: verdict.ok ? 'ok' : 'failed', note })
    dlLog(`${target} 结束，${note}${verdict.ok ? '（成功）' : '（失败）'}（详细输出见 deps\\download.out.log）`)
    DOWNLOADING.delete(target)
  }
  let child = null
  // stdout 和 stderr 分别持有解码器与行缓冲，避免不同流的字节或半行混接；
  //   完整行先按共享规则脱敏/限长，再立即写入 outLog（空行保留，outLog 增量口径不变）。
  try {
    child = runSpawn(cmd, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached,
      // G-04：显式透传环境变量——DSH 的 .env 代理机制（HTTP_PROXY/HTTPS_PROXY）靠子进程继承，
      //   不能指望 spawn 默认行为在以后被改掉。
      //   issue #12：再加 ELECTRON_RUN_AS_NODE，Electron 宿主里的 execPath 才不会以 app 本体启动。
      env: { ...process.env, ELECTRON_RUN_AS_NODE: runAsNode },
    })
  } catch (e) {
    if (outFd !== null) try { closeSync(outFd) } catch {}
    const why = downloadLaunchWhy(e)
    try { invalidateDepsProbeCaches() } catch {}
    publish({ ok: false, note: why })
    return { started: false, why }
  }
  dlLog(`${target} 进程已拉起：pid=${child.pid ?? '?'} detached=${detached} ` +
    `shell=${cmd} electron=${isElectron} runAsNode=${runAsNode === '1'}`)
  // A 批第 3 轮：使用共享流式原语 createStreamLineSanitizer；每路独立 decoder/行缓冲。
  const outStreams = []
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue
    const lines = createStreamLineSanitizer((safe) => {
      try {
        if (outFd !== null) writeSync(outFd, safe + '\n')
      } catch {}
    })
    outStreams.push(lines)
    stream.on('data', (chunk) => lines.push(chunk))
  }
  // 子进程拿的是自己那份句柄（Windows 继承 / POSIX fork），父进程这份等它退出/报错后再关
  let outClosed = false
  const closeOut = () => {
    if (outClosed) return
    outClosed = true
    if (outFd !== null) { try { closeSync(outFd) } catch {} outFd = null }
    // The guarded terminal publication owns the running-table entry, not the file descriptor.
  }
  // 非 detached 的子进程同样会异步报 spawn 失败（ENOENT/EACCES），必须接 error，否则带崩宿主
  let closing = false
  const finishLaunchError = (e) => {
    if (closing || outClosed) return
    const why = downloadLaunchWhy(e)
    dlLog(`启动失败 ${target}：${why}`)
    try { invalidateDepsProbeCaches() } catch {}
    closeOut()
    publish({ ok: false, note: why })
  }
  child.on('error', (e) => {
    if (closing || outClosed) return
    // A post-spawn control error is not proof that the process exited.
    if (child.pid) { dlLog(`${target} 进程事件：${sanitizeWhy(String(e?.message || '原因未知'), 240)}`); return }
    finishLaunchError(e)
  })
  // A-下载黑洞（后半）：记退出码。以前脚本崩在 pip install / 模型下载中途，
  //   日志里既没有 stdout 也没有退出码，排障无路。
  // E1-01（2026-10-30，P0）：退出码 0 不再直接写「成功」——先回查产物（depRows 会真跑
  //   resolveFfmpeg、在 venv 里真 import 一次）。异步，所以写完日志再 closeOut。
  //   失败路径不复查（省几秒），只有退出码 0 才值得问一句「东西真装上了吗」。
  child.on('close', (code, signal) => {
    if (closing || outClosed) return
    if (!child.pid && !signal) {
      // Allow an adjoining error event to supply its cause. If none arrives, decode a native errno when possible.
      let cause = {}
      if (Number.isInteger(code) && code < 0) {
        try { cause = { code: getSystemErrorName(code) } } catch {}
      }
      setImmediate(() => finishLaunchError(cause))
      return
    }
    closing = true
    // 收尾：先把各流的解码器尾字节冲掉，再各自把管道里最后一行没有换行的输出
    //   也脱敏落盘，然后判空/判锁/落失败现场。
    for (const lines of outStreams) lines.end()
    // issue #12：退出码 0 但 outLog 一个字节没长 → 脚本根本没跑起来。现场必须传进
    //   downloadVerdict，否则 R 分支永远走不到（C32 盯着 verdictCtx 这条链）。
    let emptyOutput = false
    if (outFd !== null) {
      try { emptyOutput = statSync(outLog).size <= outSizeBefore } catch {}
    }
    // 0.4.15 T3：本次 outLog 增量只读一次 —— 锁占用文案与失败原因透面板共用同一份现场。
    let outText = ''
    if (outFd !== null) {
      try { outText = readFileSync(outLog).subarray(outSizeBefore).toString('utf8') } catch {}
    }
    // 子进程因锁被占退 3 时，它已经把拒绝原因写进 outLog。只取本次增量
    // （outSizeBefore 是 spawn 前的字节数），免得翻出上一次下载留下的旧文案。
    // 同步回包拿不到这段，但它会进 download.log 的「结束」行，面板看日志时不再是光秃秃的退出码 3。
    let lockBusy = ''
    if ((code ?? 0) === 3 && outFd !== null) {
      try {
        const line = outText.split(/\r?\n/).find((l) => l.includes('已经有一个安装进程在跑'))
        if (line) lockBusy = `${line.trim()}；锁文件：${DEPS_LOCK_FILE}`
      } catch {}
    }
    const verdictCtx = { emptyOutput, shell: cmd, lockBusy }
    // 第二阶段：安装一结束（成功、失败、信号）就让所有依赖探测缓存失效，含在飞旧探测；
    //   否则 300s/5min 的旧正负缓存会盖住本次刚装好的结果。
    try { invalidateDepsProbeCaches() } catch {}
    const installStore = readInstallResults()
    const installSteps = installStepsForRun(installStore, target, startedAt)
    const hasInstallSteps = Object.keys(installSteps).length > 0
    const runVerdictCtx = { ...verdictCtx, install: { steps: installSteps, target } }
    const finish = (rows) => {
      let v = { ok: false, note: '安装进程已结束，未能确认结果' }
      try {
        v = downloadVerdict(target, code, signal, rows, runVerdictCtx)
        // publish() records this verdict exactly once.
      } catch {}
      // 0.4.15 T3 + 第二阶段：失败记录按本次安装复检结果逐项归因 ——
      //   PATH/env 可用不能替安装目标证明成功；all 部分失败只标实际失败项；成功清对应项。
      closeOut()
      publish(v, outText, installSteps)
    }
    if (code !== 0 || signal) {
      // 有逐项结果（例如 all 部分失败、或退出码非 0 但已写出各步结论）→ 按结果归因；
      //   没有逐项结果（锁占用、spawn 失败、被杀早退）→ 只写目标级失败、不动子项旧记录。
      finish(null); return
    }
    // 先作废「装完就过期」的缓存，再复查：cuda 走 GPU 缓存，asr/ocr 走 import 探针缓存
    beforeRecheck(target, { resetGpu: resetGpuCache, resetFfmpeg: invalidateFfmpegPolicy })
    depRows()
      .then((rows) => {
        const v = downloadVerdict(target, code, signal, rows, runVerdictCtx)
        if (v.ok) return finish(rows)
        // issue #10 问题 2：判失败先清掉目标 venv 的 import 探针缓存，再复查一次。
        //   探针可能在 venv 写完之前就跑过（用户日志：21:18:31 复查、python.exe mtime 21:19:50），
        //   那条 false 会被缓存挡住真正的重探。
        //   第二阶段：安装器已给出逐项复检结论时，成败以它为准，不再用 import 探针重探翻案。
        if (hasInstallSteps) return finish(rows)
        const dropped = dropImportCacheUnder(importCache, pysForTarget(target))
        if (!dropped) return finish(rows)
        dlLog(`${target} 复查失败，已清 ${dropped} 条探针缓存后重探`)
        return depRows().then(finish).catch(() => finish(rows))
      })
      .catch(() => finish(null))
  })
  child.unref()
  return { started: true, target, runId, log: DOWNLOAD_LOG, outLog }
}

/** 删 yt-dlp：只 unlink 插件依赖目录里那一个文件/链接；目录保留并说明，绝不递归删。 */
function deleteOneYtdlp() {
  const p = join(DEPS, isWin() ? 'yt-dlp.exe' : 'yt-dlp')
  const loc = (state, existed, why = '') => ({ id: 'ytdlp-bin', label: '插件依赖目录里的 yt-dlp', managed: true, existedBefore: existed, state, why, path: sanitizeDiagText(p) })
  let st
  try {
    st = lstatSync(p)
  } catch (e) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return makeDeleteResult('ytdlp', 'skipped', '本来就不存在', [loc('absent', false)])
    const why = sanitizeWhy(`无法检查 yt-dlp 路径（${e?.code || e?.name || 'UNKNOWN'}）`, 300)
    return makeDeleteResult('ytdlp', 'failed', why, [loc('failed', true, why)], [{ id: 'ytdlp-bin', label: '插件依赖目录里的 yt-dlp', managed: true, path: sanitizeDiagText(p), why }])
  }
  if (!st.isFile() && !st.isSymbolicLink()) {
    const why = 'yt-dlp 路径不是可删除的普通文件或链接（目录保留未动）'
    return makeDeleteResult('ytdlp', 'skipped', why, [loc('kept', true, why)])
  }
  try {
    unlinkSync(p)
    try {
      lstatSync(p)
      const why = '删除后文件仍然存在'
      return makeDeleteResult('ytdlp', 'failed', why, [loc('failed', true, why)], [{ id: 'ytdlp-bin', label: '插件依赖目录里的 yt-dlp', managed: true, path: sanitizeDiagText(p), why }])
    } catch (e) {
      if (e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR') {
        const why = sanitizeWhy(`删除后无法确认 yt-dlp 状态（${e?.code || e?.name || 'UNKNOWN'}）`, 300)
        return makeDeleteResult('ytdlp', 'failed', why, [loc('failed', true, why)], [{ id: 'ytdlp-bin', label: '插件依赖目录里的 yt-dlp', managed: true, path: sanitizeDiagText(p), why }])
      }
    }
    return makeDeleteResult('ytdlp', 'deleted', '', [loc('deleted', true)])
  } catch (e) {
    const why = sanitizeWhy(String(e?.message || e), 300)
    return makeDeleteResult('ytdlp', 'failed', why, [loc('failed', true, why)], [{ id: 'ytdlp-bin', label: '插件依赖目录里的 yt-dlp', managed: true, path: sanitizeDiagText(p), why }])
  }
}

/**
 * 删模型（K1 D-O33/D-O34/G02-F04）：只删 installHome 下 hub/models--Systran--faster-whisper-small。
 * 混在受管目录/仓库外的文件不动并进 kept；其它候选位置只读报告、不删。
 * 判据在 lib/model-delete.mjs（不收这里重写链接/realpath 判定）。
 */
function deleteOneModel() {
  const model = pyEnv().model
  const installHome = model.installHome
  const p = managedModelRepoPath(installHome)
  const copies = otherModelCopies(model.homes, installHome)
  const otherRemaining = copies.map((c) => ({ id: 'other-home', label: '其它候选模型位置', managed: false, path: sanitizeDiagText(c.path), why: '不在受管安装目录内，本次不删除' }))
  const foldKept = (items) => {
    const list = Array.isArray(items) ? items : []
    const out = list.slice(0, 20).map((k) => ({
      id: 'kept-entry',
      label: k.kind === 'dir' ? '受管目录内保留未动的目录' : '受管目录内保留未动的条目',
      managed: false,
      path: sanitizeDiagText(k.path),
      why: '不属于受管模型仓库（混放/容器/锁残留），保留未动',
    }))
    if (list.length > 20) out.push({ id: 'kept-more', label: `另外 ${list.length - 20} 项保留未动`, managed: false, path: '', why: '仅列前 20 项' })
    return out
  }
  const attachKept = (r, kept) => {
    if (kept.length) r.kept = kept
    return r
  }
  const loc = (state, existed, why = '', label = '受管模型仓库') => ({ id: 'model-home', label, managed: true, existedBefore: existed, state, why, path: sanitizeDiagText(p) })
  const ownRemaining = (why) => ({ id: 'model-home', label: '受管模型仓库', managed: true, path: sanitizeDiagText(p), why: sanitizeWhy(why, 300) })
  const info = inspectManagedModel(installHome)
  if (info.state !== 'managed') {
    let rawKept = []
    try { rawKept = listKeptModelEntries(installHome) } catch {}
    const kept = foldKept(rawKept)
    if (info.state === 'absent') {
      const why = otherRemaining.length ? '受管模型仓库本来就不存在，但其它候选位置仍有模型文件' : '受管模型仓库本来就不存在'
      return attachKept(makeDeleteResult('model', 'skipped', why, [loc('absent', false)], otherRemaining), kept)
    }
    const why = `受管模型仓库未删除：${info.why || info.state}`
    return attachKept(makeDeleteResult('model', 'skipped', sanitizeWhy(why, 300), [loc('kept', true, sanitizeWhy(info.why || '', 300))], otherRemaining), kept)
  }
  try {
    const outcome = removeManagedModel(installHome)
    const kept = foldKept(outcome.kept)
    if (!outcome.removed) {
      const skip = outcome.state === 'protected' || outcome.state === 'not-dir'
      const rawWhy = outcome.why || '受管模型仓库未能删除'
      const why = sanitizeWhy(`受管模型仓库未删除：${rawWhy}`, 300)
      const locs = [loc(skip ? 'kept' : 'failed', true, skip ? sanitizeWhy(rawWhy, 300) : why)]
      const rem = skip ? otherRemaining : [ownRemaining(rawWhy), ...otherRemaining]
      return attachKept(makeDeleteResult('model', skip ? 'skipped' : 'failed', why, locs, rem), kept)
    }
    if (otherRemaining.length) {
      const why = outcome.completeBefore === false
        ? '受管模型仓库已删除（原本不完整），但其它候选位置仍有模型文件'
        : '受管模型仓库已删除，但其它候选位置仍有模型文件'
      return attachKept(makeDeleteResult('model', 'partial', why, [loc('deleted', true)], otherRemaining), kept)
    }
    const why = outcome.completeBefore === false ? '受管模型仓库已删除（原本不完整）' : ''
    return attachKept(makeDeleteResult('model', 'deleted', why, [loc('deleted', true)]), kept)
  } catch (e) {
    const why = sanitizeWhy(String(e?.message || e), 300)
    return makeDeleteResult('model', 'failed', why, [loc('failed', true, why)], [ownRemaining(why), ...otherRemaining])
  }
}

/**
 * 删登录凭证：共享位置与旧依赖目录位置逐个看、逐个删、删后回读。
 * 两处都不存在 → skipped；删了一处另一处失败 → partial + remaining；全删掉才是 deleted。
 */
function deleteOneCredential() {
  const spots = [
    { id: 'shared', label: '共享位置', path: SHARED_CRED },
    { id: 'legacy', label: '旧依赖目录位置', path: LEGACY_CRED },
  ]
  const locations = []
  const remaining = []
  let anyDeleted = false
  let anyFailed = false
  for (const s of spots) {
    let st
    try {
      st = lstatSync(s.path)
    } catch (e) {
      if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') {
        locations.push({ id: s.id, label: s.label, managed: true, existedBefore: false, path: sanitizeDiagText(s.path), state: 'absent', why: '' })
        continue
      }
      anyFailed = true
      const why = sanitizeWhy(`无法检查凭证位置（${e?.code || e?.name || 'UNKNOWN'}）`, 300)
      locations.push({ id: s.id, label: s.label, managed: true, existedBefore: true, path: sanitizeDiagText(s.path), state: 'failed', why })
      remaining.push({ id: s.id, label: s.label, managed: true, path: sanitizeDiagText(s.path), why })
      continue
    }
    const base = { id: s.id, label: s.label, managed: true, existedBefore: true, path: sanitizeDiagText(s.path) }
    if (st.isDirectory() && !st.isSymbolicLink()) {
      anyFailed = true
      const why = '凭证路径是目录，保留未动（不递归删）'
      locations.push({ ...base, state: 'kept', why })
      remaining.push({ id: s.id, label: s.label, managed: true, path: sanitizeDiagText(s.path), why })
      continue
    }
    try {
      // 只 unlink 这份文件/链接本身；不递归删目录、不跟随链接。
      unlinkSync(s.path)
      try {
        lstatSync(s.path)
        anyFailed = true
        const why = '删除后文件仍然存在'
        locations.push({ ...base, state: 'failed', why })
        remaining.push({ id: s.id, label: s.label, managed: true, path: sanitizeDiagText(s.path), why })
      } catch (e) {
        if (e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR') {
          anyFailed = true
          const why = sanitizeWhy(`删除后无法确认凭证状态（${e?.code || e?.name || 'UNKNOWN'}）`, 300)
          locations.push({ ...base, state: 'failed', why })
          remaining.push({ id: s.id, label: s.label, managed: true, path: sanitizeDiagText(s.path), why })
        } else {
          anyDeleted = true
          locations.push({ ...base, state: 'deleted', why: '' })
        }
      }
    } catch (e) {
      anyFailed = true
      const why = sanitizeWhy(String(e?.message || e), 300)
      locations.push({ ...base, state: 'failed', why })
      remaining.push({ id: s.id, label: s.label, managed: true, path: sanitizeDiagText(s.path), why })
    }
  }
  if (!anyDeleted && !anyFailed) return makeDeleteResult('credential', 'skipped', '两处凭证均不存在，没有可清除的残留', locations)
  if (anyDeleted && !anyFailed) return makeDeleteResult('credential', 'deleted', '', locations)
  if (anyDeleted && anyFailed) return makeDeleteResult('credential', 'partial', '部分位置未能删除', locations, remaining)
  const firstFail = locations.find((l) => l.state === 'failed')
  return makeDeleteResult('credential', 'failed', firstFail?.why || '删除失败', locations, remaining)
}

/**
 * 删 GPU 运行库：必须走 pip uninstall——只删目录会留下 *.dist-info，
 * 重装时 pip 报「已安装」但文件没了。pip 返回后再回读 site-packages/nvidia：
 * 退出码 0 不等于清空。失败把脱敏后的 stderr 放 why。
 */
function deleteOneCuda() {
  const label = 'ASR 环境中的 GPU 运行库'
  const loc = (state, existed, why = '') => ({ id: 'nvidia-libs', label, managed: true, existedBefore: existed, state, why, path: '' })
  const rem = (why) => ({ id: 'nvidia-libs', label, managed: true, path: '', why })
  const py = venvAsr().find((p) => existsSync(p)) || ''
  if (cudaLibsBytes() <= 0) return makeDeleteResult('cuda', 'skipped', '还没装（或装在系统里，不归插件管），没什么可删的', [loc('absent', false)])
  if (!py) {
    const why = 'ASR 环境找不到，无法卸载 GPU 运行库'
    return makeDeleteResult('cuda', 'skipped', why, [loc('failed', true, why)], [rem(why)])
  }
  try {
    runExecFileSync(py, ['-m', 'pip', 'uninstall', '-y', 'nvidia-cublas-cu12', 'nvidia-cudnn-cu12', 'nvidia-cuda-nvrtc-cu12'], {
      timeout: 120000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (e) {
    try { resetGpuCache() } catch {}
    const why = sanitizeWhy(String(e?.stderr || e?.message || e), 300)
    const still = cudaLibsBytes() > 0
    return makeDeleteResult('cuda', 'failed', why, [loc('failed', true, why)], still ? [rem(why)] : [])
  }
  try { resetGpuCache() } catch {} // 清探测缓存，面板下一次轮询就能看到结果
  if (cudaLibsBytes() > 0) {
    const why = 'pip 卸载已返回，但 site-packages 下仍有 nvidia 运行库残留'
    return makeDeleteResult('cuda', 'failed', why, [loc('failed', true, why)], [rem(why)])
  }
  return makeDeleteResult('cuda', 'deleted', '', [loc('deleted', true)])
}

/**
 * 删除插件 deps 里的依赖（yt-dlp、模型目录、GPU 运行库、登录凭证）。
 * 2026-12-23 面板首批：返回逐目标 results（每项带 status/locations/remaining）与汇总
 *   { status, deleted, skipped }；只执行、不判「凭证确认值」——那条闸在 /delete 路由。
 * 迁移占用（进程内或锁 target=deps-migration）时所有目标都跳过；普通下载占用只跳过
 *   依赖类目标（yt-dlp/model/cuda）——凭证不经过 fetch-deps，不受普通下载阻塞。
 * 会改依赖目录的操作在整段执行期间持跨进程依赖锁（target=deps-delete），finally 必释放。
 */
function deleteDeps(targets) {
  const results = []
  const lockNow = downloadLockBusy()
  const depsIds = new Set(['ytdlp', 'model', 'cuda'])
  const busy = new Map()
  for (const t of targets) {
    const why = deleteBusyWhy(t, { lock: lockNow })
    if (why) busy.set(t, why)
  }
  let lock = null
  try {
    const needLock = targets.some((t) => depsIds.has(t) && !busy.has(t))
    if (needLock) lock = acquireDepsLock(DEPS, 'deps-delete')
    for (const t of targets) {
      if (busy.has(t)) { results.push(makeDeleteResult(t, 'skipped', sanitizeWhy(busy.get(t), 300))); continue }
      if (depsIds.has(t) && !lock) { results.push(makeDeleteResult(t, 'skipped', '另一个依赖操作正占用依赖锁，等它结束再删')); continue }
      if (t === 'ytdlp') results.push(deleteOneYtdlp())
      else if (t === 'model') results.push(deleteOneModel())
      else if (t === 'cuda') results.push(deleteOneCuda())
      else if (t === 'credential') results.push(deleteOneCredential())
      else results.push(makeDeleteResult(t, 'skipped', deleteGate({ id: t }, false, '').why))
    }
  } finally {
    if (lock) { try { releaseDepsLock(lock) } catch {} }
  }
  // 第二阶段：真的删掉了东西就整组作废依赖探测缓存，含在飞旧探测。
  if (results.some((r) => r.status === 'deleted' || r.status === 'partial')) { try { invalidateDepsProbeCaches() } catch {} }
  return { results, ...summarizeDeleteResults(results) }
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  // A 批第 2 段：失败响应的 why 字段统一脱敏/限长；成功响应的数据字段保持原样。
  const out = obj && typeof obj === 'object' && obj.ok === false ? sanitizeWhyFields(obj) : obj
  res.end(JSON.stringify(out))
}

/** 写端点的同源闸：Host 必须是回环（挡 DNS rebinding），Origin 主机名须等于 Host，sec-fetch-site 只认 same-origin/none。 */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"])
/** 从 Host 头取主机名：同时支持 example.com:3080 与 [::1]:3080。 */
function hostNameOf(value) {
  const raw = String(value ?? "").trim().toLowerCase()
  if (!raw) return ""
  if (raw.startsWith("[")) {
    const close = raw.indexOf("]")
    return close >= 0 ? raw.slice(0, close + 1) : raw
  }
  const colon = raw.lastIndexOf(":")
  return colon >= 0 && /^\d+$/.test(raw.slice(colon + 1)) ? raw.slice(0, colon) : raw
}
function sameOriginBlocked(req) {
  // P1（2026-10-28 全量检查）：Host 是请求方随便写的头，挡不住「宿主把 webServer 绑到 0.0.0.0」的情况——
  //   局域网内 `curl -H 'Host: 127.0.0.1' -H 'Origin: http://127.0.0.1' -H 'Content-Type: application/json'
  //   -X POST .../delete -d '{"target":"credential"}'` 能一路过掉下面所有判据。
  //   真正靠得住的对端地址只有 socket.remoteAddress，先加一条回环兜底（全文原来 0 处 remoteAddress）。
  const peer = String(req.socket?.remoteAddress || '')
  if (peer && !/^(::1|::ffff:127\.|127\.)/.test(peer)) {
    return `非本机请求被拒绝（对端地址 ${peer} 不是回环）`
  }
  // K3 A07-F01（2026-12-24）：真实宿主 dsh-host-webserver 把 http.createServer 的原生 IncomingMessage 直传路由，
  // TCP 连接必有 socket.remoteAddress。缺对端无法确认是不是本机，写请求一律 fail-closed；GET/HEAD 只读仍交给 Host 等判据。
  // 缺 Origin 不一概拒（见下方 issue #2 P1-1：桌面壳同源 fetch 不带 Origin），两种情形分开验。
  {
    const m = String(req.method || 'GET').toUpperCase()
    if (!peer && m !== 'GET' && m !== 'HEAD') return '无法确认对端地址（缺少 socket.remoteAddress），写请求已拒绝'
  }
  const host = hostNameOf(req.headers?.host)
  // DNS rebinding：攻击者把自己的域名解析到 127.0.0.1，Origin 与 Host 就都是他自己的域名，
  // 只比两者相等挡不住（Host/Origin 同为 evil.example:3080 时返回 200）。
  // 所以先要求 Host 是回环，再比 Origin。
  if (!LOOPBACK.has(host)) return "非本机请求被拒绝（Host 必须是回环地址）"
  const method = String(req.method || 'GET').toUpperCase()
  const mutating = method !== 'GET' && method !== 'HEAD'
  const origin = req.headers?.origin
  const site = req.headers?.["sec-fetch-site"]
  // 14-6：写操作必须带 Origin 且同源。不带 Origin 的（curl 直打、旧浏览器）一律拒——
  // 原本 `if (origin)` 是可选的，等于裸 POST 没有任何同源校验。
  // issue #2 P1-1 修正：DSH 桌面端壳层的同源 fetch **不带 Origin**（复现：
  //   无 Origin 的 POST → 403「缺少 Origin 头」，面板所有写操作全废）。改成有 Origin 才严格同源，
  //   没 Origin 时只拒 sec-fetch-site 明确写着跨站的（cross-site / same-site），
  //   其余交给下面「必须 application/json」那条兜——CSRF 的简单请求向量走不到这里。
  if (mutating && !origin) {
    if (site === "cross-site" || site === "same-site") {
      return `跨站写请求被拒绝（缺少 Origin 且 sec-fetch-site=${site}）`
    }
  }
  if (origin) {
    let oh = ""
    try { oh = new URL(origin).hostname } catch { return "非法 Origin 头" }
    if (oh !== host && !(LOOPBACK.has(host) && LOOPBACK.has(oh))) return "跨源访问被拒绝"
  }
  // 14-6：写操作必须是 application/json。text/plain / form-urlencoded / multipart 这种
  //「简单请求」不触发 CORS 预检，是 CSRF 经典向量；面板的 fetch 一律带 content-type: application/json。
  if (mutating) {
    const ct = String(req.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase()
    if (ct !== 'application/json') return `跨站写请求被拒绝（Content-Type 必须是 application/json，收到：${ct || '无'}）`
  }
  // site 在上面写操作分支已取过（2026-10-28 issue #2 P1-1），这里直接复用，不要重复声明。
  if (site && site !== "same-origin" && site !== "none") return `跨站请求被拒绝（sec-fetch-site=${site}）`
  return null
}

/**
 * 读 POST 的小 JSON body（64 KB 字节上限），返回 plain object。
 *
 * 状态通过不可枚举 Symbol.for('bili-watch.bodyState') 携带，由 readBodyOrReply 决定回包：
 *   empty（空体/空白）→ {}；ok → 解析后的对象；
 *   too-large → 413；bad-json / bad-shape / incomplete → 400（详见 readBodyOrReply）。
 * 超 65536 字节的当刻立即结算，不等 end，不 destroy socket（C118 防挂死契约）；
 * 超限与坏 JSON 绝不会被保存类端点当成 {} 写默认值（K3 A07-F04）。
 * 函数内只用全局标识符，保持 C118 用 new Function 逐字抠出独立运行可测。
 */
function readJsonBody(req) {
  // K3 A07-F04（2026-12-24）：结果值保持可 JSON 序列化的 plain object（C118 契约与路由 `{}` 用法不变），
  // 用不可枚举的 Symbol 标记区分空体/正常/超限/坏JSON/非对象JSON/截断或中断，由 readBodyOrReply 决定是否回 400/413。
  // 函数内只用全局（Promise/Buffer/JSON/Object/Symbol），保证 C118 用 new Function 逐字抠函数可独立运行。
  return new Promise((resolve) => {
    let settled = false
    let tooBig = false
    let size = 0
    let chunks = []
    const finish = (obj, state) => {
      if (settled) return
      settled = true
      try { Object.defineProperty(obj, Symbol.for('bili-watch.bodyState'), { value: state, enumerable: false }) } catch {}
      resolve(obj)
    }
    // 上游已把流读完（例如测试把 Readable 先 pipe 过）：立即按空体结算，防永久挂起
    if (req && req.readableEnded === true) return finish({}, 'empty')
    req.on('data', (d) => {
      if (settled || tooBig) return
      const buf = Buffer.isBuffer(d) ? d : Buffer.from(d)
      size += buf.length
      if (size > 65536) { tooBig = true; chunks = []; size = 0; return finish({}, 'too-large') }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (settled) return
      if (tooBig) return finish({}, 'too-large')
      if (req.complete === false) return finish({}, 'incomplete')
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return finish({}, 'empty')
      let parsed
      try { parsed = JSON.parse(text) } catch { return finish({}, 'bad-json') }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return finish({}, 'bad-shape')
      finish(parsed, 'ok')
    })
    req.on('aborted', () => finish({}, 'incomplete'))
    req.on('error', () => finish({}, 'incomplete'))
    req.on('close', () => {
      if (settled) return
      // 'end' 在真实 Node IncomingMessage 上先于 'close' 触发；走到这里说明流没正常收尾就关了
      finish({}, 'incomplete')
    })
  })
}
/**
 * 保存/执行类端点统一读取入口：坏 JSON / 非对象 JSON / 超 64 KB / 截断或连接中断一律在写入前回 4xx 并返回 null，
 * 不再静默按 `{}` 继续执行（以前超限/坏 JSON 会被当空对象写默认值）。
 * 合法空体与 `{}` 返回 {}（各端点自行决定省略默认值或要求必填内容）。
 */
async function readBodyOrReply(req, res) {
  const body = await readJsonBody(req)
  const state = body && body[Symbol.for('bili-watch.bodyState')]
  if (!state || state === 'ok' || state === 'empty') return body || {}
  const status = state === 'too-large' ? 413 : 400
  const why = state === 'too-large'
    ? '请求体超过 64 KB 上限，未执行任何写入或操作'
    : state === 'bad-json'
      ? '请求体不是有效的 JSON，未执行任何写入或操作'
      : state === 'bad-shape'
        ? '请求体必须是 JSON 对象，未执行任何写入或操作'
        : '请求体未完整送达或连接中断，未执行任何写入或操作'
  if (!res.writableEnded && !res.destroyed) sendJson(res, status, { ok: false, why, code: state })
  return null
}

/**
 * 把 "text BV1xx --cred path --step 2" 拆成斜杠层要用的结构（1544 起由 SLASH_FLAGS 驱动）。
 *
 * `opts` 是**一次解析的结果**：子进程 argv（extra）和宿主自己的截断（full / head）都从它取，
 * 不再各拿原始字符串再猜一遍。
 *
 * 三条原来会出错的口径：
 *   · `--x=值` 的值不再塞回 tokens —— 原来 `--fresh=0` 把 `0` 顶成 BV（真 BV 退成第二个位置参数），
 *     `--fresh=false` 回退成「开关开启 + 多一个没人读的位置参数」；
 *   · 布尔值走 boolValueOf（与 CLI 的 flagFromArgv 同一份 FALSY 表）：`=false/=0/=off/=空` 是关；
 *   · 带值选项后面紧跟另一个 `--flag`、或已经到结尾时记 missingValues，
 *     不再把下一个选项吞成值（原来 `--step --fresh` 会把 `--fresh` 当成 step 的值）。
 */
function parseCommandLine(raw) {
  const input = String(raw ?? '')
  const tokens = Array.from(input.matchAll(/\S+/g))
  const command = tokens.shift()?.[0] || ''
  const spans = []
  const positionals = []
  const opts = Object.create(null)
  const equalsValues = new Set()
  const unknownFlags = []
  const missingValues = []
  let badOut = false
  while (tokens.length) {
    const match = tokens.shift()
    const t = match[0]
    if (!t.startsWith('--')) {
      // 非选项 token 都当位置参数收着：BV / 搜索词 / 评论条数都可能出现在选项前后
      positionals.push(t)
      spans.push([match.index, match.index + t.length])
      continue
    }
    const eq = t.indexOf('=')
    const name = (eq >= 0 ? t.slice(0, eq) : t).slice(2)
    const kind = SLASH_KIND.get(name)
    if (!kind) {
      // 未知 flag 不再静默吞，收集后给拼写提示（与终端 look.mjs 对齐）
      unknownFlags.push(`--${name}`)
      continue
    }
    if (kind === 'bool') {
      const on = eq >= 0 ? boolValueOf(t.slice(eq + 1)) : true
      // 与 CLI 的 flagFromArgv 一致，重复布尔选项取首次出现的值。
      if (!(name in opts)) opts[name] = on
      continue
    }
    let value
    if (eq >= 0) {
      value = t.slice(eq + 1)
    } else if (tokens.length && !tokens[0][0].startsWith('--')) {
      value = tokens.shift()[0]
    } else {
      missingValues.push(`--${name}`)
      continue
    }
    // 斜杠命令层与工具层同一口径：--out 只允许工作区内的相对路径
    if (name === 'out' && /^([/\\]|[A-Za-z]:|~)|\.\./.test(value)) {
      badOut = true
      continue
    }
    // 与 CLI 的 optFromArgv 一致，首个等号值优先，否则取首个空格值。
    if (!(name in opts) || (eq >= 0 && !equalsValues.has(name))) opts[name] = value
    if (eq >= 0) equalsValues.add(name)
  }
  const { bv = '', targetError = '' } = slashTarget(command, input, positionals, spans)
  return { command, bv, positionals, opts, badOut, unknownFlags, missingValues, targetError }
}

function slashTarget(command, raw, parts, spans) {
  const role = slashTargetOf(command)
  if (role === 'keyword') return { bv: slashSearchKeyword(parts) }
  if (role === 'source-and-count') return { bv: parts[0] } // lookup 单独读取第二位置的评论数量
  if (role !== 'source' && role !== 'path') return {}
  if (!parts.length) return role === 'path' ? { targetError: '缺少文件路径：/bili local <文件路径>' } : {}
  // 已独立给出裸号/URL 时，后续普通文字不是目标的一部分，兼容旧式选项位置。
  // 仍禁止选项穿过标题（即使其值顺手吃掉标题的闭合括号），不改变选项的准入规则。
  if (role === 'source' && /^(?:https?:\/\/\S+|BV[0-9A-Za-z]{10}|av\d+)$/i.test(parts[0])) {
    const titles = spans.slice(1)
    const interrupted = titles.some(([a], i) => i && /\S/.test(raw.slice(titles[i - 1][1], a)))
    const closing = { '【': '】', '《': '》', '「': '」', '『': '』', '“': '”', '"': '"' }
    const groupedFlag = titles.some(([a]) => {
      const close = closing[raw[a]]
      if (!close) return false
      const end = raw.indexOf(close, a + 1)
      return /\s--\S/.test(raw.slice(a + 1, end < 0 ? raw.length : end))
    })
    if (interrupted || groupedFlag) return { targetError: '目标中间含选项：请把选项放在完整路径或分享文案的前面或后面。' }
    return { bv: parts[0] }
  }
  // 路径和分享文案是连续的一段原文。不得跨选项拼路径，或把标题里的 --out 等当作操作。
  const start = spans[0][0], end = spans[spans.length - 1][1]
  const target = raw.slice(start, end)
  if (spans.some(([a], i) => i && /\S/.test(raw.slice(spans[i - 1][1], a)))) {
    return { targetError: '目标中间含选项：请把选项放在完整路径或分享文案的前面或后面。' }
  }
  if (role === 'source') {
    // 需要识别整段的分享文案交给 CLI resolveSource。
    // 有尾随选项且多词目标不以链接或闭合标题结尾时，无法区分选项与文案，宁可提示重排。
    if (parts.length > 1 && raw.slice(end).trim() && !/^https?:\/\//i.test(parts.at(-1)) && !target.endsWith('】'))
      return { targetError: '分享文案与尾部选项的边界不明确：请将选项放在文案前，或只贴视频链接。' }
    return { bv: target }
  }
  // 只去整条路径外的一对英文双引号；不做 shell 转义，不按文件存在性选路径。
  const quoted = /^"([^"]*)"$/.exec(target)
  if (target.includes('"') && !quoted) return { targetError: '路径引号不配对或有多组：请用一对英文双引号包住完整文件路径。' }
  const bv = quoted ? quoted[1] : target
  if (!bv.trim() || bv.startsWith('--')) return { targetError: '缺少可用文件路径。以 -- 开头的文件名请加目录前缀。' }
  return { bv }
}

// 仅组合 search 的位置参数；选项及其值已分离，comments 等仍保留独立位置。
function slashSearchKeyword(parts) {
  const text = parts.join(' ')
  if (text === '""') return ''
  if (parts.length < 2) return text // 原先单词两侧的双引号是字面字符
  const group = /^"([^"]*)"$/.exec(text)
  if (!group) return text // 内部或未配对的双引号不猜测
  const inner = group[1].trim()
  // CLI 会把 -- 开头的 argv 当选项，不能因去引号把用户文本变成选项。
  return inner.startsWith('--') ? text : inner
}

// 斜杠入口的 G06 严格校验：值域（与 CLI/工具共用 flagValueError）+ 命令接受度。
// 未知 flag / 缺值仍由 lookup 报（parseCommandLine 已收集），这里只管已解析出来的已知参数。
// 与 CLI 的 warn-only 不同：斜杠入口在 spawn 之前直接拒绝，别把无效参数交给子进程。
function slashArgsError(command, opts) {
  const errors = []
  for (const [name, value] of Object.entries(opts)) {
    if (SLASH_KIND.get(name) === 'bool') continue
    const bad = flagValueError(name, value)
    if (bad) errors.push(bad)
  }
  const unaccepted = unacceptedFlagNames(command, Object.keys(opts).filter((n) => SLASH_KIND.has(n)), { entry: 'slash' })
  if (unaccepted.length) errors.push(`command=${command} 不接受参数 ${unaccepted.map((n) => `--${n}`).join('、')}`)
  return errors.join('；')
}

// 编辑距离（Levenshtein 简化）：给未知 flag 找最像的已知 flag，距离 ≤2 才提示「你是想用 X 吗」
function suggestFlag(unknown) {
  let best = null
  let bestDist = Infinity
  for (const k of KNOWN_FLAGS) {
    const a = unknown.replace(/^--/, '')
    const b = k.replace(/^--/, '')
    if (!a || !b) continue
    const m = a.length
    const n = b.length
    const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)])
    for (let j = 0; j <= n; j++) dp[0][j] = j
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    if (dp[m][n] < bestDist) { bestDist = dp[m][n]; best = k }
  }
  // 自指不算建议：表里不再有 CLI 专属词之后，这条仍然要防「未知参数 X，你是想用 X 吗」。
  if (bestDist <= 2 && best && best !== unknown) return `未知参数 ${unknown}，你是想用 ${best} 吗`
  return `未知参数 ${unknown}`
}

// 0.4.16 施工二：text 失败回退时，CLI 把可原样执行的下一步单独打一行（前缀同源 consts）。
//   宿主把这一行从诊断里摘出来、提到拼接结果最前面，保证它进模型可见的 head 窗口；
//   只对 text 生效，其他命令的诊断顺序一字不动。其余 stderr 诊断保留原顺序。
function splitNextStep(command, err) {
  if (command !== 'text') return { nextStep: [], restErr: String(err || '') }
  const nextStep = []
  const rest = []
  for (const line of String(err || '').split(/\r?\n/)) {
    if (line.trim().startsWith(NEXT_STEP_PREFIX)) nextStep.push(line.trim())
    else rest.push(line)
  }
  return { nextStep, restErr: rest.join('\n').trim() }
}

async function lookup({ command, bv, positionals = [], extra = [], badOut = false, unknownFlags = [], missingValues = [], signal = null }) {
  if (badOut) return { ok: false, text: '--out 只接受工作区内的相对路径（不能用绝对路径、盘符、~ 或 ..）' }
  if (unknownFlags.length) return { ok: false, text: unknownFlags.map(suggestFlag).join('；') }
  // 1544：带值选项缺值单独报，别让用户以为「参数没生效是因为命令不认它」。
  if (missingValues.length) {
    return { ok: false, text: missingValues.map((m) => `${m} 需要一个值（写成 ${m} 值 或 ${m}=值）`).join('；') }
  }
  if (!command || !SLASH_COMMAND_NAMES.includes(command)) {
    return { ok: false, text: `用法：/bili <${SLASH_COMMAND_NAMES.join('|')}> <BV> [--step 2] [--cred 凭证路径]` }
  }
  if (!['clean', 'login', 'hot', 'search'].includes(command) && !bv) {
    return { ok: false, text: `缺少 BV 号，用法：/bili ${command} <BV>` }
  }
  if (command === 'search' && !bv) {
    return { ok: false, text: '缺少搜索关键词，用法：/bili search <关键词>' }
  }
  const args =
    command === 'clean'
      ? ['clean']
      : command === 'login'
        ? ['login', ...extra]
        : command === 'hot'
          ? ['hot', ...extra]
          : command === 'comments' && String(positionals[1] || '').trim()
            ? [command, bv, String(positionals[1]).trim(), ...extra]  // T34-P0-3：评论条数是第二个位置参数，别静默丢掉
            : [command, bv, ...extra]
  const r = await runLook(args, { signal })
  // login 只生成二维码，真正的登录成功由面板 poll 写；命令层不记 lastRun，避免「生成成功」被读成「已登录」
  if (command !== 'login') writeLastRun(command, r.code, r.ms)
  const failed = r.code !== 0
  const err = String(r.err || '').trim()
  const out = String(r.out || '').trim()
  // B组（T36/T41）：--out 成功时 stdout 为空，stderr 有 look.mjs 打的「✓ 已写入 <path>」；
  // 从 stderr 提取路径上报给模型，否则模型拿到「没有输出」且 code=0 时 last-error.json 不存在。
  let outWrittenPath = null
  if (!failed) {
    // E6：原来用 (.+) 取到行尾，把「（source=text）」这类注记一起吞进路径。
    outWrittenPath = extractWrittenPath(err)
  }
  // A3（2026-10-27）：成功分支里也读 stderr，把含 ⚠ 的警告行拼到结果末尾（一行「警告：…」）；
  //   不含 ⚠ 的进度/日志行照旧丢弃，不污染给模型的正文。
  let warnLines = []
  if (!failed && err) {
    warnLines = err.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.includes('⚠'))
  }
  const parts = []
  if (failed) parts.push(`（${command} 失败，退出码 ${r.code ?? '?'}）`)
  // text 失败回退：可执行下一步单独前置；其余 stderr 诊断保留原顺序，成功分支顺序不变。
  const { nextStep, restErr } = splitNextStep(command, err)
  if (nextStep.length) parts.push(...nextStep)
  // 失败时先给 stderr（诊断），再给 stdout（可能是半截数据）；成功时反过来（T31-3）
  if (failed ? restErr : out) parts.push(failed ? restErr : out)
  if (failed && out) parts.push(out)
  if (!parts.length) {
    if (!failed && outWrittenPath) {
      parts.push(`结果已写入 ${outWrittenPath}`)
    } else if (failed) {
      parts.push(`（${command} 没有输出，退出码 ${r.code ?? '?'}；完整日志见视频缓存目录下的 last-error.json）`)
    } else {
      parts.push(`（${command} 没有输出，退出码 ${r.code ?? '?'}）`)
    }
  }
  if (warnLines.length) parts.push('警告：' + warnLines.join('；'))
  // A 批第 2 段：工具失败的文本回包会拼子进程 stdout/stderr 与错误退出码，统一脱敏/限长；
  // 成功分支的正文与警告保持原样（正常成功输出不改）。
  if (failed && command === 'text' && r.verifiedFrame) {
    // 单独交付受信 IPC 结果；stderr/stdout（包括长诊断和格式化输出）仍完整走原脱敏。
    const head = parts.shift()
    const guide = NEXT_STEP_PREFIX + 'read_image ' + r.verifiedFrame
    return { ok: false, text: [head, guide, sanitizeWhy(parts.join('\n'))].filter(Boolean).join('\n'), unit: r.unit }
  }
  const text = parts.join('\n')
  return failed ? { ok: false, text: sanitizeWhy(text), unit: r.unit } : { ok: true, text, unit: r.unit }
}

// ── apply() 的五个子系统（2026-10-31）─────────────────────────────
// 原来是一个 425 行的函数：启动动作、斜杠命令、单链提示、工具注册、设置页端点全在里面。
// 拆的时候只搬不改——块内每一行都是原样搬过来的（缩进都没动）。
//   depsCfg() / readTuning() / readDepsCfg() 这些调用仍然在原来那一层，没顺手改成注入参数：
//   注入是行为改动，混在搬运里红了就分不清是谁弄坏的。

/** ① 进程级启动动作：缓存根初始化、按天数/总量清一次、deps 搬家排后台。 */
function bootCache(ctx) {
  // D98（2026-10-29）：缓存根与旧目录迁移在这里做（一个进程一次），不在模块加载期做——
  //   加载 ≠ 使用：宿主 dump 配置、跑 dsh 子命令时也会 import 这个模块，那些场景不该搬用户的目录。
  try {
    ensureCache()
  } catch (e) {
    // 这里**不能**调 cacheDir()——正因为初始化失败才走到这条分支，它一定会抛。
    //   用 previewCacheDir 打「本来打算用的路径」，与原来「保留 CACHE 的纯路径」同一个意思。
    ctx.logger?.warn?.(`[dsh-bili-watch] 缓存目录初始化失败，继续用 ${previewCacheDir(cacheWant())}：${String(e?.message || e)}`)
  }
  // 启动时按「天数 + 总量阈值」清一次缓存，不点按钮也不会无限涨
  try {
    const r = recordClean(autoCleanCache({ force: true }))
    if (r.removed) ctx.logger?.info?.(`[dsh-bili-watch] 自动清理缓存 ${r.removed} 个文件 / ${(r.bytes / 1048576).toFixed(1)} MB`)
    // M-05：删不掉的文件别再静默跳过，至少留一行可查的日志（被 ffmpeg/python 占用、只读、超长路径）
    if (r.failed?.length) ctx.logger?.warn?.(`[dsh-bili-watch] 自动清理缓存有 ${r.failed.length} 个文件没删掉：${r.failed.slice(0, 3).map((f) => f.name).join('、')}${r.failed.length > 3 ? ' 等' : ''}`)
  } catch {}

  // deps 搬家排后台（3 秒后，那时插件已注册完）。本次启动仍用包内那份。
  scheduleDepsMigration()
}

/** ② 斜杠命令：人敲，确定性执行，不花推理 token。 */
function registerSlashCommand(ctx) {
  // ① 斜杠命令：人敲，确定性执行，不花推理 token
  ctx.commands.register({
    definitionId: 'dsh-bili-watch',
    name: 'bili',
    description: '看 B 站视频内容：字幕 → 本地转写 → 抽帧 OCR，输出最可信的一份文本',
    input: {
      hint: `<${SLASH_COMMAND_NAMES.map((name) => (name === 'search' ? 'search 关键词' : name)).join('|')}> [BV] [--p N] [--step 2] [--days 3] [--order pubdate|click] [--cred 凭证路径] [--fast] [--scene] [--grid 3x3] [--at 12:30] [--format 值] [--out 路径] [--limit N] [--head N] [--full] [--verify] [--ffmpeg 路径] [--fresh] [--ocr] [--poll] [--check] [--mark-seen] [--no-time] [--asr-max 60000] [--key 轮询码]（${slashOutputHint()}）`,
    },
    handler: async (invocation) => {
      const rawInput = String(invocation?.rawInput ?? '').trim()
      const { command, bv, positionals, opts, badOut, unknownFlags, missingValues, targetError } = parseCommandLine(rawInput)
      const orderBad = orderError(opts.order)
      if (orderBad) return { kind: 'error', text: orderBad }
      // lookup 只会执行裸 clean。按原始输入检查，避免丢失预演、范围或删除方式。
      if (command === 'clean' && rawInput !== 'clean') {
        return { kind: 'error', text: '未执行清理。/bili clean 只支持无参数的全局普通清理。请在面板选择清理范围，或在命令行使用 bili-watch clean 加参数。' }
      }
      // G06：值域 / 命令接受度在 spawn 前拒绝（CLI 仍是 warn-only；入口契约不同，判据同源）。
      const slashBad = slashArgsError(command, opts)
      if (slashBad) return { kind: 'error', text: slashBad }
      // P2-18（2345 单）：unknownFlags 必须透给 lookup，否则拼错选项的 suggestFlag 提示永不触发。
      if (targetError && !unknownFlags.length && !missingValues.length && !badOut) return { kind: 'error', text: targetError }
      const extra = cliOptionArgv(command, Object.entries(opts))
      const r = await lookup({ command, bv, positionals, extra, badOut, unknownFlags, missingValues })
      // 直接返回清理回执，避免在刚清理过的缓存里再生成 clean.*.tool.txt。
      if (command === 'clean') return { kind: r.ok ? 'success' : 'error', text: r.text }
      // A8：斜杠命令带了 --full / --head 也透给 trimForModel（由它按 tuning 里的头长/总字数夹紧），这里不截断。
      //   1544：值取自 parseCommandLine 的 opts（同一次解析），不再回头扫 extra —— 那样 `--head=50` 会漏、
      //   `--full=false` 会被 `includes('--full')` 误判成开启。
      const fullOn = opts.full === true
      const headNum = Number(opts.head)
      const headOn = Number.isFinite(headNum) && headNum > 0 ? Math.floor(headNum) : null
      return { kind: r.ok ? 'success' : 'error', text: trimForModel(r.text, command, bv, false, { full: fullOn, head: headOn, unit: r.unit, noPersist: r.ok !== true }) }
    },
  })
}

/** ③ 单条链接软提示：只往消息流里加一条旁白，绝不替用户调用工具。 */
function registerAutoHint(ctx) {
  // ①-b 单条链接软提示：只往消息流里加一条旁白，绝不替用户调用工具
  //     开关落 deps/ui-config.json 的 autoHint（DEFAULT_UI_CFG 见上）
  try {
    if (createUserMessage && uiCfg().autoHint !== false) {
      const hinted = new Map() // message.id → true，同一条消息只提示一次
      const HINT_CAP = 500 // T31-P2-5：常驻 Map 不能无限涨，满了整体清空（只影响重复提示）
      const hint = (msg) => {
        const { ok, text } = textOfUserMessage(msg)
        if (!ok) return null
        const r = matchSingleVideoLink(text)
        if (!r.hit) return null
        const line = r.kind === 'short'
          // 短链：look.mjs 会先按公共 DNS 展开；展开失败才让用户贴 BV 号
          ? '[bili-watch] 这条消息只有一条 b23.tv 短链。要读内容就调 bili_watch，它会先按公共 DNS 展开短链；只有展开失败时才请用户贴 BV 号。不要凭短链猜内容。'
          : `[bili-watch] 这条消息只有一条 B 站视频链接（BV ${r.bv}）。要读内容就调 bili_watch（command=peek：先试 B 站 videoshot 官方截帧，成功时不下视频；取不到才回落下载 360p 约每分钟 1 MB + 抽帧约 2 秒）；用户没说要看时不要自己跑。`
        return createUserMessage({
          content: [{ type: 'text', text: line }],
          source: { kind: name, form: 'notice', summary: boundContextSummary?.('检测到单条 B 站视频链接') ?? '检测到单条 B 站视频链接' },
        })
      }
      ctx.on('agent/pre-step', async (payload, next) => {
        const decision = await next()
        try {
          if (decision.kind !== 'enter' || payload.step !== 1) return decision
          if (payload.signal?.aborted) return decision
          const fresh = []
          for (const msg of decision.messages) {
            if (msg?.source?.kind !== 'user') continue
            if (hinted.has(msg.id)) continue
            const extra = hint(msg)
            if (!extra) continue
            hinted.set(msg.id, true)
            if (hinted.size > HINT_CAP) hinted.clear()
            fresh.push(extra)
          }
          if (!fresh.length) return decision
          return { ...decision, messages: [...decision.messages, ...fresh] }
        } catch (e) {
          // 提示是旁白，出任何错都不许影响这一步
          try { ctx.logger?.info?.(`[dsh-bili-watch] 自动提示跳过：${e?.message ?? e}`) } catch {}
          return decision
        }
      })
    }
  } catch (e) {
    try { ctx.logger?.info?.(`[dsh-bili-watch] pre-step 钩子没挂上：${e?.message ?? e}`) } catch {}
  }
}

/** ④ 同名工具 bili_watch：模型可调，需要看视频时自己来。 */
function registerTool(ctx) {
  // ② 同名工具：模型可调，需要看视频时自己来，不依赖用户敲命令
  //    必须用 defineTool 包一层：ctx.tools.register 收的是编译好的 tool 对象，
  //    直接传 options 会让发往模型的 parameters 变成 null（报 INVALID_REQUEST: schema must be type "object"）。
  const toolsSvc = (() => { try { return ctx.get?.('tools') } catch { return null } })()
  if (defineTool && toolsSvc?.register) {
  toolsSvc.register(defineTool({
    name: 'bili_watch',
    description:
      '用户给出 B 站视频链接 / BV 号，要我看、总结、判断这条视频讲了什么、有没有坑、值不值得看时使用。读取一个 B 站视频的内容材料（只读、匿名）。优先级：字幕 → 本地 ASR 转写 → 抽帧 OCR。command=peek：只拿标题/简介/热评 + 均匀 5 帧（先试 B 站 videoshot 官方截帧接口，成功时不下视频；取不到才回落下载 360p 视频约每分钟 1 MB + 抽帧约 2 秒），用来先判断是口播还是画面，再决定走 text 还是 ocr；command=text 会按优先级自动降级并返回最可信的一份文本（推荐）；view=元数据与热评；comments=评论区；asr=强制本地转写；frames=抽帧（可加 ocr=true 顺带识别画面文字）；ocr=抽帧并识别画面文字；sub=只要字幕；search=按关键词搜视频（配 days 可只留最近 N 天发布的，结果按播放量降序，用来看「这几天有什么值得看」）；hot=综合热门榜（B 站按热度排的前 N 条）；danmaku=弹幕热区（观众在哪一段反应最集中，判断名场面在哪）；sheet=把 N 帧拼成九宫格一张图（看图省 token）；substrip=把底部字幕逐段竖拼成一张图（硬字幕视频最省）；local=本地视频/音频文件（路径传给 bv 字段，先尝试本地转写；带 ocr=true 时转写尝试后抽帧并识别画面文字；工具层没有只抽帧开关，也不访问 B 站网络）。多 P 视频用 p 指定第几个分P（默认 P1）。拿到文本后由你负责理解与总结。',
    parameters: {
      command: {
        type: 'string',
        required: true,
        enum: [...TOOL_COMMAND_NAMES],
        description: '要看哪一类材料；想要「讲了什么」的原料用 text，想先看有什么可看的用 search/hot。',
      },
      keyword: {
        type: 'string',
        description: 'command=search 时的搜索关键词（如「DeepSeek」「AI 编程」）。',
      },
      days: {
        type: 'integer',
        description: 'command=search 时只保留最近 N 天发布的（非负整数，0 表示不限；再按播放量降序）；不传则不限时间。',
      },
      bv: { type: 'string', description: 'BV 号（如 BV1xx411c7mD），或直接贴 B 站分享链接（https://www.bilibili.com/video/BV.../?...），会自动提取 BV 号。search/hot 不需要；command=local 时传入本地视频/音频文件路径（含空格原样传入，不要求 BV 或 URL）。' },
      p: {
        type: 'integer',
        description: '多 P 视频的分P序号（正整数，1 起）；不传默认 P1。',
      },
      step: {
        type: 'number',
        description: '抽帧间隔秒数（非负秒数，0 表示自动；frames/ocr/text 用）；不传则按视频时长自适应（长视频更疏，省 CPU）。',
      },
      ocr: {
        type: 'boolean',
        description: 'command=frames 时顺带识别画面文字；command=local 时在本地转写尝试后抽帧并识别画面文字（不要求 --frames，工具层也没有只抽帧开关）。',
      },
      fast: {
        type: 'boolean',
        description: 'command=text 时跳过本地转写，字幕拿不到就直接抽帧 OCR（画面类视频更快）。',
      },
      scene: {
        type: 'boolean',
        description: 'command=frames 时按画面变化点抽帧（吸附到变化最多的时刻，比等间隔更准，默认关）。',
      },
      grid: {
        type: 'string',
        description: 'command=sheet 时的格子，如 3x3 或 4x4（默认 3x3）。',
      },
      // C201/C202/C203：CLI 早有这几个参数，工具层 schema 没暴露，
      //   模型拿不到入口。只加字段与透传，不改任何既有键的含义。
      cred: {
        type: 'string',
        description: '登录凭证 JSON 路径（sub/text 拿 AI 字幕轨用）。不传走匿名。',
      },
      order: {
        type: 'string',
        enum: FLAGS.order.values,
        description: 'command=search 的结果排序：只接受 pubdate（按发布时间）或 click（按播放量）；不传/空值用默认综合抓取。',
      },
      at: {
        type: 'string',
        description: 'command=frames/sheet 精看某一刻，支持 750（秒）、12:30（分:秒）、12:30-13:10（区间）。',
      },
      ffmpeg: {
        type: 'string',
        description: 'ffmpeg 可执行文件路径；不传按 deps 目录 / PATH 依次找。',
      },
      asrMax: {
        type: 'integer',
        description: '转写时长闸门（正整数，毫秒），仅 B 站 text/asr 的本地转写生效（通用 URL 与 local 不应用）；超过就只出画面描述，不跑本地转写。',
      },
      markSeen: {
        type: 'boolean',
        description: 'command=text 时标记为已读。',
      },
      noTime: {
        type: 'boolean',
        description: 'text/sub 默认带 [mm:ss] 时间码，加这个退回纯文本。',
      },
      format: {
        type: 'string',
        description: '成功输出格式（按小写；缺省值见各命令）。规则由 lib/output-contract.mjs 派生：' +
          TOOL_COMMAND_NAMES.map((c) => `command=${c}：${toolFormatDescription(c)}`).join('；') +
          '。srt/md 等格式的时间戳与内容语义见 HELP/README。',
      },
      out: {
        type: 'string',
        description: '输出文件/目录（规则由 lib/output-contract.mjs 派生；只接受工作区内的相对路径）：' +
          TOOL_COMMAND_NAMES.map((c) => `command=${c}：${toolOutDescription(c)}`).join('；') +
          '。不传时结果打印到标准输出（图片类走默认落点）。',
      },
      head: {
        type: 'integer',
        description: '只取前 N 字/句（正整数，宿主回复层参数）：CLI 侧仅 B 站 text/sub/asr 的普通文本输出生效并给全文路径；--format json/srt/md/txt 等数据输出不截断、不应用 --head，通用 URL 的 text/asr 分支当前也不应用。comments --head 仅宿主回复层（斜杠与工具）生效，CLI comments 不生效（不认 --head，已按整体预算裁剪，--full 才放宽到 20000 并展开楼中楼）。宿主回复层按 head 截断回给模型的文本；超长 JSON 会整体落盘并返回文件路径，不截成半截 JSON。',
      },
      full: {
        type: 'boolean',
        description: '直接返回全文（工具层传 --full）。CLI 侧对 B 站 text/sub/asr 的普通文本输出直接打全文（--format json/srt/md/txt 等数据输出本身不截断；通用 URL 的 text/asr 当前不应用 --full）；comments 的 --full 用于展开楼中楼并放宽整体预算。宿主层把总上限提高到 20000 字（comments 同时展开楼中楼，仍受整体预算约束）；超长 JSON 整体落盘并返回路径，不返回半截 JSON。长视频文本较长，仅在需要完整内容时使用。',
      },
      verify: {
        type: 'boolean',
        description: 'command=text 的 B 站字幕分支：仅当字幕可疑（语速不在 2–8.5 字/秒，语速阈值可在设置中调整；字幕自称实验/钓鱼；关键词低命中只在语速异常时作补充）且 OCR 环境可用时，才抽 5 帧 OCR 与字幕比对，判断字幕是否与画面无关的诱饵。5 帧沿用 peek 的帧缓存（先试 B 站 videoshot 官方截帧，失败才回落下载抽帧；已有 peek 帧可复用），每次重新 OCR 比对；正常字幕不触碰画面，默认不开启。',
      },
      fresh: {
        type: 'boolean',
        description: 'command=B站 frames/peek/sheet/substrip 或 local 时跳过已有缓存强制重做：B 站 frames/sheet/substrip 重下源视频并重抽帧；peek 跳过 5 帧缓存，先重试 B 站 videoshot 官方截帧（成功时不下视频），失败才重下视频并抽帧；local 跳过本地转写与抽帧缓存重做。通用 URL 的 frames 分支当前不读取此参数（可能复用已有抽帧）；text/sub/asr 不接受 --fresh。默认复用缓存，只在怀疑缓存损坏或过期时用。',
      },
      limit: {
        type: 'integer',
        description: toolLimitDescription(),
      },
      num: {
        type: 'integer',
        description: 'command=comments 时取多少条顶层评论（正整数，默认 10）；只管顶层根数，每根楼中楼显示几条由输出策略决定，不合并成一个数。',
      },
    },
    output: {
      // 注意：DSH 的 output.schema 是「author-facing spec」，编译时 allowRequired=false，
      // 写 required（无论属性级还是顶层数组）会抛 JsonSchemaError: unsupported JSON schema。
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', description: '执行是否成功' },
          text: { type: 'string', description: '输出文本' },
        },
      },
      render: (args, value) => {
        const s = String(value?.text ?? '')
        // 失败要把 ok 说出来，否则模型会把错误提示当成视频内容（2026-10-26 T31-1）
        const head = value?.ok === false ? '⚠ 本次调用失败（ok=false），下面是错误信息，不是视频内容。' + String.fromCharCode(10) : ''
        // 渲染层只负责「呈现」，不负责「预算」——这是 0.4.20（2026-11-28）最小修复后的分工：
        //   ① 呈现：原样呈现 execute 返回的 text（head + s），单块 type=text，不改一字、不截断、
        //      不补任何句子；传入正文自己写了「已截断…路径」或提到文件路径也照原样给（C539 返修）。
        //   ② 失败前缀：value.ok===false 时加一行 ⚠ 前缀，防止模型把错误提示当成视频内容（T31-1）。
        //   ③ 预算在宿主层 trimForModel：按 toolTextCap/toolHead 夹紧回执字数、超限落盘
        //      <tag>.<ts>.tool.txt，并把「全文已存：<路径>」的续读路径写进 text 本身——所以这里
        //      看到的 text 可能已含路径，照原样呈现即可，绝不自己编路径或截断（旧二次截断已删）。
        return [{ type: 'text', text: head + s }]
      },
    },
    execute: async (args, execCtx) => {
      try {
      // G06：工具入口先按共享参数表校验——未知键、缺/错类型、非整数/越界、命令不接受字段
      //   全在 spawn 前拒绝；不再用手写 if 把无效值静默丢掉（CLI 仍是 warn-only）。
      const badArgs = toolArgsError(args)
      if (badArgs) return { ok: false, text: badArgs }
      // 三侧同一口径：--order 在组装子进程参数/调用 lookup 之前拒绝非法值（toolArgsError 已覆盖）。
      const orderBad = orderError(args.order)
      if (orderBad) return { ok: false, text: orderBad }
      // 14-7：模型取消这次工具调用时，把 abort signal 透传到看视频的子进程，1 秒内杀掉
      const signal = execCtx?.signal || null
      if (args.out !== undefined && args.out.trim() !== '') {
        const out = args.out.trim()
        // 工具层是模型可调的：只允许写工作区内的相对路径，挡住绝对路径 / 盘符 / .. 与家目录
        if (/^([/\\]|[A-Za-z]:|~)|\.\./.test(out)) {
          return { ok: false, text: '--out 只接受工作区内的相对路径（不能用绝对路径、盘符、~ 或 ..）' }
        }
      }
      const extra = []
      extra.push('--quiet') // 工具专用：正文与进度分流；不是模型可提交的字段。
      extra.push(...cliOptionArgv(args.command, toolOptionEntries(args)))
      if (args.command === 'hot') {
        const r = await lookup({ command: 'hot', bv: '', extra, signal })
        return { ok: r.ok, text: trimForModel(r.text, 'hot', '_hot', false, { full: args.full === true, head: args.head }) }
      }
      const target = args.command === 'search' ? String(args.keyword ?? '').trim() : String(args.bv ?? '').trim()
      if (args.command === 'search' && !target) return { ok: false, text: 'search 需要 keyword 参数（要搜什么词）' }
      if (!target) return { ok: false, text: '缺少 BV 号或分享链接' }
      // 0.4.12 G：num 是 comments 的第二个位置参数（lookup 认 positionals[1]）。
      //   只加这一个顶层条数维度；每根楼中楼显示几条是输出策略，不另设参数。
      const positionals = args.command === 'comments' && args.num !== undefined
        ? ['', String(args.num)]
        : []
      const r = await lookup({ command: args.command, bv: target, positionals, extra, signal })
      return { ok: r.ok, text: trimForModel(r.text, args.command, target, false, { full: args.full === true, head: args.head, unit: r.unit, noPersist: r.ok !== true }) }
      } catch (e) {
        // T41：别的 defineTool 都包了 try/catch，我们没包——runLook 抛错会让整轮失败
        // 9-10：除 text 外带 code/retryable/after，让调度层能区分可重试错误
        // A 批第 2 段：失败回包里的异常文本按统一规则脱敏/限长。
        return { ok: false, text: `工具执行异常：${sanitizeWhy(String(e?.message || e))}；可以先用 --fast 或换一个 BV 再试`, code: 'INTERNAL_ERROR', retryable: true, after: 5000 }
      }
    },
  }))
  } else {
    toolsWarning = '[dsh-bili-watch] 未找到 @deepseek-ai/dsh-tools，bili_watch 工具未注册（/bili 命令与插件面板不受影响）'
    console.warn(toolsWarning)
  }
}

/** ⑤ 设置页端点 /api/bili-watch：读盘状态 + 清缓存（唯一写操作是删本机缓存）。返回 dispose。 */
function registerPanelRoute(ctx) {
  // ③ 设置页：读盘状态 + 清缓存（只读优先；唯一写操作是删本机抽帧缓存目录）
  //   可选依赖 ctx.biliWatchOpenDir 仅服务判据：传了就用它开目录（假 opener 只记路径，
  //   不弹资源管理器），产品默认不传、照走系统文件管理器。
  //   ⚠ 必须包 try：cordis 的 ctx 是 Proxy，读**未声明**的属性直接 throw（不是返回
  //   undefined），`typeof ctx.x === 'function'` 也挡不住——它先抛再谈类型。判据夹具传的是
  //   普通对象，所以这条在夹具里永远绿、在真宿主里必炸（2026-12-03 实测：整个插件
  //   "1 entry did not activate" 没加载）。ctx.get?.() 走服务解析，查不到返回 null 不抛。
  const openDir = (() => {
    try { return typeof ctx.biliWatchOpenDir === 'function' ? ctx.biliWatchOpenDir : null } catch { return null }
  })()
  const ROUTE = '/api/bili-watch'
  // 多实例/重放路由守卫：同一路径只注册一次，后续实例跳过（T41-P0-1）。
  //   2026-11-04：认领必须先于 ctx.effect，**不能**改成「先注册成功再认领」——
  //   那样两个实例会各注册一个 handler，正好是 T41-P0-1 要防的那件事。
  if (!claimRoute(ROUTE)) return () => {}
  try {
    const disposeRoute = ctx.effect(
      () =>
        ctx.webServer.register({
          kind: 'prefix',
          path: '/api/bili-watch',
          handler: async (req, res) => {
            const blocked = sameOriginBlocked(req)
            if (blocked) return sendJson(res, 403, { ok: false, why: blocked })
            try {
              const url = new URL(req.url, 'http://127.0.0.1')
              if (req.method === 'GET' && url.pathname === '/api/bili-watch/status') {
                // 缓存子系统降级边界：autoCleanCache() 的结果本就只进 data.cache.lastAutoClean，
                //   与 cache 统计同属 cache 子系统，包进同一个 try。任一步抛错（典型：缓存根初始化
                //   失败时 cacheDir() 抛）就地转成结构化不可用态，其余子系统字段照常返回 200。
                //   绝不靠两处各判一次「初始化失没失败」——那会在将来改动时不同步。
                let cacheBlock
                try {
                  let cleaned = autoCleanCache()
                  // A2（0.4.8）：节流命中的那一轮不代表「上次为什么没清」。用最近一次非 throttled
                  //   的结果覆盖，否则面板 10 分钟里 74 次显示「节流中」、1 次才显示 locked/unknown。
                  if (cleaned?.skipReason?.state === 'throttled' && lastRealClean) cleaned = lastRealClean
                  else recordClean(cleaned)
                  cacheBlock = {
                    cache: { ...cacheStat(), ...cacheCfg(), dir: maskAbs(cacheDir()), lastAutoClean: cleaned,
                      defaultOut: String(depsCfg()?.defaultOut || ''), archive: archiveStatusSummary(), initFailed: false },
                  }
                } catch (e) {
                  const raw = String(e?.message || e)
                  // 1421 第3条：原始系统错误只进诊断侧；可见文案用受控中文。
                  //   cacheDir() 未初始化时抛的已是受控句，保留原样；其余（如运行期 EACCES）按错误类别归一。
                  const controlledPrefix = '缓存初始化失败，本次不使用缓存目录：'
                  const why = raw.startsWith(controlledPrefix) ? raw : initFailureWhy(e)
                  cacheBlock = {
                    cache: { ...cacheCfg(), dir: null, initFailed: true, why, error: 'cache-init',
                      // 1421 第3条：原始写盘错误只进诊断侧，面板不渲染；可见文案用受控中文。
                      diagnostic: [...initDiagnostic(), { target: 'status-cache-block', code: e?.code || '', raw }],
                      defaultOut: String(depsCfg()?.defaultOut || ''), archive: archiveStatusSummary(),
                      lastAutoClean: { removed: 0, bytes: 0, skipped: true, failed: [],
                        skipReason: { state: 'init-unavailable', why } } },
                  }
                }
                const cleaned = cacheBlock.cache.lastAutoClean
                // 2026-11-03 自审：?fresh=1 只由面板手点「刷新」带（8 秒轮询不带），
                //   用它跳过 GPU 的 5 分钟缓存与 import 探针的 30 秒缓存 —— 用户刚在终端里
                //   装完东西点刷新，不该看到 5 分钟前的结论。
                const fresh = url.searchParams.get('fresh') === '1'
                // 第二阶段：依赖配置（deps-config.json / 两个 FFmpeg 环境变量 / DEPS 根）被外部改了，
                //   不必等 TTL —— 先比指纹，变了就把全部依赖探测缓存失效再探。
                try { syncDepsCfgChange() } catch {}
                // GPU 探测一次就够：depRows 的 cuda 行与 data.gpu 用同一份结果，别各探一遍
                const gpuNow = await gpuStatus(fresh)
                // B3：FFmpeg 探测同样只探一次——结果连同探测轮次序号一起给面板判新旧。
                const ffInfo = await resolveFfmpegInfo({ fresh })
                // 2026-12-23 面板首批：锁只读一次，depRows 的行级动作资格（actions.*.busy）
                //   与下面 data.lock 用同一份读数，不在同一份回包里出现两个时刻的结论。
                const lockNow = downloadLockBusy()
                const depsNow = await depRows(gpuNow, { fresh, ffInfo, lock: lockNow })
                return sendJson(res, 200, {
                  ok: true,
                  data: {
                    // C8：面板显示插件版本。PLUGIN_VERSION 是
                    //   从 package.json 读的顶层常量；只加字段，不改任何既有键（加字段 = 兼容）。
                    version: PLUGIN_VERSION,
                    // C236b：面板「因回收站空间不足跳过 N 项 / X MB」的数据源，
                    //   只读进程内最近一次真实清理的结果，不在这里查回收站（单次 87ms，禁进轮询）。
                    skippedOverflow: lastSkippedOverflow || { count: 0, bytes: 0 },
                    skippedOverflowSource: lastSkippedOverflowSource,
                    credential: credState(),
                    // B3：本次 FFmpeg 探测轮次；面板按它判断旧探测结果是否晚到。
                    ffmpegProbeSeq: ffInfo.probeSeq ?? null,
                    deps: depsNow,
                    // T1（C423）：一键装全部的失败现场不挂单项行，顶层单独带给面板顶部提示。
                    allFail: pickAllFail(readDownloadFails()),
                    // issue #10 问题 3 建议 1 的后半句（「面板把按钮置灰」）：宿主内存里本来就有
                    //   这张表，暴露出去面板才知道该灰哪几行。只列目标名，不含 pid/路径。
                    downloading: Array.from(DOWNLOADING.keys()),
                    downloadRuns: Object.fromEntries(downloadRuns),
                    // issue #11 问题 3：跨进程锁要在面板可见。复用 downloadLockBusy()
                    //   （与 /download 预检、CLI lockState 同一份三态判定），不另写一套。
                    //   只带三个标量字段，不把锁文件绝对路径带进面板回包。
                    lock: (() => {
                      const lk = lockNow
                      if (!lk) return null
                      return { pid: lk.pid ?? null, target: lk.target ?? '', startedAt: lk.startedAt ?? 0 }
                    })(),
                    // 只报「哪个 .part、现在多大、算不算数」，
                    //   百分比由面板算 —— 分母是估算字符串，后端算不出真百分比。
                    //   activeDepIds 传 DOWNLOADING：没有进程在写它就判「无法测量」，
                    //   避免上次中断留下的状态变成一条永远不动的进度条。
                    download: downloadProgress(DEPS, { activeDepIds: DOWNLOADING.keys() }),
                    // GPU 三态给面板用（有卡有库 / 有卡无库 / 无卡）。
                    //   探测结果 5 分钟缓存，不随 8 秒轮询跑子进程。
                    gpu: gpuNow,
                    // cache 降级边界的产物（见上方 try 块）：initFailed 时是结构化不可用态，
                    //   面板据此显示「缓存目录不可用」，不渲染任何占用数字。
                    cache: cacheBlock.cache,
                    // 2026-12-03 C+D：旧缓存位置清单 + 可清理项 + 当前写入根，与 doctor 同一份 discover。
                    legacyCache: legacyStatus(),
                    tuning: readTuning(),
                    tuningDefaults: tuningDefaults(),
                    tuningRanges: tuningRanges(),
                    lastRun: readLastRun(),
                    ui: uiCfg(),
                    // 配置告警改成数组（坏文件 / 缓存回退各一条，不再互相覆盖）。
                    // 2026-12-03 C+D：旧缓存提示不再走 warnings 里的全盘扫描，
                    //   改由面板「旧缓存」区（legacyCache 字段 + legacyViewThrottled）承载。
                    warnings: [...cfgWarnings, toolsWarning, depsWarning, ...tuningFallbackWarnings(),
                      ...(() => {
                        // 工作根末段永远保证专用名（2026-12-03）：用户配了非专用名目录时，
                        //   实际写入其下的专用名子目录，用户配的原目录原地不动。
                        //   这条把「你配的」和「实际写入的」两处位置摆出来，避免误以为写进了原目录。
                        const wantDir = cacheWant()
                        if (!wantDir || isSpecialRootName(wantDir)) return []
                        let dir
                        try { dir = cacheDir() } catch { return [] }
                        return [`你配置的缓存位置 ${maskAbs(wantDir)} 不是专用根，实际写入 ${maskAbs(dir)}；原目录原地保留，不会被清理。`]
                      })(),
                    ].filter(Boolean),
                  },
                })
              }
              // 参数分层（阶段B）：GET /config 只读回参数表本身，供面板单独取一次
              // （/status 每 8 秒轮询一次，带全量 deps 扫描；这里只回五个数值）
              if (req.method === 'GET' && url.pathname === '/api/bili-watch/config') {
                return sendJson(res, 200, {
                  ok: true,
                  data: { tuning: readTuning(), defaults: tuningDefaults(), ranges: tuningRanges() },
                })
              }
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/cache/pick') {
                try {
                  const dir = await pickFolderDialog()
                  if (!dir) return sendJson(res, 200, { ok: false, why: '已取消' })
                  // 6-17：写 deps-config.json 可能失败（文件只读等），原来直接抛错被外层吞成 500，
                  // 面板可能显示已保存；这里显式回「保存失败」。
                  const w = writeDepsCfg({ cache: dir })
                  if (!w.ok) return sendJson(res, 500, { ok: false, why: `保存失败：${w.why || '未知错误'}` })
                  return sendJson(res, 200, { ok: true, data: { dir, restart: true } })
                } catch (e) {
                  return sendJson(res, 500, { ok: false, why: String(e?.message || e) })
                }
              }
              // C236b：确认框要算「将删除 N 项 / X MB」，只在点按钮那一下扫，绝不进 /status。
              // issue #15：同一个入口顺带给「占用 X / 本次可删 Y / 认不出 Z」三个数。
              // 2128 续派：面板挂载会显式请求一次；/status 的 8 秒轮询不走这里。
              // 首屏只统计。显式全清预览另取含内容摘要的确认清单。
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/cache/preview') {
                const dm = clearDeleteModeOf()
                if (dm.bad) return sendJson(res, 400, { ok: false, why: dm.why })
                if (url.searchParams.get('summary') === '1') {
                  const breakdown = cacheBreakdown(cacheDir(), { logsDir: defaultLogsRoot() })
                  return sendJson(res, 200, { ok: true, data: { breakdown } })
                }
                return sendJson(res, 200, { ok: true, data: fullClearPreview(dm.mode) })
              }
              // 仅在用户点选时准备清单，确认时消费同类预览的 token。
              const scopeRoute = /^\/api\/bili-watch\/cache\/(gen|bv|other)\/(preview|clear)$/.exec(url.pathname)
              if (req.method === 'POST' && scopeRoute) {
                const body = await readBodyOrReply(req, res)
                if (!body) return
                const [, family, action] = scopeRoute
                const bv = family === 'bv'
                const [preview, clear] = {
                  bv: [bvUnitPreview, removeBvUnits],
                  gen: [genUnitPreview, removeGenUnits],
                  other: [otherUnitPreview, removeOtherUnits],
                }[family]
                // C624：删除方式与 /cache/clear、/cache/legacy/clear 共用同一份取法。
                //   配置显式非法或读不出来时 400 停手（文件保留），请求体只是一次性覆盖。
                const dm = clearDeleteModeOf(body, { field: 'deleteMode', allowOverride: action === 'preview' || !bv || body?.videoAction === undefined })
                if (dm.bad) return sendJson(res, 400, { ok: false, why: dm.why })
                const mode = dm.mode
                if (action === 'preview' || (body?.confirmed !== true && Number(body?.confirmed) !== 1)) {
                  const data = preview(cacheDir(), { mode })
                  if (action === 'clear') data.needConfirm = true
                  return sendJson(res, 200, { ok: true, data: { ...data, mode } })
                }
                if (!Array.isArray(body?.tokens) || (body.extraTokens !== undefined && !Array.isArray(body.extraTokens)) ||
                  (body.sourceTokens !== undefined && !Array.isArray(body.sourceTokens))) {
                  return sendJson(res, 200, { ok: false, why: '确认清单缺失或格式不对，已停止清理（没有删除任何文件）。请重新预览点选', data: { removed: 0, needRepreview: true } })
                }
                if (!body.tokens.length) {
                  return sendJson(res, 200, { ok: false, why: '没有选择单元或帧批次', data: { removed: 0 } })
                }
                const ls = family === 'gen' ? genScopeLockStateForPanel(cacheDir(), body.tokens) : {}
                // 单元外的活锁只作如实回执，不阻塞——它不在本次删除对象里，扫到也不授予删除。
                const outsideNote = ls.outsideLive ? `；检测到单元外有活动任务锁（${ls.outsideLive}），与本次清理范围无关，未处理` : ''
                if (ls.state === 'locked' || ls.live) {
                  return sendJson(res, 200, { ok: false, why: '正在被占用：所选单元/批次有活动任务锁，已取消清理。等任务结束再清' + outsideNote, data: { removed: 0, locked: true, outsideLive: ls.outsideLive } })
                }
                if (ls.state === 'unknown') {
                  return sendJson(res, 200, { ok: false, why: `所选范围有目录读不出来（${ls.code}），已拒绝清理` + outsideNote, data: { removed: 0, unknown: true, reason: ls.reason, outsideLive: ls.outsideLive } })
                }
                // 与 legacy 路由同构的可选注入 ctx.biliWatchRecycleProbe：仅服务判据隔离环境依赖，
                //   回收站特有的容量闸 / 回收失败两档靠它把环境依赖换成确定性桩。真宿主不设这个属性，
                //   probe 为 null，clear 内部走 defaultProbe，生产行为完全不变。
                //   ⚠ 必须包 try：cordis Proxy 读未声明属性直接抛，typeof 也挡不住。
                const cleared = clear(cacheDir(), { mode, tokens: body.tokens, extraTokens: body.extraTokens, ttlMs: lockTtlMs(),
                  ...(bv ? { sourceTokens: body.sourceTokens, videoAction: body.videoAction } : {}),
                  ...cleanupProbeOf(ctx) })
                const changedCount = (cleared.skipped || []).filter((s) => s?.kind === 'changed').length
                // K4-B X06-F13：清理回执对顶层 why 与 data 内嵌套 why 统一按错误出口口径脱敏
                //   （不依赖 status code 是否失败；正常短诊断原样保留）。
                return sendJson(res, 200, sanitizeWhyFields({
                  ok: cleared.failed.length === 0,
                  why: (cleared.failed.length ? '部分删除失败' : undefined),
                  data: { removed: cleared.removedFiles, bytes: cleared.bytes, items: cleared.items,
                    skipped: cleared.skipped, failed: cleared.failed, mode, overflow: cleared.overflow, keptFiles: cleared.keptFiles,
                    ...(bv ? { removedPaths: [...cleared.direct, ...cleared.recycled], recycled: cleared.recycled, direct: cleared.direct,
                      sources: cleared.sources, sourceReport: cleared.sourceReport } : {}),
                    outsideLive: ls.outsideLive, outsideNote,
                    needRepreview: changedCount > 0, receipt: cleanupReceipt(cleared, { removedFiles: cleared.removedFiles }) },
                }))
              }
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/cache/clear') {
                const body = await readBodyOrReply(req, res)
                if (!body) return
                // K3 A07-F04：显式给出的规则值非法时写入前 400，不静默丢掉让清理继续跑
                if ((body.days !== undefined && (typeof body.days !== 'number' || !Number.isFinite(body.days) || body.days <= 0)) ||
                  (body.maxMb !== undefined && (typeof body.maxMb !== 'number' || !Number.isFinite(body.maxMb) || body.maxMb <= 0)) ||
                  (body.autoClean !== undefined && typeof body.autoClean !== 'boolean')) {
                  return sendJson(res, 400, { ok: false, why: '清理规则参数非法（days/maxMb 需为正数 number，autoClean 需为布尔值），未执行清理' })
                }
                const all = body?.all === true || Number(body?.all) === 1
                const confirmed = body?.confirmed === true || Number(body?.confirmed) === 1
                // 全清确认只授权预览所示的配置档。普通清理仍接受请求体的一次性覆盖。
                const dm = clearDeleteModeOf(body, { allowOverride: !all })
                if (dm.bad) return sendJson(res, 400, { ok: false, why: dm.why })
                const mode = dm.mode
                if (all && confirmed) {
                  const problem = fullClearConfirmationProblem(body, mode)
                  if (problem) return sendJson(res, 200, {
                    ok: false,
                    why: `${problem}，没有删除任何文件。请重新预览后再确认`,
                    data: { removed: 0, bytes: 0, skipped: [], failed: [], needRepreview: true, ...manualGate(true, false, false, true) },
                  })
                }
                // 第三件（0.4.11）：includeUnknown = 用户在确认框勾选后一次性显式授权删第二类文件。
                //   只在 removeAllOwned 的 all 分支透传；removeOwned（立即清理）永远只删第一类。
                const includeUnknown = body?.includeUnknown === true || Number(body?.includeUnknown) === 1
                // A1：patch 形态，只传这次真要改的字段（漏传 = 不改，不会抹掉 autoClean）
                const cfgPatch = {}
                if (Number.isFinite(body?.days)) cfgPatch.days = Math.max(1, Math.floor(body.days))
                if (Number.isFinite(body?.maxMb)) cfgPatch.maxMb = Math.max(100, Math.floor(body.maxMb))
                if (typeof body?.autoClean === 'boolean') cfgPatch.autoClean = body.autoClean
                if (Object.keys(cfgPatch).length) {
                  const wc = writeCacheCfg(cfgPatch)
                  if (!wc.ok) return sendJson(res, 500, { ok: false, why: `清理规则保存失败：${wc.why || '未知错误'}` })
                }
                // 两步确认：--all 第一次只回预览，一个字节都不删；必须带 confirmed=1 才真执行。
                //   后端也守这道，面板之外直接打 API 同样绕不过去。
                if (all && !confirmed) {
                  // 与 /cache/preview 共用单次快照实现；confirmed 真删分支仍从磁盘重新枚举。
                  return sendJson(res, 200, {
                    ok: true,
                    data: { needConfirm: true, ...fullClearPreview(mode) },
                  })
                }
                // A7（2026-10-27）：先查锁再清理——frames 下若有正在跑的抽帧锁，直接拒绝，
                //   不再像以前那样「先删完再补一句 warning」（锁外删会跟运行中的抽帧抢目录）。
                // A-3（2026-10-28 阶段A）：递归扫所有会写盘的子目录（限深度 3）。
                // C1（0.4.8）：升级成三态。locked 一律拒绝；unknown 默认拒绝，只有显式
                //   forceUnknown=1 且当前确实 unknown 才放行 —— 面板不给按钮，能力只走 CLI/API。
                // 活锁检查范围：带 tokens 的确认清理只扫「用户确认要删的那些顶层 entry」反推的 BV 子树
                //   与根级 meta 锁，避免删 BV_A 被 BV_B 正在写的活锁挡住；无 tokens 的老调用方走全根兜底。
                const confirmedTokens = Array.isArray(body?.tokens) ? body.tokens : null
                const clearScopes = confirmedTokens && confirmedTokens.length
                  ? scopesFromEntryNames(cacheDir(), confirmedTokens)
                  : rootScopes(cacheDir(), 'clear-root')
                const clearTtlMs = lockTtlMs()
                const ls = lockState(cacheDir(), clearTtlMs, { scopes: clearScopes })
                const forceUnknown = body?.forceUnknown === true || Number(body?.forceUnknown) === 1
                // forceUnknown 与 includeUnknown 语义不同，不许合并、不许互相复用：
                //   · forceUnknown 是「缓存根有目录读不出来（三态里的 unknown）时强制放行」，
                //     面板不给按钮，能力只走 CLI/API（见上面 C1 三态分支）。
                //   · includeUnknown 是「用户在确认框勾选后，显式授权删除第二类（明确可疑）文件」，
                //     只由 /cache/clear 的 all 分支透传给 removeAllOwned。
                //   一个关乎「读不全要不要硬清」，一个关乎「认不出归属要不要一并删」，互不替代。
                // 活锁是「有人在用」的确定事实，unknown 只是「有目录读不全」的不确定信息。
                //   forceUnknown 只能绕过后者，不能绕过有人正在写的事实；两者同时成立时 why 两条都写，
                //   不许只报一条。
                if (ls.state === 'locked' || ls.live) {
                  const held = ls.live || { lockPath: ls.lockPath, owner: ls.owner }
                  const readWhy = ls.state === 'unknown'
                    ? ` 另有目录读不出来（${ls.code}：${maskAbs(ls.path)}），forceUnknown=1 也不能绕过正在运行的任务。`
                    : ''
                  return sendJson(res, 200, {
                    ok: false,
                    why: `正在被占用：检测到正在运行的抽帧/转写任务（锁 ${maskAbs(held?.lockPath)}，pid ${held?.owner?.pid}），已取消清理。等任务跑完再清。${readWhy}`,
                    data: { removed: 0, bytes: 0, skipped: [], failed: [], locked: true, ...manualGate(all, true, ls.state === 'unknown', false),
                      ...(ls.state === 'unknown' ? { unknown: true, reason: ls.reason, code: ls.code } : {}) },
                  })
                }
                const unknownWhy = `缓存根有目录读不出来（${ls.code}），已拒绝。确认要清可加 forceUnknown=1`
                if (ls.state === 'unknown' && !forceUnknown) {
                  return sendJson(res, 200, {
                    ok: false, why: unknownWhy,
                    data: { removed: 0, bytes: 0, skipped: [], failed: [], unknown: true, ...manualGate(all, false, true, false), reason: ls.reason },
                  })
                }
                if (ls.state === 'unknown') {
                  // 清之前打一行带 reason：让「忽略了什么」可查，不许只说「已强制清理」
                  try { ctx.logger?.warn?.(`[dsh-bili-watch] 强制清理：我将忽略 ${ls.reason}（forceUnknown=1）`) } catch {}
                }
                // T35/T40-A1：只清插件自己的数据（BV_*、_logs、frames 等白名单），共享目录里别人的文件不碰
                // N-F2：把确认时的稳定标识清单带进 removeAllOwned，执行前逐个核对；
                //   没带 tokens 的老调用方（CLI / 直接打 API）走老路，保持兼容。
                // 空间全清（all）在 dispatch 前先验本次有效根身份；拿不到/标记失效
                //   一律拒绝并要求重预览，不返回默认根。普通清理（removeOwned）与纯函数夹具契约不变。
                let cleared
                if (all) {
                  const id = fullClearRootIdentity()
                  if (!id.ok) {
                    return sendJson(res, 200, {
                      ok: false, why: id.why,
                      data: { removed: 0, bytes: 0, skipped: [], failed: [], needRepreview: true, ...manualGate(true, false, false, true) },
                    })
                  }
                  // 闸已确认 id.dir 就是本进程权威根；这里仍读 cacheDir() 保持与后续清理同一取入口。
                  cleared = removeAllOwned(cacheDir(), { mode, includeUnknown, ttlMs: clearTtlMs,
                    ...(confirmedTokens ? { tokens: confirmedTokens } : {}), ...cleanupProbeOf(ctx) })
                } else {
                  cleared = removeOwned(cacheDir(), { mode, ttlMs: clearTtlMs, ...cleanupProbeOf(ctx) })
                }
                const report = manualExecution(cleared, all, true)
                const { partial, why, changedCount, clearState, needRepreview, locked, unreadable, manualRoot, manualRootSummary } = report
                const removedFiles = manualRoot.facts?.actual?.files ?? (all ? cleared.removedFiles : cleared.files)
                if (cleared.overflow?.count) {
                  lastSkippedOverflow = { count: cleared.overflow.count, bytes: cleared.overflow.bytes }
                  lastSkippedOverflowSource = 'manual'
                }
                if (ls.state === 'unknown') {
                  try { ctx.logger?.warn?.(`[dsh-bili-watch] 强制清理完成：已忽略 ${ls.reason}，实际清理 ${removedFiles} 个文件`) } catch {}
                }
                // #11：清完立刻让占用缓存失效——面板紧接着那次 /status 要看到清完的真实体积
                invalidateCacheStat()
                // K4-B X06-F13：清理回执对顶层 why 与 data 内嵌套 why 统一按错误出口口径脱敏。
                return sendJson(res, 200, sanitizeWhyFields({
                  ok: !partial,
                  why,
                  // 这里的 skipped 是 removeOwned 的清单**数组**，与 autoCleanCache 的布尔同名不同义，不许统一
                  data: { manualRoot, manualRootSummary, removed: removedFiles, ...(all ? { plannedFiles: cleared.plannedFiles ?? 0 } : {}),
                    bytes: cleared.bytes, skipped: cleared.skipped, failed: cleared.failed,
                    mode, items: cleared.items ?? cleared.plan?.length ?? 0,
                    // needRepreview 从这里起真被前端消费（缺/无效清单守卫那处也用它），不再是死字段。
                    ...(all && confirmed ? { clearState, changedCount, needRepreview } : {}),
                    ...(locked ? { locked: true } : {}), ...(unreadable ? { unknown: true } : {}),
                    skippedOverflow: cleared.overflow || { count: 0, bytes: 0 },
                    direct: cleared.direct || [],
                    receipt: cleanupReceipt(cleared, { removedFiles, removedItems: cleared.removedItems,
                      needRepreview: all && (locked || unreadable) }) },
                }))
              }
              // 2026-12-03 C+D 合并步：旧缓存区的三条路由（预览 / 清理 / 打开目录）。
              // 前端只拿得到脱敏名字，不接触真实路径；执行时按名字重算并核对，防确认期间变化。
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/cache/legacy/preview') {
                const legacyBody = await readBodyOrReply(req, res)
                if (!legacyBody) return
                const dm = clearDeleteModeOf(legacyBody)
                if (dm.bad) return sendJson(res, 400, { ok: false, why: dm.why })
                return sendJson(res, 200, { ok: true, data: legacyStatus(dm.mode) })
              }
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/cache/legacy/clear') {
                const body = await readBodyOrReply(req, res)
                if (!body) return
                // 旧缓存清理收敛成「校验 + 执行」：预览与确认清单完全由 /legacy/preview 负责。
                //   confirmed:false 那条第一步分支在生产里没有调用方（前端只走 confirmed:true），
                //   留着只会让「第一步有两个入口」的结构一直存在——删掉它，第一步只留 preview 一个。
                const confirmed = body?.confirmed === true || Number(body?.confirmed) === 1
                if (!confirmed) {
                  return sendJson(res, 200, { ok: false,
                    why: '旧缓存清理只接受确认后的清单（confirmed），请走预览接口重新确认',
                    data: { removed: 0, needRepreview: true } })
                }
                // 核验删除方式：与当前根清理、gen 清理共用同一份取法（非法值先停，请求体只是一次性覆盖）。
                const dm = clearDeleteModeOf(body)
                if (dm.bad) return sendJson(res, 400, { ok: false, why: dm.why })
                const mode = dm.mode
                // 确认清单是这一步的全部输入：缺了就停，绝不对「当下全部对象」授权。
                //   协议只认 items 一个字段（confirmItems 是两步确认错误结构留下的别名）。
                //   传了已废弃的 confirmItems 一律拒绝，不静默走另一条路。
                if (body && Object.prototype.hasOwnProperty.call(body, 'confirmItems')) {
                  return sendJson(res, 200, { ok: false,
                    why: '确认清单字段名已收敛为 items，confirmItems 不再接受。请重新预览后按 items 提交',
                    data: { removed: 0, needRepreview: true } })
                }
                const confirmedItems = Array.isArray(body?.items) ? body.items : null
                if (!confirmedItems?.length) {
                  return sendJson(res, 200, { ok: false,
                    why: '确认清单缺失，已停止（没删任何文件）。请重新预览确认',
                    data: { removed: 0, needRepreview: true } })
                }
                const v = legacyViewThrottled(true) // 新检查只负责拒绝失去资格的对象。
                const fresh = v.planned?.items || []
                const targets = []
                const stale = []
                const seen = new Set()
                const previewId = typeof confirmedItems[0]?.confirmToken === 'string' ? confirmedItems[0].confirmToken.split('.')[0] : null
                const saved = legacyPreviews.get(previewId)
                const preview = saved && saved.mode === mode && saved.expires > Date.now() ? saved : null
                for (const ci of confirmedItems) {
                  if (seen.has(ci?.id)) continue
                  seen.add(ci?.id)
                  const hit = fresh.find((f) => f.id === ci?.id)
                  const hasTok = typeof ci?.confirmToken === 'string' && ci.confirmToken.length > 0
                  const match = preview?.items.get(ci?.id)
                  const item = hasTok && match?.confirmToken === ci.confirmToken ? match : null
                  if (item && legacyItemStillMatches(item, hit)) targets.push(item)
                  else {
                    const blocked = item && (v.planned?.skipped || []).find((s) => s.path === item.lockRoot || s.path === item.path)
                    stale.push({ kind: blocked?.kind || 'changed', name: item?.name || String(ci?.name || ci?.id || ''),
                      why: !hasTok ? '这次没有确认凭据，已保留，请重新预览'
                        : !item ? '这次的确认凭据用不了（可能是旧预览），已保留，请重新预览'
                        : blocked?.reason ? `${blocked.reason}。请重新预览`
                        : '预览后内容已变化（同长改写也算）或清理资格已失效，已保留，请重新预览' })
                  }
                }
                if (!targets.length) {
                  // stale 明细必须带回：缺凭据与验不过的 why 不同，全失败时更要让前端看得到区分，
                  //   否则上面刚写好的「没有确认凭据 / 内容已变化」两种提示在这条早返回里被丢掉。
                  return sendJson(res, 200, { ok: false,
                    why: '这些条目这次都没能核实，一个都没删。请重新预览确认',
                    data: { removed: 0, needRepreview: true, skipped: stale,
                      receipt: cleanupReceipt({ skipped: stale }, { removedFiles: 0, removedItems: 0, needRepreview: true }) } })
                }
                // 可选注入 ctx.biliWatchRecycleProbe：仅服务判据隔离环境依赖（与 ctx.biliWatchOpenDir
                //   同一套做法）。真宿主不设这个属性，照走 defaultProbe，行为完全不变。
                //   ⚠ 必须包 try：cordis Proxy 读未声明属性直接抛，typeof 也挡不住。
                const r = clear({ items: targets }, {
                  mode, root: legacyHome(), lockTtlMs: lockTtlMs(),
                  ...cleanupProbeOf(ctx),
                })
                legacyViewAt = 0 // 清完让旧缓存视图失效，下一次 /status 看到真实结果
                invalidateCacheStat()
                const partial = r.failed.length > 0 || (r.overflow?.count || 0) > 0
                const skippedNote = r.failed.length ? `；${r.failed.length} 项删不掉` : ''
                try { ctx.logger?.info?.(`[dsh-bili-watch] 旧缓存清理：删 ${r.removed} 项 / ${r.bytes} 字节${skippedNote}`) } catch {}
                const skipped = [...stale, ...r.changed]
                // K4-B X06-F13：清理回执顶层/嵌套 why 统一脱敏（含 stale 条目的原因与失败项）。
                return sendJson(res, 200, sanitizeWhyFields({ ok: !partial && !(skipped.length && r.removed === 0),
                  why: partial ? `部分失败：${r.failed.length} 项删不掉${r.overflow?.count ? `，回收站空间不足跳过 ${r.overflow.count} 项` : ''}` : undefined,
                  data: { removed: r.removed, bytes: r.bytes, failed: r.failed, skipped, needRepreview: skipped.length > 0, mode,
                    receipt: cleanupReceipt({ ...r, skipped }, { removedFiles: r.removedFiles, removedItems: r.removed, needRepreview: skipped.length > 0 }),
                    recycled: r.recycled || [], direct: r.direct || [], overflow: r.overflow || { count: 0, bytes: 0 } } }))
              }
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/cache/open') {
                const body = await readBodyOrReply(req, res)
                if (!body) return
                // 只接受「当前写入根」和 discover 报出的旧根，绝不打开前端传入的任意路径。
                const v = legacyViewThrottled(true)
                const cur = v.discovered?.currentRoot
                const which = String(body?.which || 'current')
                let target = null
                if (which === 'current') target = cur
                else if (which.startsWith('id:')) {
                  // 稳定 id（路径摘要），刷新/重排后仍指向用户点的那一处；失效时明确 410。
                  const want = which.slice('id:'.length)
                  const known = [...(v.discovered?.found || []), ...(v.discovered?.unreadable || [])]
                  const hit = known.find((c) => itemId(c.path) === want)
                  if (hit) target = hit.path
                  else return sendJson(res, 410, { ok: false, why: '你点开的旧缓存位置已不在列表中（可能已刷新或清理），请重新查看后再打开' })
                } else if (which.startsWith('candidate:')) {
                  // 兼容老前端：按 found 下标定位，新面板不再用这条路。
                  const n = Number(which.slice('candidate:'.length))
                  const c = (v.discovered?.found || [])[n]
                  if (c) target = c.path
                }
                if (!target || !existsSync(target)) {
                  return sendJson(res, 400, { ok: false, why: '只能打开当前缓存目录或面板列出的旧缓存目录，路径无效' })
                }
                try {
                  // 用入口已经解析好的 openDir；越权请求到不了这里（比只看 400 更严）。
                  if (openDir) openDir(target)
                  else if (isWin()) runSpawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref?.()
                  else runSpawn('open', [target], { detached: true, stdio: 'ignore' }).unref?.()
                  return sendJson(res, 200, { ok: true, data: { opened: maskAbs(target) } })
                } catch (e) {
                  return sendJson(res, 500, { ok: false, why: `打开目录失败：${String(e?.message || e)}` })
                }
              }
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/download') {
                const body = await readBodyOrReply(req, res)
                if (!body) return
                // K3 A07-F04：缺目标 / 空目标 / 非字符串目标在启动下载与扫描依赖之前 400 拒绝（以前空 body 会变成 [''] 调 runDownload('')）
                const rawTargets = Array.isArray(body.targets) ? body.targets : (body.target !== undefined ? [body.target] : [])
                if (!rawTargets.length || !rawTargets.every((t) => typeof t === 'string' && t.trim().length > 0)) {
                  return sendJson(res, 400, { ok: false, why: '缺少有效的下载目标（target 或 targets），未启动任何下载' })
                }
                const targets = rawTargets.map((t) => t.trim())
                // 2026-12-23 面板首批（D-O30）：操作时重判下载资格，不是只信面板按钮的置灰。
                //   资格规则来自 lib/dep-actions.mjs（与 /status 行上的 actions.download 同一份）：
                //   已就绪、平台不适用、不可安装、凭证一律拒绝且不拉子进程；忙碌给具体原因。
                //   'all' 与未知目标不进行表，交给 runDownload 自己的白名单/冲突判定。
                let rowsNow = []
                try { rowsNow = await depRows() } catch {}
                const rowById = new Map(rowsNow.map((r) => [r.id, r]))
                const decided = targets.map((t) => {
                  const row = rowById.get(t)
                  if (!row) return { t, gate: null }
                  return { t, gate: row.actions?.download || null }
                })
                const results = decided.map(({ t, gate }) => {
                  if (gate && gate.allowed === false) return { started: false, why: gate.why || `不支持的依赖：${t}` }
                  if (gate && gate.busy) return { started: false, why: gate.busyWhy || '已有依赖操作在跑，等它结束再试' }
                  return runDownload(t)
                })
                // A 批第 2 段：部分目标启动失败时 ok 可能是 true，results[].why 仍可能是带本机路径的
                // 锁占用/不支持目标文本，统一在失败说明字段上脱敏（成功结果的 log/outLog 字段不动）。
                const safeResults = results.map((r) => (r && typeof r.why === 'string' ? { ...r, why: sanitizeWhy(r.why) } : r))
                const started = safeResults.filter((r) => r.started).length
                return sendJson(res, started ? 200 : 400, { ok: started > 0, data: { results: safeResults, started } })
              }
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/delete') {
                const body = await readBodyOrReply(req, res)
                if (!body) return
                const targets = normalizeDeleteTargets(body?.targets ?? body?.target)
                const confirmed = isCredentialConfirmed(body?.confirmed)
                // 2026-12-23 面板首批（G02-F11）：凭证确认闸在后端，不靠前端先弹窗。
                //   未确认时只把 credential 切出（其它目标照常执行），结果按原 targets 顺序
                //   混在同一份 results/deleted/skipped 里；确认值只认 true / 1 / '1'。
                //   deleteDeps 只执行、不判确认值，内部按 id 逐目标回执。
                const credBlocked = !confirmed && targets.includes('credential')
                const runTargets = credBlocked ? targets.filter((t) => t !== 'credential') : targets
                const core = deleteDeps(runTargets)
                let out = core
                if (credBlocked) {
                  const blockedWhy = '删除登录凭证需要显式确认（confirmed: true），本次未执行'
                  const byId = new Map(core.results.map((x) => [x.id, x]))
                  byId.set('credential', makeDeleteResult('credential', 'skipped', blockedWhy))
                  const ordered = targets.map((t) => byId.get(t)).filter(Boolean)
                  out = { ...summarizeDeleteResults(ordered), results: ordered }
                }
                return sendJson(res, 200, { ok: true, data: { targets, confirmed, ...out } })
              }
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/login/qr') {
                const r = await loginQr()
                return sendJson(res, r.ok ? 200 : 502, r)
              }
              // 面板「检查登录状态」按钮——只回 state + 简短 why，
              //   不向浏览器传凭证字段/原始响应/账号详情（uname/mid/lv 都不回）。
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/login/check') {
                let r
                try {
                  r = await loginCheckOnce()
                } catch (e) {
                  // 兜底异常只回固定短语；原始异常留宿主日志。日志只记异常类型与简短消息，
                  //   且剥掉可能的凭证字段名——常驻进程日志也不写凭证内容。
                  const em = String(e?.message || e)
                  // A 批第 2 段：共用脱敏规则，同时保留登录日志原有的字段名剥离与 160 字符短日志口径。
                  const safe = sanitizeLoginLogMessage(em)
                  try { ctx.logger?.warn?.(`[dsh-bili-watch] 检查登录状态失败（${e?.name || 'Error'}）：${safe}`) } catch {}
                  r = { ok: false, state: 'unknown', why: '暂时无法确认：本地检查过程出错' }
                }
                return sendJson(res, 200, r)
              }
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/login/poll') {
                const body = await readBodyOrReply(req, res)
                if (!body) return
                // E4-03（2026-10-30，P1）：轮询里 fetch 抛错（断网 / 8 秒超时）原来直接冒到最外层 catch，
                //   回 { ok:false, why }——没有 state。前端拿 state 分分支，认不出就按「等待中」无限重试。
                //   轮询接口的返回形状必须永远带 state，异常也在这里就地收口。
                let r
                try {
                  r = await loginPollOnce(String(body?.key ?? ''))
                } catch (e) {
                  r = { ok: false, state: 'error', why: `轮询失败：${String(e?.message || e)}` }
                }
                if (r.state === 'ok') writeLastRun('login', 0)
                return sendJson(res, 200, r)
              }
              if (req.method === 'POST' && url.pathname === '/api/bili-watch/config') {
                const body = await readBodyOrReply(req, res)
                if (!body) return
                // K3 A07-F04：先做全部字段的纯校验，任一非法在任何写盘之前 400（原来先写 ui-config 再发现 deleteMode 非法，
                // 或先写 ui/cache/deps 再发现调参非法，留下半份已写入状态）。合法空对象 {} 不写任何文件、直接回当前配置。
                const hasOwn = (k) => Object.prototype.hasOwnProperty.call(body, k)
                for (const k of ['hintDismissed', 'activationSeen', 'showInSettings', 'autoHint']) {
                  if (hasOwn(k) && typeof body[k] !== 'boolean') return sendJson(res, 400, { ok: false, why: `${k} 必须是布尔值，未写入任何配置` })
                }
                const patch = {}
                if (typeof body?.hintDismissed === 'boolean') patch.hintDismissed = body.hintDismissed
                if (typeof body?.activationSeen === 'boolean') patch.activationSeen = body.activationSeen
                if (typeof body?.showInSettings === 'boolean') patch.showInSettings = body.showInSettings
                if (typeof body?.autoHint === 'boolean') patch.autoHint = body.autoHint
                if ((hasOwn('days') && (typeof body.days !== 'number' || !Number.isFinite(body.days) || body.days <= 0)) ||
                  (hasOwn('maxMb') && (typeof body.maxMb !== 'number' || !Number.isFinite(body.maxMb) || body.maxMb <= 0))) {
                  return sendJson(res, 400, { ok: false, why: 'days / maxMb 必须是正数 number，未写入任何配置' })
                }
                if (hasOwn('autoClean') && typeof body.autoClean !== 'boolean') {
                  return sendJson(res, 400, { ok: false, why: 'autoClean 必须是布尔值，未写入任何配置' })
                }
                const cachePatch = {}
                if (Number.isFinite(body?.days) && body.days > 0) cachePatch.days = Math.max(1, Math.floor(body.days))
                if (Number.isFinite(body?.maxMb) && body.maxMb > 0) cachePatch.maxMb = Math.max(100, Math.floor(body.maxMb))
                if (typeof body?.autoClean === 'boolean') cachePatch.autoClean = body.autoClean
                if (hasOwn('deleteMode')) {
                  if (typeof body.deleteMode !== 'string' || !DELETE_MODES.includes(body.deleteMode)) {
                    return sendJson(res, 400, { ok: false, why: '删除方式须为 permanent / recycle（旧值 smart 读作 recycle）' })
                  }
                  cachePatch.deleteMode = body.deleteMode
                }
                let outValue = null
                if (hasOwn('defaultOut')) {
                  if (typeof body.defaultOut !== 'string') {
                    return sendJson(res, 400, { ok: false, why: '默认输出目录必须是字符串（清空请传空字符串），未写入任何配置' })
                  }
                  const v = body.defaultOut.trim()
                  if (v.length > 500) return sendJson(res, 400, { ok: false, why: '默认输出目录过长（上限 500 字符），未写入任何配置' })
                  outValue = v
                }
                const tuneBody = TUNING_KEYS.some((k) => hasOwn(k)) ? body : null
                if (tuneBody) {
                  const pre = validateTuningPatch(tuneBody)
                  if (!pre.ok) return sendJson(res, 400, { ok: false, why: `参数保存失败：${pre.bad.join('；')}` })
                }

                // —— 校验全部通过后才进入写盘阶段 ——
                const next = Object.keys(patch).length ? writeUiCfg(patch) : uiCfg()
                let rule = null
                let cacheErr = null
                let outErr = null
                if (outValue !== null) {
                  const v = outValue
                  const w = writeDepsCfg({ defaultOut: v })
                  if (!w.ok) outErr = w.why || '未知错误'
                }
                if (Object.keys(cachePatch).length) {
                  const wc = writeCacheCfg(cachePatch)
                  if (!wc.ok) cacheErr = wc.why || '未知错误'
                  const saved = cacheCfg()
                  rule = { days: saved.days, maxMb: saved.maxMb, autoClean: saved.autoClean }
                  if (typeof body?.deleteMode === 'string') rule.deleteMode = saved.deleteMode
                }
                if (outErr) return sendJson(res, 500, { ok: false, why: `默认输出目录保存失败：${outErr}` })
                if (cacheErr) return sendJson(res, 500, { ok: false, why: `清理规则保存失败：${cacheErr}` })
                if (tuneBody) {
                  const w = writeTuning(tuneBody)
                  if (!w.ok) return sendJson(res, w.code || 500, { ok: false, why: `参数保存失败：${w.why || '未知错误'}` })
                }
                return sendJson(res, 200, { ok: true, data: { ...next, ...(rule || {}), ...(outValue !== null ? { defaultOut: outValue } : {}), tuning: readTuning() } })
              }
              sendJson(res, 404, { ok: false, why: 'not found' })
            } catch (e) {
              sendJson(res, 500, { ok: false, why: String(e?.message || e) })
            }
          },
        }),
      'dsh-bili-watch: /api/bili-watch 设置页端点',
    )
    return () => {
      try { disposeRoute?.() } catch {}
      releaseRoute(ROUTE)
    }
  } catch (e) {
    // 唯一的释放点：effect 自己抛（cordis 的 "cannot create effect on inactive context"，
    //   fiber 重放会撞），或 effect 体里的 register 抛 —— register 是同步调用
    //   （cordis fiber._execute 直接 runner.execute()），两种都落到这一个 catch。
    //   不释放 = 本进程后续每次 apply 都被 claimRoute 挡住、静默 return，并且一行日志都没有，
    //   路由永久 404 直到进程重启 —— 2026-11-04 13:22 面板整体 404 就是这个。
    releaseRoute(ROUTE)
    try {
      ctx.logger?.info?.(`[dsh-bili-watch] 设置页端点没挂上：${e?.message ?? e}`)
    } catch {}
    return () => {}
  }
}

function apply(ctx) {
  bootCache(ctx)
  registerSlashCommand(ctx)
  registerAutoHint(ctx)
  registerTool(ctx)
  return registerPanelRoute(ctx)
}

// 0.4.7：后三个导出只服务判据（tools/fixtures/deps-rebind-probe.mjs）——
//   rebindDeps 在生产里的唯一调用点是 scheduleDepsMigration 的成功分支；
//   scheduleDepsMigration 导出是为了让判据能拿小目录真跑一遍迁移，而不是复刻它；
//   depsPathSnapshot 是只读的，生产代码一处都不读。
export { apply, depsMigrationSnapshot, depsPathSnapshot, inject, name, rebindDeps, scheduleDepsMigration }
