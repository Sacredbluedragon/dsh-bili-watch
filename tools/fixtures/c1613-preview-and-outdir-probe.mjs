// 20261213 判据夹具：substrip --dry-run 拒绝 + 单文件产物命令 --out 目录形态提示。
//
// 全部走真 CLI（tools/look.mjs），用 bili-mock-preload 把 B 站请求改写到本地 mock，
// 这样「早拒绝」可以由「请求计数为零 / 产物为零」证明，而不是靠读源码猜。
//
// 输出一份 JSON 给 verify.mjs 断言。
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')
const LOOK = join(REPO, 'tools', 'look.mjs')
const PRELOAD = pathToFileURL(join(HERE, 'bili-mock-preload.mjs')).href

// 计数守卫（CJS）：把 fetch **和 node:https / node:http 的 request/get** 都计数。
//   只包 fetch 是不够的 —— b23.tv 短链展开在 tools/look.mjs 里走的是
//   `const { request } = await import('node:https')`，那条路完全绕过 globalThis.fetch。
//   实测：只数 fetch 时，「把目录闸挪到 resolveSource 之后」这种真回归会被判成 PASS（fetch=0），
//   而同一时刻 https=3 —— 判据验错了通道，就是纸老虎。
const GUARD_SRC = `
const fs = require('node:fs')
const c = { fetch: 0, https: 0, http: 0 }
const rf = globalThis.fetch
globalThis.fetch = function (...a) { c.fetch++; return rf.apply(this, a) }
for (const mod of ['node:https', 'node:http']) {
  const key = mod.slice(5)
  const m = require(mod)
  for (const fn of ['request', 'get']) {
    const orig = m[fn]
    if (typeof orig !== 'function') continue
    m[fn] = function (...a) { c[key]++; return orig.apply(this, a) }
  }
}
process.on('exit', () => {
  try { fs.writeFileSync(process.env.NG_OUT, JSON.stringify(c)) } catch {}
})
`

const box = mkdtempSync(join(tmpdir(), 'bw-c1613-'))
const guardFile = join(box, 'guard.cjs')
writeFileSync(guardFile, GUARD_SRC)

const cache = join(box, 'cache', 'bw-c1613-root')
mkdirSync(cache, { recursive: true })
writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))

const env = { ...process.env }
for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'BILI_WATCH_FFMPEG', 'BILI_WATCH_OUT']) delete env[k]
Object.assign(env, {
  BILI_WATCH_CACHE: cache,
  BILI_WATCH_DEPS: join(box, 'deps'),
  DSH_HOME: join(box, 'home'),
  TMPDIR: join(box, 'tmp'), TEMP: join(box, 'tmp'), TMP: join(box, 'tmp'),
})
for (const d of [env.TMPDIR, env.BILI_WATCH_DEPS, env.DSH_HOME]) mkdirSync(d, { recursive: true })

const BV = 'BV1mock00001'
let seq = 0
const run = (args, extraEnv = {}) => {
  const ngOut = join(box, `ng-${++seq}.txt`)
  // __cwd 是本夹具的私有键（换 cwd 用），不能当成环境变量漏给子进程
  const { __cwd, ...envExtra } = extraEnv
  const r = spawnSync(process.execPath, [
    '--import', PRELOAD, '--import', pathToFileURL(guardFile).href, LOOK, ...args,
  ], {
    encoding: 'utf8', timeout: 120000,
    cwd: __cwd || undefined,
    env: { ...env, BW_MOCK_PORT: process.env.BW_MOCK_PORT || '', NG_OUT: ngOut, ...envExtra },
  })
  let net = null
  try {
    const j = JSON.parse(readFileSync(ngOut, 'utf8'))
    net = Number(j.fetch || 0) + Number(j.https || 0) + Number(j.http || 0)
  } catch {}
  // 只回传判定要用的最小面：完整 HELP / 长散文会把 verify 的失败摘要淹掉。
  const out = `${r.stdout || ''}${r.stderr || ''}`
  return {
    rc: r.status,
    net,
    firstLine: (r.stdout || out).split('\n')[0] || '',
    errLine: (r.stderr || '').split('\n')[0] || '',
    hasDryRunWord: /--dry-run/.test(out),
    hasHelpWord: /用法:/.test(r.stdout || ''),
    hasFileNameHint: /请把文件名一起写上/.test(out),
    hasNotAcceptWarn: /本命令不接受 --dry-run/.test(out),
    hasSysDirWord: /不能指向系统目录/.test(out),
    // 1946：拼图产物后缀闸的专属文案，用来把「后缀被拒」和「目录形态被拒」分开
    hasPicExtHint: /产物必须是图片|可用后缀/.test(out),
    stdoutBytes: (r.stdout || '').length,
  }
}

const existingDir = join(box, 'existingdir')
mkdirSync(existingDir, { recursive: true })
const tailSlash = join(box, 'newdir') + '/'

const out = {}
// ① substrip --dry-run：必须 rc=2、点名 --dry-run、零联网
out.substripDryRun = run(['substrip', BV, '--dry-run'])
out.substripDryRunEq1 = run(['substrip', BV, '--dry-run=1'])
out.substripDryRunShortLink = run(['substrip', 'https://b23.tv/abcdefg', '--dry-run'])
// ② 反例：--dry-run=0 是「明确不要预演」，必须放行（会真的往下跑）
out.substripDryRunOff = run(['substrip', BV, '--dry-run=0'])
// ③ --help 优先于拒绝
out.substripDryRunHelp = run(['substrip', BV, '--dry-run', '--help'])
// ④ sheet 的 --dry-run 仍正常（不受这条闸影响）
out.sheetDryRun = run(['sheet', BV, '--dry-run', '--dur', '60'])
// ⑤ 单文件产物命令 --out 给已存在目录 → rc=2 且点名文件名
out.sheetOutExistingDir = run(['sheet', BV, '--out', existingDir])
out.ocrOutExistingDir = run(['ocr', BV, '--out', existingDir])
out.substripOutExistingDir = run(['substrip', BV, '--out', existingDir])
// ⑥ 未存在但带尾分隔符 → 同样拒绝
out.sheetOutTailSlash = run(['sheet', BV, '--out', tailSlash])
// ⑦ 1946 口径变更：无扩展名**不再放行**。
//    原断言是「不存在且无尾分隔符的无扩展名文件 → 放行」，理由是「不因目录形态这道闸被拦」。
//    但 1946 实测：sheet --out 无后缀时 ffmpeg 自己失败（rc=1），失败回执随后把 JSON 写进
//    用户点名的那个路径，原有文件被毁（rejectedPreserved=false）。放行等于允许毁文件。
//    现在由「拼图产物必须是图片」那道闸在启动 ffmpeg 前拒绝（rc=2），
//    这里验的是「拒绝理由说的是后缀、不是目录」，两道闸没串。
out.sheetOutPlainFile = run(['sheet', BV, '--dry-run', '--dur', '60', '--out', join(box, 'plainfile')])
// ⑧ frames 的 --out 是目录，不该被这条闸拦
out.framesOutExistingDir = run(['frames', BV, '--out', existingDir])
// ⑨ 已存在目录 + --help：帮助优先，不报用法错
out.sheetOutDirHelp = run(['sheet', BV, '--out', existingDir, '--help'])
// ⑩ json / md 模式下被这条闸拒绝时，stdout 不能是零字节（X-18：json 模式必须有输出）。
//    这条最容易被忽略：写盘那一步对着目录抛 EISDIR，被最外层 catch 吞掉 → 用户看到 rc=2 却什么都没有。
out.sheetOutDirJson = run(['sheet', BV, '--format', 'json', '--out', existingDir])
out.ocrOutDirMd = run(['ocr', BV, '--format', 'md', '--out', existingDir])
// ⑪ 短链 + 目录形态：b23.tv 展开是本命令最早的联网点，拒绝必须挡在它前面。
//    这条闸最初放在 resolveSource 之后，实测先联网 3 次才报路径错——「写错个参数，先打三次网络」。
out.sheetOutDirShortLink = run(['sheet', 'https://b23.tv/abcdefg', '--out', existingDir])
out.sheetOutTailSlashShortLink = run(['sheet', 'https://b23.tv/abcdefg', '--out', tailSlash])
// ⑫ 系统目录仍报原话，不被文件名提示顶掉
out.sheetOutSysDir = run(['sheet', BV, '--out', 'C:/Windows/Temp'])

// ⑭ 尚未存在的目录形态 + json/md：这一组是 1316 报的那处漏项。
//    Astra 的原话形态是「全新隔离 cwd 下 `--out missing/`」：rc=2、stdout=0，
//    却生成一个 435 字节的普通文件 `missing`（Win32 把尾斜杠吃掉），
//    `nested/dir/` 还会顺手把父目录建出来。所以这一组必须换到干净的 cwd 里跑，
//    跑完直接盘点该目录——只有空目录才算真的「零落盘」。
const cleanCwd = join(box, 'clean-cwd')
mkdirSync(cleanCwd, { recursive: true })
const runInClean = (args) => run(args, { __cwd: cleanCwd })
const dirState = (d) => { try { return readdirSync(d) } catch { return null } }
const freshSub = (name) => { rmSync(join(cleanCwd, name), { recursive: true, force: true }) }

freshSub('missing')
out.missingDirJson = runInClean(['sheet', BV, '--format', 'json', '--out', 'missing/'])
out.missingDirJsonEntries = dirState(cleanCwd)
freshSub('folder')
out.missingDirMd = runInClean(['ocr', BV, '--format', 'md', '--out', 'folder/'])
out.missingDirMdEntries = dirState(cleanCwd)
freshSub('nested')
out.missingNestedJson = runInClean(['sheet', BV, '--format', 'json', '--out', 'nested/dir/'])
out.missingNestedEntries = dirState(cleanCwd)
freshSub('sub')
out.missingSubstripJson = runInClean(['substrip', BV, '--format', 'json', '--out', 'sub/'])
out.missingSubstripEntries = dirState(cleanCwd)
// 反例：合法文件落点照常写（不清目录，验「该写的还是写」）
//   放在最后跑，前面那些「cwd 必须为空」的断言才不会被它污染。
//   1946：`ok.json` 对 sheet 不再是合法落点（拼图产物必须是图片），改用 ok.jpg；
//   同时补一条「非图片后缀被拒且原文件不动」的哨兵，两条一起看才说明白
//   「拒绝的是后缀，不是写盘能力」。
const runLegalLast = () => {
  freshSub('ok.jpg')
  freshSub('ok.json')
  // 哨兵：先放一个有内容的 ok.json，验证被拒后它一个字节都没变
  writeFileSync(join(cleanCwd, 'ok.json'), 'KEEP-ORIGINAL')
  const before = readFileSync(join(cleanCwd, 'ok.json'), 'utf8')
  out.legalFileJson = runInClean(['sheet', BV, '--format', 'json', '--out', 'ok.json'])
  out.legalFileJsonSentinel = readFileSync(join(cleanCwd, 'ok.json'), 'utf8') === before
  out.legalFileEntries = dirState(cleanCwd)
  // 真·合法落点：.jpg 照常写
  out.legalPicJson = runInClean(['sheet', BV, '--format', 'json', '--dry-run', '--dur', '60', '--out', 'ok.jpg'])
}

// ⑮ sub 不在 SINGLE_FILE_OUT_COMMANDS 里，走不到目录形态那道闸 ——
//    它只经过 emitFailureJson 自己的兜底判断。这一组才验得到兜底真的在起作用。
//    （sheet/ocr/substrip 的三条用例验不到：闸在 resolveSource 之前就 return 了。）
//    先清掉上面那条合法落点留下的 ok.json，否则「cwd 为空」的断言会误红。
freshSub('subout')
out.subMissingDirJson = runInClean(['sub', BV, '--format', 'json', '--out', 'subout/'])
out.subMissingDirEntries = dirState(cleanCwd)

runLegalLast()

// 拒绝路径都不该往 existingDir 里留东西
out.existingDirEntries = (() => { try { return readdirSync(existingDir) } catch { return null } })()

try { rmSync(box, { recursive: true, force: true }) } catch {}
process.stdout.write(`C1613_JSON=${JSON.stringify(out)}`)
