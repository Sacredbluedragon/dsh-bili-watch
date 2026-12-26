/**
 * k7-close-empty-preview-probe.mjs —— K7 收尾：普通清理后二次预览空 BV 壳探针。
 * 真起 index.js 路由：summary 预览 / 全清预览 / 普通清理 / 再预览 / 再清；
 * 同时抠 client.js 的 fmtGenClearMsg 原样函数体格式化真实回包。
 * 样本区分：正常 BV、零字节真实文件、仅 meta 的 BV、空 BV 壳、混放 BV、根空 frames；
 * 第二阶段只留空 BV 壳，验证面板在纯空壳场景显示“没有可清理的条目（仅剩空目录，已保留）”。
 */
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const ROOT = path.resolve(process.argv[2] || '.')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k7close-panel-'))
const cache = path.join(tmp, SPECIAL_ROOT_NAME)
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(cache, { recursive: true })
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
fs.writeFileSync(path.join(deps, 'deps-config.json'), '{}\n')
fs.writeFileSync(path.join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
process.env.BILI_WATCH_CACHE = cache
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps

function mkBv(name, extra = {}) {
  const d = path.join(cache, name)
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ bv: name, ledgerVersion: 2, files: [] }) + '\n')
  for (const [n, c] of Object.entries(extra)) {
    const p = path.join(d, n)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, c)
  }
  return d
}
mkBv('BV11K421t7Xg', { 'text.txt': 'hello', 'frames/p1/at-3p-aebcbb7a/f_0m00s.jpg': 'jpg' })
mkBv('BV1zero00000', { 'text.txt': '' })
mkBv('BV1meta00000')
fs.mkdirSync(path.join(cache, 'BV1empty0000', 'frames', 'p1', 'emptybatch'), { recursive: true })
mkBv('BV1mixed0000', { 'notes.txt': 'mine' })
fs.writeFileSync(path.join(cache, 'login-qr.png'), '')

const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
const regs = []
const ctx = {
  logger: { warn() {}, info() {}, error() {} },
  commands: { register() {} }, on() {},
  get() { return { register() {} } },
  effect(fn) { return fn() },
  webServer: { register(rt) { regs.push(rt); return () => {} } },
}
mod.apply(ctx)
const route = regs[0]
if (!route) throw new Error('index.js 未注册路由')
// apply() 的缓存初始化会清掉根空 frames；本阶段要在预览时保留一个空 frames，故在 apply 之后建。
fs.mkdirSync(path.join(cache, 'frames'), { recursive: true })

const mkRes = () => ({
  code: null, body: null,
  writeHead(c) { this.code = c; return this }, setHeader() { return this },
  end(b) { this.body = String(b); return this }, write() { return this },
})
const mkReq = (url, body) => ({
  method: 'POST', url,
  headers: { host: '127.0.0.1:1', 'content-type': 'application/json' },
  socket: { remoteAddress: '127.0.0.1' },
  on(ev, cb) { if (ev === 'data') setTimeout(() => cb(JSON.stringify(body)), 0); if (ev === 'end') setTimeout(cb, 0); return this },
})
const call = async (url, body) => {
  const res = mkRes()
  await route.handler(mkReq(url, body), res)
  let json = null
  try { json = JSON.parse(res.body) } catch {}
  return { code: res.code, json }
}
const exists = (p) => fs.existsSync(p)
const clientSrc = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const fmtAt = clientSrc.indexOf('function fmtGenClearMsg(')
const fmtEnd = clientSrc.indexOf('\n}', fmtAt) + 2
const fmt = new Function(`${clientSrc.slice(fmtAt, fmtEnd)}; return fmtGenClearMsg`)()
const msg = (r) => fmt(r?.json?.data || {}, r?.json, (n) => `${n} B`)

const out = { tmp }
try {
  out.pre = { rootEntries: fs.readdirSync(cache) }
  const p1 = await call('/api/bili-watch/cache/preview?summary=1', {})
  const f1 = await call('/api/bili-watch/cache/preview', {})
  const c1 = await call('/api/bili-watch/cache/clear', { mode: 'permanent' })
  const p2 = await call('/api/bili-watch/cache/preview?summary=1', {})
  const f2 = await call('/api/bili-watch/cache/preview', {})
  const c2 = await call('/api/bili-watch/cache/clear', { mode: 'permanent' })
  out.initial = {
    summary: p1.json?.data?.breakdown?.removable,
    fullCount: f1.json?.data?.count, fullFiles: f1.json?.data?.files,
    fullTokens: Array.isArray(f1.json?.data?.tokens) ? f1.json?.data?.tokens.length : null,
    fullSkipped: (f1.json?.data?.skipped || []).map((s) => ({ name: s.name, kind: s.kind })),
  }
  out.afterClean = {
    ok: c1.json?.ok, removed: c1.json?.data?.removed, bytes: c1.json?.data?.bytes,
    empty: (c1.json?.data?.receipt?.empty || []).map((s) => s.name),
    msg: msg(c1),
  }
  out.after = {
    summary: p2.json?.data?.breakdown?.removable,
    fullCount: f2.json?.data?.count, fullFiles: f2.json?.data?.files,
    fullTokens: Array.isArray(f2.json?.data?.tokens) ? f2.json?.data?.tokens.length : null,
    fullSkipped: (f2.json?.data?.skipped || []).map((s) => ({ name: s.name, kind: s.kind })),
  }
  out.secondClean = { ok: c2.json?.ok, removed: c2.json?.data?.removed, msg: msg(c2) }
  out.tree = {
    normalGone: !exists(path.join(cache, 'BV11K421t7Xg', 'meta.json')),
    zeroByteGone: !exists(path.join(cache, 'BV1zero00000', 'meta.json')) && !exists(path.join(cache, 'login-qr.png')),
    metaOnlyGone: !exists(path.join(cache, 'BV1meta00000')),
    emptyShells: ['BV11K421t7Xg', 'BV1empty0000'].map((n) => exists(path.join(cache, n))),
    mixedKept: exists(path.join(cache, 'BV1mixed0000', 'meta.json')) && exists(path.join(cache, 'BV1mixed0000', 'notes.txt')),
    rootFramesGone: !exists(path.join(cache, 'frames')),
  }

  // 第二阶段：只留空 BV 壳（清掉混放 BV，纯夹具临时树操作），验证“无事可做”文案。
  fs.rmSync(path.join(cache, 'BV1mixed0000'), { recursive: true, force: true })
  const p3 = await call('/api/bili-watch/cache/preview?summary=1', {})
  const f3 = await call('/api/bili-watch/cache/preview', {})
  const c3 = await call('/api/bili-watch/cache/clear', { mode: 'permanent' })
  out.pureEmpty = {
    summary: p3.json?.data?.breakdown?.removable,
    fullCount: f3.json?.data?.count,
    fullTokens: Array.isArray(f3.json?.data?.tokens) ? f3.json?.data?.tokens.length : null,
    fullSkipped: (f3.json?.data?.skipped || []).map((s) => ({ name: s.name, kind: s.kind })),
    clearRemoved: c3.json?.data?.removed,
    msg: msg(c3),
  }

  out.assert = {
    initialCount6: out.initial.summary?.count === 6,
    initialFiles9: out.initial.summary?.files === 9,
    initialBytes216: out.initial.summary?.bytes === 216,
    initialHasEmptySkipped: out.initial.fullSkipped.some((s) => s.kind === 'empty' && s.name === 'BV1empty0000'),
    initialTokens7: out.initial.fullTokens === 7,
    removed7: out.afterClean.removed === 7,
    cleanEmpty2: out.afterClean.empty.length === 2,
    cleanMsgEmpty: /空目录未清理 2 项/.test(out.afterClean.msg || ''),
    cleanMsgMixed: /BV1mixed0000/.test(out.afterClean.msg || ''),
    afterCount1Mixed: out.after.summary?.count === 1 && out.after.summary?.files === 2 && out.after.summary?.bytes === 55,
    afterSkippedEmpty2: out.after.fullSkipped.filter((s) => s.kind === 'empty').length === 2,
    afterTokens3: out.after.fullTokens === 3,
    secondRemoved0: out.secondClean.removed === 0,
    secondMsgNoWork: /没有删除任何文件/.test(out.secondClean.msg || ''),
    pureCount0: out.pureEmpty.summary?.count === 0 && out.pureEmpty.summary?.files === 0 && out.pureEmpty.summary?.bytes === 0,
    pureTokens2: out.pureEmpty.fullTokens === 2,
    pureSkippedEmpty2: out.pureEmpty.fullSkipped.filter((s) => s.kind === 'empty').length === 2,
    pureMsgNoWork: /没有可清理的条目（仅剩空目录，已保留）/.test(out.pureEmpty.msg || ''),
    treeOk: out.tree.normalGone && out.tree.zeroByteGone && out.tree.metaOnlyGone &&
      out.tree.emptyShells.every(Boolean) && out.tree.mixedKept && out.tree.rootFramesGone,
  }
  out.fatal = Object.entries(out.assert).filter(([, v]) => !v).map(([k]) => k).join(',') || null
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 2000)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
console.log('K7CLOSE_JSON=' + JSON.stringify(out))
