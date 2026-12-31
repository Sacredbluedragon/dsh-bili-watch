/** One CLI lifetime: environment observations and admission, not recognition results.
 * Existing Python-plan, dependency-status and admission policies stay authoritative. */
import {ASR_IMPORT_CODE,OCR_IMPORT_CODE,PYTHON_PROBE_ENV} from './py-env-plan.mjs'
import {pythonEnvReadiness} from './dependency-status.mjs'
import {inspectSelectedModel} from './model-integrity.mjs'
import {runExecFileSync} from './exec.mjs'
import {currentEnv} from './model-native.mjs'
import {PROBE_STATUS,classifyProbeFailure,statusText} from './ffmpeg-policy.mjs'
import {asrAdmission} from './asr-admission.mjs'

type Kind = 'asr'|'ocr'
type PathFact = {found:boolean;selected:string}
type EnginePlan = {python:PathFact;script:PathFact}
type Plan = Record<Kind,EnginePlan> & {model:{homes: readonly string[];selected:string}}
type Probe = {ok:boolean;status:string;why:string}
type Model = {state:string;reason:string}
type Limits = {asrMaxSec:number;asrMemMB:number}
type StageObservation = {stage?:string}
export type RecognitionReadiness = ReturnType<typeof pythonEnvReadiness> & {why:string;importStatus:string;modelReason:string}
type Options = {plan:Plan;tuning:()=>Limits;freeMB:()=>number;fmtSec:(s:number)=>string;
  probeImport?:(py:string,code:string)=>Probe;modelInfo?:(model:Plan['model'])=>Model}

function probeImportSync(py:string,code:string):Probe {
  try {
    runExecFileSync(py,['-B','-c',code],{
      timeout:15000,encoding:'utf8',stdio:['ignore','pipe','pipe'],
      env:{...currentEnv(),...PYTHON_PROBE_ENV},windowsHide:true
    })
    return {ok:true,status:PROBE_STATUS.OK,why:''}
  } catch(e) {
    const status=classifyProbeFailure(e)
    return {ok:false,status,why:statusText(status)}
  }
}
function selectedModelInfo(model:Plan['model']):Model {
  const {observation:s}=inspectSelectedModel(model.homes,model.selected,false)
  return {state:s?.state||'missing',reason:String(s?.reason||'')}
}

/** No observation until requested. Repeated consumers share the same evidence, not a re-probe. */
export function createRecognitionReadiness(io:Options) {
  const cache=new Map<Kind,RecognitionReadiness>()
  function readinessFor(kind:Kind):RecognitionReadiness {
    const old=cache.get(kind)
    if(old)return old
    const env=io.plan[kind]
    const pythonFound=Boolean(env.python.found),scriptFound=Boolean(env.script.found)
    const importProbe=pythonFound&&scriptFound
      ? (io.probeImport??probeImportSync)(env.python.selected,kind==='asr'?ASR_IMPORT_CODE:OCR_IMPORT_CODE):null
    const modelInfo=kind==='asr'?(io.modelInfo??selectedModelInfo)(io.plan.model):{state:'',reason:''}
    const pythonStatus=importProbe?.ok?PROBE_STATUS.OK:
      importProbe&&(importProbe.status===PROBE_STATUS.MISSING||importProbe.status===PROBE_STATUS.NOT_EXECUTABLE)?importProbe.status:''
    const base=pythonEnvReadiness({kind,pythonFound,pythonStatus,scriptFound,importProbe,modelState:modelInfo.state,requireModel:kind==='asr'})
    const result={...base,why:importProbe?.why||'',importStatus:importProbe?.status||'',modelReason:modelInfo.reason||''}
    cache.set(kind,result)
    return result
  }
  return {
    readinessFor,asrReady:()=>readinessFor('asr').ok,ocrReady:()=>readinessFor('ocr').ok,
    asrNotReadyWhy:()=>asrNotReadyWhy(readinessFor('asr')),ocrStatusHead,
    ocrNotReadyDetail:(r:RecognitionReadiness)=>ocrNotReadyDetail(r,io.plan.ocr.python.selected,io.plan.ocr.script.selected),
    ocrHintFor,
    canRunAsr(dur:number) {
      const r=readinessFor('asr')
      if(!r.ok)return {ok:false,why:asrNotReadyWhy(r)}
      return directAdmission(dur,io.tuning(),io.freeMB(),io.fmtSec)
    }
  }
}

export const READY_STAGE_TEXT: Readonly<Record<string,string>> = {
  python_missing: '缺 Python 解释器',
  python_unavailable: 'Python 无法执行',
  python_unproven: 'Python 探测未证实',
  script_missing: '缺脚本',
  import_failed: '依赖导入失败',
  import_unproven: '依赖导入未证实',
  model_missing: '模型未找到',
  model_incomplete: '模型不完整',
  model_unproven: '模型状态无法确认',
}
function asrNotReadyWhy(r: RecognitionReadiness) {
  const hint = 'node scripts/fetch-deps.mjs asr'
  switch (r.stage) {
    case 'python_missing':
      return r.scriptFound
        ? `本地转写环境不可用（缺 .venv-asr 里的 python 解释器）；跑 ${hint}`
        : `本地转写环境不可用（缺 .venv-asr 里的 python 解释器或 _bili-asr.py 脚本）；跑 ${hint}`
    case 'python_unavailable':
      return `本地转写环境不可用（Python 解释器无法执行：${r.why || statusText(r.pythonStatus)}）；跑 ${hint} --force 重装或检查解释器`
    case 'python_unproven':
      return `本地转写环境未证实可用（Python 解释器探测${r.why || statusText(r.pythonStatus)}）；稍后重试或检查环境后跑 ${hint} --force`
    case 'script_missing':
      return `本地转写环境不可用（缺 _bili-asr.py 脚本）；跑 ${hint}`
    case 'import_failed':
      return `本地转写环境不可用（Python 环境存在，但无法导入 faster_whisper：${r.why || '未知原因'}）；跑 ${hint} --force 重装`
    case 'import_unproven':
      return `本地转写环境未证实可用（faster_whisper 导入未能证实：${r.why || statusText(r.importStatus)}）；稍后重试`
    case 'model_missing':
      return `本地转写环境不可用（模型未找到${r.modelReason ? '：' + r.modelReason : ''}）；跑 node scripts/fetch-deps.mjs model`
    case 'model_incomplete':
      return `本地转写环境不可用（模型不完整${r.modelReason ? '：' + r.modelReason : ''}）；跑 node scripts/fetch-deps.mjs model --force`
    case 'model_unproven':
      return `本地转写环境未证实可用（模型状态无法确认${r.modelReason ? '：' + r.modelReason : ''}）；检查模型目录后重试`
    default:
      return `本地转写环境不可用（缺 .venv-asr 里的 python 解释器或 _bili-asr.py 脚本）；跑 ${hint}`
  }
}
function ocrUnproven(r: StageObservation) {
  return r.stage === 'python_unproven' || r.stage === 'import_unproven'
}
export function ocrStatusHead(r: StageObservation) {
  return ocrUnproven(r) ? 'OCR 环境未证实可用' : 'OCR 环境不可用'
}
function ocrNotReadyDetail(r: RecognitionReadiness, OCR_PY: string, OCR_SCRIPT: string) {
  switch (r.stage) {
    case 'python_missing':
      return r.scriptFound ? `缺 ${OCR_PY}` : `缺 ${OCR_PY} 或 ${OCR_SCRIPT}`
    case 'python_unavailable':
      return `Python 解释器无法执行（${r.why || statusText(r.pythonStatus)}）`
    case 'python_unproven':
      return `Python 解释器探测未证实：${r.why || statusText(r.pythonStatus)}`
    case 'script_missing':
      return `缺 ${OCR_SCRIPT}`
    case 'import_failed':
      return `Python 环境存在，但无法导入 rapidocr：${r.why || '未知原因'}`
    case 'import_unproven':
      return `rapidocr 导入未能证实：${r.why || statusText(r.importStatus)}`
    default:
      return `缺 ${OCR_PY} 或 ${OCR_SCRIPT}`
  }
}
function ocrHintFor(r: StageObservation) {
  if (ocrUnproven(r)) return '；稍后重试或检查环境后跑 node scripts/fetch-deps.mjs ocr --force'
  if (r.stage === 'python_unavailable' || r.stage === 'import_failed') return '；跑 node scripts/fetch-deps.mjs ocr --force 重装'
  return '；跑 node scripts/fetch-deps.mjs ocr 装环境'
}

// Direct ASR checks resources only after a current-unit cache miss.
function directAdmission(dur: number, t: Limits, freeMB: number, fmtSec: (s: number)=>string) {
  const action = asrAdmission({ via: 'direct' }, dur, t, freeMB)
  if (action === 'duration') {
    return { ok: false, why: `时长 ${fmtSec(dur)} 超过转写闸门 ${Math.round(t.asrMaxSec / 60)} 分钟——超长片只出画面描述、不出字幕，要改去面板「转写闸门」调` }
  }
  if (action === 'memory') {
    return { ok: false, why: `可用内存 ${(freeMB / 1024).toFixed(1)} GB，低于 ${(t.asrMemMB / 1024).toFixed(1)} GB 的门槛——whisper 跑 ${Math.round(dur / 60)} 分钟的片子会 mkl_malloc 崩。改用抽帧 + ocr，或先关掉别的程序` }
  }
  return { ok: true }
}

