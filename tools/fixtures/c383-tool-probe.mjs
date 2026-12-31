import { toolParameters } from '../../lib/tool-schema.mjs'
/**
 * C383/C384/C385 取证：工具层 schema / execute 透传 / 三档截断。
 *   纪律同 c341-five-probes：被测的是**原样源码**（真抠函数体在桩环境真跑、真起 CLI），
 *   不是把源码当字符串找子串。结论交给 tools/verify.mjs 的三条判据。
 */
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Worker } from 'node:worker_threads'
import { trimForModel as trimHost } from '../../lib/host-delivery.mjs'
import { toolArgvs } from './host-entry-probe.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX = join(ROOT, 'index.js')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const PRELOAD = pathToFileURL(join(HERE, 'bili-mock-preload.mjs')).href
const BV = 'BV1c38200001'
const src = readFileSync(IDX, 'utf8')

// ── F：schema description / CLI 警告 / accepts ───────────────────────────
if(!/parameters:\s*toolParameters\(\)/.test(src))throw Error('actual registration no longer calls toolParameters')
const schema=toolParameters()
const descOf=key=>schema[key]?.description||''
const numInSchema='num' in schema
const paramsSrc = readFileSync(join(ROOT, 'lib', 'params.mjs'), 'utf8')
const acceptsM = /comments:\s*\{[\s\S]*?accepts:\s*\[([^\]]*)\]/.exec(paramsSrc)
const accepts = acceptsM ? acceptsM[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')) : []
const lookSrc = readFileSync(LOOK, 'utf8')
const warnText = lookSrc.slice(lookSrc.indexOf('const UNACCEPTED = unacceptedFlags'), lookSrc.indexOf('function crashDump'))

// 观察真实工具入口发给 CLI 的完整 argv，再用同一组 argv 真跑 CLI。
const [withNum, withoutNum] = await toolArgvs([
  { command:'comments',bv:BV,num:3,format:'json' },
  { command:'comments',bv:BV,format:'json' },
])

// ── G：用工具层拼出来的 argv 真跑 CLI（many 桩给 12 条顶层）────────────────
const tmp = mkdtempSync(join(tmpdir(), 'bw-c383-'))
const home = join(tmp, 'home'); const deps = join(tmp, 'deps'); const cache = join(tmp, 'cache')
for (const d of [home, deps, cache]) mkdirSync(d, { recursive: true })
const worker = new Worker(new URL('./c382-render-worker.mjs', import.meta.url), { workerData: { variant: 'many' } })
const port = await new Promise((resolve, reject) => { worker.once('message', (m) => resolve(m.port)); worker.once('error', reject) })
const env = { ...process.env }
for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME', 'BILI_WATCH_FFMPEG']) delete env[k]
Object.assign(env, { BW_MOCK_PORT: String(port), DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_CACHE: cache })
const runArgv = (argv) => {
  const r = spawnSync(process.execPath, ['--import', PRELOAD, LOOK, ...argv], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024,
  })
  let payload = null
  try { payload = JSON.parse((r.stdout || '').trim()) } catch {}
  return { status: r.status, items: Array.isArray(payload?.items) ? payload.items.length : -1, stdout: (r.stdout || '').slice(0, 200), stderr: (r.stderr || '').slice(0, 200) }
}
const numRun = runArgv(withNum)
const defaultRun = runArgv(withoutNum)
await worker.terminate()

// ── C385：trimForModel 三档，原样函数体在桩环境真跑 ──────────────────────
function fnBody(s, name) {
  const lines = s.split('\n')
  const re = new RegExp(`^\\s*(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`)
  const start = lines.findIndex((l) => re.test(l) && !/^\s*(?:\/\/|\*)/.test(l))
  if (start < 0) throw new Error(`找不到 function ${name}`)
  let end = -1
  for (let i = start + 1; i < lines.length; i++) if (/^\}/.test(lines[i])) { end = i; break }
  if (end < 0) throw new Error(`${name} 没有行首闭合括号`)
  const body = lines.slice(start, end + 1).join('\n')
  new Function(`return (${body})`)
  return body
}
function runOriginal(names, overrides, prelude = '') {
  const keys = Object.keys(overrides)
  const body = `${prelude}\n${names.map((n) => fnBody(src, n)).join('\n')}\nreturn { ${names.join(', ')} }`
  return new Function(...keys, body)(...keys.map((k) => overrides[k]))
}
const tierDir = join(tmp, 'tiers')
mkdirSync(tierDir, { recursive: true })
const { persistHostOutput } = runOriginal(['persistHostOutput'], {
  videoDir: () => tierDir,
  join, writeFileSync,
  readTuning: () => ({ toolTextCap: 100, toolHead: 50 }),
  toolTextCap: () => 100,
  toolTextHead: () => 50,
  cutCp: (s, n) => String(s).slice(0, n),
  TOOL_FILE_SEQ: 0,
})
const trimForModel=(s,tag,bv,json,opts)=>trimHost(s,tag,bv,json,{full:false,head:null,format:undefined,tuning:{toolTextCap:100,toolHead:50},warnLines:undefined,...opts},persistHostOutput)
const short = String(trimForModel('A'.repeat(50), 'out', BV, false, {}))
const textLong = String(trimForModel('B'.repeat(500), 'out', BV, false, {}))
const jsonLong = String(trimForModel('{"k":"' + 'C'.repeat(500) + '"}', 'out', BV, true, {}))
const fullLong = String(trimForModel('D'.repeat(500), 'out', BV, false, { full: true }))
const files = readdirSync(tierDir)
// capLine 保留原来“不得为 comments 单开 cap”的结构判据，但现在 normal 分支必须优先使用操作快照。
// 再用原函数、冲突的动态 fallback 与真实输入边界验证；noPersist 避免新增写盘，旧四个文件断言保持不动。
const capShape = /^\s*const cap = full \? 20000 : opts\.tuning\.toolTextCap;?\s*$/m.test(readFileSync(join(ROOT,'lib','host-delivery.mjs'),'utf8'))
const snap = Object.freeze({ toolTextCap: 600, toolHead: 80 })
const tagChecks = Object.fromEntries(['out', 'comments', 'text', 'hot'].map(tag => {
  const run = (n, more = {}) => trimForModel('S'.repeat(n), tag, BV, false,
    { noPersist: true, tuning: snap, ...more })
  const exceeds = run(601)
  const explicit = run(601, { head: 15 })
  const fullOver = run(20001, { full: true, head: 80 })
  return [tag, {
    exactCap: run(600) === 'S'.repeat(600),
    overCap: exceeds.startsWith('S'.repeat(80)) && !exceeds.startsWith('S'.repeat(81))
      && exceeds.length <= 600 && /只回了前 80 字/.test(exceeds),
    explicitHead: explicit.startsWith('S'.repeat(15)) && !explicit.startsWith('S'.repeat(16))
      && /只回了前 15 字/.test(explicit),
    fullBoundary: run(20000, { full: true }) === 'S'.repeat(20000)
      && fullOver.length < 20000 && /只回了前 80 字/.test(fullOver),
  }]
}))
const capLine = capShape && Object.values(tagChecks).every(c => Object.values(c).every(Boolean))
const helpAt = lookSrc.indexOf('const HELP = `')
const helpText = helpAt < 0 ? '' : lookSrc.slice(helpAt, helpAt + 9000)
const hasFullLine = /comments <BV或链接> \[条数\] \[--full\]/.test(helpText)
const twoLayer = /comments 的 --head/.test(helpText) && /仅宿主回复层（斜杠与工具）生效/.test(helpText) && /CLI comments 不生效/.test(helpText)
try { rmSync(tmp, { recursive: true, force: true }) } catch {}

process.stdout.write(JSON.stringify({
  schema: { numInSchema, headDesc: descOf('head'), fullDesc: descOf('full') },
  argv: { withNum, withoutNum, numRun, defaultRun },
  params: { accepts, hasFull: accepts.includes('full') },
  warnText,
  help: { hasFullLine, twoLayer },
  tiers: { short, textLong, jsonLong, fullLong, files, capLine, capShape, tagChecks },
}))
