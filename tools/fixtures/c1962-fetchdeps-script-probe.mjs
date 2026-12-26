/**
 * C1963 夹具（0.5.0 Python 运行环境安装器）：
 *   在 vm 沙箱里跑原样 ensureVenv / moveSemiVenv / ensureAsr / ensureOcr（从 scripts/fetch-deps.mjs 切片），
 *   不实际装包、不联网、不碰真实 deps：
 *   s1  ensureAsr 非 DRY、venv 缺失、pip 成功但装完 import 失败 → 抛错「装了但 import 失败」、venv 改名留档、脚本已复制
 *   s2  ensureAsr DRY、已有坏 venv 且缺脚本 → 零写盘/零 newVenv/零 pip/零改名，只打印 dry-run 计划
 *   s3  ensureAsr 健康对照（python 在、脚本在、import 通过）→ skipped，探针带 -B -c 与共享 ASR_IMPORT_CODE
 *   s4  ensureOcr 健康对照 → skipped，探针带 -B -c 与共享 OCR_IMPORT_CODE（双包 try/except）
 *   s5  ensureOcr 非 DRY 重建 import 失败 → 抛错 + 改名留档（不算成功）
 *   s6  ensureOcr DRY 坏 venv → 零写盘/零安装
 *   s7  ensureOcr 插件缺 tools/ocr.py 非 DRY → 抛「OCR 脚本缺失」，零安装
 *   s8  ensureOcr DRY 插件缺 tools/ocr.py → 不抛、零写盘；缺脚本时 ready() 拦住不跑导入探测
 *   s9  ensureAsr FORCE 重建（健康也不跳过）→ newVenv + pip 后 import 通过 → ok
 *   s10 ensureVenv pip 失败 → 抛「安装 … 失败」+ 改名留档
 *   s11 安装目标就是 DEPS：proj 下已有完整 Python 环境时，ensureAsr 的 newVenv 仍建在 DEPS/.venv-asr；计划里 install.* 全在 DEPS
 *   s12 直接真跑 moveSemiVenv：旧 old 目录被清、venv 改名为新 old-*
 * stdout 只吐一行 C1962_FETCHDEPS_JSON=...
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

const IS_WIN = process.platform === 'win32'
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const SRC = readFileSync(join(ROOT, 'scripts', 'fetch-deps.mjs'), 'utf8')
const sliceFn = (src, header) => {
  const a = src.indexOf(header)
  if (a < 0) throw new Error('找不到函数头：' + header)
  let i = src.indexOf('(', a)
  let pd = 0
  for (; i < src.length; i++) {
    if (src[i] === '(') pd++
    else if (src[i] === ')' && --pd === 0) { i++; break }
  }
  const open = src.indexOf('{', i)
  let depth = 0
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}' && --depth === 0) return src.slice(a, j + 1)
  }
  throw new Error('函数体大括号不闭合：' + header)
}
const dirSize = (dir) => {
  let bytes = 0
  const walk = (d) => {
    let list = []
    try { list = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of list) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else { try { bytes += statSync(p).size } catch {} }
    }
  }
  walk(dir)
  return bytes
}

const out = { fatal: null }
const tmp = mkdtempSync(join(tmpdir(), 'c1962-fetchdeps-'))
try {
  const { pyEnvPlan, resolveProjRoot, pythonExecutable, ASR_IMPORT_CODE, OCR_IMPORT_CODE } =
    await import(pathToFileURL(join(ROOT, 'lib', 'py-env-plan.mjs')).href)
  const venvBody = sliceFn(SRC, 'async function ensureVenv(')
  const moveBody = sliceFn(SRC, 'function moveSemiVenv(')
  const asrBody = sliceFn(SRC, 'async function ensureAsr() {')
  const ocrBody = sliceFn(SRC, 'async function ensureOcr() {')

  const mkPlan = (deps, pluginRoot) => () => {
    let cfg = {}
    try { cfg = JSON.parse(readFileSync(join(deps, 'deps-config.json'), 'utf8')) || {} } catch {}
    const proj = resolveProjRoot({ deps, env: {}, cfg })
    return pyEnvPlan({ deps, proj, pluginRoot, win: IS_WIN, exists: existsSync })
  }
  const mkPy = (venvDir) => {
    const py = pythonExecutable(venvDir, { win: IS_WIN })
    mkdirSync(dirname(py), { recursive: true })
    writeFileSync(py, '', 'utf8')
    return py
  }
  const mkDeps = (name, { asr = false, ocr = false } = {}) => {
    const d = join(tmp, name)
    mkdirSync(d, { recursive: true })
    if (asr) mkPy(join(d, '.venv-asr'))
    if (ocr) mkPy(join(d, '.venv-ocr'))
    return d
  }
  const pluginSrc = join(ROOT, 'deps', '_bili-asr.py')
  const pluginSrcText = readFileSync(pluginSrc, 'utf8')

  const runOne = async ({ body, call, deps, pluginRoot = ROOT, dry = false, force = false, importOk = true, pipRc = 0 }) => {
    const logs = []
    const runCalls = []
    const pipCalls = []
    const newVenvCalls = []
    const steps = []
    const skipped = []
    const report = { res: null, err: '' }
    const ctx = {
      DEPS: deps, ROOT: pluginRoot, DRY: dry, FORCE: force,
      IS_WIN, GPU: '', IN_ALL: false, PY_INDEX: 'https://example.invalid/simple',
      sep, join, dirname, existsSync, mkdirSync, copyFileSync, readdirSync, rmSync, renameSync, statSync, writeFileSync,
      console: { log: (s) => logs.push(String(s)), error: (s) => logs.push('ERR ' + String(s)) },
      log: (s) => logs.push(String(s)),
      step: (s) => steps.push(String(s)),
      skip: (s) => skipped.push(String(s)),
      mb: (n) => `${(n / 1024 / 1024).toFixed(1)} MB`,
      dirSize,
      pythonExecutable,
      run: (cmd, args) => {
        const argv = (args || []).map(String)
        runCalls.push({ cmd: String(cmd), args: argv })
        if (argv.includes('-c')) {
          return importOk
            ? { code: 0, out: '', err: '' }
            : { code: 1, out: '', err: 'ModuleNotFoundError: No module named faster_whisper' }
        }
        return { code: 0, out: '', err: '' }
      },
      pyPlan: () => ({ mode: 'python', version: '3.12', uv: '', exe: 'fake-python', desc: 'probe' }),
      newVenv: async (venv) => {
        newVenvCalls.push(String(venv))
        return mkPy(venv)
      },
      bootstrapPip: async () => true,
      pipInstall: async (real, args) => {
        pipCalls.push({ real: String(real), args: (args || []).map(String) })
        return { code: pipRc, out: '', err: pipRc === 0 ? '' : 'pip synthetic failure' }
      },
      cudaRuntimeSupported: () => false,
      probeNvidia: () => ({ ok: false, why: 'stub' }),
      pythonInstallPlan: mkPlan(deps, pluginRoot),
      ASR_IMPORT_CODE, OCR_IMPORT_CODE,
      report,
    }
    const script = `${moveBody}\n${venvBody}\n${body}\n(async () => { try { report.res = await (${call}) } catch (e) { report.err = String(e && e.message ? e.message : e) } })()`
    await vm.runInNewContext(script, ctx, { timeout: 10000 })
    return { res: report.res, err: report.err, logs, runCalls, pipCalls, newVenvCalls, steps, skipped, dirs: safeList(deps) }
  }
  const safeList = (d) => { try { return readdirSync(d).sort() } catch { return [] } }

  // s1：非 DRY、venv 缺失、pip 0 但 import 失败
  {
    const deps = mkDeps('s1')
    const p = await runOne({ body: asrBody, call: 'ensureAsr()', deps, importOk: false })
    const scriptDst = join(deps, '_bili-asr.py')
    out.s1 = {
      ...p,
      scriptExists: existsSync(scriptDst),
      scriptSame: existsSync(scriptDst) && readFileSync(scriptDst, 'utf8') === pluginSrcText,
      venvAlive: existsSync(join(deps, '.venv-asr')),
      olds: p.dirs.filter((n) => n.startsWith('.venv-asr.old-')),
    }
  }
  // s2：DRY、坏 venv、缺脚本 → 零写盘
  {
    const deps = mkDeps('s2', { asr: true })
    const p = await runOne({ body: asrBody, call: 'ensureAsr()', deps, dry: true, importOk: false })
    out.s2 = {
      ...p,
      scriptExists: existsSync(join(deps, '_bili-asr.py')),
      venvAlive: existsSync(join(deps, '.venv-asr')),
    }
  }
  // s3：ASR 健康对照
  {
    const deps = mkDeps('s3', { asr: true })
    writeFileSync(join(deps, '_bili-asr.py'), '# synth\n', 'utf8')
    const p = await runOne({ body: asrBody, call: 'ensureAsr()', deps, importOk: true })
    out.s3 = p
  }
  // s4：OCR 健康对照
  {
    const deps = mkDeps('s4', { ocr: true })
    const p = await runOne({ body: ocrBody, call: 'ensureOcr()', deps, importOk: true })
    out.s4 = p
  }
  // s5：OCR 非 DRY 重建 import 失败
  {
    const deps = mkDeps('s5', { ocr: true })
    const p = await runOne({ body: ocrBody, call: 'ensureOcr()', deps, importOk: false })
    out.s5 = { ...p, venvAlive: existsSync(join(deps, '.venv-ocr')), olds: p.dirs.filter((n) => n.startsWith('.venv-ocr.old-')) }
  }
  // s6：OCR DRY 坏 venv
  {
    const deps = mkDeps('s6', { ocr: true })
    const p = await runOne({ body: ocrBody, call: 'ensureOcr()', deps, dry: true, importOk: false })
    out.s6 = { ...p, venvAlive: existsSync(join(deps, '.venv-ocr')) }
  }
  // s7：OCR 插件缺 tools/ocr.py 非 DRY
  {
    const deps = mkDeps('s7')
    const fakePlugin = join(tmp, 'empty-plugin')
    mkdirSync(fakePlugin, { recursive: true })
    const p = await runOne({ body: ocrBody, call: 'ensureOcr()', deps, pluginRoot: fakePlugin, importOk: true })
    out.s7 = { ...p, venvAlive: existsSync(join(deps, '.venv-ocr')) }
  }
  // s8：OCR DRY 插件缺脚本（不抛、ready 拦住探针）
  {
    const deps = mkDeps('s8', { ocr: true })
    const fakePlugin = join(tmp, 'empty-plugin')
    mkdirSync(fakePlugin, { recursive: true })
    const p = await runOne({ body: ocrBody, call: 'ensureOcr()', deps, pluginRoot: fakePlugin, dry: true, importOk: true })
    out.s8 = { ...p, venvAlive: existsSync(join(deps, '.venv-ocr')) }
  }
  // s9：FORCE 重建（健康也重建），复检通过
  {
    const deps = mkDeps('s9', { asr: true })
    writeFileSync(join(deps, '_bili-asr.py'), '# synth\n', 'utf8')
    const p = await runOne({ body: asrBody, call: 'ensureAsr()', deps, force: true, importOk: true })
    out.s9 = p
  }
  // s10：pip 失败
  {
    const deps = mkDeps('s10')
    const p = await runOne({ body: asrBody, call: 'ensureAsr()', deps, pipRc: 1, importOk: true })
    out.s10 = { ...p, venvAlive: existsSync(join(deps, '.venv-asr')), olds: p.dirs.filter((n) => n.startsWith('.venv-asr.old-')) }
  }
  // s11：proj 下有完整 Python 环境时，安装目标仍是 DEPS/.venv-asr
  {
    const deps = mkDeps('s11')
    const projDir = join(tmp, 'proj-s11')
    mkdirSync(projDir, { recursive: true })
    mkPy(join(projDir, '.venv-asr'))
    writeFileSync(join(projDir, '_bili-asr.py'), '# synth\n', 'utf8')
    writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ proj: projDir }), 'utf8')
    const planBefore = mkPlan(deps, ROOT)()
    const p = await runOne({ body: asrBody, call: 'ensureAsr()', deps, importOk: true })
    const plan = mkPlan(deps, ROOT)()
    out.s11 = {
      ...p,
      planInstallAsrVenv: plan.install.asrVenv,
      planInstallAsrPython: plan.install.asrPython,
      planInstallOcrVenv: plan.install.ocrVenv,
      planInstallModelHome: plan.install.modelHome,
      runtimeAsrSelectedBefore: planBefore.asr.python.selected,
      runtimeAsrHomesBefore: planBefore.asr.python.homes,
      runtimeAsrSelected: plan.asr.python.selected,
      runtimeAsrHomes: plan.asr.python.homes,
    }
  }
  // s12：直接真跑 moveSemiVenv
  {
    const deps = mkDeps('s12', { asr: true })
    mkdirSync(join(deps, '.venv-asr.old-20000101000000'), { recursive: true })
    writeFileSync(join(deps, '.venv-asr.old-20000101000000', 'junk'), 'x', 'utf8')
    const p = await runOne({ body: '', call: `moveSemiVenv(join(DEPS, '.venv-asr'))`, deps })
    out.s12 = {
      ...p,
      venvAlive: existsSync(join(deps, '.venv-asr')),
      olds: p.dirs.filter((n) => n.startsWith('.venv-asr.old-')),
      oldJunkAlive: existsSync(join(deps, '.venv-asr.old-20000101000000')),
    }
  }
} catch (e) {
  out.fatal = String(e && e.stack ? e.stack : e).slice(0, 900)
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}
process.stdout.write(`C1962_FETCHDEPS_JSON=${JSON.stringify(out)}\n`)
