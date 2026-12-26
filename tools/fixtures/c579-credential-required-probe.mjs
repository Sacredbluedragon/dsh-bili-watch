/**
 * C579：真起宿主路由验「确认凭据是必需项」——旧缓存清理缺 confirmToken / 错 token 一律拒绝，
 *   只有正确 token 才删。缺陷现场来自 index.js:3354 原写法
 *   `if (hit && (!ci?.confirmToken || verifyConfirmToken(...))) targets.push(hit)`：
 *   前端只传 {id} 不带 token 就能删任意已列出的旧缓存项（Astra 1617 缺凭据放行缺陷）。
 *
 *   本夹具真 import index.js → apply(ctx) → 捕获 webServer.handler，走完整 preview/clear 路由，
 *   现场全在隔离 home，不碰真实缓存；mode=permanent 直接删临时目录里的东西。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c579-cred-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
delete process.env.BILI_WATCH_CACHE

// 整根旧缓存：带合法 version=1 标记 → clearable 里有一个 whole 项，删它会删掉整根。
const bw = path.join(home, 'bili-watch')
const realCache = path.join(bw, 'cache')
fs.mkdirSync(realCache, { recursive: true })
fs.writeFileSync(path.join(realCache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: '2026-10-27T04:39:01.743Z' }))
fs.writeFileSync(path.join(realCache, 'old-frame.jpg'), 'ORIGINAL-DATA')

const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
let captured = null
const baseCtx = {
  effect: (fn) => { fn(); return () => {} },
  webServer: { register: (r) => { captured = r; return () => {} } },
  commands: { register: () => {} },
  on: () => {},
  get: () => null,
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
  const prev = await post('/api/bili-watch/cache/legacy/preview', {})
  const clr = prev.json?.data?.clearable || []
  const item = clr.find((x) => x.name === 'cache') || clr[0]
  out.previewFound = Boolean(item && typeof item.id === 'string' && typeof item.confirmToken === 'string')
  if (!out.previewFound) throw new Error('NO_PREVIEW_ITEM:' + JSON.stringify(clr.map((x) => x.name)))

  const stillThere = () => fs.existsSync(path.join(realCache, 'old-frame.jpg'))
    && fs.readFileSync(path.join(realCache, 'old-frame.jpg'), 'utf8') === 'ORIGINAL-DATA'

  // 1) 缺 token：只传 {id}，必须拒绝、零删除、文件原样。
  const noTok = await post('/api/bili-watch/cache/legacy/clear', {
    confirmed: true, items: [{ id: item.id, name: item.name, kind: item.kind }], mode: 'permanent',
  })
  out.noTokenRejected = noTok.json?.ok === false && noTok.json?.data?.removed === 0
  out.noTokenWhy = String(noTok.json?.data?.skipped?.[0]?.why || noTok.json?.why || '')
  out.noTokenSaysMissing = out.noTokenWhy.includes('确认凭据') && out.noTokenWhy.includes('重新预览')
  out.noTokenKeptFile = stillThere()

  // 2) 错 token：必须是字符串但验不过 → 拒绝、零删除、文件原样。
  const wrongTok = await post('/api/bili-watch/cache/legacy/clear', {
    confirmed: true, items: [{ id: item.id, name: item.name, kind: item.kind, confirmToken: 'deadbeefdeadbeef' }], mode: 'permanent',
  })
  out.wrongTokenRejected = wrongTok.json?.ok === false && wrongTok.json?.data?.removed === 0
  out.wrongTokenWhy = String(wrongTok.json?.data?.skipped?.[0]?.why || wrongTok.json?.why || '')
  out.wrongTokenSaysChanged = out.wrongTokenWhy.includes('确认凭据用不了') && out.wrongTokenWhy.includes('重新预览')
  out.wrongTokenKeptFile = stillThere()

  // 3) 正确 token 正对照：必须真删，证明判据不是「一律拒绝」的空转。
  const okTok = await post('/api/bili-watch/cache/legacy/clear', {
    confirmed: true, items: [{ id: item.id, name: item.name, kind: item.kind, confirmToken: item.confirmToken }], mode: 'permanent',
  })
  out.correctTokenOk = okTok.json?.ok === true && okTok.json?.data?.removed > 0
  out.correctTokenDeleted = !stillThere()
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('C579_JSON=' + JSON.stringify(out))
  process.exit(0)
}
