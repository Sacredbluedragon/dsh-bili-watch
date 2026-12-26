/**
 * C1971 夹具（K2-A G06 输入契约）：三入口实际行为，而不是只测纯函数。
 *   - 工具 execute：未知键 / 缺命令 / 不支持命令 / 不接受字段 / 缺 keyword / 错类型 / 越界，
 *     必须在 spawn 之前 ok:false；合法零值 days=0、step=0 与 view --cred、comments head 要真转发。
 *   - 斜杠 handler：严格拒绝未知/不接受/缺值/非法值，零值合法并转发；comments head 不转 CLI。
 *   - CLI 真跑：缺值/非法值在分派前 rc=2 且不触网。
 * 子进程用 c1544 的 argv-capture 预加载拦截 look.mjs，不产生真实网络访问。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..', '..')
const href = (p) => pathToFileURL(p).href

const tmp = fs.mkdtempSync(path.join(process.env.TMP || os.tmpdir(), 'k2a-contract-'))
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
process.env.BW_FAKE_OUT_CHARS = '5'
process.env.NODE_OPTIONS = `--import ${href(path.join(PKG, 'tools/fixtures/c1544-argv-capture-preload.mjs'))}`

const readLines = () => {
  try {
    return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
const countLines = () => readLines().length
const lastArgv = () => {
  const a = readLines()
  return a.length ? a[a.length - 1].argv : null
}
const hasPair = (argv, flag, value) => {
  if (!Array.isArray(argv)) return false
  for (let i = 0; i < argv.length - 1; i += 1) if (argv[i] === flag && argv[i + 1] === String(value)) return true
  return false
}

const out = { cases: {}, tool: {}, slash: {}, cli: {}, fatal: null }

const INVALID_TOOL = [
  { id: 'unknownKey', args: { command: 'text', bv: 'BV1mock00001', nope: 1 }, expect: '不支持的工具参数' },
  { id: 'missingCommand', args: { bv: 'BV1mock00001' }, expect: 'command' },
  { id: 'badCommand', args: { command: 'clean', bv: 'BV1mock00001' }, expect: 'command' },
  { id: 'textWithDays', args: { command: 'text', bv: 'BV1mock00001', days: 1 }, expect: '不接受参数' },
  { id: 'searchNoKeyword', args: { command: 'search' }, expect: '需要 keyword' },
  { id: 'hotWithBv', args: { command: 'hot', bv: 'BV1mock00001' }, expect: '不接受 bv' },
  { id: 'numZero', args: { command: 'comments', bv: 'BV1mock00001', num: 0 }, expect: 'num 必须是正整数' },
  { id: 'headZero', args: { command: 'text', bv: 'BV1mock00001', head: 0 }, expect: 'head' },
  { id: 'searchHeadNegative', args: { command: 'search', keyword: '测试', head: -1 }, expect: 'head' },
  { id: 'searchHeadFraction', args: { command: 'search', keyword: '测试', head: 1.5 }, expect: 'head' },
  { id: 'searchHeadString', args: { command: 'search', keyword: '测试', head: '10' }, expect: 'head' },
  { id: 'stepNegative', args: { command: 'frames', bv: 'BV1mock00001', step: -1 }, expect: 'step' },
  { id: 'pString', args: { command: 'text', bv: 'BV1mock00001', p: '2' }, expect: '"p"' },
  { id: 'bvEmpty', args: { command: 'text', bv: '   ' }, expect: '需要非空的 bv' },
  { id: 'freshOnText', args: { command: 'text', bv: 'BV1mock00001', fresh: true }, expect: '不接受参数' },
]

const VALID_TOOL = [
  { id: 'searchDaysZero', args: { command: 'search', keyword: '测试', days: 0 }, check: (a) => hasPair(a, '--days', '0') },
  { id: 'textStepZeroHead', args: { command: 'text', bv: 'BV1mock00001', step: 0, head: 10 }, check: (a) => hasPair(a, '--step', '0') && hasPair(a, '--head', '10') },
  { id: 'viewCred', args: { command: 'view', bv: 'BV1mock00001', cred: 'C:\\creds.json' }, check: (a) => hasPair(a, '--cred', 'C:\\creds.json') },
  { id: 'commentsNum', args: { command: 'comments', bv: 'BV1mock00001', num: 5 }, check: (a) => a.includes('5') },
  { id: 'commentsHeadHostOnly', args: { command: 'comments', bv: 'BV1mock00001', head: 5 }, check: (a) => !a.includes('--head') },
  { id: 'hotLimit', args: { command: 'hot', limit: 3 }, check: (a) => hasPair(a, '--limit', '3') },
]

const INVALID_SLASH = [
  { id: 'unacceptedGrid', input: 'text BV1mock00001 --grid 3x3', expect: '不接受参数' },
  { id: 'badOrder', input: 'search 测试 --order hot', expect: '--order' },
  { id: 'missingHead', input: 'text BV1mock00001 --head --full', expect: '需要一个值' },
  { id: 'headZero', input: 'frames BV1mock00001 --head 0', expect: '--head' },
  { id: 'searchHeadNegative', input: 'search 测试 --head -1', expect: '--head' },
  { id: 'searchHeadFraction', input: 'search 测试 --head 1.5', expect: '--head' },
  { id: 'searchHeadNaN', input: 'search 测试 --head abc', expect: '--head' },
  { id: 'searchHeadMissing', input: 'search 测试 --head --full', expect: '需要一个值' },
  { id: 'emptyAt', input: 'frames BV1mock00001 --at=', expect: '--at' },
  { id: 'badStep', input: 'frames BV1mock00001 --step -1', expect: '--step' },
]
const VALID_SLASH = [
  { id: 'zeroStep', input: 'frames BV1mock00001 --step 0', check: (a) => hasPair(a, '--step', '0') },
  { id: 'viewCredCompat', input: 'view BV1mock00001 --cred x', check: (a) => hasPair(a, '--cred', 'x') },
  { id: 'commentsHeadHostOnly', input: 'comments BV1mock00001 --head 50', check: (a) => !a.includes('--head') },
]
const CLI_BAD = [
  { id: 'headZero', args: ['frames', 'BV1mock00001', '--head', '0'], expect: '--head' },
  { id: 'headNegative', args: ['frames', 'BV1mock00001', '--head', '-1'], expect: '--head' },
  { id: 'headNaN', args: ['frames', 'BV1mock00001', '--head', 'abc'], expect: '--head' },
  { id: 'missingHead', args: ['frames', 'BV1mock00001', '--head', '--full'], expect: '--head' },
  { id: 'daysNegative', args: ['search', '测试', '--days', '-1'], expect: '--days' },
  { id: 'emptyAt', args: ['frames', 'BV1mock00001', '--at='], expect: '--at' },
]
// 宿主回复层参数：所有可调用命令都应接受 head/full；但 CLI 自己不接受的命令不得转发。
const HOST_TOOL = [
  { id: 'searchHead', args: { command: 'search', keyword: '测试', head: 10 }, forbid: ['--head'], head: 10 },
  { id: 'searchFull', args: { command: 'search', keyword: '测试', full: true }, forbid: ['--full'], full: true },
  { id: 'hotHead', args: { command: 'hot', head: 10 }, forbid: ['--head'], head: 10 },
  { id: 'hotFull', args: { command: 'hot', full: true }, forbid: ['--full'], full: true },
  { id: 'viewHead', args: { command: 'view', bv: 'BV1mock00001', head: 10 }, forbid: ['--head'], head: 10 },
  { id: 'framesHead', args: { command: 'frames', bv: 'BV1mock00001', head: 10 }, forbid: ['--head'], head: 10 },
  { id: 'framesFull', args: { command: 'frames', bv: 'BV1mock00001', full: true }, forbid: ['--full'], full: true },
]
const HOST_SLASH = [
  { id: 'searchHead', input: 'search 测试 --head 10', forbid: ['--head'], head: 10 },
  { id: 'searchFull', input: 'search 测试 --full', forbid: ['--full'], full: true },
  { id: 'hotHead', input: 'hot --head 10', forbid: ['--head'], head: 10 },
  { id: 'hotFull', input: 'hot --full', forbid: ['--full'], full: true },
  { id: 'viewHead', input: 'view BV1mock00001 --head 10', forbid: ['--head'], head: 10 },
  { id: 'framesHead', input: 'frames BV1mock00001 --head 10', forbid: ['--head'], head: 10 },
  { id: 'framesFull', input: 'frames BV1mock00001 --full', forbid: ['--full'], full: true },
]
const hostResult = (r, argv, c) => {
  const text = String(r?.text || '')
  const forbiddenSent = (c.forbid || []).some((f) => argv.includes(f) || argv.some((a) => String(a).startsWith(`${f}=`)))
  const outputOk = c.head
    ? text.startsWith('A'.repeat(c.head)) && !text.startsWith('A'.repeat(c.head + 1))
    : c.full
      ? text.startsWith('A') && text.length > 6000
      : false
  return { ok: r?.ok === true || r?.kind === 'success', spawned: true, argv, forbiddenSent, len: text.length, outputOk, shaped: !forbiddenSent && outputOk }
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
  if (!tool) throw new Error('未捕获 bili_watch 工具')
  if (!slashDef || typeof slashDef.handler !== 'function') throw new Error('斜杠命令没注册上')

  for (const c of INVALID_TOOL) {
    const before = countLines()
    let r = null
    let threw = null
    try { r = await tool.execute(c.args) } catch (e) { threw = String(e?.message || e) }
    const after = countLines()
    const text = threw || String(r?.text || '')
    // DSH defineTool 外层会先拦缺 command / 错类型并抛 ToolArgsError；进入 execute 的自有校验返回 ok:false。
    // 两种都算「入口拒绝」，但都必须没有起子进程。
    const rejected = threw ? true : r?.ok === false
    out.tool[c.id] = { rejected, spawned: after > before, expectHit: text.includes(c.expect), text: text.slice(0, 180) }
    if (!rejected || after !== before || !text.includes(c.expect)) out.cases[`tool:${c.id}`] = false
  }
  for (const c of VALID_TOOL) {
    const before = countLines()
    let r = null
    let err = null
    try { r = await tool.execute(c.args) } catch (e) { err = String(e?.message || e) }
    const after = countLines()
    const argv = lastArgv()
    const spawned = after > before
    const shaped = spawned && c.check(argv || [])
    out.tool[c.id] = { ok: r?.ok, spawned, argv, shaped, err }
    if (err || !spawned || !shaped) out.cases[`tool:${c.id}`] = false
  }

  for (const c of INVALID_SLASH) {
    const before = countLines()
    const r = await slashDef.handler({ rawInput: c.input })
    const after = countLines()
    const text = String(r?.text || '')
    out.slash[c.id] = { kind: r?.kind, spawned: after > before, expectHit: text.includes(c.expect), text: text.slice(0, 180) }
    if (after !== before || !text.includes(c.expect)) out.cases[`slash:${c.id}`] = false
  }
  for (const c of VALID_SLASH) {
    const before = countLines()
    const r = await slashDef.handler({ rawInput: c.input })
    const after = countLines()
    const argv = lastArgv()
    const shaped = after > before && c.check(argv || [])
    out.slash[c.id] = { kind: r?.kind, spawned: after > before, argv, shaped }
    if (!shaped) out.cases[`slash:${c.id}`] = false
  }

  // 宿主 head/full：输出放到 30000 字，验证三入口真的截断/放宽且不把 CLI 不认的 flag 转发。
  process.env.BW_FAKE_OUT_CHARS = '30000'
  for (const c of HOST_TOOL) {
    const before = countLines()
    let r = null
    let err = null
    try { r = await tool.execute(c.args) } catch (e) { err = String(e?.message || e) }
    const after = countLines()
    const argv = lastArgv() || []
    const shaped = after > before && !err && r?.ok === true && hostResult(r, argv, c).shaped
    out.tool[`host_${c.id}`] = { ...hostResult(r, argv, c), ok: r?.ok, err, textHead: String(r?.text || '').slice(0, 20) }
    if (!shaped) out.cases[`tool:host_${c.id}`] = false
  }
  for (const c of HOST_SLASH) {
    const before = countLines()
    const r = await slashDef.handler({ rawInput: c.input })
    const after = countLines()
    const argv = lastArgv() || []
    const shaped = after > before && r?.kind === 'success' && hostResult(r, argv, c).shaped
    out.slash[`host_${c.id}`] = { ...hostResult(r, argv, c), kind: r?.kind, textHead: String(r?.text || '').slice(0, 20) }
    if (!shaped) out.cases[`slash:host_${c.id}`] = false
  }
  process.env.BW_FAKE_OUT_CHARS = '5'

  for (const c of CLI_BAD) {
    const r = spawnSync(process.execPath, [path.join(PKG, 'tools', 'look.mjs'), ...c.args], {
      cwd: PKG, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, NODE_OPTIONS: '', BW_INTERCEPT_LOOK: '', DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_CACHE: cache },
    })
    const text = `${r.stderr || ''}${r.stdout || ''}`
    out.cli[c.id] = { status: r.status, expectHit: text.includes(c.expect), text: text.slice(0, 180) }
    if (r.status !== 2 || !text.includes(c.expect)) out.cases[`cli:${c.id}`] = false
  }
  out.failed = Object.keys(out.cases).filter((k) => out.cases[k] === false)
  out.ok = out.failed.length === 0
} catch (e) {
  out.fatal = String(e?.stack || e?.message || e)
}

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log('K2A_JSON=' + JSON.stringify(out))
process.exit(out.ok ? 0 : 1)
