/**
 * K3-A 隔离夹具：A07-F04（保存前纯校验、零写一半、空/坏/超限 body 拒绝）、
 * A07-F01（写请求 Origin + Content-Type + Host + 真实对端地址；桌面壳无 Origin 兼容与
 *          无对端/非回环拒绝、GET 只读不误伤）、C07-F04（调参回退默认值现算提示与消退、不写回）。
 *
 * 全程临时目录 + 拦截全局 fetch（任何外调一律记为失败证据并拒绝），不碰真实配置/网络。
 * stdout 只输出一行 JSON（供 verify.mjs runFixture 解析）：{ ok, fatal, checks, failures, stats }。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'
import { tuningFallbackProblems, tuningDefaults } from '../../lib/tuning.mjs'
const TUNING_DEF = tuningDefaults()

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k3a-config-'))
const checks = {}
const failures = []
function check(name, cond, detail) {
  checks[name] = { pass: !!cond, ...(detail !== undefined ? { detail } : {}) }
  if (!cond) failures.push(name)
}
const writeFile = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, 'utf8') }
const CFG_NAMES = ['deps-config.json', 'ui-config.json', 'cache-config.json']
let deps = ''
const cfgPath = (name) => path.join(deps, name)
const snapshotCfg = () => Object.fromEntries(CFG_NAMES.map((n) => {
  const p = cfgPath(n)
  return [n, fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null]
}))
const sameSnapshot = (a, b) => CFG_NAMES.every((n) => a[n] === b[n])

let fatal = null
let stats = {}
const origFetch = globalThis.fetch
const fetchCalls = []
let server = null

try {
  const home = path.join(tmp, 'home')
  deps = path.join(tmp, 'deps')
  const proj = path.join(tmp, 'proj')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(deps, { recursive: true })
  fs.mkdirSync(proj, { recursive: true })
  process.env.DSH_HOME = home
  process.env.BILI_WATCH_DEPS = deps
  process.env.BILI_WATCH_PROJ = proj
  delete process.env.BILI_WATCH_CACHE

  globalThis.fetch = (...args) => {
    fetchCalls.push(String(args[0]))
    return Promise.reject(new Error('OFFLINE_PROBE_NO_FETCH'))
  }

  const originalLog = console.log
  const originalError = console.error
  const originalWarn = console.warn
  const quietDsh = (s) => String(s ?? '').startsWith('[dsh-bili-watch]')
  console.log = (...args) => { if (!quietDsh(args[0])) originalLog(...args) }
  console.error = (...args) => { if (!quietDsh(args[0])) originalError(...args) }
  console.warn = (...args) => { if (!quietDsh(args[0])) originalWarn(...args) }

  const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  let route = null
  const ctx = fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (r) => { route = r; return () => {} } },
    commands: { register() {} },
    on() {},
    get() { return null },
    logger: { info() {}, warn() {}, error() {} },
  } })
  try { mod.apply(ctx) } catch (e) { throw new Error('APPLY_THREW:' + String(e?.message || e)) }
  try { delete mod.apply } catch {}
  if (!route || typeof route.handler !== 'function') throw new Error('NO_ROUTE')

  const trace = []
  async function callRoute({ method = 'POST', url = '/api/bili-watch/config', raw, headers = {}, socketMode = '127.0.0.1', emit = 'end' } = {}) {
    const entry = { method, url, rawLen: raw === undefined ? -1 : String(raw).length, rawHead: String(raw ?? '').slice(0, 40), socketMode, done: false }
    trace.push(entry)
    stats.trace = trace
    const r = new EventEmitter()
    r.method = method
    r.url = url
    r.headers = { host: '127.0.0.1', 'content-type': 'application/json', ...headers }
    for (const k of Object.keys(r.headers)) if (r.headers[k] === undefined) delete r.headers[k]
    if (socketMode === 'none') r.socket = undefined
    else if (socketMode === 'empty') r.socket = {}
    else r.socket = { remoteAddress: socketMode }
    let code = 0
    let body = ''
    const res = {
      writableEnded: false,
      destroyed: false,
      writeHead(c) { code = c },
      setHeader() {},
      getHeader() { return undefined },
      end(s) { body += s === undefined || s === null ? '' : String(s); this.writableEnded = true },
    }
    const p = route.handler(r, res)
    if (raw !== undefined) {
      setImmediate(() => {
        if (raw !== '') r.emit('data', Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8'))
        if (emit === 'end') r.emit('end')
        else r.emit('close')
      })
    }
    await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('ROUTE_TIMEOUT ' + url)), 15000))])
    let json = null
    try { json = body ? JSON.parse(body) : null } catch {}
    entry.done = true
    entry.code = code
    return { code, json, raw: body }
  }

  // ── 1. A07-F04：空 body / 空对象 → 零写盘 ──────────────────────────
  writeFile(cfgPath('ui-config.json'), JSON.stringify({ hintDismissed: true }))
  writeFile(cfgPath('cache-config.json'), JSON.stringify({ deleteMode: 'permanent' }))
  writeFile(cfgPath('deps-config.json'), JSON.stringify({ textLimit: 4000, marker: 'keep' }))
  const s0 = snapshotCfg()
  const e1 = await callRoute({ raw: '' })
  const e2 = await callRoute({ raw: '{}' })
  check('config_empty_body_no_write', e1.code === 200 && e1.json?.ok === true && e2.code === 200 && e2.json?.ok === true
    && sameSnapshot(s0, snapshotCfg()), { e1: e1.code, e2: e2.code })
  check('config_empty_response_keeps_actual_config', e1.json.data.hintDismissed === true
    && e1.json.data.tuning.textLimit === 4000
    && JSON.parse(fs.readFileSync(cfgPath('cache-config.json'), 'utf8')).deleteMode === 'permanent', { data: e1.json.data })

  // ── 2. 跨文件混合坏字段：一个都不写 ────────────────────────────────
  const longOut = path.join(tmp, 'out') + '/' + 'a'.repeat(600)
  const mixCases = [
    ['ui_plus_bad_deleteMode', { hintDismissed: false, deleteMode: 'bogus' }],
    ['ui_plus_long_defaultOut', { hintDismissed: false, defaultOut: longOut }],
    ['ui_plus_bad_tuning_range', { hintDismissed: false, textLimit: 10 }],
    ['cache_plus_bad_tuning_type', { autoClean: false, asrMaxSec: 'not-a-number' }],
    ['defaultOut_plus_bad_tuning_enum', { defaultOut: path.join(tmp, '合法新目录'), asrDevice: 'cuda-v100' }],
    ['non_bool_ui', { hintDismissed: 'false' }],
    ['negative_days', { days: -1 }],
    ['string_maxMb', { maxMb: 'abc' }],
    ['nan_textLimit_float', { textLimit: 1.5 }],
    ['null_wrong_defaultOut_shape_not_json', [1, 2]],
    ['json_null', null],
    ['json_number', 123],
  ]
  const mixResults = []
  for (const [label, payload] of mixCases) {
    const before = snapshotCfg()
    const raw = typeof payload === 'string' ? payload : JSON.stringify(payload)
    const r = await callRoute({ raw })
    const after = snapshotCfg()
    mixResults.push({ label, code: r.code, unchanged: sameSnapshot(before, after) })
    check('mix_no_partial_' + label, r.code === 400 && sameSnapshot(before, after) && r.json?.ok === false, { code: r.code, body: r.raw?.slice(0, 200) })
  }
  // 大 JSON 且含合法 ui 字段：以前会当 {} 写默认！
  const bigChineseRaw = JSON.stringify({ hintDismissed: false, pad: '中'.repeat(30000) })
  check('fixture_big_body_is_over_64KB_bytes_under_64K_chars',
    Buffer.byteLength(bigChineseRaw, 'utf8') > 65536 && bigChineseRaw.length < 65536,
    { bytes: Buffer.byteLength(bigChineseRaw, 'utf8'), chars: bigChineseRaw.length })
  {
    const before = snapshotCfg()
    const r = await callRoute({ raw: bigChineseRaw })
    check('config_big_body_413_no_write_not_treated_as_empty', r.code === 413 && r.json?.ok === false
      && !r.raw.includes('中中') && sameSnapshot(before, snapshotCfg()), { code: r.code, why: r.json?.why })
  }
  {
    const before = snapshotCfg()
    const rBad = await callRoute({ raw: '{ "hintDismissed": false' })
    const rAborted = await callRoute({ raw: '{"hintDismissed":false', emit: 'close' })
    const rPrim = await callRoute({ raw: 'true' })
    check('config_bad_json_and_aborted_no_write', rBad.code === 400 && rAborted.code === 400 && rPrim.code === 400
      && sameSnapshot(before, snapshotCfg()), { codes: [rBad.code, rAborted.code, rPrim.code] })
  }

  // 合法混合写入 & 恢复默认
  {
    const goodOut = path.join(tmp, 'good-out')
    const r = await callRoute({ raw: JSON.stringify({
      hintDismissed: false, deleteMode: 'recycle', autoClean: true, days: 14, maxMb: 2048,
      defaultOut: goodOut, textLimit: 5000, asrMaxSec: null,
    }) })
    const ui = JSON.parse(fs.readFileSync(cfgPath('ui-config.json'), 'utf8'))
    const cc = JSON.parse(fs.readFileSync(cfgPath('cache-config.json'), 'utf8'))
    const dc = JSON.parse(fs.readFileSync(cfgPath('deps-config.json'), 'utf8'))
    check('config_valid_combined_persists_all', r.code === 200 && r.json?.ok === true
      && ui.hintDismissed === false && cc.deleteMode === 'recycle' && cc.autoClean === true && cc.days === 14 && cc.maxMb === 2048
      && dc.defaultOut === goodOut && dc.textLimit === 5000 && !('asrMaxSec' in dc)
      && dc.marker === 'keep' && dc.defaultOut === goodOut, { code: r.code, dc, cc, ui })
    const rReset = await callRoute({ raw: JSON.stringify({ textLimit: null }) })
    const dc2 = JSON.parse(fs.readFileSync(cfgPath('deps-config.json'), 'utf8'))
    check('config_tuning_null_restores_default', rReset.code === 200 && !('textLimit' in dc2)
      && rReset.json.data.tuning.textLimit === TUNING_DEF.textLimit, { code: rReset.code, dc2, textLimit: rReset.json.data?.tuning?.textLimit })
  }

  // ── 3. 其它写端点：坏 body / 缺目标在删改与 spawn 前拒绝 ─────────────
  const sentinelFile = path.join(deps, 'sentinel-data.txt')
  writeFile(sentinelFile, 'SENTINEL-DO-NOT-DELETE')
  {
    const rb = await callRoute({ url: '/api/bili-watch/delete', raw: '{broken' })
    const rc = await callRoute({ url: '/api/bili-watch/cache/clear', raw: '{broken' })
    const rd = await callRoute({ url: '/api/bili-watch/cache/clear', raw: '{"days":-3}' })
    check('delete_and_clear_reject_bad_body_keep_files', rb.code === 400 && rc.code === 400 && rd.code === 400
      && fs.existsSync(sentinelFile), { codes: [rb.code, rc.code, rd.code] })
    const emptyDel = await callRoute({ url: '/api/bili-watch/delete', raw: '{}' })
    check('delete_empty_object_keeps_panel_skipped_contract', emptyDel.code === 200 && emptyDel.json?.data?.status === 'skipped'
      && fs.existsSync(sentinelFile), { code: emptyDel.code, body: emptyDel.raw?.slice(0, 160) })
    const dlCases = [
      '', '{}', '{"target":""}', '{"target":123}', '{"targets":[]}', '{"targets":["   "]}',
    ]
    const codes = []
    let allNoSpawnMsg = true
    for (const raw of dlCases) {
      const r = await callRoute({ url: '/api/bili-watch/download', raw })
      codes.push(r.code)
      if (r.code !== 400 || !/未启动任何下载/.test(String(r.json?.why || ''))) allNoSpawnMsg = false
    }
    check('download_missing_or_bad_target_400_before_spawn', codes.every((c) => c === 400) && allNoSpawnMsg
      && !fs.existsSync(path.join(deps, 'download.log')), { codes })
    const rp = await callRoute({ url: '/api/bili-watch/login/poll', raw: '{bad' })
    const rpEmpty = await callRoute({ url: '/api/bili-watch/login/poll', raw: '{}' })
    check('login_poll_bad_json_400_no_network', rp.code === 400 && rpEmpty.code === 200
      && rpEmpty.json?.state === 'error' && fetchCalls.length === 0, { codes: [rp.code, rpEmpty.code], fetchCalls: fetchCalls.length })
  }

  // ── 4. A07-F01：Origin / Content-Type / Host / 对端地址 ──────────────
  {
    const noPeer = await callRoute({ socketMode: 'none', headers: { origin: 'http://127.0.0.1' }, raw: '{"hintDismissed":true}' })
    const emptyPeer = await callRoute({ socketMode: 'empty', headers: { origin: 'http://127.0.0.1' }, raw: '{"hintDismissed":true}' })
    check('origin_post_without_peer_rejected', noPeer.code === 403 && emptyPeer.code === 403
      && /无法确认对端地址/.test(String(noPeer.json?.error || noPeer.json?.why || '')), { codes: [noPeer.code, emptyPeer.code], body: noPeer.raw })
    const sAfterNoPeer = snapshotCfg()
    const getNoPeer = await callRoute({ method: 'GET', url: '/api/bili-watch/config', socketMode: 'none' })
    check('origin_get_without_peer_allowed', getNoPeer.code === 200 && sameSnapshot(sAfterNoPeer, snapshotCfg()), { code: getNoPeer.code })
    const nonLoop = await callRoute({ socketMode: '192.168.1.50', headers: { origin: 'http://127.0.0.1' }, raw: '{}' })
    check('origin_non_loopback_peer_rejected', nonLoop.code === 403, { code: nonLoop.code })
    const crossSiteNoOrigin = await callRoute({ headers: { 'sec-fetch-site': 'cross-site' }, raw: '{}' })
    check('origin_cross_site_sec_fetch_rejected', crossSiteNoOrigin.code === 403, { code: crossSiteNoOrigin.code })
    const evilOrigin = await callRoute({ headers: { origin: 'http://evil.example' }, raw: '{}' })
    check('origin_cross_origin_header_rejected', evilOrigin.code === 403, { code: evilOrigin.code })
    const noJsonCt = await callRoute({ headers: { 'content-type': 'text/plain' }, raw: '{}' })
    check('origin_non_json_content_type_rejected', noJsonCt.code === 403, { code: noJsonCt.code })
    const dnsRebind = await callRoute({ headers: { host: 'evil.example:3080' }, raw: '{}' })
    check('origin_non_loopback_host_rejected', dnsRebind.code === 403, { code: dnsRebind.code })
  }
  // 真 TCP IncomingMessage（模拟桌面壳无 Origin、有 Origin）经真 http server 回调转交宿主 handler
  {
    server = http.createServer((req, res) => { route.handler(req, res).catch(() => { if (!res.writableEnded) res.end('{}') }) })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    const localReq = (headers, bodyStr) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/bili-watch/config', method: 'POST', headers }, (res) => {
        let b = ''
        res.on('data', (c) => { b += c })
        res.on('end', () => { let j = null; try { j = JSON.parse(b) } catch {} resolve({ code: res.statusCode, json: j }) })
      })
      req.on('error', reject)
      req.end(bodyStr)
    })
    const rSame = await localReq({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, '{}')
    const rNoOrigin = await localReq({ host: `127.0.0.1:${port}`, 'content-type': 'application/json' }, '{}')
    check('origin_real_socket_same_origin_and_desktop_no_origin_pass', rSame.code === 200 && rNoOrigin.code === 200,
      { codes: [rSame.code, rNoOrigin.code] })
  }

  // ── 5. C07-F04：调参回退提示与配置生命周期 ─────────────────────────
  {
    const sentinelSecret = 'oops-secret-value-99'
    const badCfg = { textLimit: sentinelSecret, asrMaxSec: 99999, asrDevice: 'cuda-secret', maxFrames: 500, asrTimeoutSec: 600, marker: 'stay' }
    const rawBadCfg = JSON.stringify(badCfg)
    writeFile(cfgPath('deps-config.json'), rawBadCfg)
    const st1 = await callRoute({ method: 'GET', url: '/api/bili-watch/status' })
    const st2 = await callRoute({ method: 'GET', url: '/api/bili-watch/status' })
    const w1 = (st1.json?.data?.warnings || []).map(String)
    const tuneW1 = w1.filter((s) => s.startsWith('调参项 '))
    const tuneW2 = ((st2.json?.data?.warnings || []).map(String)).filter((s) => s.startsWith('调参项 '))
    const mentioned = ['textLimit', 'asrMaxSec', 'asrDevice'].every((k) => tuneW1.some((s) => s.includes(k)))
    const defaultsShown = tuneW1.some((s) => s.includes(String(TUNING_DEF.textLimit)))
      && tuneW1.some((s) => s.includes(String(TUNING_DEF.asrMaxSec)))
      && tuneW1.some((s) => s.includes(TUNING_DEF.asrDevice))
    check('tuning_fallback_warnings_exact_items_and_defaults', st1.code === 200 && tuneW1.length === 3 && mentioned && defaultsShown
      && !tuneW1.some((s) => s.includes('maxFrames')) && !w1.some((s) => s.includes(sentinelSecret))
      && !tuneW1.some((s) => s.includes(deps)) && st1.json.data.tuning.textLimit === TUNING_DEF.textLimit
      && st1.json.data.tuning.asrMaxSec === TUNING_DEF.asrMaxSec && st1.json.data.tuning.maxFrames === 500
      && st1.json.data.tuning.asrTimeoutSec === 600, { tuneW1, tuning: st1.json?.data?.tuning })
    check('tuning_fallback_warnings_no_stacking_and_disk_untouched', tuneW2.length === 3
      && fs.readFileSync(cfgPath('deps-config.json'), 'utf8') === rawBadCfg)

    // 修好两个，剩一个；再全部修好 → 提示对应消退
    writeFile(cfgPath('deps-config.json'), JSON.stringify({ textLimit: 4800, asrMaxSec: 1800, asrDevice: 'cuda-secret' }))
    const stFix2 = await callRoute({ method: 'GET', url: '/api/bili-watch/status' })
    const tuneWFix2 = (stFix2.json.data.warnings || []).map(String).filter((s) => s.startsWith('调参项 '))
    check('tuning_fallback_warnings_shrink_on_partial_fix', tuneWFix2.length === 1 && tuneWFix2[0].includes('asrDevice'), { tuneWFix2 })
    writeFile(cfgPath('deps-config.json'), JSON.stringify({ textLimit: 4800, asrMaxSec: 1800, asrDevice: 'auto' }))
    const stFixAll = await callRoute({ method: 'GET', url: '/api/bili-watch/status' })
    const tuneWFixAll = (stFixAll.json.data.warnings || []).map(String).filter((s) => s.startsWith('调参项 '))
    check('tuning_fallback_warnings_clear_when_fixed', tuneWFixAll.length === 0 && stFixAll.json.data.tuning.textLimit === 4800, { warnings: stFixAll.json.data.warnings })

    // 整份坏 JSON：走既有 cfgWarnings，不混成调参项提示
    writeFile(cfgPath('deps-config.json'), '{"textLimit":')
    const stCorrupt = await callRoute({ method: 'GET', url: '/api/bili-watch/status' })
    const wCorr = (stCorrupt.json.data.warnings || []).map(String)
    check('tuning_corrupt_file_uses_cfgWarnings_not_field_list', wCorr.some((s) => /配置|deps-config/.test(s))
      && wCorr.filter((s) => s.startsWith('调参项 ')).length === 0, { warnings: wCorr })
  }
  {
    const p = tuningFallbackProblems({ textLimit: 50, asrDevice: 'invalid-x', maxFrames: null, asrMaxSec: undefined })
    check('tuning_fallback_problems_pure_skips_null_undefined', p.length === 2 && !JSON.stringify(p).includes('invalid-x')
      && tuningFallbackProblems({}).length === 0 && tuningFallbackProblems(null).length === 0, { p })
  }
  // ── 6. 互审 P1 回归：days/maxMb/autoClean/defaultOut 严格类型，拒绝假成功；超限不等 end ──
  {
    const badCfgBodies = [
      '{"days":"7"}', '{"days":true}', '{"days":[7]}', '{"days":null}',
      '{"maxMb":"2048"}', '{"autoClean":null}', '{"defaultOut":null}',
    ]
    const badCodes = []
    const sBefore = snapshotCfg()
    let all400Unchanged = true
    for (const raw of badCfgBodies) {
      const r = await callRoute({ raw })
      badCodes.push(r.code)
      if (r.code !== 400 || r.json?.ok !== false || !sameSnapshot(sBefore, snapshotCfg())) all400Unchanged = false
    }
    check('config_strict_number_fields_reject_string_bool_array_null', all400Unchanged, { codes: badCodes })

    const badClear = [
      '{"days":"7"}', '{"days":true}', '{"days":[7]}', '{"days":null}',
      '{"maxMb":"2048"}', '{"autoClean":"yes"}',
    ]
    const clearCodes = []
    let clearOk = true
    for (const raw of badClear) {
      const r = await callRoute({ url: '/api/bili-watch/cache/clear', raw })
      clearCodes.push(r.code)
      if (r.code !== 400 || !sameSnapshot(sBefore, snapshotCfg()) || !fs.existsSync(sentinelFile)) clearOk = false
    }
    const goodClear = await callRoute({ url: '/api/bili-watch/cache/clear', raw: '{"days":9,"maxMb":300,"autoClean":false}' })
    const savedCc = JSON.parse(fs.readFileSync(cfgPath('cache-config.json'), 'utf8'))
    check('clear_strict_fields_reject_and_valid_autoClean_persist', clearOk && goodClear.code === 200
      && savedCc.days === 9 && savedCc.maxMb === 300 && savedCc.autoClean === false, { clearCodes, goodCode: goodClear.code, savedCc })

    // 只发 data（超 64KB）不 emit end/close：必须在 2 秒内立即回 413，不得等流结束
    {
      const r = new EventEmitter()
      r.method = 'POST'; r.url = '/api/bili-watch/config'; r.socket = { remoteAddress: '127.0.0.1' }
      r.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
      let code = 0, body = ''
      const res = { writableEnded: false, destroyed: false, writeHead(c) { code = c }, setHeader() {}, getHeader() { return undefined }, end(s) { body += s || ''; this.writableEnded = true } }
      const beforeOversize = snapshotCfg()
      const p = route.handler(r, res)
      setImmediate(() => { r.emit('data', Buffer.from('x'.repeat(70000))) })
      let timedOut = false
      await Promise.race([p, new Promise((resolve) => setTimeout(() => { timedOut = true; resolve() }, 2000))])
      check('oversize_413_immediate_without_end', !timedOut && code === 413 && sameSnapshot(beforeOversize, snapshotCfg()),
        { timedOut, code, body: body.slice(0, 120) })
    }
  }
  stats.fetchCalls = fetchCalls.length
  console.log = originalLog
  console.error = originalError
  console.warn = originalWarn
} catch (e) {
  fatal = String(e?.stack || e)
  console.log = () => {}
  console.error = () => {}
}

try {
  globalThis.fetch = origFetch
  if (server) server.close()
} catch {}

const ok = !fatal && failures.length === 0
process.stdout.write(JSON.stringify({ ok, fatal, checks, failures, stats }))
if (tmp.startsWith(path.join(os.tmpdir(), 'k3a-config-'))) {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
process.exitCode = ok ? 0 : 1
