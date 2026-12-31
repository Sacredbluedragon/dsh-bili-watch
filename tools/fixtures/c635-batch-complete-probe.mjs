import {businessPorts,board} from './bv-fixture-ports.mjs'
import { acquirePeek } from '../../lib/media-acquisition.mjs'
import {peekNames,peekSlots} from '../../lib/peek-observation.mjs'
import {hashesOf} from '../../lib/save-frames.mjs'
import {batchProof,selectedCid} from '../../lib/frame-source.mjs'
/**
 * 派单 20261209-1745-DSH（批 0 批次完整性）取证夹具。
 *
 * 纪律（沿用 c341-five-probes.mjs 口径）：
 *   - 六布局真 import 产品函数（framesBatchComplete / framesCacheHit），真造隔离临时根、
 *     真写读 manifest、真摆 JPG，不断源码字面量；
 *   - 三入口从 tools/look.mjs 原样抠函数体，在 new Function 桩环境真跑正常业务调用路径
 *     （命中直接 return、残批走重建），listJpgs/readManifest/writeManifest/framesCacheHit/
 *     framesBatchComplete 用真函数，ffmpeg / 网络 / 下载全用桩，不真下载、不碰真实缓存；
 *   - stdout 只吐一行 JSON，不下结论；结论在 verify.mjs 的 C635/C636 判据里。
 */
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync, readdirSync, existsSync, statSync, renameSync, utimesSync, lstatSync, copyFileSync, constants as fsConstants } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { framesBatchComplete, unprovenOverwrites, listJpgs, readManifest, writeManifest, frameFilesToKeep, waitManifest } from '../../lib/frames.mjs'
import { writeJsonAtomic } from '../../lib/config.mjs'
import { framesCacheHit, resolveStep, atDirTag } from '../../lib/media.mjs'
// 2026-12-10 命名抽取：look.mjs 三入口函数体现在引用这两个符号，夹具注入真函数（不是桩）
//   才能真跑共用命名规则 —— 假的 frameMembers 会让抽取后的行为验证失真。
import { frameMembers, countAccepted } from '../../lib/frame-members.mjs'
import { frameView } from '../../lib/frame-view.mjs'

// Astra 1324：删除凭证只认 shaVerified（验实际字节）。夹具造的本批产物凭证挂上它才能放行覆盖；
//   留意这只用于行为回归夹具，真实验收走独立判据（真实入口自写 boundFiles），不靠手工 stub 证明能删。
const proofSet = (names) => {
  const s = new Set(names)
  s.shaVerified = new Set(names)
  return s
}

/** 往临时目录写真帧并把 mtime 顶到明显更晚——真实 ffmpeg 写帧是秒级，夹具同步写会落在同一毫秒。 */
const writeTmpJpg = (tmpDir, name, body = 'fake-jpg') => {
  const p = join(tmpDir, name)
  writeFileSync(p, body)
  const later = new Date(Date.now() + 60000)
  utimesSync(p, later, later)
  return p
}

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const src = readFileSync(LOOK, 'utf8')
const nonbvFramesSrc=readFileSync(join(ROOT,'lib','nonbv-frames.mjs'),'utf8')

/** 取顶层函数的原样函数体（行首闭合括号为界），再编译自检。同 c341-five-probes.mjs。 */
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
  const body = lines.slice(start, end + 1).join('\n').replace(/^export /,'')
  new Function(`return (${body})`)
  return body
}

/**
 * 原样函数体放进桩环境真跑：依赖按名字显式注入成参数，函数体自己的 const 保持词法绑定。
 * 默认桩：等间隔临时目录生成用到的 randomBytes（固定名，finally 会清）与真 renameSync；
 *   各场景 overrides 同名时覆盖。多注入两个用不到的桩对 peek/local 等函数体无害。
 */
const DEFAULT_STUBS = {
  acquirePeek,
  randomBytes: (n) => Buffer.alloc(n, 0x61),
  batchProof, selectedCid, selectedMedia: async (_bv, _v, _mp4, dest) => { const bytes=Buffer.from('synthetic source'); writeFileSync(dest,bytes); return {retained:false,hash:createHash('sha256').update(bytes).digest('hex')} },
  renameSync: (src, dst) => renameSync(src, dst),
  frameMembers,   // 真函数：命名规则唯一来源，抽取后三入口函数体必须真用它
  countAccepted,  // 真函数：回执计数唯一实现
  frameView,
  ledgerFilesOf: () => new Set(),  // A-1：产品入口传给 unprovenOverwrites 的账本凭证，默认无凭证；需要凭证的场景 override
  // Astra 1502：三入口函数体写出后调 recordFrameBindings 登记账本，夹具注入 no-op 桩（行为回归不验真实写账）。
  recordFrameBindings: () => {},
}
function runOriginal(src, names, overrides) {
  const merged = { ...DEFAULT_STUBS, peekNames,peekSlots,hashesOf,lstatSync,mkdtempSync,tmpdir:()=>tmp,rmSync,fsConstants,copyFileSync,readdirSync, ...overrides }
  if(names.includes('grabFrames')||names.includes('peekFrames'))return businessPorts({...overrides,tmpdir:()=>tmp})
  const keys = Object.keys(merged)
  const body = `${names.map((n) => fnBody(src, n)).join('\n')}\nreturn { ${names.join(', ')} }`
  return new Function(...keys, body)(...keys.map((k) => merged[k]))
}

const out = { ok: true, layouts: {}, entries: {} }
const BV = 'BV1c635batch'
const S = resolveStep(20, 60)
let tmp = null

const mkCase = (name) => {
  const d = join(tmp, name)
  mkdirSync(d, { recursive: true })
  return d
}
const putJpg = (d, n) => writeFileSync(join(d, n), 'fake-jpg')
const signed = (d,m,files) => ({...m,cid:1,sourceHash:createHash('sha256').update(Buffer.from('synthetic source')).digest('hex'),files,frameHashes:hashesOf(d,files)})
const delJpg = (d, n) => { try { unlinkSync(join(d, n)) } catch {} }
const gNames = [1, 2, 3].map((i) => `${BV}-${String(i).padStart(2, '0')}.jpg`)

// 使用生产函数的真实磁盘操作。媒体替身只在传给 ffmpeg 的位置产生帧。
function localGrab(dir, tag, { bound = [], produced, onStage, ...overrides } = {}) {
  const deps = {
    resolveStep, framesDir: () => dir, cacheDir: () => tmp,
    ensureDir: (path) => mkdirSync(path, { recursive: true }),
    listJpgs, readManifest, framesBatchComplete, unprovenOverwrites,
    ledgerFilesOf: () => proofSet(bound.filter((name) => existsSync(join(dir, name)))),
    tryLock: async () => ({}), unlock: () => {},
    waitManifest, sleep: async () => {},
    findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake', ffTimeoutMs: () => 1000,
    join, readdirSync, mkdtempSync, lstatSync, rmSync, unlinkSync, copyFileSync, fsConstants, writeJsonAtomic,
    ffExec: (_bin, args) => {
      const pattern = args.at(-1)
      const stage = dirname(pattern)
      if (dirname(stage) !== dir || !basename(stage).startsWith('.grab-tmp-') ||
          basename(pattern) !== `${tag}-%02d.jpg`) {
        throw new Error(`本地抽帧替身收到非暂存路径：${pattern}`)
      }
      if (!produced) throw new Error('预期命中，不应启动本地抽帧')
      onStage?.(stage)
      for (const name of produced) writeFileSync(join(stage, name), `staged:${name}`)
    },
    ...overrides,
  }
  const rt={findFfmpeg:deps.findFfmpeg,ffmpegHint:deps.FFMPEG_HINT,ffTimeoutMs:deps.ffTimeoutMs,ocrTimeoutMs:600000,lockTtlMs:()=>300000,sleep:deps.sleep,tryLock:deps.tryLock,unlock:deps.unlock,recordFrameBindings:deps.recordFrameBindings||(()=>{})}
  const f=runOriginal(nonbvFramesSrc,['grabFramesLocal'],{...deps,makeLocks:()=>({tryLock:deps.tryLock,tryLockSync:()=>null}),localSourceVersion:()=>null,sameLocalSource:()=>false}).grabFramesLocal
  return (mp4,tag,dur,options)=>f(rt,tag.startsWith('local-')?'local':'generic',mp4,tag,dur,options)
}

const fileHash = (dir, name) => createHash('md5').update(readFileSync(join(dir, name))).digest('hex')
const diskSnapshot = (dir) => JSON.stringify(readdirSync(dir).sort().map((name) => [name, fileHash(dir, name)]))

try {
  tmp = mkdtempSync(join(tmpdir(), 'bw-c635-'))

  // ── 布局 1：完整命中（manifest 与磁盘一致） ──────────────────────────────
  {
    const d = mkCase('l1')
    gNames.forEach((n) => putJpg(d, n))
    writeManifest(d, { ok: true, bv: BV, step: S, scene: false, frames: 3, files: gNames, times: null })
    const m = readManifest(d)
    const jpgs = listJpgs(d)
    out.layouts.l1 = {
      pure: framesBatchComplete(m, jpgs),
      viaCache: framesCacheHit(m, S, false, null, jpgs),
      frames: m.frames, files: m.files, jpgs,
    }
  }

  // ── 布局 2：少帧 → 未命中；写回后命中 ───────────────────────────────────
  {
    const d = mkCase('l2')
    gNames.forEach((n) => putJpg(d, n))
    writeManifest(d, { ok: true, bv: BV, step: S, scene: false, frames: 3, files: gNames, times: null })
    delJpg(d, gNames[1])
    let m = readManifest(d)
    let jpgs = listJpgs(d)
    const missing = { pure: framesBatchComplete(m, jpgs), viaCache: framesCacheHit(m, S, false, null, jpgs), jpgs }
    putJpg(d, gNames[1])
    m = readManifest(d)
    jpgs = listJpgs(d)
    const rebuilt = { pure: framesBatchComplete(m, jpgs), viaCache: framesCacheHit(m, S, false, null, jpgs), jpgs }
    out.layouts.l2 = { missing, rebuilt }
  }

  // ── 布局 3：额外帧（有 files 清单，以清单为准） ──────────────────────────
  {
    const d = mkCase('l3')
    gNames.forEach((n) => putJpg(d, n))
    putJpg(d, 'user-extra.jpg')
    writeManifest(d, { ok: true, bv: BV, step: S, scene: false, frames: 3, files: gNames, times: null })
    const m = readManifest(d)
    const jpgs = listJpgs(d)
    out.layouts.l3 = {
      pure: framesBatchComplete(m, jpgs),
      viaCache: framesCacheHit(m, S, false, null, jpgs),
      files: m.files, jpgs, extraPresent: jpgs.includes('user-extra.jpg'),
    }
  }

  // ── 布局 4：旧 manifest 只有 frames（无 files）→ 按数量 ──────────────────
  {
    const d = mkCase('l4')
    gNames.forEach((n) => putJpg(d, n))
    writeManifest(d, { ok: true, bv: BV, step: S, scene: false, frames: 3, times: null })
    let m = readManifest(d)
    let jpgs = listJpgs(d)
    const full = { pure: framesBatchComplete(m, jpgs), viaCache: framesCacheHit(m, S, false, null, jpgs) }
    delJpg(d, gNames[2])
    m = readManifest(d)
    jpgs = listJpgs(d)
    const short = { pure: framesBatchComplete(m, jpgs), viaCache: framesCacheHit(m, S, false, null, jpgs), jpgs }
    out.layouts.l4 = { full, short }
  }

  // ── 布局 5：旧 manifest 只有 files（无 frames）→ 按清单 ──────────────────
  {
    const d = mkCase('l5')
    gNames.forEach((n) => putJpg(d, n))
    writeManifest(d, { ok: true, bv: BV, step: S, scene: false, files: gNames, times: null })
    let m = readManifest(d)
    let jpgs = listJpgs(d)
    const full = { pure: framesBatchComplete(m, jpgs), viaCache: framesCacheHit(m, S, false, null, jpgs) }
    delJpg(d, gNames[0])
    m = readManifest(d)
    jpgs = listJpgs(d)
    const short = { pure: framesBatchComplete(m, jpgs), viaCache: framesCacheHit(m, S, false, null, jpgs), jpgs }
    out.layouts.l5 = { full, short }
  }

  // ── 布局 6：files / frames 皆无 → 安全未命中；ok:false 也未命中 ──────────
  {
    const d = mkCase('l6')
    gNames.forEach((n) => putJpg(d, n))
    writeManifest(d, { ok: true, bv: BV, step: S, scene: false, times: null })
    const m = readManifest(d)
    const jpgs = listJpgs(d)
    out.layouts.l6 = {
      pure: framesBatchComplete(m, jpgs),
      viaCache: framesCacheHit(m, S, false, null, jpgs),
      notOk: framesBatchComplete({ ok: false, frames: 3, files: gNames }, jpgs),
      jpgs,
    }
  }

  // ── 数量口径核命名反例（续修反例二 + 补充单第4条第2/3项） ────────────────
  // 真调 framesCacheHit（含 nameFilter 第7参），对照「不筛命名」的旧行为。
  {
    const m = { ok: true, step: S, scene: false, frames: 3, times: null }
    // 与 grab 生产路径同一口径：命名合格 + 序号在 1..want，挡替身。
    const nameFilter = (n, want) => {
      if (frameFilesToKeep(BV, [n]).length === 0) return false
      const seq = /-(\d+)\.jpg$/i.exec(n)
      return !seq || (Number(seq[1]) >= 1 && Number(seq[1]) <= want)
    }
    const subst04 = `${BV}-04.jpg` // 缺 02 补 04 的同前缀替身
    out.quant = {
      // 2 张真帧 + 1 张 notes.jpg：旧行为凑够 3 判命中，新口径必须 false。
      twoTrueOneNote: {
        oldCountOnly: framesCacheHit(m, S, false, null, [gNames[0], gNames[1], 'notes.jpg']),
        withFilter: framesCacheHit(m, S, false, null, [gNames[0], gNames[1], 'notes.jpg'], null, nameFilter),
      },
      // 序号替身 01+03+04：旧行为 3 张判命中，新口径 04 越界 → 只有 2 张 → false。
      seqSubstitute: {
        oldCountOnly: framesCacheHit(m, S, false, null, [gNames[0], gNames[2], subst04]),
        withFilter: framesCacheHit(m, S, false, null, [gNames[0], gNames[2], subst04], null, nameFilter),
      },
      // 三张真帧：新口径仍命中（不误伤正常批）。
      threeTrue: framesCacheHit(m, S, false, null, gNames, null, nameFilter),
      // 两证据矛盾：frames=3 但筛后只有 2 张合格 → false。
      conflict: framesCacheHit(m, S, false, null, [gNames[0], gNames[1]], null, nameFilter),
    }
  }

  // ── 入口 1：peekFrames 正常路径 ──────────────────────────────────────────
  {
    const d = mkCase('peek')
    const v = { p: 1, pages: 1, dur: 60, aid: 1, cid: 1 }
    const pNames = [1, 2, 3, 4, 5].map((i) => `peek-${String(i).padStart(2, '0')}.jpg`)
    pNames.forEach((n) => putJpg(d, n))
    writeManifest(d, { ok: true, bv: BV, p: 1, cid:1, frames: 5, files:pNames, source:"videoshot", times: [3, 15, 27, 39, 51] })
    const { peekFrames } = runOriginal(src, ['readPeek','peekFrames'], {
      videoDir: () => join(tmp, 'bv'),
      tagDir: (_vd, _p, _tag) => d,
      ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
      listJpgs, readManifest, writeManifest, framesBatchComplete, unprovenOverwrites,
      // A-1：本批产物重建——真实入口写出后会 appendLedger 登记，这里给账本凭证，
      //   取消序号豁免后靠凭证放行覆盖；测「用户文件该被保护」的场景不注入、仍报冲突。
      ledgerFilesOf: () => proofSet(pNames),
      tryLock: async () => ({}), unlock: () => {},
      waitManifest: async () => null,
      findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
      unlinkSync, join, existsSync, statSync,
      // videoshot 桩：真把 5 张图落进批次目录，再返回 times；不联网、不跑 ffmpeg。
      videoShot:async()=>board([3,15,27,39,51]),
      download:async (_url,path)=>writeFileSync(path,"board"),
      track: () => {},
      sourceMp4: () => join(tmp, 'source.mp4'),
      jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
      ensureSourceMp4: async () => {}, downloadTo: async () => {},
      ffExec: (_bin,args)=>writeFileSync(args.at(-1),"frame"), ffTimeoutMs: () => 1000, fmtSec: (x) => String(x),
    })
    const hit1 = await peekFrames(BV, v, { fresh: false })
    delJpg(d, pNames[2])
    const partial = await peekFrames(BV, v, { fresh:false })
    const rebuilt = await peekFrames(BV, v, { fresh:true })
    const mRe = readManifest(d)
    const hit2 = await peekFrames(BV, v, { fresh: false })
    out.entries.peek = {
      partial:partial.slots.map(x=>[x.file,x.second]),
      hit1: { cached: hit1.cached === true, times: hit1.slots.map(x=>x.second) },
      rebuilt: { cached: rebuilt.cached === true, source: rebuilt.source || null, times: rebuilt.slots.map(x=>x.second) },
      rebuiltManifest: { frames: mRe.frames, times: mRe.times, files: mRe.files ?? null },
      rebuiltJpgs: listJpgs(d),
      hit2: { cached: hit2.cached === true },
    }
  }

  // ── 入口 1b：peek 目录里有非本批命名 JPG → 命中不重抽、返回与回读一致 ────
  // user-extra.jpg 不匹配 ^peek-\d+\.jpg$：命中判定 / 等锁回读里的 jpgs() 都应过滤掉它。
  {
    const d = mkCase('peek-foreign')
    const v = { p: 1, pages: 1, dur: 60, aid: 1, cid: 1 }
    const pNames = [1, 2, 3, 4, 5].map((i) => `peek-${String(i).padStart(2, '0')}.jpg`)
    pNames.forEach((n) => putJpg(d, n))
    putJpg(d, 'user-extra.jpg')
    const times = [3, 15, 27, 39, 51]
    writeManifest(d, { ok: true, bv: BV, p: 1, cid:1, frames: 5, files:pNames, source:"videoshot", times })
    let reshootCalls = 0
    const { peekFrames } = runOriginal(src, ['readPeek','peekFrames'], {
      ledgerFilesOf:()=>proofSet(pNames),
      videoDir: () => join(tmp, 'bv'),
      tagDir: (_vd, _p, _tag) => d,
      ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
      listJpgs, readManifest, writeManifest, framesBatchComplete, unprovenOverwrites,
      tryLock: async () => ({}), unlock: () => {},
      waitManifest: async () => null,
      findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
      unlinkSync, join, existsSync, statSync,
      // 桩记一次重抽：命中路径不该走到这里。
      videoShot:async()=>{reshootCalls++;return board(times)},
      track: () => {},
      sourceMp4: () => join(tmp, 'source.mp4'),
      jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
      ensureSourceMp4: async () => {}, downloadTo: async () => {},
      ffExec: () => {}, ffTimeoutMs: () => 1000, fmtSec: (x) => String(x),
    })
    const hit = await peekFrames(BV, v, { fresh: false })
    const mRe = readManifest(d)
    const jpgsNow = listJpgs(d)
    out.entries.peekForeign = {
      hit: { cached: hit.cached === true, times: hit.slots.map(x=>x.second) },
      remanifest: { frames: mRe.frames, times: mRe.times, files: mRe.files ?? null },
      jpgs: jpgsNow,
      extraPresent: jpgsNow.includes('user-extra.jpg'),
      reshootCalls,
    }
  }

  // ── 入口 1c：peek videoshot 路径也要拦冲突（检测必须在 videoshot 之前）────
  // 复核发现：原检测放在 ffmpeg 段，videoshot 成功即 return，绕过检测。此场景让 videoshot
  // 桩标记是否被调用，用户放的 peek-04 必须让它抛错且从未走到 videoshot。
  {
    const d = mkCase('peek-clash-vs')
    const v = { p: 1, pages: 1, dur: 60, aid: 1, cid: 1 }
    const pNames = [1, 2, 3, 4, 5].map((i) => `peek-${String(i).padStart(2, '0')}.jpg`)
    pNames.forEach((n) => putJpg(d, n))
    // 清单只记前 3 张（本批产物），用户放的 peek-04/05 不在清单、序号又超 frames=3。
    writeManifest(d, { ok: true, bv: BV, p: 1, frames: 3, files: pNames.slice(0, 3), times: [3, 15, 27, 39, 51] })
    const md5_04_before = createHash('md5').update(readFileSync(join(d, pNames[3]))).digest('hex')
    let vsCalled = 0, ffCalled = 0
    const trace = []
    const { peekFrames } = runOriginal(src, ['readPeek','peekFrames'], {
      videoDir: () => join(tmp, 'bv'),
      tagDir: (_vd, _p, _tag) => d,
      ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
      listJpgs, readManifest, writeManifest, framesBatchComplete, unprovenOverwrites,
      tryLock: async () => ({}), unlock: () => {}, waitManifest: async () => null,
      findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
      unlinkSync, join, existsSync, statSync, basename: (p) => p.split(/[\\/]/).pop(),
      videoShot: async () => { vsCalled++; trace.push('vs'); return board([3,15,27,39,51]) },
      track: () => {},
      sourceMp4: () => join(tmp, 'source.mp4'),
      jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
      ensureSourceMp4: async () => {}, downloadTo: async () => {},
      ffExec: () => { ffCalled++; trace.push('ff') }, ffTimeoutMs: () => 1000, fmtSec: (x) => String(x),
    })
    let threw = false, errMentions04 = false
    try { await peekFrames(BV, v, { fresh: true }) } catch (e) {
      threw = true
      const msg = String(e?.message || e)
      errMentions04 = msg.includes(pNames[3]) && msg.includes('没有覆盖或删除')
    }
    const md5_04_after = createHash('md5').update(readFileSync(join(d, pNames[3]))).digest('hex')
    out.entries.peekClashVs = {
      threw, errMentions04, vsCalled, ffCalled, trace,
      md5_04_same: md5_04_before === md5_04_after,
      file04Still: existsSync(join(d, pNames[3])),
    }
  }

  // ── 入口 2：grabFrames 正常路径（少帧重建 + 额外帧不混入新 manifest） ────
  {
    const d = mkCase('grab')
    gNames.forEach((n) => putJpg(d, n))
    writeManifest(d, signed(d,{ ok: true, bv: BV, p: 1, step: S, scene: false, frames: 3, times: null },gNames))
    const { grabFrames } = runOriginal(src, ['grabFrames'], {
      tuning: () => ({ maxFrames: 1000 }),
      viewOf: async () => ({ dur: 60, aid: 1, cid: 1, p: 1 }),
      parseAtTimes: () => null,
      resolveStep, atDirTag,
      videoDir: () => join(tmp, 'bv'),
      tagDir: (_vd, _p, _tag) => d,
      sourceMp4: () => join(tmp, 'source.mp4'),
      join,
      ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
      listJpgs, readManifest, writeManifest, framesCacheHit, unprovenOverwrites,
      // Astra 1324：缺帧重建覆盖盘上仍在的本批帧需 shaVerified 凭证放行；无凭证的用户帧仍受保护。
      ledgerFilesOf: () => proofSet(gNames),
      console,
      tryLock: async () => ({}), unlock: () => {},
      waitManifest: async () => null,
      provableNamesIn: () => new Set(),
      readdirSync, rmSync, basename: (s) => String(s).split(/[\\/]/).pop(), unlinkSync, existsSync, statSync,
      say: () => {},
      jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
      findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
      ensureSourceMp4: async () => {}, downloadTo: async () => {},
      frameFilesToKeep,
      // 保留 size=1 的老桩语义，同时透出真实 mtimeMs：重建用 mtime 差集登记本次产物。
      statSync: (p) => { try { const s = statSync(p); return { size: 1, mtimeMs: s.mtimeMs } } catch { return { size: 1, mtimeMs: -1 } } }, appendLedger: () => {},
      sceneTimes: () => ({ ok: false, times: [], why: 'stub' }), pickEvenly: () => [],
      track: () => {},
      ffExec: (_bin, args) => {
        // 产品代码等间隔重建先写临时目录，再从临时目录读实际名单、核冲突、rename 回来。
        //   桩照这个形状：往 pattern 所在的临时目录写本次 3 张真帧，正式目录不直接写。
        //   pattern 是 ffmpeg args 的最后一项（第三个参数是 timeout，不是 pattern）。
        const pattern = args[args.length - 1]
        const tmpDir = dirname(String(pattern))
        mkdirSync(tmpDir, { recursive: true })
        gNames.forEach((n) => writeTmpJpg(tmpDir, n))
      },
      ffTimeoutMs: () => 1000,
    })
    const hit1 = await grabFrames(BV, { step: 20 })
    putJpg(d, 'user-extra.jpg')
    const withExtra = await grabFrames(BV, { step: 20 })
    delJpg(d, gNames[1])
    const missing = await grabFrames(BV, { step: 20 })
    const mRe = readManifest(d)
    const hit2 = await grabFrames(BV, { step: 20 })
    out.entries.grab = {
      hit1: { cached: hit1.cached === true, frames: hit1.frames },
      withExtra: { cached: withExtra.cached === true },
      missing: { cached: missing.cached === true },
      rebuiltManifest: {
        frames: mRe.frames, files: mRe.files,
        hasExtra: Array.isArray(mRe.files) && mRe.files.includes('user-extra.jpg'),
      },
      rebuiltJpgs: listJpgs(d),
      hit2: { cached: hit2.cached === true },
    }
  }

  // ── 入口 2b：grab 命中回执 frames 只数本批产物，不把用户额外 JPG 算进去 ────
  // 清单 files 三项 + 磁盘额外 keep.jpg；命中返回的 frames 应走 frameFilesToKeep 口径（=3），
  // 不是全目录 JPG 数（=4）。
  {
    const d = mkCase('grab-hit-frames')
    gNames.forEach((n) => putJpg(d, n))
    putJpg(d, 'keep.jpg')
    writeManifest(d, signed(d,{ ok: true, bv: BV, p: 1, step: S, scene: false, frames: 3, times: null },gNames))
    const { grabFrames } = runOriginal(src, ['grabFrames'], {
      tuning: () => ({ maxFrames: 1000 }),
      viewOf: async () => ({ dur: 60, aid: 1, cid: 1, p: 1 }),
      parseAtTimes: () => null,
      resolveStep, atDirTag,
      videoDir: () => join(tmp, 'bv'),
      tagDir: (_vd, _p, _tag) => d,
      sourceMp4: () => join(tmp, 'source.mp4'),
      join,
      ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
      listJpgs, readManifest, writeManifest, framesCacheHit, unprovenOverwrites,
      // Astra 1324：缺帧重建覆盖盘上仍在的本批帧需 shaVerified 凭证放行；无凭证的用户帧仍受保护。
      ledgerFilesOf: () => proofSet(gNames),
      console,
      tryLock: async () => ({}), unlock: () => {},
      waitManifest: async () => null,
      provableNamesIn: () => new Set(),
      readdirSync, rmSync, basename: (s) => String(s).split(/[\\/]/).pop(), unlinkSync, existsSync, statSync,
      say: () => {},
      jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
      findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
      ensureSourceMp4: async () => {}, downloadTo: async () => {},
      frameFilesToKeep,
      // 保留 size=1 的老桩语义，同时透出真实 mtimeMs：重建用 mtime 差集登记本次产物。
      statSync: (p) => { try { const s = statSync(p); return { size: 1, mtimeMs: s.mtimeMs } } catch { return { size: 1, mtimeMs: -1 } } }, appendLedger: () => {},
      sceneTimes: () => ({ ok: false, times: [], why: 'stub' }), pickEvenly: () => [],
      track: () => {},
      ffExec: () => {},
      ffTimeoutMs: () => 1000,
    })
    const hit = await grabFrames(BV, { step: 20 })
    const jpgsNow = listJpgs(d)
    const mRe = readManifest(d)
    out.entries.grabHitFrames = {
      hit: { cached: hit.cached === true, frames: hit.frames ?? null },
      jpgs: jpgsNow,
      jpgCount: jpgsNow.length,
      keepPresent: jpgsNow.includes('keep.jpg'),
      keptCount: frameFilesToKeep(BV, jpgsNow).length,
      manifest: { frames: mRe.frames, files: mRe.files },
    }
  }

  // ── 入口 3：grabFramesLocal 正常路径（少帧重建 + 同前缀额外帧不混入） ──
  {
    const d = mkCase('local')
    const tag = 'gen-c635'
    const lNames = [1, 2, 3].map((i) => `${tag}-${String(i).padStart(2, '0')}.jpg`)
    lNames.forEach((n) => putJpg(d, n))
    writeManifest(d, { ok: true, tag, step: S, scene: false, frames: 3 })
    const lTrace = []
    const traceFrameDelete = (path) => {
      if (dirname(path) === d && basename(path).endsWith('.jpg')) lTrace.push(`del:${basename(path)}`)
    }
    const grabFramesLocal = localGrab(d, tag, {
      bound: lNames, produced: lNames,
      onStage: () => lTrace.push(`ff:${listJpgs(d).join('|')}`),
      rmSync: (p, opts) => {
        traceFrameDelete(p)
        rmSync(p, opts)
      },
      unlinkSync: (p) => {
        traceFrameDelete(p)
        unlinkSync(p)
      },
    })
    const hit1 = await grabFramesLocal('/fake.mp4', tag, 60, { step: 20 })
    // 同前缀额外帧 gen-c635-04.jpg（模拟用户自放、命名同构）：manifest.frames=3 磁盘 4 张。
    //   续修后：不按命名删，04 原字节保留、不进 manifest.files/frames、不影响下一次命中。
    //   md5_04_before/after 与 bytes_04 供 C636 断「未知文件保留原字节」。
    const n04 = `${tag}-04.jpg`
    putJpg(d, n04)
    const md5_04_before = createHash('md5').update(readFileSync(join(d, n04))).digest('hex')
    const withExtra = await grabFramesLocal('/fake.mp4', tag, 60, { step: 20 })
    const mAfterExtra = readManifest(d)
    const afterExtra = {
      frames: mAfterExtra.frames,
      files: mAfterExtra.files,
      jpgs: listJpgs(d),
      md5_04_before,
      md5_04_after: createHash('md5').update(readFileSync(join(d, n04))).digest('hex'),
      bytes_04: readFileSync(join(d, n04)).length,
    }
    const hit2 = await grabFramesLocal('/fake.mp4', tag, 60, { step: 20 })
    // 少帧：删一张 → 未命中 → 重建后 frames 仍是本次实际产物数。
    delJpg(d, lNames[1])
    const missing = await grabFramesLocal('/fake.mp4', tag, 60, { step: 20 })
    const mMissing = readManifest(d)
    const afterMissing = {
      frames: mMissing.frames,
      files: mMissing.files,
      jpgs: listJpgs(d),
      has04: listJpgs(d).includes(n04),
      md5_04_after: createHash('md5').update(readFileSync(join(d, n04))).digest('hex'),
      installedFromStage: lNames.every((name) => readFileSync(join(d, name), 'utf8') === `staged:${name}`),
    }
    const hit3 = await grabFramesLocal('/fake.mp4', tag, 60, { step: 20 })
    out.entries.local = {
      hit1: { cached: hit1.cached === true, frames: hit1.frames },
      withExtra: { cached: withExtra.cached === true },
      afterExtra: {
        frames: afterExtra.frames,
        files: afterExtra.files,
        has04: afterExtra.jpgs.includes(n04),
        md5_04_before: afterExtra.md5_04_before,
        md5_04_after: afterExtra.md5_04_after,
        bytes_04: afterExtra.bytes_04,
        jpgs: afterExtra.jpgs,
      },
      hit2: { cached: hit2.cached === true },
      missing: { cached: missing.cached === true },
      afterMissing: {
        frames: afterMissing.frames,
        files: afterMissing.files,
        has04: afterMissing.has04,
        md5_04_after: afterMissing.md5_04_after,
        jpgs: afterMissing.jpgs,
        installedFromStage: afterMissing.installedFromStage,
      },
      hit3: { cached: hit3.cached === true },
      trace: lTrace,
    }
  }

  // ── 入口 3b：非本批次命名 note.jpg 不破坏命中、不混入计数，用户文件全程保留 ──
  {
    const d = mkCase('local-foreign')
    const tag = 'gen-c635'
    const fNames = [1, 2, 3].map((i) => `${tag}-${String(i).padStart(2, '0')}.jpg`)
    fNames.forEach((n) => putJpg(d, n))
    writeManifest(d, { ok: true, tag, step: S, scene: false, frames: 3 })
    const grabFramesLocal = localGrab(d, tag, { bound: fNames, produced: fNames })
    // note.jpg 不匹配 <tag>-<NN>：既不算本批产物，也不破坏命中。
    putJpg(d, 'note.jpg')
    const noteBefore = fileHash(d, 'note.jpg')
    const withNote = await grabFramesLocal('/fake.mp4', tag, 60, { step: 20 })
    // 删一张本批帧触发重建；重建只清本批命名帧，note.jpg 留着且不进 manifest.frames。
    delJpg(d, fNames[0])
    const rebuilt = await grabFramesLocal('/fake.mp4', tag, 60, { step: 20 })
    const mRe = readManifest(d)
    const hit2 = await grabFramesLocal('/fake.mp4', tag, 60, { step: 20 })
    out.entries.localForeign = {
      withNote: { cached: withNote.cached === true, frames: withNote.frames },
      rebuilt: { cached: rebuilt.cached === true },
      after: {
        frames: mRe.frames,
        notePresent: listJpgs(d).includes('note.jpg'),
        noteUnchanged: existsSync(join(d, 'note.jpg')) && fileHash(d, 'note.jpg') === noteBefore,
        jpgs: listJpgs(d),
      },
      hit2: { cached: hit2.cached === true },
    }
  }
  // ── 入口 3c：反例一③ —— 本次产出帧数增加撞到用户同构文件时安全退出、零覆盖零删除 ──
  {
    const d = mkCase('local-clash')
    const tag = 'gen-c635'
    const fNames = [1, 2, 3].map((i) => `${tag}-${String(i).padStart(2, '0')}.jpg`)
    fNames.forEach((n) => putJpg(d, n))
    writeManifest(d, { ok: true, tag, step: S, scene: false, frames: 3 }) // 清单只有 3 帧，无 files
    const n04 = `${tag}-04.jpg`
    putJpg(d, n04)
    // 删一张本批帧造成未命中，才会走到写出/重建分支去触发冲突检测（否则 4 帧齐全直接 cached 命中）。
    delJpg(d, fNames[2])
    const md5_04_before = createHash('md5').update(readFileSync(join(d, n04))).digest('hex')
    const formalBefore = diskSnapshot(d)
    const trace = []
    let stage
    const traceFormalDelete = (path) => {
      if (dirname(path) === d && path !== stage) trace.push(`del:${basename(path)}`)
    }
    const grabFramesLocal = localGrab(d, tag, {
      bound: fNames, produced: [...fNames, n04],
      onStage: (path) => { stage = path; trace.push('ff') },
      rmSync: (p, opts) => {
        traceFormalDelete(p)
        rmSync(p, opts)
      },
      unlinkSync: (p) => {
        traceFormalDelete(p)
        unlinkSync(p)
      },
    })
    // 暂存实际产出四帧。04 无本批凭证，正式安装前应报冲突。
    let threw = false, errMsg = ''
    try { await grabFramesLocal('/fake.mp4', tag, 80, { step: 20 }) }
    catch (e) { threw = true; errMsg = String(e?.message || e) }
    out.entries.localClash = {
      threw,
      errMentions04: errMsg.includes('04'),
      errMentionsNoOverwrite: errMsg.includes('没有覆盖或删除'),
      ffCalled: Boolean(stage),
      trace,
      stageRemoved: Boolean(stage) && !existsSync(stage),
      formalUnchanged: diskSnapshot(d) === formalBefore,
      md5_04_before,
      md5_04_after: createHash('md5').update(readFileSync(join(d, n04))).digest('hex'),
      file04Still: existsSync(join(d, n04)),
    }
  }

  // ── 入口传参行为断言（DSH 20261209-2031 验收空洞）────────────────────────
  // 原 C636 的凑数对照直接在夹具里调 framesBatchComplete，没经过 grabFrames 入口，
  // 于是「生产路径必须传 nameFilter 第七参」只有注释在守：反向实验去掉第七参照样绿。
  // 这里走真 grabFrames 函数体，用捕获桩记录入口实际传参；造凑数场景
  // （2 真帧 + notes.jpg，当前凭证恶意列入异形名）：
  //   真入口记录第七参；现行 frameView/身份清单也会拦异形，故丢过滤仍不可命中。
  // 历史无 files 数量口径另用真 framesCacheHit 对照，丢过滤仍能凑数，守住原反向牙。
  {
    const d = mkCase('entry-filter')
    putJpg(d, gNames[0]); putJpg(d, gNames[1]); putJpg(d, 'notes.jpg')
    const oldCount={ ok: true, bv: BV, p: 1, step: S, scene: false, frames: 3, times: null }
    const oldNames=listJpgs(d)
    writeManifest(d,signed(d,oldCount,oldNames))
    const baseStubs = () => ({
      tuning: () => ({ maxFrames: 1000 }),
      viewOf: async () => ({ dur: 60, aid: 1, cid: 1, p: 1 }),
      parseAtTimes: () => null,
      resolveStep, atDirTag,
      videoDir: () => join(tmp, 'bv'), tagDir: (_vd, _p, _tag) => d,
      sourceMp4: () => join(tmp, 'source.mp4'), join,
      ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
      listJpgs, readManifest, writeManifest, unprovenOverwrites,
      // A-1：本批产物重建给账本凭证（notes.jpg 用户文件无凭证，受保护）。
      ledgerFilesOf: () => proofSet(gNames),
      console, tryLock: async () => ({}), unlock: () => {},
      waitManifest: async () => null, provableNamesIn: () => new Set(),
      readdirSync, rmSync, basename: (s) => String(s).split(/[\\/]/).pop(),
      unlinkSync, existsSync,
      statSync: (p) => { try { const s = statSync(p); return { size: 1, mtimeMs: s.mtimeMs } } catch { return { size: 1, mtimeMs: -1 } } },
      say: () => {}, jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
      findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
      ensureSourceMp4: async () => {}, downloadTo: async () => {}, frameFilesToKeep,
      appendLedger: () => {}, sceneTimes: () => ({ ok: false, times: [], why: 'stub' }),
      pickEvenly: () => [], track: () => {}, ffTimeoutMs: () => 1000,
      // 未命中后走重建：产品代码先写临时目录，桩往 pattern 所在临时目录写真帧，
      //   notes.jpg 不写、不记入 manifest。pattern 在 args 末项。
      ffExec: (_bin, args) => {
        const pattern = args[args.length - 1]
        const tmpDir = dirname(String(pattern))
        mkdirSync(tmpDir, { recursive: true })
        gNames.forEach((n) => writeTmpJpg(tmpDir, n))
      },
    })
    // ① 真入口（产品代码原样）：捕获桩只记第一次判定（入口初始判定），不记 waitManifest 后续调用。
    let seen = null
    const spy = (...args) => {
      if (!seen) seen = { argc: args.length, seventhIsFn: typeof args[6] === 'function' }
      return framesCacheHit(...args)
    }
    const { grabFrames } = runOriginal(src, ['grabFrames'], { ...baseStubs(), framesCacheHit: spy })
    const withFilter = await grabFrames(BV, { step: 20 })
    // ② 反向对照：恢复同一坏清单并注入漏传第七参，当前回执的成员筛仍应拦；旧数量口径另证。
    delJpg(d,gNames[2])
    writeManifest(d,signed(d,oldCount,oldNames))
    const strip = (...args) => framesCacheHit(...args.slice(0, 6))
    const { grabFrames: grabStrip } = runOriginal(src, ['grabFrames'], { ...baseStubs(), framesCacheHit: strip })
    const noFilter = await grabStrip(BV, { step: 20 })
    out.entries.entryFilter = {
      seen,
      withFilterCached: withFilter.cached === true,
      withoutFilterCached: noFilter.cached === true,
      oldWithoutFilterCached: framesCacheHit(oldCount,S,false,null,oldNames),
      oldWithFilterCached: framesCacheHit(oldCount,S,false,null,oldNames,null,(n,want)=>frameMembers('bv',{bv:BV}).accept(n,want)),
    }
  }

  // ── 第一件（派单 20261209-2147-dsh / Astra 2146 定点①②）──────────────────
  // ① 回执帧数：盘上另有命名同构的用户 BV-04。grab 无身份老清单必须拒绝冒称且保字节；
  //   有身份三张当前帧、以及 local 老清单命中仍须为三张而非四张。
  // ② at 冲突：用户预放与本次参数同名的 f_7m40s.jpg，同参但缓存未命中 →
  //   写出前拦住、点名该文件、不覆盖、原字节不变、零 ffExec。
  // ④ 估算外序列：等间隔写出必须先过 -frames:v 上限（钉在 plannedGrab 核对范围），
  //   捕获桩记录 ffExec 的 args，verify 断含 -frames:v 且值 = ceil(dur/step)。
  {
    // ①-grab：先旧无身份拒绝，再同字节有身份命中；用户 BV-04 全程不动。
    const d = mkCase('fix1-grab-frames')
    gNames.forEach((n) => putJpg(d, n))
    const n04 = `${BV}-04.jpg`
    putJpg(d, n04)
    const md5_04_before = createHash('md5').update(readFileSync(join(d, n04))).digest('hex')
    writeManifest(d, { ok: true, bv: BV, p: 1, step: S, scene: false, frames: 3, files: null, times: null })
    const { grabFrames: grabNoFiles } = runOriginal(src, ['grabFrames'], {
      tuning: () => ({ maxFrames: 1000 }),
      viewOf: async () => ({ dur: 60, aid: 1, cid: 1, p: 1 }),
      parseAtTimes: () => null, resolveStep, atDirTag,
      videoDir: () => join(tmp, 'bv'), tagDir: (_vd, _p, _tag) => d,
      sourceMp4: () => join(tmp, 'source.mp4'), join,
      ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
      listJpgs, readManifest, writeManifest, framesCacheHit, unprovenOverwrites, console,
      tryLock: async () => ({}), unlock: () => {}, waitManifest: async () => null,
      provableNamesIn: () => new Set(), readdirSync, rmSync,
      basename: (s) => String(s).split(/[\\/]/).pop(), unlinkSync, existsSync, statSync,
      say: () => {}, jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
      findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
      ensureSourceMp4: async () => {}, downloadTo: async () => {}, frameFilesToKeep,
      statSync: (p) => { try { const s = statSync(p); return { size: 1, mtimeMs: s.mtimeMs } } catch { return { size: 1, mtimeMs: -1 } } },
      appendLedger: () => {}, sceneTimes: () => ({ ok: false, times: [], why: 'stub' }),
      pickEvenly: () => [], track: () => {}, ffExec: (_bin,args) => {const td=dirname(args.at(-1)); for(const n of gNames) writeTmpJpg(td,n)}, ffTimeoutMs: () => 1000,
    })
    let legacyRefused=false
    try { await grabNoFiles(BV,{step:20}) } catch(e){ if(!String(e.message).includes('没有覆盖或删除')) throw e; legacyRefused=true }
    const legacyPreserved = gNames.every(n=>readFileSync(join(d,n),'utf8')==='fake-jpg')
    writeManifest(d,signed(d,{ok:true,bv:BV,p:1,step:S,scene:false,frames:3,times:null},gNames))
    const grabHit = await grabNoFiles(BV, { step: 20 })
    out.entries.fix1Grab = {
      legacyRefused, legacyPreserved,
      cached: grabHit.cached === true,
      frames: grabHit.frames ?? null,
      jpgCount: listJpgs(d).length,
      md5_04_same: md5_04_before === createHash('md5').update(readFileSync(join(d, n04))).digest('hex'),
    }

    // ①-local：老清单无 files + 用户 gen-04
    const dl = mkCase('fix1-local-frames')
    const tag = 'gen-c635'
    const lNames = [1, 2, 3].map((i) => `${tag}-${String(i).padStart(2, '0')}.jpg`)
    lNames.forEach((n) => putJpg(dl, n))
    const l04 = `${tag}-04.jpg`
    putJpg(dl, l04)
    writeManifest(dl, { ok: true, tag, step: S, scene: false, frames: 3 })
    const localNoFiles = localGrab(dl, tag)
    const localHit = await localNoFiles('/fake.mp4', tag, 60, { step: 20 })
    out.entries.fix1Local = {
      cached: localHit.cached === true,
      frames: localHit.frames ?? null,
      jpgCount: listJpgs(dl).length,
    }

    // ②-at 冲突：用户预放 f_7m40s.jpg（460s），manifest 未命中 → 冲突退出
    const da = mkCase('fix2-at-clash')
    const atName = 'f_7m40s.jpg'
    putJpg(da, atName)
    const md5_at_before = createHash('md5').update(readFileSync(join(da, atName))).digest('hex')
    writeManifest(da, { ok: true, bv: BV, p: 1, step: S, scene: false, frames: 1, files: null, times: [460] })
    let atFf = 0
    let atThrew = false, atErr = ''
    const { grabFrames: grabAt } = runOriginal(src, ['grabFrames'], {
      tuning: () => ({ maxFrames: 1000 }),
      viewOf: async () => ({ dur: 900, aid: 1, cid: 1, p: 1 }),
      parseAtTimes: () => [460], resolveStep, atDirTag: () => 'at-460',
      videoDir: () => join(tmp, 'bv'), tagDir: (_vd, _p, _tag) => da,
      sourceMp4: () => join(tmp, 'source.mp4'), join,
      ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
      listJpgs, readManifest, writeManifest, framesCacheHit: () => false, unprovenOverwrites, console,
      tryLock: async () => ({}), unlock: () => {}, waitManifest: async () => null,
      provableNamesIn: () => new Set(), readdirSync, rmSync,
      basename: (s) => String(s).split(/[\\/]/).pop(), unlinkSync, existsSync, statSync,
      say: () => {}, jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
      findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
      ensureSourceMp4: async () => {}, downloadTo: async () => {}, frameFilesToKeep,
      statSync: (p) => { try { const s = statSync(p); return { size: 1, mtimeMs: s.mtimeMs } } catch { return { size: 1, mtimeMs: -1 } } },
      appendLedger: () => {}, sceneTimes: () => ({ ok: false, times: [], why: 'stub' }),
      pickEvenly: () => [], track: () => {},
      ffExec: () => { atFf += 1 }, ffTimeoutMs: () => 1000,
    })
    try { await grabAt(BV, { at: '460' }) } catch (e) { atThrew = true; atErr = String(e?.message || e) }
    out.entries.fix2At = {
      threw: atThrew,
      errMentionsName: atErr.includes('f_7m40s.jpg'),
      errMentionsNoOverwrite: atErr.includes('没有覆盖或删除'),
      ffCalls: atFf,
      atFileStill: existsSync(join(da, atName)),
      md5_same: md5_at_before === createHash('md5').update(readFileSync(join(da, atName))).digest('hex'),
    }

    // ④-临时目录实际名单（DSH 2218 返修）：ffmpeg 写临时目录，按实际产出名单核冲突再 rename。
    //   两个子场景：actual=ffmpeg 只写 2 张、用户第 3 张在正式目录 → 不误报、临时 2 张落盘；
    //   clash=ffmpeg 写到与用户同名的第 3 张 → 按实际名单判冲突、退出、用户字节不变。
    const grabTmpStubs = (df, writeNames, manifest, onArgs, dur = 60) => ({
      tuning: () => ({ maxFrames: 1000 }),
      viewOf: async () => ({ dur, aid: 1, cid: 1, p: 1 }),
      parseAtTimes: () => null, resolveStep, atDirTag,
      videoDir: () => join(tmp, 'bv'), tagDir: (_vd, _p, _tag) => df,
      sourceMp4: () => join(tmp, 'source.mp4'), join,
      ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
      listJpgs, readManifest: (d) => readManifest(d) || manifest, writeManifest, framesCacheHit: () => false,
      unprovenOverwrites, console,
      tryLock: async () => ({}), unlock: () => {}, waitManifest: async () => null,
      provableNamesIn: () => new Set(), readdirSync, rmSync,
      basename: (s) => String(s).split(/[\\/]/).pop(), unlinkSync, existsSync, statSync,
      say: () => {}, jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
      findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
      ensureSourceMp4: async () => {}, downloadTo: async () => {}, frameFilesToKeep,
      statSync: (p) => { try { const s = statSync(p); return { size: 1, mtimeMs: s.mtimeMs } } catch { return { size: 1, mtimeMs: -1 } } },
      appendLedger: () => {}, sceneTimes: () => ({ ok: false, times: [], why: 'stub' }),
      pickEvenly: () => [], track: () => {},
      ffExec: (_bin, args) => {
        const pattern = args[args.length - 1]
        if (onArgs) onArgs(args.map(String), String(pattern))
        const tmpDir = dirname(String(pattern))
        mkdirSync(tmpDir, { recursive: true })
        writeNames.forEach((n) => writeTmpJpg(tmpDir, n))
      },
      ffTimeoutMs: () => 1000,
    })

    // actual：用户第 3 张在正式目录；ffmpeg 只在临时目录写真帧 01/02（模拟 dur=61 只产 3 帧、
    //   ceil 会算 4 的情形）。按实际名单核 → 不碰用户 03，临时 2 张 rename 落正式目录。
    const dfActual = mkCase('fix4-actual-list')
    const u03 = `${BV}-03.jpg`
    putJpg(dfActual, u03)
    const md5_u03_before = createHash('md5').update(readFileSync(join(dfActual, u03))).digest('hex')
    let ffPatternDf = null
    const { grabFrames: grabActual } = runOriginal(src, ['grabFrames'],
      grabTmpStubs(dfActual, gNames.slice(0, 2), { ok: true, frames: 3, files: null },
        (_args, pattern) => { ffPatternDf = pattern }))
    let dfThrew = false
    try { await grabActual(BV, { step: 20 }) } catch { dfThrew = true }
    out.entries.fix4Actual = {
      threw: dfThrew,
      patternIsTemp: typeof ffPatternDf === 'string' && ffPatternDf.includes('.grab-tmp-'),
      writtenLanded: gNames.slice(0, 2).every((n) => existsSync(join(dfActual, n))),
      user03Still: existsSync(join(dfActual, u03)),
      user03Same: md5_u03_before === createHash('md5').update(readFileSync(join(dfActual, u03))).digest('hex'),
    }

    // clash：用户第 3 张在正式目录；ffmpeg 在临时目录写到同名第 3 张。manifest.files 只列 01/02，
    //   按实际名单核 → BV-03 无凭证 → 抛错、不 rename、用户 03 字节不变、pattern 仍是临时目录。
    const dfClash = mkCase('fix4-actual-clash')
    putJpg(dfClash, u03)
    const md5_c03_before = createHash('md5').update(readFileSync(join(dfClash, u03))).digest('hex')
    let clashPattern = null, clashErr = ''
    const { grabFrames: grabClash } = runOriginal(src, ['grabFrames'],
      grabTmpStubs(dfClash, gNames, { ok: true, frames: 3, files: gNames.slice(0, 2) },
        (_args, pattern) => { clashPattern = pattern }))
    let clashThrew = false
    try { await grabClash(BV, { step: 20 }) } catch (e) { clashThrew = true; clashErr = String(e?.message || e) }
    out.entries.fix4Clash = {
      threw: clashThrew,
      errMentionsName: clashErr.includes(u03),
      errMentionsNoOverwrite: clashErr.includes('没有覆盖或删除'),
      patternIsTemp: typeof clashPattern === 'string' && clashPattern.includes('.grab-tmp-'),
      user03Still: existsSync(join(dfClash, u03)),
      user03Same: md5_c03_before === createHash('md5').update(readFileSync(join(dfClash, u03))).digest('hex'),
    }

    // ceil 误报反例：dur=61/step=20 → ceil=4，但真实帧只有 3 张；用户合法放 BV-04。
    //   旧 ceil 口径 plannedGrab=[01..04]，BV-04 序号4 > frames3 → 误报冲突；
    //   新实际名单只有 [01..03]，不碰用户 04 → 不抛、3 帧落盘、用户 04 字节不变。
    //   这条把牙从 patternIsTemp 移到 threw：旧口径必红（误报）、新口径必绿。
    const dfCeil = mkCase('fix4-ceil-no-misfire')
    const u04 = `${BV}-04.jpg`
    putJpg(dfCeil, u04)
    const md5_u04_before = createHash('md5').update(readFileSync(join(dfCeil, u04))).digest('hex')
    let ceilPattern = null, ceilErr = ''
    const { grabFrames: grabCeil } = runOriginal(src, ['grabFrames'],
      grabTmpStubs(dfCeil, gNames.slice(0, 3),
        { ok: true, frames: 3, files: gNames.slice(0, 3) },
        (_args, pattern) => { ceilPattern = pattern }, 61))
    let ceilThrew = false
    try { await grabCeil(BV, { step: 20 }) } catch (e) { ceilThrew = true; ceilErr = String(e?.message || e) }
    out.entries.fix4Ceil = {
      threw: ceilThrew,
      errMentionsName: ceilErr.includes(u04),
      patternIsTemp: typeof ceilPattern === 'string' && ceilPattern.includes('.grab-tmp-'),
      writtenLanded: gNames.slice(0, 3).every((n) => existsSync(join(dfCeil, n))),
      user04Still: existsSync(join(dfCeil, u04)),
      user04Same: md5_u04_before === createHash('md5').update(readFileSync(join(dfCeil, u04))).digest('hex'),
    }
  }

  // ── DSH 2218 第四、五条：等锁回读断言 + --out 场景实测 ────────────────────
  {
    // ④b local 等锁回读：入口 m0 不完整（清单列了不存在的第5张→未命中），拿不到锁，
    //   waitManifest 回调传入**新对象** m（清单 01-03），回读 frames 必须走 localCount(m)=3。
    //   牙：m0.frames=5、盘上 batchJpgs 含用户04=4 张，若错用 m0.frames 或目录数就露馅。
    const dw = mkCase('fix-wait-read-local')
    const tag = 'gen-c635'
    const lNames = [1, 2, 3].map((i) => `${tag}-${String(i).padStart(2, '0')}.jpg`)
    lNames.forEach((n) => putJpg(dw, n))
    putJpg(dw, `${tag}-04.jpg`)
    const m0Partial = { ok: true, tag, step: S, frames: 5, files: [...lNames, `${tag}-04.jpg`, `${tag}-05.jpg`] }
    const mFromWait = { ok: true, tag, step: S, frames: 3, files: lNames }
    let waitCalls = 0
    writeManifest(dw, m0Partial)
    const localWait = localGrab(dw, tag, {
      tryLock: async () => null,
      sleep: async () => {
        writeManifest(dw, mFromWait)
      },
      waitManifest: async (dir, hit, opts) => {
        waitCalls += 1
        return waitManifest(dir, hit, opts)
      },
    })
    let waitThrew = false, waitErr = ''
    let waitRes = null
    try { waitRes = await localWait('/fake.mp4', tag, 60, { step: 20 }) } catch (e) { waitThrew = true; waitErr = String(e?.message || e) }
    out.entries.fixWaitReadLocal = {
      threw: waitThrew,
      err: waitErr,
      cached: waitRes?.cached === true,
      frames: waitRes?.frames ?? null,
      waitCalls,
      fromNewObject: m0Partial.frames === 5 && mFromWait.frames === 3,
    }

    // ⑤ --out 实测：dir 来自 outDir（不是 tagDir）；jpgs() 读 outDir，unprovenOverwrites
    //   第三参依赖目录。outDir=dOut 放用户 BV-01（无凭证），tagDir 故意返回空目录 dOther：
    //   若产品读 tagDir 目录则冲突检测看不到 01、不会抛；正确读 outDir 必抛且用户字节不变。
    const dOut = mkCase('fix-out-user-dir')
    const dOther = mkCase('fix-out-wrong-tagdir')
    putJpg(dOut, gNames[0])
    const md5_out01_before = createHash('md5').update(readFileSync(join(dOut, gNames[0]))).digest('hex')
    let outPattern = null
    const mOut = { ok: true, bv: BV, p: 1, step: S, scene: false, frames: 0, files: [] }
    const { grabFrames: grabOut } = runOriginal(src, ['grabFrames'], {
      tuning: () => ({ maxFrames: 1000 }),
      viewOf: async () => ({ dur: 60, aid: 1, cid: 1, p: 1 }),
      parseAtTimes: () => null, resolveStep, atDirTag,
      videoDir: () => join(tmp, 'bv'), tagDir: (_vd, _p, _tag) => dOther,
      sourceMp4: () => join(tmp, 'source.mp4'), join,
      ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
      listJpgs, readManifest: () => mOut, writeManifest: () => {}, framesCacheHit: () => false,
      unprovenOverwrites, console,
      tryLock: async () => ({}), unlock: () => {}, waitManifest: async () => null,
      provableNamesIn: () => new Set(), readdirSync, rmSync,
      basename: (s) => String(s).split(/[\\/]/).pop(), unlinkSync, existsSync, statSync,
      say: () => {}, jget: async () => ({ data: { durl: [{ url: 'http://fake' }] } }),
      findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
      ensureSourceMp4: async () => {}, downloadTo: async () => {}, frameFilesToKeep,
      statSync: (p) => { try { const s = statSync(p); return { size: 1, mtimeMs: s.mtimeMs } } catch { return { size: 1, mtimeMs: -1 } } },
      appendLedger: () => {}, sceneTimes: () => ({ ok: false, times: [], why: 'stub' }),
      pickEvenly: () => [], track: () => {}, ffTimeoutMs: () => 1000,
      ffExec: (_bin, args) => {
        const pattern = args[args.length - 1]
        if (outPattern === null) outPattern = String(pattern)
        const tmpDir = dirname(String(pattern))
        mkdirSync(tmpDir, { recursive: true })
        gNames.slice(0, 2).forEach((n) => writeTmpJpg(tmpDir, n))
      },
    })
    let outThrew = false, outErr = ''
    try { await grabOut(BV, { step: 20, outDir: dOut }) } catch (e) { outThrew = true; outErr = String(e?.message || e) }
    out.entries.fixOutDir = {
      threw: outThrew,
      errMentionsName: outErr.includes(gNames[0]),
      patternInOutDir: typeof outPattern === 'string' && outPattern.startsWith(dOut) && outPattern.includes('.grab-tmp-'),
      user01Still: existsSync(join(dOut, gNames[0])),
      user01Same: md5_out01_before === createHash('md5').update(readFileSync(join(dOut, gNames[0]))).digest('hex'),
      otherDirUntouched: listJpgs(dOther).length === 0,
    }
  }

  // ── A-2（Astra 1021）：dur=0 生产入口不得静默跳过冲突检测 ──────────────────
  // 生产 cmd frames 传 dur=0。保留两种时长探测桩及真实调用数供旧判据比较，
  // 同时让媒体替身在暂存阶段真正产出冲突的第 04 帧。
  {
    const tag = 'gen-a2'
    const mkA2 = async (caseName, probe, withCollision = true) => {
      const d = mkCase(caseName)
      const names = [1, 2, 3].map((i) => `${tag}-${String(i).padStart(2, '0')}.jpg`)
      names.forEach((n) => putJpg(d, n))
      const n04 = `${tag}-04.jpg`
      putJpg(d, n04)
      // 删 01 造成未命中（否则齐全直接 cached 命中、走不到写出检测）。
      delJpg(d, names[0])
      writeManifest(d, { ok: true, tag, step: S, frames: 3 })
      const md5_04_before = createHash('md5').update(readFileSync(join(d, n04))).digest('hex')
      const formalBefore = diskSnapshot(d)
      let stage
      let ffCalled = 0, probeCalls = 0
      const grabFramesLocal = localGrab(d, tag, {
        bound: names, produced: withCollision ? [...names, n04] : names,
        onStage: (path) => { stage = path; ffCalled++ },
        probeDur: (_mp4, _ff) => { probeCalls++; return probe },
      })
      let threw = false, err = ''
      let result
      try { result = await grabFramesLocal('/fake.mp4', tag, 0, { step: 20, outDir: d }) }
      catch (e) { threw = true; err = String(e?.message || e) }
      return {
        threw,
        errMentions04: err.includes(n04),
        errMentionsNoOverwrite: err.includes('没有覆盖或删除'),
        ffCalled, probeCalls,
        stageRemoved: Boolean(stage) && !existsSync(stage),
        formalUnchanged: diskSnapshot(d) === formalBefore,
        resultFrames: result?.frames ?? null,
        installedFramesMatch: names.every((name) => existsSync(join(d, name)) &&
          readFileSync(join(d, name), 'utf8') === `staged:${name}`),
        manifestFiles: readManifest(d)?.files ?? null,
        file04Still: existsSync(join(d, n04)),
        md5_04_before,
        md5_04_after: createHash('md5').update(readFileSync(join(d, n04))).digest('hex'),
      }
    }
    out.entries.a2Probed = await mkA2('a2-probed', 80)
    out.entries.a2Unknown = await mkA2('a2-unknown', null)
    out.entries.a2NoOverlap = await mkA2('a2-no-overlap', null, false)
  }
} catch (e) {
  out.ok = false
  out.error = String((e && e.stack) || e)
} finally {
  if (tmp) { try { rmSync(tmp, { recursive: true, force: true }) } catch {} }
}

process.stdout.write(`${JSON.stringify(out)}\n`)
