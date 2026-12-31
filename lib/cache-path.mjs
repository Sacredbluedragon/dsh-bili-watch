/// <reference path="./cache-path-node.d.ts" />
import process from 'node:process';
// 缓存根：路径推导、可写探测、按视频分目录。
//
// 2026-10-31：这里搬的不是函数，是**状态与初始化时序**——`CACHE` 这个可变模块值、
//   `ensureCache()` 这个「一次进程只做一次」的初始化、以及「谁在什么时候调它」。
//   前三次搬纯函数时可以靠 `compile()` 抽出来跑，等价于真跑；这一片不行，所以判据也不同：
//   见 tools/verify.mjs 的 C64（真起两个进程比对实际路径）/ C65（未初始化必抛）。
//
// 形状（与前两次同一套路：lib 管行为，入口只喂配置）：
//   initCachePath(want)  幂等初始化：建根探测，返回 { dir, fallback, first }
//   cacheDir()           唯一读入口，**没初始化就抛**——不给「看着能用」的默认值
//   previewCacheDir()    纯算不落盘，只给「初始化失败时打日志」用（那时还没定论）
//   resolveCacheDir(want) / pickCacheDir(want)  拆开的两个动作，测试要单独压边界
//
// 2026-12-03 C+D：migrateLegacyCache（启动时静默搬移旧缓存）、cacheAdoptNotice（旧位置
//   提示）、isAdoptableDir（认领判定）三个历史包袱已删除——工作根末段永远保证专用名，
//   旧缓存原地保留，其可见性与清理归 lib/legacy-cache.mjs。
//
// 为什么 cacheDir() 必须抛，而不是像原来那样 `let CACHE = resolveCacheDir()` 先给个纯路径：
//   那条「先给个值」的注释本意是防 undefined，实际效果是**把「没初始化」伪装成「初始化好了」**。
//   一旦有哪条命令路径忘了调，它会拿着一个「算出来但对不上」的路径一路写下去——
//   建出一棵干净的、没人会去清的缓存树。基线里 look.mjs 的 runsFile() 就是直接读 CACHE 的，
//   正是这种分叉：日志写到没探测过可写性的路径上。
//
// **两个入口的读法并不一样，这是有意的**（2026-11-01 第 11 条把这段写准，原来这里写的是
//   「现在两侧统一走 cacheDir()」，与代码不符）：
//   · tools/look.mjs：`runsFile()` 走 cacheDir() —— 进程活着就一条命令，没初始化就是真没初始化，
//     当场抛最省事。
//   · index.js：`runsFile()` 走本文件的 `ensureCache()`（= initCachePath(cacheWant).dir，幂等）——
//     面板是常驻进程，runLogRecord 可能在 apply() 之前的路径上被调到；就地初始化才不会把整条日志丢掉。
//     它不是「拿未初始化的纯路径」，而是「自己把它初始化好」，所以不属于上面那种伪装。
//   两边算出来的**根是同一个**（C64 真起两个进程比过），差异只在「谁负责初始化」。
import { closeSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { CACHE_MARK } from './consts.mjs';
import { isValidCacheMark, cacheMarkExists } from './cache-mark.mjs';
import { SPECIAL_ROOT_NAME, isSpecialRootName } from './special-root.mjs';
import { bvOf, cleanKey } from './keys.mjs';
import { bvDirOf as workUnitBvDirOf } from './work-unit.mjs';
function errorField(e, key) {
    if (!e || typeof e !== 'object')
        return '';
    const v = Reflect.get(e, key);
    return typeof v === 'string' ? v : '';
}
function errorMessage(e) { return errorField(e, 'message') || String(e); }
/** $DSH_HOME 的默认值。每次调用现算：两个入口原来一个在模块加载期取、一个在调用时取，
 *  统一到调用时取——模块加载期取的版本在「env 在 import 之后才设好」的场景里会拿到错值。 */
export function defaultHome() {
    return process.env.DSH_HOME || join(homedir(), '.dsh');
}
/** 缓存下沉（2026-10-27）：默认根末段是专用名（见 lib/special-root.mjs），凭证仍在它的上一层（bili-watch/credential.json）。
 *  旧的 bili-watch/cache 原地留存、不迁不删；删除面按空间边界只认专用名这一层。 */
export function defaultCacheRoot() {
    return join(defaultHome(), 'bili-watch', SPECIAL_ROOT_NAME);
}
/**
 * 新日志根：$DSH_HOME/bili-watch/logs/。
 * 与 defaultCacheRoot 同层同风格，复用 defaultHome()。
 *
 * 不受自定义缓存根影响：日志是插件级诊断数据，生命周期跟安装走、
 * 不跟用户数据缓存走。用户把 BILI_WATCH_CACHE 指到别的盘时，日志留在 $DSH_HOME 原处——
 * 排障找的是「插件日志」而不是「某个缓存目录的日志」；若跟着缓存根走，换根后旧日志会
 * 「消失」，且新根日志可能与清理面纠缠。计划表 :330 也定的 $DSH_HOME/bili-watch/logs/。
 */
export function defaultLogsRoot() {
    return join(defaultHome(), 'bili-watch', 'logs');
}
/**
 * 实际路径（非字符串）重叠校验：相等 / 嵌套 / 符号链接(junction)指向同一实体。
 * 存在的部分用 realpathSync.native 解析（junction 落到真身）；不存在的部分保留字面后缀，
 * 只有「realpath 父相同且后缀也相同」才算重叠。
 *
 * 为什么不能只退到存在父目录：首次升级时 cache 与 logs 两个目录都还不存在，
 * 一起退到共同父 bili-watch会被误判成「同一实际路径」，于是所有旧日志都被跳过不归档——
 * 恰好在最该归档的场景全军覆没。带上后缀后 bili-watch/cache 与 bili-watch/logs 分离。
 */
function realOf(p) {
    const abs = resolve(p);
    let cur = abs;
    while (!existsSync(cur)) {
        const parent = dirname(cur);
        if (parent === cur)
            break;
        cur = parent;
    }
    let base;
    try {
        base = realpathSync.native(cur);
    }
    catch {
        base = resolve(cur);
    }
    const suffix = abs === cur ? '' : abs.slice(cur.length).replace(/^[/\\]+/, '');
    return suffix ? join(base, suffix) : base;
}
function isInside(child, parent) {
    const c = resolve(child), p = resolve(parent);
    return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}
export function checkLogsRootOverlap(cacheRoot, logsRoot = defaultLogsRoot()) {
    const rc = realOf(cacheRoot);
    const rl = realOf(logsRoot);
    if (rc === rl)
        return { overlap: true, reason: '日志目录与缓存目录指向同一个实际路径' };
    if (isInside(rl, rc))
        return { overlap: true, reason: '日志目录位于缓存目录内部' };
    if (isInside(rc, rl))
        return { overlap: true, reason: '缓存目录位于日志目录内部' };
    return { overlap: false, reason: '' };
}
/**
 * 归一「用户想用的缓存根」这个配置值。**只有字符串才算数**，其余一律当「没配」。
 *
 * 为什么不能用 `String(want)`：那会把非法配置变成合法路径字符串，于是
 *   mkdirSync 不再抛错 → pickCacheDir 的 catch 不触发 → 不回退默认根 →
 *   缓存根被建在进程 CWD 下（用户的视频缓存被写到别处，且无告警）。
 * 基线（两入口直接拿配置值当路径用）在这种场景下会抛 → 被 catch 捕获 → 回退默认根。
 * 归一后的语义 = 基线的回退语义。
 *
 * 2026-10-31 三审抓出并修。内部函数、不导出：
 * resolveCacheDir 用它一次。2026-12-03 C+D：cacheAdoptNotice 已删除。
 */
function normWant(want) {
    return typeof want === 'string' && want ? want : '';
}
/**
 * 纯算路径，不 mkdir、不写探针、不搬目录（D98：`--help` / 缺参这些路径不该留下任何痕迹）。
 * `want` 由调用方给：index.js 走 `depsCfg().cache`，look.mjs 走 `depsCfg.cache`——
 * 两个 accessor 名字不同，读到的都是同一份 deps-config.json，所以配置读取留在各自入口。
 */
export function resolveCacheDir(want) {
    // ⚠ 这里**不能**写成 `want ? String(want) : ''`。
    //   基线两入口都是 `process.env.BILI_WATCH_CACHE || depsCfg().cache` 直接拿配置值当路径用
    //   （`git show bc25a07:index.js` 第 546 行、look.mjs 第 211 行）。
    //   基线里配置值若不是字符串（deps-config.json 是用户可手改的明文 JSON），
    //   mkdirSync 会抛 ERR_INVALID_ARG_TYPE → 被 pickCacheDir 的 catch 捕获 → **回退默认根**，
    //   用户数据仍在 $DSH_HOME/bili-watch/cache。
    //   加上 String() 之后，123 变成 '123'、{} 变成 '[object Object]' —— 都是合法字符串，
    //   mkdirSync 不再抛 → 不回退 → **缓存根被建在进程当前工作目录下**，
    //   用户的视频缓存被写到别处，且没有任何告警（基线至少会打「已回退到…」）。
    //   2026-10-31 三审抓出并修：非字符串一律当「没配」，落回默认根，与基线回退语义一致。
    const userWant = normWant(want);
    let dir = userWant || defaultCacheRoot();
    // 工作根末段永远是专用名，一条规则无例外（2026-12-03 重写）：
    //   末段已是专用名 → 幂等直接用；否则一律拼 SPECIAL_ROOT_NAME 子目录。
    // 绝不把用户自己的目录直接当缓存根，否则 clean 会在用户目录里找 frames/asr 删。
    // 旧写法判「空目录 / 带标记 / 不存在」就认领，于是用户配空目录或旧默认根时
    //   末段不是专用名却仍是工作根，过不了删除面的根门、清理全失效且用户不知。
    // 现在只有末段专用名才算工作根；旧目录（含带标记的旧默认根）原封不动留着，
    //   两套空间边界互不混。可见性分两种：显式配了非专用名目录时由 index.js 的 /status
    //   事实提示点明「配的 vs 实际写入的」；默认升级（want 为空）的旧数据可见性归面板
    //   旧位置提示那一步（由 lib/legacy-cache.mjs 的 discover 统一提供）。
    if (userWant && !isSpecialRootName(dir))
        dir = join(userWant, SPECIAL_ROOT_NAME);
    return dir;
}
/** 只给「初始化失败」那条日志用：那时还没有定论，不能调 cacheDir()（它会抛）。 */
export function previewCacheDir(want) {
    return resolveCacheDir(want);
}
// 2026-12-03 C+D：cacheAdoptNotice 已删除。旧位置的可见性由 lib/legacy-cache.mjs
// 的 discover() 统一提供（三档识别 + 面板入口），不再靠这个函数只对「无标记用户目录」
// 生成一句话。/status 的当前占用由 index.js 直接调 lib/cache-own.mjs 的 dirStat。
/**
 * 把 initCachePath 的返回归一化成「这次要不要告警、给不给目录」——唯一口径。
 *   两个入口只负责把 kind/detail 打到各自通道（面板 warnings / CLI stderr），
 *   不在各自文件里重判 failed/fallback，避免两份逻辑分叉（C69 要求同名函数只剩文案薄壳）。
 * 返回 { dir, kind:'ok'|'fallback'|'failed', detail, first }。
 */
export function cacheInitOutcome(r) {
    if (r?.failed)
        return { dir: null, kind: 'failed', detail: r.fallback, first: r.first === true };
    if (r?.fallback && r.first)
        return { dir: r.dir, kind: 'fallback', detail: `${r.dir}：${r.fallback}`, first: true };
    return { dir: r?.dir ?? null, kind: 'ok', detail: '', first: false };
}
/**
 * 落盘 + 可写探测。**这是唯一会改盘的一步**（建根、写标记、写删探针），所以与 resolveCacheDir 分开。
 * 返回 { dir, fallback }：fallback 为 null 表示用的是算出来的根；否则表示回退到了默认根 + 原因。
 * 回退文案不在这里打——index.js 要进 /status.warnings，look.mjs 要打 stderr，两边口径不同。
 */
/**
 * 初始化碰撞前置判据（2026-12-06 0056）：预存且非空、无标记的目录不许接管。
 *   现有 pickCacheDir 对这种目录直接写标记 → isOurCacheRoot 转真 → removeAllOwned
 *   把用户自己的照片/笔记当缓存删掉。这里在写盘前定性：
 *     · 不存在 / 空目录     → null（新根，正常接管，行为不变）
 *     · 已带标记            → null（合法专用根，保留正常升级路径）
 *     · 预存且非空、无标记  → 可读原因（拒绝接管，回退默认根）
 * 返回 null 表示可以接管；返回字符串表示拒绝原因。
 */
export function occupiedForeignDirReason(dir) {
    try {
        if (!existsSync(dir))
            return null;
        // 2026-12-07：合法标记才视为已建的专用根可接管。坏标记 / 链接形态
        // 不再"存在即放行"——它与 isOurCacheRoot 共用同一判据，坏标记一律拒绝接管、
        // 保留目录原物、说明原因，不就地重写洗白。
        if (isValidCacheMark(dir))
            return null;
        if (cacheMarkExists(dir)) {
            return '该位置的缓存标记无效（损坏或不是普通文件），为避免误认用户资料为缓存，已拒绝接管；请换一个位置';
        }
        // 有任意条目（内容不限）即视为预存占用；空目录仍可接管。
        const entries = readdirSync(dir);
        if (!entries.length)
            return null;
        // 1421 第2条：文案对首选/回退两条路径都要对。B 步后 resolveCacheDir 无条件拼专用子目录，
        //   用户配的目录会被自动建子目录，绝大多数情况不需要「空目录」——叫人清空一个本来不用空的
        //   目录是错的。统一成中性表述：只说「不是我们建的、拒绝接管、请换位置」，两条路径都成立。
        return '该位置不是本插件建的缓存目录，为避免误认用户资料为缓存，已拒绝接管；请换一个位置';
    }
    catch {
        // 读不出来（权限/占用）按「无法确认是空目录」保守拒绝，不写标记。
        return '无法确认目标目录是否为空，为避免误认用户资料为缓存，已拒绝接管；请换一个位置';
    }
}
/**
 * 1421 第3条：写盘失败的受控文案。原始系统错误只进诊断侧（initDiagnostic），
 *   面板/告警只显示这里按错误类别归一的中文，不让 EACCES/ENOENT 原文上屏。
 *   纯函数，便于判据真求值逐码核对。
 */
export function initFailureWhy(err) {
    switch (errorField(err, "code")) {
        case 'ENOSPC': return '磁盘空间不足，无法写入缓存，请清理磁盘后重试';
        case 'EACCES':
        case 'EPERM': return '没有写入权限，无法使用缓存目录，请换一个可写的盘或目录';
        case 'ENOENT': return '缓存位置不可用（路径不存在），请换一个位置';
        default: return '缓存目录无法初始化，请换一个位置或重启后重试';
    }
}
// 原始写盘错误只留诊断侧：/status 把它带在 cache.diagnostic（面板不渲染），绝不进用户可见文案。
const INIT_DIAG = [];
export function initDiagnostic() { return [...INIT_DIAG]; }
/**
 * 接管一个目录的**唯一动作**：碰撞检查 → mkdir → 写标记 → 真写可写探针。
 *   同一套条件同时用于首选与回退路径——不能只修 mkdir 成功那条分支，
 *   回退到默认根时也要先确认它没被别人占用。
 * 返回 { ok:true, result:{dir,fallback} } 或 { ok:false, reason }。
 *   isFallback 时标记多写 fallback:true，fallback 字段带上首选失败原因。
 */
function adoptCacheDir(target, { isFallback = false, fallbackReason = null } = {}) {
    const collide = occupiedForeignDirReason(target);
    if (collide)
        return { ok: false, reason: collide };
    try {
        mkdirSync(target, { recursive: true });
        const mark = join(target, CACHE_MARK);
        // 只有"标记不存在"（新建/确认为空的根）才写标记。坏标记在 occupiedForeignDirReason
        // 里已被拒绝，到不了这里——不存在"就地重写坏标记取得授权"的路径。
        if (!cacheMarkExists(target)) {
            writeFileSync(mark, JSON.stringify({
                version: 1, createdAt: new Date().toISOString(),
                ...(isFallback ? { fallback: true } : {}),
            }), 'utf8');
        }
        // 必须真写一次探针：只 mkdir + 写标记时，只读目录/配额满/盘符掉线都照样报成功。
        const probe = join(target, `.write-test-${process.pid}`);
        writeFileSync(probe, 'ok');
        rmSync(probe, { force: true });
        return { ok: true, result: { dir: target, fallback: isFallback ? fallbackReason : null } };
    }
    catch (e) {
        // 1421 第3条：用户可见 reason 翻受控中文；原始错误进诊断侧，按落点记一条。
        INIT_DIAG.push({ target, code: errorField(e, "code") || '', raw: errorMessage(e) });
        return { ok: false, reason: initFailureWhy(e) };
    }
}
export function pickCacheDir(want) {
    const defaultDir = defaultCacheRoot();
    const dir = resolveCacheDir(want);
    // 首选：碰撞 / 可写统一判定。
    const primary = adoptCacheDir(dir);
    if (primary.ok)
        return primary.result;
    // 首选不合格 → 回退默认根。默认根必须同样合格，且不能与首选解析到同一位置
    //   （否则等于把被拒绝的目录换個写法又接管回来）。
    let samePlace = false;
    try {
        samePlace = resolve(dir) === resolve(defaultDir);
    }
    catch {
        samePlace = dir === defaultDir;
    }
    if (samePlace) {
        return { failed: true, dir: null, fallback: `${primary.reason}；回退根与首选是同一位置，无法接管` };
    }
    const fallback = adoptCacheDir(defaultDir, { isFallback: true, fallbackReason: primary.reason });
    if (fallback.ok)
        return fallback.result;
    // 首选与默认都不合格：报告初始化失败，不返回任何可被删的目录。
    return { failed: true, dir: null,
        fallback: `${primary.reason}；默认根同样不可接管：${fallback.reason}` };
}
// 2026-12-03 C+D 合并步：migrateLegacyCache 已删除。旧缓存不再静默搬移，
// 原地保留、由 lib/legacy-cache.mjs 的 discover/plan/clear 提供可见性与清理入口。
/**
 * 历史日志按原字节归档，源保留不动。
 *
 * 三来源：老迁移后仍存的顶层 bili-watch/_logs、默认 bili-watch/cache/_logs、
 * 当前生效自定义缓存根的 _logs。相同实际路径只处理一次（realpath 去重）。
 * 按来源建子目录，现场 B 那种同名不同内容能同时收进并分辨来自哪个根。
 * 无锁并发：临时名写盘 + rename，目标已存在则核 sha256——一致复用、不一致另存并报冲突。
 * 读源/校验/提交任一步出错，或复制期间源 size/mtime 变化，一律保留现场、不提交半份、允许重试。
 * 只复制不删源（自动升级保留源）；不阻断启动。
 */
/**
 * 原子发布 tmp 到 dst：只有 dst 不存在时才成功；dst 已存在返回 'exists' 且一个字节都不动它。
 * 硬链接优先（tmp 与 dst 同目录、天然同卷，linkSync 在目标存在时抛 EEXIST 且不覆盖）；
 * 非 NTFS / 跨卷 / 无权限时回退 openSync(dst,'wx') 原子创建——两条路径都是「目标已存在即失败」
 * 的原子语义，绝不静默降级成 rename 覆盖（rename 会在并发时吃掉先到者）。
 */
function exclusivePublish(tmp, dst, buf) {
    try {
        linkSync(tmp, dst);
        return 'created';
    }
    catch (er) {
        if (errorField(er, "code") !== 'EEXIST' && !existsSync(dst)) {
            // 硬链接不可用：wx 原子创建后必须自己证明提交完整。
            // 宁可报「可重试失败 + 保留源 + 清掉半份」，也不留「报成功但盘上只有半份」。
            // 回退分支：短写/抛错/close 失败/回读不一致一律判失败，不静默当写完。
            let fd = null;
            let mine = false;
            try {
                fd = openSync(dst, 'wx'); // 目标已存在则 EEXIST，绝不碰别人的文件
                mine = true;
                // length 是「要写多少」，返回值才是「实际写了多少」——短写必须判定失败。
                const wrote = writeSync(fd, buf, 0, buf.length);
                if (wrote !== buf.length)
                    throw new Error(`writeSync 短写（${wrote}/${buf.length}），判定失败可重试`);
                closeSync(fd);
                fd = null;
                // 逐字节核对：写完读回与源 buf 完全一致才算成功，否则清掉算失败。
                if (!readFileSync(dst).equals(buf))
                    throw new Error('归档写入回读逐字节核对不一致，判定失败可重试');
                return 'created';
            }
            catch (er2) {
                if (fd !== null) {
                    try {
                        closeSync(fd);
                    }
                    catch { }
                } // 先关句柄再删（Windows 未关句柄 rmSync 会 EPERM）
                if (mine) {
                    try {
                        rmSync(dst, { force: true });
                    }
                    catch { }
                } // 清掉半份，源一个字节不动
                if (errorField(er2, "code") === 'EEXIST')
                    return 'exists';
                throw er2; // 作为可重试失败抛给 archiveOldLogs 记 errors，源完整保留
            }
        }
        return 'exists';
    }
}
let LAST_ARCHIVE = null;
export function archiveStatus() { return LAST_ARCHIVE; }
// 给状态页用的脱敏摘要：只给计数，不回传 errors/skipped 里可能带本机路径的 why。
//   ran=false 表示本进程还没跑过归档（例如宿主没走 initCachePath）；面板据此不谎称「已归档」。
export function archiveStatusSummary() {
    const r = LAST_ARCHIVE;
    if (!r)
        return { ran: false, archived: 0, reused: 0, conflictCount: 0, skippedCount: 0, errorCount: 0 };
    return {
        ran: true,
        archived: Number(r.archived) || 0,
        reused: Number(r.reused) || 0,
        conflictCount: Array.isArray(r.conflicts) ? r.conflicts.length : 0,
        skippedCount: Array.isArray(r.skipped) ? r.skipped.length : 0,
        errorCount: Array.isArray(r.errors) ? r.errors.length : 0,
    };
}
export function archiveOldLogs(customCacheRoot = null, _opts = {}) {
    const home = defaultHome();
    const bili = join(home, 'bili-watch');
    const logsRoot = defaultLogsRoot();
    const archiveRoot = join(logsRoot, 'archive');
    const R = { sources: [], archived: 0, reused: 0, conflicts: [], errors: [], skipped: [] };
    LAST_ARCHIVE = R;
    const raw = [
        { id: 'old-root', cacheRoot: join(bili, 'cache'), logsDir: join(bili, '_logs') },
        { id: 'default-cache', cacheRoot: join(bili, 'cache'), logsDir: join(bili, 'cache', '_logs') },
    ];
    if (typeof customCacheRoot === 'string' && customCacheRoot) {
        raw.push({ id: 'custom-cache', cacheRoot: customCacheRoot, logsDir: join(customCacheRoot, '_logs') });
    }
    const seen = new Set();
    const sha = (buf) => createHash('sha256').update(buf).digest('hex');
    for (const src0 of raw) {
        if (!existsSync(src0.logsDir))
            continue;
        let rp = resolve(src0.logsDir);
        try {
            rp = realpathSync.native(src0.logsDir);
        }
        catch { }
        if (seen.has(rp))
            continue; // 相同实际路径只处理一次
        seen.add(rp);
        const ov = checkLogsRootOverlap(src0.cacheRoot, logsRoot);
        if (ov.overlap) {
            R.skipped.push({ source: src0.id, why: ov.reason + '，保留现场未归档' });
            continue;
        }
        R.sources.push(src0.id);
        let ents;
        try {
            ents = readdirSync(src0.logsDir, { withFileTypes: true });
        }
        catch (e) {
            R.errors.push({ source: src0.id, name: '(dir)', why: errorMessage(e) });
            continue;
        }
        const dstDir = join(archiveRoot, src0.id);
        try {
            mkdirSync(dstDir, { recursive: true });
        }
        catch (e) {
            R.errors.push({ source: src0.id, name: '(mkdir)', why: errorMessage(e) });
            continue;
        }
        for (const e of ents) {
            // 只收普通文件（旧日志/轮转/历史副本）；子目录、符号链接、未知条目保留现场，不宣称已迁。
            if (!e.isFile()) {
                R.skipped.push({ source: src0.id, name: e.name, why: '非普通文件（目录/链接），保留现场' });
                continue;
            }
            const src = join(src0.logsDir, e.name);
            let st0, buf;
            try {
                st0 = lstatSync(src);
                buf = readFileSync(src);
            }
            catch (er) {
                R.errors.push({ source: src0.id, name: e.name, why: errorMessage(er) });
                continue;
            }
            const h = sha(buf);
            const tmp = join(dstDir, '.' + e.name + '.' + process.pid + '.' + Date.now() + '.tmp');
            try {
                writeFileSync(tmp, buf);
                const st1 = lstatSync(src);
                if (st1.size !== st0.size || st1.mtimeMs !== st0.mtimeMs) {
                    R.errors.push({ source: src0.id, name: e.name, why: '复制期间源文件变化，放弃本次，可重试' });
                    continue;
                }
                // A 件：主档用原子创建。目标已存在（含并发刚写入的不同内容）绝不覆盖：
                //   同字节复用；不同字节另存到空位 .N，先到者的字节完整保留。
                let dst = join(dstDir, e.name);
                // 仅测试可见的最窄注入点：生产路径 _opts 恒为空对象，不执行。
                // 在 tmp 写完、st1 校验之后模拟「别的进程刚把 dst 写成不同内容」的并发窗口，
                // 用于把并发覆盖缺陷稳定打红/打绿，不靠 sleep，也不改对外生产语义。
                if (typeof _opts?.testHook === 'function')
                    _opts.testHook({ dst, buf, h, dstDir, name: e.name });
                if (exclusivePublish(tmp, dst, buf) === 'created') {
                    R.archived++;
                }
                else {
                    // 主档已存在：同字节直接复用（改冲突分流时别把这一步丢了，否则重复归档会白堆 .2）。
                    let dh = '';
                    try {
                        dh = sha(readFileSync(dst));
                    }
                    catch { }
                    if (dh === h) {
                        R.reused++;
                        continue;
                    }
                    // B 件：主档哈希不同时，先扫全部已有冲突副本 .2/.3/... —— 命中同哈希即复用
                    //（重复调用不继续堆后缀）；只有走到空位才原子另存。后缀分配靠 exclusivePublish
                    // 原子抢位，抢不到记 error 重试，不依赖「先读后写」的窗口。
                    let n = 2;
                    let reusedCopy = false;
                    for (;;) {
                        const cand = join(dstDir, e.name + '.' + n);
                        if (!existsSync(cand)) {
                            dst = cand;
                            break;
                        }
                        let ch = '';
                        try {
                            ch = sha(readFileSync(cand));
                        }
                        catch { }
                        if (ch === h) {
                            R.reused++;
                            reusedCopy = true;
                            break;
                        }
                        n++;
                    }
                    if (!reusedCopy) {
                        if (exclusivePublish(tmp, dst, buf) === 'created') {
                            R.conflicts.push({ source: src0.id, name: e.name, keptAs: e.name + '.' + n });
                            R.archived++;
                        }
                        else {
                            R.errors.push({ source: src0.id, name: e.name, why: '冲突副本位被并发占用，放弃本次，可重试' });
                        }
                    }
                }
            }
            catch (er) {
                R.errors.push({ source: src0.id, name: e.name, why: errorMessage(er) });
            }
            finally {
                rmSync(tmp, { force: true }); // 任何分支都不留 .tmp 残骸
            }
        }
    }
    return R;
}
// 未初始化是 null，不是「算出来的纯路径」——这个 null 就是 cacheDir() 抛错的依据。
let INIT = null;
/** The configured value captured on first use; does not re-read settings. */
export function initializedCacheWant() {
    if (!INIT)
        throw new Error('缓存根尚未初始化');
    return INIT.want;
}
/**
 * 一次进程只做一次：先迁移旧根、再建根探测（顺序不能反——迁移的目标就是探测要建的那个根）。
 * 返回 { dir, fallback, first }：first 只在「这一次真的初始化了」时为 true，
 *   两侧据此决定要不要打回退告警（原实现靠各自的 CACHE_READY / 一次性的 pickCacheDir 副作用，
 *   现在这个「只报一次」的判据在 lib 里给出，省得两边各写一遍还写岔）。
 *
 * `want` 可以传值，也可以传**函数**：传函数时只在真要初始化那一次才求值。
 *   这一条是必须的——两个入口的 want 都要读 deps-config.json（每次读盘），
 *   而 ensureCache() 在 logRun → runsFile 里每写一条日志都会被调一次；
 *   参数在入口处就求值的话，等于把「已经初始化好了」这个早退路径的读盘开销又加回来。
 */
export function initCachePath(want) {
    if (INIT)
        return { ...INIT.pick, first: false };
    const w = typeof want === 'function' ? want() : want;
    // 启动不再搬移旧缓存：旧数据保留在原地，由面板提供可见性与清理入口（lib/legacy-cache.mjs）。
    const selectedWant = normWant(w);
    const pick = pickCacheDir(selectedWant);
    // 首选与默认根都不可接管：报告初始化失败，绝不把 null/被拒目录交给删除面。
    //   INIT 记下失败 → cacheDir() 抛；清理入口拿不到目录，自然不接受。
    if (pick.failed) {
        INIT = { pick, want: selectedWant };
        return { ...pick, first: true };
    }
    // 建缓存根→归档旧日志（按顺序）。归档不阻断启动。
    // 归档异常不让启动失败，但要把失败记进状态，不再静默吞掉——面板据此如实分档显示。
    try {
        archiveOldLogs(pick.dir);
    }
    catch (er) {
        const prev = LAST_ARCHIVE || { sources: [], archived: 0, reused: 0, conflicts: [], errors: [], skipped: [] };
        prev.errors.push({ source: '(init)', name: '', why: errorMessage(er) });
        LAST_ARCHIVE = prev;
    }
    INIT = { pick, want: selectedWant };
    return { ...pick, first: true };
}
/** 唯一读入口。没初始化就抛——不许返回默认值（那是「写进一棵没人会清的树」的起点）。 */
export function cacheDir() {
    if (INIT?.pick.dir === null) {
        // 1421 第3条：去掉「清理入口不接受该目录」内部黑话，面向用户说清后果与下一步。
        throw new Error(`缓存初始化失败，本次不使用缓存目录：${INIT.pick.fallback}`);
    }
    if (!INIT) {
        throw new Error('缓存根尚未初始化：先调 initCachePath()（index.js 在 apply() 开头调，tools/look.mjs 在 dispatch 之前调）');
    }
    return INIT.pick.dir;
}
/** 按视频分目录：CACHE/<BV>/<kind>.txt —— 同一个视频各层识别结果都收在同一个文件夹里。 */
/**
 * BV 目录的只读探测版：按与 videoDir 完全相同的命名规则找已存在的 <BV> 或 <BV_标题> 目录，
 * 但不 mkdir、不建缓存根——给 cachedMp4 / batchDirs 这类「只看不写」的读端用，避免污染缓存。
 * 找不到时返回规范路径（base），由调用方决定要不要 existsSync 判空。
 */
export function bvDirOf(root, bv) {
    // 1712 批次1：定位收归到 lib/work-unit.mjs（目录类型 / 真实边界 / 多目录冲突三件都在那边修）。
    // 导出名与签名不变，所有调用方无需改。
    return workUnitBvDirOf(root, bv);
}
export function videoDir(bv) {
    const root = cacheDir();
    const base = cleanKey(bvOf(bv));
    mkdirSync(root, { recursive: true });
    // 同一个 BV 已经有目录（可能被 CLI 改成「BV_标题」）就用它，别建第二个兄弟目录
    const existing = bvDirOf(root, bv);
    if (existsSync(existing))
        return existing;
    const d = join(root, base);
    mkdirSync(d, { recursive: true });
    return d;
}
