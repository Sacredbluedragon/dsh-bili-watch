// C542 夹具：真跑 `login --check`，用受控 preload 覆盖 nav 应答，验证严格三态。
// 九个 MODE：boolTrue / boolFalse / neg101 / emptyData / strFalse / noIsLogin / risk412 / html200 / risk352。
// 诊断现场全在 mkdtempSync 临时树（合成凭证 + preload 计数），不读真实凭证、不联网、不 login。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const HERE = import.meta.dirname
const ROOT = join(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const HINT_OK = '凭证有效'
const HINT_BAD = '凭证已失效'
const HINT_UNKNOWN = '暂时无法确认'

// preload 源码用数组 join 拼，避免被本文件的模板插值改写 ${}。
const PRELOAD_SRC = [
  "import { appendFileSync } from 'node:fs'",
  "const MODE = process.env.LOGIN4_MODE || ''",
  "const CF = process.env.LOGIN4_COUNT_FILE || ''",
  'const realFetch = globalThis.fetch',
  'globalThis.fetch = function (input, init) {',
  "  const raw = typeof input === 'string' ? input : String(input?.url ?? input)",
  "  if (!raw.includes('/x/web-interface/nav')) return realFetch(input, init)",
  "  if (CF) { try { appendFileSync(CF, 'nav\\n') } catch {} }",
  "  const json = (o) => Promise.resolve(new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } }))",
  "  if (MODE === 'boolTrue') return json({ code: 0, data: { isLogin: true, uname: '夹具UP', mid: 123, level_info: { current_level: 2 } } })",
  "  if (MODE === 'boolFalse') return json({ code: 0, data: { isLogin: false } })",
  "  if (MODE === 'neg101') return json({ code: -101, message: '账号未登录' })",
  "  if (MODE === 'emptyData') return json({ code: 0, message: '0', data: {} })",
  "  if (MODE === 'strFalse') return json({ code: 0, data: { isLogin: 'false' } })",
  "  if (MODE === 'noIsLogin') return json({ code: 0, data: { uname: 'X' } })",
  "  if (MODE === 'risk412') return Promise.resolve(new Response('触发风控页面', { status: 412, headers: { 'content-type': 'text/plain' } }))",
  "  if (MODE === 'html200') return Promise.resolve(new Response('<html>风控拦截页</html>', { status: 200, headers: { 'content-type': 'text/html' } }))",
  "  if (MODE === 'risk352') return json({ code: -352, message: '请求过于频繁' })",
  '  return realFetch(input, init)',
  '}',
].join('\n')

const MODES = ['boolTrue', 'boolFalse', 'neg101', 'emptyData', 'strFalse', 'noIsLogin', 'risk412', 'html200', 'risk352']
const dir = mkdtempSync(join(tmpdir(), 'bw-c542-'))
const out = { fatal: null, modes: {} }
try {
  const home = join(dir, 'home'), deps = join(dir, 'deps')
  mkdirSync(join(home, 'bili-watch'), { recursive: true })
  mkdirSync(deps, { recursive: true })
  writeFileSync(join(home, 'bili-watch', 'credential.json'), JSON.stringify({ sessdata: 'S', bili_jct: 'J', buvid3: '3', buvid4: '4' }))
  const pre = join(dir, 'preload.mjs')
  writeFileSync(pre, PRELOAD_SRC)
  const preUrl = pathToFileURL(pre).href
  for (const mode of MODES) {
    const cf = join(dir, 'count-' + mode)
    const env = { ...process.env, DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_PROJ: deps, LOGIN4_MODE: mode, LOGIN4_COUNT_FILE: cf, NODE_OPTIONS: '--import ' + preUrl }
    const r = spawnSync(process.execPath, [LOOK, 'login', '--check'], { env, encoding: 'utf8', timeout: 30000 })
    const text = (r.stdout || '') + (r.stderr || '')
    const first = text.split('\n').find((l) => /^[✓✗?]/.test(l)) || ''
    const nav = existsSync(cf) ? readFileSync(cf, 'utf8').split('\n').filter(Boolean).length : 0
    out.modes[mode] = {
      rc: r.status, nav,
      first,
      ok: first.includes(HINT_OK),
      bad: first.includes(HINT_BAD),
      unknown: first.includes(HINT_UNKNOWN),
      // 真正的「引导重新扫码」是这句 affirmative 指令；「不要据此重新扫码」是劝阻，不算引导。
      rescan: /重新跑 node look\.mjs login/.test(text),
    }
  }
} catch (e) {
  out.fatal = String(e?.stack || e)
}
console.log('C542_JSON=' + JSON.stringify(out))
rmSync(dir, { recursive: true, force: true })
