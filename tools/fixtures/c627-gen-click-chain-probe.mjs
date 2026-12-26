/**
 * C627：按单元/批次清理面板五步点击链 E2E。
 *   真 eval 整份 client.js 进受控 React 宿主（不抽内部函数、不注入内部符号），
 *   fetch 接真 index.js 路由 handler，真起 cache 根、真造 gen 单元、真删真读回。
 *   一条链走完：打开 → 取消 → 只选批次 → 选整单元 → 确认后磁盘与回执；
 *   第六场景验「配置变化要求重预览」（真 UI 改删除方式后确认必须拒绝执行）。
 *   C727 复用面板宿主，验证全清预览的方式与凭据，覆盖独立请求换档。
 * stdout 一行 C627_CLICK_JSON=<json>。
 */
import fs from 'node:fs'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'
import { genAsrPath, genFramePath, writeGenAsr, writeGenFrame } from './gen-clean-sample.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const SRC = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c627-chain-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
delete process.env.BILI_WATCH_CACHE

const onlyEmptyFeedback = process.argv.includes('--empty-feedback')
const onlyManualFeedback = process.argv.includes('--manual-feedback')
const out = {}
const put = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body) }
const exists = (p) => fs.existsSync(p)
const tick = () => new Promise((r) => globalThis.setTimeout(r, 0))

function textOf(n) {
  if (n == null || n === false || n === true) return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (typeof n !== 'object') return ''
  let s = ''
  for (const c of (n.children || [])) s += textOf(c)
  return s
}

const TUNING = {
  asrMaxSec: 1800, maxFrames: 500, asrTimeoutSec: 900, ffmpegTimeoutSec: 300,
  cmdTimeoutSec: 180, asrMemMB: 1536, lockTtlMin: 30, unitLimit: 5000,
  textLimit: 6000, toolTextCap: 6000, toolHead: 2000, dmBucketSec: 30, dmTop: 5,
  downloadMaxMB: 512, subRateMin10: 20, subRateMax10: 85, textBrief: 2000, asrDevice: 'auto',
}
const TUNING_RANGES = {
  asrMaxSec: [300, 3600], maxFrames: [100, 1000], asrTimeoutSec: [300, 3600],
  ffmpegTimeoutSec: [60, 1800], cmdTimeoutSec: [60, 900], asrMemMB: [512, 16384],
  lockTtlMin: [5, 240], unitLimit: [1000, 20000], textLimit: [200, 10000],
  toolTextCap: [500, 12000], toolHead: [200, 5000], dmBucketSec: [5, 120],
  dmTop: [1, 20], downloadMaxMB: [64, 4096], subRateMin10: [5, 60],
  subRateMax10: [30, 200], textBrief: [100, 3000], asrDevice: ['auto', 'cpu'],
}
function baseStatus() {
  return {
    ok: true,
    data: {
      version: '0.4.22',
      credential: { exists: true, state: 'ok', updatedAt: new Date().toISOString(), ageDays: 0 },
      deps: [], downloading: [], download: null,
      gpu: { deviceCount: 1, dllReady: true, cudaLibs: true, noCard: false, unknown: false, note: '' },
      cache: { bytes: 4096, files: 6, days: 7, maxMb: 1024, autoClean: false, deleteMode: 'permanent',
        dir: 'deps/cache', lastAutoClean: { removed: 0, bytes: 0, failed: [], staleLocks: [], truncated: false, truncatedDirs: 0 } },
      tuning: { ...TUNING }, tuningDefaults: { ...TUNING }, tuningRanges: { ...TUNING_RANGES },
      lastRun: null,
      ui: { hintDismissed: true, activationSeen: true, showInSettings: true, autoHint: false },
      warnings: [],
    },
  }
}

// 受控 React 宿主：仿 c546，不抽 client.js 内部函数、不注入内部符号，
//   外部只给 React / window / document / fetch / timers，真 eval 整份面板脚本。
function makeHost(stubFetch) {
  let hookIdx = 0
  const hookStore = []
  const effects = {}
  const registered = {}
  const throws = []
  const React = {
    useState(init) {
      const i = hookIdx++
      if (!(i in hookStore)) hookStore[i] = typeof init === 'function' ? init() : init
      const set = (v) => { hookStore[i] = typeof v === 'function' ? v(hookStore[i]) : v }
      return [hookStore[i], set]
    },
    useRef(init) { const i = hookIdx++; if (!(i in hookStore)) hookStore[i] = { current: init }; return hookStore[i] },
    useMemo(fn) { hookIdx++; return fn() },
    useCallback(fn) { hookIdx++; return fn },
    useEffect(fn) { const i = hookIdx++; effects[i] = fn },
    useLayoutEffect() { hookIdx++ },
    createElement: (t, p, ...c) => ({ type: t, props: p || {}, children: c.flat(Infinity).filter((x) => x != null && x !== false) }),
  }
  const windowStub = {
    __ModuleLoader__: { load: (m) => { registered.mod = m } },
    location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080' },
    addEventListener() {}, removeEventListener() {},
  }
  const documentStub = {
    head: { appendChild() {} },
    createElement: () => ({ textContent: '', setAttribute() {}, appendChild() {}, remove() {} }),
    querySelector: () => null,
    body: { appendChild() {} },
  }
  const slots = { inject(_n, f) { return f() }, register(s, c) { registered[s.name] = c; return () => {} } }
  try {
    const fn = new Function(
      'window', 'document', 'React', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController',
      `${SRC}\n;return true`,
    )
    fn(windowStub, documentStub, React, stubFetch, globalThis.setTimeout, globalThis.clearTimeout, () => 0, () => {}, globalThis.AbortController)
    const mod = registered.mod.factory((n) => { if (n === 'react') return React; throw new Error('req ' + n) })
    mod.apply({ effect(f) { try { return f() } catch (e) { throws.push('effect:' + e.message) } }, get(n) { return n === 'slots' ? slots : undefined }, on() {} })
  } catch (e) { throws.push('bootstrap:' + e.message) }
  const panel = registered['plugins.bundle.config']

  function renderOnce() {
    hookIdx = 0
    const buttons = [], inputs = [], selects = [], notes = [], contents = [], titles = [], marked = []
    let tree
    try { tree = panel({}) } catch (e) { throws.push('render:' + e.message); return { buttons, inputs, selects, notes, contents, titles, marked } }
    const walk = (n, d, ctx) => {
      if (!n || typeof n !== 'object' || d > 80) return
      const p = n.props || {}
      if ('data-bl-cache-actions' in p || 'data-bl-cache-danger' in p || 'data-bl-cache-more-body' in p) marked.push(n)
      const myLabel = ('data-bl-dlgrow' in p)
        ? (n.children || []).map(textOf).find((t) => t && /[\u4e00-\u9fa5]/.test(t)) || '' : (ctx.label || '')
      if (n.type === 'button') buttons.push({ node: n, text: textOf(n).trim() })
      if (n.type === 'input') inputs.push({ node: n, label: myLabel })
      if (n.type === 'select') selects.push({ node: n, value: p.value })
      if ('data-bl-cache-feedback' in p || 'data-bl-clearall-empty' in p || 'data-bl-cache-more-feedback' in p) marked.push(n)
      if ('data-bl-note' in p) notes.push(textOf(n))
      if ('data-bl-sec-title' in p) titles.push(textOf(n))
      if ('data-bl-gen-content' in p) contents.push({ key: p['data-bl-gen-content'], text: textOf(n) })
      if (typeof n.type === 'function' && n.type !== panel) {
        let sub
        try { sub = n.type(n.props) } catch (e) { throws.push('sub:' + e.message); return }
        walk(sub, d + 1, { label: myLabel })
      }
      for (const c of (n.children || [])) {
        if (n.type === 'details' && !p.open && c?.type !== 'summary') continue
        walk(c, d + 1, { label: myLabel })
      }
      if (n.type === 'summary') buttons.push({ node: n, text: textOf(n).trim() })
    }
    walk({ type: panel, props: {}, children: [tree] }, 0, {})
    return { buttons, inputs, selects, notes, contents, titles, marked }
  }
  async function hydrate() {
    hookIdx = 0
    renderOnce()
    for (const fn of Object.values(effects)) { try { await fn() } catch (e) { throws.push('effect:' + e.message) } }
    for (let i = 0; i < 6; i++) await tick()
    renderOnce()
  }
  const fire = async (node, ...args) => {
    const fn = node && (typeof node.props?.onClick === 'function' ? node.props.onClick
      : (typeof node.props?.onChange === 'function' ? node.props.onChange : null))
    if (!fn) return false
    await fn(...args)
    await tick(); await tick()
    return true
  }
  return {
    throws, hydrate, renderOnce, fire,
    button: (txt) => renderOnce().buttons.find((b) => b.text === txt)?.node,
    buttonWith: (attr) => renderOnce().buttons.find(({ node }) => attr in node.props)?.node,
    checkbox: (labelPart) => renderOnce().inputs.find((i) => i.label.includes(labelPart))?.node,
    checked: (labelPart) => renderOnce().inputs.find((i) => i.label.includes(labelPart) && i.node.props.checked === true)?.node,
    modeSelect: () => renderOnce().selects.find((s) => s.value === 'permanent' || s.value === 'recycle')?.node,
    notes: () => renderOnce().notes,
    contents: () => renderOnce().contents,
    pickNote: () => renderOnce().notes.find((t) => /^(待清理|默认未勾选)/.test(t)) || '',
  }
}

async function run() {
  const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  let route = null
  const ctx = fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (r) => { route = r; return () => {} } },
    commands: { register: () => {} },
    on() {}, get() { return null },
    logger: { info() {}, warn() {}, error() {} },
  } })
  mod.apply(ctx) // apply 开头幂等建根 + initCachePath
  if (!route || typeof route.handler !== 'function') throw new Error('NO_ROUTE')
  const { cacheDir } = await import(pathToFileURL(path.join(ROOT, 'lib/cache-path.mjs')).href)
  const cache = cacheDir()
  const cfgPath = mod.depsPathSnapshot().cacheCfg
  const writeCfg = (mode) => put(cfgPath, JSON.stringify({ deleteMode: mode }))
  writeCfg('permanent')

  const apiPost = async (urlPath, body) => {
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = urlPath
    req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
    req.socket = { remoteAddress: '127.0.0.1' }
    let code = null, raw = null
    const res = {
      writeHead(c) { code = c; return this }, setHeader() { return this },
      write() {}, end(s) { raw = s; return this },
    }
    const p = route.handler(req, res)
    setImmediate(() => { req.emit('data', JSON.stringify(body || {})); req.emit('end') })
    await p
    let json = null
    try { json = JSON.parse(raw) } catch {}
    return { code, json }
  }

  // 真造一个 gen 单元：ASR + 三个帧批次（含 1.5s 小数）+ source 留存 + 用户自放内容。
  const UNIT = 'gen-click1234567'
  const udir = path.join(cache, '_tasks', UNIT)
  const files = {
    asr: genAsrPath(udir),
    b2: genFramePath(udir, 2),
    b5: genFramePath(udir, 5),
    b15: genFramePath(udir, 1.5),
    src: path.join(udir, 'source', 'r1-abc-xray1234', 'video.mp4'),
    foreign: path.join(udir, 'notes.psd'),
    nested: path.join(udir, 'frames', '2s', 'notes', 'stay.txt'),
  }
  const mkUnit = () => {
    writeGenAsr(udir)
    for (const step of [2, 5, 1.5]) writeGenFrame(udir, step)
    put(files.src, 'BIN'); put(files.foreign, 'PSD'); put(files.nested, 'NOTE')
  }
  if (!onlyManualFeedback && !onlyEmptyFeedback) mkUnit()
  const allHere = () => Object.values(files).every(exists)
  const ownedGone = () => ['asr', 'b2', 'b5', 'b15', 'src'].every((key) => !exists(files[key]))

  const reqs = []
  let statusMode = 'permanent'
  let lastFullClear
  let lastFullPreview
  let holdManualRequest
  const stubFetch = async (url, init = {}) => {
    const p = String(url).replace(/^https?:\/\/[^/]+/, '')
    let payload
    if (p.startsWith('/api/bili-watch/status')) {
      payload = baseStatus()
      payload.data.cache.deleteMode = statusMode
    }
    else if (p.startsWith('/api/bili-watch/')) {
      let body = null
      try { body = init.body ? JSON.parse(init.body) : null } catch {}
      reqs.push({ path: p, body })
      if (p === '/api/bili-watch/cache/clear' && !body?.all && holdManualRequest) {
        await holdManualRequest()
      }
      const r = await apiPost(p, body || {})
      if (p === '/api/bili-watch/cache/clear') lastFullClear = r.json
      if (p === '/api/bili-watch/cache/preview') lastFullPreview = r.json
      payload = { ...(r.json || { ok: false, why: 'no json' }), __status: r.code }
    } else payload = { ok: true, data: {} }
    await tick()
    const status = payload.__status || 200
    const raw = JSON.stringify(payload)
    return { ok: status >= 200 && status < 300, status, statusText: '',
      headers: { get: () => 'application/json' }, text: async () => raw }
  }
  const clearReqs = () => reqs.filter((r) => r.path === '/api/bili-watch/cache/gen/clear')

  const h = makeHost(stubFetch)
  await h.hydrate()
  if (onlyEmptyFeedback) {
    const bare = path.join(cache, 'BV1bare00000'), nested = path.join(cache, 'BV1nest00000', 'frames', 'p1', 'batch')
    const file = path.join(cache, 'login-qr.png')
    const populate = () => { fs.mkdirSync(bare, { recursive: true }); fs.mkdirSync(nested, { recursive: true }); put(file, 'control') }
    const disk = () => ({ bare: exists(bare), nested: exists(nested), file: exists(file) })
    populate()
    assert.ok(await h.fire(h.buttonWith('data-bl-manual-clean')))
    out.manualPreview = { notes: h.notes(), tree: disk() }
    assert.ok(await h.fire(h.buttonWith('data-bl-manual-execute')))
    out.manualAct = { notes: h.notes(), tree: disk(), ok: lastFullClear?.ok }
    populate()
    assert.ok(await h.fire(h.button('更多清理方式与缓存详情'), { preventDefault() {} }))
    assert.ok(await h.fire(h.buttonWith('data-bl-clear-all')))
    out.fullPreview = { group: textOf(h.renderOnce().marked.find(n => 'data-bl-clearall-empty' in n.props)), tree: disk() }
    assert.ok(await h.fire(h.buttonWith('data-bl-clear-confirm')))
    out.fullAct = { feedback: textOf(h.renderOnce().marked.find(n => 'data-bl-cache-more-feedback' in n.props)), tree: disk(), ok: lastFullClear?.ok }
    out.hostThrows = h.throws
    return
  }
  if (onlyManualFeedback) {
    const clean = async () => {
      const count = reqs.filter(r => r.path === '/api/bili-watch/cache/clear').length
      assert.ok(await h.fire(h.buttonWith('data-bl-manual-clean')))
      assert.ok(await h.fire(h.buttonWith('data-bl-manual-execute')))
      assert.equal(reqs.filter(r => r.path === '/api/bili-watch/cache/clear').length, count + 1)
      assert.equal(lastFullClear?.ok, true)
      const note = h.renderOnce().marked.find(n => 'data-bl-cache-feedback' in n.props)
      return { message: textOf(note), receipt: lastFullClear.data.receipt }
    }
    const qr = path.join(cache, 'login-qr.png')
    put(qr, 'sample')
    out.plain = await clean()
    assert.equal(exists(qr), false)
    const name = 'BV1mixed0000'
    const note = path.join(cache, name, 'notes.txt')
    put(path.join(cache, name, 'meta.json'), JSON.stringify({ bv: name, ledgerVersion: 2, files: [] }))
    put(note, 'keep this')
    out.mixed = await clean()
    out.kept = fs.readFileSync(note, 'utf8') === 'keep this'
    out.hostThrows = h.throws
    return
  }
  const moreLabel = '更多清理方式与缓存详情'
  const toggleMore = async (host) => {
    assert.ok(await host.fire(host.button(moreLabel), { preventDefault() {} }))
  }
  assert.ok(h.button('手动清理…') && h.button('按视频清理…'))
  const manualButton = () => h.buttonWith('data-bl-manual-clean')
  assert.equal(manualButton()?.props.disabled, false, '手动清理默认可用')
  assert.ok(h.renderOnce().inputs.some(({ node }) => 'data-bl-auto-clean' in node.props && node.props.checked === false))
  for (const value of [7, 1024]) {
    assert.ok(h.renderOnce().inputs.some(({ node }) => 'data-bl-input' in node.props && Number(node.props.value) === value))
  }
  assert.ok(!h.renderOnce().titles.includes('旧缓存'))
  assert.ok(!h.button('查看并清理…') && !h.button('按单元/批次清理…'))
  assert.ok(!h.buttonWith('data-bl-clear-all'), '默认折叠时不应暴露全清按钮')
  await toggleMore(h)
  assert.ok(h.renderOnce().titles.includes('旧缓存') && h.button('查看并清理…'))
  const { marked, buttons } = h.renderOnce()
  const renderedButton = (attr) => buttons.find(({ node }) => attr in node.props)?.node
  const danger = marked.find((n) => 'data-bl-cache-danger' in n.props)
  const contains = (parent, child) => !!parent && (parent === child
    || (parent.children || []).some((n) => contains(n, child)))
  const clearAll = renderedButton('data-bl-clear-all')
  assert.ok(clearAll && contains(danger, clearAll), '全清按钮应位于独立危险区')
  assert.match(textOf(danger), /(?:包括|包含|一并删除).*?(?:自行放入|自己放入|自放).*?文件|(?:自行放入|自己放入|自放).*?文件.*?(?:删除|清空)/)
  const actionGroups = marked.filter((n) => 'data-bl-cache-actions' in n.props)
  assert.ok(actionGroups.every((n) => !contains(n, danger) && !contains(n, clearAll)))
  assert.ok(actionGroups.some((n) => ['data-bl-gen-preview', 'data-bl-bv-preview', 'data-bl-other-preview']
    .every((attr) => {
      const button = renderedButton(attr)
      return !!button && contains(n, button)
    })), '三种精细清理入口应归在同一普通操作组')
  await toggleMore(h)
  assert.ok(!h.renderOnce().titles.includes('旧缓存') && !h.button('查看并清理…'))

  const manualSample = path.join(cache, 'login-qr.png')
  put(manualSample, 'manual clean sample')
  const manualRequests = () => reqs.filter((r) => r.path === '/api/bili-watch/cache/clear').length
  const beforeManual = manualRequests()
  assert.ok(await h.fire(h.button('手动清理…')))
  assert.ok(h.button('确认清理') && exists(manualSample))
  assert.equal(manualRequests(), beforeManual)
  assert.ok(await h.fire(h.button('取消')))
  assert.ok(!h.button('确认清理') && exists(manualSample))
  assert.equal(manualRequests(), beforeManual)
  assert.ok(await h.fire(h.button('手动清理…')))
  let releaseRequest
  let requestStarted
  const started = new Promise((resolve) => { requestStarted = resolve })
  const held = new Promise((resolve) => { releaseRequest = resolve })
  holdManualRequest = () => { requestStarted(true); return held }
  const submission = h.fire(h.button('确认清理'))
  try {
    assert.equal(await Promise.race([started, submission.then(() => false)]), true)
    assert.equal(manualButton()?.props.disabled, true, '手动清理请求未完成时应禁用入口')
    assert.ok(exists(manualSample), '请求仍挂起时样本应保留')
  } finally {
    holdManualRequest = null
    releaseRequest()
    await submission
  }
  assert.equal(manualButton()?.props.disabled, false, '手动清理结束后应恢复可用')
  assert.equal(manualRequests(), beforeManual + 1)
  assert.ok(!exists(manualSample))
  await toggleMore(h)
  if (h.throws.length) throw new Error('host throws: ' + h.throws.join(' | '))

  const openBtn = '按单元/批次清理…'
  const confirmBtn = '确认清理所选单元/批次'
  const unitLabel = '[整单元] _tasks/' + UNIT
  const batchLabel = '[帧批次] _tasks/' + UNIT + '/frames/2s'
  const touched = (b) => !!(b && b.props && b.props.disabled === true)
  const cleanReqCount = clearReqs().length

  // ① 打开：确认框出现，默认空选（确认按钮禁用 + 「默认未勾选」提示），列出整单元与三批次。
  await h.fire(h.button(openBtn))
  {
    const r = h.renderOnce()
    out.s1Open = {
      confirmShown: r.buttons.some((b) => b.text === confirmBtn),
      confirmDisabled: touched(r.buttons.find((b) => b.text === confirmBtn)?.node),
      defaultEmptyNote: r.notes.some((t) => t.includes('默认未勾选')),
      unitListed: r.inputs.some((i) => i.label.includes(unitLabel)),
      batchesListed: ['2s', '5s', '1.5s'].filter((s) => r.inputs.some((i) => i.label.includes('/frames/' + s))).length,
      contentsShown: r.contents.length,
      diskSafe: allHere(),
    }
  }

  // ② 取消：确认框消失、零删除、磁盘文件全在。
  await h.fire(h.button('取消'))
  {
    const r = h.renderOnce()
    out.s2Cancel = {
      confirmGone: !r.buttons.some((b) => b.text === confirmBtn),
      clearReqDelta: clearReqs().length - cleanReqCount,
      diskSafe: allHere(),
    }
  }

  // ③ 只选批次：重新打开，只勾 2s 帧批次；确认可用、范围为 1 项。
  //   2026-12-09 三项修复第2项：批次行现在也展开自己的 contents（服务端给批次补了
  //   contents.foreign），否则批次内自放文件会随批次被删却不在确认框点名。期望 1。
  await h.fire(h.button(openBtn))
  await h.fire(h.checkbox(batchLabel))
  {
    const r = h.renderOnce()
    out.s3Batch = {
      confirmEnabled: !touched(r.buttons.find((b) => b.text === confirmBtn)?.node),
      batchChecked: !!r.inputs.find((i) => i.label.includes(batchLabel) && i.node.props.checked === true),
      unitUnchecked: !r.inputs.find((i) => i.label.includes(unitLabel) && i.node.props.checked === true),
      pickBatch: h.pickNote().includes('待清理 3 个文件'),
      nestedOff: h.checkbox('保留 _tasks/' + UNIT + '/frames/2s/notes/stay.txt')?.props.checked === false,
      topUnlisted: !h.checkbox('notes.psd'),
      contentsShown: r.contents.length,
      diskSafe: allHere(),
    }
  }

  // ④ 选整单元：撤掉批次、勾整单元；范围仍是 1 项，但确认框展开该单元的实际内容。
  await h.fire(h.checkbox(batchLabel))
  await h.fire(h.checkbox(unitLabel))
  {
    const r = h.renderOnce()
    const keys = r.contents.map((c) => c.key)
    out.s4Unit = {
      unitChecked: !!r.inputs.find((i) => i.label.includes(unitLabel) && i.node.props.checked === true),
      batchUnchecked: !r.inputs.find((i) => i.label.includes(batchLabel) && i.node.props.checked === true),
      pickUnit: h.pickNote().includes('待清理 11 个文件'),
      contentKeys: keys,
      hasAsr: keys.includes('ASR'), hasFrames: keys.includes('帧'),
      hasSources: keys.includes('留存源（含 --keep-source）'),
      topOff: h.checkbox('notes.psd')?.props.checked === false,
      nestedOff: h.checkbox('stay.txt')?.props.checked === false,
    }
  }

  // ⑤ 确认：真发 /gen/clear，真删真读回；回执说人话，磁盘全空。
  const extraOn = await h.fire(h.checkbox('notes.psd'))
  await h.fire(h.button(confirmBtn))
  {
    const cr = clearReqs()
    const last = cr[cr.length - 1] || {}
    out.s5Confirm = {
      clearReqDelta: cr.length - cleanReqCount,
      tokensSent: Array.isArray(last.body?.tokens) ? last.body.tokens.length : -1,
      extraOn, extrasSent: last.body?.extraTokens?.length ?? 0,
      msg: h.notes().filter((t) => /已清理|没有可清理/.test(t)).pop() || '',
      diskOwnedGone: ownedGone(), topGone: !exists(files.foreign), nestedKept: exists(files.nested),
    }
  }

  // 单独清搜索时，热门回答与混用目录里的状态文件应留在原位。
  const otherOpen = '搜索、热门与本地缓存…'
  const confirmPicked = '确认清理所选缓存'
  await h.fire(h.button(otherOpen))
  assert.ok(h.renderOnce().titles.some((title) => title.startsWith('清理搜索、热门与本地缓存')))
  assert.ok(h.notes().some((note) => note.includes('当前没有可选的搜索、热门或本地缓存')))
  assert.equal(h.button(confirmPicked)?.props.disabled, true)
  await h.fire(h.button('取消'))
  const search = path.join(cache, '_search', 'search.abcdef.tool.txt')
  const hot = path.join(cache, '_hot', 'hot.abcdef.tool.txt')
  const state = path.join(cache, '_misc', 'injection-warned.json')
  put(search, 'search')
  put(hot, 'hot')
  put(state, '{}')
  await h.fire(h.button(otherOpen))
  await h.fire(h.checkbox('搜索结果'))
  await h.fire(h.button(confirmPicked))
  out.searchOnly = !exists(search) && exists(hot) && exists(state)

  // 根级统计可以纳入文件，而 BV 按项选择仍需额外勾选；整视频另有源视频开关。
  const bv = 'BV1zz411c711'
  const videoDir = path.join(cache, bv)
  const note = path.join(videoDir, 'user-note.txt')
  const source = path.join(videoDir, 'frames', 'p1', 'source.mp4')
  put(note, 'keep unless selected')
  put(source, Buffer.alloc(4096))
  assert.ok((await apiPost('/api/bili-watch/cache/preview?summary=1', {})).json.data.breakdown.removable.files >= 2)
  await h.fire(h.button('按 BV / 分 P / 帧批次清理…'))
  assert.ok(h.renderOnce().titles.some((title) => title.startsWith('按 BV / 分 P / 帧批次清理')))
  await h.fire(h.checkbox('[BV 单元] ' + bv))
  assert.match(h.pickNote(), /待清理 0 个文件.*没有默认可清理的文件.*逐项纳入/)
  assert.ok(h.pickNote().includes(`上方 ${bv} 的视频行点「清空此视频全部缓存…」`))
  assert.equal(h.button(confirmPicked)?.props.disabled, true)
  assert.equal(h.checkbox(`保留 ${bv}/frames/p1/source.mp4`)?.props.disabled, true)
  await h.fire(h.button('清空此视频全部缓存…'))
  assert.equal(h.checkbox('保留共享源视频')?.props.checked, false)
  assert.match(h.pickNote(), /待清理 2 个文件.*包含共享源/)
  await h.fire(h.checkbox('保留共享源视频'))
  assert.match(h.pickNote(), /^待清理 1 个文件 \/ [^。]+。共享源及其身份记录将保留（含 0 份 meta\.json）。$/)
  await h.fire(h.button('返回列表'))
  await h.fire(h.checkbox(`保留 ${bv}/user-note.txt`))
  assert.match(h.pickNote(), /待清理 1 个文件/)
  assert.equal(h.button(confirmPicked)?.props.disabled, false)
  await h.fire(h.button(confirmPicked))
  assert.ok(!exists(note) && exists(source), '普通 BV 勾选只应清理额外选中的文件')

  const smallBv = 'BV1zz411c710'
  const smallSource = path.join(cache, smallBv, 'frames', 'p1', 'source.mp4')
  put(smallSource, Buffer.alloc(32))
  put(note, 'remove this file while keeping source')
  assert.ok(await h.fire(h.button('按视频清理…')))
  const videoButtons = h.renderOnce().buttons.map(({ node }) => node.props['data-bl-video-clear']).filter(Boolean)
  assert.deepEqual(videoButtons.slice(0, 2), [bv, smallBv])
  assert.ok(await h.fire(h.renderOnce().buttons.find(({ node }) => node.props['data-bl-video-clear'] === bv)?.node))
  assert.ok(await h.fire(h.checkbox('保留共享源视频')))
  assert.ok(await h.fire(h.button('确认清理并保留源视频')))
  assert.ok(!exists(note) && exists(source) && exists(smallSource))
  assert.ok(!h.button('确认清理并保留源视频'))

  // 同一任务的转写正文、改道副本、两本账和回答能随任务清掉。
  const { mergeLedger, recordWrittenArtifacts } = await import('../../lib/frames.mjs')
  const tag = 'gen-0123456789'
  const task = path.join(cache, '_tasks', tag)
  const answer = path.join(task, 'asr.abcdef.tool.txt')
  const transcript = path.join(task, 'asr.txt')
  const copy = path.join(task, 'safe-output', 'asr.json')
  const ledger = path.join(task, 'meta.json')
  put(ledger, JSON.stringify(mergeLedger({ bv: tag }, [])))
  put(answer, 'answer')
  put(transcript, 'transcript')
  put(copy, '{}')
  recordWrittenArtifacts([transcript, copy])
  const copyLedger = path.join(task, 'safe-output', 'meta.json')
  const registered = exists(copyLedger)
  await h.fire(h.button(openBtn))
  await h.fire(h.checkbox('[整单元] _tasks/' + tag))
  await h.fire(h.button(confirmBtn))
  out.taskOutputs = registered && [answer, transcript, copy, ledger, copyLedger].every((file) => !exists(file))

  // ⑥ 配置变化要求重预览：重新造单元，打开并勾整单元，真 UI 改删除方式，
  //    再点确认必须拒绝执行（msg 要求重预览）、磁盘还在、没有新的 clear 请求。
  mkUnit()
  const beforeCfgChange = clearReqs().length
  await h.fire(h.button(openBtn))
  await h.fire(h.checkbox(unitLabel))
  const sel = h.modeSelect()
  await h.fire(sel, { target: { value: 'recycle' } })
  {
    const r = h.renderOnce()
    out.s6Mode = {
      modeChanged: !touched(r.buttons.find((b) => b.text === confirmBtn)?.node), // 勾选仍在
      selectNow: r.selects.find((s) => s.value === 'permanent' || s.value === 'recycle')?.value || '',
      diskSafe: allHere(),
    }
  }
  await h.fire(h.button(confirmBtn))
  {
    const msg = h.notes().filter((t) => /重预览|预览之后变了|重新预览|重新选择清理范围/.test(t)).pop() || ''
    out.s6ConfirmRejected = {
      msg,
      rejected: !h.button(confirmBtn) && /重预览|重新预览|重新选择清理范围/.test(msg),
      clearReqDelta: clearReqs().length - beforeCfgChange,
      diskSafe: allHere(),
    }
  }
  // C727: tab A opens the actual full-clear dialog. A separate configuration
  // request changes the persisted mode before A submits the displayed confirmation.
  const artifact = path.join(cache, 'full-clear-mode.txt')
  put(artifact, 'full-clear mode sample')
  const snapshot = () => Object.fromEntries(fs.readdirSync(cache, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== '.bili-watch-root')
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name)
      return [path.relative(cache, file), fs.readFileSync(file, 'hex')]
    }))
  const before = snapshot()
  const unchanged = () => JSON.stringify(snapshot()) === JSON.stringify(before)
  statusMode = 'recycle'
  const saveMode = (deleteMode) => apiPost('/api/bili-watch/config', { deleteMode })
  if (!(await saveMode('recycle')).json?.ok) throw new Error('Unable to configure recycle')
  const full = makeHost(stubFetch)
  await full.hydrate()
  await toggleMore(full)
  if (!await full.fire(full.button('彻底清空'))) throw new Error('Full-clear button missing')
  if (!full.button('确认彻底清空')) throw new Error('Recycle confirmation button missing')
  // 在实际渲染树中验证确认框紧邻危险区，避免用源码字符距离推断布局。
  const previewTree = full.renderOnce()
  const moreBody = previewTree.marked.find((n) => 'data-bl-cache-more-body' in n.props)
  const dangerRow = moreBody.children.findIndex((n) => n?.props && 'data-bl-cache-danger' in n.props)
  const fullConfirmBtn = previewTree.buttons.find(({ node }) => 'data-bl-clear-confirm' in node.props)?.node
  assert.ok(dangerRow >= 0 && fullConfirmBtn && contains(moreBody.children[dangerRow + 1], fullConfirmBtn),
    '彻底清空确认框应紧随危险区')
  const shownPreview = lastFullPreview?.data
  const recycleWording = full.notes().some((note) => note.includes('回收站') && note.includes('还原'))
  if (!(await saveMode('permanent')).json?.ok) throw new Error('Separate permanent-mode save failed')
  if (!await full.fire(full.button('确认彻底清空'))) throw new Error('Full-clear confirmation did not submit')
  const clearPath = '/api/bili-watch/cache/clear'
  const fullBody = reqs.findLast((r) => r.path === clearPath)?.body
  const fullReply = lastFullClear
  out.fullClearMode = {
    recycleWording, previewMode: shownPreview?.mode,
    sentPreview: Boolean(shownPreview?.previewId && fullBody?.previewId === shownPreview.previewId),
    sentTokens: JSON.stringify(fullBody?.tokens) === JSON.stringify(shownPreview?.tokens),
    sentOverride: Object.hasOwn(fullBody || {}, 'mode'),
    ok: fullReply?.ok, removed: fullReply?.data?.removed, bytes: fullReply?.data?.bytes,
    mode: fullReply?.data?.mode, why: fullReply?.why, needRepreview: fullReply?.data?.needRepreview,
    artifactKept: exists(artifact), diskUnchanged: unchanged(),
    notes: full.notes().filter((note) => /已清理|重新预览/.test(note)),
  }
  const refused = async (body) => {
    const { json } = await apiPost(clearPath, body)
    return { ok: json?.ok, why: json?.why, ...json?.data, diskUnchanged: unchanged() }
  }
  const oldWithOverride = await refused({ ...fullBody, mode: 'recycle' })
  const alternate = (await apiPost(clearPath, { all: true, mode: 'recycle' })).json
  const { tokens, previewId } = alternate.data
  const current = { all: true, confirmed: true, tokens, previewId }
  const conflicting = await refused({ ...current, mode: 'recycle' })
  const missing = await refused({ all: true, confirmed: true, tokens })
  const tampered = await refused({ ...current, tokens: [...tokens, 'unknown|fp'] })
  const now = Date.now
  let expired
  try {
    Date.now = () => now() + 16 * 60 * 1000
    expired = await refused(current)
  } finally {
    Date.now = now
  }
  out.fullClearApi = { alternateMode: alternate.data.mode, alternateNeedConfirm: alternate.data.needConfirm,
    oldWithOverride, conflicting, missing, tampered, expired }

  // The panel status still says recycle. Only the new preview should switch the
  // dialog to permanent, and the confirmed same-mode request should clear the files.
  if (!await full.fire(full.button('彻底清空'))) throw new Error('Full-clear re-preview did not open')
  const permanentWording = full.notes().some((note) => note.includes('永久删除') && note.includes('不可恢复'))
  const diskBeforeConfirm = unchanged()
  if (!await full.fire(full.button('确认彻底清空（不可恢复）'))) throw new Error('Fresh permanent confirmation missing')
  out.fullClearSameMode = {
    permanentWording, diskBeforeConfirm, ok: lastFullClear?.ok, mode: lastFullClear?.data?.mode,
    removed: lastFullClear?.data?.removed, bytes: lastFullClear?.data?.bytes,
    direct: lastFullClear?.data?.receipt?.directFiles,
    diskRemoved: Object.keys(before).length, diskBytes: Object.values(before).reduce((total, hex) => total + hex.length / 2, 0),
    diskEmpty: Object.keys(snapshot()).length === 0,
    markKept: exists(path.join(cache, '.bili-watch-root')),
  }
  if (full.throws.length) throw new Error(full.throws.join(' | '))
  out.hostThrows = h.throws
}
try {
  await run()
  out.fatal = null
} catch (e) {
  out.fatal = String((e && e.stack) || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
process.stdout.write('C627_CLICK_JSON=' + JSON.stringify(out) + '\n')
