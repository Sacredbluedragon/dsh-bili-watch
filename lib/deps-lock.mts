/// <reference path="./lock-node.d.ts" />
interface DepsOwner {pid:number;startedAt?:number;target?:unknown}
type DepsVerdict={state:'live'|'stale'|'corrupt';why:string}
type DepsInspection={state:'absent'|'live'|'stale'|'pending'|'corrupt'|'unreadable';cur:DepsOwner|null;why:string;path:string;code?:string;ageMs?:number|null}
function errorCode(e:unknown):unknown {return e && typeof e==='object' && 'code' in e ? e.code : undefined}
/**
 * lib/deps-lock.mjs —— deps 跨进程锁的三态判据，宿主面板 / 后台迁移 / doctor 共用一份
 *
 * 2026-11-21（0.4.15 件一）：这份判据原来只写在 index.js，lib/doctor.mjs 的 deps 项
 * 另抄了一份「只看 6 小时时间窗、不探 pid 死活」的简化版——进程崩了锁没删、未到 6 小时，
 * doctor 仍报「有正在下载的活锁（不算故障）」。同一判据两个住处，两边口径已经分叉。
 * 本文件把宿主侧那份三态判据收为唯一住处，index.js 与 doctor.mjs 都从这里 import。
 *
 * 本体仍在 lib/locks.mjs 的 classifyLock（pid 探活 + TTL 过期在同一次调用里连续判完，
 * 不许拆）；这里只做锁体字段映射：deps 锁体 { pid, startedAt, target } → classifyLock
 * 认的 { pid, at, ttlMs }。
 *
 * 没有 startedAt 的老锁不能判过期（等于「不知道」，宁可误拒不可误放）——给它一个极大
 * ttlMs，pid 活着就仍是 live；这是原来 `!Number.isFinite(startedAt) || ...` 的保守语义，
 * 统一判据不能把这一侧削掉。锁体没有合法 pid（写了一半 / 损坏）归 corrupt，不拦用户。
 */
import { readFileSync, statSync } from 'node:fs'
import { classifyLock } from './locks.mjs'
import { DEPS_LOCK_STALE_MS } from './plugin-paths.mjs'

/**
 * 空 / 写了一半的锁文件不能立刻当「损坏」删：另一个进程可能刚 wx 建好、
 * 还没把 JSON 写完。这个宽限只用于「文件存在但 JSON 解析不了」，不用于
 * 可解析却缺合法 pid 的坏对象（那是确定损坏）。1 秒足够一次同步小写入。
 */
export const DEPS_LOCK_WRITE_GRACE_MS = 1000

/**
 * deps 跨进程锁的唯一判据（C48-P2-1）。
 *
 * @param {object|null} cur 锁体 { pid, startedAt, target }；读不出 JSON 由调用方传 null
 * @param {{now?: number}} [opts] now 可注入（doctor 的 ctx.now 同源）；不传按 Date.now()。
 *   classifyLock → lockExpired 本体写死 Date.now()（本体不许改），注入 now 时把 at
 *   平移同样的墙钟差值，过期比较仍在 lockExpired 内连续跑完，本函数不另写一套 TTL 算式；
 *   不传 now 时差值为 0，行为与原来逐字一致。
 * @returns {{state: 'live'|'stale'|'corrupt', why: 'live'|'dead-pid'|'expired'|'corrupt'}}
 *   调用方判占用一律只看 `.state === 'live'`；why 给残留 / 损坏的细分原因。
 */
export function depsLockVerdict(cur:DepsOwner|null, { now }:{now?:number|undefined} = {}):DepsVerdict {
  if (!cur || !Number.isInteger(cur.pid) || cur.pid <= 0) return { state: 'corrupt', why: 'corrupt' }
  const hasAt = Number.isFinite(cur.startedAt) && cur.startedAt! > 0
  const base = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const shiftedAt = (hasAt ? cur.startedAt! : 0) + (Date.now() - base)
  return classifyLock({
    pid: cur.pid,
    at: shiftedAt,
    ttlMs: hasAt ? DEPS_LOCK_STALE_MS : Number.MAX_SAFE_INTEGER,
  }, DEPS_LOCK_STALE_MS)
}

/**
 * deps 跨进程锁文件的唯一文件级读数（宿主面板 / 后台迁移 / CLI 共用）。
 *
 * 只读，不改文件。状态：
 *   absent      ENOENT，确定没有锁，调用方可直接抢；
 *   live        classifyLock=live，有效占用；
 *   stale       锁体有合法 pid，但进程已死或超过 6h 窗口，可安全清理；
 *   pending     文件刚出现（mtime 在宽限内）但内容还不是可解析 JSON：可能是另一进程
 *               wx 建好正写到一半，必须按占用保护；清掉它会制造双持；
 *   corrupt     内容解析不了且已超过宽限，或可解析却没有合法 pid：不是有效占用，
 *               宿主放行并留日志，CLI 清理后重抢；旧 JSON 坏对象不享受 pending 宽限；
 *   unreadable  文件存在但读/stat 因权限/占用失败：无法判断是否被占用，调用方按
 *               未知保守处理（不删、不抢），并提示用户检查文件权限；
 *   unreadable 的 why 只保留 errno code，不把系统错误原文（含路径）带出去。
 *
 * @param {string} file 锁文件绝对路径（由 lib/plugin-paths.mjs 的单点给出）
 * @param {{now?:number, readFile?:Function, statFile?:Function}} [opts] 注入仅供定向夹具
 * @returns {{state:'absent'|'live'|'stale'|'pending'|'corrupt'|'unreadable', cur:object|null, why:string, code?:string, ageMs?:number, path:string}}
 */
export function inspectDepsLockFile(file:string, { now, readFile = readFileSync, statFile = statSync }:{now?:number;readFile?:(f:string,encoding:'utf8')=>string;statFile?:(f:string)=>{mtimeMs:number}} = {}):DepsInspection {
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const out = (state:DepsInspection['state'], cur:DepsOwner|null = null, why = '', extra:Pick<DepsInspection,'code'|'ageMs'> = {}) => ({ state, cur, why, path: file, ...extra })
  let raw
  try {
    raw = readFile(file, 'utf8')
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return out('absent', null, 'no-lock')
    return out('unreadable', null, 'unreadable', { code: String(errorCode(e) || 'UNKNOWN') })
  }
  let parsed = true
  let cur:DepsOwner|null = null
  try {
    cur = JSON.parse(raw) as DepsOwner|null
  } catch {
    parsed = false
  }
  if (parsed) {
    const v = depsLockVerdict(cur, { now: at })
    if (v.state === 'live') return out('live', cur, v.why)
    if (v.state === 'stale') return out('stale', cur, v.why)
    // 解析成功却没有合法 pid：锁体结构已确定坏，不享写入宽限（空对象 / null / pid=0 等）。
    return out('corrupt', null, 'corrupt')
  }
  let mtimeMs
  try {
    mtimeMs = Number(statFile(file)?.mtimeMs)
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return out('absent', null, 'no-lock')
    return out('unreadable', null, 'unreadable', { code: String(errorCode(e) || 'UNKNOWN') })
  }
  const ageMs = at - mtimeMs
  if (Number.isFinite(ageMs) && ageMs < DEPS_LOCK_WRITE_GRACE_MS) return out('pending', null, 'pending-write', { ageMs })
  return out('corrupt', null, 'bad-json', { ageMs: Number.isFinite(ageMs) ? ageMs : null })
}
