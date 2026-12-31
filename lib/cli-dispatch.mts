/// <reference path="./diagnostic-node.d.ts" />
import { mkdirSync, writeFileSync, statSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { COMMANDS, KNOWN_FLAG_NAMES, checkFlagValues, normalizeOrder, unacceptedFlags, unsupportedDryRun, unsupportedKeepSource, nearFlagHit, unsupportedNearFlag, unsupportedPreviewReject, type CommandName, type SearchOrder } from './params.mjs'
import { cliTarget, resolveSource } from './source-input.mjs'
import { selectedPage } from './video-page.mjs'
import { supportsGenericCommand } from './generic-media.mjs'
import { evaluateOutputPlan, ruleRouteOf, helpFormatSection, helpOutSection, usageSuffix, ocrJsonTarget } from './output-contract.mjs'
import { singleFileOutHint, pictureOutExtHint } from './default-out.mjs'
import { guardExportBoundary, checkOutDir } from './export-boundary.mjs'
import { commentCountHelp, resolveCommentCount, listLimitUsage, resolveListLimit, resolveSearchDays, searchDaysHelp } from './list-input.mjs'
import { DEFAULT_SHEET_GRID } from './sheet-plan.mjs'
import { runCommandJson } from './command-json.mjs'
import { collectSecretValues, sanitizeDiagObject, sanitizeStack, sanitizeTrackTail } from './diag.mjs'
import { logRun } from './runs.mjs'
import { HELD_EXIT } from './held-text.mjs'
import type {CleanPreparation} from './cli-clean-command.mjs'

type OptionalValue = string | undefined
type Delivery = { format:string; out:string }
type FrameBase = { step:number; p:number; ffmpeg:OptionalValue; format:string }
type Details = { result?: NonNullable<NonNullable<Parameters<typeof runCommandJson>[0]['opts']>['result']> }
type FrameOptions = FrameBase & Details & { outDir:string; fresh:boolean; ocr:boolean; scene:boolean; at:OptionalValue; costT0:number }
type SheetOptions = FrameBase & Details & { grid:OptionalValue; fresh:boolean; at:OptionalValue; cues:boolean; cred:OptionalValue; dryRun:boolean; dur:OptionalValue; out:string; tokenBudget:number }
type OcrOptions = FrameBase & Details & {out:string;costT0:number;structuredTarget?:string}
type SubstripOptions = FrameBase & Details & {fresh:boolean;out:string}
type GenericOptions = FrameBase & Delivery & {keepSource:boolean}
type TextOptions = FrameBase & Delivery & { fast:boolean; mark:boolean; verify:boolean; head:string; full:boolean; noTime:boolean }
interface Commands {
  cmdLogin(opts:{check:boolean;poll:boolean;key:OptionalValue}):unknown
  cmdDoctor(format:string):unknown
  cmdSearch(keyword:OptionalValue,opts:{limit:number;order:SearchOrder;days:number}):unknown
  cmdHot(opts:{limit:number}):unknown
  cmdPeek(bv:string,opts:{ffmpeg:OptionalValue;p:number;fresh:boolean}):unknown
  cmdView(bv:string,p:number):unknown
  cmdSub(bv:string,cred:OptionalValue,p:number,opts:Delivery&{head:string;full:boolean;noTime:boolean}):unknown
  cmdComments(bv:string,count:number,opts:Delivery):unknown
  cmdDanmaku(bv:string,p:number,opts:Delivery):unknown
  cmdAsr(bv:string,p:number,ffmpeg:OptionalValue):unknown
  cmdFrames(bv:string,opts:FrameOptions):unknown
  cmdSheet(bv:string,opts:SheetOptions):unknown
  cmdSubstrip(bv:string,opts:SubstripOptions):unknown
  cmdOcr(bv:string,opts:OcrOptions):unknown
  cmdText(bv:string,cred:OptionalValue,opts:TextOptions):unknown
  cmdLocal(path:OptionalValue,opts:Delivery&{step:number;ocr:boolean;frames:boolean;fresh:boolean;ffmpeg:OptionalValue}):unknown
  runGeneric(cmd:string,src:{type:'generic';url:string},opts:GenericOptions):unknown
  prepareClean():CleanPreparation
  cmdClean(plan:Extract<CleanPreparation,{ok:true}>):unknown
  viewOf(bv:string,p:number):ReturnType<NonNullable<Parameters<typeof runCommandJson>[0]['getVideo']>>
  tokenBudget():number
  publishOcr(target:string, document:string):void
}
type OutputPlan = ReturnType<typeof evaluateOutputPlan> & {failTarget:string}
interface CliInvocation {
  argv:string[]; cmd:string|undefined; pos:string[]
  opt(name:string):OptionalValue; flag(name:string):boolean
  error(...values:unknown[]):void; log(...values:unknown[]):void; warn(...values:unknown[]):void
  write(fd:1|2,text:string):unknown
  fail(why:string,ctx:{format:string;target?:string}):unknown
  exit(code:number):never; setExit(code:number):void; getExit():number|undefined
  onExit(fn:(code:number)=>void):void
  onCrash(event:'unhandledRejection'|'uncaughtException',fn:(e:unknown)=>void):void
  setPlan(plan:OutputPlan):void
  entryExists(path:string):boolean
  sourceTransport:Parameters<typeof resolveSource>[1]
  reportUnit(tag:string):void
  cacheWant():string|undefined; ensureCache():unknown; cacheRootForGuard():string
  resolveCacheDir(want:string|undefined):string; previewCacheDir(want:string|undefined):string
  defaultLogsRoot():string; runsFile():string; videoDir(bv:string):string
  hosted:boolean; version:string; diag:{url:string;status:number;body:string;at:string}; track:string[]
  commands:Commands
}
function field(error:unknown,name:string):unknown {
  return error!==null && typeof error==='object' && name in error ? (error as Record<string,unknown>)[name] : undefined
}
function commandAcceptsPage(cmd:string):boolean {
  return Object.hasOwn(COMMANDS,cmd) && (COMMANDS[cmd as CommandName].accepts as readonly string[]).includes('p')
}

const HELP = `用法:
  node look.mjs search <关键词> ${listLimitUsage('search')} [--order pubdate|click] [--days N]  搜视频（--days ${searchDaysHelp()}）
  node look.mjs hot ${listLimitUsage('hot')}              综合热门榜（B 站按热度排）
  node look.mjs doctor${usageSuffix('doctor')}         七项环境检查：ffmpeg / ffprobe / ASR / B 站凭证 / 缓存 / deps / 模型
                                               每项给一条可复制的修复命令；不联网、不改文件、不写缓存
                                               BILI_WATCH_FFPROBE=<路径> 显式指定 ffprobe 时只验这一份，跑不通就报 ✗
  node look.mjs peek <BV或链接>              先看标题/简介/热评 + 至多 5 帧，判断内容类型（仅 B 站）
  node look.mjs view <BV或链接或URL>         只看元数据与热评
  node look.mjs sub <BV或链接> [--cred 凭证路径]${usageSuffix('sub')}  字幕（仅 B 站）
  node look.mjs comments <BV或链接> [条数] [--full]${usageSuffix('comments')}  评论区（仅 B 站；顶层条数${commentCountHelp()}）
  node look.mjs danmaku <BV或链接>${usageSuffix('danmaku')}  弹幕热区（仅 B 站）
  node look.mjs asr <BV或链接或URL> [--ffmpeg 路径] [--asr-max 毫秒] [--head N] [--full]${usageSuffix('asr', 'generic') ? '（通用 URL' + usageSuffix('asr', 'generic') + '）' : ''}  本地转写（B 站或通用 URL 均可）
  node look.mjs frames <BV或链接或URL> [--step 2] [--ffmpeg 路径] [--fresh] [--ocr] [--scene] [--at 12:30]${usageSuffix('frames')}
                                         --scene：吸附画面变化点抽帧（默认关；仅 B 站）
                                         --at：只抽指定时刻（750 / 12:30 / 12:30-13:10，多个用逗号）；
                                                 小数秒四舍五入到秒（750.4→750，750.5→751），
                                                 取整后撞在一起只抽一次；区间按 --step 从起点递增，每点再各自取整
  node look.mjs sheet <BV或链接> [--grid ${DEFAULT_SHEET_GRID}] [--step 2] [--at 12:30,01:05:00] [--cues]${usageSuffix('sheet')}   N 帧拼一张图（默认 ${DEFAULT_SHEET_GRID}；仅 B 站）
                                         --at：仅抽取指定时刻的画面（与 frames 写法一致，--step 指定区间内的采样间隔）
                                         --cues：每格索引行下方附该时段的字幕台词（每格最多 2 行、每行 48 字符）。
                                                 折行按字符数算，不是显示宽度，中文一行看着会比英文宽；
                                                 按「本格时间点 → 下一格时间点」切，不是索引行的 [start,start+step)；
                                                 视频没有字幕轨时不添加该行，也不插入空行
                                         --dry-run：只出计划（时长 / 格子数 / 时间点 / 预计 token），不抽帧、不下载、不写图片或索引；
                                                    离线时可通过 --dur 传入秒数，用于计算时间点；不传则时长未知。
                                                    CLI 仍会初始化缓存并记日志，短链/AV 输入可能先联网解析
  node look.mjs substrip <BV或链接> [--step 7]${usageSuffix('substrip')}   底部字幕带竖拼一张图（仅 B 站）
                                         --dry-run：本命令没有预演（要先下载再抽帧），带上会被直接拒绝（rc=2），
                                                    不会「提示一句已忽略」之后照旧开工
  node look.mjs ocr <BV或链接> [--step 2]${usageSuffix('ocr')}   抽帧 + OCR 出文字（仅 B 站）
  node look.mjs text <BV或链接或URL> [--cred 凭证路径] [--step 2] [--fast] [--mark-seen] [--verify] [--head N] [--full]${usageSuffix('text')}
  node look.mjs local <文件路径> [--ocr] [--frames] [--step 2] [--fresh]${usageSuffix('local')}  本地视频/音频（先尝试转写；--frames 额外抽帧，--ocr 抽帧并 OCR；无只抽帧开关；不依赖 B 站；--fresh 忽略已有转写/抽帧缓存）
  node look.mjs login [--poll] [--check] [--key <二维码key>]  扫码登录，拿 AI 字幕用的本地凭证
  node look.mjs clean [--dry-run] [--all] [--permanent|--recycle] [--force-unknown] [--scope <范围>]   清理当前缓存目录
  --scope gen-xxx[/frames/<step>s] 或 BV号[/frames/pN[/批次名]]。同 BV 有多个目录时用 ./实际目录名 明确点选。
  --smart 是 --recycle 的兼容别名（旧脚本仍可用），等同移入回收站；删除方式只有「直删 / 回收站」两档
  --scope 默认只清有依据的产物。BV 点选可用 --scope-extra <缓存根相对路径> 逐项纳入自放或未证文件，也可在面板勾选。
  --all：清空当前专用缓存目录，包括你放进去的文件。保留目录本身、根标记和受保护的日志。
         默认永久删除，删除方式取自 cache-config.json。可先用 clean --all --dry-run 查看清单。
  --dry-run：clean 只列出这次会删除哪些条目、多少文件与多少字节，一个文件都不删；
             移除该参数后才会执行删除。尚不支持该参数的删除类命令会拒绝执行，不会忽略该参数
  --keep-source：通用 URL 的 frames / text / asr 用。下载的原视频 / 音轨默认用完即删
                 （异常或中断时由退出钩子清理）；仅显式指定该参数时保留在缓存目录
                 clean 不接受这个参数：加上会直接拒绝执行（rc=2），不会静默忽略后照删。
  --force-unknown：仅 clean 用。缓存目录中有条目无法读取时默认拒绝清理（会返回错误码）
                   确认要清才加它。对「真有抽帧/转写任务在跑」的活锁无效，那种一律拒绝。
  近似参数名：clean 上写出与它接受的参数只差一点的开关（如 --dryrun）会直接拒绝执行（rc=2），
                   不会只提示一句就照删；请写完整的参数名。

  多 P 视频加 --p N 指定第几个分P（优先于视频链接的 p；两者皆无时 P1）。
  --verify：仅 B 站 text：字幕可疑且 OCR 环境可用时抽 5 帧 OCR 核对画面（5 帧沿用 peek 缓存，不重下已有帧）；
            语速阈值可在设置中调整（默认 2–8.5 字/秒），关键词低命中只在语速异常时作补充；正常字幕不触碰画面。
            不加 --verify 只提示一句，不花抽帧时间。
  --key：仅 login --poll 用，直接用指定二维码 key 轮询（替代从 login-key.json 读）；
         单独 login --key X 不带 --poll 会被静默忽略。
  --check：login --check = 检查本地凭证是否还有效（不会重新登录）。
  --format（大小写不敏感，规范化为小写；以下由 lib/output-contract.mjs 的规则表派生，成功格式与失败回执能力以它为准）：
${helpFormatSection()}
  text 的 json 带时间轴口径（字幕 exact / 转写与 OCR 是估算）；md 带时间戳可跳回原片；sub 的 srt/md/txt 语义保持不变。
  comments 的 --head：仅宿主回复层（斜杠与工具）生效，CLI comments 不生效（不认 --head，已按整体预算裁剪）。
  comments 的 --full：宿主回复层（斜杠与工具）与命令行都展开每根楼中楼并放宽整体预算；宿主回复层同时提高回传上限，CLI 放宽到 20000。
  sheet --dry-run --format json 不抽帧、不写图片或索引（CLI 仍初始化缓存并记日志，短链/AV 可能先联网解析）。
  B 站目标可以直接贴分享链接，会自己提取 BV 号；短链 b23.tv/... 也会先按公共 DNS 展开成 BV 号。
  通用视频 URL（YouTube、X 等）需要 yt-dlp。执行 node scripts/fetch-deps.mjs ytdlp 安装到 deps/yt-dlp（Windows 为 deps\\yt-dlp.exe）；也可设置 BILI_WATCH_YTDLP 或加入系统 PATH
  参数分层：转写闸门 asrMaxSec(秒,默认1800)/抽帧上限 maxFrames(默认500)/ASR超时 asrTimeoutSec(秒,默认900)/
            ffmpeg超时 ffmpegTimeoutSec(秒,默认300)/命令超时 cmdTimeoutSec(秒,默认180)，写 deps/deps-config.json
            或面板「常规」「高级设置」；--asr-max <毫秒> 仅覆盖 B 站 text/asr 的本地转写闸门（flag > config > 默认）；通用 URL 与 local 不应用。
  配置文件项：sheetTokenBudget（默认 12000，范围 100–200000；仅 deps/deps-config.json，面板不显示、无 CLI flag）；
            sheet 预计 token 超过预算只打一行提示（仅预警），不阻断、不改退出码。
  通用 URL 的 frames 不接受 --out（--out 仅支持 B 站 frames；通用 URL 请保留缓存 --keep-source 或另行导出）。
  --out（以下由 lib/output-contract.mjs 的规则表派生）：
${helpOutSection()}
  --out 默认落点：不传 --out 时读 deps-config.json 的 defaultOut（也可设 BILI_WATCH_OUT），
         未配置时使用缓存目录；显式 --out 优先，父目录不存在时自动创建，系统目录一律拒绝。
         sheet / substrip 的产物是图片，只能在开工前按图片后缀白名单拒绝（不能等 ffmpeg 失败后再碰你点名的文件）；
         frames 的 --out 收的是输出目录，与 stdout 的 --format 相互独立；通用 URL 的 frames 拒收 --out。
  --no-time：text/sub 默认输出带 [mm:ss] 逐句时间码，加这个退回纯文本（不带时间戳）。
  --quiet：把过程说明（进度、[track] 行）改走 stderr，stdout 只留正文，方便管道和 jq。
            面板与工具层调用时会自动启用该参数；手动执行时通常无需使用
  --at <时刻>：frames 精看某一刻，支持三种写法——750（秒）、12:30（分:秒）、12:30-13:10（区间）。
  画面索引：frames --at / sheet / peek 的输出带一行索引，格式 r1c1 00:00-00:05 @00:02
            = 第 1 行第 1 列 / 这一格覆盖视频 0-5 秒 / 实际取的是第 2 秒那一帧。
`

export async function runCli(io:CliInvocation):Promise<void> {
  const {argv,pos,opt,flag,commands,warn}=io
  const cmd=io.cmd ?? ''
  const knownSecrets=collectSecretValues(argv)
  // C07：入口求值一次输出计划。源路由用无副作用的纯分类先确定（不联网）；
  //   之后的告警、校验、分派参数与失败出口都消费这同一个对象。
  // 只取已声明的位置参数角色，不用宿主可见性来决定 CLI 命令。
  // 搜索词与本地路径是原文，不是待解析的视频。无目标命令收到了意外位置参数时，
  // 保留旧源拒绝优先级，尤其不能把此前会拒绝的 clean 错参变成一次真正的清理。
  const targetIntent = cliTarget(cmd, pos[1])
  const { route: _sourceRoutePreview, missingTarget } = targetIntent
  const OUT_PLAN = {...evaluateOutputPlan({ cmd, route: ruleRouteOf(cmd, _sourceRoutePreview), argv }), failTarget: ''}
    io.setPlan(OUT_PLAN)

  // substrip 没有预演，收到 --dry-run 必须在**任何联网动作之前**拒绝。
  //   原来的位置不够早 —— `--dry-run` 只落进 unacceptedFlags，打一行「本命令不接受 --dry-run
  //   （这些参数不会生效，已按忽略处理）」之后照旧往下跑：resolveSource 里 b23.tv 短链展开、
  //   av 号转换都要联网，再往后的 viewOf / 下载 / 抽帧更不用说。实测形态是
  //   「先警告已忽略，再进入 fetch」，也就是用户以为在预演、实际已经开工。
  //   放这里而不是并进下面 ARG_ERRORS 那一族，是因为那段在 resolveSource 之后才判 —— 太晚。
  //   --help 仍优先：`substrip --dry-run --help` 应该打帮助，不该报用法错（与 4853 那条同口径）。
  const PREVIEW_REJECT = unsupportedPreviewReject(cmd, flag('dry-run'))
  if (PREVIEW_REJECT && !flag('help') && cmd !== 'help' && cmd !== '--help') {
    io.error(`✗ ${PREVIEW_REJECT}`)
    io.error('（跑 node look.mjs help 看参数说明）')
    io.exit(2)
  }

  // C07（R3）：所有「单文件 --out」路由（数据文件 + 成图）的 --out 都是文件路径，不是目录；
  //   给成目录形态时赶在下载/抽帧/联网解析之前拒绝（黑名单仍优先，交给下面既有闸报原话）。
  //   图片后缀闸只对成图命令（sheet / substrip）；ocr 是文本文件，不套图片后缀表。
  {
    const o = OUT_PLAN.outPresent ? OUT_PLAN.outRaw : ''
    const isSingleFile = ['file-data', 'file-image'].includes(OUT_PLAN.outKind)
    if (o && isSingleFile && !flag('help') && cmd !== 'help' && cmd !== '--help') {
      let blockedByBlacklist = false
      try { checkOutDir(o) } catch { blockedByBlacklist = true }
      if (!blockedByBlacklist) {
        const hint = singleFileOutHint(cmd, o, { isDir: (p) => { try { return statSync(resolve(p)).isDirectory() } catch { return false } } })
        if (hint) {
          io.fail(hint, { format: OUT_PLAN.failureFormat })
          io.error(`✗ ${hint}`)
          io.exit(2)
        }
        if (OUT_PLAN.outKind === 'file-image') {
          const extHint = pictureOutExtHint(cmd, o)
          if (extHint) {
            io.fail(extHint, { format: OUT_PLAN.failureFormat })
            io.error(`✗ ${extHint}`)
            io.exit(2)
          }
        }
      }
    }
    // C07（R3）：frames 的 --out 只接受目录；已存在的普通文件在联网/下载前早拒（黑名单仍优先）。
    if (o && OUT_PLAN.outKind === 'dir' && !flag('help') && cmd !== 'help' && cmd !== '--help') {
      let blockedByBlacklist = false
      try { checkOutDir(o) } catch { blockedByBlacklist = true }
      let isFile = false
      if (!blockedByBlacklist) { try { isFile = statSync(resolve(o)).isFile() } catch {} }
      if (isFile) {
        const hint = `${cmd} 的 --out 要的是目录，不是已存在的文件：${o}。请去掉文件名或换一个目录。`
        io.fail(hint, { format: OUT_PLAN.failureFormat })
        io.error(`✗ ${hint}`)
        io.exit(2)
      }
    }
  }

  // 分类已经确定时，在 resolveSource 之前拒绝不支持的格式或参数组合。
  //   b23.tv 短链与 av 号在 resolveSource 里会联网展开/转换，不能等解析完才校验可确定的规则。
  //   源错误（预览 error）、缺参、不支持的通用 URL、local 无路径、--help 仍跳过：
  //   保留源错误 md 回执、缺参提示和既有「仅支持 B 站」拒绝优先级；黑名单仍优先于契约错误。
  //   规则错误不建缓存、不写缓存、不下载；此处未注册退出日志钩子，直接退出不会落 runs。
  {
    const previewUnsupportedGeneric = _sourceRoutePreview === 'generic' && !supportsGenericCommand(cmd)
    const skipPlanErrorsEarly = flag('help') || cmd === 'help' || cmd === '--help' ||
      _sourceRoutePreview === 'error' || missingTarget || previewUnsupportedGeneric || (cmd === 'local' && !pos[1])
    let outBlockedByBlacklistEarly = false
    if (OUT_PLAN.outPresent) {
      try { checkOutDir(OUT_PLAN.outRaw) } catch { outBlockedByBlacklistEarly = true }
    }
    if (OUT_PLAN.known && !skipPlanErrorsEarly && !outBlockedByBlacklistEarly && OUT_PLAN.errors.length) {
      for (const e of OUT_PLAN.errors) io.error(`✗ ${e.message}`)
      io.fail(OUT_PLAN.errors[0]!.message, { format: OUT_PLAN.failureFormat })
      io.exit(OUT_PLAN.errors[0]!.code === 2 ? 2 : 1)
    }
  }

  const KNOWN_FLAGS = new Set<string>(KNOWN_FLAG_NAMES)
  function lev(a:string, b:string) {
    const m = a.length, n = b.length
    const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...new Array(n).fill(0)])
    for (let j = 0; j <= n; j++) dp[0]![j] = j
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    return dp[m]![n]!
  }
  const NEAR_FLAG_HIT = nearFlagHit(cmd, argv)
  try {
    const warned = new Set()
    for (const a of argv) {
      if (!a.startsWith('--')) continue
      const name = (a.slice(2).split('=')[0] ?? '').toLowerCase()
      if (!name || KNOWN_FLAGS.has(name) || warned.has(name)) continue
      // 这个 token 已经被近似闸明确拒绝（rc=2），再打一句「已按忽略处理」就是自相矛盾。
      //   跳过的判定与拒绝同源（nearFlagHit / unsupportedNearFlag 共用 findNearFlag）。
      if (NEAR_FLAG_HIT && name === NEAR_FLAG_HIT.name.toLowerCase()) continue
      warned.add(name)
      let best = '', bestScore = 99
      for (const k of KNOWN_FLAGS) {
        const d = lev(name, k)
        if (d < bestScore) { bestScore = d; best = k }
      }
      if (bestScore <= 2) io.error(`⚠ 未知参数 --${name}，你是想用 --${best} 吗？（已按忽略处理）`)
      else io.error(`⚠ 未知参数 --${name}（已忽略；跑 node look.mjs help 看全部参数）`)
    }
  } catch {}

  // --help 必须早于解析来源、初始化缓存、授予写权或生成失败回执。
  //   黑名单与未知参数提示是不执行动作的安全检查，先保留；格式/配对/缺参/源错误不得抢先。
  //   C53/C1613/C288 的 help 优先判据继续成立；帮助请求零缓存、零日志、零写入。
  if (flag('help') || cmd === 'help' || cmd === '--help') {
    // help 命令本身不豁免输出参数忽略告警；带 --help flag 的请求仍按既有口径不叠告警。
    if (!flag('help') && OUT_PLAN.known) for (const w of OUT_PLAN.warnings) warn(w)
    if (OUT_PLAN.outPresent) {
      try { checkOutDir(OUT_PLAN.outRaw) } catch (e) {
        io.fail(String(field(e, 'message') ?? e), { format: OUT_PLAN.failureFormat })
        io.error(`✗ ${field(e, 'message') ?? e}`)
        io.exit(1)
      }
    }
    io.write(1, HELP + '\n')
    if (flag('help') && !['help', '--help'].includes(cmd)) {
      io.write(2, `（--help 打印全文；暂无 ${cmd} 的子命令帮助。本次没有执行 ${cmd}）\n`)
    }
    io.exit(0)
  }
  let BV = ''
  let src = targetIntent.source
  let srcErr = ''
  // --cred 在各命令处就地 opt('cred')，**不设中间常量**。
  //   2026-11-02：原来这里是 `const CRED = opt('cred')`，分派链用 CRED 传下来。
  //   语义没错，但 verify-params 的契约-8 是从分派链抽 `opt('x')` / `flag('x')` 字面形态，
  //   经一层变量就抽不到 → 参数表里 sub / text 的 cred 声明被漏抄、sheet 的声明被判「没传」。
  //   表面看是判据抠字面，实际是**中间层让「表 ↔ 代码」的对应关系在人眼下也断了**：
  //   读 `cred: CRED` 看不出它来自哪个 flag。就地取，两边都看得见。
  // 2026-11-02：这两个 `Number()` 原来没有任何域校验，`--step abc` 得到 NaN、
  //   `NaN > 0` 为假 → 落进「按视频时长自动」分支，用户以为设了步长、实际按自动抽。
  //   现在非法的数值参数在分派前统一拒绝（见下面的 ARG_ERRORS），这里保留原写法不动。
  const STEP = opt('step') ? Number(opt('step')) : 0
  // 参数值校验：只判「值本身有没有意义」（非数字 / 负数 / 该整数却给了小数）。
  //   不判「这个命令认不认它」—— 那判不了：index.js 的 execute 会按模型入参下发
  //   --step / --p / --limit，命令收到不属于自己的参数是正常路径，不是错误。
  const ARG_ERRORS = checkFlagValues(argv)
  if ((cmd === 'frames' || cmd === 'sheet') && argv.some((a) => a === '--at' || a.startsWith('--at=')) && !opt('at')?.trim()) {
    ARG_ERRORS.push('--at 请指定时间点或区间')
  }
  // C236：删除类命令必须自己实现 --dry-run。没实现却收到这个参数时，分派前直接拒绝（rc=2），
  //   不许像过去那样只打一行「已按忽略处理」然后照删 —— 缓存是一次性产物，但用户放在
  //   缓存根里的东西不是。判定放在参数表，将来新增删除类命令会自动被这条闸拦住。
  const DRY_RUN_REJECT = unsupportedDryRun(cmd, argv)
  // C287：--keep-source 在 RUNTIME_GLOBAL_PARAMS 里，unacceptedFlags() 对它豁免，
  //   连「本命令不接受」都不会打；而 clean 段根本不读它。用户显式说要保留原片，
  //   程序却按默认策略把 gen-<hash> 下的原视频/音轨永久删掉 —— 承诺与行为相反。
  //   判定放在参数表，与 C236 同一套 rc=2 出口，不许退化成「提示一句忽略后照删」。
  const KEEP_SOURCE_REJECT = unsupportedKeepSource(cmd, argv)
  // 少一个连字符这类「近似已知参数」也必须走同一套 rc=2 出口。判定放在参数表，
  //   基准是「本命令接受的参数 ∪ 运行时全局参数」，不拿全项目参数表当拼错基准 ——
  //   别的脚本的合法参数不该在删除类命令上被判成拼错。
  const NEAR_FLAG_REJECT = unsupportedNearFlag(cmd, argv)
  // C230 / B3 缩小版：参数「被接受」与「真生效」脱钩时，至少让人看见。
  //   只打一行 ⚠ 到 stderr：不改下发、不改退出码、不改 stdout、不改 output.schema。
  //   warn() 永远走 stderr 且带 ⚠，工具层成功分支的 filter(⚠) 会把它回灌给模型 ——
  //   这正是 B3 要的「参数没生效别静默」，不需要动结果组装主干（B1/B2 已推 0.5.0）。
  //   --help / 元命令 / 值非法（走 rc=2 那条）不叠这一行，免得一处错误报两种话。
  const UNACCEPTED = unacceptedFlags(cmd, argv)
  if (UNACCEPTED.length && cmd && !flag('help') && cmd !== 'help' && cmd !== '--help' && !ARG_ERRORS.length && !DRY_RUN_REJECT && !KEEP_SOURCE_REJECT && !NEAR_FLAG_REJECT) {
    // 0.4.12 第三刀 F5：--full 已进 comments.accepts，CLI 侧不再算「不接受」。
    //   两层效果分开说：工具层放宽回传上限 + 展开楼中楼；命令行不截断，只展开楼中楼。
    //   --head 仍是工具层入口，留在 UNACCEPTED 里，一并给两层说明。
    const special = cmd === 'comments'
      ? [...new Set([...UNACCEPTED.filter((n) => n === 'head'), ...(flag('full') ? ['full'] : [])])]
      : []
    const rest = UNACCEPTED.filter((n) => !special.includes(n))
    const names = (a: string[]) => a.map((n) => `--${n}`).join(' / ')
    if (special.length) warn(`${names(special)} 两层效果不同：宿主回复层（斜杠与工具）可用（按 --head 截断回传文本，--full 放宽回传上限并展开楼中楼）；CLI comments 认 --full（展开楼中楼并把整体预算放宽到 20000），不认 --head（comments 已按整体预算裁剪）`)
    if (rest.length) warn(`本命令不接受 ${names(rest)}（这些参数不会生效，已按忽略处理）`)
  }

  // 6-15：unhandledRejection / uncaughtException 兜底——落 last-error.json 并 exit 1，别让进程直接崩无记录
  function crashDump(err: unknown, kind: string) {
    try {
      // A 批方案 B 第 2 段（X06-F09）：崩溃现场同样走统一脱敏/限长（栈、DIAG、trackTail），
      // 字段名/类型/版本保持原样；真实凭据或未知本机路径不会以原文落进日志根。
      const d = {
        at: new Date().toISOString(),
        kind,
        error: sanitizeStack(String(field(err,'stack') || field(err,'message') || err), undefined, knownSecrets),
        diag: sanitizeDiagObject({ url: io.diag.url, status: io.diag.status, body: io.diag.body }, knownSecrets),
        trackTail: sanitizeTrackTail(io.track.slice(-15), {}, knownSecrets),
        version: io.version,
      }
      // 崩溃现场写新日志根；视频目录里 lib/runs.mjs:89 那份
      //   last-error.json 不在 _logs、不在此项范围，保持原样。
      const dir = io.defaultLogsRoot()
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'last-error.json'), JSON.stringify(d, null, 2) + '\n', 'utf8')
    } catch {}
  }
  io.onCrash('unhandledRejection', (e) => {
    crashDump(e, 'unhandledRejection')
    io.error(`✗ 未处理的异步错误：${field(e, 'message') || e}`)
    io.exit(1)
  })
  io.onCrash('uncaughtException', (e) => {
    crashDump(e, 'uncaughtException')
    io.error(`✗ 未捕获异常：${field(e, 'message') || e}`)
    io.exit(1)
  })

  // 8-15：未知 flag 给拼写提示（--headd → 你是想用 --head 吗）
  // 2026-11-02：清单改为从 lib/params.mjs 生成（原来在这里手写 27 项）。
  //   那句「宁可多收」的判断没变，只是「清单」不再是一处手写的地方。
  //   下面三条历史注释保留，因为它们是「为什么这张表不能漏项」的现场记录：
  //   · 2026-10-30 补 help 与 frames —— 两者在实现里真生效，却不在这张表里，
  //     于是 `look --help` 第一句就打「未知参数 --help，你是想用 --head 吗？（已按忽略处理）」。
  //   · P2（2026-10-28）补 asr-max —— 它在 VALUE_OPTS 与实现里早就生效，却不在这张表里。
  //   现在两张表（KNOWN_FLAGS / VALUE_OPTS）都来自同一个 FLAGS，这类漏项在结构上不可能再出现。

  let RUN_T0 = Date.now()
  let RUN_ERR_TAIL = ''
  // D98（2026-10-29）：是否允许碰磁盘，先按「这次会不会真跑命令」定下来（默认不碰）。
  //   要注意这里必须判在 exit 钩子之前，否则钩子里的 logRun 会往 cache/_logs 建目录、把缓存根 mtime 改掉。
  let USAGE_ONLY = true
  const CACHE_COMMANDS = new Set(['search', 'hot', 'peek', 'view', 'sub', 'comments', 'danmaku', 'asr', 'frames', 'sheet', 'substrip', 'ocr', 'text', 'local', 'clean', 'login'])
  // 关键词缺失与视频目标缺失用同一入参判据；合法搜索虽不解析视频，仍须写 runs。
  USAGE_ONLY = !(cmd && CACHE_COMMANDS.has(cmd)) || missingTarget || (targetIntent.route === 'none' && src.type === 'error')
  // 用法错误必须在 io.ensureCache() / 退出日志 / resolveSource 之前拒绝：
  //   --order 非法、未知命令、通用 URL frames --out 等若等到 dispatch 才报，缓存根和 runs.jsonl 已经落了。
  try {
    if (!flag('help') && cmd !== 'help' && cmd !== '--help') {
      const usageErrors = []
      for (const e of ARG_ERRORS) usageErrors.push(`✗ ${e}`)
      if (DRY_RUN_REJECT) usageErrors.push(`✗ ${DRY_RUN_REJECT}`)
      if (KEEP_SOURCE_REJECT) usageErrors.push(`✗ ${KEEP_SOURCE_REJECT}`)
      if (NEAR_FLAG_REJECT) usageErrors.push(`✗ ${NEAR_FLAG_REJECT}`)
      if (usageErrors.length) {
        // 这些都不该碰缓存/日志：先关掉退出钩子的落盘，再退出。
        USAGE_ONLY = true
        for (const line of usageErrors) io.error(line)
        io.error('（跑 node look.mjs help 看参数说明）')
        io.exit(2)
      }
      if (cmd && !Object.prototype.hasOwnProperty.call(COMMANDS, cmd)) {
        USAGE_ONLY = true
        const um = `✗ 未知命令：${cmd}。可用命令：${Object.keys(COMMANDS).join(' / ')}（跑 node look.mjs help 看用法）`
        io.fail(um, { format: OUT_PLAN.failureFormat })
        io.error(um)
        io.exit(pos[1] ? 1 : 2)
      }
      if (cmd === 'frames' && src.type === 'generic' && String(OUT_PLAN.outRaw ?? '').trim()) {
        USAGE_ONLY = true
        io.error('✗ 通用 URL 的 frames 不支持 --out：--out 仅支持 B 站 frames；通用 URL 请保留缓存（--keep-source）或另行导出。本次未下载、未抽帧。')
        io.exit(2)
      }
    }
    // 规则表的格式与参数配对已在解析来源之前由纯分类校验；
    //   这里只负责告警。源错误/缺参/不支持通用 URL 仍跳过告警（保持既有优先级）；
    //   告警不建目录、不写缓存、不触发下载。
    // 不支持通用 URL 的命令保持既有拒绝（runGeneric 打印「仅支持 B 站」），新格式/配对校验不能抢先报错。
    const unsupportedGeneric = src.type === 'generic' && !supportsGenericCommand(cmd)
    if (OUT_PLAN.known && !flag('help') && cmd !== '--help' && !unsupportedGeneric) {
      for (const w of OUT_PLAN.warnings) warn(w)
    }
  } catch (e) {
    // 早退分支自己绝不能因打印/判断异常而误伤正常路径。
    if (field(e,'code') !== 'EARLY_USAGE_EXIT') throw e
  }
  // Usage/unknown-command refusals precede remote resolution. A denied output grants no write.
  if (OUT_PLAN.outPresent) {
    try {
      checkOutDir(OUT_PLAN.outRaw)
      if (!USAGE_ONLY) guardExportBoundary(OUT_PLAN.outRaw, io.resolveCacheDir(io.cacheWant()))
    } catch (e) {
      const why = String(field(e, 'message') ?? e)
      io.fail(why, { format: OUT_PLAN.failureFormat })
      io.error(`✗ ${why}`)
      io.exit(1)
    }
  }
  // Clean's deletion authorization is a read-only preflight. Invalid intent/config
  // must never enter cache initialization (including its write probe) or exit log.
  const cleanPlan=cmd==='clean'&&!USAGE_ONLY?commands.prepareClean():undefined
  if(cleanPlan&&!cleanPlan.ok){
    io.error(cleanPlan.error)
    io.setExit(1)
    return
  }
  try {
    if (src.type === 'short' || src.type === 'aid') src = await resolveSource(src, io.sourceTransport)
    if (src.type === 'bilibili') { BV = src.bv; io.reportUnit(BV) }
  } catch (e) { srcErr = String(field(e, 'message') ?? e) }
  const P = selectedPage(opt('p'), commandAcceptsPage(cmd) && 'pageHint' in src ? src.pageHint : undefined)
  try {
    if (!USAGE_ONLY) io.ensureCache()
  } catch (e) {
    // 建根/迁移失败不该拦住命令本身：initCachePath 内部的 pickCacheDir 已自带回退，
    // 这里只兜「迁移过程意外抛错」——用 previewCacheDir 打本来打算用的路径。
    //   缓存根搬进状态模块之前这里读的是 CACHE（模块级纯路径）；现在读取必须走 cacheDir()，而它此刻一定抛，
    //   所以只能用 previewCacheDir——它不是「降级值」，只是日志里那句话的依据。
    io.error(`⚠ 缓存目录初始化失败（继续用 ${io.previewCacheDir(io.cacheWant())}）：${String(field(e, 'message') || e)}`)
  }
  // T25-P0-1：无论成功失败，退出时把这次写进 runs.jsonl（成功一行，失败带 stderr 尾巴 + 视频目录 last-error.json）
  io.onExit( (code) => {
    try {
      // D98：help / 裸跑 / 缺参这几条路径没有初始化缓存，也就不该凭这一行日志凭空建出 _logs/
      if (USAGE_ONLY) return
      logRun(
        io.runsFile,
        { command: cmd, bv: BV, argv: argv, code: io.hosted && code === HELD_EXIT ? 0 : (io.getExit() ?? code), ms: Date.now() - RUN_T0, stderr: RUN_ERR_TAIL, version: io.version },
        {
          videoDirOf: io.videoDir,
          extra: {
            // 6-10 / 6-11：失败现场要能事后复现——风控页的 URL + 响应体前 1000 字，以及走到哪一步
            diag: { url: io.diag.url, status: io.diag.status, body: io.diag.body, at: io.diag.at },
            trackTail: io.track.slice(-15),
          },
        },
      )
    } catch {}
  })
  // 失败回执只复用已通过检查的输出路径（C07：目标只在入口计划的 failureWrite 为真时写入 plan.failTarget；
  //   成功产物开始写盘前会清掉该目标；命令拒绝/缺参/未决路由不获得写权）。
  try {
    // W-61（2026-10-28 全量检查）：缺参时按命令给一句专属用法，别再甩整篇 30+ 行 HELP。
    //   原来 dispatch 的 empty 分支直接 io.log(HELP)，`node look.mjs sub` 得到的是一整屏帮助，
    //   连 `search` 都被这个分支截走（cmdSearch 里 :1731 那句「缺少搜索关键词」永远跑不到）。
    // 缺参提示里的格式和文件后缀由 lib/output-contract.mjs 的规则表派生。
    const NEEDS_TARGET: Record<string,string> = {
      search: `缺少搜索关键词：node look.mjs search <关键词> ${listLimitUsage('search')} [--order pubdate|click] [--days N]`,
      peek: '需要 BV 号或视频链接：node look.mjs peek <BV|链接>',
      view: '需要 BV 号或视频链接：node look.mjs view <BV|链接>',
      sub: `需要 BV 号或视频链接：node look.mjs sub <BV|链接>${usageSuffix('sub')}`,
      comments: `需要 BV 号：node look.mjs comments <BV> [条数] [--full]${usageSuffix('comments')}`,
      danmaku: `需要 BV 号：node look.mjs danmaku <BV>${usageSuffix('danmaku')}`,
      asr: `需要 BV 号或视频链接：node look.mjs asr <BV|链接>${usageSuffix('asr', 'generic') ? `（通用 URL${usageSuffix('asr', 'generic')}）` : ''}`,
      frames: `需要 BV 号或视频链接：node look.mjs frames <BV|链接> [--step 2] [--p N]${usageSuffix('frames')}`,
      sheet: `需要 BV 号或视频链接：node look.mjs sheet <BV|链接> [--grid ${DEFAULT_SHEET_GRID}]${usageSuffix('sheet')}`,
      substrip: `需要 BV 号或视频链接：node look.mjs substrip <BV|链接>${usageSuffix('substrip')}`,
      // 这里原来写成「需要图片路径：ocr <图片文件> [--format json]」——错的。
      //   ocr 接的是 BV（commands.cmdOcr(bv, opts)，HELP 也写 `ocr <BV或链接>`），不是图片路径。
      ocr: `需要 BV 号或视频链接：node look.mjs ocr <BV|链接>${usageSuffix('ocr')}`,
      text: `需要 BV 号或视频链接：node look.mjs text <BV|链接> [--fast]${usageSuffix('text')}`,
    }
    const planOut = ['file-data', 'file-image', 'dir'].includes(OUT_PLAN.outKind) ? OUT_PLAN.outRaw : ''
    // W-07（2026-10-28 阶段B-①）：所有命令的 --out 统一过黑名单。
    const requestedOut = OUT_PLAN.outPresent ? OUT_PLAN.outRaw : ''
    if (requestedOut) {
      checkOutDir(requestedOut)
      if (!USAGE_ONLY) {
        guardExportBoundary(requestedOut, io.cacheRootForGuard())
        // 失败回执的写权只由入口输出计划的 failureWrite 决定：
        //   sub/comments/danmaku/text/ocr 的原有源失败及外层异常，且 --format 显式属于该路由的
        //   成功格式与失败回执格式交集。失败回执永不碰图片/目录；未决路由、缺参、拒绝均无写权。
        if (OUT_PLAN.failureWrite && (cmd !== 'danmaku' || !io.entryExists(requestedOut))) OUT_PLAN.failTarget = requestedOut
      }
    }
    // 单文件产物命令的 --out 目录形态闸在 resolveSource 之前就判完了（见上面「--out 是文件路径」那段），
    //   这里不再重复判一次：两处判同一件事迟早会漂，而且早的那处才是真生效的那处。
    if (srcErr || (src.type === 'error' && cmd !== 'hot')) {
      const why = String(srcErr || (src.type === 'error' ? src.message : ''))
      // X-18（2026-10-29）：json/md 模式下先吐 {"ok":false,...} 再退出——stdout 不能是 0 字节。
      //   用 writeSync 同步写 fd 1，避免 process.exit 把还没 flush 的管道输出截掉。
      io.fail(why, { format: OUT_PLAN.failureFormat, target: OUT_PLAN.failTarget })
      io.error(`✗ ${why}`)
      io.exit(1)
    }
    if (cmd === 'login') {
      await commands.cmdLogin({ check: flag('check'), poll: flag('poll'), key: opt('key') })
    } else if (cmd === 'doctor') {
      await commands.cmdDoctor(OUT_PLAN.format)
    } else if ((!cmd && src.type === 'empty') || missingTarget) {
      // W-61：有命令名就按命令给一句专属用法；完全没给参数才打全文 HELP
      // X-17（2026-10-29）：缺参数是用法错误——提示走 stderr、退出码 2。
      //   原来 io.log + rc=0：脚本里 `if look.mjs view; then ...` 会把它当成功，管道里拿到的也是提示文本。
      //   裸跑（一个参数都没给）仍然打全文 HELP 且 rc=0：那不是错误，是用户想看用法。
      const hint = NEEDS_TARGET[cmd]
      if (hint) { io.fail(hint, { format: OUT_PLAN.failureFormat }); io.error(hint); io.setExit(2) }
      else if (!argv.length) io.log(HELP)
      else { const ex = '缺少 BV 号或视频链接。跑 node look.mjs help 看完整用法。'; io.fail(ex, { format: OUT_PLAN.failureFormat }); io.error(ex); io.setExit(2) }
    } else if (cmd === 'search') {
      await commands.cmdSearch(pos[1], { limit: resolveListLimit('search', opt('limit')), order: normalizeOrder(opt('order')), days: resolveSearchDays(opt('days')) })
    } else if (cmd === 'hot') {
      await commands.cmdHot({ limit: resolveListLimit('hot', opt('limit')) })
    } else if (src.type === 'generic') {
      // T37e-C：通用 URL 分支把入口计划的成功格式/out 透传下去（C07：格式已按小写归一）。
      await commands.runGeneric(cmd, src, { keepSource: flag('keep-source'), step: STEP, p: P, format: OUT_PLAN.format, out: planOut, ffmpeg: opt('ffmpeg') })
    } else if (cmd === 'peek') {
      await commands.cmdPeek(BV, { ffmpeg: opt('ffmpeg'), p: P, fresh: flag('fresh') })
    } else if (cmd === 'view') {
      await commands.cmdView(BV, P)
    } else if (cmd === 'sub') {
      await commands.cmdSub(BV, opt('cred'), P, { format: OUT_PLAN.format, out: planOut, head: opt('head') || '', full: flag('full'), noTime: flag('no-time') })
    } else if (cmd === 'comments') {
      // F6：条数不许静默回落 —— 非整数 / ≤0 / 超上限都报错退出，stderr 说清合法范围。
      //   分派链是顶层 if-else（不是函数体），这里不能用 return，改成「只在不报错时调用」。
      const count = resolveCommentCount(pos[2])
      if (!count.ok) { io.fail(count.why, { format: OUT_PLAN.failureFormat }); io.setExit(1); io.error(count.why) }
      else await commands.cmdComments(BV, count.value, { format: OUT_PLAN.format, out: planOut })
    } else if (cmd === 'danmaku') {
      await commands.cmdDanmaku(BV, P, { format: OUT_PLAN.format, out: planOut })
    } else if (cmd === 'asr') {
      await commands.cmdAsr(BV, P, opt('ffmpeg'))
    } else if (cmd === 'frames') {
      // C220/A·B6：--format json 走新出口，散文路径整条不动。
      const fo = { step: STEP, p: P, outDir: planOut, ffmpeg: opt('ffmpeg'), fresh: flag('fresh'), ocr: flag('ocr'), scene: flag('scene'), at: opt('at'), costT0: Date.now(), format: OUT_PLAN.format }
      await runCommandJson({ opts: fo, source: 'frames', bv: BV, getVideo: () => commands.viewOf(BV, P), fn: () => commands.cmdFrames(BV, fo) })
    } else if (cmd === 'sheet') {
      // sheet 原来不认 --at，而 frames 认。同一个「要这几秒的画面」需求，
      //   用户在两处得到两种结果（sheet 静默按 --step 抽），补上，走同一套 parseAtTimes。
      // 2026-11-02：加 --cues（宫格挂台词）与 --cred（拉字幕要凭证）。
      //   --cred 以前只在 sub/text 显式传，sheet 走的是 credFor(null) 自动找本地凭证；
      //   既然 --cues 要请求字幕，就把「用哪份凭证」显式接到分派链上，跟 sub 同一套。
      const sho = { grid: opt('grid') || undefined, step: STEP, p: P, ffmpeg: opt('ffmpeg'), fresh: flag('fresh'), at: opt('at'), cues: flag('cues'), cred: opt('cred'), dryRun: flag('dry-run'), dur: opt('dur'), out: planOut, tokenBudget: commands.tokenBudget(), format: OUT_PLAN.format }
      await runCommandJson({ opts: sho, source: 'sheet', bv: BV, getVideo: () => commands.viewOf(BV, P), fn: () => commands.cmdSheet(BV, sho) })
    } else if (cmd === 'substrip') {
      const so = { step: STEP, p: P, ffmpeg: opt('ffmpeg'), fresh: flag('fresh'), out: planOut, format: OUT_PLAN.format }
      await runCommandJson({ opts: so, source: 'substrip', bv: BV, getVideo: () => commands.viewOf(BV, P), fn: () => commands.cmdSubstrip(BV, so) })
    } else if (cmd === 'ocr') {
      // W-27 残留（2026-10-28 全量检查）：ocr 这条链路的 --ffmpeg 原来没传下去（cmdOcr 把 opts 交给
      //   grabFrames，里面 findFfmpeg(undefined) 回落默认候选），自装 ffmpeg 的用户在 ocr 上走不到自己那份。
      //   注意：verify.mjs 的「全文件禁止无参 findFfmpeg()」抓不到这条——cmdOcr 根本不直接调 findFfmpeg。
      const oo: OcrOptions = { step: STEP, p: P, ffmpeg: opt('ffmpeg'), out: planOut, costT0: Date.now(), format: OUT_PLAN.format }
      const structuredTarget = ocrJsonTarget(oo.format, planOut)
      oo.structuredTarget = structuredTarget
      await runCommandJson({ opts: oo, source: 'ocr', bv: BV, getVideo: () => commands.viewOf(BV, P), fn: () => commands.cmdOcr(BV, oo),
        ...(structuredTarget ? {publish:(document:string) => commands.publishOcr(structuredTarget,document)} : {}) })
    } else if (cmd === 'text') {
      await commands.cmdText(BV, opt('cred'), { step: STEP, p: P, fast: flag('fast'), mark: flag('mark-seen'), verify: flag('verify'), format: OUT_PLAN.format, out: planOut, head: opt('head') || '', full: flag('full'), ffmpeg: opt('ffmpeg'), noTime: flag('no-time') })
    } else if (cmd === 'local') {
      // W-27（2026-10-28 阶段B-②）：--ffmpeg 在 text/local 这两条链路上是断的——值到了 main 就丢了，
      //   底下 transcribe / grabFrames / probeDur 全用默认候选，自装 ffmpeg 的用户一直走不到自己那份。
      await commands.cmdLocal(pos[1], { step: STEP, ocr: flag('ocr'), frames: flag('frames'), fresh: flag('fresh'), format: OUT_PLAN.format, out: planOut, ffmpeg: opt('ffmpeg') })
    } else if (cmd === 'clean') {
      if(!cleanPlan?.ok)throw Error('清理计划尚未通过校验')
      await commands.cmdClean(cleanPlan)
    }
  } catch (e) {
    // 先保留原文给 runs.jsonl 的公共脱敏/限长（sanitizeStderr：先脱敏再截尾）；
    //   这里不能先 slice，否则会把 token=... 的键名截掉一截，把完整假值留在尾部。
    RUN_ERR_TAIL = String(field(e,'stderr') ?? field(e, 'message') ?? e)
    // X-18（2026-10-29）：降级链任何一步抛异常时，json/md 模式也必须吐出 {"ok":false,"why":...}，
    //   否则调用方拿到 0 字节 stdout，JSON.parse 直接崩。
    io.fail(String(field(e, 'message') ?? e), { format: OUT_PLAN.failureFormat, target: OUT_PLAN.failTarget })
    io.error(`✗ ${field(e, 'message') ?? e}`)
    io.exit(1)
  }
}
