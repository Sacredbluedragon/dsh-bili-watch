import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// K2-B：宿主回复层输出（search/hot）独立断言。
// 覆盖 G07 的「三入口」里的工具入口与斜杠入口，验证修掉 DSH-1 后的
// head 首段截断、full 20000 字上限、全文落盘路径，以及 CLI 不接受的
// head/full 不会被转发到子进程 argv。
const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..', '..')
const href = (p) => pathToFileURL(p).href
const tmp = fs.mkdtempSync(path.join(process.env.TMP || os.tmpdir(), 'k2b-host-out-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
const cache = path.join(tmp, 'cache')
for (const d of [home, deps, cache]) fs.mkdirSync(d, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
process.env.BILI_WATCH_CACHE = cache
delete process.env.BILI_WATCH_PROJ
delete process.env.BILI_WATCH_FFMPEG
delete process.env.BILI_WATCH_OUT
const LOG = path.join(tmp, 'argv.log')
process.env.BW_ARGV_LOG = LOG
process.env.BW_INTERCEPT_LOOK = '1'
process.env.BW_FAKE_OUT_CHARS = '30000'
process.env.NODE_OPTIONS = `--import ${href(path.join(PKG, 'tools/fixtures/c1544-argv-capture-preload.mjs'))}`

const readArgv = () => {
  try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
}
const must = (cond, msg) => { if (!cond) throw new Error(msg) }
const checks = []
const check = (name, cond) => { must(cond, name); checks.push(name) }
const assertResult = (name, text, { head }) => {
  check(`${name}:非空`, typeof text === 'string' && text.length > 0)
  check(`${name}:全文摘要`, /全文 30000 字/.test(text))
  check(`${name}:全文已存`, /已存：/.test(text))
  if (head) {
    check(`${name}:head 前10字`, text.startsWith('A'.repeat(10)) && !text.startsWith('A'.repeat(11)))
    check(`${name}:head 提示`, /只回了前 10 字/.test(text))
  }
}
try {
  const { fakeCtx } = await import(href(path.join(PKG, 'tools/fixtures/fake-ctx.mjs')))
  const mod = await import(href(path.join(PKG, 'index.js')))
  let slashDef = null
  const tools = []
  const ctx = fakeCtx({
    base: {
      effect: (fn) => { fn(); return () => {} },
      webServer: { register: () => () => {} },
      commands: { register: (def) => { slashDef = def } },
      on() {},
      get: (name) => (name === 'tools' ? { register: (t) => { tools.push(t) } } : null),
      logger: { info() {}, warn() {}, error() {} },
    },
  })
  mod.apply(ctx)
  const tool = tools.find((t) => t && t.name === 'bili_watch')
  must(!!tool, '找不到 bili_watch 工具')

  const before = readArgv().length
  const rSearchHead = await tool.execute({ command: 'search', keyword: '测试', head: 10 })
  const rHotHead = await tool.execute({ command: 'hot', head: 10 })
  const rSearchFull = await tool.execute({ command: 'search', keyword: '测试', full: true })
  const rHotFull = await tool.execute({ command: 'hot', full: true })
  const toolArgv = readArgv().slice(before)
  check('tool-search-head ok', rSearchHead.ok === true)
  assertResult('tool-search-head', String(rSearchHead.text || ''), { head: true })
  check('tool-hot-head ok', rHotHead.ok === true)
  assertResult('tool-hot-head', String(rHotHead.text || ''), { head: true })
  check('tool-search-full ok', rSearchFull.ok === true)
  check('tool-search-full 长度', String(rSearchFull.text || '').length >= 6000 && String(rSearchFull.text || '').length <= 20000)
  check('tool-hot-full ok', rHotFull.ok === true)
  check('tool-hot-full 长度', String(rHotFull.text || '').length >= 6000 && String(rHotFull.text || '').length <= 20000)
  check('tool 产生子进程记录', toolArgv.length === 4)
  for (const rec of toolArgv) {
    const args = Array.isArray(rec.argv) ? rec.argv : []
    check('tool 不转发 host-only head/full', args.length > 0 && !args.includes('--head') && !args.includes('--full'))
  }

  const b2 = readArgv().length
  const sSearchHead = await slashDef.handler({ rawInput: 'search 测试 --head 10' })
  const sHotHead = await slashDef.handler({ rawInput: 'hot --head 10' })
  const sSearchFull = await slashDef.handler({ rawInput: 'search 测试 --full' })
  const sHotFull = await slashDef.handler({ rawInput: 'hot --full' })
  const slashArgv = readArgv().slice(b2)
  check('slash-search-head success', sSearchHead.kind === 'success')
  assertResult('slash-search-head', String(sSearchHead.text || ''), { head: true })
  check('slash-hot-head success', sHotHead.kind === 'success')
  assertResult('slash-hot-head', String(sHotHead.text || ''), { head: true })
  check('slash-search-full success', sSearchFull.kind === 'success')
  check('slash-search-full 长度', String(sSearchFull.text || '').length >= 6000 && String(sSearchFull.text || '').length <= 20000)
  check('slash-hot-full success', sHotFull.kind === 'success')
  check('slash-hot-full 长度', String(sHotFull.text || '').length >= 6000 && String(sHotFull.text || '').length <= 20000)
  check('slash 产生子进程记录', slashArgv.length === 4)
  for (const rec of slashArgv) {
    const args = Array.isArray(rec.argv) ? rec.argv : []
    check('slash 不转发 host-only head/full', args.length > 0 && !args.includes('--head') && !args.includes('--full'))
  }
  process.stdout.write(JSON.stringify({ ok: true, checks: checks.length, cases: ['tool-search-head', 'tool-hot-head', 'tool-search-full', 'tool-hot-full', 'slash-search-head', 'slash-hot-head', 'slash-search-full', 'slash-hot-full'] }) + '\n')
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
