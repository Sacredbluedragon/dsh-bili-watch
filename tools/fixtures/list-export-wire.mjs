// Process-local seam for the export probe. Never imported by the plugin.
import fs from 'node:fs'
const fetch0 = globalThis.fetch
globalThis.fetch = (i, o) => {
  const u = new URL(typeof i === 'string' ? i : i.url ?? i)
  if (u.hostname !== '127.0.0.1' || u.port !== process.env.BW_MOCK_PORT) throw Error('outside fixture')
  const res = fetch0(i,o)
  // 仅替换正常回环弹幕请求的响应体，模拟上游返回风控 HTML。
  if (process.env.BW_EXPORT_CASE === 'blocked' && u.pathname === '/comment.bilibili.com/789.xml')
    return res.then(async response => { if (!response.ok) return response; await response.arrayBuffer(); return new Response('<html>fixture blocked</html>') })
  return res
}
const mode = process.env.BW_EXPORT_CASE
const log = console.error.bind(console)
console.error = (...args) => {
  if (mode === 'silent' && String(args[0]).startsWith('✓ 已写入 ')) return
  if (mode === 'warn' && String(args[0]).startsWith('✓ 已写入 ')) log('⚠ fixture warning')
  if (mode === 'translate' && String(args[0]).startsWith('✓ 已写入 ')) return log('Export finished (localised).')
  return log(...args)
}
if (process.send && mode) {
  const send = process.send.bind(process)
  process.send = (msg, ...rest) => {
    if (!msg?.biliWatchExport) return send(msg, ...rest)
    const original = msg.biliWatchExport
    if (mode === 'wrong-command') return send({biliWatchExport:{...original,command:'sub'}}, ...rest)
    if (mode === 'duplicate') send(msg)
    if (mode === 'missing') return true
    if (mode === 'wrong') return send({biliWatchExport:{...original,path:'not-requested.json'}}, ...rest)
    if (mode === 'conflict') send({biliWatchExport:{...original,command:'sub'}})
    if (mode === 'late') { setTimeout(() => send(msg, ...rest), 50); return true }
    if (mode === 'exit-fail') process.exitCode = 23
    if (mode === 'cancel') {
      send(msg, () => fs.writeFileSync(process.env.BW_EXPORT_MARK, 'sent'))
      setTimeout(() => {}, 10000)
      return true
    }
    return send(msg, ...rest)
  }
}
