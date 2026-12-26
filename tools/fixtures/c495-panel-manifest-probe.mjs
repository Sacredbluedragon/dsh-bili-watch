import { fullClearBody } from './cache-panel-action-body.mjs'
/**
 * c495-panel-manifest-probe.mjs —— B-4 面板缺清单/无效清单零删（端到端真实路由）。
 * 真起 index.js 路由；面板确认请求（all+confirmed）在缺 tokens / tokens 非数组时必须
 * 拒绝执行、提示重预览、零删；tokens:[] 是有效清单（零删+skipped「确认清单为空」）；
 * 真实 preview tokens 是正对照（真删）。前端 doClearAll 原样组包参与至少一条。
 * 输出一行 PANEL_JSON=<json>。
 */
import { pathToFileURL } from 'node:url'
import { readFileSync, mkdirSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

// 新规则：工作根末段必须是专用名。wrapper 传进来的 BILI_WATCH_CACHE 末段是 cache，
// 在 import index.js（模块级读 env）前改到专用名子目录，使产品认领根与现场根一致。
{
  const c = process.env.BILI_WATCH_CACHE
  if (c) {
    const s = joinPath(c, SPECIAL_ROOT_NAME)
    mkdirSync(s, { recursive: true })
    process.env.BILI_WATCH_CACHE = s
  }
}

const idxUrl = process.argv[2]
const mod = await import(idxUrl)
const regs = []
const mkCtx = () => ({
  logger: { warn() {}, info() {}, error() {} },
  commands: { register() {} }, on() {},
  get() { return { register() {} } },
  effect(fn) { return fn() },
  webServer: { register(rt) { regs.push(rt); return () => {} } },
})
mod.apply(mkCtx())
const route = regs[0]
if (!route) { console.log('NO_ROUTE'); process.exit(3) }

const fs = await import('node:fs')
const path = await import('node:path')
const root = process.env.BILI_WATCH_CACHE
const clientSrc = readFileSync(path.join(process.argv[3], 'client.js'), 'utf8')

const mkRes = () => ({
  code: null, body: null,
  writeHead(c) { this.code = c; return this },
  setHeader() { return this },
  end(b) { this.body = String(b); return this },
  write() { return this },
})
const mkReq = (body) => ({
  method: 'POST', url: '/api/bili-watch/cache/clear',
  headers: { host: '127.0.0.1:1', 'content-type': 'application/json' },
  socket: { remoteAddress: '127.0.0.1' },
  on(ev, cb) { if (ev === 'data') setTimeout(() => cb(JSON.stringify(body)), 0); if (ev === 'end') setTimeout(cb, 0); return this },
})
const call = async (url, body) => {
  const res = mkRes()
  const req = { ...mkReq(body), url }
  await route.handler(req, res)
  let j = null; try { j = JSON.parse(res.body) } catch {}
  return { code: res.code, json: j }
}
const reset = () => {
  for (const n of fs.readdirSync(root)) fs.rmSync(path.join(root, n), { recursive: true, force: true })
  fs.writeFileSync(path.join(root, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
}
const mkBv = () => {
  const d = path.join(root, 'BV1panel1234')
  fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'meta.json'), '{}')
  return d
}
const exists = (p) => fs.existsSync(p)

// 抠 doClearAll 组包：预览缺 tokens 时不会伪造空清单。
const fnBody = fullClearBody(clientSrc)
const packBody = async (allPreview) => {
  let captured = null
  const ctx = {
    includeUnknown: false,
    jpost: async (url, b) => { captured = b; return { ok: true, data: {} } },
    setCacheMoreFeedback: () => {}, dirtyRef: { current: true }, load: async () => {}, refreshFacts: async () => {},
    allPreview,
  }
  const fn = new Function('ctx',
    `const { includeUnknown, jpost, setCacheMoreFeedback, dirtyRef, load, refreshFacts } = ctx
     const fmtGenClearMsg = () => ''
     const fmtBytes = String
     const setCacheDlg = () => {}
     const allPreview = ctx.allPreview
     return (async () => { ${fnBody} })()`)
  await fn(ctx)
  return captured
}

const out = { fnBodyLen: fnBody.length }
try {
  // 缺清单：面板确认请求但前端组包没挂 tokens → 拒绝、零删
  reset(); let art = mkBv()
  const bodyMissing = await packBody(undefined)
  out.missing = { hasTokens: Object.prototype.hasOwnProperty.call(bodyMissing || {}, 'tokens') }
  let r = await call('/api/bili-watch/cache/clear', bodyMissing)
  out.missing = { ...out.missing, ok: r.json?.ok, needRepreview: r.json?.data?.needRepreview,
    why: r.json?.why, removed: r.json?.data?.removed, artKept: exists(art), code: r.code }

  // 无效清单：tokens 不是数组 → 拒绝、零删
  reset(); art = mkBv()
  r = await call('/api/bili-watch/cache/clear', { all: true, confirmed: true, tokens: 'not-an-array' })
  out.invalid = { ok: r.json?.ok, needRepreview: r.json?.data?.needRepreview,
    removed: r.json?.data?.removed, artKept: exists(art), code: r.code }

  // 空清单：tokens:[] 是有效清单 → 零删 + skipped「确认清单为空」。
  //   必须造「真·空现场」：预览和确认之间不建任何可认领对象，否则 built.entries 非空、
  //   changedCount>0 会被判成 all-stale（ok=false）。缓存根标记（reset 已建）验它保住。
  reset(); art = path.join(root, '.bili-watch-root')
  const emptyPreview = (await call('/api/bili-watch/cache/preview', {})).json?.data
  r = await call('/api/bili-watch/cache/clear', await packBody(emptyPreview))
  out.empty = { ok: r.json?.ok, removed: r.json?.data?.removed, artKept: exists(art),
    skipped: (r.json?.data?.skipped || []).map(s => s.why || s.name) }

  // 正对照：真实 preview tokens → 真删（证明不是一律不删）
  reset(); art = mkBv()
  const pv = await call('/api/bili-watch/cache/preview', {})
  const bodyValid = await packBody(pv.json?.data)
  r = await call('/api/bili-watch/cache/clear', bodyValid)
  out.valid = { tokensLen: (pv.json?.data?.tokens || []).length, removed: r.json?.data?.removed, artGone: !exists(art) }

  // 直接打面板 API 同样需带预览，CLI 则独立走 look.mjs。
  reset(); art = mkBv()
  const apiPreview = (await call('/api/bili-watch/cache/preview', {})).json?.data
  r = await call('/api/bili-watch/cache/clear', { all: true, confirmed: true, tokens: apiPreview.tokens, previewId: apiPreview.previewId })
  out.cliOld = { note: 'CLI 走 look.mjs 不经本路由；此处按有效清单对照', removed: r.json?.data?.removed }
} catch (e) { out.fatal = String(e?.stack || e).slice(0, 1200) }
console.log('PANEL_JSON=' + JSON.stringify(out))
