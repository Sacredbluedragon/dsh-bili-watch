/**
 * C236b：三档 deleteMode 的唯一删除落点。
 *
 * 定案（14:30 段 §三）：默认 permanent 直删，不碰用户的回收站配额；
 * recycle 全走回收站；permanent 直删。smart 已撤销，归一到 recycle。
 * 手动 / 自动 / clean --all 三条路径都必须调这里，不许各自再写一份 rmSync。
 *
 * 三个失效面（设计约定 §五 C236b）：
 *   ① 无回收站卷 / 网络盘：API 抛异常 → 源原样保留，进 failed 并带实际失败原因（不再静默直删，也不说「永久删除」）；
 *   ② 路径 > 260 字符：VB API 不支持长路径前缀 → 记 failed，绝不当成功；
 *   ③ 回收站按盘有容量上限：放不下就跳过并记 overflow，绝不静默降级成直删。
 *
 * 外部命令只经 lib/exec.mjs 起（边界守卫），平台判定只经 lib/platform.mjs。
 * 判据可以把 probe 注入进来，单独验「容量不足」这类本机造不出来的分支。
 */
/// <reference path="./legacy-recycle-node.d.ts" />
import { Buffer } from 'node:buffer'
import { cwd } from 'node:process'
import { rmSync, rmdirSync, readdirSync, lstatSync } from 'node:fs'
import { resolve, relative, join } from 'node:path'
import { runExecFileSync } from './exec.mjs'
import { hostPlatform } from './platform.mjs'

/** 安装器临时物和已确认归属的组件用永久删除；目标及是否递归由各自的归属检查决定。
 * 缺失幂等，其余错误向上传递。缓存 deletePaths 的单文件、非递归约束与此入口独立。
 */
export function removeInstallArtifact(path: string, { recursive = false } = {}) {
  rmSync(path, { recursive, force: true })
}

export type DeleteMode = 'permanent' | 'recycle'
export const DELETE_MODES: readonly DeleteMode[] = ['permanent', 'recycle']
export const DEFAULT_DELETE_MODE = 'permanent'

/**
 * 归一：合法两档原样返回；旧值 smart 兼容读作 recycle；
 * 其余非法值回默认档。显式非法的拦截交给入口 invalidDeleteModeOf。
 */
export function normalizeDeleteMode(v: unknown): DeleteMode {
  if (v === 'smart') return 'recycle'
  return DELETE_MODES.includes(v as DeleteMode) ? v as DeleteMode : DEFAULT_DELETE_MODE
}

/**
 * X13-F2 / N-F1：拦「配置显式写了但不能安全当成删除方式」的场景，返回非 null 即入口必须停手。
 *
 * 三种拦截（2026-11-25 扩顶层形状 + 读取 problem）：
 *   1. problem 非空（kind=read/parse）—— 配置读不出来或坏 JSON，绝不能当「没配过」回落 permanent 删。
 *      cfg 传 undefined、problem 单独传进来；返回 {value:'<unreadable|bad-json>', problem:kind}。
 *   2. 顶层形状错 —— null / 数组 / 标量（typeof !== 'object'）。注意 undefined 是「整份缺省」放行，
 *      与 null（显式 null）分开：C443 要 undefined 放行，N-F1 要 null 拦。返回 {value:cfg, shape:true}。
 *   3. 普通对象但 deleteMode 键存在且值不在合法值内（smart 兼容为 recycle）—— 原 X13-F2 行为，返回 {value:v}。
 *
 * 放行（返回 null）：整份缺省（cfg===undefined、文件不存在/空文件由调用方转 undefined）、
 *   普通对象无 deleteMode 键、两档合法值、兼容值 smart。
 *
 * 返回一律是 `{ value }` 包装，因为非法值本身可就是 null；拿裸值当哨兵分不清「没拦到」与「拦到 null」。
 * 入口据此停下并报修正提示。放在这里而不是 removeOwned 内部：C10 会 vm 抠 removeOwned 函数体单独编译。
 */
export function invalidDeleteModeOf(cfg: unknown, problem?: {kind: string; error?: unknown} | null) {
  // detail 带出底层 error（如「BILI_WATCH_DEPS 指向文件」），让三入口的提示可操作；既有判据只看 value/problem，不受影响。
  if (problem) return { value: problem.kind === 'parse' ? 'bad-json' : 'unreadable', problem: problem.kind, detail: problem.error }
  if (cfg === undefined) return null
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) return { value: cfg, shape: true }
  if (!Object.prototype.hasOwnProperty.call(cfg, 'deleteMode')) return null
  const v = (cfg as Record<string, unknown>).deleteMode
  return normalizeDeleteMode(v) === v || v === 'smart' ? null : { value: v }
}

/**
 * smart 档的「重要文件」是代码里的显式清单，不做任何启发式判断（设计约定 §3.1）。
 *   1. frames-dl/ 下原视频（重下耗流量）
 *   2. audio-dl/ 下音轨（重下再重抽）
 *   3. ASR 转写 *.txt（重转耗额度 + 几分钟）
 * 其余（frames/ jpg、sheet 产物、*-tmp/、meta.json）重跑命令就有，不进回收站。
 */
export function isImportant(rel: unknown) {
  const s = String(rel || '').replace(/\\/g, '/')
  const parts = s.split('/').filter(Boolean)
  if (parts.includes('frames-dl') || parts.includes('audio-dl')) return true
  return /\.txt$/i.test(s)
}

const RB_CS = 'using System;using System.Runtime.InteropServices;public static class RbQuery{[StructLayout(LayoutKind.Sequential)]public struct Info{public uint cbSize;public long i64Size;public long i64NumItems;}[DllImport("shell32.dll",CharSet=CharSet.Unicode)]public static extern int SHQueryRecycleBin(string root,ref Info info);}'

function psOut(lines: string[]) {
  const script = ["$ProgressPreference='SilentlyContinue'", "$ErrorActionPreference='Stop'", ...lines].join('\r\n')
  const encoded = (Buffer as unknown as {from(text:string,encoding:'utf16le'):{toString(encoding:'base64'):string}}).from(script, 'utf16le').toString('base64')
  const out = runExecFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8', timeout: 60000, windowsHide: true,
  })
  return String(out || '').trim()
}

function quote(s: string) {
  return `'${String(s).replace(/'/g, "''")}'`
}

/** 卷根必须是「盘符 + 反斜杠」的完整形式；只给盘符会让 SHQueryRecycleBin 返回 hr≠0 和全空值。 */
export function volumeRoot(p: string) {
  const abs = resolve(p)
  if (hostPlatform() !== 'win32') return '/'
  return abs.slice(0, 2).toUpperCase() + '\\'
}

/**
 * SHQueryRecycleBin 的 i64NumItems / i64Size。
 * 返回 { ok, count, size, hr }；调用失败时 ok=false，调用方必须按「没查到」处理，不许当 0。
 */
export function recycleBinCount(p: string) {
  const root = volumeRoot(p)
  const q = [
    `Add-Type -TypeDefinition '${RB_CS}'`,
    '$i=New-Object RbQuery+Info; $i.cbSize=24',
    `$hr=[RbQuery]::SHQueryRecycleBin(${quote(root)},[ref]$i)`,
    'if($hr -ne 0){"ERR|"+$hr}else{"OK|"+$i.i64NumItems+"|"+$i.i64Size}',
  ]
  try {
    const line = psOut(q).split(/\r?\n/).pop() || ''
    const [tag, a, b] = line.split('|')
    if (tag !== 'OK') return { ok: false, count: 0, size: 0, hr: Number(a) || -1 }
    return { ok: true, count: Number(a), size: Number(b), hr: 0 }
  } catch (e) {
    return { ok: false, count: 0, size: 0, hr: -1, why: String(errorInfo(e)?.message || e) }
  }
}

/**
 * 回收站按盘的容量上限（MB）与 NukeOnDelete。
 * 盘符经 Win32_Volume.DeviceID 里的 GUID 映射（设计约定 §五）。取不到返回 null = 不设闸。
 */
export function recycleBinCapacityMB(p: string) {
  const abs = resolve(p)
  const letter = abs.slice(0, 2).toUpperCase()
  const q = [
    `$v=Get-CimInstance Win32_Volume | Where-Object { $_.DriveLetter -eq ${quote(letter)} } | Select-Object -First 1`,
    '$g=""',
    'if($v -and $v.DeviceID -match "\\{[0-9a-fA-F-]+\\}"){$g=$Matches[0]}',
    'if($g -eq ""){"NONE"}else{',
    `  $k="HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\"+$g`,
    '  $p=Get-ItemProperty -Path $k -ErrorAction SilentlyContinue',
    '  if($p){"OK|"+$p.MaxCapacity+"|"+$p.NukeOnDelete}else{"NONE"}',
    '}',
  ]
  try {
    const [tag, a, b] = (psOut(q).split(/\r?\n/).pop() || '').split('|')
    if (tag !== 'OK') return null
    // NukeOnDelete=1 时上限无意义；MaxCapacity 为 0 / 非数也当没查到。
    if (Number(b) === 1) return null
    const mb = Number(a)
    return Number.isFinite(mb) && mb > 0 ? mb : null
  } catch {
    return null
  }
}

/**
 * execFileSync 抛错时的错误文本不能直接给用户：
 *   · e.message 是「Command failed: powershell.exe -NoProfile … -EncodedCommand <几千字符 base64>」；
 *   · e.stderr 是 PowerShell 的 CLIXML（GBK 乱码中文 + 本机绝对路径 + 编码残片）。
 * 两者都含本机路径 / 命令行 / base64，违反「why 不带本机绝对路径、要人能读懂」。
 * 只取稳定的英文 FullyQualifiedErrorId 映射成人话，绝不拼接原始错误文本。
 * 超长路径与真不存在在 API 层都是 FileNotFoundException，这里如实合并说「未找到或路径过长」；
 * 两者由 deletePaths 的 260 字符前置闸区分（那条会先拦超长路径单独报）。
 */
function recycleFailWhy(err: unknown) {
  const stderr = String((err && (err as {stderr?: unknown}).stderr) || '')
  const m = /FullyQualifiedErrorId\s*:\s*([A-Za-z][A-Za-z0-9]*)/.exec(stderr)
  const id = m ? m[1]! : ''
  let cause
  if (id === 'FileNotFoundException') cause = '文件未找到或路径过长（回收站 API 不支持长路径）'
  else if (id === 'IOException') cause = '文件正被其它程序占用'
  else if (/Permission|Unauthorized|AccessDenied/i.test(id)) cause = '没有权限访问该文件'
  else cause = '回收站 API 调用失败'
  // 只给裸原因——「已保留原文件，未删除」由 deletePaths 的失败包装层统一加一次，
  // 这里再带一遍会让最终 why 里这句出现两次（真 powershell 占用现场实测重复）。
  return cause
}

/** 单个条目送回收站；目录与文件分别走 VB 的两个 API，用 Test-Path -PathType Container 分辨。 */
export function recycleOne(p: string) {
  const q = [
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    `$p=${quote(resolve(p))}`,
    'if(Test-Path -LiteralPath $p -PathType Container){',
    "  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p,[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)",
    '}else{',
    "  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p,[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)",
    '}',
    'if(Test-Path -LiteralPath $p){"STILL"}else{"OK"}',
  ]
  try {
    const line = psOut(q).split(/\r?\n/).pop() || ''
    return line === 'OK' ? { ok: true } : { ok: false, why: line || '回收站 API 没有确认删除' }
  } catch (e) {
    return { ok: false, why: recycleFailWhy(e) }
  }
}

/** 默认探针：真调本机 API。判据可整体替换成确定性桩。 */
export const defaultProbe = {
  binCount: recycleBinCount,
  capacityMB: recycleBinCapacityMB,
  recycle: recycleOne,
}

/**
 * 统一删除入口：**只收已证实归属的具体文件**，不收目录。
 *
 * 签名语义收敛成一句：删除一组已证实归属的具体文件。目录的处置由调用方分两步——
 * ① 枚举出有凭证的文件交进来 ② 删完用 rmdir 尝试收空壳（见 pruneDeletedDirs）。
 * 这样「证明后扩张」的窗口在结构上消失：删不了目录树，即使判据错了最多删几个文件。
 *
 * entries: [{ path, name, bytes, rel }]，path 必须指向文件。
 * 返回 { removed, bytes, failed, overflow:{count,bytes}, recycled, direct, mode }。
 *   回收失败一律进 failed（源保留），不再有 fallback 字段；容量不足进 overflow，显式直删进 direct。
 * removed/bytes 只累加**本次真正消失**的文件；force 幂等下已消失的旧文件不算成功（计数从实际结果汇总）。
 *
 * permanent 档不查回收站容量、不查长路径——那两条属于回收行为，不复制过来。
 * probe 注入只用于判据隔离环境依赖；生产调用一律走 defaultProbe。
 * onResult(entry, outcome) 可在每项结束时记录结果，供同一批的后续 beforeRemove 核对依赖。
 */
export interface DeleteEntry {path: string; name: string; bytes?: number; rel?: string}
export type DeleteOutcome = 'skipped'|'failed'|'gone'|'overflow'|'removed'
export interface RecycleProbe { capacityMB?(path:string):number|null|undefined; binCount?(path:string):{ok:boolean;size:number}; recycle?(path:string):{ok:true}|{ok:false;why?:string}|{ok:boolean;why?:string} }
export interface DeleteFailure {name:string;why:string}
export interface DeleteResult {mode:DeleteMode;removed:number;bytes:number;failed:DeleteFailure[];overflow:{count:number;bytes:number};recycled:string[];direct:string[];gone:string[]}
export interface DeleteOptions<T extends DeleteEntry> {mode?:unknown;root?:string|undefined;probe?:RecycleProbe|undefined;beforeRemove?:(entry:T & {rel:string})=>boolean;onResult?:(entry:T & {rel:string},outcome:DeleteOutcome)=>void}
function errorInfo(value:unknown): {code?:string;message?:string} { return value as {code?:string;message?:string} }
export function deletePaths<T extends DeleteEntry>(entries: readonly T[], opts: DeleteOptions<T> = {}): DeleteResult {
  const mode = normalizeDeleteMode(opts.mode)
  const probe = opts.probe || defaultProbe
  const root = opts.root || cwd()
  const result: DeleteResult = {
    mode, removed: 0, bytes: 0, failed: [], overflow: { count: 0, bytes: 0 },
    recycled: [], direct: [], gone: [],
  }
  const list = (Array.isArray(entries) ? entries as readonly T[] : []).map((e) => ({
    ...e,
    rel: e.rel || relative(root, e.path).replace(/\\/g, '/'),
  }))

  // 容量闸：只有 recycle 档才查，且**按盘只查一次**（避免每文件反复探测同一卷容量）。
  // permanent 档一次 PowerShell 都不起。
  const wantRecycle = mode === 'recycle'
  let room = Infinity
  if (wantRecycle && list.length) {
    const capMb = probe.capacityMB?.(list[0]!.path)
    if (Number.isFinite(capMb) && capMb! > 0) {
      const used = probe.binCount?.(list[0]!.path)
      if (used?.ok) room = Math.max(0, capMb! * 1048576 - used.size)
      else room = 0 // 查不到当前占用：不许盲目塞，按放不下跳过（不静默直删）
    }
  }

  for (const e of list) {
    if (opts.beforeRemove && !opts.beforeRemove(e)) {
      opts.onResult?.(e, 'skipped')
      continue
    }
    // 长路径先判：回收站 API 结构性不支持，不管文件在不在都不能当成功。
    //   放 lstat 之后会被「已消失→gone→continue」短路掉（桩路径不落盘时尤其明显），
    //   长路径这个失效面就永远报不出来。
    if (wantRecycle && resolve(e.path).length > 260) {
      result.failed.push({ name: e.name, why: '路径超过 260 字符，回收站 API 不支持，未删除' })
      opts.onResult?.(e, 'failed')
      continue
    }
    // 结构上只收文件：先 lstat，已消失的记录不计成功，是目录的一律拒绝（防判据错时删掉整棵）。
    let st = null
    try { st = lstatSync(e.path) } catch (error) {
      if (errorInfo(error)?.code !== 'ENOENT' && errorInfo(error)?.code !== 'ENOTDIR') {
        result.failed.push({ name: e.name, why: String(errorInfo(error)?.message || error) })
        opts.onResult?.(e, 'failed')
        continue
      }
    }
    if (st === null) {
      // 文件在提交删除前已消失：不算本次删成功、也不报失败（幂等）。调用方看 gone 自证。
      result.gone.push(e.name)
      opts.onResult?.(e, 'gone')
      continue
    }
    if (st.isSymbolicLink() || st.isDirectory()) {
      result.failed.push({ name: e.name, why: '删除入口只收文件，目录/链接须由调用方另行处理' })
      opts.onResult?.(e, 'failed')
      continue
    }
    const bytes = st.size
    if (wantRecycle && bytes > room) {
      // 放不下 → 跳过不删，记一笔。绝不降级成直删（设计约定 §3.2 / §六.5③）。
      result.overflow.count += 1
      result.overflow.bytes += bytes
      opts.onResult?.(e, 'overflow')
      continue
    }
    if (wantRecycle) {
      const r = probe.recycle?.(e.path) || { ok: false, why: '没有回收站执行器' }
      if (r.ok) {
        result.recycled.push(e.name)
        room -= bytes
      } else {
        // 回收失败保留源，不回落直删。记 failed 并说明原因。
        //   「已保留原文件，未删除」只在这里加一次；r.why 是裸原因（recycleFailWhy / 桩都只给原因），
        //   两处都加会让最终 why 里这句出现两次。
        result.failed.push({ name: e.name, why: `回收站调用失败：${r.why}，已保留原文件，未删除` })
        opts.onResult?.(e, 'failed')
        continue
      }
    } else {
      try {
        // 单文件直删，绝不 recursive。目录由调用方另行 pruneDeletedDirs 收空壳。
        rmSync(e.path)
        result.direct.push(e.name)
      } catch (err) {
        if (errorInfo(err)?.code === 'ENOENT') {
          result.gone.push(e.name)
          opts.onResult?.(e, 'gone')
          continue
        }
        result.failed.push({ name: e.name, why: String(errorInfo(err)?.message || err) })
        opts.onResult?.(e, 'failed')
        continue
      }
    }
    // 走到这里 st 非 null，确实删成功：计数从实际结果汇总。
    result.removed += 1
    result.bytes += bytes
    opts.onResult?.(e, 'removed')
  }
  return result
}

/** 同一份处置回执供路由与 CLI 使用。原有 removed/items/files 字段保留各自入口的契约。 */
interface ReceiptItem {kind?:string; name:string; why?:string; scope?:string; keptKind?:string}
interface ReceiptFacts {skipped?:ReceiptItem[];emptyRemoved?:unknown[];keptReasons?:ReceiptItem[];keptFiles?:string[];bytes?:number;directFiles?:number;recycledFiles?:number;direct?:unknown[];recycled?:unknown[];failed?:unknown[];overflow?:unknown;skippedOverflow?:unknown;remainingOverLimit?:number;protectedBytes?:number;protectedSources?:unknown;protectedBatchBytes?:number;protectedNames?:unknown}
export function cleanupReceipt(result:ReceiptFacts, { removedFiles, removedItems = null, needRepreview = false }: {removedFiles?:number; removedItems?:number|null;needRepreview?:boolean} = {}) {
  const skipped = Array.isArray(result.skipped) ? result.skipped : []
  const changed = skipped.filter((item) => item.kind === 'changed')
  // 空确认清单是操作状态，不是磁盘上的一个空目录；skipped 仍保留原有状态说明。
  const empty = skipped.filter((item) => item.kind === 'empty' && item.scope !== 'confirmation')
  const emptyRemoved = Array.isArray(result.emptyRemoved) ? result.emptyRemoved : []
  const retained = skipped.filter((item) => !['changed', 'empty', 'overflow'].includes(item.kind ?? ''))
  const named = new Set(retained.map((item) => item.name))
  // keptReasons 是 cache-own 给出的「为什么留下」（kind=source / credential / ledger / extra）。
  //   有原因就用原因，没有才落回笼统的「未纳入本次处置」——不能反过来让四种原因共用一句谎。
  const reasons = new Map((Array.isArray(result.keptReasons) ? result.keptReasons : [])
    .filter((item) => item && typeof item.name === 'string' && typeof item.why === 'string')
    .map((item) => [item.name, { kind: item.kind || 'extra', why: item.why }]))
  for (const name of result.keptFiles || []) {
    if (named.has(name)) continue
    const reason = reasons.get(name)
    retained.push({ kind: 'kept', name, why: reason?.why || '未纳入本次处置', keptKind: reason?.kind || 'extra' })
  }
  return {
    removedFiles, removedItems, bytes: result.bytes || 0,
    directFiles: result.directFiles ?? result.direct?.length ?? 0,
    recycledFiles: result.recycledFiles ?? result.recycled?.length ?? 0,
    changed, empty, emptyRemoved, retained, failed: result.failed || [], overflow: result.overflow || result.skippedOverflow || { count: 0, bytes: 0 },
    needRepreview: needRepreview || changed.length > 0,
    ...(Number.isFinite(result.remainingOverLimit) ? {
      remainingOverLimit: result.remainingOverLimit,
      protectedSources: { bytes: result.protectedBytes, members: result.protectedSources },
      protectedBatches: { bytes: result.protectedBatchBytes, members: result.protectedNames },
    } : {}),
  }
}

/**
 * 把一个已判定归属的目录机械展开成 {files, dirs}：symlink 跳过、文件按路径收集、
 * 所有子目录（含自身）按深度入 dirs 供删完自底向上收空壳。
 * 这里不做归属判断——过滤由调用方用凭证完成（provableNamesIn / hasPositiveProof）。
 */
export function expandDir(dir: string) {
  const files: string[] = []
  const dirs: string[] = []
  const walk = (d: string):void => {
    let list
    try { list = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of list) {
      const p = join(d, e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) { dirs.push(p); walk(p) }
      else files.push(p)
    }
  }
  dirs.push(dir)
  walk(dir)
  // 深目录在前，prune 时先收内层
  dirs.sort((a, b) => b.split(/[\\/]/).length - a.split(/[\\/]/).length)
  return { files, dirs }
}

/**
 * 删完文件后，自底向上尝试收空目录。非空就跳过，不报错、不递归删非空目录。
 * 返回的 collected 供回执；调用方决定要不要把它算进自己的 plan/receipt。
 */
export function pruneDeletedDirs(dirs: readonly string[]) {
  const collected: string[] = []
  const kept: string[] = []
  for (const d of (Array.isArray(dirs) ? dirs : [])) {
    try {
      if (readdirSync(d).length === 0) { rmdirSync(d); collected.push(d) }
      else kept.push(d)
    } catch { kept.push(d) }
  }
  return { collected, kept }
}

