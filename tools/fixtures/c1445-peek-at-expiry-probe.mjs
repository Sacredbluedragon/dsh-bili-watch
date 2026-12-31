import {businessPorts,board} from './bv-fixture-ports.mjs'
import { acquirePeek } from '../../lib/media-acquisition.mjs'
import {peekNames,peekSlots} from '../../lib/peek-observation.mjs'
import {hashesOf} from '../../lib/save-frames.mjs'
/**
 * 派单 20261212-1445-DSH：核实后台期限淘汰（autoCleanCache）对 BV 的 peek/--at 产物是否漏收。
 *
 * 隔离 mkdtemp 根，不碰生产缓存。三件事：
 *   1. writeSide：抠 look.mjs 的 peekFrames 真函数体、stub 网络/ffmpeg 走 videoshot 分支，
 *      证明 peek 批次 manifest.files/帧名由真生产者写出（at 写侧已由 c642 C642AtWriteSide 证明）。
 *   2. 三组 × 两模式：peek / at / bvControl(标准 BV 帧对照)，各做 clean(全有据) 与 mixed(混入 notes.txt)。
 *      批次 at/mtime 老化到 8 天前（cutoff=1 天前），具备到期资格。
 *   3. 每组真跑：isOwnedEntry(整棵判定)、抠 walkEntries 真跑看 entries 是否含批次帧、
 *      真起 index.js 子进程打 /status 触发 autoCleanCache 读回执与磁盘存在性。
 *
 * 两个漏收假设：
 *   H1（整棵全或无）：mixed 混入无证 notes.txt → dirIsProvablyOurs(BV) false → walkEntries 不递归
 *      → 批次任何文件都不进 entries → removed=0，回执连 protectedNames 都没有（静默漏收）。
 *   H2（成员识别器）：clean 的 peek/at 帧名不匹配默认 frameMembers('bv') → verifyBatch.removable 空
 *      → 帧被判 batch-not-removable 保留 → removed=0。bvControl 用 <BV>-NN.jpg 帧名应能收，作对照。
 *
 * stdout 一行 C1445_JSON=<json>。
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, utimesSync, truncateSync, statSync, readFileSync, readdirSync, lstatSync, copyFileSync, constants as fsConstants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename, relative } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX = join(ROOT, 'index.js')
const CHILD = join(HERE, 'c1a1a2-child.mjs')
const { SPECIAL_ROOT_NAME } = await import(pathToFileURL(join(ROOT, 'lib/special-root.mjs')).href)
const { CACHE_MARK } = await import(pathToFileURL(join(ROOT, 'lib/consts.mjs')).href)
const { writeManifest, readManifest, ledgerFilesOf } = await import(pathToFileURL(join(ROOT, 'lib/frames.mjs')).href)
const { frameMembers } = await import(pathToFileURL(join(ROOT, 'lib/frame-members.mjs')).href)
const { atDirTag } = await import(pathToFileURL(join(ROOT, 'lib/media.mjs')).href)
const { isOwnedEntry } = await import(pathToFileURL(join(ROOT, 'lib/cache-own.mjs')).href)
const { verifyBatch } = await import(pathToFileURL(join(ROOT, 'lib/batch-retire.mjs')).href)

const lookSrc = readFileSync(join(ROOT, 'tools', 'look.mjs'), 'utf8')
const indexSrc = readFileSync(IDX, 'utf8')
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

// 抠 peekFrames 真函数体、走 videoshot 分支写 manifest + 帧，证明产物形态来自真生产者。
function makePeekWriteSide(d, times) {
  const made = times.map((_, i) => `peek-${String(i + 1).padStart(2, '0')}.jpg`)
  const stubs = {
    acquirePeek,peekNames,peekSlots,hashesOf,mkdtempSync,tmpdir,rmSync,fsConstants,copyFileSync,readdirSync,lstatSync,statSync,
    frameMembers,
    tagDir: () => d, videoDir: () => join(d, 'bv'),
    ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
    listJpgs: (dd) => { try { return readdirSync(dd).filter((n) => /\.jpg$/i.test(n)) } catch { return [] } },
    readManifest: (dd) => readManifest(dd),
    framesBatchComplete: () => false, // 未命中 → 走真重建分支
    tryLock: async () => ({}), waitManifest: async () => null, sleep: async () => {},
    findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
    unprovenOverwrites: () => [], ledgerFilesOf,
    videoShot:async()=>board(times),download:async(_url,path)=>writeFileSync(path,"board"),
    ffExec:(_bin,args)=>{const p=args.at(-1);writeFileSync(p,"fake");truncateSync(p,64)},
    track: () => {}, sourceMp4: () => join(d, 'source.mp4'),
    ensureSourceMp4: async () => {}, jget: async () => ({}), downloadTo: async () => {},
    fmtSec: (t) => String(t), basename: (s) => String(s).split(/[\\/]/).pop(), join,
    existsSync, writeManifest: (dd, info, at) => writeManifest(dd, info, at),
    recordFrameBindings: () => {}, unlock: () => {}, console: { log() {}, error() {} },
  }
  return {grab:businessPorts(stubs).peekFrames,made}
}

// 抠 index.js 的 walkEntries 真函数体，注入真 isOwnedEntry，看批次帧是否进 entries。
function makeWalk() {
  const stubs = { isOwnedEntry, readdirSync, lstatSync: (p) => statSync(p), join }
  const keys = Object.keys(stubs)
  const body = fnBody(indexSrc, 'walkEntries') + '\nreturn { walkEntries }'
  return new Function(...keys, body)(...keys.map((k) => stubs[k])).walkEntries
}

const tmpRoots = []
const NOW = Date.now()
const DAY = 86400000
const stamp = (daysAgo) => (NOW - daysAgo * DAY) / 1000
const BV = 'BV1ccccccccc'
const baseEnv = (over) => {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME']) delete env[k]
  return { ...env, ...over }
}
function makeRoot(tag) {
  const root = mkdtempSync(join(tmpdir(), 'c1445-' + tag + '-'))
  tmpRoots.push(root)
  const cache = join(root, SPECIAL_ROOT_NAME)
  const home = join(root, 'home'); const deps = join(root, 'deps')
  mkdirSync(cache, { recursive: true }); mkdirSync(home, { recursive: true }); mkdirSync(deps, { recursive: true })
  writeFileSync(join(cache, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  return { tag, root, cache, home, deps, cfg: join(deps, 'cache-config.json') }
}
function writeCfg(s, { days, maxMb = 1000000, mode = 'permanent' }) {
  writeFileSync(s.cfg, JSON.stringify({ days, maxMb, autoClean: true, deleteMode: mode }))
}
function runStatus(s, watchPaths) {
  const plan = { calls: [{ method: 'GET', path: '/api/bili-watch/status' }], watchPaths }
  const r = spawnSync(process.execPath, [CHILD, JSON.stringify(plan), IDX], {
    env: baseEnv({ DSH_HOME: s.home, BILI_WATCH_CACHE: s.cache, BILI_WATCH_DEPS: s.deps }),
    encoding: 'utf8', timeout: 90000, cwd: ROOT, maxBuffer: 8 * 1024 * 1024,
  })
  const lines = String(r.stdout || '').trim().split('\n').filter(Boolean)
  let parsed = null
  try { parsed = JSON.parse(lines[lines.length - 1]) } catch {}
  const call0 = parsed && parsed.calls && parsed.calls[0]
  const cache = call0 && call0.payload && call0.payload.data && call0.payload.data.cache
  const paths = (call0 && call0.files || [])
  return {
    rc: r.status, code: call0 ? call0.code : null,
    lastAutoClean: cache && cache.lastAutoClean,
    exists: paths.map((f) => !!f.exists),
    stderrTail: String(r.stderr || '').slice(-200),
  }
}
// 在 <BV>/frames/p1/<batch> 造完整批次：真 writeManifest(at 过期) + meta boundFiles sha256 + 真 JPG。
function makeBatch(s, { bv = BV, batch, names, times, atDays, mtimeDays, intruder = false }) {
  const dir = join(s.cache, bv, 'frames', 'p1', batch)
  mkdirSync(dir, { recursive: true })
  const jpgs = names.map((n) => {
    const p = join(dir, n)
    writeFileSync(p, n); truncateSync(p, 64)
    utimesSync(p, stamp(mtimeDays), stamp(mtimeDays))
    return p
  })
  let note = null
  if (intruder) {
    note = join(dir, 'notes.txt')
    writeFileSync(note, 'user note'); truncateSync(note, 64)
    utimesSync(note, stamp(mtimeDays), stamp(mtimeDays))
  }
  writeManifest(dir, { ok: true, bv, p: 1, frames: names.length, files: names, times }, NOW - atDays * DAY)
  const mf = join(dir, 'manifest.json')
  utimesSync(mf, stamp(mtimeDays), stamp(mtimeDays))
  const bound = jpgs.map((p) => {
    const name = basename(p)
    return { name, dir, bytes: statSync(p).size, sha256: createHash('sha256').update(readFileSync(p)).digest('hex') }
  })
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ ledgerVersion: 2, files: bound.map((b) => ({ name: b.name })), boundFiles: bound }))
  return { dir, jpgs, note, mf, meta: join(dir, 'meta.json') }
}

const out = { fatal: null, writeSide: {}, cases: {} }
try {
  const walkEntries = makeWalk()

  // 1. writeSide：真跑 peekFrames 写侧，核 manifest.files 帧名形态。
  {
    const s = makeRoot('writeside')
    const wd = join(s.cache, BV, 'frames', 'p1', 'peek')
    mkdirSync(wd, { recursive: true })
    const p = makePeekWriteSide(wd, [3, 13, 26, 39, 52])
    let ran = true, err = ''
    try { await p.grab(BV, {cid:123,p:1,pages:1}) } catch (e) { ran = false; err = String(e && e.stack || e).slice(0, 300) }
    const m = readManifest(wd) || {}
    out.writeSide.peek = {
      ran, err, files: Array.isArray(m.files) ? m.files : [], times: Array.isArray(m.times) ? m.times : [],
      expect: p.made, hasBv: m.bv === BV,
      match: JSON.stringify(m.files) === JSON.stringify(p.made),
    }
  }

  // 2. 三组 × 两模式。
  for (const kind of ['peek', 'at', 'bvControl']) {
    out.cases[kind] = {}
    for (const mode of ['clean', 'mixed']) {
      const s = makeRoot(kind + '-' + mode)
      writeCfg(s, { days: 1 })
      let batch, names, times
      if (kind === 'peek') {
        names = frameMembers('peek').names(5); times = [3, 13, 26, 39, 52]; batch = 'peek'
      } else if (kind === 'at') {
        times = [750]; names = frameMembers('at', { times }).names(); batch = atDirTag(times)
      } else {
        names = frameMembers('bv', { bv: BV }).names(5); times = null; batch = '2s'
      }
      const b = makeBatch(s, { batch, names, times, atDays: 8, mtimeDays: 8, intruder: mode === 'mixed' })
      const ownedBvDir = isOwnedEntry(s.cache, join(s.cache, BV))
      const entries = walkEntries(s.cache)
      const relOf = (p) => relative(s.cache, p).replace(/\\/g, '/')
      const batchPrefix = relOf(b.dir)
      const entriesInBatch = entries.filter((e) => relOf(e.path).startsWith(batchPrefix + '/'))
      // 删前直接调真 verifyBatch（默认 frameMembers('bv')），看成员识别器认不认 peek/at 帧名。
      const vd = verifyBatch(b.dir, { bv: BV, lockVerdict: () => null })
      const vDirect = {
        memberNames: vd.memberNames, removable: vd.removable, keep: vd.keep,
        unregistered: vd.unregisteredMembers, unproven: vd.unprovenMembers,
        manifestAt: vd.manifestAt, frames: vd.frames, allProven: vd.allProven,
      }
      const watch = [...b.jpgs, b.mf, b.meta]
      if (b.note) watch.push(b.note)
      const r = runStatus(s, watch)
      out.cases[kind][mode] = {
        batch, names,
        ownedBvDir, // BV 目录整棵可证？H1
        entriesTotal: entries.length,
        entriesInBatch: entriesInBatch.map((e) => relOf(e.path)),
        vDirect,
        removed: r.lastAutoClean && r.lastAutoClean.removed,
        bytes: r.lastAutoClean && r.lastAutoClean.bytes,
        receiptKeys: r.lastAutoClean ? Object.keys(r.lastAutoClean) : null,
        batchVerdictsRaw: r.lastAutoClean && r.lastAutoClean.batchVerdicts || [],
        protectedNamesRaw: r.lastAutoClean && r.lastAutoClean.protectedNames || [],
        batchVerdicts: (r.lastAutoClean && r.lastAutoClean.batchVerdicts || []).filter((v) => v.dir === batchPrefix || v.dir.startsWith(batchPrefix)),
        protectedNames: (r.lastAutoClean && r.lastAutoClean.protectedNames || []).filter((p) => p.name.startsWith(batchPrefix)),
        framesGone: b.jpgs.map((p) => !existsSync(p)),
        noteAlive: b.note ? existsSync(b.note) : null,
        manifestAlive: existsSync(b.mf),
        rc: r.rc, code: r.code, stderrTail: r.stderrTail,
      }
    }
  }
} catch (e) {
  out.fatal = String(e && e.stack || e)
} finally {
  for (const d of tmpRoots) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
}
process.stdout.write('C1445_JSON=' + JSON.stringify(out))
