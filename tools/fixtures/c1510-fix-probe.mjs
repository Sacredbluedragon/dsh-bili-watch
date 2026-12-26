/**
 * 派单 20261212-1510-DSH：修后台期限淘汰两个漏收点的验收夹具。
 *
 * 隔离 mkdtemp 根，不碰生产缓存。三件事：
 *   1. 本地视频经真实 CLI 与 FFmpeg 生成两批帧，先验证目录联接保护，再原地验证到期淘汰。
 *   2. 三组（peek / at / bvControl 标准帧对照）× 三模式：
 *      clean 全有据；mixed 混入无证 notes.txt；mixedFrame 混入同形无证帧（peek-99.jpg / f_99m99s.jpg）。
 *      批次 at/mtime 老化 8 天前（cutoff=1 天前），具备到期资格。
 *   3. 每组真起 index.js 子进程打 /status 触发 autoCleanCache，核磁盘、removed/bytes 与回执。
 *
 * 期望（修复后）：到期有据帧一律离盘；notes.txt 与同形无证帧原字节保留；
 *   每组回执有该批次的 batchVerdicts，保留项有 protectedNames 记录；标准对照 removed=5/bytes=320。
 * stdout 一行 C1510_JSON=<json>。
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, utimesSync, truncateSync,
  statSync, readFileSync, renameSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename, relative } from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { CACHE_MARK } from '../../lib/consts.mjs'
import { writeManifest, readManifest, ledgerFilesOf } from '../../lib/frames.mjs'
import { frameMembers } from '../../lib/frame-members.mjs'
import { atDirTag } from '../../lib/media.mjs'
import { isOwnedEntry } from '../../lib/cache-own.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const IDX = join(ROOT, 'index.js')
const CHILD = join(HERE, 'c1a1a2-child.mjs')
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
  const root = mkdtempSync(join(tmpdir(), 'c1510-' + tag + '-'))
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
// 在 <BV>/frames/p1/<batch> 造批次：真 writeManifest(at 过期) + meta boundFiles sha256 + 真 JPG 字节。
function makeBatch(s, { bv = BV, batch, names, times, atDays, mtimeDays, intruder = null, intruderName = 'notes.txt' }) {
  const dir = join(s.cache, bv, 'frames', 'p1', batch)
  mkdirSync(dir, { recursive: true })
  const jpgs = names.map((n) => {
    const p = join(dir, n)
    writeFileSync(p, n); truncateSync(p, 64)
    utimesSync(p, stamp(mtimeDays), stamp(mtimeDays))
    return p
  })
  let extra = null
  if (intruder) {
    extra = join(dir, intruderName)
    writeFileSync(extra, intruder); truncateSync(extra, 64)
    utimesSync(extra, stamp(mtimeDays), stamp(mtimeDays))
  }
  writeManifest(dir, { ok: true, bv, p: 1, frames: names.length, files: names, times }, NOW - atDays * DAY)
  const mf = join(dir, 'manifest.json')
  utimesSync(mf, stamp(mtimeDays), stamp(mtimeDays))
  const bound = jpgs.map((p) => {
    const name = basename(p)
    return { name, dir, bytes: statSync(p).size, sha256: createHash('sha256').update(readFileSync(p)).digest('hex') }
  })
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ ledgerVersion: 2, files: bound.map((b) => ({ name: b.name })), boundFiles: bound }))
  return { dir, jpgs, extra, mf, meta: join(dir, 'meta.json') }
}

async function checkCliExpiry() {
  const s = makeRoot('cli')
  const worker = new Worker(new URL('./c549-mock-server.mjs', import.meta.url))
  try {
    const [{ port, bv }] = await once(worker, 'message', { signal: AbortSignal.timeout(10000) })
    const ffmpeg = process.env.BILI_WATCH_FFMPEG || 'ffmpeg'
    const frames = join(s.cache, bv, 'frames')
    const part = join(frames, 'p1')
    mkdirSync(part, { recursive: true })
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=10',
      '-t', '8', '-c:v', 'mpeg4', '-q:v', '5', join(part, 'source.mp4')], { timeout: 15000 })
    const env = baseEnv({ BILI_WATCH_CACHE: s.cache, DSH_HOME: s.home,
      BILI_WATCH_DEPS: s.deps, BW_MOCK_PORT: String(port) })
    delete env.BILI_WATCH_OUT
    const written = new Map()
    const retained = new Map()
    for (const [args, tag, count, extra] of [
      [['peek'], 'peek', 5, 'peek-99.jpg'],
      [['frames', '--at', '2,4'], atDirTag([2, 4]), 2, 'f_0m06s.jpg'],
    ]) {
      execFileSync(process.execPath, ['--import', new URL('./bili-mock-preload.mjs', import.meta.url).href,
        join(ROOT, 'tools', 'look.mjs'), args[0], bv, ...args.slice(1), '--p', '1', '--ffmpeg', ffmpeg],
        { env, timeout: 30000, stdio: 'pipe' })
      const dir = join(part, tag)
      const manifest = readManifest(dir)
      assert.equal(manifest?.bv, bv)
      assert.equal(manifest.files.length, count)
      assert.deepEqual([...ledgerFilesOf(dir).shaVerified].sort(), [...manifest.files].sort())
      for (const name of manifest.files) {
        const path = join(dir, name)
        written.set(path, readFileSync(path))
      }
      // 只调整生成时间，保留写端生成的字节、绑定和新鲜的文件 mtime。
      writeManifest(dir, manifest, NOW - 8 * DAY)
      const foreign = join(dir, extra)
      writeFileSync(foreign, 'unregistered', { flag: 'wx' })
      for (const path of [foreign, join(dir, 'manifest.json'), join(dir, 'meta.json')]) {
        retained.set(path, readFileSync(path))
      }
    }
    writeCfg(s, { days: 1 })
    const outside = join(s.root, 'outside')
    renameSync(frames, outside)
    symlinkSync(outside, frames, 'junction')
    try {
      const linked = runStatus(s, [])
      assert.equal(linked.code, 200)
      assert.equal(linked.lastAutoClean.removed, 0)
      assert.equal(linked.lastAutoClean.bytes, 0)
      for (const [path, bytes] of [...written, ...retained]) {
        assert.deepEqual(readFileSync(join(outside, relative(frames, path))), bytes)
      }
    } finally {
      unlinkSync(frames)
    }
    renameSync(outside, frames)
    const result = runStatus(s, [...written.keys()])
    assert.equal(result.code, 200)
    const bytes = [...written.values()].reduce((sum, data) => sum + data.length, 0)
    assert.equal(result.lastAutoClean.removed, written.size)
    assert.equal(result.lastAutoClean.bytes, bytes)
    for (const path of written.keys()) assert.equal(existsSync(path), false)
    for (const [path, data] of retained) assert.deepEqual(readFileSync(path), data)
    return { removed: written.size, bytes, linkedRemoved: 0 }
  } finally {
    await worker.terminate()
  }
}

const out = { fatal: null, cases: {}, ok: false }
try {
  out.cli = await checkCliExpiry()
  // 2. 三组 × 三模式 × 真后台入口。
  for (const kind of ['peek', 'at', 'bvControl']) {
    out.cases[kind] = {}
    for (const mode of ['clean', 'mixed', 'mixedFrame']) {
      const s = makeRoot(kind + '-' + mode)
      writeCfg(s, { days: 1 })
      let batch, names, times, intruder = null, intruderName = 'notes.txt'
      if (kind === 'peek') {
        names = frameMembers('peek').names(5); times = [3, 13, 26, 39, 52]; batch = 'peek'
        if (mode === 'mixed') intruder = 'user note'
        if (mode === 'mixedFrame') { intruder = 'same-shape'; intruderName = 'peek-99.jpg' }
      } else if (kind === 'at') {
        times = [750]; names = frameMembers('at', { times }).names(); batch = atDirTag(times)
        if (mode === 'mixed') intruder = 'user note'
        if (mode === 'mixedFrame') { intruder = 'same-shape'; intruderName = 'f_99m99s.jpg' }
      } else {
        names = frameMembers('bv', { bv: BV }).names(5); times = null; batch = '2s'
        if (mode === 'mixed') intruder = 'user note'
        if (mode === 'mixedFrame') { intruder = 'same-shape'; intruderName = BV + '-99.jpg' }
      }
      const b = makeBatch(s, { batch, names, times, atDays: 8, mtimeDays: 8, intruder, intruderName })
      const ownedBvDir = isOwnedEntry(s.cache, join(s.cache, BV))
      // 回执里的 dir/name 是 relative() 原生结果（Windows 反斜杠），必须用原生相对路径比对，
      //   正斜杠 relOf 只用于展示——否则 filtered 恒空、ok 假红。
      const relOf = (p) => relative(s.cache, p).replace(/\\/g, '/')
      const batchPrefix = relative(s.cache, b.dir)
      const watch = [...b.jpgs, b.mf, b.meta]
      if (b.extra) watch.push(b.extra)
      const original = b.extra && readFileSync(b.extra)
      const r = runStatus(s, watch)
      if (b.extra) assert.deepEqual(readFileSync(b.extra), original)
      const ac = r.lastAutoClean || {}
      const verdicts = (ac.batchVerdicts || []).filter((v) => v.dir === batchPrefix || v.dir.startsWith(batchPrefix))
      const protecteds = (ac.protectedNames || []).filter((p) => p.name.startsWith(batchPrefix))
      out.cases[kind][mode] = {
        batch, names, intruderName: b.extra ? basename(b.extra) : null,
        ownedBvDir, rc: r.rc, code: r.code, stderrTail: r.stderrTail,
        removed: ac.removed, bytes: ac.bytes,
        framesGone: b.jpgs.map((p) => !existsSync(p)),
        extraAlive: b.extra ? existsSync(b.extra) : null,
        extraBytes: b.extra && existsSync(b.extra) ? statSync(b.extra).size : null,
        manifestAlive: existsSync(b.mf),
        verdicts: verdicts.map((v) => ({ dir: v.dir, removable: v.removable, keep: v.keep })),
        protected: protecteds.map((p) => ({ name: p.name, why: p.why })),
      }
    }
  }
  out.ok = true
  for (const kind of ['peek', 'at', 'bvControl']) {
    for (const mode of ['clean', 'mixed', 'mixedFrame']) {
      const c = out.cases[kind][mode]
      const expectRemoved = kind === 'bvControl' ? 5 : (kind === 'at' ? 1 : 5)
      const expectBytes = kind === 'bvControl' ? 320 : (kind === 'at' ? 64 : 320)
      const good = c.rc === 0 && c.code === 200 &&
        c.removed === expectRemoved && c.bytes === expectBytes &&
        c.framesGone.every(Boolean) && c.manifestAlive &&
        c.verdicts.length >= 1 &&
        (mode === 'clean'
          ? c.extraAlive === null && c.protected.length === 0
          : c.extraAlive === true && c.extraBytes === 64 && c.protected.length >= 1)
      if (!good) out.ok = false
    }
  }
} catch (e) {
  out.fatal = String(e && e.stack || e)
} finally {
  for (const d of tmpRoots) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
}
process.stdout.write('C1510_JSON=' + JSON.stringify(out))
