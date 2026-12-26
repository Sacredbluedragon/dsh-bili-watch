import { fullClearBody } from './cache-panel-action-body.mjs'
// C482 取证夹具：A-3 前端组包必须参与验收。
//   抠 client.js 的 doClearAll 原样函数体，桩住 jpost，真看它送给 /cache/clear 的 clearBody：
//   · 预览 tokens:[] → 必须带空清单和预览凭据
//   · 预览 tokens:['A'] → 原样回传
// 结论由 verify.mjs 判据算；本夹具只吐一行 FRONT_JSON=。不删任何文件。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const clientSrc = readFileSync(join(ROOT, 'client.js'), 'utf8')

const fnBody = () => fullClearBody(clientSrc)
const fmtAt = clientSrc.indexOf('function fmtGenClearMsg(')
const formatter = clientSrc.slice(fmtAt, clientSrc.indexOf('\n}', fmtAt) + 2)

const run = async (body, confirmedTokens, includeUnknown = false) => {
  if (!body) return { error: 'doClearAll 函数体抠不出来' }
  let captured = null
  const msgs = []
  const ctx = {
    includeUnknown,
    jpost: async (url, b) => { captured = { url, body: b }; return { ok: true, data: { items: 0 } } },
    setCacheMoreFeedback: (s) => msgs.push(String(s)),
    dirtyRef: { current: true },
    load: async () => {},
    refreshFacts: async () => {},
    allPreview: { tokens: confirmedTokens, previewId: 'fixture-preview' },
  }
  // 原样函数体真跑：注入服务端预览的空或非空清单。
  const fn = new Function('ctx',
    `${formatter}
     const fmtBytes = String
     const { includeUnknown, jpost, setCacheMoreFeedback, dirtyRef, load, refreshFacts } = ctx
     const setCacheDlg = () => {}
     const allPreview = ctx.allPreview
     return (async () => { ${body} })()`)
  try {
    await fn(ctx)
  } catch (e) {
    return { error: String(e?.message || e) }
  }
  const b = captured?.body || {}
  return {
    url: captured?.url || null,
    hasTokens: Object.prototype.hasOwnProperty.call(b, 'tokens'),
    tokens: b.tokens,
    includeUnknown: b.includeUnknown === true,
    all: b.all === true,
    confirmed: b.confirmed === true,
  }
}

const body = fnBody()
const out = { bodyLength: body.length }
try {
  out.empty = await run(body, [])
  out.nonempty = await run(body, ['myToken|fp'])
  out.checked = await run(body, [], true)
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 1000)
}
console.log('FRONT_JSON=' + JSON.stringify(out))
