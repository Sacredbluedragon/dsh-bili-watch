/**
 * C603 取证夹具：导出目的地与启用缓存根的物理重叠核对。
 * 真 import 产品纯函数 exportOverlap/guardExportBoundary/default-out，并真跑 CLI
 * （frames --out 落缓存内应 fail-fast、落根外照常；save-frames --to 落缓存内应拒绝）。
 * 主断言靠真值与行为，不断源码字面量。所有路径在隔离临时树里造，真实缓存不参与。
 *
 * Hermetic（0.5.0 计时返工）：默认与 --offline 都走同一套本地取证，不访问外部网络：
 *   - 本地 startMockBili 提供 view / playurl，mediaMp4 指向本机 ffmpeg 现场合成的小 mp4；
 *   - 子进程经 --import 装载网络看守：B 站域名改写到 127.0.0.1 mock，其余 fetch 与外部 socket 一律记日志并抛错；
 *   - C605 的 frames --out 在本地回环上真走「playurl → 下载 mp4 → 本机 ffmpeg 抽帧 → 写恰好上级目录」，
 *     不再从 B 站联网下载真视频，也不再靠 fresh 真视频制造 26 秒墙钟。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync, rmSync, symlinkSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve, sep, posix } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { initCachePath, cacheDir } from '../../lib/cache-path.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { findFfmpeg } from '../../lib/media.mjs'
import { startMockBili } from './bili-mock.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const SAVE = join(ROOT, 'tools', 'save-frames.mjs')
const MOCK_BV = 'BV1mock00001'
const EB = await import(pathToFileURL(join(ROOT, 'lib', 'export-boundary.mjs')).href)
const DO = await import(pathToFileURL(join(ROOT, 'lib', 'default-out.mjs')).href)
const offline = process.argv.includes('--offline')

function assertPosixOverlap() {
  const reals = new Map([
    ['/', '/'],
    ['/store', '/store'],
    ['/store/Cache', '/store/Cache'],
    ['/store/Cache/parts', '/store/Cache/parts'],
    ['/alias', '/store/Cache'],
    ['/alias/parts', '/store/Cache/parts'],
  ])
  const fs = {
    existsSync: (p) => reals.has(p),
    realpathSync: (p) => {
      assert.ok(reals.has(p), `missing ancestor in fixture: ${p}`)
      return reals.get(p)
    },
  }
  const compare = (target, root = '/store/Cache') =>
    EB._exportBoundaryInternals.overlapForPath(target, root, posix, fs)

  assert.equal(compare('/store/Cache').overlap, true)
  assert.equal(compare('/store/Cache/parts/new.json').overlap, true)
  const linked = compare('/alias/parts/missing/deep.json')
  assert.equal(linked.overlap, true)
  assert.equal(linked.targetReal, '/store/Cache/parts/missing/deep.json')
  assert.equal(compare('/store/Cache/new.json', '/alias').rootReal, '/store/Cache')
  assert.equal(compare('/store/Cache/new.json', '/alias').overlap, true)
  assert.equal(compare('/store').overlap, false)
  assert.equal(compare('/store/Cache-other/new.json').overlap, false)
  assert.equal(compare('/store/cache/new.json').overlap, false)
  assert.equal(compare('/store/Cache. /new.json').overlap, false)
  const literalBackslash = compare('/alias/\\new.json')
  assert.equal(literalBackslash.overlap, true)
  assert.equal(literalBackslash.targetReal, '/store/Cache/\\new.json')
  assert.equal(compare('/store/new-cache/out.json', '/store/new-cache').overlap, true)
  assert.equal(compare('/store/new-export/out.json', '/store/new-cache').overlap, false)
}

const out = { hermetic: { escapeCount: 0, ffmpegUsed: false } }
let tmp
let mock = null
const t0 = Date.now()
try {
  assertPosixOverlap()
  out.posixRulesOk = true
  tmp = mkdtempSync(join(tmpdir(), 'bw-c603-'))
  const home = join(tmp, 'home')
  const cache = join(home, 'bili-watch', SPECIAL_ROOT_NAME)
  const deps = join(tmp, 'deps')
  const isolatedHome = join(tmp, 'isolated-home')
  mkdirSync(cache, { recursive: true })
  // The fixture owns this newly created root; claim it before seeding any synthetic contents.
  initCachePath(cache)
  assert.equal(resolve(cacheDir()), resolve(cache))
  mkdirSync(deps, { recursive: true })
  mkdirSync(isolatedHome, { recursive: true })

  // 本机 ffmpeg 合成一段 3 秒小 mp4，供本地 mock 的 /media/fixture.mp4 返回。
  const ffmpegBin = findFfmpeg(process.env.BILI_WATCH_FFMPEG || '')
  assert.ok(ffmpegBin, 'C603 hermetic 找不到 ffmpeg，无法现场合成测试视频')
  out.hermetic.ffmpegUsed = true
  const sampleMp4 = join(tmp, 'sample.mp4')
  const gen = spawnSync(ffmpegBin, [
    '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=5:duration=3', '-pix_fmt', 'yuv420p', sampleMp4,
  ], { encoding: 'utf8', timeout: 60000 })
  assert.equal(gen.status, 0, `合成 mp4 失败：${String(gen.stderr || '').slice(-300)}`)
  assert.ok(statSync(sampleMp4).size >= 1024, '合成 mp4 体积过小，下载层可能拒收')

  mock = await startMockBili({ mediaMp4: sampleMp4 })

  const escapeLog = join(tmp, 'escape.log')
  writeFileSync(escapeLog, '', 'utf8')
  const guardFile = join(tmp, 'guard-preload.mjs')
  const guardSrc = [
    "import { appendFileSync } from 'node:fs'",
    "import net from 'node:net'",
    "const PORT = process.env.BW_MOCK_PORT || ''",
    "const ESC = process.env.BW_ESCAPE_LOG || ''",
    "const HOSTS = new Set(['api.bilibili.com', 'passport.bilibili.com', 'comment.bilibili.com', 'i0.hdslb.com'])",
    "const realFetch = globalThis.fetch",
    "const isLocal = (h) => h === '127.0.0.1' || h === 'localhost' || h === '::1'",
    "function esc(kind, detail) { try { if (ESC) appendFileSync(ESC, kind + ' ' + detail + '\\n') } catch {} }",
    "globalThis.fetch = function (input, init) {",
    "  const raw = typeof input === 'string' ? input : String(input?.url ?? input)",
    "  let u",
    "  try { u = new URL(raw) } catch { esc('bad-url', raw); throw new Error('C603 guard: unparsable url ' + raw) }",
    "  if (HOSTS.has(u.hostname)) {",
    "    if (!PORT) { esc('no-port', raw); throw new Error('C603 guard: BW_MOCK_PORT missing') }",
    "    return realFetch('http://127.0.0.1:' + PORT + '/' + u.hostname + u.pathname + u.search, init)",
    "  }",
    "  if (isLocal(u.hostname)) return realFetch(input, init)",
    "  esc('fetch', u.hostname + u.pathname)",
    "  throw new Error('C603 guard: external fetch blocked ' + u.hostname)",
    "}",
    "const realConnect = net.Socket.prototype.connect",
    "net.Socket.prototype.connect = function (...args) {",
    "  let host = ''",
    "  try {",
    "    if (args[0] && typeof args[0] === 'object' && !(args[0] instanceof ArrayBuffer)) {",
    "      if (args[0].path) return realConnect.apply(this, args)",
    "      host = args[0].host || 'localhost'",
    "    } else if (typeof args[0] === 'number' || (typeof args[0] === 'string' && /^\\d+$/.test(args[0]))) {",
    "      host = typeof args[1] === 'string' ? args[1] : 'localhost'",
    "    } else {",
    "      return realConnect.apply(this, args)",
    "    }",
    "  } catch { return realConnect.apply(this, args) }",
    "  if (!isLocal(host)) { esc('socket', String(host)); throw new Error('C603 guard: external socket blocked ' + host) }",
    "  return realConnect.apply(this, args)",
    "}",
  ].join('\n') + '\n'
  writeFileSync(guardFile, guardSrc, 'utf8')
  const guardUrl = pathToFileURL(guardFile).href

  const env = {
    PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '', WINDIR: process.env.WINDIR || '',
    ComSpec: process.env.ComSpec || '', PATHEXT: process.env.PATHEXT || '',
    BILI_WATCH_CACHE: cache, BILI_WATCH_DEPS: deps, DSH_HOME: home,
    BILI_WATCH_FFMPEG: ffmpegBin, BW_MOCK_PORT: String(mock.port),
    BW_ESCAPE_LOG: escapeLog, NODE_OPTIONS: '--import=' + guardUrl,
    HOME: isolatedHome, USERPROFILE: isolatedHome, TEMP: tmp, TMP: tmp,
  }
  delete env.BILI_WATCH_OUT
  const run = (args, timeout) => spawnSync(process.execPath, args,
    { cwd: tmp, env, encoding: 'utf8', timeout })

  // ① 真值表：根内文件 / 等于根 / 恰好上级 / 兄弟同前缀 / 根外 / 空根
  const insideFile = join(cache, 'newdir', 'x.jpg')
  const parent = join(home, 'bili-watch')
  const sibling = join(parent, `${SPECIAL_ROOT_NAME}X`, 'x.jpg')
  const outside = join(tmp, 'outside', 'x.jpg')
  out.truth = {
    inside: EB.exportOverlap(insideFile, cache).overlap,
    equalRoot: EB.exportOverlap(cache, cache).overlap,
    parent: EB.exportOverlap(parent, cache).overlap,
    sibling: EB.exportOverlap(sibling, cache).overlap,
    outside: EB.exportOverlap(outside, cache).overlap,
    emptyRoot: EB.exportOverlap(insideFile, '').overlap,
  }
  out.truthOk = out.truth.inside === true && out.truth.equalRoot === true
    && out.truth.parent === false && out.truth.sibling === false
    && out.truth.outside === false && out.truth.emptyRoot === false

  // ② junction 指向根内：只 resolve 抓不到，必须 realpath 才能判重叠
  const linkDir = join(tmp, 'outside', 'link-to-root')
  mkdirSync(join(tmp, 'outside'), { recursive: true })
  symlinkSync(cache, linkDir, process.platform === 'win32' ? 'junction' : 'dir')
  out.junctionOverlap = EB.exportOverlap(join(linkDir, 'y.jpg'), cache).overlap

  // ③ 畸形名归一：尾点、大小写、NT 前缀写法都要命中
  out.weird = {
    tailDot: EB.exportOverlap(join(cache, 'sub.') + sep + 'x.jpg', cache).overlap,
    lower: EB.exportOverlap(join(home, 'bili-watch', SPECIAL_ROOT_NAME.toLowerCase(), 'x.jpg'), cache).overlap,
    ntPrefix: EB.exportOverlap('\\\\?\\' + join(cache, 'x.jpg'), cache).overlap,
  }
  out.weirdOk = out.weird.tailDot === true && out.weird.lower === true && out.weird.ntPrefix === true

  // ④ hasExternalOut：默认产物工作单元不算导出，--out/env/cfg 才算
  out.external = {
    none: DO.hasExternalOut({ cfg: {}, env: {} }),
    explicit: DO.hasExternalOut({ cfg: {}, env: {}, explicitOut: join(tmp, 'x.jpg') }),
    env: DO.hasExternalOut({ cfg: {}, env: { BILI_WATCH_OUT: join(tmp, 'envout') } }),
    cfg: DO.hasExternalOut({ cfg: { defaultOut: join(tmp, 'cfgout') }, env: {} }),
  }
  out.externalOk = out.external.none === false && out.external.explicit === true
    && out.external.env === true && out.external.cfg === true

  // ⑤ 真跑 frames --out 缓存内：写前拒绝，目录不创建、rc≠0
  const framesInside = join(cache, 'frames-export')
  const frIn = run([LOOK, 'frames', MOCK_BV, '--out', framesInside, '--fresh'], 45000)
  out.framesInside = { rc: frIn.status, dirCreated: existsSync(framesInside), stdoutEmpty: frIn.stdout === '',
    saidRefuse: /导出目的地位于已启用的缓存根内/.test(frIn.stderr) }
  out.framesInsideBlocked = out.framesInside.rc === 1 && !out.framesInside.dirCreated
    && out.framesInside.stdoutEmpty && out.framesInside.saidRefuse

  // local 不支持成功输出 md；格式失败有自己的 stdout 回执，不能拿它当缓存边界。
  // 用支持 md 且本来允许失败回执落盘的 sub 验缓存边界拦写。
  const localOut = (format, target) => run(
    [LOOK, 'local', join(tmp, 'missing.mp4'), '--format', format, '--out', target], 10000)
  const invalidTarget = join(cache, 'invalid', 'new.md')
  const jsonTarget = join(cache, 'export', 'new.json')
  const mdTarget = join(cache, 'existing.md')
  writeFileSync(mdTarget, 'original')
  const invalid = localOut('md', invalidTarget)
  const json = localOut('json', jsonTarget)
  const md = run([LOOK, 'sub', MOCK_BV, '--format', 'md', '--out', mdTarget], 10000)
  const formatReason = /不支持 --format md/
  const boundaryReason = /导出目的地位于已启用的缓存根内/
  const asReply = (stdout) => { try { return JSON.parse(stdout || '') } catch { return null } }
  const failure = asReply(json.stdout)
  let keptExisting = false
  try { keptExisting = readFileSync(mdTarget, 'utf8') === 'original' } catch {}
  out.rejectedOutput = {
    invalidMd: invalid.status === 1 && (invalid.stdout || '').includes('# 失败')
      && formatReason.test(invalid.stdout) && formatReason.test(invalid.stderr)
      && !boundaryReason.test(invalid.stdout + invalid.stderr) && !existsSync(dirname(invalidTarget)),
    json: json.status === 1 && failure?.ok === false && boundaryReason.test(failure?.why)
      && boundaryReason.test(json.stderr),
    md: md.status === 1 && (md.stdout || '').includes('# 失败')
      && boundaryReason.test(md.stdout) && boundaryReason.test(md.stderr),
    noNewDir: !existsSync(dirname(jsonTarget)),
    keptExisting,
  }

  // ⑥ 真跑 frames --out 根外（恰好上级 parent = cache 的上级目录）：本地 mock 真下载+真 ffmpeg 抽帧，
  //    放行不误拦，并核对帧产物真的落在 parent 顶层、未落进缓存根。
  const frOut = run([LOOK, 'frames', MOCK_BV, '--out', parent, '--fresh', '--step', '2'], 45000)
  const jpgsProduced = existsSync(parent)
    ? readdirSync(parent).filter((f) => {
      if (!/^BV1mock00001-\d+\.jpg$/i.test(f)) return false
      try { return statSync(join(parent, f)).size > 0 } catch { return false }
    }).length
    : 0
  // 注意：viewOf 会把元数据缓存到 <cache>/<BV>/meta.json，所以不能以 <cache>/<BV> 目录是否存在判断导出落点；
  // 直接核对 cmdFrames 报告的「目录: <path>」等于 parent，且缓存内工作单元 frames 目录未创建。
  const dirLine = /^目录:\s*(.+)$/m.exec(frOut.stdout || '')?.[1]?.trim() || ''
  out.framesParent = {
    rc: frOut.status,
    refused: /缓存根内|请改选|另选|拒绝/.test(frOut.stderr),
    jpgsProduced,
    framesDirInParent: dirLine !== '' && resolve(dirLine) === resolve(parent),
    cacheFramesDirCreated: existsSync(join(cache, MOCK_BV, 'frames')),
    stderrTail: frOut.status === 0 ? '' : String(frOut.stderr || '').slice(-400),
  }

  // ⑦ save-frames --to 走 junction 指向缓存内：lib 层 isInsideCache 是词法判断（junction 路径在缓存外，
  //   抓不到），只有导出边界的 realpath guard 能拦。这样这条判据才验出 guard 的独立贡献。
  const resultPath = join(tmp, 'result.json')
  writeFileSync(resultPath, JSON.stringify({ dir: join(tmp, 'src'), files: ['a.jpg'], fileHashes: [] }) + '\n', 'utf8')
  mkdirSync(join(tmp, 'src'), { recursive: true })
  writeFileSync(join(tmp, 'src', 'a.jpg'), 'x', 'utf8')
  const sv = run([SAVE, '--result', resultPath, '--pick', '0', '--to', linkDir], 30000)
  // junction 指向 cache 根本身；若被绕过，a.jpg 会真的落进 cache 里。
  const leakedIntoCache = existsSync(join(cache, 'a.jpg'))
  out.saveInside = { rc: sv.status, leakedIntoCache, stdoutEmpty: sv.stdout === '',
    originalIntact: readFileSync(join(tmp, 'src', 'a.jpg'), 'utf8') === 'x',
    saidRefuse: /导出目的地位于已启用的缓存根内/.test(sv.stderr) }
  out.saveInsideBlocked = out.saveInside.rc === 1 && out.saveInside.saidRefuse && !leakedIntoCache
    && out.saveInside.stdoutEmpty && out.saveInside.originalIntact

  // ⑧ 默认工作单元产物不被误拦（sheet --dry-run 照常出落点）
  const sh = run([LOOK, 'sheet', MOCK_BV, '--dry-run', '--dur', '60', '--grid', '3x3'], 30000)
  out.defaultSheetWorks = sh.status === 0 && /→ 输出/.test(sh.stdout)

  // 先关掉本地 mock，确认没有遗留请求需要响应，再统计逃逸日志。
  await mock.close()
  mock = null
  out.hermetic.escapeCount = readFileSync(escapeLog, 'utf8').split('\n').filter(Boolean).length
  out.hermetic.elapsedMs = Date.now() - t0

  if (out.hermetic.escapeCount !== 0) {
    out.error = `C603 hermetic 网络逃逸 ${out.hermetic.escapeCount} 次：${readFileSync(escapeLog, 'utf8').slice(0, 300)}`
    process.exitCode = 1
  }

  if (offline && !process.argv.includes('--collect')) {
    const denied = Object.values(out.rejectedOutput).every(Boolean)
    assert.ok(out.truthOk && out.junctionOverlap && out.externalOk && out.framesInsideBlocked
      && denied && out.saveInsideBlocked && out.defaultSheetWorks, JSON.stringify(out))
    assert.ok(out.framesParent.rc === 0 && out.framesParent.refused === false && out.framesParent.jpgsProduced > 0
      && out.framesParent.framesDirInParent && !out.framesParent.cacheFramesDirCreated,
      `C605 hermetic framesParent 未真实产出：${JSON.stringify(out.framesParent)}`)
    if (process.platform === 'win32') assert.ok(out.weirdOk, JSON.stringify(out.weird))
  }
} catch (e) {
  out.error = String((e && e.stack) || e)
  process.exitCode = 1
} finally {
  if (mock) await mock.close().catch(() => {})
  if (tmp) rmSync(tmp, { recursive: true, force: true })
}
process.stdout.write(`${JSON.stringify(out)}\n`)
