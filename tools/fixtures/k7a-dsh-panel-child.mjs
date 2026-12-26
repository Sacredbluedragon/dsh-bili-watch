/**
 * K7-A 面板真实 /status 路由子进程（由 k7a-dsh-state-matrix-probe.mjs 以
 * `node --require k4a-cp-net-stub.cjs k7a-dsh-panel-child.mjs` 启动）。
 * 按 K7_PANEL_PLAN 逐步改 K4A_STATE_FILE 并调用真实 route.handler（带/不带 fresh=1），
 * 只回传用户可见的依赖行摘要、model/ffmpeg 事实和每条路由的调用日志；不写产品文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

let route = null
const originalLog = console.log
const originalError = console.error
const originalWarn = console.warn
const quiet = (s) => String(s ?? '').startsWith('[dsh-bili-watch]')
console.log = (...a) => { if (!quiet(a[0])) originalLog(...a) }
console.error = (...a) => { if (!quiet(a[0])) originalError(...a) }
console.warn = (...a) => { if (!quiet(a[0])) originalWarn(...a) }

const plan = JSON.parse(fs.readFileSync(process.env.K7_PANEL_PLAN, 'utf8'))
const stateFile = process.env.K4A_STATE_FILE
const callLog = process.env.K4A_CALLS_LOG
const baseState = plan.baseState || {}

async function callStatus(fresh) {
  const r = new EventEmitter()
  r.method = 'GET'
  r.url = '/api/bili-watch/status' + (fresh ? '?fresh=1' : '')
  r.headers = { host: '127.0.0.1' }
  r.socket = { remoteAddress: '127.0.0.1' }
  let code = 0
  let body = ''
  const res = {
    writableEnded: false, destroyed: false,
    writeHead(c) { code = c }, setHeader() {}, getHeader() { return undefined },
    end(s) { body += s === undefined || s === null ? '' : String(s); this.writableEnded = true },
  }
  await Promise.race([
    route.handler(r, res),
    new Promise((_, rej) => setTimeout(() => rej(new Error('K7_ROUTE_TIMEOUT')), 20000)),
  ])
  let json = null
  try { json = body ? JSON.parse(body) : null } catch {}
  return { code, json }
}

const out = []
try {
  const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  let toolDef = null
  const ctx = fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (r) => { route = r; return () => {} } },
    commands: { register() {} },
    tools: { register: (t) => { toolDef = t; return () => {} } },
    on() {},
    get() { return null },
    logger: { info() {}, warn() {}, error() {} },
  } })
  mod.apply(ctx)
  if (!route || typeof route.handler !== 'function') throw new Error('NO_ROUTE')

  for (const step of plan.steps || []) {
    if (callLog) { try { fs.rmSync(callLog, { force: true }) } catch {} }
    for (const op of step.ops || []) {
      if (op.rename) fs.renameSync(op.rename[0], op.rename[1])
      if (op.remove) fs.rmSync(op.remove, { force: true })
      if (op.write) { fs.mkdirSync(path.dirname(op.write[0]), { recursive: true }); fs.writeFileSync(op.write[0], op.write[1], 'utf8') }
    }
    if (stateFile) fs.writeFileSync(stateFile, JSON.stringify({ ...baseState, ...(step.state || {}) }), 'utf8')
    const r = await callStatus(step.fresh === true)
    const data = r.json?.data || {}
    const rows = (data.deps || []).map((x) => ({
      id: x.id, ok: x.ok, state: x.state, missing: x.missing,
      detail: String(x.detail || ''), path: String(x.path || ''),
    }))
    const pick = (id) => rows.find((x) => x.id === id) || null
    let calls = []
    try { calls = fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [] } catch {}
    out.push({
      name: step.name,
      fresh: step.fresh === true,
      http: r.code,
      ffmpegProbeSeq: data.ffmpegProbeSeq,
      rows,
      facts: {
        asr: pick('asr'),
        ocr: pick('ocr'),
        model: pick('model'),
        ffmpeg: pick('ffmpeg'),
      },
      calls: calls.map((c) => ({ kind: c.kind, unexpected: !!c.unexpected, flag: c.flag })),
    })
  }
  console.log(JSON.stringify({ ok: true, steps: out }))
} catch (e) {
  console.log(JSON.stringify({ ok: false, fatal: String(e && e.stack || e), steps: out }))
}
