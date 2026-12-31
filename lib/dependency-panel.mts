import {ffmpegVersionCurrent,ffmpegVersionProblem,pythonCurrent,modelCurrent,localCurrent,dependencyStatus,operationText,type Current,type DependencyStatus} from './dependency-status.mjs'
import {classifyCudaState,CUDA_STATES,cudaRowFacts,type GpuObservation} from './cuda-dep.mjs'
import {ASR_IMPORT_CODE,pythonEnvReadiness,sourceText,statusText,PROBE_STATUS,type Plan,type Choice} from './doctor-platform.mjs'
type Id='ffmpeg'|'asr'|'ocr'|'ytdlp'|'model'|'cuda'|'credential'
type Steps=Record<string,Receipt|undefined>
type Receipt=Record<string,unknown>
interface Probe {ok:boolean;status?:string;why?:string;cached?:boolean}
interface Lock {pid?:number|null;target?:string;startedAt?:number|null}
interface Credential {state:string;exists:boolean;missing?:string[];updatedAt?:string|null;ageDays?:number|null}
interface BusyContext {lock:Lock|null;downloading:Map<string,unknown>}
interface Residue {present:boolean;locations:({path:string}&Record<string,unknown>)[]}
interface Action {allowed:boolean;why:string;busy:boolean;busyWhy:string;residue?:boolean}
interface Row {actions?:{download:Action;delete:Action};credentialResidue?:Residue;id:Id;name:string;ok:boolean;detail:string;path:string;removable:boolean;size:number;estimate:string;state?:string;na?:boolean;missing?:boolean;installable?:boolean;source?:string;removableWhy?:string;fail?:Receipt|null;install?:Receipt|null;status?:DependencyStatus;lastOperationText?:string}
type Options={fresh:boolean}
interface Ports {
 DEPS:string; OCR_IMPORT_CODE:string; ESTIMATES:Record<Exclude<Id,'credential'>,string>
 resolveFfmpegInfo(opts:Options):Promise<{selected:Choice|null;fallback?:{used:Choice}|null;attempts:{source:string;status:string}[];cached?:boolean;probeSeq?:number}>
 isBareCommand(s:string):boolean;statSync(p:string):{size:number}; existsSync(p:string):boolean
 join(...s:string[]):string; isWin():boolean; maskAbs(path:string):string; pyEnv():Plan
 modelRow(homes:string[],ports:{mask:(s:string)=>string;dirStat:(s:string)=>{bytes:number};selected?:string}):{ok:boolean;detail:string;path:string;size:number;state:string}
 dirStat(path:string):{bytes:number}; pyProbe(py:string,code:string,opts:Options):Promise<Probe>
 ytdlpVersion(opts:Options):Promise<string>;venvOnlyPip(py:string):boolean;gpuStatus(fresh:boolean):Promise<GpuObservation>
 cudaLibsBytes():number
 credentialObservation():{credential:Credential;path:string}
 readDownloadFails():Steps;readInstallResults():{steps:Steps};readBusyLock():Lock|null
 readDownloading():Map<string,unknown>; credResidueNow():Residue
 deleteResidueOf(row:Row,parts:{credRes:Residue}):{present:boolean;absentWhy:string}
 downloadGate(row:Row):{allowed:boolean;why:string}; deleteGate(row:Row,residue:boolean,why:string):{allowed:boolean;why:string;residue:boolean}
 downloadBusyWhy(ctx:BusyContext):string;deleteBusyWhy(id:Id,ctx:BusyContext):string;sanitizeWhy(s:string):string;sanitizeDiagText(s:string):string
}
function attachRowActions(rows:Row[],{lock,downloading}:BusyContext,ports:Ports) {
  const {credResidueNow,deleteResidueOf,downloadGate,deleteGate,downloadBusyWhy,deleteBusyWhy,sanitizeWhy,sanitizeDiagText}=ports
  const busyCtx = { lock, downloading }
  const cr = credResidueNow()
  for (const row of rows) {
    const residue = deleteResidueOf(row, { credRes: cr })
    const dg = downloadGate(row)
    const lg = deleteGate(row, residue.present, residue.absentWhy)
    const dlBusy = row.id === 'credential' ? '' : downloadBusyWhy(busyCtx)
    const delBusy = deleteBusyWhy(row.id, busyCtx)
    row.actions = {
      download: { allowed: dg.allowed, why: dg.why, busy: Boolean(dlBusy), busyWhy: dlBusy ? sanitizeWhy(dlBusy) : '' },
      delete: { allowed: lg.allowed, why: lg.why, residue: lg.residue, busy: Boolean(delBusy), busyWhy: delBusy ? sanitizeWhy(delBusy) : '' },
    }
    if (row.id === 'credential') {
      row.credentialResidue = {
        present: cr.present,
        locations: cr.locations.map((l) => ({ ...l, path: sanitizeDiagText(l.path) })),
      }
    }
  }
}

export function cudaDetail(gpu:GpuObservation,windows:boolean) {
  const g = gpu || {}
  const state = classifyCudaState(g)
  if (state === CUDA_STATES.NOT_APPLICABLE) {
    return '不适用：macOS 不支持本插件的 CUDA 运行库安装途径（ASR 使用 CPU；其他依赖不受影响）'
  }
  if (state === CUDA_STATES.READY) {
    const count = g.deviceCount ? `（${g.deviceCount} 块 NVIDIA 显卡）` : ''
    const unconfirmed = g.smiState !== 'ok' ? '；nvidia-smi 未确认显卡数量，加载探针通过不等同于转写实测' : ''
    return `已就绪：运行库可加载${count}${unconfirmed}`
  }
  if (state === CUDA_STATES.MISSING) {
    if (g.deviceCount) return windows
      ? `检测到 ${g.deviceCount} 块 NVIDIA 显卡，但运行库未就绪；可安装 GPU 运行库，复检通过后再尝试 GPU 转写`
      : `检测到 ${g.deviceCount} 块 NVIDIA 显卡，但运行库未就绪；可在 ASR 环境中安装 nvidia-cublas-cu12 / nvidia-cudnn-cu12（见 README 的 Linux 安装说明），复检通过后再尝试 GPU 转写`
    return g.note || '运行库未就绪'
  }
  if (state === CUDA_STATES.NOT_DETECTED) {
    return g.smiState === 'missing'
      ? '未检出 NVIDIA 显卡：未找到 nvidia-smi（不代表没有显卡）；不计缺、不推荐下载'
      : '未检出 NVIDIA 显卡：nvidia-smi 未列出显卡（不代表没有显卡）；不计缺、不推荐下载'
  }
  const why = g.note || '探测结果不可信'
  return `探测异常，无法确认显卡/运行库状态：${why}；不计缺、不推荐下载`
}


export function attachRowFails(rows:Row[],fails:Steps) {
  for(const row of rows) row.fail=fails[row.id]||null
}
export function pickAllFail(fails:Steps) { return fails.all||null }
export function alignRowRecords(rows:Row[]) {
  for (const row of rows) {
    const f = row.fail
    const inst = row.install
    if (!f || !inst) continue
    const failAt = Number(f.at) || 0
    const instAt = Number(inst.at) || 0
    const instOk = inst.status === 'ok' || inst.status === 'skipped'
    // 当前行仍不可用时，成功的安装回执不能抹掉失败现场（B5 中间态：包已写入但加载探测未通过）。
    if (instOk && instAt > failAt && row.ok !== false) row.fail = null
    else if (instOk && failAt > instAt) row.install = null
  }
  return rows
}

export async function dependencyPanelSnapshot(ports:Ports,opts:Options){
  const {DEPS, OCR_IMPORT_CODE, ESTIMATES, resolveFfmpegInfo, isBareCommand, statSync, existsSync, join, isWin, maskAbs, pyEnv, modelRow, dirStat, pyProbe, ytdlpVersion, venvOnlyPip, gpuStatus, cudaLibsBytes, credentialObservation, readDownloadFails, readInstallResults, readBusyLock, readDownloading}=ports
  // W-57：用 resolveFfmpeg()（同 CLI 口径，含 PATH 试跑）而不是 existsSync 硬查文件
  // 2026-11-06：三处探测都改异步，调用方必须 await；漏一个 await 会把 Promise 当值拼进 detail。
  // Each service returns one observation for this snapshot; returned rows and header reuse it.
  const [ffInfo,gpu] = await Promise.all([resolveFfmpegInfo(opts),gpuStatus(opts.fresh)])
  const ffmpeg = ffInfo.selected ? ffInfo.selected.bin : ''
  const ffmpegSource = ffInfo.selected ? ffInfo.selected.source : ''
  const ffmpegOnPath = ffmpegSource === 'path'
  const ffmpegIsBare = isBareCommand(ffmpeg)
  const ffmpegSourceLabel = ffmpegSource ? sourceText(ffmpegSource) : ''
  const ffmpegFallback = ffInfo.fallback
    ? `；首选候选未通过，已回落到${sourceText(ffInfo.fallback.used.source)}`
    : ''
  const ffmpegAttemptsText = ffInfo.attempts
    .map((a) => `${sourceText(a.source)} ${statusText(a.status)}`)
    .join('、')
  // 超时/探测异常是「未证实」，不能按缺失报红；面板按 state=unknown 给中性点并展示尝试记录。
  const ffmpegCurrent = ffmpegVersionCurrent(Boolean(ffmpeg), ffInfo.attempts)
  const ffmpegProblem = ffmpegVersionProblem(ffmpegCurrent)
  if (ffInfo.cached) ffmpegCurrent.evidence = 'cached_probe'
  const ffmpegUnknown = ffmpegCurrent.capability === 'unknown'
  let ffmpegSize = 0
  try {
    ffmpegSize = (ffmpeg && !ffmpegIsBare) ? statSync(ffmpeg).size : 0
  } catch {}
  const ytdlp = join(DEPS, isWin() ? 'yt-dlp.exe' : 'yt-dlp')
  const ytdlpPresent=existsSync(ytdlp)
  let ytdlpSize = 0
  try {
    ytdlpSize = ytdlpPresent ? statSync(ytdlp).size : 0
  } catch {}
  const pythonPlan = pyEnv()
  const asrPython = pythonPlan.asr.python.found ? pythonPlan.asr.python.selected : ''
  const ocrPython = pythonPlan.ocr.python.found ? pythonPlan.ocr.python.selected : ''
  // issue #11 问题 2：目录存在 ≠ 模型完整。判定与文案都在 lib/model-integrity.mjs，
  // 模型候选与运行时同源（lib/py-env-plan.mjs 的 model.homes / selected）；前端只读这一行。
  const modelStatus = modelRow(pythonPlan.model.homes, { mask: maskAbs, dirStat, selected: pythonPlan.model.selected })
  // C-04：python.exe 在 ≠ 环境能用。真 import 一次（5 分钟缓存），失败就把原因写进 detail。
  // opts.fresh 由面板手点「刷新」透传（/status?fresh=1），8 秒轮询不带；见 pyProbe 的注释
  const readImport = (python:string, code:string):Promise<Probe> => python
    ? pyProbe(python,code,opts) : Promise.resolve({ok:false,why:''})
  const [asrProbe,ocrProbe] = await Promise.all([
    readImport(asrPython,ASR_IMPORT_CODE), readImport(ocrPython,OCR_IMPORT_CODE)
  ])
  // R1：就绪阶段与 doctor/CLI 共用 lib/py-env-plan.mjs 的同一判据；面板 ASR/OCR 行只看环境，
  //   模型仍由独立 model 行承载（同源 modelRow，互不翻绿）。
  const probePythonStatus = (p:Probe) => (p.ok
    ? PROBE_STATUS.OK
    : (p.status === PROBE_STATUS.MISSING || p.status === PROBE_STATUS.NOT_EXECUTABLE ? p.status : ''))
  const asrReady = pythonEnvReadiness({
    kind: 'asr',
    pythonFound: Boolean(asrPython),
    pythonStatus: asrPython ? probePythonStatus(asrProbe) : '',
    scriptFound: pythonPlan.asr.script.found,
    importProbe: asrPython ? asrProbe : null,
    requireModel: false,
  })
  const ocrReady = pythonEnvReadiness({
    kind: 'ocr',
    pythonFound: Boolean(ocrPython),
    pythonStatus: ocrPython ? probePythonStatus(ocrProbe) : '',
    scriptFound: pythonPlan.ocr.script.found,
    importProbe: ocrPython ? ocrProbe : null,
    requireModel: false,
  })
  const asrCurrent = pythonCurrent(asrReady, asrProbe.cached === true)
  const ocrCurrent = pythonCurrent(ocrReady, ocrProbe.cached === true)
  const asrUnknown = asrCurrent.capability === 'unknown'
  const ocrUnknown = ocrCurrent.capability === 'unknown'
  // ytdlpVersion 失败一律回空字符串：detail 里只能是路径或「没找到」，不能是 undefined / [object Promise]
  const ytdlpVer = await ytdlpVersion(opts)
  const rows:Row[] = [
    {
      id: 'ffmpeg',
      name: 'ffmpeg（抽帧 / 取音轨）',
      ok: Boolean(ffmpeg),
      ...(ffmpegUnknown ? { state: 'unknown', missing: false } : {}),
      detail: ffmpeg
        ? (ffmpegOnPath ? `已就绪，来自${ffmpegSourceLabel}${ffmpegFallback}` : `${maskAbs(ffmpeg)}（来自${ffmpegSourceLabel}${ffmpegFallback}）`)
        : ffmpegProblem
          ? `${ffmpegProblem}（${ffmpegAttemptsText}）；请检查指定路径、执行权限或二进制`
          : ffmpegUnknown
          ? `未能证实 ffmpeg 是否可用（${ffmpegAttemptsText}）；可通过 --ffmpeg 指定路径，或执行 node scripts/fetch-deps.mjs 安装`
          : `未找到 ffmpeg，抽帧与转写无法执行（${ffmpegAttemptsText}）；可通过 --ffmpeg 指定路径，或执行 node scripts/fetch-deps.mjs 安装`,
      path: ffmpegIsBare ? ffmpeg : maskAbs(ffmpeg),
      source: ffmpegSource,
      removable: false,
      removableWhy: ffmpegOnPath ? '来自系统 PATH，不由本插件管理' : '位于插件目录外，不从此处删除',
      size: ffmpegSize,
      estimate: ESTIMATES.ffmpeg,
    },
    {
      id: 'ytdlp',
      name: 'yt-dlp（通用 URL）',
      ok: ytdlpPresent,
      // 2026-10-28：原先 detail 只写「版本 X」，与其它依赖行（detail 都是路径）不一致，
      // 面板上就变成「只有版本号、看不出装在哪」。改成路径，版本拼在括号里。
      detail: (() => {
        if (!ytdlpPresent) return '未找到 yt-dlp，通用 URL 无法处理；可执行 node scripts/fetch-deps.mjs ytdlp 安装'
        return `${maskAbs(ytdlp)}${ytdlpVer ? `（v${ytdlpVer}）` : ''}`
      })(),
      path: maskAbs(ytdlp),
      removable: true,
      size: ytdlpSize,
      estimate: ESTIMATES.ytdlp,
    },
    {
      id: 'asr',
      name: 'ASR 环境',
      ok: asrReady.ok,
      ...(asrUnknown ? { state: 'unknown', missing: false } : {}),
      detail: !asrPython
        ? (pythonPlan.asr.script.found
          ? '未找到 Python 环境，无字幕视频无法转写；可执行 node scripts/fetch-deps.mjs asr 安装'
          : '未找到 Python 环境且缺少 `_bili-asr.py` 脚本，无字幕视频无法转写；可执行 node scripts/fetch-deps.mjs asr 安装')
        : (!pythonPlan.asr.script.found
          ? `缺少 \`_bili-asr.py\` 脚本（${maskAbs(pythonPlan.asr.script.selected)}）；请从插件包 deps/_bili-asr.py 复制到依赖目录（见 README）`
          : (asrProbe.ok ? maskAbs(asrPython)
            : asrUnknown
              ? `未能证实 Python 环境是否可用（导入探测${statusText(asrProbe.status||'')}：${asrProbe.why || '未知原因'}）；稍后刷新重试`
              : asrReady.stage === 'python_unavailable'
                ? `Python 环境无法执行（${asrProbe.why || statusText(asrProbe.status||'')}）；可执行 node scripts/fetch-deps.mjs asr --force 重装`
                : venvOnlyPip(asrPython)
                  ? 'venv 存在但只装了 pip（依赖包未装完），跑 node scripts/fetch-deps.mjs asr --force 重装即可'
                  : `Python 环境存在，但无法导入 \`faster_whisper\`：${asrProbe.why || '未知原因'}`)),
      path: maskAbs(asrPython),
      removable: false,
      // P1-2（2026-10-28 全量检查）：文案原来写「在插件目录外」——错的，默认就装在 deps/.venv-asr。
      //   真实理由是这个环境目录不从这里删（删了要重跑 fetch-deps 装回来，代价远大于省下的空间）。
      removableWhy: '环境目录不从这里删（删了要重跑 fetch-deps 装回来）',
      size: asrPython ? dirStat(join(asrPython, '..', '..')).bytes : 0,
      estimate: ESTIMATES.asr,
    },
    {
      id: 'ocr',
      name: 'OCR 环境（画面文字）',
      ok: ocrReady.ok,
      ...(ocrUnknown ? { state: 'unknown', missing: false } : {}),
      detail: !ocrPython
        ? (pythonPlan.ocr.script.found
          ? '未找到 Python 环境，画面文字无法识别；可执行 node scripts/fetch-deps.mjs ocr 安装'
          : '未找到 Python 环境且缺少 OCR 脚本（tools/ocr.py），画面文字无法识别；可执行 node scripts/fetch-deps.mjs ocr 安装')
        : (!pythonPlan.ocr.script.found
          ? `缺少 OCR 脚本（${maskAbs(pythonPlan.ocr.script.selected)}），插件安装不完整；请重新安装或检查插件 tools/ 目录`
          : (ocrProbe.ok ? maskAbs(ocrPython)
            : ocrUnknown
              ? `未能证实 Python 环境是否可用（导入探测${statusText(ocrProbe.status||'')}：${ocrProbe.why || '未知原因'}）；稍后刷新重试`
              : ocrReady.stage === 'python_unavailable'
                ? `Python 环境无法执行（${ocrProbe.why || statusText(ocrProbe.status||'')}）；可执行 node scripts/fetch-deps.mjs ocr --force 重装`
                : `Python 环境存在，但无法导入 \`rapidocr\`：${ocrProbe.why || '未知原因'}`)),
      path: maskAbs(ocrPython),
      removable: false,
      removableWhy: '环境目录不从这里删（删了要重跑 fetch-deps 装回来）',
      size: ocrPython ? dirStat(join(ocrPython, '..', '..')).bytes : 0,
      estimate: ESTIMATES.ocr,
    },
    {
      id: 'model',
      name: '转写模型',
      ok: modelStatus.ok,
      detail: modelStatus.detail,
      path: modelStatus.path,
      removable: true,
      size: modelStatus.size,
      estimate: ESTIMATES.model,
    },
  ]
  // 第 7 项 GPU 运行库。ok 判据是「DLL 真能加载」，不是「pip 包在不在」
  //   ——包可能在 site-packages 里而 DLL 在别处（或反之）。removable 只认 pip 装的那份
  //   （系统装的 CUDA Toolkit 不归我们管，面板不给删）。

  // issue #23：状态 / 缺项计数 / 安装资格都从 lib/cuda-dep.mjs 的唯一判定投影。
  const cudaSize = cudaLibsBytes()
  const cudaFacts = cudaRowFacts(gpu)
  rows.push({
    id: 'cuda',
    name: 'GPU 运行库（cuBLAS + cuDNN）',
    ok: cudaFacts.ok,
    state: cudaFacts.state,
    missing: cudaFacts.missing,
    na: cudaFacts.na,
    detail: cudaDetail(gpu,isWin()),
    path: cudaFacts.ok ? (isWin() ? 'cublas64_12.dll' : 'libcublas.so.12') : '',
    // 支持平台允许显式安装（含未知/未检出时由用户手选）；macOS 不适用，后端也会拒绝。
    installable: cudaFacts.installable,
    // issue #10 问题 1 的副作用（2026-11-03 自审）：无卡早退之后 cudaLibs 恒为 false，
    //   于是「拔了卡但 pip 装的运行库还在」的机器上，这一行会失去「删除」按钮 ——
    //   那些文件白占 1.4 GB 还没法从面板清。cudaSize 是查目录得到的（不跑 python），
    //   拿它当第二个判据：目录里有东西就允许删。
    removable: gpu.cudaLibs || cudaSize > 0,
    removableWhy: gpu.cudaLibs || cudaSize > 0 ? '' : '还没装（或装在系统里，不归插件管），没什么可删的',
    size: cudaSize,
    estimate: ESTIMATES.cuda,
  })
  const {credential:cred,path:credPath}=credentialObservation()
  rows.push({
    id: 'credential',
    name: 'B 站登录凭证',
    ok: cred.state === 'ok',
    // W-28：残缺要说出来，否则面板只显示「更新于 N 天前」，看不出其实走的是匿名
    detail: !cred.exists
      ? '没登录，AI 字幕与部分接口不可用'
      : cred.state === 'incomplete'
        ? `凭证残缺（缺 ${(cred.missing||[]).join('/')}），实际走匿名；点登录重新扫码`
        : cred.state === 'unknown'
          ? '凭证读取失败，点登录重新扫码'
          : `本地凭证字段齐全，上次更新于 ${cred.updatedAt ?? '未知时间'}（${cred.ageDays ?? '?'} 天前）；点「检查登录状态」确认是否仍有效`,
    path: maskAbs(credPath),
    removable: true,
    size: 0,
    estimate: '扫码登录',
  })
  const fails=readDownloadFails()
  // 第二阶段：每行带上最近一次安装复检结果（只读字段，不改旧字段）；没有则 null。
  const installs = readInstallResults()
  const observations:Record<Id,Current> = {
    ffmpeg: ffmpegCurrent,
    asr: asrCurrent,
    ocr: ocrCurrent,
    model: modelCurrent(modelStatus.state),
    ytdlp: localCurrent(ytdlpPresent, 'file_presence'),
    cuda: { ...localCurrent(cudaFacts.ok, 'runtime_library', cudaFacts.state), evidence:gpu.cached?'cached_probe':'probe' },
    credential: localCurrent(cred.state === 'ok', 'local_fields', cred.state),
  }
  attachRowFails(rows,fails)
  for (const row of rows) {
    row.install = installs.steps[row.id] || null
    // Compute from the raw historical receipts independently of legacy row alignment.
    row.status = dependencyStatus(observations[row.id], row.install, row.fail)
    row.lastOperationText = operationText(row.status.lastOperation)
  }
  alignRowRecords(rows)
  // 2026-12-23 面板首批：每行带动作资格/忙碌原因与凭证残留（只读字段）。放最后，
  //   让资格判定看到的是已对齐后的 row（ok/install/na）。
  const lock=readBusyLock()
  const downloading=readDownloading()
  attachRowActions(rows,{lock,downloading},ports)
  return {deps:rows,credential:cred,allFail:pickAllFail(fails), gpu,ffmpegProbeSeq:ffInfo.probeSeq??null,downloading:Array.from(downloading.keys()),
    lock:lock?{pid:lock.pid??null,target:lock.target??'',startedAt:lock.startedAt??0}:null}
}

