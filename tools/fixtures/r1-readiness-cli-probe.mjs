#!/usr/bin/env node
/**
 * C1965 夹具：R1 ASR/OCR 就绪判据统一 · CLI asr/ocr 与 doctor 隔离现场。
 * 全部合成目录 + c1961-iso-preload.cjs 进程替身（不联网、不起真 Python/ffmpeg）。
 * 覆盖：导入失败、导入超时未证实、脚本缺失、模型缺失/不完整、OCR 导入失败/未证实、doctor 同现场。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, openSync, ftruncateSync, closeSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { MODEL_MIN_BYTES } from '../../lib/model-integrity.mjs'
import { pythonExecutable } from '../../lib/py-env-plan.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const PRELOAD = join(HERE, 'c1961-iso-preload.cjs')
const IS_WIN = process.platform === 'win32'
const BV = 'BV1xx411c7mD'
const tmp = mkdtempSync(join(tmpdir(), 'r1-readiness-cli-'))

function makeVenv(root, kind) {
  const py = pythonExecutable(join(root, kind === 'asr' ? '.venv-asr' : '.venv-ocr'), { win: IS_WIN })
  mkdirSync(dirname(py), { recursive: true })
  writeFileSync(py, 'synth-python', 'utf8')
  return py
}
function makeAsrScript(root) {
  writeFileSync(join(root, '_bili-asr.py'), '# synth\n', 'utf8')
}
function makeModel(root, complete) {
  const repoDir = join(root, '.hf-home', 'hub', 'models--Systran--faster-whisper-small')
  const snap = join(repoDir, 'snapshots', 'rev')
  mkdirSync(join(repoDir, 'refs'), { recursive: true })
  writeFileSync(join(repoDir, 'refs', 'main'), 'rev', 'utf8')
  mkdirSync(snap, { recursive: true })
  writeFileSync(join(snap, 'config.json'), '{}', 'utf8')
  if (complete) {
    writeFileSync(join(snap, 'tokenizer.json'), '{}', 'utf8')
    writeFileSync(join(snap, 'vocabulary.txt'), 'v', 'utf8')
    const fd = openSync(join(snap, 'model.bin'), 'w')
    try { ftruncateSync(fd, MODEL_MIN_BYTES) } finally { closeSync(fd) }
  } else {
    writeFileSync(join(snap, 'model.bin'), 'partial', 'utf8')
  }
}

const stubDir = join(tmp, 'stubs')
mkdirSync(stubDir, { recursive: true })
const stubName = (n) => (IS_WIN ? `${n}.exe` : n)
for (const n of ['ffmpeg', 'ffprobe']) writeFileSync(join(stubDir, stubName(n)), '', 'utf8')
const FFMPEG = join(stubDir, stubName('ffmpeg'))
const FFPROBE = join(stubDir, stubName('ffprobe'))

function caseDirs(name) {
  const dir = join(tmp, name)
  const deps = join(dir, 'deps'), proj = join(dir, 'proj'), home = join(dir, 'home'), cache = join(dir, 'cache', SPECIAL_ROOT_NAME)
  mkdirSync(deps, { recursive: true }); mkdirSync(proj, { recursive: true })
  mkdirSync(join(home, 'bili-watch'), { recursive: true })
  mkdirSync(cache, { recursive: true })
  writeFileSync(join(home, 'bili-watch', 'credential.json'), JSON.stringify({ sessdata: 'S', bili_jct: 'J', buvid3: '3', buvid4: '4' }))
  return { dir, deps, proj, home, cache, log: join(dir, 'cp.log') }
}
function envOf(c, extra = {}) {
  const env = {
    PATH: stubDir, TEMP: tmp, TMP: tmp, DSH_HOME: c.home,
    BILI_WATCH_DEPS: c.deps, BILI_WATCH_PROJ: c.proj, BILI_WATCH_CACHE: c.cache,
    BILI_WATCH_FFMPEG: FFMPEG, BILI_WATCH_FFPROBE: FFPROBE,
    C1961_CP_LOG: c.log, PYTHONDONTWRITEBYTECODE: '1',
  }
  if (IS_WIN) {
    env.SystemRoot = process.env.SystemRoot || ''
    env.SystemDrive = process.env.SystemDrive || 'C:'
    env.ComSpec = process.env.ComSpec || ''
    env.USERPROFILE = c.home
  } else {
    env.HOME = c.home
  }
  return { ...env, ...extra }
}
function callsOf(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return { raw: l } } })
}
function run(c, args, extra = {}) {
  const r = spawnSync(process.execPath, ['--require', PRELOAD, LOOK, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000, env: envOf(c, extra), maxBuffer: 8 * 1024 * 1024,
  })
  const calls = callsOf(c.log)
  let json = null
  try { json = JSON.parse(r.stdout || '') } catch {}
  return {
    rc: r.status,
    stdout: (r.stdout || '').slice(0, 4000),
    stderr: (r.stderr || '').slice(0, 1000),
    calls,
    unexpected: calls.filter((x) => x && x.unexpected),
    json,
  }
}

const out = {}
try {
  // s1：ASR 导入失败（退出码非零）——在转写前报，不碰网络/ffmpeg
  const s1 = caseDirs('s1-asr-import-fail')
  makeVenv(s1.deps, 'asr'); makeAsrScript(s1.deps); makeModel(s1.deps, true)
  out.asrImportFail = run(s1, ['asr', BV], { C1961_PY_IMPORT_OK: '0' })

  // s2：ASR 导入探针超时——按“未证实”报，不伪装成导入失败/缺包
  const s2 = caseDirs('s2-asr-import-timeout')
  makeVenv(s2.deps, 'asr'); makeAsrScript(s2.deps); makeModel(s2.deps, true)
  out.asrImportTimeout = run(s2, ['asr', BV], { C1961_PY_IMPORT_KILLED: '1' })

  // s3：脚本缺失——不启动 Python 探测，直接说明缺件
  const s3 = caseDirs('s3-asr-script-missing')
  makeVenv(s3.deps, 'asr'); makeModel(s3.deps, true)
  out.asrScriptMissing = run(s3, ['asr', BV])

  // s4：模型缺失——Python/导入都通过，仍须在转写前挡住并点名模型
  const s4 = caseDirs('s4-asr-model-missing')
  makeVenv(s4.deps, 'asr'); makeAsrScript(s4.deps)
  out.asrModelMissing = run(s4, ['asr', BV])

  // s5：模型不完整——与缺失分开
  const s5 = caseDirs('s5-asr-model-partial')
  makeVenv(s5.deps, 'asr'); makeAsrScript(s5.deps); makeModel(s5.deps, false)
  out.asrModelPartial = run(s5, ['asr', BV])

  // s6：OCR 导入失败——OCR 门槛不要求模型，消息按 OCR 环境给出
  const s6 = caseDirs('s6-ocr-import-fail')
  makeVenv(s6.deps, 'ocr')
  out.ocrImportFail = run(s6, ['ocr', BV], { C1961_OCR_IMPORT_OK: '0' })

  // s7：OCR 导入超时——未证实
  const s7 = caseDirs('s7-ocr-import-timeout')
  makeVenv(s7.deps, 'ocr')
  out.ocrImportTimeout = run(s7, ['ocr', BV], { C1961_PY_IMPORT_KILLED: '1' })

  // s8：doctor 同现场（模型缺失）——doctor 的 asr/model 与 CLI 同样红
  const s8 = caseDirs('s8-doctor-model-missing')
  makeVenv(s8.deps, 'asr'); makeAsrScript(s8.deps)
  out.doctorModelMissing = run(s8, ['doctor', '--format', 'json'])
  out.doctorModelMissing.items = out.doctorModelMissing.json
    ? Object.fromEntries(out.doctorModelMissing.json.items.map((i) => [i.id, { ok: i.ok, detail: i.detail }]))
    : null

  // s9：doctor 同现场（导入超时）——显示“导入未能证实”，不是导入失败
  const s9 = caseDirs('s9-doctor-import-timeout')
  makeVenv(s9.deps, 'asr'); makeAsrScript(s9.deps); makeModel(s9.deps, true)
  out.doctorImportTimeout = run(s9, ['doctor', '--format', 'json'], { C1961_PY_IMPORT_KILLED: '1' })
  out.doctorImportTimeout.items = out.doctorImportTimeout.json
    ? Object.fromEntries(out.doctorImportTimeout.json.items.map((i) => [i.id, { ok: i.ok, detail: i.detail }]))
    : null

  // s10：help 不触发 Python 探测（R1 懒加载）
  const s10 = caseDirs('s10-help')
  makeVenv(s10.deps, 'asr'); makeAsrScript(s10.deps); makeModel(s10.deps, true)
  out.helpNoPython = run(s10, ['--help'])

  console.log(JSON.stringify(out))
} catch (e) {
  console.log(JSON.stringify({ fatal: String(e && e.stack || e) }))
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}
