/**
 * lib/frames.mjs —— 「这批帧放在哪、有没有做完、别人是不是正在做」
 *
 * 2026-10-31。三处抽帧入口（peekFrames / grabFrames / grabFramesLocal）
 *   各自抄了同一套骨架，逐字重复：
 *     mkdir → jpgs() → readManifest → tryLock → 抢不到锁就每秒重读 manifest 等 → 等不到就抛错
 *   三处共有的结构行 8 条逐字相同，
 *   grabFramesLocal 的 29 个非空行里有 20 行能在 grabFrames 里原样找到。
 *
 * 这个模块只管「帧任务的目录与记账」：
 *   · 目录在哪（frames/<BV>-pN-<tag>）
 *   · 有没有做完（manifest.json）
 *   · 别人是不是正在做（抢不到锁时，等他的 manifest）
 * 抽帧本身（ffmpeg 命令、场景检测）不在这里——那是 lib/media.mjs 的事。
 *
 * 不含入口知识：缓存根、等待节奏（次数/间隔/等待函数）都由调用方给。
 *   「等多久」是入口的事：peek 等 30 秒、frames 等 60 秒、通用 URL 抽帧等 60 秒，
 *   lib 不该替它们决定。
 */
/// <reference path="./artifact-node.d.ts" />
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FRAME_SHAPE_SRC, frameMembers, listedJpgs } from './frame-members.mjs'
import type { BoundNames } from './artifact-ledger.mjs'
export type FrameManifest = { ok?: boolean; frames?: number; files?: unknown; [key:string]: unknown }
type NameFilter = (name:string, want:number)=>boolean
type WaitOptions = {tries?:number;pollMs?:number;sleep?:(ms:number)=>Promise<void>}
const defaultSleep = (ms:number):Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 帧目录原语（v3 A.1 新布局，2026-12-02）。
 *
 * 新布局以「BV 目录」为原点，不再用「缓存根 + `<BV>-pN-<tag>` 前缀」编码：
 *   <BV目录>/frames/pN/source.mp4       每 P 一份源视频、不分 tag（三个批次共享同一份）
 *   <BV目录>/frames/pN/<tag>/           tag 批次目录（10s / scene-5s / at-... / peek）
 * bvDir 由 lib/cache-path.mjs 的 videoDir(bv) / bvDirOf(bv) 给出，调用方给，lib 不读环境变量。
 *
 * framesRoot / framesDir 保留给「没有 BV 归属」的通用抽帧（本地文件 cmdLocal、通用 URL grabFramesLocal）：
 * 它们没有 BV 可归属，仍落在 cacheRoot/frames/<调用方给的目录名> 下，形状不变。
 */
export function framesRoot(cacheRoot:string) {
  return join(cacheRoot, 'frames')
}

/** frames 下的某个子目录。name 由调用方给（通用抽帧用）。 */
export function framesDir(cacheRoot:string, name:string) {
  return join(framesRoot(cacheRoot), name)
}

/** 某 BV 的 frames 根：<bvDir>/frames。 */
export function bvFramesDir(bvDir:string) {
  return join(bvDir, 'frames')
}

/** 某 BV 某分 P 的目录：<bvDir>/frames/pN。 */
export function pDir(bvDir:string, page = 1) {
  return join(bvFramesDir(bvDir), `p${page}`)
}

/** 某 BV 某分 P 某 tag 的批次目录：<bvDir>/frames/pN/<tag>。tag 由调用方给（步长秒 / at 指纹 / scene-Ns / peek）。 */
export function tagDir(bvDir:string, page = 1, tag = '') {
  return join(pDir(bvDir, page), tag)
}

/** 某 BV 某分 P 的源视频：<bvDir>/frames/pN/source.mp4。每 P 一份、不分 tag，三个批次共享。 */
export function sourceMp4(bvDir:string, page = 1) {
  return join(pDir(bvDir, page), 'source.mp4')
}

/**
 * 列 pN 下的 tag 批次目录（绝对路径）。读不到目录返回空列表。
 * existingFramesOnDisk 用它做「一致性批次优先」的排序；源视频 source.mp4 是文件不是目录，不会被列进来。
 */
export function batchDirs(bvDir:string, page = 1) {
  const root = pDir(bvDir, page)
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(root, e.name))
  } catch {
    return []
  }
}

/**
 * 旧布局的目录名函数，保留给「没有 BV 归属」的场景（本地文件抽帧 cmdLocal / grabFramesLocal）
 * 与仍按旧形状造现场的夹具。新布局的 peek / grabFrames 走 tagDir(bvDir,page,tag)，不再用这两个。
 * 本地文件与通用 URL 抽帧有自己的来源标识，与 B 站 (bv, page, tag) 不是同一维度。
 * 本批保留旧函数；将来若统一路径管理，应在设计上容纳不同来源，不是把本地抽帧改造成 B 站形状。
 */
export function shotsDirName(bv:string, page = 1) {
  return `${bv}-p${page}-shots`
}

/** 旧布局 frames 目录名 `<BV>-pN-<tag>`，用途同上。 */
export function framesDirName(bv:string, page = 1, tag = '') {
  return `${bv}-p${page}-${tag}`
}

/** 建目录。原实现是 `mkdirSync(dir, { recursive: true })` 不带 catch——建不出来就该报错。 */
export function ensureDir(dir:string) {
  mkdirSync(dir, { recursive: true })
}

/** 目录里的 jpg 列表（抽完帧数帧就是它）。 */
export function listJpgs(dir:string) {
  return readdirSync(dir).filter((f) => f.endsWith('.jpg'))
}

/**
 * 这一批里**属于本次抽帧产物**的那些文件名，写进 manifest.files（下一轮 --fresh 只按这份清单删）。
 *
 * 两种命名都要认：
 *   · `<bv>-NN.jpg`：等间隔 / scene 吸附的产物；
 *   · `f_<m>m<ss>s.jpg`：`--at` 逐点抽帧的产物。
 * P1（2026-10-30）：原来只认前一种，于是 at 模式的 files 恒为 `[]`，下次 `--fresh` 走
 *   「manifest 没有 files 清单 → 一律不碰」，同一个 `--out` 目录里的旧时刻帧永远删不掉
 *   （`--at 460` 与 `--at 750` 撞目录时尤其难看）。
 *
 * 从 grabFrames 里抽出来：抽之前在 verify 里只能 grep `const produced`
 * 那一行含不含 `f_`（等于问「源码里有没有这个字」），抽出来才能喂真文件名、看真输出。
 * 写成纯函数不损失忠实度——`jpgs()` 只是 `listJpgs(dir)`，这里本来就不碰 ffmpeg。
 */
export function frameFilesToKeep(bv:string, files:readonly string[]) {
  const seq = frameMembers('bv', { bv, flags: '' })
  const at = new RegExp('^' + FRAME_SHAPE_SRC.atTime + '$')
  return files.filter(f => seq.seqOf!(f) !== null || at.test(f))
}

/**
 * 批次完整性判据：manifest 与磁盘实际成员
 * 是否构成完整批次。三个抽帧入口六处命中点共用这一份，避免各写一套导致残批当完整批。
 * 保留各生产者差异：命名差异由「目录本身就是本批次」承载，不需要另造白名单；预期帧数
 * 由 manifest.frames 或显式 expectedFrames 给出，不硬编码成 5。
 *
 * 规则（按可用证据降级）：
 *   1. manifest.files 有本批次 JPG 产物（排除源视频）→ 逐个确认成员都在磁盘，以清单为准；
 *   2. 只有可信数值 frames（或显式 expectedFrames）→ 实际 JPG 数 === 预期数；
 *   3. 旧清单缺一项时用另一项；
 *   4. 两项都不足以证明完整 → 未命中。不再「只要有一张 JPG 即命中」。
 *
 * 额外 JPG 的取舍：有 files 清单时**以清单为准**（清单成员齐就算完整）。理由：files 是
 * 生产者本次产物的精确记账，目录里多出的 JPG 可能属别的批次或用户自放，不归本清单管；
 * 重建不预清同名帧（靠 ffmpeg 覆盖本次确定写出的位置），额外帧不会被写进新清单。
 *
 * 数量口径原来只数 `names.length === want`，
 *   两张真帧 + 一张 notes.jpg 也能凑够数 —— 这是「凑数」不是完整。判据必须拿到本生产者的
 *   命名规则：调用方传 nameFilter 谓词，先按命名筛出候选，再走清单/数量两套口径。
 *   不传 nameFilter 保持旧行为（兼容历史调用与夹具），但三条生产路径都必须传。
 *   两份证据矛盾时（frames=3 但只有 2 个符合命名）判未命中，不拿较弱证据宣称完整。
 *
 * @param m0 manifest 对象（readManifest 结果）
 * @param jpgNames 本批次目录里的实际 JPG 文件名数组（listJpgs(dir)）
 * @param expectedFrames 生产者固定预期帧数（仅当 manifest 自身没记 frames 时用），null=不用
 * @param nameFilter 可选谓词(name, want)=>boolean，本生产者产物命名规则；want 是本批期望帧数，
 *        调用方可据此限制序号范围（挡「缺 02、补 04 当第三张」的同前缀替身）。仅数量口径用到。
 */
export function framesBatchComplete(m0:FrameManifest|null|undefined, jpgNames:readonly string[], expectedFrames:number|null = null, nameFilter:NameFilter|null = null) {
  if (!m0?.ok) return false
  const names = Array.isArray(jpgNames) ? jpgNames : []
  // files 里可能含 --out 源视频（.mp4），只取 JPG 产物；非字符串项忽略。
  const listed = listedJpgs(m0)
  if (listed.length) {
    const present = new Set(names)
    return listed.every((f) => present.has(f))
  }
  const want = typeof expectedFrames === 'number' && Number.isInteger(expectedFrames) && expectedFrames > 0 ? expectedFrames
    : (typeof m0.frames === 'number' && Number.isInteger(m0.frames) && m0.frames > 0 ? m0.frames : null)
  if (want === null) return false
  // 数量口径必须先按生产者命名 + 序号范围筛，再看个数：
  //   2 真帧 + 1 张 notes.jpg、缺 02 补 04 的同前缀替身都不能凑齐 want。
  //   两份证据矛盾（frames=3 但只有 2 个合格候选）→ 未命中，不拿弱证据宣称完整。
  const candidates = typeof nameFilter === 'function' ? names.filter((n) => nameFilter(n, want)) : names
  return candidates.length === want
}

/**
 * 写出前的冲突检测。
 * 场景：本次 ffmpeg -y 会写到某些位置，而这些位置上已有命名同构的文件，
 *   却无法证明它是本批产物。此时 -y 会静默覆盖用户自放的文件（如 BV-04.jpg）。
 * 处置：选「提示冲突并安全退出」而非隔离生成——安全退出零误删、零新命名，把决定权交还用户。
 * 零误伤：只有「本次要写的位置」∩「磁盘已有」∩「无法证明属本批」三条件同时成立才报冲突。
 *   命中走 framesCacheHit 直接 return，不进这里、不算哈希（不要求普通命中逐帧算 sha）。
 * 唯一覆写凭证 = shaVerified：ledgerFilesOf 产出的 byName Set 上挂着的子集，只收
 *   「目录绑定一致 + 当前磁盘 bytes/sha256 都吻合」的文件名。写侧（三入口写出登记）补了
 *   boundFiles+sha256，才让「有绑定且仍吻合 → 可重建/替换」对新批次成立；存量老批次无凭证，
 *   重建时报冲突、按面板提示移开或换目录，不填凭证、不一律判永久不可用。
 * 原「老清单无 files + 序号 <= frames」序号豁免已删——frames:3 只证明
 *   有 3 帧，不证明 BV-01.jpg 是本批产物。进一步收紧：manifest.files 点名（listed）
 *   和账本 byName 老记录只证明「曾登记过这个名字」，不能核实今天的磁盘内容——内容被换过时，
 *   即使 files 仍点名也必须保留。故 listed 与 byName 都不再放行，只认 shaVerified。
 * @param m0 manifest 对象（保留形状；点名不再作为放行凭证）
 * @param plannedNames 本次预计写出的文件名数组（各入口按写出模式算）
 * @param existingNames 磁盘上实际存在的同构文件名数组
 * @param boundNames 账本凭证载体（ledgerFilesOf(dir)：byName Set + 挂着的 .shaVerified 子集）
 * @returns 冲突文件名数组（空=可以安全写出）
 */
export function unprovenOverwrites(m0:unknown, plannedNames:readonly string[], existingNames:readonly string[], boundNames:(Set<string>&Partial<Pick<BoundNames,'shaVerified'>>)|null|undefined) {
  if (!Array.isArray(plannedNames) || !plannedNames.length) return []
  const existed = new Set(Array.isArray(existingNames) ? existingNames : [])
  // 唯一放行凭证：shaVerified（验实际字节）。裸 Set / files 点名都没有 .shaVerified，不放行。
  const sha = (boundNames && boundNames.shaVerified instanceof Set) ? boundNames.shaVerified : new Set<string>()
  const out = []
  for (const name of plannedNames) {
    if (!existed.has(name)) continue
    if (sha.has(name)) continue                          // 有绑定且当前字节吻合 → 可重建/替换
    // 其余一律报冲突：①曾绑定但内容已换 ②只剩名字（老 byName/files 点名）③无凭证。
    out.push(name)
  }
  return out
}

/**
 * manifest 读。读不出来 / 不是合法 JSON → null（当作「没做完」）。
 * manifest 是「这批帧确实抽完了」的凭据，坏文件必须当没有，否则会把残帧当完整结果复用。
 */
export function readManifest(dir:string):FrameManifest|null {
  try {
    return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as FrameManifest|null
  } catch {
    return null
  }
}

/**
 * manifest 写。带 at 时间戳（写入时刻），供事后判断这批帧是什么时候产出的。
 * 写失败不抛：manifest 只是记账，记账失败不该让已经抽好的帧白跑。
 */
export function writeManifest(dir:string, info:object, now = Date.now()) {
  try {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...info, at: now }), 'utf8')
  } catch {}
}

// Compatibility: old frames import paths are also used by non-frame producers and cleanup.
export { LEDGER_VERSION, makeMetaFields, mergeLedger, ledgerFilesOf, fileIdentity, recordBoundArtifacts, recordWrittenArtifacts, recordWrites, ownsWrite, appendLedger } from './artifact-ledger.mjs'

/**
 * 抢不到锁时的等待：每隔 pollMs 重读一次 manifest，hit(m) 说「这份已经够用」就把它交回去。
 *
 * 存在的理由：三个入口原来各写一遍 for 循环（唯一差别是次数 30 / 60 / 60 与判据），
 * 而这段等待的语义很容易写歪——「等的是 manifest，不是目录里有多少文件」。
 * 命中判据由调用方给（peek 看 5 张、frames 看时刻集合、通用 URL 抽帧看 step）。
 *
 * 返回命中的 manifest，没等到返回 null（由调用方决定抛什么错）。
 */
export async function waitManifest(dir:string, hit:(m:FrameManifest|null)=>boolean, { tries = 60, pollMs = 1000, sleep = defaultSleep }:WaitOptions = {} ) {
  for (let i = 0; i < tries; i++) {
    await sleep(pollMs)
    const m = readManifest(dir)
    if (hit(m)) return m
  }
  return null
}
