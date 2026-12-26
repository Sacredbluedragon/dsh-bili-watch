/**
 * 面板首批两端联验（2026-12-23）：真后端 /status、/delete 响应 → 真 client.js 受控渲染。
 *
 *   不是再造一套后端夹具：起隔离环境里的真 index.js 路由（/status 的 actions/credentialResidue、
 *   /delete 的 results/locations/remaining、真锁占用），把这些**真实响应**直接喂给整份 client.js
 *   的受控宿主（与 panel-first-batch-probe 同形），看可见文字、按钮态与请求体是否一致。
 *   覆盖：坏凭证可清 + 残留展示、未确认混合回执逐项展示、确认后两处删净并刷新不复活、
 *   真实占用锁 → 解锁后轮询恢复。
 *
 *   隔离：DSH_HOME / BILI_WATCH_DEPS / BILI_WATCH_PROJ 全指 mkdtemp，不碰真实凭证与依赖。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const SRC = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-e2e-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
const proj = path.join(tmp, 'proj')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
fs.mkdirSync(proj, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
process.env.BILI_WATCH_PROJ = proj
delete process.env.BILI_WATCH_CACHE

const ytdlpPath = path.join(deps, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
const modelHome = path.join(deps, '.hf-home')
const modelRepo = path.join(modelHome, 'hub', 'models--Systran--faster-whisper-small')
const credShared = path.join(home, 'bili-watch', 'credential.json')
const credLegacy = path.join(deps, 'credential.json')
const lockFile = path.join(tmp, '.fetch-deps.lock')
const CRED_OK = JSON.stringify({ sessdata: 'x', bili_jct: 'y', buvid3: 'z', buvid4: 'w', updatedAt: '2026-01-01T00:00:00Z' })
const CRED_BAD = JSON.stringify({ sessdata: 'x' })
function writeFile(p, s) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }

const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
let captured = null
const ctx = fakeCtx({ base: {
  effect: (fn) => { fn(); return () => {} },
  webServer: { register: (r) => { captured = r; return () => {} } },
  commands: { register: () => {} }, on: () => {}, get: () => null,
  logger: { info() {}, warn() {}, error() {} },
} })
try { mod.apply(ctx) } catch (e) { throw new Error('APPLY_THREW:' + String(e?.stack || e)) }
// panel-dep-actions-probe 同款：apply 后删掉模块导出的 apply，避免同进程别处误触
try { delete mod.apply } catch {}
if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')

async function post(urlPath, body) {
  const req = new EventEmitter()
  req.method = urlPath.includes('/status') ? 'GET' : 'POST'
  req.url = urlPath
  req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
  req.socket = { remoteAddress: '127.0.0.1' }
  let code = null, raw = null
  const res = { writeHead(c) { code = c }, end(s) { raw = s } }
  const p = captured.handler(req, res)
  if (req.method === 'POST') setImmediate(() => { req.emit('data', JSON.stringify(body ?? {})); req.emit('end') })
  await p
  return { code, json: raw ? JSON.parse(raw) : null }
}
const status = () => post('/api/bili-watch/status')
const del = (body) => post('/api/bili-watch/delete', body)

const tick = () => new Promise((r) => setTimeout(r, 0))
const ticks = async (n = 4) => { for (let i = 0; i < n; i++) await tick() }

// ── 真后端响应采集 ──────────────────────────────────────────────
const out = {}
try {
  writeFile(ytdlpPath, 'FAKE-YTDLP')
  writeFile(path.join(modelRepo, 'model.bin'), 'MODEL')
  writeFile(credShared, CRED_OK)
  writeFile(credLegacy, CRED_BAD)

  const st1 = await status()
  const mixed = await del({ targets: ['ytdlp', 'credential'] })
  const st2 = await status()
  const cleared = await del({ targets: ['credential'], confirmed: true })
  const stAfterClear = await status()

  // 真实占用锁（pid 活着）→ 解锁：给面板 #19 恢复用
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now(), target: 'ffmpeg' }))
  const stLocked = await status()
  fs.rmSync(lockFile, { force: true })
  const stUnlocked = await status()

  out.backend = {
    st1c: st1.code, mixedCode: mixed.code, mixedStatus: mixed.json?.data?.status,
    clearedCode: cleared.code, clearedStatus: cleared.json?.data?.status,
    stLockedLock: !!stLocked.json?.data?.lock, stUnlockedLock: !!stUnlocked.json?.data?.lock,
    mixedResults: mixed.json?.data?.results?.map((r) => ({ id: r.id, status: r.status, locations: r.locations?.map((l) => l.state), remaining: r.remaining?.length })),
    clearedResults: cleared.json?.data?.results?.map((r) => ({ id: r.id, status: r.status, locations: r.locations?.map((l) => l.state) })),
  }

  const rowOf = (st, id) => (st.json?.data?.deps || []).find((r) => r.id === id) || null

  // ── 受控宿主（与 panel-first-batch-probe 同形）：整份 client.js 真渲染真点击 ──
  const textOf = (n) => {
    if (n == null || n === false || n === true) return ''
    if (typeof n === 'string' || typeof n === 'number') return String(n)
    if (typeof n !== 'object') return ''
    let s = ''
    for (const c of (n.children || [])) s += textOf(c)
    return s
  }
  function makeHost(src, { initialStatus, confirmAnswer = true, deleteHandler = null } = {}) {
    let hookIdx = 0
    const hookStore = []
    const effects = {}
    let setSt = null
    const confirmCalls = []
    let curConfirm = confirmAnswer
    const reqs = []
    let statusData = initialStatus.data
    const statusQueue = []
    let intervalFn = null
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
      useEffect(fn) { const i = hookIdx++; effects[i] = fn },
      useLayoutEffect() { hookIdx++ },
      createElement: (t, p, ...c) => ({ type: t, props: p || {}, children: c.flat(Infinity).filter((x) => x != null && x !== false) }),
    }
    let registered = null
    const windowStub = {
      __ModuleLoader__: { load: (m) => { registered = m } },
      location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080' },
      addEventListener() {}, removeEventListener() {},
      confirm: (msg) => { confirmCalls.push(String(msg)); return curConfirm },
    }
    const documentStub = {
      head: { appendChild() {} },
      createElement: () => ({ textContent: '', setAttribute() {}, appendChild() {}, remove() {} }),
      querySelector: () => null, body: { appendChild() {} },
    }
    const stubFetch = async (url, init = {}) => {
      const p = String(url).replace(/^https?:\/\/[^/]+/, '')
      const method = init.method || 'GET'
      let body = null
      try { body = init.body ? JSON.parse(init.body) : null } catch {}
      reqs.push({ path: p, method, body })
      let payload
      if (p.startsWith('/api/bili-watch/status')) {
        const next = statusQueue.shift()
        payload = next ? await next() : { ok: true, data: statusData }
      } else if (p === '/api/bili-watch/delete') {
        payload = deleteHandler ? await deleteHandler(body, reqs) : { ok: true, data: { deleted: [], skipped: [] } }
      } else payload = { ok: true, data: {} }
      await tick()
      const raw = JSON.stringify(payload)
      return { ok: true, status: 200, statusText: '', headers: { get: () => 'application/json' }, text: async () => raw }
    }
    const cap = {}
    const slots = { inject(_n, f) { return f() }, register(s, c) { cap[s.name] = c; return () => {} } }
    const throws = []
    try {
      const fn = new Function('window', 'document', 'React', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController',
        `${src}\n;return true`)
      fn(windowStub, documentStub, React, stubFetch, globalThis.setTimeout, globalThis.clearTimeout,
        (f) => { intervalFn = f; return 1 }, () => {}, globalThis.AbortController)
      const m = registered.factory((n) => { if (n === 'react') return React; throw new Error('req ' + n) })
      m.apply({ effect(f) { try { return f() } catch (e) { throws.push('effect:' + e.message); return () => {} } }, get(n) { return n === 'slots' ? slots : undefined }, on() {} })
    } catch (e) { throws.push('bootstrap:' + e.message) }
    const panel = cap['plugins.bundle.config']
    function renderOnce() {
      hookIdx = 0
      const buttons = [], inputs = [], notes = [], rows = []
      let tree
      try { tree = panel({}) } catch (e) { throws.push('render:' + e.message); return { buttons, inputs, notes, rows, text: '' } }
      const walk = (n, d, ctx0) => {
        if (!n || typeof n !== 'object' || d > 80) return
        const pr = n.props || {}
        const myRow = ('data-bl-row' in pr) ? textOf(n) : (ctx0.row || '')
        const myLabel = ('data-bl-dlgrow' in pr) ? ((n.children || []).map(textOf).join(' ') || '') : (ctx0.label || '')
        if (n.type === 'button') buttons.push({ node: n, text: textOf(n).trim(), row: myRow, disabled: !!pr.disabled, title: pr.title || '' })
        if (n.type === 'input') inputs.push({ node: n, label: myLabel, checked: !!pr.checked, disabled: !!pr.disabled })
        if ('data-bl-note' in pr) notes.push(textOf(n))
        if ('data-bl-row' in pr) rows.push(textOf(n))
        if (typeof n.type === 'function' && n.type !== panel) {
          let sub
          try { sub = n.type(n.props) } catch (e) { throws.push('sub:' + e.message); return }
          walk(sub, d + 1, { row: myRow, label: myLabel })
        }
        for (const c of (n.children || [])) walk(c, d + 1, { row: myRow, label: myLabel })
      }
      walk({ type: panel, props: {}, children: [tree] }, 0, {})
      const flat = (ns) => ns.map((x) => textOf(x)).join('')
      return { buttons, inputs, notes, rows, text: flat(notes) + flat(rows) }
    }
    async function hydrate() {
      hookIdx = 0
      renderOnce()
      for (const f of Object.values(effects)) { try { await f() } catch (e) { throws.push('effect:' + e.message) } }
      await ticks(6)
      renderOnce()
    }
    async function fire(node) {
      if (!node || (node.props && node.props.disabled)) return false
      const f = typeof node.props?.onClick === 'function' ? node.props.onClick
        : (typeof node.props?.onChange === 'function' ? node.props.onChange : null)
      if (!f) return false
      await f()
      await ticks(3)
      return true
    }
    return {
      reqs, throws, confirmCalls, renderOnce, hydrate, fire,
      setStatus(d) { statusData = d.data || d },
      queueStatus(fn) { statusQueue.push(fn) },
      poll() { return intervalFn ? intervalFn() : Promise.resolve() },
      button(text, rowIncludes = '') { return renderOnce().buttons.find((b) => b.text === text && (!rowIncludes || b.row.includes(rowIncludes)))?.node },
      buttonInfo(text, rowIncludes = '') { return renderOnce().buttons.find((b) => b.text === text && (!rowIncludes || b.row.includes(rowIncludes))) },
      input(label) { return renderOnce().inputs.find((i) => i.label.includes(label))?.node },
      msgText() { const r = renderOnce(); const hit = r.notes.filter((t) => /删除|已删|未删|凭证|跳过/.test(t)); return hit.length ? hit[hit.length - 1] : '' },
      fullText() { return renderOnce().text },
      deleteReqs() { return reqs.filter((r) => r.path === '/api/bili-watch/delete') },
    }
  }

  const cases = {}
  const must = (cond, msg) => { cases[msg] = !!cond; if (!cond) throw new Error('ASSERT: ' + msg) }

  // 1) 真 /status（坏 legacy 残留）→ 面板：残留文字逐位置、清除按钮可用、下载按钮按 actions 禁用
  {
    const h = makeHost(SRC, { initialStatus: st1.json })
    await h.hydrate()
    const txt = h.fullText()
    const credBtn = h.buttonInfo('清除凭证')
    const ytDel = h.buttonInfo('删除', 'yt-dlp')
    const ytDl = h.buttonInfo('一键下载', 'yt-dlp')
    const yRow = rowOf(st1, 'ytdlp')
    must(/凭证仍有残留/.test(txt) && /共享位置：可用/.test(txt) && /旧依赖目录位置：不完整/.test(txt), '真 status 凭证残留逐位置可见')
    must(credBtn && !credBtn.disabled, '坏凭证有残留应可清除')
    must(ytDel && !ytDel.disabled, 'ytdlp 删除按钮应可用')
    // 已就绪的行按现有 UI 不显示下载按钮（showDownload 要求 !ok）；真 actions.download.allowed===false 与之一致
    must(yRow.actions.download.allowed === false && !ytDl, '已就绪行不显示下载按钮，且真 actions.download.allowed=false')
    out.case1 = { txt: txt.slice(0, 200), credBtn, hasDlBtn: !!ytDl, realDownloadAllowed: yRow.actions.download.allowed }
  }

  // 2) 真 /delete 未确认混合回执（ytdlp deleted + credential skipped）→ 面板逐项展示
  {
    const h = makeHost(SRC, { initialStatus: st2.json, confirmAnswer: true, deleteHandler: () => mixed.json })
    await h.hydrate()
    const ytDl = h.buttonInfo('一键下载', 'yt-dlp')
    must(ytDl && !ytDl.disabled, 'ytdlp 已删后真 actions.download.allowed=true → 下载按钮出现且可用')
    await h.fire(h.button('删除', '转写模型'))
    const req = h.deleteReqs()[0]
    const msg = h.msgText()
    must(req && JSON.stringify(req.body.targets) === JSON.stringify(['model']) && !('confirmed' in req.body), '普通单项删除不带 confirmed')
    must(/凭证/.test(msg) && /跳过|未删除|确认/.test(msg) && /yt-dlp/.test(msg), '真混合回执的跳过项与已删项都可见')
    out.case2 = { reqBody: req?.body, msg, downloadBtn: { text: ytDl.text, disabled: ytDl.disabled } }
  }

  // 3) 真确认删除凭证回执（两处 deleted）→ 面板消息 + 刷新后不复活
  {
    const h = makeHost(SRC, { initialStatus: st1.json, confirmAnswer: true, deleteHandler: () => cleared.json })
    await h.hydrate()
    await h.fire(h.button('清除凭证'))
    const req = h.deleteReqs()[0]
    const msg = h.msgText()
    must(req && req.body?.confirmed === true && req.body?.targets?.[0] === 'credential', '清除凭证带 confirmed:true')
    must(/共享位置/.test(msg) && /旧依赖目录位置/.test(msg) && /已删除|删除成功|已清除/.test(msg), '确认删除回执两处位置可见')
    h.setStatus(stAfterClear.json.data)
    await h.poll()
    const txt = h.fullText()
    const btn = h.buttonInfo('清除凭证')
    must(!/凭证仍有残留/.test(txt) && btn && btn.disabled, '清后刷新凭证不复活且按钮禁用')
    must(String(rowOf(stAfterClear, 'credential')?.credentialResidue?.present) === 'false', '真 status 清后 credentialResidue.present=false')
    out.case3 = { reqBody: req?.body, msg, afterClearText: txt.slice(0, 160) }
  }

  // 4) 真占用锁 → 面板禁用 + 提示；解锁后下一次成功轮询自动恢复
  {
    const h = makeHost(SRC, { initialStatus: stLocked.json })
    await h.hydrate()
    const lockedTxt = h.fullText()
    const modelDel = h.buttonInfo('删除', '转写模型')
    must(/另一个进程正在装依赖/.test(lockedTxt), '真锁占用提示可见')
    must(modelDel && modelDel.disabled, '真实锁期间依赖删除按钮禁用')
    // C160：另一项占着下载锁时，仍具下载资格的 yt-dlp 行应真正禁用。
    const dlBusy = rowOf(stLocked, 'ytdlp')?.actions?.download
    const dlBtn = h.buttonInfo('一键下载', 'yt-dlp')
    const blocked = (a, b) => a?.allowed === true && a.busy === true && b?.disabled === true
    const reqBefore = h.reqs.length
    must(blocked(dlBusy, dlBtn) && await h.fire(dlBtn.node) === false && h.reqs.length === reqBefore,
      'C160 不同可下载行在真实占用期间禁用，点击零请求')
    const blockedClickRequests = h.reqs.length - reqBefore
    // 反例只破坏另一个状态响应里的 busy 一位，后端锁、allowed、说明、全局提示都不变。
    const broken = structuredClone(stLocked.json)
    const wrong = broken.data.deps.find((r) => r.id === 'ytdlp').actions.download
    wrong.busy = false
    const negativeHost = makeHost(SRC, { initialStatus: broken })
    await negativeHost.hydrate()
    const wrongBtn = negativeHost.buttonInfo('一键下载', 'yt-dlp')
    must(wrongBtn?.disabled === false && !blocked(dlBusy, wrongBtn), 'C160 单行丢失 busy 负例被同一渲染判据拒绝')
    h.setStatus(stUnlocked.json.data)
    await h.poll()
    const unlockedTxt = h.fullText()
    const modelDel2 = h.buttonInfo('删除', '转写模型')
    must(!/另一个进程正在装依赖/.test(unlockedTxt) && modelDel2 && !modelDel2.disabled, '后端解锁后下一次轮询恢复可操作')
    const recovered = rowOf(stUnlocked, 'ytdlp')?.actions?.download
    const recoveredBtn = h.buttonInfo('一键下载', 'yt-dlp')
    must(recovered?.allowed === true && recovered.busy === false && recoveredBtn?.disabled === false,
      'C160 结束后下一次状态轮询恢复同一可下载行')
    out.c160 = { allowed: dlBusy.allowed, blockedDuringLock: dlBtn.disabled, blockedClickRequests,
      recovered: !recoveredBtn.disabled, wrongBusyRejected: wrongBtn.disabled === false }
    out.case4 = { lockedLock: stLocked.json.data.lock, unlockedLock: stUnlocked.json.data.lock, lockedTxt: lockedTxt.slice(0, 120) }
  }

  out.cases = cases
  out.ok = true
} catch (e) {
  out.ok = false
  out.error = String(e?.stack || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  console.log('PANEL_E2E_JSON=' + JSON.stringify(out))
  if (!out.ok) process.exitCode = 1
}
