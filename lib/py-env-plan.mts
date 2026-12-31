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
import { existsSync, currentEnv } from './model-native.mjs'
import { join } from './model-native.mjs'
import { isWin } from './platform.mjs'
import { modelHomeCands, pickModelHome } from './model-integrity.mjs'

export const ASR_VENV_NAME = '.venv-asr'
export const OCR_VENV_NAME = '.venv-ocr'
export const ASR_SCRIPT_NAME = '_bili-asr.py'
export const ASR_IMPORT_CODE = 'import faster_whisper'
// OCR 的模块名 1.x 是 rapidocr_onnxruntime、2.x 是 rapidocr，两个都试；
// 真 __import__ 才能暴露 onnxruntime 的 DLL 问题，find_spec 只查得到包在不在。
export const OCR_IMPORT_CODE =
  'import importlib.util as u, sys\n' +
  'failures = []\n' +
  'for m in ("rapidocr_onnxruntime", "rapidocr"):\n' +
  '    try:\n' +
  '        if u.find_spec(m):\n' +
  '            __import__(m)\n' +
  '            sys.exit(0)\n' +
  '        failures.append(m + ": module not found")\n' +
  '    except Exception as exc:\n' +
  '        failures.append(m + ": " + type(exc).__name__ + ": " + str(exc)[:240])\n' +
  'for failure in failures:\n' +
  '    print(failure, file=sys.stderr)\n' +
  'sys.exit(1)\n'

/** 仅 Python `-c` 探测时用：禁止把 __pycache__ 写进用户 venv / 依赖目录。 */
export const PYTHON_PROBE_ENV = Object.freeze({ PYTHONDONTWRITEBYTECODE: '1' })

/**
 * PROJ 解析：环境变量 > deps-config.json 的 proj > DEPS。
 * 读取时机由调用方决定（CLI 是启动快照、面板每次调用都重读，见各自配置入口）；
 * 这里只维护这一条取值规则。
 */
export function resolveProjRoot({ deps, env = currentEnv(), cfg = {} }:{deps?:string;env?:Record<string,string|undefined>;cfg?:{proj?:string}} = {}) {
  return String(env?.BILI_WATCH_PROJ || cfg?.proj || deps || '')
}

/** 虚拟环境内解释器路径；win 可显式传入，便于无副作用地测试两种布局。 */
export function pythonExecutable(venvDir:string, { win = isWin() } = {}) {
  return join(venvDir, win ? 'Scripts' : 'bin', win ? 'python.exe' : 'python')
}

type Source = 'deps'|'proj'|'plugin'
interface Candidate {path:string;source:Source}
function selectCandidate(entries:[Candidate,...Candidate[]], exists:(p:string)=>boolean) {
  const list = entries.map((e) => ({ path: e.path, source: e.source }))
  for (const entry of list) {
    if (exists(entry.path)) {
      return { candidates: list.map((x) => x.path), selected: entry.path, source: entry.source, found: true }
    }
  }
  const last = entries[entries.length - 1] ?? entries[0]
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
export function pyEnvPlan({ deps, proj, pluginRoot, win = isWin(), exists = existsSync }:{deps?:string;proj?:string;pluginRoot?:string;win?:boolean;exists?:(p:string)=>boolean} = {}) {
  const depsRoot = String(deps || '')
  if (!depsRoot) throw new TypeError('pyEnvPlan 需要 deps（DEPS 根目录）')
  const projRoot = String(proj || depsRoot)
  const pluginDir = String(pluginRoot || '')
  if (!pluginDir) throw new TypeError('pyEnvPlan 需要 pluginRoot（定位 tools/ocr.py）')
  const sameRoot = projRoot === depsRoot

  const venv = (root:string, name:string) => join(root, name)
  const asrVenv = { deps: venv(depsRoot, ASR_VENV_NAME), proj: venv(projRoot, ASR_VENV_NAME) }
  const ocrVenv = { deps: venv(depsRoot, OCR_VENV_NAME), proj: venv(projRoot, OCR_VENV_NAME) }

  const pyEntry = (cands:{deps:string;proj:string}) => {
    const label = (r:Source) => (sameRoot && r === 'proj' ? 'deps' : r)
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

// Resource discovery stays platform-specific. All consumers share the strict readiness policy.
export { PY_READY_STAGE, importProbeOutcome, pythonEnvReadiness } from './dependency-status.mjs'
