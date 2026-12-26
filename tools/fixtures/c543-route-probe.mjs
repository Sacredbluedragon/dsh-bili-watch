// C543 第二层：路由核心逻辑 loginCheckOnce() 单测——验证：
//   ① 返回形状只含 ok/state/why，绝不含凭证字段(sessdata/bili_jct/buvid3/buvid4)、
//      账号详情(uname/mid/level)、原始响应(code/data/message)；
//   ② 三态映射与 CLI 同一份公共判断（classifyLoginResponse/classifyLoginError）；
//   ③ 本地无凭证时不发网络请求、明确报「本地没有凭证」。
//   ④ readCred 四种失败各给固定短语、都在本地结束（不发 nav）；
//   ⑤ -352 走固定受限短语、与其余 unknown 不同、不引导重扫；
//   ⑥ 路由最外层 catch 兜底异常只回固定短语，不拼 message、不泄本机路径/凭证字段。
// 手法：用 new Function 抠出 index.js 的 loginCheckOnce 函数体 + 路由 catch 块，
//   注入受控的 readCred/resolveCredPath/biliJget/biliHeadersFor/classify* 桩。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { sanitizeLoginLogMessage } from '../../lib/diag.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const SRC = readFileSync(join(ROOT, 'index.js'), 'utf8')

// 抠出 loginCheckOnce 函数体（从声明到下一个顶层函数/注释锚点）。
function extractFn(src) {
  const start = src.indexOf('async function loginCheckOnce(')
  if (start < 0) throw new Error('找不到 loginCheckOnce')
  // 参数里有解构 `{ jgetImpl = biliJget, headersImpl = biliHeadersFor } = {}`：
  //   先跳过参数区的括号，找到函数体真正的 `{`（参数 `}` 之后的下一个 `{`）。
  const paramOpen = src.indexOf('(', start)
  let pDepth = 0
  let i = paramOpen
  for (; i < src.length; i++) {
    if (src[i] === '(' || src[i] === '{') pDepth++
    else if (src[i] === ')' || src[i] === '}') {
      pDepth--
      if (pDepth === 0) break // 参数列表的 ')'
    }
  }
  const brace = src.indexOf('{', i)
  let depth = 0
  let end = -1
  for (let k = brace; k < src.length; k++) {
    if (src[k] === '{') depth++
    else if (src[k] === '}') { depth--; if (depth === 0) { end = k + 1; break } }
  }
  if (end < 0) throw new Error('loginCheckOnce 函数体没闭合')
  return src.slice(start, end)
}
const FN = extractFn(SRC)

// 抠出路由 catch 块：从 login/check 分支里 `r = await loginCheckOnce()` 之后的 catch (e) {…}。
function extractRouteCatch(src) {
  const branch = src.indexOf('/api/bili-watch/login/check')
  if (branch < 0) throw new Error('找不到 login/check 分支')
  const ai = src.indexOf('r = await loginCheckOnce()', branch)
  if (ai < 0) throw new Error('找不到 loginCheckOnce 调用')
  const ci = src.indexOf('catch (e) {', ai)
  if (ci < 0) throw new Error('找不到路由 catch')
  let depth = 0
  let end = -1
  for (let k = ci; k < src.length; k++) {
    if (src[k] === '{') depth++
    else if (src[k] === '}') { depth--; if (depth === 0) { end = k + 1; break } }
  }
  if (end < 0) throw new Error('路由 catch 块没闭合')
  return src.slice(ci, end)
}
const CATCH_BLOCK = extractRouteCatch(SRC)

// 检查面：从产品源码抽 CRED_FAIL_WHY，不另抄一份。
//   这份表既注入给从 index.js 抠出的 loginCheckOnce（它就是产品真正在用的表），
//   也是夹具回报的产品侧短语。判据侧另有一份独立硬写的期望短语（verify.mjs C543），
//   两边比对才能抓到「产品表内容被改坏」——夹具自己抄一份就会变成假绿。
//   A-2：花括号配平定位表尾，不用跨行非贪婪正则；抽不到/不闭合/空表一律 throw。
const CRED_FAIL_WHY = (() => {
  const at = SRC.indexOf('const CRED_FAIL_WHY = {')
  if (at < 0) throw new Error('产品源码里找不到 CRED_FAIL_WHY 表')
  const open = SRC.indexOf('{', at)
  let depth = 0
  let end = -1
  for (let k = open; k < SRC.length; k++) {
    if (SRC[k] === '{') depth++
    else if (SRC[k] === '}') { depth--; if (depth === 0) { end = k; break } }
  }
  if (end < 0) throw new Error('CRED_FAIL_WHY 表没闭合')
  const body = SRC.slice(open + 1, end)
  const out = {}
  // 兼容键名带引号/不带引号、单行/多行、尾逗号；值只认单引号字符串（产品表就是）。
  for (const m of body.matchAll(/(?:'([^']+)'|"([^"]+)"|([\w-]+))\s*:\s*'([^']*)'/g)) {
    out[m[1] || m[2] || m[3]] = m[4]
  }
  if (Object.keys(out).length === 0) throw new Error('CRED_FAIL_WHY 表抽出来是空的')
  return out
})()

// 用 new Function 注入全部依赖（data: URL import 拿不到闭包变量）。
function makeLoginCheckOnce(deps) {
  const { readCred, resolveCredPath, biliJget, biliHeadersFor, classifyLoginResponse, classifyLoginError, UA, REF, LOGIN_ANON_HEADERS, CRED_FAIL_WHY } = deps
  const LOGIN_NAV = 'https://api.bilibili.com/x/web-interface/nav'
  const fn = new Function(
    'readCred', 'resolveCredPath', 'biliJget', 'biliHeadersFor',
    'classifyLoginResponse', 'classifyLoginError', 'UA', 'REF', 'LOGIN_ANON_HEADERS', 'LOGIN_NAV', 'CRED_FAIL_WHY',
    `${FN}\nreturn loginCheckOnce`,
  )
  return fn(readCred, resolveCredPath, biliJget, biliHeadersFor, classifyLoginResponse, classifyLoginError, UA, REF, LOGIN_ANON_HEADERS, LOGIN_NAV, CRED_FAIL_WHY)
}

function makeRouteCatch(throwFn, logger) {
  const ctx = { logger }
  const fn = new Function('__lc', 'ctx', 'sanitizeLoginLogMessage', `async function routeCheck(){ let r; try { r = await __lc() } ${CATCH_BLOCK} return r }; return routeCheck`)
  return fn(throwFn, ctx, sanitizeLoginLogMessage)
}

// 真 import 公共判断（同一份，验证三态共用）。
const { classifyLoginResponse, classifyLoginError } = await import(pathToFileURL(join(ROOT, 'lib', 'login-check.mjs')).href)

const UA = 'probe-ua'
const REF = 'https://www.bilibili.com/'
const LOGIN_ANON_HEADERS = { 'User-Agent': UA, Referer: REF }
const CRED = { sessdata: 'SD', bili_jct: 'BC', buvid3: 'B3', buvid4: 'B4' }
const FORBIDDEN = ['sessdata', 'bili_jct', 'buvid3', 'buvid4', 'uname', 'mid', 'level', 'current_level', 'code', 'data', 'message', 'SESSDATA', 'Cookie']
const RESCAN = /重新跑 node look\.mjs login|重新扫码/

const out = { fatal: null, cases: {} }

// ① 三态共用 + 返回形状不泄密（ok/expired/unknown 三格）。
for (const [name, j, expectState] of [
  ['ok', { code: 0, data: { isLogin: true, uname: '敏感昵称', mid: 123, level_info: { current_level: 6 } } }, 'ok'],
  ['expired', { code: -101, message: '敏感消息', data: { isLogin: false } }, 'expired'],
  ['unknown', { code: 12345, message: '敏感消息', data: {} }, 'unknown'],
]) {
  let netCalls = 0
  const lc = makeLoginCheckOnce({
    readCred: () => ({ ok: true, value: CRED }),
    resolveCredPath: () => 'C:/fake/credential.json',
    biliJget: async () => { netCalls++; return j },
    biliHeadersFor: () => ({ Cookie: 'SESSDATA=SD' }),
    classifyLoginResponse, classifyLoginError, UA, REF, LOGIN_ANON_HEADERS, CRED_FAIL_WHY,
  })
  const r = await lc()
  const json = JSON.stringify(r)
  out.cases[name] = {
    state: r.state, ok: r.ok, why: r.why, netCalls,
    leaked: FORBIDDEN.filter((k) => json.includes(k)),
    keys: Object.keys(r).sort(),
    expectState,
  }
}

// ② 网络异常分类也走公共函数（unknown，不泄原始 msg）。
{
  let netCalls = 0
  const lc = makeLoginCheckOnce({
    readCred: () => ({ ok: true, value: CRED }),
    resolveCredPath: () => 'C:/fake/credential.json',
    biliJget: async () => { netCalls++; const e = new Error('域名解析失败'); e.netKind = 'dns'; throw e },
    biliHeadersFor: () => ({}),
    classifyLoginResponse, classifyLoginError, UA, REF, LOGIN_ANON_HEADERS, CRED_FAIL_WHY,
  })
  const r = await lc()
  const json = JSON.stringify(r)
  out.cases.netError = { state: r.state, why: r.why, netCalls, leaked: FORBIDDEN.filter((k) => json.includes(k)), keys: Object.keys(r).sort() }
}

// ③ 本地无凭证：不发网络，明确报「本地没有凭证」。
{
  let netCalls = 0
  const lc = makeLoginCheckOnce({
    readCred: () => ({ ok: false, why: 'enoent' }),
    resolveCredPath: () => 'C:/fake/credential.json',
    biliJget: async () => { netCalls++; return { code: 0, data: { isLogin: true } } },
    biliHeadersFor: () => ({}),
    classifyLoginResponse, classifyLoginError, UA, REF, LOGIN_ANON_HEADERS, CRED_FAIL_WHY,
  })
  const r = await lc()
  // hasPhrase 用「产品源码抽出的 enoent 短语」判断（不写死字面量）：它证明调用点确实
  // 按 r.why 查了表；短语内容对不对由判据侧硬写的四条期望在 credFail 格里独立守护。
  out.cases.noCred = { state: r.state, why: r.why, netCalls, hasPhrase: String(r.why).includes(CRED_FAIL_WHY.enoent) }
}

// ④ readCred 四种失败各固定短语、nav=0、不泄字段名/路径。
out.cases.credFail = {}
for (const why of ['enoent', 'incomplete', 'bad-json', 'unreadable']) {
  let netCalls = 0
  const lc = makeLoginCheckOnce({
    readCred: () => ({ ok: false, why, missing: ['sessdata'] }),
    resolveCredPath: () => 'C:/fake/local/secret/credential.json',
    biliJget: async () => { netCalls++; return { code: 0, data: { isLogin: true } } },
    biliHeadersFor: () => ({}),
    classifyLoginResponse, classifyLoginError, UA, REF, LOGIN_ANON_HEADERS, CRED_FAIL_WHY,
  })
  const r = await lc()
  const json = JSON.stringify(r)
  out.cases.credFail[why] = {
    // expect = 产品源码抽出的表值；why = 抠出的 loginCheckOnce 实跑回包。
    //   两者相等只证明「调用点按 r.why 查了产品表」，不是独立双源。
    //   短语内容对不对由判据侧（verify.mjs C543）硬写的四条期望独立守护。
    state: r.state, why: r.why, netCalls, expect: CRED_FAIL_WHY[why],
    leaked: FORBIDDEN.filter((k) => json.includes(k)),
    hasPath: json.includes('fake/local') || json.includes('secret'),
    hasMissing: json.includes('sessdata'),
  }
}

// ⑤ -352 固定受限短语、与其余 unknown 不同、不引导重扫；对比普通 unknown。
{
  const mk = (j) => makeLoginCheckOnce({
    readCred: () => ({ ok: true, value: CRED }),
    resolveCredPath: () => 'C:/fake/credential.json',
    biliJget: async () => j,
    biliHeadersFor: () => ({}),
    classifyLoginResponse, classifyLoginError, UA, REF, LOGIN_ANON_HEADERS, CRED_FAIL_WHY,
  })
  const r352 = await mk({ code: -352, message: '受限敏感', data: {} })()
  const rUnknown = await mk({ code: 12345, message: '敏感', data: {} })()
  const json = JSON.stringify(r352)
  out.cases.restricted352 = {
    state: r352.state, why: r352.why, rescan: RESCAN.test(r352.why),
    differsFromUnknown: r352.why !== rUnknown.why, unknownWhy: rUnknown.why,
    leaked: FORBIDDEN.filter((k) => json.includes(k)),
  }
}

// ⑥ 路由最外层 catch：让 loginCheckOnce 抛含本机绝对路径+sessdata 字样的错误，
//    断言回包只有固定短语，不含该路径/字段名（日志另打安全版，不在回包里）。
{
  // 用假本机路径（避免真实用户名/盘符字面量触发 sync 的本机身份扫描）：
  //   C 不在盘符规则 [D-Z] 内，且不含真实用户名 —— 仍能测「回包不泄本机路径」。
  const SECRET_PATH = 'C:\\fake\\secret\\credential.json'
  const boom = async () => { throw new Error('读取 ' + SECRET_PATH + ' 失败：sessdata=LEAKME') }
  let logged = ''
  const logger = { warn: (m) => { logged = String(m) } }
  const route = makeRouteCatch(boom, logger)
  const r = await route()
  const json = JSON.stringify(r)
  out.cases.routeCatch = {
    state: r.state, why: r.why, keys: Object.keys(r).sort(),
    leaked: FORBIDDEN.filter((k) => json.includes(k)),
    hasPath: json.includes('fake/secret') || json.includes('secret'),
    hasLeakValue: json.includes('LEAKME'),
    fixedPhrase: r.why === '暂时无法确认：本地检查过程出错',
    loggedHasRedacted: logged.includes('[redacted]'),
    loggedHasPath: logged.includes('fake/secret') || logged.includes('secret'),
  }
}

console.log('C543_ROUTE_JSON=' + JSON.stringify(out))
