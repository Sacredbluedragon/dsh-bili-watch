/**
 * Python 运行环境选择的唯一规划入口（0.5.0 Python/ASR/OCR 施工）。
 *
 * 运行时（look）、面板（index）和诊断（doctor）都从这里取同一份候选顺序与选中项：
 *   · Python：DEPS/.venv-<kind>/<Scripts|bin>/python[.exe] 在前，PROJ 同位置在后；
 *     存在性取第一个，都不存在取最后一个（沿用既有的“跑不起来也得给出将要用的路径”语义）。
 *   · 脚本：ASR 为 DEPS/_bili-asr.py 在前、PROJ/_bili-asr.py 在后；OCR 固定插件 tools/ocr.py。
 *   · 模型：候选顺序与选中规则仍归 lib/model-integrity.mjs 的 modelHomeCands/pickModelHome，
 *     这里只把结果挂到同一份计划里，不另复制一份规则。
 *   · 安装目标只写 DEPS：install.* 均为 DEPS 下的固定受管路径；PROJ 只用于运行回退。
 *
 * 这里不做任何 IO 以外的判断：不读配置、不探测解释器、不跑子进程。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isWin } from './platform.mjs'
import { PROBE_STATUS } from './ffmpeg-policy.mjs'
import { modelHomeCands, pickModelHome } from './model-integrity.mjs'

export const ASR_VENV_NAME = '.venv-asr'
export const OCR_VENV_NAME = '.venv-ocr'
export const ASR_SCRIPT_NAME = '_bili-asr.py'
export const ASR_IMPORT_CODE = 'import faster_whisper'
// OCR 的模块名 1.x 是 rapidocr_onnxruntime、2.x 是 rapidocr，两个都试；
// 真 __import__ 才能暴露 onnxruntime 的 DLL 问题，find_spec 只查得到包在不在。
export const OCR_IMPORT_CODE =
  'import importlib.util as u, sys\n' +
  'for m in ("rapidocr_onnxruntime", "rapidocr"):\n' +
  '    try:\n' +
  '        if u.find_spec(m):\n' +
  '            __import__(m)\n' +
  '            sys.exit(0)\n' +
  '    except Exception:\n' +
  '        pass\n' +
  'sys.exit(1)\n'

/** 仅 Python `-c` 探测时用：禁止把 __pycache__ 写进用户 venv / 依赖目录。 */
export const PYTHON_PROBE_ENV = Object.freeze({ PYTHONDONTWRITEBYTECODE: '1' })

/**
 * PROJ 解析：环境变量 > deps-config.json 的 proj > DEPS。
 * 读取时机由调用方决定（CLI 是启动快照、面板每次调用都重读，见各自配置入口）；
 * 这里只维护这一条取值规则。
 */
export function resolveProjRoot({ deps, env = process.env, cfg = {} } = {}) {
  return String(env?.BILI_WATCH_PROJ || cfg?.proj || deps || '')
}

/** 虚拟环境内解释器路径；win 可显式传入，便于无副作用地测试两种布局。 */
export function pythonExecutable(venvDir, { win = isWin() } = {}) {
  return join(venvDir, win ? 'Scripts' : 'bin', win ? 'python.exe' : 'python')
}

function selectCandidate(entries, exists) {
  const list = entries.map((e) => ({ path: e.path, source: e.source }))
  for (let i = 0; i < list.length; i++) {
    if (exists(list[i].path)) {
      return { candidates: list.map((x) => x.path), selected: list[i].path, source: list[i].source, found: true }
    }
  }
  const last = list[list.length - 1]
  return { candidates: list.map((x) => x.path), selected: last.path, source: last.source, found: false }
}

/**
 * @param {{deps:string, proj?:string, pluginRoot?:string, win?:boolean, exists?:(p:string)=>boolean}} opts
 * @returns {{
 *   deps:string, proj:string,
 *   install:{asrVenv:string,ocrVenv:string,asrPython:string,ocrPython:string,asrScript:string,modelHome:string},
 *   asr:{python:{candidates:string[],selected:string,source:string,found:boolean},script:{candidates:string[],selected:string,source:string,found:boolean}},
 *   ocr:{python:{candidates:string[],selected:string,source:string,found:boolean},script:{candidates:string[],selected:string,source:string,found:boolean}},
 *   model:{homes:string[],selected:string,installHome:string}
 * }}
 */
export function pyEnvPlan({ deps, proj, pluginRoot, win = isWin(), exists = existsSync } = {}) {
  const depsRoot = String(deps || '')
  if (!depsRoot) throw new TypeError('pyEnvPlan 需要 deps（DEPS 根目录）')
  const projRoot = String(proj || depsRoot)
  const pluginDir = String(pluginRoot || '')
  if (!pluginDir) throw new TypeError('pyEnvPlan 需要 pluginRoot（定位 tools/ocr.py）')
  const sameRoot = projRoot === depsRoot

  const venv = (root, name) => join(root, name)
  const asrVenv = { deps: venv(depsRoot, ASR_VENV_NAME), proj: venv(projRoot, ASR_VENV_NAME) }
  const ocrVenv = { deps: venv(depsRoot, OCR_VENV_NAME), proj: venv(projRoot, OCR_VENV_NAME) }

  const pyEntry = (cands) => {
    const label = (r) => (sameRoot && r === 'proj' ? 'deps' : r)
    return selectCandidate([
      { path: pythonExecutable(cands.deps, { win }), source: label('deps') },
      { path: pythonExecutable(cands.proj, { win }), source: label('proj') },
    ], exists)
  }
  const asrPython = pyEntry(asrVenv)
  const ocrPython = pyEntry(ocrVenv)
  const asrScript = selectCandidate([
    { path: join(depsRoot, ASR_SCRIPT_NAME), source: 'deps' },
    { path: join(projRoot, ASR_SCRIPT_NAME), source: sameRoot ? 'deps' : 'proj' },
  ], exists)
  const ocrScriptPath = join(pluginDir, 'tools', 'ocr.py')
  const ocrScript = { candidates: [ocrScriptPath], selected: ocrScriptPath, source: 'plugin', found: exists(ocrScriptPath) }

  const homes = modelHomeCands(depsRoot, projRoot)
  const selectedModel = pickModelHome(homes)

  return {
    deps: depsRoot,
    proj: projRoot,
    install: {
      asrVenv: asrVenv.deps,
      ocrVenv: ocrVenv.deps,
      asrPython: pythonExecutable(asrVenv.deps, { win }),
      ocrPython: pythonExecutable(ocrVenv.deps, { win }),
      asrScript: join(depsRoot, ASR_SCRIPT_NAME),
      modelHome: join(depsRoot, '.hf-home'),
    },
    asr: { python: asrPython, script: asrScript },
    ocr: { python: ocrPython, script: ocrScript },
    model: { homes, selected: selectedModel, installHome: join(depsRoot, '.hf-home') },
  }
}

/**
 * 就绪阶段（面板、doctor、CLI 共用的唯一判定口径）。
 * Python/脚本/依赖导入/模型各阶段分开，未知与缺失/失败分开。
 */
export const PY_READY_STAGE = Object.freeze({
  READY: 'ready',
  PYTHON_MISSING: 'python_missing',
  PYTHON_UNAVAILABLE: 'python_unavailable',
  PYTHON_UNPROVEN: 'python_unproven',
  SCRIPT_MISSING: 'script_missing',
  IMPORT_FAILED: 'import_failed',
  IMPORT_UNPROVEN: 'import_unproven',
  MODEL_MISSING: 'model_missing',
  MODEL_INCOMPLETE: 'model_incomplete',
  MODEL_UNPROVEN: 'model_unproven',
})

const UNPROVEN_STATUS = new Set([PROBE_STATUS.TIMEOUT, PROBE_STATUS.ERROR])
const PYTHON_UNAVAILABLE_STATUS = new Set([PROBE_STATUS.MISSING, PROBE_STATUS.NOT_EXECUTABLE])

/**
 * 把一次导入探针结果归一成 {state, status, why}：
 *   skipped（没探测）/ ok / failed（有明确失败证据，如退出码非零）/ unproven（超时、探测异常，不能判失败）。
 * 兼容 doctor 注入回调的旧形态：true/false/{ok,why}；非 true 的字符串等一律不当成功。
 */
export function importProbeOutcome(result) {
  if (result === undefined || result === null) return { state: 'skipped', status: '', why: '' }
  if (result === true) return { state: 'ok', status: PROBE_STATUS.OK, why: '' }
  if (typeof result === 'object' && result !== null) {
    const status = String(result.status || '')
    const why = String(result.why || '')
    if (result.ok === true) return { state: 'ok', status: status || PROBE_STATUS.OK, why }
    if (UNPROVEN_STATUS.has(status)) return { state: 'unproven', status, why }
    return { state: 'failed', status, why }
  }
  return { state: 'failed', status: '', why: String(result ?? '') }
}

/**
 * @param {{
 *   kind?: 'asr'|'ocr',
 *   pythonFound?: boolean,
 *   pythonStatus?: string,
 *   scriptFound?: boolean,
 *   importProbe?: any,
 *   modelState?: string,
 *   requireModel?: boolean,
 * }} opts
 * @returns {{ok:boolean, kind:string, stage:string, pythonFound:boolean, pythonStatus:string,
 *   scriptFound:boolean, import:{state:string,status:string,why:string}, modelState:string,
 *   requireModel:boolean}}
 */
export function pythonEnvReadiness({
  kind = 'asr',
  pythonFound = false,
  pythonStatus = '',
  scriptFound = false,
  importProbe = null,
  modelState = '',
  requireModel = kind !== 'ocr',
} = {}) {
  const pyStatus = String(pythonStatus || '')
  const imp = importProbeOutcome(importProbe)
  const state = String(modelState || '')
  let stage = PY_READY_STAGE.READY
  let ok = true
  if (!pythonFound) {
    stage = PY_READY_STAGE.PYTHON_MISSING
    ok = false
  } else if (UNPROVEN_STATUS.has(pyStatus)) {
    stage = PY_READY_STAGE.PYTHON_UNPROVEN
    ok = false
  } else if (PYTHON_UNAVAILABLE_STATUS.has(pyStatus) || (pyStatus && pyStatus !== PROBE_STATUS.OK)) {
    stage = PY_READY_STAGE.PYTHON_UNAVAILABLE
    ok = false
  } else if (!scriptFound) {
    stage = PY_READY_STAGE.SCRIPT_MISSING
    ok = false
  } else if (imp.state === 'unproven') {
    stage = PY_READY_STAGE.IMPORT_UNPROVEN
    ok = false
  } else if (imp.state === 'failed') {
    stage = PY_READY_STAGE.IMPORT_FAILED
    ok = false
  } else if (requireModel) {
    if (state === 'complete') {
      stage = PY_READY_STAGE.READY
    } else if (state === 'missing' || state === 'empty') {
      stage = PY_READY_STAGE.MODEL_MISSING
      ok = false
    } else if (state === 'partial') {
      stage = PY_READY_STAGE.MODEL_INCOMPLETE
      ok = false
    } else {
      // unreadable 或调用方没给状态：不能断言模型缺失/不完整，按未证实处理。
      stage = PY_READY_STAGE.MODEL_UNPROVEN
      ok = false
    }
  }
  return {
    ok,
    kind,
    stage,
    pythonFound: Boolean(pythonFound),
    pythonStatus: pyStatus,
    scriptFound: Boolean(scriptFound),
    import: imp,
    modelState: state,
    requireModel: Boolean(requireModel),
  }
}
