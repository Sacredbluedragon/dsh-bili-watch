import {businessPorts,board} from './bv-fixture-ports.mjs'
/**
 * C642/C643/C644/C645 取证夹具：件 C 生产接线 + 件 D at 口径（DSH 20261210-1023/1148）。
 *
 * 真起 index.js 子进程（c1a1a2-child.mjs）打 /api/bili-watch/status 触发启动 autoCleanCache，
 * 从 data.cache.lastAutoClean 读回执，watchPaths 真读磁盘存在性。mkdtemp 隔离根，不碰真实缓存。
 * 另真 import lib 函数做四类生产者正例、at/mtime 相反场景、verifyBatch 反向实验。
 * stdout 一行 C642_LIVE_JSON=<json>。
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, utimesSync, truncateSync, statSync, readFileSync, readdirSync, renameSync, lstatSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX = join(ROOT, 'index.js')
const CHILD = join(HERE, 'c1a1a2-child.mjs')
const { SPECIAL_ROOT_NAME } = await import(pathToFileURL(join(ROOT, 'lib/special-root.mjs')).href)
const { CACHE_MARK } = await import(pathToFileURL(join(ROOT, 'lib/consts.mjs')).href)
const { writeManifest, readManifest, ledgerFilesOf, listJpgs, frameFilesToKeep } = await import(pathToFileURL(join(ROOT, 'lib/frames.mjs')).href)
const { resolveStep, atDirTag, framesCacheHit } = await import(pathToFileURL(join(ROOT, 'lib/media.mjs')).href)
const { frameMembers, countAccepted } = await import(pathToFileURL(join(ROOT, 'lib/frame-members.mjs')).href)
const { frameView } = await import(pathToFileURL(join(ROOT, 'lib/frame-view.mjs')).href)
const { selectedCid,batchProof } = await import(pathToFileURL(join(ROOT,'lib/frame-source.mjs')).href)
const { hashesOf } = await import(pathToFileURL(join(ROOT,'lib/save-frames.mjs')).href)
// 抠 look.mjs 的 grabFrames 真函数体跑 at 分支（同 c641 夹具机制），验写侧分流一致。
const lookSrc = readFileSync(join(ROOT, 'tools', 'look.mjs'), 'utf8')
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
function makeGrabAt(d, { times }) {
  const stubs = {
    selectedCid,batchProof,hashesOf,lstatSync,mkdtempSync,tmpdir:()=>d,
    selectedMedia: async (_bv,_v,_mp4,dest)=>{const bytes=Buffer.from('synthetic source');writeFileSync(dest,bytes);return {retained:false,hash:createHash('sha256').update(bytes).digest('hex')}},
    tuning: () => ({ maxFrames: 1000 }),
    viewOf: async () => ({ dur: 60, aid: 1, cid: 1, p: 1 }),
    parseAtTimes: () => times,
    resolveStep, atDirTag,
    videoDir: () => join(d, 'bv'), tagDir: (_vd, _p, _tag) => d,
    sourceMp4: () => join(d, 'source.mp4'), join,
    ensureDir: (dd) => mkdirSync(dd, { recursive: true }),
    listJpgs, readManifest: (dir) => readManifest(dir),
    writeManifest: (dir, info, at) => writeManifest(dir, info, at),
    // 无 files 清单、无预置命中 → framesCacheHit 假，强制走重建，真跑 at 抽帧 + writeManifest。
    framesCacheHit: () => false,
    unprovenOverwrites: () => [],
    console: { error: () => {}, log: () => {} },
    tryLock: async () => ({}), unlock: () => {},
    waitManifest: async () => null, sleep: async () => {},
    provableNamesIn: () => new Set(),
    readdirSync: (p, opt) => (opt && opt.withFileTypes ? [] : readdirSync(p)),
    rmSync, basename: (s) => String(s).split(/[\\/]/).pop(),
    unlinkSync: () => {}, existsSync, statSync,
    mkdirSync: (p, o) => mkdirSync(p, o),
    say: () => {}, jget: async () => ({ data: { durl: [{ url: 'http://fake' }] }, track: () => {} }),
    findFfmpeg: () => '/fake/ffmpeg', FFMPEG_HINT: 'fake',
    ensureSourceMp4: async () => {}, downloadTo: async () => {},
    // at 入口的 frameFilesToKeep 必须认 at 时刻名（f_7m40s.jpg），否则 produced 过滤后为空、抛「抽帧没产出」。
    frameFilesToKeep,
    appendLedger: () => {}, sceneTimes: () => ({ ok: false, times: [], why: 'stub' }),
    pickEvenly: () => [],
    frameMembers, countAccepted, frameView, ledgerFilesOf,
    // Astra 1502：三入口写出后调 recordFrameBindings 登记账本；行为回归夹具注入 no-op 桩。
    recordFrameBindings: () => {},
    randomBytes: (n) => Buffer.alloc(n, 0x61), renameSync: (a, b) => {},
    // at 分支的 ffExec 输出是完整路径 join(dir, `f_${m}m${ss}s.jpg`)（look.mjs:1037-1038），
    // 不是 %02d pattern。直接取路径参数写文件，mtime 顶到未来让 produced 差集认得出。
    ffExec: (_bin, args) => {
      const out = String(args[args.length - 1])
      mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, 'fake-jpg')
      const later = new Date(Date.now() + 60000); utimesSync(out, later, later)
    }, ffTimeoutMs: () => 1000,
  }
  return businessPorts(stubs).grabFrames
}
const { verifyBatch } = await import(pathToFileURL(join(ROOT, 'lib/batch-retire.mjs')).href)
const { lockState } = await import(pathToFileURL(join(ROOT, 'lib/locks.mjs')).href)
const { rootScopes } = await import(pathToFileURL(join(ROOT, 'lib/clean-scopes.mjs')).href)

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
  const root = mkdtempSync(join(tmpdir(), 'c642-' + tag + '-'))
  tmpRoots.push(root)
  const cache = join(root, SPECIAL_ROOT_NAME)
  const home = join(root, 'home'); const deps = join(root, 'deps')
  mkdirSync(cache, { recursive: true }); mkdirSync(home, { recursive: true }); mkdirSync(deps, { recursive: true })
  writeFileSync(join(cache, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  return { tag, root, cache, home, deps, cfg: join(deps, 'cache-config.json') }
}
function writeCfg(s, { days, maxMb = 100000, mode = 'permanent' }) {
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
  return {
    rc: r.status, code: call0 ? call0.code : null,
    lastAutoClean: cache && cache.lastAutoClean,
    exists: (call0 && call0.files || []).map((f) => !!f.exists),
    stderrTail: String(r.stderr || '').slice(-200),
  }
}
// 在 <BV>/frames/p1/<batch> 造完整批次：manifest.json（真 writeManifest）+ meta.json（带 boundFiles sha256）+ 真 JPG。
// intruder=额外符合命名但未登记的帧；omitLedger=登记但无写入凭证；atDays/mtimeDays 可相反。
function makeBatch(s, { bv = BV, batch = '2s', names, atDays, mtimeDays, intruder = false, omitLedger = [], liveLock = false }) {
  const dir = join(s.cache, bv, 'frames', 'p1', batch)
  mkdirSync(dir, { recursive: true })
  const files = names
  const jpgs = files.map((n) => {
    const p = join(dir, n)
    writeFileSync(p, n); truncateSync(p, 64)
    utimesSync(p, stamp(mtimeDays), stamp(mtimeDays))
    return p
  })
  let extra = null
  if (intruder) {
    extra = join(dir, `${bv}-99.jpg`)
    writeFileSync(extra, 'i'); truncateSync(extra, 64)
    utimesSync(extra, stamp(mtimeDays), stamp(mtimeDays))
  }
  // 真 writeManifest 写 at（正常生产者口径），frames/files 齐全
  writeManifest(dir, { ok: true, bv, p: 1, frames: files.length, files }, NOW - atDays * DAY)
  const mf = join(dir, 'manifest.json')
  utimesSync(mf, stamp(mtimeDays), stamp(mtimeDays))
  // meta.json v2 逐写盘点：boundFiles 带 dir+bytes+sha256（omitLedger 的除外）
  const bound = []
  for (const p of jpgs) {
    const name = basename(p)
    if (omitLedger.includes(name)) continue
    bound.push({ name, dir, bytes: statSync(p).size, sha256: createHash('sha256').update(readFileSync(p)).digest('hex') })
  }
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ ledgerVersion: 2, files: bound.map((b) => ({ name: b.name })), boundFiles: bound }))
  if (liveLock) {
    writeFileSync(join(dir, '.lock'), JSON.stringify({ pid: process.pid, at: Date.now(), ttlMs: 1800000 }) + '\n')
  }
  return { dir, jpgs, extra, mf: join(dir, 'manifest.json'), meta: join(dir, 'meta.json'), lock: join(dir, '.lock') }
}

const out = {}
try {
  // ── C645 生产接线：同一批次一次后台跑，看磁盘 + 回执 ─────────────────────────────
  // 有效批次 at=8天前（应过期删）、成员全有凭证 → 01/02/03 删，夹入的 99 未登记 → 保留。
  {
    const s = makeRoot('live')
    writeCfg(s, { days: 1 })
    const b = makeBatch(s, { names: [`${BV}-01.jpg`, `${BV}-02.jpg`, `${BV}-03.jpg`], atDays: 8, mtimeDays: 0, intruder: true })
    const intruderBytesBefore = statSync(b.extra).size
    const intruderContentBefore = readFileSync(b.extra).toString()
    const r = runStatus(s, [...b.jpgs, b.extra, b.mf, b.meta])
    const bytesAfterFirst = existsSync(b.extra) ? statSync(b.extra).size : -1
    // 第二次跑：未删成员原字节/内容必须不变、不累积删
    const r2 = runStatus(s, [b.extra, b.mf, b.meta])
    out.c645Live = {
      rc: r.rc, code: r.code, removed: r.lastAutoClean?.removed,
      batchVerdicts: r.lastAutoClean?.batchVerdicts,
      protectedNames: r.lastAutoClean?.protectedNames,
      removableGone: b.jpgs.every((p) => !existsSync(p)),
      intruderAlive: existsSync(b.extra),
      manifestAlive: existsSync(b.mf),
      // 第二次跑：未删成员原字节不变、不累积
      secondRun: {
        rc: r2.rc, removed: r2.lastAutoClean?.removed,
        intruderBytesUnchanged: existsSync(b.extra) && statSync(b.extra).size === intruderBytesBefore,
        intruderContentUnchanged: readFileSync(b.extra, 'utf8') === intruderContentBefore,
        manifestAlive: existsSync(b.mf),
      },
      stderrTail: r.stderrTail,
    }
  }
  // ── C645 反向对照：verifyBatch 真返回值必须「未登记成员不在 removable、有效成员在 removable」──
  // 说明：子进程跑的是真 index.js + 真 verifyBatch，无法在子进程里把 removable 改恒真/恒假，
  // 所以这里不断言「真删」，只把真函数返回值+正向磁盘结果一起报出，让判据确认：
  //   真实现下未登记帧在 keep 不在 removable（若有人把 removable 判成恒真，此值翻转 → 判据红），
  //   有效帧在 removable 且磁盘真删（若判成恒假，此值归零 → 判据红）。
  // 产品路径内的恒真/恒假注入（DSH 1148 第一条字面要求）是已知缺口，见回件。
  {
    const s1 = makeRoot('revtrue')
    writeCfg(s1, { days: 1 })
    const b1 = makeBatch(s1, { names: [`${BV}-01.jpg`], atDays: 8, mtimeDays: 0, intruder: true })
    const v1 = verifyBatch(b1.dir, { bv: BV, lockVerdict: null })
    const r1 = runStatus(s1, [b1.extra])
    out.c645ReverseTrue = {
      realRemovableHasIntruder: v1.removable.includes(`${BV}-99.jpg`),
      realKeepHasIntruder: v1.keep.includes(`${BV}-99.jpg`),
      intruderAliveUnderReal: existsSync(b1.extra),
      rc: r1.rc,
    }
    const s2 = makeRoot('revfalse')
    writeCfg(s2, { days: 1 })
    const b2 = makeBatch(s2, { names: [`${BV}-01.jpg`], atDays: 8, mtimeDays: 0 })
    const v2 = verifyBatch(b2.dir, { bv: BV, lockVerdict: null })
    const r2 = runStatus(s2, b2.jpgs)
    out.c645ReverseFalse = {
      realRemovable: v2.removable.length,
      frameGoneUnderReal: !existsSync(b2.jpgs[0]),
      rc: r2.rc, removed: r2.lastAutoClean?.removed,
    }
  }
  // ── C642 四类生产者正例：peek/bv/at/local 真 frameMembers + countAccepted ───────────
  {
    const peek = frameMembers('peek', {})
    const bvM = frameMembers('bv', { bv: BV, flags: '' })
    const atM = frameMembers('at', { times: [460, 750] })
    const localM = frameMembers('local', { tag: 'clip', flags: '' })
    const dirs = ['peek-01.jpg', `${BV}-01.jpg`, 'f_7m40s.jpg', 'clip-01.jpg']
    out.c642Producers = {
      peekAccept: peek.accept(dirs[0]),
      bvAccept: bvM.accept(dirs[1]),
      atAccept: atM.accept(dirs[2]),
      localAccept: localM.accept(dirs[3]),
      atRejectWrong: !atM.accept('f_0m01s.jpg'),
      counts: [
        countAccepted({ files: dirs.slice(0, 1) }, dirs, (n) => peek.accept(n)),
        countAccepted({ files: dirs.slice(1, 2) }, dirs, (n) => bvM.accept(n)),
        countAccepted({ files: dirs.slice(2, 3) }, dirs, (n) => atM.accept(n)),
        countAccepted({ files: dirs.slice(3, 4) }, dirs, (n) => localM.accept(n)),
      ],
    }
    // DSH 1148 第四条：at 类不能手写 times，要让 grabFrames 的 at 分支真跑一遍写 manifest。
    // 抠 look.mjs 的 grabFrames 真函数体、强制未命中走重建，跑完读回 manifest 核 files/times
    // 由 at 分流写出（f_7m40s.jpg 对 times=[460]）。
    {
      const d = makeRoot('atwrite').cache
      const grab = makeGrabAt(d, { times: [460] })
      let ran = true, lastErr = ''
      // 不预置 manifest、不预放帧：framesCacheHit 桩恒 false，强制走 at 重建分支。
      // ffExec 桩按 at 输出名 f_7m40s.jpg 写真文件（mtime 顶未来），produced 差集认得出，
      // 真跑到 look.mjs:1088 的 writeManifest —— 这是 DSH 1148 第四条要的真写侧。
      try { await grab('BV1ccccccccc', { at: '460' }) } catch (e) { ran = false; lastErr = String(e && e.stack || e).slice(0, 500) }
      const mf = readManifest(d) || {}
      out.c642AtWriteSide = {
        ran, lastErr,
        files: Array.isArray(mf.files) ? mf.files : [],
        times: Array.isArray(mf.times) ? mf.times : [],
        namesAt: frameMembers('at', { times: [460] }).names(),
        atFileWritten: (mf.files || []).includes('f_7m40s.jpg'),
        noBvName: !(mf.files || []).some((n) => /^BV\d/.test(String(n))),
      }
    }
  }
  // ── C643 at 与 mtime 相反：真 writeManifest.at 决定去留 ─────────────────────────────
  {
    // at 新、mtime 旧 → 应保留（按 at 未过期）
    const s1 = makeRoot('atnew')
    writeCfg(s1, { days: 1 })
    const b1 = makeBatch(s1, { names: [`${BV}-01.jpg`], atDays: 0, mtimeDays: 8 })
    const r1 = runStatus(s1, b1.jpgs)
    out.c643AtNewMtimeOld = { rc: r1.rc, removed: r1.lastAutoClean?.removed, frameAlive: existsSync(b1.jpgs[0]) }
    // at 旧、mtime 新 → 应过期删（按 at 过期）
    const s2 = makeRoot('atold')
    writeCfg(s2, { days: 1 })
    const b2 = makeBatch(s2, { names: [`${BV}-01.jpg`], atDays: 8, mtimeDays: 0 })
    const r2 = runStatus(s2, b2.jpgs)
    out.c643AtOldMtimeNew = { rc: r2.rc, removed: r2.lastAutoClean?.removed, frameGone: !existsSync(b2.jpgs[0]) }
  }
  // ── C644 活锁按影响范围保护：本批 removable 清空（verifyBatch 单元层），
  //     顶层 W-04 整批停手不动别的批次（这是既有安全契约，不退化）───────────────────
  {
    const s = makeRoot('lock')
    writeCfg(s, { days: 1 })
    const b1 = makeBatch(s, { names: [`${BV}-01.jpg`], atDays: 8, mtimeDays: 0, liveLock: true })
    const ls = lockState(s.cache, 1800000, { scopes: rootScopes(s.cache, 'auto-root') })
    const vLocked = verifyBatch(b1.dir, { bv: BV, lockVerdict: () => ({ state: ls.state, locked: ls.state === 'locked', unknown: ls.state === 'unknown' }) })
    const r = runStatus(s, [b1.jpgs[0], b1.lock])
    out.c644LockScope = {
      lockState: ls.state, removableEmptyWhenLocked: vLocked.removable.length === 0,
      lockedFrameAlive: existsSync(b1.jpgs[0]), topLevelState: r.lastAutoClean?.skipReason?.state,
      rc: r.rc,
    }
  }
  out.fatal = null
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  for (const d of tmpRoots) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
}
process.stdout.write('C642_LIVE_JSON=' + JSON.stringify(out))
