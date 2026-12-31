// C543 第一层：整份 client.js 进受控宿主真渲染，**真点击**「检查登录状态」按钮。
//   纪律（接 C195/C208/C235）：不抽函数、不注入 client.js 内部符号；外部只给 React / window /
//   document / fetch。fetch 桩记录每次 (path, method)，按受控脚本回 /login/check 响应。
//   从渲染树里找 data-bl-login-check-btn 节点调它的 onClick（不读源码文本比对），
//   再从渲染树里抽 data-bl-login-check 的 state/text 断言三态呈现。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const SRC = readFileSync(join(ROOT, 'client.js'), 'utf8')

const TUNING = {
  asrMaxSec: 1800, maxFrames: 500, asrTimeoutSec: 900, ffmpegTimeoutSec: 300,
  cmdTimeoutSec: 180, asrMemMB: 1536, lockTtlMin: 30, unitLimit: 5000,
  textLimit: 6000, toolTextCap: 6000, toolHead: 2000, dmBucketSec: 30, dmTop: 5,
  downloadMaxMB: 512, subRateMin10: 20, subRateMax10: 85, textBrief: 2000,
  asrDevice: 'auto',
}
function baseStatus(credDetail) {
  return {
    ok: true,
    data: {
      version: '0.4.20',
      credential: { exists: true, state: 'ok', updatedAt: '2026-10-28T05:37:32.636Z', ageDays: 10 },
      deps: [
        { id: 'ffmpeg', name: 'ffmpeg', ok: true, detail: 'deps/ffmpeg.exe', path: 'deps/ffmpeg.exe', removable: false, size: 98730496, estimate: '约 94 MB' },
        { id: 'ytdlp', name: 'yt-dlp', ok: true, detail: 'deps/yt-dlp.exe', path: 'deps/yt-dlp.exe', removable: true, size: 17840399, estimate: '约 17 MB' },
        { id: 'asr', name: 'ASR 环境', ok: true, detail: 'deps/venv-asr/python.exe', path: 'deps/venv-asr/python.exe', removable: false, size: 2416903948, estimate: '约 294 MB' },
        { id: 'ocr', name: 'OCR 环境', ok: true, detail: 'deps/venv-ocr/python.exe', path: 'deps/venv-ocr/python.exe', removable: false, size: 275556777, estimate: '约 263 MB' },
        { id: 'model', name: '转写模型', ok: true, detail: 'deps/hf-home', path: 'deps/hf-home', removable: true, size: 486213474, estimate: '约 464 MB' },
        { id: 'cuda', name: 'GPU 运行库', ok: true, na: false, detail: '已就绪', path: 'cublas64_12.dll', installable: true, removable: true, size: 2108269847, estimate: '约 1.4 GB' },
        { id: 'credential', name: 'B 站登录凭证', ok: true, detail: credDetail || '本地凭证字段齐全，上次更新于 2026-10-28（31 天前）；点「检查登录状态」确认是否仍有效', path: 'deps/credential.json', removable: true, size: 0, estimate: '扫码登录' },
      ],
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

// 建一次受控宿主，返回 { setSt, render, reqs, setCheckResponse, getRowTexts }
function makeHost(src) {
  let hookIdx = 0
  const hookStore = []
  const effects = {}
  let mountEffect = null
  let setSt = null
  const React = {
    useState(init) {
      const i = hookIdx++
      if (!(i in hookStore)) hookStore[i] = typeof init === 'function' ? init() : init
      const set = (v) => { hookStore[i] = typeof v === 'function' ? v(hookStore[i]) : v }
      if (i === 0) setSt = set
      return [hookStore[i], set]
    },
    // Reducer hooks occupy one persistent slot, with stable dispatch identity.
    // Like the fixture's useState, updates are synchronous; renderOnce/render
    // explicitly drives the next render. The product's reducer owns the state.
    useReducer(reducer, initialArg, init) {
      const i = hookIdx++
      if (!(i in hookStore)) {
        const slot = { value: typeof init === 'function' ? init(initialArg) : initialArg, reducer }
        slot.dispatch = (action) => { slot.value = slot.reducer(slot.value, action) }
        hookStore[i] = slot
      }
      const slot = hookStore[i]
      slot.reducer = reducer
      return [slot.value, slot.dispatch]
    },
    useRef(init) { const i = hookIdx++; if (!(i in hookStore)) hookStore[i] = { current: init }; return hookStore[i] },
    useMemo(fn) { hookIdx++; return fn() },
    useCallback(fn) { hookIdx++; return fn },
    useEffect(fn) { const i = hookIdx++; effects[i] = fn; if (mountEffect === null) mountEffect = fn },
    useLayoutEffect() { hookIdx++ },
    createElement: (t, p, ...c) => ({ type: t, props: p || {}, children: c.flat(Infinity).filter((x) => x != null && x !== false) }),
  }
  let registered = null
  const windowStub = {
    __ModuleLoader__: { load: (m) => { registered = m } },
    location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080' },
    addEventListener() {}, removeEventListener() {}, requestAnimationFrame(){return 1}, cancelAnimationFrame(){},
    confirm: () => true,
  }
  const documentStub = {
    head: { appendChild() {} },
    createElement: () => ({ textContent: '', setAttribute() {}, appendChild() {}, remove() {} }),
    querySelector: () => null,
    body: { appendChild() {} },
  }
  const reqs = []
  let statusData = baseStatus().data
  let checkQueue = []
  let checkGate = null
  const stubFetch = async (url, init = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '')
    const method = init.method || 'GET'
    reqs.push({ path, method })
    let payload
    if (path.startsWith('/api/bili-watch/status')) payload = { ok: true, data: statusData }
    else if (path === '/api/bili-watch/login/check') {
      if (checkGate) await checkGate
      payload = checkQueue.length ? checkQueue.shift() : { ok: false, state: 'unknown', why: '暂时无法确认：未取得预期的接口数据' }
    } else payload = { ok: true, data: {} }
    await tick()
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify(payload) }
  }
  const captured = {}
  const slots = { inject(_n, f) { return f() }, register(s, c) { captured[s.name] = c; return () => {} } }
  const throws = []
  try {
    const fn = new Function(
      'window', 'document', 'React', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'MutationObserver',
      `${src}\n;return true`,
    )
    // setInterval 用受控 no-op：Panel 挂载 effect 里有 setInterval(load,8000)，真跑会让进程不退出。
    fn(windowStub, documentStub, React, stubFetch, globalThis.setTimeout, globalThis.clearTimeout, () => 0, () => {}, globalThis.AbortController, class {observe(){} disconnect(){}})
    const mod = registered.factory((n) => { if (n === 'react') return React; throw new Error('req ' + n) })
    mod.apply({ effect(f) { try { return f() } catch (e) { throws.push('effect:' + e.message); return () => {} } }, get(n) { return n === 'slots' ? slots : undefined }, on() {} })
  } catch (e) {
    throws.push('bootstrap:' + e.message)
  }
  const panel = captured['plugins.bundle.config']

  // 一次渲染，收集：按钮节点、login-check 结果的 {state,text}、凭证行文本。
  function renderOnce() {
    hookIdx = 0
    const buttons = []
    const refreshes = []
    const checks = []
    const rows = []
    let tree
    try { tree = panel({}) } catch (e) { throws.push('render:' + e.message); return { buttons, refreshes, checks, rows } }
    const walk = (n, d) => {
      if (!n || typeof n !== 'object' || d > 60) return
      const p = n.props || {}
      if (Object.prototype.hasOwnProperty.call(p, 'data-bl-login-check-btn')) buttons.push(n)
      if (n.type === 'button' && textOf(n) === '刷新' && typeof p.onClick === 'function') refreshes.push(n)
      if (Object.prototype.hasOwnProperty.call(p, 'data-bl-login-check')) {
        const t = textOf(n)
        checks.push({ state: p['data-bl-login-state'], text: t, rescan: /重新扫码|去扫码登录/.test(t) })
      }
      if (Object.prototype.hasOwnProperty.call(p, 'data-bl-row')) rows.push(textOf(n))
      if (typeof n.type === 'function' && n.type !== panel) {
        hookIdx = 0
        let sub
        try { sub = n.type(n.props) } catch (e) { throws.push('sub:' + e.message); return }
        walk(sub, d + 1)
      }
      for (const c of (n.children || [])) walk(c, d + 1)
    }
    walk({ type: panel, props: {}, children: [tree] }, 0)
    return { buttons, refreshes, checks, rows }
  }

  // 真跑挂载 effect（ Panel 的 load()/refreshFacts()/setInterval(load,8000)）——
  //   这是指纹比对能生效的前提：load 真去 GET /status，才会在凭证变化时作废在途。
  const localTick = () => new Promise((r) => globalThis.setTimeout(r, 0))
  async function mount() {
    hookIdx = 0
    renderOnce()
    for (const fn of Object.values(effects)) {
      try { await fn() } catch (e) { throws.push('effect:' + e.message) }
    }
    // 等 load()/refreshFacts() 内的 async setSt 落地（否则 st 还是 null，没有按钮）。
    await localTick(); await localTick(); await localTick(); await localTick()
    hookIdx = 0
    renderOnce()
  }
  return {
    reqs, throws,
    reset() { hookIdx = 0 },
    setSt(v) { hookIdx = 0; if (setSt) setSt(v) },
    setStatus(d) { statusData = d },
    queueChecks(...items) { checkQueue.push(...items) },
    setCheckGate(g) { checkGate = g },
    // 用户主动刷新走真 Panel 按钮，等待实际 GET /status?fresh=1；
    // 不再从函数源码猜单引号（生成 bundle 双引号时会静默跳过 load）。
    runLoad: async () => {
      const refreshes = renderOnce().refreshes
      if (refreshes.length !== 1 || refreshes[0].props.disabled) throw new Error('C543: 找不到唯一可用刷新按钮')
      const count = () => reqs.filter(r => r.method === 'GET' && r.path === '/api/bili-watch/status?fresh=1').length
      const before = count()
      await refreshes[0].props.onClick()
      if (count() !== before + 1) throw new Error('C543: 刷新没有发起恰好一次实际 GET /status?fresh=1')
    },
    renderOnce,
    mount,
    credentialRowText() {
      hookIdx = 0; renderOnce()
      hookIdx = 0
      const r = renderOnce()
      return r.rows.find((t) => t.includes('B 站登录凭证')) || ''
    },
  }
}

const okPayload = { ok: true, state: 'ok', why: '凭证有效' }
const expiredPayload = { ok: false, state: 'expired', why: '凭证已失效' }
const unknownPayload = { ok: false, state: 'unknown', why: '暂时无法确认：未取得预期的接口数据' }
const tick = () => new Promise((r) => globalThis.setTimeout(r, 0))

async function runAll() {
  const out = { fatal: null, cases: {}, _stage: 'start' }

  // 场景 A：未点击零主动查询——只渲染（含 8 秒轮询的 load 语义由 renderOnce 模拟），/login/check 请求数必须为 0。
  {
    out._stage = 'noClick'
    const h = makeHost(SRC)
    await h.mount()
    await tick(); await tick()
    out.cases.noClick = {
      checkReqs: h.reqs.filter((r) => r.path === '/api/bili-watch/login/check').length,
      statusReqs: h.reqs.filter((r) => r.path.startsWith('/api/bili-watch/status')).length,
      credRow: h.credentialRowText().slice(0, 160),
      buttonTexts: h.renderOnce().buttons.map((b) => textOf(b)),
      throws: h.throws,
    }
  }

  // 场景 B/C/D：三结果格——真点击按钮，等异步返回，再渲染抽 data-bl-login-check。
  for (const [name, payload] of [['ok', okPayload], ['expired', expiredPayload], ['unknown', unknownPayload]]) {
    out._stage = 'case-' + name
    const h = makeHost(SRC)
    await h.mount()
    h.queueChecks(payload)
    const btn = h.renderOnce().buttons.find((b) => Object.prototype.hasOwnProperty.call(b.props, 'data-bl-login-check-btn'))
    if (btn && typeof btn.props.onClick === 'function') await btn.props.onClick()
    await tick(); await tick()
    const r = h.renderOnce()
    out.cases[name] = {
      clickReqs: h.reqs.filter((x) => x.path === '/api/bili-watch/login/check' && x.method === 'POST').length,
      check: r.checks[0] || null,
      credRow: r.rows.find((t) => t.includes('B 站登录凭证'))?.slice(0, 200) || '',
      throws: h.throws,
    }
  }

  // 场景 E：连点两次只发一个请求（防重入）。
  {
    out._stage = 'doubleClick'
    const h = makeHost(SRC)
    await h.mount()
    h.queueChecks(okPayload, okPayload)
    const btn = h.renderOnce().buttons.find((b) => Object.prototype.hasOwnProperty.call(b.props, 'data-bl-login-check-btn'))
    // 第一次点击后立即点第二次（在异步返回前）——busyRef 应挡住第二次。
    const p1 = btn.props.onClick()
    const p2 = btn.props.onClick()
    await p1; await p2; await tick(); await tick()
    out.cases.doubleClick = {
      checkReqs: h.reqs.filter((x) => x.path === '/api/bili-watch/login/check').length,
      throws: h.throws,
    }
  }

  // 场景 F：不确定态可再点（结束/失败可重试）——第一次 unknown 返回后再点第二次应再发一次。
  {
    out._stage = 'retry'
    const h = makeHost(SRC)
    await h.mount()
    h.queueChecks(unknownPayload, okPayload)
    let btn = h.renderOnce().buttons.find((b) => Object.prototype.hasOwnProperty.call(b.props, 'data-bl-login-check-btn'))
    await btn.props.onClick(); await tick(); await tick()
    btn = h.renderOnce().buttons.find((b) => Object.prototype.hasOwnProperty.call(b.props, 'data-bl-login-check-btn'))
    await btn.props.onClick(); await tick(); await tick()
    const r = h.renderOnce()
    out.cases.retry = {
      checkReqs: h.reqs.filter((x) => x.path === '/api/bili-watch/login/check').length,
      finalCheck: r.checks[0] || null,
      throws: h.throws,
    }
  }

  // 场景 G：凭证变更后在途返回不覆盖新凭证——点击发起检查（暂不返回），改 status 凭证行，
  //   再让在途返回，最终不应显示旧结果。
  {
    out._stage = 'credChanged'
    const h = makeHost(SRC)
    await h.mount()
    // gate 卡住 /login/check，让点击后的请求停在半路，制造真正的「在途」。
    let release
    h.setCheckGate(new Promise((r) => { release = r }))
    h.queueChecks(okPayload)
    h.reset()
    const btn = h.renderOnce().buttons.find((b) => Object.prototype.hasOwnProperty.call(b.props, 'data-bl-login-check-btn'))
    if (!btn) { out.cases.credChanged = { throws: h.throws, note: 'no button' }; return out }
    const p = btn.props.onClick()
    await tick()
    // 凭证在此期间被清除（换凭证）→ 真跑一次 load：它 GET /status 看到指纹变化，作废在途请求。
    const st2 = baseStatus('没登录，AI 字幕与部分接口不可用').data
    st2.deps[6].ok = false
    // 真清除凭证时顶层 credential 也会变（state:missing）；指纹取的就是这几个稳定字段。
    st2.credential = { exists: false, state: 'missing', updatedAt: null }
    h.setStatus(st2)
    await h.runLoad()
    // 现在才让旧的在途返回落地——它应被丢弃，不显示 ok。
    release()
    await p; await tick(); await tick()
    const r = h.renderOnce()
    out.cases.credChanged = {
      finalCheck: r.checks[0] || null,
      credRow: r.rows.find((t) => t.includes('B 站登录凭证'))?.slice(0, 200) || '',
      throws: h.throws,
    }
  }

  // 场景 H：跨午夜不误伤——点击发起检查（gate 卡住），只有 deps 行的 ageDays 变了，
  //   顶层 credential 稳定字段（state/updatedAt/exists）不变 → 指纹不变 → 在途结果不应被清掉。
  //   这是「指纹不能取含 ageDays 的 detail」这条修法的回归护栏（独立审核 2217 建议）。
  {
    out._stage = 'crossMidnight'
    const h = makeHost(SRC)
    await h.mount()
    let release
    h.setCheckGate(new Promise((r) => { release = r }))
    h.queueChecks(okPayload)
    h.reset()
    const btn = h.renderOnce().buttons.find((b) => Object.prototype.hasOwnProperty.call(b.props, 'data-bl-login-check-btn'))
    if (!btn) { out.cases.crossMidnight = { throws: h.throws, note: 'no button' }; return out }
    const p = btn.props.onClick()
    await tick()
    // 只把 deps 行 detail 的 ageDays 从 31 改 32（跨午夜），顶层 credential 一个字段不动。
    const st2 = baseStatus('本地凭证字段齐全，上次更新于 2026-10-28（32 天前）；点「检查登录状态」确认是否仍有效').data
    st2.credential = { exists: true, state: 'ok', updatedAt: '2026-10-28T05:37:32.636Z', ageDays: 32 }
    h.setStatus(st2)
    await h.runLoad()
    release()
    await p; await tick(); await tick()
    const r = h.renderOnce()
    out.cases.crossMidnight = {
      finalCheck: r.checks[0] || null,
      throws: h.throws,
    }
  }

  return out
}

runAll().then((out) => console.log('C543_PANEL_JSON=' + JSON.stringify(out))).catch((e) => {
  console.log('C543_PANEL_JSON=' + JSON.stringify({ fatal: String(e?.message || e), stack: String(e?.stack || '').slice(0, 400) }))
})
