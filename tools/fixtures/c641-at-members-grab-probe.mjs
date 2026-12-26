/**
 * 件 B（Astra 1021）验收夹具：at 成员核时刻 + grab 入口按时模式分流，走真 grabFrames 函数体。
 * 四场景：错误时刻 / 跨形状双向 / 正确时刻 / 等锁回读，全部用无 files 的数量口径
 * （framesBatchComplete 的 files 分支不过 nameFilter，用 files 会绕过 accept，验不到核时刻）。
 * stdout 只吐一行 JSON，结论在 verify.mjs 的 C641 判据里。
 */
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, utimesSync, readdirSync, statSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { framesBatchComplete, readManifest, writeManifest, listJpgs, frameFilesToKeep } from '../../lib/frames.mjs'
import { framesCacheHit, resolveStep, atDirTag } from '../../lib/media.mjs'
import { frameMembers, countAccepted } from '../../lib/frame-members.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const src = readFileSync(join(ROOT, 'tools', 'look.mjs'), 'utf8')
const BV = 'BV1c641atmembers'
const S = resolveStep(0, 60)   // at 模式入口不传 step，safeStep=2；manifest 的 step 必须同口径

function fnBody(src, name) {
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
const DEFAULT_STUBS = {
  randomBytes: (n) => Buffer.alloc(n, 0x61),
  renameSync,
  frameMembers, countAccepted,
  ledgerFilesOf: () => new Set(),
  // Astra 1502：三入口写出后调 recordFrameBindings 登记账本；行为回归夹具注入 no-op 桩。
  recordFrameBindings: () => {},
}
function runOriginal(names, overrides) {
  const merged = { ...DEFAULT_STUBS, ...overrides }
  const keys = Object.keys(merged)
  const body = `${names.map((n) => fnBody(src, n)).join('\n')}\nreturn { ${names.join(', ')} }`
  return new Function(...keys, body)(...keys.map((k) => merged[k]))
}

const tmp = mkdtempSync(join(tmpdir(), 'bw-c641-'))
const out = { ok: true, entries: {} }
const mkCase = (name) => { const d = join(tmp, name); mkdirSync(d, { recursive: true }); return d }
const putJpg = (d, name, body = 'fake-jpg') => {
  const p = join(d, name); writeFileSync(p, body)
  const later = new Date(Date.now() + 60000); utimesSync(p, later, later)
}

// 造 grabFrames 函数体；atFlag 决定是否 parseAtTimes 给值，waitM 给等锁回读用的 manifest。
function makeGrab(d, { atFlag, times, waitM = null, noLock = false }) {
  const overrides = {
    tuning: () => ({ maxFrames: 1000 }),
    viewOf: async () => ({ dur: 60, aid: 1, cid: 1, p: 1 }),
    parseAtTimes: () => (atFlag ? times : null),
    resolveStep, atDirTag,
    videoDir: () => join(tmp, 'bv'), tagDir: (_vd, _p, _tag) => d,
    sourceMp4: () => join(tmp, 'source.mp4'), join,
    ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
    listJpgs, readManifest, writeManifest, framesCacheHit, unprovenOverwrites: () => [],
    console: { error: () => {}, log: () => {} },
    tryLock: async () => ((waitM || noLock) ? null : {}), unlock: () => {},
    waitManifest: async (_dir, hitFn) => (waitM && hitFn(waitM) ? waitM : null),
    sleep: async () => {},
    provableNamesIn: () => new Set(),
    readdirSync: (p, opt) => (opt && opt.withFileTypes ? [] : readdirSync(p)),
    rmSync: () => {}, basename: (s) => String(s).split(/[\\/]/).pop(),
    unlinkSync: () => {}, existsSync, statSync,
    mkdirSync: (p, o) => mkdirSync(p, o),
    say: () => {}, jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
    findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
    ensureSourceMp4: async () => {}, downloadTo: async () => {}, frameFilesToKeep,
    appendLedger: () => {}, sceneTimes: () => ({ ok: false, times: [], why: 'stub' }),
    pickEvenly: () => [], track: () => {},
    ffExec: (_bin, args) => {
      const pattern = String(args[args.length - 1])
      const td = dirname(pattern)
      mkdirSync(td, { recursive: true })
      const base = pattern.split(/[\\/]/).pop().replace('%02d', '01')
      const p = join(td, base)
      writeFileSync(p, 'fake-jpg')
      const later = new Date(Date.now() + 60000)
      utimesSync(p, later, later)   // mtime 顶到未来，重建的 produced 差集要认得
    }, ffTimeoutMs: () => 1000,
  }
  return runOriginal(['grabFrames'], overrides).grabFrames
}

try {
  // A 错误时刻：盘上 f_0m01s.jpg，times=[460] → 数量口径下 grabAt 拒 → 未命中（cached=false）。
  {
    const d = mkCase('wrong-time'); putJpg(d, 'f_0m01s.jpg')
    writeManifest(d, { ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, files: null, times: [460] })
    const grab = makeGrab(d, { atFlag: true, times: [460] })
    const r = await grab(BV, { at: '460' })
    out.entries.wrongTime = { cached: r.cached === true }
  }
  // B1 at 模式混入 BV 名：盘上 BV-01.jpg，times=[460] → 分流后只用 at → 不认。
  {
    const d = mkCase('cross-in-at'); putJpg(d, `${BV}-01.jpg`)
    writeManifest(d, { ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, files: null, times: [460] })
    const grab = makeGrab(d, { atFlag: true, times: [460] })
    const r = await grab(BV, { at: '460' })
    out.entries.crossInAt = { cached: r.cached === true }
  }
  // B2 BV 模式混入 at 名：盘上 f_7m40s.jpg，times=null → 分流后只用 BV → 不认。
  {
    const d = mkCase('cross-in-bv'); putJpg(d, 'f_7m40s.jpg')
    writeManifest(d, { ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, files: null, times: null })
    const grab = makeGrab(d, { atFlag: false, times: null })
    const r = await grab(BV, { step: 20 })
    out.entries.crossInBv = { cached: r.cached === true }
  }
  // C 正确时刻：盘上 f_7m40s.jpg + times=[460] → 命中。
  {
    const d = mkCase('right-time'); putJpg(d, 'f_7m40s.jpg')
    writeManifest(d, { ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, files: null, times: [460] })
    const grab = makeGrab(d, { atFlag: true, times: [460] })
    const r = await grab(BV, { at: '460' })
    out.entries.rightTime = { cached: r.cached === true }
  }
  // D 等锁回读：错误时刻清单回读未命中→抛「等不到结果」；正确时刻清单回读命中→cached。
  {
    const d1 = mkCase('wait-wrong'); putJpg(d1, 'f_0m01s.jpg')
    const grabW = makeGrab(d1, { atFlag: true, times: [460], waitM: { ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, files: null, times: [460] } })
    let threwW = false
    try { await grabW(BV, { at: '460' }) } catch { threwW = true }
    out.entries.waitWrong = { threw: threwW }

    const d2 = mkCase('wait-right'); putJpg(d2, 'f_7m40s.jpg')
    const grabR = makeGrab(d2, { atFlag: true, times: [460], noLock: true, waitM: { ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, files: null, times: [460] } })
    const r2 = await grabR(BV, { at: '460' })
    out.entries.waitRight = { cached: r2.cached === true }
  }
} catch (e) {
  out.ok = false
  out.error = String((e && e.stack) || e)
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}

process.stdout.write(`${JSON.stringify(out)}\n`)
