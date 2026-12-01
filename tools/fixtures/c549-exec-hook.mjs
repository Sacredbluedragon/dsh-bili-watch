// C549 测试侧接缝：拦 lib/exec.mjs 的 runSpawn / runExecFileSync，让 ffmpeg/OCR 子进程受控返回。
//   产品代码（cmdOcr / printText / textOutPath / textJsonPayload）一字不改、真跑。
//   P2 返回 BBB，P10 返回 JJJ，P1 返回 AAA。
import { registerHooks } from 'node:module'

const pIdx = process.argv.indexOf('--p')
const page = pIdx >= 0 ? String(process.argv[pIdx + 1]) : '1'
const OCR_TEXT = page === '2' ? '第二分P画面文字BBB' : page === '10' ? '第十分P画面文字JJJ' : '第一分P画面文字AAA'
const SUMMARY = `[ocr] summary chars=${OCR_TEXT.length} loadFail=0 empty=0 total=1\n`

const FAKE = `
import { writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDT/wAALCAABAAEBAREA/8QAFAABAQAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmAA//9k=', 'base64')
const pIdx = process.argv.indexOf('--p')
const page = pIdx >= 0 ? String(process.argv[pIdx + 1]) : '1'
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
