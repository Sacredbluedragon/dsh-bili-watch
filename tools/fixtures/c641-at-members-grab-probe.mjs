import {businessPorts,board} from './bv-fixture-ports.mjs'
/**
 * 件 B（Astra 1021）验收夹具：at 成员核时刻 + grab 入口按时模式分流，走真 grabFrames 函数体。
 * 四场景：错误时刻 / 跨形状双向 / 正确时刻 / 等锁回读，必须有分集与逐帧字节身份，仍须核实际名字与时刻。
 * 老无 files 数量口径另作拒绝对照，避免把旧帧冒充当前请求。
 * stdout 只吐一行 JSON，结论在 verify.mjs 的 C641 判据里。
 */
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, utimesSync, readdirSync, statSync, renameSync, lstatSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { selectedCid, batchProof } from '../../lib/frame-source.mjs'
import { hashesOf } from '../../lib/save-frames.mjs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { framesBatchComplete, readManifest, writeManifest, listJpgs, frameFilesToKeep } from '../../lib/frames.mjs'
import { framesCacheHit, resolveStep, atDirTag } from '../../lib/media.mjs'
import { frameMembers, countAccepted } from '../../lib/frame-members.mjs'
import { frameView } from '../../lib/frame-view.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const src = readFileSync(join(ROOT, 'tools', 'look.mjs'), 'utf8')
const BV = 'BV1c641atmembers'
const S = resolveStep(0, 60)   // at 模式入口不传 step，safeStep=2；manifest 的 step 必须同口径

const tmp = mkdtempSync(join(tmpdir(), 'bw-c641-'))
const out = { ok: true, entries: {} }
const sign = (d, m, files) => ({...m,cid:1,sourceHash:createHash('sha256').update(Buffer.from('synthetic source')).digest('hex'),files,frameHashes:hashesOf(d,files)})
const mkCase = (name) => { const d = join(tmp, name); mkdirSync(d, { recursive: true }); return d }
const putJpg = (d, name, body = 'fake-jpg') => {
  const p = join(d, name); writeFileSync(p, body)
  const later = new Date(Date.now() + 60000); utimesSync(p, later, later)
}

// 造 grabFrames 函数体；atFlag 决定是否 parseAtTimes 给值，waitM 给等锁回读用的 manifest。
function makeGrab(d, { atFlag, times, waitM = null, noLock = false }) {
  const overrides = {
    tmpdir: () => tmp,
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
    rmSync, basename: (s) => String(s).split(/[\\/]/).pop(),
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
  return businessPorts(overrides).grabFrames
}

try {
  // A 错误时刻：带身份的 f_0m01s.jpg，times=[460] → grabAt 拒 → 未命中（cached=false）。
  {
    const d = mkCase('wrong-time'); putJpg(d, 'f_0m01s.jpg')
    writeManifest(d, sign(d,{ ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, times: [460] },listJpgs(d)))
    const grab = makeGrab(d, { atFlag: true, times: [460] })
    const r = await grab(BV, { at: '460' })
    out.entries.wrongTime = { cached: r.cached === true }
  }
  // B1 at 模式混入 BV 名：盘上 BV-01.jpg，times=[460] → 分流后只用 at → 不认。
  {
    const d = mkCase('cross-in-at'); putJpg(d, `${BV}-01.jpg`)
    writeManifest(d, sign(d,{ ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, times: [460] },listJpgs(d)))
    const grab = makeGrab(d, { atFlag: true, times: [460] })
    const r = await grab(BV, { at: '460' })
    out.entries.crossInAt = { cached: r.cached === true }
  }
  // B2 BV 模式混入 at 名：盘上 f_7m40s.jpg，times=null → 分流后只用 BV → 不认。
  {
    const d = mkCase('cross-in-bv'); putJpg(d, 'f_7m40s.jpg')
    writeManifest(d, sign(d,{ ok: true, bv: BV, p: 1, step: 20, scene: false, frames: 1, times: null },listJpgs(d)))
    const grab = makeGrab(d, { atFlag: false, times: null })
    const r = await grab(BV, { step: 20 })
    out.entries.crossInBv = { cached: r.cached === true }
  }
  // C 正确时刻：盘上 f_7m40s.jpg + times=[460] → 命中。
  {
    const d = mkCase('right-time'); putJpg(d, 'f_7m40s.jpg')
    writeManifest(d, sign(d,{ ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, times: [460] },listJpgs(d)))
    const grab = makeGrab(d, { atFlag: true, times: [460] })
    const r = await grab(BV, { at: '460' })
    out.entries.rightTime = { cached: r.cached === true }
  }
  // D 等锁回读：错误时刻清单回读未命中→抛「等不到结果」；正确时刻清单回读命中→cached。
  {
    const d1 = mkCase('wait-wrong'); putJpg(d1, 'f_0m01s.jpg')
    const grabW = makeGrab(d1, { atFlag: true, times: [460], waitM: sign(d1,{ ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, times: [460] },listJpgs(d1)) })
    let threwW = false
    try { await grabW(BV, { at: '460' }) } catch (e) { if(!String(e.message).includes('等不到符合本次分集')) throw e; threwW = true }
    out.entries.waitWrong = { threw: threwW }

    const d2 = mkCase('wait-right'); putJpg(d2, 'f_7m40s.jpg')
    const grabR = makeGrab(d2, { atFlag: true, times: [460], noLock: true, waitM: sign(d2,{ ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, times: [460] },listJpgs(d2)) })
    const r2 = await grabR(BV, { at: '460' })
    out.entries.waitRight = { cached: r2.cached === true }
    const old = mkCase('wait-old-unidentified'); putJpg(old,'f_7m40s.jpg')
    const oldGrab = makeGrab(old,{atFlag:true,times:[460],waitM:{ok:true,bv:BV,p:1,step:S,scene:false,frames:1,times:[460]}})
    let oldRefused=false
    try { await oldGrab(BV,{at:'460'}) } catch(e) { if(!String(e.message).includes('等不到符合本次分集')) throw e; oldRefused=true }
    out.entries.waitLegacy = {threw:oldRefused}
  }
} catch (e) {
  out.ok = false
  out.error = String((e && e.stack) || e)
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}

process.stdout.write(`${JSON.stringify(out)}\n`)
