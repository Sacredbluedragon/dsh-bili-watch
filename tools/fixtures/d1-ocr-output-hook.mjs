// C548 测试侧接缝：拦 lib/exec.mjs 的 runSpawn / runExecFileSync，让 ffmpeg/OCR
//   子进程受控返回；产品代码（cmdOcr / printText / textOutPath / textJsonPayload）一字不改、真跑。
//   用 node --import 加载，Node 24 的同步 module.registerHooks 只替换这一个模块的 load。
import { registerHooks } from 'node:module'

const pIdx = process.argv.indexOf('--p')
const page = pIdx >= 0 ? String(process.argv[pIdx + 1]) : '1'
const OCR_TEXT = process.env.BW_D1_BLANK==='1'?'':page === '2' ? '第二分P画面文字BBB' : '第一分P画面文字AAA'
const SUMMARY = `[ocr] summary chars=${OCR_TEXT.length} loadFail=0 empty=${OCR_TEXT ? 0 : 1} total=1\n`

const FAKE = `
import { writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
// 最小合法 1x1 JPEG，只为让 jpgs() 数到帧；内容不被解码（OCR 已被 runSpawn 拦成假文字）。
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDT/wAALCAABAAEBAREA/8QAFAABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmAA//9k=', 'base64')
const pIdx = process.argv.indexOf('--p')
const page = pIdx >= 0 ? String(process.argv[pIdx + 1]) : '1'
const OCR_TEXT = ${JSON.stringify(OCR_TEXT)}
const SUMMARY = ${JSON.stringify(SUMMARY)}
const MODE=process.env.BW_D1_MODE||'normal'
export function runExecFileSync(_bin, args, _opts) {
  // 抽帧命令最后一个参数是 .jpg 输出（等间隔模式含 %02d pattern）。造真文件让 jpgs() 数到。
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
      if(MODE==='crash'){child.stderr.emit('data',Buffer.from('fixture OCR child failure'));child.emit('close',2,null);return}
      const text=MODE==='failed'?'':OCR_TEXT
      child.stdout.emit('data',Buffer.from(text))
      if(MODE==='partial')child.stderr.emit('data',Buffer.from('[ocr] summary chars='+text.length+' loadFail=1 empty=0 total=2\\n'))
      else if(MODE==='failed')child.stderr.emit('data',Buffer.from('[ocr] summary chars=0 loadFail=1 empty=0 total=1\\n'))
      else if(MODE!=='unknown')child.stderr.emit('data',Buffer.from(SUMMARY))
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
    // Exercise the real CLI catch path by severing the new domain at its import, not by fabricating a result.
    if(process.env.BW_D1_MODE==='disconnect' && url.endsWith('/lib/bv-ocr-command.mjs')){
      return {format:'module',shortCircuit:true,source:"export async function runDirectOcr(){throw Error('D OCR domain disconnected')} export async function runAttachedOcr(){throw Error('D OCR domain disconnected')}"}
    }
    if (url.includes('/lib/exec.mjs') || url.includes('\\\\lib\\\\exec.mjs')) {
      return { format: 'module', shortCircuit: true, source: FAKE }
    }
    return nextLoad(url, context)
  },
})
