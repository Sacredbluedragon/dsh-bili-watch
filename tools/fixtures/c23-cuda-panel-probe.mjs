// C23（#23 CUDA 资格/未知状态）客户端隔离探针。
// 整份 client.js 进受控宿主真渲染、真点击；只替换宿主边界（React/window/document/fetch），
// 不抽函数、不注入 client.js 内部符号。输出一行 JSON，判据由 verify.mjs 新检查计算。
// 覆盖：缺项计数/默认勾选/手选/禁用/旧勾选复核/unknown 展示/两处 all 引导。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { panelBundleExports } from './panel-bundle-exports.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const SRC = readFileSync(process.env.C23_CLIENT || join(ROOT, 'client.js'), 'utf8')

const TUNING = {
  asrMaxSec: 1800, maxFrames: 500, asrTimeoutSec: 900, ffmpegTimeoutSec: 300,
  cmdTimeoutSec: 180, asrMemMB: 1536, lockTtlMin: 30, unitLimit: 5000,
  textLimit: 6000, toolTextCap: 6000, toolHead: 2000, dmBucketSec: 30, dmTop: 5,
  downloadMaxMB: 512, subRateMin10: 20, subRateMax10: 85, textBrief: 2000,
  asrDevice: 'auto',
}

function dep(id, name, ok = true, extra = {}) {
  return { id, name, ok, detail: ok ? '已就绪' : '缺少', path: `deps/${id}`, removable: true, size: 0, estimate: '约 1 MB', ...extra }
}

function cudaRow(state) {
  const map = {
    ready: { ok: true, na: false, missing: false, installable: true, detail: '运行库可加载', path: 'cublas64_12.dll' },
    missing: { ok: false, na: false, missing: true, installable: true, detail: '未找到 CUDA 运行库', path: '' },
    not_detected: { ok: false, na: false, missing: false, installable: true, detail: '未检出 NVIDIA 显卡（不宣称物理无卡）', path: '' },
    unknown: { ok: false, na: false, missing: false, installable: true, detail: '探测异常：EACCES 权限不足', path: '' },
    not_applicable: { ok: false, na: true, missing: false, installable: false, detail: '此平台不适用 CUDA', path: '' },
  }
  return { id: 'cuda', name: 'GPU 运行库', state, removable: true, size: 0, estimate: '约 1.4 GB', ...map[state] }
}

function statusWith(cudaState, opts = {}) {
  const deps = [
    dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', opts.ffmpegOk !== false),
    dep('ytdlp', 'yt-dlp（通用 URL）'),
    dep('asr', 'ASR 环境'),
    dep('ocr', 'OCR 环境'),
    dep('model', '转写模型'),
    cudaRow(cudaState),
    dep('credential', 'B 站登录凭证', opts.credOk !== false, { path: 'deps/credential.json', size: 0, estimate: '扫码登录' }),
  ]
  return {
    ok: true,
    data: {
      version: '0.5.0',
      credential: { exists: opts.credOk !== false, state: opts.credOk !== false ? 'ok' : 'missing', updatedAt: opts.credOk !== false ? '2026-10-28T05:37:32.636Z' : null, ageDays: 10 },
      deps,
      downloading: [], download: null,
      gpu: { state: cudaState, deviceCount: cudaState === 'not_applicable' ? 0 : 1, dllReady: cudaState === 'ready', cudaLibs: cudaState === 'ready', noCard: false, unknown: cudaState === 'unknown', note: '' },
      cache: { bytes: 0, files: 0, days: 7, maxMb: 1024, autoClean: true, dir: 'deps/cache', lastAutoClean: { removed: 0, bytes: 0, failed: [], staleLocks: [], truncated: false, truncatedDirs: 0 } },
      tuning: { ...TUNING }, tuningDefaults: { ...TUNING },
      tuningRanges: {
        asrMaxSec: [300, 3600], maxFrames: [100, 1000], asrTimeoutSec: [300, 3600], ffmpegTimeoutSec: [60, 1800], cmdTimeoutSec: [60, 900], asrMemMB: [512, 16384],
        lockTtlMin: [5, 240], unitLimit: [1000, 20000], textLimit: [200, 10000], toolTextCap: [500, 12000], toolHead: [200, 5000], dmBucketSec: [5, 120], dmTop: [1, 20],
        downloadMaxMB: [64, 4096], subRateMin10: [5, 60], subRateMax10: [30, 200], textBrief: [100, 3000], asrDevice: ['auto', 'cpu'],
      },
      lastRun: { time: '2026-11-08T03:35:38.135Z', command: 'text', code: 0, ok: true, ms: 906 },
      ui: { hintDismissed: false, activationSeen: opts.activationSeen === true, showInSettings: true, autoHint: true },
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

const tick = () => new Promise((r) => globalThis.setTimeout(r, 0))

const has = (n, k) => Object.prototype.hasOwnProperty.call(n.props || {}, k)

function makeHost(initialStatus) {
  let hookIdx = 0
  const hookStore = []
  const effects = {}
  const callbacks = []
  let setSt = null
  let statusData = initialStatus && initialStatus.data ? initialStatus.data : initialStatus
  const reqs = []
  const bailouts = []
  let downloadGate = null
  const React = {
    useState(init) {
      const i = hookIdx++
      if (!(i in hookStore)) hookStore[i] = typeof init === 'function' ? init() : init
      const set = (v) => {
        const prev = hookStore[i]
        const next = typeof v === 'function' ? v(prev) : v
        // 模拟 React 状态更新语义：Object.is 相同则 bailout、不重渲染。记录以便断言「手选加入必须产生新引用」。
        if (Object.is(prev, next)) bailouts.push(i)
        hookStore[i] = next
      }
      if (i === 0) setSt = set
      return [hookStore[i], set]
    },
    useReducer(reducer, init) { const [v,set]=this.useState(init);return [v,a=>set(prev=>reducer(prev,a))] },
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
    confirm: () => true,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
  }
  const documentStub = {
    head: { appendChild() {} },
    createElement: () => ({ textContent: '', setAttribute() {}, appendChild() {}, remove() {} }),
    querySelector: () => null,
    body: { appendChild() {} }, documentElement: {},
  }
  const stubFetch = async (url, init = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '')
    const method = init.method || 'GET'
    let body = null
    try { body = init.body ? JSON.parse(init.body) : null } catch {}
    reqs.push({ path, method, body })
    let payload = { ok: true }
    if (path.startsWith('/api/bili-watch/status')) payload = { ok: true, data: statusData }
    else if (path === '/api/bili-watch/download') {
      if (downloadGate) await downloadGate
      const target=body.target, runId='click-'+reqs.length
      statusData={ ...statusData, downloadRuns: { ...(statusData.downloadRuns || {}), [target]: { runId, state:'running' } } }
      payload = { ok: true, data: { results: [{ target, runId, started: true, log: 'deps/download.log' }], started: 1 } }
    } else if (path.startsWith('/api/bili-watch/cache/preview')) {
      payload = { ok: true, data: { breakdown: { occupied: { bytes: 0, files: 0 }, removable: { bytes: 0, count: 0 }, unrecognized: { bytes: 0, files: 0 }, unrecognizedCount: 0 } } }
    } else if (path === '/api/bili-watch/config') payload = { ok: true }
    await tick()
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify(payload) }
  }
  const captured = {}
  const slots = { inject(_n, f) { return f() }, register(s, c) { captured[s.name] = c; return () => {} } }
  const throws = []
  let exported = null
  try {
    exported=panelBundleExports(SRC,['canDownloadRow','missingDeps'],{
      window:windowStub,document:documentStub,React,fetch:stubFetch,
      setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout,setInterval:()=>0,clearInterval:()=>{},
      AbortController:globalThis.AbortController,MutationObserver:class {observe(){}disconnect(){}},
    })
    const mod = registered.factory((n) => { if (n === 'react') return React; throw new Error('req ' + n) })
    mod.apply({ effect(f) { try { return f() } catch (e) { throws.push('effect:' + e.message); return () => {} } }, get(n) { return n === 'slots' ? slots : undefined }, on() {} })
  } catch (e) {
    throws.push('bootstrap:' + e.message)
  }
  const panel = captured['plugins.bundle.config']

  function walk(n, d, visit, inDlg = false) {
    if (!n || typeof n !== 'object' || d > 80) return
    const nowInDlg = inDlg || Object.prototype.hasOwnProperty.call(n.props || {}, 'data-bl-dlg')
    if (nowInDlg && Object.prototype.hasOwnProperty.call(n.props || {}, 'data-bl-dlgrow')) n.__inDlg = true
    visit(n)
    if (typeof n.type === 'function') {
      // 只展开无 hook 的 DepRow；CopyButton 等带 hook 的子组件跳过，避免共享 hookStore 污染 Panel。
      if (n.type.name === 'DepRow') {
        let sub
        try { sub = n.type(n.props) } catch (e) { throws.push('sub:' + e.message); return }
        walk(sub, d + 1, visit, nowInDlg)
      }
      return
    }
    for (const c of (n.children || [])) walk(c, d + 1, visit, nowInDlg)
  }

  function renderPanel() {
    hookIdx = 0
    const all = []
    let tree
    try { tree = panel({}) } catch (e) { throws.push('render:' + e.message); return all }
    walk(tree, 0, (n) => all.push(n))
    return all
  }

  async function mountPanel() {
    renderPanel()
    for (const fn of Object.values(effects)) {
      try { await fn() } catch (e) { throws.push('effect:' + e.message) }
    }
    for (let i = 0; i < 5; i++) await tick()
    renderPanel()
  }

  function renderComponent(name) {
    const comp = captured[name]
    if (!comp) return []
    hookIdx = 0
    const all = []
    let tree
    try { tree = comp({}) } catch (e) { throws.push(name + ':' + e.message); return all }
    walk(tree, 0, (n) => all.push(n))
    return all
  }

  async function mountComponent(name) {
    renderComponent(name)
    for (const fn of Object.values(effects)) {
      try { await fn() } catch (e) { throws.push(name + ':effect:' + e.message) }
    }
    for (let i = 0; i < 5; i++) await tick()
    return renderComponent(name)
  }



  function findButton(nodes, text) {
    return nodes.find((n) => n.type === 'button' && textOf(n).includes(text))
  }

  function findRow(nodes, name) {
    return nodes.find((n) => has(n, 'data-bl-row') && textOf(n).includes(name) && (n.children || []).some((c) => c && c.props && has(c, 'data-bl-dot')))
  }

  function rowInfo(nodes, name) {
    const row = findRow(nodes, name)
    if (!row) return null
    const dot = (row.children || []).find((c) => c && c.props && has(c, 'data-bl-dot'))
    const bad = []
    const detail = []
    for (const c of (row.children || [])) {
      if (c && c.props && has(c, 'data-bl-bad')) bad.push(textOf(c))
      if (c && c.props && has(c, 'data-bl-detail')) detail.push(textOf(c))
    }
    return {
      dot: dot ? dot.props['data-bl-dot'] : null,
      state: row.props['data-bl-state'] || null,
      badCount: bad.length,
      badText: bad.join('|'),
      detail: detail.join('|'),
      buttons: (row.children || []).filter((c) => c && c.type === 'button').map((b) => textOf(b)),
      text: textOf(row),
    }
  }

  function dlgRows(nodes) {
    return nodes.filter((n) => has(n, 'data-bl-dlgrow') && n.__inDlg).map((n) => {
      const input = (n.children || []).find((c) => c && c.props && c.props.type === 'checkbox')
      return {
        name: textOf(n).split(/\s{2,}/)[0] || textOf(n).slice(0, 20),
        text: textOf(n),
        checked: input ? input.props.checked === true : null,
        disabled: input ? input.props.disabled === true : null,
        input,
      }
    })
  }

  function gpuNote(nodes) {
    const n = nodes.find((x) => has(x, 'data-bl-gpu-note'))
    if (n) return textOf(n)
    // 兼容改前客户端：旧提示没有专用标记，按旧文案回找，用于红证据。
    const old = nodes.find((x) => has(x, 'data-bl-note')
      && /本机没检测到 NVIDIA 卡|有卡，但 GPU 运行库没装好|有卡且运行库就绪时/.test(textOf(x)))
    return old ? textOf(old) : null
  }

  return {
    throws, reqs, bailouts, pure: exported,
    setStatus(d) { statusData = d && d.data ? d.data : d },
    setDownloadGate(g) { downloadGate = g },
    mountPanel, renderPanel, mountComponent, renderComponent,
    findButton, rowInfo, dlgRows, gpuNote,
    async runLoad() {
      const b=findButton(renderPanel(),'刷新')
      if(!b||typeof b.props.onClick!=='function')throw Error('refresh control missing')
      await b.props.onClick()
      for(let i=0;i<4;i++)await tick()
    },
    async click(nodes, text) {
      const b = findButton(nodes, text)
      if (!b || typeof b.props.onClick !== 'function') return false
      await b.props.onClick()
      for (let i = 0; i < 4; i++) await tick()
      return true
    },
  }
}

async function run() {
  const out = { fatal: null, pure: {}, cases: {} }
  try {
    const h0 = makeHost(statusWith('unknown'))
    const p = h0.pure
    const rows = {
      unknown: cudaRow('unknown'),
      notDetected: cudaRow('not_detected'),
      notApplicable: cudaRow('not_applicable'),
      missing: cudaRow('missing'),
      ready: cudaRow('ready'),
      credential: dep('credential', 'B 站登录凭证', false),
      ffmpeg: dep('ffmpeg', 'ffmpeg', false),
    }
    for (const [k, d] of Object.entries(rows)) {
      out.pure[k] = { canDownload: p.canDownloadRow(d), missing: p.missingDeps([d]).length }
    }
    out.pure.mixedUnknownOnly = p.missingDeps([rows.unknown, rows.credential]).map((d) => d.id)
    out.pure.mixedMacOnly = p.missingDeps([rows.notApplicable]).map((d) => d.id)

    // 0) 转写设备提示：按后端 gpu.state 取五态，不得用旧布尔 deviceCount/dllReady 推导。
    out.gpuNotes = {}
    for (const s of ['not_applicable', 'not_detected', 'unknown', 'missing', 'ready']) {
      const h = makeHost(statusWith(s))
      await h.mountPanel()
      out.gpuNotes[s] = h.gpuNote(h.renderPanel())
    }
    // gpu.state 缺省时回退 cuda 行的 state；完全无状态时保留保守文案。
    {
      const status = statusWith('unknown')
      delete status.data.gpu.state
      const h = makeHost(status)
      await h.mountPanel()
      out.gpuNoteFromDep = h.gpuNote(h.renderPanel())
    }
    {
      const status = statusWith('unknown')
      delete status.data.gpu.state
      for (const d of status.data.deps) if (d.id === 'cuda') delete d.state
      const h = makeHost(status)
      await h.mountPanel()
      out.gpuNoteNoState = h.gpuNote(h.renderPanel())
    }

    // 1) 支持平台 unknown：不计缺、不默认；可手选；确认手选会 POST cuda。
    {
      const h = makeHost(statusWith('unknown'))
      await h.mountPanel()
      let nodes = h.renderPanel()
      out.cases.unknown = { row: h.rowInfo(nodes, 'GPU 运行库'), nodes: nodes.length, types: nodes.slice(0, 12).map((n) => typeof n.type === 'string' ? n.type : (n.type && n.type.name) || 'fn'), headText: textOf(nodes[0] || {}).slice(0, 120) }
      await h.click(nodes, '批量下载')
      nodes = h.renderPanel()
      const d1 = h.dlgRows(nodes)
      out.cases.unknown.dlg = d1.map(({ name, checked, disabled }) => ({ name, checked, disabled }))
      const cudaDlg = d1.find((x) => x.text.includes('GPU 运行库'))
      const before = h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body)
      await h.click(nodes, '开始下载')
      const after = h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body)
      out.cases.unknown.defaultConfirm = { before, after, msg: h.renderPanel().filter(n => has(n, 'data-bl-note') && (has(n, 'data-bl-download-notice') || textOf(n) === '没有勾选可下载的项。')).map(textOf) }
      // 再打开，手动勾选 unknown 后确认。
      nodes = h.renderPanel()
      await h.click(nodes, '批量下载')
      nodes = h.renderPanel()
      const row2 = h.dlgRows(nodes).find((x) => x.text.includes('GPU 运行库'))
      if (row2 && row2.input && typeof row2.input.props.onChange === 'function') row2.input.props.onChange()
      nodes = h.renderPanel()
      const d2 = h.dlgRows(nodes).find((x) => x.text.includes('GPU 运行库'))
      await h.click(nodes, '开始下载')
      const afterManual = h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body)
      out.cases.unknown.manual = { checkedBeforeConfirm: d2 ? d2.checked : null, after: afterManual }
      out.cases.unknown.throws = h.throws
    }

    // 1b) 支持平台 not_detected：不计缺、不默认；可手选；确认手选会 POST cuda。
    {
      const h = makeHost(statusWith('not_detected'))
      await h.mountPanel()
      let nodes = h.renderPanel()
      out.cases.notDetected = { row: h.rowInfo(nodes, 'GPU 运行库') }
      await h.click(nodes, '批量下载')
      nodes = h.renderPanel()
      const d1 = h.dlgRows(nodes)
      out.cases.notDetected.dlg = d1.map(({ name, checked, disabled }) => ({ name, checked, disabled }))
      const before = h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body)
      await h.click(nodes, '开始下载')
      out.cases.notDetected.defaultConfirm = {
        before,
        after: h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body),
      }
      nodes = h.renderPanel()
      await h.click(nodes, '批量下载')
      nodes = h.renderPanel()
      const row2 = h.dlgRows(nodes).find((x) => x.text.includes('GPU 运行库'))
      if (row2 && row2.input && typeof row2.input.props.onChange === 'function') row2.input.props.onChange()
      nodes = h.renderPanel()
      const d2 = h.dlgRows(nodes).find((x) => x.text.includes('GPU 运行库'))
      await h.click(nodes, '开始下载')
      out.cases.notDetected.manual = {
        checkedBeforeConfirm: d2 ? d2.checked : null,
        after: h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body),
      }
      out.cases.notDetected.throws = h.throws
    }

    // 2) macOS not_applicable：灰显、不可手选；旧勾选/强制 onChange 也不能 POST cuda。
    {
      const h = makeHost(statusWith('not_applicable'))
      await h.mountPanel()
      let nodes = h.renderPanel()
      out.cases.mac = { row: h.rowInfo(nodes, 'GPU 运行库') }
      await h.click(nodes, '批量下载')
      nodes = h.renderPanel()
      const d1 = h.dlgRows(nodes)
      out.cases.mac.dlg = d1.map(({ name, checked, disabled }) => ({ name, checked, disabled }))
      const cudaDlg = d1.find((x) => x.text.includes('GPU 运行库'))
      if (cudaDlg && cudaDlg.input && typeof cudaDlg.input.props.onChange === 'function') cudaDlg.input.props.onChange()
      nodes = h.renderPanel()
      await h.click(nodes, '开始下载')
      out.cases.mac.forced = { after: h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body), msg: h.renderPanel().filter(n => has(n, 'data-bl-note') && (has(n, 'data-bl-download-notice') || textOf(n) === '没有勾选可下载的项。')).map(textOf) }
      out.cases.mac.throws = h.throws
    }

    // 3) 正常有卡缺库：默认勾选，确认 POST cuda。
    {
      const h = makeHost(statusWith('missing'))
      await h.mountPanel()
      let nodes = h.renderPanel()
      out.cases.missing = { row: h.rowInfo(nodes, 'GPU 运行库') }
      await h.click(nodes, '批量下载')
      nodes = h.renderPanel()
      out.cases.missing.dlg = h.dlgRows(nodes).map(({ name, checked, disabled }) => ({ name, checked, disabled }))
      await h.click(nodes, '开始下载')
      out.cases.missing.after = h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body)
      out.cases.missing.throws = h.throws
    }

    // 4) 弹层打开期间状态从 missing 变成 ready：旧勾选提交前复核，不发 cuda。
    {
      const h = makeHost(statusWith('missing'))
      await h.mountPanel()
      let nodes = h.renderPanel()
      await h.click(nodes, '批量下载')
      nodes = h.renderPanel()
      out.cases.stale = { dlgOpen: h.dlgRows(nodes).map(({ name, checked, disabled }) => ({ name, checked, disabled })) }
      h.setStatus(statusWith('ready'))
      await h.runLoad()
      for (let i = 0; i < 3; i++) await tick()
      nodes = h.renderPanel()
      out.cases.stale.afterReady = h.dlgRows(nodes).map(({ name, checked, disabled }) => ({ name, checked, disabled }))
      await h.click(nodes, '开始下载')
      out.cases.stale.after = h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body)
      out.cases.stale.msg = h.renderPanel().filter(n => has(n, 'data-bl-note') && (has(n, 'data-bl-download-notice') || textOf(n) === '没有勾选可下载的项。')).map(textOf)
      out.cases.stale.throws = h.throws
    }

    // 4b) 弹层打开期间 cuda 从 missing 刷新成 unknown / not_detected（用户没碰 cuda）：
    //     默认勾选随缺项资格失效，弹层显示未勾，确认只发其他有效项（ffmpeg），不发 cuda。
    for (const [name, to] of [['pollUnknown', 'unknown'], ['pollNotDetected', 'not_detected']]) {
      const h = makeHost(statusWith('missing', { ffmpegOk: false }))
      await h.mountPanel()
      let nodes = h.renderPanel()
      await h.click(nodes, '批量下载')
      nodes = h.renderPanel()
      const openDlgRows = h.dlgRows(nodes).map(({ name: n, checked, disabled }) => ({ name: n, checked, disabled }))
      h.setStatus(statusWith(to, { ffmpegOk: false }))
      await h.runLoad()
      for (let i = 0; i < 3; i++) await tick()
      nodes = h.renderPanel()
      const afterRows = h.dlgRows(nodes).map(({ name: n, checked, disabled }) => ({ name: n, checked, disabled }))
      await h.click(nodes, '开始下载')
      const notices = () => h.renderPanel().filter(n => has(n, 'data-bl-download-notice')).map(textOf)
      const msg=notices()
      const old=statusWith(to, { ffmpegOk:false })
      old.data.downloadRuns={ ffmpeg:{ runId:'previous-click', state:'ok' } }
      h.setStatus(old); await h.runLoad(); await tick()
      out.cases[name] = {
        openDlgRows,
        afterRows,
        after: h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body),
        msg, afterOld: notices(),
        throws: h.throws,
      }
    }

    // 4c) 刷新为 unknown 后用户明确点选 cuda：可发 cuda（其他有效默认项 ffmpeg 保留）。
    {
      const h = makeHost(statusWith('missing', { ffmpegOk: false }))
      await h.mountPanel()
      let nodes = h.renderPanel()
      await h.click(nodes, '批量下载')
      nodes = h.renderPanel()
      h.setStatus(statusWith('unknown', { ffmpegOk: false }))
      await h.runLoad()
      for (let i = 0; i < 3; i++) await tick()
      nodes = h.renderPanel()
      const beforePick = h.dlgRows(nodes).map(({ name: n, checked, disabled }) => ({ name: n, checked, disabled }))
      const cudaRow2 = h.dlgRows(nodes).find((x) => x.text.includes('GPU 运行库'))
      // 只看「点选 cuda 这一次更新」的 bailout：先清空记录，再触发 onChange。
      h.bailouts.length = 0
      if (cudaRow2 && cudaRow2.input && typeof cudaRow2.input.props.onChange === 'function') cudaRow2.input.props.onChange()
      nodes = h.renderPanel()
      const pickedRows = h.dlgRows(nodes).map(({ name: n, checked, disabled }) => ({ name: n, checked, disabled }))
      const bailoutsAfterPick = h.bailouts.slice()
      await h.click(nodes, '开始下载')
      out.cases.manualAfterUnknown = {
        beforePick,
        pickedRows,
        bailoutsAfterPick,
        after: h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body),
        throws: h.throws,
      }
    }

    // 4d) ready 打开弹层：不勾、禁用、确认无请求。
    {
      const h = makeHost(statusWith('ready'))
      await h.mountPanel()
      let nodes = h.renderPanel()
      await h.click(nodes, '批量下载')
      nodes = h.renderPanel()
      out.cases.readyDlg = {
        dlg: h.dlgRows(nodes).map(({ name: n, checked, disabled }) => ({ name: n, checked, disabled })),
      }
      await h.click(nodes, '开始下载')
      out.cases.readyDlg.after = h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body)
      out.cases.readyDlg.msg = h.renderPanel().filter(n => has(n, 'data-bl-note') && (has(n, 'data-bl-download-notice') || textOf(n) === '没有勾选可下载的项。')).map(textOf)
      out.cases.readyDlg.throws = h.throws
    }

    // 5) 两处 all 引导：unknown 不触发横幅；有 ffmpeg 缺项时横幅只列 ffmpeg；按钮只发 all。
    for (const [name, st] of [
      ['unknownOnly', statusWith('unknown')],
      ['notDetectedOnly', statusWith('not_detected')],
      ['macOnly', statusWith('not_applicable')],
      ['ffmpegPlusUnknown', statusWith('unknown', { ffmpegOk: false })],
    ]) {
      const h = makeHost(st)
      const overlayNodes = await h.mountComponent('shell.overlay')
      const overlay = overlayNodes.filter((n) => Object.prototype.hasOwnProperty.call(n.props || {}, 'data-bl-overlay')).map(textOf)
      const overlayInstall=await h.click(overlayNodes, '去安装')
      const overlayReqs = h.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body)
      // 独立宿主：OverlayBanner 与 ActivationGuide 的 hook 槽互不串味。
      const ha = makeHost(st)
      const actNodes = await ha.mountComponent('plugins.bundle.activation')
      const activation = actNodes.filter((n) => Object.prototype.hasOwnProperty.call(n.props || {}, 'data-bl-activation')).map(textOf)
      const activationInstall=await ha.click(actNodes, '去安装')
      const allReqs = ha.reqs.filter((r) => r.path === '/api/bili-watch/download').map((r) => r.body)
      const hp=makeHost(st)
      await hp.mountPanel()
      const explicitInstall=!!hp.rowInfo(hp.renderPanel(),'ffmpeg')?.buttons.includes('一键下载')
      out.cases['all_' + name] = {overlay,overlayReqs,activation,allReqs,overlayInstall,activationInstall,explicitInstall,throws:[...h.throws,...ha.throws,...hp.throws]}
    }
  } catch (e) {
    out.fatal = String(e?.stack || e).slice(0, 2000)
  }
  console.log('C23_PANEL_JSON=' + JSON.stringify(out))
}

run()
