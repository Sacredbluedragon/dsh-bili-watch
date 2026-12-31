/**
 * K4-A 隔离补证夹具（须经 `node --require k4a-cp-net-stub.cjs k4a-error-status-cache-probe.mjs` 运行）：
 *   - 组 1 回包观察：A07-F02、F10-02、X08-F02、X08-F03（合成异常与正常对照，核实际出口、字段、长度与用户可见文本）
 *   - 组 2 缓存并排：D-O27、X07-F01（doctor fresh vs 面板缓存），X07-F10/F11 同现场单记
 *   - 组 3 删除与缓存：D-O31（凭证删除后 lastRun 与登录态）、D-O32（删除/失败后 GPU 缓存与后续探测）
 *   - 组 4 慢检静态：H03-F01 的实算在 verify 内或单独脚本做，本夹具不跑任何测试套件
 * 全程合成目录与假依赖、假子进程、假 fetch，零外网、零真 Python/nvidia-smi、零真实账号。
 * 输出一行 `K4A_JSON=<json>`，含 checks（每项 {pass, detail}）、failures、facts（供报告引用的原始事实摘要）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'
import { ASR_IMPORT_CODE, OCR_IMPORT_CODE, PYTHON_PROBE_ENV } from '../../lib/py-env-plan.mjs'
import { doctorReport } from '../../lib/doctor.mjs'
import { runExecFileSync } from '../../lib/exec.mjs'
import { classifyProbeFailure, PROBE_STATUS } from '../../lib/ffmpeg-policy.mjs'
import { initFailureWhy, initDiagnostic } from '../../lib/cache-path.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k4a-probe-'))
const checks = {}
const facts = {}
const failures = []
function check(name, cond, detail) {
  checks[name] = { pass: !!cond, ...(detail !== undefined ? { detail } : {}) }
  if (!cond) failures.push(name)
}
const writeFile = (p, s = '') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, 'utf8') }
const readCalls = (logFile) => {
  if (!fs.existsSync(logFile)) return []
  return fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return { bad: l } } })
}
const countKind = (calls, kind) => calls.filter((c) => c.kind === kind).length

// 合成异常材料（全部虚构，不含真实用户路径/凭据）
const SYNTH_DIR = path.join(tmp, 'synthetic-private-user', 'deep-dir')
const SYNTH_ABS = path.join(SYNTH_DIR, 'app.py')
const fakeValue = 'synthetic_diagnostic_cookie_042'
const SECRET = 'sessdata=' + fakeValue
const LONG = '超长诊断尾段'.repeat(900) // 6300 字符
const PII_MSG = `上游返回异常 at ${SYNTH_ABS} 凭据 ${SECRET} 附件 ${LONG}`
const hasPiiLeak = (s) => String(s || '').includes('synthetic-private-user') || String(s || '').includes(fakeValue)

// 真 client.js 函数体抽取（vm 求值，不手抄逻辑）
function sliceFn(src, fnName) {
  const at = src.indexOf(`function ${fnName}(`)
  if (at < 0) throw new Error(`FN_NOT_FOUND:${fnName}`)
  let i = src.indexOf('{', at), depth = 0, q = '', esc = false
  for (; i < src.length; i++) {
    const c = src[i]
    if (q) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === q) q = ''
      continue
    }
    if (c === "'" || c === '"' || c === '`') { q = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(at, i + 1) }
  }
  throw new Error(`FN_UNCLOSED:${fnName}`)
}

let fatal = null
let outObj = null
const stateFile = path.join(tmp, 'cp-state.json')
const callLog = path.join(tmp, 'cp-calls.jsonl')
process.env.K4A_STATE_FILE = stateFile
process.env.K4A_CALLS_LOG = callLog
const setState = (patch) => {
  const cur = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  fs.writeFileSync(stateFile, JSON.stringify({ ...cur, ...patch }), 'utf8')
}
const resetCalls = () => { if (fs.existsSync(callLog)) fs.rmSync(callLog, { force: true }) }
const getCalls = () => readCalls(callLog)

try {
  const home = path.join(tmp, 'home')
  const deps = path.join(tmp, 'deps')
  const proj = path.join(tmp, 'proj')
  const cache = path.join(tmp, 'cache-root', 'bili_watch_71675f71')
  const stubBin = path.join(tmp, 'stub-bin')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(deps, { recursive: true })
  fs.mkdirSync(proj, { recursive: true })
  fs.mkdirSync(stubBin, { recursive: true })

  const IS_WIN = process.platform === 'win32'
  const pyRel = IS_WIN ? ['Scripts', 'python.exe'] : ['bin', 'python']
  const asrPy = path.join(deps, '.venv-asr', ...pyRel)
  const ocrPy = path.join(deps, '.venv-ocr', ...pyRel)
  const spAsr = path.join(deps, '.venv-asr', ...(IS_WIN ? ['Lib', 'site-packages'] : ['lib', 'python3.12', 'site-packages']))
  writeFile(asrPy, 'synthetic-python')
  writeFile(ocrPy, 'synthetic-python')
  writeFile(path.join(deps, '_bili-asr.py'), '# synth\n')
  writeFile(path.join(proj, '_bili-asr.py'), '# synth\n')
  writeFile(path.join(deps, IS_WIN ? 'yt-dlp.exe' : 'yt-dlp'), 'synthetic-ytdlp')
  const ffmpegBin = path.join(stubBin, IS_WIN ? 'ffmpeg.exe' : 'ffmpeg')
  const ffprobeBin = path.join(stubBin, IS_WIN ? 'ffprobe.exe' : 'ffprobe')
  writeFile(ffmpegBin, 'synthetic-ffmpeg')
  writeFile(ffprobeBin, 'synthetic-ffprobe')
  writeFile(path.join(spAsr, 'faster_whisper', '__init__.py'), '# synth\n')
  writeFile(path.join(spAsr, 'rapidocr', '__init__.py'), '# synth\n')

  process.env.DSH_HOME = home
  process.env.BILI_WATCH_DEPS = deps
  process.env.BILI_WATCH_PROJ = proj
  process.env.BILI_WATCH_CACHE = cache
  process.env.BILI_WATCH_FFMPEG = ffmpegBin
  process.env.BILI_WATCH_FFPROBE = ffprobeBin
  process.env.PATH = stubBin // PATH 里没有真 nvidia-smi/python/ffmpeg；preload 也全拦

  fs.writeFileSync(stateFile, JSON.stringify({ pyVersionOk: true, asrImportOk: false, ocrImportOk: true, probeGpuDllOk: false, smiMode: 'card', ffmpegOk: true, pipExitCode: 0 }), 'utf8')

  const fetchCalls = []
  let fetchMode = { kind: 'reject' }
  globalThis.fetch = async (url) => {
    const u = String(url)
    fetchCalls.push(u)
    if (fetchMode.kind === 'throw') {
      throw new Error(PII_MSG)
    }
    if (fetchMode.kind === 'qr-ok' && u.includes('/qrcode/generate')) {
      return { ok: true, json: async () => ({ code: 0, data: { url: 'https://passport.bilibili.com/h5-app/passport/login/scan?navhide=1&qrcode_key=SYNTHKEY123', qrcode_key: 'SYNTHKEY123' } }) }
    }
    if (fetchMode.kind === 'poll-unknown') {
      return { ok: true, headers: { getSetCookie: () => [] }, json: async () => ({ code: 0, message: PII_MSG, data: {} }) }
    }
    if (fetchMode.kind === 'poll-waiting') {
      return { ok: true, headers: { getSetCookie: () => [] }, json: async () => ({ code: 0, data: { code: 86101 } }) }
    }
    throw new Error('K4A unexpected fetch blocked: ' + u)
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
  let toolDef = null
  const ctx = fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (r) => { route = r; return () => {} } },
    commands: { register() {} },
    tools: { register: (t) => { toolDef = t; return () => {} } },
    on() {},
    get() { return null },
    logger: { info() {}, warn() {}, error() {} },
  } })
  mod.apply(ctx)
  try { delete mod.apply } catch {}
  if (!route || typeof route.handler !== 'function') throw new Error('NO_ROUTE')

  async function callRoute({ method = 'GET', url = '/api/bili-watch/status', raw } = {}) {
    const r = new EventEmitter()
    r.method = method
    r.url = url
    r.headers = { host: '127.0.0.1', ...(raw !== undefined ? { 'content-type': 'application/json' } : {}) }
    r.socket = { remoteAddress: '127.0.0.1' }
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
        r.emit('data', Buffer.from(String(raw), 'utf8'))
        r.emit('end')
      })
    }
    await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('ROUTE_TIMEOUT ' + url)), 20000))])
    let json = null
    try { json = body ? JSON.parse(body) : null } catch {}
    return { code, json, raw: body }
  }

  // ════ 组 1：回包观察（A07-F02、F10-02、X08-F02、X08-F03）════
  fetchMode = { kind: 'reject' }
  // 放一个 deps 锁文件让 /status lock 字段非空（depsLockFile = dirname(DEPS)/.fetch-deps.lock）
  writeFile(path.join(tmp, '.fetch-deps.lock'), JSON.stringify({ pid: process.pid, target: 'deps-migration', startedAt: new Date().toISOString() }))
  const sNormal = await callRoute({ url: '/api/bili-watch/status' })
  const nd = sNormal.json?.data || {}
  const credTopKeys = Object.keys(nd.credential || {}).sort()
  const lockKeys = nd.lock ? Object.keys(nd.lock).sort() : []
  const asrRow = (nd.deps || []).find((r) => r.id === 'asr')
  check('x08f02_status_credential_lock_no_file_path_fields',
    sNormal.code === 200 && sNormal.json?.ok === true
    && !credTopKeys.includes('path') && credTopKeys.every((k) => ['exists', 'state', 'updatedAt', 'ageDays', 'missing'].includes(k))
    && (lockKeys.length === 0 || lockKeys.every((k) => ['pid', 'target', 'startedAt'].includes(k)))
    && !JSON.stringify(nd.lock || {}).includes('deps.lock'),
    { credTopKeys, lockKeys })
  check('x08f02_normal_operable_paths_not_masked',
    typeof nd.cache?.dir === 'string' && nd.cache.dir.includes(path.basename(path.dirname(cache)))
    && typeof asrRow?.path === 'string' && asrRow.path.includes('.venv-asr')
    && !String(nd.cache.dir).includes('$ABS'),
    { cacheDir: nd.cache?.dir, asrPath: asrRow?.path })

  // X08-F03 外层 500 catch（login/qr fetch 抛含合成路径/秘密/超长文本的异常）
  fetchMode = { kind: 'throw' }
  const qrErr = await callRoute({ method: 'POST', url: '/api/bili-watch/login/qr', raw: '{}' })
  check('x08f03_outer_500_catch_sanitized',
    qrErr.code === 500 && qrErr.json?.ok === false && !('state' in qrErr.json)
    && !hasPiiLeak(qrErr.json?.why) && String(qrErr.json?.why || '').length <= 1001,
    { code: qrErr.code, keys: Object.keys(qrErr.json || {}), why: String(qrErr.json?.why || '').slice(0, 220), whyLen: String(qrErr.json?.why || '').length })

  // X08-F03 poll catch（fetch reject 走 /login/poll catch）
  const pollErr = await callRoute({ method: 'POST', url: '/api/bili-watch/login/poll', raw: JSON.stringify({ key: 'SYNTHKEY123' }) })
  check('x08f03_poll_catch_sanitized_with_state',
    pollErr.code === 200 && pollErr.json?.ok === false && pollErr.json?.state === 'error'
    && !hasPiiLeak(pollErr.json?.why) && String(pollErr.json?.why || '').length <= 1001,
    { code: pollErr.code, state: pollErr.json?.state, why: String(pollErr.json?.why || '').slice(0, 220), whyLen: String(pollErr.json?.why || '').length })

  // X08-F03 / A07-F02：上游 body.message 非枚举 code 直取（loginPollOnce 1362）
  fetchMode = { kind: 'poll-unknown' }
  const pollMsg = await callRoute({ method: 'POST', url: '/api/bili-watch/login/poll', raw: JSON.stringify({ key: 'SYNTHKEY123' }) })
  check('a07f02_poll_upstream_message_sanitized',
    pollMsg.code === 200 && pollMsg.json?.ok === false && pollMsg.json?.state === 'error'
    && !hasPiiLeak(pollMsg.json?.why) && String(pollMsg.json?.why || '').length <= 1001,
    { state: pollMsg.json?.state, why: String(pollMsg.json?.why || '').slice(0, 220), whyLen: String(pollMsg.json?.why || '').length })
  fetchMode = { kind: 'poll-waiting' }
  const pollWait = await callRoute({ method: 'POST', url: '/api/bili-watch/login/poll', raw: JSON.stringify({ key: 'SYNTHKEY123' }) })
  check('a07f02_poll_waiting_normal_not_masked',
    pollWait.json?.ok === false && pollWait.json?.state === 'waiting' && pollWait.json?.why === '', { pollWait: pollWait.json })

  // 正常对照：login/qr 正常成功路径字段保留（不脱敏 qrcode url / key）
  fetchMode = { kind: 'qr-ok' }
  const qrOk = await callRoute({ method: 'POST', url: '/api/bili-watch/login/qr', raw: '{}' })
  check('a07f02_qr_normal_ok_payload_kept',
    qrOk.code === 200 && qrOk.json?.ok === true && String(qrOk.json?.data?.url || '').includes('SYNTHKEY123'),
    { ok: qrOk.json?.ok, dataKeys: Object.keys(qrOk.json?.data || {}) })
  fetchMode = { kind: 'reject' }

  // 工具 execute catch（X08-F03 工具侧既有边界复核：vm 真源码块）
  const idxSrc = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8')
  const toolCatchLine = idxSrc.split(/\r?\n/).find((l) => l.includes('工具执行异常：${sanitizeWhy')) || ''
  const { sanitizeWhy } = await import(pathToFileURL(path.join(ROOT, 'lib', 'diag.mjs')).href)
  let toolCatchOut = null
  if (toolCatchLine) {
    const sandbox = { e: new Error(PII_MSG), sanitizeWhy }
    vm.createContext(sandbox)
    toolCatchOut = vm.runInContext(`(() => { ${toolCatchLine.trim()} })()`, sandbox)
  }
  check('f10_02_tool_catch_sanitize_why',
    toolCatchOut && toolCatchOut.code === 'INTERNAL_ERROR' && toolCatchOut.ok === false
    && !hasPiiLeak(toolCatchOut.text) && toolCatchOut.text.length <= 1060,
    { text: toolCatchOut ? String(toolCatchOut.text).slice(0, 160) : null, textLen: toolCatchOut ? toolCatchOut.text.length : -1 })

  // 上面为验证 /status lock 字段放的迁移锁会挡住 /delete（依赖正在迁移中）——删除测试前移走
  try { fs.rmSync(path.join(tmp, '.fetch-deps.lock'), { force: true }) } catch {}

  // X08-F02 删除路径回包字段边界（合成双凭证，confirm=true 真删）
  const credShared = path.join(home, 'bili-watch', 'credential.json')
  const credLegacy = path.join(proj, 'credential.json')
  writeFile(credShared, JSON.stringify({ sessdata: 'SYNTH_SESS_A', bili_jct: 'B', buvid3: 'C', buvid4: 'D', updatedAt: new Date().toISOString() }))
  // 看删除前未带 confirmed 时 credential 不被删
  const delNoConfirm = await callRoute({ method: 'POST', url: '/api/bili-watch/delete', raw: JSON.stringify({ targets: ['credential'] }) })
  const credRowBefore = (delNoConfirm.json?.data?.results || [])[0]
  const credStillThere = fs.existsSync(credShared)
  const delConfirm = await callRoute({ method: 'POST', url: '/api/bili-watch/delete', raw: JSON.stringify({ targets: ['credential'], confirmed: true }) })
  const delRaw = delConfirm.raw
  const results = delConfirm.json?.data?.results || []
  const delLeak = results.some((r) => String(r.why || '').includes(fakeValue) || String(r.why || '').includes('SYNTH_SESS_A'))
  check('x08f02_delete_credential_confirm_and_sanitized_why',
    credStillThere === true && credRowBefore?.status === 'skipped'
    && delConfirm.code === 200 && results.some((r) => r.id === 'credential') && !delLeak && delRaw.length < 20000,
    { skippedStatus: credRowBefore?.status, results: results.map((r) => ({ id: r.id, status: r.status, why: String(r.why || '').slice(0, 120), locs: r.locations })) })
  facts.deleteCredentialRawSample = delConfirm.json?.data?.results

  // 缓存 initFailed 降级（双失败现场 vm 源码块 + 真 cache-path 受控文案）＋ 运行期 EACCES 异常（真实 try/catch 源码块）
  const cStart = idxSrc.indexOf('let cacheBlock')
  const cEnd = idxSrc.indexOf('const cleaned = cacheBlock.cache.lastAutoClean', cStart)
  const cacheBlockSrc = idxSrc.slice(cStart, cEnd)
  const clientSrc = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
  const cacheInitNodeSrc = sliceFn(clientSrc, 'cacheInitFailedNode')
  const evalCacheBlock = (thrown) => {
    const sandbox = {
      autoCleanCache: () => { throw thrown },
      recordClean: () => {}, lastRealClean: null,
      cacheStat: () => ({}), cacheCfg: () => ({ days: 7, maxMb: 2048, autoClean: true }),
      cacheDir: () => { throw thrown }, maskAbs: (p) => String(p || ''), depsCfg: () => ({}), archiveStatusSummary: () => null,
      initFailureWhy, initDiagnostic: () => [{ target: 'init', code: thrown?.code || '', raw: String(thrown?.message || thrown) }],
    }
    vm.createContext(sandbox)
    const cb = vm.runInContext(`${cacheBlockSrc}\ncacheBlock`, sandbox)
    // 与 index.js /status 最终组装一致：包成 ok:true 经真 sendJson 序列化（这里直接 JSON 往返模拟 HTTP body）
    const bodyJson = JSON.parse(JSON.stringify({ ok: true, data: { ...cb, version: 'k4a', credential: { state: 'ok' }, deps: [] } }))
    // 真前端 cacheInitFailedNode 渲染可见文字
    const renderSandbox = {
      h: (tag, props, ...children) => ({ tag, props, children: children.flat(Infinity) }),
      cacheInitFailedNode: undefined,
    }
    vm.createContext(renderSandbox)
    const nodeFn = vm.runInContext(`${cacheInitNodeSrc}\ncacheInitFailedNode`, renderSandbox)
    const vnode = nodeFn(renderSandbox.h, bodyJson.data.cache, () => {})
    const texts = []
    const walk = (n) => {
      if (typeof n === 'string') texts.push(n)
      else if (n && Array.isArray(n.children)) n.children.forEach(walk)
    }
    walk(vnode)
    return { cache: bodyJson.data.cache, renderedText: texts.join(' | ') }
  }

  // 初始化失败（cacheDir 原生受控抛错）：本来就该受控 + diagnostic 保留原始
  const initControlledErr = new Error('缓存初始化失败，本次不使用缓存目录：目录无法写或探针失败')
  initControlledErr.code = 'ENOTDIR'
  const rInitFail = evalCacheBlock(initControlledErr)
  check('a07f02_cache_init_controlled_stays_controlled_with_diag',
    rInitFail.cache.initFailed === true
    && rInitFail.cache.why.startsWith('缓存初始化失败，本次不使用缓存目录：')
    && rInitFail.renderedText.includes('缓存初始化失败，本次不使用缓存目录')
    && Array.isArray(rInitFail.cache.diagnostic) && rInitFail.cache.diagnostic.length > 0,
    { why: rInitFail.cache.why, diagLen: rInitFail.cache.diagnostic.length })

  // 运行期系统异常（初始化成功后 autoCleanCache/cacheStat 抛 EACCES 原始 message）：1421 第 3 条要求可见 why 用受控中文、原始只进 diagnostic
  const runtimeErr = new Error(`EACCES: permission denied, scandir '${SYNTH_DIR}' ${SECRET} ${LONG}`)
  runtimeErr.code = 'EACCES'
  const rRuntime = evalCacheBlock(runtimeErr)
  const runtimeControlled = !hasPiiLeak(rRuntime.cache.why) && rRuntime.cache.why.length <= 200
    && !hasPiiLeak(rRuntime.renderedText) && !rRuntime.renderedText.includes('EACCES:')
    && rRuntime.cache.lastAutoClean?.skipReason?.why === rRuntime.cache.why
    && JSON.stringify(rRuntime.cache.diagnostic || []).includes('synthetic-private-user')
  facts.cacheRuntimeBefore = {
    cacheWhyLen: rRuntime.cache.why.length,
    cacheWhyHasSyntheticDir: rRuntime.cache.why.includes('synthetic-private-user'),
    renderedHasSyntheticDir: rRuntime.renderedText.includes('synthetic-private-user'),
    renderedSample: rRuntime.renderedText.slice(0, 160),
  }
  check('a07f02_runtime_cache_eacces_visible_why_controlled_raw_in_diag',
    runtimeControlled,
    { runtimeControlled, whySample: rRuntime.cache.why.slice(0, 160), whyLen: rRuntime.cache.why.length, renderedSample: rRuntime.renderedText.slice(0, 160), diagHasRaw: JSON.stringify(rRuntime.cache.diagnostic || []).includes('synthetic-private-user') })

  // ════ 组 2：D-O27 与 X07-F01（doctor fresh vs 面板缓存）════
  // 初始状态（asrImportOk=false, probeGpuDllOk=false）用 fresh=1 强制重探一轮建立基线
  setState({ asrImportOk: false, probeGpuDllOk: false })
  resetCalls()
  const p1 = await callRoute({ url: '/api/bili-watch/status?fresh=1' })
  const p1Asr = (p1.json?.data?.deps || []).find((r) => r.id === 'asr')
  const c1 = getCalls()
  const p1ImportCalls = countKind(c1, 'py-import-asr')
  const p1GpuCalls = countKind(c1, 'gpu-dll')
  check('do27_p1_initial_poll_probes_and_asr_not_ready',
    p1.json?.ok === true && p1Asr?.ok === false && p1ImportCalls >= 1 && p1GpuCalls >= 1,
    { asrOk: p1Asr?.ok, p1ImportCalls, p1GpuCalls, unexpected: c1.filter((x) => x.unexpected).length })

  // 外部已装好（状态文件改 true，python mtime 不动）→ 普通轮询在 TTL 内沿用缓存（预期：分叉属实）
  setState({ asrImportOk: true, probeGpuDllOk: true, findSpecNvidiaOk: true })
  resetCalls()
  const p2 = await callRoute({ url: '/api/bili-watch/status' })
  const p2Asr = (p2.json?.data?.deps || []).find((r) => r.id === 'asr')
  const p2Cuda = (p2.json?.data?.deps || []).find((r) => r.id === 'cuda')
  const c2 = getCalls()
  const p2ImportCalls = countKind(c2, 'py-import-asr')
  const p2GpuCalls = countKind(c2, 'gpu-dll')
  facts.do27CacheDivergence = {
    p2AsrOk: p2Asr?.ok, p2AsrDetail: p2Asr?.detail, p2CudaState: p2Cuda?.state,
    p2ImportCalls, p2GpuCalls,
  }
  // 判据：普通轮询确实读了缓存（未重跑 import/gpu 探针，asr 仍显示旧的不就绪）——这是被裁定的缓存设计本身
  check('do27_plain_poll_within_ttl_reuses_panel_cache',
    p2ImportCalls === 0 && p2GpuCalls === 0 && p2Asr?.ok === false,
    { p2ImportCalls, p2GpuCalls, p2AsrOk: p2Asr?.ok })

  // 手点刷新 fresh=1 立即越过缓存拿到新结论
  resetCalls()
  const p3 = await callRoute({ url: '/api/bili-watch/status?fresh=1' })
  const p3Asr = (p3.json?.data?.deps || []).find((r) => r.id === 'asr')
  const p3Cuda = (p3.json?.data?.deps || []).find((r) => r.id === 'cuda')
  const c3 = getCalls()
  check('do27_manual_fresh_bypasses_cache_immediately',
    p3Asr?.ok === true && countKind(c3, 'py-import-asr') >= 1 && countKind(c3, 'gpu-dll') >= 1,
    { p3AsrOk: p3Asr?.ok, p3AsrDetail: p3Asr?.detail, importCalls: countKind(c3, 'py-import-asr'), gpuCalls: countKind(c3, 'gpu-dll'), cudaState: p3Cuda?.state })

  // doctor fresh 并排：probe / checkImport 与 look.mjs 同构（每次真跑，无缓存）
  const runDoctorNow = () => {
    const probeBin = (bin, args) => {
      try { runExecFileSync(bin, args, { timeout: 5000, stdio: 'ignore' }); return PROBE_STATUS.OK } catch (e) { return classifyProbeFailure(e) }
    }
    const checkImport = (py, code) => {
      try {
        runExecFileSync(py, ['-B', '-c', code], { timeout: 15000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...PYTHON_PROBE_ENV }, windowsHide: true })
        return { ok: true }
      } catch (e) {
        const st = classifyProbeFailure(e)
        return { ok: false, status: st, why: st }
      }
    }
    let depsCfgSnapshot = {}
    try { depsCfgSnapshot = JSON.parse(fs.readFileSync(path.join(deps, 'deps-config.json'), 'utf8').replace(/^\uFEFF/, '')) || {} } catch {}
    return doctorReport({ env: process.env, pluginRoot: ROOT, cfg: depsCfgSnapshot, probe: probeBin, checkImport })
  }
  // 先把 asrImportOk 改回 false 看 doctor 是否立即报 false，再改 true 看是否立即 true
  setState({ asrImportOk: false })
  const dFalse = runDoctorNow()
  setState({ asrImportOk: true })
  const dTrue = runDoctorNow()
  const dAsrOf = (r) => (r.items || []).find((it) => it.id === 'asr')
  facts.do27DoctorVsPanel = {
    doctorAsrWhenFalse: { ok: dAsrOf(dFalse)?.ok, detail: dAsrOf(dFalse)?.detail },
    doctorAsrWhenTrue: { ok: dAsrOf(dTrue)?.ok, detail: dAsrOf(dTrue)?.detail },
    panelPlainPollDuringSameChange: { ok: p2Asr?.ok, importCalls: p2ImportCalls },
    panelManualFresh: { ok: p3Asr?.ok, importCalls: countKind(c3, 'py-import-asr') },
  }
  // doctor 的 asr ok 还要求模型完整（本现场不造模型仓库），所以看 detail 里导入结论随状态实时变化
  const dFalseDetail = String(dAsrOf(dFalse)?.detail || '')
  const dTrueDetail = String(dAsrOf(dTrue)?.detail || '')
  check('do27_doctor_fresh_always_live_no_panel_cache',
    dFalseDetail.includes('faster_whisper 导入失败') && dTrueDetail.includes('faster_whisper 可导入')
    && p2ImportCalls === 0,
    { dFalseDetail, dTrueDetail, panelPlainPollImportCalls: p2ImportCalls })

  // X07-F11 同现场单记：venv 只剩 pip（空 faster_whisper 包目录删掉或 site-packages 仅 pip）时 asr 行提示
  // 注：index.js 的 venvOnlyPip 按 site-packages 内容判断，临时在子目录造只含 pip dist-info 的 venv 不易替换 DEPS（模块常量），
  //     本项仅当当前 venv 满足条件时单记，否则保留未覆盖说明（不强造现场）。
  facts.x07f11 = { note: 'K4 主现场为已建 venv（含 faster_whisper 目录占位）；X07-F11 半坏/半装现场留待单独探针，不在 D-O27 缓存现场强行改目录结构。' }

  // X07-F10 同现场单记：rebindDeps 迁移后缓存失效（若模块导出 rebindDeps）
  if (typeof mod.rebindDeps === 'function') {
    setState({ asrImportOk: false })
    const rRebind = mod.rebindDeps(deps)
    resetCalls()
    const pAfter = await callRoute({ url: '/api/bili-watch/status' })
    facts.x07f10 = {
      rebindReturned: rRebind,
      importCallsAfterRebind: countKind(getCalls(), 'py-import-asr'),
      asrOkAfterRebind: (pAfter.json?.data?.deps || []).find((r) => r.id === 'asr')?.ok,
    }
    // 恢复
    mod.rebindDeps(deps)
  }

  // ════ 组 3：D-O31（删除凭证后 lastRun 与登录态）════
  writeFile(credShared, JSON.stringify({ sessdata: 'SYNTH_SESS_1', bili_jct: 'J', buvid3: '3', buvid4: '4', updatedAt: new Date().toISOString() }))
  // 用 /login/qr 不写 lastRun；直接写 LAST_RUN 文件（index.js: `let LAST_RUN = join(DEPS, 'last-run.json')`）
  const lastRunAt = idxSrc.indexOf('let LAST_RUN =')
  facts.lastRunDecl = lastRunAt >= 0 ? idxSrc.slice(lastRunAt, idxSrc.indexOf('\n', lastRunAt)).trim() : null
  const lastRunPath = path.join(deps, 'last-run.json')
  writeFile(lastRunPath, JSON.stringify({ time: '2026-12-24T12:00:00.000Z', command: 'login', code: 0, ok: true, ms: 321 }))
  const dBefore = (await callRoute({ url: '/api/bili-watch/status' })).json?.data
  const delCred2 = await callRoute({ method: 'POST', url: '/api/bili-watch/delete', raw: JSON.stringify({ targets: ['credential'], confirmed: true }) })
  const dAfterPlain = (await callRoute({ url: '/api/bili-watch/status' })).json?.data
  const dAfterFresh = (await callRoute({ url: '/api/bili-watch/status?fresh=1' })).json?.data
  const lastRunTextFn = vm.runInContext(`${sliceFn(clientSrc, 'lastRunDetail')}\nlastRunDetail`, vm.createContext({ fmtTime: (t) => String(t).slice(0, 19).replace('T', ' ') }))
  const lastRunDetailText = lastRunTextFn(dAfterPlain.lastRun)
  facts.do31AfterDelete = {
    beforeCredState: dBefore?.credential?.state,
    afterPlainCredState: dAfterPlain?.credential?.state,
    afterFreshCredState: dAfterFresh?.credential?.state,
    lastRunAfter: dAfterPlain?.lastRun,
    lastRunDetailText,
    lastRunSectionTitleInClient: clientSrc.includes("'最近一次调用'"),
    lastRunFileUnchanged: fs.existsSync(lastRunPath) && JSON.parse(fs.readFileSync(lastRunPath, 'utf8')).command === 'login',
  }
  check('do31_delete_credential_refreshes_login_state_keeps_labeled_history',
    dBefore?.credential?.state === 'ok'
    && delCred2.json?.ok === true
    && dAfterPlain?.credential?.state === 'missing'
    && dAfterFresh?.credential?.state === 'missing'
    && dAfterPlain?.lastRun?.command === 'login'
    && clientSrc.includes("'最近一次调用'")
    && lastRunDetailText.includes('成功') && lastRunDetailText.includes('退出码 0'),
    facts.do31AfterDelete)

  // ════ 组 4：D-O32（GPU 探测缓存在删除失败后的下一轮探测）════
  // 造 nvidia 库文件让 cudaLibsBytes > 0
  writeFile(path.join(spAsr, 'nvidia', 'cublas', 'cublas64_12.dll'), 'x'.repeat(4096))
  setState({ smiMode: 'card', findSpecNvidiaOk: true, probeGpuDllOk: true, asrImportOk: true, pipExitCode: 0 })
  await callRoute({ url: '/api/bili-watch/status?fresh=1' }) // 先 fresh 建好基线缓存
  resetCalls()
  const g0 = await callRoute({ url: '/api/bili-watch/status' })
  const g0Cuda = (g0.json?.data?.deps || []).find((r) => r.id === 'cuda')
  const g0Calls = countKind(getCalls(), 'gpu-dll')
  resetCalls()
  const g0b = await callRoute({ url: '/api/bili-watch/status' })
  const g0bCalls = countKind(getCalls(), 'gpu-dll')
  check('do32_gpu_cache_populated_and_reused_when_env_unchanged',
    g0Cuda?.ok === true && g0Calls === 0 && g0bCalls === 0,
    { g0Ok: g0Cuda?.ok, g0CallsAfterFresh: g0Calls, g0bCalls, cudaState: g0Cuda?.state })

  // 删除 cuda 失败（pip 非零退出），环境随后变化（外部库被卸/坏），下一轮普通 /status 是否重探 GPU
  setState({ pipExitCode: 1, pipStderr: `ERROR: Could not uninstall at ${SYNTH_ABS}`, probeGpuDllOk: false })
  resetCalls()
  const delCudaFail = await callRoute({ method: 'POST', url: '/api/bili-watch/delete', raw: JSON.stringify({ targets: ['cuda'], confirmed: true }) })
  const cudaRes = (delCudaFail.json?.data?.results || []).find((r) => r.id === 'cuda')
  const callsDuringDelete = getCalls().length
  const gAfter = await callRoute({ url: '/api/bili-watch/status' }) // 普通轮询不带 fresh
  const gAfterCuda = (gAfter.json?.data?.deps || []).find((r) => r.id === 'cuda')
  const gAfterGpuCalls = countKind(getCalls(), 'gpu-dll')
  facts.do32AfterPipFail = {
    deleteStatus: cudaRes?.status,
    deleteWhy: String(cudaRes?.why || '').slice(0, 200),
    deleteWhyHasSyntheticPath: String(cudaRes?.why || '').includes('synthetic-private-user'),
    callsDuringDelete,
    nextPlainPollGpuCalls: gAfterGpuCalls,
    nextPlainPollCudaOk: gAfterCuda?.ok,
    nextPlainPollCudaState: gAfterCuda?.state,
    nextPlainPollCudaDetail: gAfterCuda?.detail,
  }
  check('do32_cuda_delete_failure_invalidates_gpu_cache_next_poll_reprobes',
    cudaRes?.status === 'failed' && !String(cudaRes?.why || '').includes('synthetic-private-user')
    && gAfterGpuCalls >= 1 && gAfterCuda?.ok === false,
    facts.do32AfterPipFail)
  setState({ pipExitCode: 0, probeGpuDllOk: true })

} catch (e) {
  fatal = String(e?.stack || e?.message || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}

const failedNames = Object.keys(checks).filter((k) => !checks[k].pass)
const ok = !fatal && failedNames.length === 0
process.stdout.write('K4A_JSON=' + JSON.stringify({ ok, fatal, checks, failures: failedNames, facts }) + '\n')
process.exitCode = fatal || failedNames.length ? 1 : 0
