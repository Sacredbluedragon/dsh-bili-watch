import { fullClearBody } from './cache-panel-action-body.mjs'
/**
 * C584：完整链证明 permanent 清理的 direct 字段从 deletePaths 传到 /cache/clear 回执并上屏。
 *   真起 index.js 路由（fakeCtx）、造带标记的专用缓存根、真删一个 BV 产物、读路由 data.direct，
 *   再把 client.js 的 doClearAll 原样函数体真跑喂这份回执，断面板文案出现「已直接删除」。
 *   只断源码里有 d.direct 字样抓不到这条断链——那正是缺陷溜过去的原因。
 * stdout 只吐一行 JSON，结论由 verify.mjs 判据自己算。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c584-direct-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
delete process.env.BILI_WATCH_CACHE

// 专用缓存根：带 .bili-watch-root 标记 + 一个 BV 目录里放有凭证产物（text.txt + meta.json）。
const cache = path.join(home, 'bili-watch', 'bili_watch_71675f71')
const bv = path.join(cache, 'BV13hWj68ELy')
fs.mkdirSync(bv, { recursive: true })
fs.writeFileSync(path.join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
fs.writeFileSync(path.join(bv, 'meta.json'), JSON.stringify({ bv: 'BV13hWj68ELy', files: ['text.txt'] }))
const ART = path.join(bv, 'text.txt')
fs.writeFileSync(ART, 'ARTIFACT')
const clientSrc = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
let captured = null
const baseCtx = {
  effect: (fn) => { fn(); return () => {} },
  webServer: { register: (r) => { captured = r; return () => {} } },
  commands: { register: () => {} },
  on: () => {}, get: () => null,
  logger: { info() {}, warn() {}, error() {} },
}
const ctx = fakeCtx({ base: baseCtx })
try { mod.apply(ctx) } catch (e) { throw new Error('APPLY_THREW:' + String(e?.message || e)) }
if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')

async function post(urlPath, body) {
  const req = new EventEmitter()
  req.method = 'POST'
  req.url = urlPath
  req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
  req.socket = { remoteAddress: '127.0.0.1' }
  let code = null, raw = null
  const res = { writeHead(c) { code = c }, end(s) { raw = s } }
  const p = captured.handler(req, res)
  setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
  await p
  return { code, json: JSON.parse(raw) }
}

const out = {}
try {
  // 真删：permanent 档、走面板真实用的 all 两步确认（doClearAll 发 {all:true,confirmed:true,tokens:[]}）。
  // 先预览拿 tokens（空清单守卫要求数组），再确认执行——和真实面板同一条链。
  const pv = await post('/api/bili-watch/cache/clear', { all: true })
  const tokens = Array.isArray(pv.json?.data?.tokens) ? pv.json.data.tokens : []
  const cleared = await post('/api/bili-watch/cache/clear', { all: true, confirmed: true, tokens, previewId: pv.json?.data?.previewId })
  out.clearOk = cleared.json?.ok === true
  out.clearRemoved = Number(cleared.json?.data?.removed || 0)
  out.artifactGone = !fs.existsSync(ART)
  const direct = cleared.json?.data?.direct
  out.directIsArray = Array.isArray(direct)
  out.directLen = Array.isArray(direct) ? direct.length : -1
  out.directHasArtifact = Array.isArray(direct) && direct.some((n) => String(n).includes('text.txt'))

  // 抠 client.js 的 doClearAll 原样函数体真跑：喂上面路由的真实回执，看 setCacheMoreFeedback 文案。
  const body = fullClearBody(clientSrc)
  out.panelBodyFound = body.includes('fmtGenClearMsg')
  if (out.panelBodyFound) {
    const msgs = []
    const jpost = async () => cleared.json
    const fmtAt = clientSrc.indexOf('function fmtGenClearMsg(')
    const formatter = clientSrc.slice(fmtAt, clientSrc.indexOf('\n}', fmtAt) + 2)
    const fn = new Function('ctx', `${formatter}
      const fmtBytes = (n) => n + ' B'
      const { jpost, setCacheMoreFeedback, allPreview, dirtyRef, load, refreshFacts } = ctx
      const setCacheDlg = () => {}
      return (async () => { ${body} })()`)
    await fn({
      jpost,
      setCacheMoreFeedback: (m) => msgs.push(m),
      allPreview: pv.json?.data,
      dirtyRef: { current: false },
      load: async () => {}, refreshFacts: async () => {},
    })
    out.panelMsg = msgs[0] || ''
    out.panelSaysDirectDeleted = out.panelMsg.includes('已直接删除')
  }
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  console.log('C584_JSON=' + JSON.stringify(out))
  process.exit(0)
}
