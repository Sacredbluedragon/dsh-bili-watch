import {trimForModel as trimHost} from '../../lib/host-delivery.mjs'
/**
 * C600 取证夹具：search 的工具层落点必须是 <root>/_search/ 平铺，
 * 关键词不参与拼路径，其余命令（含 hot 的 _hot）落点不变。
 *
 * 被测的是 index.js 的**原样函数体**（真抠 searchResultDir / trimForModel，
 * 在桩环境真跑、真往临时目录写盘），不把源码当字符串找子串。
 * 把分流改回 videoDir 后，这里取到的 _search 目录会变空，主闸判据因此转红。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX = join(ROOT, 'index.js')
const src = (await import('node:fs')).readFileSync(IDX, 'utf8')

/** 取顶层函数的原样函数体（行首闭合括号为界），再编译自检。 */
function fnBody(name) {
  const lines = src.split('\n')
  const re = new RegExp(`^\\s*(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`)
  const start = lines.findIndex((l) => re.test(l) && !/^\s*(?:\/\/|\*)/.test(l))
  if (start < 0) throw new Error(`找不到 function ${name}`)
  let end = -1
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\}/.test(lines[i])) { end = i; break }
  }
  if (end < 0) throw new Error(`${name} 没有行首闭合括号`)
  const body = lines.slice(start, end + 1).join('\n')
  new Function(`return (${body})`)
  return body
}
function runOriginal(names, overrides) {
  const keys = Object.keys(overrides)
  const body = `${names.map(fnBody).join('\n')}\nreturn { ${names.join(', ')} }`
  return new Function(...keys, body)(...keys.map((k) => overrides[k]))
}

const out = {}
try {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c600-'))
  const root = join(tmp, 'cache')
  mkdirSync(root, { recursive: true })

  let seq = 0
  const videoStub = (bv) => {
    const d = join(root, String(bv).replace(/[^\w.-]/g, '_'))
    mkdirSync(d, { recursive: true })
    return d
  }
  const {persistHostOutput}=runOriginal(['searchResultDir','persistHostOutput'], {
    cacheDir: () => root,
    mkdirSync,
    join,
    videoDir: videoStub,
    writeFileSync,
    readTuning: () => ({ toolTextCap: 100, toolHead: 50 }),
    toolTextCap: () => 100,
    toolTextHead: () => 50,
    cutCp: (s, n) => String(s).slice(0, n),
    get TOOL_FILE_SEQ() { return seq },
    set TOOL_FILE_SEQ(v) { seq = v },
  })
  const trimForModel=(s,tag,bv,json,opts)=>trimHost(s,tag,bv,json,{full:false,head:null,format:undefined,tuning:{toolTextCap:100,toolHead:50},warnLines:undefined,...opts},persistHostOutput)
  const long = '相'.repeat(500)

  // 场景1：单个 search —— 落 _search/，文件名不带关键词
  trimForModel(long, 'search', 'DeepSeek 编程', false, {})
  const searchDir = join(root, '_search')
  // 目录不存在时不抛，让判据断在正确的行为断言上，而不是断在夹具异常上。
  const listDir = (d) => (existsSync(d) ? readdirSync(d) : [])
  out.searchDirExists = existsSync(searchDir)
  const s1 = listDir(searchDir)
  out.toolTxtInSearch = s1.filter((f) => f.endsWith('.tool.txt')).length
  out.keywordNotInName = !s1.some((f) => f.includes('DeepSeek') || f.includes('编程'))
  out.searchNameShape = s1[0] || ''

  // 场景2：两个不同关键词 —— 同一个 _search 目录平铺，不建子目录
  trimForModel(long, 'search', '关键词甲', false, {})
  trimForModel(long, 'search', '关键词乙', false, {})
  out.flatNoSubdir = out.searchDirExists && !listDir(searchDir).some((f) => {
    try { return statSync(join(searchDir, f)).isDirectory() } catch { return false }
  })
  const s2 = listDir(searchDir)
  out.searchTotal = s2.filter((f) => f.endsWith('.tool.txt')).length

  // 场景3：非 search 命令 —— 走 videoDir 桩，不进 _search
  trimForModel(long, 'text', 'BV1xx411c7mD', false, {})
  const textDir = videoStub('BV1xx411c7mD')
  out.textNotInSearch = !s2.some((f) => f.startsWith('text.'))
  out.textInVideoDir = readdirSync(textDir).filter((f) => f.endsWith('.tool.txt')).length

  // 场景4：hot —— 仍走 _hot，不进 _search
  trimForModel(long, 'hot', '_hot', false, {})
  const hotDir = videoStub('_hot')
  out.hotNotInSearch = !listDir(searchDir).some((f) => f.startsWith('hot.'))
  out.hotInOwnDir = readdirSync(hotDir).filter((f) => f.endsWith('.tool.txt')).length
} catch (e) {
  out.error = String((e && e.stack) || e)
}
process.stdout.write(`${JSON.stringify(out)}\n`)
