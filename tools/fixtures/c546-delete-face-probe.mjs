// C546 删除面（E02-05 + E09-2）：整份 client.js 进受控宿主真渲染 + 真点击删除路径。
//   纪律（接 C543）：不抽 client.js 内部函数、不注入内部符号；外部只给 React/window/document/fetch/timers。
//   代价数据从 /status deps[].size 取，夹具不另写代价表副本（C543 假绿口子）。
//   现场 1/3/4 真跑文件系统：用 compile 抠 index.js 的真 deleteDeps 注入受控 DEPS，对隔离目录真 rmSync。
//   现场 5/6/7 真走 request()：受控 fetch 回不同 status，真点击删除按钮，读渲染树 data-bl-note 文案。
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, statSync, lstatSync, unlinkSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { makeDeleteResult, deleteGate, summarizeDeleteResults } from '../../lib/dep-actions.mjs'
import { inspectManagedModel, removeManagedModel, otherModelCopies, listKeptModelEntries, managedModelRepoPath } from '../../lib/model-delete.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const SRC = readFileSync(join(ROOT, 'client.js'), 'utf8')
const IDX = readFileSync(join(ROOT, 'index.js'), 'utf8')

// —— compile 抠真 deleteDeps（与 tools/verify.mjs 的 compile 同口径的最小版）——
const fnBody = (src, name) => {
  const start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('no function ' + name)
  let i = src.indexOf('{', start), depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  if (end < 0) throw new Error('unbalanced ' + name)
  return src.slice(start, end)
}
const compileDeps = (idxSrc, { DEPS, SHARED_CRED, LEGACY_CRED }) => {
  // 2026-12-23 面板首批：deleteDeps 拆成 deleteOneYtdlp/Model/Credential/Cuda + deleteDeps，
  //   逐目标回执靠 lib/dep-actions.mjs 的 makeDeleteResult/deleteGate/summarizeDeleteResults。
  //   夹具只验「真删只动勾选」，所以锁/探测/环境查询用同名静态桩，删除主体仍是产品源码。
  const body = [
    'deleteOneYtdlp', 'deleteOneModel', 'deleteOneCredential', 'deleteOneCuda', 'deleteDeps',
  ].map((n) => fnBody(idxSrc, n)).join('\n') + '\nreturn deleteDeps'
  // 注入自由变量为 new Function 形参；existsSync/rmSync/join 用真 node 模块
  const names = ['DEPS', 'SHARED_CRED', 'LEGACY_CRED', 'isWin', 'existsSync', 'rmSync', 'lstatSync', 'unlinkSync', 'join', 'resolve',
    'venvAsr', 'runExecFileSync', 'resetGpuCache', 'pyEnv', 'sanitizeDiagText', 'sanitizeWhy', 'cudaLibsBytes', 'dirStat',
    'makeDeleteResult', 'deleteGate', 'summarizeDeleteResults', 'deleteBusyWhy', 'downloadLockBusy',
    'acquireDepsLock', 'releaseDepsLock', 'invalidateDepsProbeCaches',
    'inspectManagedModel', 'removeManagedModel', 'otherModelCopies', 'listKeptModelEntries', 'managedModelRepoPath']
  const modelHome = join(DEPS, '.hf-home')
  const vals = [DEPS, SHARED_CRED, LEGACY_CRED, () => true, existsSync, rmSync, lstatSync, unlinkSync, join, resolve,
    () => [], () => { throw new Error('c546 不应真跑 pip') }, () => {}, () => ({ model: { installHome: modelHome, homes: [modelHome] } }),
    (s) => String(s), (s) => String(s), () => 0, () => ({ bytes: 0 }),
    makeDeleteResult, deleteGate, summarizeDeleteResults, () => '', () => null,
    () => ({}), () => {}, () => {},
    inspectManagedModel, removeManagedModel, otherModelCopies, listKeptModelEntries, managedModelRepoPath]
  const fn = new Function(...names, body)
  return fn(...vals)
}

// 1529/A-1：真跑产品 sameOriginBlocked 产七条 403 why，再喂产品 del403Hint。
//   清单唯一来源=产品代码：这里不写任何一条 why 或分类关键字，全靠 fnBody 抠真函数。
const compile403 = (idxSrc, cliSrc) => {
  const blocked = new Function('LOOPBACK', 'hostNameOf', fnBody(idxSrc, 'sameOriginBlocked') + '\nreturn sameOriginBlocked')(
    new Set(['127.0.0.1', 'localhost', '::1', '[::1]']),
    new Function(fnBody(idxSrc, 'hostNameOf') + '\nreturn hostNameOf')(),
  )
  const hint = new Function(fnBody(cliSrc, 'del403Hint') + '\nreturn del403Hint')()
  const fmtDelMsg = new Function('del403Hint', fnBody(cliSrc, 'fmtDelMsg') + '\nreturn fmtDelMsg')(hint)
  return { blocked, hint, fmtDelMsg }
}

const TUNING = {
  asrMaxSec: 1800, maxFrames: 500, asrTimeoutSec: 900, ffmpegTimeoutSec: 300,
  cmdTimeoutSec: 180, asrMemMB: 1536, lockTtlMin: 30, unitLimit: 5000,
  textLimit: 6000, toolTextCap: 6000, toolHead: 2000, dmBucketSec: 30, dmTop: 5,
  downloadMaxMB: 512, subRateMin10: 20, subRateMax10: 85, textBrief: 2000,
  asrDevice: 'auto',
}
const DEPS_ROWS = [
  { id: 'ytdlp', name: 'yt-dlp', ok: true, removable: true, path: 'deps/yt-dlp.exe', size: 17840399, estimate: '约 17 MB' },
  { id: 'model', name: '转写模型', ok: true, removable: true, path: 'deps/hf-home', size: 486213474, estimate: '约 464 MB' },
  { id: 'credential', name: 'B 站登录凭证', ok: true, removable: true, path: 'deps/credential.json', size: 0, estimate: '扫码登录' },
  { id: 'asr', name: 'ASR 环境', ok: true, removable: false, path: 'deps/venv-asr', size: 2416903948, estimate: '约 2.4 GB' },
  { id: 'cuda', name: 'GPU 运行库', ok: true, removable: true, path: 'cublas64_12.dll', size: 2108269847, estimate: '约 2.1 GB' },
]
function baseStatus() {
  return {
    ok: true,
    data: {
      version: '0.4.22',
      credential: { exists: true, state: 'ok', updatedAt: '2026-10-28T05:37:32.636Z', ageDays: 33 },
      deps: DEPS_ROWS.map((d) => ({ ...d, detail: d.path })),
      downloading: [], download: null,
      gpu: { deviceCount: 1, dllReady: true, cudaLibs: true, noCard: false, unknown: false, note: '' },
      cache: { bytes: 120130255, files: 811, days: 7, maxMb: 1024, autoClean: true, dir: 'deps/cache', lastAutoClean: { removed: 0, bytes: 0, failed: [], staleLocks: [], truncated: false, truncatedDirs: 0 } },
      tuning: { ...TUNING }, tuningDefaults: { ...TUNING },
      tuningRanges: {
        asrMaxSec: [300, 3600], maxFrames: [100, 1000], asrTimeoutSec: [300, 3600],
        ffmpegTimeoutSec: [60, 1800], cmdTimeoutSec: [60, 900], asrMemMB: [512, 16384],
        lockTtlMin: [5, 240], unitLimit: [1000, 20000], textLimit: [200, 10000],
        toolTextCap: [500, 12000], toolHead: [200, 5000], dmBucketSec: [5, 120],
        dmTop: [1, 20], downloadMaxMB: [64, 4096], subRateMin10: [5, 60],
        subRateMax10: [30, 200], textBrief: [100, 3000], asrDevice: ['auto', 'cpu'],
      },
      lastRun: { time: '2026-11-08T03:35:38.135Z', command: 'text', code: 0, ok: true, ms: 906 },
      ui: { hintDismissed: true, activationSeen: true, showInSettings: true, autoHint: false },
      warnings: [],
    },
  }
}

function textOf(n) {
  if (n == null || n === false || n === true) return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (typeof n !== 'object') return ''
  let s = ''
  for (const c of (n.children || [])) s += textOf(c)
  return s
}
const SECRET = 'SECRET_TOKEN_XYZ_DO_NOT_LEAK'

// 受控宿主：window.confirm 可设返回值并记录文案；fetch 按 deleteHandler 回 /delete。
// 1529/A-3：noConfirm=true 时 window 上根本没有 confirm（模拟宿主不提供确认框）。
function makeHost(src, { confirmAnswer = true, deleteHandler = null, noConfirm = false } = {}) {
  let hookIdx = 0
  const hookStore = []
  const effects = {}
  const callbacks = []
  const confirmCalls = []
  const reqs = []
  let curConfirm = confirmAnswer
  const setConfirm = (v) => { curConfirm = v }

  const React = {
    useState(init) {
      const i = hookIdx++
      if (!(i in hookStore)) hookStore[i] = typeof init === 'function' ? init() : init
      const set = (v) => { hookStore[i] = typeof v === 'function' ? v(hookStore[i]) : v }
      return [hookStore[i], set]
    },
    useRef(init) { const i = hookIdx++; if (!(i in hookStore)) hookStore[i] = { current: init }; return hookStore[i] },
    useMemo(fn) { hookIdx++; return fn() },
    useCallback(fn) { const i = hookIdx++; callbacks.push(fn); return fn },
    useEffect(fn) { const i = hookIdx++; effects[i] = fn },
    useLayoutEffect() { hookIdx++ },
    createElement: (t, p, ...c) => ({ type: t, props: p || {}, children: c.flat(Infinity).filter((x) => x != null && x !== false) }),
  }
  let registered = null
  const windowStub = {
    __ModuleLoader__: { load: (m) => { registered = m } },
    location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080' },
    addEventListener() {}, removeEventListener() {},
  }
  if (!noConfirm) windowStub.confirm = (msg) => { confirmCalls.push(String(msg)); return curConfirm }
  const documentStub = {
    head: { appendChild() {} },
    createElement: () => ({ textContent: '', setAttribute() {}, appendChild() {}, remove() {} }),
    querySelector: () => null,
    body: { appendChild() {} },
  }
  const stubFetch = async (url, init = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '')
    const method = init.method || 'GET'
    let body = null
    try { body = init.body ? JSON.parse(init.body) : null } catch {}
    reqs.push({ path, method, body })
    let payload
    if (path.startsWith('/api/bili-watch/status')) payload = baseStatus()
    else if (path === '/api/bili-watch/delete') {
      payload = deleteHandler ? deleteHandler(body, method) : { ok: true, data: { deleted: [], skipped: [] } }
    } else payload = { ok: true, data: {} }
    await tick()
    const isHtml = payload && payload.__html
    const status = payload && payload.__status ? payload.__status : 200
    const raw = isHtml ? payload.__html : JSON.stringify(payload)
    return { ok: status >= 200 && status < 300, status, statusText: payload?.__statusText || '', headers: { get: () => isHtml ? 'text/html' : 'application/json' }, text: async () => raw }
  }
  const captured = {}
  const slots = { inject(_n, f) { return f() }, register(s, c) { captured[s.name] = c; return () => {} } }
  const throws = []
  try {
    const fn = new Function(
      'window', 'document', 'React', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController',
      `${src}\n;return true`,
    )
    fn(windowStub, documentStub, React, stubFetch, globalThis.setTimeout, globalThis.clearTimeout, () => 0, () => {}, globalThis.AbortController)
    const mod = registered.factory((n) => { if (n === 'react') return React; throw new Error('req ' + n) })
    mod.apply({ effect(f) { try { return f() } catch (e) { throws.push('effect:' + e.message); return () => {} } }, get(n) { return n === 'slots' ? slots : undefined }, on() {} })
  } catch (e) { throws.push('bootstrap:' + e.message) }
  const panel = captured['plugins.bundle.config']

  // 渲染一次，收集按钮（带所在 row 文本）、checkbox（带所在 label name）、note 文本。
  function renderOnce() {
    hookIdx = 0
    const buttons = [], inputs = [], notes = [], rows = []
    let tree
    try { tree = panel({}) } catch (e) { throws.push('render:' + e.message); return { buttons, inputs, notes, rows } }
    const walk = (n, d, ctx) => {
      if (!n || typeof n !== 'object' || d > 80) return
      const p = n.props || {}
      const myRow = ('data-bl-row' in p) ? textOf(n) : (ctx.row || '')
      const myLabel = ('data-bl-dlgrow' in p) ? (n.children || []).map(textOf).find((t) => t && /[\u4e00-\u9fa5]/.test(t)) || '' : (ctx.label || '')
      if (n.type === 'button') buttons.push({ node: n, text: textOf(n).trim(), row: myRow })
      if (n.type === 'input') inputs.push({ node: n, label: myLabel })
      if ('data-bl-note' in p) notes.push(textOf(n))
      if ('data-bl-row' in p) rows.push(textOf(n))
      if (typeof n.type === 'function' && n.type !== panel) {
        let sub
        try { sub = n.type(n.props) } catch (e) { throws.push('sub:' + e.message); return }
        walk(sub, d + 1, { row: myRow, label: myLabel })
      }
      for (const c of (n.children || [])) walk(c, d + 1, { row: myRow, label: myLabel })
    }
    walk({ type: panel, props: {}, children: [tree] }, 0, {})
    return { buttons, inputs, notes, rows }
  }
  const tick = () => new Promise((r) => globalThis.setTimeout(r, 0))
  async function hydrate() {
    hookIdx = 0
    renderOnce()
    for (const fn of Object.values(effects)) { try { await fn() } catch (e) { throws.push('effect:' + e.message) } }
    for (let i = 0; i < 6; i++) await tick()
    renderOnce()
  }
  return {
    reqs, throws, confirmCalls, renderOnce, hydrate,
    setConfirm,
    deleteReqs: () => reqs.filter((r) => r.path === '/api/bili-watch/delete'),
    msgText: () => {
      const r = renderOnce()
      // 最后一条 note 即 msg 区（msg 在设置区靠后），取包含「删除」/「未删除」/「已删除」的那条
      const hit = r.notes.filter((t) => /删除/.test(t))
      return hit.length ? hit[hit.length - 1] : ''
    },
    panelButton: (txt) => renderOnce().buttons.find((b) => b.text === txt)?.node,
    depDeleteBtn: (nameText) => renderOnce().buttons.find((b) => b.text === '删除' && b.row.includes(nameText))?.node,
    credClearBtn: () => renderOnce().buttons.find((b) => b.text === '清除凭证')?.node,
    checkbox: (nameText) => renderOnce().inputs.find((i) => i.label.includes(nameText))?.node,
  }
}

// —— 隔离文件系统现场（现场 1/3/4）——
function makeIsoFs() {
  const root = mkdtempSync(join(tmpdir(), 'c546-iso-'))
  const deps = join(root, 'deps')
  const modelRepo = join(deps, '.hf-home', 'hub', 'models--Systran--faster-whisper-small')
  mkdirSync(modelRepo, { recursive: true })
  writeFileSync(join(modelRepo, 'model.bin'), Buffer.alloc(1024, 1))
  writeFileSync(join(deps, 'yt-dlp.exe'), Buffer.alloc(512, 2))
  const shared = join(root, 'shared-cred.json')
  const legacy = join(root, 'legacy-cred.json')
  writeFileSync(shared, Buffer.alloc(128, 3))
  writeFileSync(legacy, Buffer.alloc(128, 4))
  writeFileSync(join(deps, 'keep.txt'), Buffer.alloc(64, 9)) // 不该被删
  const del = compileDeps(IDX, { DEPS: deps, SHARED_CRED: shared, LEGACY_CRED: legacy, venvAsr: () => [] })
  const size = (p) => existsSync(p) ? statSync(p).size : -1
  return {
    root, del,
    snapshot: () => ({
      model: size(join(deps, '.hf-home', 'hub', 'models--Systran--faster-whisper-small', 'model.bin')),
      ytdlp: size(join(deps, 'yt-dlp.exe')),
      shared: size(shared), legacy: size(legacy), keep: size(join(deps, 'keep.txt')),
    }),
    cleanup: () => { try { rmSync(root, { recursive: true, force: true }) } catch {} },
  }
}

const tick = () => new Promise((r) => globalThis.setTimeout(r, 0))
async function fire(node, ...args) {
  const fn = node && (typeof node.props?.onClick === 'function' ? node.props.onClick : (typeof node.props?.onChange === 'function' ? node.props.onChange : null))
  if (!fn) return false
  await fn(...args)
  await tick(); await tick()
  return true
}

async function runAll() {
  const out = { fatal: null, cases: {} }
  try {
    // 现场 1：单条删模型——提示含体积/恢复代价，取消后文件字节不变。
    {
      const fsx = makeIsoFs(); const h = makeHost(SRC, { confirmAnswer: false })
      await h.hydrate(); const before = fsx.snapshot()
      const btn = h.depDeleteBtn('转写模型')
      const clicked = await fire(btn)
      out.cases.s1 = {
        clicked, confirmMsgs: [...h.confirmCalls], costHasSize: /约\s*\d+(\.\d+)?\s*(B|KB|MB|GB)/.test(h.confirmCalls[0] || ''),
        costHasRecover: /重新下载|恢复/.test(h.confirmCalls[0] || ''),
        deleteReqs: h.deleteReqs().length, before, after: fsx.snapshot(), throws: h.throws,
      }
      fsx.cleanup()
    }
    // 现场 2：单条删凭证——提示需重新扫码，取消后两份凭证文件都在。
    {
      const fsx = makeIsoFs(); const h = makeHost(SRC, { confirmAnswer: false })
      await h.hydrate(); const before = fsx.snapshot()
      const btn = h.credClearBtn()
      const clicked = await fire(btn)
      out.cases.s2 = {
        clicked, confirmMsgs: [...h.confirmCalls], costHasRescan: /重新扫码/.test(h.confirmCalls[0] || ''),
        deleteReqs: h.deleteReqs().length, before, after: fsx.snapshot(), throws: h.throws,
      }
      fsx.cleanup()
    }
    // 现场 3：批量删 3 项（含模型）——二次确认出现，取消后 3 项全部仍在。
    {
      const fsx = makeIsoFs(); const h = makeHost(SRC, { confirmAnswer: false })
      await h.hydrate(); const before = fsx.snapshot()
      await fire(h.panelButton('批量清理'))
      // 勾选模型 + 凭证（ytdlp 默认已勾）
      await fire(h.checkbox('转写模型')); await fire(h.checkbox('B 站登录凭证'))
      const confirmBtn = h.panelButton('确认删除')
      const clicked = await fire(confirmBtn)
      out.cases.s3 = {
        clicked, confirmMsgs: [...h.confirmCalls], confirmCount: h.confirmCalls.length,
        confirmHasCount3: /3\s*项/.test(h.confirmCalls[0] || ''),
        deleteReqs: h.deleteReqs().length, before, after: fsx.snapshot(), throws: h.throws,
      }
      fsx.cleanup()
    }
    // 现场 4：批量删 3 项并确认——只删勾选的 3 项，其他文件不动（真跑 deleteDeps）。
    {
      const fsx = makeIsoFs(); let capturedTargets = null
      const h = makeHost(SRC, {
        confirmAnswer: true,
        deleteHandler: (body) => { capturedTargets = body?.targets; return { ok: true, data: { deleted: capturedTargets, skipped: [] } } },
      })
      await h.hydrate()
      await fire(h.panelButton('批量清理'))
      await fire(h.checkbox('转写模型')); await fire(h.checkbox('B 站登录凭证'))
      await fire(h.panelButton('确认删除'))
      const targets = capturedTargets || []
      const delResult = fsx.del(targets)
      out.cases.s4 = {
        targets, delResult, after: fsx.snapshot(), throws: h.throws,
      }
      fsx.cleanup()
    }
    // 现场 5/6/7：/delete 返回 401 / 403 / 500或非JSON——真走 request()，文案可懂、不含 token/HTML。
    for (const [name, handler] of [
      ['s5', () => ({ __status: 401, ok: false, why: 'HTTP 401：' + SECRET })],
      ['s6', () => ({ __status: 403, ok: false, why: 'HTTP 403：没权限 ' + SECRET })],
      ['s7a', () => ({ __status: 500, ok: false, why: 'HTTP 500：内部错误 ' + SECRET })],
      ['s7b', () => ({ __html: '<!DOCTYPE html><html>' + SECRET + '</html>', __status: 502, __statusText: 'Bad Gateway' })],
    ]) {
      const h = makeHost(SRC, { confirmAnswer: true, deleteHandler: handler })
      await h.hydrate()
      await fire(h.depDeleteBtn('转写模型'))
      const msg = h.msgText()
      out.cases[name] = { msg, hasSecret: msg.includes(SECRET), hasHtml: /<!DOCTYPE|<html/.test(msg), deleteReqs: h.deleteReqs().length, throws: h.throws }
    }
    // 现场 8：ok:true 但 deleted 空、skipped 非空——说清跳过项，不报已删除。
    {
      const h = makeHost(SRC, { confirmAnswer: true, deleteHandler: () => ({ ok: true, data: { deleted: [], skipped: [{ id: 'model', why: '被占用' }] } }) })
      await h.hydrate()
      await fire(h.depDeleteBtn('转写模型'))
      const msg = h.msgText()
      out.cases.s8 = { msg, saysSkipped: /跳过|未删除/.test(msg) && /model|被占用/.test(msg), saysDeleted: /已删除/.test(msg), throws: h.throws }
    }
    // 1529/A-1：真跑产品 sameOriginBlocked 的七条 403 why，逐条喂产品 del403Hint。
    //   七条 why 从产品代码真跑出来，不在夹具里抄清单；判据侧独立核七条互不相同+全部命中。
    {
      const { blocked, hint } = compile403(IDX, SRC)
      const base = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, method: 'POST' }
      const mk = (o) => ({ ...base, socket: { ...base.socket, ...(o.socket || {}) }, headers: { ...base.headers, ...(o.headers || {}) }, method: o.method || base.method })
      // 逐条控制变量，确保七条各命中一个不同分支（前面的分支会短路，不能叠条件）：
      const reqs = [
        mk({ socket: { remoteAddress: '192.168.1.9' } }),                                    // ① 对端非回环
        mk({ headers: { host: 'evil.example:3080' } }),                                      // ② Host 非回环
        mk({ headers: { origin: undefined, 'sec-fetch-site': 'cross-site' } }),              // ③ 缺 Origin + 跨站
        mk({ headers: { origin: 'http://[', 'sec-fetch-site': 'same-origin' } }),            // ④ 非法 Origin
        mk({ headers: { origin: 'http://evil.example', 'sec-fetch-site': 'same-origin' } }), // ⑤ 跨源
        mk({ headers: { 'content-type': 'text/plain' } }),                                   // ⑥ Content-Type
        mk({ headers: { 'sec-fetch-site': 'cross-site' } }),                                 // ⑦ sec-fetch-site
      ]
      const whys = reqs.map((r) => blocked(r))
      out.cases.a1 = {
        whys, hinted: whys.map((w) => hint(w)),
        allBlocked: whys.every((w) => typeof w === 'string' && w.length > 0),
        distinct: new Set(whys).size, allHinted: whys.every((w) => typeof hint(w) === 'string' && hint(w).length > 0),
        noPermClaim: whys.every((w) => { const h = hint(w) || ''; return !/没有.*权限|权限不足/.test(h) }),
      }
    }
    // 1529/A-2：why 里塞合成标记，五种形状都不许泄进用户文案；只有三位状态码+固定摘要。
    {
      const CANARY = 'ZZQ-LEAK-CANARY-7f3a'
      const { fmtDelMsg } = compile403(IDX, SRC)
      const whyShapes = [
        'HTTP 403：' + CANARY, 'HTTP 401：' + CANARY,
        'HTTP 500：内部错误 ' + CANARY, '服务端返回了非 JSON 内容 <html>' + CANARY + '</html>',
        'HTTP 418：奇怪的状态 ' + CANARY, '宿主拒绝（无状态码）' + CANARY,
      ]
      const msgs = whyShapes.map((w) => fmtDelMsg({}, { ok: false, why: w }))
      out.cases.a2 = {
        msgs, leaked: msgs.some((m) => m.includes(CANARY)),
        allActionable: msgs.every((m) => typeof m === 'string' && /删除失败/.test(m) && m.length < 120),
        hasCode: msgs.slice(0, 3).map((m) => /\b(403|401|500)\b/.test(m)),
        noScanHint: !/扫码/.test(msgs[1]),
      }
    }
    // 1529/A-3：window.confirm 不存在时——零 /delete 请求、文案说清未执行。
    {
      const h = makeHost(SRC, { noConfirm: true, deleteHandler: () => ({ ok: true, data: { deleted: ['model'], skipped: [] } }) })
      await h.hydrate()
      await fire(h.depDeleteBtn('转写模型'))
      const msg = h.msgText()
      out.cases.a3 = { deleteReqs: h.deleteReqs().length, confirmCalls: h.confirmCalls.length, msg, saysNotExecuted: /没有执行|未执行|无法弹出/.test(msg), throws: h.throws }
    }
  } catch (e) {
    out.fatal = String(e?.message || e)
    out.stack = String(e?.stack || '').slice(0, 600)
  }
  return out
}

runAll().then((out) => console.log('C546_DELETE_JSON=' + JSON.stringify(out))).catch((e) => {
  console.log('C546_DELETE_JSON=' + JSON.stringify({ fatal: String(e?.message || e), stack: String(e?.stack || '').slice(0, 600) }))
})
