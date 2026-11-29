// C543 任务 E：隔离宿主真发 HTTP POST 点击「检查登录状态」——走 index.js 正式注册的
//   route.handler，真起 http server 绑 127.0.0.1，受控 preload 覆盖 nav 应答，
//   临时 DSH_HOME + 预建 BILI_WATCH_DEPS（不重启用户宿主、不碰真凭证、不 login）。
//   记录：POST /login/check 前后 /status 里凭证行的文本、检查中态、结果态全过程。
// 本脚本由父夹具用 spawnSync + NODE_OPTIONS=--import <preload> 启动（preload 受控 nav）。
// stdout 只打一行 LIVEHOST_JSON=；不写任何产品/凭证文件。
import http from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const ROOT = join(import.meta.dirname, '..', '..')
const MODE = process.env.LIVEHOST_MODE || 'boolTrue'
const dir = mkdtempSync(join(tmpdir(), 'bw-livehost-'))
const home = join(dir, 'home')
const deps = join(dir, 'deps')
const cache = join(dir, 'cache')
mkdirSync(join(home, 'bili-watch'), { recursive: true })
mkdirSync(deps, { recursive: true })
mkdirSync(cache, { recursive: true })
// 合成凭证（非真实内容），让 readCred 成功、走 nav 请求。
writeFileSync(join(home, 'bili-watch', 'credential.json'), JSON.stringify({ sessdata: 'S', bili_jct: 'J', buvid3: '3', buvid4: '4' }))
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
process.env.BILI_WATCH_PROJ = deps
process.env.BILI_WATCH_CACHE = cache

const out = { fatal: null, mode: MODE, statusBefore: null, statusAfter: null, checkResp: null, httpCode: null, logs: [] }
let route = null
const ctx = {
  logger: {
    warn: (s) => out.logs.push(String(s)),
    info: (s) => out.logs.push(String(s)),
    error: (s) => out.logs.push(String(s)),
  },
  commands: { register() {} },
  on() {},
  get() { return { register() {} } },
  effect(fn) { return fn() },
  webServer: { register(rt) { route = rt; return () => {} } },
}

try {
  const mod = await import(pathToFileURL(join(ROOT, 'index.js')).href)
  mod.apply(ctx)
  if (!route) throw new Error('NO_ROUTE：正式注册路由没拿到')

  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', async () => {
      const acc = { code: 200, body: '' }
      const fakeRes = {
        writeHead(n) { acc.code = n; return this },
        setHeader() { return this },
        write() { return this },
        end(b) { acc.body = String(b) },
      }
      try { await route.handler(req, fakeRes) }
      catch (e) { acc.code = 500; acc.body = JSON.stringify({ ok: false, why: String(e?.message || e) }) }
      res.writeHead(acc.code, { 'content-type': 'application/json; charset=utf-8' })
      res.end(acc.body)
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}/api/bili-watch`

  const credRowOf = (data) => (data?.data?.deps || []).find((d) => d.id === 'credential') || null
  const statusGet = async () => {
    const r = await fetch(base + '/status', { headers: { Host: '127.0.0.1' } })
    return { code: r.status, data: await r.json().catch(() => null) }
  }
  // ① 检查前：凭证行本地状态（detail 应是本地字段齐，不含检查结果）。
  const before = await statusGet()
  out.statusBefore = { code: before.code, cred: credRowOf(before.data) }

  // ② 真发 POST /login/check（带 Origin/Content-Type 走同源闸）。
  const post = await fetch(base + '/login/check', {
    method: 'POST',
    headers: { Host: '127.0.0.1', Origin: 'http://127.0.0.1', 'content-type': 'application/json' },
    body: '{}',
  })
  out.httpCode = post.status
  out.checkResp = await post.json().catch(() => null)

  // ③ 检查后：再读 /status，记录凭证行（注意 /status 不含前端本地 loginCheck 态，
  //    该项由 client.js 组件本地 state 维护；这里记录服务端可见的凭证行文本与按钮入口）。
  const after = await statusGet()
  out.statusAfter = { code: after.code, cred: credRowOf(after.data) }
  server.close()
} catch (e) {
  out.fatal = String(e?.stack || e)
}
console.log('LIVEHOST_JSON=' + JSON.stringify(out))
// bootCache 里的 scheduleDepsMigration 挂了 3 秒定时器，server.close 后仍会 hold 事件循环；
// 取证已完成，强制退出，不留悬挂进程。
process.exit(0)
