/**
 * lib/media.mjs —— 外部进程层：调 ffmpeg 的两个原语
 *
 * 2026-10-31。依赖链：
 *   cli-io → api → media → asr-ocr → text-out → 15 个 commands → 剩薄分发
 * media 这一片最终要装的是 downloadTo / cachedMp4 / sceneTimes / peekFrames / grabFrames；
 * 先把「怎么起一个外部进程、怎么找 ffmpeg」这两件最底层的事搬出来，因为上面五个全靠它们。
 *
 * 为什么先搬这两个、并且先补断言：`ffExec` 的第三参数**两种形状都收**（数字=超时 / 对象=options），
 *   这是 N-04 批量替换时留下的兼容口。它坏掉的样子不是报错，是**静默错**：
 *   只按数字处理 → 调用方传的 encoding 丢了 → sceneTimes 拿到 Buffer → matchAll 抛错被 catch 成 []
 *   → 「场景检测永远没结果」，不红、不报、只是空。所以断言必须打在真实进程上，不能只断源码里有这行。
 *
 * 规矩（与 lib 其他文件一致）：
 *   1. 不打印任何东西——用户看到的那句「ffmpeg 失败：…」由调用方 say/warn，lib 只负责抛。
 *   2. 不 import tools/ 下的模块。
 *   3. 只有入口才知道的东西走参数：`findFfmpeg(arg, extra)` 的 extra 是候选列表
 *      （环境变量 BILI_WATCH_FFMPEG、deps 目录、--ffmpeg 由谁先谁后，是入口的知识）。
 */

// C227-B：子进程调用收敛到 lib/exec.mjs（别名不同名，守卫按小写子串扫不到这里）。
/// <reference path="./media-node.d.ts" />
import { runExecFileSync, type ExecOptions } from './exec.mjs'
import type { Candidate, ProbeAttempt } from './ffmpeg-policy.mjs'
import type { FrameManifest } from './frames.mjs'
import type { SceneResult, SceneStats } from './scene-hsv.mjs'
import process from 'node:process'

type SceneMethod = 'auto' | 'hsv' | 'scdet'
type SceneOptions = {method?:SceneMethod;onFallback?:((why:string)=>void)|null;hsv?:((file:string,bin:string,th:number)=>SceneResult)|null;onStats?:((stats:SceneStats)=>void)|null;chunkSec?:number}
type DownloadOptions = {headers?:Record<string,string>;maxBytes?:number;onNetError?:(error:unknown,url:string)=>unknown;timeoutMs?:number;partOf?:(dest:string)=>string}
type FallbackInfo = {used:string;preferred:string[];usedSource:string;attempts:(ProbeAttempt & {text:string})[]}
const errorFields = (e:unknown): {stderr?:unknown;message?:unknown;code?:unknown} => typeof e==='object' && e!==null ? e : {}
import {
  FFMPEG_SOURCES, PROBE_STATUS, classifyProbeFailure, pickExecutableSync, statusText,
} from './ffmpeg-policy.mjs'
import { existsSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'

import { sourceMp4, framesBatchComplete } from './frames.mjs'
import { sameSampling } from './frame-sampling.mjs'
import { hsvSceneTimes } from './scene-hsv.mjs'

/**
 * N-04（2026-10-29）：ffmpeg 调用统一走这里。
 * 以前抽帧那几处是 stdio:'ignore'——ffmpeg 失败时 stdout/stderr 全丢，用户只看到「抽帧失败」或空错误，
 * 分不清是源流坏了、参数不对还是磁盘满。现在把 stderr 尾部三行拼进 Error。
 *
 * 第三参数**两种都收**（这条必须保留）：
 *   · 数字 = 超时毫秒（抽帧那几处就这么传）
 *   · 对象 = 原样透传给 execFileSync 的 options
 * 为什么：N-04 是把 7 处 execFileSync 批量换成 ffExec 的，其中 4 处第三参数本来就是
 *   options 对象（sceneTimes / 取音轨 ×2 / fetchGenericMeta）。只按数字处理会把
 *   encoding、maxBuffer、调用方指定的 stdio 全部丢掉——后果不是报错而是**静默错**：
 *   sceneTimes 拿到 Buffer 后 matchAll 抛错被 catch 成 []（场景检测永远没结果）、
 *   fetchGenericMeta 的 16 MB maxBuffer 退回默认 1 MB（大 JSON 直接 ENOBUFS）。
 */
export function ffExec(bin:string,args:string[],timeoutOrOpts?:number|ExecOptions):string|Uint8Array|null {
  const isOpts = timeoutOrOpts && typeof timeoutOrOpts === 'object'
  const opts = isOpts ? { ...timeoutOrOpts } : { timeout: timeoutOrOpts || 0, encoding: 'utf8' }
  if (!opts.stdio) opts.stdio = ['ignore', 'pipe', 'pipe']
  try {
    return runExecFileSync(bin, args, opts)
  } catch (e) {
    const fields = errorFields(e)
    const tail = String(fields.stderr || '')
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(-3)
      .join(' / ')
    const err = new Error('ffmpeg 失败：' + (tail || String(fields.message || e)).slice(0, 300))
    Object.assign(err, {code: fields.code})
    throw err
  }
}

/**
 * 找 ffmpeg：按 arg（--ffmpeg）→ extra（环境变量 / deps 目录）→ PATH 里的 'ffmpeg' 依次试。
 * 判据是**能跑通 `-version`**，不是「文件存在」——存在但跑不起来的路径（少了 dll、权限不对）
 * 如果被当成可用，后面每一次抽帧都会失败，而且错在抽帧那一层，不在探测这一层。
 * 顺带把「探测」和「使用」绑成同一个二进制：探测过的路径就是返回的路径。
 *
 * 第三参数 probeArgs 是「拿什么命令判它活着」。ffmpeg 的事实是 `-version`，所以默认值就是它；
 * 摆成参数是因为**这条判据要能被断言**，而跑断言的机器上一定有 node、不一定有 ffmpeg
 * （node 不认 `-version`，rc=9；要拿它当被测二进制就必须换探测参数）。
 */
export function findFfmpeg(arg:string|null|undefined, extra:readonly (string|Candidate|null|undefined)[] = [], probeArgs = ['-version'], onFallback:((info:FallbackInfo)=>void)|null = null):string|null {
  // 旧签名适配层：selection / probe / 失败分类统一走 lib/ffmpeg-policy.mjs。
  // 新入口请直接用 selectFfmpegSync/selectFfmpegAsync（带明确 source），不要再用 extra。
  const candidates:Candidate[] = []
  if (arg) candidates.push({ bin: arg, source: FFMPEG_SOURCES.EXPLICIT })
  for (const item of extra || []) {
    if (!item) continue
    candidates.push(typeof item === 'string' ? { bin: item, source: FFMPEG_SOURCES.EXTRA } : item)
  }
  candidates.push({ bin: 'ffmpeg', source: FFMPEG_SOURCES.PATH })
  const result = pickExecutableSync(candidates, (candidate) => {
    try {
      runExecFileSync(candidate.bin, probeArgs, { stdio: 'ignore', timeout: 300000 })
      return PROBE_STATUS.OK
    } catch (e) {
      return classifyProbeFailure(e)
    }
  })
  if (!result.ok) return null
  // B6：首选候选失效、次选才跑通时，必须把「用的不是你指定的那份」说出来。
  //   静默回落会让调用方以为装的是自己那份。lib 不打印，交给入口决定怎么告知用户。
  if (result.fallback && typeof onFallback === 'function') {
    const from = result.fallback.from
    onFallback({
      used: result.fallback.used.bin,
      preferred: from.map((a) => a.bin),
      usedSource: result.fallback.used.source,
      attempts: result.attempts.map((a) => ({ ...a, text: statusText(a.status) })),
    })
  }
  return result.selected.bin
}

// ── 抽帧/下载的原语（原 look.mjs 420/433/648/639/591/551/560 行）──────
// 这一批全是「纯逻辑 + 文件/网络」的东西，没有任何一处要打印，也没有一处需要知道
// 「缓存根在哪、上限多少、UA 是什么」——那三样各自走参数，入口保持不变。

/**
 * 画面变化点检测：空跑一次 ffmpeg，抓 pts_time。
 * B8：返回 { times, ok, why }，不再只给一个数组 —— 原来「扫过了、零切点」和
 *   「ffmpeg 根本没跑起来」都是 []，调用方一律静默回落等间隔，人和 AI 都看不出差别。
 *   ok=false 且 times=[] = 扫描失败；ok=true 且 times=[] = 扫过了、确实没有变化点。
 * 不抛——这是探测，不是主流程。why 只带错误码，不带原始异常消息（可能含本机路径）。
 * 注意 ffExec 的第三参数必须是**对象**：这里要 encoding:'utf8' 与 16 MB maxBuffer，
 *   只按数字处理会让它拿到 Buffer → matchAll 抛错被这里的 catch 吃掉 → 恒返回空。
 */
// C225 之前的旧实现，逐字搬进这里：method='scdet' 与 auto 回落都走它，行为不许变。
function scdetTimes(file:string, th:number, bin:string):SceneResult {
  try {
    const out = ffExec(bin, ['-hide_banner', '-threads', '2', '-i', file, '-vf',
      `select='gt(scene,${th})',metadata=print:file=-`, '-an', '-f', 'null', '-'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 })
    if (typeof out !== "string") throw Error("ffmpeg 输出不是文本")
    const ts = [...out.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Number(m[1]!))
    return { times: [...new Set(ts)].filter((t) => t > 0.2), ok: true, why: '' }
  } catch (e) {
    const code = errorFields(e).code ? `（${String(errorFields(e).code)}）` : ''
    return { times: [], ok: false, why: `ffmpeg 场景检测失败${code}` }
  }
}

/**
 * 场景切点。第四参是 C225 加的，不传时默认 auto：
 *   · 'auto'  = HSV 网格分优先；只有 HSV **扫描失败**（ok:false）才回落 scdet，并经 onFallback 通知调用方打 ⚠
 *               ——「扫过了、确实零切点」是 ok:true + times:[]，不回落，否则会被旧路覆盖。
 *   · 'hsv'   = 强制新路，失败就失败，不回落
 *   · 'scdet' = 强制旧路，返回形状与语义跟 C225 之前完全一样
 * hsv 注入口只为判据准备（把新路打坏，验 auto 真的会回落），运行时不用传。
 */
export function sceneTimes(file:string, th:number, bin:string, opts:SceneOptions = {}):SceneResult {
  const { method = 'auto', onFallback = null, hsv = null, onStats = null, chunkSec } = opts
  if (method === 'scdet') return scdetTimes(file, th, bin)
  const runHsv = hsv || ((f, b, t) => hsvSceneTimes(f, b, {
    run: (x, args, o) => ffExec(x, args, o), th: t, onStats, ...(chunkSec===undefined?{}:{chunkSec}),
  }))
  const h = runHsv(file, bin, th)
  if (method === 'hsv' || h.ok) {
    return { times: Array.isArray(h.times) ? h.times : [], ok: Boolean(h.ok), why: h.why || '' }
  }
  if (typeof onFallback === 'function') onFallback(h.why || 'HSV 网格分失败')
  return scdetTimes(file, th, bin)
}

export const pickEvenly = <T,>(list:readonly T[], n:number): (T|undefined)[] =>
  n <= 1 ? [list[0]] : Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))])

/**
 * 本次下载的临时件路径，带 pid 唯一化（v3 共享源必需）。
 *   同 P 多个 tag 批次共享一份 source.mp4；即便有 P 级 source 锁兜底，临时件也按进程隔离，
 *   避免两个进程互写同一个 .part、后 rename 者 ENOENT。成功时 rename 走它；
 *   rename 失败（如 Windows 上目标正被读）时 downloadTo 只清自己这份 .part，不留残件。
 *   面板 fetch-deps 的进度 .part（ffmpeg.exe.part）走另一条路（.download-part.json），与此无关。
 */
export const partPathOf = (dest:string) => `${dest}.part.${process.pid}`

/**
 * 下载先写 .part 再原子改名：中断/并发都不会留下「看起来像完整的半截文件」。
 *
 * 入口知识三样走参数（lib 不读配置、不带 UA）：
 *   headers   调用方给的请求头（UA / Referer / Cookie 全是入口的事）
 *   maxBytes  体积上限（来自 tuning().downloadMaxMB）——**上限与文案必须同一个来源**：
 *             原来文案里写死「512 MB」，用户把上限改成 100 MB 后报错仍说 512 MB，
 *             人会以为设置没生效。这里由 maxBytes 算出 capLabel，改配置文案跟着变。
 *   onNetError 网络层错误翻译（lib/bili-api 的 friendlyNetError），保持错误链不变。
 */
export async function downloadTo(url:string, dest:string, { headers = {}, maxBytes = 512 * 1024 * 1024, onNetError = (e:unknown) => e, timeoutMs = 120000, partOf = partPathOf }:DownloadOptions = {}):Promise<void> {
  const part = partOf(dest)
  const mb = 1024 * 1024
  const capLabel = maxBytes % mb === 0 ? `${maxBytes / mb} MB` : `${maxBytes} B`
  let r:Response
  try {
    r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
  } catch (e) {
    throw onNetError(e, url)
  }
  // Before the pipeline owns the body, cancel it on every rejection (including wx failure).
  let file:Awaited<ReturnType<typeof open>>
  try {
    if (!r.ok) throw new Error(`下载失败 HTTP ${r.status}`)
    // B13：风控会返 HTTP 200 + 登录页/验证页 HTML，content-length 也像模像样——按类型拦，别把网页存成 mp4
    const ct = String(r.headers.get('content-type') || '').toLowerCase()
    if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
      throw new Error(`触发风控：返回的不是视频流而是「${ct || '未知类型'}」，多半被 B 站拦成网页/验证页`)
    }
    const len = Number(r.headers.get('content-length') || 0)
    if (len > maxBytes) throw new Error(`下载太大（Content-Length ${len} B，上限 ${capLabel}）`)
    if (!r.body) throw new Error(`下载内容太小（0 B），多半被拒`)
    file = await open(part, 'wx')
  } catch (e) {
    await r.body?.cancel().catch(() => {})
    throw e
  }
  let received = 0
  try {
    await pipeline(r.body, async function* bounded(source:AsyncIterable<Uint8Array>) {
      for await (const chunk of source) {
        received += chunk.byteLength
        if (received > maxBytes) continue
        yield chunk
      }
    }, file.createWriteStream())
    if (received > maxBytes) throw new Error(`下载太大（${received} B，上限 ${capLabel}）`)
    if (received < 1024) throw new Error(`下载内容太小（${received} B），多半被拒`)
    renameSync(part, dest)
  } catch (e) {
    await file.close().catch(() => {})
    try { unlinkSync(part) } catch {}
    throw e
  }
}

/**
 * 便宜的预判：从缓存里找本 P 已经下过的 mp4。
 * v3 新布局：源视频每 P 一份、落 `<bvDir>/frames/pN/source.mp4`，不再按 tag 各存一份。
 * bvDir 由调用方给（lib/cache-path.mjs 的 bvDirOf，只读），lib 不读环境变量。
 * 固定路径无需扫描；小于 1 KB 的不算（半截文件/占位）；不存在/读失败返回 null。
 */
export function cachedMp4(bvDir:string, bv:string, page = 1):string|null {
  const f = sourceMp4(bvDir, page)
  try {
    if (existsSync(f) && statSync(f).size > 1024) return f
  } catch {}
  return null
}

// These historical media exports remain available to callers and older fixtures.
export { autoStep, resolveStep } from './frame-sampling.mjs'

// Existing callers keep the media export; actual capture and preview share the sampling rule.
export { parseAtTimes } from './frame-sampling.mjs'

// Compatibility for capture callers; storage owns the batch directory spelling.
export { atDirTag } from './work-unit.mjs'

// P0（2026-10-30）：帧缓存是否可复用。抽成顶层函数是为了能被 verify.mjs 真跑（造 manifest 喂进去看结果），
//   而不是 grep 字符串——①② 能在几十条用例全过下溜进来，根因就是断言没牙。
//   at 模式下 step/scene 恒定，唯一能区分两次请求的就是 times；非 at 模式 atTimes=null，
//   老 manifest（没 times 字段）也要照样命中，不然升级后所有老缓存都白抽。
export function framesCacheHit(m0:FrameManifest|null|undefined, safeStep:number, scene:boolean, atTimes:readonly number[]|null, jpgNames:readonly string[], expectedFrames:number|null = null, nameFilter:((name:string,want:number)=>boolean)|null = null, pointNames:readonly string[]|null = null):boolean {
  if (!m0?.ok) return false
  if (!sameSampling(m0, safeStep, scene, atTimes, pointNames, jpgNames)) return false
  // 批0（2026-12-09）：原来只看 nJpg>0，残批（缺帧/多帧/清单成员丢失）也当完整批命中。
  //   现在批次成员完整性统一交给 framesBatchComplete——它认 manifest.files 逐个成员、
  //   认可信 frames 数值，两者都不足就未命中。第六参 expectedFrames 供固定预期帧入口用。
  //   第七参 nameFilter（2026-12-09 续修）透传给批次判据：数量口径要先按生产者命名筛，
  //   否则 2 真帧 + 1 张无关图也能凑够 frames 数。生产路径必须传，缺省只为兼容老夹具。
  return framesBatchComplete(m0, jpgNames, expectedFrames, nameFilter)
}
