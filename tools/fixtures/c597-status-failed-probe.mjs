// C597：/status 降级边界——缓存子系统失败不拖垮聚合接口。
//   真起 index.js apply(ctx) → 真调 GET /api/bili-watch/status 的 route.handler。
//   场景由 C597_SCENE 决定（failed=双失败现场，normal=干净正常根），同一夹具跑两次。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX_URL = pathToFileURL(join(ROOT, 'index.js')).href
const scene = process.env.C597_SCENE === 'normal' ? 'normal' : 'failed'
const tmp = mkdtempSync(join(tmpdir(), 'c597-'))
const home = join(tmp, 'home')
const deps = join(tmp, 'deps')
mkdirSync(home, { recursive: true })
mkdirSync(deps, { recursive: true })
if (scene === 'failed') {
  // 真写盘失败现场：首选落点的父级是普通文件（mkdir 必抛 ENOTDIR），
  //   默认缓存根又被非空无标记目录占用（前置检查拒绝接管）→ 双失败，
  //   diagnostic 里留下原始 ENOTDIR，供 P2-2① 断「原始异常真被 /status 带出」。
  const blocker = join(tmp, 'blocker')
  writeFileSync(blocker, 'x')
  process.env.BILI_WATCH_CACHE = join(blocker, 'child', 'bili_watch_71675f71')
  const defRoot = join(home, 'bili-watch', 'bili_watch_71675f71')
  mkdirSync(defRoot, { recursive: true })
  writeFileSync(join(defRoot, 'user-photo.jpg'), 'PHOTO')
}

// 必须在 import 前设好 env：cache-path 的默认根/legacyHome 读 DSH_HOME。
// failed 场景要用 BILI_WATCH_CACHE 造首选落点，只在 normal 场景清掉它。
if (scene === 'normal') delete process.env.BILI_WATCH_CACHE
process.env.DSH_HOME = home
const out = { scene }
try {
  const regs = []
  const mkCtx = () => ({
    logger: { info() {}, warn() {}, error() {} },
    commands: { register() {} },
    on() {},
    get() { return { register() {} } },
    effect(fn) { return fn() },
    webServer: { register(rt) { regs.push(rt); return () => {} } },
  })
  const mod = await import(IDX_URL)
  mod.apply(mkCtx())
  const route = regs[0]
  if (!route) out.err = '没找到 route'
  else {
    const req = { method: 'GET', url: '/api/bili-watch/status', headers: { host: '127.0.0.1:1' }, socket: { remoteAddress: '127.0.0.1' }, on() { return this } }
    let code = null, body = ''
    const res = { writeHead(c) { code = c; return this }, setHeader() { return this }, end(b) { body = String(b || ''); return this }, write() { return this } }
    await route.handler(req, res)
    let j = null
    try { j = JSON.parse(body) } catch {}
    const d = j?.data || {}
    out.httpCode = code
    out.ok = j?.ok
    out.initFailed = d.cache?.initFailed
    out.cacheWhy = d.cache?.why || ''
    out.cacheError = d.cache?.error || ''
    out.cacheBytes = d.cache?.bytes
    // P2-2①：原始异常必须真被 /status 带在 cache.diagnostic（面板不渲染）。
    out.cacheDiagnostic = Array.isArray(d.cache?.diagnostic) ? d.cache.diagnostic : null
    out.diagHasRaw = (d.cache?.diagnostic || []).some((x) => /ENOTDIR|EEXIST|EACCES|ENOENT|permission denied/i.test(String(x?.raw || '')))
    out.lastAutoCleanState = d.cache?.lastAutoClean?.skipReason?.state || ''
    out.warnings = Array.isArray(d.warnings) ? d.warnings : []
    out.warnHasFailed = out.warnings.some((w) => String(w).includes('初始化失败') || String(w).includes('不使用缓存目录'))
    // 其它子系统字段齐全（证明没被 cache 失败拖垮）
    out.hasVersion = typeof d.version === 'string' && d.version.length > 0
    out.hasCredential = d.credential && typeof d.credential === 'object'
    out.hasDeps = Array.isArray(d.deps)
    out.hasLegacyCache = d.legacyCache && typeof d.legacyCache === 'object'
  }
} catch (e) {
  out.err = String(e?.stack || e)
}
rmSync(tmp, { recursive: true, force: true })
process.stdout.write(JSON.stringify(out))
