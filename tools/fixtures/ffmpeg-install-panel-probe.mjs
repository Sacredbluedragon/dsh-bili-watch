// 第二阶段（FFmpeg 贯通）客户端隔离探针：整份 client.js 进受控宿主真渲染、真点击；
// 只替换宿主边界（React/window/document/fetch），不抽函数、不注入 client.js 内部符号。
// 覆盖：install/fail 并列渲染（d.ok 时也显示 fail）、ffprobe 可选件、all 部分失败只标实际失败行、
//   顶层 allFail 保留、statusReqRef 旧响应迟返（先发 fresh 慢回 / 先发普通慢回）。
// 输出一行 JSON（前缀 FFI_PANEL_JSON=），判据由 verify.mjs 计算。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const SRC = readFileSync(process.env.FFI_CLIENT || join(ROOT, 'client.js'), 'utf8')

const TUNING = {
  asrMaxSec: 1800, maxFrames: 500, asrTimeoutSec: 900, ffmpegTimeoutSec: 300,
  cmdTimeoutSec: 180, asrMemMB: 1536, lockTtlMin: 30, unitLimit: 5000,
  textLimit: 6000, toolTextCap: 6000, toolHead: 2000, dmBucketSec: 30, dmTop: 5,
  downloadMaxMB: 512, subRateMin10: 20, subRateMax10: 85, textBrief: 2000,
  asrDevice: 'auto',
}

const T0 = 1797000000000
const T1 = 1797000600000

function dep(id, name, ok = true, extra = {}) {
  return { id, name, ok, detail: ok ? '已就绪' : '缺少', path: `deps/${id}`, removable: true, size: 0, estimate: '约 1 MB', ...extra }
}

function baseStatus(overrides = {}) {
  const deps = overrides.deps || [
    dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）'),
    dep('ytdlp', 'yt-dlp（通用 URL）'),
    dep('asr', 'ASR 环境'),
    dep('ocr', 'OCR 环境'),
    dep('model', '转写模型'),
    dep('cuda', 'GPU 运行库', true, { state: 'ready' }),
    dep('credential', 'B 站登录凭证', true, { path: 'deps/credential.json', size: 0, estimate: '扫码登录' }),
  ]
  return {
    ok: true,
    data: {
      version: '0.5.0',
      credential: { exists: true, state: 'ok', updatedAt: '2026-10-28T05:37:32.636Z', ageDays: 10 },
      deps,
      downloading: [], download: null,
      gpu: { state: 'ready', deviceCount: 1, dllReady: true, cudaLibs: true, noCard: false, unknown: false, note: '' },
      cache: { bytes: 0, files: 0, days: 7, maxMb: 1024, autoClean: true, dir: 'deps/cache', lastAutoClean: { removed: 0, bytes: 0, failed: [], staleLocks: [], truncated: false, truncatedDirs: 0 } },
      tuning: { ...TUNING }, tuningDefaults: { ...TUNING },
      tuningRanges: {
        asrMaxSec: [300, 3600], maxFrames: [100, 1000], asrTimeoutSec: [300, 3600], ffmpegTimeoutSec: [60, 1800], cmdTimeoutSec: [60, 900], asrMemMB: [512, 16384],
        lockTtlMin: [5, 240], unitLimit: [1000, 20000], textLimit: [200, 10000], toolTextCap: [500, 12000], toolHead: [200, 5000], dmBucketSec: [5, 120], dmTop: [1, 20],
        downloadMaxMB: [64, 4096], subRateMin10: [5, 60], subRateMax10: [30, 200], textBrief: [100, 3000], asrDevice: ['auto', 'cpu'],
      },
      lastRun: { time: '2026-11-08T03:35:38.135Z', command: 'text', code: 0, ok: true, ms: 906 },
      ui: { hintDismissed: false, activationSeen: true, showInSettings: true, autoHint: true },
      warnings: [],
      ...(overrides.allFail ? { allFail: overrides.allFail } : {}),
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

function makeHost(initialStatus) {
  let hookIdx = 0
  const hookStore = []
  const effects = {}
  const callbacks = []
  let statusData = initialStatus && initialStatus.data ? initialStatus.data : initialStatus
  const reqs = []
  const bailouts = []
  // 旧响应迟返控制：deferStatus=true 时每个 /status 请求都挂起，等 resolveStatus 手动放行
  let deferStatus = false
  const pendingStatus = []
  const React = {
    useState(init) {
      const i = hookIdx++
      if (!(i in hookStore)) hookStore[i] = typeof init === 'function' ? init() : init
      const set = (v) => {
        const prev = hookStore[i]
        const next = typeof v === 'function' ? v(prev) : v
        if (Object.is(prev, next)) bailouts.push(i)
        hookStore[i] = next
      }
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
    confirm: () => true,
  }
  const injectedStyles=[]
  const documentStub = {
    head: { appendChild(node) { if (node.tagName==='style') injectedStyles.push(node.textContent) } },
    createElement: (tagName) => ({ tagName, textContent: '', setAttribute() {}, appendChild() {}, remove() {} }),
    querySelector: () => null,
    body: { appendChild() {} },
  }
  const stubFetch = async (url, init = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '')
    const method = init.method || 'GET'
    reqs.push({ path, method })
    let payload = { ok: true }
    if (path.startsWith('/api/bili-watch/status')) {
      if (deferStatus) {
        const entry = { path, payload: null }
        const promise = new Promise((resolve) => {
          entry.resolve = (p) => { entry.payload = p; resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify(p) }) }
        })
        pendingStatus.push(entry)
        return promise
      }
      payload = { ok: true, data: statusData }
    } else if (path === '/api/bili-watch/download') {
      payload = { ok: true, data: { results: [{ started: true, log: 'deps/download.log' }], started: true } }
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
    const fn = new Function(
      'window', 'document', 'React', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController',
      `${SRC}\n;return { installLineText, installFfprobeNote, failRecordText, allFailBanner, missingDeps, canDownloadRow }`,
    )
    exported = fn(windowStub, documentStub, React, stubFetch, globalThis.setTimeout, globalThis.clearTimeout, () => 0, () => {}, globalThis.AbortController)
    const mod = registered.factory((n) => { if (n === 'react') return React; throw new Error('req ' + n) })
    mod.apply({ effect(f) { try { return f() } catch (e) { throws.push('effect:' + e.message); return () => {} } }, get(n) { return n === 'slots' ? slots : undefined }, on() {} })
  } catch (e) {
    throws.push('bootstrap:' + e.message)
  }
  const panel = captured['plugins.bundle.config']

  function walk(n, d, visit) {
    if (!n || typeof n !== 'object' || d > 80) return
    visit(n)
    if (typeof n.type === 'function') {
      if (n.type.name === 'DepRow') {
        let sub
        try { sub = n.type(n.props) } catch (e) { throws.push('sub:' + e.message); return }
        walk(sub, d + 1, visit)
      }
      return
    }
    for (const c of (n.children || [])) walk(c, d + 1, visit)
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

  const has = (n, k) => Object.prototype.hasOwnProperty.call(n.props || {}, k)
  function findRow(nodes, name) {
    return nodes.find((n) => has(n, 'data-bl-row') && textOf(n).includes(name) && (n.children || []).some((c) => c && c.props && has(c, 'data-bl-dot')))
  }
  function rowInfo(nodes, name) {
    const row = findRow(nodes, name)
    if (!row) return null
    const dot = (row.children || []).find((c) => c && c.props && has(c, 'data-bl-dot'))
    const installs = (row.children || []).filter((c) => c && c.props && has(c, 'data-bl-install'))
    const fails = (row.children || []).filter((c) => c && c.props && has(c, 'data-bl-fail'))
    const detail = (row.children || []).find((c) => c && c.props && has(c, 'data-bl-detail'))
    return {
      dot: dot ? dot.props['data-bl-dot'] : null,
      state: row.props['data-bl-state'] || null,
      detail: detail ? textOf(detail) : '',
      installLines: installs.map((n) => ({ text: textOf(n), status: n.props['data-bl-install-status'] || '', fp: has(n, 'data-bl-install-fp') })),
      failLines: fails.map((n) => ({ id: n.props['data-bl-fail-id'] || '', text: textOf(n), inlineWhiteSpace: n.props.style?.whiteSpace ?? null })),
      text: textOf(row),
    }
  }
  function topBanner(nodes) {
    const n = nodes.find((x) => has(x, 'data-bl-fail') && x.props['data-bl-fail-id'] === 'all')
    return n ? textOf(n) : ''
  }

  return {
    throws, reqs, bailouts, pure: exported, injectedStyles,
    setStatus(d) { statusData = d && d.data ? d.data : d },
    setDeferStatus(v) { deferStatus = v },
    pendingStatus,
    mountPanel, renderPanel, rowInfo, topBanner,
    async runLoad(fresh) {
      const fn = callbacks.find((f) => /\/status/.test(String(f)) && !/\/delete/.test(String(f)))
      if (!fn) return null
      return await fn(fresh, !fresh)  // false 模拟普通后台读，不是写后显式回读
    },
  }
}

async function run() {
  const out = { fatal: null, pure: {}, cases: {} }
  try {
    // 纯函数：installLineText / installFfprobeNote / allFailBanner
    {
      const h = makeHost(baseStatus())
      const p = h.pure
      out.pure.ok = p.installLineText({ status: 'ok', at: T0 })
      out.pure.skipped = p.installLineText({ status: 'skipped', at: T0 })
      out.pure.failed = p.installLineText({ status: 'failed', at: T0, note: '不该显示在状态行里' })
      out.pure.guide = p.installLineText({ status: 'guide', at: T0, note: 'macOS 请用 brew 安装' })
      out.pure.nullText = p.installLineText(null)
      out.pure.fpOptional = p.installFfprobeNote({ status: 'ok', at: T0, ffprobe: { ok: false, optional: true, note: '未找到 ffprobe' } }, 'ffmpeg')
      out.pure.fpHard = p.installFfprobeNote({ status: 'failed', at: T0, ffprobe: { ok: false, optional: false, note: '退出码 1' } }, 'ffmpeg')
      out.pure.fpOk = p.installFfprobeNote({ status: 'ok', at: T0, ffprobe: { ok: true, optional: true } }, 'ffmpeg')
      out.pure.fpOtherRow = p.installFfprobeNote({ status: 'ok', at: T0, ffprobe: { ok: false, optional: true } }, 'ytdlp')
    }

    // ① PATH 可用（d.ok=true）但托管安装失败：当前状态 + 安装失败 + fail 现场三者并列
    {
      const st = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', true, {
            detail: '已就绪（系统 PATH，-version 跑通）',
            install: { status: 'failed', at: T0, note: '退出码 1', ffmpeg: { ok: false, rc: 1 }, ffprobe: { ok: false, optional: true } },
            fail: { note: '退出码 1', tail: 'line-1\nline-2' },
          }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      const h = makeHost(st)
      await h.mountPanel()
      const nodes = h.renderPanel()
      // Capture the CSS that mod.apply actually appended, not a string from the file.
      // Any failure-targeted whitespace rule that would collapse the display must be rejected.
      const css=h.injectedStyles.join('\n').replace(/\/\*[\s\S]*?\*\//g,'')
      const rules=[]
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector=m[1].trim()
        if (!/\[data-bl-fail(?:\]|[-=])/.test(selector)) continue
        for (const ws of m[2].matchAll(/(?:^|;)\s*white-space\s*:\s*([^;]+)/gi))
          rules.push({selector,value:ws[1].trim()})
      }
      out.failPresentation={stylesInjected:h.injectedStyles.length,whiteSpaceRules:rules}
      const okRow = h.rowInfo(nodes, 'ffmpeg')
      h.setStatus({ ...st.data, downloading: ['ffmpeg'], downloadRuns: { ffmpeg: { runId: 'new', state: 'running' } } })
      await h.runLoad(false); await tick()
      out.cases.okWithFail = { row: okRow, running: h.rowInfo(h.renderPanel(), 'ffmpeg'), throws: h.throws.slice() }
    }

    // ② 已跳过（复检通过）+ ffprobe 可选件未就绪
    {
      const h = makeHost(baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', true, {
            detail: '已就绪（插件受管目录，-version 跑通）',
            install: { status: 'skipped', at: T0, ffmpeg: { ok: true, version: 'ffmpeg version 7.0' }, ffprobe: { ok: false, optional: true, note: '未找到 ffprobe' } },
          }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      }))
      await h.mountPanel()
      out.cases.skippedWithFfprobe = { row: h.rowInfo(h.renderPanel(), 'ffmpeg'), throws: h.throws.slice() }
    }

    // ③ macOS 指引：需自行安装（不算安装成功）
    {
      const h = makeHost(baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', false, {
            detail: '未找到 ffmpeg',
            install: { status: 'guide', at: T0, note: 'macOS 请用 brew install ffmpeg' },
            fail: { note: 'macOS 需用系统包管理器安装' },
          }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      }))
      await h.mountPanel()
      out.cases.guide = { row: h.rowInfo(h.renderPanel(), 'ffmpeg'), throws: h.throws.slice() }
    }

    // ④ all 部分失败：只标实际失败的 ytdlp 行，ffmpeg 行 ok+install ok 不挂 fail，顶层 allFail 仍显示
    {
      // note 按真实口径：downloadVerdict 的 all 失败说明不含「一键装全部：」前缀，
      //   前缀只由 allFailBanner 加一次；给带前缀的 note 会造出重复前缀，不是接口约定。
      const allFail = { note: '退出码 1（一键装全部·部分步骤失败）', tail: 'ytdlp 退出码 1' }
      const h = makeHost(baseStatus({
        allFail,
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', true, {
            detail: '已就绪（插件受管目录，-version 跑通）',
            install: { status: 'ok', at: T0, target: 'all', ffmpeg: { ok: true }, ffprobe: { ok: true, optional: true } },
          }),
          dep('ytdlp', 'yt-dlp（通用 URL）', false, {
            detail: '缺少',
            install: { status: 'failed', at: T0, target: 'all', note: '退出码 1' },
            fail: { note: '退出码 1', tail: 'yt-dlp traceback' },
          }),
          dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      }))
      await h.mountPanel()
      const nodes = h.renderPanel()
      out.cases.allPartial = {
        ffmpeg: h.rowInfo(nodes, 'ffmpeg'), ytdlp: h.rowInfo(nodes, 'yt-dlp'), banner: h.topBanner(nodes), throws: h.throws.slice(),
      }
    }

    // ⑤ 旧响应迟返（statusReqRef）：先发 fresh 慢回、后发普通先回 → 最终状态是新结果
    {
      const NEW = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', true, { detail: '已就绪（新）', install: { status: 'ok', at: T1 } }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      const OLD = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', true, { detail: '已就绪（旧）', install: { status: 'failed', at: T0, note: '旧失败' } }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      const h = makeHost(OLD)
      await h.mountPanel()
      h.setDeferStatus(true)
      const pFresh = h.runLoad(true)   // 先发（旧）
      const pPlain = h.runLoad(false)  // 后发（新）
      await tick()
      // 后发先回
      h.pendingStatus[1].resolve(NEW)
      await pPlain
      // 先发的 fresh 慢回
      h.pendingStatus[0].resolve(OLD)
      await pFresh
      await tick()
      const nodes = h.renderPanel()
      out.cases.staleFreshSlow = { row: h.rowInfo(nodes, 'ffmpeg'), order: h.pendingStatus.map((x) => x.path), throws: h.throws.slice() }
    }

    // ⑥ 旧响应迟返（反向）：先发普通慢回、后发 fresh 先回 → 最终状态仍是新结果
    {
      const NEW = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', true, { detail: '已就绪（fresh 新）', install: { status: 'skipped', at: T1 } }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      const OLD = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', true, { detail: '已就绪（普通旧）', install: { status: 'failed', at: T0, note: '旧失败' } }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      const h = makeHost(OLD)
      await h.mountPanel()
      h.setDeferStatus(true)
      const pPlain = h.runLoad(false)  // 先发（旧）
      const pFresh = h.runLoad(true)   // 后发（新）
      await tick()
      h.pendingStatus[1].resolve(NEW)
      await pFresh
      h.pendingStatus[0].resolve(OLD)
      await pPlain
      await tick()
      const nodes = h.renderPanel()
      out.cases.stalePlainSlow = { row: h.rowInfo(nodes, 'ffmpeg'), order: h.pendingStatus.map((x) => x.path), throws: h.throws.slice() }
    }

    // ⑦ B3 竞态：手刷（fresh）先发、新探测 seq=5；普通轮询后发、命中旧缓存 seq=4。
    //   后发普通先回（旧值），先发 fresh 慢回（新值）→ 最终必须是新值。
    //   旧逻辑只看请求序号：fresh 先发 seq 小，慢回时会被丢弃 → 界面停在旧值（B3 的现况）。
    {
      const NEW = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', true, { detail: '已就绪（手刷新）', install: { status: 'ok', at: T1 } }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      NEW.data.ffmpegProbeSeq = 5
      const OLD = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', false, { detail: '未找到 ffmpeg（旧缓存）', install: { status: 'failed', at: T0, note: '旧失败' } }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      OLD.data.ffmpegProbeSeq = 4
      const h = makeHost(OLD)
      await h.mountPanel()
      h.setDeferStatus(true)
      const pFresh = h.runLoad(true)
      const pPlain = h.runLoad(false)
      await tick()
      h.pendingStatus[1].resolve(OLD)
      await pPlain
      h.pendingStatus[0].resolve(NEW)
      await pFresh
      await tick()
      const nodes = h.renderPanel()
      out.cases.b3FreshSlow = { row: h.rowInfo(nodes, 'ffmpeg'), order: h.pendingStatus.map((x) => x.path), throws: h.throws.slice() }
    }

    // ⑧ B3 竞态反向：普通轮询（旧缓存 seq=4）先发，手刷（新探测 seq=5）后发先回；
    //   旧响应慢回不能盖掉新值。
    {
      const NEW = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', true, { detail: '已就绪（手刷新）', install: { status: 'ok', at: T1 } }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      NEW.data.ffmpegProbeSeq = 5
      const OLD = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', false, { detail: '未找到 ffmpeg（旧缓存）', install: { status: 'failed', at: T0, note: '旧失败' } }),
          dep('ytdlp', 'yt-dlp（通用 URL）'), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      OLD.data.ffmpegProbeSeq = 4
      const h = makeHost(OLD)
      await h.mountPanel()
      h.setDeferStatus(true)
      const pPlain = h.runLoad(false)
      const pFresh = h.runLoad(true)
      await tick()
      h.pendingStatus[1].resolve(NEW)
      await pFresh
      h.pendingStatus[0].resolve(OLD)
      await pPlain
      await tick()
      const nodes = h.renderPanel()
      out.cases.b3PlainSlow = { row: h.rowInfo(nodes, 'ffmpeg'), order: h.pendingStatus.map((x) => x.path), throws: h.throws.slice() }
    }

    // ⑧b B3 同 probeSeq 逆序：探测未变化（seq 都是 5），两次普通轮询，后发先回、先发后回；
    //   旧响应不能覆盖新响应——不只是 ffmpeg 行，其它依赖行的状态也一样。
    {
      const NEW = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', true, { detail: '已就绪（新状态）', install: { status: 'ok', at: T1 } }),
          dep('ytdlp', 'yt-dlp（通用 URL）', true, { detail: '新状态' }), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      NEW.data.ffmpegProbeSeq = 5
      const OLD = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', false, { detail: '未找到 ffmpeg（旧缓存）', install: { status: 'failed', at: T0, note: '旧失败' } }),
          dep('ytdlp', 'yt-dlp（通用 URL）', false, { detail: '旧状态' }), dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      OLD.data.ffmpegProbeSeq = 5
      const h = makeHost(OLD)
      await h.mountPanel()
      h.setDeferStatus(true)
      const pOld = h.runLoad(false)
      const pNew = h.runLoad(false)
      await tick()
      h.pendingStatus[1].resolve(NEW)
      await pNew
      h.pendingStatus[0].resolve(OLD)
      await pOld
      await tick()
      const nodes = h.renderPanel()
      out.cases.b3SameSeqStale = {
        row: h.rowInfo(nodes, 'ffmpeg'),
        ytdlp: h.rowInfo(nodes, 'yt-dlp'),
        order: h.pendingStatus.map((x) => x.path),
        throws: h.throws.slice(),
      }
    }

    // ⑨ A2：ffmpeg 行状态未知（missing:false）→ 不计缺、可手选、默认不勾；确缺 ytdlp 默认勾。
    {
      const st = baseStatus({
        deps: [
          dep('ffmpeg', 'ffmpeg（抽帧 / 取音轨）', false, { detail: '未能证实 ffmpeg 是否可用（超时）', state: 'unknown', missing: false }),
          dep('ytdlp', 'yt-dlp（通用 URL）', false, { detail: '缺少' }),
          dep('asr', 'ASR 环境'), dep('ocr', 'OCR 环境'), dep('model', '转写模型'),
          dep('cuda', 'GPU 运行库', true, { state: 'ready' }), dep('credential', 'B 站登录凭证', true),
        ],
      })
      const h = makeHost(st)
      await h.mountPanel()
      const nodes0 = h.renderPanel()
      const btn = nodes0.find((n) => n.props && 'data-bl-btn' in n.props && textOf(n) === '批量下载')
      if (btn && typeof btn.props.onClick === 'function') btn.props.onClick()
      const readDlg = () => {
        const nodes = h.renderPanel()
        const labels = nodes.filter((n) => n.props && 'data-bl-dlgrow' in n.props)
        const rowOf = (name) => {
          const label = labels.find((n) => textOf(n).includes(name))
          const input = (label?.children || []).find((c) => c && c.props && c.props.type === 'checkbox')
          return { checked: input ? input.props.checked === true : null, disabled: input ? input.props.disabled === true : null, onChange: input ? input.props.onChange : null }
        }
        return { ff: rowOf('ffmpeg'), yt: rowOf('yt-dlp') }
      }
      const d1 = readDlg()
      if (d1.ff.onChange) d1.ff.onChange()
      const d2 = readDlg()
      out.cases.a2UnknownPick = {
        missing: h.pure.missingDeps(st.data.deps),
        canDownload: h.pure.canDownloadRow(st.data.deps[0]),
        defaultChecked: d1.ff.checked, defaultDisabled: d1.ff.disabled,
        ytdlpDefaultChecked: d1.yt.checked,
        afterPick: d2.ff.checked,
        throws: h.throws.slice(),
      }
    }
  } catch (e) {
    out.fatal = String(e && e.stack || e)
  }
  console.log('FFI_PANEL_JSON=' + JSON.stringify(out))
}

await run()
