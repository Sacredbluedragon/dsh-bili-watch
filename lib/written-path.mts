import { rawFlagValue, isListExportCommand, type ListExportCommand } from './output-contract.mjs'

// 每个宿主子进程单独持有一份；不以路径相似、诊断文案、已有文件作本次写入证据。
// legacy 可继续解析未迁移的出口；本协议只认一次、只认请求原样拼出的目标。
const CHANNEL = 'biliWatchExport' as const
export type BVTextExportCommand = 'sub'|'text'|'ocr'
export type ExportCommand = ListExportCommand|'local'|BVTextExportCommand
// v1 field names and their expected values are specified here once, on both ends.
export function writtenNotice(command: ExportCommand, path: string) {
  return { [CHANNEL]: { v: 1 as const, command, path } }
}
// A successful empty subtitle read does not authorize an export. Use a new, disjoint
// version on the same private receipt channel, bound to the requested target.
export function emptySubtitleNotice(path: string) {
  return { [CHANNEL]: { v: 2 as const, command: 'sub' as const, path, outcome: 'subtitle-track-empty' as const } }
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}
export function explicitListExport(args: readonly string[]) {
  const command = args[0]
  if (!isListExportCommand(command)) return null
  const target = String(rawFlagValue(args, 'out') ?? '').trim()
  return writeReceipt(command, target)
}
function writeReceipt(command: ExportCommand, target: string) {
  const expected = writtenNotice(command, target)[CHANNEL]
  // undefined until completion; null when completion did not establish success.
  let final: string | null | undefined
  let status: 'none' | 'matched' | 'empty' | 'invalid' = 'none'
  return {
    target,
    receive(message: unknown) {
      if (final !== undefined || !record(message) || !Object.hasOwn(message, CHANNEL)) return
      const event = message[CHANNEL]
      if (status !== 'none' || !target || !record(event)) { status = 'invalid'; return }
      if (Object.entries(expected).every(([key, value]) => Object.hasOwn(event, key) && event[key] === value)
          && !Object.hasOwn(event,'outcome')) status = 'matched'
      else if (command === 'sub' && Object.keys(event).length === 4
          && Object.entries(emptySubtitleNotice(target)[CHANNEL]).every(([key,value])=>Object.hasOwn(event,key)&&event[key]===value)) status = 'empty'
      else status = 'invalid'
    },
    finish(exitCode: number | null): string | null {
      if (final === undefined) final = exitCode === 0 && status === 'matched' ? target : null
      return final
    },
    confirmed(): string | null { return status === 'matched' ? target : null },
    emptyConfirmed(exitCode: number | null): boolean { return exitCode === 0 && status === 'empty' },
  }
}

export function isBVTextExportCommand(cmd:unknown):cmd is BVTextExportCommand {
  return cmd==='sub'||cmd==='text'||cmd==='ocr'
}
// The existing private source-unit message disambiguates BV text from the
// generic text command. Do not expand generic ASR or other output formats here.
export function explicitBVTextExport(args:readonly string[],toAbsolute:(p:string)=>string) {
  const command=args[0]
  if (!isBVTextExportCommand(command)) return null
  const out=rawFlagValue(args,'out')?.trim()
  return out ? writeReceipt(command,toAbsolute(out)) : null
}
// local 的写入端使用绝对目标；list 仍匹配调用原样提供的目标。
export function explicitLocalExport(args: readonly string[], toAbsolute: (path: string) => string) {
  if (args[0] !== 'local') return null
  const out = rawFlagValue(args, 'out')?.trim()
  return out ? writeReceipt('local', toAbsolute(out)) : null
}

// 失败时这些只是 CLI 自己的人读文件提示，可能是失败诊断，也可能是未完成的成功输出。
// 只中和呈现语气，保留剩余诊断原文；不提取路径、不据此确认写入、不用它建立权限。
export function describeUnconfirmedExport(err: unknown) {
  return String(err ?? '').replace(/^[ \t]*✓[ \t]*已写入[ \t]+/gm,
    'CLI 文件提示（导出未确认成功；可能仅为失败诊断）：')
}

// E6：从 CLI 的 stderr「✓ 已写入 <path>（注记）」里取出干净的落盘路径。
// 原来 index.js 用 /✓\s*已写入\s*(.+)/ 直接取到行尾，把 CLI 的全角括号注记
//   （source=text / N 条，官方时间戳 …）一起吞进路径，模型拿去 read 必然失败。
//
// 只剥**已知形态的尾部注记**，不按「第一个全角左括号」切：文件名里可能带全角括号，
// 半角 () 更是常见（fix (1).json）。宁可少剥一种注记，也不能把路径截断。
// 单独成模块是为了让 verify 直接 import 真跑，不靠复刻正则自证。
export function extractWrittenPath(err: unknown) {
  const m = String(err == null ? '' : err).match(/✓\s*已写入\s*([^\r\n]+)/)
  if (!m) return null
  const raw = m[1]!.trim()
  const path = raw
    .replace(/（(?:source=[^（）]*|\d+\s*(?:条|行)[^（）]*)）\s*$/, '')
    .trim()
  return path || null
}
