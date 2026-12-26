/**
 * C1611 夹具（2345 单任务1 / P2-18）：斜杠命令 unknownFlags 透传回归。
 *   真 import index.js → fakeCtx 捕获 commands.register 的真 handler
 *   → 四场景真跑：拼错选项（suggestFlag 提示且零副作用）、正常非 clean（成功）、
 *     裸 clean（成功回执）、带参 clean（原文守卫拒绝且零副作用）。
 *   隔离 home/deps/cache/TMP，NODE_OPTIONS preload bili-mock 离线替身，真实缓存只读。
 * stdout 一行 SLASH_JSON=<json>。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const PKG = fileURLToPath(new URL('../..', import.meta.url))
const href = (p) => pathToFileURL(p).href
const tmp = fs.mkdtempSync(path.join(process.env.TMP || os.tmpdir(), 'slash-uf-'))
const home = path.join(tmp, 'home'), deps = path.join(tmp, 'deps'), cache = path.join(tmp, 'cache')
for (const d of [home, deps, cache]) fs.mkdirSync(d, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
process.env.BILI_WATCH_CACHE = cache
delete process.env.BILI_WATCH_PROJ
delete process.env.BILI_WATCH_FFMPEG

const out = { tmp, cases: {} }
const inventory = (root) => {
  const list = []
  const walk = (d, rel) => {
    let es = []
    try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const r = rel ? rel + '/' + e.name : e.name
      if (e.isDirectory()) walk(path.join(d, e.name), r)
      else { try { list.push({ path: r, bytes: fs.statSync(path.join(d, e.name)).size }) } catch {} }
    }
  }
  walk(root, '')
  return list.sort((a, b) => a.path.localeCompare(b.path))
}
const snap = () => ({ home: inventory(home), cache: inventory(cache) })
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const { startMockBili } = await import(href(path.join(PKG, 'tools/fixtures/bili-mock.mjs')))
const { fakeCtx } = await import(href(path.join(PKG, 'tools/fixtures/fake-ctx.mjs')))
const PRELOAD = href(path.join(PKG, 'tools/fixtures/bili-mock-preload.mjs'))
const mock = await startMockBili({ subtitleText: '离线字幕正文，用于斜杠命令回归。' })
process.env.BW_MOCK_PORT = String(mock.port)
process.env.NODE_OPTIONS = `--import ${PRELOAD}`

try {
  const mod = await import(href(path.join(PKG, 'index.js')))
  let slashDef = null
  const ctx = fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: () => () => {} },
    commands: { register: (def) => { slashDef = def } },
    on() {}, get: (name) => (name === 'tools' ? { register: () => {} } : null),
    logger: { info() {}, warn() {}, error() {} },
  } })
  mod.apply(ctx)
  if (!slashDef?.handler) throw new Error('斜杠命令没注册上')
  const handler = slashDef.handler
  out.registered = { name: slashDef.name, definitionId: slashDef.definitionId }

  // ── ① 拼错选项：必须提示且零副作用（lookup 早退，不 spawn、不落盘）──
  const before1 = snap()
  const r1 = await handler({ rawInput: 'text BV1mock00001 --headd 1200' })
  const after1 = snap()
  out.cases.typo = {
    kind: r1.kind, text: String(r1.text || ''),
    hasUnknownFlag: String(r1.text || '').includes('未知参数 --headd'),
    hasSuggestion: String(r1.text || '').includes('你是想用 --head 吗'),
    noSideEffect: same(before1, after1),
  }

  // ── ② 正常非 clean：成功，盘面增量如实记录 ──
  const before2 = snap()
  const r2 = await handler({ rawInput: 'view BV1mock00001' })
  const after2 = snap()
  out.cases.normal = {
    kind: r2.kind, textLen: String(r2.text || '').length,
    textHead: String(r2.text || '').slice(0, 80),
    diskAdded: after2.cache.filter((f) => !before2.cache.some((b) => b.path === f.path)).map((f) => f.path),
  }

  // ── ③ 裸 clean：成功回执（新缓存可能清 0 项，回执如实）──
  const before3 = snap()
  const r3 = await handler({ rawInput: 'clean' })
  const after3 = snap()
  out.cases.bareClean = {
    kind: r3.kind, text: String(r3.text || '').slice(0, 200),
    notRefused: !String(r3.text || '').includes('未执行清理'),
    diskRemoved: before3.cache.filter((f) => !after3.cache.some((a) => a.path === f.path)).map((f) => f.path),
  }

  // ── ④ 带参 clean：原文守卫拒绝，零副作用（两种带参形态）──
  const before4 = snap()
  const r4a = await handler({ rawInput: 'clean BV1mock00001' })
  const r4b = await handler({ rawInput: 'clean --head 1' })
  const after4 = snap()
  out.cases.paramClean = {
    bv: { kind: r4a.kind, refused: String(r4a.text || '').includes('未执行清理') },
    head: { kind: r4b.kind, refused: String(r4b.text || '').includes('未执行清理') },
    noSideEffect: same(before4, after4),
  }
  out.ok = true
} catch (e) {
  out.ok = false
  out.error = String(e?.stack || e)
} finally {
  try { await mock.close() } catch {}
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
process.stdout.write('SLASH_JSON=' + JSON.stringify(out) + '\n')
