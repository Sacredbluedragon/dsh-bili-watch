/**
 * C1612 子探针（2345 单任务2 / X-12）：非专用根（随机名）走 enumerateForAll 逐文件分支。
 *   只 import lib/cache-own.mjs，**不初始化 cache-path**（activeCacheRoot 抛 → activeRootMismatch
 *   返回 null = 纯函数夹具兼容口，c519 同模式），于是随机名根不被「目标不符」拒绝。
 *   生产工作根末段永远专用名（resolveCacheDir 强制），本分支只服务夹具/老调用方，
 *   但它的根级 readdir 失败同样不得静默报空。
 *   用法：node c1612-readfail-child.mjs <随机名根目录>；根由主探针建好（mark+2 owned+1 foreign）。
 * stdout 一行 CHILD_JSON=<json>。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL, fileURLToPath } from 'node:url'

const PKG = fileURLToPath(new URL('../..', import.meta.url))
const root = process.argv[2]
// 平台闸：与主探针同口径——非 Windows 没有 icacls，明确跳过并给原因，不假绿（0124 单）。
if (process.platform !== 'win32') {
  process.stdout.write('CHILD_JSON=' + JSON.stringify({
    platform: process.platform,
    skipped: true,
    skipWhy: `非 Windows（${process.platform}）：根级读失败靠 icacls /deny ${'*S-1-1-0'}:(RD) 造真实 ACL，POSIX 无等价可实跑手段，本条明确跳过、不记通过`,
    ok: true,
    failed: [],
  }) + '\n')
  process.exit(0)
}
const M = await import(pathToFileURL(path.join(PKG, 'lib/cache-own.mjs')).href)
// ACE 用 SID（*S-1-1-0 = Everyone）：避开本地化 Windows 英文组名解析失败/deny 错账户。
const ACE = '*S-1-1-0'
const denied = new Set()
const deny = (p) => { execFileSync('icacls', [p, '/deny', `${ACE}:(RD)`], { encoding: 'utf8' }); denied.add(p) }
const undeny = (p) => {
  if (!denied.has(p)) return
  try { execFileSync('icacls', [p, '/remove:d', ACE], { encoding: 'utf8' }); denied.delete(p) } catch {}
}
const out = { failed: [] }
const chk = (name, cond, detail) => { if (!cond) out.failed.push({ name, detail }) }
try {
  const pn = M.cachePreview(root, {})
  const bn = M.cacheBreakdown(root, {})
  out.normal = { count: pn.count, tokens: pn.tokens?.length, refused: !!pn.refused, err: !!pn.enumerateError, breakdownY: bn.removable.bytes, breakdownErr: !!bn.enumerateError }
  chk('child-normal', pn.count === 2 && !pn.refused && !pn.enumerateError && bn.removable.bytes > 0 && !bn.enumerateError, out.normal)
  deny(root)
  const markOk = M.isOurCacheRoot(root)
  const pd = M.cachePreview(root, {})
  const bd = M.cacheBreakdown(root, {})
  const rd = M.removeOwned(root, {})
  out.deny = { markOk, count: pd.count, err: pd.enumerateError || null, refused: pd.refused || null, breakdownErr: bd.enumerateError || null, removeFailed: rd.failed.length, removeWhy: rd.failed[0]?.why || '' }
  chk('child-mark', markOk === true, out.deny)
  chk('child-preview', !!pd.enumerateError && !!pd.refused && pd.count === 0, out.deny)
  chk('child-breakdown', !!bd.enumerateError, out.deny)
  chk('child-remove', rd.failed.length > 0 && /读取失败/.test(rd.failed[0]?.why || ''), out.deny)
  undeny(root)
  const pr = M.cachePreview(root, {})
  out.restored = { count: pr.count, err: !!pr.enumerateError }
  chk('child-restored', pr.count === 2 && !pr.enumerateError, out.restored)
  out.ok = out.failed.length === 0
} catch (e) {
  out.ok = false
  out.error = String(e?.stack || e)
} finally { undeny(root) }
process.stdout.write('CHILD_JSON=' + JSON.stringify(out) + '\n')