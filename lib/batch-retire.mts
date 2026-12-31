import type {FrameManifest} from './frames.mjs'
import type {LockScan} from './locks.mjs'
type BatchLedger=Set<string>&{shaVerified?:Set<string>} | {byName?:Set<string>;shaVerified?:Set<string>}
type LockObservation=Partial<LockScan>&{locked?:boolean;unknown?:boolean}
export interface BatchVerdict {memberNames:string[];registered:string[];proven:string[];unregisteredMembers:string[];unprovenMembers:string[];unregistered:string[];unproven:string[];keptNoEvidence:string[];missing:string[];removable:string[];keep:string[];credentialNames:string[];allProven:boolean;locked:boolean;retirable:boolean;manifestAt:unknown;frames:unknown}
type BatchCtx={bv?:string;listNames?:()=>string[];readManifest?:(dir:string)=>FrameManifest|null;ledgerFilesOf?:(dir:string)=>BatchLedger;membersOf?:(bv:string)=>ReturnType<typeof frameMembers>;lockVerdict?:()=>LockObservation|null}
/**
 * 批次逐成员核验。
 *
 * 为什么单独成模块：cache-own.mjs 的 hasPositiveProof 最终一行是
 *   `return PROVEN_NAME_RE.test(e.name)` —— 名字像我们的帧就算 own，既不核它在不在
 *   manifest.files 清单里，也不核原始写入凭证。把这个布尔直接用于后台删帧，等于
 *   「符合命名但未登记的用户图片」也能被删。本模块把删帧判据改成逐成员核：
 *   命名来自第二件的 frameMembers 唯一来源；登记来自 manifest.json 的 files；
 *   原始凭证来自 meta.json 的逐写盘点（ledgerFilesOf，boundFiles 带 sha256）。
 *
 * 时间判据刻意不在这里：2146 第 2 条「时间按可信 manifest.at」与上一轮 C631/C632
 * 的「帧按 mtime 淘汰」是两套口径。本模块只回答
 * 「这批成员是否齐全且都有凭证」，由调用方接上时间闸。夹具把时间做成注入点。
 *
 * 本模块只核、不删、不写盘、不读时间（除注入的锁判读）。
 */

import { readdirSync } from 'node:fs'
import { readManifest, ledgerFilesOf } from './frames.mjs'
import { frameMembers } from './frame-members.mjs'
import { PROVEN_FIXED_NAMES } from './keys.mjs'

const isJpg = (n:unknown):n is string => /\.jpg$/i.test(String(n))

/**
 * 逐成员核验一个 BV 帧批次。全部 IO 依赖可注入，便于夹具真跑产品默认实现、反向实验替换。
 *
 * @param batchDir 批次目录（带 manifest.json / meta.json）
 * @param ctx {
 *   bv            BV 号（必填，缺则抛错 —— 无 BV 推不出预期成员）
 *   listNames     () => string[] 目录里的文件名，默认从 batchDir 读 readdirSync
 *   readManifest  默认 frames.mjs 那份
 *   ledgerFilesOf 默认 frames.mjs 那份
 *   membersOf     (bv) => frameMembers 实例，默认 frameMembers('bv',{bv,flags:''})
 *   lockVerdict   () => {state,locked,unknown,lockPath} 可选，默认 null（不判锁）
 * }
 * @returns {
 *   memberNames    目录里命中本批命名的帧
 *   registered     既命中命名、又登记在 manifest.files 的成员
 *   proven         登记且原始写入凭证（ledgerFilesOf）齐全的成员
 *   unregistered   命中命名但未登记（如夹入的 BV-04.jpg）—— 整批保留的理由
 *   unproven       登记了但凭证核不过 —— 整批保留的理由
 *   credentialNames 目录里的整批凭证（manifest.json / meta.json）
 *   allProven      是否「成员齐全且都有凭证」：有成员、无未登记、无未证
 *   locked         lockVerdict 给活锁/unknown 时为 true（安全侧：锁读不出也保留）
 *   retirable      逐成员闸的结论：allProven 且未持锁（时间由调用方另判）
 *   manifestAt     manifest.at，原样带出供调用方接时间闸
 * }
 */
export function verifyBatch(batchDir:string, ctx:BatchCtx = {}):BatchVerdict {
  const bv = ctx.bv
  if (!bv) throw new Error(`批次逐成员核验缺少 BV 上下文：bv=${bv}`)
  const listNames = ctx.listNames || (() => readdirSyncSafe(batchDir))
  const readManifestFn = ctx.readManifest || readManifest
  const ledgerFn = ctx.ledgerFilesOf || ledgerFilesOf
  const membersOf = ctx.membersOf || ((b) => frameMembers('bv', { bv: b, flags: '' }))

  const names = listNames()
  const namesSet = new Set(names)
  const manifest = readManifestFn(batchDir) || {}
  const ledger = ledgerFn(batchDir)
  // 兼容双形态：ledgerFilesOf 现在返回 byName Set（挂 .shaVerified 子集）；
  // 夹具/老调用方可能仍传裸 Set。裸 Set 一律按 byName 处理，不假装有 sha256 凭证。
  const byName = ledger instanceof Set ? ledger : (ledger?.byName || new Set())
  const shaVerified = ledger?.shaVerified instanceof Set ? ledger.shaVerified : new Set()
  const listed = Array.isArray(manifest.files) ? manifest.files.filter(isJpg) : []
  const listedSet = new Set(listed)
  const members = membersOf(bv)

  const memberNames = names.filter((n) => members.accept(n))
  const credentialNames = names.filter((n) => PROVEN_FIXED_NAMES.has(n))

  // 历史字段名 unregistered/unproven：凡涉及安全判定时一律按 shaVerified 口径算「真凭证」。
  // 裸 Set（夹具/老调用方）一律按 byName 处理，不假装有 sha256 凭证。
  const hasProof = (n:string) => shaVerified.has(n)
  // 成员级：每个成员独立判定，不再「一证不过整批否」。
  // removable = 在盘 ∧ 登记 ∧ 原始写入凭证真核过 sha256；只有这些能进删除队列。
  // keep = 未登记成员 ∪ 登记但无可靠凭证成员（原字节保留）。
  const registered = []
  const proven = []
  const unregisteredMembers = []
  const unprovenMembers = []
  const keptNoEvidence = []
  const removable = []
  const keep = []
  for (const n of memberNames) {
    if (!listedSet.has(n)) { unregisteredMembers.push(n); keep.push(n); continue }
    registered.push(n)
    if (hasProof(n)) { proven.push(n); removable.push(n) }
    else {
      unprovenMembers.push(n)
      keep.push(n)
      // byName 有、shaVerified 无 = 老账本只按名字命中，无可靠写入证据 → 本轮保留并报占用。
      if (byName.has(n)) keptNoEvidence.push(n)
    }
  }
  // missing：manifest.files 记了但盘上没有 —— 批次不完整，残批状态单独输出，不阻断旁边成员回收。
  const missing = listed.filter((n) => !namesSet.has(n))

  const lv = typeof ctx.lockVerdict === 'function' ? ctx.lockVerdict() : null
  const locked = Boolean(lv && (lv.locked === true || lv.unknown === true || lv.state === 'locked' || lv.state === 'unknown'))
  const allProven = memberNames.length > 0 && unregisteredMembers.length === 0 && unprovenMembers.length === 0 && missing.length === 0

  return {
    memberNames,
    registered,
    proven,
    unregisteredMembers,
    unprovenMembers,
    // 历史别名：与 unregistered*/unproven* 同值，给旧判据/C638 夹具读。
    unregistered: unregisteredMembers,
    unproven: unprovenMembers,
    keptNoEvidence,
    missing,
    // locked/unknown 时清空删除授权（按影响范围保护：只护这一批，不动别的批次）。
    removable: locked ? [] : removable,
    keep,
    credentialNames,
    allProven,
    locked,
    // retirable 保留作「整批是否可回收」的残批状态，真正的删除授权看 removable（已排除 keep/locked）。
    retirable: allProven && !locked && removable.length > 0 && keep.length === 0,
    manifestAt: manifest.at ?? null,
    frames: manifest.frames ?? null,
  }
}

/**
 * 凭证先于成员：把整批凭证（manifest.json / meta.json）从删除候选里摘出来保护。
 * 当前 walkEntries 把凭证和帧一起按 mtime 收进同一队列，存在「凭证先被删、成员后删
 * 却已无法证明归属」的窗口。此函数把队列拆成 keep（凭证，永不进删除队列）与 candidates。
 * 判据盯的是形态：任何 PROVEN_FIXED_NAMES 项都不能落到 candidates 里。
 */
export function splitCredentials<T extends {name?:unknown}|null|undefined>(entries:readonly T[], { nameOf = (e) => e && e.name, isCredential }:{nameOf?:(e:T)=>unknown;isCredential?:(n:unknown)=>boolean} = {}) {
  const cred = isCredential || ((n:unknown) => PROVEN_FIXED_NAMES.has(String(n)))
  const keep:T[] = []
  const candidates:T[] = []
  for (const e of entries) {
    const n = nameOf(e)
    if (cred(n)) keep.push(e)
    else candidates.push(e)
  }
  return { keep, candidates }
}

function readdirSyncSafe(dir:string) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name)
  } catch {
    return []   // 读不出来 → 认不出成员 → 安全侧不回收
  }
}
