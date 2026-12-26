// local 换源三个时间窗 + 并发保护实证夹具（DSH 20261211-1337 派单，执行方只建夹具，不改产品）。
// 四个场景，各自真跑产品 CLI，预载探针只在被测子进程内拦截，产品代码零改动。
//   A  asrRunning : 转写子进程已起、未写缓存期间换源（劫持 spawn 认 ASR 子进程，等首条 stderr 后 rename）
//   B  preCache   : wav 已提取、sourceVersion 已算、缓存查找前换源（劫持 execFileSync 的 ffmpeg -vn 提取）
//   C  ocrSnapshot: OCR 子进程起来后破坏共享帧目录，证明 OCR 读的是独立快照
//   D  freshLock  : --fresh 争活锁，锁释放后按新源产出完整新批次，等锁期旧 manifest 不被改
// 输出一行 C7XXW_JSON=...，一个场景一条三态结论。
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, mkdtempSync, renameSync, rmSync, unlinkSync, copyFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename, extname } from 'node:path'
import { spawnSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { unitDirForTag } from '../../lib/work-unit.mjs'

const ROOT = process.cwd()
const LOOK = join(ROOT, 'tools/look.mjs')
const FFMPEG = 'D:/tools/bin/ffmpeg.exe'
const DEPS = 'D:/DeepSeek-Harness/.dsh/bili-watch/deps'
const ASR_SCRIPT = join(DEPS, '_bili-asr.py')
const OCR_SCRIPT = join(ROOT, 'tools/ocr.py')
const SPECIAL = 'bili_watch_71675f71'
const roots = []

const sha256 = (p) => { try { return createHash('sha256').update(readFileSync(p)).digest('hex') } catch { return null } }
const listJpgs = (d) => { try { return readdirSync(d).filter((x) => /\.jpe?g$/i.test(x)).sort() } catch { return [] } }
const localTag = (p) => {
  const h = createHash('sha1').update(p.toLowerCase()).digest('hex').slice(0, 12)
  const base = basename(p, extname(p)).toLowerCase().slice(0, 20).replace(/[^\w\u4e00-\u9fa5-]/g, '_')
  return `local-${base}-${h}`
}
function makeRoot(label) {
  const root = mkdtempSync(join(tmpdir(), 'c7w-' + label + '-'))
  roots.push(root)
  const cache = join(root, SPECIAL), home = join(root, 'home')
  for (const d of [cache, home]) mkdirSync(d, { recursive: true })
  writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  const env = { ...process.env, BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: DEPS }
  return { root, cache, home, env }
}
const jsonOf = (r) => { const s = String(r.stdout || ''); const i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i < 0 || j <= i) return null; try { return JSON.parse(s.slice(i, j + 1)) } catch { return null } }
const framesDirOf = (s, media) => join(s.cache, 'frames', `${localTag(media)}-2s-v2`)
const mfOf = (dir) => { try { return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) } catch { return null } }
const mfPathOf = (dir) => join(dir, 'manifest.json')
const txtsOf = (s, media) => {
  const u = unitDirForTag(s.cache, localTag(media))
  return existsSync(u) ? readdirSync(u).filter((n) => n.endsWith('.txt')).sort() : []
}

function preload(probe, ...args) {
  const code = `await (${probe.toString()})(...${JSON.stringify(args)})`
  return ['--import', 'data:text/javascript,' + encodeURIComponent(code)]
}
function probeResult(r, key) {
  const line = String(r.stderr || '').split('\n').find((l) => l.startsWith(key + '='))
  return line ? line.slice(key.length + 1) : null
}
function runLocal(s, media, extra = []) {
  return spawnSync(process.execPath, [LOOK, 'local', media, '--frames', '--step', '2', '--ffmpeg', FFMPEG, '--format', 'json', ...extra],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
}
// 纯 ASR 调用：纯语音源没有视频流，抽帧必失败，A/B 只关心转写正文，不碰帧。
function runAsrOnly(s, media, extra = []) {
  return spawnSync(process.execPath, [LOOK, 'local', media, '--ffmpeg', FFMPEG, '--format', 'json', ...extra],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
}
// 换源后当前 media 已是新源：读它的 size/mtime 指纹，核对留下的 txt 后缀是不是新源。
function sourceFp(media) {
  try { const st = statSync(media); return { srcSize: st.size, srcMtimeMs: Math.floor(st.mtimeMs) } } catch { return null }
}
// 最终留下的 txt 后缀必须对应「当前（换源后）」这一版源的 size/mtime。
function cacheAttribution(s, media) {
  const fp = sourceFp(media)
  const list = txtsOf(s, media)
  const suffix = fp ? `-${fp.srcSize}-${fp.srcMtimeMs}.txt` : null
  return { currentSourceFp: fp, expectedSuffix: suffix, txts: list, matchesCurrent: Boolean(suffix && list.some((n) => n.endsWith(suffix))) }
}
function runLocalOcr(s, media, extra = []) {
  return spawnSync(process.execPath, [LOOK, 'local', media, '--ocr', '--ffmpeg', FFMPEG, '--format', 'json', ...extra],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
}
function makeLong(path) {
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=5',
    '-vf', 'drawtext=text=TAILMARKER:fontcolor=white:fontsize=28:x=10:y=10', '-t', '12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', path],
    { encoding: 'utf8', timeout: 180000 })
}
function makeShort(path) {
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path], { encoding: 'utf8', timeout: 120000 })
}
const mkSpeech = (path, text) => {
  const ps = `Add-Type -AssemblyName System.Speech; $sp=New-Object System.Speech.Synthesis.SpeechSynthesizer; $sp.SetOutputToWaveFile("${path.replace(/\\/g, '/')}"); $sp.Speak("${text}"); $sp.Dispose()`
  spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 60000 })
}
function makeSpeechMp4(mp4, wav, text) {
  mkSpeech(wav, text)
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, '-c:a', 'aac', mp4], { encoding: 'utf8', timeout: 60000 })
}

// ── 时序 A：ASR 子进程运行期间换源 ──
function runWindowA() {
  const s = makeRoot('asrRunning')
  const media = join(s.root, 'speech.mp4'), replacement = join(s.root, 'replacement.mp4')
  const wavA = join(s.root, 'a.wav'), wavB = join(s.root, 'b.wav')
  makeSpeechMp4(media, wavA, 'the quick brown fox jumps over the lazy dog')
  makeSpeechMp4(replacement, wavB, 'liquor jugs and whiskey bottles on the shelf')
  // 只换 media，让 sourceStillMatches() 失败；wav 保持旧源，本次正文应为 fox。
  const probe2 = preload(swapWhenAsrRunningV2, ASR_SCRIPT, media, replacement)
  const r1 = spawnSync(process.execPath, [...probe2, LOOK, 'local', media, '--ffmpeg', FFMPEG, '--format', 'json'],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
  const j1 = jsonOf(r1)
  const text1 = String(j1?.text || j1?.asr || '')
  const unstable = txtsOf(s, media)
  const r2 = runAsrOnly(s, media, [])
  const text2 = String(jsonOf(r2)?.text || jsonOf(r2)?.asr || '')
  return {
    rc: [r1.status, r2.status],
    swapped: probeResult(r1, 'C7XXW_A_SWAP'),
    unstableCaches: unstable,
    attributionAfterSecond: cacheAttribution(s, media),
    text1: text1.slice(0, 120), text2: text2.slice(0, 120),
    changed: text1 !== text2, staleReuse: text1 !== '' && text1 === text2,
    swappedDuringRun: Boolean(probeResult(r1, 'C7XXW_A_SWAP')),
    err: (String(r1.stderr || '') + '|' + String(r1.error?.message || '')).slice(-600),
  }
}
// 与 swapWhenAsrRunning 同逻辑，但从 args[2] 动态取真实 wav 路径（带 pid）。
async function swapWhenAsrRunningV2(asrScript, media, replacement) {
  const cp = await import('node:child_process')
  const { syncBuiltinESMExports } = await import('node:module')
  const { renameSync: rn } = await import('node:fs')
  const realSpawn = cp.default.spawn
  let swapped = false
  const hook = (bin, args, opts) => {
    const child = realSpawn(bin, args, opts)
    // runVisible(bin, [ASR_SCRIPT, wav, '-o', ...]) → hook(bin, args)：args[0]=ASR_SCRIPT，args[1]=wav
    if (args?.[0] !== asrScript || !args.includes('-o') || swapped) return child
    let fired = false
    const fire = () => {
      if (fired || swapped) return
      fired = true
      try {
        rn(replacement, media)
        swapped = true
        console.error('C7XXW_A_SWAP=' + JSON.stringify({ at: 'asrFirstStderr', wav: args[1] }))
      } catch (e) { console.error('C7XXW_A_SWAP_ERR=' + String(e?.message || e)) }
    }
    child.stderr?.once('data', fire)
    const t = setTimeout(fire, 1500)
    child.once('close', () => clearTimeout(t))
    return child
  }
  cp.default.spawn = hook
  syncBuiltinESMExports()
}

// ── 时序 B：wav 已提取、sourceVersion 已算、缓存查找前换源 ──
// 劫持 execFileSync：ffmpeg -vn 提取已返回（此时 :3825 尚未执行），换源。与时序 A 的
// 「转写子进程运行期间」在产品代码里落点不同：A 在 :4261 之后，B 在 :3825 之前。
async function swapAfterWavBeforeCache(media, replacement) {
  const cp = await import('node:child_process')
  const { syncBuiltinESMExports } = await import('node:module')
  const { renameSync: rn } = await import('node:fs')
  const realExec = cp.default.execFileSync
  cp.default.execFileSync = function (bin, args, opts) {
    const result = realExec(bin, args, opts)
    if (args?.includes('-vn') && args[args.indexOf('-i') + 1] === media && String(args.at(-1)).endsWith('.wav')) {
      rn(replacement, media)
      console.error('C7XXW_B_SWAP=' + JSON.stringify({ at: 'afterWavBeforeSourceVersion' }))
    }
    return result
  }
  syncBuiltinESMExports()
}
function runWindowB() {
  const s = makeRoot('preCache')
  const media = join(s.root, 'speech.mp4'), replacement = join(s.root, 'replacement.mp4')
  const wavA = join(s.root, 'a.wav'), wavB = join(s.root, 'b.wav')
  makeSpeechMp4(media, wavA, 'the quick brown fox jumps over the lazy dog')
  makeSpeechMp4(replacement, wavB, 'liquor jugs and whiskey bottles on the shelf')
  const probe = preload(swapAfterWavBeforeCache, media, replacement)
  const r1 = spawnSync(process.execPath, [...probe, LOOK, 'local', media, '--ffmpeg', FFMPEG, '--format', 'json'],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
  const j1 = jsonOf(r1)
  const text1 = String(j1?.text || j1?.asr || '')
  const unstable = txtsOf(s, media)
  const r2 = runAsrOnly(s, media, [])
  const text2 = String(jsonOf(r2)?.text || jsonOf(r2)?.asr || '')
  return {
    rc: [r1.status, r2.status],
    swapped: probeResult(r1, 'C7XXW_B_SWAP'),
    unstableCaches: unstable,
    attributionAfterSecond: cacheAttribution(s, media),
    text1: text1.slice(0, 120), text2: text2.slice(0, 120),
    changed: text1 !== text2, staleReuse: text1 !== '' && text1 === text2,
    err: (String(r1.stderr || '') + '|' + String(r1.error?.message || '')).slice(-600),
  }
}

// ── 时序 C：OCR 消费期破坏共享目录，证明 OCR 读快照 ──
// 钳制 runSpawn：认 OCR_SCRIPT，记下 args[1]（OCR 实际读的目录），起子进程后立刻破坏共享
// 批次目录（删一半 jpg）。等 close 时回读断言破坏生效、OCR rc=0、文件数不变。
async function sabotageSharedDuringOcr(ocrScript, sharedDir) {
  const cp = await import('node:child_process')
  const { syncBuiltinESMExports } = await import('node:module')
  const { readdirSync: rd, unlinkSync: ul } = await import('node:fs')
  const { join } = await import('node:path')
  const realSpawn = cp.default.spawn
  let done = false
  const hook = (bin, args, opts) => {
    const child = realSpawn(bin, args, opts)
    if (args?.[0] !== ocrScript || done) return child
    done = true
    const input = args[1]
    const snapFiles = rd(input).filter((f) => /\.(jpe?g|png|webp|bmp)$/i.test(f)).sort()
    const before = rd(sharedDir).filter((f) => /\.jpe?g$/i.test(f)).sort()
    const victim = before.slice(0, Math.floor(before.length / 2))
    let sabotage = { ok: false, deleted: [], err: '' }
    try {
      for (const f of victim) ul(join(sharedDir, f))
      sabotage = { ok: true, deleted: victim.length, err: '' }
    } catch (e) { sabotage.err = String(e?.message || e) }
    child.once('close', (rc) => {
      let after = []
      try { after = rd(sharedDir).filter((f) => /\.jpe?g$/i.test(f)).sort() } catch {}
      console.error('C7XXW_C=' + JSON.stringify({
        rc,
        inputIsSnapshot: input !== sharedDir,
        input,
        sharedDir,
        snapCount: snapFiles.length,
        beforeCount: before.length,
        sabotage,
        sharedAfterCount: after.length,
        sharedActuallyDamaged: after.length < before.length,
      }))
    })
    return child
  }
  cp.default.spawn = hook
  syncBuiltinESMExports()
}
function runWindowC() {
  const s = makeRoot('ocrSnapshot')
  const media = join(s.root, 'sample.mp4')
  makeLong(media)
  const dir = framesDirOf(s, media)
  // 基线：不破坏时 OCR 的识别文本（同长源），用普通 runLocalOcr 跑一次拿文本
  const base = runLocalOcr(s, media, [])
  const baseText = String((jsonOf(base)?.ocr || []).join(' '))
  const baseHasMarker = /MARKER/i.test(baseText)
  // 破坏实验：把夹具探针注入，删共享目录一半 jpg，但 OCR 读的快照不受影响
  const probe = preload(sabotageSharedDuringOcr, OCR_SCRIPT, dir)
  const r = spawnSync(process.execPath, [...probe, LOOK, 'local', media, '--ocr', '--ffmpeg', FFMPEG, '--format', 'json', '--fresh'],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
  const c = probeResult(r, 'C7XXW_C')
  let probeJs = null
  try { probeJs = c ? JSON.parse(c) : null } catch {}
  const rText = String((jsonOf(r)?.ocr || []).join(' '))
  return {
    rc: r.status,
    probe: probeJs,
    cliRc: r.status,
    ocrTextHasMarker: /MARKER/i.test(rText),
    ocrTextEqualsBaseline: rText === baseText,
    baseHasMarker,
    destroyedEffectively: probeJs?.sharedActuallyDamaged === true,
    err: (String(r.stderr || '') + '|' + String(r.error?.message || '')).slice(-600),
  }
}

// ── 时序 D：--fresh 争活锁，等锁后按新源产出新批次 ──
async function observeLockContention(lockPath) {
  const { default: fs } = await import('node:fs')
  const { syncBuiltinESMExports } = await import('node:module')
  const realWrite = fs.writeFileSync
  let attempts = 0
  fs.writeFileSync = function (path, data, options) {
    try { return realWrite(path, data, options) } catch (error) {
      if (path === lockPath && options?.flag === 'wx' && error.code === 'EEXIST' && ++attempts === 2) {
        console.error('C7XXW_D_CONTENDED')
      }
      throw error
    }
  }
  syncBuiltinESMExports()
}
async function runWindowD() {
  const s = makeRoot('freshLock')
  const media = join(s.root, 'sample.mp4'), replacement = join(s.root, 'replacement.mp4')
  makeLong(media)
  makeShort(replacement)
  const r1 = runLocal(s, media, [])
  const dir = framesDirOf(s, media)
  const countBefore = jsonOf(r1)?.frames?.count
  const manifestPath = mfPathOf(dir)
  const manifestBefore = sha256(manifestPath)
  const lockPath = join(dir, '.lock')
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now(), owner: 'fixture-live' }))
  const probe = preload(observeLockContention, lockPath)
  const r2 = await new Promise((resolve) => {
    const child = spawn(process.execPath, [...probe, LOOK, 'local', media, '--fresh', '--frames', '--step', '2', '--ffmpeg', FFMPEG, '--format', 'json'],
      { cwd: ROOT, env: s.env, stdio: ['ignore', 'pipe', 'pipe'] })
    const timeout = setTimeout(() => child.kill(), 40000)
    let stdout = '', stderr = '', error, released = false, oldBatchIntact = null
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk
      if (released || error || !stderr.includes('C7XXW_D_CONTENDED')) return
      try {
        oldBatchIntact = stdout === '' && manifestBefore !== null && sha256(manifestPath) === manifestBefore &&
          JSON.parse(readFileSync(lockPath, 'utf8')).owner === 'fixture-live'
        renameSync(replacement, media)
        unlinkSync(lockPath)
        released = true
      } catch (e) { error = e; child.kill() }
    })
    child.on('error', (e) => { error = e })
    child.on('close', (status) => { clearTimeout(timeout); resolve({ status, stdout, stderr, released, oldBatchIntact, error }) })
  })
  const j2 = jsonOf(r2)
  const disk = listJpgs(dir)
  return {
    rc: [r1.status, r2.status],
    countBefore,
    countAfter: j2?.frames?.count ?? null,
    released: r2.released,
    oldBatchIntact: r2.oldBatchIntact,
    returnedStaleCount: j2?.frames?.count === countBefore && countBefore === 6,
    diskCount: disk.length,
    diskMatchesManifest: JSON.stringify(disk) === JSON.stringify(mfOf(dir)?.files?.slice().sort()),
    lockGone: !existsSync(lockPath),
    diagnostics: r2.error?.message || r2.stderr.slice(-600),
  }
}

const scenarios = new Map([
  ['asrRunning', runWindowA],
  ['preCache', runWindowB],
  ['ocrSnapshot', runWindowC],
  ['freshLock', runWindowD],
])
const selectors = process.argv.slice(2)
if (selectors.length > 1 || (selectors.length === 1 && !scenarios.has(selectors[0]))) {
  throw new Error(`用法：node tools/fixtures/c7xx-window-swap-probe.mjs [${[...scenarios.keys()].join('|')}]`)
}
const selected = selectors.length === 1 ? [scenarios.get(selectors[0])] : scenarios.values()
try {
  const results = {}
  for (const run of selected) Object.assign(results, await run())
  console.log('C7XXW_JSON=' + JSON.stringify(results))
} finally {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
