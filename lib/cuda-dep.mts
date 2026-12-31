export interface GpuObservation {platformSupported?:boolean;smiState?:string;deviceCount?:number;dllReady?:boolean;dllState?:string;cudaLibs?:boolean;note?:string;cached?:boolean}
/**
 * CUDA 运行库状态判定 —— 唯一来源（issue #23）。
 *
 * 平台支持范围先于任何硬件/环境观测：macOS 整体「不适用」，不因 nvidia-smi / Python
 * 的探测结果改变。支持平台再看观测，分成事实不同的几态：
 *   ready         运行库 DLL 加载探针通过（只证加载，不等同转写实测）
 *   missing       已确认有 NVIDIA 卡，运行库未就绪（正常有卡缺库路径）
 *   not_detected  没有检出显卡/驱动（如找不到 nvidia-smi 或未列出卡），不宣称物理无卡
 *   unknown       探测异常/不可信（权限错误、超时、无法确认等），保留诊断
 * 以及 not_applicable（平台不支持）。
 *
 * 状态、缺项计数、安装资格是三种语义，别压成一个布尔：
 *   ok        仅 ready 为真（兼容旧字段）
 *   na        仅 not_applicable 为真（兼容旧字段）
 *   missing   仅 missing 为真（计入缺项、默认勾选、引导的唯一依据）
 *   installable 平台是否允许显式安装（支持平台 true、macOS false；支持平台的未知/未检出仍可手动指定）
 * 非 CUDA 行不写这些新字段，旧行行为由消费端按缺省兼容。
 */

export const CUDA_STATES = Object.freeze({
  NOT_APPLICABLE: 'not_applicable',
  READY: 'ready',
  MISSING: 'missing',
  NOT_DETECTED: 'not_detected',
  UNKNOWN: 'unknown',
})

/**
 * 从观测对象判 CUDA 状态（纯函数，不碰 IO / 子进程）。
 * 观测字段：
 *   platformSupported  平台是否支持本插件的 CUDA 安装途径
 *   smiState           'ok' | 'missing' | 'error' | 'skipped'
 *   deviceCount        nvidia-smi -L 数到的卡数（仅 smiState==='ok' 有意义）
 *   dllReady           DLL 加载探针是否通过
 *   dllState           'ok' | 'failed' | 'not_run' | 'untrusted' | 'skipped'
 *                      untrusted 含探测超时/被信号打断/解释器或脚本起不来/缺 ASR 脚本等无法验证的观察
 *   cudaLibs            ASR venv 里是否已见 nvidia 包
 * @param {Record<string, unknown>} obs
 * @returns {'not_applicable'|'ready'|'missing'|'not_detected'|'unknown'}
 */
export function classifyCudaState(obs:GpuObservation|null|undefined) {
  const o = obs || {}
  if (o.platformSupported === false) return CUDA_STATES.NOT_APPLICABLE
  // 加载探针通过是已证事实：即便 nvidia-smi 不可用/报错，运行库确实能加载。
  if (o.dllReady === true) return CUDA_STATES.READY
  // 探测过程不可信（超时、进程起不来等）不能据此说缺库，保留为未知。
  if (o.dllState === 'untrusted') return CUDA_STATES.UNKNOWN
  if (o.smiState === 'ok') {
    const n = Number(o.deviceCount) || 0
    return n > 0 ? CUDA_STATES.MISSING : CUDA_STATES.NOT_DETECTED
  }
  if (o.smiState === 'missing') {
    // 找不到 nvidia-smi 不是无卡证明：没装 nvidia 包时是「未检出」，
    // 已有运行库却无法确认显卡时是未知（此前误报成「不适用」的那条也是这一类）。
    return o.cudaLibs === true ? CUDA_STATES.UNKNOWN : CUDA_STATES.NOT_DETECTED
  }
  if (o.smiState === 'error') return CUDA_STATES.UNKNOWN
  // 没有拿到可信的 nvidia-smi 观测（例如跳过/异常）：默认未知，不能宣称无卡/缺库。
  return CUDA_STATES.UNKNOWN
}

/**
 * 把观测投影为 dependency 行字段（后端唯一决定，面板消费）。
 * 非 CUDA 行不要调用。
 */
export function cudaRowFacts(obs:GpuObservation|null|undefined) {
  const o = obs || {}
  const state = classifyCudaState(o)
  const supported = o.platformSupported !== false
  return {
    state,
    ok: state === CUDA_STATES.READY,
    na: state === CUDA_STATES.NOT_APPLICABLE,
    missing: state === CUDA_STATES.MISSING,
    installable: supported && state !== CUDA_STATES.NOT_APPLICABLE,
  }
}
