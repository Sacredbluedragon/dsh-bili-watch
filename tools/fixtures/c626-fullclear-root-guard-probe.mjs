/**
  * C626：空间全清根身份闸的正反断言。
  *   A 未 initCachePath → 拿不到根必须拒绝（不许返回默认根）。
  *   B 正常 initCachePath → 照常通过，且 dir 就是本进程权威根（「该活时活」反向断言）。
  *   C 预览后标记失效 → 拒绝并要求重预览。
  *   D 真实调用点接线：删标记后走 /api/bili-watch/cache/clear all，拒绝且磁盘零删。
  * stdout 一行 C626_JSON=...。
  */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c626-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
delete process.env.BILI_WATCH_CACHE

const out = {}
try {
  const own = await import(pathToFileURL(path.join(ROOT, 'lib/cache-own.mjs')).href)

  // A: 本进程还没 initCachePath —— cacheDir() 会抛，闸必须拒绝而不是放行。
  const a = own.fullClearRootIdentity()
  out.a = {
    ok: a.ok,
    whyNamed: /尚未初始化|无法取得/.test(String(a.why || '')),
    why: String(a.why || ''),
  }

  // 真起 index.js 路由，apply 开头幂等建根。
  const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  let captured = null
  const ctx = fakeCtx({
    base: {
      effect: (fn) => { fn(); return () => {} },
      webServer: { register: (r) => { captured = r; return () => {} } },
      commands: { register: () => {} },
      on: () => {}, get: () => null,
      logger: { info() {}, warn() {}, error() {} },
    },
  })
  mod.apply(ctx)
  if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')
  const { cacheDir } = await import(pathToFileURL(path.join(ROOT, 'lib/cache-path.mjs')).href)
  const cache = cacheDir()
  const { CACHE_MARK } = await import(pathToFileURL(path.join(ROOT, 'lib/consts.mjs')).href)
  const mark = path.join(cache, CACHE_MARK)
  out.markExistsBefore = fs.existsSync(mark)

  // B: 正常拿到根必须照常通过（反向断言，防闸写成恒拒绝）。
  const b = own.fullClearRootIdentity()
  out.b = { ok: b.ok, dirMatches: b.dir === cache }

  // 造一个真实可删文件，供 D 场景读回。
  const victim = path.join(cache, 'BV_test1234', 'frames', '1.5s', 'f.jpg')
  fs.mkdirSync(path.dirname(victim), { recursive: true })
  fs.writeFileSync(victim, 'J')

  const post = async (urlPath, body) => {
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

  // C: 预览后标记失效 —— 闸本身必须拒绝并说清要重预览。
  const pv = (await post('/api/bili-watch/cache/preview', {})).json.data
  fs.rmSync(mark)
  const c = own.fullClearRootIdentity()
  out.c = { ok: c.ok, whyNamed: /标记失效|重新预览/.test(String(c.why || '')), why: String(c.why || '') }

  // D: 真实调用点接线 —— 标记失效后确认全清必须拒绝，磁盘一个文件不动。
  // 带真实预览清单与凭据，确保拒绝来自根身份闸。
  const cl = await post('/api/bili-watch/cache/clear', { all: true, confirmed: true, tokens: pv.tokens, previewId: pv.previewId })
  out.d = {
    code: cl.code,
    ok: cl.json?.ok,
    whyNamed: /标记失效/.test(String(cl.json?.why || '')),
    why: String(cl.json?.why || ''),
    needRepreview: cl.json?.data?.needRepreview === true,
    removed: cl.json?.data?.removed,
    fileKept: fs.existsSync(victim),
  }
} catch (e) {
  out.fatal = String(e?.stack || e)
}
console.log('C626_JSON=' + JSON.stringify(out))
