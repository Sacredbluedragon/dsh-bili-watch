/**
 * C1544 夹具（派单 20261213-1544-astra）：斜杠参数解析的真行为。
 *
 * 取证方式：真 import index.js → fakeCtx 捕获 /bili 的真实 handler → 逐条真跑 handler，
 *   子进程侧由 c1544-argv-capture-preload.mjs 截获 index.js 实际交给 look.mjs 的 argv。
 *   期望值全部写在本文件里（不从实现里取），所以「解析器自说自话」骗不过这条。
 *
 * 覆盖：布尔等号值（=false/=0/=off/=空）、正常开关、带值两种写法、位置参数（目标/评论条数）、
 *   缺值不吞下一选项、拼错提示、未知参数不自指、受限 --out、clean 原文守卫、宿主截断（full/head）。
 * 隔离 home/deps/cache/TMP；子进程被预加载拦下后立即退出，不联网、不写真实缓存。
 * stdout 一行 C1544_JSON=<json>。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const PKG = fileURLToPath(new URL('../..', import.meta.url))
const href = (p) => pathToFileURL(p).href
const tmp = fs.mkdtempSync(path.join(process.env.TMP || os.tmpdir(), 'slash-1544-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
const cache = path.join(tmp, 'cache')
const work = path.join(tmp, 'work')
for (const d of [home, deps, cache, work]) fs.mkdirSync(d, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
process.env.BILI_WATCH_CACHE = cache
delete process.env.BILI_WATCH_PROJ
delete process.env.BILI_WATCH_FFMPEG
delete process.env.BILI_WATCH_OUT

const LOG = path.join(tmp, 'argv.log')
process.env.BW_ARGV_LOG = LOG
process.env.BW_INTERCEPT_LOOK = '1'
process.env.NODE_OPTIONS = `${process.env.DOT_GATE_ALLOW ? (process.env.NODE_OPTIONS || '')+' ' : ''}--import ${href(path.join(PKG, 'tools/fixtures/c1544-argv-capture-preload.mjs'))}`

const readLines = () => {
  try {
    return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
const lastArgv = () => {
  const all = readLines()
  return all.length ? all[all.length - 1].argv : null
}
const countLines = () => readLines().length

// 期望值写在这里：argv 是 index.js 交给 look.mjs 的完整参数表。
//   want：期望 argv；null 表示「不该起子进程」。
const CASES = [
  { id: 'freshEqFalse', input: 'frames BV1mock00001 --fresh=false', want: ['frames', 'BV1mock00001'] },
  { id: 'freshEqZeroFirst', input: 'frames --fresh=0 BV1mock00001', want: ['frames', 'BV1mock00001'] },
  { id: 'freshEqOff', input: 'frames BV1mock00001 --fresh=off', want: ['frames', 'BV1mock00001'] },
  { id: 'freshEqEmpty', input: 'frames BV1mock00001 --fresh=', want: ['frames', 'BV1mock00001'] },
  { id: 'freshBare', input: 'frames BV1mock00001 --fresh', want: ['frames', 'BV1mock00001', '--fresh'] },
  { id: 'freshEqOne', input: 'frames BV1mock00001 --fresh=1', want: ['frames', 'BV1mock00001', '--fresh'] },
  { id: 'fullEqOff', input: 'text BV1mock00001 --full=off', want: ['text', 'BV1mock00001'] },
  { id: 'fullBare', input: 'text BV1mock00001 --full', want: ['text', 'BV1mock00001', '--full'] },
  { id: 'fullFirstOn', input: 'text BV1mock00001 --full --full=off', want: ['text', 'BV1mock00001', '--full'] },
  { id: 'fullFirstOff', input: 'text BV1mock00001 --full=off --full', want: ['text', 'BV1mock00001'] },
  { id: 'headFirstSpace', input: 'text BV1mock00001 --head 50 --head 800', want: ['text', 'BV1mock00001', '--head', '50'] },
  { id: 'headEqualsPriority', input: 'text BV1mock00001 --head 50 --head=800', want: ['text', 'BV1mock00001', '--head', '800'] },
  { id: 'headFirstEquals', input: 'text BV1mock00001 --head=50 --head=800', want: ['text', 'BV1mock00001', '--head', '50'] },
  { id: 'atExplicitEmpty', input: 'frames BV1mock00001 --at=', want: null, expectText: '--at' },
  { id: 'outEqualsFlagValue', input: 'text BV1mock00001 --out=--full', want: ['text', 'BV1mock00001', '--out=--full'] },
  { id: 'commentsCount', input: 'comments BV1mock00001 20', want: ['comments', 'BV1mock00001', '20'] },
  { id: 'commentsHeadSkipped', input: 'comments BV1mock00001 --head 50', want: ['comments', 'BV1mock00001'] },
  { id: 'searchHeadHostOnly', input: 'search 测试 --head 50', want: ['search', '测试'] },
  { id: 'searchFullHostOnly', input: 'search 测试 --full', want: ['search', '测试'] },
  { id: 'hotHeadHostOnly', input: 'hot --head 50', want: ['hot'] },
  { id: 'hotFullHostOnly', input: 'hot --full', want: ['hot'] },
  { id: 'viewFullHostOnly', input: 'view BV1mock00001 --full', want: ['view', 'BV1mock00001'] },
  { id: 'framesFullHostOnly', input: 'frames BV1mock00001 --full', want: ['frames', 'BV1mock00001'] },
  { id: 'loginHeadHostOnly', input: 'login --head 50', want: ['login'] },
  { id: 'loginFullHostOnly', input: 'login --full', want: ['login'] },
  { id: 'orderSlashValid', input: 'search 测试 --order pubdate', want: ['search', '测试', '--order', 'pubdate'] },
  { id: 'orderSlashBad', input: 'search 测试 --order hot', want: null, expectText: '--order' },
  { id: 'limitSpace', input: 'search 测试关键词 --limit 2', want: ['search', '测试关键词', '--limit', '2'] },
  { id: 'limitEq', input: 'search --limit=2 测试关键词', want: ['search', '测试关键词', '--limit', '2'] },
  { id: 'atValue', input: 'frames BV1mock00001 --at 12:30', want: ['frames', 'BV1mock00001', '--at', '12:30'] },
  { id: 'stepAndP', input: 'frames BV1mock00001 --step 2 --p 2', want: ['frames', 'BV1mock00001', '--step', '2', '--p', '2'] },
  { id: 'outRelative', input: 'text BV1mock00001 --out sub/x.txt', want: ['text', 'BV1mock00001', '--out', 'sub/x.txt'] },
  { id: 'zeroDays', input: 'search 测试关键词 --days 0', want: ['search', '测试关键词', '--days', '0'] },
  { id: 'zeroStep', input: 'frames BV1mock00001 --step 0', want: ['frames', 'BV1mock00001', '--step', '0'] },
  { id: 'bareClean', input: 'clean', want: ['clean'] },
  { id: 'missingValue', input: 'frames BV1mock00001 --step --fresh', want: null, expectText: '需要一个值' },
  { id: 'missingValueKeepsFresh', input: 'frames BV1mock00001 --at --fresh', want: null, expectText: '--at' },
  { id: 'missingHeadBeforeBool', input: 'text BV1mock00001 --head --full', want: null, expectText: '需要一个值' },
  { id: 'strictUnacceptedGridOnText', input: 'text BV1mock00001 --grid 3x3', want: null, expectText: '不接受参数' },
  { id: 'strictUnacceptedDaysOnHot', input: 'hot --days 3', want: null, expectText: '不接受参数' },
  { id: 'badHeadZero', input: 'comments BV1mock00001 --head 0', want: null, expectText: '--head' },
  { id: 'badLimitNonNumber', input: 'search 测试关键词 --limit abc', want: null, expectText: '--limit' },
  { id: 'badStepNegative', input: 'frames BV1mock00001 --step -1', want: null, expectText: '--step' },
  { id: 'emptyCred', input: 'text BV1mock00001 --cred=', want: null, expectText: '--cred' },
  { id: 'typo', input: 'text BV1mock00001 --headd 1200', want: null, expectText: '未知参数 --headd', expectAlso: '你是想用 --head 吗' },
  { id: 'quietNotSelfSuggest', input: 'text BV1mock00001 --quiet', want: null, expectText: '未知参数 --quiet', rejectText: '你是想用 --quiet' },
  { id: 'cleanWithArgs', input: 'clean --head 1', want: null, expectText: '未执行清理' },
  { id: 'outAbsolute', input: 'text BV1mock00001 --out C:/x.txt', want: null, expectText: '只接受工作区内的相对路径' },
  { id: 'outDotDot', input: 'text BV1mock00001 --out ../x.txt', want: null, expectText: '只接受工作区内的相对路径' },
]

const out = { cases: {}, trunc: {}, ok: false }
let handler = null

try {
  const { fakeCtx } = await import(href(path.join(PKG, 'tools/fixtures/fake-ctx.mjs')))
  const mod = await import(href(path.join(PKG, 'index.js')))
  let slashDef = null
  const ctx = fakeCtx({
    base: {
      effect: (fn) => { fn(); return () => {} },
      webServer: { register: () => () => {} },
      commands: { register: (def) => { slashDef = def } },
      on() {},
      get: (name) => (name === 'tools' ? { register: () => {} } : null),
      logger: { info() {}, warn() {}, error() {} },
    },
  })
  mod.apply(ctx)
  if (!slashDef?.handler) throw new Error('斜杠命令没注册上')
  handler = slashDef.handler
  out.registered = { name: slashDef.name, definitionId: slashDef.definitionId }

  // ── A. argv 与拒绝口径 ────────────────────────────────────────────
  for (const c of CASES) {
    const before = countLines()
    let r
    try {
      r = await handler({ rawInput: c.input })
    } catch (e) {
      out.cases[c.id] = { threw: String(e?.message || e) }
      continue
    }
    const after = countLines()
    const spawned = after > before
    const text = String(r?.text || '')
    const rec = {
      kind: r?.kind,
      spawned,
      argv: spawned ? lastArgv() : null,
      textHead: text.slice(0, 120),
    }
    if (c.want === null) rec.noSpawnOk = !spawned
    else rec.argvOk = JSON.stringify(rec.argv) === JSON.stringify(c.want)
    if (c.expectText) rec.textOk = text.includes(c.expectText)
    if (c.expectAlso) rec.alsoOk = text.includes(c.expectAlso)
    if (c.rejectText) rec.rejectOk = !text.includes(c.rejectText)
    out.cases[c.id] = rec
  }

  // ── A2. 声明表逐项：斜杠层声明支持的每个 flag 都必须真的转发到子进程 ──
  //   这张规格表写在本夹具里（不从 index.js 的 SLASH_FLAGS 读）：C1544 再拿它和实现双向对账，
  //   实现里多声明一个、或规格里漏一个，都红。
  // G06 起每个 flag 都只能用「真正接受它的命令」测；不能再统统塞给 text 靠警告/静默忽略蒙混过关。
  const FLAG_SPECS = [
    ['step', 'value', '2', 'text'], ['p', 'value', '2', 'text'], ['cred', 'value', 'sub/c.json', 'text'],
    ['days', 'value', '3', 'search'], ['limit', 'value', '5', 'search'], ['order', 'value', 'pubdate', 'search'],
    ['grid', 'value', '3x3', 'sheet'], ['out', 'value', 'sub/x.txt', 'text'], ['ffmpeg', 'value', 'ffmpeg.exe', 'text'],
    ['head', 'value', '50', 'text'], ['format', 'value', 'json', 'text'], ['at', 'value', '12:30', 'frames'],
    ['asr-max', 'value', '60000', 'text'], ['key', 'value', 'abc', 'login'],
    ['full', 'bool', '', 'text'], ['verify', 'bool', '', 'text'], ['fresh', 'bool', '', 'frames'],
    ['ocr', 'bool', '', 'frames'], ['poll', 'bool', '', 'login'], ['check', 'bool', '', 'login'],
    ['fast', 'bool', '', 'text'], ['scene', 'bool', '', 'frames'], ['mark-seen', 'bool', '', 'text'], ['no-time', 'bool', '', 'text'],
  ]
  out.flags = {}
  for (const [name, kind, sample, cmd] of FLAG_SPECS) {
    const before = countLines()
    const target = cmd === 'login' ? '' : (cmd === 'search' ? '测试关键词' : 'BV1mock00001')
    const base = target ? `${cmd} ${target}` : cmd
    const input = kind === 'bool' ? `${base} --${name}` : `${base} --${name} ${sample}`
    const r = await handler({ rawInput: input })
    const want = kind === 'bool'
      ? (target ? [cmd, target, `--${name}`] : [cmd, `--${name}`])
      : (target ? [cmd, target, `--${name}`, sample] : [cmd, `--${name}`, sample])
    out.flags[name] = {
      spawned: countLines() > before,
      argvOk: JSON.stringify(lastArgv()) === JSON.stringify(want),
      unknown: String(r?.text || '').includes('未知参数'),
    }
  }

  // ── B. 宿主截断：同一份解析结果必须同时供子进程与 trimForModel ──
  //   子进程被要求吐 30000 字；--full 放行到 20000 上限，--head 50 只留 50，--full=off 不放大。
  process.env.BW_FAKE_OUT_CHARS = '30000'
  const lenOf = async (input) => {
    const r = await handler({ rawInput: input })
    return { len: String(r?.text || '').length, kind: r?.kind }
  }
  const full = await lenOf('text BV1mock00001 --full')
  const head = await lenOf('text BV1mock00001 --head 50')
  const offHead = await lenOf('text BV1mock00001 --full=off --head 50')
  const offOnly = await lenOf('text BV1mock00001 --full=off')
  out.trunc = { full: full.len, head: head.len, offHead: offHead.len, offOnly: offOnly.len, kinds: [full.kind, head.kind] }
  const firstOn = await lenOf('text BV1mock00001 --full --full=off')
  const firstOff = await lenOf('text BV1mock00001 --full=off --full')
  const firstHead = await lenOf('text BV1mock00001 --head 50 --head 800')
  const equalsHead = await lenOf('text BV1mock00001 --head 50 --head=800')
  const plain800 = await lenOf('text BV1mock00001 --head 800')
  out.trunc.duplicatesMatch = firstOn.len === full.len && firstOff.len === offOnly.len && firstHead.len === head.len && equalsHead.len === plain800.len
  // comments --head：宿主回复层截断生效；子进程 argv 绝不带 --head。
  const cBefore = countLines()
  const cr = await handler({ rawInput: 'comments BV1mock00001 --head 50' })
  out.commentsHead = {
    spawned: countLines() > cBefore,
    argv: lastArgv(),
    len: String(cr?.text || '').length,
    kind: cr?.kind,
  }
  // 宿主层 head/full 对所有可调用命令生效；但 CLI 不接受的命令不得把 flag 转发给子进程。
  const hostTrunc = [
    ['searchHead', 'search 测试关键词 --head 50', '--head'],
    ['searchFull', 'search 测试关键词 --full', '--full'],
    ['hotHead', 'hot --head 50', '--head'],
    ['hotFull', 'hot --full', '--full'],
    ['viewHead', 'view BV1mock00001 --head 50', '--head'],
    ['viewFull', 'view BV1mock00001 --full', '--full'],
    ['framesHead', 'frames BV1mock00001 --head 50', '--head'],
    ['framesFull', 'frames BV1mock00001 --full', '--full'],
  ]
  out.hostTrunc = {}
  for (const [id, input, flag] of hostTrunc) {
    const before = countLines()
    const r = await handler({ rawInput: input })
    const after = countLines()
    const argv = after > before ? lastArgv() : null
    const text = String(r?.text || '')
    out.hostTrunc[id] = {
      spawned: after > before,
      argv,
      kind: r?.kind,
      len: text.length,
      startsA: text.startsWith('A'),
      flagSent: Array.isArray(argv) && argv.some((a) => a === flag || a.startsWith(`${flag}=`)),
    }
  }
  delete process.env.BW_FAKE_OUT_CHARS

  out.ok = true
} catch (e) {
  out.ok = false
  out.error = String(e?.stack || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
process.stdout.write('C1544_JSON=' + JSON.stringify(out) + '\n')
