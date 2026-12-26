/**
 * C560 面板 /status 真跑取证：验「你配的目录不是专用根、实际写入专用名子目录、原目录保留」
 * 这条事实提示随配置末段真假而变——不是只 grep index.js 的文案。
 *
 * 用法：node c560-status-probe.mjs <old|new>
 *   old：BILI_WATCH_CACHE 指向非专用名目录（末段 cache）→ 应有提示，且实际写入其专用名子目录
 *   new：不配缓存、隔离 DSH_HOME → 默认专用名根 → 应无提示
 *
 * 真 import index.js → mod.apply(ctx) → 捕获 webServer.register → GET /api/bili-watch/status。
 * cacheDir 是模块单例，两个场景必须分两个子进程跑（由 verify.mjs 顶层包装各起一次）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const scene = process.argv[2]
if (scene !== 'old' && scene !== 'new') throw new Error('需要 old|new 参数')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `c560-status-${scene}-`))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
delete process.env.BILI_WATCH_CACHE
let want = ''
if (scene === 'old') {
  const oldRoot = path.join(home, 'bili-watch', 'cache')
  fs.mkdirSync(oldRoot, { recursive: true })
  fs.writeFileSync(path.join(oldRoot, 'user-file.txt'), 'keep-me')
  process.env.BILI_WATCH_CACHE = oldRoot
  want = oldRoot
}

const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
let captured = null
const ctx = {
  effect: (fn) => { fn(); return () => {} },
  webServer: { register: (r) => { captured = r; return () => {} } },
  commands: { register: () => {} },
  on: () => {},
  get: () => null,
  logger: { info() {}, warn() {}, error() {} },
}
mod.apply(ctx)
if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE：假 ctx 没拿到 handler')

const req = {
  method: 'GET', url: '/api/bili-watch/status',
  headers: { host: '127.0.0.1' }, socket: { remoteAddress: '127.0.0.1' },
}
let code = null, body = null
const res = { writeHead(c) { code = c }, end(s) { body = s } }
await captured.handler(req, res)
const j = JSON.parse(body)
const warnings = j.data?.warnings || []
const hint = warnings.find((w) => w.includes('不是专用根') && w.includes('实际写入')) || ''
const out = {
  scene, code, want,
  cacheDir: j.data?.cache?.dir || '',
  warningsCount: warnings.length,
  hasRootHint: Boolean(hint),
  rootHint: hint,
  // old 场景：实际写入 wanted 的专用名子目录、原目录保留、提示含两处位置
  writtenToChild: scene === 'old' ? (j.data?.cache?.dir || '').endsWith(path.join('bili-watch', 'cache', SPECIAL_ROOT_NAME)) : false,
  originalKept: scene === 'old' ? fs.existsSync(path.join(want, 'user-file.txt')) : false,
  hintHasOriginal: Boolean(hint && hint.includes(path.basename(want))),
  hintHasChild: Boolean(hint && hint.includes(SPECIAL_ROOT_NAME)),
}
console.log('C560_STATUS_JSON=' + JSON.stringify(out))
fs.rmSync(tmp, { recursive: true, force: true })
process.exit(0)
