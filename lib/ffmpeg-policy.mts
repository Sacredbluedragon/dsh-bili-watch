/**
 * FFmpeg 选择/探测策略的唯一来源。
 *
 * 候选顺序、来源标注、运行判据（必须能跑通探测命令，不是文件存在）、失败分类
 * 都只在这里定义；CLI、doctor、面板、安装器只吃这里的计划与结果。
 *
 * 约定：
 *   · 本模块不读环境变量、不读配置文件、不打印任何东西 —— 输入由入口显式传入。
 *   · 每次返回的 { bin, source } 里的 bin 原样用于执行/展示；裸名（'ffmpeg' /
 *     'ffprobe'）不推导目录、不虚构绝对路径。
 *   · 超时是「未证实」（timeout），不是「不存在」也不是「不可执行」。
 *   · 文件存在不能代替探测成功：可执行候选必须真跑一次探测命令（默认 -version，
 *     退出码 0 才算 ok）。
 */
import { basename, dirname, join } from 'node:path'
import { runExecFileSync } from './exec.mjs'
import { isWin } from './platform.mjs'

export const FFMPEG_SOURCES = Object.freeze({
  EXPLICIT: 'explicit',
  ENV: 'env',
  // ffprobe 显式环境变量（BILI_WATCH_FFPROBE）：与 ffmpeg 的 ENV 分开标，
  // 否则 sourceText(ENV) 会把来源文案错写成 BILI_WATCH_FFMPEG。
  FFPROBE_ENV: 'ffprobe_env',
  CONFIG: 'config',
  MANAGED: 'managed',
  PATH: 'path',
  SIBLING: 'sibling',
  // 旧 findFfmpeg(arg, extra) 适配层的无来源候选；新入口不产生该来源。
  EXTRA: 'extra',
} as const)

import { PROBE_STATUS, type ProbeStatus } from './ffmpeg-status.mjs'
export { PROBE_STATUS, type ProbeStatus } from './ffmpeg-status.mjs'
export type Candidate = { bin: string; source: string }
export type ProbeAttempt = Candidate & { status: ProbeStatus }
export type ProbeSelection =
  | { ok: false; selected: null; attempts: ProbeAttempt[]; fallback: null }
  | { ok: true; selected: Candidate; attempts: ProbeAttempt[]; fallback: { from: ProbeAttempt[]; used: Candidate } | null }
export interface FfmpegInput { explicit?: string; env?: string; config?: string; depsDir?: string; win?: boolean }
export interface FfprobeInput { explicit?: string; ffmpegPath?: string; depsDir?: string; win?: boolean }
type SyncProbe = (candidate: Candidate) => unknown
type AsyncProbe = (candidate: Candidate) => unknown | Promise<unknown>
interface SyncOptions { probe?: SyncProbe; probeArgs?: string[]; timeoutMs?: number }
interface AsyncOptions { probe?: AsyncProbe }
const STATUS_VALUES: ReadonlySet<string> = new Set(Object.values(PROBE_STATUS))
function fields(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' ? v as Record<string, unknown> : {}
}

function trimmed(v: unknown) {
  return typeof v === 'string' ? v.trim() : ''
}

/** 无目录分隔符、也不带盘符的才算裸名（由 PATH 查找，不推目录）。 */
export function isBareCommand(bin: unknown) {
  const s = trimmed(bin)
  if (!s) return false
  return !/[\\/]/.test(s) && !/^[A-Za-z]:/.test(s)
}

/** 受管目录内的二进制路径；kind 只认 ffmpeg / ffprobe。 */
export function managedBinaryPath(kind: string, depsDir: unknown, win = isWin()) {
  if (kind !== 'ffmpeg' && kind !== 'ffprobe') throw new Error(`未知二进制类型：${kind}`)
  const dir = trimmed(depsDir)
  return join(dir, kind + (win ? '.exe' : ''))
}

/**
 * ffmpeg 候选：显式参数 →（环境变量 非空时只放它，否则配置）→ 受管目录 → PATH。
 * 环境变量非空时即使它探测失败也不放开配置位。
 */
export function ffmpegCandidates({ explicit = '', env = '', config = '', depsDir = '', win = isWin() }: FfmpegInput = {}): Candidate[] {
  const out: Candidate[] = []
  const ex = trimmed(explicit)
  if (ex) out.push({ bin: ex, source: FFMPEG_SOURCES.EXPLICIT })
  const ev = trimmed(env)
  const cf = trimmed(config)
  if (ev) out.push({ bin: ev, source: FFMPEG_SOURCES.ENV })
  else if (cf) out.push({ bin: cf, source: FFMPEG_SOURCES.CONFIG })
  const dir = trimmed(depsDir)
  if (dir) out.push({ bin: managedBinaryPath('ffmpeg', dir, win), source: FFMPEG_SOURCES.MANAGED })
  out.push({ bin: 'ffmpeg', source: FFMPEG_SOURCES.PATH })
  return out
}

/**
 * ffprobe 候选：显式 BILI_WATCH_FFPROBE 非空时只试这一份（不回落）；
 * 否则：已知 ffmpeg 程序文件同目录（仅非裸路径，裸名不推目录）→ 受管目录 → PATH。
 * sibling 的扩展名规则：已知 ffmpeg 文件名以 .exe 结尾则 ffprobe.exe，否则 ffprobe。
 */
export function ffprobeCandidates({ explicit = '', ffmpegPath = '', depsDir = '', win = isWin() }: FfprobeInput = {}): Candidate[] {
  const ex = trimmed(explicit)
  if (ex) return [{ bin: ex, source: FFMPEG_SOURCES.FFPROBE_ENV }]
  const out: Candidate[] = []
  const ff = trimmed(ffmpegPath)
  if (ff && !isBareCommand(ff)) {
    const probeName = 'ffprobe' + (basename(ff).toLowerCase().endsWith('.exe') ? '.exe' : '')
    out.push({ bin: join(dirname(ff), probeName), source: FFMPEG_SOURCES.SIBLING })
  }
  const dir = trimmed(depsDir)
  if (dir) out.push({ bin: managedBinaryPath('ffprobe', dir, win), source: FFMPEG_SOURCES.MANAGED })
  out.push({ bin: 'ffprobe', source: FFMPEG_SOURCES.PATH })
  return out
}

/**
 * 把一次执行结果归类。err 可以是 execFileSync 抛出的错，也可以是 execFile 回调的 err。
 * 只按稳定的错误字段归类，不看消息文本；JSON 里给的状态是固定枚举。
 */
export function classifyProbeFailure(error: unknown, { timedOut = false } = {}): ProbeStatus {
  if (timedOut) return PROBE_STATUS.TIMEOUT
  if (!error) return PROBE_STATUS.ERROR
  const err = fields(error)
  const code = err.code
  if (code === 'ETIMEDOUT' || code === 'ESRCH' && err.killed === true) return PROBE_STATUS.TIMEOUT
  if (err.killed === true || err.name === 'TimeoutError') return PROBE_STATUS.TIMEOUT
  if (code === 'ENOENT' || code === 'ENOTDIR') return PROBE_STATUS.MISSING
  if (code === 'EACCES' || code === 'EPERM' || code === 'ENOEXEC' || code === 'EISDIR') {
    return PROBE_STATUS.NOT_EXECUTABLE
  }
  if (typeof err.status === 'number' && err.status !== 0) return PROBE_STATUS.NONZERO
  if (typeof code === 'number' && code !== 0) return PROBE_STATUS.NONZERO
  return PROBE_STATUS.ERROR
}

export function statusOfExecResult(input: unknown = {}): ProbeStatus {
  const result = fields(input)
  if (result.ok === true) return PROBE_STATUS.OK
  return classifyProbeFailure(result.err, { timedOut: Boolean(result.timedOut) })
}

export function statusText(status: unknown) {
  switch (status) {
    case PROBE_STATUS.OK: return '可用'
    case PROBE_STATUS.MISSING: return '缺失'
    case PROBE_STATUS.NOT_EXECUTABLE: return '不可执行'
    case PROBE_STATUS.NONZERO: return '退出码非零'
    case PROBE_STATUS.TIMEOUT: return '超时未证实'
    case PROBE_STATUS.ERROR: return '探测异常'
    default: return '探测异常'
  }
}

/** 候选来源的展示文案；入口只按来源渲染，不在各处再写一套翻译。 */
export function sourceText(source: unknown) {
  switch (source) {
    case FFMPEG_SOURCES.EXPLICIT: return '显式参数'
    case FFMPEG_SOURCES.ENV: return '环境变量 BILI_WATCH_FFMPEG'
    case FFMPEG_SOURCES.FFPROBE_ENV: return '环境变量 BILI_WATCH_FFPROBE'
    case FFMPEG_SOURCES.CONFIG: return '配置文件'
    case FFMPEG_SOURCES.MANAGED: return '插件受管目录'
    case FFMPEG_SOURCES.PATH: return '系统 PATH'
    case FFMPEG_SOURCES.SIBLING: return '已知 ffmpeg 同目录'
    case FFMPEG_SOURCES.EXTRA: return '扩展候选'
    default: return '未知来源'
  }
}

function normalizeProbeOutcome(raw: unknown): ProbeStatus {
  const status = typeof raw === 'string' ? raw : fields(raw).status
  return typeof status === 'string' && STATUS_VALUES.has(status) ? status as ProbeStatus : PROBE_STATUS.ERROR
}

function selectionResult(attempts: ProbeAttempt[]): ProbeSelection {
  const idx = attempts.findIndex((a) => a.status === PROBE_STATUS.OK)
  if (idx < 0) return { ok: false, selected: null, attempts, fallback: null }
  const hit = attempts[idx]!
  const selected = { bin: hit.bin, source: hit.source }
  return {
    ok: true,
    selected,
    attempts,
    fallback: idx > 0 ? { from: attempts.slice(0, idx), used: selected } : null,
  }
}

/** 同步选路：按候选顺序逐个探，第一个 ok 即停；probe(candidate) 返回状态或 { status }。 */
export function pickExecutableSync(candidates: readonly Candidate[], probe: SyncProbe): ProbeSelection {
  const attempts: ProbeAttempt[] = []
  for (const candidate of candidates || []) {
    let raw: unknown
    try {
      raw = probe(candidate)
    } catch (e) {
      raw = classifyProbeFailure(e)
    }
    const status = normalizeProbeOutcome(raw)
    attempts.push({ bin: candidate.bin, source: candidate.source, status })
    if (status === PROBE_STATUS.OK) break
  }
  return selectionResult(attempts)
}

/** 异步选路：同 pickExecutableSync，probe 可返回 Promise。 */
export async function pickExecutableAsync(candidates: readonly Candidate[], probe: AsyncProbe): Promise<ProbeSelection> {
  const attempts: ProbeAttempt[] = []
  for (const candidate of candidates || []) {
    let raw: unknown
    try {
      raw = await probe(candidate)
    } catch (e) {
      raw = classifyProbeFailure(e)
    }
    const status = normalizeProbeOutcome(raw)
    attempts.push({ bin: candidate.bin, source: candidate.source, status })
    if (status === PROBE_STATUS.OK) break
  }
  return selectionResult(attempts)
}

function builtinSyncProbe(opts: SyncOptions) {
  const args = Array.isArray(opts.probeArgs) && opts.probeArgs.length ? opts.probeArgs : ['-version']
  const timeoutMs = typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 300000
  return (candidate: Candidate) => {
    try {
      runExecFileSync(candidate.bin, args, { stdio: 'ignore', timeout: timeoutMs })
      return PROBE_STATUS.OK
    } catch (e) {
      return classifyProbeFailure(e)
    }
  }
}

function syncSelect(candidates: readonly Candidate[], opts: SyncOptions) {
  const probe = typeof opts.probe === 'function' ? opts.probe : builtinSyncProbe(opts)
  return pickExecutableSync(candidates, probe)
}

async function asyncSelect(candidates: readonly Candidate[], opts: AsyncOptions) {
  if (typeof opts.probe !== 'function') throw new Error('异步选择需要 opts.probe（由入口提供探测实现与预算）')
  return pickExecutableAsync(candidates, opts.probe)
}

export function selectFfmpegSync(input?: FfmpegInput, opts: SyncOptions = {}) {
  return syncSelect(ffmpegCandidates(input), opts)
}

export function selectFfprobeSync(input?: FfprobeInput, opts: SyncOptions = {}) {
  return syncSelect(ffprobeCandidates(input), opts)
}

export async function selectFfmpegAsync(input?: FfmpegInput, opts: AsyncOptions = {}) {
  return asyncSelect(ffmpegCandidates(input), opts)
}

export async function selectFfprobeAsync(input?: FfprobeInput, opts: AsyncOptions = {}) {
  return asyncSelect(ffprobeCandidates(input), opts)
}
