import { oldSpeechPart } from './cache-identity.mjs';
import { SPEECH_BOOK, speechMember, publishedSpeechMember } from './bv-asr.mjs';
import { lstatSync, readdirSync, openSync, readSync, closeSync, realpathSync, readFileSync } from 'node:fs';
import { join, relative, basename, isAbsolute, sep, dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { CACHE_MARK, OWN_CACHE_DIRS, PROVEN_TOOL_TXT_RE } from './consts.mjs';
import { isValidCacheMark } from './cache-mark.mjs';
import { SPECIAL_ROOT_NAME } from './special-root.mjs';
import { looksLikeOwnUrlDir, PROVEN_FIXED_NAMES, PROVEN_NAME_RE, isProvenDotName } from './keys.mjs';
import { isHeldArtifactName } from './held-text.mjs';
import { ledgerFilesOf, ownsWrite } from './frames.mjs';
import { isImportant } from './recycle.mjs';
import { BV_DIR_RE, BV_PART_RE, genBatchName } from './work-unit.mjs';
import { cacheDir as activeCacheRoot } from './cache-path.mjs';
const errno = (e) => e && typeof e === 'object' && 'code' in e && typeof e.code === 'string' ? e.code : 'IO';
const message = (e) => e instanceof Error ? e.message : String(e);
const record = (value) => value && typeof value === 'object' ? value : null;
/**
 * 清根身份闸：dir 必须是「本次进程实际启用的那个物理根」，不只是「带合法标记的专用根」。
 * 另一个父目录下同名、也带标记的根（`isOurCacheRoot` 会认）不能进全清/预览。
 * - 权威源取 cache-path 的 cacheDir()（initCachePath 定格的 CACHE，含首选/回退最终落点），
 *   不用 resolveCacheDir 那种纯算路径，也不拿待删 dir 自证。
 * - 惰性软比对：cache-path 未初始化时（纯函数夹具直接传自建根）返回 null，跳过这道闸，
 *   夹具契约不变；真实进程里 index.js/look.mjs 都在 dispatch 前 initCachePath，此时必比对。
 * - realpath 后比真实路径，不比字符串（junction / 大小写 / 分隔符差异会误判）。
 * 返回 null=放行（无权威源可比），或 { why }=拒绝原因。
 */
export function activeRootMismatch(dir) {
    let active;
    try {
        active = activeCacheRoot();
    }
    catch {
        return null;
    } // 未初始化/初始化失败：交给调用方与上游闸门处理
    if (!active)
        return null;
    try {
        const a = realpathSync.native(active);
        const d = realpathSync.native(dir);
        if (a === d)
            return null;
    }
    catch {
        return { why: '缓存根读写异常，无法核对身份，保留不删' };
    }
    return { why: '目标不符：不是本次启用的缓存根（另一处同名根不参与清理）' };
}
/**
 * 空间全清专用根身份闸：与 activeRootMismatch 的「未初始化返回 null」
 * 纯函数夹具兼容口分开，不改那个本体。只供空间全清的真实调用点（index.js 的 /cache/clear
 * all 分支、look.mjs 的 clean --all）在 dispatch 时调用：拿不到本进程有效权威根就拒绝，
 * 不返回默认根、不放行；正常拿到根时照常通过（反向断言由 C626 守）。
 * 直接调 removeAllOwned 的纯函数夹具不经过这里，契约不变。
 */
export function fullClearRootIdentity() {
    let active;
    try {
        active = activeCacheRoot();
    }
    catch (e) {
        return { ok: false, why: `无法取得本次有效缓存根，拒绝空间全清（没有删除任何文件）：${message(e)}` };
    }
    if (!active)
        return { ok: false, why: '缓存根尚未初始化，拒绝空间全清，请重新预览后再试' };
    if (!isOurCacheRoot(active))
        return { ok: false, why: '缓存根标记失效，拒绝空间全清，请重新预览后再试' };
    try {
        realpathSync.native(active);
    }
    catch {
        return { ok: false, why: '缓存根读写异常，无法核对身份，保留不删' };
    }
    return { ok: true, dir: active };
}
/**
 * 这个目录是不是「我们的缓存根」（有没有我们写的标记文件）。
 *
 * CACHE 来自 BILI_WATCH_CACHE / deps-config.json，用户能指到任何目录；指到一个恰好含 BV* 子目录的
 * 素材库，按名字判据就会把用户文件删掉。pickCacheDir() 返回前一定写标记（幂等），所以正常路径上
 * 标记一定在；标记不在就一律不删——宁可留垃圾，也不删用户文件。
 *
 * 2026-12-07：判据收口到 lib/cache-mark.mjs 的 isValidCacheMark——
 * 普通文件、链接不跟随、version=1 + 合法 createdAt。坏标记/链接一律不认，
 * 与初始化（cache-path.mjs）共用同一定义，杜绝"面板认、CLI 不认"分叉。
 */
export function isOurCacheRoot(dir) {
    return isValidCacheMark(dir);
}
/* ── 删除面专用根空间边界（v3，替换旧的「凭证认领」判据）─────────────────────
 * 新口径：只问「这个根是不是本次启用的专用父目录」+「某个 entry 在不在根内」，
 *   不再逐文件问「有没有正向凭证」。root 一律由调用方传入，本模块不读可变状态。
 */
/** 删除面的唯一根门：缓存根真实路径的 basename 必须是专用名。 */
export function isDedicatedRoot(dir) {
    try {
        return basename(realpathSync.native(dir)).toLowerCase() === SPECIAL_ROOT_NAME.toLowerCase();
    }
    catch {
        return false;
    }
}
/** realpath 后确认 entry 在 root 内（含 root 自身），挡 junction/符号链接越界。 */
export function entryInsideDedicatedRoot(root, entry) {
    let r, e;
    try {
        r = realpathSync.native(root);
        e = realpathSync.native(entry);
    }
    catch {
        return false;
    }
    const rel = relative(r, e).toLowerCase();
    if (rel === '')
        return true;
    if (rel === '..' || rel.startsWith(`..${sep}`))
        return false;
    if (isAbsolute(rel))
        return false;
    return true;
}
/**
 * 遍历 root 内所有文件，符号链接一律跳过、每个 entry 过一次空间边界闸。
 * out={files:[],skipped:[]}。删除面的自动清理/全清枚举共用这个骨架。
 */
export function walkInsideRoot(root, dir, out) {
    let list;
    try {
        list = readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return out;
    }
    for (const e of list) {
        const p = join(dir, e.name);
        if (e.isSymbolicLink()) {
            out.skipped.push({ path: p, why: 'link-not-followed' });
            continue;
        }
        if (!entryInsideDedicatedRoot(root, p)) {
            out.skipped.push({ path: p, why: 'outside-dedicated-root' });
            continue;
        }
        if (e.isDirectory())
            walkInsideRoot(root, p, out);
        else
            out.files.push(p);
    }
    return out;
}
/**
 * BV 目录不能只认名字——名字像 BV 且（里面真有我们写的 meta.json，或者目录是空的），才算我们的产物。
 *
 * meta.json 只有 writeMeta() 会写，用户素材库不会有；`frames` / `asr` / `_logs` 这类通用名
 * 不当身份凭证。正则右边界 `(_|$)` 是为 `videoDir()` 的 `BV_标题` 命名留的：
 * 去掉它，`BV1234567890extra/` 这种用户目录也会被认领（C26 钉住这条）。
 * 放宽到「空目录」是 E7 的补充：`videoDir()` 先 mkdir 再校验 BV 有效性，所以
 * `view BV0000000000` 这类失败请求会留下一个空壳，原判据要求 meta.json，于是它既清不掉也永远不消失。
 */
export function isOwnBvDir(p, name) {
    if (!/^BV[0-9A-Za-z]{10}(_|$)/i.test(name))
        return false;
    let list;
    try {
        list = readdirSync(p, { withFileTypes: true });
    }
    catch {
        return false;
    }
    if (list.length === 0)
        return true; // 空壳：我们建过又清空的，清掉不损失任何东西
    // 删除面约束：名字像 BV 不构成删除授权，整棵每一项都必须有正向凭证（全或无）。
    //   C242：只有 last-error.json 的失败目录，和只跑过 frames 的目录（顶层没有
    //   meta.json、只有批次级 meta）都靠这条逐项判据认出——身份凭证不是非得顶层那张，
    //   BV 帧名 / 批次 meta / 有真批次背书的 source.mp4 都能逐项自证；用户自放的
    //   .psd / notes.txt / 孤立 source.mp4 过不了这关。
    //   整棵判定统一由 dirIsProvablyOurs 代表，本函数只持 BV 名字这一道门，
    //   不另写一套下钻/全或无逻辑（两个删除入口不再分叉）。
    return dirIsProvablyOurs(p, 0);
}
/**
 * 自动清理（autoCleanCache → walkEntries）按条目判归属。`root` 是缓存根，由调用方传入。
 *
 * 判据必须与 removeOwned（用户点清理）完全一致，否则「自动清理删了、手点不删」——
 * 这正是 E8 #1 的形态：同一个删除面两个入口，判据宽的那个就成了漏洞。
 */
/**
 * 2026-11-05（0.4.7 删除面 P0）：**扩展名退出归属判据**。
 *   原来 `OUR_ENTRY_EXT` 证明的是「这类文件我们会写」，`isOurChild` 却拿它当
 *   「这个文件是我们写的」——用户拍的 `1.jpg` 同样是 .jpg，于是整棵 frames/ 被删，
 *   而且 `skipped` 是空数组。现在只认下面三类正向凭证，没有凭证就承认认不出、不动。
 */
/**
 * 本轮给不出「每一项都有正向凭证」的目录 —— 一律不认领（宁可少删），不编规则填表。
 *   ・sheet-tmp / substrip-tmp：内部是 `%02d.jpg`，与用户 `01.jpg` 不可区分（look.mjs:2010/:2081）
 *   ・frames-dl / audio-dl：通用 URL 下载目录，内部文件名来自网络、不可枚举（look.mjs:3399/:3413）
 *   ・_hot：trimForModel 的全局结果缓存，与具体视频无关。由 videoDir('_hot') 落盘
 *        （bvOf('_hot')='_hot'），能过 videoDir 但过不了 isOwnBvDir 的 BV 形状。
 *        留在 UNPROVABLE_DIRS 是因为跨视频共享、不该被单视频清理连带，不是文件名认不出
 *        （内部 .tool.txt 有 PROVEN_TOOL_TXT_RE 精确凭证）。
 * 这五个都由夹具的 `*_userSurvived` / `*_notClaimed` 覆盖。
 *
 * 两份清单互指（0.4.15 判定层收敛）：本集合是**黑名单 / 不可认领清单**，data 语义一字未改；
 * `lib/consts.mjs` 的 `OWN_CACHE_DIRS` 是**白名单 / 可按名字整棵删清单**。
 * 交集正好这 5 项（sheet-tmp / substrip-tmp / frames-dl / audio-dl / _hot，UNPROVABLE 独有 0 项），
 * 语义相反；**交集以本集合（不可认领）为准**：`dirIsProvablyOurs` 命中本集合即不认，
 * `removeOwned` 也用本集合屏蔽 `looksLikeOwnUrlDir`。两份声明看着冗余，实为两套授权语义。
 */
export const UNPROVABLE_DIRS = new Set(['sheet-tmp', 'substrip-tmp', 'frames-dl', 'audio-dl', '_hot']);
// 0.4.15 判定层收敛：`logsDirIsOurs` 已删除（退役判据，外部调用点 0，死代码）。
//   历史上它按「目录名 + .log/.jsonl 扩展名」认领 _logs，但日志早已退出删除决策；
//   真正的跳过逻辑收敛在 `dirIsProvablyOurs` 的 `_logs` 一行硬 false 上（见下方）。
/** 两条删除路径共用的跳过理由：用户要看得见「日志是刻意留的」，不是认不出归属。 */
export const LOGS_SKIP_WHY = '日志不参与清理（只计入面板「当前占用」）';
// C242：--all 下的「目录由本插件创建」正面凭证。三类任一即可：
//   meta.json / manifest.json / gen-<hash> 命名；并且内部不许出现用户扩展名。
// 常规 clean 与自动清理仍然一律跳过这五个名字，放开只挂在 --all 上。
const USER_EXT_RE = /\.(?:psd|ai|eps|docx?|xlsx?|pptx?|pdf|zip|rar|7z|exe|dll|msi|iso|torrent|key|pem)$/i;
const GEN_DIR_RE = /^gen-[0-9a-f]{6,}$/i;
/**
 * 0.4.13（§5.8.7 / A5 类 12·13）：临时目录的**代码自证正向凭证**。
 * 判的是「这个目录名由代码拼、内层文件名由代码生成」，不是「看起来像」。四类形状：
 *   · sheet-tmp/<BV>-<NxN>/、substrip-tmp/<BV>/：内层是 `%02d.jpg`（look.mjs:2251/…），
 *     父名 BV 主体 + 可选 `-<grid>` 由代码拼。内层**只允许** `^\d{2}\.jpg$`，多一个别的文件就不认。
 *   · frames-dl/<tag>/、audio-dl/<tag>/：内层来自网络不可枚举——只认 4a 写下的 v2 账本：
 *     目录里有 meta.json（ledgerVersion=2、files 非空），且每个普通文件都在账本 files 里。
 *   · gen-<hash>/（GEN_DIR_RE）：沿用既有凭证，video/audio 都按这条走。
 * 一律不放宽 UNPROVABLE_DIRS：只在 --all 下放 allProofDir 调用（见 dirIsProvablyOurs）。
 */
const TMP_PARENT_RE = /^(BV[0-9A-Za-z]{10})(?:-\d+x\d+)?$/i;
// 0.4.13 `[09:44]` 拍板：TMP_JPG_RE 从 `\d{2}` 放宽到 `\d{2,4}`。
//   实测 grid 无上限（look.mjs:2211-2214 只挡 `!cols||!rows`），n=cols*rows 可达 10x10=100，
//   `String(i+1).padStart(2,'0')` 对第 100 张产出 `100.jpg`（三位）；帧源受 maxFrames 上限
//   500（可调 100–1000）约束，故最多四位。**仍按位数下限 2**（`01.jpg` 起），不是 `^\d+\.jpg$` 通吃。
const TMP_JPG_RE = /^\d{2,4}\.jpg$/i;
function provenTmpDir(p, depth = 0) {
    if (depth > 4)
        return false;
    let list;
    try {
        list = readdirSync(p, { withFileTypes: true });
    }
    catch {
        return false;
    }
    if (!list.length)
        return false;
    const parent = basename(p);
    const sub = list.filter((e) => e.isDirectory());
    const files = list.filter((e) => !e.isDirectory());
    // 类 12：父名是 BV（可带 -NxN），内层全是补零 jpg（2–4 位），无子目录、无其它文件。
    if (TMP_PARENT_RE.test(parent) && sub.length === 0 && files.length > 0
        && files.every((e) => TMP_JPG_RE.test(e.name)))
        return true;
    // 类 13-a：gen-<hash> 目录，沿用既有凭证（内部 mp4/m4a 不在 USER_EXT_RE，能过）。
    if (GEN_DIR_RE.test(parent))
        return list.every((e) => !e.isDirectory() || provenTmpDir(join(p, e.name), depth + 1));
    // 类 13-b：frames-dl / audio-dl 的 <tag> 目录——只认 v2 账本（4a 写侧产物）。
    if (files.some((e) => e.name === 'meta.json')) {
        const ledger = ledgerFilesOf(p);
        if (ledger.size === 0)
            return false;
        const others = files.filter((e) => e.name !== 'meta.json' && !/\.lock$/i.test(e.name));
        if (others.length && !others.every((e) => ledger.has(e.name)))
            return false;
        return sub.every((e) => provenTmpDir(join(p, e.name), depth + 1));
    }
    return false;
}
function allProofDir(p, depth = 0) {
    if (depth > 4)
        return false;
    // 0.4.13 类 12/13：代码自证的临时目录（父名由代码拼、内层由代码生成）整棵认领。
    //   放在最前，优先于「内层文件名看不出归属」的旧判定——这是补正向凭证，不是放宽排除。
    if (provenTmpDir(p, depth))
        return true;
    let list;
    try {
        list = readdirSync(p, { withFileTypes: true });
    }
    catch {
        return false;
    }
    const ownFile = (n) => n === 'meta.json' || n === 'manifest.json' || n === 'last-error.json' || PROVEN_NAME_RE.test(n);
    const hasProof = list.some((e) => !e.isDirectory() && ownFile(e.name)) || GEN_DIR_RE.test(basename(p));
    const subDirs = list.filter((e) => e.isDirectory());
    // 顶层容器自己没有清单时，允许「每个子目录都有凭证」；但混进一个没凭证的子目录就整棵不认。
    if (!hasProof && (subDirs.length === 0 || !subDirs.every((e) => allProofDir(join(p, e.name), depth + 1))))
        return false;
    for (const e of list) {
        if (e.isDirectory()) {
            if (!allProofDir(join(p, e.name), depth + 1))
                return false;
        }
        else if (USER_EXT_RE.test(e.name)) {
            return false;
        }
    }
    return true;
}
/**
 * 归属台账唯一事实源：meta.json 里 ledgerVersion===2 的逐写盘点 files（由
 * lib/frames.mjs 的 ledgerFilesOf 读入）。旧版（v1）全目录快照在 mergeLedger 里已
 * 降级为 legacyFiles，不参与判定，ledgerFilesOf 对其返回空集。
 * manifest.json 仍由 lib/frames.mjs 的 readManifest / waitManifest 当「这批帧抽完了」
 * 的完成凭据使用，那不是归属台账，本模块读侧只走 meta.json 这一条路径。
 *
 * 0.4.15：不再保留 `manifestFilesOf` 别名——本模块直接调 `ledgerFilesOf`。
 * 它是**数据源**（只返回 files[].name 的 Set），不计入判定入口，也不含目录身份凭证。
 */
/**
 * 点开头名字的**精确白名单**。
 *
 * 原来这里写 `if (e.name.startsWith('.')) return true`，把用户的 `.gitignore` /
 * `.obsidian/app.json` 也认领；1526 换成 `endsWith('.lock')` 后，又轮到用户的
 * `.obsidian.lock` 被删。**按前导点猜、按后缀猜，都是猜**——现在只认逐个 grep 到
 * 落盘点的真实锁名，且剥掉 `.lock` 后底下的名字还得能过同一套凭证。
 *
 * 真实写入点（逐处 grep 生产代码，不凭记忆）：
 *   ① `.lock`                  lib/locks.mjs:125 tryLockSync(dir, '.lock') 默认名
 *   ② `.meta-<base>.lock`     tools/look.mjs:2287 / :2303
 *   ③ `.<BV>-p<N>.lock`       tools/look.mjs:1057（asr 转写互斥）
 *   ④ `.<BV>-<NxN>.lock`      tools/look.mjs:2011（sheet 拼图互斥）
 *   ⑤ `.<BV>.lock`            tools/look.mjs:2082（字幕带拼图互斥）
 *   ⑥ `.write-test-<pid>`     lib/cache-path.mjs:138（无 .lock 后缀）
 * `CACHE_MARK` 在 hasPositiveProof 里已有单独一行，不走这里。
 *
 * 边界如实写：用户的 `.obsidian.lock` 剥完底名是 `.obsidian`，过不了任何一条 → 不动；
 * `notes.lock` 不以点开头，根本不进这个函数，落 `PROVEN_NAME_RE.test()` 判 false → 不动。
 * `.${tag}.lock`（tools/look.mjs:3280 本地转写，tag 由调用方给、形状不可枚举）本轮
 * **不认领**：宁可留一个我们自己的残留锁，也不猜用户文件。不放行点开头的目录
 * （`.obsidian/` / `.git/`）：名字不算证据。
 */
/**
 * pN 级共享源 source.mp4 的唯一背书：同一 pN 下确实存在本产品抽帧批次。
 *   路径形状（frames/pN/source.mp4）不是删除授权——用户自建的
 *   `BVxxx_素材/私人剪辑/frames/p1/source.mp4` 形状完全一样却不是我们的产物。
 *   只在兄弟目录里有 BV 帧名凭证、且那棵目录整棵可证时才认这颗共享源；
 *   孤立的 source.mp4 一律 foreign 保留。
 *   只下钻子目录、不碰 source.mp4 自己，避免与 dirIsProvablyOurs(pN) 互相递归。
 */
export function sourceHasProvenBatchSibling(pnDir, depth) {
    if (depth > 8)
        return false;
    let list;
    try {
        list = readdirSync(pnDir, { withFileTypes: true });
    }
    catch {
        return false;
    }
    for (const e of list) {
        if (!e.isDirectory())
            continue;
        const sub = join(pnDir, e.name);
        let names;
        try {
            names = readdirSync(sub);
        }
        catch {
            continue;
        }
        if (!names.some((n) => PROVEN_NAME_RE.test(n)))
            continue;
        if (dirIsProvablyOurs(sub, depth + 1))
            return true;
    }
    return false;
}
/**
 * 1713 源专项 / 1823 边界：共享源身份四态判定（计量/依赖/资格共用的同一份依据）。
 *
 * 只回答「这份 source.mp4 的身份依据处于哪种状态」，不做任何删除/保护决定，也不改
 * files/boundFiles / PROVEN_* 白名单——那份是删除授权，源版本依据绝不进去。
 * 四态按优先级短路：
 *   proven    版本记录存在且当前 bytes+sha256 吻合：本插件真写入的那份，跨批次/重启可复核。
 *   mismatch  版本记录存在但当前内容失配：同名换源。一票否决，禁止回退到兄弟帧名重新认领——
 *             否则用户替换进来的同名文件会被旧批次的帧名「认领」成我们的源，放宽删除授权。
 *   legacy    无版本记录，但兄弟批次仍有可证身份：旧源沿用原有合法依据，不动既有判据。
 *   unproven  无版本记录也无兄弟背书：缺证孤立文件。保留、计入实际占用，不冒充已证源进预算。
 *
 * 记录读的是 pN 目录自己 meta.json.writes[source.mp4 完整路径]，与写入侧 recordWrites
 * （tools/look.mjs ensureSourceMp4 落盘后调用）同一份，键用 resolve 完整路径、值 bytes+sha256。
 */
export function sourceProvenState(pnDir, depth = 1) {
    const mp4 = join(pnDir, 'source.mp4');
    let rec = null;
    try {
        const meta = record(JSON.parse(readFileSync(join(pnDir, 'meta.json'), 'utf8')));
        if (meta && meta.ledgerVersion === 2 && meta.writes && typeof meta.writes === 'object') {
            const v = record(record(meta.writes)?.[resolve(mp4)]);
            if (v && typeof v.bytes === 'number' && typeof v.sha256 === 'string')
                rec = v;
        }
    }
    catch { }
    if (rec)
        return ownsWrite(pnDir, mp4) ? 'proven' : 'mismatch';
    return sourceHasProvenBatchSibling(pnDir, depth) ? 'legacy' : 'unproven';
}
/**
 * 一个批次目录是否仍有「身份残留」——源保护的核心判据。
 * 旧判据只看 PROVEN_NAME_RE 帧名，
 * 帧被删光后批次只剩 meta.json 就认不出身份，源被误放行。批次身份是跟着
 * meta.json 走的（meta.json 在 PROVEN_FIXED_NAMES 里），所以这里把 meta.json
 * 也算身份残留：目录里还有可证内容（帧名或 meta.json）且整棵可证即为有身份。
 *
 * 必要凭据保留也不能让已清空批次永远钉住源：
 *   把「凭据残留」和「源仍被引用」分开——meta.json 只证明「这曾是我产的」，
 *   不证明「源还被它需要」。只有未过期的 meta.json 才算「源仍被引用」；
 *   过期的 meta.json 只是凭据残留，不再钉住源。帧名（真实成员）仍在就算引用。
 *   cutoff 默认 -Infinity：夹具/老调用不传时，任何 meta 都算身份，维持 C628/C631
 *   既有期望；生产路径 autoCleanCache 传真实 cutoff，过期凭据不再永钉源。
 */
function batchHasIdentity(sub, depth = 1, cutoff = -Infinity) {
    let names;
    try {
        names = readdirSync(sub);
    }
    catch {
        return null;
    } // null = 读不出来，调用方保守保留
    const hasFrame = names.some((n) => PROVEN_NAME_RE.test(n));
    let hasLiveMeta = false;
    for (const n of names) {
        if (!PROVEN_FIXED_NAMES.has(n))
            continue;
        try {
            if (lstatSync(join(sub, n)).mtimeMs >= cutoff) {
                hasLiveMeta = true;
                break;
            }
        }
        catch {
            return null;
        } // 读不出来保守保留
    }
    if (!hasFrame && !hasLiveMeta)
        return false;
    return dirIsProvablyOurs(sub, depth);
}
/**
 * 处置前核实共享源的依赖范围。
 * 在删除动作之前调用，记下 pN 下哪些批次目录有可证身份、哪些是活锁、哪些读不出来，
 * 随 sharedSources 带进第二轮。这样「最后一张帧消失就失去批次身份」不会再发生——
 * 处置后按这份范围的实际残留判断，而不是靠删后重新 readdir 重新认批次。
 * 返回 { batches: [{ name, hadLock, unreadable }], unreadable: boolean }。
 */
export function probeSharedSourceDependencies(pnDir, cutoff = -Infinity) {
    let list;
    try {
        list = readdirSync(pnDir, { withFileTypes: true });
    }
    catch {
        return { batches: [], unreadable: true, active: true }; // 读不出来按活跃保守保留
    }
    const batches = [];
    let unreadable = false;
    let active = false;
    for (const e of list) {
        if (e.name.endsWith('.lock')) {
            batches.push({ name: e.name, hadLock: true, unreadable: false });
            active = true;
            continue;
        }
        if (!e.isDirectory()) {
            // 源自身新鲜度不算「批次活跃」——source.mp4 是依赖方，
            // 若用它自己的 mtime 证明活跃，则「源新帧旧」时过期帧会被错误整组保护。
            // 只有 pN 直属的身份文件（meta.json 等）新鲜才算批次活跃；source.mp4 明确排除。
            if (e.name === 'source.mp4')
                continue;
            const identity = PROVEN_NAME_RE.test(e.name) || PROVEN_FIXED_NAMES.has(e.name);
            if (identity) {
                try {
                    if (lstatSync(join(pnDir, e.name)).mtimeMs >= cutoff)
                        active = true;
                }
                catch {
                    unreadable = true;
                }
            }
            continue;
        }
        const sub = join(pnDir, e.name);
        let names;
        try {
            names = readdirSync(sub);
        }
        catch {
            unreadable = true;
            batches.push({ name: e.name, hadLock: false, unreadable: true });
            continue;
        }
        // 批次是否活跃：身份文件（PROVEN 帧名或 meta.json）里有未过期的。
        // meta.json 新鲜 = 批次仍在用 = 连帧带源一起保留（避免最后一张帧消失就失去身份）。
        let batchActive = false;
        for (const n of names) {
            if (!(PROVEN_NAME_RE.test(n) || PROVEN_FIXED_NAMES.has(n)))
                continue;
            try {
                if (lstatSync(join(sub, n)).mtimeMs >= cutoff) {
                    batchActive = true;
                    break;
                }
            }
            catch {
                unreadable = true;
            }
        }
        if (batchActive)
            active = true;
        batches.push({ name: e.name, hadLock: false, unreadable: false, active: batchActive, hasIdentity: names.length > 0 });
    }
    return { batches, unreadable, active };
}
/**
 * 共享源（frames/pN/source.mp4）在自动清理里是否仍受保护。
 * 判据不是「有没有批次目录」，而是「依赖范围里删完还有没有实际内容」——
 * 批次被本轮删空后源才可释放；活锁/读不出来一律保守保留。
 * 可选入参 scope = probeSharedSourceDependencies 的返回值（处置前已核实的范围）：
 *   - 给了 scope：按 scope.batches 逐条看删后实际残留（身份残留含 meta.json）/活锁/读失败，
 *     任一条判不了就保留；不再靠删后重新 readdir 认批次身份。
 *   - 没给 scope：兼容旧调用，当场 readdir + 身份判据判断（纯函数夹具仍可用）。
 * 返回 { protected, why, bytes }：
 *   why ∈ still-has-batch-files | has-lock | unreadable | free
 */
export function sharedSourceProtected(pnDir, scope = null, cutoff = -Infinity) {
    const bytes = sourceBytes(pnDir);
    if (scope && Array.isArray(scope.batches)) {
        if (scope.unreadable)
            return { protected: true, why: 'unreadable', bytes };
        for (const b of scope.batches) {
            if (b.hadLock)
                return { protected: true, why: 'has-lock', bytes };
            if (b.unreadable)
                return { protected: true, why: 'unreadable', bytes };
            const sub = join(pnDir, b.name);
            const identity = batchHasIdentity(sub, 1, cutoff);
            if (identity === null)
                return { protected: true, why: 'unreadable', bytes };
            if (identity)
                return { protected: true, why: 'still-has-batch-files', bytes };
        }
        return { protected: false, why: 'free', bytes: 0 };
    }
    // 无 scope 的兼容分支：处置前范围不可得时，当场按同一身份判据保守判断。
    let list;
    try {
        list = readdirSync(pnDir, { withFileTypes: true });
    }
    catch {
        return { protected: true, why: 'unreadable', bytes };
    }
    for (const e of list) {
        if (e.name.endsWith('.lock'))
            return { protected: true, why: 'has-lock', bytes };
        if (!e.isDirectory())
            continue;
        const identity = batchHasIdentity(join(pnDir, e.name), 1, cutoff);
        if (identity === null)
            return { protected: true, why: 'unreadable', bytes };
        if (identity)
            return { protected: true, why: 'still-has-batch-files', bytes };
    }
    return { protected: false, why: 'free', bytes: 0 };
}
function sourceBytes(pnDir) {
    try {
        return lstatSync(join(pnDir, 'source.mp4')).size;
    }
    catch {
        return 0;
    }
}
/**
 * B-2：共享源依赖核对（纯函数，不碰磁盘）。
 * `deps` 形如 [{ name, batch, cause }]，只有 cause === 'ok' 表示已通过核对。
 * 只有全部依赖 cause==='ok' 才允许删除源；任一不满足 → protected:true 并逐条报出反例。
 * 设计保守：空依赖（孤立源）也保护，调用方若判定无同 P 批次可不传 source entry。
 */
export function sharedSourceDeletionDecision(deps) {
    const list = Array.isArray(deps) ? deps : [];
    const counterexamples = list.filter((d) => d?.cause !== 'ok').map((d) => ({
        name: d?.name ?? '', batch: d?.batch ?? '', cause: d?.cause ?? 'unknown',
    }));
    return { canDelete: list.length > 0 && counterexamples.length === 0, counterexamples };
}
/**
 * B-2：preview 阶段枚举某 pN 下共享源的静态依赖清单（同一 pN 的所有抽帧批次）。
 * cause 此时只标 'ok'（可读、是依赖）或 'unreadable'（读失败）；
 * 「是否选中 / 是否在删除集 / 是否有锁 / 是否变化」留到 confirm 阶段精化。
 * 空清单（孤立源）意味着判据不足，sharedSourceDeletionDecision 会保护它。
 */
/**
 * 逐条正向凭证。`manifest` 是所在目录 meta.json 逐写盘点（ledgerVersion===2）的
 * files 集合，由 ledgerFilesOf 读入（本模块直接调用，无别名）。目录一律递归：名字像
 * 不算证据，必须里面每一项都过。
 */
function hasPositiveProof(dir, e, manifest, depth) {
    if (e.name === CACHE_MARK)
        return true;
    if (e.name.startsWith('.'))
        return isProvenDotName(e.name);
    if (e.isDirectory())
        return dirIsProvablyOurs(join(dir, e.name), depth + 1);
    if (PROVEN_FIXED_NAMES.has(e.name))
        return true;
    // v3 默认布局 / `--keep-source` 把源视频留在 frames/<pN>/source.mp4。
    //   路径形状不是删除授权：用户自建的 `BVxxx_素材/.../frames/p1/source.mp4`
    //   形状完全一样，却不是本产品产物。
    //   1713 源专项 / 1823 边界：认领走 sourceProvenState 四态（计量/依赖/资格共用同一份依据）：
    //     proven  版本记录吻合 → 认得出，帧清空后仍进受管账面；
    //     legacy  无版本记录但兄弟批次可证 → 旧证沿用，判据一点不改；
    //     mismatch 版本记录失配（同名换源）→ 一票否决，禁止回退兄弟帧名认领；
    //     unproven 缺证孤立 → foreign 保留、占盘、不进预算。
    //   这是「认不认得出」的入口；删不删仍由 index.js 第二轮按依赖+自身资格判。
    if (e.name === 'source.mp4' && /^p\d+$/i.test(basename(dir)) && basename(dirname(dir)) === 'frames') {
        const st = sourceProvenState(dir, depth);
        return st === 'proven' || st === 'legacy';
    }
    // New R1 receipts use the content-bound ledger, not legacy name-only proof.
    // Full old ASR text (even with its terminator) proves readability, not who last edited it.
    // New speech names and old internal keys must never fall through to by-name/broad legacy ownership.
    const part = basename(dir), parent = dirname(dir);
    const unit = basename(dirname(parent)), bv = unit.slice(0, 12);
    if (BV_PART_RE.test(part) && basename(parent) === 'asr' && BV_DIR_RE.test(unit) && (e.name === SPEECH_BOOK || speechMember(e.name, bv, part))) {
        return publishedSpeechMember(dir, e.name, bv, part);
    }
    if (part === 'asr' && BV_DIR_RE.test(basename(parent)) && oldSpeechPart(basename(parent).slice(0, 12), e.name)) {
        return manifest.shaVerified?.has(e.name) === true;
    }
    if (isHeldArtifactName(e.name))
        return manifest.shaVerified?.has(e.name) === true;
    if (manifest.has(e.name))
        return true;
    // 收紧凭证：`.tool.txt` 只在「命令名.时间戳36进制段.tool.txt」这个精确形状下
    //   才算正凭证（PROVEN_TOOL_TXT_RE，落盘点 index.js 的 trimForModel）。旧的 `\.tool\.txt$`
    //   后缀通吃把用户自建的「笔记.tool.txt」也判 own 并真删（F-01 第一现场）。
    if (PROVEN_TOOL_TXT_RE.test(e.name))
        return true;
    // `${out}.part` 是断点续传的半成品（`lib/media.mjs:115` / `scripts/fetch-deps.mjs:443`）。
    //   不按 `.part` 后缀猜归属：剥掉后缀后**底下的名字本身还得能过同一套凭证**，
    //   于是 `BV…-01.jpg.part` 清得掉，用户放的 `随便.part` 依然认不出、不动。
    if (/\.part$/i.test(e.name)) {
        const base = e.name.slice(0, -5);
        return !isHeldArtifactName(base) && (PROVEN_FIXED_NAMES.has(base) || manifest.has(base)
            || PROVEN_TOOL_TXT_RE.test(base) || PROVEN_NAME_RE.test(base));
    }
    return PROVEN_NAME_RE.test(e.name);
}
/**
 * 两值归属：只分 'own' | 'foreign'。
 *
 * 为什么从三值退回来：0.4.11 曾把「认不出」拆成 foreign（扩展名可疑）+ gray（其余），
 *   并让 gray 默认进 entries 可删。但用户随手放进缓存的 .jpg / .md / .mkv / 无扩展名
 *   文件恰好全部是「没有正向凭证 + 扩展名不在黑名单」的形状 ——
 *   **gray 可删 ≡ 删掉所有我们没登记的文件**，且 skipped 还是空数组，用户毫无信号。
 *   误删形态与修好后的行为都由真跑夹具覆盖，不靠形状推测。
 *
 * 现在的口径：**有没有正向凭证是唯一分界**。
 *   · own     → 收进 entries，该删（我们自己写的，含台账文件本身）；
 *   · foreign → 一律进确认框保留清单，默认不动，只有调用方显式带
 *     includeUnknown（面板勾选「连同这些文件一起删除」）才纳入删除。
 *   USER_EXT_RE 不再参与散文件分类：黑名单只用来挡 allProofDir 的目录整体认领
 *   （见 :169），拿它当「哪些文件可能是用户的」是猜，猜错就丢数据。
 *
 * 代价如实写：没登记进台账的老 mp4 / 中间产物现在也按 foreign 默认保留，
 *   彻底清空删不掉，需要用户手动清或勾一次。**宁可删不掉，也不许再误删。**
 *   台账补登只对新产物生效，见 lib/frames.mjs 的 writeManifest。
 *
 * 0.4.15 收敛：授权分类的唯一入口。函数体内只转调 `hasPositiveProof` 这一个判定
 * （`PROVEN_FIXED_NAMES.has` 是数据查表、不是判定；`hasPositiveProof` 内部的目录递归
 * 属单条目判据自身的层级下钻，不是另一个授权分类）。`includeUnknown` 由调用方消费，
 * 本函数不读它——早期「classifyLoose 吃 includeUnknown」的口径已作废。
 */
function classifyLoose(dir, e, manifest, depth, opts) {
    // 台账文件本身恒定 own：manifest.json / meta.json 不会出现在自己（或同目录 meta.json）
    //   的 files 里，不能让它们因为「没凭证」掉进保留清单 —— 那是插件自己的完成凭据，
    //   不该要用户勾一次才删。hasPositiveProof 里也有一行 PROVEN_FIXED_NAMES，
    //   这里在分类入口再短路一次，让「台账文件不走凭证判断」成为显式规则（C357 守）。
    if (PROVEN_FIXED_NAMES.has(e.name))
        return 'own';
    if (hasPositiveProof(dir, e, manifest, depth))
        return 'own';
    return 'foreign';
}
/** 保留这个名字：`removeOwned` 与自动清理的内容校验都从这里进。 */
function isOurChild(e, dir, manifest, depth) {
    return hasPositiveProof(dir, e, manifest, depth);
}
/**
 * 「整棵删」的唯一授权：目录里每一项都有正向凭证（全或无）。
 *   空目录 true（清掉 mkdir 留下的空壳）；读不出来 / 超过 8 层 → false（安全侧）。
 */
export function dirIsProvablyOurs(p, depth = 0, opts = {}) {
    if (depth > 8)
        return false;
    // 日志不参与任何清理。
    //   两条删除路径都在枚举入口显式跳过 _logs，这里再兜一层：容器下钻遇到同名子目录
    //   也不许整棵认领，免得 runs.jsonl 被固定产物清单判成 own 删掉。
    //   0.4.18 起日志已搬出缓存树，不再计入面板「当前占用」（cacheBreakdown 的 dirStat
    //   不传 includeLogs），改由第四栏统计新日志根；旧 cache/_logs 历史副本保留原字节。
    //   行为判据 C367 守「占用与日志解耦、第四栏单独统计」；退役的 logsDirIsOurs
    //   已删除，本行仍是日志不参与清理的唯一判据锚点。
    if (basename(p) === '_logs')
        return false;
    if (UNPROVABLE_DIRS.has(basename(p))) {
        if (!opts.all)
            return false;
        return allProofDir(p);
    }
    let list;
    try {
        list = readdirSync(p, { withFileTypes: true });
    }
    catch {
        return false;
    }
    if (list.length === 0)
        return true;
    const manifest = ledgerFilesOf(p);
    return list.every((e) => isOurChild(e, p, manifest, depth));
}
/** CLI `--fresh` 那条路径用：返回该目录里「有正向凭证」的条目名集合。 */
export function provableNamesIn(dir) {
    const ok = new Set();
    let list;
    try {
        list = readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return ok;
    }
    const manifest = ledgerFilesOf(dir);
    for (const e of list)
        if (hasPositiveProof(dir, e, manifest, 0))
            ok.add(e.name);
    return ok;
}
/**
 * 分发器：按第一段名字把条目派给已有的判定，本身不持有判据。
 *
 * 0.4.15 收敛：白名单段转调 `dirIsProvablyOurs`（整棵判据的唯一核），BV 段转调
 * `isOwnBvDir`（其内部整棵部分仍由 `dirIsProvablyOurs` 代表），点文件走
 * `isProvenDotName` 凭证白名单表。本函数不是第四个判定入口——它只是选择走哪一个核，
 * 不另写一套「归不归我们」的实现。
 */
export function isOwnedEntry(root, p) {
    const rel = relative(root, p);
    const first = rel.split(/[\\/]/)[0] ?? '';
    if (OWN_CACHE_DIRS.has(first)) {
        // 2026-11-01（P1-5）：原来这里直接 `return true`。现在要看内容。
        // 0.4.15：白名单别名已删，直接转调整棵判据（原 whitelistDirIsOurs 就是它的纯别名）。
        return dirIsProvablyOurs(join(root, first), 0);
    }
    // 1526 返工：顶层点文件与白名单目录内部走同一套精确白名单，两个删除入口不分叉。
    if (first.startsWith('.') && isProvenDotName(first))
        return true;
    return isOwnBvDir(join(root, first), first);
}
/**
 * 统计一棵子树的「文件数 / 字节数」。
 *
 * 两处口径必须一致，否则面板「当前占用」与 clean 报的「已清理 X MB」对不上：
 *   - 跳过标记文件与 `_logs`：「占用」应当等于「立即清除能清掉的量」，
 *     否则清了以后永远显示 52 B + 日志大小，用户以为没清干净；
 *   - 一律 `lstat`：`rmSync` 删符号链接只删链接本身，按 `stat` 取的是目标大小，会虚高；
 *   - 非目录（含符号链接）按自身大小计一次：原来 look.mjs 那份写 `else if (e.isFile())`，
 *     链接两个分支都不进、直接被跳过，与 index.js 的 `else` 口径不同。
 */
export function dirStat(dir, opts = {}) {
    let bytes = 0;
    let files = 0;
    // 0.4.11：默认口径一字未动（占用 == 立即清除能清掉的量，日志留着排障）。
    //   只有面板「三个数」那一路传 includeLogs，把 _logs 计入**物理占用**——
    //   否则 `--all` 会把日志算进「本次可删」却不算进「占用」，X − Y 会翻负。
    const includeLogs = opts?.includeLogs === true;
    const walk = (d) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.name === CACHE_MARK)
                continue;
            if (!includeLogs && e.name === '_logs')
                continue;
            const p = join(d, e.name);
            if (e.isDirectory())
                walk(p);
            else {
                files += 1;
                try {
                    bytes += lstatSync(p).size;
                }
                catch { }
            }
        }
    };
    try {
        walk(dir);
    }
    catch { }
    return { bytes, files };
}
/** 候选枚举的两种空结果；未标记根与枚举异常都走这里，绝不把失败伪装成可删。 */
function emptyPreview() {
    return { count: 0, bytes: 0, files: 0, tokens: [] };
}
// 0.4.18 第四栏：日志字节单独统计，不进 X/Y/Z 三栏；logsDir 由调用方注入（不 import cache-path，避免环）。
function logsStatOf(logsDir) {
    return typeof logsDir === 'string' && logsDir ? dirStat(logsDir) : { bytes: 0, files: 0 };
}
function emptyBreakdown() {
    return { occupied: { bytes: 0, files: 0 }, removable: { count: 0, files: 0, bytes: 0 },
        unrecognized: { bytes: 0, files: 0 }, unrecognizedCount: 0, unknownFiles: [],
        logs: { bytes: 0, files: 0 } };
}
// 空 BV 壳：普通清理清空文件后，BV 目录可能因帧批次锁/等锁生产者而留成空目录。
// 它不是「有内容可清理」的条目；预览与干跑不再把它算进可清项，改记 skipped 说明。
// 只认 BV 形目录，不按字节过滤：零字节真实文件仍是 files=1 的有效项。
export const isEmptyBvShell = (e) => String(e?.rel || '').endsWith('/') &&
    BV_DIR_RE.test(String(e?.name || '')) && Number(e?.files) === 0;
export const EMPTY_BV_WHY = '空目录（0 个文件），没有可清理内容；实际清理时可能移除';
const EMPTY_BV_FULL_PREVIEW_WHY = '空目录（0 个文件），本次彻底清空不会移除已有空目录';
export const EMPTY_BV_KEPT_WHY = '空目录（0 个文件），没有可清理内容，已保留';
export const EMPTY_BV_REMOVED_WHY = '空目录（0 个文件），没有可清理内容，清理时已移除';
export const fullEmptyBvNote = (e) => ({ kind: 'empty', name: e.name, why: EMPTY_BV_FULL_PREVIEW_WHY });
const withoutEmptyBv = (entries) => entries.filter((e) => !isEmptyBvShell(e));
function previewFromEnum(entries, foreign) {
    const visible = withoutEmptyBv(entries);
    return {
        count: visible.length,
        files: visible.reduce((n, e) => n + e.files, 0),
        bytes: visible.reduce((n, e) => n + e.bytes, 0),
        unknownFiles: foreign,
        // tokens 仍覆盖全部 entries：保留原删除范围，尤其不让全清确认丢掉原本会尝试的空壳条目。
        tokens: [...entries.map(entryToken), ...foreign.map(entryToken)],
    };
}
function breakdownFromEnum(occupied, entries, skipped, foreign, logsInfo) {
    const visible = withoutEmptyBv(entries);
    const removable = {
        count: visible.length,
        files: visible.reduce((n, e) => n + e.files, 0),
        bytes: visible.reduce((n, e) => n + e.bytes, 0),
    };
    const skippedCount = skipped.length + (entries.length - visible.length);
    return {
        occupied,
        removable,
        // Z = X − Y：占用恒等于可删 + 认不出，两个数同源、不许把 Y 并进 X 显示。
        unrecognized: { bytes: occupied.bytes - removable.bytes, files: occupied.files - removable.files },
        unrecognizedCount: skippedCount,
        unknownFiles: foreign,
        // 第四栏「运行日志」：新日志根（含 archive 历史副本）字节，由调用方注入 logsDir 后单独统计。
        logs: logsInfo || { bytes: 0, files: 0 },
    };
}
/**
 * 面板「占用 / 本次可删 / 认不出」三个数的唯一来源。
 *   X=占用（dirStat 物理占用，0.4.18 起不含 _logs，排除缓存根标记）
 *   Y=本次可删（enumerateForAll 的归属判据）
 *   Z=认不出 = X − Y（后端减法口径；第四栏单独统计日志，不进这三栏）
 * 三者在同一处算出来，不许前端自己拿两个数相减拼第三个数，也不许把 Y 并进 X 显示。
 * 用于面板挂载和清理后的统计，独立于 /status 的 8 秒轮询。
 */
export function cacheBreakdown(root, opts = {}) {
    if (!isOurCacheRoot(root))
        return emptyBreakdown();
    // 0.4.18：日志搬出三栏——占用不再含 _logs，X = Y + Z 恢复；日志字节进第四栏 logs。
    const occupied = dirStat(root);
    const logsInfo = logsStatOf(opts?.logsDir);
    try {
        // 首屏只显示占用，不签发清理凭据。明确预览全清时由 cachePreview 读内容。
        const { entries, skipped, foreign } = enumerateForAll(root, { ...opts, withContent: !isDedicatedRoot(root) });
        return breakdownFromEnum(occupied, entries, skipped, foreign, logsInfo);
    }
    catch (e) {
        // X-12 P1-F3：枚举失败不得伪装「可清 0」；occupied 仍独立保留，加标记说明统计不完整。
        return { ...breakdownFromEnum(occupied, [], [], [], logsInfo),
            enumerateError: { code: errno(e), message: message(e) } };
    }
}
export function dirHasImportant(p, depth = 0) {
    if (depth > 4)
        return false;
    let list;
    try {
        list = readdirSync(p, { withFileTypes: true });
    }
    catch {
        return false;
    }
    for (const x of list) {
        if (isImportant(x.name))
            return true;
        if (x.isDirectory() && dirHasImportant(join(p, x.name), depth + 1))
            return true;
    }
    return false;
}
/**
 * 0.4.11 / issue #15 根因 2：容器目录里一个认不出归属的文件，不许拖住整棵。
 *
 * 顶层 `frames/` 这类容器原来走「整棵全或无」：里面只要有一个 `BVxxx.mp4` 给不出
 *   凭证，整棵进 skipped，另外那 17 个本来有凭证的文件一起删不掉。现在容器判不出时
 *   下钻一层，逐子目录各自判归属；子目录仍判不出就再下钻到文件级，把散文件逐个判。
 *   认不出的散文件（那个 .mp4、用户放的 .psd）**只 skip 它自己**，不牵连整个容器。
 *
 * 不把 `frames` 加进 UNPROVABLE_DIRS —— 那个集合在 dirIsProvablyOurs 里是「整棵不判」
 *   语义，加进去反而让有凭证的子目录一起删不掉，盲区更大。
 * 下钻只从顶层 OWN_CACHE_DIRS 容器发起，不去翻用户自己放的顶层目录。
 * 深度上限与 dirHasImportant 的 `depth > 4` 同口径；超限按认不出处理（安全侧）。
 */
const DRILL_MAX_DEPTH = 4;
/**
 * N-F2（2026-11-25 / 1516 首修，1805 再修）：条目的稳定标识。
 *   - 每个 entry（目录型、散文件、foreign）都带 fp：
 *     · 目录 fp = 递归子树摘要，每条是「相对路径|size|mtimeNs|ctimeNs|ino」；
 *     · 散文件 fp = 同四元组（单条）。
 *     用 lstatSync(p,{bigint:true}) 拿纳秒精度与 inode。换内容但保留 mtimeNs 的等长改写
 *     会被 ctimeNs/ino 变化抓住——只靠 size + mtimeMs 挡不住「复制时保留时间戳」的重放。
 *   - 局限（如实记，不藏）：同一毫秒窗口内的高频改写 ctimeNs 可能不变（实测 100 次里
 *     78 次没变，跨秒则 100/100 变）。所以这不是密码学防篡改，只是把误删概率压到极低；
 *     不退回全量内容哈希——真实缓存 1531 文件 / 314 MB 上内容哈希要 493ms，元数据四元组 11ms。
 *   - 同字节重写（1939 C 件，故意保留）：writeMeta 走 tmp+rename，即使写入内容字节完全相同，
 *     inode 也会换，四元组因此变化 → 该目录被判「内容已变化」跳过、提示重预览。这是**故意保留的
 *     保守行为**：代价是用户需重新预览一次，收益是绝不误删可能已变的文件。另有同 tick 高频
 *     等长改写的残余漏判（实测 30 轮里 9 轮 token 不变；加间隔则 0/60）——已知限制，不写成已修好。
 *   /cache/preview 把标识随清单返回，/cache/clear 执行前重新枚举再算一次比对，
 *   清单里没有（确认后新增）或标识变了的一律跳过，绝不误删。
 */
/**
 * 内容核对（补充上段 N-F2 注释）：
 *   同 tick 等长改写时 ctimeNs 也可能不变，四元组挡不住。withContent 模式下 metaFp/subtreeFp 的 fp
 *   追加 1MB 分块流式内容摘要（绝不一次读进内存）；读不全（打不开 / 中途出错 / 权限不足）返回 null
 *   =「无法核实」，调用方须保留该对象并进 skipped，目录内任一文件读不到则整棵跳过。
 *   内容核对只用于显式预览（previewAll / cacheBreakdown）与带 tokens 的确认清理；CLI 不带 tokens 的
 *   老路、归属判定、/status 轮询都不开 withContent，性能与契约不变。
 */
export function entryToken(e) {
    return e.fp ? `${e.name}|${e.fp}` : `${e.name}|${e.bytes}|${e.mtimeMs}`;
}
function mtimeOf(p) {
    try {
        return lstatSync(p).mtimeMs;
    }
    catch {
        return 0;
    }
}
/** 1MB 分块流式内容摘要；返回 null 表示无法核实（打不开/读中途出错）。绝不一次读进内存。 */
const CONTENT_CHUNK = 1024 * 1024;
export function contentFp(p, length = 16) {
    let fd;
    try {
        fd = openSync(p, 'r');
    }
    catch {
        return null;
    }
    try {
        const h = createHash('sha256');
        const buf = new Uint8Array(CONTENT_CHUNK);
        let n;
        while ((n = readSync(fd, buf, 0, CONTENT_CHUNK, null)) > 0)
            h.update(buf.subarray(0, n));
        return h.digest('hex').slice(0, length);
    }
    catch {
        return null;
    }
    finally {
        try {
            closeSync(fd);
        }
        catch { }
    }
}
/** 单文件指纹：size|mtimeNs|ctimeNs|ino（+ withContent 时追加内容摘要）。withContent 下读不全返回 null=无法核实。 */
function metaFp(p, withContent = false, filesOut = null) {
    try {
        const st = lstatSync(p, { bigint: true });
        let base = `${st.size}|${st.mtimeNs}|${st.ctimeNs}|${st.ino}`;
        if (withContent) {
            const cfp = contentFp(p);
            if (cfp === null)
                return null;
            base += `|${cfp}`;
        }
        // 与内容摘要同一次观察里冻结具体文件清单（成员上限：令牌核准成员=执行消费成员）。
        if (Array.isArray(filesOut))
            filesOut.push(p);
        return createHash('sha256').update(base).digest('hex').slice(0, 16);
    }
    catch {
        return withContent ? null : '';
    }
}
export function subtreeFileVersion(path, stat, withContent) {
    const base = `${stat.size}|${stat.mtimeNs}|${stat.ctimeNs}|${stat.ino}`;
    if (!withContent)
        return base;
    const sha = contentFp(path);
    return sha === null ? null : `${base}|${sha}`;
}
// rel 相对于 _tasks。沿用生产目录名，包括 Number(step) 生成的指数写法。
function fullClearGenBatch(rel) {
    const [unit, frames, batch, ...member] = rel.split('/');
    if (!unit || !frames || !batch || !member.length || !/^gen-[0-9a-z]+$/i.test(unit) || frames.toLowerCase() !== 'frames')
        return null;
    const step = Number(batch.slice(0, -1));
    return step > 0 && genBatchName(step).toLowerCase() === batch.toLowerCase()
        ? [unit, frames, batch].join('/') : null;
}
/** 递归子树摘要：每条「相对路径|size|mtimeNs|ctimeNs|ino」(+内容摘要) 排序拼接取 sha256 前16位。只在 preview / clear 那一下跑，绝不进 /status。withContent 下任一文件读不全返回 null=整棵无法核实。 */
function subtreeFp(p, withContent = false, filesOut = null, gen = null) {
    const parts = [];
    let unverifiable = false;
    const walk = (dir, rel) => {
        let list;
        try {
            list = readdirSync(dir, { withFileTypes: true });
        }
        catch {
            parts.push(rel + '|ERR');
            unverifiable = true;
            return;
        }
        for (const e of list) {
            if (e.name === CACHE_MARK)
                continue;
            const cp = join(dir, e.name);
            const crel = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) {
                walk(cp, crel);
                continue;
            }
            if (e.isSymbolicLink()) {
                unverifiable = true;
                parts.push(`${crel}|LINK`);
                continue;
            }
            const batch = gen && fullClearGenBatch(crel);
            // 批次互斥文件属于写读协议，预览和确认均不把它计为可删产物。
            if (batch && crel.slice(batch.length).toLowerCase() === '/.lock')
                continue;
            try {
                // 与内容摘要同一次 walk 里冻结具体文件清单——成员上限的核心：
                //   token 核准的成员与 removeAllOwned 实际消费的清单来自同一次观察。
                if (Array.isArray(filesOut))
                    filesOut.push(cp);
                const st = lstatSync(cp, { bigint: true });
                const version = subtreeFileVersion(cp, st, withContent);
                if (version === null) {
                    unverifiable = true;
                    parts.push(`${crel}|READERR`);
                    continue;
                }
                if (gen) {
                    gen.files++;
                    gen.bytes += Number(st.size);
                    if (batch) {
                        if (!gen.batches.has(batch))
                            gen.batches.set(batch, []);
                        gen.batches.get(batch).push({ name: crel.slice(batch.length + 1), version });
                    }
                }
                parts.push(`${crel}|${version}`);
            }
            catch {
                parts.push(`${crel}|ERR`);
                unverifiable = true;
            }
        }
    };
    walk(p, '');
    if (withContent && unverifiable)
        return null;
    parts.sort();
    return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}
function drillForAll(dir, rel, depth, entries, skipped, opts, foreign) {
    // 与 enumerateForAll 同一个 withContent 开关；opts 由 enumerateForAll 一路透传下来，
    //   显式预览/确认清理才开，CLI / 归属判定 / status 轮询默认 false（性能与契约不变）。
    const withContent = opts?.withContent === true;
    if (depth > DRILL_MAX_DEPTH) {
        skipped.push({ kind: 'design', name: rel, why: '目录层级超过下钻上限，认不出归属，--all 也不动' });
        return;
    }
    let list;
    try {
        list = readdirSync(dir, { withFileTypes: true });
    }
    catch {
        skipped.push({ kind: 'design', name: rel, why: '目录读不出来，认不出归属，--all 也不动' });
        return;
    }
    const manifest = ledgerFilesOf(dir);
    for (const e of list) {
        if (e.name === CACHE_MARK)
            continue;
        const p = join(dir, e.name);
        // 容器里的同名日志子目录同样不删：否则下钻会把 runs.jsonl 当固定产物逐个收走。
        if (e.name === '_logs' && !dirIsProvablyOurs(p, 0, { all: true })) {
            skipped.push({ kind: 'design', name: `${rel}/_logs`, why: LOGS_SKIP_WHY });
            continue;
        }
        const childRel = `${rel}/${e.name}`;
        if (e.isDirectory()) {
            // 子目录先整棵判；判得出就整棵收，判不出再下钻一层，逐条目判。
            // urlDir 这一项补 UNPROVABLE_DIRS 屏蔽，与另外两条删除路径
            //   （isOwnedEntry :476 / removeOwned :613）统一口径——此前这里缺屏蔽，`_hot`
            //   只含用户 .tool.txt 时会在 --all 下钻被整棵认领，另两条路径却保守保留。
            const ours = isOwnBvDir(p, e.name)
                || (!UNPROVABLE_DIRS.has(e.name) && looksLikeOwnUrlDir(p, e.name))
                || dirIsProvablyOurs(p, 0, { all: true });
            if (!ours) {
                drillForAll(p, childRel, depth + 1, entries, skipped, opts, foreign);
                continue;
            }
            const frozen = [];
            const dFp = subtreeFp(p, withContent, frozen);
            if (dFp === null) {
                skipped.push({ kind: 'design', name: childRel, why: '目录内有文件读不全，无法核实内容，保留不删（请检查权限/占用）' });
                continue;
            }
            const st = dirStat(p);
            // smart 档只把显式清单里的重要文件送回收站；整棵删时把「目录含重要文件」翻成
            //   一个能触发同一份 isImportant 的相对路径，宁可整棵进回收站也不漏掉可恢复性。
            const important = dirHasImportant(p);
            entries.push({ name: childRel, path: p, rel: important ? `${childRel}/asr.txt` : `${childRel}/`, files: st.files, bytes: st.bytes, mtimeMs: mtimeOf(p), fp: dFp, frozenFiles: frozen.map((x) => resolve(x)).sort() });
        }
        else {
            // 容器里的散文件逐个判归属（两值）：
            //   ・own → 收进 entries（有正向凭证，是我们自己写的，含台账文件）；
            //   ・foreign → 只有 opts.includeUnknown 为真才收（并标 class:'foreign'），
            //     否则只 skip 它自己，why 写明需勾选『连同这些文件一起删除』。
            //   没有正向凭证的一律 foreign：认不出形状的 .mp4 和用户随手放的 .md / .jpg
            //   同待遇，默认都保住，不再有「默认可删的灰区」。
            const cls = classifyLoose(dir, e, manifest, depth, opts);
            if (cls === 'foreign' && !opts?.includeUnknown) {
                let bytes = 0;
                try {
                    bytes = lstatSync(p).size;
                }
                catch { }
                // 第二类 foreign：仍必须留在 skipped（C350 的 unrecognizedCount = skipped.length
                //   依赖它），这里 foreign 只是同一批条目的汇总视图，供确认框列出「可能不是本插件的文件」。
                skipped.push({ kind: 'design', name: childRel, why: '可能不是本插件的文件，需勾选『连同这些文件一起删除』才会删' });
                const fFp = metaFp(p, withContent);
                if (fFp === null) {
                    skipped.push({ kind: 'design', name: childRel, why: '文件读不全，无法核实内容，保留不删（请检查权限/占用）' });
                    continue;
                }
                foreign.push({ name: childRel, bytes, mtimeMs: mtimeOf(p), fp: fFp });
                continue;
            }
            let bytes = 0;
            try {
                bytes = lstatSync(p).size;
            }
            catch { }
            const frozen = [];
            const sFp = metaFp(p, withContent, frozen);
            if (sFp === null) {
                skipped.push({ kind: 'design', name: childRel, why: '文件读不全，无法核实内容，保留不删（请检查权限/占用）' });
                continue;
            }
            const important = isImportant(e.name);
            entries.push({ name: childRel, path: p, rel: important ? `${childRel}/asr.txt` : childRel, files: 1, bytes, mtimeMs: mtimeOf(p), fp: sFp, frozenFiles: frozen.map((x) => resolve(x)).sort(), ...(cls === 'foreign' ? { class: 'foreign' } : {}) });
        }
    }
}
/**
 * 2026-12-04（1638 第二件）：专用根「彻底清空」的空间边界枚举。
 *
 * 与 enumerateForAll 的本质区别：不做逐文件归属判断。根是已核实的专用根
 * （isDedicatedRoot 在分流处已判），根内的一切都是全清范围——用户放进去的
 * 文件、散件、未知格式一律进清单，只保留根标记与受保护的 _logs。
 * 资格来自空间边界，但根身份/物理边界由分流处与 entryInsideDedicatedRoot 核实，
 * 符号链接由 walkInsideRoot 跳过且不跟随。
 *
 * 每个顶层条目聚合成一条 entry，形状与 enumerateForAll 完全兼容（previewFromEnum /
 * breakdownFromEnum / removeAllOwned 的展开逻辑都不用改）。读不全的文件进 skipped
 * 并让整棵按「无法核实」保留——不拿「取消归属判断」当绕过读取失败的借口。
 *
 * 边界核实真的接进来（2026-12-04 1825 返修）：每个条目 realpath 后必须在根内，
 * 符号链接不跟随；目录内部交给 walkInsideRoot 逐项核边界（含子层 junction），
 * 它报了 skipped 就整棵保留。删除链在 expandDir 之后还会再过一次物理边界。
 */
function enumerateDedicated(dir, opts = {}) {
    const withContent = opts?.withContent === true;
    const entries = [];
    const skipped = [];
    const foreign = [];
    // X-12：根级读失败与正常根 enumerateForAll 同语义（抛给调用方），不得空返伪装「空缓存」；
    //   上层 cachePreview/cacheBreakdown 的 catch 据此打 enumerateError 标记。
    const list = readdirSync(dir, { withFileTypes: true });
    for (const e of list) {
        if (e.name === CACHE_MARK)
            continue;
        const p = join(dir, e.name);
        // 物理边界先判：符号链接一律不跟随；普通条目 realpath 后也要留在根内。
        // 放 _logs 之前是有意的——_logs 若本身是越界链接，理由应是「边界挡的」，
        // 不是「它是 _logs 所以留」（行为都安全，但记下的理由要如实）。
        if (e.isSymbolicLink()) {
            skipped.push({ kind: 'design', name: e.name, why: '符号链接不跟随，保留不删' });
            continue;
        }
        // 与上一行的关系如实写清：Windows 上 junction 的 isSymbolicLink() 恒为真，
        // realpath 落到根外的顶层条目必然先被上一行挡下，真正的拦截由上一行承担；
        // 本行在 Windows 上是防御性冗余。其它平台符号链接语义不同，本行仍管用，故保留。
        if (!entryInsideDedicatedRoot(dir, p)) {
            skipped.push({ kind: 'design', name: e.name, why: 'outside-dedicated-root' });
            continue;
        }
        // 日志受保护；与 enumerateForAll 的 _logs 口径一致。
        if (e.name === '_logs') {
            skipped.push({ kind: 'design', name: e.name, why: LOGS_SKIP_WHY });
            continue;
        }
        let fp, frozen;
        const gen = withContent && e.isDirectory() && e.name.toLowerCase() === '_tasks'
            ? { bytes: 0, files: 0, batches: new Map() } : null;
        if (e.isDirectory()) {
            // walkInsideRoot 逐项过同一个 entryInsideDedicatedRoot；子层 junction / 越界都进它的 skipped。
            // 整棵保守保留：宁可不删，也不跟随链接碰到根外文件。
            const scan = walkInsideRoot(dir, p, { files: [], skipped: [] });
            if (scan.skipped.length) {
                skipped.push({ kind: 'design', name: e.name, why: '目录内含有越界或链接内容，无法核实，整棵保留不删' });
                continue;
            }
            frozen = [];
            fp = subtreeFp(p, withContent, frozen, gen);
        }
        else {
            frozen = [];
            fp = metaFp(p, withContent, frozen);
        }
        if (fp === null) {
            skipped.push({ kind: 'design', name: e.name, why: '目录/文件内有读不全的内容，无法核实，保留不删（请检查权限/占用）' });
            continue;
        }
        const st = gen || (e.isDirectory() ? dirStat(p) : { files: 1, bytes: (() => { try {
                return lstatSync(p).size;
            }
            catch {
                return 0;
            } })() });
        entries.push({ name: e.name, path: p, rel: e.isDirectory() ? `${e.name}/` : e.name,
            files: st.files, bytes: st.bytes, mtimeMs: mtimeOf(p), fp, frozenFiles: frozen.map((x) => resolve(x)).sort(),
            ...(gen?.batches.size ? { genBatches: gen.batches } : {}) });
    }
    return { entries, skipped, foreign };
}
export function enumerateForAll(dir, opts = {}) {
    // 内容核对开关，只有显式预览/确认清理才开；CLI / 归属判定 / status 轮询默认 false。
    const withContent = opts?.withContent === true;
    // 专用根彻底清空：按空间边界整根收，免逐文件归属判断（1638 第二件）。
    // 只在真实专用根分流；随机名夹具/老调用方继续走下面的逐文件归属，契约不变。
    if (isDedicatedRoot(dir))
        return enumerateDedicated(dir, opts);
    const entries = [];
    const skipped = [];
    const foreign = [];
    const manifest = ledgerFilesOf(dir);
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === CACHE_MARK)
            continue;
        const p = join(dir, e.name);
        // --all 也不碰日志；点名 skip，别让「日志不见了解释不了」。
        //   同 removeOwned，条件绑在 dirIsProvablyOurs 上，改坏那一行 C367 会红。
        if (e.name === '_logs' && !dirIsProvablyOurs(p, 0, { all: true })) {
            skipped.push({ kind: 'design', name: e.name, why: LOGS_SKIP_WHY });
            continue;
        }
        const named = OWN_CACHE_DIRS.has(e.name);
        if (e.isDirectory()) {
            // BV 目录 / 命名容器 / 通用 URL 目录：命名容器整棵判不出时下钻逐条目判。
            // 对齐两条删除路径：looksLikeOwnUrlDir 这一项补 UNPROVABLE 屏蔽，与 removeOwned
            //   的 `!UNPROVABLE_DIRS.has(e.name) && looksLikeOwnUrlDir(...)` 对齐。否则 `_hot`
            //   只含一个用户 .tool.txt 时会在「清空全部」这条路径被整棵认领真删（F-01 残留口）。
            const ours = isOwnBvDir(p, e.name) || (named && dirIsProvablyOurs(p, 0, { all: true }))
                || (!UNPROVABLE_DIRS.has(e.name) && looksLikeOwnUrlDir(p, e.name));
            if (!ours) {
                // 根因 2：顶层整棵判不出的容器目录，下钻逐条目判；其余一律只 skip 自己。
                //   下钻出的 foreign 条目要能冒泡到顶层 foreign 数组（透传同一引用）。
                if (named)
                    drillForAll(p, e.name, 1, entries, skipped, opts, foreign);
                else if (/^https?/i.test(e.name)) {
                    // 返修：URL 形目录整棵归属证明不足，跳过整棵且不做部分删除。
                    skipped.push({ kind: 'design', name: e.name, why: '整棵归属证明不足，跳过不删（--all 也不动）' });
                }
                else
                    skipped.push({ kind: 'design', name: e.name, why: '认不出归属，--all 也不动' });
                continue;
            }
            const frozen = [];
            const dFp = subtreeFp(p, withContent, frozen);
            if (dFp === null) {
                skipped.push({ kind: 'design', name: e.name, why: '目录内有文件读不全，无法核实内容，保留不删（请检查权限/占用）' });
                continue;
            }
            const st = dirStat(p);
            const important = dirHasImportant(p);
            entries.push({ name: e.name, path: p, rel: important ? `${e.name}/asr.txt` : `${e.name}/`, files: st.files, bytes: st.bytes, mtimeMs: mtimeOf(p), fp: dFp, frozenFiles: frozen.map((x) => resolve(x)).sort() });
            continue;
        }
        // 顶层散文件：两值归属（own 收，foreign 按 opts.includeUnknown 决定；无默认可删的灰区）。
        const cls = classifyLoose(dir, e, manifest, 0, opts);
        if (cls === 'foreign' && !opts?.includeUnknown) {
            let bytes = 0;
            try {
                bytes = lstatSync(p).size;
            }
            catch { }
            // 第二类 foreign：仍必须留在 skipped（C350 的 unrecognizedCount = skipped.length
            //   依赖它），foreign 只是同一批条目的汇总视图，供确认框列出「可能不是本插件的文件」。
            skipped.push({ kind: 'design', name: e.name, why: '可能不是本插件的文件，需勾选『连同这些文件一起删除』才会删' });
            const fFp = metaFp(p, withContent);
            if (fFp === null) {
                skipped.push({ kind: 'design', name: e.name, why: '文件读不全，无法核实内容，保留不删（请检查权限/占用）' });
                continue;
            }
            foreign.push({ name: e.name, bytes, mtimeMs: mtimeOf(p), fp: fFp });
            continue;
        }
        let bytes = 0;
        try {
            bytes = lstatSync(p).size;
        }
        catch { }
        const frozen = [];
        const sFp = metaFp(p, withContent, frozen);
        if (sFp === null) {
            skipped.push({ kind: 'design', name: e.name, why: '文件读不全，无法核实内容，保留不删（请检查权限/占用）' });
            continue;
        }
        const important = isImportant(e.name);
        entries.push({ name: e.name, path: p, rel: important ? `${e.name}/asr.txt` : e.name, files: 1, bytes, mtimeMs: mtimeOf(p), fp: sFp, frozenFiles: frozen.map((x) => resolve(x)).sort(), ...(cls === 'foreign' ? { class: 'foreign' } : {}) });
    }
    return { entries, skipped, foreign };
}
/** 只在用户点「清空全部」那一下跑：确认框要写「将删除 N 项 / X MB」，绝不能进 /status 轮询。 */
export function previewAll(root, opts = {}) {
    if (!isOurCacheRoot(root))
        return emptyPreview();
    const mm = activeRootMismatch(root);
    if (mm)
        return { ...emptyPreview(), refused: mm.why };
    try {
        const { entries, foreign } = enumerateForAll(root, { ...opts, withContent: true });
        return previewFromEnum(entries, foreign);
    }
    catch {
        return emptyPreview();
    }
}
/**
 * 面板预览的一次请求快照：候选枚举只做一次，清单与三数从同一份 entries/skipped/foreign 组装。
 * occupied 仍独立走 dirStat；这里不保存结果，也不做跨请求/进程级摘要缓存。
 * 真删确认必须另发请求，由 removeAllOwned 重新从磁盘枚举，绝不复用这份预览。
 */
export function cachePreview(root, opts = {}) {
    if (!isOurCacheRoot(root))
        return { ...emptyPreview(), skipped: [], breakdown: emptyBreakdown() };
    const mm = activeRootMismatch(root);
    if (mm)
        return { ...emptyPreview(), skipped: [], breakdown: emptyBreakdown(), refused: mm.why };
    let entries = [];
    let skipped = [];
    let foreign = [];
    let enumerated = false;
    let enumerateError = null;
    try {
        ({ entries, skipped, foreign } = enumerateForAll(root, { ...opts, withContent: true }));
        enumerated = true;
    }
    catch (e) {
        // 与旧 previewAll 的保守失败语义一致：候选清零；三数仍保留独立 occupied，Y=0、Z=X。
        // X-12 P1-F2：另打 enumerateError + refused——失败预览不得给可继续清空的假象
        //   （index.js fullClearPreview 据此不签发 previewId）。
        enumerateError = { code: errno(e), message: message(e) };
    }
    const occupied = dirStat(root);
    const logsInfo = logsStatOf(opts?.logsDir);
    return {
        ...(enumerated ? previewFromEnum(entries, foreign) : emptyPreview()),
        ...(enumerateError ? { enumerateError, refused: `缓存内容枚举失败（${enumerateError.code}），预览不完整，不能据此清理，请检查权限/占用后重试` } : {}),
        // 批次4返修任务2：确认框要「如实显示受保护或跳过的项」逐条原因。这是纯展示字段，
        //   只带 name/why/kind 三项，与 /cache/clear 回执 d.skipped 同形态；不动 breakdown 三数口径、
        //   不动 enumerateDedicated 归属逻辑、不带任何授权字段。
        skipped: [...skipped, ...entries.filter(isEmptyBvShell).map(fullEmptyBvNote)].map((s) => ({ name: String(s?.name || ''), why: String(s?.why || ''), kind: String(s?.kind || 'design') })),
        breakdown: breakdownFromEnum(occupied, entries, skipped, foreign, logsInfo),
    };
}
