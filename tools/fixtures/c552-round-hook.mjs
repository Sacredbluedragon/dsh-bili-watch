// C552 实测接缝：和 c549-exec-hook 同形，但 OCR 文字从环境变量 BW_ROUND_TEXT 读，
//   让三轮喂不同文字，验证「第二轮真的更新、不是读到旧结果」。
import { registerHooks } from 'node:module'

const OCR_TEXT = process.env.BW_ROUND_TEXT || 'ROUND-DEFAULT'
const SUMMARY = `[ocr] summary chars=${OCR_TEXT.length} loadFail=0 empty=0 total=1\n`

const FAKE = `
import { writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDT/wAALCAABAAEBAREA/8QAFAABAQAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmAA//9k=', 'base64')
const OCR_TEXT = ${JSON.stringify(OCR_TEXT)}
const SUMMARY = ${JSON.stringify(SUMMARY)}
export function runExecFileSync(_bin, args, _opts) {
  const outArg = (Array.isArray(args) ? args : []).filter((a) => typeof a === 'string' && /\\.jpg$/i.test(a)).pop()
  if (outArg) {
    if (/%\\d+d/.test(outArg)) {
      for (let i = 1; i <= 3; i++) writeFileSync(outArg.replace(/%\\d+d/, String(i).padStart(2, '0')), JPG)
    } else {
      writeFileSync(outArg, JPG)
    }
  }
  return ''
}
export function runSpawn(_cmd, args, _opts) {
  const child = new EventEmitter()
  const mk = () => { const s = new EventEmitter(); s.setEncoding = () => {}; return s }
  child.stdout = mk()
  child.stderr = mk()
  child.kill = () => {}
  const isOcr = Array.isArray(args) && args.some((a) => String(a).includes('ocr.py'))
  queueMicrotask(() => {
    if (isOcr) {
      child.stdout.emit('data', Buffer.from(OCR_TEXT))
      child.stderr.emit('data', Buffer.from(SUMMARY))
    }
    child.emit('close', 0, null)
  })
  return child
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.includes('/lib/exec.mjs') || url.includes('\\\\lib\\\\exec.mjs')) {
      return { format: 'module', shortCircuit: true, source: FAKE }
    }
    return nextLoad(url, context)
  },
})
