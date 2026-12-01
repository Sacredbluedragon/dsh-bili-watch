// C547（E04-02）：多 P 默认产物按分 P 命名——同一 BV 的 P1/P2 三种产物并存不覆盖。
// 纪律：命名规则从产品 printText 函数体真跑得出（vm 抠真源码），夹具不另写一份 -pN 正则；
//   keys.mjs 归属用真 lib 函数验，不抄常量。显式 --out/textOut 遵守原契约。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { PROVEN_NAME_RE } from '../../lib/keys.mjs'
import { textJsonPath, textJsonPayload, textJsonLine } from '../../lib/text-json.mjs'
// E04-02 二次返修：printText 函数体现在调 partSuffix；注入产品真函数（单一来源，夹具不另写规则）。
import { partSuffix } from '../../lib/text-naming.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(root, 'tools', 'look.mjs'), 'utf8')
const BV = 'BVE04p000001'
const P1 = '[00:00] 第一分P独有AAA\n[00:03] 第一分P第二句AAA'
const P2 = '[00:00] 第二分P独有BBB\n[00:03] 第二分P第二句BBB'

// 从产品真源码抠 printText 函数体——文件名规则由它真跑产生，不在夹具里拼。
const mark = "function printText(text, opts, bv, kind = 'text'"
const st = src.indexOf(mark)
const en = st >= 0 ? src.indexOf('\n}\n', st) : -1
const body = st >= 0 && en > st ? src.slice(st, en + 2) : ''

function runPart(text, part, kind = 'sub', opts = {}) {
  const store = { files: {}, logs: [], errors: [], jsonCalls: [] }
  const tag = `[source:${kind}:${BV}]`
  const sandbox = {
    console: { log: (...a) => store.logs.push(a.map(String).join(' ')), error: (...a) => store.errors.push(a.map(String).join(' ')) },
    process: { pid: 4242, exitCode: 0, stdout: { write: (s) => store.logs.push(String(s)) } },
    text, opts, bv: BV, kind, part, store, partSuffix,
    videoDir: () => '<TMP>/vid',
    join: (...a) => a.join('/'),
    dirname: (p) => p.slice(0, p.lastIndexOf('/')),
    mkdirSync: () => {},
    writeFileSync: (p, s) => { store.files[p] = String(s) },
    renameSync: (from, to) => { store.files[to] = store.files[from]; delete store.files[from] },
    readFileSync: (p) => store.files[p] ?? '',
    writeMeta: () => {},
    scanInjection: () => [], emitWarn: () => {}, labelOf: (k) => k,
    sourceTagFor: () => tag, FENCE: '```',
    fencedDisplay: (s) => s, cutCp: (s, n) => String(s).slice(0, n), decorateData: (s) => s,
    tuning: () => ({ textLimit: 100000, textBrief: 400 }),
    textJsonPayload, textJsonLine,
    writeTextJson: (txt, payload) => {
      store.jsonCalls.push({ txt, payload })
      const p = textJsonPath(txt)
      store.files[p] = JSON.stringify(payload, null, 2) + '\n'
      return p
    },
  }
  let error = ''
  if (body) {
    const code = `let TMP_SEQ = 0\n${body}\n;printText(text, opts, bv, kind, part)`
    try { vm.runInNewContext(code, sandbox, { timeout: 3000 }) } catch (e) { error = String(e.message || e) }
  }
  const files = {}
  for (const p of Object.keys(store.files)) files[p.split('/').pop()] = store.files[p]
  return { error, files, logs: store.logs, jsonCalls: store.jsonCalls, names: Object.keys(files).sort() }
}

const r1 = runPart(P1, 1)
const r2 = runPart(P2, 2)
const r2b = runPart(P2, 2, 'sub', { textOut: '<CUSTOM>/my-out.txt' })
// 用真 keys.mjs 函数判归属，不抄常量
const claim = (n) => PROVEN_NAME_RE.test(n)
const uniq = (arr) => new Set(arr).size === arr.length

console.log(JSON.stringify({
  bodyFound: body.length > 1000,
  r1: { error: r1.error, names: r1.names, files: r1.files },
  r2: { error: r2.error, names: r2.names, files: r2.files },
  r2b: { error: r2b.error, names: r2b.names, hasCustom: !!r2b.files['my-out.txt'] },
  claim: {
    p1txt: claim('sub.txt'), p2txt: claim('sub-p2.txt'), p2wrap: claim('sub-p2.wrapped.txt'), p2json: claim('sub-p2.json'),
    notes: claim('notes.txt'), subnotes: claim('sub-notes.txt'), p1dash: claim('sub-p1.txt'), p2notes: claim('sub-p2-notes.txt'),
    // 1700 退回：旧写法 -p[2-9]\d* 首位锁 2-9，漏认 P10 以上。补 P10/P19/P100/P1000 认领
    //   与 p0/p1/p02 负例，只测命名与认领这一层（不真跑 P10 的 sub 命令）。
    p10txt: claim('sub-p10.txt'), p10wrap: claim('sub-p10.wrapped.txt'), p10json: claim('sub-p10.json'),
    p19txt: claim('sub-p19.txt'), p100txt: claim('sub-p100.txt'), p1000txt: claim('sub-p1000.txt'),
    p0dash: claim('sub-p0.txt'), p02dash: claim('sub-p02.txt'),
  },
  uniq,
}))
