/**
 * lib/legacy-cache.mjs —— 旧缓存的发现、规划与清理。
 *
 * 与 lib/cache-own.mjs **物理隔离、互不 import**：那边管「当前专用根」里按归属逐项清理，
 * 这边管「历史遗留位置」看得见 + 安全清掉。两套空间边界不混——旧根可能带自己的标记，
 * 绝不能因为名字像缓存就被当前根的清理逻辑整棵认领。
 *
 * 三档识别（语义不可动）：
 *   whole   —— 根下有合法 .bili-watch-root（version===1 且 createdAt 是合法 ISO 时间），
 *              整根可清；fallback:true 的历史标记同样算 whole。
 *   partial —— 无合法标记，但目录里有 OWN_CACHE_DIRS 里的项，或 BV* 目录带
 *              meta.json / manifest.json：只列出有据的项，不清整根。
 *   none    —— 只有名字像缓存（目录名叫 cache 之类）：不列、不清。
 *
 * 底线：无据不清。标记格式不合法按无标记处理，继续走 partial 逐项判定，绝不整根认领。
 *
 * 占用统计自己实现，不 import cache-own.dirStat——保持物理隔离。口径与它一致：
 * 标记文件不算文件，_logs 计入（旧缓存清的是历史数据，没有「日志单独统计」那套口径）。
 *
 * 「是否还在写」用 lib/locks.mjs 的 lockState 三态（它的底座就是 hasAnyLock + 进程存活），
 * 不用 runs.jsonl 时间戳或 mtime 猜——猜错会让用户清掉正在写的目录。
 *   locked  —— 有活锁，跳过，提示等任务结束。
 *   unknown —— 目录读不全，无法确认，跳过并明说。
 *   free    —— 可清。
 */
/// <reference path="./legacy-recycle-node.d.ts" />
import { Buffer } from 'node:buffer';
import { cwd, env } from 'node:process';
import { existsSync, readdirSync, readFileSync, lstatSync, realpathSync, openSync, readSync, closeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join, resolve, relative, isAbsolute, dirname } from 'node:path';
import { CACHE_MARK, OWN_CACHE_DIRS } from './consts.mjs';
import { isIsoTime, isValidCacheMark } from './cache-mark.mjs';
import { lockState } from './locks.mjs';
import { deletePaths, normalizeDeleteMode, expandDir, pruneDeletedDirs } from './recycle.mjs';
// 2026-12-04 2037 返工第2条：旧混合目录的逐项授权改调 cache-own 的唯一判据核，
//   不再自己查 OWN_CACHE_DIRS 名字表（名字像缓存就整目录放行，混进用户文件照删）。
//   cache-own 不 import 本模块，无循环；两套归属判据并存正是只认名称的病根，这里收敛到一处。
import { provableNamesIn } from './cache-facts.mjs';
const BV_RE = /^BV[0-9A-Za-z]{10}/i;
/**
 * 可清项的唯一标识：由规范化后的绝对路径算摘要。
 * 三个不同旧根下都可能有 frames/，只靠 name+kind 无法区分——前后端一律按 id 匹配，
 * 同名不同路的条目各自独立勾选、独立删除，绝不串位。
 */
export function itemId(path) {
    return createHash('sha256').update(resolve(path)).digest('hex').slice(0, 16);
}
/**
 * 确认凭据：绑定用户预览时的路径、范围、方式、内容。
 *
 * 现有 itemId 只是路径摘要——预览后内容全换、路径没变，仍会被当成同一项清掉。
 * confirmToken 在「预览那一下」算好交给前端，执行时重算比对；任一项对不上就不删、要求重预览。
 * 与 cache-own.mjs 的 contentFp 同口径（1 MB 分块 sha256），但物理隔离、不 import 它。
 *
 * 内容指纹读不全返回 null → 无法核实 → 执行时一律拒绝（保守，不让读不全的目录被误认同一项）。
 * 只在显式预览与执行时调用；/status 常规轮询绝不调，避免读正文。
 *
 * 2026-12-04 P0 返修：混合目录的 item 是「目录级 + onlyFiles 子集」，scope 带上 onlyFiles，
 *   这样用户往目录里新放文件也会改 token → stale，不会「凭据只绑内容、组变了却放过」。
 */
const CONTENT_CHUNK = 1024 * 1024;
function contentFp(p) {
    let fd;
    try {
        fd = openSync(p, 'r');
    }
    catch {
        return null;
    }
    try {
        const h = createHash('sha256');
        const buf = Buffer.allocUnsafe(CONTENT_CHUNK);
        let n;
        while ((n = readSync(fd, buf, 0, CONTENT_CHUNK, null)) > 0)
            h.update(buf.subarray(0, n));
        return h.digest('hex').slice(0, 16);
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
/**
 * 子树内容摘要：每条「相对路径:size:内容摘要」排序拼 sha256；读不全/链接跳出返回 null。
 * onlyFiles（顶层成员名数组）给定时只哈希这些成员——确认凭据只覆盖勾选组实际要删的文件，
 * 同目录里未选文件的增删改不改变凭据。null 表示整目录都选了，哈希全部。
 */
function subtreeFp(root, rel = '', onlyFiles = null) {
    const parts = [];
    let bad = false;
    let list;
    try {
        list = readdirSync(rel || root, { withFileTypes: true });
    }
    catch {
        return null;
    }
    // 顶层且给定 onlyFiles：只保留列入的成员，未选文件不进入摘要。
    const atTop = !rel;
    const names = (atTop && Array.isArray(onlyFiles)) ? new Set(onlyFiles) : null;
    for (const e of list) {
        if (e.name === CACHE_MARK)
            continue;
        if (names && !names.has(e.name))
            continue; // 未选成员：不哈希，也不算读不全
        const abs = join(rel || root, e.name);
        const crel = rel ? rel + '/' + e.name : e.name;
        if (e.isSymbolicLink()) {
            bad = true;
            continue;
        } // 链接不扩大范围
        if (e.isDirectory()) {
            const sub = subtreeFp(root, abs, null); // onlyFiles 只约束顶层，子目录内部整棵哈希
            if (sub === null) {
                bad = true;
            }
            else
                parts.push(crel + '/:' + sub);
            continue;
        }
        if (!e.isFile())
            continue;
        let size;
        try {
            size = lstatSync(abs).size;
        }
        catch {
            bad = true;
            continue;
        }
        const cf = contentFp(abs);
        if (cf === null) {
            bad = true;
            continue;
        }
        parts.push(crel + ':' + size + ':' + cf);
    }
    // 列入的成员在盘上消失了 → 无法核实，返回 null（保守，绝不因「没找到」而放过）。
    if (names)
        for (const n of names)
            if (!parts.some((p) => p.startsWith(n + ':') || p.startsWith(n + '/:'))) {
                bad = true;
                break;
            }
    if (bad)
        return null;
    parts.sort();
    return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}
function errorCode(e) { return e?.code; }
export function confirmToken(item, mode) {
    if (!item || typeof item.path !== 'string')
        return null;
    // 确认凭据核准的成员与实际删除的清单必须来自同一次观察，不能各读一次盘。
    //   有 frozenFiles（plan 在预览时冻结的具体文件清单）时，直接对这份清单逐文件算
    //   「相对路径:字节:内容摘要」，不再另行 subtreeFp 读盘——两次独立观察会在窗口里
    //   核准到不同的成员。frozenFiles 里任一文件同长改写/消失/新增都改指纹，验不过。
    //   没有 frozenFiles 的老调用方（CLI 直调/老夹具）走原 subtreeFp，契约不变。
    let fp;
    if (Array.isArray(item.frozenFiles)) {
        const parts = [];
        let bad = false;
        for (const f of item.frozenFiles) {
            let sz;
            try {
                sz = lstatSync(f).size;
            }
            catch {
                bad = true;
                continue;
            }
            const cf = contentFp(f);
            if (cf === null) {
                bad = true;
                continue;
            }
            parts.push(relative(item.path, f).replace(/\\/g, '/') + ':' + sz + ':' + cf);
        }
        if (bad)
            return null;
        parts.sort();
        fp = createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
    }
    else {
        fp = subtreeFp(item.path, '', Array.isArray(item.onlyFiles) ? item.onlyFiles : null);
    }
    if (fp === null)
        return null;
    const group = Array.isArray(item.frozenFiles) ? item.frozenFiles.map((f) => relative(item.path, f).replace(/\\/g, '/')).sort().join(',')
        : Array.isArray(item.onlyFiles) ? [...item.onlyFiles].sort().join(',') : '';
    const scope = [item.kind || '', resolve(item.path), String(item.bytes || 0), String(item.files || 0), group].join('|');
    return createHash('sha256').update([scope, normalizeDeleteMode(mode), fp].join('||')).digest('hex').slice(0, 16);
}
/** 执行时核对：预览给的 token 与当下重算逐字相等才放行。 */
export function verifyConfirmToken(item, mode, token) {
    if (typeof token !== 'string' || !token)
        return false;
    const now = confirmToken(item, mode);
    return now !== null && now === token;
}
/** $DSH_HOME：每次现算，与 cache-path.defaultHome 同口径，但不 import 它（物理隔离）。 */
export function legacyHome() {
    return env.DSH_HOME || join(homedir(), '.dsh');
}
/** createdAt 判据与整根合法性判据统一收口到 lib/cache-mark.mjs。 */
/**
 * 物理目标（junction/reparse 落到真身）。2026-12-04 2037 返工第3条：realpath 失败返回 null，
 *   不再退回 resolve(p) 继续按字符串判——「无法确认物理位置」必须当成不可删，
 *   而不是拿一个没核实过的字符串去比当前根（realpath 失败即不可删）。
 *   已知限制：这一查没有端到端判据，只有代码层证据（realOf 返 null + discover/plan 两处 if(!rp)）。
 *   本机 NTFS 环境里断链 symlink 的 existsSync 返 false、进不了候选枚举，造不出稳定现场；
 *   不要因为全量检查通过就以为这一查被端到端验证过。
 */
function realOf(p) {
    try {
        return realpathSync.native(resolve(p));
    }
    catch {
        return null;
    }
}
/** 路径段边界包含判断：child 是否等于 parent 或在 parent 之下，不靠字符串前缀（bili-watch ≠ bili-watch-old）。 */
function isUnder(child, parent) {
    if (!child || !parent)
        return false;
    if (child === parent)
        return true;
    const r = relative(parent, child);
    return Boolean(r) && !r.startsWith('..') && !isAbsolute(r);
}
/** 受保护位置的物理集合：home 下的 deps/logs/凭据文件 + 显式 BILI_WATCH_DEPS，一律不进可清清单。 */
function protectedReals(home) {
    const out = [];
    for (const p of [
        join(home, 'deps'), join(home, 'logs'), join(home, 'credential.json'), join(home, 'login-qr.png'),
        join(home, 'bili-watch', 'deps'), join(home, 'bili-watch', 'logs'),
        env.BILI_WATCH_DEPS || '',
    ]) {
        if (!p)
            continue;
        const r = realOf(p);
        if (r)
            out.push(r);
    }
    return out;
}
/**
 * 四查：实际删除目标与当前根、受保护位置、候选根的物理边界。
 *   1) realpath 失败即不可删；2) 落在当前根内（含子路径）；3) 受保护位置；4) 跳出候选根。
 *   返回 {ok:false, why} 表示跳过并说清原因。比较一律 realpath 物理路径 + 路径段边界。
 */
function boundaryCheck(p, { currentReal = null, candReal = null, protectedSet = [], destructiveItem = false } = {}) {
    const real = realOf(p);
    // 读不出/核验失败属「本次检查不完整」：说清影响的位置和已知原因，不推断归属、不删。
    //   只有确有权限问题才提示检查权限；其它原因（链接越界/占用/消失）不套权限话术。
    if (!real)
        return { ok: false, why: `本次检查不完整：无法核实 ${p} 的物理位置，该项已保留` };
    if (isUnder(real, currentReal))
        return { ok: false, why: '落在当前工作根内，已保留' };
    if (protectedSet.some((x) => isUnder(real, x)))
        return { ok: false, why: '受保护位置（deps/logs/凭据），已保留' };
    if (destructiveItem && (isUnder(currentReal, real) || protectedSet.some((x) => isUnder(x, real)))) {
        return { ok: false, why: '该项包含当前工作根或受保护位置，已保留' };
    }
    if (candReal && !isUnder(real, candReal))
        return { ok: false, why: '链接跳出候选旧根，已保留' };
    return { ok: true };
}
/**
 * 整根清理资格（位置门槛，发现阶段显式检查）。整根能力只给两个历史位置：
 *   A. <home>/bili-watch/cache           —— v0.4.0 起的默认旧根
 *   B. <已知配置父目录>/bili-watch-cache  —— 历史 resolver 给自定义配置分配的位置
 * 合法标记是必要非充分：位置不合格时即使带标记也只能逐项判定。
 * 顶层 <home>/bili-watch 永久排除整根资格（只作搜索位置，有标记也一样）；
 * 更早布局本批不扩，历史未知位置不猜。
 * 比较按物理目标（realpath 去重），不用纯字符串前缀——bili-watch 与 bili-watch-old 不互相误挡。
 */
export function wholeEligiblePath(p, opts = {}) {
    const target = realOf(p);
    const home = opts.home || legacyHome();
    const top = realOf(join(home, 'bili-watch'));
    const defaultLegacy = realOf(join(home, 'bili-watch', 'cache'));
    if (!target)
        return { eligible: false, reason: '无法确认物理位置，不整根认领' };
    const seen = new Set();
    // 顶层永久排除（必须排在默认根之前，避免它意外包含 cache 时误判）
    if (target === top)
        return { eligible: false, reason: '插件顶层只作搜索位置，不整根清' };
    if (target === defaultLegacy)
        return { eligible: true, reason: '历史默认根 bili-watch/cache' };
    for (const r of (Array.isArray(opts.configuredRoots) ? opts.configuredRoots : [])) {
        if (typeof r !== 'string' || !r)
            continue;
        const assigned = realOf(join(r, 'bili-watch-cache'));
        if (seen.has(assigned))
            continue;
        seen.add(assigned);
        if (target === assigned)
            return { eligible: true, reason: '历史 resolver 分配位置 bili-watch-cache' };
    }
    return { eligible: false, reason: '非已知历史整根位置，只能逐项判定' };
}
/**
 * 历史 BV 目录元数据互证（第一批第2件）。
 * 单有 meta.json/manifest.json 这个文件不够——空 {} 也算有据是旧缺陷。
 * 必须从现存历史写入端取可证实格式（0684a0ab:tools/look.mjs writeMeta/writeManifest）：
 *   · meta.json    → bv 匹配 BV_RE + files 非空数组 + createdAt/updatedAt 至少一个合法 ISO
 *   · manifest.json → ok===true + bv 非空 + files 非空数组（批次写完的凭据）
 * 三者互相印证才授权逐项清理；未完成、空清单、单件产物一律保留。
 * 返回可写进 why 的依据串；不合格返回 null。
 */
function bvDirEvidence(dir) {
    try {
        const m = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
        if (m && BV_RE.test(String(m.bv || '')) && Array.isArray(m.files) && m.files.length > 0 &&
            (isIsoTime(m.createdAt) || isIsoTime(m.updatedAt))) {
            return '带真实 meta.json（bv + files 清单 + 时间戳）';
        }
    }
    catch { }
    try {
        const mf = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
        if (mf && mf.ok === true && String(mf.bv || '').length > 0 && Array.isArray(mf.files) && mf.files.length > 0) {
            return '带真实 manifest.json（ok + bv + files 清单）';
        }
    }
    catch { }
    return null;
}
/**
 * 单个目录归类：whole / partial / none。
 * 返回 { path, kind, items, reason }；items 是 partial 时有据项清单，其余为空。
 */
export function classify(dir, opts = {}) {
    // 位置整根资格：调用方（discover）显式传入；直接调用默认允许，保持低层归类语义不变。
    const wholeEligible = opts.wholeEligible !== false;
    // 先看标记。合法（可读普通文件 + 内容合法）+ 位置有整根资格 → whole。
    // 标记判据统一走 cache-mark.isValidCacheMark（lstat 判普通文件、不跟随链接、读+内容一次做完），
    // 与 isOurCacheRoot / occupiedForeignDirReason 共用同一定义——不能这里只判内容漏掉形态。
    // wholeEligible 是位置资格（前提），不是根身份判据，保留。
    try {
        if (wholeEligible && isValidCacheMark(dir)) {
            return {
                path: dir, kind: 'whole', items: [{ path: dir, name: basename(dir) }],
                reason: '带合法旧缓存标记（version=1 + 合法 createdAt）',
            };
        }
        // 标记不合法（坏格式 / 链接 / 读不全），或位置无整根资格 → 不整根认领，继续逐项判定。
    }
    catch { }
    // 无合法标记：只列有据的项。
    const items = [];
    const skippedItems = []; // 可读、但缺归属证据的目录（已知保护原因：为什么不删）
    const readErrors = []; // 读取本身失败的子目录（我没读明白）——与 skippedItems 语义不同，必须分开表达
    try {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            if (!e.isDirectory() || e.name === CACHE_MARK)
                continue;
            if (OWN_CACHE_DIRS.has(e.name)) {
                // 2026-12-04 2037 返工第2条：不再「名字在表里就整目录放行」——那是混进用户文件也照删的病根。
                // old 根是 v0.4.0 布局，判据统一走 cache-own 的文件级凭证（跨版本稳定的名字级证据）；
                // v1 账本在旧根失效，判不出就留，绝不把旧根的东西误判成可清。
                // _logs/_hot 无归属凭证（1559 凭证表），永不列入。
                if (e.name === '_logs' || e.name === '_hot')
                    continue;
                const sub = join(dir, e.name);
                const proven = provableNamesIn(sub);
                let names;
                try {
                    names = readdirSync(sub, { withFileTypes: true }).filter((x) => x.name !== CACHE_MARK).map((x) => x.name);
                }
                catch (error) {
                    // 读取失败不是「缺归属证据」，是「没查明白」：单列带原因，绝不说成保护性保留。
                    readErrors.push({ path: sub, name: e.name, reason: `本次检查不完整：无法读取 ${e.name}（${String(errorCode(error) || 'UNKNOWN')}），已保留` });
                    continue;
                }
                // 四种情形分开（2026-12-04 空集分支返修）：
                //   ① 空目录壳         → 整目录列入（清 mkdir 空壳，与 cache-own.dirIsProvablyOurs 空目录 true 一致，有意行为）；
                //   ② 全部有凭证       → 整目录列入，维持目录级粒度；
                //   ③ 部分有凭证       → 目录级 item + onlyFiles 子集，只清有凭证的产物；
                //   ④ 一条凭证都没有   → 判不出归属，根本不进可清清单（frames-dl/audio-dl 的 v1 账本失效就落这里）。
                // 第④种必须同时记进 skippedItems，让 plan 在预览里说清「判不出归属、已保留」——
                //   否则目录静默消失，用户不知道它还在，与「无据不清但要可见」冲突。
                if (!names.length) {
                    items.push({ path: sub, name: e.name, why: '空目录（无可核实成员，纳入仅清这个空壳）' });
                    continue;
                }
                const provenNames = names.filter((n) => proven.has(n));
                if (!provenNames.length) {
                    skippedItems.push({ path: sub, name: e.name, reason: '无法确认这些文件是否属于本插件（无产物凭证），已保留、不列入可清清单' });
                    continue;
                }
                const onlyFiles = provenNames.length === names.length ? null : provenNames;
                if (onlyFiles) {
                    for (const name of names)
                        if (!proven.has(name)) {
                            skippedItems.push({ path: join(sub, name), name: `${e.name}/${name}`,
                                reason: '无法确认该成员属于本插件（无产物凭证），已保留' });
                        }
                }
                // 文案只说这一项有可核实凭证、将纳入可清清单，不推断整个目录归属本插件（用户可能混放了别的东西）。
                items.push({ path: sub, name: e.name, why: onlyFiles ? '此项有可核实的产物凭证（仅勾选的会清，其余保留）' : '此项成员均有可核实的产物凭证',
                    ...(onlyFiles ? { onlyFiles } : {}) });
                continue;
            }
            if (BV_RE.test(e.name)) {
                const sub = join(dir, e.name);
                const why = bvDirEvidence(sub); // 三者互证；空 {}/单件产物/未完成都不授权
                if (why)
                    items.push({ path: sub, name: e.name, why });
            }
        }
    }
    catch (e) {
        // 整个入口目录读失败：这是「入口本身没查完」，不是普通背景目录，必须报出哪一处。
        readErrors.push({ path: dir, name: basename(dir), reason: `本次检查不完整：无法读取位置 ${dir}（${String(errorCode(e) || 'UNKNOWN')}），未查完` });
    }
    if (items.length || skippedItems.length || readErrors.length) {
        return { path: dir, kind: 'partial', items, skippedItems, readErrors,
            reason: items.length ? '无整根凭证，仅列出能核实到产物凭证的项；其余保留'
                : '该位置只有缺归属证据或读取失败的子项，已保留、不列入可清清单' };
    }
    return { path: dir, kind: 'none', items: [], skippedItems, readErrors, reason: '只有名字像缓存，没有可核实的依据，不清也不推断归属' };
}
/**
 * 按 onlyFiles 记录的「具体成员」（相对位置）展开，而不是先 expandDir 整目录再按名字过滤。
 * 成员名可能是子目录名（如 BV_segment）——那种成员在 classify 时已由整棵凭证确认，
 * 这里整棵展开；是文件则单列。链接一律跳过，不扩大删除范围。
 * 供 clear() 执行与 statTree() 统计共用，确保「计划记的成员」与「实际删的文件」同一来源。
 */
function expandMembers(dir, onlyFiles) {
    const files = [];
    const dirs = [];
    for (const name of onlyFiles) {
        const p = join(dir, name);
        let st;
        try {
            st = lstatSync(p);
        }
        catch {
            continue;
        }
        if (st.isSymbolicLink())
            continue;
        if (st.isDirectory()) {
            const sub = expandDir(p);
            files.push(...sub.files);
            dirs.push(...sub.dirs);
        }
        else {
            files.push(p);
        }
    }
    return { files, dirs };
}
/**
 * 预览时冻结「这次会删的每一个具体文件」，让确认范围与实际删除严格一致。
 * 返回规范化绝对路径清单。执行阶段只消费它，不再 expandDir 重新枚举磁盘——
 * 否则「凭据校验通过后、展开之前」插进来的文件会被扫进去删掉（那批文件从没被确认过）。
 * 成员可以是子目录（onlyFiles 的子目录项），整棵展开；读不到/链接一律跳过，不扩大范围。
 */
function freezeFiles(item) {
    let fps;
    if (Array.isArray(item.onlyFiles)) {
        fps = expandMembers(item.path, item.onlyFiles).files;
    }
    else {
        try {
            if (lstatSync(item.path).isDirectory())
                fps = expandDir(item.path).files;
            else
                fps = [item.path];
        }
        catch {
            fps = [item.path];
        } // 已消失：留一条，执行时 stat 会跳过
    }
    return fps.map((p) => resolve(p)).sort();
}
function legacyIdentity(path, directory = false) {
    try {
        const st = lstatSync(path, { bigint: true });
        const real = realpathSync.native(path);
        if (directory ? !st.isDirectory() : !st.isFile())
            return null;
        const identity = [real, st.dev, st.ino].join('|');
        return { real, identity, bytes: Number(st.size), version: [identity, st.size, st.mtimeNs, st.ctimeNs].join('|') };
    }
    catch {
        return null;
    }
}
function legacyFileVersion(path, expected) {
    const before = legacyIdentity(path);
    if (!before || before.real !== expected)
        return null;
    const hash = contentFp(path);
    return hash !== null && legacyIdentity(path)?.version === before.version ? { ...before, hash } : null;
}
/** 仅显式预览读取正文。返回本次确认授权的物理对象，服务端保留，客户端只看相对名与合计。 */
export function captureLegacyItem(item) {
    const root = legacyIdentity(item.path, true);
    if (!root)
        return null;
    const members = [];
    for (const path of item.frozenFiles) {
        const name = relative(item.path, path);
        if (!isUnder(path, item.path) || !name)
            return null;
        const version = legacyFileVersion(path, join(root.real, name));
        if (!version)
            return null;
        members.push({ path, name: name.replace(/\\/g, '/'), ...version });
    }
    return { ...item, root, members, files: members.length, bytes: members.reduce((n, file) => n + file.bytes, 0) };
}
function sameLegacyMember(file) {
    const current = legacyFileVersion(file.path, file.real);
    return current?.version === file.version && current.hash === file.hash;
}
export function legacyItemStillMatches(item, current) {
    if (!current || item.kind !== current.kind || legacyIdentity(item.path, true)?.identity !== item.root.identity)
        return false;
    const allowed = new Set(current.frozenFiles);
    return item.members.every((file) => allowed.has(file.path) && sameLegacyMember(file));
}
/** 自己算占用，与 cache-own.dirStat 同口径；不 import 它。 */
function statTree(dir, onlyFiles = null) {
    let bytes = 0;
    let files = 0;
    // 混合目录（目录级 item + onlyFiles 子集）：只统计列入成员，不把用户文件算进可清占用。
    // 成员可能是目录，用与执行同一套展开函数递归统计，避免「预览 0 字节但真删一堆」。
    if (Array.isArray(onlyFiles)) {
        const { files: fps } = expandMembers(dir, onlyFiles);
        for (const p of fps) {
            files += 1;
            try {
                bytes += lstatSync(p).size;
            }
            catch { }
        }
        return { bytes, files };
    }
    const walk = (d) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.name === CACHE_MARK)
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
/**
 * discover()：枚举候选旧位置 + 逐项归类 + 占用。只读，不写盘、不删。
 *
 * 候选三处来源：
 *   1. <home>/bili-watch/ 顶层（更老的版本直接把 BV 目录放这里）
 *   2. <home>/bili-watch/cache/（v0.4.0 起的默认旧根）
 *   3. 用户配置过的自定义缓存根 —— 由调用方经 opts.configuredRoots 传入；
 *      读不到就不传，这里绝不自己猜配置（能读到就列，读不到不猜）。
 *
 * opts.currentRoot 是本次实际写入根，必须排除——不能把当前工作根当旧缓存列出来清。
 */
export function discover(opts = {}) {
    const home = opts.home || legacyHome();
    const currentRoot = typeof opts.currentRoot === 'string' && opts.currentRoot ? resolve(opts.currentRoot) : null;
    const bw = join(home, 'bili-watch');
    const bwReal = realOf(bw);
    const paths = [];
    if (existsSync(bw)) {
        paths.push(bw);
        const cache = join(bw, 'cache');
        if (existsSync(cache))
            paths.push(cache);
    }
    // 用户配过的缓存值：值本身（若直接指旧根）与历史 resolver 分配的 <值>/bili-watch-cache 都要进搜索。
    // 区分「当前生效值」与「被覆盖配置」由调用方负责——这里只枚举，不判断哪个在用；当前根靠 currentRoot 排除。
    for (const r of (Array.isArray(opts.configuredRoots) ? opts.configuredRoots : [])) {
        if (typeof r !== 'string' || !r)
            continue;
        if (existsSync(r))
            paths.push(r);
        const assigned = join(r, 'bili-watch-cache');
        if (existsSync(assigned))
            paths.push(assigned);
    }
    // 观测钩子（生产恒空）：每次真正 stat 一棵树前回调路径。
    //   判据用它证明「普通目录没触发全树扫描」——返回 0 字节不足以证明没扫过。
    const onStat = typeof opts.onStat === 'function' ? opts.onStat : null;
    const statOf = (p, onlyFiles) => { if (onStat)
        onStat(p); return statTree(p, onlyFiles); };
    const seen = new Set();
    // 三个语义字段，消费者拿到就能直接对应到用户可见结论，不必自己猜 kind 哪一档该不该显示：
    //   found      —— 确认是旧缓存的位置/项，唯一可以进「可清理」清单的东西；
    //   unreadable —— 扫过但没给出结论的位置（读不出物理位置/边界拒绝），带具体原因；
    //   普通目录（含顶层搜索容器 bw 本身）哪都不进——它们是背景，不是候选。
    const found = [];
    const unreadable = [];
    const kept = [];
    const curReal = currentRoot ? realOf(currentRoot) : null;
    const protectedSet = protectedReals(home);
    for (const p of paths) {
        // 物理去重：junction/别名指向同一实体只算一次，按实际目标而非字符串。
        const rp = realOf(p);
        if (!rp) {
            // 无法核实物理位置属「查不清楚」：说清影响的位置，不推断归属、不列为可清。
            unreadable.push({ path: p, name: basename(p), reason: `本次检查不完整：无法核实 ${p} 的物理位置，已保留` });
            continue;
        }
        if (seen.has(rp))
            continue;
        seen.add(rp);
        if (curReal && rp === curReal)
            continue; // 当前工作根（含别名）不是旧缓存，不进任何字段
        // 边界四查从 plan 上移到这层，只做一次——两层都查会让「改回纯字符串比较」的单点扰动被掩盖。
        //   查不过的落 unreadable，带具体原因；按设计排除（当前根/受保护/跳出候选根）也是「没查清楚」的一种。
        const chk = boundaryCheck(p, { currentReal: curReal, protectedSet });
        if (!chk.ok) {
            unreadable.push({ path: p, name: basename(p), reason: chk.why });
            continue;
        }
        // 整根资格：发现阶段显式检查位置；顶层即使带标记也只逐项，绝不整根。
        const elig = wholeEligiblePath(p, { home, configuredRoots: opts.configuredRoots });
        const c = classify(p, { wholeEligible: elig.eligible });
        // 读取失败的子项/入口：「我没读明白」，进 unreadable 带原因；与 skippedItems（缺归属证据的保留）分开。
        //   命中和局部失败可同时呈现——这里推 unreadable 不影响同一次 found 的其余项。
        for (const re of (c.readErrors || [])) {
            unreadable.push({ path: re.path, name: re.name || basename(re.path), reason: re.reason, kind: 'read-error' });
        }
        if (c.kind === 'none')
            continue; // 只有名字像缓存：作背景，不进任何字段
        // 顶层 <home>/bili-watch 是搜索容器，本身不进 found/unreadable；
        //   但更老布局把有据的 BV 目录直接放这里——把它们提升为独立 found 项（仍然只列有据的）。
        //   顶层不 statTree 整棵（deps 8392 文件 ~3.4GB），只统计提升出的子项。
        if (bwReal && rp === bwReal) {
            for (const skipped of (c.skippedItems || []))
                kept.push(skipped);
            for (const it of (c.items || [])) {
                const st = statOf(it.path, it.onlyFiles);
                found.push({ path: it.path, name: it.name || basename(it.path), kind: 'partial',
                    reason: it.why || '有可核实的产物证据', bytes: st.bytes, files: st.files,
                    items: [it], skippedItems: [], wholeEligible: false, wholeReason: '顶层只作搜索位置' });
            }
            continue;
        }
        const st = statOf(p);
        found.push({ ...c, name: c.name || basename(p), wholeEligible: elig.eligible, wholeReason: elig.reason, bytes: st.bytes, files: st.files });
    }
    return { home, currentRoot: opts.currentRoot || null, found, unreadable, kept };
}
/**
 * plan()：把 discover 的语义字段变成「可清清单」+「未纳入清单及原因」。只读，不删。
 *   found 整根进清单；partial 只进有据项；活锁/读不全跳过并说清原因；
 *   unreadable 原样进 skipped（带 unreadable kind），面板据此说「检查不完整」而非「仍在使用」。
 * 边界四查已在 discover 做一次，这层只对逐项成员再查（覆盖「链接跳出候选根」）。
 */
export function plan(discovered, opts = {}) {
    const ttlMs = Number(opts.lockTtlMs) > 0 ? Number(opts.lockTtlMs) : 60000;
    const items = [];
    const skipped = [];
    const currentReal = typeof discovered?.currentRoot === 'string' ? realOf(discovered.currentRoot) : null;
    const protectedSet = protectedReals(discovered?.home || legacyHome());
    // 扫过但没结论的位置：原样进 skipped，带机器可读 kind，面板据此分开渲染，不落「仍在使用」。
    for (const u of (discovered?.unreadable || [])) {
        skipped.push({ path: u.path, name: u.name || basename(u.path), reason: u.reason, kind: 'unreadable' });
    }
    for (const s of (discovered?.kept || []))
        skipped.push({ ...s, kind: 'kept' });
    for (const c of (discovered?.found || [])) {
        const candReal = realOf(c.path);
        let ls;
        try {
            ls = legacyLockState(c.path, ttlMs);
        }
        catch {
            skipped.push({ path: c.path, name: basename(c.path), kind: 'unreadable', reason: `本次检查不完整：${c.path} 的锁状态读不出来，已保留，可稍后重新检查` });
            continue;
        }
        if (ls.state === 'locked' || ls.live) {
            skipped.push({ path: c.path, name: basename(c.path), kind: 'locked', reason: '仍在使用（有正在运行的任务），已保留，可待任务结束后重新检查' });
            continue;
        }
        if (ls.state === 'unknown') {
            skipped.push({ path: c.path, name: basename(c.path), kind: 'unreadable', reason: `本次检查不完整：${c.path} 的目录读不全，无法确认是否有任务在写，已保留，可稍后重新检查` });
            continue;
        }
        // classify 判不出归属的子目录：不进可清清单，但要在预览里说清「已保留」。
        for (const s of (c.skippedItems || [])) {
            skipped.push({ path: s.path, name: s.name, reason: s.reason, kind: 'kept' });
        }
        if (c.kind === 'whole') {
            const check = boundaryCheck(c.path, { currentReal, protectedSet, destructiveItem: true });
            if (!check.ok) {
                skipped.push({ path: c.path, name: basename(c.path), reason: check.why, kind: 'boundary' });
                continue;
            }
            const frozen = freezeFiles({ path: c.path });
            items.push({ id: itemId(c.path), path: c.path, name: basename(c.path), kind: 'whole', bytes: c.bytes || 0, files: c.files || 0, frozenFiles: frozen, physicalRoot: realOf(c.path), lockRoot: c.path });
        }
        else {
            for (const it of (c.items || [])) {
                // 每个逐项目标再查一次物理边界（带 candReal，覆盖第4条「链接跳出候选根」）。
                const itChk = boundaryCheck(it.path, { currentReal, candReal, protectedSet, destructiveItem: true });
                if (!itChk.ok) {
                    skipped.push({ path: it.path, name: it.name || basename(it.path), reason: itChk.why, kind: 'boundary' });
                    continue;
                }
                const st = statTree(it.path, it.onlyFiles);
                const frozen = freezeFiles(it);
                items.push({ id: itemId(it.path), path: it.path, name: it.name || basename(it.path), kind: 'partial', bytes: st.bytes, files: st.files, why: it.why, frozenFiles: frozen, physicalRoot: realOf(it.path), lockRoot: c.path,
                    ...(Array.isArray(it.onlyFiles) ? { onlyFiles: it.onlyFiles } : {}) });
            }
        }
    }
    return {
        items,
        skipped,
        totalBytes: items.reduce((a, b) => a + (b.bytes || 0), 0),
        totalFiles: items.reduce((a, b) => a + (b.files || 0), 0),
        totalItems: items.length,
    };
}
function legacyLockState(path, ttlMs) {
    return lockState(path, ttlMs, { scopes: [{ root: path, maxDepth: Infinity }] });
}
/**
 * clear()：按 plan 的清单执行。复用 lib/recycle.mjs 的 deletePaths（三档删除语义一致）。
 * 只删 plan.items 里的路径，绝不按目录名整棵扩大——partial 档下用户文件留在原地。
 *
 * 2026-12-04（1638 步3）：deletePaths 结构上只收具体文件，不收目录。这里把每个 plan 项
 *   （whole 整根 / partial 有据子目录）机械展开成文件清单再交它；删完用 pruneDeletedDirs
 *   自底向上收空壳（非空保留、不报错）。每个条目独立调用，计数按条目汇总——对外 removed
 *   仍是「删掉了几个 plan 项」，与 plan.totalItems 同口径（C564/C571/C576 都按条目数断言）。
 */
export function clear(planResult, opts = {}) {
    const mode = normalizeDeleteMode(opts.mode);
    const total = {
        removed: 0, removedFiles: 0, bytes: 0, failed: [], overflow: { count: 0, bytes: 0 },
        recycled: [], direct: [], gone: [], changed: [],
    };
    for (const it of (planResult?.items || [])) {
        let fps, dirs;
        // 成员上限：执行只消费预览时冻结的具体文件清单，绝不重新 expandDir 枚举磁盘。
        //   这样「凭据校验通过后、执行前」插进来的文件从没被确认过，就不会被扫进来删掉。
        //   没有 frozenFiles 的老调用方（CLI 直调/老夹具）走原展开路径，保持兼容。
        if (Array.isArray(it.frozenFiles)) {
            fps = it.frozenFiles.map((p) => resolve(p));
            // 空壳目录回收：只收被清项 it.path 内部的空壳，不越过它向父级追——
            //   顶层搜索容器（如 bili-watch）即使清完变空也必须保留，不能被当空壳收掉。
            dirs = [];
            const stop = resolve(it.path);
            for (const fp of fps) {
                let d = dirname(fp);
                while (d) {
                    if (isUnder(d, stop))
                        dirs.push(d); // 收 it.path 及其内部空壳（isUnder 对相等返 true）
                    if (d === stop)
                        break; // 到被清项这层就停，绝不向父级（顶层搜索容器）追
                    const parent = dirname(d);
                    if (parent === d)
                        break;
                    d = parent;
                }
            }
        }
        else if (Array.isArray(it.onlyFiles)) {
            ({ files: fps, dirs } = expandMembers(it.path, it.onlyFiles));
        }
        else {
            try {
                if (lstatSync(it.path).isDirectory())
                    ({ files: fps, dirs } = expandDir(it.path));
                else {
                    fps = [it.path];
                    dirs = [];
                }
            }
            catch {
                fps = [it.path];
                dirs = [];
            } // 已消失：交 deletePaths 记 gone
        }
        // 仅测试可见的注入点（生产 opts.testHook 恒空）：在冻结清单确定后模拟时间窗内插入文件，
        // 验证「执行只删冻结清单里的、新插入的不被扫进来」。不改生产语义。
        if (typeof opts?.testHook === 'function')
            opts.testHook({ item: it, fps, dirs });
        const entries = it.members ? it.members.map((file) => ({ ...file, name: file.name, rel: file.name })) : fps.map((fp) => {
            let sz = 0;
            try {
                sz = lstatSync(fp).size;
            }
            catch { }
            return { path: fp, name: basename(fp), rel: basename(it.path), bytes: sz };
        });
        const expectedRoot = it.root?.real || it.physicalRoot || null;
        let lockChecked = false;
        let rootChecked = false;
        let mayRemove = true;
        // 预览与执行之间的第二道闸：锁、目录身份、目录物理根、每个文件的物理落点都在这里复核。
        //   冻结清单挡的是「新插入的文件」，挡不住「父目录被换成 junction 指向根外」。
        const precheck = () => {
            if (!lockChecked) {
                lockChecked = true;
                let ls;
                try {
                    ls = legacyLockState(it.lockRoot || it.path, opts.lockTtlMs);
                }
                catch {
                    ls = { state: 'unknown', live: null };
                }
                if (ls.state !== 'free' || ls.live) {
                    mayRemove = false;
                    total.changed.push({ name: it.name,
                        kind: ls.live ? 'locked' : 'unreadable',
                        why: ls.live ? '仍在使用（有正在运行的任务），已保留' : '本次检查不完整，已保留，请重新预览' });
                }
            }
            if (mayRemove && !rootChecked) {
                rootChecked = true;
                const currentRoot = realOf(it.path);
                const rootOk = expectedRoot ? currentRoot === expectedRoot : Boolean(currentRoot);
                const identityOk = it.root ? legacyIdentity(it.path, true)?.identity === it.root.identity : true;
                if (!rootOk || !identityOk) {
                    mayRemove = false;
                    total.changed.push({ kind: 'changed', name: it.name, why: '目录已变化或无法核实，已保留，请重新预览' });
                }
            }
            return mayRemove;
        };
        const beforeRemove = (file) => {
            if (!precheck())
                return false;
            if (it.members) {
                if (legacyIdentity(it.path, true)?.identity === it.root.identity && sameLegacyMember(file))
                    return true;
                total.changed.push({ kind: 'changed', name: file.name, why: '文件已变化或无法核实，已保留，请重新预览' });
                return false;
            }
            const base = expectedRoot || realOf(it.path);
            let current = null;
            try {
                current = realpathSync.native(file.path);
            }
            catch { }
            if (!current) {
                let exists = false;
                try {
                    lstatSync(file.path);
                    exists = true;
                }
                catch { }
                if (!exists)
                    return true; // 已消失：交给 deletePaths 记 gone
                total.changed.push({ kind: 'changed', name: file.name, why: '文件物理位置无法核实，已保留，请重新预览' });
                return false;
            }
            if (base && isUnder(current, base))
                return true;
            total.changed.push({ kind: 'changed', name: file.name, why: '文件已越过缓存物理边界，已保留，请重新预览' });
            return false;
        };
        if (!entries.length) {
            if (precheck() && !it.members)
                pruneDeletedDirs(dirs.filter((dir) => {
                    const real = realOf(dir);
                    return real && (expectedRoot ? isUnder(real, expectedRoot) : true);
                }));
            continue;
        }
        const dirVersions = new Map(it.members ? dirs.map((dir) => [dir, legacyIdentity(dir, true)]) : []);
        const rr = deletePaths(entries, {
            mode,
            root: opts.root || cwd(),
            ...(opts.probe ? { probe: opts.probe } : {}),
            beforeRemove,
        });
        if (mayRemove && rr.removed) {
            if (it.members)
                pruneDeletedDirs(dirs.filter((dir) => {
                    const previous = dirVersions.get(dir);
                    return previous?.real === join(it.root.real, relative(it.path, dir)) &&
                        legacyIdentity(dir, true)?.identity === previous.identity;
                }));
            else
                pruneDeletedDirs(dirs.filter((dir) => {
                    const real = realOf(dir);
                    const base = expectedRoot || realOf(it.path);
                    return real && base && isUnder(real, base);
                }));
        }
        total.removed += rr.removed > 0 ? 1 : 0;
        total.removedFiles += rr.removed;
        total.bytes += rr.bytes;
        total.failed.push(...(rr.failed || []));
        total.recycled.push(...(rr.recycled || []));
        total.direct.push(...(rr.direct || []));
        total.gone.push(...(rr.gone || []));
        if (it.members)
            for (const name of rr.gone || [])
                total.changed.push({ kind: 'changed', name, why: '核对后文件已变化，请重新预览' });
        total.overflow.count += rr.overflow?.count || 0;
        total.overflow.bytes += rr.overflow?.bytes || 0;
    }
    return {
        mode,
        removed: total.removed,
        removedFiles: total.removedFiles,
        bytes: total.bytes,
        failed: total.failed,
        overflow: total.overflow,
        recycled: total.recycled,
        direct: total.direct,
        changed: total.changed,
    };
}
