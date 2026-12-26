/**
 * C566：旧缓存三路由真跑取证 —— 真 import index.js → apply(ctx) → 捕获 webServer.handler，
 * 走 POST /cache/legacy/preview（两步预览）与 /cache/legacy/clear（两步确认+按 id 真删）。
 * 断行为：预览清单带 id、第一步 needConfirm、第二步按 id 只删清单里的项、用户文件保留。
 * 现场全在隔离 home，不碰真实缓存；mode=permanent 直接删临时目录里的东西。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { itemId } from '../../lib/legacy-cache.mjs'
import { fakeCtx, withExtra } from './fake-ctx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

// 场景：no-opener = ctx 不声明 biliWatchOpenDir，模拟真宿主（Proxy 对未声明属性抛错）；
//   with-opener = 显式注入假 opener，保留 open 白名单测试。两个场景必须分进程
//   （index.js 的 claimRoute 是进程级单例，同进程 apply 第二次会被拒）。
const SCENE = process.argv[2] === 'with-opener' ? 'with-opener' : 'no-opener'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c566-routes-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
delete process.env.BILI_WATCH_CACHE

const bw = path.join(home, 'bili-watch')
const realCache = path.join(bw, 'cache')
fs.mkdirSync(realCache, { recursive: true })
fs.writeFileSync(path.join(realCache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: '2026-10-27T04:39:01.743Z' }))
fs.writeFileSync(path.join(realCache, 'old-frame.jpg'), 'OLD')
// 顶层 older 版本：BV 带真实 meta（bv+files+时间戳三者互证）→ bw 判 partial
fs.mkdirSync(path.join(bw, 'BV1a2b3c4d5e'), { recursive: true })
fs.writeFileSync(path.join(bw, 'BV1a2b3c4d5e', 'meta.json'), JSON.stringify({
  bv: 'BV1a2b3c4d5e', createdAt: '2026-10-27T04:39:01.743Z',
  files: [{ name: 'sub.txt', bytes: 100 }],
}))
fs.writeFileSync(path.join(bw, 'my-photos.txt'), 'USER-DATA')

const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
let captured = null
// 假 opener：只记录被请求打开的路径，绝不真起 explorer（避免弹窗），也是越权取证点。
const openedPaths = []
// 底层服务实现：声明集覆盖 apply 会读到的属性，但**故意不声明 biliWatchOpenDir**
// （no-opener 场景），让 Proxy 在 product 读它时抛错——复刻 cordis 真宿主的约束。
const baseCtx = {
  effect: (fn) => { fn(); return () => {} },
  webServer: { register: (r) => { captured = r; return () => {} } },
  commands: { register: () => {} },
  on: () => {},
  get: () => null,
  logger: { info() {}, warn() {}, error() {} },
}
const ctx = SCENE === 'with-opener'
  ? withExtra(fakeCtx({ base: baseCtx }), { biliWatchOpenDir: (p) => { openedPaths.push(p) } })
  : fakeCtx({ base: baseCtx })
// 关键：apply 本身不能抛。c007594 的 `typeof ctx.biliWatchOpenDir` 在 Proxy 下会抛，
//   导致整个插件没激活、一条路由都没注册；ce3c6ef 的 try/catch 才兜得住。
let applyThrew = null
try {
  mod.apply(ctx)
} catch (e) {
  applyThrew = String(e?.message || e)
}
if (applyThrew) throw new Error('APPLY_THREW:' + applyThrew)
if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')

async function post(urlPath, body) {
  const req = new EventEmitter()
  req.method = 'POST'
  req.url = urlPath
  // 写端点过同源闸：Host 回环 + Content-Type application/json（无 Origin 也放行）。
  req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
  req.socket = { remoteAddress: '127.0.0.1' }
  let code = null, raw = null
  const res = { writeHead(c) { code = c }, end(s) { raw = s } }
  const p = captured.handler(req, res)
  setImmediate(() => {
    req.emit('data', JSON.stringify(body))
    req.emit('end')
  })
  await p
  return { code, json: JSON.parse(raw) }
}

const out = {}
try {
  if (SCENE === 'no-opener') {
    // 关键场景：ctx 没有 opener 声明，Proxy 会在 product 读 ctx.biliWatchOpenDir 时抛错。
    //   apply 没抛（applyThrew=null）、路由注册成功 = try/catch 兜住了真宿主约束。
    out.scene = 'no-opener'
    out.applySurvivedProxy = applyThrew === null
    out.routeRegistered = typeof captured.handler === 'function'
    console.log('C566_ROUTES_JSON=' + JSON.stringify(out))
    fs.rmSync(tmp, { recursive: true, force: true })
    process.exit(0)
  }
  out.scene = 'with-opener'

  // 第一步：预览
  const prev = await post('/api/bili-watch/cache/legacy/preview', {})
  out.previewCode = prev.code
  const clr = prev.json?.data?.clearable || []
  out.clearableCount = clr.length
  out.clearableNames = clr.map((x) => x.name).sort()
  out.allHaveId = clr.every((x) => typeof x.id === 'string' && x.id.length > 0)
  out.idsUnique = new Set(clr.map((x) => x.id)).size === clr.length
  out.noteHasWarning = String(prev.json?.data?.note || '').includes('不等于')

  // 第一步（confirmed:false）已不存在 → 必须被拒，不回 needConfirm
  const step1 = await post('/api/bili-watch/cache/legacy/clear', {
    confirmed: false, items: clr.map((x) => ({ id: x.id, name: x.name, kind: x.kind })), mode: 'permanent',
  })
  out.step1Rejected = step1.json?.ok === false && step1.json?.data?.removed === 0
  out.step1NotNeedConfirm = step1.json?.data?.needConfirm !== true

  // 第二步真删：只删 BV 那一项（用 itemId 反查它的 id），cache 整根必须原样保留 → 验证按 id 独立、不串删
  const bvPath = path.join(bw, 'BV1a2b3c4d5e')
  const bvId = itemId(bvPath)
  const bvItem = clr.find((x) => x.id === bvId)
  out.bvItemFound = Boolean(bvItem)
  const step2 = await post('/api/bili-watch/cache/legacy/clear', {
    confirmed: true,
    items: [{ id: bvId, name: bvItem?.name || 'BV1a2b3c4d5e', kind: bvItem?.kind || 'partial', confirmToken: bvItem?.confirmToken }],
    mode: 'permanent',
  })
  out.step2Ok = step2.json?.ok === true
  out.step2Removed = step2.json?.data?.removed
  out.bvDeleted = !fs.existsSync(bvPath)
  out.otherWholeStillExists = fs.existsSync(realCache) && fs.existsSync(path.join(realCache, 'old-frame.jpg'))
  out.userFileKept = fs.existsSync(path.join(bw, 'my-photos.txt')) && fs.readFileSync(path.join(bw, 'my-photos.txt'), 'utf8') === 'USER-DATA'

  // ghost id 不删：全变化应被拒
  const ghost = await post('/api/bili-watch/cache/legacy/clear', {
    confirmed: true,
    items: [{ id: 'deadbeefdeadbeef', name: 'ghost', kind: 'whole' }],
    mode: 'permanent',
  })
  out.ghostRejected = ghost.json?.ok === false && ghost.json?.data?.removed === 0

  // 第三条路由 /cache/open：白名单只收 current 与 candidate:N，其余一律 400 且**不调 opener**。
  //   假 opener 记录每次调用；越权请求必须 number 不变、code===400，才是「没打开任意路径」的硬证据。
  const openCurrent = await post('/api/bili-watch/cache/open', { which: 'current' })
  out.openCurrentOk = openCurrent.code === 200 && Boolean(openCurrent.json?.data?.opened) && openedPaths.length === 1
  const openCand = await post('/api/bili-watch/cache/open', { which: 'candidate:0' })
  out.openCandidateOk = openCand.code === 200 && Boolean(openCand.json?.data?.opened) && openedPaths.length === 2
  const nBefore = openedPaths.length
  const openTrav = await post('/api/bili-watch/cache/open', { which: '../..' })
  out.openTraversalRejected = openTrav.code === 400 && openTrav.json?.ok === false && openedPaths.length === nBefore
  const openOob = await post('/api/bili-watch/cache/open', { which: 'candidate:99' })
  out.openOobRejected = openOob.code === 400 && openOob.json?.ok === false && openedPaths.length === nBefore
  out.openedCount = openedPaths.length
  console.log('C566_ROUTES_JSON=' + JSON.stringify(out))
} catch (e) {
  console.log('C566_ROUTES_JSON=' + JSON.stringify({ ...out, fatal: String(e?.stack || e) }))
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
  process.exit(0)
}
