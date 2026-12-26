// 回归夹具（Astra 20261210-2227 分工：DSH 只做独立验收与夹具，不改产品）。
// 七项均走真实 ffmpeg / OCR / ASR，依赖取自包外 deps。
// 可传一个场景名，仅构造并运行该场景。省略时维持原有七项串跑。
// 输出一行 C7XX_JSON=...，供 tools/verify.mjs 解析。
//
// 七项：
//   1 普通长换短：磁盘=回执=清单，OCR 无旧尾帧文字
//   2 强刷长换短：同上（C659 已覆盖，这里保留一份以便同一夹具内对照）
//   3 同目录额外用户图片：普通/强刷两条路径下原字节不变、且不进入 OCR 输出
//   4 实际同名写入冲突：目标目录放同名不同内容的文件，产品报冲突不覆盖
//   5 等锁不拿老结果：持锁时第二次请求不得静默复用第一次结果
//   6 提取音频期间源变化：本次结果不登记为可复用（srcUnstable 同口径）
//   7 抽帧返回→OCR 消费结束的活动保护：断言锁覆盖范围（现产品锁在抽帧 finally 就释放）
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, mkdtempSync, renameSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename, extname } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { unitDirForTag } from '../../lib/work-unit.mjs'

const ROOT = process.cwd()
const LOOK = join(ROOT, 'tools/look.mjs')
const FFMPEG = 'D:/tools/bin/ffmpeg.exe'
const DEPS = 'D:/DeepSeek-Harness/.dsh/bili-watch/deps'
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
  const root = mkdtempSync(join(tmpdir(), 'c7-' + label + '-'))
  roots.push(root)
  const cache = join(root, SPECIAL), home = join(root, 'home')
  for (const d of [cache, home]) mkdirSync(d, { recursive: true })
  writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  const env = { ...process.env, BILI_WATCH_CACHE: cache, DSH_HOME: home, BILI_WATCH_DEPS: DEPS }
  return { root, cache, home, env }
}
const jsonOf = (r) => { const s = String(r.stdout || ''); const i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i < 0 || j <= i) return null; try { return JSON.parse(s.slice(i, j + 1)) } catch { return null } }
const runLocal = (s, media, extra = []) => spawnSync(process.execPath, [LOOK, 'local', media, '--frames', '--step', '2', '--ffmpeg', FFMPEG, '--format', 'json', ...extra],
  { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 240000, maxBuffer: 16 * 1024 * 1024 })
const framesDirOf = (s, media) => join(s.cache, 'frames', `${localTag(media)}-2s-v2`)
const mfOf = (dir) => { try { return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) } catch { return null } }

// 仅在被测 CLI 子进程预载探针，保留实际命令、参数、退出状态和媒体工具。
function preload(probe, ...args) {
  const code = `await (${probe.toString()})(...${JSON.stringify(args)})`
  return ['--import', 'data:text/javascript,' + encodeURIComponent(code)]
}

function probeResult(r, key) {
  const prefix = key + '='
  const line = String(r.stderr || '').split('\n').find((l) => l.startsWith(prefix))
  return line ? JSON.parse(line.slice(prefix.length)) : null
}

async function observeOcr(ocrScript, lockPath) {
  const { default: childProcess } = await import('node:child_process')
  const { syncBuiltinESMExports } = await import('node:module')
  const { readFileSync, readdirSync } = await import('node:fs')
  const realSpawn = childProcess.spawn
  const owner = () => {
    try {
      const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
      return lock.pid === process.pid ? lock.owner : null
    } catch { return null }
  }
  childProcess.spawn = function (bin, args, opts) {
    if (args?.[0] !== ocrScript) return realSpawn(bin, args, opts)
    const ownerAtStart = owner()
    const files = readdirSync(args[1]).filter((f) => /\.(jpe?g|png|webp|bmp)$/i.test(f)).sort()
    const child = realSpawn(bin, args, opts)
    child.once('close', (rc) => {
      const lockHeld = Boolean(ownerAtStart && owner() === ownerAtStart)
      console.error('C7XX_OCR=' + JSON.stringify({ rc, files, lockHeld }))
    })
    return child
  }
  syncBuiltinESMExports()
}

function runLocalOcr(s, media, extra = []) {
  const probe = preload(observeOcr, join(ROOT, 'tools', 'ocr.py'), join(framesDirOf(s, media), '.lock'))
  const r = spawnSync(process.execPath, [...probe, LOOK, 'local', media, '--ocr', '--ffmpeg', FFMPEG, '--format', 'json', ...extra],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
  return { ...r, ocr: probeResult(r, 'C7XX_OCR') }
}

// 长源：12 秒，烧 TAILMARKER（末尾几帧有字）
function makeLong(path) {
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=5',
    '-vf', 'drawtext=text=TAILMARKER:fontcolor=white:fontsize=28:x=10:y=10', '-t', '12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', path],
    { encoding: 'utf8', timeout: 180000 })
}
// 短源：4 秒纯色无字
function makeShort(path) {
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path], { encoding: 'utf8', timeout: 120000 })
}
// 用户图片：带可辨识文字 NOTEFILE，OCR 若能读到就说明它进了 OCR 输入
function makeNoteImg(path) {
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=320x180:d=1',
    '-vf', 'drawtext=text=NOTEFILE:fontcolor=black:fontsize=36:x=10:y=60', '-frames:v', '1', path],
    { encoding: 'utf8', timeout: 60000 })
}

// ── 1 + 2：普通 / 强刷 长换短 ──
function runSwap(key, fresh) {
  const s = makeRoot(key)
  const media = join(s.root, 'sample.mp4')
  makeLong(media)
  const r1 = runLocalOcr(s, media, [])
  const dir = framesDirOf(s, media)
  const count1 = listJpgs(dir).length
  const ocr1 = String((jsonOf(r1)?.ocr || []).join(' '))
  makeShort(media)
  const extra = fresh ? ['--fresh'] : []
  const r2 = runLocalOcr(s, media, extra)
  const j2 = jsonOf(r2)
  const ocr2 = String((j2?.ocr || []).join(' '))
  const count2 = listJpgs(dir).length
  const mf2 = mfOf(dir)
  const mfFiles = Array.isArray(mf2?.files) ? mf2.files.length : null
  return {
    rc: [r1.status, r2.status],
    countBefore: count1, countAfter: count2,
    reportCount: j2?.frames?.count, manifestFiles: mfFiles,
    diskEqManifest: count2 === mfFiles,
    diskEqReport: count2 === j2?.frames?.count,
    shrank: count2 < count1,
    ocr1HasMarker: /MARKER/i.test(ocr1),
    ocr2HasMarker: /MARKER/i.test(ocr2),
    ocrRuns: [r1.ocr, r2.ocr],
    diskNames: listJpgs(dir),
    ocr2Head: ocr2.slice(0, 160),
    err1: (String(r1.stderr || '') + '|' + String(r1.error?.message || '')).slice(-400),
    err2: (String(r2.stderr || '') + '|' + String(r2.error?.message || '')).slice(-400),
  }
}

// ── 3：同目录额外用户图片（普通 + 强刷两条路径）──
function runNote(key, fresh) {
  const s = makeRoot(key)
  const media = join(s.root, 'sample.mp4')
  makeLong(media)
  const r1 = runLocal(s, media, [])           // 先建目录，不带 OCR
  const dir = framesDirOf(s, media)
  const note = join(dir, 'note.jpg')
  makeNoteImg(note)
  const noteShaBefore = sha256(note)
  makeShort(media)
  const r2 = runLocalOcr(s, media, fresh ? ['--fresh'] : [])
  const j2 = jsonOf(r2)
  const ocr2 = String((j2?.ocr || []).join(' '))
  return {
    rc: [r1.status, r2.status],
    noteAlive: existsSync(note),
    noteSameBytes: noteShaBefore !== null && sha256(note) === noteShaBefore,
    noteInOcr: /NOTEFILE/i.test(ocr2),     // 用户图片不得进入 OCR 输出
    framesAfter: listJpgs(dir).filter((f) => f !== 'note.jpg').length,
    ocr: r2.ocr,
    ocr2Head: ocr2.slice(0, 160),
  }
}

// ── 4：实际同名写入冲突（放同名不同内容文件，产品须报冲突不覆盖）──
function runClash() {
  const s = makeRoot('clash')
  const media = join(s.root, 'sample.mp4')
  makeLong(media)
  const r1 = runLocal(s, media, [])
  const dir = framesDirOf(s, media)
  // 取一个将被重写的名字（01），把内容换掉但不更新 meta 凭证 → 内容与凭证不符
  const victim = listJpgs(dir).find((f) => /-01\.jpg$/i.test(f))
  const victimPath = join(dir, victim)
  const origBytes = readFileSync(victimPath)
  writeFileSync(victimPath, Buffer.concat([origBytes, Buffer.from([0xff, 0xd9])]))  // 追加字节，长度变
  const victimShaAfterTamper = sha256(victimPath)
  // 同源同参再跑：缓存命中会直接返回，所以换源强制重抽
  makeShort(media)
  const r2 = runLocal(s, media, [])
  const stderr = String(r2.stderr || '') + String(r2.stdout || '')
  return {
    rc: [r1.status, r2.status],
    victim,
    victimBytesIntact: sha256(victimPath) === victimShaAfterTamper,
    reported: /无法证明属于本批|已停止、没有覆盖或删除/.test(stderr),
    stderrHead: stderr.slice(0, 300),
  }
}

// ── 5：等锁不拿老结果 ──
async function observeLockContention(lockPath) {
  const { default: fs } = await import('node:fs')
  const { syncBuiltinESMExports } = await import('node:module')
  const realWrite = fs.writeFileSync
  let attempts = 0
  fs.writeFileSync = function (path, data, options) {
    try { return realWrite(path, data, options) } catch (error) {
      if (path === lockPath && options?.flag === 'wx' && error.code === 'EEXIST' && ++attempts === 2) {
        console.error('C7XX_LOCK_CONTENDED')
      }
      throw error
    }
  }
  syncBuiltinESMExports()
}

async function runLock() {
  const s = makeRoot('lock')
  const media = join(s.root, 'sample.mp4')
  const replacement = join(s.root, 'replacement.mp4')
  makeLong(media)
  makeShort(replacement)
  const r1 = runLocal(s, media, [])
  const dir = framesDirOf(s, media)
  const countBefore = jsonOf(r1)?.frames?.count
  const manifestPath = join(dir, 'manifest.json')
  const manifestBefore = sha256(manifestPath)
  // 人为放一个活锁（owner 为当前存活进程）
  const lockPath = join(dir, '.lock')
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now(), owner: 'fixture-live' }))
  const probe = preload(observeLockContention, lockPath)
  const r2 = await new Promise((resolve) => {
    const child = spawn(process.execPath, [...probe, LOOK, 'local', media, '--frames', '--step', '2', '--ffmpeg', FFMPEG, '--format', 'json'],
      { cwd: ROOT, env: s.env, stdio: ['ignore', 'pipe', 'pipe'] })
    const timeout = setTimeout(() => child.kill(), 30000)
    let stdout = '', stderr = '', error, released = false, oldBatchIntact = false
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk
      if (released || error || !stderr.includes('C7XX_LOCK_CONTENDED')) return
      try {
        oldBatchIntact = stdout === '' && manifestBefore !== null && sha256(manifestPath) === manifestBefore &&
          JSON.parse(readFileSync(lockPath, 'utf8')).owner === 'fixture-live'
        renameSync(replacement, media)
        unlinkSync(lockPath)
        released = true
      } catch (e) {
        error = e
        child.kill()
      }
    })
    child.on('error', (e) => { error = e })
    child.on('close', (status) => {
      clearTimeout(timeout)
      resolve({ status, stdout, stderr, released, oldBatchIntact, error })
    })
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
    diagnostics: r2.error?.message || r2.stderr.slice(-500),
  }
}

// ── 6：提取音频期间源变化不绑定新源（ASR 路径）──
async function replaceSourceDuringExtraction(media, replacement) {
  const { default: childProcess } = await import('node:child_process')
  const { syncBuiltinESMExports } = await import('node:module')
  const { renameSync } = await import('node:fs')
  const realExec = childProcess.execFileSync
  childProcess.execFileSync = function (bin, args, opts) {
    const result = realExec(bin, args, opts)
    if (args?.includes('-vn') && args[args.indexOf('-i') + 1] === media && args.at(-1).endsWith('.wav')) {
      // 真实 ffmpeg 已把 A 写入 wav，此时切成 B，再把控制权交回产品的源指纹复核。
      renameSync(replacement, media)
      console.error('C7XX_AUDIO_SWAP=true')
    }
    return result
  }
  syncBuiltinESMExports()
}

function runAsr() {
  const s = makeRoot('asrsrc')
  const media = join(s.root, 'speech.mp4')
  const replacement = join(s.root, 'replacement.mp4')
  // 用 SAPI 和 ffmpeg 造两段不同的语音，再由产品的 ASR 实际转写。
  const mkSpeech = (path, text) => {
    const ps = `Add-Type -AssemblyName System.Speech; $sp=New-Object System.Speech.Synthesis.SpeechSynthesizer; $sp.SetOutputToWaveFile("${path.replace(/\\/g, '/')}"); $sp.Speak("${text}"); $sp.Dispose()`
    spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 60000 })
  }
  const wavA = join(s.root, 'a.wav')
  const wavB = join(s.root, 'b.wav')
  mkSpeech(wavA, 'the quick brown fox jumps over the lazy dog')
  mkSpeech(wavB, 'liquor jugs and whiskey bottles on the shelf')
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wavA, '-c:a', 'aac', media], { encoding: 'utf8', timeout: 60000 })
  spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wavB, '-c:a', 'aac', replacement], { encoding: 'utf8', timeout: 60000 })
  const unit = unitDirForTag(s.cache, localTag(media))
  const texts = () => existsSync(unit) ? readdirSync(unit).filter((name) => name.endsWith('.txt')) : []
  const probe = preload(replaceSourceDuringExtraction, media, replacement)
  const r1 = spawnSync(process.execPath, [...probe, LOOK, 'local', media, '--frames', '--step', '2', '--ffmpeg', FFMPEG, '--format', 'json'],
    { cwd: ROOT, env: s.env, encoding: 'utf8', timeout: 240000, maxBuffer: 16 * 1024 * 1024 })
  const j1 = jsonOf(r1)
  const text1 = String(j1?.text || j1?.asr || '')
  const unstableCaches = texts()
  const r2 = runLocal(s, media, [])
  const j2 = jsonOf(r2)
  const text2 = String(j2?.text || j2?.asr || '')
  return {
    rc: [r1.status, r2.status],
    switchedDuringExtraction: probeResult(r1, 'C7XX_AUDIO_SWAP'),
    unstableCaches,
    stableCaches: texts(),
    text1: text1.slice(0, 120), text2: text2.slice(0, 120),
    changed: text1 !== text2,
    // 换源后普通重跑必须重转，不能拿第一次的文本
    staleReuse: text1 !== '' && text1 === text2,
    diagnostics: [r1, r2].map((r) => String(r.stderr || '').slice(-500)),
  }
}

// ── 7：抽帧返回→OCR 消费结束的活动保护（只读观测）──
function runActivityProtection() {
  const s = makeRoot('actprot')
  const media = join(s.root, 'sample.mp4')
  makeLong(media)
  const dir = framesDirOf(s, media)
  const r = runLocalOcr(s, media)
  const frames = listJpgs(dir)
  return {
    rc: r.status,
    ocr: r.ocr,
    ocrHasMarker: /MARKER/i.test((jsonOf(r)?.ocr || []).join(' ')),
    frames,
    lockReleased: !existsSync(join(dir, '.lock')),
    diagnostics: String(r.stderr || '').slice(-500),
  }
}

const scenarios = new Map([
  ['normal', () => ({ normal: runSwap('normal', false) })],
  ['fresh', () => ({ fresh: runSwap('fresh', true) })],
  ['note', () => ({ noteNormal: runNote('noteNormal', false), noteFresh: runNote('noteFresh', true) })],
  ['clash', () => ({ clash: runClash() })],
  ['lock', async () => ({ lock: await runLock() })],
  ['asrsrc', () => ({ asrsrc: runAsr() })],
  ['actprot', () => ({ actprot: runActivityProtection() })],
])
const selectors = process.argv.slice(2)
if (selectors.length > 1 || (selectors.length === 1 && !scenarios.has(selectors[0]))) {
  throw new Error(`用法：node tools/fixtures/c7xx-normal-swap-regression.mjs [${[...scenarios.keys()].join('|')}]`)
}
const selected = selectors.length === 1 ? [scenarios.get(selectors[0])] : scenarios.values()
try {
  const results = {}
  for (const run of selected) Object.assign(results, await run())
  console.log('C7XX_JSON=' + JSON.stringify(results))
} finally {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
