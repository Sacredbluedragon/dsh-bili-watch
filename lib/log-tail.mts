/// <reference path="./diagnostic-node.d.ts" />
/**
 * 有界日志尾部：追加一行后若超过上限，只保留最近的完整行（不建归档、不改调用方格式）。
 *
 * E05-F02（K4）：download.log 由宿主（index.js）和 fetch-deps 脚本共同追加；
 * 两边都走这里，保证单一阈值和“按行首对齐”的截尾语义。写入失败不影响调用方主流程。
 */
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs'

export const LOG_TAIL_MAX_BYTES = 256 * 1024
export const LOG_TAIL_KEEP_BYTES = 128 * 1024

/**
 * @param {string} file 日志路径
 * @param {string} line 一行日志（无换行也可，自动补一个 LF）
 * @param {{maxBytes?: number, keepBytes?: number}} [opts]
 * @returns {{trimmed: boolean, size: number, error?: string}}
 */
export function appendBoundedLog(file: string, line: unknown, opts: {maxBytes?: number; keepBytes?: number} = {}): {trimmed: boolean; size: number; error?: string} {
  const maxBytes = Math.max(16, Number(opts.maxBytes) || LOG_TAIL_MAX_BYTES)
  const keepBytes = Math.max(1, Math.min(maxBytes, Number(opts.keepBytes) || Math.floor(maxBytes / 2)))
  try {
    const text = String(line ?? '')
    appendFileSync(file, text.endsWith('\n') ? text : text + '\n', 'utf8')
    const st = statSync(file)
    if (st.size <= maxBytes) return { trimmed: false, size: st.size }
    const buf = readFileSync(file)
    let start = Math.max(0, buf.length - keepBytes)
    if (start > 0) {
      const nl = buf.indexOf(0x0a, start)
      if (nl < 0 || nl === buf.length - 1) {
        // 窗口内不足两条完整行（最后一行超长）：从上一行行首起，至少留一条完整诊断。
        const prev = buf.lastIndexOf(0x0a, Math.max(0, buf.length - 2))
        start = prev >= 0 ? prev + 1 : 0
        if (buf.length - start > maxBytes) start = buf.length - maxBytes
      } else {
        start = nl + 1
      }
    }
    const tail = buf.subarray(start)
    writeFileSync(file, tail)
    return { trimmed: true, size: tail.length }
  } catch (e) {
    return { trimmed: false, size: 0, error: String((e as {message?: unknown} | null | undefined)?.message || e) }
  }
}
