#!/usr/bin/env node
/**
 * K7-A DSH 状态矩阵夹具（对同一合成现场比对面板/doctor/CLI 三入口）：
 *   - 用本夹具的环境和 k4a-cp-net-stub.cjs 替身；只调用真实入口：
 *     面板 = 真实 index.js apply + /api/bili-watch/status handler（同进程多步、fresh/缓存切换）；
 *     doctor = 真 tools/look.mjs doctor --format json 子进程；
 *     CLI = 真 tools/look.mjs asr/ocr 子进程（只断就绪门，不联网、不起真推理）。
 *   - 输出一行 K7A_MATRIX_JSON=<json>；证据/判定在 verify 的 C1979。
 *   - 不访问真实 HOME/DSH_HOME/依赖/模型/凭据/网络；全部临时物在 K7_TMP 下。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { MODEL_MIN_BYTES, MODEL_REPO_DIR } from '../../lib/model-integrity.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const PRELOAD = path.join(HERE, 'k4a-cp-net-stub.cjs')
const PANEL_CHILD = path.join(HERE, 'k7a-dsh-panel-child.mjs')
const LOOK = path.join(ROOT, 'tools', 'look.mjs')
const IS_WIN = process.platform === 'win32'
const BV = 'BV1xx411c7mD'
const baseTmp = process.env.K7_TMP ? path.join(process.env.K7_TMP, 'k7a-matrix-' + process.pid) : fs.mkdtempSync(path.join(os.tmpdir(), 'k7a-matrix-'))

const baseState = {
  pyVersionOk: true, asrImportOk: true, ocrImportOk: true, ffmpegOk: true,
  smiMode: 'enoent', probeGpuDllOk: false, ytdlpVerOk: false, findSpecNvidiaOk: false,
}
const S = {
  normal: {},
  asrFail: { asrImportOk: false },
  asrRecovered: {},
  ffmpegFail: { ffmpegOk: false },
  ffmpegRecovered: {},
  ocrFail: { ocrImportOk: false },
  ocrRecovered: {},
  modelPartial: {},
  modelRecovered: {},
  modelMissing: {},
  modelRecovered2: {},
}
const checks = []
const facts = {}
const failures = []
function check(name, cond, detail) {
  checks.push({ name, pass: !!cond, detail })
  if (!cond) failures.push(name)
}

function writeFile(p, s = '') {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, s, 'utf8')
}
function makeVenv(deps, kind) {
  const rel = IS_WIN ? ['Scripts', 'python.exe'] : ['bin', 'python']
  const py = path.join(deps, kind === 'asr' ? '.venv-asr' : '.venv-ocr', ...rel)
  writeFile(py, 'synthetic-python')
  return py
}
function makeModel(deps) {
  const repo = path.join(deps, '.hf-home', 'hub', MODEL_REPO_DIR)
  const rev = 'rev7'
  writeFile(path.join(repo, 'refs', 'main'), rev)
  const snap = path.join(repo, 'snapshots', rev)
  writeFile(path.join(snap, 'config.json'), '{}')
  writeFile(path.join(snap, 'tokenizer.json'), '{}')
  writeFile(path.join(snap, 'vocabulary.txt'), 'v')
  const fd = fs.openSync(path.join(snap, 'model.bin'), 'w')
  try { fs.ftruncateSync(fd, MODEL_MIN_BYTES) } finally { fs.closeSync(fd) }
  return { repo, snap, rev }
}

function scenario(name) {
  const dir = path.join(baseTmp, name)
  const deps = path.join(dir, 'deps')
  const proj = path.join(dir, 'proj')
  const home = path.join(dir, 'home')
  const cache = path.join(dir, 'cache', 'bili_watch_71675f71')
  const stubBin = path.join(dir, 'stub-bin')
  fs.mkdirSync(deps, { recursive: true })
  fs.mkdirSync(proj, { recursive: true })
  fs.mkdirSync(path.join(home, 'bili-watch'), { recursive: true })
  fs.mkdirSync(cache, { recursive: true })
  fs.mkdirSync(stubBin, { recursive: true })
  const asrPy = makeVenv(deps, 'asr')
  const ocrPy = makeVenv(deps, 'ocr')
  writeFile(path.join(deps, '_bili-asr.py'), '# synthetic\n')
  for (const n of ['ffmpeg', 'ffprobe']) writeFile(path.join(stubBin, IS_WIN ? n + '.exe' : n), 'synthetic')
  const model = makeModel(deps)
  const stateFile = path.join(dir, 'state.json')
  const callLog = path.join(dir, 'calls.jsonl')
  const env = {
    PATH: stubBin, TEMP: dir, TMP: dir, DSH_HOME: home,
    BILI_WATCH_DEPS: deps, BILI_WATCH_PROJ: proj, BILI_WATCH_CACHE: cache,
    BILI_WATCH_FFMPEG: path.join(stubBin, IS_WIN ? 'ffmpeg.exe' : 'ffmpeg'),
    BILI_WATCH_FFPROBE: path.join(stubBin, IS_WIN ? 'ffprobe.exe' : 'ffprobe'),
    K4A_STATE_FILE: stateFile, K4A_CALLS_LOG: callLog,
    PYTHONDONTWRITEBYTECODE: '1', UV_CACHE_DIR: path.join(dir, 'uv-cache'),
  }
  if (IS_WIN) {
    env.SystemRoot = process.env.SystemRoot || ''
    env.SystemDrive = process.env.SystemDrive || 'C:'
    env.ComSpec = process.env.ComSpec || ''
    env.USERPROFILE = home
    env.LOCALAPPDATA = path.join(dir, 'localappdata')
  } else env.HOME = home
  return { dir, deps, proj, home, cache, stubBin, asrPy, ocrPy, model, stateFile, callLog, env }
}
function setState(c, state) { fs.writeFileSync(c.stateFile, JSON.stringify({ ...baseState, ...state }), 'utf8') }
function resetCalls(c) { try { fs.rmSync(c.callLog, { force: true }) } catch {} }
function readCalls(c) {
  if (!fs.existsSync(c.callLog)) return []
  return fs.readFileSync(c.callLog, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return { kind: 'bad' } } })
}
function runNode(c, args, extraEnv = {}, timeout = 60000) {
  return spawnSync(process.execPath, ['--require', PRELOAD, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout, env: { ...c.env, ...extraEnv }, maxBuffer: 16 * 1024 * 1024,
  })
}
function doctor(c, stateName, state) {
  setState(c, state)
  resetCalls(c)
  const r = runNode(c, [LOOK, 'doctor', '--format', 'json'])
  let json = null
  try { json = JSON.parse(r.stdout || '') } catch {}
  const items = {}
  for (const it of (json?.items || [])) items[it.id] = { ok: it.ok, detail: String(it.detail || '') }
  return { stateName, rc: r.status, items, calls: readCalls(c), stderr: (r.stderr || '').slice(0, 600) }
}
function cli(c, cmd, stateName, state) {
  setState(c, state)
  resetCalls(c)
  const r = runNode(c, [LOOK, cmd, BV])
  const txt = `${r.stdout || ''}\n${r.stderr || ''}`
  const calls = readCalls(c)
  return {
    stateName, cmd, rc: r.status, text: txt.slice(0, 1000),
    networkCalls: calls.filter((x) => x.kind === 'network').length,
    pythonCalls: calls.filter((x) => x.kind === 'py-import-asr' || x.kind === 'py-import-ocr' || x.kind === 'python').length,
    calls,
    readinessBlocked: /本地转写环境不可用|本地转写环境未证实|OCR 环境不可用|OCR 环境未证实/.test(txt),
  }
}
function runPanel(c, steps) {
  const planFile = path.join(c.dir, 'panel-plan.json')
  fs.writeFileSync(planFile, JSON.stringify({ baseState, steps }), 'utf8')
  resetCalls(c)
  const r = runNode(c, [PANEL_CHILD], { K7_PANEL_PLAN: planFile })
  let json = null
  try { json = JSON.parse((r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '{}') } catch {}
  return { rc: r.status, json, stderr: (r.stderr || '').slice(0, 800) }
}

let fatal = null
try {
  // ════════ 面板多步（同一进程，观察 fresh 与缓存）════════
  const p = scenario('panel')
  const tok = path.join(p.model.snap, 'tokenizer.json')
  const hf = path.join(p.deps, '.hf-home')
  const hfBak = path.join(p.deps, '.hf-home.bak')
  const panelSteps = [
    { name: 'normal', fresh: true, state: S.normal },
    { name: 'asrFail', fresh: true, state: S.asrFail },
    { name: 'asrFailCached', fresh: false, state: S.asrFail },
    { name: 'asrRecovered', fresh: true, state: S.asrRecovered },
    { name: 'asrRecoveredCached', fresh: false, state: S.asrRecovered },
    { name: 'ffmpegFail', fresh: true, state: S.ffmpegFail },
    { name: 'ffmpegRecovered', fresh: true, state: S.ffmpegRecovered },
    { name: 'ocrFail', fresh: true, state: S.ocrFail },
    { name: 'ocrRecovered', fresh: true, state: S.ocrRecovered },
    { name: 'modelPartial', fresh: true, state: S.modelPartial, ops: [{ remove: tok }] },
    { name: 'modelPartialCached', fresh: false, state: S.modelPartial },
    { name: 'modelRecovered', fresh: true, state: S.modelRecovered, ops: [{ write: [tok, '{}'] }] },
    { name: 'modelMissing', fresh: true, state: S.modelMissing, ops: [{ rename: [hf, hfBak] }] },
    { name: 'modelMissingRecovered', fresh: true, state: S.modelRecovered2, ops: [{ rename: [hfBak, hf] }] },
  ]
  const pr = runPanel(p, panelSteps)
  facts.panel = { rc: pr.rc, fatal: pr.json?.fatal || null, steps: pr.json?.steps || [], stderr: pr.stderr }
  const step = (n) => (pr.json?.steps || []).find((s) => s.name === n) || null
  const rows = (n) => step(n)?.facts || {}
  const row = (n, id) => rows(n)[id] || null
  const callKinds = (n) => (step(n)?.calls || []).map((x) => x.kind)

  check('panel_ok', pr.rc === 0 && pr.json?.ok === true && !pr.json?.fatal, `rc=${pr.rc} fatal=${pr.json?.fatal || ''} stderr=${pr.stderr}`)
  check('panel_normal_all_relevant_green', ['asr', 'ocr', 'model', 'ffmpeg'].every((id) => row('normal', id)?.ok === true),
    JSON.stringify(['asr', 'ocr', 'model', 'ffmpeg'].map((id) => [id, row('normal', id)?.ok])))
  check('panel_asr_fail_false_detail', row('asrFail', 'asr')?.ok === false && /无法导入.*faster_whisper/.test(row('asrFail', 'asr')?.detail || ''),
    row('asrFail', 'asr')?.detail)
  check('panel_asr_fail_ocr_model_green', row('asrFail', 'ocr')?.ok === true && row('asrFail', 'model')?.ok === true,
    JSON.stringify({ ocr: row('asrFail', 'ocr')?.ok, model: row('asrFail', 'model')?.ok }))
  check('panel_asr_fail_cached_no_new_import_probe', row('asrFailCached', 'asr')?.ok === false
    && !(callKinds('asrFailCached') || []).includes('py-import-asr'),
    JSON.stringify({ ok: row('asrFailCached', 'asr')?.ok, calls: callKinds('asrFailCached') }))
  check('panel_asr_recovered_fresh_green', row('asrRecovered', 'asr')?.ok === true, row('asrRecovered', 'asr')?.detail)
  check('panel_asr_recovered_cached_green', row('asrRecoveredCached', 'asr')?.ok === true, row('asrRecoveredCached', 'asr')?.detail)
  check('panel_ffmpeg_fail_capabilities_green', row('ffmpegFail', 'ffmpeg')?.ok === false
    && row('ffmpegFail', 'asr')?.ok === true && row('ffmpegFail', 'ocr')?.ok === true && row('ffmpegFail', 'model')?.ok === true,
    JSON.stringify({ ffmpeg: row('ffmpegFail', 'ffmpeg')?.ok, asr: row('ffmpegFail', 'asr')?.ok, ocr: row('ffmpegFail', 'ocr')?.ok, model: row('ffmpegFail', 'model')?.ok }))
  check('panel_ffmpeg_recovered_green', row('ffmpegRecovered', 'ffmpeg')?.ok === true, row('ffmpegRecovered', 'ffmpeg')?.detail)
  check('panel_ocr_fail_false_detail', row('ocrFail', 'ocr')?.ok === false && /无法导入.*rapidocr/.test(row('ocrFail', 'ocr')?.detail || ''),
    row('ocrFail', 'ocr')?.detail)
  check('panel_ocr_fail_asr_model_green', row('ocrFail', 'asr')?.ok === true && row('ocrFail', 'model')?.ok === true,
    JSON.stringify({ asr: row('ocrFail', 'asr')?.ok, model: row('ocrFail', 'model')?.ok }))
  check('panel_ocr_recovered_green', row('ocrRecovered', 'ocr')?.ok === true, row('ocrRecovered', 'ocr')?.detail)
  check('panel_model_partial_false_and_env_asr_green', row('modelPartial', 'model')?.ok === false
    && /模型不完整/.test(row('modelPartial', 'model')?.detail || '') && row('modelPartial', 'asr')?.ok === true,
    JSON.stringify({ model: row('modelPartial', 'model'), asrOk: row('modelPartial', 'asr')?.ok }))
  check('panel_model_partial_cached_no_reprobe', row('modelPartialCached', 'model')?.ok === false, row('modelPartialCached', 'model')?.detail)
  check('panel_model_recovered_green', row('modelRecovered', 'model')?.ok === true && row('modelRecovered', 'asr')?.ok === true,
    JSON.stringify({ model: row('modelRecovered', 'model')?.ok, asr: row('modelRecovered', 'asr')?.ok }))
  check('panel_model_missing_false', row('modelMissing', 'model')?.ok === false
    && /模型未找到|模型不完整|没找到模型/.test(row('modelMissing', 'model')?.detail || ''),
    row('modelMissing', 'model')?.detail)
  check('panel_model_missing_recovered_green', row('modelMissingRecovered', 'model')?.ok === true, row('modelMissingRecovered', 'model')?.detail)
  check('panel_network_zero', (pr.json?.steps || []).every((s) => !(s.calls || []).some((x) => x.kind === 'network')),
    JSON.stringify((pr.json?.steps || []).map((s) => [s.name, (s.calls || []).filter((x) => x.kind === 'network').length])))

  // ════════ doctor 同现场（真实 CLI，离线替身）════════
  const d = scenario('doctor')
  const docs = {}
  docs.normal = doctor(d, 'normal', S.normal)
  docs.asrFail = doctor(d, 'asrFail', S.asrFail)
  docs.asrRecovered = doctor(d, 'asrRecovered', S.asrRecovered)
  docs.ffmpegFail = doctor(d, 'ffmpegFail', S.ffmpegFail)
  docs.ffmpegRecovered = doctor(d, 'ffmpegRecovered', S.ffmpegRecovered)
  docs.ocrFail = doctor(d, 'ocrFail', S.ocrFail)
  docs.ocrRecovered = doctor(d, 'ocrRecovered', S.ocrRecovered)
  const dTok = path.join(d.model.snap, 'tokenizer.json')
  const dTokText = fs.readFileSync(dTok, 'utf8')
  try { fs.rmSync(dTok, { force: true }) } catch {}
  docs.modelPartial = doctor(d, 'modelPartial', S.modelPartial)
  writeFile(dTok, dTokText)
  docs.modelRecovered = doctor(d, 'modelRecovered', S.modelRecovered)
  const dHf = path.join(d.deps, '.hf-home')
  const dHfBak = path.join(d.deps, '.hf-home.bak')
  try { fs.renameSync(dHf, dHfBak) } catch {}
  docs.modelMissing = doctor(d, 'modelMissing', S.modelMissing)
  try { fs.renameSync(dHfBak, dHf) } catch {}
  docs.modelMissingRecovered = doctor(d, 'modelMissingRecovered', S.modelRecovered2)
  facts.doctor = docs
  // doctor asr/model 状态；OCR 无独立项不捏造
  check('doctor_has_no_ocr_item', !('ocr' in docs.normal.items), Object.keys(docs.normal.items).join(','))
  check('doctor_asr_fail_import', docs.asrFail.items.asr?.ok === false && /faster_whisper 导入失败/.test(docs.asrFail.items.asr?.detail || ''),
    docs.asrFail.items.asr?.detail)
  check('doctor_asr_recovered_green', docs.asrRecovered.items.asr?.ok === true && docs.asrRecovered.items.model?.ok === true,
    JSON.stringify({ asr: docs.asrRecovered.items.asr, model: docs.asrRecovered.items.model }))
  check('doctor_ffmpeg_fail_asr_model_green', docs.ffmpegFail.items.ffmpeg?.ok === false
    && docs.ffmpegFail.items.ffprobe?.ok === false && docs.ffmpegFail.items.asr?.ok === true
    && docs.ffmpegFail.items.model?.ok === true,
    JSON.stringify({ ffmpeg: docs.ffmpegFail.items.ffmpeg?.ok, ffprobe: docs.ffmpegFail.items.ffprobe?.ok, asr: docs.ffmpegFail.items.asr?.ok, model: docs.ffmpegFail.items.model?.ok }))
  check('doctor_ffmpeg_recovered_green', docs.ffmpegRecovered.items.ffmpeg?.ok === true && docs.ffmpegRecovered.items.ffprobe?.ok === true,
    JSON.stringify({ ffmpeg: docs.ffmpegRecovered.items.ffmpeg?.ok, ffprobe: docs.ffmpegRecovered.items.ffprobe?.ok }))
  check('doctor_ocr_fail_asr_model_green', docs.ocrFail.items.asr?.ok === true && docs.ocrFail.items.model?.ok === true,
    JSON.stringify({ asr: docs.ocrFail.items.asr?.ok, model: docs.ocrFail.items.model?.ok }))
  check('doctor_model_partial_asr_model_false', docs.modelPartial.items.asr?.ok === false
    && docs.modelPartial.items.model?.ok === false
    && /模型不完整/.test(docs.modelPartial.items.model?.detail || ''),
    JSON.stringify({ asr: docs.modelPartial.items.asr?.detail, model: docs.modelPartial.items.model?.detail }))
  check('doctor_model_recovered_green', docs.modelRecovered.items.asr?.ok === true && docs.modelRecovered.items.model?.ok === true,
    JSON.stringify({ asr: docs.modelRecovered.items.asr?.ok, model: docs.modelRecovered.items.model?.ok }))
  check('doctor_model_missing_asr_model_false', docs.modelMissing.items.asr?.ok === false
    && docs.modelMissing.items.model?.ok === false && /模型 不完整（missing）/.test(docs.modelMissing.items.asr?.detail || ''),
    JSON.stringify({ asr: docs.modelMissing.items.asr?.detail, model: docs.modelMissing.items.model?.detail }))

  // ════════ CLI 同现场（真实 look.mjs，替身只截断就绪/子进程/网络）════════
  const c = scenario('cli')
  const cl = {}
  cl.asrFail = cli(c, 'asr', 'asrFail', S.asrFail)
  cl.asrRecovered = cli(c, 'asr', 'asrRecovered', S.asrRecovered)
  cl.ocrFail = cli(c, 'ocr', 'ocrFail', S.ocrFail)
  const cTok = path.join(c.model.snap, 'tokenizer.json')
  const cTokText = fs.readFileSync(cTok, 'utf8')
  try { fs.rmSync(cTok, { force: true }) } catch {}
  cl.modelPartial = cli(c, 'asr', 'modelPartial', S.modelPartial)
  writeFile(cTok, cTokText)
  // 让缺模型文件确实缺（同一 c 中模型文件此前完整）
  try { fs.rmSync(path.join(c.model.repo, 'refs', 'main'), { force: true }) } catch {}
  cl.modelMissingReal = cli(c, 'asr', 'modelMissingReal', S.modelMissing)
  writeFile(path.join(c.model.repo, 'refs', 'main'), c.model.rev)
  facts.cli = cl
  check('cli_asr_import_fail_gate', cl.asrFail.rc === 1 && cl.asrFail.readinessBlocked
    && /无法导入 faster_whisper/.test(cl.asrFail.text) && cl.asrFail.networkCalls === 0,
    { rc: cl.asrFail.rc, text: cl.asrFail.text.slice(0, 260), network: cl.asrFail.networkCalls })
  check('cli_asr_recovered_not_gated', cl.asrRecovered.readinessBlocked === false,
    { rc: cl.asrRecovered.rc, text: cl.asrRecovered.text.slice(0, 260) })
  check('cli_ocr_import_fail_gate', cl.ocrFail.rc === 1 && cl.ocrFail.readinessBlocked
    && /OCR 环境不可用/.test(cl.ocrFail.text) && /rapidocr/.test(cl.ocrFail.text) && cl.ocrFail.networkCalls === 0,
    { rc: cl.ocrFail.rc, text: cl.ocrFail.text.slice(0, 260), network: cl.ocrFail.networkCalls })
  check('cli_model_partial_gate', cl.modelPartial.rc === 1 && cl.modelPartial.readinessBlocked
    && /模型不完整/.test(cl.modelPartial.text) && cl.modelPartial.networkCalls === 0,
    { rc: cl.modelPartial.rc, text: cl.modelPartial.text.slice(0, 260), network: cl.modelPartial.networkCalls })
  check('cli_model_missing_gate', cl.modelMissingReal.rc === 1 && cl.modelMissingReal.readinessBlocked
    && /模型不完整|模型未找到/.test(cl.modelMissingReal.text) && cl.modelMissingReal.networkCalls === 0,
    { rc: cl.modelMissingReal.rc, text: cl.modelMissingReal.text.slice(0, 260), network: cl.modelMissingReal.networkCalls })

  console.log('K7A_MATRIX_JSON=' + JSON.stringify({ ok: failures.length === 0, fatal, failures, checks, facts }))
} catch (e) {
  fatal = String(e && e.stack || e)
  console.log('K7A_MATRIX_JSON=' + JSON.stringify({ ok: false, fatal, failures, checks, facts }))
} finally {
  try { fs.rmSync(baseTmp, { recursive: true, force: true }) } catch {}
}
