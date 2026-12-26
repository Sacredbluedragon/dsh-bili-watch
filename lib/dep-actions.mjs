/**
 * lib/dep-actions.mjs —— 依赖行的「动作资格」与删除回执规则（/status、/download、/delete 共用一份）。
 *
 * 2026-12-23 面板首批（D-O30 / G02-F11 / D-O14）：
 *   原来面板的下载/删除按钮能不能点，全由前端根据 row.ok 自己推；后端 /download 只拦平台与并发，
 *   /delete 不看确认值、也不回逐位置结果。结果：
 *     · 已就绪的依赖照样能让 /download 拉起子进程；凭证行没有删除资格也不会被拒；
 *     · 删除未确认时要么整单丢（前端先 confirm），要么直接删（绕过前端）；残缺/部分位置失败分不清；
 *     · 状态行说不清「为什么不能点」「现在忙不忙」。
 *   这里收纯规则：资格判定只看传入的 row 事实，不读文件、不碰环境；读写文件与锁留在 index.js。
 *
 * 口径（与执行方接口 docs 一致）：
 *   · download.allowed：可下载的依赖 id 且未就绪（!ok）且不适用/不可安装时拒绝；credential 恒拒绝。
 *   · delete.allowed：可删目标且有归属残留；不允许的可删目标（ffmpeg/asr/ocr）给 removableWhy。
 *   · credential 确认值只认 true / 1 / '1'，其余一律视为未确认。
 *   · 删除回执 results 逐目标一项：status ∈ deleted|partial|failed|skipped；deleted 只在完全清掉
 *     本操作负责的位置且 remaining 为空时成立。
 */

import { existsSync } from 'node:fs'
import { readCred } from './cred.mjs'

export const DOWNLOADABLE_IDS = ['ffmpeg', 'ytdlp', 'asr', 'ocr', 'model', 'cuda']
export const DELETABLE_IDS = ['ytdlp', 'model', 'cuda', 'credential']

/** 凭证删除确认值：只认 true / 1 / '1'；'yes'、'true'、省略一律未确认。 */
export function isCredentialConfirmed(value) {
  return value === true || value === 1 || value === '1'
}

/** 归一删除目标：接受数组或单值；去空、去重，保序。 */
export function normalizeDeleteTargets(input) {
  const raw = Array.isArray(input) ? input : (input === undefined || input === null ? [] : [input])
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (item === undefined || item === null) continue
    const id = String(item).trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * 下载资格（纯规则）。row 只需要 id / ok / na / installable 四个字段。
 * 「已 ok 不允许下载」对 ffmpeg 同样成立：ffmpeg 来自 PATH 或其它外部来源时 row.ok=true，
 * 面板/后端都不再给「下载」这条路。
 */
export function downloadGate(row) {
  const id = String(row?.id || '')
  if (id === 'credential') return { allowed: false, why: '登录凭证需通过扫码登录，不能下载' }
  if (!DOWNLOADABLE_IDS.includes(id)) return { allowed: false, why: `不支持的依赖：${id}` }
  if (row.ok) return { allowed: false, why: '已就绪，无需下载' }
  if (row.na) return { allowed: false, why: '不适用：当前平台不支持' }
  if (row.installable === false) {
    return {
      allowed: false,
      why: id === 'cuda'
        ? '不适用：macOS 不支持本插件的 CUDA 运行库安装途径（ASR 使用 CPU；其他依赖不受影响）'
        : '当前状态不允许下载',
    }
  }
  return { allowed: true, why: '' }
}

/**
 * 登录凭证的残留实况：共享位置与旧依赖目录位置各看一次。
 * locations[].state ∈ ok | incomplete | bad-json | unreadable | missing（与 readCred 的 why 同口径）。
 */
export function credentialResidue({ shared, legacy }) {
  const spots = [
    { id: 'shared', label: '共享位置', path: shared },
    { id: 'legacy', label: '旧依赖目录位置', path: legacy },
  ]
  const locations = spots.map(({ id, label, path }) => {
    if (!existsSync(path)) return { id, label, exists: false, state: 'missing', path }
    const r = readCred(path)
    if (r.ok) return { id, label, exists: true, state: 'ok', path }
    if (r.why === 'enoent') return { id, label, exists: false, state: 'missing', path }
    return { id, label, exists: true, state: r.why, path }
  })
  return { present: locations.some((l) => l.exists), locations }
}

/**
 * 删除资格：可删目标且现在有残留才 allowed。
 * 非可删目标（ffmpeg/asr/ocr/未知）用 row.removableWhy（没有则用通用文案），不另写一份理由。
 */
export function deleteGate(row, residuePresent, absentWhy) {
  const id = String(row?.id || '')
  if (!DELETABLE_IDS.includes(id)) {
    return { allowed: false, residue: false, why: row?.removableWhy || '不在插件目录内，不能从这里删' }
  }
  if (!residuePresent) return { allowed: false, residue: false, why: absentWhy || '本来就不存在' }
  return { allowed: true, residue: true, why: '' }
}

/** 逐目标删除回执。locations 给逐位置结果，remaining 给已知仍存在的位置。 */
export function makeDeleteResult(id, status, why = '', locations = [], remaining = []) {
  return { id, status, ok: status === 'deleted', why: why || '', locations, remaining }
}

/**
 * 合并 results → 旧键 deleted/skipped + 顶层 status。
 *   data.status：全部 deleted → ok；有成功也有未完全成功 → partial；
 *   没有任何成功且有 failed → failed；其余 → skipped。
 */
export function summarizeDeleteResults(results) {
  const list = Array.isArray(results) ? results : []
  const deleted = []
  const skipped = []
  for (const r of list) {
    if (r.status === 'deleted' || r.status === 'partial') deleted.push(r.id)
    if (r.status !== 'deleted') skipped.push({ id: r.id, why: r.why || '' })
  }
  const anySuccess = list.some((r) => r.status === 'deleted' || r.status === 'partial')
  const anyFailed = list.some((r) => r.status === 'failed')
  const allDeleted = list.length > 0 && list.every((r) => r.status === 'deleted')
  const status = allDeleted ? 'ok' : anySuccess ? 'partial' : anyFailed ? 'failed' : 'skipped'
  return { status, deleted, skipped }
}
