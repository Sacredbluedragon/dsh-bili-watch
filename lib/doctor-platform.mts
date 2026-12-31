/// <reference path="./platform-node.d.ts" />
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync, statfsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { resolveDepsDir, depsLockFile } from './plugin-paths.mjs'
import { depsLockVerdict } from './deps-lock.mjs'
import { isWin } from './platform.mjs'
import { ffmpegCandidates, ffprobeCandidates, sourceText, statusText, classifyProbeFailure, PROBE_STATUS } from './ffmpeg-policy.mjs'
import { credPaths, readCred, runtimeCredPick } from './cred.mjs'
import { previewCacheDir } from './cache-path.mjs'
import { isSpecialRootName } from './special-root.mjs'
import { inspectModelHomes, MODEL_MIN_BYTES } from './model-integrity.mjs'
import { pyEnvPlan, resolveProjRoot, ASR_IMPORT_CODE, pythonEnvReadiness } from './py-env-plan.mjs'
import { discover, legacyHome } from './legacy-cache.mjs'
export { accessSync, constants, existsSync, readFileSync, statfsSync, basename, join, homedir, resolveDepsDir, depsLockFile, depsLockVerdict, isWin, ffmpegCandidates, ffprobeCandidates, sourceText, statusText, classifyProbeFailure, PROBE_STATUS, credPaths, readCred, runtimeCredPick, previewCacheDir, isSpecialRootName, inspectModelHomes, MODEL_MIN_BYTES, pyEnvPlan, resolveProjRoot, ASR_IMPORT_CODE, pythonEnvReadiness, discover, legacyHome }
export type Env = Record<string,string|undefined>
export type Choice = import('./ffmpeg-policy.mjs').Candidate
export type Plan = ReturnType<typeof pyEnvPlan>
declare const process: {env:Env;cwd():string}
declare const TextDecoder: new (encoding:string, options:{fatal:boolean})=>{decode(bytes:Uint8Array):string}
declare const TextEncoder: new ()=>{encode(text:string):Uint8Array}
export const defaults = () => ({ env: process.env, root: process.cwd() })
export function ageDaysOf(path:string, value:Record<string,unknown>|null|undefined) {
  const t = value?.updatedAt || statSync(path).mtime.toISOString()
  const ms = new Date(t as string|number).getTime()
  return Number.isFinite(ms) ? Math.max(0, Math.floor((Date.now() - ms) / 86400000)) : null
}



/** 纯算目录字节数（只读递归，不建目录不联网）；读不出来按 0 计。 */
export function dirBytes(dir:string) {
  let bytes = 0
  const walk = (d:string) => {
    let list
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

/** .venv-asr 的 site-packages 里有没有 nvidia 运行库目录；Windows / POSIX 两种布局都探。 */
export function venvNvidiaPresent(venvRoot:string) {
  if (existsSync(join(venvRoot, 'Lib', 'site-packages', 'nvidia'))) return true
  const libDir = join(venvRoot, 'lib')
  let entries = []
  try { entries = readdirSync(libDir, { withFileTypes: true }) } catch { return false }
  return entries.some((e) => e.isDirectory() && existsSync(join(libDir, e.name, 'site-packages', 'nvidia')))
}

const LINE_DECODER = new TextDecoder('utf8', { fatal: false })
/** 按 UTF-8 字节安全截断：超 maxBytes 先回退到完整字符边界，不切半个汉字；省略号占 3 字节，预算里先留出来。 */
export function truncateLine(line:string, maxBytes = 200) {
  const bytes = new TextEncoder().encode(line)
  if (bytes.length <= maxBytes) return line
  const ellipsisBytes = new TextEncoder().encode('…')
  let cut = maxBytes - ellipsisBytes.length
  while (cut > 0 && ((bytes[cut] ?? 0) & 0xC0) === 0x80) cut--
  return LINE_DECODER.decode(bytes.subarray(0, cut)) + '…'
}

