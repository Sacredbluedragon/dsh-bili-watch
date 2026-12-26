// C597 前端侧：初始化失败时真渲染 Panel，验缓存区不渲染占用数字、只显示不可用态。
//   整份 client.js 原样求值，不注入内部符号；只提供宿主本该提供的 React/window/document/fetch。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const SRC = readFileSync(join(ROOT, 'client.js'), 'utf8')

function baseStatus() {
  return { ok: true, data: {
    version: '0.4.23',
    credential: { exists: false, state: 'missing', updatedAt: null, ageDays: null },
    deps: [], downloading: [], download: null,
    gpu: { deviceCount: 0, dllReady: false, cudaLibs: false, noCard: true, unknown: false, note: '' },
    cache: { bytes: 120130255, files: 811, days: 7, maxMb: 2048, autoClean: true, dir: 'deps/cache',
      lastAutoClean: { removed: 0, bytes: 0, failed: [], skipReason: { state: 'throttled', at: Date.now() } } },
    legacyCache: { found: [], unreadable: [], facts: { clean: true, incomplete: false, found: false }, skipped: [] },
    tuning: {}, tuningDefaults: {}, tuningRanges: {}, lastRun: {}, ui: {}, warnings: [],
  } }
}

function runCase(src, status) {
  let hookIdx = 0
  const hookStore = []
  let setSt = null
  const React = {
    useState(init) {
      const i = hookIdx++
      if (!(i in hookStore)) hookStore[i] = typeof init === 'function' ? init() : init
      const set = (v) => { hookStore[i] = typeof v === 'function' ? v(hookStore[i]) : v }
      if (i === 0) setSt = set
      return [hookStore[i], set]
    },
    useRef(init) { const i = hookIdx++; if (!(i in hookStore)) hookStore[i] = { current: init }; return hookStore[i] },
    useMemo(fn) { hookIdx++; return fn() },
    useCallback(fn) { hookIdx++; return fn },
    useEffect() { hookIdx++ },
    useLayoutEffect() { hookIdx++ },
    createElement: (t, p, ...c) => ({ type: t, props: p || {}, children: c.flat(Infinity).filter((x) => x != null && x !== false) }),
  }
  let registered = null
  const windowStub = {
    __ModuleLoader__: { load: (m) => { registered = m } },
    location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080' },
    addEventListener() {}, removeEventListener() {},
  }
  const documentStub = { head: { appendChild() {} }, createElement: () => ({ textContent: '', setAttribute() {}, appendChild() {}, remove() {} }), querySelector: () => null, body: { appendChild() {} } }
  const stubFetch = async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => status })
  const captured = {}
  const slots = { inject(_n, f) { return f() }, register(s, c) { captured[s.name] = c; return () => {} } }
  const treeNodes = []
  const texts = []
  let errors = 0
  try {
    const fn = new Function('window', 'document', 'React', 'fetch', 'setTimeout', 'clearTimeout', 'AbortController', `${src}\n;return { cacheInitFailedNode, shouldSilenceFactsError }`)
    const exported = fn(windowStub, documentStub, React, stubFetch, globalThis.setTimeout, globalThis.clearTimeout, globalThis.AbortController)
    const mod = registered.factory((n) => { if (n === 'react') return React; throw new Error('req ' + n) })
    mod.apply({ effect(f) { try { return f() } catch (e) { errors++; return () => {} } }, get(n) { return n === 'slots' ? slots : undefined }, on() {} })
    const panel = captured['plugins.bundle.config']
    function render(comp, props) {
      hookIdx = 0
      texts.length = 0
      let tree
      try { tree = comp(props) } catch (e) { errors++; return }
      const walk = (n, d) => {
        if (!n || typeof n !== 'object' || d > 60) return
        const has = (k) => n.props && Object.prototype.hasOwnProperty.call(n.props, k)
        if (has('data-bl-fact-x')) treeNodes.push('fact-x')
        if (has('data-bl-fact-y')) treeNodes.push('fact-y')
        if (has('data-bl-fact-z')) treeNodes.push('fact-z')
        if (has('data-bl-cache-init-failed')) treeNodes.push('init-failed')
        if (has('data-bl-clean-now') || has('data-bl-clear-all')) treeNodes.push('clean-btn')
        // 1421 第1条：自救按钮（改位置）是失败态唯一出路，单独记标记供判据守。
        if (has('data-bl-cache-pick')) treeNodes.push('pick-btn')
        // 1228 第3条：真渲染取文字，判据要查文案而不是再查属性标记。
        for (const c of (n.children || [])) if (typeof c === 'string' || typeof c === 'number') texts.push(String(c))
        if (typeof n.type === 'function' && n.type !== comp) {
          hookIdx = 0
          let sub
          try { sub = n.type(n.props) } catch (e) { errors++; return }
          walk(sub, d + 1)
        }
        for (const c of (n.children || [])) walk(c, d + 1)
      }
      walk({ type: comp, props: props || {}, children: [tree] }, 0)
    }
    hookIdx = 0
    render(panel, {})
    if (setSt) setSt(status.data)
    hookIdx = 0
    render(panel, {})
    // 单独真调导出的函数，验它自身不含数字字段
    const nodeFailed = exported.cacheInitFailedNode(React.createElement, status.data.cache)
    const failedJson = JSON.stringify(nodeFailed)
    // 1228 第2条：真求值 shouldSilenceFactsError 验分场景——initFailed 才静默，
    //   预览超时/500(initFailed=false)、status 还没读到(null)都必须弹错。
    const silence = {
      initFailed: exported.shouldSilenceFactsError({ cache: { initFailed: true } }),
      previewFail: exported.shouldSilenceFactsError({ cache: { initFailed: false } }),
      statusNull: exported.shouldSilenceFactsError(null),
    }
    return { errors, treeNodes, renderedText: texts.join('|'), silence,
      failedNodeHasNumber: /bytes|files|个文件|项|\d+\s*(B|KB|MB|GB|TB)/.test(failedJson), failedNodeText: failedJson.slice(0, 200) }
  } catch (e) {
    return { errors: errors + 1, treeNodes, renderedText: texts.join('|'), fatal: String(e?.message || e) }
  }
}

const failed = baseStatus()
failed.data.cache = { ...failed.data.cache, initFailed: true, why: '缓存初始化失败，本次不使用缓存目录：测试原因', error: 'cache-init', dir: null,
  // P2-2②：塞一条带系统原文的诊断，验面板只呈现 why、不把 raw 渲染上屏。
  diagnostic: [{ target: '.../blocker/child/bili_watch_71675f71', code: 'ENOTDIR', raw: 'ENOTDIR: not a directory, mkdir ...' }],
  lastAutoClean: { removed: 0, bytes: 0, skipped: true, failed: [], skipReason: { state: 'init-unavailable', why: '测试原因' } } }
const out = {
  failed: runCase(SRC, failed),
  normal: runCase(SRC, baseStatus()),
}
process.stdout.write(JSON.stringify(out))
