/**
 * K7-A（X07-F11 / R1）：模型快照缺 vocabulary.txt 时不得误判完整。
 *
 * 背景（K7-A 用真实 faster-whisper 1.2.1 / ctranslate2 4.8.3 实证）：
 * 只含 model.bin / config.json / tokenizer.json（model.bin 483,546,902 B）而缺 vocabulary.txt 时，
 * WhisperModel 加载直接报 `Cannot load the vocabulary from the model directory`（CPU 回落也同样失败）；
 * 旧三件套判据判 complete → 面板/doctor/CLI 门全绿、`ensureModel` 跳过下载锁死坏状态。
 *
 * 本夹具纯离线：model.bin 用稀疏文件只满足体积下限，不加载模型、不联网。
 * 运行：node tools/fixtures/k7a-model-vocab-probe.mjs [--legacy-mi <改前 model-integrity.mjs 路径>]
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const arg = (name) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : ''
}
const legacyPath = arg('--legacy-mi')
import os from 'node:os'
const tmpRoot = path.join(os.tmpdir(), `k7a-vocab-${process.pid}-${Date.now()}`)
fs.mkdirSync(tmpRoot, { recursive: true })

const out = { ok: false, fatal: null, checks: [], failures: [], facts: {} }
const check = (name, cond, detail) => {
  out.checks.push({ name, pass: !!cond, detail })
  if (!cond) out.failures.push(name)
}

function sliceFn(src, header) {
  const a = src.indexOf(header)
  if (a < 0) throw new Error('找不到函数头：' + header)
  const open = src.indexOf('{', a)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(a, i + 1)
  }
  throw new Error('函数体大括号不闭合：' + header)
}

function bigFile(p, size) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  const fd = fs.openSync(p, 'w')
  try { fs.ftruncateSync(fd, size) } finally { fs.closeSync(fd) }
}

function makeSite(deps, vocab) {
  const home = path.join(deps, '.hf-home')
  const repo = path.join(home, 'hub', 'models--Systran--faster-whisper-small')
  const snap = path.join(repo, 'snapshots', 'rev1')
  fs.mkdirSync(path.join(repo, 'refs'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'refs', 'main'), 'rev1', 'utf8')
  fs.mkdirSync(snap, { recursive: true })
  bigFile(path.join(snap, 'model.bin'), 400_000_000)
  fs.writeFileSync(path.join(snap, 'config.json'), '{}', 'utf8')
  fs.writeFileSync(path.join(snap, 'tokenizer.json'), '{}', 'utf8')
  if (vocab) fs.writeFileSync(path.join(snap, 'vocabulary.txt'), 'vocab', 'utf8')
  // ASR python / 脚本占位，让 readiness/doctor 只卡在模型
  fs.mkdirSync(path.join(deps, '.venv-asr', 'Scripts'), { recursive: true })
  fs.writeFileSync(path.join(deps, '.venv-asr', 'Scripts', 'python.exe'), '', 'utf8')
  fs.writeFileSync(path.join(deps, '_bili-asr.py'), '', 'utf8')
  return { home, repo, snap }
}

const fdSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'fetch-deps.mjs'), 'utf8')
const ensureBody = sliceFn(fdSrc, 'async function ensureModel() {')

async function runEnsure({ mi, home, deps, vocabFillOnDownload }) {
  const logs = []
  const ensureBodyLocal = ensureBody
  // 与改前/改后模块无关地调用同一个 ensureModel 代码，注入不同的 inspectModelHomes
  const ctx = {
    DEPS: deps, FORCE: false, DRY: false,
    IS_WIN: process.platform === 'win32',
    HF_ENDPOINT: 'https://example.invalid', PROXY: '',
    pythonInstallPlan: () => ({
      install: { asrPython: path.join(deps, '.venv-asr', 'Scripts', 'python.exe'), modelHome: home },
      asr: { script: { selected: path.join(deps, '_bili-asr.py') } },
    }),
    join: path.join, sep: path.sep, existsSync: fs.existsSync, MODEL_REPO_DIR: mi.MODEL_REPO_DIR,
    rmSync: fs.rmSync,
    step: (s) => logs.push('STEP ' + String(s)),
    log: (s) => logs.push(String(s)),
    skip: (s) => logs.push('SKIP ' + String(s)),
    run: () => {
      logs.push('RUN')
      if (vocabFillOnDownload) {
        const snapsDir = path.join(home, 'hub', mi.MODEL_REPO_DIR, 'snapshots')
        for (const s of fs.readdirSync(snapsDir)) {
          fs.writeFileSync(path.join(snapsDir, s, 'vocabulary.txt'), 'vocab', 'utf8')
        }
      }
      return { code: 0, out: '', err: '' }
    },
    console: { log: (s) => logs.push(String(s)) },
    inspectModelHomes: mi.inspectModelHomes,
    process: { env: {} },
  }
  let error = ''
  try {
    await vm.runInNewContext(ensureBodyLocal + '\n(async () => { await ensureModel() })()', ctx, { timeout: 10000 })
  } catch (e) {
    error = String(e && e.message ? e.message : e)
  }
  return { logs, error }
}

try {
  const mi = await import(pathToFileURL(path.join(ROOT, 'lib', 'model-integrity.mjs')).href)
  const { pyEnvPlan, pythonEnvReadiness, PROBE_STATUS } = await import(
    pathToFileURL(path.join(ROOT, 'lib', 'py-env-plan.mjs')).href
  ).then(async (m) => {
    const fp = await import(pathToFileURL(path.join(ROOT, 'lib', 'ffmpeg-policy.mjs')).href)
    return { ...m, PROBE_STATUS: fp.PROBE_STATUS }
  })
  const { doctorReport } = await import(pathToFileURL(path.join(ROOT, 'lib', 'doctor.mjs')).href)
  const legacyMi = legacyPath && fs.existsSync(legacyPath)
    ? await import(pathToFileURL(legacyPath).href)
    : null

  check('required_files_include_vocabulary',
    mi.MODEL_REQUIRED_FILES.includes('vocabulary.txt') && mi.MODEL_REQUIRED_FILES.length === 4,
    mi.MODEL_REQUIRED_FILES)

  const base = path.join(tmpRoot, 'deps-a')
  fs.mkdirSync(base, { recursive: true })
  const { home, snap } = makeSite(base, false)
  const plan = pyEnvPlan({ deps: base, proj: path.join(tmpRoot, 'proj-a'), pluginRoot: ROOT })

  // 旧模块对照：三件套齐缺 vocabulary.txt 时旧判据判 complete
  if (legacyMi) {
    const oldScan = legacyMi.inspectModelHomes([home])
    check('legacy_three_files_misjudged_complete', oldScan.state === 'complete', { state: oldScan.state })
  }

  const scan = mi.inspectModelHomes([home])
  check('missing_vocabulary_is_partial', scan.state === 'partial' && scan.missing.includes('vocabulary.txt') && scan.reason.includes('vocabulary.txt'),
    { state: scan.state, missing: scan.missing, reason: scan.reason })

  const row = mi.modelRow(plan.model.homes)
  check('panel_model_row_not_green_without_vocab', row.ok === false && row.detail.includes('vocabulary.txt'), row)

  const ready = pythonEnvReadiness({
    kind: 'asr', pythonFound: true, pythonStatus: PROBE_STATUS.OK, scriptFound: true,
    importProbe: true, modelState: scan.state, requireModel: true,
  })
  check('cli_asr_readiness_blocked_without_vocab', ready.ok === false && ready.stage === 'model_incomplete', ready)

  const doc = await doctorReport({
    env: {
      BILI_WATCH_DEPS: base, BILI_WATCH_PROJ: path.join(tmpRoot, 'proj-a'), DSH_HOME: path.join(tmpRoot, 'home-a'),
      BILI_WATCH_CACHE: path.join(tmpRoot, 'cache-a'), BILI_WATCH_FFMPEG: 'X:\\ffmpeg.exe', BILI_WATCH_FFPROBE: 'X:\\ffprobe.exe',
    },
    pluginRoot: ROOT, home: path.join(tmpRoot, 'home-a'), cfg: {},
    probe: () => true, checkImport: () => ({ ok: true }),
  })
  const mIt = doc.items.find((i) => i.id === 'model')
  const aIt = doc.items.find((i) => i.id === 'asr')
  check('doctor_model_and_asr_red_without_vocab', mIt && mIt.ok === false && aIt && aIt.ok === false,
    { model: mIt && mIt.detail, asr: aIt && aIt.detail })

  // ensureModel 修复机制验证：
  //   1) 下载桩只补 vocabulary.txt：现判据应触发 RUN，随后自动复检 complete；
  //   2) 对照「下载器也没产出完整快照」桩（vocabFillOnDownload=false）：现判据必须抛错而不报装好。
  //   注意：缺件时 fetch-deps 本身不删快照，snapshot_download 会补 vocabulary.txt。
  const rFix = await runEnsure({ mi, home, deps: base, vocabFillOnDownload: true })
  check('ensure_model_downloads_and_recovers_missing_vocab',
    rFix.logs.includes('RUN') && !rFix.error && mi.inspectModelHomes([home]).state === 'complete',
    { logs: rFix.logs, error: rFix.error })

  // 四件齐后三入口一致绿 + ensureModel 跳过
  fs.writeFileSync(path.join(snap, 'vocabulary.txt'), 'vocab', 'utf8')
  const scan2 = mi.inspectModelHomes([home])
  const row2 = mi.modelRow(plan.model.homes)
  const ready2 = pythonEnvReadiness({
    kind: 'asr', pythonFound: true, pythonStatus: PROBE_STATUS.OK, scriptFound: true,
    importProbe: true, modelState: scan2.state, requireModel: true,
  })
  check('four_files_all_green_across_panel_doctor_cli', scan2.state === 'complete' && row2.ok === true && ready2.ok === true,
    { scan: scan2.state, rowOk: row2.ok, readyOk: ready2.ok })

  // 非 force 已完整时应跳过下载
  const rSkip = await runEnsure({ mi, home, deps: base, vocabFillOnDownload: false })
  check('ensure_model_skips_only_when_four_present', !rSkip.logs.includes('RUN') && rSkip.logs.some((l) => l.startsWith('SKIP')), rSkip.logs)

  // 第二现场：download 也没补齐 vocabulary.txt 时 ensureModel 必须抛「仍不完整」，不得误报装好
  const baseB = path.join(tmpRoot, 'deps-b')
  fs.mkdirSync(baseB, { recursive: true })
  const siteB = makeSite(baseB, false)
  fs.writeFileSync(path.join(siteB.snap, 'vocabulary.txt'), 'vocab', 'utf8')
  // 下载桩清空 vocabulary.txt（模拟下载后仍缺 vocabulary.txt）
  const rNoFill = await (async () => {
    const logs = []
    const ctx = {
      DEPS: baseB, FORCE: false, DRY: false, IS_WIN: true,
      HF_ENDPOINT: 'https://example.invalid', PROXY: '',
      pythonInstallPlan: () => ({
        install: { asrPython: path.join(baseB, '.venv-asr', 'Scripts', 'python.exe'), modelHome: siteB.home },
        asr: { script: { selected: path.join(baseB, '_bili-asr.py') } },
      }),
      join: path.join, sep: path.sep, existsSync: fs.existsSync, MODEL_REPO_DIR: mi.MODEL_REPO_DIR,
      rmSync: fs.rmSync, step: (s) => logs.push('STEP ' + s), log: (s) => logs.push(String(s)), skip: (s) => logs.push('SKIP ' + s),
      run: () => { logs.push('RUN'); fs.rmSync(path.join(siteB.snap, 'vocabulary.txt'), { force: true }); return { code: 0, out: '', err: '' } },
      console: { log: (s) => logs.push(String(s)) },
      inspectModelHomes: mi.inspectModelHomes, process: { env: {} },
    }
    // 先让下载跑起来：先删掉 vocabulary.txt
    fs.rmSync(path.join(siteB.snap, 'vocabulary.txt'), { force: true })
    let error = ''
    try {
      await vm.runInNewContext(ensureBody + '\n(async () => { await ensureModel() })()', ctx, { timeout: 10000 })
    } catch (e) { error = String(e && e.message ? e.message : e) }
    return { logs, error }
  })()
  check('ensure_model_fails_when_download_still_lacks_vocab', rNoFill.logs.includes('RUN') && /仍不完整/.test(rNoFill.error), rNoFill)

  // doctor 四件齐时再测一次（补齐后不借别的项报错）
  const doc2 = await doctorReport({
    env: {
      BILI_WATCH_DEPS: base, BILI_WATCH_PROJ: path.join(tmpRoot, 'proj-a'), DSH_HOME: path.join(tmpRoot, 'home-a'),
      BILI_WATCH_CACHE: path.join(tmpRoot, 'cache-a'), BILI_WATCH_FFMPEG: 'X:\\ffmpeg.exe', BILI_WATCH_FFPROBE: 'X:\\ffprobe.exe',
    },
    pluginRoot: ROOT, home: path.join(tmpRoot, 'home-a'), cfg: {},
    probe: () => true, checkImport: () => ({ ok: true }),
  })
  out.facts.doctorAfter = doc2.items.filter((i) => ['asr', 'model'].includes(i.id)).map((i) => ({ id: i.id, ok: i.ok, detail: i.detail }))
  check('doctor_model_asr_green_after_vocab_restored', out.facts.doctorAfter.every((i) => i.ok === true), out.facts.doctorAfter)

  out.ok = out.failures.length === 0
} catch (e) {
  out.fatal = String(e && e.stack ? e.stack : e).slice(0, 2000)
} finally {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
}

process.stdout.write(JSON.stringify(out, null, 2))
process.exit(out.ok && !out.fatal ? 0 : 1)
