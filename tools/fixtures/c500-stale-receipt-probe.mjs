import { fullClearBody } from './cache-panel-action-body.mjs'
/**
 * c500-stale-receipt-probe.mjs —— 1939 A 件过期回执四态（真实入口 preview→clear + 前端真实文案）。
 * 真起 index.js 路由，抠 client.js 的 doClearAll 原样函数体（桩 setCacheMoreFeedback 捕获可见文字、桩 jpost
 * 真打路由并回传真实回包）：
 *   ①真正空 tokens:[] ②全过期（preview 后改写内容使 token 变、用旧 tokens）③部分过期
 *   ④缺清单/无效清单（C498 保住）。
 * 输出 STALE_JSON=<json>。
 */
import { pathToFileURL } from 'node:url'
import { readFileSync, mkdirSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

// 新规则：工作根末段必须是专用名。wrapper 传进来的 BILI_WATCH_CACHE 末段是 cache，
// 在 import index.js（模块级读 env）前改到专用名子目录，使产品认领根与现场根一致。
{
  const c = process.env.BILI_WATCH_CACHE
  if (c) {
    const s = joinPath(c, SPECIAL_ROOT_NAME)
    mkdirSync(s, { recursive: true })
    process.env.BILI_WATCH_CACHE = s
  }
}

const idxUrl = process.argv[2]
const mod = await import(idxUrl)
const regs = []
const mkCtx = () => ({
  logger: { warn() {}, info() {}, error() {} },
  commands: { register() {} }, on() {},
  get() { return { register() {} } },
  effect(fn) { return fn() },
  webServer: { register(rt) { regs.push(rt); return () => {} } },
})
mod.apply(mkCtx())
const route = regs[0]
if (!route) { console.log('NO_ROUTE'); process.exit(3) }

const fs = await import('node:fs')
const path = await import('node:path')
const root = process.env.BILI_WATCH_CACHE
const clientSrc = readFileSync(path.join(process.argv[3], 'client.js'), 'utf8')

const mkRes = () => ({
  code: null, body: null,
  writeHead(c) { this.code = c; return this },
  setHeader() { return this },
  end(b) { this.body = String(b); return this },
  write() { return this },
})
const mkReq = (url, body) => ({
  method: 'POST', url,
  headers: { host: '127.0.0.1:1', 'content-type': 'application/json' },
  socket: { remoteAddress: '127.0.0.1' },
  on(ev, cb) { if (ev === 'data') setTimeout(() => cb(JSON.stringify(body)), 0); if (ev === 'end') setTimeout(cb, 0); return this },
})
const call = async (url, body) => {
  const res = mkRes()
  await route.handler(mkReq(url, body), res)
  let j = null; try { j = JSON.parse(res.body) } catch {}
  return { code: res.code, json: j }
}
const reset = () => {
  for (const n of fs.readdirSync(root)) fs.rmSync(path.join(root, n), { recursive: true, force: true })
  fs.writeFileSync(path.join(root, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
}
const mkBv = (name, content = '{}') => {
  const d = path.join(root, name)
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'meta.json'), content)
  return d
}
const exists = (p) => fs.existsSync(p)

// 抠 doClearAll 原样函数体：jpost 真打路由，setCacheMoreFeedback 捕获前端可见文字
const fnBody = fullClearBody(clientSrc)
const fmtAt = clientSrc.indexOf('function fmtGenClearMsg(')
const formatter = clientSrc.slice(fmtAt, clientSrc.indexOf('\n}', fmtAt) + 2)
const runPanel = async (allPreview) => {
  const msgs = []
  let captured = null
  let lastResponse = null
  const ctx = {
    includeUnknown: false,
    jpost: async (url, b) => {
      captured = b
      // 真实 client.js 里 jpost 经 request() 会拼 API='/api/bili-watch' 前缀，桩里补上同一前缀。
      const full = url.startsWith('/api/') ? url : '/api/bili-watch' + url
      const r = await call(full, b)
      lastResponse = r
      return r.json || {}
    },
    setCacheMoreFeedback: (m) => msgs.push(String(m)),
    dirtyRef: { current: true }, load: async () => {}, refreshFacts: async () => {},
    allPreview,
  }
  const fn = new Function('ctx',
    `${formatter}
     const fmtBytes = (n) => n + ' B'
     const { includeUnknown, jpost, setCacheMoreFeedback, dirtyRef, load, refreshFacts } = ctx
     const setCacheDlg = () => {}
     const allPreview = ctx.allPreview
     return (async () => { ${fnBody} })()`)
  await fn(ctx)
  return { msgs, body: captured, response: lastResponse }
}

const out = { fnBodyLen: fnBody.length }
try {
  // 2033 C-2（Astra 2028 第3条）：造「真正始终为空」——预览与确认之间什么都不写。
  //   旧夹具在 preview 之后 mkBv 造了个 BV 目录，且名字 BV1empty0000 只有 BV+9 位过不了 isOwnBvDir，
  //   既没测到真空也没测到新增。这里 preview 空 tokens → 前端 tokens:[] → clear，全程零写入。
  reset()
  const art0 = path.join(root, '.bili-watch-root') // 缓存根标记：确认空清单后必须还在（且不进 preview 认领清单）
  const pv0 = await call('/api/bili-watch/cache/preview', {})
  const emptyTokens = pv0.json?.data?.tokens || []
  const emptyCountBefore = emptyTokens.length
  const r1 = await runPanel(pv0.json?.data)
  const c1 = r1.response
  out.empty = { ok: c1.json?.ok, clearState: c1.json?.data?.clearState,
    removed: c1.json?.data?.removed, tokensBefore: emptyCountBefore, needRepreview: c1.json?.data?.needRepreview,
    artKept: exists(art0), receiptShells: c1.json?.data?.receipt?.empty?.length,
    skippedKinds: (c1.json?.data?.skipped || []).map(s => s.kind), msgs: r1.msgs }

  // 2033 C-2/C-3：空预览之后有新增——新增项用合格 BV 名（BV+10 位），preview 空 → 新增 → 用空 tokens 确认。
  //   应报「实际清理 0 项 + 新增项保留 + 提示重新预览」(clearState=all-stale)，不能被 empty 抢先。
  reset()
  const pvE = await call('/api/bili-watch/cache/preview', {})
  const newArt = mkBv('BV1neww00001') // BV + 10 位，合格归属名
  const rE = await runPanel(pvE.json?.data)
  const cE = rE.response
  out.emptyThenNew = { ok: cE.json?.ok, clearState: cE.json?.data?.clearState,
    removed: cE.json?.data?.removed, changedCount: cE.json?.data?.changedCount,
    newArtKept: exists(newArt), why: cE.json?.why, msgs: rE.msgs }

  if (out.empty.receiptShells !== 0 || r1.msgs.some(m => /空目录|重新预览/.test(m)))
    throw Error('真空回执不应虚构空目录或要求重新预览')
  if (!out.emptyThenNew.newArtKept || cE.json?.data?.receipt?.empty?.length !== 0)
    throw Error('确认后新增项应保留，不算空壳')
  // 普通清理直接按当前在盘内容执行；它不是全清的冻结 token 确认流程。
  // 比较两个入口，分别在全新样本里采预览、明细、实际操作及最终磁盘。
  out.matrix = {}
  for (const mode of ['normal', 'all']) for (const sample of ['vacuum', 'shell', 'late']) {
    reset()
    const dir = path.join(root, 'BV1neww00001')
    if (sample === 'shell') fs.mkdirSync(dir)
    const url = '/api/bili-watch/cache/preview'
    const summary = (await call(url + '?summary=1', {})).json?.data
    const preview = (await call(url, {})).json?.data
    if (sample === 'late') mkBv('BV1neww00001')
    const action = mode === 'all' ? (await runPanel(preview)).response : await call('/api/bili-watch/cache/clear', { mode: 'permanent' })
    const j = action.json, d = j?.data
    const text = new Function(formatter + '; return fmtGenClearMsg')()(d, j, String)
    const rec = out.matrix[mode + '.' + sample] = { summary: summary?.breakdown?.removable?.count, detail: preview?.count,
      shellNotes: preview?.skipped?.filter(x => x.kind === 'empty').length, tokens: preview?.tokens?.length,
      ok: j?.ok, removed: d?.removed, shellsKept: d?.receipt?.empty?.length, shellsRemoved: d?.receipt?.emptyRemoved?.length,
      filesAfter: exists(dir) ? fs.readdirSync(dir) : null, repreview: d?.needRepreview || false, text }
    const changed = mode === 'all' && sample === 'late'
    if (rec.summary !== 0 || rec.detail !== 0 || rec.shellNotes !== Number(sample === 'shell') || rec.ok !== !changed ||
        rec.repreview !== changed || rec.removed !== Number(mode === 'normal' && sample === 'late') ||
        rec.shellsKept !== Number(mode === 'all' && sample === 'shell') ||
        rec.shellsRemoved !== Number(mode === 'normal' && sample === 'shell') ||
        (sample === 'vacuum' && /空目录|重新预览/.test(text)) ||
        (changed && (!rec.filesAfter?.includes('meta.json') || !text.includes('重新预览'))) ||
        (!changed && (mode === 'all' && sample === 'shell' ? rec.filesAfter?.length !== 0 : rec.filesAfter !== null)))
      throw Error('普通/全清三态对照失败：' + JSON.stringify(rec))
  }

  // ②全过期：preview 一个 BV → 改写内部内容使 token 变 → 用旧 tokens 真打 clear → ok:false + 0 删 + 内容保住
  reset()
  const art = mkBv('BV1stale0001')
  const pv = await call('/api/bili-watch/cache/preview', {})
  fs.writeFileSync(path.join(art, 'meta.json'), '{"changed":true}') // 内容变化，token 变
  const r2 = await runPanel(pv.json?.data)
  const c2 = r2.response
  out.allStale = { ok: c2.json?.ok, clearState: c2.json?.data?.clearState,
    changedCount: c2.json?.data?.changedCount, removed: c2.json?.data?.removed,
    artKept: exists(art), content: exists(art) ? fs.readFileSync(path.join(art, 'meta.json'), 'utf8') : null,
    skippedKinds: (c2.json?.data?.skipped || []).map(s => s.kind), why: c2.json?.why, msgs: r2.msgs }

  // ③部分过期：preview 两个 BV → 只改一个 → 旧 tokens 真打 clear → 删 1、跳 1、两个都报
  reset()
  const a = mkBv('BV1stale0010'); const b = mkBv('BV1fresh0011')
  const pv2 = await call('/api/bili-watch/cache/preview', {})
  fs.writeFileSync(path.join(a, 'meta.json'), '{"changed":true}')
  const r3 = await runPanel(pv2.json?.data)
  const c3 = r3.response
  out.partialStale = { ok: c3.json?.ok, clearState: c3.json?.data?.clearState,
    changedCount: c3.json?.data?.changedCount, removed: c3.json?.data?.removed,
    staleKept: exists(a), freshGone: !exists(b), msgs: r3.msgs }

  // ④缺清单：前端组包不给 tokens → 服务端拒绝、零删、needRepreview（C498 现状保住）
  reset()
  const art4 = mkBv('BV1missing01')
  const r4 = await runPanel(undefined)
  const c4 = r4.response
  out.missing = { ok: c4.json?.ok, needRepreview: c4.json?.data?.needRepreview,
    removed: c4.json?.data?.removed, artKept: exists(art4), msgs: r4.msgs }
} catch (e) { out.fatal = String(e?.stack || e).slice(0, 1200) }
console.log('STALE_JSON=' + JSON.stringify(out))
