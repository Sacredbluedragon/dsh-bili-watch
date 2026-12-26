/**
 * C1612 夹具（2345 单任务2 / X-12 P1-F1/F2/F3）：缓存根「标记正常但枚举失败」不得报成空或成功。
 *   真 import lib/cache-own.mjs（removeOwned/cachePreview/cacheBreakdown/isOurCacheRoot）
 *   + index.js 真面板路由（/cache/preview → fullClearPreview）+ 真 CLI clean 子进程（tools/look.mjs）。
 *   生产工作根末段永远专用名（resolveCacheDir 强制），主场景用专用根 = 用户真实路径
 *   （enumerateDedicated 分支）；非专用根逐文件分支由子探针 c1612-readfail-child.mjs 覆盖
 *   （不初始化 cache-path 的纯函数兼容口）。
 *   读取失败用 icacls /deny 造（只 deny 目录本身，不继承；Windows traverse
 *   检查默认关 → 按路径读 mark 仍成功 = isOurCacheRoot true，正好「标记正常但枚举失败」）；
 *   /remove:d 恢复。ACE 用 SID `*S-1-1-0` 而不是英文组名 Everyone：本地化 Windows 上组名会变，
 *   SID 不变。见下。activeRootMismatch 是进程级快照（initCachePath 幂等），故同一 active root
 *   按阶段演进：真空 → 加条目正常 → 根 deny → 恢复 → 子目录 deny 部分成功 → 恢复。
 *   真实缓存只读，不碰。断言按修后期望写：修前跑 ok:false + failed 清单即静默行为证据。
 *   平台：icacls 只在 Windows 上有，非 Windows 明确 skipped + 原因（不假装通过，见 0124 单）。
 * stdout 一行 READFAIL_JSON=<json>。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { pathToFileURL, fileURLToPath } from 'node:url'

const PKG = fileURLToPath(new URL('../..', import.meta.url))
const href = (p) => pathToFileURL(p).href

// 平台闸：造「目录可访问但不可枚举」只靠 Windows ACL（icacls /deny）。POSIX 侧 chmod 000
//   对 root 无效、且本机无 POSIX 环境可实跑验证，写一条没跑过的替身等于假绿——按验证器惯例明确跳过。
if (process.platform !== 'win32') {
  process.stdout.write('READFAIL_JSON=' + JSON.stringify({
    platform: process.platform,
    skipped: true,
    skipWhy: `非 Windows（${process.platform}）：读失败场景靠 icacls /deny ${
      '*S-1-1-0'}:(RD) 造「标记可读但目录不可枚举」的真实 ACL，POSIX 无对应可等价复现的手段（chmod 000 对 root 失效，且本机无 POSIX 环境可实跑验证），本条明确跳过、不记通过`,
    ok: true,
    cases: {},
    failed: [],
  }) + '\n')
  process.exit(0)
}

const tmp = fs.mkdtempSync(path.join(process.env.TMP || os.tmpdir(), 'readfail-'))
const home = path.join(tmp, 'home'), deps = path.join(tmp, 'deps')
for (const d of [home, deps]) fs.mkdirSync(d, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
delete process.env.BILI_WATCH_PROJ
delete process.env.BILI_WATCH_FFMPEG

const W = (d, f, s) => { fs.mkdirSync(path.join(d, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(d, f), s) }
const MARK = '.bili-watch-root'
const markJson = JSON.stringify({ version: 1, createdAt: new Date().toISOString() })
const owned = (d, n) => W(d, `httpsb23.tvB200000${n}/a.mwxyz123.tool.txt`, 'x'.repeat(100))

// active root：专用名（isSpecialRootName → resolveCacheDir 原样用），env 在 apply 前设好。
const root = path.join(tmp, 'bili_watch_71675f71')
fs.mkdirSync(root, { recursive: true })
W(root, MARK, markJson)
process.env.BILI_WATCH_CACHE = root
const sub2 = path.join(root, 'httpsb23.tvB2000002')

const M = await import(href(path.join(PKG, 'lib/cache-own.mjs')))
// ACE 用 SID（*S-1-1-0 = Everyone），不用英文组名：本地化 Windows 上 "Everyone" 可能被显示成
//   别的名字，icacls 按名字解析会失败或 deny 到错的账户；SID 与显示语言无关。
const ACE = '*S-1-1-0'
const denied = new Set() // 只记本次自己 deny 的目录，finally 逐个释放（不碰别人的 ACL）
const deny = (p) => { execFileSync('icacls', [p, '/deny', `${ACE}:(RD)`], { encoding: 'utf8' }); denied.add(p) }
const undeny = (p) => {
  if (!denied.has(p)) return
  try { execFileSync('icacls', [p, '/remove:d', ACE], { encoding: 'utf8' }); denied.delete(p) } catch {}
}

const out = { tmp, cases: {}, failed: [] }
const chk = (name, cond, detail) => { if (!cond) out.failed.push({ name, detail }) }

// 面板真路由：fakeCtx 捕获 webServer.register，mkReq/mkRes 走真 handler（c495 模式）。
const { fakeCtx } = await import(href(path.join(PKG, 'tools/fixtures/fake-ctx.mjs')))
const regs = []
const mod = await import(href(path.join(PKG, 'index.js')))
mod.apply(fakeCtx({ base: {
  effect: (fn) => { fn(); return () => {} },
  webServer: { register(rt) { regs.push(rt); return () => {} } },
  commands: { register: () => {} },
  on() {}, get: (name) => (name === 'tools' ? { register: () => {} } : null),
  logger: { info() {}, warn() {}, error() {} },
} }))
const route = regs[0]
const mkRes = () => ({ code: null, body: null, writeHead(c) { this.code = c; return this }, setHeader() { return this }, end(b) { this.body = String(b); return this }, write() { return this } })
const call = async (url, body) => {
  const res = mkRes()
  const req = { method: 'POST', url, headers: { host: '127.0.0.1:1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' },
    on(ev, cb) { if (ev === 'data') setTimeout(() => cb(JSON.stringify(body || {})), 0); if (ev === 'end') setTimeout(cb, 0); return this } }
  await route.handler(req, res)
  let j = null; try { j = JSON.parse(res.body) } catch {}
  return { code: res.code, json: j }
}
const cliClean = (extraArgs = []) => {
  const r = spawnSync(process.execPath, [path.join(PKG, 'tools/look.mjs'), 'clean', ...extraArgs], {
    env: { ...process.env, BILI_WATCH_CACHE: root, DSH_HOME: home, BILI_WATCH_DEPS: deps, TMP: tmp, TEMP: tmp },
    encoding: 'utf8', timeout: 60000,
  })
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}`.slice(0, 600) }
}

try {
  if (!route) throw new Error('面板路由没注册上')
  // ── ① 真空对照：只 mark，count 0 是如实，不是失败 ──
  const pe = M.cachePreview(root, {})
  const re = M.removeOwned(root, {})
  const be = M.cacheBreakdown(root, {})
  out.cases.empty = { previewCount: pe.count, previewErr: !!pe.enumerateError, previewRefused: !!pe.refused, removeFiles: re.files, removeFailed: re.failed.length, breakdownErr: !!be.enumerateError }
  chk('empty-preview', pe.count === 0 && !pe.enumerateError && !pe.refused, out.cases.empty)
  chk('empty-remove', re.files === 0 && re.failed.length === 0, out.cases.empty)
  chk('empty-breakdown', !be.enumerateError, out.cases.empty)

  // ── ② 正常：2 个 owned 条目，预览/干跑/三数如实 ──
  owned(root, 1); owned(root, 2); W(root, 'user-file.txt', 'u'.repeat(50))
  const bn = M.cacheBreakdown(root, {})
  const pn = M.cachePreview(root, {})
  const rn = M.removeOwned(root, { dryRun: true })
  out.cases.normal = { breakdownY: bn.removable.bytes, breakdownErr: !!bn.enumerateError, previewCount: pn.count, tokens: pn.tokens?.length, refused: !!pn.refused, dryPlan: rn.plan.length, dryFailed: rn.failed.length }
  // 专用根按空间边界整根收（免逐文件归属，1638 第二件）：user-file 也在 entries → count 3。
  chk('normal-breakdown', bn.removable.bytes === 250 && !bn.enumerateError, out.cases.normal)
  chk('normal-preview', pn.count === 3 && pn.tokens?.length === 3 && !pn.refused && !pn.enumerateError, out.cases.normal)
  chk('normal-dry', rn.plan.length === 2 && rn.failed.length === 0, out.cases.normal)

  // ── ③ 根 deny：标记仍可读，枚举失败必须透出，不得报空/成功 ──
  deny(root)
  const markOk = M.isOurCacheRoot(root)
  const rd = M.removeOwned(root, {})
  const pd = M.cachePreview(root, {})
  const bd = M.cacheBreakdown(root, {})
  const panel = await call('/api/bili-watch/cache/preview', {})
  const pv = panel.json?.data || {}
  // 清理两入口默认都有 ls unknown 三态守卫（拒绝+说明）；静默成功假象只在 force 绕过守卫后。
  const cliNormal = cliClean()
  const cliForce = cliClean(['--force-unknown'])
  const panelClear = await call('/api/bili-watch/cache/clear', { forceUnknown: 1, mode: 'permanent' })
  out.cases.rootDeny = {
    markOk, removeFiles: rd.files, removeFailed: rd.failed.length, removeWhy: rd.failed[0]?.why || '',
    previewCount: pd.count, previewErr: pd.enumerateError || null, previewRefused: pd.refused || null,
    breakdownErr: bd.enumerateError || null, breakdownY: bd.removable.bytes,
    panelErr: pv.enumerateError || null, panelRefused: pv.refused || null, panelPreviewId: pv.previewId || null,
    cliNormalStatus: cliNormal.status, cliNormalOut: cliNormal.out.slice(0, 200),
    cliForceStatus: cliForce.status, cliForceOut: cliForce.out.slice(0, 300),
    panelClearOk: panelClear.json?.ok, panelClearWhy: panelClear.json?.why || null, panelClearRemoved: panelClear.json?.data?.removed,
  }
  chk('rootDeny-mark', markOk === true, { markOk, note: 'mark 按路径应仍可读；若 false 说明 icacls 语义与预期不符，本场景不成立' })
  chk('rootDeny-remove', rd.failed.length > 0 && /读取失败/.test(rd.failed[0]?.why || ''), out.cases.rootDeny)
  chk('rootDeny-preview', !!pd.enumerateError && !!pd.refused && pd.count === 0, out.cases.rootDeny)
  chk('rootDeny-breakdown', !!bd.enumerateError, out.cases.rootDeny)
  chk('rootDeny-panel', !!pv.enumerateError && !!pv.refused && !pv.previewId, out.cases.rootDeny)
  chk('rootDeny-cliNormal-guard', cliNormal.status !== 0 && /已拒绝/.test(cliNormal.out), out.cases.rootDeny)
  chk('rootDeny-cliForce', cliForce.status !== 0 && /失败/.test(cliForce.out), out.cases.rootDeny)
  chk('rootDeny-panelClear', panelClear.json?.ok === false && /部分失败|读取失败/.test(panelClear.json?.why || ''), out.cases.rootDeny)
  undeny(root)
  const pr = M.cachePreview(root, {})
  out.cases.restored = { previewCount: pr.count, previewErr: !!pr.enumerateError, refused: !!pr.refused }
  chk('restored', pr.count === 3 && !pr.enumerateError && !pr.refused, out.cases.restored)

  // ── ④ 子目录 deny：根枚举成功，部分成功保留真实数字（1 项可预览 + 1 项读不全跳过）──
  deny(sub2)
  const pp = M.cachePreview(root, {})
  const rp = M.removeOwned(root, { dryRun: true })
  out.cases.partial = { previewCount: pp.count, skipped: pp.skipped?.length, skippedWhy: pp.skipped?.map((s) => s.why).slice(0, 3), enumerateError: !!pp.enumerateError, dryPlan: rp.plan.length }
  chk('partial-preview', pp.count === 2 && pp.skipped?.length > 0 && !pp.enumerateError, out.cases.partial)
  chk('partial-dry', rp.plan.length === 1, out.cases.partial)
  undeny(sub2)

  // ── ⑤ 非专用根（随机名）逐文件分支：子探针，不初始化 cache-path 的兼容口 ──
  const rnd = fs.mkdtempSync(path.join(tmp, 'rnd-'))
  W(rnd, MARK, markJson); owned(rnd, 1); owned(rnd, 2); W(rnd, 'user-file.txt', 'u'.repeat(50))
  const child = spawnSync(process.execPath, [path.join(PKG, 'tools/fixtures/c1612-readfail-child.mjs'), rnd], {
    env: { ...process.env, TMP: tmp, TEMP: tmp }, encoding: 'utf8', timeout: 120000,
  })
  const line = `${child.stdout || ''}`.split('\n').find((l) => l.includes('CHILD_JSON=')) || ''
  let cj = null; try { cj = JSON.parse(line.slice(line.indexOf('=') + 1)) } catch {}
  out.cases.nonDedicated = cj || { fatal: `子探针没打出结果 rc=${child.status} raw=${`${child.stdout || ''}${child.stderr || ''}`.slice(0, 300)}` }
  chk('nonDedicated', cj?.ok === true && cj?.skipped !== true, out.cases.nonDedicated)

  out.ok = out.failed.length === 0
} catch (e) {
  out.ok = false
  out.error = String(e?.stack || e)
} finally {
  undeny(root); undeny(sub2)
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
process.stdout.write('READFAIL_JSON=' + JSON.stringify(out) + '\n')