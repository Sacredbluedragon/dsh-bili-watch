/**
 * lib/cache-own.mjs —— 「缓存根里的这一格，是不是我们自己的」
 *
 * 为什么单独一个模块（2026-10-31）：
 *   这是**唯一会删用户文件**的那条线。index.js（面板自动清理 / 手动清除）与 tools/look.mjs
 *   （clean 命令）各有一份实现，历史上已经因为判据不同踩过两次：
 *     ① 2026-10-29：clean 指向素材库，按名字把 4 个用户文件删了（认领判据宽于实际所有权）；
 *     ② 2026-10-30 E8 #1：removeOwned 早就改成「名字 + meta.json」，isOwnedEntry 却还按
 *        `/^BV…/` 直接认领，于是自动清理把用户自己的 `BV1234567890/` 连文件一起删。
 *   两份实现 = 两个判据，只修一边就是「面板删、CLI 不删」或者反过来。搬成一份，物理上不可能分叉。
 *
 * 依赖：`CACHE_MARK` / `OWN_CACHE_DIRS`（lib/consts.mjs）+ `looksLikeOwnUrlDir`（lib/keys.mjs）。
 *   缓存根由调用方传入。通用 URL 点选预览另在本进程短暂保留确认快照。
 *
 * 0.4.15 判定层收敛（8 → 3 判定入口 + 1 数据源 + 1 淘汰）：
 *   · 单条目判据唯一核 `hasPositiveProof`；整棵判据唯一核 `dirIsProvablyOurs`；
 *     授权分类唯一核 `classifyLoose`（只产 own|foreign，且只转调 hasPositiveProof）。
 *   · `ledgerFilesOf`（lib/frames.mjs）是数据源，只返回 files[].name 的 Set，不计判定入口。
 *   · 退役的 `logsDirIsOurs` 已删；白名单别名与分发入口不另持判据，转调上面三者。
 */
import { existsSync, lstatSync, readdirSync, rmSync, openSync, readSync, closeSync, realpathSync, readFileSync } from 'node:fs'
import { join, relative, basename, isAbsolute, sep, dirname, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { ASR_CACHE_END, CACHE_MARK, OWN_CACHE_DIRS, PROVEN_TOOL_TXT_RE } from './consts.mjs'
import { isValidCacheMark } from './cache-mark.mjs'
import { SPECIAL_ROOT_NAME } from './special-root.mjs'
import { looksLikeOwnUrlDir, PROVEN_FIXED_NAMES, PROVEN_NAME_RE, isProvenDotName } from './keys.mjs'
import { priorExport } from './legacy-bv-output.mjs'
import { ledgerFilesOf, ownsWrite } from './frames.mjs'
import { FRAME_SHAPE_SRC, frameMembers } from './frame-members.mjs'
import { deletePaths, isImportant, expandDir, pruneDeletedDirs } from './recycle.mjs'
import { BV_BATCH_RE, BV_DIR_RE, BV_PART_RE, GEN_BATCH_DIR_RE, bvDirCandidates, genBatchName, genUnitOf, listGenUnits } from './work-unit.mjs'
import { atDirTag } from './media.mjs'
import { bvScopeLockState } from './clean-scopes.mjs'
import { classifyLock, inspectSourceDownloadLock, lockState, makeLocks, pidAlive, readLock, SOURCE_CLEAR_LOCK_PURPOSE, SOURCE_DOWNLOAD_LOCK } from './locks.mjs'
import { cacheDir as activeCacheRoot } from './cache-path.mjs'

/**
 * 清根身份闸：dir 必须是「本次进程实际启用的那个物理根」，不只是「带合法标记的专用根」。
 * 另一个父目录下同名、也带标记的根（`isOurCacheRoot` 会认）不能进全清/预览。
 * - 权威源取 cache-path 的 cacheDir()（initCachePath 定格的 CACHE，含首选/回退最终落点），
 *   不用 resolveCacheDir 那种纯算路径，也不拿待删 dir 自证。
 * - 惰性软比对：cache-path 未初始化时（纯函数夹具直接传自建根）返回 null，跳过这道闸，
 *   夹具契约不变；真实进程里 index.js/look.mjs 都在 dispatch 前 initCachePath，此时必比对。
 * - realpath 后比真实路径，不比字符串（junction / 大小写 / 分隔符差异会误判）。
 * 返回 null=放行（无权威源可比），或 { why }=拒绝原因。
 */
function activeRootMismatch(dir) {
  let active
  try { active = activeCacheRoot() } catch { return null } // 未初始化/初始化失败：交给调用方与上游闸门处理
  if (!active) return null
  try {
    const a = realpathSync.native(active)
    const d = realpathSync.native(dir)
    if (a === d) return null
  } catch {
    return { why: '缓存根读写异常，无法核对身份，保留不删' }
  }
  return { why: '目标不符：不是本次启用的缓存根（另一处同名根不参与清理）' }
}

/**
 * 空间全清专用根身份闸：与 activeRootMismatch 的「未初始化返回 null」
 * 纯函数夹具兼容口分开，不改那个本体。只供空间全清的真实调用点（index.js 的 /cache/clear
 * all 分支、look.mjs 的 clean --all）在 dispatch 时调用：拿不到本进程有效权威根就拒绝，
 * 不返回默认根、不放行；正常拿到根时照常通过（反向断言由 C626 守）。
 * 直接调 removeAllOwned 的纯函数夹具不经过这里，契约不变。
 */
export function fullClearRootIdentity() {
  let active
  try { active = activeCacheRoot() } catch (e) {
    return { ok: false, why: `无法取得本次有效缓存根，拒绝空间全清（没有删除任何文件）：${String(e?.message || e)}` }
  }
  if (!active) return { ok: false, why: '缓存根尚未初始化，拒绝空间全清，请重新预览后再试' }
  if (!isOurCacheRoot(active)) return { ok: false, why: '缓存根标记失效，拒绝空间全清，请重新预览后再试' }
  try { realpathSync.native(active) } catch {
    return { ok: false, why: '缓存根读写异常，无法核对身份，保留不删' }
  }
  return { ok: true, dir: active }
}

/**
 * 这个目录是不是「我们的缓存根」（有没有我们写的标记文件）。
 *
 * CACHE 来自 BILI_WATCH_CACHE / deps-config.json，用户能指到任何目录；指到一个恰好含 BV* 子目录的
 * 素材库，按名字判据就会把用户文件删掉。pickCacheDir() 返回前一定写标记（幂等），所以正常路径上
 * 标记一定在；标记不在就一律不删——宁可留垃圾，也不删用户文件。
 *
 * 2026-12-07：判据收口到 lib/cache-mark.mjs 的 isValidCacheMark——
 * 普通文件、链接不跟随、version=1 + 合法 createdAt。坏标记/链接一律不认，
 * 与初始化（cache-path.mjs）共用同一定义，杜绝"面板认、CLI 不认"分叉。
 */
export function isOurCacheRoot(dir) {
  return isValidCacheMark(dir)
}

/* ── 删除面专用根空间边界（v3，替换旧的「凭证认领」判据）─────────────────────
 * 新口径：只问「这个根是不是本次启用的专用父目录」+「某个 entry 在不在根内」，
 *   不再逐文件问「有没有正向凭证」。root 一律由调用方传入，本模块不读可变状态。
 */

/** 删除面的唯一根门：缓存根真实路径的 basename 必须是专用名。 */
export function isDedicatedRoot(dir) {
  try {
    return basename(realpathSync.native(dir)).toLowerCase() === SPECIAL_ROOT_NAME.toLowerCase()
  } catch {
    return false
  }
}

/** realpath 后确认 entry 在 root 内（含 root 自身），挡 junction/符号链接越界。 */
export function entryInsideDedicatedRoot(root, entry) {
  let r, e
  try {
    r = realpathSync.native(root)
    e = realpathSync.native(entry)
  } catch {
    return false
  }
  const rel = relative(r, e).toLowerCase()
  if (rel === '') return true
  if (rel === '..' || rel.startsWith(`..${sep}`)) return false
  if (isAbsolute(rel)) return false
  return true
}

/**
 * 遍历 root 内所有文件，符号链接一律跳过、每个 entry 过一次空间边界闸。
 * out={files:[],skipped:[]}。删除面的自动清理/全清枚举共用这个骨架。
 */
export function walkInsideRoot(root, dir, out) {
  let list
  try {
    list = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of list) {
    const p = join(dir, e.name)
    if (e.isSymbolicLink()) {
      out.skipped.push({ path: p, why: 'link-not-followed' })
      continue
    }
    if (!entryInsideDedicatedRoot(root, p)) {
      out.skipped.push({ path: p, why: 'outside-dedicated-root' })
      continue
    }
    if (e.isDirectory()) walkInsideRoot(root, p, out)
    else out.files.push(p)
  }
  return out
}

/**
 * BV 目录不能只认名字——名字像 BV 且（里面真有我们写的 meta.json，或者目录是空的），才算我们的产物。
 *
 * meta.json 只有 writeMeta() 会写，用户素材库不会有；`frames` / `asr` / `_logs` 这类通用名
 * 不当身份凭证。正则右边界 `(_|$)` 是为 `videoDir()` 的 `BV_标题` 命名留的：
 * 去掉它，`BV1234567890extra/` 这种用户目录也会被认领（C26 钉住这条）。
 * 放宽到「空目录」是 E7 的补充：`videoDir()` 先 mkdir 再校验 BV 有效性，所以
 * `view BV0000000000` 这类失败请求会留下一个空壳，原判据要求 meta.json，于是它既清不掉也永远不消失。
 */
export function isOwnBvDir(p, name) {
  if (!/^BV[0-9A-Za-z]{10}(_|$)/i.test(name)) return false
  let list
  try { list = readdirSync(p, { withFileTypes: true }) } catch { return false }
  if (list.length === 0) return true // 空壳：我们建过又清空的，清掉不损失任何东西
  // 删除面约束：名字像 BV 不构成删除授权，整棵每一项都必须有正向凭证（全或无）。
  //   C242：只有 last-error.json 的失败目录，和只跑过 frames 的目录（顶层没有
  //   meta.json、只有批次级 meta）都靠这条逐项判据认出——身份凭证不是非得顶层那张，
  //   BV 帧名 / 批次 meta / 有真批次背书的 source.mp4 都能逐项自证；用户自放的
  //   .psd / notes.txt / 孤立 source.mp4 过不了这关。
  //   整棵判定统一由 dirIsProvablyOurs 代表，本函数只持 BV 名字这一道门，
  //   不另写一套下钻/全或无逻辑（两个删除入口不再分叉）。
  return dirIsProvablyOurs(p, 0)
}

/**
 * 自动清理（autoCleanCache → walkEntries）按条目判归属。`root` 是缓存根，由调用方传入。
 *
 * 判据必须与 removeOwned（用户点清理）完全一致，否则「自动清理删了、手点不删」——
 * 这正是 E8 #1 的形态：同一个删除面两个入口，判据宽的那个就成了漏洞。
 */
/**
 * 2026-11-05（0.4.7 删除面 P0）：**扩展名退出归属判据**。
 *   原来 `OUR_ENTRY_EXT` 证明的是「这类文件我们会写」，`isOurChild` 却拿它当
 *   「这个文件是我们写的」——用户拍的 `1.jpg` 同样是 .jpg，于是整棵 frames/ 被删，
 *   而且 `skipped` 是空数组。现在只认下面三类正向凭证，没有凭证就承认认不出、不动。
 */


/**
 * 本轮给不出「每一项都有正向凭证」的目录 —— 一律不认领（宁可少删），不编规则填表。
 *   ・sheet-tmp / substrip-tmp：内部是 `%02d.jpg`，与用户 `01.jpg` 不可区分（look.mjs:2010/:2081）
 *   ・frames-dl / audio-dl：通用 URL 下载目录，内部文件名来自网络、不可枚举（look.mjs:3399/:3413）
 *   ・_hot：trimForModel 的全局结果缓存，与具体视频无关。由 videoDir('_hot') 落盘
 *        （bvOf('_hot')='_hot'），能过 videoDir 但过不了 isOwnBvDir 的 BV 形状。
 *        留在 UNPROVABLE_DIRS 是因为跨视频共享、不该被单视频清理连带，不是文件名认不出
 *        （内部 .tool.txt 有 PROVEN_TOOL_TXT_RE 精确凭证）。
 * 这五个都由夹具的 `*_userSurvived` / `*_notClaimed` 覆盖。
 *
 * 两份清单互指（0.4.15 判定层收敛）：本集合是**黑名单 / 不可认领清单**，data 语义一字未改；
 * `lib/consts.mjs` 的 `OWN_CACHE_DIRS` 是**白名单 / 可按名字整棵删清单**。
 * 交集正好这 5 项（sheet-tmp / substrip-tmp / frames-dl / audio-dl / _hot，UNPROVABLE 独有 0 项），
 * 语义相反；**交集以本集合（不可认领）为准**：`dirIsProvablyOurs` 命中本集合即不认，
 * `removeOwned` 也用本集合屏蔽 `looksLikeOwnUrlDir`。两份声明看着冗余，实为两套授权语义。
 */
const UNPROVABLE_DIRS = new Set(['sheet-tmp', 'substrip-tmp', 'frames-dl', 'audio-dl', '_hot'])

// 0.4.15 判定层收敛：`logsDirIsOurs` 已删除（退役判据，外部调用点 0，死代码）。
//   历史上它按「目录名 + .log/.jsonl 扩展名」认领 _logs，但日志早已退出删除决策；
//   真正的跳过逻辑收敛在 `dirIsProvablyOurs` 的 `_logs` 一行硬 false 上（见下方）。
/** 两条删除路径共用的跳过理由：用户要看得见「日志是刻意留的」，不是认不出归属。 */
const LOGS_SKIP_WHY = '日志不参与清理（只计入面板「当前占用」）'

// C242：--all 下的「目录由本插件创建」正面凭证。三类任一即可：
//   meta.json / manifest.json / gen-<hash> 命名；并且内部不许出现用户扩展名。
// 常规 clean 与自动清理仍然一律跳过这五个名字，放开只挂在 --all 上。
const USER_EXT_RE = /\.(?:psd|ai|eps|docx?|xlsx?|pptx?|pdf|zip|rar|7z|exe|dll|msi|iso|torrent|key|pem)$/i
const GEN_DIR_RE = /^gen-[0-9a-f]{6,}$/i

/**
 * 0.4.13（§5.8.7 / A5 类 12·13）：临时目录的**代码自证正向凭证**。
 * 判的是「这个目录名由代码拼、内层文件名由代码生成」，不是「看起来像」。四类形状：
 *   · sheet-tmp/<BV>-<NxN>/、substrip-tmp/<BV>/：内层是 `%02d.jpg`（look.mjs:2251/…），
 *     父名 BV 主体 + 可选 `-<grid>` 由代码拼。内层**只允许** `^\d{2}\.jpg$`，多一个别的文件就不认。
 *   · frames-dl/<tag>/、audio-dl/<tag>/：内层来自网络不可枚举——只认 4a 写下的 v2 账本：
 *     目录里有 meta.json（ledgerVersion=2、files 非空），且每个普通文件都在账本 files 里。
 *   · gen-<hash>/（GEN_DIR_RE）：沿用既有凭证，video/audio 都按这条走。
 * 一律不放宽 UNPROVABLE_DIRS：只在 --all 下放 allProofDir 调用（见 dirIsProvablyOurs）。
 */
const TMP_PARENT_RE = /^(BV[0-9A-Za-z]{10})(?:-\d+x\d+)?$/i
// 0.4.13 `[09:44]` 拍板：TMP_JPG_RE 从 `\d{2}` 放宽到 `\d{2,4}`。
//   实测 grid 无上限（look.mjs:2211-2214 只挡 `!cols||!rows`），n=cols*rows 可达 10x10=100，
//   `String(i+1).padStart(2,'0')` 对第 100 张产出 `100.jpg`（三位）；帧源受 maxFrames 上限
//   500（可调 100–1000）约束，故最多四位。**仍按位数下限 2**（`01.jpg` 起），不是 `^\d+\.jpg$` 通吃。
const TMP_JPG_RE = /^\d{2,4}\.jpg$/i
function provenTmpDir(p, depth = 0) {
  if (depth > 4) return false
  let list
  try { list = readdirSync(p, { withFileTypes: true }) } catch { return false }
  if (!list.length) return false
  const parent = basename(p)
  const sub = list.filter((e) => e.isDirectory())
  const files = list.filter((e) => !e.isDirectory())
  // 类 12：父名是 BV（可带 -NxN），内层全是补零 jpg（2–4 位），无子目录、无其它文件。
  if (TMP_PARENT_RE.test(parent) && sub.length === 0 && files.length > 0
      && files.every((e) => TMP_JPG_RE.test(e.name))) return true
  // 类 13-a：gen-<hash> 目录，沿用既有凭证（内部 mp4/m4a 不在 USER_EXT_RE，能过）。
  if (GEN_DIR_RE.test(parent)) return list.every((e) => !e.isDirectory() || provenTmpDir(join(p, e.name), depth + 1))
  // 类 13-b：frames-dl / audio-dl 的 <tag> 目录——只认 v2 账本（4a 写侧产物）。
  if (files.some((e) => e.name === 'meta.json')) {
    const ledger = ledgerFilesOf(p)
    if (ledger.size === 0) return false
    const others = files.filter((e) => e.name !== 'meta.json' && !/\.lock$/i.test(e.name))
    if (others.length && !others.every((e) => ledger.has(e.name))) return false
    return sub.every((e) => provenTmpDir(join(p, e.name), depth + 1))
  }
  return false
}

function allProofDir(p, depth = 0) {
  if (depth > 4) return false
  // 0.4.13 类 12/13：代码自证的临时目录（父名由代码拼、内层由代码生成）整棵认领。
  //   放在最前，优先于「内层文件名看不出归属」的旧判定——这是补正向凭证，不是放宽排除。
  if (provenTmpDir(p, depth)) return true
  let list
  try { list = readdirSync(p, { withFileTypes: true }) } catch { return false }
  const ownFile = (n) => n === 'meta.json' || n === 'manifest.json' || n === 'last-error.json' || PROVEN_NAME_RE.test(n)
  const hasProof = list.some((e) => !e.isDirectory() && ownFile(e.name)) || GEN_DIR_RE.test(basename(p))
  const subDirs = list.filter((e) => e.isDirectory())
  // 顶层容器自己没有清单时，允许「每个子目录都有凭证」；但混进一个没凭证的子目录就整棵不认。
  if (!hasProof && (subDirs.length === 0 || !subDirs.every((e) => allProofDir(join(p, e.name), depth + 1)))) return false
  for (const e of list) {
    if (e.isDirectory()) {
      if (!allProofDir(join(p, e.name), depth + 1)) return false
    } else if (USER_EXT_RE.test(e.name)) {
      return false
    }
  }
  return true
}

/**
 * 归属台账唯一事实源：meta.json 里 ledgerVersion===2 的逐写盘点 files（由
 * lib/frames.mjs 的 ledgerFilesOf 读入）。旧版（v1）全目录快照在 mergeLedger 里已
 * 降级为 legacyFiles，不参与判定，ledgerFilesOf 对其返回空集。
 * manifest.json 仍由 lib/frames.mjs 的 readManifest / waitManifest 当「这批帧抽完了」
 * 的完成凭据使用，那不是归属台账，本模块读侧只走 meta.json 这一条路径。
 *
 * 0.4.15：不再保留 `manifestFilesOf` 别名——本模块直接调 `ledgerFilesOf`。
 * 它是**数据源**（只返回 files[].name 的 Set），不计入判定入口，也不含目录身份凭证。
 */

/**
 * 点开头名字的**精确白名单**。
 *
 * 原来这里写 `if (e.name.startsWith('.')) return true`，把用户的 `.gitignore` /
 * `.obsidian/app.json` 也认领；1526 换成 `endsWith('.lock')` 后，又轮到用户的
 * `.obsidian.lock` 被删。**按前导点猜、按后缀猜，都是猜**——现在只认逐个 grep 到
 * 落盘点的真实锁名，且剥掉 `.lock` 后底下的名字还得能过同一套凭证。
 *
 * 真实写入点（逐处 grep 生产代码，不凭记忆）：
 *   ① `.lock`                  lib/locks.mjs:125 tryLockSync(dir, '.lock') 默认名
 *   ② `.meta-<base>.lock`     tools/look.mjs:2287 / :2303
 *   ③ `.<BV>-p<N>.lock`       tools/look.mjs:1057（asr 转写互斥）
 *   ④ `.<BV>-<NxN>.lock`      tools/look.mjs:2011（sheet 拼图互斥）
 *   ⑤ `.<BV>.lock`            tools/look.mjs:2082（字幕带拼图互斥）
 *   ⑥ `.write-test-<pid>`     lib/cache-path.mjs:138（无 .lock 后缀）
 * `CACHE_MARK` 在 hasPositiveProof 里已有单独一行，不走这里。
 *
 * 边界如实写：用户的 `.obsidian.lock` 剥完底名是 `.obsidian`，过不了任何一条 → 不动；
 * `notes.lock` 不以点开头，根本不进这个函数，落 `PROVEN_NAME_RE.test()` 判 false → 不动。
 * `.${tag}.lock`（tools/look.mjs:3280 本地转写，tag 由调用方给、形状不可枚举）本轮
 * **不认领**：宁可留一个我们自己的残留锁，也不猜用户文件。不放行点开头的目录
 * （`.obsidian/` / `.git/`）：名字不算证据。
 */


/**
 * pN 级共享源 source.mp4 的唯一背书：同一 pN 下确实存在本产品抽帧批次。
 *   路径形状（frames/pN/source.mp4）不是删除授权——用户自建的
 *   `BVxxx_素材/私人剪辑/frames/p1/source.mp4` 形状完全一样却不是我们的产物。
 *   只在兄弟目录里有 BV 帧名凭证、且那棵目录整棵可证时才认这颗共享源；
 *   孤立的 source.mp4 一律 foreign 保留。
 *   只下钻子目录、不碰 source.mp4 自己，避免与 dirIsProvablyOurs(pN) 互相递归。
 */
export function sourceHasProvenBatchSibling(pnDir, depth) {
  if (depth > 8) return false
  let list
  try { list = readdirSync(pnDir, { withFileTypes: true }) } catch { return false }
  for (const e of list) {
    if (!e.isDirectory()) continue
    const sub = join(pnDir, e.name)
    let names
    try { names = readdirSync(sub) } catch { continue }
    if (!names.some((n) => PROVEN_NAME_RE.test(n))) continue
    if (dirIsProvablyOurs(sub, depth + 1)) return true
  }
  return false
}

/**
 * 1713 源专项 / 1823 边界：共享源身份四态判定（计量/依赖/资格共用的同一份依据）。
 *
 * 只回答「这份 source.mp4 的身份依据处于哪种状态」，不做任何删除/保护决定，也不改
 * files/boundFiles / PROVEN_* 白名单——那份是删除授权，源版本依据绝不进去。
 * 四态按优先级短路：
 *   proven    版本记录存在且当前 bytes+sha256 吻合：本插件真写入的那份，跨批次/重启可复核。
 *   mismatch  版本记录存在但当前内容失配：同名换源。一票否决，禁止回退到兄弟帧名重新认领——
 *             否则用户替换进来的同名文件会被旧批次的帧名「认领」成我们的源，放宽删除授权。
 *   legacy    无版本记录，但兄弟批次仍有可证身份：旧源沿用原有合法依据，不动既有判据。
 *   unproven  无版本记录也无兄弟背书：缺证孤立文件。保留、计入实际占用，不冒充已证源进预算。
 *
 * 记录读的是 pN 目录自己 meta.json.writes[source.mp4 完整路径]，与写入侧 recordWrites
 * （tools/look.mjs ensureSourceMp4 落盘后调用）同一份，键用 resolve 完整路径、值 bytes+sha256。
 */
/**
 * 分 P 直属 meta.json 是不是「这份源的身份凭据」——只在同 P 真有源、且该源在账本里有写入记录时成立。
 *
 * 不能凭目录给同名文件认定归属。无源时用户自行放置的 meta.json 也可能同名，
 *   一律保护等于把用户自己的笔记当成我们的凭据，还让 --scope-extra 删不掉它。
 *
 * 判据三层，逐层短路：
 *   1. pN/source.mp4 必须存在且是普通文件（没有源就谈不上「源的凭据」）；
 *   2. pN/meta.json 必须是我们的 v2 账本（ledgerVersion===2 且 writes 是对象）；
 *   3. writes[resolve(source.mp4)] 必须有 bytes+sha256，且当前 size 与记录相符。
 *
 * **刻意不调 ownsWrite**：它要 readFileSync 整份源算 sha256，列一个视频就要读几百 MB。
 *   这里只核 size——被替换的源 size 多半就变了；size 恰好相同的情形留给删除侧
 *   （sharedSourceDeletionDecision / sourceProvenState）按原保守判据处理，不在这里扩权。
 *   缺失、异常、旧版账本一律返回 false：维持原来的 extra 身份，不新增自动删除，也不扩展身份体系。
 */
function partOwnsSource(pnDir) {
  const mp4 = join(pnDir, 'source.mp4')
  let st
  try { st = lstatSync(mp4) } catch { return false }
  if (!st.isFile()) return false
  let meta
  try { meta = JSON.parse(readFileSync(join(pnDir, 'meta.json'), 'utf8')) } catch { return false }
  if (!meta || meta.ledgerVersion !== 2 || !meta.writes || typeof meta.writes !== 'object') return false
  const rec = meta.writes[resolve(mp4)]
  if (!rec || typeof rec.bytes !== 'number' || typeof rec.sha256 !== 'string') return false
  return st.size === rec.bytes
}

export function sourceProvenState(pnDir, depth = 1) {
  const mp4 = join(pnDir, 'source.mp4')
  let rec = null
  try {
    const meta = JSON.parse(readFileSync(join(pnDir, 'meta.json'), 'utf8'))
    if (meta && meta.ledgerVersion === 2 && meta.writes && typeof meta.writes === 'object') {
      const v = meta.writes[resolve(mp4)]
      if (v && typeof v.bytes === 'number' && typeof v.sha256 === 'string') rec = v
    }
  } catch {}
  if (rec) return ownsWrite(pnDir, mp4) ? 'proven' : 'mismatch'
  return sourceHasProvenBatchSibling(pnDir, depth) ? 'legacy' : 'unproven'
}

/**
 * 一个批次目录是否仍有「身份残留」——源保护的核心判据。
 * 旧判据只看 PROVEN_NAME_RE 帧名，
 * 帧被删光后批次只剩 meta.json 就认不出身份，源被误放行。批次身份是跟着
 * meta.json 走的（meta.json 在 PROVEN_FIXED_NAMES 里），所以这里把 meta.json
 * 也算身份残留：目录里还有可证内容（帧名或 meta.json）且整棵可证即为有身份。
 *
 * 必要凭据保留也不能让已清空批次永远钉住源：
 *   把「凭据残留」和「源仍被引用」分开——meta.json 只证明「这曾是我产的」，
 *   不证明「源还被它需要」。只有未过期的 meta.json 才算「源仍被引用」；
 *   过期的 meta.json 只是凭据残留，不再钉住源。帧名（真实成员）仍在就算引用。
 *   cutoff 默认 -Infinity：夹具/老调用不传时，任何 meta 都算身份，维持 C628/C631
 *   既有期望；生产路径 autoCleanCache 传真实 cutoff，过期凭据不再永钉源。
 */
function batchHasIdentity(sub, depth = 1, cutoff = -Infinity) {
  let names
  try { names = readdirSync(sub) } catch { return null } // null = 读不出来，调用方保守保留
  const hasFrame = names.some((n) => PROVEN_NAME_RE.test(n))
  let hasLiveMeta = false
  for (const n of names) {
    if (!PROVEN_FIXED_NAMES.has(n)) continue
    try { if (lstatSync(join(sub, n)).mtimeMs >= cutoff) { hasLiveMeta = true; break } }
    catch { return null } // 读不出来保守保留
  }
  if (!hasFrame && !hasLiveMeta) return false
  return dirIsProvablyOurs(sub, depth)
}

/**
 * 处置前核实共享源的依赖范围。
 * 在删除动作之前调用，记下 pN 下哪些批次目录有可证身份、哪些是活锁、哪些读不出来，
 * 随 sharedSources 带进第二轮。这样「最后一张帧消失就失去批次身份」不会再发生——
 * 处置后按这份范围的实际残留判断，而不是靠删后重新 readdir 重新认批次。
 * 返回 { batches: [{ name, hadLock, unreadable }], unreadable: boolean }。
 */
export function probeSharedSourceDependencies(pnDir, cutoff = -Infinity) {
  let list
  try { list = readdirSync(pnDir, { withFileTypes: true }) } catch {
    return { batches: [], unreadable: true, active: true } // 读不出来按活跃保守保留
  }
  const batches = []
  let unreadable = false
  let active = false
  for (const e of list) {
    if (e.name.endsWith('.lock')) { batches.push({ name: e.name, hadLock: true, unreadable: false }); active = true; continue }
    if (!e.isDirectory()) {
      // 源自身新鲜度不算「批次活跃」——source.mp4 是依赖方，
      // 若用它自己的 mtime 证明活跃，则「源新帧旧」时过期帧会被错误整组保护。
      // 只有 pN 直属的身份文件（meta.json 等）新鲜才算批次活跃；source.mp4 明确排除。
      if (e.name === 'source.mp4') continue
      const identity = PROVEN_NAME_RE.test(e.name) || PROVEN_FIXED_NAMES.has(e.name)
      if (identity) {
        try { if (lstatSync(join(pnDir, e.name)).mtimeMs >= cutoff) active = true } catch { unreadable = true }
      }
      continue
    }
    const sub = join(pnDir, e.name)
    let names
    try { names = readdirSync(sub) } catch { unreadable = true; batches.push({ name: e.name, hadLock: false, unreadable: true }); continue }
    // 批次是否活跃：身份文件（PROVEN 帧名或 meta.json）里有未过期的。
    // meta.json 新鲜 = 批次仍在用 = 连帧带源一起保留（避免最后一张帧消失就失去身份）。
    let batchActive = false
    for (const n of names) {
      if (!(PROVEN_NAME_RE.test(n) || PROVEN_FIXED_NAMES.has(n))) continue
      try { if (lstatSync(join(sub, n)).mtimeMs >= cutoff) { batchActive = true; break } } catch { unreadable = true }
    }
    if (batchActive) active = true
    batches.push({ name: e.name, hadLock: false, unreadable: false, active: batchActive, hasIdentity: names.length > 0 })
  }
  return { batches, unreadable, active }
}

/**
 * 共享源（frames/pN/source.mp4）在自动清理里是否仍受保护。
 * 判据不是「有没有批次目录」，而是「依赖范围里删完还有没有实际内容」——
 * 批次被本轮删空后源才可释放；活锁/读不出来一律保守保留。
 * 可选入参 scope = probeSharedSourceDependencies 的返回值（处置前已核实的范围）：
 *   - 给了 scope：按 scope.batches 逐条看删后实际残留（身份残留含 meta.json）/活锁/读失败，
 *     任一条判不了就保留；不再靠删后重新 readdir 认批次身份。
 *   - 没给 scope：兼容旧调用，当场 readdir + 身份判据判断（纯函数夹具仍可用）。
 * 返回 { protected, why, bytes }：
 *   why ∈ still-has-batch-files | has-lock | unreadable | free
 */
export function sharedSourceProtected(pnDir, scope = null, cutoff = -Infinity) {
  const bytes = sourceBytes(pnDir)
  if (scope && Array.isArray(scope.batches)) {
    if (scope.unreadable) return { protected: true, why: 'unreadable', bytes }
    for (const b of scope.batches) {
      if (b.hadLock) return { protected: true, why: 'has-lock', bytes }
      if (b.unreadable) return { protected: true, why: 'unreadable', bytes }
      const sub = join(pnDir, b.name)
      const identity = batchHasIdentity(sub, 1, cutoff)
      if (identity === null) return { protected: true, why: 'unreadable', bytes }
      if (identity) return { protected: true, why: 'still-has-batch-files', bytes }
    }
    return { protected: false, why: 'free', bytes: 0 }
  }
  // 无 scope 的兼容分支：处置前范围不可得时，当场按同一身份判据保守判断。
  let list
  try { list = readdirSync(pnDir, { withFileTypes: true }) } catch {
    return { protected: true, why: 'unreadable', bytes }
  }
  for (const e of list) {
    if (e.name.endsWith('.lock')) return { protected: true, why: 'has-lock', bytes }
    if (!e.isDirectory()) continue
    const identity = batchHasIdentity(join(pnDir, e.name), 1, cutoff)
    if (identity === null) return { protected: true, why: 'unreadable', bytes }
    if (identity) return { protected: true, why: 'still-has-batch-files', bytes }
  }
  return { protected: false, why: 'free', bytes: 0 }
}
function sourceBytes(pnDir) {
  try { return lstatSync(join(pnDir, 'source.mp4')).size } catch { return 0 }
}

/**
 * B-2：共享源依赖核对（纯函数，不碰磁盘）。
 * `deps` 形如 [{ name, batch, cause }]，只有 cause === 'ok' 表示已通过核对。
 * 只有全部依赖 cause==='ok' 才允许删除源；任一不满足 → protected:true 并逐条报出反例。
 * 设计保守：空依赖（孤立源）也保护，调用方若判定无同 P 批次可不传 source entry。
 */
export function sharedSourceDeletionDecision(deps) {
  const list = Array.isArray(deps) ? deps : []
  const counterexamples = list.filter((d) => d?.cause !== 'ok').map((d) => ({
    name: d?.name ?? '', batch: d?.batch ?? '', cause: d?.cause ?? 'unknown',
  }))
  return { canDelete: list.length > 0 && counterexamples.length === 0, counterexamples }
}

/**
 * B-2：preview 阶段枚举某 pN 下共享源的静态依赖清单（同一 pN 的所有抽帧批次）。
 * cause 此时只标 'ok'（可读、是依赖）或 'unreadable'（读失败）；
 * 「是否选中 / 是否在删除集 / 是否有锁 / 是否变化」留到 confirm 阶段精化。
 * 空清单（孤立源）意味着判据不足，sharedSourceDeletionDecision 会保护它。
 */
function sourceDependencies(pnDir, root) {
  let entries
  try { entries = readdirSync(pnDir, { withFileTypes: true }) } catch {
    return [{ name: scopeLocalName(root, pnDir), batch: basename(pnDir), cause: 'unreadable' }]
  }
  const deps = []
  for (const e of entries) {
    if (!(e.isDirectory() || e.isSymbolicLink()) || !BV_BATCH_RE.test(e.name)) continue
    const path = join(pnDir, e.name)
    const identity = genDirectoryIdentity(path, path)
    deps.push({ name: scopeLocalName(root, path), batch: e.name, identity, cause: identity ? 'ok' : 'unreadable' })
  }
  return deps
}

function checkSharedSource(root, source, ttlMs, batchCause, ownedLocks) {
  const { file, entry, part, deps } = source
  const sourceCause = (cause) => sharedSourceDeletionDecision([{ name: file.name, batch: entry.pn, cause }])
  if (genDirectoryIdentity(root.real, root.real)?.key !== root.key ||
    !part || genDirectoryIdentity(part.real, part.real)?.key !== part.key) return sourceCause('changed')
  const sourceChanged = genFileVersion(root, file.path, false)?.key !== file.key
  const ls = bvScopeLockState(root.real, scopeLocalName(root, part.real), ttlMs, { ownedLocks })
  if (ls.live || ls.state === 'locked') return sourceCause('lock')
  if (ls.state !== 'free' || ls.truncated) return sourceCause('unknown')
  if (!deps.length) return sourceCause('isolated')
  const current = new Map(sourceDependencies(part.real, root).map((dep) => [dep.name, dep]))
  if (current.has(scopeLocalName(root, part.real))) return sourceCause('unreadable')
  const checked = deps.map((dep) => {
    const now = current.get(dep.name)
    current.delete(dep.name)
    if (dep.cause !== 'ok' || now?.cause === 'unreadable') return { ...dep, cause: 'unreadable' }
    if (now?.identity?.key !== dep.identity.key) return { ...dep, cause: 'changed' }
    const batchDir = dep.identity.real
    let entries
    try { entries = readdirSync(batchDir, { withFileTypes: true }) } catch { return { ...dep, cause: 'unreadable' } }
    // 锁已按整个 P 核过；标记与普通锁文件不依赖源。目录和链接不能冒充这两类文件。
    const members = entries.filter((it) => !(it.isFile() && (it.name === CACHE_MARK || it.name.endsWith('.lock'))))
    return { ...dep, cause: batchCause(dep, members) }
  })
  for (const dep of current.values()) checked.push({ ...dep, cause: dep.cause === 'ok' ? 'changed' : dep.cause })
  if (sourceChanged) checked.push({ name: file.name, batch: entry.pn, cause: 'changed' })
  return sharedSourceDeletionDecision(checked)
}

/**
 * 逐条正向凭证。`manifest` 是所在目录 meta.json 逐写盘点（ledgerVersion===2）的
 * files 集合，由 ledgerFilesOf 读入（本模块直接调用，无别名）。目录一律递归：名字像
 * 不算证据，必须里面每一项都过。
 */
function hasPositiveProof(dir, e, manifest, depth) {
  if (e.name === CACHE_MARK) return true
  if (e.name.startsWith('.')) return isProvenDotName(e.name)
  if (e.isDirectory()) return dirIsProvablyOurs(join(dir, e.name), depth + 1)
  if (PROVEN_FIXED_NAMES.has(e.name)) return true
  // v3 默认布局 / `--keep-source` 把源视频留在 frames/<pN>/source.mp4。
  //   路径形状不是删除授权：用户自建的 `BVxxx_素材/.../frames/p1/source.mp4`
  //   形状完全一样，却不是本产品产物。
  //   1713 源专项 / 1823 边界：认领走 sourceProvenState 四态（计量/依赖/资格共用同一份依据）：
  //     proven  版本记录吻合 → 认得出，帧清空后仍进受管账面；
  //     legacy  无版本记录但兄弟批次可证 → 旧证沿用，判据一点不改；
  //     mismatch 版本记录失配（同名换源）→ 一票否决，禁止回退兄弟帧名认领；
  //     unproven 缺证孤立 → foreign 保留、占盘、不进预算。
  //   这是「认不认得出」的入口；删不删仍由 index.js 第二轮按依赖+自身资格判。
  if (e.name === 'source.mp4' && /^p\d+$/i.test(basename(dir)) && basename(dirname(dir)) === 'frames') {
    const st = sourceProvenState(dir, depth)
    return st === 'proven' || st === 'legacy'
  }
  if (manifest.has(e.name)) return true
  // 收紧凭证：`.tool.txt` 只在「命令名.时间戳36进制段.tool.txt」这个精确形状下
  //   才算正凭证（PROVEN_TOOL_TXT_RE，落盘点 index.js 的 trimForModel）。旧的 `\.tool\.txt$`
  //   后缀通吃把用户自建的「笔记.tool.txt」也判 own 并真删（F-01 第一现场）。
  if (PROVEN_TOOL_TXT_RE.test(e.name)) return true
  // `${out}.part` 是断点续传的半成品（`lib/media.mjs:115` / `scripts/fetch-deps.mjs:443`）。
  //   不按 `.part` 后缀猜归属：剥掉后缀后**底下的名字本身还得能过同一套凭证**，
  //   于是 `BV…-01.jpg.part` 清得掉，用户放的 `随便.part` 依然认不出、不动。
  if (/\.part$/i.test(e.name)) {
    const base = e.name.slice(0, -5)
    return PROVEN_FIXED_NAMES.has(base) || manifest.has(base)
      || PROVEN_TOOL_TXT_RE.test(base) || PROVEN_NAME_RE.test(base)
  }
  return PROVEN_NAME_RE.test(e.name)
}

/**
 * 两值归属：只分 'own' | 'foreign'。
 *
 * 为什么从三值退回来：0.4.11 曾把「认不出」拆成 foreign（扩展名可疑）+ gray（其余），
 *   并让 gray 默认进 entries 可删。但用户随手放进缓存的 .jpg / .md / .mkv / 无扩展名
 *   文件恰好全部是「没有正向凭证 + 扩展名不在黑名单」的形状 ——
 *   **gray 可删 ≡ 删掉所有我们没登记的文件**，且 skipped 还是空数组，用户毫无信号。
 *   误删形态与修好后的行为都由真跑夹具覆盖，不靠形状推测。
 *
 * 现在的口径：**有没有正向凭证是唯一分界**。
 *   · own     → 收进 entries，该删（我们自己写的，含台账文件本身）；
 *   · foreign → 一律进确认框保留清单，默认不动，只有调用方显式带
 *     includeUnknown（面板勾选「连同这些文件一起删除」）才纳入删除。
 *   USER_EXT_RE 不再参与散文件分类：黑名单只用来挡 allProofDir 的目录整体认领
 *   （见 :169），拿它当「哪些文件可能是用户的」是猜，猜错就丢数据。
 *
 * 代价如实写：没登记进台账的老 mp4 / 中间产物现在也按 foreign 默认保留，
 *   彻底清空删不掉，需要用户手动清或勾一次。**宁可删不掉，也不许再误删。**
 *   台账补登只对新产物生效，见 lib/frames.mjs 的 writeManifest。
 *
 * 0.4.15 收敛：授权分类的唯一入口。函数体内只转调 `hasPositiveProof` 这一个判定
 * （`PROVEN_FIXED_NAMES.has` 是数据查表、不是判定；`hasPositiveProof` 内部的目录递归
 * 属单条目判据自身的层级下钻，不是另一个授权分类）。`includeUnknown` 由调用方消费，
 * 本函数不读它——早期「classifyLoose 吃 includeUnknown」的口径已作废。
 */
function classifyLoose(dir, e, manifest, depth, opts) {
  // 台账文件本身恒定 own：manifest.json / meta.json 不会出现在自己（或同目录 meta.json）
  //   的 files 里，不能让它们因为「没凭证」掉进保留清单 —— 那是插件自己的完成凭据，
  //   不该要用户勾一次才删。hasPositiveProof 里也有一行 PROVEN_FIXED_NAMES，
  //   这里在分类入口再短路一次，让「台账文件不走凭证判断」成为显式规则（C357 守）。
  if (PROVEN_FIXED_NAMES.has(e.name)) return 'own'
  if (hasPositiveProof(dir, e, manifest, depth)) return 'own'
  return 'foreign'
}

/** 保留这个名字：`removeOwned` 与自动清理的内容校验都从这里进。 */
function isOurChild(e, dir, manifest, depth) {
  return hasPositiveProof(dir, e, manifest, depth)
}

/**
 * 「整棵删」的唯一授权：目录里每一项都有正向凭证（全或无）。
 *   空目录 true（清掉 mkdir 留下的空壳）；读不出来 / 超过 8 层 → false（安全侧）。
 */
function dirIsProvablyOurs(p, depth = 0, opts = {}) {
  if (depth > 8) return false
  // 日志不参与任何清理。
  //   两条删除路径都在枚举入口显式跳过 _logs，这里再兜一层：容器下钻遇到同名子目录
  //   也不许整棵认领，免得 runs.jsonl 被固定产物清单判成 own 删掉。
  //   0.4.18 起日志已搬出缓存树，不再计入面板「当前占用」（cacheBreakdown 的 dirStat
  //   不传 includeLogs），改由第四栏统计新日志根；旧 cache/_logs 历史副本保留原字节。
  //   行为判据 C367 守「占用与日志解耦、第四栏单独统计」；退役的 logsDirIsOurs
  //   已删除，本行仍是日志不参与清理的唯一判据锚点。
  if (basename(p) === '_logs') return false
  if (UNPROVABLE_DIRS.has(basename(p))) {
    if (!opts.all) return false
    return allProofDir(p)
  }
  let list
  try { list = readdirSync(p, { withFileTypes: true }) } catch { return false }
  if (list.length === 0) return true
  const manifest = ledgerFilesOf(p)
  return list.every((e) => isOurChild(e, p, manifest, depth))
}

/** CLI `--fresh` 那条路径用：返回该目录里「有正向凭证」的条目名集合。 */
export function provableNamesIn(dir) {
  const ok = new Set()
  let list
  try { list = readdirSync(dir, { withFileTypes: true }) } catch { return ok }
  const manifest = ledgerFilesOf(dir)
  for (const e of list) if (hasPositiveProof(dir, e, manifest, 0)) ok.add(e.name)
  return ok
}

/**
 * 分发器：按第一段名字把条目派给已有的判定，本身不持有判据。
 *
 * 0.4.15 收敛：白名单段转调 `dirIsProvablyOurs`（整棵判据的唯一核），BV 段转调
 * `isOwnBvDir`（其内部整棵部分仍由 `dirIsProvablyOurs` 代表），点文件走
 * `isProvenDotName` 凭证白名单表。本函数不是第四个判定入口——它只是选择走哪一个核，
 * 不另写一套「归不归我们」的实现。
 */
export function isOwnedEntry(root, p) {
  const rel = relative(root, p)
  const first = rel.split(/[\\/]/)[0]
  if (OWN_CACHE_DIRS.has(first)) {
    // 2026-11-01（P1-5）：原来这里直接 `return true`。现在要看内容。
    // 0.4.15：白名单别名已删，直接转调整棵判据（原 whitelistDirIsOurs 就是它的纯别名）。
    return dirIsProvablyOurs(join(root, first), 0)
  }
  // 1526 返工：顶层点文件与白名单目录内部走同一套精确白名单，两个删除入口不分叉。
  if (first.startsWith('.') && isProvenDotName(first)) return true
  return isOwnBvDir(join(root, first), first)
}

/**
 * 统计一棵子树的「文件数 / 字节数」。
 *
 * 两处口径必须一致，否则面板「当前占用」与 clean 报的「已清理 X MB」对不上：
 *   - 跳过标记文件与 `_logs`：「占用」应当等于「立即清除能清掉的量」，
 *     否则清了以后永远显示 52 B + 日志大小，用户以为没清干净；
 *   - 一律 `lstat`：`rmSync` 删符号链接只删链接本身，按 `stat` 取的是目标大小，会虚高；
 *   - 非目录（含符号链接）按自身大小计一次：原来 look.mjs 那份写 `else if (e.isFile())`，
 *     链接两个分支都不进、直接被跳过，与 index.js 的 `else` 口径不同。
 */
export function dirStat(dir, opts = {}) {
  let bytes = 0
  let files = 0
  // 0.4.11：默认口径一字未动（占用 == 立即清除能清掉的量，日志留着排障）。
  //   只有面板「三个数」那一路传 includeLogs，把 _logs 计入**物理占用**——
  //   否则 `--all` 会把日志算进「本次可删」却不算进「占用」，X − Y 会翻负。
  const includeLogs = opts?.includeLogs === true
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === CACHE_MARK) continue
      if (!includeLogs && e.name === '_logs') continue
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else {
        files += 1
        try {
          bytes += lstatSync(p).size
        } catch {}
      }
    }
  }
  try {
    walk(dir)
  } catch {}
  return { bytes, files }
}

/** 候选枚举的两种空结果；未标记根与枚举异常都走这里，绝不把失败伪装成可删。 */
function emptyPreview() {
  return { count: 0, bytes: 0, files: 0, tokens: [] }
}

// 0.4.18 第四栏：日志字节单独统计，不进 X/Y/Z 三栏；logsDir 由调用方注入（不 import cache-path，避免环）。
function logsStatOf(logsDir) {
  return typeof logsDir === 'string' && logsDir ? dirStat(logsDir) : { bytes: 0, files: 0 }
}

function emptyBreakdown() {
  return { occupied: { bytes: 0, files: 0 }, removable: { count: 0, files: 0, bytes: 0 },
    unrecognized: { bytes: 0, files: 0 }, unrecognizedCount: 0, unknownFiles: [],
    logs: { bytes: 0, files: 0 } }
}

// 空 BV 壳：普通清理清空文件后，BV 目录可能因帧批次锁/等锁生产者而留成空目录。
// 它不是「有内容可清理」的条目；预览与干跑不再把它算进可清项，改记 skipped 说明。
// 只认 BV 形目录，不按字节过滤：零字节真实文件仍是 files=1 的有效项。
const isEmptyBvShell = (e) => String(e?.rel || '').endsWith('/') &&
  BV_DIR_RE.test(String(e?.name || '')) && Number(e?.files) === 0
const EMPTY_BV_WHY = '空目录（0 个文件），没有可清理内容；实际清理时可能移除'
const EMPTY_BV_FULL_PREVIEW_WHY = '空目录（0 个文件），本次彻底清空不会移除已有空目录'
const EMPTY_BV_KEPT_WHY = '空目录（0 个文件），没有可清理内容，已保留'
const EMPTY_BV_REMOVED_WHY = '空目录（0 个文件），没有可清理内容，清理时已移除'
const fullEmptyBvNote = (e) => ({ kind: 'empty', name: e.name, why: EMPTY_BV_FULL_PREVIEW_WHY })
const withoutEmptyBv = (entries) => entries.filter((e) => !isEmptyBvShell(e))

function previewFromEnum(entries, foreign) {
  const visible = withoutEmptyBv(entries)
  return {
    count: visible.length,
    files: visible.reduce((n, e) => n + e.files, 0),
    bytes: visible.reduce((n, e) => n + e.bytes, 0),
    unknownFiles: foreign,
    // tokens 仍覆盖全部 entries：保留原删除范围，尤其不让全清确认丢掉原本会尝试的空壳条目。
    tokens: [...entries.map(entryToken), ...foreign.map(entryToken)],
  }
}

function breakdownFromEnum(occupied, entries, skipped, foreign, logsInfo) {
  const visible = withoutEmptyBv(entries)
  const removable = {
    count: visible.length,
    files: visible.reduce((n, e) => n + e.files, 0),
    bytes: visible.reduce((n, e) => n + e.bytes, 0),
  }
  const skippedCount = skipped.length + (entries.length - visible.length)
  return {
    occupied,
    removable,
    // Z = X − Y：占用恒等于可删 + 认不出，两个数同源、不许把 Y 并进 X 显示。
    unrecognized: { bytes: occupied.bytes - removable.bytes, files: occupied.files - removable.files },
    unrecognizedCount: skippedCount,
    unknownFiles: foreign,
    // 第四栏「运行日志」：新日志根（含 archive 历史副本）字节，由调用方注入 logsDir 后单独统计。
    logs: logsInfo || { bytes: 0, files: 0 },
  }
}

/**
 * 面板「占用 / 本次可删 / 认不出」三个数的唯一来源。
 *   X=占用（dirStat 物理占用，0.4.18 起不含 _logs，排除缓存根标记）
 *   Y=本次可删（enumerateForAll 的归属判据）
 *   Z=认不出 = X − Y（后端减法口径；第四栏单独统计日志，不进这三栏）
 * 三者在同一处算出来，不许前端自己拿两个数相减拼第三个数，也不许把 Y 并进 X 显示。
 * 用于面板挂载和清理后的统计，独立于 /status 的 8 秒轮询。
 */
export function cacheBreakdown(root, opts = {}) {
  if (!isOurCacheRoot(root)) return emptyBreakdown()
  // 0.4.18：日志搬出三栏——占用不再含 _logs，X = Y + Z 恢复；日志字节进第四栏 logs。
  const occupied = dirStat(root)
  const logsInfo = logsStatOf(opts?.logsDir)
  try {
    // 首屏只显示占用，不签发清理凭据。明确预览全清时由 cachePreview 读内容。
    const { entries, skipped, foreign } = enumerateForAll(root, { ...opts, withContent: !isDedicatedRoot(root) })
    return breakdownFromEnum(occupied, entries, skipped, foreign, logsInfo)
  } catch (e) {
    // X-12 P1-F3：枚举失败不得伪装「可清 0」；occupied 仍独立保留，加标记说明统计不完整。
    return { ...breakdownFromEnum(occupied, [], [], [], logsInfo),
      enumerateError: { code: e?.code || 'IO', message: String(e?.message || e) } }
  }
}

function bvFrameLockName(video, path) {
  const [part, batch, ...rest] = relative(join(video, 'frames'), path).split(sep)
  if (!BV_PART_RE.test(part) || rest.length) return null
  // 写端在分 P 的直接子目录取批次锁，目录名取决于 CLI 参数。
  return batch ? '.lock' : '.source.lock'
}

function withBvFrameLocks(root, video, name, ttlMs, remove, { wholeVideo = false } = {}) {
  const locks = makeLocks({ ttlMs })
  const held = new Map()
  const retained = (kind, why) => ({ kind, name, why })
  const unreadable = () => retained('unreadable', '无法核对帧批次或共享源的锁，已保留该视频，请重试')
  const acquire = (path, lockName) => {
    if (!entryInsideDedicatedRoot(root, path)) return unreadable()
    const lock = locks.tryLockSync(path, lockName, {
      existingDir: true, processLifetime: true,
      ...(lockName === '.source.lock' ? { purpose: SOURCE_CLEAR_LOCK_PURPOSE } : {}),
    })
    if (!lock) {
      return classifyLock(readLock(join(path, lockName)), ttlMs).state === 'live'
        ? retained('locked', '帧批次或共享源正在使用，已保留该视频，请等任务结束后再清理')
        : unreadable()
    }
    held.set(lock.f, lock)
    return null
  }
  const childDirs = (dir, accept = () => true) => readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && accept(entry.name))
    .map((entry) => join(dir, entry.name))
  let parts, batches
  try {
    const frames = join(video, 'frames')
    parts = lstatSync(frames, { throwIfNoEntry: false })?.isDirectory()
      ? childDirs(frames, (name) => BV_PART_RE.test(name)) : []
    batches = parts.flatMap((part) => childDirs(part))
  } catch {
    return unreadable()
  }
  try {
    // 与 CLI 同序：先锁已有批次，再锁 P 层的共享源。遇忙立即保留，不等待。
    for (const batch of batches) {
      const blocked = acquire(batch, '.lock')
      if (blocked) return blocked
    }
    // 普通清理须复核归属。明确清空视频时由调用方在持锁后核对整个目录的预览清单。
    if (!wholeVideo && parts.length && !isOwnBvDir(video, name)) {
      return retained('design', '清理前无法确认当前文件的归属，已保留该视频')
    }
    for (const part of parts) {
      const blocked = acquire(part, '.source.lock')
      if (blocked) return blocked
    }
    return remove(held)
  } finally {
    for (const lock of [...held.values()].reverse()) locks.unlock(lock)
  }
}

/**
 * 用户点「清除」走这条：删掉缓存根下**属于我们的**条目，别人的东西一个都不动。
 * `opts.dryRun` 为真时只枚举不删，`plan` 逐项列出「这次会删什么 / 多少文件 / 多少字节」。
 * 干跑与真删共用同一个循环和同一套归属判据 —— 单写一份干跑枚举迟早与真删分叉。
 *
 * 三道闸，缺一道就会删到用户文件：
 *   ① 不是带标记的缓存根 → 一个文件都不动（`isOurCacheRoot`）；
 *   ② 每一格都要过归属判据（`isOwnBvDir` / `OWN_CACHE_DIRS` + 内容校验 / `looksLikeOwnUrlDir`）；
 *      白名单目录**不能只认名字**：缓存根可以被指到任何目录，用户自建的 `frames/` 会被整棵删掉；
 *   ③ 删不掉的记 `failed`（不是「没动」），调用方据此改退出码——
 *      原来 EPERM 混在 skipped 里还说「没动」，用户以为清干净了。
 */
export function removeOwned(dir, opts = {}) {
  const dryRun = opts?.dryRun === true
  // C236b：三档 deleteMode 共用这一个删除函数。这里只用字面量归一，不调外部函数——
  //   C10 的 vm 夹具会抠走本函数体单独编译，prelude 里没有那些依赖。
  const mode = opts?.mode === 'recycle' || opts?.mode === 'smart' ? opts.mode : 'permanent'
  let files = 0
  let bytes = 0
  let removedItems = 0
  const plan = [] // 干跑时逐项记「这次会删什么」；与真删共用下面同一轮枚举，不另写一套判据
  const skipped = [] // 归属不足、受锁等本次保留的条目
  const failed = [] // 本插件条目但真没删掉（只读目录 / 权限）；根目录读取失败也记这里（X-12）；干跑无删除失败，但根读失败照记
  const overflow = { count: 0, bytes: 0 } // 回收站放不下而跳过的重要文件，绝不静默降级成直删
  const recycled = []
  const direct = [] // permanent 档真直删的条目，往外传给面板按实际处置显示（不能只在 deletePaths 内部有）
  const emptyRemoved = [] // 真删时确实收掉的空 BV 壳（无文件，单独记，不算删除文件）
  const emptyResult = (extraSkipped) => ({ files, bytes, removedItems, skipped: extraSkipped || skipped, failed, dryRun, plan, mode, overflow, recycled, direct, emptyRemoved })
  if (!isOurCacheRoot(dir)) return emptyResult([{ kind: 'design', name: dir, why: '不是一个带标记的缓存根，不动' }])
  let list = []
  try { list = readdirSync(dir, { withFileTypes: true }) } catch (e) {
    // X-12 P1-F1：根目录读失败不得伪装「已清理 0 项」成功（force 绕过 ls 守卫后走到这里）。
    //   记 failed（与 removeAllOwned 根读失败同形态），消费链据此改退出码 / ok:false。
    failed.push({ name: dir, why: `缓存根目录读取失败（${e?.code || 'IO'}），本次清理统计不完整：${String(e?.message || e)}` })
    return emptyResult()
  }
  // 干跑与真删只差「最后那一下删除」：归属判据、体积统计、跳过清单全部同一轮。
  const record = (name, f, b) => { files += f; bytes += b; plan.push({ name, files: f, bytes: b }) }
  /**
   * 单个条目的删除落点：先把目录展开成具体文件清单，两档都走 deletePaths（结构上删不了目录）。
   * 删完用 pruneDeletedDirs 自底向上收空壳，非空目录保留、不报错。
   * 返回 null=删掉 / '__SKIP__'=放不下跳过 / 字符串=失败原因。
   */
  const del = (p, name, held) => {
    let fps, dirs
    try {
      if (lstatSync(p).isDirectory()) ({ files: fps, dirs } = expandDir(p))
      else { fps = [p]; dirs = [] }
    } catch { fps = [p]; dirs = [] } // 已消失：交给 deletePaths 记 gone
    if (held) {
      // 仅处置锁覆盖的批次和分 P。枚举中看到晚到的目录时保留整项，避免删掉它正读取的共享源。
      if (dirs.some((d) => {
        const lockName = bvFrameLockName(p, d)
        return lockName && !held.has(join(d, lockName))
      })) {
        skipped.push({ kind: 'unreadable', name, why: '清理时出现本次未锁定的帧目录，已保留该视频，请重试' })
        return
      }
      fps = fps.filter((fp) => !held.has(fp))
    }
    // 1825 返修：expandDir 只跳条目本身的链接，不核物理边界；交删前逐个 realpath 核在根内。
    const before = fps.length
    fps = fps.filter((fp) => entryInsideDedicatedRoot(dir, fp))
    dirs = dirs.filter((d) => entryInsideDedicatedRoot(dir, d))
    if (fps.length !== before) {
      failed.push({ name, why: '有文件物理边界越界（junction/链接），已跳过不删' })
      return
    }
    // 目录里一个文件都没有（空壳）：直接 prune，不调 deletePaths（避免 gone 空转）。
    // 空壳判断放在过滤掉本次持有的锁文件之后：含空帧子目录的 BV 初始没有真实文件，
    // 不能因为 withBvFrameLocks 刚建的 .lock/.source.lock 把它误当成有内容的 BV。
    const emptyShell = fps.length === 0
    if (!fps.length) {
      const pruned = pruneDeletedDirs(dirs)
      return emptyShell ? { emptyShell: true, removedDir: pruned.collected.includes(p) } : null
    }
    const entries = fps.map((fp) => {
      let sz = 0
      try { sz = lstatSync(fp).size } catch {}
      return { path: fp, name: basename(fp), rel: relative(dir, fp).replace(/\\/g, '/'), bytes: sz }
    })
    const r = deletePaths(entries, { mode, root: dir, probe: opts?.probe })
    files += r.removed
    bytes += r.bytes
    if (r.removed) removedItems++
    overflow.count += r.overflow.count
    overflow.bytes += r.overflow.bytes
    if (r.overflow.count) skipped.push({ kind: 'overflow', name, why: '回收站空间不足，部分或全部成员保留' })
    for (const file of r.gone || []) skipped.push({ kind: 'changed', name: file, why: '处置前已消失' })
    failed.push(...r.failed)
    recycled.push(...r.recycled)
    direct.push(...r.direct)
    // 持锁时收空壳：等待重试的生产者已经建好了批次目录，解锁后还需要原路径。
    const pruned = pruneDeletedDirs(dirs)
    return emptyShell ? { emptyShell: true, removedDir: pruned.collected.includes(p) } : null
  }
  for (const e of list) {
    const p = join(dir, e.name)
    // 日志不进删除路径，但要在 skipped 里点名说清原因。
    //   三处闸都绑在同一个 dirIsProvablyOurs 判定上：把上面那行改回可认领，这里就不再拦，
    //   一处改坏就能让 C367 红；也避免「改一处不生效、状态半新半旧」的机制分叉。
    if (e.name === '_logs' && !dirIsProvablyOurs(p, 0, { all: true })) {
      skipped.push({ kind: 'design', name: e.name, why: LOGS_SKIP_WHY }); continue
    }
    // 2026-11-01（X-02）：`OWN_CACHE_DIRS.has(name)` 原来是一票通过——只看名字，不看内容。
    //   缓存根可以被 BILI_WATCH_CACHE / deps-config.json 指到任何目录（只要有标记文件），
    //   用户在那种根下自建 frames/ 放素材，点「清除」就被整棵删掉，skipped 里还一个字不提。
    //   标记 + frames/用户.psd + 一个有 meta 的 BV → removed=2，psd 没了，skipped 是空数组。
    //   现在与自动清理（isOwnedEntry）共用同一个内容判据，两条删除路径只保留一个口径。
    const named = OWN_CACHE_DIRS.has(e.name)
    // 现在 includeLogs 只剩 dirStat 的面板占用一处用途，删除路径不再传这个标志。
    const namedOurs = named ? dirIsProvablyOurs(p, 0) : false
    // 0.4.13：UNPROVABLE_DIRS 一律走 dirIsProvablyOurs 那一条判定，
    //   不许靠 looksLikeOwnUrlDir 绕过——`_hot` 里若碰巧有 .tool.txt，旧代码会在这里整棵认领，
    //   而 isOwnedEntry 走 UNPROVABLE 短路返回 false，两个删除入口结论相反（A5 矛盾 A）。
    //   统一成保守口径：这里对五个名字一律不通过 looksLikeOwnUrlDir。
    const urlDirOk = !UNPROVABLE_DIRS.has(e.name) && looksLikeOwnUrlDir(p, e.name)
    const bvOurs = e.isDirectory() && isOwnBvDir(p, e.name)
    if (e.isDirectory() && (bvOurs || namedOurs || urlDirOk)) {
      if (dryRun) {
        const st = dirStat(p)
        if (BV_DIR_RE.test(e.name) && st.files === 0) skipped.push({ kind: 'empty', name: e.name, why: EMPTY_BV_WHY })
        else record(e.name, st.files, st.bytes)
      } else if (bvOurs) {
        let outcome = null
        const retained = withBvFrameLocks(dir, p, e.name, opts.ttlMs, (held) => { outcome = del(p, e.name, held) })
        if (retained) skipped.push(retained)
        else if (outcome?.emptyShell && outcome.removedDir) {
          emptyRemoved.push({ kind: 'empty', name: e.name, why: EMPTY_BV_REMOVED_WHY })
        } else if (existsSync(p)) {
          // 空 BV 壳会因持锁/等锁生产者留在原处；清完后再记一条空目录说明，不把它当失败。
          let left = 0
          try { left = dirStat(p).files } catch {}
          if (left === 0) skipped.push({ kind: 'empty', name: e.name, why: EMPTY_BV_KEPT_WHY })
        }
      } else del(p, e.name)
    } else if (e.isFile() && e.name.startsWith('.') && isProvenDotName(e.name)) {
      try { if (dryRun) record(e.name, 1, lstatSync(p).size); else del(p, e.name) } catch (err) { failed.push({ name: e.name, why: String(err?.message || err) }) }
    } else if (e.isFile() && e.name === 'login-qr.png') {
      // E7 顺带（2026-10-30）：登录二维码写在缓存根，而原判据只认 BV 目录与 10 个固定子目录，
      //   于是 clean 每次都把它当「不是 bili-watch 的数据」跳过——迁移函数却专门保留它，
      //   两处口径互相矛盾，结果是这张图永远留在缓存根。它确实是我们写的，该清。
      try { if (dryRun) record(e.name, 1, lstatSync(p).size); else del(p, e.name) } catch (err) { failed.push({ name: e.name, why: String(err?.message || err) }) }
    } else if (e.isFile() && e.name === CACHE_MARK) {
      // 缓存根标记：静默保留，不进 skip 清单（这是我们自己写的，不是别人的东西）
    } else if (e.isDirectory() && named) {
      // 名字在白名单里但内容判据不认领：可能是真混了别人的东西，也可能是这五个目录
      //   的内部文件名给不出归属凭证（UNPROVABLE_DIRS）。两种都不动，别把后者说成前者
      //   ——旧措辞会把本插件产物说成用户误放的东西，改后只如实说「认不出归属」。
      skipped.push({ kind: 'design', name: e.name, why: `${e.name}/ 暂不自动清理（内部文件名无法区分归属，需手动处理）` })
    } else if (e.isDirectory() && /^https?/i.test(e.name)) {
      // 返修：URL 形目录整棵归属证明不足（没有强凭证，或混入用户文本类文件），
      //   保守跳过整棵、不做部分删除；skipped 里点名说清，别让用户以为清干净了。
      skipped.push({ kind: 'design', name: e.name, why: '整棵归属证明不足，跳过不删（没有删除任何文件）' })
    } else if (e.isDirectory() && (e.name === '_search' || e.name === '_hot' || LOCAL_UNIT.test(e.name))) {
      skipped.push({ kind: 'design', name: e.name, why: '请在面板「搜索、热门与本地缓存」中点选清理' })
    } else if (e.isDirectory() && e.name === '_tasks') {
      // gen- 单元不在普通清理白名单内：它们按单元/批次点选处置（/cache/gen/*）。
      //   整棵跳过时若还说「不是本插件的文件」，用户会以为抽帧产物成了别人的东西——
      //   说清该走哪条路，别让人以为「立即清理」已经把它清干净了。
      skipped.push({ kind: 'design', name: e.name, why: '_tasks/ 请用「按单元/批次清理」处置，这里不动' })
    } else if (e.isDirectory() && BV_DIR_RE.test(e.name)) {
      // 2026-12-15 2326 单：name 是 BV 形但整棵归属不全（混入 meta.json.tmp/notes.txt 等，
      //   或目录读不全）时，普通清理按全或无保留整个 BV。旧文案说成「不是缓存条目」会让用户
      //   以为它不是自己的东西；这里如实说清本次未能确认并清理，并指向面板点选路径。
      skipped.push({ kind: 'design', name: e.name, why: '该 BV 目录本次未能确认归属并清理，已保留整个目录；可在面板「按 BV / 分 P / 帧批次清理」查看并处置' })
    } else {
      skipped.push({ kind: 'design', name: e.name, why: '不是 bili-watch 的缓存条目，不动' })
    }
  }
  return emptyResult()
}

/**
 * C236b：`clean --all` / 面板「清空全部」的枚举与删除。目标是清到只剩 CACHE_MARK 一个条目。
 *
 * 与常规 clean 共用上面那一套归属判据（isOurCacheRoot → isOwnBvDir / 白名单内容校验 /
 * 正面文件名）。认不出归属的条目照样跳过——`--all` 是「强制清我们自己的产物」，不是
 * 「删掉这个目录里的一切」；只有带标记的缓存根才会被清，用户误放进来的文件一个都不动。
 *
 * 删除不再直接 rmSync：与常规 clean、自动清理一样交给 lib/recycle.mjs 的 deletePaths，
 * 三档 deleteMode、容量闸、失效面回落在三条路径上完全一致。
 */
/** 目录里有没有「重要文件」：--all 整棵删时按最保守的一档决定要不要进回收站。 */
function dirHasImportant(p, depth = 0) {
  if (depth > 4) return false
  let list
  try { list = readdirSync(p, { withFileTypes: true }) } catch { return false }
  for (const x of list) {
    if (isImportant(x.name)) return true
    if (x.isDirectory() && dirHasImportant(join(p, x.name), depth + 1)) return true
  }
  return false
}

/**
 * 0.4.11 / issue #15 根因 2：容器目录里一个认不出归属的文件，不许拖住整棵。
 *
 * 顶层 `frames/` 这类容器原来走「整棵全或无」：里面只要有一个 `BVxxx.mp4` 给不出
 *   凭证，整棵进 skipped，另外那 17 个本来有凭证的文件一起删不掉。现在容器判不出时
 *   下钻一层，逐子目录各自判归属；子目录仍判不出就再下钻到文件级，把散文件逐个判。
 *   认不出的散文件（那个 .mp4、用户放的 .psd）**只 skip 它自己**，不牵连整个容器。
 *
 * 不把 `frames` 加进 UNPROVABLE_DIRS —— 那个集合在 dirIsProvablyOurs 里是「整棵不判」
 *   语义，加进去反而让有凭证的子目录一起删不掉，盲区更大。
 * 下钻只从顶层 OWN_CACHE_DIRS 容器发起，不去翻用户自己放的顶层目录。
 * 深度上限与 dirHasImportant 的 `depth > 4` 同口径；超限按认不出处理（安全侧）。
 */
const DRILL_MAX_DEPTH = 4

/**
 * N-F2（2026-11-25 / 1516 首修，1805 再修）：条目的稳定标识。
 *   - 每个 entry（目录型、散文件、foreign）都带 fp：
 *     · 目录 fp = 递归子树摘要，每条是「相对路径|size|mtimeNs|ctimeNs|ino」；
 *     · 散文件 fp = 同四元组（单条）。
 *     用 lstatSync(p,{bigint:true}) 拿纳秒精度与 inode。换内容但保留 mtimeNs 的等长改写
 *     会被 ctimeNs/ino 变化抓住——只靠 size + mtimeMs 挡不住「复制时保留时间戳」的重放。
 *   - 局限（如实记，不藏）：同一毫秒窗口内的高频改写 ctimeNs 可能不变（实测 100 次里
 *     78 次没变，跨秒则 100/100 变）。所以这不是密码学防篡改，只是把误删概率压到极低；
 *     不退回全量内容哈希——真实缓存 1531 文件 / 314 MB 上内容哈希要 493ms，元数据四元组 11ms。
 *   - 同字节重写（1939 C 件，故意保留）：writeMeta 走 tmp+rename，即使写入内容字节完全相同，
 *     inode 也会换，四元组因此变化 → 该目录被判「内容已变化」跳过、提示重预览。这是**故意保留的
 *     保守行为**：代价是用户需重新预览一次，收益是绝不误删可能已变的文件。另有同 tick 高频
 *     等长改写的残余漏判（实测 30 轮里 9 轮 token 不变；加间隔则 0/60）——已知限制，不写成已修好。
 *   /cache/preview 把标识随清单返回，/cache/clear 执行前重新枚举再算一次比对，
 *   清单里没有（确认后新增）或标识变了的一律跳过，绝不误删。
 */
/**
 * 内容核对（补充上段 N-F2 注释）：
 *   同 tick 等长改写时 ctimeNs 也可能不变，四元组挡不住。withContent 模式下 metaFp/subtreeFp 的 fp
 *   追加 1MB 分块流式内容摘要（绝不一次读进内存）；读不全（打不开 / 中途出错 / 权限不足）返回 null
 *   =「无法核实」，调用方须保留该对象并进 skipped，目录内任一文件读不到则整棵跳过。
 *   内容核对只用于显式预览（previewAll / cacheBreakdown）与带 tokens 的确认清理；CLI 不带 tokens 的
 *   老路、归属判定、/status 轮询都不开 withContent，性能与契约不变。
 */
export function entryToken(e) {
  return e.fp ? `${e.name}|${e.fp}` : `${e.name}|${e.bytes}|${e.mtimeMs}`
}
function mtimeOf(p) {
  try { return lstatSync(p).mtimeMs } catch { return 0 }
}
/** 1MB 分块流式内容摘要；返回 null 表示无法核实（打不开/读中途出错）。绝不一次读进内存。 */
const CONTENT_CHUNK = 1024 * 1024
function contentFp(p, length = 16) {
  let fd
  try { fd = openSync(p, 'r') } catch { return null }
  try {
    const h = createHash('sha256')
    const buf = Buffer.allocUnsafe(CONTENT_CHUNK)
    let n
    while ((n = readSync(fd, buf, 0, CONTENT_CHUNK, null)) > 0) h.update(buf.subarray(0, n))
    return h.digest('hex').slice(0, length)
  } catch { return null } finally { try { closeSync(fd) } catch {} }
}
/** 单文件指纹：size|mtimeNs|ctimeNs|ino（+ withContent 时追加内容摘要）。withContent 下读不全返回 null=无法核实。 */
function metaFp(p, withContent = false, filesOut = null) {
  try {
    const st = lstatSync(p, { bigint: true })
    let base = `${st.size}|${st.mtimeNs}|${st.ctimeNs}|${st.ino}`
    if (withContent) {
      const cfp = contentFp(p)
      if (cfp === null) return null
      base += `|${cfp}`
    }
    // 与内容摘要同一次观察里冻结具体文件清单（成员上限：令牌核准成员=执行消费成员）。
    if (Array.isArray(filesOut)) filesOut.push(p)
    return createHash('sha256').update(base).digest('hex').slice(0, 16)
  } catch { return withContent ? null : '' }
}
function subtreeFileVersion(path, stat, withContent) {
  const base = `${stat.size}|${stat.mtimeNs}|${stat.ctimeNs}|${stat.ino}`
  if (!withContent) return base
  const sha = contentFp(path)
  return sha === null ? null : `${base}|${sha}`
}

// rel 相对于 _tasks。沿用生产目录名，包括 Number(step) 生成的指数写法。
function fullClearGenBatch(rel) {
  const [unit, frames, batch, ...member] = rel.split('/')
  if (!member.length || !/^gen-[0-9a-z]+$/i.test(unit) || frames.toLowerCase() !== 'frames') return null
  const step = Number(batch.slice(0, -1))
  return step > 0 && genBatchName(step).toLowerCase() === batch.toLowerCase()
    ? [unit, frames, batch].join('/') : null
}

/** 递归子树摘要：每条「相对路径|size|mtimeNs|ctimeNs|ino」(+内容摘要) 排序拼接取 sha256 前16位。只在 preview / clear 那一下跑，绝不进 /status。withContent 下任一文件读不全返回 null=整棵无法核实。 */
function subtreeFp(p, withContent = false, filesOut = null, gen = null) {
  const parts = []
  let unverifiable = false
  const walk = (dir, rel) => {
    let list
    try { list = readdirSync(dir, { withFileTypes: true }) } catch { parts.push(rel + '|ERR'); unverifiable = true; return }
    for (const e of list) {
      if (e.name === CACHE_MARK) continue
      const cp = join(dir, e.name)
      const crel = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) { walk(cp, crel); continue }
      if (e.isSymbolicLink()) { unverifiable = true; parts.push(`${crel}|LINK`); continue }
      const batch = gen && fullClearGenBatch(crel)
      // 批次互斥文件属于写读协议，预览和确认均不把它计为可删产物。
      if (batch && crel.slice(batch.length).toLowerCase() === '/.lock') continue
      try {
        // 与内容摘要同一次 walk 里冻结具体文件清单——成员上限的核心：
        //   token 核准的成员与 removeAllOwned 实际消费的清单来自同一次观察。
        if (Array.isArray(filesOut)) filesOut.push(cp)
        const st = lstatSync(cp, { bigint: true })
        const version = subtreeFileVersion(cp, st, withContent)
        if (version === null) { unverifiable = true; parts.push(`${crel}|READERR`); continue }
        if (gen) {
          gen.files++
          gen.bytes += Number(st.size)
          if (batch) {
            if (!gen.batches.has(batch)) gen.batches.set(batch, [])
            gen.batches.get(batch).push({ name: crel.slice(batch.length + 1), version })
          }
        }
        parts.push(`${crel}|${version}`)
      } catch { parts.push(`${crel}|ERR`); unverifiable = true }
    }
  }
  walk(p, '')
  if (withContent && unverifiable) return null
  parts.sort()
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16)
}

function drillForAll(dir, rel, depth, entries, skipped, opts, foreign) {
  // 与 enumerateForAll 同一个 withContent 开关；opts 由 enumerateForAll 一路透传下来，
  //   显式预览/确认清理才开，CLI / 归属判定 / status 轮询默认 false（性能与契约不变）。
  const withContent = opts?.withContent === true
  if (depth > DRILL_MAX_DEPTH) {
    skipped.push({ kind: 'design', name: rel, why: '目录层级超过下钻上限，认不出归属，--all 也不动' })
    return
  }
  let list
  try { list = readdirSync(dir, { withFileTypes: true }) } catch {
    skipped.push({ kind: 'design', name: rel, why: '目录读不出来，认不出归属，--all 也不动' })
    return
  }
  const manifest = ledgerFilesOf(dir)
  for (const e of list) {
    if (e.name === CACHE_MARK) continue
    const p = join(dir, e.name)
    // 容器里的同名日志子目录同样不删：否则下钻会把 runs.jsonl 当固定产物逐个收走。
    if (e.name === '_logs' && !dirIsProvablyOurs(p, 0, { all: true })) {
      skipped.push({ kind: 'design', name: `${rel}/_logs`, why: LOGS_SKIP_WHY }); continue
    }
    const childRel = `${rel}/${e.name}`
    if (e.isDirectory()) {
      // 子目录先整棵判；判得出就整棵收，判不出再下钻一层，逐条目判。
      // urlDir 这一项补 UNPROVABLE_DIRS 屏蔽，与另外两条删除路径
      //   （isOwnedEntry :476 / removeOwned :613）统一口径——此前这里缺屏蔽，`_hot`
      //   只含用户 .tool.txt 时会在 --all 下钻被整棵认领，另两条路径却保守保留。
      const ours = isOwnBvDir(p, e.name)
        || (!UNPROVABLE_DIRS.has(e.name) && looksLikeOwnUrlDir(p, e.name))
        || dirIsProvablyOurs(p, 0, { all: true })
      if (!ours) { drillForAll(p, childRel, depth + 1, entries, skipped, opts, foreign); continue }
      const frozen = []
      const dFp = subtreeFp(p, withContent, frozen)
      if (dFp === null) { skipped.push({ kind: 'design', name: childRel, why: '目录内有文件读不全，无法核实内容，保留不删（请检查权限/占用）' }); continue }
      const st = dirStat(p)
      // smart 档只把显式清单里的重要文件送回收站；整棵删时把「目录含重要文件」翻成
      //   一个能触发同一份 isImportant 的相对路径，宁可整棵进回收站也不漏掉可恢复性。
      const important = dirHasImportant(p)
      entries.push({ name: childRel, path: p, rel: important ? `${childRel}/asr.txt` : `${childRel}/`, files: st.files, bytes: st.bytes, mtimeMs: mtimeOf(p), fp: dFp, frozenFiles: frozen.map((x) => resolve(x)).sort() })
    } else {
      // 容器里的散文件逐个判归属（两值）：
      //   ・own → 收进 entries（有正向凭证，是我们自己写的，含台账文件）；
      //   ・foreign → 只有 opts.includeUnknown 为真才收（并标 class:'foreign'），
      //     否则只 skip 它自己，why 写明需勾选『连同这些文件一起删除』。
      //   没有正向凭证的一律 foreign：认不出形状的 .mp4 和用户随手放的 .md / .jpg
      //   同待遇，默认都保住，不再有「默认可删的灰区」。
      const cls = classifyLoose(dir, e, manifest, depth, opts)
      if (cls === 'foreign' && !opts?.includeUnknown) {
        let bytes = 0
        try { bytes = lstatSync(p).size } catch {}
        // 第二类 foreign：仍必须留在 skipped（C350 的 unrecognizedCount = skipped.length
        //   依赖它），这里 foreign 只是同一批条目的汇总视图，供确认框列出「可能不是本插件的文件」。
        skipped.push({ kind: 'design', name: childRel, why: '可能不是本插件的文件，需勾选『连同这些文件一起删除』才会删' })
        const fFp = metaFp(p, withContent)
        if (fFp === null) { skipped.push({ kind: 'design', name: childRel, why: '文件读不全，无法核实内容，保留不删（请检查权限/占用）' }); continue }
        foreign.push({ name: childRel, bytes, mtimeMs: mtimeOf(p), fp: fFp })
        continue
      }
      let bytes = 0
      try { bytes = lstatSync(p).size } catch {}
      const frozen = []
      const sFp = metaFp(p, withContent, frozen)
      if (sFp === null) { skipped.push({ kind: 'design', name: childRel, why: '文件读不全，无法核实内容，保留不删（请检查权限/占用）' }); continue }
      const important = isImportant(e.name)
      entries.push({ name: childRel, path: p, rel: important ? `${childRel}/asr.txt` : childRel, files: 1, bytes, mtimeMs: mtimeOf(p), fp: sFp, frozenFiles: frozen.map((x) => resolve(x)).sort(), ...(cls === 'foreign' ? { class: 'foreign' } : {}) })
    }
  }
}

/**
 * 2026-12-04（1638 第二件）：专用根「彻底清空」的空间边界枚举。
 *
 * 与 enumerateForAll 的本质区别：不做逐文件归属判断。根是已核实的专用根
 * （isDedicatedRoot 在分流处已判），根内的一切都是全清范围——用户放进去的
 * 文件、散件、未知格式一律进清单，只保留根标记与受保护的 _logs。
 * 资格来自空间边界，但根身份/物理边界由分流处与 entryInsideDedicatedRoot 核实，
 * 符号链接由 walkInsideRoot 跳过且不跟随。
 *
 * 每个顶层条目聚合成一条 entry，形状与 enumerateForAll 完全兼容（previewFromEnum /
 * breakdownFromEnum / removeAllOwned 的展开逻辑都不用改）。读不全的文件进 skipped
 * 并让整棵按「无法核实」保留——不拿「取消归属判断」当绕过读取失败的借口。
 *
 * 边界核实真的接进来（2026-12-04 1825 返修）：每个条目 realpath 后必须在根内，
 * 符号链接不跟随；目录内部交给 walkInsideRoot 逐项核边界（含子层 junction），
 * 它报了 skipped 就整棵保留。删除链在 expandDir 之后还会再过一次物理边界。
 */
function enumerateDedicated(dir, opts = {}) {
  const withContent = opts?.withContent === true
  const entries = []
  const skipped = []
  const foreign = []
  // X-12：根级读失败与正常根 enumerateForAll 同语义（抛给调用方），不得空返伪装「空缓存」；
  //   上层 cachePreview/cacheBreakdown 的 catch 据此打 enumerateError 标记。
  const list = readdirSync(dir, { withFileTypes: true })
  for (const e of list) {
    if (e.name === CACHE_MARK) continue
    const p = join(dir, e.name)
    // 物理边界先判：符号链接一律不跟随；普通条目 realpath 后也要留在根内。
    // 放 _logs 之前是有意的——_logs 若本身是越界链接，理由应是「边界挡的」，
    // 不是「它是 _logs 所以留」（行为都安全，但记下的理由要如实）。
    if (e.isSymbolicLink()) { skipped.push({ kind: 'design', name: e.name, why: '符号链接不跟随，保留不删' }); continue }
    // 与上一行的关系如实写清：Windows 上 junction 的 isSymbolicLink() 恒为真，
    // realpath 落到根外的顶层条目必然先被上一行挡下，真正的拦截由上一行承担；
    // 本行在 Windows 上是防御性冗余。其它平台符号链接语义不同，本行仍管用，故保留。
    if (!entryInsideDedicatedRoot(dir, p)) { skipped.push({ kind: 'design', name: e.name, why: 'outside-dedicated-root' }); continue }
    // 日志受保护；与 enumerateForAll 的 _logs 口径一致。
    if (e.name === '_logs') { skipped.push({ kind: 'design', name: e.name, why: LOGS_SKIP_WHY }); continue }
    let fp, frozen
    const gen = withContent && e.isDirectory() && e.name.toLowerCase() === '_tasks'
      ? { bytes: 0, files: 0, batches: new Map() } : null
    if (e.isDirectory()) {
      // walkInsideRoot 逐项过同一个 entryInsideDedicatedRoot；子层 junction / 越界都进它的 skipped。
      // 整棵保守保留：宁可不删，也不跟随链接碰到根外文件。
      const scan = walkInsideRoot(dir, p, { files: [], skipped: [] })
      if (scan.skipped.length) { skipped.push({ kind: 'design', name: e.name, why: '目录内含有越界或链接内容，无法核实，整棵保留不删' }); continue }
      frozen = []
      fp = subtreeFp(p, withContent, frozen, gen)
    } else { frozen = []; fp = metaFp(p, withContent, frozen) }
    if (fp === null) { skipped.push({ kind: 'design', name: e.name, why: '目录/文件内有读不全的内容，无法核实，保留不删（请检查权限/占用）' }); continue }
    const st = gen || (e.isDirectory() ? dirStat(p) : { files: 1, bytes: (() => { try { return lstatSync(p).size } catch { return 0 } })() })
    entries.push({ name: e.name, path: p, rel: e.isDirectory() ? `${e.name}/` : e.name,
      files: st.files, bytes: st.bytes, mtimeMs: mtimeOf(p), fp, frozenFiles: frozen.map((x) => resolve(x)).sort(),
      ...(gen?.batches.size ? { genBatches: gen.batches } : {}) })
  }
  return { entries, skipped, foreign }
}

export function enumerateForAll(dir, opts = {}) {
  // 内容核对开关，只有显式预览/确认清理才开；CLI / 归属判定 / status 轮询默认 false。
  const withContent = opts?.withContent === true
  // 专用根彻底清空：按空间边界整根收，免逐文件归属判断（1638 第二件）。
  // 只在真实专用根分流；随机名夹具/老调用方继续走下面的逐文件归属，契约不变。
  if (isDedicatedRoot(dir)) return enumerateDedicated(dir, opts)
  const entries = []
  const skipped = []
  const foreign = []
  const manifest = ledgerFilesOf(dir)
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === CACHE_MARK) continue
    const p = join(dir, e.name)
    // --all 也不碰日志；点名 skip，别让「日志不见了解释不了」。
    //   同 removeOwned，条件绑在 dirIsProvablyOurs 上，改坏那一行 C367 会红。
    if (e.name === '_logs' && !dirIsProvablyOurs(p, 0, { all: true })) {
      skipped.push({ kind: 'design', name: e.name, why: LOGS_SKIP_WHY }); continue
    }
    const named = OWN_CACHE_DIRS.has(e.name)
    if (e.isDirectory()) {
      // BV 目录 / 命名容器 / 通用 URL 目录：命名容器整棵判不出时下钻逐条目判。
      // 对齐两条删除路径：looksLikeOwnUrlDir 这一项补 UNPROVABLE 屏蔽，与 removeOwned
      //   的 `!UNPROVABLE_DIRS.has(e.name) && looksLikeOwnUrlDir(...)` 对齐。否则 `_hot`
      //   只含一个用户 .tool.txt 时会在「清空全部」这条路径被整棵认领真删（F-01 残留口）。
      const ours = isOwnBvDir(p, e.name) || (named && dirIsProvablyOurs(p, 0, { all: true }))
        || (!UNPROVABLE_DIRS.has(e.name) && looksLikeOwnUrlDir(p, e.name))
      if (!ours) {
        // 根因 2：顶层整棵判不出的容器目录，下钻逐条目判；其余一律只 skip 自己。
        //   下钻出的 foreign 条目要能冒泡到顶层 foreign 数组（透传同一引用）。
        if (named) drillForAll(p, e.name, 1, entries, skipped, opts, foreign)
        else if (/^https?/i.test(e.name)) {
          // 返修：URL 形目录整棵归属证明不足，跳过整棵且不做部分删除。
          skipped.push({ kind: 'design', name: e.name, why: '整棵归属证明不足，跳过不删（--all 也不动）' })
        }
        else skipped.push({ kind: 'design', name: e.name, why: '认不出归属，--all 也不动' })
        continue
      }
      const frozen = []
      const dFp = subtreeFp(p, withContent, frozen)
      if (dFp === null) { skipped.push({ kind: 'design', name: e.name, why: '目录内有文件读不全，无法核实内容，保留不删（请检查权限/占用）' }); continue }
      const st = dirStat(p)
      const important = dirHasImportant(p)
      entries.push({ name: e.name, path: p, rel: important ? `${e.name}/asr.txt` : `${e.name}/`, files: st.files, bytes: st.bytes, mtimeMs: mtimeOf(p), fp: dFp, frozenFiles: frozen.map((x) => resolve(x)).sort() })
      continue
    }
    // 顶层散文件：两值归属（own 收，foreign 按 opts.includeUnknown 决定；无默认可删的灰区）。
    const cls = classifyLoose(dir, e, manifest, 0, opts)
    if (cls === 'foreign' && !opts?.includeUnknown) {
      let bytes = 0
      try { bytes = lstatSync(p).size } catch {}
      // 第二类 foreign：仍必须留在 skipped（C350 的 unrecognizedCount = skipped.length
      //   依赖它），foreign 只是同一批条目的汇总视图，供确认框列出「可能不是本插件的文件」。
      skipped.push({ kind: 'design', name: e.name, why: '可能不是本插件的文件，需勾选『连同这些文件一起删除』才会删' })
      const fFp = metaFp(p, withContent)
      if (fFp === null) { skipped.push({ kind: 'design', name: e.name, why: '文件读不全，无法核实内容，保留不删（请检查权限/占用）' }); continue }
      foreign.push({ name: e.name, bytes, mtimeMs: mtimeOf(p), fp: fFp })
      continue
    }
    let bytes = 0
    try { bytes = lstatSync(p).size } catch {}
    const frozen = []
    const sFp = metaFp(p, withContent, frozen)
    if (sFp === null) { skipped.push({ kind: 'design', name: e.name, why: '文件读不全，无法核实内容，保留不删（请检查权限/占用）' }); continue }
    const important = isImportant(e.name)
    entries.push({ name: e.name, path: p, rel: important ? `${e.name}/asr.txt` : e.name, files: 1, bytes, mtimeMs: mtimeOf(p), fp: sFp, frozenFiles: frozen.map((x) => resolve(x)).sort(), ...(cls === 'foreign' ? { class: 'foreign' } : {}) })
  }
  return { entries, skipped, foreign }
}

/** 只在用户点「清空全部」那一下跑：确认框要写「将删除 N 项 / X MB」，绝不能进 /status 轮询。 */
export function previewAll(root, opts = {}) {
  if (!isOurCacheRoot(root)) return emptyPreview()
  const mm = activeRootMismatch(root)
  if (mm) return { ...emptyPreview(), refused: mm.why }
  try {
    const { entries, foreign } = enumerateForAll(root, { ...opts, withContent: true })
    return previewFromEnum(entries, foreign)
  } catch { return emptyPreview() }
}

/**
 * 面板预览的一次请求快照：候选枚举只做一次，清单与三数从同一份 entries/skipped/foreign 组装。
 * occupied 仍独立走 dirStat；这里不保存结果，也不做跨请求/进程级摘要缓存。
 * 真删确认必须另发请求，由 removeAllOwned 重新从磁盘枚举，绝不复用这份预览。
 */
export function cachePreview(root, opts = {}) {
  if (!isOurCacheRoot(root)) return { ...emptyPreview(), skipped: [], breakdown: emptyBreakdown() }
  const mm = activeRootMismatch(root)
  if (mm) return { ...emptyPreview(), skipped: [], breakdown: emptyBreakdown(), refused: mm.why }
  let entries = []
  let skipped = []
  let foreign = []
  let enumerated = false
  let enumerateError = null
  try {
    ({ entries, skipped, foreign } = enumerateForAll(root, { ...opts, withContent: true }))
    enumerated = true
  } catch (e) {
    // 与旧 previewAll 的保守失败语义一致：候选清零；三数仍保留独立 occupied，Y=0、Z=X。
    // X-12 P1-F2：另打 enumerateError + refused——失败预览不得给可继续清空的假象
    //   （index.js fullClearPreview 据此不签发 previewId）。
    enumerateError = { code: e?.code || 'IO', message: String(e?.message || e) }
  }
  const occupied = dirStat(root)
  const logsInfo = logsStatOf(opts?.logsDir)
  return {
    ...(enumerated ? previewFromEnum(entries, foreign) : emptyPreview()),
    ...(enumerateError ? { enumerateError, refused: `缓存内容枚举失败（${enumerateError.code}），预览不完整，不能据此清理，请检查权限/占用后重试` } : {}),
    // 批次4返修任务2：确认框要「如实显示受保护或跳过的项」逐条原因。这是纯展示字段，
    //   只带 name/why/kind 三项，与 /cache/clear 回执 d.skipped 同形态；不动 breakdown 三数口径、
    //   不动 enumerateDedicated 归属逻辑、不带任何授权字段。
    skipped: [...skipped, ...entries.filter(isEmptyBvShell).map(fullEmptyBvNote)].map((s) => ({ name: String(s?.name || ''), why: String(s?.why || ''), kind: String(s?.kind || 'design') })),
    breakdown: breakdownFromEnum(occupied, entries, skipped, foreign, logsInfo),
  }
}

function deleteConfirmedGenEntry(entry, fileEntries, dirs, { ttlMs, ...opts }) {
  const locks = makeLocks({ ttlMs })
  const held = []
  const retained = (kind, why) => ({ retained: { kind, name: entry.name, why } })
  const changed = () => retained('changed', '确认后的 gen 帧批次已变化或无法核实，已保留，请重新预览')
  const verify = () => {
    const tasks = realpathSync.native(entry.path)
    if (tasks !== join(realpathSync.native(opts.root), entry.name)) return changed()
    for (const batch of [...entry.genBatches.keys()].sort()) {
      const path = join(tasks, batch)
      const identity = genDirectoryIdentity(path, path)
      if (!identity) return changed()
      const lock = locks.tryLockSync(path, '.lock', { existingDir: true, processLifetime: true })
      if (!lock) {
        return classifyLock(readLock(join(path, '.lock')), ttlMs).state === 'live'
          ? retained('locked', `gen 帧批次 ${batch} 正在被占用，已保留，请等任务结束后重新预览`)
          : retained('unreadable', `无法取得 gen 帧批次 ${batch} 的锁，已保留，请重新预览`)
      }
      held.push(lock)
      if (genDirectoryIdentity(path, path)?.key !== identity.key) return changed()
    }
    // 顶层 _tasks 仍是一项确认。所有相关批次持锁后，复核同一次 token 枚举观察到的版本。
    for (const [batch, files] of entry.genBatches) {
      for (const { name, version } of files) {
        const path = join(tasks, batch, name)
        const st = lstatSync(path, { bigint: true, throwIfNoEntry: false })
        if (!st?.isFile() || realpathSync.native(path) !== path || subtreeFileVersion(path, st, true) !== version) return changed()
      }
    }
    return null
  }
  try {
    let refusal
    try {
      refusal = verify()
    } catch (error) {
      refusal = error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? changed()
        : retained('unreadable', `无法完成 gen 帧批次核对（${error?.code || 'IO'}），已保留，请重新预览`)
    }
    if (refusal) return refusal
    const deleted = deletePaths(fileEntries, opts)
    // 在锁还在时收空壳。正在等锁的生产者已经建好批次目录，释放后仍要能在原路径抢锁。
    pruneDeletedDirs(dirs)
    return { deleted }
  } finally {
    for (const lock of held) locks.unlock(lock)
  }
}

export function removeAllOwned(dir, opts = {}) {
  const mode = opts?.mode === 'recycle' || opts?.mode === 'smart' ? opts.mode : 'permanent'
  const dryRun = opts?.dryRun === true
  if (!isOurCacheRoot(dir)) {
    return { items: 0, files: 0, removedFiles: 0, plannedFiles: 0, bytes: 0, skipped: [{ kind: 'design', name: dir, why: '不是一个带标记的缓存根，不动' }], failed: [], dryRun, plan: [], mode, overflow: { count: 0, bytes: 0 }, recycled: [], direct: [] }
  }
  const mm = activeRootMismatch(dir)
  if (mm) {
    return { items: 0, files: 0, removedFiles: 0, plannedFiles: 0, bytes: 0, skipped: [{ kind: 'design', name: dir, why: mm.why }], failed: [], dryRun, plan: [], mode, overflow: { count: 0, bytes: 0 }, recycled: [], direct: [], refused: mm.why }
  }
  let built
  // 带 tokens 的确认清理要重算内容摘要与预览对齐；不带 tokens（CLI/老调用方）不开，契约不变。
  try { built = enumerateForAll(dir, Array.isArray(opts?.tokens) ? { ...opts, withContent: true } : opts) } catch (e) {
    return { items: 0, files: 0, removedFiles: 0, plannedFiles: 0, bytes: 0, skipped: [], failed: [{ name: dir, why: String(e?.message || e) }], dryRun, plan: [], mode, overflow: { count: 0, bytes: 0 }, recycled: [], direct: [] }
  }
  let { entries } = built
  // N-F2（2026-11-25）：确认边界——只处理「用户确认过且仍匹配」的对象。
  //   opts.tokens 是 /cache/preview 返回的稳定标识清单；执行前逐个核对，清单里没有的
  //   （确认之后新增）或标识变了（同数量同字节替换）的一律跳过并计入 skipped，绝不误删。
  //   没带 tokens（老调用方/CLI 直接调）走老路，保持兼容。
  const extraSkipped = []
  if (Array.isArray(opts?.tokens)) {
    // 空清单 = 确认时没有可删对象：一个都不删；仅实际变化才需要重新预览（区别于「没带 tokens 字段」的老调用方）。
    if (opts.tokens.length === 0) {
      extraSkipped.push({ kind: 'empty', scope: 'confirmation', name: '(确认清单为空)', why: '确认时没有可删对象，本次不删除任何文件' })
    }
    const allowed = new Set(opts.tokens)
    entries = entries.filter((e) => {
      if (allowed.has(entryToken(e))) return true
      // kind:'changed' 机器可读——确认边界导致的变化/新增，前端据此单独分组，
      //   不再靠中文 why 正则猜（1939 A 件）。
      extraSkipped.push({ kind: 'changed', name: e.name, why: '确认之后新增或内容已变化，跳过不删（请重新预览确认）' })
      return false
    })
  }
  // 全清同样不把空 BV 壳当可清项：预览与 CLI --all --dry-run 只列真实内容；
  // 空壳单列 skipped(empty)，实际全清保持现行边界（不删目录），回执按实况记“未清理空目录”。
  const emptyEntries = entries.filter(isEmptyBvShell)
  const visibleEntries = entries.filter((e) => !isEmptyBvShell(e))
  const sums = visibleEntries.reduce((a, e) => ({ files: a.files + e.files, bytes: a.bytes + e.bytes }), { files: 0, bytes: 0 })
  if (dryRun) {
    return { items: visibleEntries.length, ...sums, removedFiles: 0, plannedFiles: sums.files, skipped: [...built.skipped, ...extraSkipped, ...emptyEntries.map(fullEmptyBvNote)], failed: [], dryRun, plan: visibleEntries, mode, overflow: { count: 0, bytes: 0 }, recycled: [], direct: [] }
  }
  // 逐个顶层条目展开成具体文件清单，两档都走 deletePaths（结构上删不了目录树）。
  // 每个条目独立拿结果，计数按条目汇总；目录删完 pruneDeletedDirs 收空壳，非空保留、不报错。
  // 每个条目只查一次卷容量（不是每文件查一次），满足「避免反复探测同一卷」。
  const total = {
    removed: 0, bytes: 0, failed: [], overflow: { count: 0, bytes: 0 },
    recycled: [], direct: [], gone: [],
  }
  let removedItems = 0
  for (const e of visibleEntries) {
    let fps, dirs
    // 成员上限时间窗注入点（成员上限判据专用，生产 path 恒空）：在 fps 计算之前触发，
    //   让「冻结清单 vs 重扫」两条路径对被注入的文件产生不同结果，判据才分得开真假。
    //   与下面的 testHook（展开后换 junction、验边界闸）是两个不同时机，互不干扰。
    if (typeof opts?.memberHook === 'function') opts.memberHook({ dir, e })
    // 成员上限：执行只消费预览算 fp 同一次观察里冻结的 frozenFiles，不再 expandDir 重枚举磁盘。
    //   token 核准的成员与真实删除的清单同源；凭据校验后插进来的文件从没被核准，不会被删。
    //   没有 frozenFiles 的老调用方（CLI 直调/老夹具）走原展开路径，保持兼容。
    if (Array.isArray(e.frozenFiles)) {
      fps = e.frozenFiles.map((x) => resolve(x))
      // 空壳目录回收：只收本次成员涉及的目录，向上到当前根 dir 为止，不越过它。
      dirs = []
      for (const fp of fps) {
        let d = dirname(fp)
        while (d && d !== resolve(dir)) {
          dirs.push(d)
          const parent = dirname(d)
          if (parent === d) break
          d = parent
        }
      }
    } else {
      try {
        if (lstatSync(e.path).isDirectory()) ({ files: fps, dirs } = expandDir(e.path))
        else { fps = [e.path]; dirs = [] }
      } catch { fps = [e.path]; dirs = [] }
    }
    // 仅测试可见的最窄注入点：生产路径 opts.testHook 恒空，不执行。
    // 在展开之后、边界闸之前模拟「枚举完成后、执行前目录被换成 junction」的时间窗，
    // 用来把执行层过滤的稳定打红/打绿，不靠 sleep，也不改对外生产语义（1903 返修）。
    if (typeof opts?.testHook === 'function') opts.testHook({ dir, e, fps, dirs })
    // 1825 返修：expandDir 只跳「条目本身是链接」，不核物理边界。交 deletePaths 前逐文件
    // 再过一次 realpath 边界闸；中间某层被 junction 替换、解析到根外的文件一律挡下不删。
    const before = fps.length
    fps = fps.filter((fp) => entryInsideDedicatedRoot(dir, fp))
    if (fps.length !== before) total.failed.push({ name: e.name, why: '展开后有文件物理边界越界（junction/链接），已跳过不删' })
    dirs = dirs.filter((d) => entryInsideDedicatedRoot(dir, d))
    const fileEntries = fps.map((fp) => {
      let sz = 0
      try { sz = lstatSync(fp).size } catch {}
      return { path: fp, name: basename(fp), rel: relative(dir, fp).replace(/\\/g, '/'), bytes: sz }
    })
    const deleteOpts = { mode, root: dir, probe: opts?.probe }
    let rr
    if (Array.isArray(opts.tokens) && e.genBatches) {
      const attempt = deleteConfirmedGenEntry(e, fileEntries, dirs, { ...deleteOpts, ttlMs: opts.ttlMs })
      if (attempt.retained) { extraSkipped.push(attempt.retained); continue }
      rr = attempt.deleted
    } else {
      rr = deletePaths(fileEntries, deleteOpts)
      pruneDeletedDirs(dirs)
    }
    total.removed += rr.removed
    total.bytes += rr.bytes
    total.failed.push(...(rr.failed || []))
    total.recycled.push(...(rr.recycled || []))
    total.direct.push(...(rr.direct || []))
    total.gone.push(...(rr.gone || []))
    total.overflow.count += rr.overflow.count
    total.overflow.bytes += rr.overflow.bytes
    if (rr.removed) removedItems++
  }
  const r = total
  const emptyKept = emptyEntries.filter((e) => existsSync(e.path))
    .map((e) => ({ kind: 'empty', name: e.name, why: EMPTY_BV_KEPT_WHY }))
  const skipped = [...built.skipped, ...extraSkipped, ...emptyKept, ...r.gone.map((name) => ({ kind: 'changed', name, why: '处置前已消失' }))]
  if (r.overflow.count) skipped.push({ kind: 'overflow', name: `回收站空间不足（${r.overflow.count} 项）`, why: '跳过不删，没有改走永久删除' })
  return {
    items: r.removed, files: sums.files, removedFiles: r.removed, removedItems, plannedFiles: sums.files,
    bytes: r.bytes, skipped, failed: r.failed,
    dryRun, plan: visibleEntries, mode, overflow: r.overflow, recycled: r.recycled, direct: r.direct,
  }
}

// 点选确认只消费本进程中预览冻结的文件清单。
const genPreviews = new Map()
const GEN_PREVIEW_TTL = 15 * 60 * 1000
const GEN_PREVIEW_LIMIT = 16
const scopeLocalName = (root, path) => relative(root.real, path).replace(/\\/g, '/')
// 缓存根相对路径 → 「<BV>/<pN>」，只认 `<BV>/frames/pN/<leaf>` 这一个形状。
//   用来认出「这一份 meta.json 是不是某个分 P 的凭据」，不能用 basename：
//   `<BV>/notes/p1/meta.json` 的 basename 同样是 p1，但它是用户自己放的，不是我们的凭据。
const partLocalName = (name) => {
  const pieces = String(name || '').split('/')
  return pieces.length === 4 && pieces[1] === 'frames' && BV_PART_RE.test(pieces[2])
    ? pieces[0] + '/' + pieces[2] : null
}
const AT_FRAME_SHAPE = new RegExp(`^${FRAME_SHAPE_SRC.atTime}$`, 'i')

function genDirectoryIdentity(path, expectedPath) {
  try {
    const st = lstatSync(path, { bigint: true })
    const real = realpathSync.native(path)
    if (st.isDirectory() && (!expectedPath || real === expectedPath)) {
      return { real, key: JSON.stringify([real, String(st.dev), String(st.ino)]) }
    }
  } catch {}
  return null
}

function genFileVersion(root, path, withContent = true) {
  try {
    const name = relative(root.real, path)
    if (realpathSync.native(path) !== join(root.real, name)) return null
    const statKey = (st) => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('|')
    const st = lstatSync(path, { bigint: true })
    if (!st.isFile()) return null
    const key = statKey(st)
    if (!withContent) return { key, bytes: Number(st.size) }
    const sha = contentFp(path, 64)
    if (sha === null || statKey(lstatSync(path, { bigint: true })) !== key) return null
    return { key: key + '|' + sha, sha, bytes: Number(st.size) }
  } catch { return null }
}

function genHasAsrEnd(path) {
  let fd
  try {
    fd = openSync(path, 'r')
    const tail = Buffer.alloc(64)
    const size = lstatSync(path).size
    const n = readSync(fd, tail, 0, tail.length, Math.max(0, size - tail.length))
    return tail.subarray(0, n).toString('utf8').trimEnd().endsWith(ASR_CACHE_END)
  } catch { return false } finally { if (fd !== undefined) closeSync(fd) }
}

function genJson(file) {
  try { return file && JSON.parse(readFileSync(file.path, 'utf8')) } catch { return null }
}

function lockCanBeReclaimed(owner, sourceDownload = false) {
  const c = classifyLock(owner)
  // 源下载锁由清理方接管：死 pid / 过期 / 坏锁都可回收；活锁仍不列入（路由 lockState 也会拒绝）。
  // 其余任务锁保持原口径：只收已退出持有者的 dead-pid 锁。
  return sourceDownload ? c.state !== 'live' : c.why === 'dead-pid'
}

function sourceDownloadLockReclaimable(path, ttlMs) {
  const s = inspectSourceDownloadLock(path, ttlMs)
  return s.state === 'stale' || s.state === 'corrupt'
}

function genListFiles(root, dir, records, skipped, family, dirs, ttlMs) {
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch {
    skipped.push({ kind: 'unreadable', name: scopeLocalName(root, dir), why: '目录读不全，已保留' })
    return
  }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    const name = scopeLocalName(root, path)
    // 结果目录只取平铺的工具回答，避开 _misc 的状态文件和其他内容。
    if (family === 'other' && name.startsWith('_') &&
      (!entry.isFile() || !PROVEN_TOOL_TXT_RE.test(entry.name))) continue
    if (entry.name === CACHE_MARK) continue
    // 批次锁与共享源锁由清理方接管并释放。其余任务锁只收已经退出的持有者。
    const taskLock = entry.name.endsWith('.lock')
    const sourceDownload = family === 'gen' && entry.name === SOURCE_DOWNLOAD_LOCK
    if (taskLock && (!entry.isFile() || entry.name === '.lock' || entry.name === '.source.lock' ||
      !entry.name.startsWith('.'))) continue
    if (sourceDownload) {
      // 源下载锁：只有 stale / 超过写入宽限的 corrupt 可回收；live 排除（由 guard 挡），
      // pending（刚建好还在写）与 unreadable（临时读失败）也保守排除，不能当坏锁收走。
      if (!sourceDownloadLockReclaimable(path, ttlMs)) {
        const s = inspectSourceDownloadLock(path, ttlMs)
        if (s.state !== 'absent') {
          skipped.push({ kind: s.state === 'live' ? 'locked' : 'unreadable', name,
            why: s.state === 'live' ? '源下载任务正在运行，已保留'
              : s.state === 'pending' ? '源下载锁刚创建、仍在写入，已保留'
                : s.state === 'unreadable' ? '源下载锁存在但读不出来，已保留' : '源下载锁已变化，已保留' })
        }
        continue
      }
    } else if (taskLock && !lockCanBeReclaimed(readLock(path), false)) continue
    if (entry.isDirectory() && genDirectoryIdentity(path, path)) {
      genListFiles(root, path, records, skipped, family, dirs, ttlMs)
      continue
    }
    const pieces = name.split('/')
    if (family === 'bv' && entry.isFile() && pieces.length === 4 && pieces[1] === 'frames' &&
      BV_PART_RE.test(pieces[2]) && entry.name === 'source.mp4') {
      // 共享源无需归属匹配。预览和清理核对同一物理文件、长度及纳秒时间，避免读完整视频。
      const version = genFileVersion(root, path, false)
      if (version) records.set(name, { name, path, ...version, protected: true, sharedSource: true, family, keptKind: 'source',
        keptWhy: '下次抽帧不用重下；只保护它不被 clean --scope 删掉（任何层级都不删）。要清：不带 --scope 的普通 clean（连整个单元一起清），或面板「清空此视频全部缓存」取消勾选「保留共享源视频」，或面板按项勾选这个源（需同时勾选它的依赖批次）' })
      else skipped.push({ kind: 'unreadable', name, why: '共享源身份读不出来，已保留' })
      continue
    }
    const version = entry.isFile() ? genFileVersion(root, path) : null
    if (version) records.set(name, { name, path, ...version, taskLock, sourceDownload, family })
    else skipped.push({ kind: entry.isFile() || entry.isDirectory() ? 'unreadable' : 'design', name,
      why: '无法核实普通文件或物理位置，已保留' })
  }
  dirs?.push(dir)
}

function scopedLedger(meta) {
  if (meta?.ledgerVersion !== 2 || !Array.isArray(meta.files) ||
    (meta.boundFiles !== undefined && !Array.isArray(meta.boundFiles))) return null
  return { meta, registered: new Set(meta.files.map((row) => row?.name)),
    bound: new Map((meta.boundFiles || []).filter((row) => typeof row?.name === 'string').map((row) => [row.name, row])) }
}

function matchesBinding(file, binding, dir, meta) {
  return typeof binding?.dir === 'string' && (resolve(binding.dir) === dir || (meta && priorExport(dir, basename(file.path), meta))) &&
    binding.bytes === file.bytes && binding.sha256 === file.sha
}

function classifyScopedBatch(batch, records, skipped, contract) {
  const files = [...records.values()].filter((record) => dirname(record.path) === batch.path)
  const manifestFile = records.get(batch.name + '/manifest.json')
  const metaFile = records.get(batch.name + '/meta.json')
  const manifest = genJson(manifestFile)
  const ledger = scopedLedger(genJson(metaFile))
  const { validManifest, acceptsFrame, canBind = true } = contract(manifest)
  const listed = new Set(validManifest && Array.isArray(manifest.files) ? manifest.files : [])
  const frames = files.filter((file) => acceptsFrame(basename(file.path)))
  for (const frame of frames) {
    const name = basename(frame.path)
    const binding = ledger?.bound.get(name)
    if (binding) {
      if (canBind && ledger.registered.has(name) && matchesBinding(frame, binding, batch.path)) {
        frame.kind = 'frames'
      }
    } else if ((!metaFile || ledger) && listed.has(name)) {
      // 旧版逐名清单能指向实际产物。只有数量的清单不授予成员归属。
      frame.kind = 'frames'
    }
  }
  const usesCredentials = (name) => acceptsFrame(name) || ledger?.registered.has(name)
  for (const file of [validManifest && manifestFile, ledger && metaFile]) {
    if (!file) continue
    if (files.every((item) => !usesCredentials(basename(item.path)) || item.kind === 'frames')) {
      file.kind = 'frames'
      file.credentialFor = { dir: batch.path, usesCredentials }
    } else {
      file.protected = true
      skipped.push({ kind: 'design', name: file.name, why: '仍有未证帧，保留批次凭证' })
    }
  }
}

// 通用 URL 的正文、边界副本和 JSON 由 printText 在实际落点登记。
// 兼容曾经和 _tasks 并列存放的 gen- 目录。仅当登记的内容全部可删才清理其账本。
function classifyTextOutputs(unit, records) {
  classifyTextLedger(unit.name, unit.path, records, basename(unit.path))
  // 重跑遇到用户改过的正文时，改道副本由 safe-output 目录自己的账本登记。
  classifyTextLedger(unit.name + '/safe-output', join(unit.path, 'safe-output'), records)
}

function classifyTextLedger(prefix, dir, records, tag) {
  const metaFile = records.get(prefix + '/meta.json')
  const meta = genJson(metaFile)
  const ledger = scopedLedger(meta)
  if (!ledger || (tag && meta.bv !== tag)) return
  for (const name of ledger.registered) {
    const file = records.get(prefix + '/' + name)
    if (file && dirname(file.path) === dir && matchesBinding(file, ledger.bound.get(name), dir)) file.kind = 'artifacts'
  }
  const usesCredentials = (name) => ledger.registered.has(name)
  if ([...records.values()].some((file) => dirname(file.path) === dir &&
    usesCredentials(basename(file.path)) && !file.kind)) {
    metaFile.protected = true
    return
  }
  metaFile.kind = 'artifacts'
  metaFile.credentialFor = { dir, usesCredentials }
}

// 转写临时文件用生产进程的 PID 命名。本地 WAV 在取得转写锁前就已写入。
function classifyTranscriptionTemp(unit, file) {
  if (dirname(file.path) !== unit.path) return
  const tag = basename(unit.path)
  const leaf = basename(file.path)
  if (file.taskLock && leaf === '.' + tag + '.lock') file.kind = 'artifacts'
  if (!leaf.startsWith(tag + '-')) return
  const temp = /^(\d+)\.(?:asr\.tmp|wav)$/.exec(leaf.slice(tag.length + 1))
  if (!temp) return
  if (pidAlive(Number(temp[1]))) file.protected = true
  else file.kind = 'artifacts'
}

function genClassifyUnit(unit, records, skipped) {
  classifyTextOutputs(unit, records)
  const knownSources = new Set(unit.members.sources.map((it) => it.path))
  const sourceName = /^(?:video\.(?:mp4|webm|mkv|mov|m4v|flv|3gp|ts|avi)|audio\.(?:wav|m4a|aac|opus|ogg|webm|mp3|flac))(?:\.part)?$/i
  const asrTail = /^-small-(?:[a-f0-9]{8}|noscript)\.txt$/i
  for (const file of records.values()) {
    classifyTranscriptionTemp(unit, file)
    const leaf = basename(file.path)
    if (dirname(file.path) === unit.path && PROVEN_TOOL_TXT_RE.test(leaf)) file.kind = 'artifacts'
    if (dirname(file.path) === unit.path && leaf.startsWith(unit.tag) &&
      asrTail.test(leaf.slice(unit.tag.length)) && genHasAsrEnd(file.path)) file.kind = 'asr'
    if (knownSources.has(dirname(file.path)) && sourceName.test(leaf)) file.kind = 'sources'
    if (knownSources.has(dirname(file.path)) && file.taskLock && leaf === '.source-download.lock') file.kind = 'artifacts'
  }
  for (const batch of unit.members.frames) {
    classifyScopedBatch(batch, records, skipped, (manifest) => genBatchContract(unit, batch, manifest))
  }
}

function genBatchContract(unit, batch, manifest) {
  return {
    validManifest: manifest?.ok === true && manifest.tag === unit.tag && Number.isFinite(manifest.step) &&
      manifest.step > 0 && genBatchName(manifest.step) === basename(batch.path),
    acceptsFrame: frameMembers('local', { tag: unit.tag }).accept,
  }
}

function bvBatchContract(unit, part, batch, manifest) {
  const tag = basename(batch.path)
  const matches = manifest?.ok === true && manifest.bv === unit.bv && manifest.p === Number(part.leaf.slice(1))
  if (tag === 'peek') return { validManifest: matches, acceptsFrame: frameMembers('peek').accept }
  if (tag.startsWith('at-')) {
    const times = manifest?.times
    const validManifest = matches && Array.isArray(times) && times.length > 0 &&
      times.every((time) => Number.isFinite(time) && time >= 0) &&
      (tag === atDirTag(times) || tag === `at-${times.length}p`)
    const names = validManifest ? new Set(frameMembers('at', { times }).names()) : null
    return { validManifest, acceptsFrame: (name) => names ? names.has(name) : AT_FRAME_SHAPE.test(name),
      canBind: validManifest }
  }
  return { validManifest: matches && (manifest.times == null) && Number.isFinite(manifest.step) &&
    manifest.step > 0 && tag === `${manifest.scene === true ? 'scene-' : ''}${manifest.step}s`,
  acceptsFrame: frameMembers('bv', { bv: unit.bv }).accept }
}

function bvSubdirs(root, parent, pattern) {
  if (!genDirectoryIdentity(parent, parent)) return []
  let entries
  try { entries = readdirSync(parent, { withFileTypes: true }) } catch { return [] }
  return entries.filter((entry) => entry.isDirectory() && pattern.test(entry.name)).map((entry) => {
    const path = join(parent, entry.name)
    return { leaf: entry.name, name: scopeLocalName(root, path), path }
  })
}

function bvScopes(root, unit, records, skipped) {
  const rootMeta = genJson(records.get(unit.name + '/meta.json'))
  const scopes = [{ ...unit, scope: 'unit', title: typeof rootMeta?.title === 'string' ? rootMeta.title : '' }]
  const ledgers = new Map([[unit.path, scopedLedger(rootMeta)]])
  const sheetDir = join(unit.path, 'sheets')
  ledgers.set(sheetDir, scopedLedger(genJson(records.get(unit.name + '/sheets/meta.json'))))
  const asrDir = join(unit.path, 'asr')
  const asrName = new RegExp(`^${unit.bv}-(p[1-9]\\d*)-\\d+-small-(?:[a-f0-9]{8}|noscript)\\.txt$`)
  const artifactPart = new RegExp(`^${unit.bv}-(p[1-9]\\d*)(?:[-.]|$)`)
  for (const file of records.values()) {
    const leaf = basename(file.path)
    const dir = dirname(file.path)
    if (ledgers.has(dir)) {
      const ledger = ledgers.get(dir)
      if (leaf === 'meta.json' && (ledger || (dir === unit.path && rootMeta?.bv === unit.bv))) {
        file.protected = true
        file.keptKind = 'ledger'
        // 此元数据只在显式整单元清理时随单元删除。
        // 分范围的 `--scope` 保留它；普通 clean 与面板整视频清理会处理它。
        file.keptWhy = '`--scope` 不动它；普通 clean 与面板整视频会连它一起清'
        skipped.push({ kind: 'design', name: file.name, why: '保留视频元数据与其他产物的账本' })
      } else if (ledger?.registered.has(leaf) && matchesBinding(file, ledger.bound.get(leaf), dir, ledger.meta)) {
        file.kind = 'artifacts'
        file.part = artifactPart.exec(leaf)?.[1]
      }
    } else if (dir === asrDir) {
      const match = asrName.exec(leaf)
      if (match && genHasAsrEnd(file.path)) { file.kind = 'asr'; file.part = match[1] }
    }
  }
  for (const part of bvSubdirs(root, join(unit.path, 'frames'), BV_PART_RE)) {
    // 分 P 直属的 meta.json 只有在「同 P 有源 + 有该源的写入记录」时才是身份凭据。
    //   无源时，同名 meta.json 可能是用户文件，不应认作插件写入凭据，
    //   否则 --scope-extra 会把它当作插件凭据保护起来。
    //   判据与 sourceProvenState 同源：读 meta.writes[resolve(source.mp4)] 且 ownsWrite 通过，
    //   也就是「这份源确实是我写的」。缺失、异常、旧版、被替换一律不保护，维持原来的 extra 身份。
    //   不新增自动删除，也不扩展身份体系，更不为列出视频去全盘读源（只读 pN 下这一份 meta）。
    const partMeta = records.get(part.name + '/meta.json')
    if (partMeta && dirname(partMeta.path) === part.path && !partMeta.protected && partOwnsSource(part.path)) {
      partMeta.protected = true
      partMeta.keptKind = 'credential'
      partMeta.keptWhy = '这份源的归属凭据；删了之后源认不出是谁下的'
      skipped.push({ kind: 'design', name: partMeta.name, why: '保留共享源的身份凭据' })
    }
    scopes.push({ ...part, scope: 'part', includes: (file) => file.part === part.leaf })
    for (const batch of bvSubdirs(root, part.path, BV_BATCH_RE)) {
      classifyScopedBatch(batch, records, skipped, (manifest) => bvBatchContract(unit, part, batch, manifest))
      scopes.push({ ...batch, scope: 'batch' })
    }
  }
  return scopes
}

const LOCAL_UNIT = /^local-[\w\u4e00-\u9fa5-]*-[a-f0-9]{12}$/
const LOCAL_BATCH = /^local-[\w\u4e00-\u9fa5-]*-[a-f0-9]{12}-\d+(?:\.\d+)?s-v2$/

function otherUnits(root) {
  const top = bvSubdirs(root, root.real, /^(?:_search|_hot|_misc|local-.*|gen-[a-f0-9]{10})$/)
  const batches = bvSubdirs(root, join(root.real, 'frames'), LOCAL_BATCH)
  return [...top.filter(({ name }) => !name.startsWith('local-') || LOCAL_UNIT.test(name)), ...batches]
}

function otherScopes(unit, records, skipped) {
  if (unit.name.startsWith('frames/')) {
    classifyScopedBatch(unit, records, skipped, (manifest) => ({
      validManifest: manifest?.ok === true && LOCAL_UNIT.test(manifest.tag) &&
        unit.leaf === `${manifest.tag}-${manifest.step}s-v2`,
      acceptsFrame: frameMembers('local', { tag: unit.leaf.replace(/-[\d.]+s-v2$/, '') }).accept,
    }))
    return [{ ...unit, scope: 'batch' }]
  }
  const local = LOCAL_UNIT.test(unit.name)
  if (unit.name.startsWith('gen-')) classifyTextOutputs(unit, records)
  for (const file of records.values()) {
    if (local) classifyTranscriptionTemp(unit, file)
    const leaf = basename(file.path)
    if (dirname(file.path) === unit.path && PROVEN_TOOL_TXT_RE.test(leaf)) file.kind = 'artifacts'
    else if (local && leaf.startsWith(unit.name + '-') && leaf.endsWith('.txt') && genHasAsrEnd(file.path)) file.kind = 'asr'
  }
  return [{ ...unit, scope: 'unit' }]
}

function scopedEntrySummary(scope, owned, extra, kept, fp) {
  const contents = { asr: [], frames: [], sources: [], foreign: extra.map((file) => file.name) }
  for (const file of owned) (contents[file.kind] ||= []).push(file.name)
  if (kept.length) {
    // B-1：contents.kept 保持纯字符串数组——tools/look.mjs:4963 按名字集合消费它，
    //   改成对象数组会让 CLI 的「保护项 / 自放文件」分类失效。另开 keptDetails 带
    //   相对路径与字节供面板显示。
    contents.kept = kept.map((file) => file.name)
    contents.keptDetails = kept.map((file) => {
      let bytes = file.bytes
      if (bytes === undefined) {
        try { bytes = lstatSync(file.path).size } catch { bytes = 0 }
      }
      return { name: file.name, path: file.path, bytes: Number(bytes) || 0 }
    })
  }
  return {
    name: scope.name, scope: scope.scope, fp, contents,
    files: owned.length, bytes: owned.reduce((n, file) => n + file.bytes, 0),
    members: owned.map(({ name, bytes }) => ({ name, bytes })),
  }
}

/** CLI 已指定批次时，先用原布局规则定位，再读取该批次的正文。面板仍预览所有可选项。 */
function scopedBatchOf(root, unit, family, { part: partName, tag }) {
  if (family === 'gen') {
    const batch = unit.members.frames.find((entry) => basename(entry.path) === tag)
    return batch && { batch, contract: (manifest) => genBatchContract(unit, batch, manifest) }
  }
  const part = bvSubdirs(root, join(unit.path, 'frames'), BV_PART_RE).find((entry) => entry.leaf === partName)
  if (!part) return null
  const batch = bvSubdirs(root, part.path, BV_BATCH_RE).find((entry) => entry.leaf === tag)
  return batch && { batch, contract: (manifest) => bvBatchContract(unit, part, batch, manifest) }
}

function readScopedPreview(dir, family, opts = {}) {
  const root = genDirectoryIdentity(dir)
  if (!root || !isOurCacheRoot(root.real)) return { entries: [], foreign: [], skipped: [] }
  if (family === 'other' && !activeDedicatedRoot(root.real)) {
    return { entries: [], foreign: [], skipped: [{ name: dir, why: '无法确认当前专用缓存根，请重新打开面板' }] }
  }
  const now = Date.now()
  for (const [id, preview] of genPreviews) if (preview.expires <= now) genPreviews.delete(id)
  const fp = (family === 'bv' ? 'b2-' : 'g2-') + randomUUID()
  const preview = { family, root, mode: opts.mode, expires: now + GEN_PREVIEW_TTL,
    scopes: new Map(), extras: new Map(), sources: new Map(), batches: new Map() }
  const entries = [], foreign = [], skipped = [], sources = []
  const units = family === 'other' ? otherUnits(root) : family === 'bv' ? bvSubdirs(root, root.real, BV_DIR_RE) : opts.unitName
    ? [genUnitOf(join(root.real, '_tasks'), basename(opts.unitName))].filter(Boolean) : listGenUnits(root.real)
  for (const unit of units) {
    if (opts.unitName && opts.unitName !== unit.name) continue
    if (!genDirectoryIdentity(unit.path, join(root.real, ...unit.name.split('/')))) continue
    if (family === 'bv') unit.bv = unit.name.slice(0, 12)
    const target = opts.batch ? scopedBatchOf(root, unit, family, opts.batch) : null
    if (opts.batch && (!target || !genDirectoryIdentity(target.batch.path, join(root.real, ...target.batch.name.split('/'))))) continue
    const records = new Map()
    const unitSkipped = []
    genListFiles(root, target?.batch.path || unit.path, records, unitSkipped, family, undefined, opts.ttlMs)
    const scanProblem = unitSkipped[0]?.why
    let scopes
    if (target) {
      classifyScopedBatch(target.batch, records, unitSkipped, target.contract)
      scopes = [{ ...target.batch, scope: 'batch' }]
    } else if (family === 'bv') {
      scopes = bvScopes(root, unit, records, unitSkipped)
    } else if (family === 'other') {
      scopes = otherScopes(unit, records, unitSkipped)
    } else {
      genClassifyUnit(unit, records, unitSkipped)
      scopes = [{ ...unit, scope: 'unit' }, ...unit.members.frames.map((batch) => ({ ...batch, scope: 'batch' }))]
    }
    skipped.push(...unitSkipped)
    const files = [...records.values()]
    // B-2：共享源（protected + sharedSource）进独立候选列表，不进 foreign/extra。
    //   只是候选，默认仍保留；只有 confirm 阶段逐项点选且依赖全在删除集才放行。
    const unitSources = []
    for (const file of files) {
      if (file.sharedSource && family === 'bv') {
        // token 以 '|'+fp 结尾，confirm 阶段 token.split('|').at(-1) 才能取回 preview key
        const token = 's' + preview.sources.size + '|' + fp
        const pnDir = dirname(file.path)
        const deps = sourceDependencies(pnDir, root)
        // pn 与 partLocalName 必须使用同一个物理键（`<实际目录名>/<pN>`）。
        //   旧版用 unit.bv + basename(pnDir)，旧标题目录 `BVxxx_标题` 下两者对不上，
        //   凭据计数漏掉两份 meta.json，面板待清理数字比执行端多算 2 个。纯 BV 目录两者相同。
        const entry = { name: file.name, bytes: file.bytes, key: file.key,
          pn: partLocalName(file.name), token, deps: deps.map(({ name, batch, cause }) => ({ name, batch, cause })) }
        preview.sources.set(token, { file, entry, part: genDirectoryIdentity(pnDir, pnDir), deps })
        unitSources.push(entry)
        sources.push(entry)
        continue
      }
      if (file.kind || file.protected) continue
      const token = fp + ':' + preview.extras.size
      preview.extras.set(token, file)
      foreign.push({ name: file.name, bytes: file.bytes, token })
    }
    for (const scope of scopes) {
      const identity = genDirectoryIdentity(scope.path, join(root.real, ...scope.name.split('/')))
      if (scope.scope === 'batch') {
        preview.batches.set(scope.path, { path: scope.path, name: scope.name, identity })
      }
      if (!identity) continue
      const inTree = (name) => name === scope.name || name.startsWith(scope.name + '/')
      const inside = files.filter((file) => inTree(file.name) || scope.includes?.(file))
      const owned = inside.filter((file) => file.kind)
      const extra = inside.filter((file) => !file.kind && !file.protected)
      const kept = inside.filter((file) => file.protected)
      const blocked = family === 'bv' && unitSkipped.find((item) => item.kind === 'unreadable' &&
        (inTree(item.name) || (scope.scope === 'part' && (item.name === unit.name + '/asr' ||
          item.name === unit.name + '/meta.json' || item.name === unit.name + '/sheets/meta.json' ||
          item.name.startsWith(`${unit.name}/asr/${unit.bv}-${scope.leaf}-`)))))
      if (!owned.length && !extra.length && !kept.length && !blocked) continue
      const summary = scopedEntrySummary(scope, owned, extra, kept, fp)
      const choice = { summary, owned, identity, extra: new Set(extra), kept, blocked }
      if (family === 'bv' && scope.scope === 'unit' && !opts.unitName && isDedicatedRoot(root.real)) {
        // 同一批文件既可按原有归属点选，也可由用户单独确认清空这个物理目录。
        summary.video = { bv: unit.bv, title: scope.title, dir: identity.real,
          blocked: scanProblem,
          files: files.length, bytes: files.reduce((n, file) => n + file.bytes, 0),
          sourceFiles: unitSources.length, sourceBytes: unitSources.reduce((n, file) => n + file.bytes, 0) }
        // 整视频清理选择保留共享源时，同一分 P 的身份凭据 meta.json 也保留，
        //   面板的待清理计数必须同步减掉它，否则显示的数字与磁盘不符。
        //   判据与 clearVideo 里那条剔除逻辑同源（partOwnsSource + 同 P 有保留的源）。
        //
        // 不能只用末级目录名识别分 P。`<BV>/notes/p1/meta.json` 与
        //   `<BV>/frames/p1/meta.json` 的 basename 都是 p1，前者会被算成共享源的凭据，
        //   于是 sourceCredentialFiles 多出一份、面板待清理数少算一份，而磁盘上它照旧被删。
        //   凭据只有一个形状：`<BV>/frames/<pN>/meta.json` 且该 pN 真有一份被保留的源。
        const keptPns = new Set(unitSources.map((entry) => entry.pn))
        const creds = files.filter((file) => basename(file.name) === 'meta.json' &&
          keptPns.has(partLocalName(file.name)) && partOwnsSource(dirname(file.path)))
        summary.video.sourceCredentialFiles = creds.length
        summary.video.sourceCredentialBytes = creds.reduce((n, file) => n + file.bytes, 0)
        choice.videoFiles = records
      }
      preview.scopes.set(entryToken(summary), choice)
      entries.push(summary)
    }
  }
  genPreviews.set(fp, preview)
  if (genPreviews.size > GEN_PREVIEW_LIMIT) genPreviews.delete(genPreviews.keys().next().value)
  return { entries, foreign, skipped, sources }
}

/** 预览和确认共用冻结清单。旧版整树确认凭据需要重新预览。 */
export function genUnitPreview(dir, opts = {}) {
  return scopedPreview(dir, 'gen', opts)
}

export function otherUnitPreview(dir, opts = {}) {
  return scopedPreview(dir, 'other', opts)
}

export function bvUnitPreview(dir, opts = {}) {
  return scopedPreview(dir, 'bv', opts)
}

function scopedPreview(dir, family, opts) {
  const { entries, foreign, skipped, sources } = readScopedPreview(dir, family, opts)
  const unique = new Map(entries.flatMap((entry) => entry.members.map((file) => [file.name, file.bytes])))
  return { count: entries.length, files: unique.size, bytes: [...unique.values()].reduce((a, b) => a + b, 0),
    tokens: entries.map(entryToken), entries, foreign, skipped, sources }
}

export function genUnitScope(dir, scopeTag, opts = {}) {
  const fail = (why) => ({ ok: false, why, tokens: [] })
  const tag = String(scopeTag || '').trim()
  const [unit, frames, batch, ...rest] = tag.split('/')
  if (!/^gen-[\da-z]+$/i.test(unit) || (frames !== undefined &&
    (frames !== 'frames' || !batch || !GEN_BATCH_DIR_RE.test(batch) || rest.length))) {
    return fail('scope 必须是 gen- 单元名或 gen-xxx/frames/<step>s 帧批次')
  }
  if (!isOurCacheRoot(dir)) return fail('不是一个带标记的缓存根，拒绝按 scope 清理')
  const preview = genUnitPreview(dir, { ...opts, unitName: '_tasks/' + unit, ...(batch ? { batch: { tag: batch } } : {}) })
  const entry = preview.entries.find((item) => item.name === '_tasks/' + tag)
  if (!entry) return fail('找不到可预览的通用 URL 单元或帧批次')
  return { ok: true, tokens: [entryToken(entry)], label: tag, entry }
}

export function bvUnitScope(dir, scopeTag, opts = {}) {
  const fail = (why) => ({ ok: false, why, tokens: [] })
  const tag = String(scopeTag || '').trim()
  const explicit = tag.startsWith('./')
  const [unit, frames, part, batch, ...rest] = (explicit ? tag.slice(2) : tag).split('/')
  if (!BV_DIR_RE.test(unit) || unit.includes('\\') || rest.length ||
    (frames !== undefined && (frames !== 'frames' || !BV_PART_RE.test(part || ''))) ||
    (batch !== undefined && !BV_BATCH_RE.test(batch))) return fail('scope 必须是 BV 目录名、BV/frames/pN 或 BV/frames/pN/<批次>')
  if (!isOurCacheRoot(dir)) return fail('不是一个带标记的缓存根，拒绝按 scope 清理')
  let unitName = unit
  if (!explicit && unit.length === 12) {
    const candidates = bvDirCandidates(dir, unit)
    if (candidates.length > 1) return fail(`同一 BV 有多个物理目录，请明确选择：${candidates.map((c) => './' + c.name).join('、')}`)
    unitName = candidates[0]?.name || unit
  }
  const name = [unitName, frames, part, batch].filter((piece) => piece !== undefined).join('/')
  const preview = bvUnitPreview(dir, { ...opts, unitName, ...(batch ? { batch: { part, tag: batch } } : {}) })
  const entry = preview.entries.find((item) => item.name === name)
  if (!entry) return fail('找不到可预览的 BV 单元、分 P 或帧批次')
  const allowed = new Set(entry.contents.foreign)
  const available = new Map(preview.foreign.filter((file) => allowed.has(file.name)).map((file) => [file.name, file.token]))
  const extras = [...new Set(opts.extraNames || [])]
  const invalid = extras.find((item) => !available.has(item))
  if (invalid !== undefined) return fail(`额外文件不在本次所选范围的可选清单：${invalid}`)
  return { ok: true, tokens: [entryToken(entry)], extraTokens: extras.map((item) => available.get(item)), label: name, entry }
}

export function removeGenUnits(dir, opts = {}) {
  return removeScopedUnits(dir, 'gen', opts)
}

export function removeOtherUnits(dir, opts = {}) {
  return removeScopedUnits(dir, 'other', opts)
}

export function removeBvUnits(dir, opts = {}) {
  return removeScopedUnits(dir, 'bv', opts)
}

// 整视频只接受一个已预览的物理单元。批次锁和共享源锁复用普通清理，
// 用户授权的是该目录内的文件，含原本按归属清理时会留下的元数据和自放文件。
function clearVideo(root, scope, opts, result) {
  const { identity, summary, videoFiles } = scope
  const { name } = summary
  const changed = () => ({ kind: 'changed', name, why: '视频缓存已变化或无法核实，请重新预览' })
  const current = () => genDirectoryIdentity(identity.real, identity.real)?.key === identity.key
  const dirs = []
  const remove = (ownedLocks) => {
    if (!current()) return changed()
    const state = bvScopeLockState(root.real, name, opts.ttlMs, { ownedLocks })
    if (state.state !== 'free' || state.live) {
      return { kind: state.live ? 'locked' : 'unreadable', name, why: '视频正在使用或锁状态读不全，请稍后重试' }
    }
    const records = new Map()
    const skipped = []
    genListFiles(root, identity.real, records, skipped, 'bv', dirs, opts.ttlMs)
    if (skipped.length) return skipped[0]
    if (records.size !== videoFiles.size) return changed()
    const files = []
    const keptSourceDirs = new Set()
    for (const file of records.values()) {
      if (videoFiles.get(file.name)?.key !== file.key) return changed()
      if (opts.videoAction === 'keep-source' && file.sharedSource) {
        result.keptFiles.push(file.name)
        // 这条路径不走下面的 applyKept（clearVideo 直接 return），保留原因在这里补齐，
        //   否则「按选择保留」的共享源会掉进 extra 组被说成「自行放入或未证文件」。
        result.keptReasons ??= []
        result.keptReasons.push({ name: file.name, kind: 'source', why: '按选择保留（面板里取消勾选「保留共享源视频」就会删）' })
        keptSourceDirs.add(dirname(file.name))
      } else files.push({ ...file, rel: file.name })
    }
    // 只留源、不留身份记录会影响后续复用：
    //   源留下、meta.json 被删，sourceProvenState 从 proven 掉成 unproven，
    //   之后这份源认不出是谁下的。所以「保留所选源」必须连同该 P 的凭据一起保留。
    //   判据与 bvScopes 同源（partOwnsSource），只在同 P 真有源且有写入记录时成立；
    //   用户自放的同名 meta.json 不受影响，照旧跟着删。
    //   反向也明确：videoAction==='clear' 时源与凭据都在 files 里，一起清掉。
    if (keptSourceDirs.size) {
      for (let i = files.length - 1; i >= 0; i--) {
        const file = files[i]
        if (basename(file.name) !== 'meta.json' || !keptSourceDirs.has(dirname(file.name))) continue
        if (!partOwnsSource(dirname(file.path))) continue
        files.splice(i, 1)
        result.keptFiles.push(file.name)
        result.keptReasons ??= []
        result.keptReasons.push({ name: file.name, kind: 'credential', why: '这份源的归属凭据，源还在就必须留着' })
      }
    }
    // 不另把单元名作为一条汇总保留项加入 skipped；
    //   单元汇总会额外计入一项，而 N 个真实文件已逐项进了 keptFiles，导致回执里同批文件
    //   被数两遍（实测 4 个文件报 5 项），面板数与磁盘对不上。逐项原因 keptReasons 已经写全，
    //   这条汇总没有任何独立信息，删掉后 retained 才是真实文件数。
    result.files = result.plannedFiles = files.length
    const bytes = files.reduce((n, file) => n + file.bytes, 0)
    result.plan.push({ name, files: files.length, bytes })
    if (result.dryRun) {
      result.bytes = bytes
      return
    }
    const removed = deletePaths(files, { mode: result.mode, root: root.real, probe: opts.probe,
      beforeRemove: (file) => {
        if (current() && stillMatchesPreview(root, file)) return true
        result.skipped.push({ ...changed(), name: file.name })
        return false
      } })
    recordScopeRemoval(result, removed, 'bv')
  }
  if (summary.video.blocked) result.skipped.push({ kind: 'unreadable', name, why: summary.video.blocked })
  else if (!current()) result.skipped.push(changed())
  else {
    const retained = withBvFrameLocks(root.real, identity.real, name, opts.ttlMs, remove, { wholeVideo: true })
    if (retained) result.skipped.push(retained)
    else if (!result.dryRun && current()) pruneDeletedDirs(dirs.filter((dir) => entryInsideDedicatedRoot(identity.real, dir)))
  }
  return result
}

function stillMatchesPreview(root, file) {
  if (genFileVersion(root, file.path, !file.sharedSource)?.key !== file.key) return false
  // 通用 URL 源目录里的文件：同类目录的源下载锁若处于 live/pending/unreadable，
  // 这份文件也不能删（即使调用方绕过外层 guard 传入了冻结 token）。
  if (file.family === 'gen') {
    const lockPath = join(dirname(file.path), SOURCE_DOWNLOAD_LOCK)
    if (existsSync(lockPath)) {
      const s = inspectSourceDownloadLock(lockPath, undefined)
      if (s.state === 'live' || s.state === 'pending' || s.state === 'unreadable') return false
    }
  }
  if (!file.taskLock) return true
  // 只有 gen 家族的 `.source-download.lock` 才按源锁口径回收；BV 同名的用户文件仍按任务锁 dead-pid。
  if (file.sourceDownload) return sourceDownloadLockReclaimable(file.path, undefined)
  return lockCanBeReclaimed(readLock(file.path), false)
}

function activeDedicatedRoot(dir) {
  return fullClearRootIdentity().ok && !activeRootMismatch(dir) && isDedicatedRoot(dir)
}

function removeScopedUnits(dir, family, opts) {
  const mode = opts.mode === 'recycle' || opts.mode === 'smart' ? 'recycle' : 'permanent'
  const dryRun = opts.dryRun === true
  const result = { items: 0, files: 0, removedFiles: 0, plannedFiles: 0, bytes: 0, skipped: [], failed: [],
    dryRun, plan: [], mode, overflow: { count: 0, bytes: 0 }, recycled: [], direct: [], keptFiles: [],
    sources: [], sourceReport: [] }
  const stale = () => {
    result.skipped.push({ kind: 'changed', name: '(确认清单)', why: '无法核实预览的对象或删除方式，请重新预览' })
    return result
  }
  const root = genDirectoryIdentity(dir)
  if (!root || !isOurCacheRoot(root.real) || !Array.isArray(opts.tokens) ||
    (opts.extraTokens !== undefined && !Array.isArray(opts.extraTokens)) ||
    (opts.sourceTokens !== undefined && !Array.isArray(opts.sourceTokens))) return stale()
  if (!opts.tokens.length) return result
  const selected = []
  const requestTime = Date.now()
  for (const token of new Set(opts.tokens)) {
    const preview = typeof token === 'string' ? genPreviews.get(token.split('|').at(-1)) : null
    const scope = preview?.scopes.get(token)
    if (!scope || preview.family !== family || preview.expires <= requestTime || preview.root.key !== root.key ||
      (preview.mode && preview.mode !== mode)) return stale()
    selected.push({ preview, scope })
  }
  if (family === 'bv' && selected.some(({ preview }) => preview !== selected[0].preview)) return stale()
  if (family === 'other' && !activeDedicatedRoot(root.real)) return stale()
  if (opts.videoAction !== undefined) {
    const { scope } = selected[0]
    if (family !== 'bv' || !['clear', 'keep-source'].includes(opts.videoAction) ||
      selected.length !== 1 || !scope.videoFiles || opts.extraTokens?.length || opts.sourceTokens?.length ||
      !activeDedicatedRoot(root.real)) return stale()
    return clearVideo(root, scope, opts, result)
  }
  const extraSelection = new Map()
  for (const token of new Set(opts.extraTokens || [])) {
    const choice = selected.find(({ preview, scope }) => scope.extra.has(preview.extras.get(token)))
    if (!choice) return stale()
    extraSelection.set(token, choice.preview.extras.get(token))
  }
  // B-2：源 token 必须与所选 scope 来自同一份 preview，否则 stale。
  const sourceSelection = []
  for (const token of new Set(opts.sourceTokens || [])) {
    const preview = typeof token === 'string' ? genPreviews.get(token.split('|').at(-1)) : null
    const source = preview?.sources.get(token)
    if (!source || preview.family !== 'bv' || preview.expires <= requestTime ||
      preview.root.key !== root.key || (preview.mode && preview.mode !== mode) ||
      !selected.some((s) => s.preview === preview)) return stale()
    sourceSelection.push(source)
  }

  const picked = new Map()
  const kept = new Set()
  // 保留原因表：name -> { kind, why }。keptFiles 只有一个字符串数组，
  //   但「保留」至少有四种互不相同的原因（共享源、身份凭据、单元账本、用户自放文件），
  //   CLI 和回执要能分开说，不能让一句「自行放入或未证文件」把四种混成一句谎。
  //   kind 是结构化分类（source / credential / ledger / extra），下游按它分组；
  //   不要去猜 why 的中文文案——那是展示层的东西，改一个字就会让分组错位。
  //   这里只记录原因，不参与任何删除判定。
  const keptReasons = new Map()
  const keep = (file, why, kind = 'extra') => {
    kept.add(file.name)
    if (!keptReasons.has(file.name)) keptReasons.set(file.name, { kind, why })
  }
  const planScopes = new Map()
  const clearedScopes = []
  const heldBatchLocks = new Map()
  const batchStatus = new Map()
  const bvScopeAvailable = (scope) => {
    const name = scope.summary.name
    const ls = bvScopeLockState(root.real, name, opts.ttlMs, { ownedLocks: heldBatchLocks })
    if (ls.live || ls.state === 'locked') {
      result.skipped.push({ kind: 'locked', name, why: '所选范围有活动任务锁，等任务结束再清理' })
      return false
    }
    if (scope.blocked || ls.state !== 'free') {
      result.skipped.push({ kind: 'unreadable', name, why: '所选范围读不全，已保留，请重新预览' })
      return false
    }
    return true
  }
  for (const { scope, preview } of selected) {
    const scopeName = scope.summary.name
    if (genDirectoryIdentity(scope.identity.real, scope.identity.real)?.key !== scope.identity.key) {
      result.skipped.push({ kind: 'changed', name: scopeName, why: '所选目录已变化，请重新预览' })
      continue
    }
    if (family === 'bv' && !bvScopeAvailable(scope)) continue
    if (family === 'other') {
      const ls = lockState(root.real, opts.ttlMs, { scopes: [{ root: scope.identity.real, maxDepth: 2 }] })
      if (ls.state !== 'free') {
        result.skipped.push({ kind: ls.live ? 'locked' : 'unreadable', name: scopeName, why: '正在使用或读取不全，请稍后再试' })
        continue
      }
    }
    result.plan.push(scope.summary)
    clearedScopes.push(scope)
    if (sourceSelection.length) planScopes.set(scopeName, scope)
    const add = (file) => {
      // 帧和凭证按预览时的生产批次归锁。批次直接点选的额外项也沿用该批次的锁。
      const batch = file.kind === 'frames' ? preview.batches.get(dirname(file.path))
        : scope.summary.scope === 'batch' ? preview.batches.get(scope.identity.real) : undefined
      const previous = picked.get(file.name)
      if (previous) {
        if (previous.file.key !== file.key ||
          (batch && previous.batch && batch.identity?.key !== previous.batch.identity?.key)) previous.conflicting = true
        previous.batch ??= batch
        return
      }
      picked.set(file.name, { file, scope, batch })
    }
    for (const file of scope.owned) add(file)
    for (const file of scope.kept) keep(file, file.keptWhy, file.keptKind)
    for (const [token, file] of preview.extras) {
      if (!scope.extra.has(file)) continue
      if (extraSelection.has(token)) add(file)
      else keep(file, '自放或未证文件；可加 --scope-extra 点名', 'extra')
    }
  }
  const sourceCandidates = []
  const memberOutcomes = new Map()
  const batches = new Map()
  if (sourceSelection.length) for (const { file } of picked.values()) {
    const dir = dirname(file.path)
    if (!batches.has(dir)) batches.set(dir, new Map())
    batches.get(dir).set(basename(file.path), file)
  }
  const coveringScopes = (name) => {
    const part = name.slice(0, name.lastIndexOf('/'))
    return [name, part, name.split('/')[0]].map((key) => planScopes.get(key)).filter(Boolean)
  }
  const reportSourceRetention = (report, counterexamples) => {
    const causeKind = { lock: 'locked', unknown: 'unreadable', unreadable: 'unreadable', changed: 'changed' }
    const causeWhy = { lock: '有活动任务锁，等任务结束', unknown: '状态读不全',
      unreadable: '无法读取', changed: '预览后已变化或无法核实，请重新预览', retained: '还有未清理成员',
      isolated: '找不到依赖批次', 'not-selected': '未选中', failed: '有成员处置失败',
      overflow: '有成员因回收站空间不足而保留', 'source-overflow': '共享源超过回收站剩余容量' }
    report.reason = counterexamples[0].cause
    const firstWhy = counterexamples[0]
    keep({ name: report.name },
      firstWhy.cause === 'source-overflow' ? causeWhy[firstWhy.cause]
        : `依赖批次 ${firstWhy.batch || report.pn} ${causeWhy[firstWhy.cause] || firstWhy.cause}`, 'source')
    for (const { batch, cause } of counterexamples) {
      const why = cause === 'source-overflow' ? causeWhy[cause] : `依赖范围 ${batch || report.pn} ${causeWhy[cause] || cause}`
      result.skipped.push({ kind: causeKind[cause] || 'design', name: report.name, why: `共享源已保留：${why}` })
    }
  }
  // canDelete 记录预演资格。真正的源处置还要等同 P 的成员和凭证处理完。
  for (const source of sourceSelection) {
    const { file, entry } = source
    result.sources.push({ name: entry.name, pn: entry.pn, token: entry.token })
    const decision = checkSharedSource(root, source, opts.ttlMs, (dep, entries) => {
      if (!coveringScopes(dep.name).length) return 'not-selected'
      const members = batches.get(dep.identity.real)
      return entries.every((it) => it.isFile() && members?.has(it.name)) ? 'ok' : 'retained'
    })
    const report = { name: entry.name, pn: entry.pn, ...decision, removed: false, reason: null }
    result.sourceReport.push(report)
    if (decision.canDelete) {
      sourceCandidates.push({ file, source, report })
    } else {
      reportSourceRetention(report, decision.counterexamples)
    }
  }
  const blockSource = (report, counterexamples) => {
    report.executionCounterexamples = counterexamples
    reportSourceRetention(report, counterexamples)
    return false
  }
  const checkSourceBeforeRemove = ({ source, report }, lock) => {
    const decision = checkSharedSource(root, source, opts.ttlMs, (dep, entries) => {
      const status = batchStatus.get(dep.identity.real)
      if (status && status !== 'ready') return status
      const covered = coveringScopes(dep.name).some(({ identity }) =>
        genDirectoryIdentity(identity.real, identity.real)?.key === identity.key)
      if (!covered) return 'changed'
      const members = batches.get(dep.identity.real)
      for (const file of members?.values() || []) {
        if (file.credentialFor) continue
        const outcome = memberOutcomes.get(file.name)
        if (outcome !== 'removed') return outcome === 'failed' || outcome === 'overflow' ? outcome : 'changed'
      }
      for (const it of entries) {
        const file = members?.get(it.name)
        if (!it.isFile() || !file?.credentialFor || genFileVersion(root, file.path)?.key !== file.key) return 'changed'
      }
      return 'ok'
    }, new Map([[lock.f, lock]]))
    if (!decision.canDelete) return blockSource(report, decision.counterexamples)
    const owner = readLock(lock.f)
    if (owner?.pid === process.pid && owner.owner === lock.owner) return true
    return blockSource(report, [{ name: report.name, batch: report.pn, cause: 'unreadable' }])
  }
  const keptFiles = () => [...kept].filter((name) => !picked.has(name))
  // 回执侧只多一份「为什么留下」，不改 keptFiles 的字符串数组契约（面板与 CLI 都按名字集合消费它）。
  const applyKept = (names) => {
    result.keptFiles = names
    result.keptReasons = names.filter((name) => keptReasons.has(name))
      .map((name) => ({ name, ...keptReasons.get(name) }))
    return result
  }
  const files = [...picked.values()].sort((a, b) => Number(Boolean(a.file.credentialFor)) - Number(Boolean(b.file.credentialFor)))
  const applyLocks = new Map()
  const batchLocks = makeLocks({ ttlMs: opts.ttlMs })
  let heldSourceLock
  const releaseSourceLock = () => {
    if (heldSourceLock) batchLocks.unlock(heldSourceLock)
    heldSourceLock = undefined
  }
  const releaseBatchLocks = () => {
    for (const lock of heldBatchLocks.values()) batchLocks.unlock(lock)
    heldBatchLocks.clear()
  }
  const batchLockStatus = ({ path, name, identity }) => {
    if (!identity || genDirectoryIdentity(path, path)?.key !== identity.key) return 'changed'
    // BV 仍核对该批次及同 P 的下载锁。晚启动的兄弟批次由各自的锁保护。
    if (family === 'bv') {
      const ls = bvScopeLockState(root.real, name, opts.ttlMs)
      if (ls.live || ls.state === 'locked') return 'lock'
      if (ls.state !== 'free') return 'unreadable'
    }
    const lock = batchLocks.tryLockSync(path, '.lock', { existingDir: true, processLifetime: true })
    if (!lock) return classifyLock(readLock(join(path, '.lock')), opts.ttlMs).state === 'live' ? 'lock' : 'unreadable'
    heldBatchLocks.set(lock.f, lock)
    return 'ready'
  }
  const batchAvailable = (batch) => {
    if (batchStatus.has(batch.path)) return batchStatus.get(batch.path) === 'ready'
    const status = batchLockStatus(batch)
    batchStatus.set(batch.path, status)
    if (status === 'ready') return true
    const report = {
      lock: { kind: 'locked', why: '所选批次有活动任务锁，等任务结束再清理' },
      changed: { kind: 'changed', why: '所选批次目录已变化，请重新预览' },
      unreadable: { kind: 'unreadable', why: '无法取得所选批次的锁，已保留，请重新预览' },
    }
    result.skipped.push({ ...report[status], name: batch.name })
    return false
  }
  const checked = ({ file, scope, batch, conflicting }, applying) => {
    // 容量预检之后再抢锁；同批从最后的身份核对到凭证处置结束都持锁。
    if (applying && batch && !batchAvailable(batch)) return false
    if (conflicting || genDirectoryIdentity(root.real, root.real)?.key !== root.key ||
      genDirectoryIdentity(scope.identity.real, scope.identity.real)?.key !== scope.identity.key ||
      (!batch && (file.kind === 'frames' || scope.summary.scope === 'batch')) ||
      (batch && (!batch.identity || genDirectoryIdentity(batch.path, batch.path)?.key !== batch.identity.key)) ||
      !stillMatchesPreview(root, file)) {
      result.skipped.push({ kind: 'changed', name: file.name, why: '文件已变化或无法核实，已保留，请重新预览' })
      return false
    }
    if (applying && !batch && family === 'bv') {
      if (!applyLocks.has(scope)) applyLocks.set(scope, bvScopeAvailable(scope))
      if (!applyLocks.get(scope)) return false
    }
    if (applying && file.credentialFor) {
      const { dir: batchDir, usesCredentials } = file.credentialFor
      try {
        if (!readdirSync(batchDir).some(usesCredentials)) return true
      } catch {}
      result.skipped.push({ kind: 'design', name: file.name, why: '仍有依赖文件或无法检查，保留凭证' })
      return false
    }
    return true
  }
  // 同一个执行器按成员 → 凭证 → 源推进，回收容量按实际成功移出的字节连续扣减。
  const candidates = [...(dryRun ? files.filter((entry) => checked(entry, false)) : files), ...sourceCandidates]
  result.files = result.plannedFiles = candidates.length
  if (dryRun) {
    result.items = result.plan.length
    result.bytes = candidates.reduce((bytes, { file }) => bytes + file.bytes, 0)
    result.planned = candidates.map(({ file }) => ({ name: file.name, bytes: file.bytes }))
    applyKept(keptFiles().filter((name) => !sourceCandidates.some(({ file }) => file.name === name)))
    return result
  }
  const onResult = sourceCandidates.length ? ({ selection }, outcome) => {
    const { file, report } = selection
    if (!report) {
      memberOutcomes.set(file.name, outcome)
      return
    }
    releaseSourceLock()
    if (outcome === 'removed') {
      report.removed = true
      kept.delete(file.name)
    } else if (outcome === 'overflow') {
      reportSourceRetention(report, [{ batch: report.pn, cause: 'source-overflow' }])
    } else if (outcome === 'failed' || outcome === 'gone') {
      report.reason = outcome === 'gone' ? 'changed' : 'failed'
      if (outcome === 'gone') kept.delete(file.name)
      else keep({ name: file.name }, '处置失败，原样保留', 'source')
    }
  } : undefined
  let removed
  try {
    removed = deletePaths(candidates.map((entry) => ({ ...entry.file, rel: entry.file.name, selection: entry })),
      { mode, root: root.real, probe: opts.probe, onResult, beforeRemove: ({ selection }) => {
        if (!selection.source) return checked(selection, true)
        // 与读端的批次 → P 锁顺序相容。源阶段不持批次锁，不等待 P 锁。
        releaseBatchLocks()
        const { part } = selection.source
        const { report } = selection
        const blocked = (cause) => blockSource(report, [{ name: report.name, batch: report.pn, cause }])
        if (!part || genDirectoryIdentity(part.real, part.real)?.key !== part.key) return blocked('changed')
        heldSourceLock = batchLocks.tryLockSync(part.real, '.source.lock', {
          existingDir: true, processLifetime: true, purpose: SOURCE_CLEAR_LOCK_PURPOSE,
        })
        if (!heldSourceLock) {
          const owner = readLock(join(part.real, '.source.lock'))
          return blocked(classifyLock(owner, opts.ttlMs).state === 'live' ? 'lock' : 'unreadable')
        }
        return checkSourceBeforeRemove(selection, heldSourceLock)
      } })
  } finally {
    releaseSourceLock()
    releaseBatchLocks()
  }
  if (family === 'gen') {
    // 只收实际移出的成员在所选范围内的父目录。事后再遍历整树会把正在抽帧的
    // 兄弟批次刚创建的空暂存目录也收走；其批次锁并不位于暂存目录内。
    const limits = new Set(clearedScopes.filter(({ identity: id }) =>
      genDirectoryIdentity(id.real, id.real)?.key === id.key).map((scope) => scope.summary.name))
    const dirs = new Set()
    for (const name of [...removed.direct, ...removed.recycled]) {
      const parts = name.split('/').slice(0, -1)
      let rel = '', covered = false
      for (const part of parts) {
        rel = rel ? rel + '/' + part : part
        covered ||= limits.has(rel)
        if (covered) dirs.add(join(root.real, rel))
      }
    }
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
      if (genDirectoryIdentity(dir, dir)) pruneDeletedDirs([dir])
    }
  }
  applyKept(keptFiles())
  recordScopeRemoval(result, removed, family)
  return result
}

function recordScopeRemoval(result, removed, family) {
  result.items = result.removedFiles = removed.removed
  result.bytes = removed.bytes
  result.failed = removed.failed
  result.recycled = removed.recycled
  result.direct = removed.direct
  result.overflow = removed.overflow
  if (family !== 'gen') for (const name of removed.gone) {
    result.skipped.push({ kind: 'changed', name, why: '核对后文件已变化，请重新预览' })
  }
}
