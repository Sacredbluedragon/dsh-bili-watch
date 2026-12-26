/**
  * C624-B：按单元/批次清理面板两条路由的真 E2E——起 index.js 路由、造 gen 单元、
  *   走 /gen/preview → /gen/clear(confirmed) → 读回磁盘。补 C624-A 只验前端字面量的缺口。
  *
  *   C624（退单返修）：请求体一律不传 deleteMode，缓存配置写 recycle——复现「面板当前
  *   删除方式是 recycle 但请求没带」的真实场景。断言确认前回执与执行回执的 mode 都是
  *   recycle；末尾在另一单元上把配置改成非法值，断言 400 停手且文件一个不动。
  * stdout 一行纯 JSON。
  */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'
import { genFramePath, writeGenAsr, writeGenFrame } from './gen-clean-sample.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c624-route-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
delete process.env.BILI_WATCH_CACHE

const out = {}
const put = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body) }
try {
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
  mod.apply(ctx) // apply 开头幂等建根；真根在 BILI_WATCH_CACHE 下的 hash 子目录。
  if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')

  // 用宿主自己建的真正缓存根造一个 gen 单元（ASR + 两个帧批次），不手造标记。
  const { cacheDir } = await import(pathToFileURL(path.join(ROOT, 'lib/cache-path.mjs')).href)
  const cache = cacheDir()
  // 缓存配置写在 deps 下——从宿主自己的快照取路径，不手拼（rebindDeps 会改 DEPS）。
  const cfgPath = mod.depsPathSnapshot().cacheCfg
  const writeCfg = (mode) => put(cfgPath, JSON.stringify({ deleteMode: mode }))
  writeCfg('recycle')

  const mkUnit = (id) => {
    const u = path.join(cache, '_tasks', id)
    writeGenAsr(u)
    writeGenFrame(u, 2, 'J2')
    writeGenFrame(u, 5, 'J5')
    return u
  }
  const u = mkUnit('gen-abc1234567')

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

  // ① 面板 jpost('/cache/gen/preview', {})。
  const pv = await post('/api/bili-watch/cache/gen/preview', {})
  out.previewOk = pv.code === 200 && pv.json?.ok === true
  out.previewCount = pv.json?.data?.count ?? -1
  out.previewFiles = pv.json?.data?.files ?? -1
  out.entryScopes = Array.isArray(pv.json?.data?.entries)
    ? pv.json.data.entries.map((e) => e.scope).sort().join(',') : ''
  const tokens = Array.isArray(pv.json?.data?.tokens) ? pv.json.data.tokens : []
  out.tokenCount = tokens.length

  // ② 第一次 clear 不带 confirmed → needConfirm，零删除，回执 mode 取配置里的 recycle。
  const pre = await post('/api/bili-watch/cache/gen/clear', { tokens })
  out.needConfirm = pre.json?.data?.needConfirm === true
  out.noDeleteOnPreview = fs.existsSync(genFramePath(u, 2))
  out.needConfirmModeRecycle = pre.json?.data?.mode === 'recycle'

  // ③ 第二次 confirmed=true → 真删；请求仍不传 deleteMode，mode 只能来自配置。
  const cl = await post('/api/bili-watch/cache/gen/clear', { tokens, confirmed: true })
  out.clearOk = cl.json?.ok === true
  out.clearRemoved = cl.json?.data?.removed ?? -1
  out.clearFailed = Array.isArray(cl.json?.data?.failed) ? cl.json.data.failed.length : -1
  out.execModeRecycle = cl.json?.data?.mode === 'recycle'
  out.diskAllGone = [
    path.join(u, 'gen-abc1234567-small-e6550101.txt'),
    genFramePath(u, 2),
    genFramePath(u, 5),
  ].every((p) => !fs.existsSync(p))
  // ④ 删完再预览 → 0 项。
  const pv2 = await post('/api/bili-watch/cache/gen/preview', {})
  out.afterCount = pv2.json?.data?.count ?? -1

  // ⑤ 请求体非法值不抹配置：配置 recycle，请求显式传 deleteMode:'bogus'。
  //   必须落回配置的 recycle（不是 normalizeDeleteMode('bogus') 的 permanent），文件照常删。
  writeCfg('recycle')
  const u2 = mkUnit('gen-bad1234567')
  const pvBadOnce = await post('/api/bili-watch/cache/gen/preview', {})
  const toks2 = Array.isArray(pvBadOnce.json?.data?.tokens) ? pvBadOnce.json.data.tokens : []
  const badOnce = await post('/api/bili-watch/cache/gen/clear', { tokens: toks2, confirmed: true, deleteMode: 'bogus' })
  out.badOnceModeRecycle = badOnce.json?.data?.mode === 'recycle'
  out.badOnceRemoved = badOnce.json?.data?.removed ?? -1

  // ⑥ 非法值分支：另造一个单元，配置写 deleteMode:'bogus'，请求不传 mode。
  //   必须 400 停手（ok:false、why 点名无法识别），单元文件一个不动。
  const u3 = mkUnit('gen-def7654321')
  writeCfg('bogus')
  const pv3 = await post('/api/bili-watch/cache/gen/preview', {})
  const tokens2 = Array.isArray(pv3.json?.data?.tokens) && pv3.json.data.tokens.length
    ? pv3.json.data.tokens
    : tokens // 预览若因配置非法被挡，沿用第一组 token 也能触发 clear 的取法检查。
  const bad = await post('/api/bili-watch/cache/gen/clear', { tokens: tokens2, confirmed: true })
  out.badCfgCode400 = bad.code === 400 && bad.json?.ok === false
  out.badCfgWhyNamed = /无法识别|无法确认|读取\/解析失败/.test(String(bad.json?.why || ''))
  out.badCfgFileKept = [
    path.join(u3, 'gen-def7654321-small-e6550101.txt'),
    genFramePath(u3, 2),
    genFramePath(u3, 5),
  ].every((p) => fs.existsSync(p))
} catch (e) {
  out.error = String((e && e.stack) || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
process.stdout.write('C624_ROUTE_JSON=' + JSON.stringify(out) + '\n')
