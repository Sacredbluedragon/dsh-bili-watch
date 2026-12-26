// C647/C648/C649（Astra 1906 / DSH 1906 裁定一二）：真 local CLI 生产凭证 + 真后台入口，
// 隔离专用根逐项核磁盘字节与回执。输出一行 C647_RULING_JSON=...（文本日志仅供诊断）。
import { mkdirSync, writeFileSync, readdirSync, existsSync, readFileSync, utimesSync, unlinkSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename, extname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
const ROOT = process.cwd()
const LOOK = join(ROOT, 'tools/look.mjs')
const IDX = join(ROOT, 'index.js')
const CHILD = join(ROOT, 'tools/fixtures/c1a1a2-child.mjs')
const FFMPEG = 'D:/tools/bin/ffmpeg.exe'
const DAY = 86400000
const localTag = (p) => {
  const h = createHash('sha1').update(p.toLowerCase()).digest('hex').slice(0, 12)
  const base = basename(p, extname(p)).toLowerCase().slice(0, 20).replace(/[^\w\u4e00-\u9fa5-]/g, '_')
  return `local-${base}-${h}`
}
const sha = (p) => { try { return createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16) } catch { return null } }
const listJpgs = (dir) => { try { return readdirSync(dir).filter((x) => /\.jpg$/i.test(x)).sort() } catch { return [] } }
const sameSha = (before, dir) => JSON.stringify(Object.fromEntries(listJpgs(dir).map((n) => [n, sha(join(dir, n))]))) === JSON.stringify(before)
function makeMedia(path) {
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', path], { encoding: 'utf8', timeout: 120000 })
}
function makeRoot(label) {
  const root = mkdtempSync(join(tmpdir(), 'c647-' + label + '-'))
  const cache = join(root, 'bili_watch_71675f71'), home = join(root, 'home'), deps = join(root, 'deps')
  for (const d of [cache, home, deps]) mkdirSync(d, { recursive: true })
  writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ proj: '', ffmpeg: '', asrMaxSec: 1800 }))
  writeFileSync(join(deps, 'cache-config.json'), JSON.stringify({ days: 1, maxMb: 1000000, autoClean: true, deleteMode: 'permanent' }))
  const env = { ...process.env, BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: deps }
  const media = join(root, 'sample.mp4')
  makeMedia(media)
  return { root, cache, deps, env, media, tag: localTag(media) }
}
function runLocal(s, media = s.media) {
  return spawnSync(process.execPath, [LOOK, 'local', media, '--frames', '--step', '2', '--ffmpeg', FFMPEG, '--format', 'json'],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024 })
}
function runStatus(s, watch) {
  const plan = { calls: [{ method: 'GET', path: '/api/bili-watch/status' }], watchPaths: watch }
  const r = spawnSync(process.execPath, [CHILD, JSON.stringify(plan), IDX],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024 })
  const lines = String(r.stdout || '').trim().split('\n').filter(Boolean)
  let j = null; try { j = JSON.parse(lines[lines.length - 1]) } catch {}
  const call0 = j && j.calls && j.calls[0]
  const cache = call0 && call0.payload && call0.payload.data && call0.payload.data.cache
  return { rc: r.status, fatal: j ? j.fatal : 'PARSE_FAIL', ac: cache ? cache.lastAutoClean : null }
}
function ageBatch(dir, extra = []) {
  const old = new Date(Date.now() - 30 * DAY)
  for (const n of [...listJpgs(dir), ...extra]) { try { utimesSync(join(dir, n), old, old) } catch {} }
  const mfPath = join(dir, 'manifest.json')
  if (existsSync(mfPath)) { const mf = JSON.parse(readFileSync(mfPath, 'utf8')); mf.at = old.getTime(); writeFileSync(mfPath, JSON.stringify(mf)) }
}
function seedOld(s) {
  const oldDir = join(s.cache, 'frames', `${s.tag}-2s`)
  mkdirSync(oldDir, { recursive: true })
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', s.media, '-vf', 'fps=1/2', '-q:v', '2',
    join(oldDir, `${s.tag}-%02d.jpg`)], { encoding: 'utf8', timeout: 120000 })
  return oldDir
}
const R = {}

// R1：裁定二——旧目录隔离、新落点版本段、二次命中
{
  const s = makeRoot('r1')
  const oldDir = seedOld(s)
  const before = Object.fromEntries(listJpgs(oldDir).map((n) => [n, sha(join(oldDir, n))]))
  const newDir = join(s.cache, 'frames', `${s.tag}-2s-v2`)
  const r1 = runLocal(s)
  const names1 = readdirSync(newDir)
  const before2 = Object.fromEntries(listJpgs(newDir).map((n) => [n, sha(join(newDir, n))]))
  const r2 = runLocal(s)
  R.r1 = {
    firstRc: r1.status,
    oldBytesUnchanged: sameSha(before, oldDir),
    oldHasNoManifest: !existsSync(join(oldDir, 'manifest.json')),
    newHasManifest: names1.includes('manifest.json'), newHasMeta: names1.includes('meta.json'),
    newFrameCount: names1.filter((x) => x.endsWith('.jpg')).length,
    secondRc: r2.status,
    secondHitCached: /缓存命中/.test(String(r2.stderr || '')),
    newBytesUnchanged: sameSha(before2, newDir),
    newDirFromReport: /-2s-v2/.test(String(r1.stdout || '')),
  }
}

// R2：裁定一——混合目录逐成员，notes.jpg 原字节留、凭证帧离盘
{
  const s = makeRoot('r2')
  runLocal(s)
  const dir = join(s.cache, 'frames', `${s.tag}-2s-v2`)
  const note = join(dir, 'notes.jpg')
  writeFileSync(note, Buffer.from('USER-NOTE-KEEP-BYTES-1234567890'))
  const noteSha = sha(note)
  ageBatch(dir, ['notes.jpg'])
  const st = runStatus(s, [...listJpgs(dir).map((n) => join(dir, n)), note])
  const ac = st.ac || {}
  const bv = (ac.batchVerdicts || []).find((x) => x.dir.includes('-v2')) || {}
  R.r2 = {
    rc: st.rc, removed: ac.removed,
    noteAlive: existsSync(note), noteSame: existsSync(note) && sha(note) === noteSha,
    jpgsAfter: listJpgs(dir),
    removable: bv.removable || [], keep: bv.keep || [], unregistered: bv.unregistered || [],
  }
}

// R3：裁定一——登记帧等长改写：该帧留、其他合格帧可回收
{
  const s = makeRoot('r3')
  runLocal(s)
  const dir = join(s.cache, 'frames', `${s.tag}-2s-v2`)
  const names = listJpgs(dir)
  const target = join(dir, names[0])
  const orig = readFileSync(target)
  writeFileSync(target, Buffer.alloc(orig.length, 0x41))
  const changedSha = sha(target)
  ageBatch(dir)
  const st = runStatus(s, names.map((n) => join(dir, n)))
  const ac = st.ac || {}
  const bv = (ac.batchVerdicts || []).find((x) => x.dir.includes('-v2')) || {}
  R.r3 = {
    rc: st.rc, removed: ac.removed,
    changedAlive: existsSync(target), changedSame: existsSync(target) && sha(target) === changedSha,
    jpgsAfter: listJpgs(dir),
    keep: bv.keep || [], unproven: bv.unproven || [], removable: bv.removable || [],
  }
}

// R4：裁定一/二——无凭证旧目录不挡新批次回收，旧字节全程不变
{
  const s = makeRoot('r4')
  const oldDir = seedOld(s)
  const before = Object.fromEntries(listJpgs(oldDir).map((n) => [n, sha(join(oldDir, n))]))
  runLocal(s)
  const dir = join(s.cache, 'frames', `${s.tag}-2s-v2`)
  ageBatch(dir)
  const st = runStatus(s, [...listJpgs(dir).map((n) => join(dir, n)), ...listJpgs(oldDir).map((n) => join(oldDir, n))])
  const ac = st.ac || {}
  R.r4 = {
    rc: st.rc, removed: ac.removed,
    newJpgsAfter: listJpgs(dir),
    oldBytesUnchanged: sameSha(before, oldDir),
  }
}

// R5：裁定验收项7——活动锁使批次跳过（.lock 写活锁 owner，后台必须整批不动）
{
  const s = makeRoot('r5')
  runLocal(s)
  const dir = join(s.cache, 'frames', `${s.tag}-2s-v2`)
  ageBatch(dir)
  const frames = listJpgs(dir).map((n) => join(dir, n))
  const beforeSha = Object.fromEntries(frames.map((p) => [basename(p), sha(p)]))
  // 活锁体：pid 用夹具自己（必活），at 现在，ttlMs 足够长——classifyLock 判 live。
  const lockPath = join(dir, '.lock')
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now(), ttlMs: 24 * 3600 * 1000, owner: 'c647-live-lock' }))
  const st = runStatus(s, frames)
  const ac = st.ac || {}
  R.r5 = {
    rc: st.rc, removed: ac.removed, locked: ac.locked === true,
    skipState: ac.skipReason && ac.skipReason.state,
    framesAlive: frames.every((p) => existsSync(p)),
    framesSame: JSON.stringify(Object.fromEntries(frames.map((p) => [basename(p), sha(p)]))) === JSON.stringify(beforeSha),
    lockAlive: existsSync(lockPath),
  }
  try { unlinkSync(lockPath) } catch {}
}

// R6：裁定验收项8——清单时间损坏/缺失：批次保留并在 batchVerdicts/protectedNames 报原因
{
  const s = makeRoot('r6')
  runLocal(s)
  const dir = join(s.cache, 'frames', `${s.tag}-2s-v2`)
  const frames = listJpgs(dir).map((n) => join(dir, n))
  const beforeSha = Object.fromEntries(frames.map((p) => [basename(p), sha(p)]))
  // 先老化帧 mtime（若没有可信 manifest 就会按 mtime 被淘汰），再把 manifest.at 改坏——
  // ageBatch 会把 at 重写成有效值，所以改坏必须放在 ageBatch 之后。
  ageBatch(dir)
  const mfPath = join(dir, 'manifest.json')
  if (existsSync(mfPath)) {
    const mf = JSON.parse(readFileSync(mfPath, 'utf8'))
    mf.at = 'not-a-timestamp'
    writeFileSync(mfPath, JSON.stringify(mf))
  }
  const st = runStatus(s, frames)
  const ac = st.ac || {}
  const verdict = (ac.batchVerdicts || []).find((x) => String(x.dir).includes('-v2')) || {}
  R.r6 = {
    rc: st.rc, removed: ac.removed,
    framesAlive: frames.every((p) => existsSync(p)),
    framesSame: JSON.stringify(Object.fromEntries(frames.map((p) => [basename(p), sha(p)]))) === JSON.stringify(beforeSha),
    unknownBatch: verdict.unknownBatch === true,
    why: verdict.why || null,
    protectedWhyReported: (ac.protectedNames || []).some((x) => /time-unverifiable/.test(x.why || '')),
  }
}

console.log('C647_RULING_JSON=' + JSON.stringify(R))
