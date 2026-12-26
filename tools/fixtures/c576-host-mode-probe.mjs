/**
 * C576（2026-12-04 P0 回归 + 1401 结构收敛）：真起宿主路由，锁三件事——
 *   ① recycle 配置下预览签发的确认凭据能被 recycle 校验通过（两端 mode 一致，不回归 P0）；
 *   ② confirmed:false 第一步分支已不存在（第一步只有 preview 一个入口）；
 *   ③ 协议只认 items，confirmItems 传了必须被拒（不静默走别名）。
 *
 * P0 复盘：modeOfLegacy() 曾把整份配置对象传给 normalizeDeleteMode → 恒落 permanent，
 *   于是预览签 permanent 的 confirmToken，clear 路由按前端传来的 'recycle' 校验 →
 *   全部判 stale → 用户永远清不掉旧缓存。lib 层（C572）全对，坏在宿主接线。
 *
 * 与旧版的区别：旧版只走到 confirmed:false 的 needConfirm 分支（那个分支已被删），
 *   本版走 confirmed:true 真删路径——confirmItems 被拒、confirmed:false 被拒，
 *   最后用 items + 真 token + mode:'recycle' 真调 clear()，验 removed/mode/recycled。
 *   改回 bug（预览签 permanent）时，带 mode:'recycle' 校验必失败 → removed=0/stale=all → 转红。
 *
 * 现场全在隔离 home/deps，删的是夹具自建的临时文件（送系统回收站，符合"只在自建目录删除"）；
 *   ctx 用 fakeCtx 模拟 cordis Proxy 约束。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c576-hostmode-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
delete process.env.BILI_WATCH_CACHE

// 关键配置：删除方式明确设为 recycle。P0 就在这条配置下触发。
fs.writeFileSync(path.join(deps, 'cache-config.json'), JSON.stringify({ deleteMode: 'recycle' }))

// 一棵带合法标记的整根旧缓存（旧根固定位置 home/bili-watch/cache）
const bw = path.join(home, 'bili-watch')
const cache = path.join(bw, 'cache')
fs.mkdirSync(cache, { recursive: true })
fs.writeFileSync(path.join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: '2026-10-27T04:39:01.743Z' }))
fs.writeFileSync(path.join(cache, 'old-frame.jpg'), 'OLD-FRAME')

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
// 注入回收站探针：判据造的临时目录绝不能落进用户系统回收站。
//   probe 由 lib/legacy-cache.mjs 透传给 deletePaths，recycled 数照样由探针返回，断言强度不变。
let recycleCalls = 0
const recycleProbe = {
  binCount: () => ({ ok: true, count: 0, size: 0 }),
  capacityMB: () => 1024,
  // 模拟回收站成功：记调用次数 + 让文件从原位置消失（等价真实 recycleOne 的效果，
  //   但不碰系统回收站）。deletePaths 只信 probe 的返回值，不会自己 rmSync。
  recycle: (p) => { recycleCalls += 1; try { fs.rmSync(p, { recursive: true, force: true }) } catch {}; return { ok: true } },
}
const ctx = fakeCtx({ base: { ...baseCtx, biliWatchRecycleProbe: recycleProbe } })
let applyThrew = null
try { mod.apply(ctx) } catch (e) { applyThrew = String(e?.message || e) }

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

const out = { scene: 'recycle-真删', applySurvivedProxy: applyThrew === null }
try {
  if (applyThrew) throw new Error('APPLY_THREW:' + applyThrew)
  if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')

  // 预览：这一步会按 modeOfLegacy() 签发 confirmToken
  const prev = await post('/api/bili-watch/cache/legacy/preview', {})
  out.previewCode = prev.code
  const clr = prev.json?.data?.clearable || []
  out.clearableCount = clr.length
  out.tokenIssued = clr.length > 0 && clr.every((x) => typeof x.confirmToken === 'string' && x.confirmToken.length > 0)

  // 结构守门①：confirmed:false 第一步分支必须被拒（不是 needConfirm——这条路不存在了）
  const step1 = await post('/api/bili-watch/cache/legacy/clear', {
    confirmed: false,
    items: clr.map((x) => ({ id: x.id, name: x.name, kind: x.kind, confirmToken: x.confirmToken })),
    mode: 'recycle',
  })
  out.step1Rejected = step1.json?.ok === false && step1.json?.data?.removed === 0
  out.step1NotNeedConfirm = step1.json?.data?.needConfirm !== true

  // 结构守门②：confirmItems 别名必须被拒（协议只认 items）
  const alias = await post('/api/bili-watch/cache/legacy/clear', {
    confirmed: true, items: [], confirmItems: clr.map((x) => ({ id: x.id })), mode: 'recycle',
  })
  // 必须看拒绝原因：删掉别名守门后，空 items 也会被「清单缺失」拒掉，
  //   只有 why 明确点名 confirmItems 才证明「传了废弃字段被专门拒绝、没静默走别名」。
  out.aliasWhy = String(alias.json?.why || '')
  out.aliasRejected = alias.json?.ok === false && alias.json?.data?.removed === 0
    && /confirmItems/.test(out.aliasWhy)

  // 真删：items + 真 token + mode:'recycle'，走 confirmed:true 真执行路径。
  const items = clr.map((x) => ({ id: x.id, name: x.name, kind: x.kind, confirmToken: x.confirmToken }))
  const done = await post('/api/bili-watch/cache/legacy/clear', {
    confirmed: true, items, mode: 'recycle',
  })
  out.doneOk = done.json?.ok === true
  out.doneRemoved = done.json?.data?.removed
  out.doneMode = done.json?.data?.mode
  out.doneRecycled = Array.isArray(done.json?.data?.recycled) ? done.json.data.recycled.length : -1
  out.cacheGone = !fs.existsSync(cache)
  // 回收站隔离证据：真删走的是注入的 stub probe。clear() 把整根展开成具体文件后逐个调用，
  //   所以调用数按「文件数」而非「清单条目数」计。只要 probe 确实被调用（>0）且回执里
  //   recycled 条数 == 调用数，就证明删除走的是探针、没碰系统回收站。
  out.recycleCalls = recycleCalls
  out.usedStub = recycleCalls > 0 && out.doneRecycled === recycleCalls
  // 核心断言：recycle 配置下预览 token 被 recycle 校验通过 → 全删、零 stale、mode 两端一致、走回收站。
  out.cleanRun = out.clearableCount > 0 && out.tokenIssued
    && out.step1Rejected === true && out.step1NotNeedConfirm === true
    && out.aliasRejected === true
    && out.doneOk === true && out.doneRemoved === out.clearableCount
    && out.doneMode === 'recycle' && out.doneRecycled > 0
    && out.cacheGone === true && out.usedStub === true
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log('C576_JSON=' + JSON.stringify(out))
