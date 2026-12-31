/**
 * 帧成员识别规则 —— 四类命名的唯一来源。
 *
 * 生产者（kind）四类命名：
 *   peek  → `peek-<NN>.jpg`          固定前缀 + 序号
 *   bv    → `<bv>-<NN>.jpg`          BV 前缀 + 序号（step / scene 共用同一帧名）
 *   at    → `f_<m>m<ss>s.jpg`        时刻集合决定，不是序号规则
 *   local → `<tag>-<NN>.jpg`         本地 tag 前缀 + 序号
 *
 * 设计要点：
 *   1. 预期成员由「生产者 + BV/本地前缀 + 时刻集合或预期帧数」确定。只有目录 tag 推不出
 *      所有文件名 —— at 必须给 times，序号类必须给 want，缺上下文就认不出成员。
 *   2. accept / names / count / planned 全部从同一份规则派生：命中判定、回执帧数、后续
 *      消费共用一套结果，不再各写 `peekNames` / `grabNames` / `localNames` 三份内联谓词，
 *      也不再维护 `batchCount` / `localCount` 两份同口径计数。
 *   3. 淘汰侧（keys.mjs / cache-own.mjs）的命名形状也从这里导出，不再自己写一份正则副本。
 *      形状字符串与历史判据严格等价 —— 这是删除判据，改一个字符就可能误删用户文件。
 *
 * 本模块只认名字、数成员，不碰产出路径、ffmpeg、manifest 写盘、删除执行。
 */

type Kind = 'peek' | 'bv' | 'at' | 'local'
type Context = { bv?: string; tag?: string; times?: readonly number[]; flags?: string }
type Manifest = { files?: unknown; frames?: number } | null | undefined
type Member = (name: string, want?: number) => boolean
/** 与批次完整性共用的清单证据：没有 JPG 项时按旧计数处理，来源 MP4 本身不是帧名单。
 * 不按生产者形状筛这里的 JPG；即使某个显式成员读不到，也不能退回较弱的目录数量证据。 */
export const listedJpgs = (m: Manifest): string[] => Array.isArray(m?.files)
  ? m.files.filter((f): f is string => typeof f === 'string' && /\.jpg$/i.test(f)) : []

/** Read evidence only: never an overwrite, deletion or cache-hit predicate.
 * On modern manifests the directory cannot add members. Old count-only manifests
 * project the producer's canonical names in its accepted range. */
function readBatch(m: Manifest, onDisk: readonly string[], canonical: Member,
                   order: (a: string, b: string) => number): string[] {
  const listed = listedJpgs(m)
  const present = new Set(onDisk)
  const explicit = listed.length > 0
  const candidates = explicit ? listed : onDisk
  const want = explicit ? undefined : m?.frames
  if (!explicit && !(typeof want === 'number' && Number.isInteger(want) && want > 0)) return []
  return [...new Set(candidates.filter(f => present.has(f) && canonical(f, want)))].sort(order)
}

const pad2 = (n: number) => String(n).padStart(2, '0')
const escapeRe = (s: string) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 淘汰侧复用的命名形状源（正则源码片段，字符串）。
 * 与历史 keys.mjs PROVEN_NAME_RE / cache-own.mjs genFrameRe 逐字等价：
 *   bvSeq     = `BV[0-9A-Za-z]{10}-\d{2,}\.jpg`
 *   atTime    = `f_\d+m\d+s\.jpg`
 *   peekSeq   = `peek-\d{2,}\.jpg`
 *   tagSeqNum = `\d+`（<tag>- 之后的序号段，gen 单元帧名用）
 * 判据侧负责守住等价：摘掉任一形状来源，对应淘汰判据转红。
 */
export const FRAME_SHAPE_SRC = Object.freeze({
  bvSeq: 'BV[0-9A-Za-z]{10}-\\d{2,}\\.jpg',
  atTime: 'f_\\d+m\\d+s\\.jpg',
  peekSeq: 'peek-\\d{2,}\\.jpg',
  tagSeqNum: '\\d+',
})

/**
 * 统一回执计数口径（第一件 batchCount / localCount 的历史语义，原样搬过来）。
 * 两入口不再各写一份：files 清单 → manifest.frames → 目录成员数，三级同源。
 */
export function countAccepted(m0: Manifest, dirNames: readonly string[], isMember: Member) {
  const listed = listedJpgs(m0)
  if (listed.length) return listed.length              // files 是本批产物的精确记账
  if (typeof m0?.frames === 'number' && Number.isInteger(m0.frames) && m0.frames > 0) return m0.frames
  return Array.isArray(dirNames) ? dirNames.filter(isMember).length : 0
}
const countOf = countAccepted

/**
 * 按生产者上下文造一个成员识别器。
 *
 * @param kind 'peek' | 'bv' | 'at' | 'local'
 * @param ctx  { bv?, tag?, times? }
 *   - bv 必须给 bv（BV 号）；local 必须给 tag（本地前缀）；at 必须给 times（秒数组）；peek 无必填。
 * @returns { kind, prefix, names, accept, planned, count }
 *   - names(want)         预期成员名单，序号类 1..want，at 按 times
 *   - accept(name, want)  判据谓词，序号落在 1..want；want 省略只筛命名（等价历史 Infinity 口径）
 *   - planned(want?)      本次预计写出名单（供冲突检测复用）
 *   - count(m0, dirNames) 回执帧数，与 names / accept 同源
 */
export function frameMembers(kind: Kind, ctx: Context = {}) {
  const { bv, tag, times, flags } = ctx
  // 大小写：peek 历史正则带 i；grab 走的 frameFilesToKeep 不带 i —— 严格等价，默认 i，传 '' 关闭。
  const reFlags = flags === '' ? '' : 'i'

  if (kind === 'at') {
    // 时刻集合决定「预期成员名单」。修三处契约：
    //   ①缺 times 抛错（与 bv 缺 bv / local 缺 tag 同款）——没有时刻集合就推不出成员；
    //   ②accept 核时刻——名字解析出的秒数必须落在 times 集合内，不再只认 f_m m ss s 形状；
    //   ③names / accept / planned / count 全从同一份 secOf / atSecSet / isMember 派生。
    if (!Array.isArray(times) || !times.length) {
      throw new Error(`帧成员识别缺少必要上下文：kind=at, times=${times}`)
    }
    const secOf = (t: number) => Math.max(0, Math.floor(Number(t) || 0))
    const list = times.map(secOf)
    const atSecSet = new Set(list)
    const atName = (t: number) => {
      const sec = secOf(t)
      return `f_${Math.floor(sec / 60)}m${pad2(sec % 60)}s.jpg`
    }
    const names = () => list.map(atName)
    const rank = new Map(names().map((name, i) => [name, i]))
    const atRe = new RegExp('^f_(\\d+)m(\\d+)s\\.jpg$', reFlags)
    const parseSec = (n: string) => {
      const m = atRe.exec(String(n))
      return m ? Number(m[1]) * 60 + Number(m[2]) : null
    }
    const isMember = (n: string) => {
      const sec = parseSec(n)
      return sec !== null && atSecSet.has(sec)
    }
    return {
      kind, prefix: 'f_', times: list.slice(), parseSec,
      names,
      accept: isMember,
      read: (m: Manifest, disk: readonly string[]) => readBatch(m, disk, f => rank.has(f),
        (a, b) => rank.get(a)! - rank.get(b)!),
      planned: names,
      count: (m0: Manifest, dirNames: readonly string[]) => countOf(m0, dirNames, isMember),
    }
  }

  const prefix = kind === 'peek' ? 'peek-'
    : kind === 'bv' ? (bv ? `${bv}-` : null)
    : kind === 'local' ? (tag ? `${tag}-` : null)
    : null
  if (!prefix) throw new Error(`帧成员识别缺少必要上下文：kind=${kind}, bv=${bv}, tag=${tag}`)

  const seqRe = new RegExp(`^${escapeRe(prefix)}(\\d+)\\.jpg$`, reFlags)
  const seqOf = (name: string) => {
    const m = seqRe.exec(String(name))
    return m ? Number(m[1]) : null
  }
  const accept: Member = (name, want) => {
    const seq = seqOf(name)
    if (seq === null || seq < 1) return false
    return typeof want === 'number' && Number.isFinite(want) ? seq <= want : true
  }
  const nameAt = (seq: number) => `${prefix}${pad2(seq)}.jpg`
  const names = (want: number) => Number.isInteger(want) && want > 0
    ? Array.from({ length: want }, (_, i) => nameAt(i + 1)) : []
  const isMember = (n: string) => accept(n)

  return {
    kind, prefix, seqOf,
    read: (m: Manifest, disk: readonly string[]) => readBatch(m, disk, (f, want) => {
      const seq = seqOf(f)
      return seq !== null && accept(f, want) && f === nameAt(seq)
    }, (a, b) => seqOf(a)! - seqOf(b)!),
    names,
    accept,
    planned: names,
    count: (m0: Manifest, dirNames: readonly string[]) => countOf(m0, dirNames, isMember),
  }
}
