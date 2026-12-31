// 工作单元定位（1712 单批次1）：与清理授权有关的「单元路径 + 身份」唯一来源。
//
// 写入侧（cache-path.videoDir / look 各命令）和清理侧（cache-own 的单元枚举）共同用这一套
// 定位，避免"写到一个地方、按另一套规则去认领"。收归的只是定位，不做文件名白名单
// 不建允许出现的文件名清单；单元内新增格式靠空间边界纳入。
//
// bvDirOf 三件（实测缺失，这里修）：
//   ① 目录类型：同名形状的普通文件不算候选（老实现 readdirSync 不看 Dirent.isDirectory）
//   ② 真实边界：realpath 后必须仍落在 root 内（挡 junction 指到缓存根外）
//   ③ 多目录冲突：写端确定性选纯 BV（不阻塞），清理端用 bvDirAmbiguity 报全部候选
//
// 旧目录并存时保留各份：本模块只读，不改名、不迁移、不删任何目录。
/// <reference path="./text-delivery-node.d.ts" />
/// <reference path="./work-unit-node.d.ts" />
import process from "node:process";
import { readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { bvOf, cleanKey } from './keys.mjs';
import { createHash } from 'node:crypto';
import { resolveStep } from './frame-sampling.mjs';
import { PROVEN_TOOL_TXT_RE } from './consts.mjs';
/** BV 目录名形状：纯 BV 或 BV_标题（右边界 (_|$) 挡 BV1234567890extra 前缀陷阱）。 */
export const BV_DIR_RE = /^BV[0-9A-Za-z]{10}(_|$)/i;
export const BV_PART_RE = /^p[1-9]\d*$/;
export const BV_BATCH_RE = /^(?:peek|(?:scene-)?\d+(?:\.\d+)?s|at-\d+p(?:-[a-f0-9]{8})?)$/;
export function bvDirCandidates(root, bv) {
    const base = cleanKey(bvOf(bv));
    let rootReal;
    try {
        rootReal = realpathSync.native(root);
    }
    catch {
        rootReal = resolve(root);
    }
    let list;
    try {
        list = readdirSync(root, { withFileTypes: true });
    }
    catch {
        return [];
    }
    const out = [];
    for (const e of list) {
        if (e.name !== base && !e.name.startsWith(base + '_'))
            continue;
        // ① 目录类型：纯文件排除；符号链接/junction 交给 ② 用 realpath 判真实落点，
        //    不能被 isDirectory() 提前挡掉（Windows 下 junction 的 isDirectory() 恒为 false）。
        if (!e.isDirectory() && !e.isSymbolicLink())
            continue;
        let pReal;
        try {
            pReal = realpathSync.native(join(root, e.name));
        }
        catch {
            continue;
        }
        const rel = relative(rootReal, pReal); // ② 真实边界
        if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || !rel)
            continue;
        out.push({ name: e.name, path: join(root, e.name), isPlain: e.name === base });
    }
    return out;
}
/**
 * 写端定位（替代老 bvDirOf）：返回唯一可写目录，签名/返回类型不变以兼容所有调用方。
 * 确定规则：纯 BV 优先；无纯 BV 则按目录名排序取第一个合法 BV_标题；都没有返回规范纯 BV 路径（调用方 mkdir）。
 * 多目录并存不报错、不阻塞——写端要的是确定性，歧义由清理端 bvDirAmbiguity 处理。
 */
export function bvDirOf(root, bv) {
    const base = cleanKey(bvOf(bv));
    const cands = bvDirCandidates(root, bv);
    if (!cands.length)
        return join(root, base);
    const plain = cands.find((c) => c.isPlain);
    if (plain)
        return plain.path;
    const sorted = cands.slice().sort((a, b) => a.name.localeCompare(b.name));
    return sorted[0].path; // non-empty cands checked above
}
/**
 * 清理端歧义检查：多目录并存时返回全部候选物理路径，调用方据此报歧义/预览选定，绝不静默挑一个。
 * 单一或无候选返回 null。
 */
export function bvDirAmbiguity(root, bv) {
    const cands = bvDirCandidates(root, bv);
    return cands.length > 1 ? cands.map((c) => c.path) : null;
}
/**
 * 单元身份 → 目录名。三类身份：BV 视频、本地对象、通用 URL 临时任务。
 * gen- 是临时任务范围（退出钩子清），不建持久单元；这里只给稳定名字，落点由调用方定。
 */
export function localUnitName(localTag) {
    return String(localTag || '').replace(/[^\w\u4e00-\u9fa5-]/g, '_');
}
/**
 * 1712 批次B：写入落点收归到工作单元。三个函数只算路径、不建目录
 * （mkdir 由调用方负责，保持本模块纯函数性质，判据可直接抠函数体验证）：
 *   - B站音轨 ASR  → <BV单元>/asr（复用已有 BV_标题 目录，新建走纯 BV）
 *   - 本地对象     → <root>/<localTag>（持久单元，身份可复现）
 *   - 通用 URL     → <root>/_tasks/<gen-tag>（持久任务单元：单元根存 ASR、frames/<step>s 存帧批次、
 *                    source/<runId> 存一次性下载源，退出钩子只释放本次 source/<runId>）
 */
export function asrUnitDir(root, bv) {
    return join(bvDirOf(root, bv), 'asr');
}
export function localUnitDir(root, tag) {
    return join(root, localUnitName(tag));
}
export function genTaskDir(root, tag) {
    return join(root, '_tasks', localUnitName(tag));
}
/**
 * 2026-12-07（1850 实施）：通用 URL 单元内的「生命周期分离」落点。
 *
 * 同一个 URL 单元 <root>/_tasks/<tag>/ 下，按生命周期分两类互不重叠的区域：
 *   · source/<runId>/  —— 一次性下载源/音轨，按调用登记、只释放本次这一个 runId
 *   · frames/<step>s/  —— 可复用帧批次，每个 --step 一个批次数，打印给调用方后仍可读
 * ASR 结果仍由 transcribeLocal 写在单元根（unitDirForTag → genTaskDir 的返回不变），
 *   它按 tag+model+scriptTag 命中复用、属持久结果；与 source/<runId>/ 天然分隔。
 * 下载源释放只删 source/<runId>/，不碰根下的 ASR 结果、也不碰 frames/<step>s/。
 * 帧批次独立成目录：一个 URL 的不同 --step 是不同批次，各自命中复用、互不覆盖。
 */
export function genSourceDir(root, tag, runId) {
    return join(genTaskDir(root, tag), 'source', localUnitName(runId));
}
export function genFramesDir(root, tag, step, dur = 0) {
    return join(genTaskDir(root, tag), 'frames', genBatchName(resolveStep(step, dur)));
}
/** 帧批次目录名：<step>s —— step 先经 resolveStep 解析（与 manifest step 同源，1850 返修）。 */
export function genBatchName(step) {
    return `${Number(step) > 0 ? Number(step) : 2}s`;
}
/** Stable on-disk key for an ordered point list; keep historical UTF-8 spelling. */
export function atDirTag(atTimes) {
    if (!atTimes)
        return null;
    return `at-${atTimes.length}p-${createHash('sha1').update(atTimes.join(',')).digest('hex').slice(0, 8)}`;
}
/** 本次运行的源目录 id：pid + 时间戳 + 随机，保证并发进程各有独占源、互不扫掉。 */
export function genRunId() {
    return `r${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
/** 按身份 tag 分流：local- → 本地持久单元；gen- → 通用 URL 临时任务范围。 */
export function unitDirForTag(root, tag) {
    const s = String(tag || '');
    if (s.startsWith('gen-'))
        return genTaskDir(root, s);
    return localUnitDir(root, s);
}
// 1712 批次C：成图类落点 + 临时目录收归 BV 单元。只算路径、不 mkdir（判据可抠函数体验证）。
/** 成图落点父目录：<BV单元>/sheets（复用已有 BV_标题，新建走纯 BV）。 */
export function sheetDir(root, bv) {
    return join(bvDirOf(root, bv), 'sheets');
}
/** 单张拼图的临时目录：<BV单元>/_tmp/sheet-<grid>。 */
export function sheetTmpDir(root, bv, grid) {
    return join(bvDirOf(root, bv), '_tmp', `sheet-${String(grid).toLowerCase()}`);
}
/** 字幕带的临时目录：<BV单元>/_tmp/substrip。 */
export function substripTmpDir(root, bv) {
    return join(bvDirOf(root, bv), '_tmp', 'substrip');
}
/** 锁容器（与 tmp 平级、不放进 tmp 内，避免收尾清理 tmp 时把同目录的锁一起删掉）：<BV单元>/_tmp。 */
export function unitTmpRoot(root, bv) {
    return join(bvDirOf(root, bv), '_tmp');
}
// ── 批次4 第二笔：通用 URL 单元的「清理侧身份判据」 ───────────────────────────
// 三段合一才算一个可清单元，任何一段单独都不构成授权：
//   ① 单元内至少有下载、抽帧、转写或工具回答的痕迹。具体哪些文件可清由预览判断。
//   ② 物理边界：单元根 realpath 后仍在 <root>/_tasks 内，每个成员 realpath 后仍在单元根内。
//   ③ 预览确认选取：token 由 cache-own 的 entryToken 从预览快照算，不能凭名字反推。
// 红线：gen- 只是 tag 命名约定，不是授权。空壳 gen-xxx/（只有目录、无生产痕迹）不是单元。
// 本模块只认身份/成员/边界，不碰 fp 与 token（那些留在 cache-own）。
/** ASR 结果文件名：<tag>-<model>-<scriptTag>.txt（look.mjs transcribeLocal）。tag 必须与目录名一致。 */
const GEN_ASR_TXT_RE = /\.txt$/i;
/**
 * 帧批次目录名 <step>s 的唯一格式来源：由 genBatchName 产出（`Number(step)` + 's'），
 * 显式 --step 允许小数（params.mjs step 是 NUM(0,false)），所以 1.5s 合法、
 * 枚举/点选/活动判断必须认得。放宽这里一处，其它消费方 import 同一份，不再各写整数正则。
 */
export const GEN_BATCH_NAME_RE = /\d+(?:\.\d+)?s/i;
export const GEN_BATCH_DIR_RE = new RegExp(`^${GEN_BATCH_NAME_RE.source}$`, 'i');
/** 源目录名 <runId>：由 genRunId 产出 r<pid>-<base36>-<随机>。 */
const GEN_RUN_DIR_RE = /^r\d+-[0-9a-z]+-[0-9a-z]{4,}$/i;
/** realpath 后 p 是否仍在 base 内（含 base 本身）；读不到/符号链接越界一律 false。 */
function realpathWithin(base, p) {
    let b, q;
    try {
        b = realpathSync.native(base);
        q = realpathSync.native(p);
    }
    catch {
        return false;
    }
    const rel = relative(b, q);
    return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}
/**
 * 单个 gen- 单元的身份与成员。返回 null 表示不是合格单元（空壳 / 越界 / 无生产痕迹）。
 * 成员只收「生产形态」的：source/<runId>、frames/<step>s、单元根 <tag>-*.txt ASR；
 * 用户自行放入的东西不进 members（它们既不给授权，也不会被单元级清理静默带走）。
 * name 是相对 cache root 的 POSIX 路径，供 cache-own 直接做 entryToken。
 * tasksDir 是 <root>/_tasks；root 不再单独传（用不到，避免留一个假参数）。
 */
export function genUnitOf(tasksDir, name) {
    // 目录类型：只认真目录，不把同名普通文件算进来；符号链接一律不跟随（跟全库 enumerateDedicated
    // 口径一致）——否则 gen-abc 若是指向 gen-xyz 的链接，用户点 abc 却删了 xyz，两个 token 都在
    // 预览里会误导。realpathWithin 仍兜物理边界。
    let entries;
    try {
        entries = readdirSync(tasksDir, { withFileTypes: true });
    }
    catch {
        return null;
    }
    const de = entries.find((e) => e.name === name);
    if (!de || !de.isDirectory())
        return null;
    const dir = join(tasksDir, name);
    // ② 物理边界：单元根必须在 _tasks 内（挡 junction 指到根外）。
    if (!realpathWithin(tasksDir, dir))
        return null;
    const members = { asr: [], frames: [], sources: [] };
    let hasOutput = false;
    // 单元根下未识别的顶层项由预览列出，用户可逐项选择。
    const foreign = [];
    let list;
    try {
        list = readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return null;
    }
    const relName = `_tasks/${name}`;
    for (const e of list) {
        const p = join(dir, e.name);
        // 生产形态容器 source/ 与 frames/ 整棵算生产范围（内部再按成员细分）；
        // 其它顶层目录若不是生产容器，记入 foreign。
        const isProdContainer = e.isDirectory() && (e.name === 'source' || e.name === 'frames');
        const isProdAsr = !e.isDirectory() && !e.isSymbolicLink() && e.name.startsWith(name + '-') && GEN_ASR_TXT_RE.test(e.name);
        const toolResult = e.isFile() && PROVEN_TOOL_TXT_RE.test(e.name);
        if (toolResult || (e.isFile() && e.name === 'meta.json'))
            hasOutput = true;
        if (!isProdContainer && !isProdAsr && !toolResult)
            foreign.push({ name: `${relName}/${e.name}`, path: p, isDirectory: e.isDirectory() });
        if (e.isDirectory() && e.name === 'source') {
            let subs;
            try {
                subs = readdirSync(p, { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const s of subs) {
                if (!s.isDirectory() || !GEN_RUN_DIR_RE.test(s.name))
                    continue;
                const sp = join(p, s.name);
                if (!realpathWithin(dir, sp))
                    continue;
                members.sources.push({ name: `${relName}/source/${s.name}`, path: sp, isDirectory: true });
            }
        }
        else if (e.isDirectory() && e.name === 'frames') {
            let subs;
            try {
                subs = readdirSync(p, { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const s of subs) {
                if (!s.isDirectory() || !GEN_BATCH_DIR_RE.test(s.name))
                    continue;
                const sp = join(p, s.name);
                if (!realpathWithin(dir, sp))
                    continue;
                members.frames.push({ name: `${relName}/frames/${s.name}`, path: sp, isDirectory: true });
            }
        }
        else if (isProdAsr) {
            // ASR 结果要求文件名以单元 tag 开头：用户随手放的 notes.txt 不算生产痕迹。
            members.asr.push({ name: `${relName}/${e.name}`, path: p, isDirectory: false });
        }
    }
    if (!members.asr.length && !members.frames.length && !members.sources.length && !hasOutput)
        return null;
    return { tag: name, name: relName, path: dir, members, foreign };
}
/**
 * 列出 <root>/_tasks 下所有合格 gen- 单元。gen- 形状只是「去哪里找」的启发，
 * 真正的授权在 genUnitOf 里的生产痕迹 + 物理边界（红线 2）。
 */
export function listGenUnits(root) {
    const tasksDir = join(root, '_tasks');
    let list;
    try {
        list = readdirSync(tasksDir, { withFileTypes: true });
    }
    catch {
        return [];
    }
    const out = [];
    for (const e of list) {
        if (!e.name.startsWith('gen-'))
            continue;
        // 符号链接一律不跟随（全库统一口径）：gen- 链接指向另一个单元会让 token 与真实删除对象错位。
        if (!e.isDirectory())
            continue;
        const u = genUnitOf(tasksDir, e.name);
        if (u)
            out.push(u);
    }
    return out;
}
