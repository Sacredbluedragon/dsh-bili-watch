/**
 * C624：按单元/批次清理面板接通——三个具名纯函数真求值 + 两条路由接线 + 弹层白名单。
 *   不做断源码字面量的纸老虎：从 client.js 抠出函数定义文本，new Function 真跑对抗输入。
 * stdout 只吐一行 JSON，结论由 verify.mjs 判据自己算。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const src = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const out = {}

// 从源码按括号平衡抠出一个具名函数的完整定义，再 new Function 求值——
//   这样跑的是原样函数体，不是夹具里另抄的一份。
function extractFn(name) {
  const start = src.indexOf(`function ${name}(`)
  if (start < 0) return null
  let i = src.indexOf('(', start), depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  if (end < 0) return null
  return src.slice(start, end)
}
function load(name) {
  const body = extractFn(name)
  if (!body) { out[`no_${name}`] = true; return () => { throw new Error('missing ' + name) } }
  try { return new Function(`${body}; return ${name}`)() }
  catch (e) { out[`eval_${name}_err`] = String(e?.message || e); return () => { throw e } }
}

try {
  const genClearTitle = load('genClearTitle')
  const toggleGenPick = load('toggleGenPick')
  const fmtGenClearMsg = load('fmtGenClearMsg')

  // 标题跟 deleteMode 走：回收站档不许写「不可恢复」（同 clearAllLabel 的毛病）。
  out.titlePermanent = genClearTitle('permanent')
  out.titleRecycle = genClearTitle('recycle')
  out.titleRecycleSafe = !String(genClearTitle('recycle')).includes('不可恢复')

  // 勾选增删：同一 token 勾两次是取消，取消再勾回原样带回。
  const t = '_tasks/gen-abc|fp1', u = '_tasks/gen-abc/frames/2s|fp2'
  out.toggleAdd = JSON.stringify(toggleGenPick([], t)) === JSON.stringify([t])
  out.toggleDel = JSON.stringify(toggleGenPick([t, u], t)) === JSON.stringify([u])
  out.toggleRead = JSON.stringify(toggleGenPick(toggleGenPick([t], t), t)) === JSON.stringify([t])

  // 回执四态：成功数/失败/回收站溢出/确认后变化/单元外活锁，各归各、不串台。
  const fmt = (n) => `${n} B`
  out.msgOk = fmtGenClearMsg({ removed: 3, bytes: 300, mode: 'permanent' }, { ok: true }, fmt)
  out.msgRecycle = fmtGenClearMsg({ removed: 2, bytes: 200, mode: 'recycle' }, { ok: true }, fmt).includes('回收站')
  out.msgFail = fmtGenClearMsg({ failed: [{ name: 'x.jpg' }] }, { ok: true }, fmt).includes('删不掉')
  out.msgOverflow = fmtGenClearMsg({ removed: 1, overflow: { count: 2 } }, { ok: true }, fmt).includes('回收站空间不足')
  out.msgRepreview = fmtGenClearMsg({ removed: 1, needRepreview: true }, { ok: true }, fmt).includes('重新预览')
  out.msgOutside = fmtGenClearMsg({ removed: 1, outsideNote: '单元外有活动任务锁' }, { ok: true }, fmt).includes('单元外')
  out.msgErr = fmtGenClearMsg({}, { ok: false, why: '正在被占用' }, fmt) === '正在被占用'

  // 两条路由真接线：按钮 onClick 指向的动作函数里 jpost 到对应路由。
  out.postPreview = src.includes("openGenPreview = (family = 'gen', quickVideo = false) => openCachePreview") &&
    src.includes('`/cache/${family}/preview`') && src.includes('const p = await jpost(endpoint,')
  out.postClear = src.includes('`/cache/${genPreview.family}/clear`') && src.includes('const j = await jpost(endpoint,')
  out.previewBtn = /'data-bl-gen-preview':\s*''/.test(src)
  out.confirmNode = /data-bl-gen-confirm/.test(src)
  out.confirmWired = /cacheDlg === 'genClear'\s*\?\s*genConfirmNode\(h\)/.test(src)

  // 弹层白名单：不再有清排除法；legacyClear 不与批量弹层串台。
  out.noExclude = !/dlg && dlg !== 'clearAll'/.test(src)
  out.whitelist = /\(dlg === 'download' \|\| dlg === 'clean'\)/.test(src)
  // 每个专用确认框有自己的渲染分支。
  out.clearAllBranch = /cacheDlg === 'clearAll' && allPreview\s*\?\s*clearAllConfirmNode/.test(src)
  out.legacyBranch = /cacheDlg === 'legacyClear'\s*\?\s*oldConfirmNode/.test(src)
} catch (e) {
  out.fatal = String(e?.stack || e)
}
console.log('C624_JSON=' + JSON.stringify(out))
