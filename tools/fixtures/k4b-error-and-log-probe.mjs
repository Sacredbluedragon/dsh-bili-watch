/**
 * K4 B 专用隔离取证夹具（派单 20261224-2052-astra，共同任务书 _临时/20261224-K4补证与随证修复/共同任务书.md）。
 *
 * 覆盖：X06-F08/F10/F13 错误回执路径与长度、D-O17/G03-F04 登录状态两来源同组对照、
 * B15-F02 mid 消费、C07-F06 doc 消费、D-O37 dry-run 静态边界、E05-F02 download.log 限长。
 * 纪律：全离线、临时 HOME/DEPS、合成路径与替身回包，不触真实账号/凭据/路径，不启动安装器/完整宿主。
 * stdout 一行 K4B_PROBE_JSON=<json>。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { join, dirname, win32 } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const CLIENT = readFileSync(join(ROOT, 'client.js'), 'utf8')
const PARAMS = readFileSync(join(ROOT, 'lib', 'params.mjs'), 'utf8')
const FETCH = readFileSync(join(ROOT, 'scripts', 'fetch-deps.mjs'), 'utf8')
const README = readFileSync(join(ROOT, 'README.md'), 'utf8')
const LOG_TAIL = await import(pathToFileURL(join(ROOT, 'lib', 'log-tail.mjs')).href)

const LONG = 'X'.repeat(400)
const profile = win32.join('T:\\', 'Users', 'FixtureReader').replaceAll('\\', '/')
const SECRET_PATH = profile + '/secret-video.mp4'
const out = { fatal: null, stages: {} }
const dirs = []

function mk(tag) {
  const d = mkdtempSync(join(tmpdir(), 'k4b-' + tag + '-'))
  dirs.push(d)
  return d
}
function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`)
  if (start < 0) return null
  let i = src.indexOf('(', start), depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  return end < 0 ? null : src.slice(start, end)
}

try {
  // ── X06-F10：合成坏/未知登录响应，核 CLI 错误出口是否仍拼原始 message/长文本/路径 ──
  {
    const d = mk('login')
    const home = join(d, 'home'), deps = join(d, 'deps')
    mkdirSync(join(home, 'bili-watch'), { recursive: true })
    mkdirSync(deps, { recursive: true })
    writeFileSync(join(home, 'bili-watch', 'credential.json'), JSON.stringify({ sessdata: 'S', bili_jct: 'J', buvid3: '3', buvid4: '4' }))
    const pre = join(d, 'preload.mjs')
    writeFileSync(pre, [
      "const MODE = process.env.K4B_MODE || ''",
      'const realFetch = globalThis.fetch',
      'globalThis.fetch = function (input, init) {',
      "  const raw = typeof input === 'string' ? input : String(input?.url ?? input)",
      "  if (!raw.includes('/x/web-interface/nav')) return realFetch(input, init)",
      "  if (MODE === 'expiredPath') return Promise.resolve(new Response(JSON.stringify({ code: -101, message: '登录失效 ' + process.env.K4B_LONG }), { status: 200, headers: { 'content-type': 'application/json' } }))",
      "  if (MODE === 'unknownPath') return Promise.resolve(new Response(JSON.stringify({ code: -799, message: '读文件失败 ' + process.env.K4B_LONG }), { status: 200, headers: { 'content-type': 'application/json' } }))",
      "  if (MODE === 'exceptionPath') return Promise.reject(new Error('打开 ' + process.env.K4B_LONG))",
      '  return realFetch(input, init)',
      '}',
    ].join('\n'))
    const cases = {}
    for (const mode of ['expiredPath', 'unknownPath', 'exceptionPath']) {
      const env = { ...process.env, DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_PROJ: deps,
        K4B_MODE: mode, K4B_LONG: SECRET_PATH + ' ' + LONG, NODE_OPTIONS: '--import ' + pathToFileURL(pre).href }
      const r = spawnSync(process.execPath, [LOOK, 'login', '--check'], { env, encoding: 'utf8', timeout: 30000 })
      const text = (r.stdout || '') + (r.stderr || '')
      const first = text.split('\n').find((l) => /^[✓✗?]/.test(l)) || ''
      cases[mode] = {
        rc: r.status, first,
        hasPath: text.includes(profile),
        hasLong: text.includes(LONG),
        len: first.length,
      }
    }
    out.stages.x06f10 = cases
  }

  // ── X06-F08：合成不存在路径的 CLI 失败回执（text/json 两出口） ──
  {
    const d = mk('cli')
    const home = join(d, 'home'), deps = join(d, 'deps')
    mkdirSync(home, { recursive: true }); mkdirSync(deps, { recursive: true })
    const cases = {}
    for (const [name, fmt] of [['text', 'text'], ['json', 'json']]) {
      const env = { ...process.env, DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_PROJ: deps }
      const r = spawnSync(process.execPath, [LOOK, 'local', SECRET_PATH, '--format', fmt], { env, encoding: 'utf8', timeout: 30000 })
      const text = (r.stdout || '') + (r.stderr || '')
      cases[name] = { rc: r.status, hasRawPath: text.includes(profile), hasAbsMarker: text.includes('$ABS'), hasLong: text.includes(LONG), sample: text.trim().slice(0, 200) }
    }
    out.stages.x06f08 = cases
  }

  // ── X06-F13：从 client.js 抠 fmtGenClearMsg 真求值，合成 why 路径/长文本 ──
  {
    const body = extractFn(CLIENT, 'fmtGenClearMsg')
    let fmt = null, evalErr = null
    try { fmt = new Function(`${body}; return fmtGenClearMsg`)() } catch (e) { evalErr = String(e?.message || e) }
    if (fmt) {
      const format = (n) => `${n} B`
      const dirty = `读取 ${SECRET_PATH} 失败：` + LONG
      const r = fmt(
        { removed: 1, bytes: 10, mode: 'permanent', skipped: [{ name: 'u', why: dirty }], failed: [{ name: 'v', why: dirty }], outsideNote: '锁在 ' + dirty },
        { ok: false, why: dirty }, format)
      const short = fmt({}, { ok: false, why: '正在被占用' }, format)
      out.stages.x06f13 = {
        dirty,
        hasRawPath: r.includes(profile),
        hasLong: r.includes(LONG),
        hasAbsMarker: r.includes('$ABS'),
        len: r.length,
        short,
      }
    } else out.stages.x06f13 = { evalErr }
  }

  // ── D-O17 / G03-F04 / B15-F02：来源不混淆的静态消费核对 ──
  {
    const depRowStart = CLIENT.indexOf('function DepRow(')
    const depRowEnd = CLIENT.indexOf('\n    // 参数分层', depRowStart)
    const depRow = depRowStart >= 0 ? CLIENT.slice(depRowStart, depRowEnd > depRowStart ? depRowEnd : depRowStart + 6000) : ''
    const pollFn = extractFn(CLIENT, 'pollStep')
    out.stages.loginSources = {
      depRowHasDetail: /humanizeDetail\(d\.detail\)/.test(depRow),
      depRowHasLoginCheck: /data-bl-login-check/.test(depRow),
      pollStepReadsMid: /\.mid\b/.test(pollFn || ''),
      clientReadsMid: /\bj\.data\.mid\b|\.mid\b/.test(CLIENT),
      paramsDocCount: (PARAMS.match(/\bdoc\s*:/g) || []).length,
      verifyParamsReadsDoc: /\.doc\b/.test(readFileSync(join(ROOT, 'tools', 'verify-params.mjs'), 'utf8')),
      helpReadsDoc: /\.doc\b/.test(CLIENT) || /\.doc\b/.test(LOOK),
    }
  }

  // ── D-O37：dry-run 分支静态边界与 README 口径核对 ──
  {
    const dryReturn = FETCH.match(/if \(DRY\) return/g) || []
    out.stages.dO37 = {
      dryReturnCount: dryReturn.length,
      logDryGuard: /function log\(msg\)\s*\{\s*if \(DRY\) return/.test(FETCH),
      lockDryGuard: /if \(!DRY\) acquireLock\(\)/.test(FETCH),
      readmeHasBoundary: README.includes('不建目录、不下载、不安装、不写日志/回执/配置'),
      readmeHasLogTail: README.includes('超过 256 KiB 时自动只保留最近约一半的完整行'),
      hasWininetProxyProbe: /function wininetProxy\(/.test(FETCH),
    }
  }

  // ── E05-F02：appendBoundedLog 短日志 + 超限截尾 + 超长单行，读回验证 ──
  {
    const d = mk('log')
    const f = join(d, 'download.log')
    const opt = { maxBytes: 200, keepBytes: 100 }
    const r1 = LOG_TAIL.appendBoundedLog(f, 'line-1', opt)
    const r2 = LOG_TAIL.appendBoundedLog(f, 'line-2', opt)
    const short = readFileSync(f, 'utf8')
    for (let i = 3; i <= 60; i++) LOG_TAIL.appendBoundedLog(f, `line-${i}`, opt)
    const capped = readFileSync(f, 'utf8')
    const cappedLines = capped.trimEnd().split('\n')
    // 最后一行超长（> maxBytes）的极端场景，不产生无限增长
    const f2 = join(d, 'huge.log')
    LOG_TAIL.appendBoundedLog(f2, 'H'.repeat(5000), opt)
    const huge = readFileSync(f2, 'utf8')
    out.stages.e05f02 = {
      shortLines: short.trimEnd().split('\n'),
      r1: { trimmed: r1.trimmed, size: r1.size },
      r2: { trimmed: r2.trimmed, size: r2.size },
      cappedSize: Buffer.byteLength(capped),
      cappedFirst: cappedLines[0],
      cappedLast: cappedLines[cappedLines.length - 1],
      cappedAllComplete: cappedLines.every((l) => /^line-\d+$/.test(l)),
      cappedHasRecent: capped.includes('line-60'),
      cappedHasOld: capped.includes('line-1\n'),
      files: readdirSync(d).sort(),
      hugeSize: Buffer.byteLength(huge),
      hugeBounded: Buffer.byteLength(huge) <= opt.maxBytes,
    }
  }
  out.fatal = null
} catch (e) {
  out.fatal = String((e && e.stack) || e)
} finally {
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
}
console.log('K4B_PROBE_JSON=' + JSON.stringify(out))
