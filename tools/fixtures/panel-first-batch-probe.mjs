// 面板首批前端独立夹具（执行方，20261223-1936-astra）
// 整份 client.js 进受控宿主真渲染 + 真点击；只用离线合成 status，不碰真实文件/网络/依赖。
// 覆盖：#19 锁占用/恢复/迟到旧响应/失败保留；PR #20 凭证确认与混合批量；actions 资格消费；
//       /delete results 逐位置与 remaining 展示；坏凭证残留可清；清后迟到状态不复活。
import { readFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const SRC = readFileSync(join(ROOT, 'client.js'), 'utf8')
const tick = () => new Promise((r) => setTimeout(r, 0))
const ticks = async (n = 4) => { for (let i = 0; i < n; i++) await tick() }

const TUNING = {
  asrMaxSec: 1800, maxFrames: 500, asrTimeoutSec: 900, ffmpegTimeoutSec: 300,
  cmdTimeoutSec: 180, asrMemMB: 1536, lockTtlMin: 30, unitLimit: 5000,
  textLimit: 6000, toolTextCap: 6000, toolHead: 2000, dmBucketSec: 30, dmTop: 5,
  downloadMaxMB: 512, subRateMin10: 20, subRateMax10: 85, textBrief: 2000,
  asrDevice: 'auto',
}

function row(id, name, extra, { lock = false, cred = false } = {}) {
  const base = {
    id, name, ok: false, detail: '缺失', path: `deps/${id}`, removable: false, size: 0,
    estimate: '约 10 MB', missing: true, state: 'missing', installable: true,
    actions: {
      download: { allowed: true, why: '', busy: lock, busyWhy: lock ? '另一个下载/清理正在执行' : '' },
      delete: { allowed: false, why: '策略不允许从这里删除', residue: false, busy: false, busyWhy: '' },
    },
  }
  const out = { ...base, ...extra, actions: { ...base.actions, ...(extra.actions || {}) } }
  if (extra.actions) {
    out.actions.download = { ...base.actions.download, ...(extra.actions.download || {}) }
    out.actions.delete = { ...base.actions.delete, ...(extra.actions.delete || {}) }
  }
  if (cred) out.actions.delete.busy = false
  return out
}

function makeStatus({ locked = false, installFail = false, cleared = false, noCred = false } = {}) {
  const credOk = !cleared && !noCred
  const credRow = row('credential', 'B 站登录凭证', {
    ok: credOk, detail: cleared ? '两处凭证均不存在' : (noCred ? '没有凭证' : '凭证文件损坏'), path: 'deps/credential.json', removable: true,
    state: cleared || noCred ? 'missing' : 'bad-json',
    credentialResidue: {
      present: !cleared && !noCred,
      locations: [
        { id: 'shared', label: '共享位置', exists: !cleared && !noCred, state: cleared || noCred ? 'missing' : 'bad-json' },
        { id: 'legacy', label: '旧依赖目录位置', exists: false, state: 'missing' },
      ],
    },
    actions: {
      download: { allowed: false, why: '凭证走扫码登录', busy: false, busyWhy: '' },
      delete: {
        allowed: !cleared && !noCred, why: !cleared && !noCred ? '' : '两处凭证均不存在，没有可清除的残留',
        residue: !cleared && !noCred, busy: false, busyWhy: '',
      },
    },
  }, { lock: false, cred: true })
  const deps = [
    row('ffmpeg', 'ffmpeg', {
      ok: false, detail: installFail ? '未安装：最近一次安装失败' : '缺失', path: 'deps/ffmpeg.exe', estimate: '约 90 MB',
      ...(installFail ? { install: { status: 'failed', at: '2026-12-23T11:00:00.000Z', note: '下载中断' }, fail: { note: '下载中断（退出宿主）', tail: 'line-1\nline-2' } } : {}),
    }, { lock: locked }),
    row('ytdlp', 'yt-dlp', {
      ok: true, detail: 'deps/yt-dlp.exe', removable: true, size: 17840399, estimate: '约 17 MB', missing: false, state: 'ready',
      actions: { download: { allowed: false, why: '已就绪' }, delete: { allowed: true, residue: true, busy: locked, busyWhy: locked ? '已有下载/清理在跑' : '' } },
    }, { lock: locked }),
    row('model', '转写模型', {
      ok: true, detail: 'deps/hf-home', removable: true, size: 486213474, estimate: '约 464 MB', missing: false, state: 'ready',
      actions: { download: { allowed: false, why: '已就绪' }, delete: { allowed: true, residue: true, busy: locked, busyWhy: locked ? '已有下载/清理在跑' : '' } },
    }, { lock: locked }),
    row('asr', 'ASR 环境', {
      ok: true, detail: 'deps/venv-asr/python.exe', removable: false, missing: false, state: 'ready',
      actions: { download: { allowed: false, why: '已就绪' }, delete: { allowed: false, why: '策略不删除', busy: false, busyWhy: '' } },
    }, { lock: locked }),
    credRow,
  ]
  return {
    ok: true,
    data: {
      version: '0.5.0',
      credential: credOk
        ? { exists: true, state: 'bad-json', updatedAt: '2026-12-23T11:00:00.000Z', ageDays: 0 }
        : { exists: false, state: 'missing', updatedAt: 0, ageDays: 0 },
      deps,
      downloading: [],
      download: null,
      lock: locked ? { pid: 4242, target: 'ffmpeg', startedAt: 1798000000000 } : null,
      gpu: { deviceCount: 1, dllReady: true, cudaLibs: true, noCard: false, unknown: false, note: '' },
      cache: {
        bytes: 100, files: 2, days: 7, maxMb: 1024, autoClean: true, dir: 'deps/cache',
        lastAutoClean: { removed: 0, bytes: 0, failed: [], staleLocks: [], truncated: false, truncatedDirs: 0 },
      },
      tuning: { ...TUNING }, tuningDefaults: { ...TUNING },
      tuningRanges: {
        asrMaxSec: [300, 3600], maxFrames: [100, 1000], asrTimeoutSec: [300, 3600],
        ffmpegTimeoutSec: [60, 1800], cmdTimeoutSec: [60, 900], asrMemMB: [512, 16384],
        lockTtlMin: [5, 240], unitLimit: [1000, 20000], textLimit: [200, 10000],
        toolTextCap: [500, 12000], toolHead: [200, 5000], dmBucketSec: [5, 120],
        dmTop: [1, 20], downloadMaxMB: [64, 4096], subRateMin10: [5, 60],
        subRateMax10: [30, 200], textBrief: [100, 3000], asrDevice: ['auto', 'cpu'],
      },
      lastRun: { time: '2026-12-23T11:00:00.000Z', command: 'view', code: 0, ok: true, ms: 1 },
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

function makeHost(src, {
  initialStatus = makeStatus(), confirmAnswer = true, noConfirm = false,
  deleteHandler = null, downloadHandler = null, configHandler = null, loginResponse = null, clock = null,
} = {}) {
  let hookIdx = 0
  const hookStore = []
  const effects = {}
  const callbacks = []
  let mountEffect = null
  let setSt = null
  const confirmCalls = []
  let curConfirm = confirmAnswer
  const reqs = []
  let statusData = initialStatus.data
  const statusQueue = []
  const loginQueue = []
  let intervalFn = null

  const React = {
    useState(init) {
      const i = hookIdx++
      if (!(i in hookStore)) hookStore[i] = typeof init === 'function' ? init() : init
      const set = (v) => { hookStore[i] = typeof v === 'function' ? v(hookStore[i]) : v }
      if (i === 0) setSt = set
      return [hookStore[i], set]
    },
    useReducer(reducer, init) { const i = hookIdx++; if (!(i in hookStore)) hookStore[i] = init; return [hookStore[i], action => { hookStore[i] = reducer(hookStore[i], action) }] },
    useRef(init) { const i = hookIdx++; if (!(i in hookStore)) hookStore[i] = { current: init }; return hookStore[i] },
    useMemo(fn) { hookIdx++; return fn() },
    useCallback(fn) { const i = hookIdx++; callbacks.push(fn); return fn },
    useEffect(fn) { const i = hookIdx++; effects[i] = fn; if (mountEffect === null) mountEffect = fn },
    useLayoutEffect() { hookIdx++ },
    createElement: (t, p, ...c) => ({ type: t, props: p || {}, children: c.flat(Infinity).filter((x) => x != null && x !== false) }),
  }
  let registered = null
  const windowStub = {
    __ModuleLoader__: { load: (m) => { registered = m } },
    location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080' },
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(fn) { fn(); return 1 }, cancelAnimationFrame() {}, getComputedStyle() { return {getPropertyValue:()=>''} },
  }
  if (!noConfirm) windowStub.confirm = (msg) => { confirmCalls.push(String(msg)); return curConfirm }
  const documentStub = {
    documentElement: {}, head: { appendChild() {} },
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
    if (path.startsWith('/api/bili-watch/status')) {
      const next = statusQueue.shift()
      payload = next ? await next(init.signal) : { ok: true, data: statusData }
    } else if (path === '/api/bili-watch/delete') {
      payload = deleteHandler ? await deleteHandler(body, reqs) : { ok: true, data: { deleted: [], skipped: [] } }
    } else if (path === '/api/bili-watch/download' && downloadHandler) {
      payload = await downloadHandler(body)
    } else if (path === '/api/bili-watch/config' && configHandler) {
      payload = await configHandler(body)
    } else if (path === '/api/bili-watch/login/check') {
      const next = loginQueue.shift()
      payload = next ? await next() : (loginResponse || { ok: true, state: 'ok', why: '登录有效' })
    } else if (path.startsWith('/api/bili-watch/cache/preview')) {
      payload = { ok: true, data: { breakdown: { occupied: { bytes: 100, files: 2 } } } }
    } else payload = { ok: true, data: {} }
    await tick()
    const isHtml = payload && payload.__html
    const status = payload && payload.__status ? payload.__status : 200
    const raw = isHtml ? payload.__html : JSON.stringify(payload)
    return { ok: status >= 200 && status < 300, status, statusText: payload?.__statusText || '', headers: { get: () => isHtml ? 'text/html' : 'application/json' }, text: async () => payload?.__readText ? payload.__readText(init.signal) : raw }
  }
  const captured = {}
  const slots = { inject(_n, f) { return f() }, register(s, c) { captured[s.name] = c; return () => {} } }
  const throws = []
  try {
    const fn = new Function(
      'window', 'document', 'React', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'MutationObserver',
      `${src}\n;return true`,
    )
    fn(windowStub, documentStub, React, stubFetch, clock?.after || globalThis.setTimeout, clock?.clear || globalThis.clearTimeout,
      (f, ms) => { intervalFn = f; return clock ? clock.every(f, ms) : 1 }, clock?.clear || (() => {}), globalThis.AbortController, class { observe() {} disconnect() {} })
    const mod = registered.factory((n) => { if (n === 'react') return React; throw new Error('req ' + n) })
    mod.apply({
      effect(f) { try { return f() } catch (e) { throws.push('effect:' + e.message); return () => {} } },
      get(n) { return n === 'slots' ? slots : undefined }, on() {},
    })
  } catch (e) { throws.push('bootstrap:' + e.message) }
  const panel = captured['plugins.bundle.config']

  function renderOnce() {
    hookIdx = 0
    const buttons = [], inputs = [], notes = [], rows = [], allText = []
    const pageParts = [], downloadNotices = [], visibleLeaves = [], failureBlocks = []
    let tree
    try { tree = panel({}) } catch (e) { throws.push('render:' + e.message); return { buttons, inputs, notes, rows, text: '', pageText: '' } }
    const walk = (n, d, ctx) => {
      if (!n || typeof n !== 'object' || d > 80) return
      const p = n.props || {}
      const hidden=ctx.hidden || p.hidden === true || p['aria-hidden'] === true || p['aria-hidden'] === 'true' ||
        p.style?.display === 'none' || p.style?.visibility === 'hidden' || ['textarea','script','style','template'].includes(n.type)
      if (!hidden && typeof n.type === 'string') for (const leaf of n.children || []) {
        if (typeof leaf === 'string' || typeof leaf === 'number') visibleLeaves.push(String(leaf))
      }
      if (typeof n.type === 'string') pageParts.push(textOf(n))
      const myRow = ('data-bl-row' in p) ? textOf(n) : (ctx.row || '')
      const myLabel = ('data-bl-dlgrow' in p)
        ? ((n.children || []).map(textOf).join(' ') || '')
        : (ctx.label || '')
      const inHead = ctx.inHead || 'data-bl-head' in p
      if (n.type === 'button') buttons.push({ inHead, hidden, node: n, text: textOf(n).trim(), row: myRow, disabled: !!p.disabled, title: p.title || '' })
      if (n.type === 'input') inputs.push({ node: n, label: myLabel, row: myRow, checked: !!p.checked, disabled: !!p.disabled })
      if ('data-bl-note' in p) notes.push(textOf(n))
      if (!hidden && 'data-bl-download-notice' in p) downloadNotices.push(textOf(n))
      if (!hidden && 'data-bl-fail' in p) failureBlocks.push({id:p['data-bl-fail-id'], text:textOf(n), inRow:!!myRow})
      if ('data-bl-row' in p) rows.push(textOf(n))
      if (typeof n.type === 'function' && n.type !== panel) {
        let sub
        try { sub = n.type(n.props) } catch (e) { throws.push('sub:' + e.message); return }
        walk(sub, d + 1, { row: myRow, label: myLabel, hidden, inHead })
      }
      for (const c of (n.children || [])) walk(c, d + 1, { row: myRow, label: myLabel, hidden, inHead })
    }
    walk({ type: panel, props: {}, children: [tree] }, 0, {})
    const flat = (nodes) => nodes.map((x) => textOf(x)).join('')
    allText.push(flat(notes))
    return { buttons, inputs, notes, rows, failureBlocks, visibleText:visibleLeaves.join(''), downloadNotice: downloadNotices.join(''), text: flat(notes) + flat(rows), pageText: pageParts.join('') }
  }
  async function hydrate() {
    hookIdx = 0
    renderOnce()
    for (const fn of Object.values(effects)) {
      try { await fn() } catch (e) { throws.push('effect:' + e.message) }
    }
    await ticks(6)
    renderOnce()
  }
  async function fire(node, event) {
    if (!node) return false
    if (node.props && node.props.disabled) return false
    const fn = typeof node.props?.onClick === 'function' ? node.props.onClick
      : (typeof node.props?.onChange === 'function' ? node.props.onChange : null)
    if (!fn) return false
    await fn(event)
    await ticks(3)
    return true
  }
  return {
    reqs, throws, confirmCalls, renderOnce, hydrate, fire, setSt,
    setStatus(data) { statusData = data.data || data },
    queueStatus(fn) { statusQueue.push(typeof fn === 'function' ? fn : () => fn) },
    queueLogin(fn) { loginQueue.push(typeof fn === 'function' ? fn : () => fn) },
    poll() { return intervalFn ? intervalFn() : Promise.resolve() },
    setConfirm(v) { curConfirm = v },
    button(text, rowIncludes = '') {
      return renderOnce().buttons.find((b) => b.text === text && (!rowIncludes || b.row.includes(rowIncludes)))?.node
    },
    buttonInfo(text, rowIncludes = '') {
      return renderOnce().buttons.find((b) => b.text === text && (!rowIncludes || b.row.includes(rowIncludes)))
    },
    input(label) { return renderOnce().inputs.find((i) => i.label.includes(label))?.node },
    inputInfo(label) { return renderOnce().inputs.find((i) => i.label.includes(label)) },
    msgText() {
      const r = renderOnce()
      const hit = r.notes.filter((t) => /删除|已删|未删|凭证/.test(t))
      return hit.length ? hit[hit.length - 1] : ''
    },
    fullText() { return renderOnce().text },
    deleteReqs() { return reqs.filter((r) => r.path === '/api/bili-watch/delete') },
  }
}

const fails = []
const cases = {}
function check(name, cond, detail) {
  cases[name] = { pass: !!cond, ...(detail ? { detail } : {}) }
  if (!cond) fails.push(name)
}

// 面板首批收尾（20261223-2058-astra）：凭证清除回执构造。
//   位置/残留形状照后端 deleteOneCredential 的结果，单项与批量共用同一套；
//   脱敏后的原因照 lib/diag.mjs sanitizeWhy 的输出（绝对路径与凭证文件名 → $ABS/[redacted]）。
function credLoc(id, state, why = '') {
  const label = id === 'shared' ? '共享位置' : '旧依赖目录位置'
  return { id, label, managed: true, existedBefore: state !== 'absent', state, why, path: '$ABS/[redacted]' }
}
function credRemaining(id, why) {
  const label = id === 'shared' ? '共享位置' : '旧依赖目录位置'
  return { id, label, managed: true, path: '$ABS/[redacted]', why }
}
function credReceipt({ status, locations, remaining = [] }) {
  const why = status === 'partial' ? '部分位置未能删除'
    : status === 'failed' ? (remaining[0]?.why || '删除失败')
      : status === 'skipped' ? '两处凭证均不存在，没有可清除的残留' : ''
  const cred = { id: 'credential', status, ok: status === 'deleted', why, locations, remaining }
  const deleted = status === 'deleted' || status === 'partial' ? ['credential'] : []
  const skipped = status === 'deleted' ? [] : [{ id: 'credential', why: why || '仍有残留' }]
  return { ok: true, data: { targets: ['credential'], confirmed: true, status: status === 'skipped' ? 'partial' : status, deleted, skipped, results: [cred] } }
}
function credClearedReceipt() {
  return credReceipt({ status: 'deleted', locations: [credLoc('shared', 'deleted'), credLoc('legacy', 'absent')], remaining: [] })
}
function credSharedDeletedLegacyFailed() {
  return credReceipt({
    status: 'partial',
    locations: [credLoc('shared', 'deleted'), credLoc('legacy', 'failed', '操作不允许（$ABS/[redacted]）')],
    remaining: [credRemaining('legacy', '操作不允许（$ABS/[redacted]）')],
  })
}
function credLegacyDeletedSharedFailed() {
  return credReceipt({
    status: 'partial',
    locations: [credLoc('shared', 'failed', '操作不允许（$ABS/[redacted]）'), credLoc('legacy', 'deleted')],
    remaining: [credRemaining('shared', '操作不允许（$ABS/[redacted]）')],
  })
}
// 批量混合结果：凭证本项 + 其他依赖项，整体 status 照后端 summarizeDeleteResults 口径。
function batchReceipt(cred, extra = {}) {
  const results = [cred.data.results[0], ...(extra.results || [])]
  const deleted = [...cred.data.deleted, ...(extra.deleted || [])]
  const skipped = [
    ...(extra.results || []).filter((r) => r.status !== 'deleted').map((r) => ({ id: r.id, why: r.why || '' })),
    ...cred.data.skipped,
  ]
  const status = deleted.length === results.length ? 'deleted'
    : deleted.length && results.some((r) => r.status === 'failed' || r.status === 'partial' || r.status === 'skipped') ? 'partial'
      : 'failed'
  return { ok: true, data: { targets: results.map((r) => r.id), confirmed: true, status, deleted, skipped, results } }
}
const ytdlpDeletedResult = () => ({
  id: 'ytdlp', status: 'deleted', ok: true, why: '',
  locations: [{ id: 'dir', label: '依赖目录', managed: true, existedBefore: true, state: 'deleted', why: '', path: 'deps/yt-dlp.exe' }],
  remaining: [],
})
const ytdlpFailedResult = () => ({
  id: 'ytdlp', status: 'failed', ok: false, why: '删除 yt-dlp 失败',
  locations: [{ id: 'dir', label: '依赖目录', managed: true, existedBefore: true, state: 'failed', why: '操作不允许', path: 'deps/yt-dlp.exe' }],
  remaining: [{ id: 'dir', label: '依赖目录', managed: true, path: 'deps/yt-dlp.exe', why: '操作不允许' }],
})
async function fireBatchWithCredential(h) {
  await h.fire(h.button('批量清理'))
  await h.fire(h.input('B 站登录凭证'))
  return h.fire(h.buttonInfo('确认删除')?.node)
}

// 面板首批收尾：两入口一样的回执时序——先挂起登录检查，清除成功回执到达即作废旧检查，
//   旧检查在刷新完成前回来；refresh='ok'|'fail' 时 status 响应先挂起，核对「等待刷新」画面后再放行。
async function timingCase({ name, via, refresh }) {
  const deleted = credClearedReceipt()
  const h = makeHost(SRC, {
    initialStatus: makeStatus(),
    confirmAnswer: true,
    deleteHandler: () => (via === 'batch'
      ? batchReceipt(deleted, { results: [ytdlpDeletedResult()], deleted: ['ytdlp'] })
      : deleted),
  })
  await h.hydrate()
  let resolveCheck
  h.queueLogin(() => new Promise((resolve) => {
    resolveCheck = () => resolve({ ok: true, state: 'ok', why: '登录有效' })
  }))
  const checkBtn = h.buttonInfo('检查登录状态')
  const pCheck = h.fire(checkBtn?.node)
  await ticks(2)
  let resolveRefresh
  const cleared = makeStatus({ cleared: true })
  if (refresh === 'fail') {
    h.queueStatus(() => new Promise((resolve) => { resolveRefresh = () => resolve({ ok: false, why: '状态读取失败' }) }))
  } else {
    h.queueStatus(() => new Promise((resolve) => { resolveRefresh = () => resolve({ ok: true, data: cleared.data }) }))
  }
  let pDel
  if (via === 'single') {
    pDel = h.fire(h.buttonInfo('清除凭证')?.node)
  } else {
    await h.fire(h.button('批量清理'))
    await h.fire(h.input('B 站登录凭证'))
    pDel = h.fire(h.buttonInfo('确认删除')?.node)
  }
  await ticks(4)
  // 旧检查在刷新完成前回来
  resolveCheck()
  await pCheck
  await ticks(3)
  const wait = h.renderOnce()
  const waiting = {
    oldGone: !/登录有效/.test(wait.pageText),
    receiptShown: /credential：已删除/.test(wait.text),
    notChecking: !/检查中…/.test(wait.text) && !!wait.buttons.find((b) => b.text === '检查登录状态'),
  }
  // 放行刷新
  resolveRefresh()
  await pDel
  await ticks(6)
  const doneR = h.renderOnce()
  const done = {
    oldGone: !/登录有效/.test(doneR.pageText),
    expectedView: refresh === 'fail'
      ? (/状态读取失败/.test(doneR.pageText) && doneR.rows.length === 0)
      : (/两处凭证均不存在/.test(doneR.pageText) && /credential：已删除/.test(doneR.text)),
  }
  let newCheck = null
  if (refresh === 'ok') {
    h.queueLogin(() => ({ ok: true, state: 'expired', why: '未登录' }))
    const nb = h.buttonInfo('检查登录状态')
    const fired = await h.fire(nb?.node)
    const nr = h.renderOnce()
    newCheck = { fired: !!fired, shown: /未登录；请重新扫码登录/.test(nr.pageText) }
  }
  check(`${name}_waiting`, waiting.oldGone && waiting.receiptShown && waiting.notChecking, waiting)
  check(`${name}_done`, done.oldGone && done.expectedView, done)
  if (newCheck) check(`${name}_new_check`, newCheck.fired && newCheck.shown, newCheck)
}

// 产品自己注册 8s interval 与 10s AbortController。只推进虚拟时间，不把期望的超时
// 文案/结果直接塞给组件。每个到期事件后让 fetch/text/React 状态的异步链排空。
function panelClock() {
  let now = 0, id = 0
  const jobs = new Map()
  const arm = (fn, ms, repeat) => {
    const key = ++id
    jobs.set(key, { key, fn, at: now + ms, repeat })
    return key
  }
  const clear = key => jobs.delete(key)
  const after = (fn, ms) => arm(fn, ms, 0)
  const every = (fn, ms) => arm(fn, ms, ms)
  async function advance(to, { intervals = true } = {}) {
    if (to < now) throw new Error('clock cannot go backwards')
    for (;;) {
      const next = [...jobs.values()].filter(j => j.at <= to).sort((a,b) => a.at - b.at || a.key - b.key)[0]
      if (!next) break
      now = next.at
      if (next.repeat) next.at += next.repeat
      else clear(next.key)
      if (!next.repeat || intervals) next.fn()
      await ticks(3)
    }
    now = to
  }
  const reply = (ms, payload) => signal => new Promise((resolve, reject) => {
    const key = after(() => { signal.removeEventListener('abort', stop); resolve(payload) }, ms)
    function stop() { clear(key); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) }
    signal.addEventListener('abort', stop, { once: true })
  })
  return { after, clear, every, advance, reply }
}
const pageMode = h => {
  const text = h.renderOnce().pageText
  if (text.includes('状态读取失败：请求超时（10 秒无响应）')) return 'timeout'
  if (text.includes('状态读取失败')) return 'failure'
  if (text.includes('读取中…') && !h.buttonInfo('一键下载', 'ffmpeg')) return 'reading'
  const button = h.buttonInfo('一键下载', 'ffmpeg')
  return button ? (button.disabled ? 'locked' : 'ready') : 'unknown'
}
const statusPaths = h => h.reqs.filter(r => r.path.startsWith('/api/bili-watch/status')).map(r => r.path)
const taggedStatus = (locked, probe) => {
  const s = makeStatus({ locked })
  if (probe !== undefined) s.data.ffmpegProbeSeq = probe
  return s
}
function holdStatus(h) {
  let done, fail
  h.queueStatus(() => new Promise((resolve, reject) => { done = resolve; fail = reject }))
  return { send: val => done(val), reject: () => fail(new Error('synthetic disconnect')) }
}

async function pollCases() {
  // 基准：无下一定时点；故障：0/8/16/24s 发出 13s 慢响应。32s 网络好转，同页成功；
  // 34s 前一请求超时不可覆盖恢复。请求计数相对挂载前，排除外层设置同步的 GET。
  for (const single of [true, false]) {
    const clock = panelClock(), h = makeHost(SRC, { clock })
    const start = statusPaths(h).length
    for (let i = 0; i < (single ? 1 : 4); i++) h.queueStatus(clock.reply(13000, makeStatus()))
    await h.hydrate()
    const modes = []
    for (const t of (single ? [0, 9999, 10000] : [8000, 10000, 18000, 26000, 32000, 34000])) {
      await clock.advance(t, { intervals: !single })
      modes.push(pageMode(h))
    }
    const want = single ? ['reading','reading','timeout'] : ['reading','timeout','timeout','timeout','ready','ready']
    const reads = statusPaths(h).length - start
    check(single ? 'poll_single_timeout' : 'poll_overlap_timeout_recovery',
      String(modes) === String(want) && reads === (single ? 1 : 5) && !h.throws.length, { modes, reads, throws: h.throws })
  }

  // 先到响应头不是读完 /status。浏览器 fetch 分两段；第 10s 也要中断迟到的正文。
  {
    const clock = panelClock(), h = makeHost(SRC, { clock })
    h.queueStatus({ __readText: clock.reply(13000, JSON.stringify(makeStatus())) })
    await h.hydrate(); await clock.advance(10000, { intervals:false })
    const timed = pageMode(h); await clock.advance(16000)
    const recovered = pageMode(h)
    check('poll_body_timeout', timed === 'timeout' && recovered === 'ready' && !h.throws.length,
      { timed, recovered, throws: h.throws })
  }
  // 同一 9s 响应在下一轮已发、但未发布时必须可见。null 和缺字段均为旧后端。
  for (const [name, prev, next] of [['no_seq', undefined, undefined], ['null_after_seq', 3, null], ['same_seq', 7, 7]]) {
    const clock = panelClock(), h = makeHost(SRC, { clock, initialStatus: taggedStatus(true, prev) })
    await h.hydrate()
    const states = [pageMode(h)]
    h.queueStatus(clock.reply(9000, taggedStatus(false, next)))
    h.queueStatus(clock.reply(9000, taggedStatus(false, next)))
    await clock.advance(16000); states.push(pageMode(h))
    await clock.advance(17000); states.push(pageMode(h))
    check('poll_9s_' + name, String(states) === 'locked,locked,ready' && !h.throws.length, { states, throws: h.throws })
  }

  // C156 通过真实标题栏按钮，而非单独调用 load；校验在途反馈、复位、两条真实 URL。
  {
    const h = makeHost(SRC); await h.hydrate()
    const start = statusPaths(h).length
    const refresh = text => h.renderOnce().buttons.filter(b => !b.hidden && b.text === text)
    const buttons = refresh('刷新')
    const sole = buttons.length === 1 && buttons[0].inHead
    const hold = holdStatus(h), clicked = h.fire(buttons[0]?.node)
    const pending = refresh('正在刷新')
    const busy = pending.length === 1 && pending[0].inHead && pending[0].disabled && !refresh('刷新').length
    hold.send(makeStatus()); await clicked
    const restored = () => { const nodes=refresh('刷新'); return nodes.length === 1 && nodes[0].inHead && !nodes[0].disabled && !refresh('正在刷新').length }
    const ok = restored()
    await h.poll()
    h.queueStatus({ok:false, why:'fixture-manual-refresh-failed'})
    await h.fire(h.button('刷新'))
    const failed = pageMode(h) === 'failure'
    await h.poll()
    const recovered = restored(), paths = statusPaths(h).slice(start)
    check('poll_request_routes', sole && busy && ok && failed && recovered && !h.throws.length &&
      String(paths) === '/api/bili-watch/status?fresh=1,/api/bili-watch/status,/api/bili-watch/status?fresh=1,/api/bili-watch/status',
      { sole, busy, ok, failed, recovered, paths, throws:h.throws })
  }

  // 先起旧后台读，再点击刷新或真正触发设置勾选 → POST → 状态回读。在操作返回前后
  // 分别送旧成功/失败。旧成功故意带更高探测轮次，但不能借此回滚新操作的锁和设置。
  for (const [via, late, during] of [
    ['refresh','success',true], ['refresh','network',false],
    ['write','success',false], ['write','server',true],
  ]) {
    const h = makeHost(SRC, { initialStatus: taggedStatus(true, 5) }); await h.hydrate()
    const prev = holdStatus(h), oldRun = h.poll()
    const wait = holdStatus(h)
    const mark = h.reqs.length
    const action = via === 'refresh' ? h.fire(h.button('刷新'))
      : h.input('在设置页也显示').props.onChange({ target: { checked: false } })
    await ticks(5)
    const paths = h.reqs.slice(mark).map(r => r.method + ' ' + r.path.replace('/api/bili-watch',''))
    const wants = via === 'refresh' ? 'GET /status?fresh=1' : 'POST /config,GET /status'
    const bodyOk = via !== 'write' || h.reqs[mark]?.body?.showInSettings === false
    const len = statusPaths(h).length
    await h.poll()  // 一个节拍正好落在显式读回窗口，不能抢占
    const quiet = statusPaths(h).length === len
    const old = taggedStatus(during ? false : true, 80)
    const settleOld = async () => {
      if (late === 'network') prev.reject()
      else prev.send(late === 'server' ? { ok:false, why:'old read failed' } : old)
      await oldRun
    }
    if (during) await settleOld()
    const mid = pageMode(h)
    const fresh = taggedStatus(false, 6); fresh.data.ui.showInSettings = via !== 'write'
    wait.send(fresh); await action
    if (!during) await settleOld()
    const end = pageMode(h), checked = h.inputInfo('在设置页也显示')?.checked
    check('poll_action_' + via + '_' + late, String(paths) === wants && bodyOk && mid === 'locked'
      && end === 'ready' && checked === (via !== 'write') && !h.throws.length,
      { paths, bodyOk, quiet, mid, end, checked, throws: h.throws })
  }

  // 首屏还没任何状态。旧后端无序号的首包第 9s 到达，不能等第 2 个请求结束才显示。
  {
    const clock = panelClock(), h = makeHost(SRC, { clock })
    h.queueStatus(clock.reply(9000, makeStatus({ locked:true })))
    h.queueStatus(clock.reply(9000, makeStatus()))
    await h.hydrate(); await clock.advance(8000)
    const pending = pageMode(h); await clock.advance(9000)
    const seen = pageMode(h)
    check('poll_first_9s', pending === 'reading' && seen === 'locked' && !h.throws.length,
      { pending, seen, throws: h.throws })
  }

  // 两个真正的显式入口：在途手刷 → 取消设置勾选 → POST 后读回先完成。
  // 首个手刷虽带更高探测轮次也不能把整页恢复到旧设置。
  {
    const h = makeHost(SRC, { initialStatus: taggedStatus(true, 4) }); await h.hydrate()
    const old = holdStatus(h), fresh = h.fire(h.button('刷新'))
    const updated = taggedStatus(false, 6); updated.data.ui.showInSettings = false
    h.queueStatus(updated)
    await h.input('在设置页也显示').props.onChange({ target: { checked:false } })
    const before = pageMode(h)
    old.send(taggedStatus(true, 7)); await fresh
    const after = pageMode(h), checked = h.inputInfo('在设置页也显示')?.checked
    check('poll_write_supersedes_refresh', before === 'ready' && after === 'ready' && checked === false && !h.throws.length,
      { before, after, checked, throws: h.throws })
  }

  // 显式请求失败也要释放调度：不重挂、不再点击，下个真实 interval 必须恢复原页。
  {
    const clock = panelClock(), h = makeHost(SRC, { clock }); await h.hydrate()
    h.queueStatus({ ok:false, why:'manual refresh failed' })
    await h.fire(h.button('刷新'))
    const error = pageMode(h)
    await clock.advance(8000)
    const next = pageMode(h)
    check('poll_after_manual_failure', error === 'failure' && next === 'ready' && !h.throws.length,
      { error, next, throws: h.throws })
  }
  // 旧请求成功也不能盖掉较新失败；不是只对成功推进发布序号。之后原页自动重试。
  {
    const h = makeHost(SRC); await h.hydrate()
    const old = holdStatus(h), running = h.poll()
    h.queueStatus({ ok:false, why:'new read failed' }); await h.poll()
    old.send(makeStatus({ locked:true })); await running
    const failed = pageMode(h); await h.poll()
    const restored = pageMode(h)
    check('poll_keep_new_failure', failed === 'failure' && restored === 'ready' && !h.throws.length,
      { failed, restored, throws: h.throws })
  }
}
// Gate the actual status transport, not the click or React's render. The watchdog
// only diagnoses a request that never arrives; it cannot release or pass a case.
function holdNoticeStatus(h, label) {
  const prefix = '/api/bili-watch/status'
  let requested, release, sent = false, response
  const request = new Promise(resolve => { requested = resolve })
  h.queueStatus(() => {
    requested(h.reqs.at(-1)?.path)
    if (sent) return response
    return new Promise(resolve => { release = resolve })
  })
  return {
    async waitFor(action, suffix = '') {
      const expected = prefix + suffix
      let watchdog
      try {
        const path = await Promise.race([
          request,
          Promise.resolve(action).then(() => null),
          new Promise((_, reject) => {
            watchdog = setTimeout(() => reject(new Error(label + ': no request for ' + expected)), 2000)
          }),
        ])
        if (path !== expected) throw new Error(label + ': expected ' + expected + ', got ' + (path || 'completed action'))
      } finally {
        clearTimeout(watchdog)
      }
    },
    send(value) {
      if (sent) throw new Error(label + ': duplicate response release')
      sent = true
      response = value
      release?.(value)
    },
  }
}

async function downloadCases() {
  // 真点一键下载与真实轮询回调；这里只控制传输，不复制组件的状态机。
  const detail = '下载源 HTTP 500'
  function status(runId, state) {
    const busy = state === 'running'
    const st = makeStatus({ locked: busy, noCred: true })
    const model = st.data.deps.find((d) => d.id === 'model')
    const ready = state === 'ok'
    Object.assign(model, { ok: ready, missing: !ready, state: ready ? 'ready' : 'missing',
      detail: ready ? '模型复检通过' : '未安装' })
    Object.assign(model.actions.download, { allowed: !ready, busy })
    if (state === 'failed') model.fail = { note: detail, tail: detail }
    if (runId) st.data.downloadRuns = { model: { runId, state, note: model.fail?.note } }
    if (busy) st.data.lock.target = 'model'
    st.data.downloading = busy ? ['model'] : []
    return st
  }
  const running1 = status('run-1', 'running'), failed1 = status('run-1', 'failed')
  const running2 = status('run-2', 'running'), success2 = status('run-2', 'ok')
  const starts = [running1, running2]
  const h = makeHost(SRC, {
    initialStatus: status(),
    downloadHandler({ target }) {
      const st = starts.shift()
      if (target !== 'model' || !st) throw new Error('unexpected download')
      h.setStatus(st)
      const { runId } = st.data.downloadRuns[target]
      return { ok: true, data: { started: 1, results: [{ target, runId, started: true, log: 'deps/download.log' }] } }
    },
  })
  const click = () => h.fire(h.button('一键下载', '转写模型'))
  const notice = () => h.renderOnce().downloadNotice || ''
  const buttonDisabled = () => (h.buttonInfo('一键下载', '转写模型') || h.buttonInfo('下载中…', '转写模型'))?.disabled
  async function show(st) { h.setStatus(st); await h.poll(); await ticks() }
  function holdPoll(label) {
    const gate = holdNoticeStatus(h, label)
    const pending = h.poll()
    return {
      waitFor: () => gate.waitFor(pending),
      release: async st => { gate.send(st); await pending; await ticks() },
    }
  }

  await h.hydrate()
  const clicked = await click(), started = notice()
  const busyReply = holdPoll('late run-1 running poll')
  let failed
  try {
    await busyReply.waitFor()
    // A second ordinary tick shares the held request. The user's refresh button
    // takes an independent fresh status read while that old reply is still held.
    h.setStatus(failed1)
    const fresh = holdNoticeStatus(h, 'manual refresh for run-1 failed')
    const refreshClick = h.fire(h.button('刷新'))
    try { await fresh.waitFor(refreshClick, '?fresh=1') } finally { fresh.send(failed1) }
    if (!await refreshClick) throw new Error('run-1 failed: manual refresh button did not click')
    failed = notice()
    const retryable = buttonDisabled() === false
    const rowHasDetail = h.renderOnce().rows.some((r) => r.includes('转写模型') && r.includes(detail))
    check('download_failure_replaces_start', clicked && /正在下载/.test(started)
      && /本次下载失败/.test(failed) && failed.includes(detail) && /可重试/.test(failed)
      && !/正在下载|已受理/.test(failed) && rowHasDetail && retryable && !h.throws.length,
    { clicked, started, failed, rowHasDetail, retryable, throws: h.throws, freshPath: '/api/bili-watch/status?fresh=1' })
  } finally { await busyReply.release(running1) }

  const afterOldBusy = notice(), stillRetryable = buttonDisabled() === false
  const failureReply = holdPoll('late run-1 failed poll')
  let retried, newBusy
  try {
    await failureReply.waitFor()
    const retryRead = holdNoticeStatus(h, 'run-2 status read triggered by retry')
    const retryClick = click()
    try { await retryRead.waitFor(retryClick) } finally { retryRead.send(running2) }
    retried = await retryClick
    newBusy = notice()
  } finally { await failureReply.release(failed1) }
  const afterOldFailure = notice(), retryBusy = buttonDisabled() === true
  await show(success2)
  const success = notice(), posts = h.reqs.filter((r) => r.path === '/api/bili-watch/download')
  check('download_retry_survives_reordering', afterOldBusy === failed && stillRetryable && retried
    && /正在下载/.test(newBusy) && afterOldFailure === newBusy && !afterOldFailure.includes(detail) && retryBusy
    && /本次下载完成.*复检通过/.test(success) && !/失败|正在下载|已受理/.test(success)
    && posts.length === 2 && posts.every((r) => r.method === 'POST' && r.body?.target === 'model') && !h.throws.length,
  { afterOldBusy, stillRetryable, retried, newBusy, afterOldFailure, retryBusy, success, posts, throws: h.throws })
}

async function noticeCases() {
  // 同一屏的常驻行足以提醒等待中的人；当前运行的通知还要自己明确宿主退出中断。
  for (const [name,batch,end] of [
    ['single-ok',false,'ok'],['single-fail',false,'failed'],['unknown-old',false,'old'],
    ['batch-partial',true,'ok'],['batch-failed',true,'failed'],
  ]) {
    const st=makeStatus({ noCred:true })
    const fail='synthetic-error', refused='fixture-already-busy'
    if (batch) st.data.deps.find(x=>x.id==='model').actions.download.allowed=true
    if (batch) Object.assign(st.data.deps.find(x=>x.id==='model'), { ok:false,missing:true,state:'missing' })
    const h=makeHost(SRC,{ initialStatus:st, downloadHandler: ({target}) => ({ok:true,data:{
      started:target==='ffmpeg'?1:0, results:[target==='ffmpeg'?{target,started:true,runId:'current'}:{target,started:false,why:refused}] }}) })
    await h.hydrate()
    if (batch) await h.fire(h.button('批量下载'))
    const gate=holdNoticeStatus(h, name + ': status read after download')
    const click=h.fire(batch?h.button('开始下载'):h.button('一键下载','ffmpeg'))
    const snapshot=(runId,state)=>({ok:true,data:{...st.data, downloadRuns:{ffmpeg:{runId,state,note:fail}},
      downloading:state==='running'?['ffmpeg']:[] }})
    let screen
    try {
      await gate.waitFor(click)
      screen=h.renderOnce()
    } finally {
      gate.send(snapshot(end==='old'?'prior':'current',end==='old'?'ok':'running'))
    }
    const waiting=screen.downloadNotice
    const reminder=/退出宿主会中断/.test(screen.visibleText) && /关闭面板不会中断/.test(screen.visibleText)
    const clicked=await click
    const ongoing=h.renderOnce().downloadNotice
    if(end!=='old') { h.setStatus(snapshot('current',end)); await h.poll(); await ticks() }
    const done=h.renderOnce().downloadNotice
    const posts=h.reqs.filter(x=>x.path==='/api/bili-watch/download').map(x=>[x.method,x.body.target])
    check(name,clicked && /ffmpeg：请求已受理，等待本次结果/.test(waiting) && reminder &&
      !/保持面板打开/.test(screen.pageText) &&
      (end==='old'?/ffmpeg：未取得本次结果/.test(ongoing):/ffmpeg：正在下载或复检，退出宿主会中断/.test(ongoing)) &&
      (end==='old'?!/完成|失败|正在下载/.test(done):end==='ok'?/ffmpeg：本次下载完成，复检通过/.test(done):
      done.includes('ffmpeg：本次下载失败：'+fail)&&done.includes('可重试')) &&
      (!batch || [waiting,ongoing,done].every(t=>t.includes('model 未启动：'+refused))) &&
      JSON.stringify(posts)===JSON.stringify(batch?[['POST','ffmpeg'],['POST','model']]:[['POST','ffmpeg']]) && !h.throws.length,
      {waiting,reminder,ongoing,done,posts,throws:h.throws})
  }
}

// C297 (67b66d54): these are the eight original save-error exits. The
// implementations now share editors; render each route rather than count literals.
async function saveNoticeCases() {
  for (const [name, key, value, fault] of [
    ['rule-rejected','days',8,'http'], ['rule-transport','days',8,'wire'],
    ['tuning-rejected','maxFrames',501,'http'], ['tuning-transport','maxFrames',501,'wire'],
    ['auto-clean-rejected','autoClean',false,'http'], ['auto-clean-transport','autoClean',false,'wire'],
    ['settings-entry-unconfirmed','showInSettings',false,'http'],
    ['dependency-banner-unconfirmed','hintDismissed',false,'wire'],
  ]) {
    const detail='synthetic-save-' + name
    const h=makeHost(SRC,{configHandler:() => {
      if (fault==='wire') throw new Error(detail)
      return {ok:false,why:detail,__status:409}
    }})
    await h.hydrate()
    const inputIn = row => h.renderOnce().inputs.find(i => i.row.startsWith(row))?.node
    const toggle = input => h.fire(input, {target:{checked:key==='hintDismissed'}})
    let acted, toggleUnchanged = true
    if (key==='days' || key==='maxFrames') {
      const rule = key==='days', label=rule?'自动清理规则':'抽帧张数上限'
      acted = await h.fire(inputIn(label), {target:{value:String(value)}})
        && await h.fire(rule?h.button('保存规则'):h.button('保存',label))
    } else {
      const select = () => key==='autoClean' ? h.renderOnce().inputs.find(i => i.node.props['data-bl-auto-clean'] !== undefined)?.node
        : h.input(key==='showInSettings'?'在设置页也显示':'缺依赖时显示顶部横幅')
      const before = select()?.props.checked
      acted = await toggle(select())
      toggleUnchanged = typeof before==='boolean' && select()?.props.checked === before
    }
    const text=h.renderOnce().visibleText
    const posts=h.reqs.filter(x=>x.path==='/api/bili-watch/config')
    const reason=fault==='http'?'HTTP 409：'+detail:'连不上插件服务（/config）：'+detail
    const start=text.indexOf('无法保存：')
    const message=start<0?'':text.slice(start,start+250)
    check(name,acted && messagesMatch(message,reason) && !/保存失败：|已保存[:：]|，生效值：/.test(text)
      && toggleUnchanged && posts.length===1 && posts[0].method==='POST'
      && JSON.stringify(posts[0].body)===JSON.stringify({[key]:value}) && !h.throws.length,
    {acted,message,reason,toggleUnchanged,posts,throws:h.throws})
  }
}
function messagesMatch(message, reason) {
  return message.startsWith('无法保存：') && message.includes(reason)
}

async function run() {
  await pollCases()
  await downloadCases()
  // 1. #19 占用 -> 解锁 -> 迟到旧响应不倒退 + 失败结果保留
  {
    const h = makeHost(SRC, { initialStatus: makeStatus({ locked: true }), confirmAnswer: true })
    await h.hydrate()
    const ffDl = h.buttonInfo('一键下载', 'ffmpeg')
    const ytDel = h.buttonInfo('删除', 'yt-dlp')
    const credBtn = h.buttonInfo('清除凭证')
    const lockText = h.renderOnce().text
    check('lock_initial', ffDl && ffDl.disabled && ytDel && ytDel.disabled && credBtn && !credBtn.disabled
      && /另一个进程正在装依赖/.test(lockText) && /pid=4242/.test(lockText),
      { ffDl, ytDel, credBtn, lockText: lockText.slice(0, 120) })

    let resolveA
    const stale = makeStatus({ locked: true })
    h.queueStatus(() => new Promise((resolve) => { resolveA = () => resolve({ ok: true, data: stale.data }) }))
    const pA = h.poll()
    await ticks(2)
    const fresh = makeStatus({ locked: false, installFail: true })
    h.setStatus(fresh)
    h.queueStatus(() => ({ ok: true, data: fresh.data }))
    const pB = h.poll()
    await pB
    await ticks(4)
    const afterB = h.renderOnce()
    const ffAfter = h.buttonInfo('一键下载', 'ffmpeg')
    const ytAfter = h.buttonInfo('删除', 'yt-dlp')
    check('lock_recovered', ffAfter && !ffAfter.disabled && ytAfter && !ytAfter.disabled
      && !/另一个进程正在装依赖/.test(afterB.text) && /最近一次安装：安装失败/.test(afterB.text)
      && /下载中断/.test(afterB.text),
      { ffAfter, ytAfter, text: afterB.text.slice(0, 200) })

    resolveA()
    await pA
    await ticks(4)
    const afterLate = h.renderOnce()
    const ffLate = h.buttonInfo('一键下载', 'ffmpeg')
    const ytLate = h.buttonInfo('删除', 'yt-dlp')
    check('late_stale_ignored', ffLate && !ffLate.disabled && ytLate && !ytLate.disabled
      && !/另一个进程正在装依赖/.test(afterLate.text) && /最近一次安装：安装失败/.test(afterLate.text),
      { ffLate, ytLate, text: afterLate.text.slice(0, 160) })
  }

  // 2. 凭证：坏凭证残留可清；显式确认；results 逐位置/remaining 展示
  {
    const partial = {
      ok: true,
      data: {
        targets: ['credential'], confirmed: true, status: 'partial', deleted: ['credential'],
        skipped: [{ id: 'credential', why: '共享位置已清除；旧依赖目录位置清除失败（权限不足），仍有残留' }],
        results: [{
          id: 'credential', status: 'partial', ok: false,
          why: '共享位置已清除；旧依赖目录位置清除失败（权限不足），仍有残留',
          locations: [
            { id: 'shared', label: '共享位置', managed: true, existedBefore: true, state: 'deleted', why: '', path: '$ABS/credential.json' },
            { id: 'legacy', label: '旧依赖目录位置', managed: true, existedBefore: true, state: 'failed', why: '权限不足', path: '$ABS/credential.json' },
          ],
          remaining: [{ id: 'legacy', label: '旧依赖目录位置', managed: true, path: '$ABS/credential.json', why: '权限不足' }],
        }],
      },
    }
    const h = makeHost(SRC, { initialStatus: makeStatus(), confirmAnswer: false, deleteHandler: () => partial })
    await h.hydrate()
    const btn = h.buttonInfo('清除凭证')
    check('cred_bad_clearable', btn && !btn.disabled, { btn })
    await h.fire(btn.node)
    check('cred_cancel_no_send', h.confirmCalls.length === 1 && /重新扫码/.test(h.confirmCalls[0]) && h.deleteReqs().length === 0,
      { confirmCalls: h.confirmCalls, deleteReqs: h.deleteReqs().length })
    h.setConfirm(true)
    await h.fire(btn.node)
    await ticks(4)
    const req = h.deleteReqs()[0]
    const msg = h.msgText()
    check('cred_single_confirmed', req && req.body && req.body.confirmed === true && req.body.targets?.[0] === 'credential',
      { body: req?.body })
    check('cred_results_message', /部分完成/.test(msg) && /共享位置/.test(msg) && /旧依赖目录位置/.test(msg)
      && /仍有残留/.test(msg) && /清除失败/.test(msg),
      { msg })
  }

  // 2b. K1-A：模型删除保留混放文件/其它候选，删除回执必须显示部分完成与「保留未动」，不能糊成清净
  {
    const modelPartialKept = {
      ok: true,
      data: {
        targets: ['model'], confirmed: false, status: 'partial', deleted: ['model'],
        skipped: [{ id: 'model', why: '受管模型仓库已删除，但其它候选位置仍有模型文件' }],
        results: [{
          id: 'model', status: 'partial', ok: true,
          why: '受管模型仓库已删除，但其它候选位置仍有模型文件',
          locations: [{
            id: 'model-home', label: '受管模型仓库', managed: true, existedBefore: true,
            state: 'deleted', why: '', path: '$ABS/models--Systran--faster-whisper-small',
          }],
          remaining: [{
            id: 'other-home', label: '其它候选模型位置', managed: false,
            path: '$ABS/models--Systran--faster-whisper-small', why: '不在受管安装目录内，本次不删除',
          }],
          kept: [{ label: 'loose.bin', path: '$ABS/.hf-home/loose.bin', why: '不在受管模型仓库内，保留未动' }],
        }],
      },
    }
    const h = makeHost(SRC, { initialStatus: makeStatus(), confirmAnswer: true, deleteHandler: () => modelPartialKept })
    await h.hydrate()
    await h.fire(h.button('删除', '转写模型'))
    await ticks(4)
    const msg = h.msgText()
    check('model_result_kept_and_partial', /model：部分完成/.test(msg) && /保留未动/.test(msg)
      && /loose\.bin/.test(msg) && /其它候选模型位置/.test(msg) && /残留：/.test(msg),
      { msg, deleteReqs: h.deleteReqs().length })
  }

  // 3. 批量：默认不含凭证；手动包含才 confirmed；无凭证普通批量不带 confirmed
  {
    const h = makeHost(SRC, { initialStatus: makeStatus(), confirmAnswer: false })
    await h.hydrate()
    await h.fire(h.button('批量清理'))
    const credCb = h.inputInfo('B 站登录凭证')
    const ytCb = h.inputInfo('yt-dlp')
    check('batch_default_no_cred', credCb && !credCb.checked && ytCb && ytCb.checked, { credCb, ytCb })
    await h.fire(credCb?.node)
    const credCb2 = h.inputInfo('B 站登录凭证')
    check('batch_manual_cred', credCb2 && credCb2.checked, { credCb2 })
    await h.fire(h.button('确认删除'))
    check('batch_cancel_no_send', h.deleteReqs().length === 0 && h.confirmCalls.length === 1 && /重新扫码/.test(h.confirmCalls[0]),
      { confirmCalls: h.confirmCalls, deleteReqs: h.deleteReqs().length })
  }
  {
    const h = makeHost(SRC, { initialStatus: makeStatus(), confirmAnswer: true })
    await h.hydrate()
    await h.fire(h.button('批量清理'))
    await h.fire(h.input('B 站登录凭证'))
    await h.fire(h.button('确认删除'))
    const req = h.deleteReqs()[0]
    check('batch_cred_confirmed',
      req && req.body?.confirmed === true && req.body.targets?.includes('credential') && req.body.targets?.includes('ytdlp'),
      { body: req?.body })
  }
  {
    const h = makeHost(SRC, { initialStatus: makeStatus() })
    await h.hydrate()
    await h.fire(h.button('批量清理'))
    await h.fire(h.button('确认删除'))
    const req = h.deleteReqs()[0]
    check('batch_plain_no_confirmed', req && req.body && !('confirmed' in req.body) && req.body.targets?.length === 1 && req.body.targets[0] === 'ytdlp',
      { body: req?.body })
  }

  // 4. 无残留凭证：按钮禁用、原因可见；批量 checkbox 禁用
  {
    const st = makeStatus({ noCred: true })
    const h = makeHost(SRC, { initialStatus: st })
    await h.hydrate()
    const btn = h.buttonInfo('清除凭证')
    check('cred_absent_disabled', btn && btn.disabled && /两处凭证均不存在/.test(btn.title || ''),
      { btn })
    await h.fire(h.button('批量清理'))
    const cb = h.inputInfo('B 站登录凭证')
    check('cred_absent_batch_disabled', cb && cb.disabled && /两处凭证均不存在/.test(cb.node?.props?.title || ''),
      { cb })
  }

  // 5. 清后迟到旧状态响应不能复活凭证事实
  {
    const h = makeHost(SRC, { initialStatus: makeStatus(), confirmAnswer: true })
    await h.hydrate()
    let resolveOld
    const old = makeStatus()
    h.queueStatus(() => new Promise((resolve) => { resolveOld = () => resolve({ ok: true, data: old.data }) }))
    const pOld = h.poll()
    await ticks(2)
    const cleared = makeStatus({ cleared: true })
    h.setStatus(cleared)
    await h.fire(h.button('清除凭证'))
    await ticks(4)
    const afterClear = h.renderOnce()
    const credAfter = h.buttonInfo('清除凭证')
    check('clear_before_late', credAfter && credAfter.disabled && /两处凭证均不存在/.test(credAfter.title || ''),
      { credAfter, text: afterClear.text.slice(0, 160) })
    resolveOld()
    await pOld
    await ticks(4)
    const afterLate = h.renderOnce()
    const credLate = h.buttonInfo('清除凭证')
    check('late_status_no_revive', credLate && credLate.disabled && !/凭证文件损坏/.test(afterLate.text),
      { credLate, text: afterLate.text.slice(0, 160) })
  }

  // 6. 检查登录迟到，凭证清除后结果不覆盖
  {
    const h = makeHost(SRC, { initialStatus: makeStatus(), confirmAnswer: true })
    await h.hydrate()
    let resolveCheck
    h.queueLogin(() => new Promise((resolve) => { resolveCheck = () => resolve({ ok: true, state: 'ok', why: '登录有效' }) }))
    const checkBtn = h.renderOnce().buttons.find((b) => /检查登录状态/.test(b.text))
    const pCheck = h.fire(checkBtn?.node)
    await ticks(2)
    h.setStatus(makeStatus({ cleared: true }))
    await h.fire(h.button('清除凭证'))
    await ticks(4)
    resolveCheck()
    await pCheck
    await ticks(4)
    const r = h.renderOnce()
    check('late_login_no_revive', !/登录有效/.test(r.text),
      { text: r.text.slice(0, 200) })
  }

  // 7. 收尾返修：凭证本项仍有残留 → 「登录状态可能仍然有效」+ 已清事实/残留位置/脱敏原因
  //    两种失败方向都覆盖，单项与批量共用同一处规则；混合批量按凭证本项结果判断。
  {
    const h = makeHost(SRC, { initialStatus: makeStatus(), confirmAnswer: true, deleteHandler: () => credSharedDeletedLegacyFailed() })
    await h.hydrate()
    await h.fire(h.buttonInfo('清除凭证')?.node)
    const t = h.renderOnce().text
    check('residue_shared_deleted_legacy_failed',
      /登录状态可能仍然有效/.test(t)
      && /共享位置（\$ABS\/\[redacted\]）（已删除）/.test(t)
      && /旧依赖目录位置（\$ABS\/\[redacted\]）（清除失败：操作不允许（\$ABS\/\[redacted\]））/.test(t)
      && /残留：旧依赖目录位置（\$ABS\/\[redacted\]）：操作不允许（\$ABS\/\[redacted\]）/.test(t),
      { msg: h.msgText() })
  }
  {
    const h = makeHost(SRC, { initialStatus: makeStatus(), confirmAnswer: true, deleteHandler: () => credLegacyDeletedSharedFailed() })
    await h.hydrate()
    await h.fire(h.buttonInfo('清除凭证')?.node)
    const t = h.renderOnce().text
    check('residue_legacy_deleted_shared_failed',
      /登录状态可能仍然有效/.test(t)
      && /旧依赖目录位置（\$ABS\/\[redacted\]）（已删除）/.test(t)
      && /共享位置（\$ABS\/\[redacted\]）（清除失败：操作不允许（\$ABS\/\[redacted\]））/.test(t)
      && /残留：共享位置（\$ABS\/\[redacted\]）：操作不允许（\$ABS\/\[redacted\]）/.test(t),
      { msg: h.msgText() })
  }
  {
    const h = makeHost(SRC, {
      initialStatus: makeStatus(), confirmAnswer: true,
      deleteHandler: () => batchReceipt(credSharedDeletedLegacyFailed(), { results: [ytdlpDeletedResult()], deleted: ['ytdlp'] }),
    })
    await h.hydrate()
    await fireBatchWithCredential(h)
    const t = h.renderOnce().text
    check('residue_batch_shared_deleted_legacy_failed',
      /登录状态可能仍然有效/.test(t) && /credential：部分完成/.test(t) && /ytdlp：已删除/.test(t)
      && /共享位置（\$ABS\/\[redacted\]）（已删除）/.test(t)
      && /旧依赖目录位置（\$ABS\/\[redacted\]）（清除失败：操作不允许（\$ABS\/\[redacted\]））/.test(t),
      { msg: h.msgText() })
  }
  {
    const h = makeHost(SRC, {
      initialStatus: makeStatus(), confirmAnswer: true,
      deleteHandler: () => batchReceipt(credLegacyDeletedSharedFailed(), { results: [ytdlpDeletedResult()], deleted: ['ytdlp'] }),
    })
    await h.hydrate()
    await fireBatchWithCredential(h)
    const t = h.renderOnce().text
    check('residue_batch_legacy_deleted_shared_failed',
      /登录状态可能仍然有效/.test(t) && /credential：部分完成/.test(t) && /ytdlp：已删除/.test(t)
      && /旧依赖目录位置（\$ABS\/\[redacted\]）（已删除）/.test(t)
      && /共享位置（\$ABS\/\[redacted\]）（清除失败：操作不允许（\$ABS\/\[redacted\]））/.test(t),
      { msg: h.msgText() })
  }
  // 混合批量：凭证清完 + 其他依赖失败 → 不提示（按凭证本项结果判断）
  {
    const h = makeHost(SRC, {
      initialStatus: makeStatus(), confirmAnswer: true,
      deleteHandler: () => batchReceipt(credClearedReceipt(), { results: [ytdlpFailedResult()] }),
    })
    await h.hydrate()
    await fireBatchWithCredential(h)
    const t = h.renderOnce().text
    check('mixed_cred_cleared_other_failed_no_warn',
      !/登录状态可能仍然有效/.test(t) && /credential：已删除/.test(t) && /ytdlp：删除失败/.test(t),
      { msg: h.msgText() })
  }
  // 混合批量：凭证仍有残留 + 其他依赖清完 → 仍提示（按凭证本项结果判断）
  {
    const h = makeHost(SRC, {
      initialStatus: makeStatus(), confirmAnswer: true,
      deleteHandler: () => batchReceipt(credSharedDeletedLegacyFailed(), { results: [ytdlpDeletedResult()], deleted: ['ytdlp'] }),
    })
    await h.hydrate()
    await fireBatchWithCredential(h)
    const t = h.renderOnce().text
    check('mixed_cred_residual_other_cleared_warn',
      /登录状态可能仍然有效/.test(t) && /credential：部分完成/.test(t) && /ytdlp：已删除/.test(t),
      { msg: h.msgText() })
  }

  // 8. 收尾返修：单项/批量两入口的清除回执时序（等待刷新 / 刷新失败 / 刷新成功 + 后续新检查）
  await timingCase({ name: 'timing_single_ok', via: 'single', refresh: 'ok' })
  await timingCase({ name: 'timing_single_fail', via: 'single', refresh: 'fail' })
  await timingCase({ name: 'timing_batch_ok', via: 'batch', refresh: 'ok' })
  await timingCase({ name: 'timing_batch_fail', via: 'batch', refresh: 'fail' })
}

// Exercise the delivered script, not cut functions. This adapter has no receipt logic.
export async function receiptClick(src, reply, batch, runs = []) {
  const h = makeHost(src, { initialStatus:makeStatus({noCred:true}), downloadHandler:()=>reply })
  await h.hydrate()
  if (batch && !await h.fire(h.button('批量下载'))) throw Error('missing batch button')
  const gate=holdStatus(h)
  const click=h.fire(batch ? h.button('开始下载') : h.button('一键下载','ffmpeg'))
  await ticks(8)
  const notice=()=>h.renderOnce().downloadNotice
  const trace=[notice()]
  const status=run=>{const st=makeStatus({noCred:true}); st.data.downloadRuns=run?{ffmpeg:run}:{};return st}
  gate.send(status(runs[0])); if(!await click) throw Error('missing download handler')
  trace.push(notice())
  for(const run of runs.slice(1)){ h.setStatus(status(run));await h.poll();await ticks();trace.push(notice()) }
  const posts=h.reqs.filter(x=>x.path==='/api/bili-watch/download').map(x=>[x.method,x.body?.target])
  if(h.throws.length || JSON.stringify(posts)!==JSON.stringify([['POST','ffmpeg']])) throw Error(JSON.stringify({posts,throws:h.throws}))
  return trace
}

async function receiptCases() {
  const result=(...results)=>({ok:true,data:{results}}), run=(state,runId='this')=>({state,runId,note:'fixture reason'})
  for(const [name,reply,runs,match] of [
    ['400',{ok:false,why:'HTTP 400',data:{results:[{started:false,why:'插件目录里没有 scripts/fetch-deps.ps1'}]}},[],[/fetch-deps\.ps1/,/fetch-deps\.ps1/]],
    ['refused',result({started:false,why:'下载进程被宿主带走'}),[],[/被宿主带走/,/被宿主带走/]],
    ['started',result({started:true,runId:'this',log:'deps/download.log'}),[run('ok')],[/等待/,/复检通过/]],
    ['legacy-log',{ok:false,data:{log:'deps/download.log'}},[],[/未取得/,/未取得/]],
    ['sticky',result({started:true,runId:'this'}),[run('failed'),run('ok')],[/等待/,/失败：fixture reason/,/失败：fixture reason/]],
    ['other',result({started:true,runId:'this'}),[run('ok','other'),run('ok')],[/等待/,/未取得/,/未取得/]],
  ]) for(const batch of [false,true]) {
    const trace=await receiptClick(SRC,reply,batch,runs)
    check((batch?'batch':'single')+'-'+name,trace.length===match.length && match.every((re,i)=>re.test(trace[i])),{trace})
  }
}

// Observe the actual visible failure blocks; no extraction of helper source.
// Real data-bl-fail rows carry their parent dependency's text, whereas allFail is outside any row.
export async function failureCases(src) {
  const allRec={ note:'退出码 1（一键装全部）', tail:'RuntimeError: 模拟一键装全部失败的 traceback 末行' }
  const ffRec={ note:'退出码 1（ffmpeg 单项）', tail:'ffmpeg 单项失败的 traceback 末行：curl exit 22' }
  const all=(text)=>({id:'all',text:'一键装全部：'+text,inRow:false})
  const row=(text)=>({id:'ffmpeg',text:'最近一次失败：'+text,inRow:true})
  const labels=[
    ['both',allRec,ffRec,[all(allRec.note+'\n'+allRec.tail),row(ffRec.note+'\n'+ffRec.tail)]],
    ['absent',undefined,undefined,[]],
    ['null',null,null,[]],
    // Legacy row renders its heading for an empty object, but no invented detail. Empty allFail renders no heading.
    ['empty',{}, {},[row('')]],
    ['note-only',{note:allRec.note},{note:ffRec.note},[all(allRec.note),row(ffRec.note)]],
    ['tail-only',{tail:allRec.tail},{tail:ffRec.tail},[all(allRec.tail),row(ffRec.tail)]],
  ]
  const observations={}
  for(const [name,allFail,depFail,expected] of labels){
    const status=makeStatus({noCred:true})
    status.data.allFail=allFail
    status.data.deps.find(x=>x.id==='ffmpeg').fail=depFail
    const h=makeHost(src,{initialStatus:status})
    if(name==='both'){
      const observed=h.renderOnce().failureBlocks
      observations.initial={pass:Array.isArray(observed)&&observed.length===0&&!h.throws.length,detail:{observed,expected:[],throws:[...h.throws]}}
    }
    await h.hydrate()
    const observed=h.renderOnce().failureBlocks
    const rendered=h.renderOnce().rows.some(text=>text.includes('ffmpeg'))
    observations[name]={pass:rendered&&JSON.stringify(observed)===JSON.stringify(expected)&&!h.throws.length,
      detail:{observed,expected,rendered,throws:[...h.throws]}}
  }
  return observations
}

// Old-server payloads: exercise both real UI actions, not an extracted formatter.
async function legacyDeleteReceipts() {
  for (const via of ['single','batch']) for (const shape of ['mixed','clean','none','empty']) {
    const target = shape === 'mixed' ? 'credential' : 'ytdlp'
    const why = shape === 'mixed' ? '旧位置仍被占用，watch 会继续用它' : '本来就不存在'
    const data = shape === 'empty' ? {} : {
      deleted: shape === 'none' ? [] : [target],
      skipped: shape === 'clean' ? [] : [{id:target, why}],
    }
    const h = makeHost(SRC,{deleteHandler:() => ({ok:true,data})})
    await h.hydrate()
    if (via === 'batch') {
      await h.fire(h.button('批量清理'))
      if (target === 'credential') { await h.fire(h.input('B 站登录凭证')); await h.fire(h.input('yt-dlp')) }
      await h.fire(h.button('确认删除'))
    } else await h.fire(target === 'credential' ? h.button('清除凭证') : h.button('删除','yt-dlp'))
    const req=h.deleteReqs(), msg=h.msgText()
    const shown = shape === 'mixed' ? msg.includes('已删除') && msg.includes(target) && msg.includes(why)
      : shape === 'clean' ? msg.includes('已删除') && msg.includes(target) && !msg.includes('跳过')
      : shape === 'none' ? msg.includes('未删除') && msg.includes(why) : msg.includes('未删除')
    check(via+':'+shape, shown && !h.throws.length && req.length === 1 && req[0].method === 'POST' &&
      String(req[0].body?.targets) === target && (target !== 'credential' || req[0].body?.confirmed === true), {msg,req,throws:h.throws})
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.BW_PANEL_C31 === '1') await legacyDeleteReceipts()
  else if (process.env.BW_PANEL_C424 === '1') {
    for (const [name,entry] of Object.entries(await failureCases(SRC))) check(name,entry.pass,entry.detail)
  }
  else if (process.env.BW_PANEL_C35 === '1') await receiptCases()
  else if (process.env.BW_PANEL_NOTICE_ONLY === '1') { await downloadCases(); await noticeCases() }
  else if (process.env.BW_PANEL_SAVE_NOTICE_ONLY === '1') await saveNoticeCases()
  else await run()
  console.log(JSON.stringify({ ok:fails.length===0, total:Object.keys(cases).length, failed:fails, cases, throws:[] },null,2))
  if (process.env.BW_PANEL_NOTICE_ONLY === '1' || process.env.BW_PANEL_SAVE_NOTICE_ONLY === '1')
    process.exitCode = fails.length ? 1 : 0
  else process.exit(fails.length ? 1 : 0)
}

export { makeHost, makeStatus, ticks, holdStatus, cases, downloadCases, noticeCases }
