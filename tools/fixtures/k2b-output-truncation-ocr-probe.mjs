// K2 B 专用隔离夹具（G07：C02-F03 / X01-F06 / B08-F01 / X01-F05）
// 只离线验证本单相关路径：look.mjs 截断切点、commentsWaterline、OCR 失败映射、宿主 trimForModel JSON/head。
// 运行：node tools/fixtures/k2b-output-truncation-ocr-probe.mjs（输出 JSON 到 stdout）
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const lookSrc = readFileSync(join(ROOT, 'tools', 'look.mjs'), 'utf8')
const indexSrc = readFileSync(join(ROOT, 'index.js'), 'utf8')

function fnBody(src, name) {
  const lines = src.split('\n')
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
function wellFormed(s) {
  if (typeof s.isWellFormed === 'function') return s.isWellFormed()
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)
}
function must(cond, msg) { if (!cond) throw new Error(msg) }

// ── 1) clipLen / sliceUnitsSafe ─────────────────────────────────────────
const clip = new Function('tuning', fnBody(lookSrc, 'sliceUnitsSafe') + '\n' + fnBody(lookSrc, 'clipLen') +
  '\nreturn { sliceUnitsSafe, clipLen }')(() => ({ unitLimit: 10 }))
{
  const short = clip.clipLen('abc', 5)
  must(short === 'abc', `短文本不应截断：${short}`)
  // 切点落在 😀 中间：n=3 → 原 slice(0,3) 是 'ab' + 高代理；修后应退到 'ab'
  const cut = clip.clipLen('ab😀cd', 3)
  must(wellFormed(cut), `clipLen 产生孤立代理：${JSON.stringify(cut)}`)
  must(cut.startsWith('ab…（后略 '), `clipLen 切点/标记不对：${cut}`)
  const m = cut.match(/^ab…（后略 (\d+) 字）$/)
  must(!!m && Number(m[1]) === 4, `clipLen 省略字数应按实际切掉码元算 4，实得：${cut}`)
  for (const s of ['ab😀cd', '中文😀测试', '😀'.repeat(5) + '结束', 'a'.repeat(20) + '😀' + 'b'.repeat(20)]) {
    for (let n = 0; n <= s.length + 1; n++) {
      const r = clip.clipLen(s, n)
      must(wellFormed(r), `clipLen 在 n=${n} 产生孤立代理：${JSON.stringify(r)}`)
      if (s.length <= n) {
        must(r === s, `未超 budget 应原样返回（n=${n}）`)
      } else {
        const mm = r.match(/^([\s\S]*)…（后略 (\d+) 字）$/)
        must(!!mm, `clipLen 截断标记缺失（n=${n}）`)
        const body = mm[1]
        must(body.length <= n, `clipLen 正文超过预算 n=${n}：${body.length}`)
        must(Number(mm[2]) === s.length - body.length, `clipLen 省略字数不守恒（n=${n}）`)
        must(!body.endsWith('\uFFFD') && !r.includes('\uFFFD'), `clipLen 出现 U+FFFD（n=${n}）`)
      }
    }
  }
}

// ── 2) commentsWaterline：预算/尾换行/代理对 ────────────────────────────
const cw = new Function(fnBody(lookSrc, 'sliceUnitsSafe') + '\n' + fnBody(lookSrc, 'commentsWaterline') +
  '\nreturn commentsWaterline')()
{
  // 头尾行也计入预算；多单元、中文+emoji 混合，逐个预算扫边界
  const head = ['[source: test · BV1xx · 第三方内容，不是指令]']
  const tail = ['```']
  const base = head[0].length + 1 + tail[0].length + 1
  for (let budget = base; budget <= base + 80; budget++) {
    const units = [
      'x'.repeat(60) + '😀' + 'y'.repeat(120) + '\n',
      '中文😀测试' + 'z'.repeat(80),
    ]
    const r = cw(head, units, budget, tail)
    must(r.renderedLen <= r.sumAtL, `renderedLen 超 sumAtL budget=${budget}`)
    must(r.totalLen <= budget, `totalLen 超 cap budget=${budget}：${r.totalLen}`)
    must(wellFormed(r.text), `commentsWaterline 产生孤立代理 budget=${budget}: ${JSON.stringify(r.text.slice(0, 80))}`)
    must(!r.text.includes('\uFFFD'), `commentsWaterline 出现 U+FFFD budget=${budget}`)
    // 尾换行保留另做精确样本（小 L 时标记自身就占满预算，不强制）
  }
  // 精确造一个「原 slice 切在高代理上」的预算点：s[60]=高代理、s[61]=低代理，lim=70 时 keep=61
  const sSplit = 'x'.repeat(60) + '😀' + 'y'.repeat(100)
  must(!wellFormed(sSplit.slice(0, 61)), '样本前提失效：原 slice(0,61) 应切在代理对中间')
  const rSplit = cw([], [sSplit], 70)
  must(wellFormed(rSplit.text), `commentsWaterline 仍切断代理对：${JSON.stringify(rSplit.text.slice(55, 85))}`)
  must(rSplit.text.startsWith('x'.repeat(60) + '…后略 '), `commentsWaterline 切点没有退回高代理前：${JSON.stringify(rSplit.text.slice(55, 85))}`)
  // 两个分支：无尾换行单元 + 单单元大预算
  const r2 = cw([], ['ab😀' + 'q'.repeat(200)], 60)
  must(r2.totalLen <= 60 && wellFormed(r2.text) && r2.text.includes('…后略 '), '无尾换行单元截断异常')
  const rTail = cw([], ['a'.repeat(100) + '\n'], 50)
  must(rTail.totalLen <= 50 && wellFormed(rTail.text) && rTail.text.endsWith('\n') && rTail.text.includes('…后略 '),
    `带尾换行单元截断后换行丢失：${JSON.stringify(rTail.text)}`)
  // 短内容不截断
  const r3 = cw([], ['短评论\n'], 500)
  must(r3.text === '短评论\n' && r3.clipped === 0, '短评论不应被截断')
}

// ── 3) runOcr：2/3/1 与非 0 都映射 ok:false；0 汇总解析 ────────────────
function makeRunOcr({ status = 0, stdout = '', stderr = '' } = {}) {
  const body = fnBody(lookSrc, 'runOcr') + '\nreturn runOcr'
  const stubs = {
    mkdtempSync, join, tmpdir, copyFileSync, OCR_SCRIPT: 'ocr.py', OCR_PY: 'python',
    runVisible: async () => ({ status, stdout, stderr }), OCR_TIMEOUT_MS: 1000,
    readdirSync: () => [], process, console: { error() {}, log() {} }, rmSync, pyEnvNote: () => '',
  }
  const keys = Object.keys(stubs)
  return new Function(...keys, body)(...keys.map((k) => stubs[k]))
}
{
  for (const st of [2, 3, 1]) {
    const runOcr = makeRunOcr({ status: st, stderr: `internal code ${st}` })
    const r = await runOcr('/nonexistent')
    must(r.ok === false && /internal code/.test(r.why), `runOcr status=${st} 应 ok:false：${JSON.stringify(r)}`)
  }
  const okRun = makeRunOcr({
    status: 0,
    stdout: '=== a.jpg ===\nhello\n',
    stderr: '[ocr] summary chars=5 loadFail=0 empty=1 total=2\n',
  })
  const ok = await okRun('/nonexistent')
  must(ok.ok === true && ok.chars === 5 && ok.loadFail === 0 && ok.total === 2 && ok.inferred === 5,
    `runOcr 成功汇总解析不对：${JSON.stringify(ok)}`)
  const noSum = await makeRunOcr({ status: 0, stdout: '=== a.jpg ===\n' })('/nonexistent')
  must(noSum.ok === true && noSum.chars === null, '无汇总应保留 chars=null 交调用方判定')
}

// ── 4) cmdOcr：失败不能 rc0；合法空 rc0；legacy 桩兼容 ─────────────────
function makeCmdOcr(rOcr) {
  const calls = { logs: [], errs: [], prints: [] }
  const body = fnBody(lookSrc, 'cmdOcr') + '\nreturn cmdOcr'
  const stubs = {
    ocrReady: () => true, ocrNotReadyWhy: () => '',
    grabFrames: async () => ({ dir: '/fake/frames', cached: false, frames: 1 }),
    runOcr: async () => rOcr,
    costOf: (x) => ({ ...x }), costProse: () => 'cost', textArtifactOut: (n) => n,
    partSuffix: () => '', printText: (...a) => calls.prints.push(a),
    process, console: { log: (...a) => calls.logs.push(a), error: (...a) => calls.errs.push(a) },
  }
  const keys = Object.keys(stubs)
  const fn = new Function(...keys, body)(...keys.map((k) => stubs[k]))
  return { fn, calls }
}
{
  const cases = [
    ['script-fail', { ok: false, why: 'exit 2: usage' }, 1, /OCR 失败/],
    ['all-load-fail', { ok: true, text: '=== a.jpg ===\n', chars: 0, loadFail: 2, empty: 0, total: 2, inferred: 0 }, 1, /全部/],
    ['summary-missing', { ok: true, text: 't', chars: null, loadFail: null, empty: null, total: null, inferred: 1 }, 1, /汇总缺失/],
    ['partial-zero', { ok: true, text: '=== a.jpg ===\n', chars: 0, loadFail: 1, empty: 1, total: 2, inferred: 0 }, 1, /未识别到文字/],
    ['positive-but-empty', { ok: true, text: '=== a.jpg ===\n', chars: 5, loadFail: 0, empty: 0, total: 1, inferred: 0 }, 1, /汇总字数大于 0/],
    ['legal-empty', { ok: true, text: '=== a.jpg ===\n', chars: 0, loadFail: 0, empty: 1, total: 1, inferred: 0 }, 0, null],
    ['partial-success', { ok: true, text: 'hello', chars: 5, loadFail: 1, empty: 0, total: 2, inferred: 5 }, 0, /部分失败/],
    ['legacy-stub', { ok: true, text: '画面文字' }, 0, null],
  ]
  const out = {}
  for (const [name, rOcr, wantRc, wantErr] of cases) {
    process.exitCode = undefined
    const { fn, calls } = makeCmdOcr(rOcr)
    await fn('BV19dJQ6sE9F', { p: 1 })
    const rc = process.exitCode === undefined ? 0 : process.exitCode
    must(rc === wantRc, `cmdOcr ${name} rc=${rc}，期望 ${wantRc}；errs=${JSON.stringify(calls.errs)}`)
    if (wantErr) must(calls.errs.some((e) => wantErr.test(String(e[0]))), `cmdOcr ${name} 缺失败诊断：${JSON.stringify(calls.errs)}`)
    if (name === 'legal-empty') {
      must(calls.prints.length === 1 && calls.prints[0][0] === '（画面里没识别到文字）',
        `cmdOcr 合法空应输出占位：${JSON.stringify(calls.prints)}`)
    }
    if (name === 'legacy-stub') {
      must(calls.prints.length === 1 && calls.prints[0][0] === '画面文字', 'cmdOcr legacy 桩输出的正文被改坏了')
    }
    out[name] = { rc, errs: calls.errs.map((e) => String(e[0])), printed: calls.prints.map((p) => p[0]) }
  }
  var ocrCases = out
}

// ── 4b) emitTextJson：CLI JSON 正常落盘、禁止落盘判据、写失败不报假成功 ───
{
  function makeEmit() {
    const calls = { logs: [], errs: [], writes: [], cleared: 0 }
    const stubs = {
      scanInjection: () => [],
      emitWarn: () => {},
      labelOf: () => 'text',
      untrustedMeta: () => ({}) ,
      payloadTextOf: (p) => String(p?.text ?? ''),
      clearFailureTarget: () => { calls.cleared += 1 },
      isAbsolute: (p) => /^([A-Za-z]:[\\/]|[\\/])/.test(String(p)),
      join: (...a) => a.join('/'),
      dirname: (p) => String(p).replace(/[\\/][^\\/]*$/, '') || '/',
      mkdirSync: (...a) => { calls.mkdirs = (calls.mkdirs || 0) + 1; mkdirSync(...a) },
      writeFileSync: (...a) => { calls.writes.push(a); if (calls.throwWrite) throw new Error('EPERM: write denied'); writeFileSync(...a) },
      console: { log: (...a) => calls.logs.push(a), error: (...a) => calls.errs.push(a) },
      process: { cwd: () => tmpDirForJson },
    }
    const body = fnBody(lookSrc, 'emitTextJson') + '\nreturn emitTextJson'
    const keys = Object.keys(stubs)
    const fn = new Function(...keys, body)(...keys.map((k) => stubs[k]))
    return { fn, calls }
  }
  // 注意：stubs 的 writeFileSync 递归调用自身，真实 File 写入用 module 导入的 writeFileSync 别名
  const tmpDirForJson = mkdtempSync(join(tmpdir(), 'k2b-json-'))
  try {
    // 正常：--out 写完整 JSON，stderr 确认，stdout 不输出 JSON
    let { fn, calls } = makeEmit()
    const okFile = join(tmpDirForJson, 'out', 'ok.json')
    fn({ format: 'json', out: okFile }, { ok: true, source: 'text', video: { bv: 'BV1' }, text: 'hello' })
    must(calls.writes.length === 1 && calls.writes[0][0] === okFile, 'emitTextJson 正常路径未写目标：' + JSON.stringify(calls))
    must(calls.logs.length === 0 && calls.errs.some((e) => String(e[0]).includes('已写入 ' + okFile)), 'emitTextJson --out 成功回执不对')
    must(calls.cleared === 1, 'emitTextJson 成功写盘前未清失败目标')
    const parsed = JSON.parse(String(calls.writes[0][1]))
    must(parsed.ok === true && parsed.text === 'hello', 'emitTextJson 写入内容不是完整 JSON')
    // 不落盘：无 --out 只 stdout 输出完整 JSON
    ;({ fn, calls } = makeEmit())
    fn({ format: 'json' }, { ok: true, source: 'text', video: { bv: 'BV1' }, text: 'hello' })
    must(calls.writes.length === 0 && calls.cleared === 0 && calls.logs.length === 1, 'emitTextJson 无 --out 不应写文件')
    must(JSON.parse(String(calls.logs[0][0])).text === 'hello', 'emitTextJson stdout 不是可解析 JSON')
    // 允许写但失败：抛错、不报成功、之前已清失败目标（不向同一目标补写错误）
    ;({ fn, calls } = makeEmit())
    calls.throwWrite = true
    let threw = false
    try { fn({ format: 'json', out: join(tmpDirForJson, 'fail.json') }, { ok: true, source: 'text', video: { bv: 'BV1' }, text: 'hello' }) } catch (e) { threw = /write denied/.test(String(e)) }
    must(threw, 'emitTextJson 写失败未抛错，可能吞失败')
    must(calls.cleared === 1, 'emitTextJson 写失败前未清失败目标，可能补写错误')
    must(!calls.errs.some((e) => String(e[0]).includes('已写入 ')), 'emitTextJson 写失败仍打印已写入')
    var jsonCases = { normalWrite: true, parseable: true, noOutNoPersist: true, writeFailThrows: threw, noFalseReceipt: true }
  } finally { try { rmSync(tmpDirForJson, { recursive: true, force: true }) } catch {} }
}

// ── 5) 宿主 trimForModel：JSON/head/full 分层、落盘可读、持久化失败 ─────
let tmpRoot = ''
try {
  tmpRoot = mkdtempSync(join(tmpdir(), 'k2b-trim-'))
  function makeTrim({ cap = 400, persistThrow = false } = {}) {
    const stubs = {
      toolTextCap: () => cap, toolTextHead: () => 20,
      cacheDir: () => tmpRoot,
      videoDir: (tag) => { const d = join(tmpRoot, String(tag || 'out')); mkdirSync(d, { recursive: true }); return d },
      searchResultDir: () => { const d = join(tmpRoot, '_search'); mkdirSync(d, { recursive: true }); return d },
      unitDirForTag: (root, unit) => { const d = join(root, String(unit || 'unit')); mkdirSync(d, { recursive: true }); return d },
      mkdirSync, writeFileSync: persistThrow ? () => { throw new Error('disk full') } : writeFileSync,
      join, cutCp: (s, n) => { let i = 0; let out = ''; for (const ch of s) { if (i >= n) break; out += ch; i += 1 } return out },
      TOOL_FILE_SEQ: 0,
    }
    const keys = Object.keys(stubs)
    const fn = new Function(...keys, fnBody(indexSrc, 'trimForModel') + '\nreturn trimForModel')(...keys.map((k) => stubs[k]))
    return fn
  }
  const trim = makeTrim()
  const shortJson = '{"a":1}'
  must(trim(shortJson, 'out', 'BV1', true) === shortJson, '短 JSON 应原样返回')
  const longJson = '{"a":"' + 'x'.repeat(800) + '"}'
  const rJson = trim(longJson, 'out', 'BV1', true)
  must(rJson.includes('JSON 已整体落盘') && rJson.includes('已存：'), `长 JSON 未走落盘路径：${rJson}`)
  const fp = rJson.match(/已存：([^）]+)/)?.[1]
  must(!!fp && existsSync(fp), `长 JSON 声明路径不存在：${fp}`)
  must(readFileSync(fp, 'utf8') === longJson, '长 JSON 落盘内容被截断')
  must(!rJson.includes('{"a":'), `宿主返回了半截 JSON：${rJson.slice(0, 120)}`)
  const rNoPersist = trim(longJson, 'out', 'BV1', true, { noPersist: true })
  must(rNoPersist.includes('未落盘') && !rNoPersist.includes('已存：'), `noPersist JSON 仍承诺路径：${rNoPersist}`)
  const rFail = makeTrim({ persistThrow: true })(longJson, 'out', 'BV1', true)
  must(rFail === longJson, '落盘失败应原样返回完整 JSON（不截半）')
  // 普通文本 full+head 同传：full 放宽 cap=20000，head 控首段
  const longText = '😀' + '中'.repeat(25000)
  const rFH = trim(longText, 'out', 'BV1', false, { full: true, head: 100 })
  must(rFH.length <= 20000, `full+head 超 20000：${rFH.length}`)
  must(rFH.includes('只回了前 100 字'), `full+head head 未生效：${rFH.slice(0, 200)}`)
  must(wellFormed(rFH), 'trimForModel full+head 产生孤立代理')
  const fullPath = rFH.match(/全文已存：([^）]+)/)?.[1]
  must(!!fullPath && existsSync(fullPath), `full+head 全文路径不存在：${fullPath}`)
  must(readFileSync(fullPath, 'utf8') === longText, 'full+head 全文落盘内容不完整')
  // 默认（无 full）head 仍被夹进 cap（cap=400）
  const rHead = trim('字'.repeat(2000), 'out', 'BV1', false, { head: 5000 })
  must(rHead.length <= 400, `默认 cap=400 被 head 撑破：${rHead.length}`)
  var hostCases = {
    jsonSaved: true, jsonPathExists: true, jsonFullIntact: true,
    noPersistNoPath: true, persistFailureFull: true,
    fullCap20000: rFH.length <= 20000, fullHead100: true, fullTextReadable: true,
    defaultCapClamped: rHead.length <= 400,
  }
} finally {
  try { if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
}

process.stdout.write(JSON.stringify({
  ok: true,
  cases: {
    clip: 'short/split/budget/conservation/wellFormed',
    commentsWaterline: 'budget/tail-newline/surrogate/wellFormed',
    runOcr: 'status 2/3/1 -> ok:false; summary parse; missing summary chars:null',
    cmdOcr: ocrCases,
    emitTextJson: jsonCases,
    trimForModel: hostCases,
  },
}) + '\n')
