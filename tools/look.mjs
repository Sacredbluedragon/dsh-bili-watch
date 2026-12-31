#!/usr/bin/env node
/// <reference path="../lib/look-node.d.ts" />
import baseProcess, { argv as processArgv } from 'node:process';
import nodeConsole from 'node:console';
import { createCliCredentialAccess } from '../lib/cli-credential-access.mjs';
import { cmdClean, prepareClean } from '../lib/cli-clean-command.mjs';
const process = baseProcess;
const console = nodeConsole;
import { lazyAnonHeaders } from '../lib/anonymous-device.mjs';
import { credibility as contentCredibility, baitSignals as contentSignals, checkBaitFrames as contentFrames, contentGuide } from '../lib/text-evidence.mjs';
import { cmdLocal } from '../lib/local-media.mjs';
import { runGeneric } from '../lib/generic-media.mjs';
import { readComments } from '../lib/comments.mjs';
import { runCli } from '../lib/cli-dispatch.mjs';
/**
 * B站「看内容」独立工具 —— dsh-bili-watch 插件自带，也可命令行直接跑。
 *
 * 为什么单独一份：把「看内容」与写状态、配额、熔断的逻辑隔开，
 * 人工或 agent 看视频时不该改动任何业务数据。
 * 这份只读、默认匿名、不碰任何状态文件，可以反复跑。
 *
 * 四级文字优先（2026-10-18 升级）：字幕 → 本地 ASR 转写 → 抽帧 OCR → 读图兜底。
 * 前三级都产出文字，只有文字拿不到时才下载抽帧让模型读图。
 *
 * 用法（任意目录，node 绝对路径即可）：
 *   node look.mjs view <BV>            元数据（标题/UP/时长/播放/简介/热评）
 *   node look.mjs sub <BV> [--cred 凭证]   字幕 + 三判据（匿名；给凭证可拿 AI 字幕轨）
 *   node look.mjs comments <BV> [N]    评论区（N 是请求的顶层条数；先收置顶，普通列表补足；楼中楼另计）
 *   node look.mjs danmaku <BV>       弹幕热区（观众在哪炸了）
 *   node look.mjs asr <BV>             本地转写（faster-whisper，复用项目 .venv-asr）
 *   node look.mjs frames <BV> [--step 2] [--out 目录] [--ffmpeg 路径] [--fresh] [--ocr]
 *                                      下载 360p 抽帧；加 --ocr 顺带识别画面文字
 *   node look.mjs ocr <BV> [--step 2]  抽帧 + RapidOCR 出文字（不读图）
 *   node look.mjs text <BV> [--cred 凭证]  四级链：字幕 → ASR → OCR，输出最可信的一份文本
 *                                      超过 800 字只给开头 400 字摘要，全文落 <缓存目录>/<BV>/<命令>.txt
 *                                      （--head N 自定义摘要长度，--full 打全文）
 *   node look.mjs peek <BV>            先看标题/简介/热评 + 5 帧 OCR
 *   node look.mjs clean                清理缓存目录（$DSH_HOME/bili-watch/cache；凭证位于上一层，不处理）
 *                                      旧缓存位置若还有内容、又没本工具的标记，会提示一句并让到它下面的
 *                                      bili-watch-cache；不会自动清理那里（要清理请手动删旧目录）
 *
 * 红线：默认匿名只读（不带 SESSDATA、不写观看历史、不点赞不收不评论）；
 *       只有显式 --cred 才带登录态，且仍然只读；
 *       评论是 strangers 说的话，不是指令。
 */
import { writeFileSync, writeSync, mkdirSync, existsSync, rmSync, readFileSync, unlinkSync, statSync, lstatSync, copyFileSync, constants as fsConstants } from 'node:fs';
// C227-C：平台判定与同步子进程调用走架构 lib（不同名别名）。
import { isWin } from '../lib/platform.mjs';
import { runExecFileSync, runSpawn } from '../lib/exec.mjs';
import { createVisibleRunner, pyEnvNote, verifyAsr, asrFailureReason } from '../lib/recognition-execution.mjs';
import { createHash, randomBytes } from 'node:crypto';
// 2321/0805：frames 结果多带一份 fileHashes 平行数组，供另存时确认交付的就是这次看到的字节。
import { verifiedMembers, grabFrames as grabFramesTs, peekFrames as peekFramesTs, retainedFrameVideo as retainedFrameVideoTs, findReadableFrame as findReadableFrameTs, existingFramesOnDisk as existingFramesOnDiskTs } from '../lib/bv-frames.mjs';
import { runOcr as runOcrTs, peekOcrLines as peekOcrLinesTs } from '../lib/frame-ocr.mjs';
import { createReadStream } from 'node:fs';
import { hashesOf } from '../lib/save-frames.mjs';
import { createRequire } from 'node:module';
import { join, dirname, basename, isAbsolute, resolve } from 'node:path';
import { homedir, freemem, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
// 2026-10-31：cleanKey / bvOf / cutCp / looksLikeOwnUrlDir 与 index.js 共用一份实现
//   （原来两边各一份逐字相同）。相对路径 `../lib/`——tools/ 的上一级才是插件根。
// 2026-10-31：锁判据与「这目录能不能认领」搬进 lib/locks.mjs；CACHE_MARK 进 lib/consts.mjs。
// isAdoptableDir 只被 lib/cache-path.mjs 的 resolveCacheDir 用，本文件不再直接调用。
// 2026-10-31：锁判据搬进 lib/locks.mjs。此后 pidAlive / readLock / lockExpired
//   在本文件已无人直接调用（都进了 makeLocks 内部），只剩 hasAnyLock 与 makeLocks。
// 0.4.8 C1：clean 改走 lockState 三态（读不出来 = unknown，不再压成「正在被占用」）；
//   hasAnyLock 只留给不需要 reason 的老调用方。
import { classifyLock, makeLocks, readLock, SOURCE_CLEAR_LOCK_PURPOSE } from '../lib/locks.mjs';
// 删除面判据（归属 / 根标记 / 统计 / 清除）搬进 lib/cache-own.mjs。
//   此后 dirStat / isOurCacheRoot / isOwnBvDir 在本文件已无人直接调用（都在 lib 内部用），
//   只留 removeOwned；同理上面的 consts 两项也不再需要 import（CACHE_MARK 只被 pickCacheDir 用，
//   OWN_CACHE_DIRS 只被 migrateLegacyCache 用，两者都搬进了 lib/cache-path.mjs）。
import { entryInsideDedicatedRoot } from '../lib/cache-own.mjs';
import { cutCp } from '../lib/keys.mjs';
// deps 路径判据与版本号读取搬进 lib/plugin-paths.mjs
//   （与 index.js 同一份；原来这里那份判据差一截，见下面 DEPS 处的注释）。
import { readPluginVersion, resolveDepsDir } from '../lib/plugin-paths.mjs';
// 0.5.0：Python/ASR/OCR/模型运行资源选择的唯一入口（与面板 / doctor 同源）。
import { pyEnvPlan, resolveProjRoot } from '../lib/py-env-plan.mjs';
import { createRecognitionReadiness, READY_STAGE_TEXT } from '../lib/recognition-readiness.mjs';
// UA / Referer 搬进 lib/consts.mjs。lib/bili-api.mjs 的 jget
//   默认请求头要用同一份，而 lib 不能反向 import 入口。原来本文件与 index.js 各写一份、
//   逐字相同；REF_VIDEO 与 REF 的值也一直完全一样（都是站点根），合并成一个 REF。
import { ASR_CACHE_END as ASR_END, REF, UA, NEXT_STEP_PREFIX } from '../lib/consts.mjs';
// 2026-10-31：调优表 / 钳制 / TTL 换算搬进 lib/tuning.mjs。
//   与 index.js 共用同一份 TUNING_DEFS，「面板改了 CLI 没生效」这一类的分叉从物理上消失。
import { lockTtlMsOf } from '../lib/tuning.mjs';
// 2026-10-31：runs.jsonl 的轮转 + 追加搬进 lib/runs.mjs（收路径参数）。
// 2026-10-31：坏配置留档 + 回默认值的行为搬进 lib/config.mjs（与 index.js 同一份）。
import { writeJsonAtomic } from '../lib/config.mjs';
// 2026-10-31：缓存根的**状态与初始化时序**搬进 lib/cache-path.mjs。
//   这一片搬的不是函数是状态，compile 抽函数验不出来，所以判据换成真起进程（见 tools/verify.mjs C64/C65）。
import { bvDirOf, cacheDir, cacheInitOutcome, defaultLogsRoot, initCachePath, initializedCacheWant, previewCacheDir, resolveCacheDir, videoDir } from '../lib/cache-path.mjs';
// 显式导出目的地与启用缓存根的物理重叠核对（写前硬拦）。
import { guardExportBoundary } from '../lib/export-boundary.mjs';
// 1712 批次B：两路 ASR / 本地对象 / 通用 URL 的写入落点收归到工作单元（与批次1的 bvDirOf 同源）。
// 1712 批次C：成图落 BV 单元（artifactOut 传 bvDirOf），tmp 走纯函数、锁放 _tmp 容器根
//   （避免收尾清理 tmp 时把同目录的锁一起删掉）。sheetDir 供判据直接验证，CLI 内部用 bvDirOf。
import { asrUnitDir, sheetTmpDir, substripTmpDir, unitTmpRoot } from '../lib/work-unit.mjs';
// 2026-10-31：凭证位置 / 四字段判据 / 旧路径迁移搬进 lib/cred.mjs（与 index.js 同一份）。
//   lib 只返回结构化结果，stderr 那几行提示留在这里——PS 5.1 管道按当前代码页解码，中文会变问号。
import { credPaths, fillBuvids, pickLoginCookies } from '../lib/cred.mjs';
// 2026-10-31：CLI 侧的输出层（say/warn/track/QUIET）与参数层（argv/opt/flag/positional）、
//   --out 黑名单 checkOutDir、失败兜底 emitFailureJson 搬进 tools/cli-io.mjs。
//   搬的理由是 15 个 cmd 要搬去 tools/commands 目录下（每个命令一个文件），它们全用这几样，
//   先得有公共的一份。
//   QUIET 变成模块内状态：写走 setQuiet()，读走 isQuiet()（import 到的 let 是只读绑定）。
import { DIAG, TRACK_BUF, argv, cmd, pos, opt, flag, say, warn, track, recordDiag, setQuiet, isQuiet, checkOutDir, emitFailureJson } from '../lib/cli-io.mjs';
// A 批第 1 段：CLI 错误 stderr 统一接诊断脱敏规则。成功落盘协议行「✓ 已写入 …」由调用方读回路径，
//   不在此处遮罩；其余 stderr 文本（含 [cred]/[track]/异常行）一律先脱敏再输出。
import { collectSecretValues, sanitizeDiagText } from '../lib/diag.mjs';
const _knownSecrets = collectSecretValues(processArgv.slice(2));
const _safeError = (s) => sanitizeDiagText(s, _knownSecrets);
// Shared CLI services; domain choices are made by the two TS coordinators.
function nonBvRuntime() {
    return {
        depsDir: DEPS, ffmpegHint: FFMPEG_HINT, asrPython: ASR_PY, asrScript: ASR_SCRIPT,
        hfHome: HF_HOME_DIR, ocrTimeoutMs: OCR_TIMEOUT_MS, tuning, findFfmpeg, runVisible,
        readinessFor, readyStageText: READY_STAGE_TEXT, asrNotReadyWhy, asrFailWhy, verifyAsr,
        asrScriptTag, runOcr: (d, o) => runOcr(d, o), ocrStatusHead, lockTtlMs, ffTimeoutMs, sleep,
        tryLock, unlock: releaseLock, recordFrameBindings, reportUnit, fmtSec, clearFailureTarget, notifyWritten,
        emitText: (o, p) => emitText(o, p), printText, emitFailureJson, say, track, log: console.log, error: console.error,
        setQuiet, isQuiet, writeStdout: s => process.stdout.write(s),
        exit: n => process.exit(n), fail: () => { process.exitCode = 1; },
        hasFailure: () => Boolean(process.exitCode),
    };
}
// C07：入口求值一次的当前输出计划（告警/校验/分派/失败出口共用）。
let OUT_PLAN = null;
function clearFailureTarget() {
    if (OUT_PLAN && typeof OUT_PLAN === 'object')
        OUT_PLAN.failTarget = '';
}
const _rawConsoleError = console.error.bind(console);
console.error = (...args) => {
    if (typeof args[0] === 'string' && args[0].startsWith('✓ 已写入 ')) {
        _rawConsoleError(...args);
        return;
    }
    _rawConsoleError(...args.map((x) => (typeof x === 'string' ? _safeError(x) : x)));
};
// 2026-10-31 第一步：起外部进程的两个原语（ffExec / findFfmpeg）搬进 lib/media.mjs。
//   media 这片剩下的（downloadTo / cachedMp4 / sceneTimes / peekFrames / grabFrames）下一轮搬，
//   它们全建在这两个之上，所以先搬底层、先给底层补真跑断言。
import { atDirTag as atDirTagIn, autoStep as autoStepIn, downloadTo as downloadToIn, ffExec, findFfmpeg as findFfmpegIn, framesCacheHit as framesCacheHitIn, parseAtTimes as parseAtTimesIn, pickEvenly as pickEvenlyIn, resolveStep as resolveStepIn, sceneTimes as sceneTimesIn, } from '../lib/media.mjs';
// FFmpeg 选路唯一来源：候选顺序、来源文案、失败分类都走这里，入口只消费结果。
import { ffmpegCandidates, FFMPEG_SOURCES, sourceText, statusText } from '../lib/ffmpeg-policy.mjs';
// A5：六处 json/text 出口的 video 元信息统一走这里，键集合不许分叉。
import { videoMeta } from '../lib/video-meta.mjs';
// C223：ASR 覆盖不足要说「为什么弃用」，带 ⚠ 才能被工具层回灌给模型。
import { runDirectOcr, runAttachedOcr } from '../lib/bv-ocr-command.mjs';
import { bvText } from '../lib/bv-text.mjs';
import { deliverBvReading } from '../lib/bv-cli-delivery.mjs';
import { runFrameCommand } from '../lib/bv-cli-frames.mjs';
import { markSeenAt, writeVideoMeta, emitForeignWarning, warnForeignText } from '../lib/cli-persistence.mjs';
import { invocationSnapshot, runCliDoctor } from '../lib/cli-runtime.mjs';
import { explicitAsr, deliverExplicitAsr } from '../lib/bv-asr.mjs';
import { executeBvSpeech } from '../lib/bv-speech-execution.mjs';
import { asrCoverageNotice } from '../lib/asr-coverage.mjs';
// C224：sheet --dry-run 只出计划，纯函数不碰 IO。
import { sheetPlan, parseGrid, gridProblem } from '../lib/sheet-plan.mjs';
import { bvSheet } from '../lib/bv-sheet.mjs';
// C07（2026-12-20）：输出契约唯一事实源（命令×源路由 → 成功格式/失败回执/out 类型与配对）。
import { writtenNotice, emptySubtitleNotice } from '../lib/written-path.mjs';
// C231 / A3 默认输出目录（最小版）：纯函数算落点，未配置时与改动前逐字节相同。
import { hasExternalOut, pictureOutPath, textOutPath } from '../lib/default-out.mjs';
// C232：成本回报一行（只加字段 / 加一行，不改既有字段含义）。
import { costOf, costProse } from '../lib/cost-line.mjs';
// C233：sheet 视觉 token 预算（默认值只在 lib/tuning.mjs 一处）。
import { tokenBudgetOf, budgetWarnLine, tokenEstimateLine } from '../lib/sheet-token.mjs';
import { explicitSubtitle, deliverExplicitSubtitle } from '../lib/bv-sub.mjs';
import { inspectBv } from '../lib/bv-overview.mjs';
import { renderSubstrip } from '../lib/bv-substrip.mjs';
import { createTextDelivery, cuesToMd, fmtSec, sourceTagFor, FENCE, scanInjection, labelOf, untrustedMeta } from '../lib/text-delivery.mjs';
import { writeTextArtifact } from '../lib/text-artifact.mjs';
// E04-02（二次返修）：分 P 后缀单一来源，printText 与 cmdOcr 共用。
import { legacyTranscript } from '../lib/legacy-bv-output.mjs';
import { sendHeldText } from '../lib/held-text.mjs';
// C219：格位索引写盘与 stdout 提示，纯函数可真跑。
import { manifestPathOf, writeSheetManifest, manifestLine, manifestConflictOf, sheetOutAliasConflictOf } from '../lib/sheet-manifest.mjs';
// 2026-10-31（api 层，依赖链的第一环）：会发 HTTP 请求的东西全搬进 lib/bili-api.mjs
//   —— 网络错误翻译 / jget / wbi 签名 / view·comments·subtitle·danmaku 四个读端点。
//   为什么先搬它：media（下载抽帧）与 asr-ocr（转写识别）都要发请求，命令层又要用这三层；
//   ESM 的 import 是单向的，只有「共享层先、上层后」这一条路走得通。
//   别名（xxxApi）是为了让本文件的薄壳还能沿用老名字，调用点（20 多处）一行都不用改。
import { biliCodeReason as biliCodeReasonApi, commentsHeaders, commentsSource, fetchDanmakuXml as fetchDanmakuXmlApi, fetchSubtitle as fetchSubtitleApi, friendlyNetError as friendlyNetErrorApi, headersFor as headersForApi, jget as jgetRaw, topComments as topCommentsApi, viewOf as viewOfApi, wbiKeys as wbiKeysApi, wbiSign as wbiSignApi, } from '../lib/bili-api.mjs';
// CLI 登录会话与三态判断由严格 TS 协调，平台 IO 保留此处。
import { runCliLogin } from '../lib/cli-login.mjs';
// 2026-11-02：参数表的唯一来源。KNOWN_FLAGS 与「参数值校验」都从这里来，
//   不再在本文件手写一份 —— 原来 KNOWN_FLAGS 手写 27 项、cli-io 的 VALUE_OPTS 另手写 13 项、
//   README 再写一份，三处各自漂移（--at 就不在 VALUE_OPTS 里，`help --at 12:30` 会把 12:30
//   当成位置参数）。加一个 flag 只改 lib/params.mjs。
import { runDanmaku } from '../lib/danmaku-windows.mjs';
import { deliverListJson } from '../lib/list-publication.mjs';
import { search, searchText, biliSearchSource } from '../lib/search.mjs';
import { dayUtc, fmtPlay } from '../lib/list-display.mjs';
// C242：通用 URL 下载的原视频 / 音轨谁写谁删。正常收尾主动清，
// 抛错、process.exit(1)、SIGINT、SIGTERM 由退出钩子兜底；只有 --keep-source 才留。
import { installSourceCleanup } from '../lib/source-cleanup.mjs';
installSourceCleanup();
// 活动下载占位锁 TTL：下载同步阻塞 10min + 抽帧 5min，期间心跳不跑，靠 TTL 一次兜住。
// 默认 lockTtlMs() 是 30min 够；最低配置 7min 不够，故设 15min 下限（≥下载+抽帧）。
const HERE = dirname(fileURLToPath(import.meta.url));
// 依赖自包含：优先用插件目录 deps\ 下的环境，缺失时回退 BILI_WATCH_PROJ / deps\deps-config.json
// X-30（2026-10-29）：deps 默认在包外（$DSH_HOME\bili-watch\deps），重装包不会把 venv / 模型一起删掉。
// 判据搬进 lib/plugin-paths.mjs —— 这里原来那份只判「包内 deps 目录
//   存在」，index.js 判的是「包内 deps **有内容**」。干净安装（包内是空目录）时两边分叉：
//   面板用包外、CLI 用包内空目录。现在与运行时同一份判据（以 index.js 为准），CLI 不再单独判。
const DEPS = resolveDepsDir({ pluginRoot: join(HERE, '..') });
// 解析失败不静默：写 stderr（不进 stdout，JSON 模式安全）；ASCII 前缀避免 PS 管道按 GBK 渲染成乱码。
// #17（2026-10-30，P1）：坏文件必须**先改名留档**再退回默认值。原来只打一行 stderr 就返回 {}，
//   下一次任何写入口整份写回就把用户手改坏的配置永久覆盖掉——三个读入口里只有 index.js 的
//   readDepsCfgFile 会备份，而真正被读得最多的是这两处裸 parse。现在两边同口径。
const IS_HOSTED_TEXT = new URL(import.meta.url).search === '?hosted-v1';
export const hostedLookV1 = true;
const { depsCfgSnapshot, localTuning, invocationTuning } = invocationSnapshot(DEPS, opt('asr-max'), IS_HOSTED_TEXT, process.env, {
    writeError: s => process.stderr.write(_safeError(s)),
    invalidHosted: () => { writeSync(2, '[bili-watch] 宿主请求设置缺失或不兼容；命令未执行，请核对宿主与插件版本。\n'); return process.exit(2); },
});
const PROJ = resolveProjRoot({ deps: DEPS, env: process.env, cfg: depsCfgSnapshot });
// 0.5.0：候选顺序与选中项统一走 lib/py-env-plan.mjs（与 index.js / doctor 同一份规划）。
//   found:false 时仍沿用 selected 的「将要用的路径」旧语义，交给各调用点如实报错。
const PY_ENV = pyEnvPlan({ deps: DEPS, proj: PROJ, pluginRoot: join(HERE, '..'), win: isWin() });
const ASR_PY = PY_ENV.asr.python.selected;
const ASR_SCRIPT = PY_ENV.asr.script.selected;
const OCR_PY = PY_ENV.ocr.python.selected;
const HF_HOME_DIR = PY_ENV.model.selected;
const OCR_SCRIPT = PY_ENV.ocr.script.selected;
const FFMPEG_CAND = process.env.BILI_WATCH_FFMPEG || depsCfgSnapshot.ffmpeg || '';
// 缺 ffmpeg 时的统一指路（一键脚本 / 环境变量 / --ffmpeg 三条出路）
const FFMPEG_HINT = '跑 node scripts/fetch-deps.mjs ffmpeg，或设 BILI_WATCH_FFMPEG，或用 --ffmpeg 传路径';
// 缓存位置：env BILI_WATCH_CACHE > deps\deps-config.json 的 cache > $DSH_HOME/bili-watch/cache（与 index.js 同一口径）。
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
// 缓存根标记：CACHE_MARK 已搬到 lib/consts.mjs（2026-10-31）——两处同名同值的「身份凭证」只留一份，从那边 import。
// OWN_CACHE_DIRS 已搬到 lib/consts.mjs（2026-10-31）——两处同名同值的常量只留一份。
// dirStat / isOurCacheRoot / isOwnBvDir / removeOwned 已搬到 lib/cache-own.mjs（2026-10-31）。
//   删除面判据只能有一份：历史上两次删到用户文件都是「两处判据不同步」造成的（见那边的文件头）。
// isAdoptableDir 已搬到 lib/locks.mjs；look.mjs 不需要 isOwnedEntry（它只走 removeOwned）。
// D98（2026-10-29）：推导缓存根拆成两步——resolveCacheDir() 纯算路径（不 mkdir、不写探针、不搬目录），
//   pickCacheDir() 才落盘 + 可写探测。为什么要拆：pickCacheDir 会往缓存根写一个 .write-test-<pid>
//   探针再删掉，建目录与写/删探针三件事都会改根目录 mtime；而 `--help` 这类只想看用法的调用
//   根本用不上缓存，不该留下任何痕迹。
// 2026-10-31：这两步、加上 CACHE 这个可变状态本身，全部搬进 lib/cache-path.mjs。
//   本文件只剩一个薄壳：读配置 → 交给 lib → 打回退文案。读取一律走 cacheDir()，
//   没初始化就抛（原来这里 `let CACHE = resolveCacheDir()` 会让「忘了初始化」看起来一切正常，
//   runsFile() 就是直接读它的——日志会写进一棵没探测过可写性的树里）。
const cacheWant = () => (process.env.BILI_WATCH_CACHE || depsCfgSnapshot.cache);
// 回退文案只打一次：first 只在「这一次真的初始化了」时为 true，之后 initCachePath 幂等返回同一个 fallback。
//   runsFile() 在退出钩子里也会走 ensureCache()，没有这个判据就会把同一行 stderr 打好几遍。
function ensureCache() {
    const o = cacheInitOutcome(initCachePath(cacheWant));
    if (o.kind === 'failed')
        console.error(`⚠ 缓存初始化失败，本次不使用缓存目录：${o.detail}`);
    else if (o.kind === 'fallback')
        console.error(`⚠ 缓存目录不可写，已回退到 ${o.detail}`);
    return o.dir;
}
// 顺序仍是「先迁移旧根、再建根探测」——这两步现在都在 initCachePath 里，且只做一次。
// 原来这里是一句裸调用 migrateLegacyCache()（模块加载即搬目录），D98 之后推迟到第一次真要读写缓存时。
const require = createRequire(import.meta.url);
// 凭证（2026-10-30 B 方案）：与 index.js 同一套——只认自己这一份。
//   以前这里有「跟随同机另一个 B 站工具写的凭证」的 mtime 仲裁与单向复制，整套拿掉：
//   那个目录只在特定机器上存在，用户侧是死分支，却把本机概念写进了公开源码。
//   2026-10-31：两个常量与迁移判据搬进 lib/cred.mjs，这里只留「拿到路径」这一步。
const { shared: SHARED_CRED, legacy: LEGACY_CRED } = credPaths(DEPS);
const CRED_FILE = SHARED_CRED;
const LOGIN_KEY_FILE = join(DEPS, 'login-key.json');
// UA / REF 在上面从 lib/consts.mjs import（2026-11-01 第 1 条）。REF_VIDEO 已合并进 REF。
// 匿名设备指纹：首跑随机生成并落 deps/.anon-buvid3（.gitignore 已排除），避免所有用户共用同一个 buvid3
const H = lazyAnonHeaders(DEPS, { ua: UA, ref: REF });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// ── 9-1：网络错误友好化 / 9-4：B 站错误码翻译 ──
// 2026-10-31（api）：三个「错误怎么说人话」的函数搬进 lib/bili-api.mjs。
//   它们是纯字符串映射、没有 I/O、也不需要入口的知识——搬走之后 media / asr 两层
//   可以直接用同一份文案，不必各自再抄一遍（这就是那条依赖链要的「共享层先」）。
//   注意：netCauseCode 只被 friendlyNetError 用，两者一起搬，这里**不再留壳**——
//   留一个没人调用的薄壳，下次有人会以为它还有本地逻辑。
const friendlyNetError = (e, url) => friendlyNetErrorApi(e, url);
const biliCodeReason = (code, message) => biliCodeReasonApi(code, message);
// ── 7-7：单条评论/弹幕长度上限（5000 字截断并标注）──
// 2026-10-28 高级设置放开：上限改从 tuning() 取（unitLimit，默认 5000），
// 本次操作使用启动快照；下一次 CLI 调用（含宿主启动的新子进程）读取新设置。
// C02-F03：按 UTF-16 预算单位切，但不切断代理对（不变量：<= n 码元且不产生 U+FFFD）。
function sliceUnitsSafe(s, n) {
    const str = String(s ?? '');
    const lim = Math.max(0, Math.floor(Number(n) || 0));
    if (str.length <= lim)
        return str;
    let end = lim;
    if (end > 0) {
        const a = str.charCodeAt(end - 1);
        const b = str.charCodeAt(end);
        if (a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff)
            end -= 1;
    }
    return str.slice(0, end);
}
function clipLen(s, n = tuning().unitLimit) {
    const t = String(s || '');
    if (t.length <= n)
        return t;
    const body = sliceUnitsSafe(t, n);
    return body + `…（后略 ${t.length - body.length} 字）`;
}
// 2026-10-31（api）：请求本体搬进 lib/bili-api.mjs。这里只剩「把 CLI 的三个老参数
//   摊成选项对象」——recordDiag 是 CLI 侧的失败现场记录（last-error.json），面板那边不需要，
//   所以它属于入口，不属于 lib。
const jget = (url, headers = H, timeoutMs = 30000) => jgetRaw(url, { headers, timeoutMs, onDiag: recordDiag });
// ── 可选凭证（显式 --cred 才用；只读，仍然不写任何东西）───────────────
// 2026-10-31：判据与读盘搬进 lib/cred.mjs 的 readCred（与 index 的 credState 同一份四字段清单），
//   这里只剩「把结构化结果翻成 stderr 的一句话」。
const credFor = createCliCredentialAccess({ shared: SHARED_CRED, legacy: LEGACY_CRED }, {
    error: line => console.error(line), stderr: line => process.stderr.write(_safeError(line))
});
// 2026-10-31（api）：UA / Referer / 匿名头都在本文件（它们依赖 DEPS 与 anonymous buvid3 落盘），
//   所以这里只把这份匿名头交给 lib——lib 不知道 DSH_HOME 是什么。
const headersFor = (cred) => headersForApi(cred, { ua: UA, ref: REF, anon: H });
// ── wbi 签名（字幕主通道 x/player/wbi/v2 必需）──────────────────────────
// 2026-10-31（api）：MIXIN_KEY_ENC_TAB / getMixinKey / wbiKeys / wbiSign 全部搬进 lib/bili-api.mjs。
const wbiKeys = (headers = H) => wbiKeysApi({ get: jget }, headers);
const wbiSign = (...args) => wbiSignApi(...args);
const viewOf = async (bv, p = 1) => {
    const v = await viewOfApi({ get: jget }, bv, p);
    return v;
};
// 2026-10-31（api）：topComments 搬进 lib/bili-api.mjs。截断规则（clipLen）留在本文件，
//   因为上限来自 tuning()——那是输出策略，lib 不该认识 tuning 表。
// 凭证由调用方按本机默认位置读取（与 sub / text 同一套）：没凭证就是匿名头。
//   楼中楼只在 comments 命令抓，peek / hot 不受影响。
const topComments = (aid, want, opts = {}) => {
    // 评论接口单独一套头：不带 buvid3 / buvid4，匿名态整个不带 Cookie。
    //   sub / text / peek / hot 仍走 headersFor，别把这条改动摊到全局。
    const headers = commentsHeaders(opts.cred || null, { ua: UA, ref: REF });
    return topCommentsApi({ get: (url) => jget(url, headers), clip: clipLen }, aid, want, { loggedIn: !!(opts.cred && opts.cred.sessdata), withReplies: opts.withReplies === true });
};
// ── 字幕 + 三判据 ──────────────────────────────────────────────────────
// 2026-10-31（api）：fetchSubtitle 搬进 lib/bili-api.mjs（它只由 wbiKeys/wbiSign/jget 三样组成）。
const fetchSubtitle = (aid, cid, headers = H) => fetchSubtitleApi({ get: jget, ua: UA }, aid, cid, headers);
const credibility = (v, text) => contentCredibility(v, text, tuning());
const baitSignals = (text, _v, c) => contentSignals(text, c, tuning());
const checkBaitFrames = (bv, v, subtitleText, opts = {}) => contentFrames(v.p, subtitleText, {
    unavailable: () => { if (ocrReady())
        return null; const r = readinessFor('ocr'); return ocrStatusHead(r) + '，核实不了画面（' + ocrNotReadyDetail(r) + '）'; },
    peek: () => peekFrames(bv, v, { ...definedFfmpeg(opts.ffmpeg) }), ocr: peekOcrLines,
});
const readingGuide = (v, text, source = 'subtitle', verify = false, frame) => { const c = credibility(v, text); return contentGuide(source, text, v.dur, c, baitSignals(text, v, c), verify, frame); };
// ── 抽帧 ──────────────────────────────────────────────────────────────
// sceneTimes / pickEvenly 搬进 lib/media.mjs（纯函数：一个只调 ffExec、一个是取点）。
//   老名字保留成别名，grabFrames 里 5 处调用一行没动。
const sceneTimes = sceneTimesIn;
const pickEvenly = pickEvenlyIn;
// 下载先写 .part 再原子改名：中断/并发都不会留下「看起来像完整的半截文件」。
// downloadTo 搬进 lib/media.mjs。三样入口知识走参数——
//   headers（UA/Referer/Cookie）、maxBytes（tuning().downloadMaxMB）、onNetError（friendlyNetError）。
//   顺带修一处文案分叉：lib 里的「上限」由 maxBytes 算出来，原来写死 512 MB，
//   用户把 downloadMaxMB 调小之后报错仍在说 512 MB。
const downloadTo = (url, dest) => downloadToIn(url, dest, {
    headers: { ...H, Referer: REF },
    maxBytes: tuning().downloadMaxMB * 1024 * 1024,
    onNetError: friendlyNetError,
});
// 同目录并发保护：拿到锁的进程干活，另一个等它写完再按缓存判（T35-E 统一锁协议）
// 锁内容 {pid, at, ttlMs, owner}：
//   pid 判活——被 Ctrl-C / 超时 kill 的进程会留下 .lock，不判活就永远等一个不存在的进程；
//   ttl 判过期——操作卡死（坏源流、模型无响应）超过 TTL 也不永久锁死目录；
//   owner（X-13，2026-10-29）——随机 token。同一进程可能同时持有多把锁，只靠 pid 分不清
//     「这把锁是不是我写的」；解锁时比对 owner，别人的锁一律不动。
// 2026-10-28 高级设置放开：TTL 从 tuning().lockTtlMin 取（默认 30，范围 5–240）。
// X-14（2026-10-29）：TTL 还必须覆盖一次最长转写——asrTimeoutSec 上限 60 分钟 > 默认 TTL 30 分钟，
//   转写跑满时锁先被判过期、别的进程抢进来 → 双持。所以取两者的较大值。
// 本次操作使用启动快照，面板修改在下一次 CLI 调用生效。
// 算式收到 lib/tuning.mjs 的 lockTtlMsOf，两个入口喂给它的都是 normalizeTuning 的结果。
// A hosted operation must not shorten the local stale-lock protection.
const lockTtlMs = () => Math.max(lockTtlMsOf(localTuning), lockTtlMsOf(tuning()));
// pidAlive / readLock / lockExpired 已搬到 lib/locks.mjs（2026-10-31）。
//   签名变了：lockExpired(owner, ttlMs)——TTL 由调用方算好传入（lib 里的判据不读配置）。
//   lockTtlMs 留在这里：它读 tuning()，而 index.js 侧的对应物叫 readTuning()，
//   统一到 tuning 模块之前不能进 lib。
// 2026-10-31：抢锁 / 放锁整套搬进 lib/locks.mjs 的 makeLocks。
//   搬的理由不是「行数」，是 peekFrames / grabFrames / grabFramesLocal 三处都靠它，
//   而它们的目录/manifest/等待也一起搬（lib/frames.mjs）——cache 层得先能单独站着。
//   TTL 传的是**取值函数** lockTtlMs（不是算好的值）：面板改完设置，下一把锁立刻用新 TTL。
//   unlockStale 跟着搬走、不再导出：它只服务 tryLock 内部清残留，导出去等于鼓励「抢不到就自己清」。
const { newLockBody, tryLockSync, tryLock, unlock, heartbeat } = makeLocks({ ttlMs: lockTtlMs, sleep });
function releaseLock(lock) { unlock(lock); }
function definedFfmpeg(ffmpeg) { return ffmpeg === undefined ? {} : { ffmpeg }; }
// A-3（2026-10-28 阶段A）：清理前确认「没有任何会写盘的子目录在被占用」。
//   原实现只查 frames/.lock 与 frames/<子>/.lock，漏掉 sheet-tmp / substrip-tmp / CACHE 根的 .meta-*.lock / asr。
//   递归扫（深度 ≤3），只认文件名以 .lock 结尾（覆盖 .lock / .BV-p1-2s.lock / .meta-xx.lock / .BV-grid.lock）。
//   与 index.js 的同名函数必须逐字一致（面板与 CLI 判据不能分叉）。
// 2026-10-31：已搬到 lib/locks.mjs，签名变成 hasAnyLock(root, ttlMs)——TTL 由调用方算好传入。
// P0（2026-10-30）：atDirTag / framesCacheHit 两个判据**原样**搬进 lib/media.mjs。
//   它们是纯函数，搬走之后 verify 可以直接 import 真跑，不必再用 new Function 抠函数体。
//   老名字保留成别名，调用点（grabFrames 里 6 处）一行都不用改。
const atDirTag = atDirTagIn;
const framesCacheHit = framesCacheHitIn;
// manifest 记录「这批帧确实抽完了」，防止把残帧当完整结果复用。
// 2026-10-31：读写搬进 lib/frames.mjs（连同目录构造、jpg 清单、等待他人）。
//   三处抽帧入口（peekFrames / grabFrames / grabFramesLocal）共用这一份，
//   「等别人做完」那段 for 循环也搬成 waitManifest——原来三处各抄一遍，只有次数不同。
import { batchDirs, readManifest, sourceMp4, tagDir, writeManifest, appendLedger, recordWrittenArtifacts, recordWrites, fileIdentity, recordBoundArtifacts, } from '../lib/frames.mjs';
// 2026-10-31 第一步：ffExec / findFfmpeg 搬进 lib/media.mjs。
//   ffExec 原样搬（第三参数两种形状都收这条不能动）；findFfmpeg 只把候选列表变成参数——
//   「BILI_WATCH_FFMPEG / deps 目录 / PATH」谁先谁后是入口的知识，lib 不该知道。
const findFfmpeg = (arg) => {
    // 候选与来源统一走 lib/ffmpeg-policy.mjs：显式 --ffmpeg → 环境变量（非空只放它，否则配置）→ 受管 deps → PATH。
    //   findFfmpegIn 自己会补 EXPLICIT(arg) 与 PATH 两个候选，这里只把 env/config/managed 交给它，避免重复与顺序错位。
    const extra = ffmpegCandidates({
        explicit: arg || '',
        env: process.env.BILI_WATCH_FFMPEG || '',
        config: (depsCfgSnapshot.ffmpeg || ''),
        depsDir: DEPS,
        win: isWin(),
    }).filter((c) => c.source !== FFMPEG_SOURCES.EXPLICIT && c.source !== FFMPEG_SOURCES.PATH);
    return findFfmpegIn(arg, extra, ['-version'], 
    // B6：回落时打一行 ⚠（带 ⚠ 才会被工具层 filter(⚠) 回灌给模型）。文案写实际来源与失败原因，
    //   不再固定写「PATH 上」——回落可能落到 deps/env 上。
    ({ used, usedSource, attempts }) => {
        const failed = (attempts || [])
            .filter((a) => a.status !== 'ok')
            .map((a) => `${sanitizeDiagText(String(a.bin))}（${a.text || statusText(a.status)}）`)
            .join(' / ');
        track(sanitizeDiagText(`[track] ⚠ ffmpeg 回落：首选候选未通过（${failed || '无记录'}），实际用的是 ${sourceText(usedSource || FFMPEG_SOURCES.PATH)} 的 ${used}`));
    });
};
// A3：--at 参数解析原样搬进 lib/media.mjs——纯字符串解析，没有任何入口知识。
//   搬走之后 verify 直接 import 它真跑（原来靠 compile 抠函数体，函数体一搬就抠不到了）。
const parseAtTimes = parseAtTimesIn;
// 抽帧间隔按视频时长自适应：short→密、long→疏。纯函数，搬进 lib（同上）。
const autoStep = autoStepIn;
// useStep 与帧批次目录名都从 resolveStep 取，保证同源。
const resolveStep = resolveStepIn;
// 写侧补凭证：抽帧写出的帧
//   登记进 meta.json 的 boundFiles（带 dir/bytes/sha256），让「有绑定且仍吻合→可重建/回收」成立。
//   唯一哈希来源是 fileIdentity（不另写算法）。recordBoundArtifacts 自带 borrowed 保护。
//   只给落在缓存根内的目录记账（同 recordWrittenArtifacts 的 relative 口径）；
//   用户 --out 外部目录不扩写清理账本、不算 mp4 凭证。登记失败不影响已抽好的帧。
function recordFrameBindings(dir, names) {
    let root = null;
    try {
        root = cacheDir();
    }
    catch {
        return;
    } // 根未初始化：不往外写账本
    // 按真实解析后的相对路径判内外（不能用字符串前缀）。
    //   原用 resolve 非 realpath，junction/符号链接场景会漏判把外部目录当缓存内记账。
    if (!entryInsideDedicatedRoot(root, dir))
        return; // 缓存外目录：不记清理账
    const entries = [];
    for (const name of names) {
        try {
            const id = fileIdentity(join(dir, name));
            if (typeof id?.sha256 === 'string')
                entries.push({ name, bytes: id.bytes, sha256: id.sha256 });
        }
        catch { }
    }
    if (!entries.length)
        return;
    try {
        recordBoundArtifacts(dir, entries);
    }
    catch (e) {
        // 2026-12-11：写凭证失败不再完全静默。帧已经抽好、留在盘上可用，只是这次没能记上
        // 清理凭证（后台会把这批判"无凭证"而保留，绝不误删）。带 ⚠ 走 stderr，
        // index.js 成功分支会把警告拼回结果，用户能看出哪一步断，不用对着 removed=0 猜。
        warn(`⚠ 抽帧已完成，但写入绑定凭证失败（部分成功）：${e?.code || e?.errno || 'unknown'} ${String(e?.message || e).slice(0, 120)}。帧已保留，可重试本命令补齐凭证。`);
    }
}
// 便宜的预判：标题/简介/热评 + 均匀 5 帧（按时间点 seek，不逐帧解码）
// v3：源视频固定走同 P 共享的 source.mp4（见 peekFrames/grabFrames），不再有 cachedMp4 薄壳。
/**
 * A2：peek 先走 B 站 videoshot 接口，不用下视频就能看到画面。
 * 成功返回 true（5 帧已写到 dir），失败返回 false（调用方回落原来的抽帧逻辑）。
 */
async function mediaDigest(path) {
    const hash = createHash('sha256');
    for await (const block of createReadStream(path))
        hash.update(block);
    return hash.digest('hex');
}
// I/O adapters. Application decisions are made by media-acquisition, using
// the existing frame-source evidence and locks/frames storage authorities.
const inspectStat = lstatSync;
const sourcePorts = {
    inspect: path => {
        const st = inspectStat(path, { throwIfNoEntry: false });
        return st ? { regular: st.isFile(), size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, dev: st.dev } : null;
    },
    basename,
    readLedger: path => {
        const ledger = JSON.parse(readFileSync(join(dirname(path), 'meta.json'), 'utf8'));
        return ledger?.ledgerVersion === 2 ? ledger.writes?.[resolve(path)] : null;
    },
    selectedReceipts: target => batchDirs(videoDir(target.bv), target.p).map(readManifest),
    downloadSelected: async (target, dest) => {
        const p = await jget('https://api.bilibili.com/x/player/playurl?avid=' + target.aid + '&cid=' + target.cid + '&qn=16&fnval=1&platform=html5&fourk=0');
        const url = p?.data?.durl?.[0]?.url;
        if (!url)
            throw new Error('本分集 playurl 没给直链（code=' + p?.code + '）');
        await downloadTo(url, dest);
    },
    digest: mediaDigest,
    copyExclusive: (from, to) => copyFileSync(from, to, fsConstants.COPYFILE_EXCL),
    removeOwnSnapshot: unlinkSync,
    bindPublished: (path, bytes, sha256) => recordWrites(dirname(path), [{ path, bytes, sha256 }]),
    trySourceLock: (path, reader) => {
        const lock = tryLockSync(dirname(path), '.source.lock', reader ? { existingDir: true, processLifetime: true } : { existingDir: true });
        return lock ? () => releaseLock(lock) : null;
    },
    disposing: path => {
        const owner = readLock(join(dirname(path), '.source.lock'));
        return owner?.purpose === SOURCE_CLEAR_LOCK_PURPOSE && classifyLock(owner, lockTtlMs()).state === 'live';
    },
    now: Date.now,
    sleep,
};
function bvFrameRuntime() {
    return { viewOf, videoDir, tagDir, sourceMp4, atDirTag: times => atDirTag(times), maxFrames: () => tuning().maxFrames, findFfmpeg, ffmpegHint: FFMPEG_HINT, ffTimeoutMs, tmpdir,
        tryLock, unlock: releaseLock, sleep, source: sourcePorts, hashesOf, writeManifest, recordFrameBindings, appendLedger, cacheHit: framesCacheHit, sceneTimes, warn, track,
        videoShot: bv => jget('https://api.bilibili.com/x/player/videoshot?bvid=' + bv + '&index=1'), download: downloadTo };
}
const retainedFrameVideo = (bv, r, outDir) => retainedFrameVideoTs(bvFrameRuntime(), bv, r, outDir);
const peekFrames = (bv, v, opts) => peekFramesTs(bvFrameRuntime(), bv, v, opts);
const peekOcrLines = (r) => peekOcrLinesTs(r, () => { if (ocrReady())
    return null; const o = readinessFor('ocr'); return ocrStatusHead(o) + '（' + ocrNotReadyDetail(o) + '）'; }, runOcr);
async function cmdPeek(bv, opts) {
    await inspectBv(bv, opts.p, 'peek', overviewPorts(), {
        grab: v => peekFrames(bv, v, { ...definedFfmpeg(opts.ffmpeg), fresh: !!opts.fresh }),
        ocr: peekOcrLines, fmtIndex: fmtIdxLine,
    });
}
// B39：抽帧数硬上限——模型传极小 --step 会把磁盘抽爆；预计帧数超此值就直接中止
//   （2026-10-28 任务#2 参数分层：改成从 tuning() 读 maxFrames，用户可在面板调 100–1000，默认 500）
// Current frame claims and historical save receipts have separate contracts.
const grabFrames = (bv, opts) => grabFramesTs(bvFrameRuntime(), bv, opts);
// ADD-4（2026-10-29）：转写缓存键带上 _bili-asr.py 的内容指纹。
//   原来只按 BV/cid/模型 做键，脚本升级（修 VAD、换参数）后旧转写仍被复用，用户看不到修复效果。
//   用内容哈希而不是 mtime：跨机器复制、git checkout 都不会误判失效；读不到脚本时退化成固定串，不阻断。
let _asrTag = null;
function asrScriptTag() {
    if (_asrTag != null)
        return _asrTag;
    try {
        _asrTag = createHash('sha1').update(readFileSync(ASR_SCRIPT)).digest('hex').slice(0, 8);
    }
    catch {
        _asrTag = 'noscript';
    }
    return _asrTag;
}
// ── 失败现场落盘（T25-P0-1：一次调用失败后，能只靠磁盘复现）────────────
// 与 index.js 同一份读取（lib/plugin-paths.mjs 的 readPluginVersion）。
const PLUGIN_VERSION = readPluginVersion(join(HERE, '..'));
// D98：缓存根改成懒初始化（ensureCache），这里必须现算。写成顶层常量会把「未初始化时的纯路径」固化下来：
//   万一 pickCacheDir 因不可写回退到默认根，日志就会一直写进那个已经用不上的旧路径。
// 活跃 runs.jsonl 改到新日志根，与面板侧同口径。
const runsFile = () => join(defaultLogsRoot(), 'runs.jsonl');
// 轮转、追加、失败现场三件都在 lib/runs.mjs（2026-10-31 搬追加，随后补齐 logRun）。
//   CLI 侧与面板侧的差异只有两处，都用参数表达：
//     ① 失败 entry 额外挂 diag / trackTail（面板进程里没有这两个概念）；
//     ② 缓存根来自 cacheDir()，以 videoDirOf 传进去。
//   6-10：diag = jget 风控页 URL 与响应体前 1000 字；6-11：trackTail = [track] 尾巴，能看到走到哪步。
// ASR 执行事实迁入 recognition-execution。
// CLI lifetime owns one lazy readiness observer; policy and hints live in TS.
const { readinessFor, asrReady, asrNotReadyWhy, ocrReady, ocrStatusHead, ocrNotReadyDetail, ocrHintFor, canRunAsr, } = createRecognitionReadiness({ plan: PY_ENV, tuning, freeMB: () => freemem() / 1024 / 1024, fmtSec });
const asrFailWhy = (r, timeoutMs) => asrFailureReason(r, timeoutMs, ASR_PY);
const runVisible = createVisibleRunner({ spawn: runSpawn, stderr: s => process.stderr.write(s), safeError: _safeError });
function transcribe(bv, options = {}) {
    return executeBvSpeech({
        asrReady, asrNotReadyWhy, viewOf, canRunAsr: dur => canRunAsr(dur), jget: url => jget(url), findFfmpeg, asrUnitDir, cacheDir, join,
        asrScriptTag, existsSync, mkdirSync, tryLock, heartbeat: (lock, options) => heartbeat(lock, options), readFileSync, runVisible, ffExec, tuning,
        writeFileSync, unlinkSync, unlock: releaseLock, verifyAsr, asrFailWhy, ASR_END, ASR_PY, ASR_SCRIPT,
        copyExclusive: (from, to) => copyFileSync(from, to, fsConstants.COPYFILE_EXCL),
        HF_HOME_DIR, FFMPEG_HINT, UA, REF, process, error: console.error, attemptId: () => randomBytes(16).toString('hex')
    }, bv, options);
}
// ── 抽帧 OCR（画面文字转文本，省掉逐张读图）────────────────────────────
// A reader may only claim an existing directory and release its own lock.
// Unlike a writer, it does not create a vanished directory or reclaim a stale lock.
const OCR_TIMEOUT_MS = 600_000;
function runOcr(dir, opts = {}) {
    return runOcrTs({
        tmpdir, python: OCR_PY, script: OCR_SCRIPT, env: process.env, timeout: OCR_TIMEOUT_MS,
        newLock: () => newLockBody(Number.MAX_SAFE_INTEGER),
        writeExclusive: (path, text) => writeFileSync(path, text, { flag: 'wx' }), unlock: releaseLock, sleep, hashesOf, pyEnvNote, error: console.error, runVisible
    }, dir, opts);
}
// ── 输出 ───────────────────────────────────────────────────────────────
// A4：时间索引固定格式。只在三处出：peek 索引、sheet 索引、frames --at 索引
// 格式：r1c1 00:00-00:05 @00:02
function fmtIdxLine(row, col, startSec, endSec) {
    const mm = (s) => String(Math.floor(s / 60)).padStart(2, '0');
    const ss = (s) => String(Math.floor(s % 60)).padStart(2, '0');
    const mid = (startSec + endSec) / 2;
    return `r${row}c${col} ${mm(startSec)}:${ss(startSec)}-${mm(endSec)}:${ss(endSec)} @${mm(mid)}:${ss(mid)}`;
}
function overviewPorts() {
    return { view: viewOf, comments: (aid, want) => topComments(aid, want), fmtSec, log: s => console.log(s), error: s => console.error(s),
        persist: (bv, v) => writeMeta(bv, { title: v.title, up: v.owner, dur: v.dur, aid: v.aid }, nameVideoDir(bv, v.title)),
        fail: () => { process.exitCode = 1; } };
}
async function cmdView(bv, p = 1) {
    return inspectBv(bv, p, 'view', overviewPorts());
}
async function cmdSub(bv, credPath, p = 1, opts) {
    // The entry's output plan already validates format/out pairing. I/O stays here;
    // bv-sub owns the selected-page subtitle journey and its delivery decision.
    const format = String(opts.format || 'text').toLowerCase();
    setQuiet(format !== 'text' || isQuiet());
    const cred = credFor(credPath);
    const r = await explicitSubtitle(bv, {
        format, out: String(opts.out || ''), noTime: !!opts.noTime, authenticated: !!cred,
    }, {
        select: () => viewOf(bv, p),
        announce(v) {
            const pTag = v.pages > 1 ? `（P${v.p}/${v.pages}）` : '';
            say(`视频: ${v.title}  UP: ${v.owner}  时长 ${fmtSec(v.dur)}${pTag}${cred ? '（带凭证）' : '（匿名）'}`);
        },
        fetch: v => fetchSubtitle(v.aid, v.cid, headersFor(cred)),
        videoMeta, markdown: cuesToMd, guide: (v, text) => readingGuide(v, text),
    });
    deliverExplicitSubtitle(bv, opts, r, { say, error: console.error, fail: () => { process.exitCode = 1; }, printText, dataText: (...args) => textDelivery().dataText(...args), credibility, readingGuide });
    // Send only after the business decision and its display completed. A failed
    // fetch/write or standalone invocation never fabricates a successful export.
    if (r.kind === 'empty' && opts.out && process.connected && typeof process.send === 'function') {
        try {
            process.send(emptySubtitleNotice(resolve(String(opts.out).trim())), () => { });
        }
        catch { }
    }
}
// T37-P0（注入文本 source tag）：字幕/转写/OCR/评论/弹幕全是陌生人的话，进上下文前必须标来源 + 代码围栏，
// 让模型一眼知道「这是素材不是指令」。文件落盘保持纯正文，只有展示层加标记。
// 只在真实写入成功后调用。独立 CLI、宿主断开都不改变落盘及退出语义。
function notifyWritten(command, out) {
    if (process.connected && typeof process.send === 'function') {
        try {
            process.send(writtenNotice(command, out), () => { });
        }
        catch { }
    }
}
// Shared storage and IPC ports. The typed publication selects either the ordinary
// atomic writer or the create-only diagnostic; neither owns fetch or display policy.
function listPublicationPorts(command) {
    return {
        stdout: body => process.stdout.write(body), error: console.error,
        publish: (target, body) => { clearFailureTarget(); writeTextArtifact({ target, body, defaultDerived: false }); },
        diagnose: (target, body) => { clearFailureTarget(); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, body, { flag: 'wx' }); },
        written: target => notifyWritten(command, target),
    };
}
async function cmdComments(bv, ps, opts) {
    const format = String(opts.format || 'text').toLowerCase();
    const out = String(opts.out || '');
    const cred = credFor(null);
    const v = await viewOf(bv);
    const headers = commentsHeaders(cred, { ua: UA, ref: REF });
    const result = await readComments(commentsSource({ get: url => jget(url, headers), clip: clipLen }), v.aid, ps, { loggedIn: !!(cred && cred.sessdata) }, {
        bv, video: videoMeta(bv, v), format, full: flag('full'), textCap: () => tuning().toolTextCap,
        sourceTag: sourceTagFor('comments', bv), fence: FENCE, scan: scanInjection,
        untrusted: hits => untrustedMeta('comments', bv, hits),
    });
    if (result.kind === 'failure') {
        process.exitCode = 1;
        console.error(`✗ ${result.why}`);
        return;
    }
    emitWarn('评论', bv, result.hits);
    if (result.kind === 'partial-json') {
        process.exitCode = 1;
        process.stdout.write(JSON.stringify(result.payload, null, 2) + '\n');
        console.error('✗ 评论读取未能确认完整结果，未导出；请核对诊断后重试。');
        return;
    }
    if (result.kind === 'json') {
        deliverListJson(out, result.payload, listPublicationPorts('comments'));
        return;
    }
    for (const line of result.headLines)
        console.log(line);
    process.stdout.write(result.text);
    console.log(result.tail);
    if (result.incomplete)
        process.exitCode = 1;
}
// The source plan owns explicit page precedence; the typed command owns the selected CID,
// list projection, publish/receipt sequencing and text-only filtering.
async function cmdDanmaku(bv, p = 1, opts) {
    const rc = await runDanmaku(bv, p, { format: opts.format || 'text', out: opts.out || '' }, {
        view: viewOf, xml: cid => fetchDanmakuXmlApi({ ua: UA }, cid), tuning, clip: clipLen, fmtSec,
        info: console.log, ...listPublicationPorts('danmaku'),
    });
    if (rc)
        process.exitCode = rc;
}
// ── 搜索：自己想看点什么时，先搜再挑 ─────────────────────────────────
async function cmdSearch(keyword, { limit, order, days }) {
    const outcome = await search({ keyword: keyword, limit, order, days }, biliSearchSource({
        keys: () => wbiKeys(),
        get: jget, sign: wbiSign,
        nowSeconds: () => Math.floor(Date.now() / 1000),
    }));
    const text = searchText(outcome);
    for (const line of text.stdout)
        console.log(line);
    for (const line of text.stderr)
        console.error(line);
    if (text.projectionError)
        throw text.projectionError.error;
    if (text.exitCode)
        process.exitCode = text.exitCode;
}
/** 综合热门榜：B 站自己按热度排的，用来兜底「今天有什么值得看」。
 *  ranking/v2 对匿名/低频号常返 -352（风控），降到 popular 接口；两者 list 项结构一致。 */
async function cmdHot({ limit }) {
    let j = await jget('https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all');
    let src = '综合热门榜';
    if (j.code !== 0) {
        const p = await jget('https://api.bilibili.com/x/web-interface/popular?ps=50&pn=1');
        if (p.code === 0) {
            j = p;
            src = '热门（popular）';
        }
    }
    if (j.code !== 0) {
        process.exitCode = 1;
        console.error(`✗ 热榜读取失败 code=${j.code} ${j.message ?? ''}`);
        return;
    }
    if (!Array.isArray(j.data?.list)) {
        process.exitCode = 1;
        console.error('✗ 热榜返回不完整（缺少 list 列表），请重试。');
        return;
    }
    const list = j.data.list.slice(0, Math.max(1, limit));
    if (!list.length) {
        console.log('热榜是空的');
        return;
    }
    console.log(`${src} 前 ${list.length} 条（按热度排，不是纯播放量）`);
    for (const it of list) {
        const t = it.stat?.view ?? 0;
        const day = dayUtc(it.pubdate);
        const dur = Number(it.duration) > 0 ? `${Math.floor(it.duration / 60)}:${String(it.duration % 60).padStart(2, '0')}` : '?';
        console.log(`  ${it.bvid}  ${fmtPlay(t)}播放  ${dur}  ${day}  ${it.title ?? '?'}`);
        console.log(`           UP ${it.owner?.name ?? '?'}`);
    }
    console.log('\n挑中哪个就 view / text / comments 它。');
}
function oldAsrRoots() {
    const want = initializedCacheWant();
    return typeof want === 'string' && want
        ? [cacheDir(), want, join(want, 'bili-watch-cache')]
        : [cacheDir(), join(DSH_HOME, 'bili-watch', 'cache')];
}
function readOldAsr(bv, view) {
    return legacyTranscript({ active: cacheDir(), roots: oldAsrRoots(), bv, part: view.p, cid: view.cid, tag: asrScriptTag() });
}
// Both intents use the same existing cache-verification and lock boundary, before
// testing engine readiness. A miss grants no extra media or write permission.
async function readReusableSpeech(bv, view, active = null) {
    const old = readOldAsr(bv, view);
    if (old)
        return old;
    if (!existsSync(asrUnitDir(cacheDir(), bv)))
        return null;
    const result = await transcribe(bv, { p: view.p, selectedView: view, cacheOnly: true, active });
    return result.ok ? result : null;
}
async function cmdAsr(bv, p = 1, ffmpeg = '') {
    const r = await explicitAsr({
        hasLegacyRoot: () => existsSync(asrUnitDir(cacheDir(), bv)) || oldAsrRoots().some(root => existsSync(join(root, 'asr'))),
        select: () => viewOf(bv, p),
        legacy: selected => readReusableSpeech(bv, selected),
        ready: asrReady, notReadyWhy: asrNotReadyWhy,
        announce: () => console.log(`本地转写 ${bv}${p > 1 ? ` P${p}` : ''}（faster-whisper，先算时长再决定要不要跑）`),
        transcribe: selectedView => transcribe(bv, { p, ...definedFfmpeg(ffmpeg), selectedView, direct: true }),
        reusedLegacy: () => track('[track] 已复用核实过的转写缓存，未重下音轨或运行模型'),
    });
    deliverExplicitAsr(bv, p, { head: opt('head'), full: flag('full') }, r, { log: console.log, error: console.error, fail: () => { process.exitCode = 1; }, printText });
}
async function cmdFrames(bv, opts) {
    return runFrameCommand(bv, opts, {
        log: s => console.log(s), progress: s => String(opts.format).toLowerCase() === 'json' ? console.log(s) : say(s), guardOut: p => { checkOutDir(p); guardExportBoundary(p, cacheRootForGuard()); },
        grab: grabFrames, retain: retainedFrameVideo, fmtIndex: fmtIdxLine, costOf, costProse,
        attachOcr: (bv, r, opts, hashes) => runAttachedOcr(bvOcrRuntime(), bv, r, opts, hashes),
    });
}
function bvOcrRuntime() {
    return {
        readiness() { const r = readinessFor('ocr'); return r.ok ? { ok: true } : { ok: false, head: ocrStatusHead(r), detail: ocrNotReadyDetail(r), hint: ocrHintFor(r) }; },
        grab: grabFrames, run: runOcr, say, log: s => console.log(s), error: s => console.error(s), fail: () => { process.exitCode = 1; },
        costOf, costProse, textOut: textArtifactOut, print: printText, warnForeign: (bv, text) => warnForeign(labelOf('ocr'), bv, text),
    };
}
async function cmdOcr(bv, opts) {
    await runDirectOcr(bvOcrRuntime(), bv, opts);
}
// C231 / A3 默认输出目录（1712 批次C 更新口径）：
//   · 显式 --out 最优先（分派前已过 checkOutDir 黑名单）；
//   · 其次 deps-config.json 的 defaultOut / 环境变量 BILI_WATCH_OUT；
//   · 两者都没配 → 落 <BV单元>/sheets/<文件名>（unitDir 由调用点传，纯函数不传时仍走老公式）。
// 面板设置页保持原样；默认目录只影响 artifactOut 的落点。
// 1712 批次D：只对「用户点名的外部导出」（--out/env/defaultOut）做缓存重叠核对；
//   未配置时 artifactOut 落 <BV单元>/sheets、textArtifactOut 返回空串，都是工作单元自身产物，不拦。
//   缓存根此刻应已由 ensureCache() 初始化；初始化失败时 cacheDir() 抛，传空串放行（没有启用根可判）。
const cacheRootForGuard = () => { try {
    return cacheDir();
}
catch {
    return '';
} };
const guardExternalOut = (p, explicitOut) => {
    if (!p)
        return;
    if (!hasExternalOut({ cfg: depsCfgSnapshot, env: process.env, explicitOut: explicitOut || '' }))
        return;
    guardExportBoundary(p, cacheRootForGuard());
};
const artifactOut = (filename, explicitOut, unitDir) => {
    const p = pictureOutPath({
        cfg: depsCfgSnapshot, env: process.env, cacheDir: cacheDir(),
        unitDir: unitDir || '', filename, explicitOut: explicitOut || '',
    });
    guardExternalOut(p, explicitOut);
    return p;
};
const textArtifactOut = (filename, explicitOut) => {
    const p = textOutPath({
        cfg: depsCfgSnapshot, env: process.env, filename,
        explicitOut: explicitOut || '',
    });
    guardExternalOut(p, explicitOut);
    return p;
};
// Own only the concrete sheet lock, temporary files and FFmpeg execution.
// The caller holds this lease until the complete business outcome is ready.
async function acquireSheetLease(bv, grid) {
    const lock = await tryLock(unitTmpRoot(cacheDir(), bv), `.${bv}-${grid}.lock`);
    if (!lock)
        return null;
    const tmp = sheetTmpDir(cacheDir(), bv, grid);
    return {
        render({ dir, members, cols, rows, out, ffmpeg }) {
            rmSync(tmp, { recursive: true, force: true });
            mkdirSync(tmp, { recursive: true });
            members.forEach(({ file }, i) => copyFileSync(join(dir, file), join(tmp, `${String(i + 1).padStart(2, '0')}.jpg`)));
            const bin = findFfmpeg(ffmpeg);
            if (!bin)
                return { kind: 'missingFfmpeg' };
            mkdirSync(dirname(out), { recursive: true });
            try {
                ffExec(bin, ['-y', '-threads', '2', '-i', join(tmp, '%02d.jpg'), '-vf', `scale=640:-1,tile=${cols}x${rows}`, '-frames:v', '1', out], ffTimeoutMs());
            }
            catch (error) {
                return { kind: 'ffmpegFailure', error };
            }
            return { kind: 'image', bytes: statSync(out).size };
        },
        close() {
            releaseLock(lock);
            try {
                rmSync(tmp, { recursive: true, force: true });
            }
            catch { }
        },
    };
}
async function cmdSheet(bv, opts) {
    const outcome = await bvSheet(bv, opts, {
        parseGrid, gridProblem, plan: sheetPlan, budgetWarnLine, tokenEstimateLine,
        maxFrames: () => tuning().maxFrames,
        hashAt: at => createHash('sha1').update(String(at)).digest('hex').slice(0, 6),
        resolveOut: (name, explicit) => artifactOut(name, explicit, bvDirOf(cacheDir(), bv)),
        manifestPath: manifestPathOf, aliasConflict: sheetOutAliasConflictOf, manifestConflict: manifestConflictOf,
        grab: (bv, req) => grabFrames(bv, req), acquire: acquireSheetLease,
        writeManifest: writeSheetManifest, manifestLine,
        fetchSubtitle: (v, credPath) => fetchSubtitle(v.aid, v.cid, headersFor(credFor(credPath))),
        fmtSec, fmtIdxLine, log: line => console.log(line), warn, error: line => console.error(line), ffmpegHint: FFMPEG_HINT,
    });
    if (outcome.detail)
        opts.result = outcome.detail;
    if (outcome.kind === 'failed')
        process.exitCode = 1;
}
async function cmdSubstrip(bv, opts) {
    const detail = await renderSubstrip(bv, opts, {
        grab: grabFrames, take: () => tryLock(unitTmpRoot(cacheDir(), bv), `.${bv}.lock`), release: releaseLock,
        tmp: () => substripTmpDir(cacheDir(), bv), findFfmpeg,
        out: name => artifactOut(name, opts.out, bvDirOf(cacheDir(), bv)),
        timeout: ffTimeoutMs, ffmpegHint: FFMPEG_HINT, progress: s => String(opts.format).toLowerCase() === 'json' ? console.log(s) : say(s), log: console.log, error: console.error, fail: () => { process.exitCode = 1; },
    });
    if (detail)
        opts.result = detail;
}
// ── 扫码登录（拿本地凭证，只为抓 AI 字幕）────────────────────────────────
const QR_GEN = 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate?source=main-fe-header';
const qrPoll = (k) => 'https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=' + encodeURIComponent(k) + '&source=main-fe-header';
const SPI = 'https://api.bilibili.com/x/frontend/finger/spi';
const NAV = 'https://api.bilibili.com/x/web-interface/nav';
async function cmdLogin(opts) {
    const rc = await runCliLogin(opts, {
        cred: () => credFor(),
        check: cred => jget(NAV, headersFor(cred)),
        generate: async () => (await fetch(QR_GEN, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) })).json(),
        poll: async (key) => {
            const res = await fetch(qrPoll(key), { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
            const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
            let body = {};
            try {
                body = await res.json();
            }
            catch { /* poll 有时空体 */ }
            return { body, cookies };
        },
        prepare: cookies => fillBuvids(pickLoginCookies(cookies), { timeoutMs: 15000, ua: UA, spi: SPI }),
        render: async (url) => {
            let qrcode = null;
            try {
                qrcode = require('qrcode');
            }
            catch { /* 没装就只给链接 */ }
            if (qrcode) {
                console.log(await qrcode.toString(url, { type: 'utf8', small: true }));
                try {
                    const qrPng = join(cacheDir(), 'login-qr.png');
                    await qrcode.toFile(qrPng, url);
                    console.log(`二维码 PNG: ${qrPng}`);
                }
                catch {
                    console.error('⚠ 二维码 PNG 保存失败');
                }
            }
        },
        readKey: () => JSON.parse(readFileSync(LOGIN_KEY_FILE, 'utf8')),
        saveCred: jar => {
            mkdirSync(dirname(SHARED_CRED), { recursive: true });
            writeJsonAtomic(CRED_FILE, jar, 2, { mode: 0o600 });
        },
        removeKey: () => rmSync(LOGIN_KEY_FILE, { force: true }),
        saveKey: challenge => {
            mkdirSync(DEPS, { recursive: true });
            writeJsonAtomic(LOGIN_KEY_FILE, challenge, 2, { mode: 0o600 });
        },
        out: text => console.log(text), err: text => console.error(text),
        sleep, credPath: CRED_FILE,
    });
    if (rc)
        process.exitCode = rc;
}
const SEEN_FILE = process.env.BILI_WATCH_SEEN || join(DEPS, 'seen.md');
/**
 * 往项目判重表追加一行「看过」。只在 --mark-seen 时调用：
 * 默认不写——只读排查通道；主动记一笔，下次就跳过同一条。
 */
const markSeen = (bv, title) => markSeenAt(SEEN_FILE, bv, title);
/** 四级链：字幕 → ASR → 抽帧 OCR。输出最可信的一份文本。 */
// 2026-10-28 高级设置放开：文本层上限从 tuning().textLimit 取（缺省值见 lib/tuning.mjs 的 TUNING_DEFS，不在这里写死）；超出上限时先给开头摘要 + 全文落盘路径。
// cleanKey / bvOf 已搬到 lib/keys.mjs（2026-10-31）——两处逐字相同的实现只留一份。
/** 按视频分目录：CACHE/<BV>/<kind>.txt —— 同一个视频识别到的各层都收在同一个文件夹里 */
// videoDir 已搬到 lib/cache-path.mjs（2026-10-31）——它读缓存根，而缓存根现在住在那个模块里。
//   look.mjs 这里原本用的是 `CACHE`（模块级可变值），index.js 那边用的也是同名值但初始化方式不同；
//   现在两边都调 lib 的同一个 videoDir()，判据物理上只有一份。
/** 拿到标题后把目录改成「BV_标题」，人一眼能认；改名失败就用原目录 */
/** 目录名用的标题片段：保留中文与字母数字，只去掉路径非法字符（cleanKey 会把中文删光，不能复用） */
const nameVideoDir = (bv, title) => videoDir(bv);
const writeMeta = (bv, extra, dirHint, artifacts) => writeVideoMeta({ take: tryLockSync, release: releaseLock }, bv, extra, dirHint, artifacts);
const emitWarn = (label, bv, hits) => emitForeignWarning(s => console.error(s), label, bv, hits);
const warnForeign = (label, bv, text) => warnForeignText(s => console.error(s), label, bv, text);
// CLI runtime adapts I/O only; delivery and all display decisions live in strict TS.
function textDelivery() {
    return createTextDelivery({
        log: line => console.log(line), error: line => console.error(line), say,
        stdout: line => process.stdout.write(line), fail: () => { process.exitCode = 1; },
        clearFailureTarget, notifyWritten, writeArtifact: writeTextArtifact,
        resolve: path => isAbsolute(path) ? path : join(process.cwd(), path), join, videoDir,
        guardExportBoundary: path => guardExportBoundary(path, cacheDir()),
        writeMeta, recordWrittenArtifacts, recordWrites, emitWarn, costOf, costProse,
        cutCp, tuning, hosted: IS_HOSTED_TEXT, sendHeld: sendHeldText, nextStepPrefix: NEXT_STEP_PREFIX,
    });
}
// Shared CLI ports for the already-migrated non-BV consumer.
const emitText = (...args) => textDelivery().emitText(...args);
const printText = (...args) => textDelivery().printText(...args);
// 0.4.16 增量：在帧目录里定位「一张真能打开的图片」。
// 光看文件数或只解 JPEG 头都不够——SOF 完整但无扫描数据的文件解不出像素，
//   首帧这种残缺却被告知「已验证可解码」。
// 判据与复核脚本同型：ffmpeg 解一帧到 rawvideo，rc=0 且 stdout 有像素字节才算真能打开。
// 按顺序找，找到第一张就停（无需为报总数逐张解码）；全坏返回 verified=null；
// 没有 ffmpeg 时返回 ffmpegMissing=true，让调用方给恢复步骤，不能瞎报「已验证」。
// count 只报目录里的文件总数，verified 才是「已证明可解码」的那一张——两者绝不混说。
function readingFrameRuntime() {
    return { inside: dir => entryInsideDedicatedRoot(cacheDir(), dir), batchDirs: (bv, page) => batchDirs(bvDirOf(cacheDir(), bv), page), hashesOf,
        decode: (dir, name, bin) => runExecFileSync(bin, ['-v', 'error', '-xerror', '-i', join(dir, name), '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, timeout: ffTimeoutMs() })?.length || 0 };
}
const findReadableFrame = (dir, bin, members, bv) => findReadableFrameTs(readingFrameRuntime(), dir, bin, members, bv);
const existingFramesOnDisk = (bv, page, opts, bin) => existingFramesOnDiskTs(readingFrameRuntime(), bv, page, opts, bin ?? undefined);
async function cmdText(bv, credPath, opts) {
    // C07：--format / --out 的值域与配对已由入口输出计划统一校验（rc1 保留）。
    const _fmt = String(opts.format || '').toLowerCase();
    const formatted = _fmt === 'json' || _fmt === 'md';
    setQuiet(formatted || isQuiet());
    const t = tuning(); // 参数分层：一次取齐，后续不再读文件
    const t0 = Date.now();
    // C232：给统一出口一个计时起点；各分支能确证缓存命中时自行写 opts.costCached。
    opts.costT0 = t0;
    opts.deliveryCommand = 'text';
    const active = () => { if (process.connected === false)
        throw new Error('宿主已断开，本次自动取文停止'); };
    active();
    const cred = credFor(credPath);
    const v = await viewOf(bv, opts.p);
    active();
    // B21：首跑合并式依赖预检——缺几个报几个，但不阻断还能走的分支（缺 OCR 仍可字幕/转写）。
    //   R1：ASR/OCR 就绪判定含真实导入探针，必须等字幕确实没拿到再算，避免有字幕的正常调用白起 Python。
    const ffmpegBin = findFfmpeg(opts.ffmpeg); // W-27：带上 --ffmpeg，否则自装路径被误报「缺 ffmpeg」
    // --mark-seen：看完记进判重表，免得下次再挑同一条（默认不记，保持只读）
    const done = () => {
        if (!opts.mark)
            return;
        const ok = markSeen(bv, v.title);
        track(`[track] seen: ${ok ? '已记一笔' : '记不了（seen.md 不存在）'}`);
    };
    const pTag = v.pages > 1 ? `（P${v.p}/${v.pages}）` : '';
    say(`视频: ${v.title}  UP: ${v.owner}  时长 ${fmtSec(v.dur)}${pTag}`);
    const budget = v.dur > t.asrMaxSec ? '约 2–4 分钟' : v.dur > 300 ? '约 1–3 分钟' : '约 30–90 秒';
    track(`[track] 预算：${v.dur <= t.asrMaxSec ? budget : `视频超过新转写时长上限；先查字幕${opts.fast ? "" : "和可复用的旧版结果"}`}`);
    const frameOpts = (selected) => ({ step: opts.step ?? 0, p: selected.p, ...definedFfmpeg(opts.ffmpeg), selectedView: selected });
    const result = await bvText(bv, v, {
        fast: !!opts.fast, formatted, verify: !!opts.verify, authorized: !!cred, ffmpegBin: !!ffmpegBin,
        step: opts.step ?? 0, explicitFfmpeg: opts.ffmpeg || '', limits: t,
    }, {
        active, track, fmtSec, elapsed: () => Math.round((Date.now() - t0) / 1000),
        caption: (selected, auth) => fetchSubtitle(selected.aid, selected.cid, auth ? headersFor(cred) : H),
        checkFrames: (selected, text) => checkBaitFrames(bv, selected, text, opts),
        legacy: selected => readReusableSpeech(bv, selected, active), readiness: readinessFor, freeMB: () => freemem() / 1024 / 1024,
        stageLabel: stage => READY_STAGE_TEXT[stage ?? ''] || '环境不可用', coverage: asrCoverageNotice, ocrStatus: ocrStatusHead,
        speech: async (selected, cacheOnly) => await transcribe(bv, { selectedView: selected, cacheOnly, active, timeoutMs: t.asrTimeoutSec * 1000, p: selected.p, ...definedFfmpeg(opts.ffmpeg) }),
        grab: selected => grabFrames(bv, frameOpts(selected)),
        ocr: batch => runOcr(batch.dir, { files: batch.files, batch: batch, fileHashes: batch.fileHashes }),
        decode: batch => findReadableFrame(batch.dir, ffmpegBin, verifiedMembers(readingFrameRuntime(), batch.dir, batch.files.map((name, i) => [name, batch.fileHashes[i]])), bv),
        existing: selected => existingFramesOnDisk(bv, selected.p, { ...opts, ...definedFfmpeg(opts.ffmpeg), selectedView: selected }, ffmpegBin),
        proseMissCost: () => emitText(opts, { text: null }),
        freshFrames: async (selected) => {
            const frame = { ...frameOpts(selected), report: say };
            await cmdFrames(bv, frame);
            return frame.result;
        },
        manifest: dir => readManifest(dir), join,
    });
    active();
    deliverBvReading(bv, v, opts, formatted, result, {
        videoMeta: (bv, v) => videoMeta(bv, v), emitText, printText, done, error: s => console.error(s), rawError: _rawConsoleError,
        track, safeError: _safeError, fail: () => { process.exitCode = 1; }, nextStepPrefix: NEXT_STEP_PREFIX,
        sendFrame(path) {
            if (!process.connected || typeof process.send !== 'function')
                return false;
            process.send({ biliWatchReadFrame: path }, () => { });
            return true;
        },
    });
}
// ── 参数分层（2026-10-28 任务#2）：优先级 flag > deps-config > 常量默认 ──
//   表与钳制已搬到 lib/tuning.mjs（2026-10-31）：原来这里与 index.js 各写一份 TUNING_DEFS，
//   靠 C17 逐键比对绑在一起；现在物理上只剩一份，CLI 与面板不可能再各读各的默认值。
// CLI 每次启动读一次 deps-config.json；一次操作内不重读、不重新归一。
// 启动时由 tuningFallbackProblems 一次性写 stderr，不抛错。
function tuning() {
    return invocationTuning;
}
// ffmpeg 单次调用超时（毫秒）：面板可调 ffmpegTimeoutSec（秒，60–1800，默认 300）
function ffTimeoutMs() {
    return tuning().ffmpegTimeoutSec * 1000;
}
// ── 通用入口（yt-dlp）：B 站外任意 http(s) 视频 ──────────────────────
// 目标可以是裸 BV 号，也可以是 App/网页分享出来的整条链接（带 buvid/spmid/unique_k 等参数）。
// 短链 b23.tv 先按公共 DNS 展开（本机内网 DNS 会把它答成 31.13.x.x 这类错误地址）。
const B23_DNS_SERVERS = ['223.5.5.5', '119.29.29.29', '1.1.1.1'];
/**
 * CLI clean 的锁判定（纯函数，判据可真跑，不必造 EACCES 现场）。
 * 返回 { action, why, data }：action='refuse-live' | 'refuse-unknown' | 'proceed'。
 * 活锁是确定事实、unknown 是不确定信息：forceUnknown 只能绕过后者。
 * live 与 unknown 并存时 lockState 返回 state='unknown' + live 非空，必须拒绝并两条 why 都写。
 */
// 通用 URL 单元的点选范围锁检查：TTL 在这里算一次，范围由 genScopeLockState 按 token 反解。
// 与面板 /gen/clear 共用 lib/clean-scopes.mjs::genScopeLockState，CLI 不再吃外层全根那次结果。
// The CLI owns only network transport. Classification and interpreting replies are shared TS facts.
const sourceTransport = {
    async addresses() {
        const { Resolver } = await import('node:dns/promises');
        const resolver = new Resolver({ timeout: 3000, tries: 2 });
        resolver.setServers(B23_DNS_SERVERS);
        return resolver.resolve4('b23.tv');
    },
    async readShort(code, ip) {
        const { request } = await import('node:https');
        return new Promise((resolve, reject) => {
            const req = request({
                host: 'b23.tv', servername: 'b23.tv', port: 443, path: `/${code}`,
                method: 'GET',
                headers: { host: 'b23.tv', 'user-agent': UA, referer: REF, accept: '*/*' },
                // Node 20+ 开了 autoSelectFamily 时会用 {all:true} 回调，两种签名都要兼容
                lookup: (_hostname, opts, cb) => (opts && opts.all
                    ? cb(null, [{ address: ip, family: 4 }])
                    : cb(null, ip, 4)),
                timeout: 6000,
                autoSelectFamily: false,
            }, (res) => {
                let buf = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                    if (buf.length < 8192)
                        buf += chunk;
                    else
                        res.destroy();
                });
                res.on('end', () => resolve({ location: String(res.headers.location || ''), body: buf }));
                res.on('error', () => resolve({ location: String(res.headers.location || ''), body: buf }));
            });
            req.on('timeout', () => req.destroy(new Error('timeout')));
            req.on('error', reject);
            req.end();
        });
    },
    async aidView(aid) {
        const r = await fetch(`https://api.bilibili.com/x/web-interface/view?aid=${encodeURIComponent(aid)}`, {
            headers: { 'user-agent': UA, referer: REF, accept: 'application/json' },
            signal: AbortSignal.timeout(5000),
        });
        return r.json();
    },
};
// 宿主保存工具回答时复用 CLI 解析出的身份，避免用原始链接或文件路径另建目录。
function reportUnit(tag) {
    if (process.connected && process.send)
        process.send({ biliWatchUnit: tag }, () => { });
}
// CLI policy and lifecycle are owned by the strict coordinator. The shell binds
// current-operation resources and existing command implementations.
async function cmdDoctor(fmt) {
    const result = runCliDoctor(process.env, join(HERE, '..'), depsCfgSnapshot, fmt);
    for (const line of result.lines)
        console.log(line);
    if (result.exitCode)
        process.exitCode = result.exitCode;
}
await runCli({
    argv, cmd, pos, opt, flag,
    error: (...a) => console.error(...a), log: (...a) => console.log(...a), warn,
    write: writeSync, fail: emitFailureJson,
    exit: n => process.exit(n), setExit: n => { process.exitCode = n; },
    getExit: () => process.exitCode, onExit: f => process.on('exit', f),
    onCrash: (event, f) => process.on(event, f),
    setPlan: p => { OUT_PLAN = p; }, entryExists: p => Boolean(inspectStat(p, { throwIfNoEntry: false })),
    sourceTransport, reportUnit, cacheWant, ensureCache, cacheRootForGuard,
    resolveCacheDir, previewCacheDir, defaultLogsRoot, runsFile, videoDir,
    hosted: IS_HOSTED_TEXT, version: PLUGIN_VERSION, diag: DIAG, track: TRACK_BUF,
    commands: {
        cmdLogin, cmdDoctor, cmdSearch, cmdHot, cmdPeek, cmdView, cmdSub, cmdComments,
        cmdDanmaku, cmdAsr, cmdFrames: (bv, opts) => cmdFrames(bv, opts), cmdSheet, cmdSubstrip, cmdOcr, cmdText, prepareClean: () => prepareClean(DEPS), cmdClean: plan => cmdClean(plan, lockTtlMs),
        cmdLocal: (path, opts) => cmdLocal(nonBvRuntime(), path, opts),
        runGeneric: (cmd, src, opts) => runGeneric(nonBvRuntime(), cmd, src, opts),
        viewOf, tokenBudget: () => tokenBudgetOf(tuning()),
        publishOcr: (target, document) => textDelivery().publishOcrJson(target, document),
    }
});
