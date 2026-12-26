/**
 * C583：完整链 plan → confirmToken → 面板渲染 → 执行 → 回执，同一旧混合目录两次独立操作。
 *   真起 index.js 路由（同 c579），现场全在隔离 home，不碰真实缓存。
 *   ① 改「未选」文件 → token 不变 → 勾选的两个产物照删、未选文件保留；
 *   ② 改「已选」文件 → token 失效 → 零删除、回执让重新预览；
 *   ③ 面板 oldConfirmNode 原样函数体真跑：勾选项按 id、skipped 说「未纳入/无法确认」、无强制删除按钮。
 * stdout 只吐一行 JSON，结论由 verify.mjs 判据自己算。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c583-chain-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
delete process.env.BILI_WATCH_CACHE

// 旧混合目录：frames/ 里两个有凭证产物 + 一个无凭证用户文件；无整根标记 → partial。
const frames = path.join(home, 'bili-watch', 'frames')
fs.mkdirSync(frames, { recursive: true })
const ART_A = path.join(frames, 'f_1m30s.jpg')
const ART_B = path.join(frames, 'f_3m00s.jpg')
const USER_DOC = path.join(frames, '用户合同.docx')
const ORIG = { a: 'ARTIFACT-A', b: 'ARTIFACT-B', u: 'USER-DOC' }
fs.writeFileSync(ART_A, ORIG.a)
fs.writeFileSync(ART_B, ORIG.b)
fs.writeFileSync(USER_DOC, ORIG.u)

const clientSrc = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
let captured = null
const baseCtx = {
  effect: (fn) => { fn(); return () => {} },
  webServer: { register: (r) => { captured = r; return () => {} } },
  commands: { register: () => {} },
  on: () => {}, get: () => null,
  logger: { info() {}, warn() {}, error() {} },
}
const ctx = fakeCtx({ base: baseCtx })
try { mod.apply(ctx) } catch (e) { throw new Error('APPLY_THREW:' + String(e?.message || e)) }
if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')

async function post(urlPath, body) {
  const req = new EventEmitter()
  req.method = 'POST'
  req.url = urlPath
  req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
  req.socket = { remoteAddress: '127.0.0.1' }
  let code = null, raw = null
  const res = { writeHead(c) { code = c }, end(s) { raw = s } }
  const p = captured.handler(req, res)
  setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
  await p
  return { code, json: JSON.parse(raw) }
}
const preview = async () => (await post('/api/bili-watch/cache/legacy/preview', {})).json
const clearWith = async (item, token, extra = {}) => (await post('/api/bili-watch/cache/legacy/clear', {
  confirmed: true, mode: 'permanent',
  items: [{ id: item.id, name: item.name, kind: item.kind, confirmToken: token, ...extra }],
})).json
const present = (p, v) => fs.existsSync(p) && fs.readFileSync(p, 'utf8') === v
const absent = (p) => !fs.existsSync(p)

const out = {}
try {
  const pv = await preview()
  const data = pv?.data || {}
  const item = (data.clearable || []).find((x) => x.name === 'frames')
  out.previewFound = Boolean(item && typeof item.id === 'string' && typeof item.confirmToken === 'string')
  if (!out.previewFound) throw new Error('NO_FRAMES_ITEM:' + JSON.stringify((data.clearable || []).map((x) => x.name)))
  out.previewSkippedText = (data.skipped || []).map((s) => s.reason || '').join('|')

  // ---- 操作①：改未选文件 → token 不变 → 两个产物照删、未选文件保留 ----
  fs.writeFileSync(USER_DOC, 'USER-DOC-EDITED')
  const r1 = await clearWith(item, item.confirmToken)
  out.op1Removed = Number(r1?.data?.removed || 0)
  out.op1ArtifactsGone = absent(ART_A) && absent(ART_B)
  out.op1UnselectedKept = present(USER_DOC, 'USER-DOC-EDITED')

  // ---- 操作②：重建现场，改已选文件 → token 失效 → 零删除、让重新预览 ----
  fs.writeFileSync(ART_A, ORIG.a)
  fs.writeFileSync(ART_B, ORIG.b)
  fs.writeFileSync(USER_DOC, ORIG.u)
  const pv2 = await preview()
  const item2 = ((pv2?.data?.clearable) || []).find((x) => x.name === 'frames')
  fs.writeFileSync(ART_A, 'ARTIFACT-A-EDITED') // 改一个已选成员
  const r2 = await clearWith(item2, item2?.confirmToken)
  out.op2Removed = Number(r2?.data?.removed || 0)
  out.op2Rejected = r2?.ok === false && Number(r2?.data?.removed || 0) === 0
  const why2 = String(r2?.data?.skipped?.[0]?.why || r2?.why || '')
  out.op2SaysRepreview = why2.includes('重新预览')
  out.op2SelectedKept = present(ART_A, 'ARTIFACT-A-EDITED') && present(ART_B, ORIG.b)

  // ---- 面板 oldConfirmNode 原样函数体真跑：勾选项按 id、skipped 说未纳入、无强制删除按钮 ----
  const at = clientSrc.indexOf('const oldConfirmNode = (h) => {')
  const open = at >= 0 ? clientSrc.indexOf('{', at) : -1
  const end = open >= 0 ? clientSrc.indexOf('\n      }', open) : -1
  const body = end > open ? clientSrc.slice(open + 1, end) : ''
  out.panelBodyFound = body.length > 200
  if (out.panelBodyFound) {
    const texts = []
    const h = (_tag, _props, ...kids) => {
      for (const k of kids) {
        if (typeof k === 'string') texts.push(k)
        else if (Array.isArray(k)) for (const s of k) if (typeof s === 'string') texts.push(s)
      }
      return { kids }
    }
    const panelReply = {
      clearable: [{ id: item.id, name: 'frames', kind: 'partial', bytes: 20, files: 2, confirmToken: item.confirmToken }],
      skipped: [{ name: '用户合同.docx', reason: '无法确认这些文件是否属于本插件（无产物凭证），已保留、不列入可清清单' }],
    }
    try {
      const fn = new Function('ctx', `const { h, oldPreview, oldPick, deleteMode, clearAllConfirmWording, fmtBytes, setDlg, doOldClear, legacyClearTitle, cachePending, setOldPick, setCacheDlg, setOldPreview } = ctx
        return (() => { ${body} })()`)
      fn({
        h,
        oldPreview: panelReply,
        oldPick: [{ id: item.id, name: 'frames', kind: 'partial', confirmToken: item.confirmToken }],
        deleteMode: 'permanent',
        clearAllConfirmWording: () => '将永久删除',
        fmtBytes: (n) => String(n) + ' B',
        legacyClearTitle: () => '确认清理旧缓存',
        setDlg: () => {}, doOldClear: async () => {},
        cachePending: false, setOldPick: () => {}, setCacheDlg: () => {}, setOldPreview: () => {},
      })
      const joined = texts.join('\n')
      out.panelHasUnselectedNote = joined.includes('未纳入本次清理') && joined.includes('无法确认')
      out.panelNoForceDelete = !joined.includes('仍然删除') && !joined.includes('强制删除') && !joined.includes('强制清理')
      out.panelSaysNoAction = joined.includes('不替你处置')
      out.panelHasCheckboxItem = joined.includes('[部分]') && joined.includes('frames')
    } catch (e) { out.panelError = String(e?.message || e) }
  }
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  console.log('C583_JSON=' + JSON.stringify(out))
  process.exit(0)
}
