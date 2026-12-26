// C540：#18 Schannel 文本诊断漏读——真跑 download() 拿 hint，不许只读源码。
// 用 vm 抠工作树 fetch-deps.mjs 的 download() 函数体原样执行，喂受控 runLogged 返回值。
// 三现场：① 本次增量 outLog 含 Schannel 文本且 r.err 空 → 必须命中；
//         ② 普通错误、增量无该词但整份日志有历史残留 → 不得误判；
//         ③ 真退出码 35 → 保留原提示。
// 另给「改前源码」（60fca8a 原始）跑同三现场，坐实①改前必红。
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import vm from 'node:vm'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { sanitizeLogLine } from '../../lib/diag.mjs'

const HERE = import.meta.dirname
const ROOT = join(HERE, '..', '..')
const SRC = join(ROOT, 'scripts', 'fetch-deps.mjs')
const tmp = mkdtempSync(join(tmpdir(), 'bw-c540-'))
const SHA = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const sliceFn = (src, header) => {
  const a = src.indexOf(header)
  if (a < 0) throw new Error('找不到函数头：' + header)
  const open = src.indexOf('{', a)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(a, i + 1)
  }
  throw new Error('函数体没闭合：' + header)
}

const SC = 'curl: (60) schannel: SEC_E_NO_CREDENTIALS'
const scenes = {
  s1: { code: 6, err: '', outLog: `${SC}\nmore detail`, wholeLogHasSchannel: true },
  s2: { code: 7, err: '', outLog: 'curl: (7) Failed to connect to example.invalid', wholeLogHasSchannel: true },
  s3: { code: 35, err: '', outLog: '', wholeLogHasSchannel: false },
}
async function runDownload(srcPath, scene) {
  const src = readFileSync(srcPath, 'utf8')
  const asyncSig = "async function download(url, out, label, depId = '') {"
  const body = sliceFn(src, src.includes(asyncSig) ? asyncSig : "function download(url, out, label, depId = '') {")
  const logs = []
  const ctx = {
    process: { pid: 4242, env: {} },
    DRY: false, PROXY: '', PROXY_SAFE: '', VERIFY_HASH: false,
    url: 'https://example.invalid/file.bin', out: join(tmp, 'fake.bin'), label: 'fake', depId: '',
    existsSync: () => false, rmSync: () => {}, writePartState: () => {},
    log: (s) => logs.push(String(s)),
    console: { log: (s) => logs.push('LOG ' + String(s)), error: (s) => logs.push('ERR ' + String(s)) },
    sanitizeLogLine,
    curlBin: () => 'C:\\Windows\\System32\\curl.exe', curlBase: () => [],
    runLogged: () => ({ code: scene.code, out: '', err: scene.err, outLog: scene.outLog, error: null }),
    wholeLog: scene.wholeLogHasSchannel ? SC : '',
  }
  await vm.runInNewContext(body + `
    globalThis.__hint = null;
    (async () => { try { await download(url, out, label, depId) } catch (e) { globalThis.__hint = e.message } })()
  `, ctx, { timeout: 5000 })
  return { code: scene.code, err: scene.err, outLog: scene.outLog, wholeLogHasSchannel: scene.wholeLogHasSchannel, hint: ctx.__hint }
}

const HINT = '本机 curl 这一路不可用'
const RESULT35 = 'curl 退出码 35'
const out = { fatal: null, shaAfter: SHA(SRC), scenes: {}, before: {} }
try {
  const beforeSrc = join(tmp, 'fetch-deps-60fca8a.mjs')
  writeFileSync(beforeSrc, execFileSync('git', ['show', '60fca8a:scripts/fetch-deps.mjs'], { cwd: ROOT, maxBuffer: 16 * 1024 * 1024 }))
  out.shaBefore = SHA(beforeSrc)
  for (const [name, scene] of Object.entries(scenes)) {
    const a = await runDownload(SRC, scene)
    const b = await runDownload(beforeSrc, scene)
    out.scenes[name] = {
      after: { ...a, hitSchannel: String(a.hint || '').includes(HINT), has35: String(a.hint || '').includes(RESULT35) },
      before: { ...b, hitSchannel: String(b.hint || '').includes(HINT), has35: String(b.hint || '').includes(RESULT35) },
    }
  }
} catch (e) {
  out.fatal = String(e && e.stack || e)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
console.log('C540_JSON=' + JSON.stringify(out))
