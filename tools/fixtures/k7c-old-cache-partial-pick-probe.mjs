/**
 * K7-C 旧缓存选择安全回归（合成样本，隔离 home，不碰真实旧缓存）。
 * 用真实 index.js 路由 + client.js oldConfirmNode 原样函数体：
 *   默认只勾整根、部分项默认不勾且行内给范围提示（清单展开）；
 *   取消零删除；主动勾选后只删所列；混选时未选项保留；
 *   内容变化使旧票据失效且零删除，重新预览拿到新票据后可只清该部分项。
 * 输出观察值，不改产品；--客户端 可由 K7C_CLIENT_SRC 指定改前 client.js 做对照。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const CLIENT_FILE = process.env.K7C_CLIENT_SRC ? path.resolve(process.env.K7C_CLIENT_SRC) : path.join(ROOT, 'client.js')
const clientSrc = fs.readFileSync(CLIENT_FILE, 'utf8')
const BV1 = 'BV1a2b3c4d5e'
const BV2 = 'BV2b3c4d5e6f'
const tmpRoot = fs.realpathSync(os.tmpdir())
const tmp = fs.mkdtempSync(path.join(tmpRoot, 'k7c-old-cache-'))
const home = path.join(tmp, 'home')
const top = path.join(home, 'bili-watch')
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = path.join(tmp, 'deps')
delete process.env.BILI_WATCH_CACHE

const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const seed = ({ whole = true } = {}) => {
  fs.rmSync(top, { recursive: true, force: true })
  fs.mkdirSync(top, { recursive: true })
  if (whole) {
    put(path.join(top, 'cache', '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: '2026-10-27T04:39:01.743Z' }))
    put(path.join(top, 'cache', 'whole-note.txt'), 'whole-note')
  }
  for (const bv of [BV1, BV2]) {
    const dir = path.join(top, bv)
    put(path.join(dir, 'meta.json'), JSON.stringify({
      bv, createdAt: '2026-10-27T04:39:01.743Z',
      files: [{ name: 'text.txt', bytes: 6 }, { name: 'mine.txt', bytes: 5 + bv.length }],
    }))
    put(path.join(dir, 'text.txt'), 'text-' + bv)
    put(path.join(dir, 'mine.txt'), 'mine-' + bv)
  }
  put(path.join(top, 'my-photos.txt'), 'USER-DATA')
}
const wholeNote = () => fs.existsSync(path.join(top, 'cache', 'whole-note.txt'))
const bvFile = (bv, name) => fs.existsSync(path.join(top, bv, name))
const bvAll = (bv) => ['meta.json', 'text.txt', 'mine.txt'].every((n) => bvFile(bv, n))
const outside = () => fs.existsSync(path.join(top, 'my-photos.txt'))

function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`)
  if (start < 0) return null
  const open = src.indexOf('{', start)
  if (open < 0) return null
  let depth = 0, quote = null, esc = false
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (quote) {
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  return null
}
const defaultBody = extractFunction(clientSrc, 'defaultOldPick')
const defaultPick = defaultBody
  ? new Function(`return (${defaultBody})`)()
  : (clearable) => (Array.isArray(clearable) ? clearable : []).map((x) => ({ id: x.id, name: x.name, kind: x.kind, confirmToken: x.confirmToken }))
const toggleBody = extractFunction(clientSrc, 'toggleOldPick')
if (!toggleBody) throw new Error('client.js 缺 toggleOldPick')
const toggleOldPick = new Function(`return (${toggleBody})`)()

const panelMarker = 'const oldConfirmNode = (h) => {'
const panelAt = clientSrc.indexOf(panelMarker)
const panelOpen = panelAt >= 0 ? clientSrc.indexOf('{', panelAt) : -1
const panelEnd = panelOpen >= 0 ? clientSrc.indexOf('\n      }', panelOpen) : -1
const panelBody = panelEnd > panelOpen ? clientSrc.slice(panelOpen + 1, panelEnd) : ''
if (panelBody.length < 200) throw new Error('client.js oldConfirmNode 函数体未找到')

const h = (tag, props, ...kids) => ({ tag, props: props || {}, children: kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false) })
const textOf = (n) => {
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(textOf).join('\n')
  if (!n || typeof n !== 'object') return ''
  return (n.children || []).map(textOf).join('\n')
}
const findAll = (n, pred, out = []) => {
  if (!n || typeof n !== 'object') return out
  if (pred(n)) out.push(n)
  for (const c of n.children || []) findAll(c, pred, out)
  return out
}
function summarizePanel(panelData, picks, { cachePending = false } = {}) {
  const state = { cacheDlg: 'legacyClear', oldPreview: panelData, clearCalls: 0 }
  const doOldClear = async () => { state.clearCalls++ }
  const fn = new Function('ctx', `const { h, oldPreview, oldPick, deleteMode, clearAllConfirmWording, fmtBytes, legacyClearTitle, cachePending, setOldPick, setDlg, doOldClear, setCacheDlg, setOldPreview } = ctx
    return (() => { ${panelBody} })()`)
  let tree
  try {
    tree = fn({
      h, oldPreview: panelData, oldPick: picks, deleteMode: 'permanent',
      clearAllConfirmWording: () => '将永久删除，不可恢复',
      fmtBytes: (n) => String(n) + ' B',
      legacyClearTitle: () => '确认清理旧缓存（不可恢复）',
      cachePending, setOldPick: () => {}, setDlg: () => {}, doOldClear,
      setCacheDlg: (v) => { state.cacheDlg = v },
      setOldPreview: (v) => { state.oldPreview = v },
    })
  } catch (e) {
    return { error: String(e?.stack || e), state }
  }
  const buttons = findAll(tree, (n) => n.tag === 'button')
  const confirmBtn = buttons.find((b) => textOf(b).includes('确认清理'))
  const cancelBtn = buttons.find((b) => textOf(b).trim() === '取消')
  const rows = findAll(tree, (n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-bl-legacy-item'))
  const rowDetails = (panelData.clearable || []).map((item) => {
    const label = item.path || item.name
    const row = rows.find((r) => textOf(r).includes(label))
    if (!row) return { path: label, kind: item.kind, found: false }
    const input = findAll(row, (n) => n.tag === 'input')[0]
    const details = findAll(row, (n) => n.tag === 'details')[0]
    const warningNode = findAll(row, (n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-bl-legacy-warning'))[0]
      || findAll(row, (n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-bl-legacy-partial-warning'))[0]
    return {
      path: label, kind: item.kind, found: true,
      checked: input ? input.props.checked === true : null,
      warning: warningNode ? textOf(warningNode) : '',
      detailsOpen: details ? details.props.open === true : false,
      hasMembers: textOf(row).includes('mine.txt'),
      text: textOf(row),
    }
  })
  return {
    error: null, state, tree, rowDetails, buttons,
    confirmDisabled: confirmBtn ? confirmBtn.props.disabled === true : null,
    cancelPresent: Boolean(cancelBtn),
    cancelButton: cancelBtn || null,
    panelText: textOf(tree),
  }
}
function selectedKinds(clearable, picks) {
  const ids = new Set(picks.map((p) => p.id))
  return clearable.filter((x) => ids.has(x.id)).map((x) => x.kind).sort()
}

const out = { clientFile: CLIENT_FILE, hasDefaultOldPick: Boolean(defaultBody) }
try {
  const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  let captured = null
  mod.apply(fakeCtx({
    base: {
      effect: (fn) => { fn(); return () => {} },
      webServer: { register: (r) => { captured = r; return () => {} } },
      commands: { register: () => {} }, on: () => {}, get: () => null,
      logger: { info() {}, warn() {}, error() {} },
    },
  }))
  if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')
  const post = async (suffix, body) => {
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = '/api/bili-watch/cache/legacy/' + suffix
    req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
    req.socket = { remoteAddress: '127.0.0.1' }
    let raw = null
    const p = captured.handler(req, { writeHead() {}, end: (s) => { raw = s } })
    setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await p
    return JSON.parse(raw)
  }
  const preview = async () => {
    const j = await post('preview', { mode: 'permanent' })
    if (!j?.ok) throw new Error('preview failed: ' + JSON.stringify(j).slice(0, 500))
    return j.data
  }
  const clearWith = async (items) => post('clear', { confirmed: true, mode: 'permanent', items })

  // A：正常默认路径（整根默认勾；部分项必须手动勾）+ 取消零删除 + 默认确认只清整根。
  seed()
  let pv = await preview()
  out.A_kinds = pv.clearable.map((x) => x.kind).sort()
  let whole = pv.clearable.find((x) => x.kind === 'whole')
  let bv1 = pv.clearable.find((x) => x.name === BV1)
  const bv2 = pv.clearable.find((x) => x.name === BV2)
  if (!whole || !bv1 || !bv2) throw new Error('A: preview 条目不符合预期：' + JSON.stringify(pv.clearable.map((x) => [x.name, x.kind])))
  let picksA = defaultPick(pv.clearable)
  out.A_defaultSelectedKinds = selectedKinds(pv.clearable, picksA)
  out.A_defaultPicksIncludePartial = picksA.some((p) => p.kind === 'partial')
  out.A_defaultWiring = /setOldPick\(defaultOldPick\(clearable\)\)/.test(clientSrc)
  const panelA = summarizePanel(pv, picksA)
  out.A_panelError = panelA.error
  const rowA1 = panelA.rowDetails?.find((r) => r.path.includes(BV1))
  const rowAWhole = panelA.rowDetails?.find((r) => r.kind === 'whole')
  out.A_partialWarning = rowA1?.warning || ''
  out.A_partialDetailsOpen = rowA1?.detailsOpen
  out.A_wholeDetailsOpen = rowAWhole?.detailsOpen
  out.A_partialChecked = rowA1?.checked
  out.A_wholeChecked = rowAWhole?.checked
  out.A_partialRowShowsMembers = rowA1?.hasMembers === true
  out.A_confirmDisabled = panelA.confirmDisabled
  out.A_cancelPresent = panelA.cancelPresent
  if (panelA.cancelButton) panelA.cancelButton.props.onClick()
  out.A_cancelClearsState = panelA.state.cacheDlg === null && panelA.state.oldPreview === null
  out.A_cancelNoClear = panelA.state.clearCalls === 0
  out.A_filesIntactAfterCancel = wholeNote() && bvAll(BV1) && bvAll(BV2) && outside()
  let allVia = picksA
  for (const item of pv.clearable) if (!allVia.some((p) => p.id === item.id)) allVia = toggleOldPick(allVia, item, pv.clearable)
  out.A_manualSelectAllReachesAll = pv.clearable.every((x) => allVia.some((p) => p.id === x.id))
  const jA = await clearWith(picksA)
  out.A_defaultClearOk = jA?.ok === true
  out.A_defaultClearRemoved = jA?.data?.removed ?? null
  out.A_defaultWholeGone = !wholeNote()
  out.A_defaultPartialsKept = bvAll(BV1) && bvAll(BV2)
  out.A_defaultOutsideKept = outside()

  // B：混选——主动勾整根 + BV1，BV2 保持未选；取消零删除；确认后未选项保留。
  seed()
  pv = await preview()
  whole = pv.clearable.find((x) => x.kind === 'whole')
  bv1 = pv.clearable.find((x) => x.name === BV1)
  const bv2b = pv.clearable.find((x) => x.name === BV2)
  let picksB = []
  picksB = toggleOldPick(picksB, whole, pv.clearable)
  picksB = toggleOldPick(picksB, bv1, pv.clearable)
  out.B_mixedSelectedKinds = selectedKinds(pv.clearable, picksB)
  out.B_mixedUnselected = pv.clearable.filter((x) => !picksB.some((p) => p.id === x.id)).map((x) => x.name).sort()
  const panelB = summarizePanel(pv, picksB)
  out.B_panelError = panelB.error
  if (panelB.cancelButton) panelB.cancelButton.props.onClick()
  out.B_cancelNoClear = panelB.state.clearCalls === 0
  out.B_cancelFilesKept = wholeNote() && bvAll(BV1) && bvAll(BV2) && outside()
  const jB = await clearWith(picksB)
  out.B_clearOk = jB?.ok === true
  out.B_clearRemoved = jB?.data?.removed ?? null
  out.B_wholeGone = !wholeNote()
  out.B_bv1Gone = !bvAll(BV1)
  out.B_bv2Kept = bvAll(BV2) && !!bv2b
  out.B_outsideKept = outside()

  // C：内容变化 -> 旧票据失效且零删除；重新预览后新票据可只清该部分项并保留其他。
  seed()
  pv = await preview()
  bv1 = pv.clearable.find((x) => x.name === BV1)
  let picksC = []
  picksC = toggleOldPick(picksC, bv1, pv.clearable)
  const beforeMine = fs.readFileSync(path.join(top, BV1, 'mine.txt'), 'utf8')
  fs.writeFileSync(path.join(top, BV1, 'mine.txt'), 'MINE-' + BV1)
  const afterMine = fs.readFileSync(path.join(top, BV1, 'mine.txt'), 'utf8')
  out.C_changedSameLength = beforeMine.length === afterMine.length && beforeMine !== afterMine
  const jC = await clearWith(picksC)
  out.C_staleOk = jC?.ok === false
  out.C_staleRemoved = jC?.data?.removed ?? null
  out.C_staleNeedRepreview = jC?.data?.needRepreview === true
  out.C_staleWhy = String(jC?.data?.skipped?.[0]?.why || jC?.why || '')
  out.C_staleFilesKept = bvAll(BV1) && wholeNote() && outside()
  const pv2 = await preview()
  const bv1New = pv2.clearable.find((x) => x.name === BV1)
  out.C_repickTokenChanged = Boolean(bv1New?.confirmToken && bv1New.confirmToken !== bv1.confirmToken)
  const pick2 = defaultPick(pv2.clearable)
  out.C_repickDefaultKinds = selectedKinds(pv2.clearable, pick2)
  out.C_repickDefaultIncludesPartial = pick2.some((p) => p.kind === 'partial')
  const panelC = summarizePanel(pv2, pick2)
  const rowC = panelC.rowDetails?.find((r) => r.path.includes(BV1))
  out.C_repickPartialChecked = rowC?.checked
  out.C_repickWarning = rowC?.warning || ''
  let picksC2 = []
  picksC2 = toggleOldPick(picksC2, bv1New, pv2.clearable)
  const jC2 = await clearWith(picksC2)
  out.C_freshOk = jC2?.ok === true
  out.C_freshRemoved = jC2?.data?.removed ?? null
  out.C_freshBvGone = !bvAll(BV1)
  out.C_freshWholeKept = wholeNote()
  out.C_freshOutsideKept = outside()

  // D：只有部分项时，确认按钮默认无选择（默认选择为空）。
  seed({ whole: false })
  pv = await preview()
  out.D_kinds = pv.clearable.map((x) => x.kind).sort()
  const picksD = defaultPick(pv.clearable)
  out.D_defaultSelectedKinds = selectedKinds(pv.clearable, picksD)
  out.D_defaultPickCount = picksD.length
  const panelD = summarizePanel(pv, picksD)
  out.D_panelError = panelD.error
  out.D_confirmDisabled = panelD.confirmDisabled
  const rowD = panelD.rowDetails?.[0]
  out.D_partialWarning = rowD?.warning || ''
  out.D_partialChecked = rowD?.checked
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  try {
    const real = fs.realpathSync.native(tmp)
    if (path.dirname(real) === tmpRoot && path.basename(real).startsWith('k7c-old-cache-')) fs.rmSync(real, { recursive: true, force: true })
  } catch {}
  console.log('K7C_OLD_CACHE_JSON=' + JSON.stringify(out))
}