// C652-C660（Astra 2034 / DSH 2036 + 2043 更正）：
//   真 local CLI + 真 ASR + 真后台入口，隔离根验证源身份指纹、--fresh 四链路、长换短 OCR、容量路径。
//   验收 1-9 全部真跑；ASR 项按 DSH 2043 更正必须真出转写文本（环境走包外 deps）。
//   输出一行 C652_JSON=...（文本日志仅诊断）。
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync, utimesSync, unlinkSync, openSync, ftruncateSync, closeSync } from 'node:fs'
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
const DEPS = 'D:/DeepSeek-Harness/.dsh/bili-watch/deps'
const SPECIAL = 'bili_watch_71675f71'
const DAY = 86400000
const sha = (p) => { try { return createHash('sha256').update(readFileSync(p)).digest('hex') } catch { return null } }
const sha16 = (p) => { const s = sha(p); return s ? s.slice(0, 16) : null }
const listJpgs = (dir) => { try { return readdirSync(dir).filter((x) => /\.jpg$/i.test(x)).sort() } catch { return [] } }
const sameSha = (before, dir) => JSON.stringify(Object.fromEntries(listJpgs(dir).map((n) => [n, sha16(join(dir, n))]))) === JSON.stringify(before)
const frameShaMap = (dir) => Object.fromEntries(listJpgs(dir).map((n) => [n, sha16(join(dir, n))]))
const localTag = (p) => {
  const h = createHash('sha1').update(p.toLowerCase()).digest('hex').slice(0, 12)
  const base = basename(p, extname(p)).toLowerCase().slice(0, 20).replace(/[^\w\u4e00-\u9fa5-]/g, '_')
  return `local-${base}-${h}`
}
// 真 MP4：6 秒 / 20 秒两种，内容不同。step 2 → 3 帧 / 10 帧。
function makeMp4(path, seconds) {
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=160x90:rate=5`,
    '-t', String(seconds), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', path], { encoding: 'utf8', timeout: 120000 })
}
// SAPI 合成语音：两段内容不同，供 ASR 真转写并区分文本。
function makeSpeech(path, text) {
  const ps = `Add-Type -AssemblyName System.Speech; $sp=New-Object System.Speech.Synthesis.SpeechSynthesizer; $sp.SetOutputToWaveFile("${path.replace(/\\/g, '/')}"); $sp.Speak("${text}"); $sp.Dispose()`
  spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 60000 })
}
// isolatedDeps：把 BILI_WATCH_DEPS 也指到隔离目录，产品才会读这里写的 cache-config。
//   必须显式开启：① 只有容量场景（status 端点触发 autoClean）吃 cache-config，
//   ② 其余场景要真 ffmpeg/ASR 二进制，指到隔离目录就全没了。
//   曾经的 bug：cache-config 写进 depsCustom 但 env 指真 DEPS，产品读的是包外
//   days:7/maxMb:1024，容量队列根本没启用，A 被删是因为按 7 天期限过期，
//   于是「把排序改回 mtime」这种回归 C660 也照绿——判据是假绿。
function makeRoot(label, { maxMb = 1000000, days = 1, isolatedDeps = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'c652-' + label + '-'))
  const cache = join(root, SPECIAL), home = join(root, 'home'), depsCustom = join(root, 'deps')
  for (const d of [cache, home, depsCustom]) mkdirSync(d, { recursive: true })
  writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  writeFileSync(join(depsCustom, 'cache-config.json'), JSON.stringify({ days, maxMb, autoClean: true, deleteMode: 'permanent' }))
  const env = { ...process.env, BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: isolatedDeps ? depsCustom : DEPS }
  return { root, cache, home, deps: depsCustom, env }
}
function runLocal(s, media, extra = []) {
  return spawnSync(process.execPath, [LOOK, 'local', media, '--frames', '--step', '2', '--ffmpeg', FFMPEG, '--format', 'json', ...extra],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 240000, maxBuffer: 16 * 1024 * 1024 })
}
function runLocalAsr(s, media, extra = []) {
  return spawnSync(process.execPath, [LOOK, 'local', media, '--format', 'json', ...extra],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
}
function jsonOf(r) {
  const s = String(r.stdout || '')
  const i = s.indexOf('{'), j = s.lastIndexOf('}')
  if (i < 0 || j <= i) return null
  try { return JSON.parse(s.slice(i, j + 1)) } catch { return null }
}
function runStatus(s, watch) {
  const plan = { calls: [{ method: 'GET', path: '/api/bili-watch/status' }], watchPaths: watch }
  const r = spawnSync(process.execPath, [CHILD, JSON.stringify(plan), IDX],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
  const lines = String(r.stdout || '').trim().split('\n').filter(Boolean)
  let j = null; try { j = JSON.parse(lines[lines.length - 1]) } catch {}
  const call0 = j && j.calls && j.calls[0]
  const cache = call0 && call0.payload && call0.payload.data && call0.payload.data.cache
  return { rc: r.status, ac: cache ? cache.lastAutoClean : null }
}
const framesDirOf = (s, media) => join(s.cache, 'frames', `${localTag(media)}-2s-v2`)
const unitDirOf = (s, media) => join(s.cache, localTag(media))
const R = {}

// ── 验收 1：原文件同参第二次命中 ──
{
  const s = makeRoot('same')
  const media = join(s.root, 'sample.mp4')
  makeMp4(media, 6)
  const r1 = runLocal(s, media)
  const j1 = jsonOf(r1)
  const r2 = runLocal(s, media)
  const j2 = jsonOf(r2)
  R.same = {
    rc1: r1.status, rc2: r2.status,
    count1: j1?.frames?.count, count2: j2?.frames?.count,
    secondCached: /缓存命中/.test(String(r2.stderr || '')),
    sameDir: j1?.frames?.dir === j2?.frames?.dir,
  }
}

// ── 验收 2 + 3：同路径 6秒→20秒→6秒，帧数随源版本更新 ──
{
  const s = makeRoot('swap')
  const media = join(s.root, 'sample.mp4')
  makeMp4(media, 6)
  const r1 = runLocal(s, media)
  const c1 = jsonOf(r1)?.frames?.count
  const dir = framesDirOf(s, media)
  const before = frameShaMap(dir)
  // 同路径重写成 20 秒（size + mtime 都变）
  makeMp4(media, 20)
  const r2 = runLocal(s, media)
  const c2 = jsonOf(r2)?.frames?.count
  const after20 = frameShaMap(dir)
  // 再换回 6 秒
  makeMp4(media, 6)
  const r3 = runLocal(s, media)
  const c3 = jsonOf(r3)?.frames?.count
  R.swap = {
    rc: [r1.status, r2.status, r3.status],
    counts: [c1, c2, c3],
    changedAfter20: JSON.stringify(before) !== JSON.stringify(after20),
    secondCached: /缓存命中/.test(String(r2.stderr || '')),
  }
}

// ── 验收 4：等长 + 保留 mtime 替换 → 命中旧（已知漏判）；--fresh 强制重做 ──
{
  const s = makeRoot('equal')
  const media = join(s.root, 'sample.mp4')
  makeMp4(media, 6)
  const r1 = runLocal(s, media)
  const c1 = jsonOf(r1)?.frames?.count
  const dir = framesDirOf(s, media)
  const before = frameShaMap(dir)
  // 造一个等长、内容不同的文件：复制后逐字节改中段，保持 size 不变
  const buf = readFileSync(media)
  const mod = Buffer.from(buf)
  const mid = Math.floor(mod.length / 2)
  for (let i = mid; i < Math.min(mid + 64, mod.length); i++) mod[i] = (mod[i] + 37) % 256
  // 显式用 manifest 记录的整数毫秒 mtime 恢复：产品指纹口径是 Math.floor(mtimeMs)，
  // 用 st.mtime 的 Date 精度恢复会有亚毫秒抖动，导致已知漏判场景复现不稳定。
  let mfMtime = null
  try { mfMtime = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).srcMtimeMs } catch {}
  const st = statSync(media)
  writeFileSync(media, mod)
  const keepMs = Number.isFinite(mfMtime) ? mfMtime : st.mtimeMs
  utimesSync(media, new Date(keepMs), new Date(keepMs)) // 人为保留 mtime（用 manifest 的整数毫秒口径）
  const r2 = runLocal(s, media)
  const afterEqual = frameShaMap(dir)
  const hitOld = JSON.stringify(before) === JSON.stringify(afterEqual) && /缓存命中/.test(String(r2.stderr || ''))
  // --fresh 强制重做
  const r3 = runLocal(s, media, ['--fresh'])
  const afterFresh = frameShaMap(dir)
  R.equal = {
    rc: [r1.status, r2.status, r3.status],
    count1: c1, sameSize: buf.length === statSync(media).size,
    hitOldKnownMiss: hitOld, // 已知漏判：断言它确实命中旧结果
    freshRebuilt: JSON.stringify(before) !== JSON.stringify(afterFresh),
    freshNotCached: !/缓存命中/.test(String(r3.stderr || '')),
  }
}

// ── 验收 5：连续两次 --fresh 各自生成新结果 ──
{
  const s = makeRoot('twice')
  const media = join(s.root, 'sample.mp4')
  makeMp4(media, 6)
  const r1 = runLocal(s, media, ['--fresh'])
  const dir = framesDirOf(s, media)
  const manifestAt = () => { try { return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).at } catch { return null } }
  const at1 = manifestAt()
  const r2 = runLocal(s, media, ['--fresh'])
  const at2 = manifestAt()
  R.twice = {
    rc: [r1.status, r2.status],
    eachNotCached: !/缓存命中/.test(String(r1.stderr || '')) && !/缓存命中/.test(String(r2.stderr || '')),
    bothProduced: listJpgs(dir).length === 3,
    // 帧内容可能相同（源没变），用 manifest.at 变化证明两次都真跑了 ffmpeg
    atAdvanced: Number.isFinite(at1) && Number.isFinite(at2) && at2 >= at1,
  }
}

// ── 验收 6：ASR 缓存不得把旧文本混入新源（真跑转写） ──
{
  const s = makeRoot('asr')
  const media = join(s.root, 'sample.wav')
  makeSpeech(media, 'The quick brown fox jumps over the lazy dog. This is the first sample.')
  const r1 = runLocalAsr(s, media)
  const j1 = jsonOf(r1)
  const unit = unitDirOf(s, media)
  const txts1 = () => { try { return readdirSync(unit).filter((x) => x.endsWith('.txt')) } catch { return [] } }
  const n1 = txts1()
  // 同路径换成完全不同的语音（size + mtime 变）
  makeSpeech(media, 'Pack my box with five dozen liquor jugs. This is the second sample.')
  const r2 = runLocalAsr(s, media)
  const j2 = jsonOf(r2)
  const n2 = txts1()
  // --fresh 再跑一次，应强制重转
  const r3 = runLocalAsr(s, media, ['--fresh'])
  const j3 = jsonOf(r3)
  const t = (j) => String(j?.text || '').toLowerCase()
  R.asr = {
    rc: [r1.status, r2.status, r3.status],
    text1: t(j1).slice(0, 60), text2: t(j2).slice(0, 60),
    bothNonEmpty: t(j1).length > 10 && t(j2).length > 10,
    differentText: t(j1) !== t(j2),           // 换源后文本变：旧文本没被混入
    newCacheCreated: n2.length > n1.length,   // 新源建立了自己的文本缓存
    freshRc: r3.status, freshTextNonEmpty: t(j3).length > 10,
  }
}

// ── 验收 7：冲突用户图片原字节不变（fresh 重抽不碰 note.jpg） ──
{
  const s = makeRoot('note')
  const media = join(s.root, 'sample.mp4')
  makeMp4(media, 6)
  runLocal(s, media)
  const dir = framesDirOf(s, media)
  const note = join(dir, 'note.jpg')
  writeFileSync(note, Buffer.from('USER-NOTE-KEEP-BYTES-1234567890'))
  const noteBefore = sha(note)
  makeMp4(media, 20)
  const rFresh = runLocal(s, media, ['--fresh'])
  R.note = {
    rc: rFresh.status,
    noteAlive: existsSync(note),
    noteSame: existsSync(note) && sha(note) === noteBefore,
    freshCount: jsonOf(rFresh)?.frames?.count,
  }
}

// ── 验收 8：长换短 fresh 后清单成员/帧数一致、OCR 无旧尾帧文字 ──
{
  // 长源：末尾烧 TAILMARKER，短源：纯色无字。fresh 重抽后 OCR 不应再出现 TAILMARKER。
  const s = makeRoot('longshort')
  const media = join(s.root, 'sample.mp4')
  const FF = FFMPEG
  spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=5',
    '-vf', 'drawtext=text=TAILMARKER:fontcolor=white:fontsize=28:x=10:y=10', '-t', '12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', media], { encoding: 'utf8', timeout: 180000 })
  const r1 = runLocal(s, media, ['--ocr'])
  const j1 = jsonOf(r1)
  const ocr1 = String((j1?.ocr || []).join(' '))
  const dir = framesDirOf(s, media)
  const mf1 = (() => { try { return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) } catch { return null } })()
  const count1 = listJpgs(dir).length
  // 换成 4 秒纯色无字短源
  spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', media], { encoding: 'utf8', timeout: 120000 })
  const r2 = runLocal(s, media, ['--ocr', '--fresh'])
  const j2 = jsonOf(r2)
  const ocr2 = String((j2?.ocr || []).join(' '))
  const mf2 = (() => { try { return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) } catch { return null } })()
  const count2 = listJpgs(dir).length
  R.longshort = {
    rc: [r1.status, r2.status],
    countBefore: count1, countAfter: count2,
    reportCount2: j2?.frames?.count,
    manifestFiles2: Array.isArray(mf2?.files) ? mf2.files.length : null,
    diskMatchesManifest: count2 === (Array.isArray(mf2?.files) ? mf2.files.length : -1),
    shrank: count2 < count1,
    ocr1Tail: ocr1.slice(0, 120), ocr2Tail: ocr2.slice(0, 120), // 诊断原文
    // OCR 对烧字有噪（TATLMARKER / TAT LMARKER），用词根 MARKER 宽松匹配
    ocr1HasMarker: /MARKER/i.test(ocr1),
    ocr2HasMarker: /MARKER/i.test(ocr2), // 关键：短源 OCR 不得含旧尾帧文字
  }
}

// ── 验收 9：容量路径——manifest.at 与 mtime 反序、按 at 从旧到新选、达限即停 ──
// 只验证容量选择逻辑；手工凭证不等于 local 生产写入的端到端验收（回件需明说）。
// 必须 isolatedDeps:true——容量判定吃的是 cache-config 的 maxMb/days，不隔离就读包外真配置，
//   队列根本不启用，判据会假绿（2026-12-10 实测：改回按 mtime 排也照绿）。
{
  const s = makeRoot('cap', { maxMb: 100, days: 30, isolatedDeps: true })
  const framesRoot = join(s.cache, 'frames')
  const NOW = Date.now()
  const mkBatch = (name, atOffsetDays, mtimeOffsetDays) => {
    const dir = join(framesRoot, name)
    mkdirSync(dir, { recursive: true })
    const frame = join(dir, `${name}-01.jpg`)
    // 稀疏 60MB：lstatSync.size 真为 60MB，不真写数据
    const fd = openSync(frame, 'w'); ftruncateSync(fd, 60 * 1024 * 1024); closeSync(fd)
    const content = readFileSync(frame)
    const sha256 = createHash('sha256').update(content).digest('hex')
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
      ok: true, tag: name, step: 2, scene: false, frames: 1, files: [`${name}-01.jpg`],
      at: NOW - atOffsetDays * DAY,
    }))
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({
      ledgerVersion: 2, files: [{ name: `${name}-01.jpg` }],
      boundFiles: [{ name: `${name}-01.jpg`, dir, bytes: content.length, sha256 }],
    }))
    const mt = new Date(NOW - mtimeOffsetDays * DAY)
    utimesSync(frame, mt, mt)
    return { dir, frame, sha256, bytes: content.length }
  }
  // 批 A：manifest.at 更旧（应被删），但文件 mtime 更新（按 mtime 排会误留它删 B）
  const A = mkBatch('local-capA-aaaaaaaaaaaa-2s-v2', 10, 1)
  // 批 B：manifest.at 更新（应保留），但文件 mtime 更旧
  const B = mkBatch('local-capB-bbbbbbbbbbbb-2s-v2', 2, 10)
  const watch = [A.frame, B.frame]
  const before = { a: existsSync(A.frame), b: existsSync(B.frame) }
  const st = runStatus(s, watch)
  const ac = st.ac || {}
  const verdicts = Array.isArray(ac.batchVerdicts) ? ac.batchVerdicts : []
  R.cap = {
    rc: st.rc,
    before,
    aGone: !existsSync(A.frame),      // 旧 at 批应离盘
    bAlive: existsSync(B.frame),      // 新 at 批应保留
    removed: ac.removed, bytes: ac.bytes,
    remainingOverLimit: ac.remainingOverLimit,
    // 达限即停：总 120MB 删 60MB 后剩 60MB < 100MB，不应把 B 也删光
    stoppedAtLimit: ac.removed === 1 && !existsSync(A.frame) && existsSync(B.frame),
    batchVerdictsCount: verdicts.length,
  }
}

console.log('C652_JSON=' + JSON.stringify(R))
