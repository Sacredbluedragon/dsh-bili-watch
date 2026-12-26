/**
 * 面板首批收尾：两处凭证清除后三入口离线请求边界验证（2026-12-23）
 *
 * 验证链：
 *   1) 隔离临时根中在 shared / legacy 两处写入合成凭证；
 *   2) 先跑一次 sub / text / sheet 默认入口作“有凭证”对照（拦截 global fetch，只记录
 *      请求路径与是否带登录 Cookie，不保存请求头原文）；
 *   3) 走 index.js 真实 /api/bili-watch/delete（targets=[credential], confirmed:true）
 *      清除两处，回读 /status（内部 resolveCredPath→adoptLegacyCred 迁移检查）；
 *   4) 清除后重跑 sub / text / sheet 默认入口，检查每条链路确实发起请求、是否附带登录信息、
 *      两处文件是否重现，并在末尾再刷新一次 /status。
 *
 * 隔离：DSH_HOME / BILI_WATCH_DEPS / BILI_WATCH_PROJ / BILI_WATCH_CACHE 全指 mkdtemp；
 * 子进程 PATH 为空目录、BILI_WATCH_FFMPEG 指向不存在文件，CLI 只启动真实 look.mjs
 * （不传显式 --cred），凭据选择逻辑全部由产品代码自行执行。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const BV = 'BV1xx411c7mD'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-three-entry-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
const proj = path.join(tmp, 'proj')
const emptyBin = path.join(tmp, 'empty-bin')
const cacheBefore = path.join(tmp, 'cache-before')
const cacheAfter = path.join(tmp, 'cache-after')
for (const d of [home, deps, proj, emptyBin, cacheBefore, cacheAfter]) fs.mkdirSync(d, { recursive: true })

process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
process.env.BILI_WATCH_PROJ = proj
delete process.env.BILI_WATCH_CACHE
process.env.BILI_WATCH_FFMPEG = path.join(emptyBin, 'no-ffmpeg')

const sharedCred = path.join(home, 'bili-watch', 'credential.json')
const legacyCred = path.join(deps, 'credential.json')
const PRELOAD = path.join(tmp, 'offline-fetch-preload.mjs')
const PRELOAD_SRC = [
  "import fs from 'node:fs'",
  'const LOG = process.env.PROBE_FETCH_LOG',
  'const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", ...extra } })',
  'const record = (u, headers) => {',
  '  const cookie = String((headers && (headers.Cookie || headers.cookie)) || "")',
  '  const hasLogin = /(?:^|;\\s*)SESSDATA=/.test(cookie) || /(?:^|;\\s*)bili_jct=/.test(cookie)',
  '  const cookieClass = hasLogin ? "login" : (cookie.trim() ? "anon" : "none")',
  '  let pathname = "invalid"',
  '  try { pathname = new URL(u).pathname } catch {}',
  '  fs.appendFileSync(LOG, JSON.stringify({ path: pathname, hasLogin, cookieClass }) + "\\n")',
  '  return { pathname, hasLogin, cookieClass }',
  '}',
  'globalThis.fetch = async (input, init = {}) => {',
  '  const u = typeof input === "string" ? input : (input && input.url) || String(input)',
  '  const r = record(u, init && init.headers)',
  '  if (r.pathname === "/x/web-interface/view") return json({ code: 0, data: { aid: 100, bvid: "BV1xx411c7mD", pages: [{ cid: 200, duration: 60, page: 1, part: "P1" }], title: "离线测试", owner: { name: "up", mid: 1 }, duration: 60, stat: { view: 1, reply: 0 }, desc: "" } })',
  '  if (r.pathname === "/x/web-interface/nav") return json({ code: 0, data: { isLogin: r.hasLogin, wbi_img: { img_url: "https://i0.hdslb.com/bfs/wbi/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png", sub_url: "https://i0.hdslb.com/bfs/wbi/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png" } } })',
  '  if (r.pathname === "/x/player/wbi/v2") {',
  '    if (!r.hasLogin) return json({ code: -101, message: "账号未登录" })',
  '    return json({ code: 0, data: { subtitle: { subtitles: [{ lan: "zh-CN", subtitle_url: "//mock.invalid/subtitle.json" }] } } })',
  '  }',
  '  if (r.pathname === "/subtitle.json") return json({ body: [{ from: 0, to: 2, content: "离线模拟字幕" }] })',
  '  if (r.pathname === "/x/player/playurl") return json({ code: 0, data: { durl: [{ url: "https://mock.invalid/video.mp4" }] } })',
  '  if (r.pathname === "/video.mp4") return new Response(new Uint8Array(2048), { status: 200, headers: { "content-type": "video/mp4", "content-length": "2048" } })',
  '  return json({ code: -999, message: "unexpected-mock-path" })',
  '}',
].join('\n')
fs.writeFileSync(PRELOAD, PRELOAD_SRC, 'utf8')

function makeSyntheticCred() {
  return {
    sessdata: crypto.randomBytes(12).toString('hex'),
    bili_jct: crypto.randomBytes(12).toString('hex'),
    buvid3: crypto.randomBytes(12).toString('hex'),
    buvid4: crypto.randomBytes(12).toString('hex'),
    updatedAt: '2026-01-01T00:00:00Z',
  }
}
function writeJson(p, v) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, JSON.stringify(v), { encoding: 'utf8', mode: 0o600 })
}
function fileState() {
  return { shared: fs.existsSync(sharedCred), legacy: fs.existsSync(legacyCred) }
}

// ── 起真 index.js 路由（与 panel-real-response-e2e-probe 同形，但只用到后端的 status/delete）──
const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
let captured = null
const ctx = fakeCtx({ base: {
  effect: (fn) => { fn(); return () => {} },
  webServer: { register: (r) => { captured = r; return () => {} } },
  commands: { register: () => {} }, on: () => {}, get: () => null,
  logger: { info() {}, warn() {}, error() {} },
} })
try { mod.apply(ctx) } catch (e) { throw new Error('APPLY_THREW:' + String(e?.stack || e)) }
try { delete mod.apply } catch {}
if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')

async function post(urlPath, body) {
  const req = new EventEmitter()
  req.method = urlPath.includes('/status') ? 'GET' : 'POST'
  req.url = urlPath
  req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
  req.socket = { remoteAddress: '127.0.0.1' }
  let code = null, raw = null
  const res = { writeHead(c) { code = c }, end(s) { raw = s } }
  const p = captured.handler(req, res)
  if (req.method === 'POST') setImmediate(() => { req.emit('data', JSON.stringify(body ?? {})); req.emit('end') })
  await p
  return { code, json: raw ? JSON.parse(raw) : null }
}
const status = () => post('/api/bili-watch/status')
const del = (body) => post('/api/bili-watch/delete', body)
const credRow = (st) => (st.json?.data?.deps || []).find((r) => r.id === 'credential') || null
function backendSummary(st) {
  const row = credRow(st)
  return {
    http: st.code,
    state: row ? (row.credentialResidue?.present ? 'residue-present' : 'residue-absent') : 'row-missing',
    residuePresent: row?.credentialResidue?.present === true,
    locations: (row?.credentialResidue?.locations || []).map((l) => ({ id: l.id, exists: l.exists === true, state: l.state })),
  }
}

// ── 三入口离线运行（真实 look.mjs 子进程，只拦截 fetch，不直接指定匿名/凭证）──
function runEntry(cmd, phase, cacheDir) {
  const log = path.join(tmp, `${phase}-${cmd}.ndjson`)
  fs.writeFileSync(log, '')
  const env = {
    PATH: emptyBin,
    SystemRoot: process.env.SystemRoot || 'C:\\Windows',
    COMSPEC: process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe',
    PATHEXT: process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM',
    TEMP: tmp, TMP: tmp,
    HOME: home, USERPROFILE: home,
    DSH_HOME: home,
    BILI_WATCH_DEPS: deps,
    BILI_WATCH_PROJ: proj,
    BILI_WATCH_CACHE: cacheDir,
    BILI_WATCH_FFMPEG: path.join(emptyBin, 'no-ffmpeg'),
    PROBE_FETCH_LOG: log,
  }
  const args = ['--import', pathToFileURL(PRELOAD).href, path.join('tools', 'look.mjs'), cmd, BV]
  const r = spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: 'utf8', timeout: 45000, windowsHide: true })
  const calls = fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
  return {
    cmd,
    rc: r.status,
    timedOut: Boolean(r.error && r.error.code === 'ETIMEDOUT'),
    callCount: calls.length,
    calls,
    hasLoginCall: calls.some((c) => c.hasLogin === true),
    filesAfter: fileState(),
  }
}

const result = { syntheticCredentials: true, network: 'global fetch intercepted in preload; all URLs offline', credentialValues: 'omitted' }

// 1) 两处合成凭证就位
const synth = makeSyntheticCred()
writeJson(sharedCred, synth)
writeJson(legacyCred, synth)
result.initialFiles = fileState()

// 2) 清除前对照 + 清除前状态（/status 会跑 credState→resolveCredPath→adoptLegacyCred 迁移检查）
result.beforeClearStatus = backendSummary(await status())
result.beforeClear = {
  sub: runEntry('sub', 'before', cacheBefore),
  text: runEntry('text', 'before', cacheBefore),
  sheet: runEntry('sheet', 'before', cacheBefore),
}
result.filesAfterBeforeControls = fileState()

// 3) 实际确认删除路径清除两处凭证
const cleared = await del({ targets: ['credential'], confirmed: true })
const cRes = cleared.json?.data?.results?.find((r) => r.id === 'credential')
result.clear = {
  http: cleared.code,
  topStatus: cleared.json?.data?.status,
  resultStatus: cRes?.status,
  resultOk: cRes?.ok === true,
  locations: (cRes?.locations || []).map((l) => ({ id: l.id, state: l.state, existedBefore: l.existedBefore === true })),
  remaining: Array.isArray(cRes?.remaining) ? cRes.remaining.length : null,
}
result.filesAfterClear = fileState()

// 4) 刷新、重读（/status 内部再次走正常迁移检查）
result.refreshAfterClear = backendSummary(await status())
result.filesAfterRefresh = fileState()

// 5) 清除后重跑三入口默认命令
result.afterClear = {
  sub: runEntry('sub', 'after', cacheAfter),
  text: runEntry('text', 'after', cacheAfter),
  sheet: runEntry('sheet', 'after', cacheAfter),
}
result.filesAfterAfterControls = fileState()

// 6) 收尾再刷新一次状态，确认旧副本没有被任何入口重新迁回
result.finalRefresh = backendSummary(await status())
result.finalFiles = fileState()

// ── 断言（产品行为层面；全部基于实际响应/调用日志/文件状态）──
const failures = []
const must = (cond, msg) => { if (!cond) failures.push(msg) }
must(result.initialFiles.shared && result.initialFiles.legacy, '初始两处文件应存在')
must(result.beforeClearStatus.residuePresent === true, '清除前 /status 应显示凭证残留')
must(result.beforeClear.sub.hasLoginCall === true, '清除前 sub 应带登录信息发起请求')
must(result.beforeClear.text.hasLoginCall === true, '清除前 text 应带登录信息发起请求')
must(result.beforeClear.sheet.callCount > 0, '清除前 sheet 应确实发起请求')
must(result.clear.resultStatus === 'deleted', '确认删除应返回 credential deleted')
must(result.filesAfterClear.shared === false && result.filesAfterClear.legacy === false, '清除后两处文件应不存在')
must(result.refreshAfterClear.residuePresent === false, '清除后刷新 /status 应显示无残留')
must(result.afterClear.sub.callCount > 0, '清除后 sub 应确实发起请求')
must(result.afterClear.text.callCount > 0, '清除后 text 应确实发起请求')
must(result.afterClear.sheet.callCount > 0, '清除后 sheet 应确实发起请求')
must(result.afterClear.sub.hasLoginCall === false, '清除后 sub 不应附带登录信息')
must(result.afterClear.text.hasLoginCall === false, '清除后 text 不应附带登录信息')
must(result.afterClear.sheet.hasLoginCall === false, '清除后 sheet 不应附带登录信息')
must(result.finalFiles.shared === false && result.finalFiles.legacy === false, '重跑后两处文件不应重现')
must(result.finalRefresh.residuePresent === false, '收尾刷新仍应无凭证残留')

result.failures = failures
console.log(JSON.stringify(result, null, 2))
if (failures.length) process.exitCode = 1

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
