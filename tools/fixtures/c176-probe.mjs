/**
 * C176 夹具：模型残片判据（C3a / C3b / C3c）。
 *
 * 真造目录树，不是源码正则。本机实测的真实落盘形态是：
 *   .hf-home/hub/models--Systran--faster-whisper-small/
 *     blobs/                 （空目录，Windows 上 hf_hub 建不了符号链接）
 *     snapshots/<hash>/{ model.bin, config.json, tokenizer.json, vocabulary.txt, ... }（真文件）
 * 所以「blobs 空」是正常的，「snapshots 里有半个 model.bin」才是残片。
 *
 * defect     = 当前实现必须成立的事实（改坏了要红）
 * capability = 修的时候最容易顺手弄坏的反向能力
 *
 * 注意：完整场景的 model.bin 用本机实测真值 483,546,902 B 造，是「被判定的对象」，
 * 不是体积下限；下限只从 lib/model-integrity.mjs 单点导入，夹具不抄第二份。
 */
import {
  closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const REAL_MODEL_BYTES = 483_546_902
const PARTIAL_BYTES = 1024

const defect = {}
const capability = {}
const notes = {}
const sandbox = mkdtempSync(join(tmpdir(), 'bw-c176-'))

const bigFile = (p, size) => {
  const fd = openSync(p, 'w')
  try { ftruncateSync(fd, size) } finally { closeSync(fd) }
}
const mkHome = (name, { bytes = null, hubAsFile = false, refAsDir = false, missingFiles = [] } = {}) => {
  // 与 fetch-deps 的 `join(DEPS, '.hf-home')` 对齐：整棵树挂在 .hf-home 下。
  const home = join(sandbox, name, '.hf-home')
  mkdirSync(join(home, 'hub'), { recursive: true })
  if (hubAsFile) {
    rmSync(join(home, 'hub'), { recursive: true, force: true })
    writeFileSync(join(home, 'hub'), 'not a dir', 'utf8')
    return home
  }
  if (bytes === null) {
    mkdirSync(join(home, 'hub', '.locks'), { recursive: true })
    return home
  }
  const modelDir = join(home, 'hub', 'models--Systran--faster-whisper-small')
  const snap = join(modelDir, 'snapshots', '536b0662742c02347bc0e980a01041f333bce120')
  mkdirSync(join(modelDir, 'blobs'), { recursive: true })
  mkdirSync(join(modelDir, 'refs'), { recursive: true })
  mkdirSync(snap, { recursive: true })
  writeFileSync(join(modelDir, 'refs', 'main'), '536b0662742c02347bc0e980a01041f333bce120', 'utf8')
  if (refAsDir) {
    rmSync(join(modelDir, 'refs', 'main'), { force: true })
    mkdirSync(join(modelDir, 'refs', 'main'), { recursive: true })
  }
  bigFile(join(snap, 'model.bin'), bytes)
  if (!missingFiles.includes('config.json')) writeFileSync(join(snap, 'config.json'), '{}', 'utf8')
  if (!missingFiles.includes('tokenizer.json')) writeFileSync(join(snap, 'tokenizer.json'), '{}', 'utf8')
  if (!missingFiles.includes('vocabulary.txt')) writeFileSync(join(snap, 'vocabulary.txt'), 'v', 'utf8')
  return home
}
// 按大括号计数切出原样函数体（含签名行），不做正则近似。
const sliceFn = (src, header) => {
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

try {
  const mod = await import(pathToFileURL(join(ROOT, 'lib', 'model-integrity.mjs')).href)
  const { modelRow, inspectModelHomes, MODEL_MIN_BYTES, MODEL_EXPECTED_MB, MODEL_FORCE_CMD, MODEL_REPO_DIR } = mod
  notes.minBytes = MODEL_MIN_BYTES

  // ── 三种目录树（外加：读不出来 / 两个落点 / 目录不存在）────────────────────
  const complete = mkHome('complete', { bytes: REAL_MODEL_BYTES })
  const partial = mkHome('partial', { bytes: PARTIAL_BYTES })
  const empty = mkHome('empty')
  const unreadable = mkHome('unreadable', { bytes: REAL_MODEL_BYTES, refAsDir: true })
  const missing = join(sandbox, 'does-not-exist')

  const rows = {
    complete: modelRow([complete]),
    partial: modelRow([partial]),
    empty: modelRow([empty]),
    unreadable: modelRow([unreadable]),
    missing: modelRow([missing]),
    twoHomes: modelRow([empty, complete]),
  }
  notes.rows = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, { ok: v.ok, detail: v.detail, state: v.state }]))
  notes.blobsEmpty = modelRow([complete]).ok === true && statSync(join(complete, 'hub', 'models--Systran--faster-whisper-small', 'blobs')).isDirectory()

  defect.C176_completeOk = rows.complete.ok === true && rows.complete.state === 'complete'
    && rows.complete.path === complete
  defect.C176_partialNotOk = rows.partial.ok === false && rows.partial.state === 'partial'
    && /模型不完整/.test(rows.partial.detail)
    && /\d+\.\d+ MB/.test(rows.partial.detail)
    && rows.partial.detail.includes(String(MODEL_EXPECTED_MB))
    && rows.partial.detail.includes(MODEL_FORCE_CMD)
  defect.C176_emptyNotOk = rows.empty.ok === false && rows.empty.state === 'empty'
    && /未找到目标仓库/.test(rows.empty.detail) && rows.empty.detail.includes(MODEL_FORCE_CMD)
  defect.C176_unreadableSaysWhy = rows.unreadable.ok === false && rows.unreadable.state === 'unreadable'
    && /读不出来/.test(rows.unreadable.detail) && /[A-Z]{3,}/.test(rows.unreadable.detail)
  // B1（0.4.21 / Astra 2338 C4 乙）：两落点从「按完整度取最优」改为「按运行时实际会选的目录
  //   （存在性取第一个）判断」。sandbox 里 empty 目录先建、存在，运行时会用 empty 那份 →
  //   面板必须报不完整并提示另一份完整，绝不能拿 complete 那份把 ok 翻绿。新语义由 C544 全覆盖，
  //   这里只守「不再按完整度取最优」这一条（旧断言 ok:true 是已被裁定废弃的口径）。
  defect.C176_twoHomesScanned = rows.twoHomes.ok === false && rows.twoHomes.state === 'empty'
    && /另有一份完整模型在/.test(rows.twoHomes.detail) && rows.twoHomes.path === empty
  capability.C176_missingStillNotOk = rows.missing.ok === false
    && /没找到模型目录/.test(rows.missing.detail)
  capability.C176_blobsEmptyIsFine = notes.blobsEmpty === true

  // ── C3c：原样 ensureModel 函数体 + 最小桩，真跑 --force 与干跑 ──────────────
  const fdSrc = readFileSync(join(ROOT, 'scripts', 'fetch-deps.mjs'), 'utf8')
  const ensureBody = sliceFn(fdSrc, 'async function ensureModel() {')
  // 0.5.0：ensureModel 下载后新增「受管快照必须 complete」复检。夹具的 run 桩必须模拟
  //   snapshot_download 真正把快照写完整（否则命令 rc0 但目录仍空 → 复检报错，是夹具没跟上）。
  const fillComplete = (home) => {
    const modelDir = join(home, 'hub', 'models--Systran--faster-whisper-small')
    const snap = join(modelDir, 'snapshots', '536b0662742c02347bc0e980a01041f333bce120')
    mkdirSync(join(modelDir, 'blobs'), { recursive: true })
    mkdirSync(join(modelDir, 'refs'), { recursive: true })
    mkdirSync(snap, { recursive: true })
    writeFileSync(join(modelDir, 'refs', 'main'), '536b0662742c02347bc0e980a01041f333bce120', 'utf8')
    bigFile(join(snap, 'model.bin'), REAL_MODEL_BYTES)
    writeFileSync(join(snap, 'config.json'), '{}', 'utf8')
    writeFileSync(join(snap, 'tokenizer.json'), '{}', 'utf8')
    writeFileSync(join(snap, 'vocabulary.txt'), 'v', 'utf8')
  }
  const runEnsure = async ({ force, dry, home, noFill = false }) => {
    const rmCalls = []
    const logs = []
    const fakePy = join(sandbox, 'fake-python')
    writeFileSync(fakePy, '', 'utf8')
    const ctx = {
      DEPS: dirname(home), FORCE: force, DRY: dry,
      IS_WIN: process.platform === 'win32',
      HF_ENDPOINT: 'https://example.invalid', PROXY: '',
      // 0.5.0（2005）：ensureModel 不再调 venvPy，改为 pythonInstallPlan() 取 asrPython/modelHome。
      pythonInstallPlan: () => ({
        install: { asrPython: fakePy, modelHome: home },
        asr: { script: { selected: join(dirname(home), '_bili-asr.py') } },
      }),
      join, sep, existsSync, MODEL_REPO_DIR,
      rmSync: (p, opts) => { rmCalls.push(String(p)); return rmSync(p, opts) },
      step: (s) => logs.push('STEP ' + String(s)),
      log: (s) => logs.push(String(s)), skip: () => {},
      run: () => { logs.push('RUN'); if (!noFill) fillComplete(home); return { code: 0, out: '', err: '' } },
      console: { log: (s) => logs.push(String(s)) },
      inspectModelHomes,
      process: { env: {} },
    }
    try {
      await vm.runInNewContext(ensureBody + '\n(async () => { await ensureModel() })()', ctx, { timeout: 10000 })
    } catch (e) {
      return { rmCalls, logs, error: String(e && e.message ? e.message : e) }
    }
    return { rmCalls, logs }
  }

  const forceHome = mkHome('force-partial', { bytes: PARTIAL_BYTES })
  const forceRepo = join(forceHome, 'hub', 'models--Systran--faster-whisper-small')
  const forceSnap = join(forceRepo, 'snapshots', '536b0662742c02347bc0e980a01041f333bce120')
  // --force 只能清「受管目标仓库当前 ref」的体积不足快照：旧 revision、其它模型、
  //   shared blobs、PROJ 副本都必须原样保留（新判据下不能借 ref 解析删别的东西）。
  const oldSnap = join(forceRepo, 'snapshots', 'oldrev-keep')
  mkdirSync(oldSnap, { recursive: true })
  bigFile(join(oldSnap, 'model.bin'), REAL_MODEL_BYTES)
  writeFileSync(join(oldSnap, 'config.json'), '{}', 'utf8')
  writeFileSync(join(oldSnap, 'tokenizer.json'), '{}', 'utf8')
  writeFileSync(join(oldSnap, 'vocabulary.txt'), 'v', 'utf8')
  const otherRepo = join(forceHome, 'hub', 'models--other--repo', 'snapshots', 'other-keep')
  mkdirSync(otherRepo, { recursive: true })
  bigFile(join(otherRepo, 'model.bin'), REAL_MODEL_BYTES)
  writeFileSync(join(otherRepo, 'config.json'), '{}', 'utf8')
  writeFileSync(join(otherRepo, 'tokenizer.json'), '{}', 'utf8')
  writeFileSync(join(otherRepo, 'vocabulary.txt'), 'v', 'utf8')
  const blobsKeep = join(forceRepo, 'blobs', 'keep-blob')
  writeFileSync(blobsKeep, 'blob-keep', 'utf8')
  const projKeep = join(sandbox, 'force-partial', 'proj-keep.txt')
  writeFileSync(projKeep, 'proj-keep', 'utf8')
  const f1 = await runEnsure({ force: true, dry: false, home: forceHome })
  notes.force = { rmCalls: f1.rmCalls, logs: f1.logs, snapExistsAfter: existsSync(forceSnap) }
  defect.C176_forceRemovesPartial = f1.rmCalls.some((p) => p.includes('536b0662'))
    && f1.rmCalls.some((p) => p.includes('snapshots'))
    && existsSync(forceSnap) === true
    && inspectModelHomes([forceHome]).state === 'complete'
    && modelRow([forceHome]).ok === true
  defect.C176_forceOnlyCurrentTarget = f1.rmCalls.length === 1 && String(f1.rmCalls[0]) === forceSnap
  capability.C176_forceKeepsOldOtherBlobsProj = existsSync(oldSnap) && existsSync(otherRepo)
    && existsSync(blobsKeep) && existsSync(projKeep)
  const iClean = f1.logs.findIndex((l) => l.includes('清掉半截快照'))
  const iRun = f1.logs.indexOf('RUN')
  defect.C176_forceCleanBeforeDownload = iClean >= 0 && iRun > iClean

  const dryHome = mkHome('force-dry', { bytes: PARTIAL_BYTES })
  const drySnap = join(dryHome, 'hub', 'models--Systran--faster-whisper-small', 'snapshots', '536b0662742c02347bc0e980a01041f333bce120')
  const f2 = await runEnsure({ force: true, dry: true, home: dryHome })
  notes.forceDry = { rmCalls: f2.rmCalls, logs: f2.logs, snapExistsAfter: existsSync(drySnap) }
  defect.C176_dryRunNoDelete = f2.rmCalls.length === 0 && existsSync(drySnap) === true
    && f2.logs.some((l) => l.includes('[dry-run]') && l.includes('半截快照'))

  const keepHome = mkHome('force-complete', { bytes: REAL_MODEL_BYTES })
  const keepSnap = join(keepHome, 'hub', 'models--Systran--faster-whisper-small', 'snapshots', '536b0662742c02347bc0e980a01041f333bce120')
  const f3 = await runEnsure({ force: true, dry: false, home: keepHome })
  capability.C176_forceKeepsComplete = f3.rmCalls.length === 0 && existsSync(keepSnap) === true

  // 已有完整模型：不加 --force 时必须跳过下载（不跑下载器），状态保持完整。
  const fSkip = await runEnsure({ force: false, dry: false, home: keepHome })
  defect.C176_skipComplete = fSkip.error === undefined && !fSkip.logs.includes('RUN')
    && inspectModelHomes([keepHome]).state === 'complete'

  // 只有体积不足才删：缺关键文件的半截由下载器自己补齐，不该被整目录删掉。
  const lackHome = mkHome('force-lack-file', { bytes: REAL_MODEL_BYTES, missingFiles: ['config.json'] })
  const lackSnap = join(lackHome, 'hub', 'models--Systran--faster-whisper-small', 'snapshots', '536b0662742c02347bc0e980a01041f333bce120')
  const f4 = await runEnsure({ force: true, dry: false, home: lackHome })
  capability.C176_forceKeepsMissingFile = f4.rmCalls.length === 0 && existsSync(lackSnap) === true
  notes.forceLackFile = { rmCalls: f4.rmCalls, state: inspectModelHomes([lackHome]).state }

  // 读取失败不是删除依据：refs/main 读取异常（用目录触发 EISDIR）时 --force 不得删快照/目录。
  const unreadHome = mkHome('force-ref-unreadable', { bytes: REAL_MODEL_BYTES, refAsDir: true })
  const unreadSnap = join(unreadHome, 'hub', 'models--Systran--faster-whisper-small', 'snapshots', '536b0662742c02347bc0e980a01041f333bce120')
  const f5 = await runEnsure({ force: true, dry: false, home: unreadHome, noFill: true })
  notes.forceUnreadable = { rmCalls: f5.rmCalls, error: f5.error, state: inspectModelHomes([unreadHome]).state }
  defect.C176_forceDoesNotDeleteOnReadError = f5.rmCalls.length === 0 && existsSync(unreadSnap)
    && /unreadable/.test(f5.error || '') && inspectModelHomes([unreadHome]).state === 'unreadable'

  // 0.5.0：下载命令退出 0 但受管快照仍不完整 → 必须抛错（不能把 rc0 当装好）
  const noFillHome = mkHome('download-no-fill', { bytes: null })
  let recheckErr = ''
  try {
    const rNoFill = await runEnsure({ force: false, dry: false, home: noFillHome, noFill: true })
    recheckErr = rNoFill.error || ''
  } catch (e) { recheckErr = String(e?.message || e) }
  notes.downloadNoFill = { err: recheckErr.slice(0, 200), row: modelRow([noFillHome]) }
  defect.C176_downloadRecheckRejectsIncomplete = /仍不完整/.test(recheckErr) && /empty/.test(recheckErr)
    && modelRow([noFillHome]).ok === false && modelRow([noFillHome]).state !== 'complete'

  // ── 单点常量 + /status 接线（词法断言，防「夹具真跑但面板没接上」）──────────
  const libSrc = readFileSync(join(ROOT, 'lib', 'model-integrity.mjs'), 'utf8')
  const otherFiles = ['index.js', 'scripts/fetch-deps.mjs', 'tools/verify.mjs', 'tools/fixtures/c176-probe.mjs']
  const leaked = otherFiles.filter((f) => /400_?000_?000/.test(readFileSync(join(ROOT, f), 'utf8')))
  notes.constantLeakedTo = leaked
  defect.C176_singleSourceConstant = leaked.length === 0
    && (libSrc.match(/export const MODEL_MIN_BYTES\s*=/g) || []).length === 1

  const idx = readFileSync(join(ROOT, 'index.js'), 'utf8')
  const a = idx.indexOf("id: 'model'")
  const b = idx.indexOf('estimate: ESTIMATES.model', a)
  const modelLine = a > 0 && b > a ? idx.slice(a, b) : ''
  notes.modelLine = modelLine
  // 0.5.0：模型候选改由 lib/py-env-plan.mjs 的计划给出（与运行时/doctor 同源）
  defect.C176_indexWired = /const pythonPlan = pyEnv\(\)/.test(idx)
    && /const modelStatus = modelRow\(pythonPlan\.model\.homes, \{ mask: maskAbs, dirStat \}\)/.test(idx)
    && /ok:\s*modelStatus\.ok/.test(modelLine)
    && /detail:\s*modelStatus\.detail/.test(modelLine)
    && /path:\s*modelStatus\.path/.test(modelLine)
    && /size:\s*modelStatus\.size/.test(modelLine)
  capability.C176_noOkWithWarning = !/ok:\s*true/.test(modelLine) && !/warning/i.test(modelLine)
} catch (e) {
  notes.fatal = String(e && e.stack ? e.stack : e).slice(0, 900)
} finally {
  try { rmSync(sandbox, { recursive: true, force: true }) } catch {}
}

process.stdout.write(JSON.stringify({ defect, capability, notes }))
