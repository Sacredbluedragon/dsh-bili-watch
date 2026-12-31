// Cache execution: ordinary and full cleanup use the common ownership facts and
// existing physical deletion authority. The caller retains its authorization policy.
/// <reference path="./cache-scope-node.d.ts" />
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, basename, sep, dirname, resolve } from 'node:path';
import { CACHE_MARK, OWN_CACHE_DIRS } from './consts.mjs';
import { looksLikeOwnUrlDir, isProvenDotName } from './keys.mjs';
import { BV_DIR_RE, BV_PART_RE } from './work-unit.mjs';
import { LOCAL_UNIT, genDirectoryIdentity } from './cache-identity.mjs';
import { withBvFrameLocks } from './cache-bv-locks.mjs';
export { withBvFrameLocks } from './cache-bv-locks.mjs';
import { lockState, classifyLock, makeLocks, readLock } from './locks.mjs';
import { deletePaths, expandDir, pruneDeletedDirs } from './recycle.mjs';
import { isOurCacheRoot, activeRootMismatch, entryInsideDedicatedRoot, isOwnBvDir, dirIsProvablyOurs, UNPROVABLE_DIRS, LOGS_SKIP_WHY, EMPTY_BV_WHY, EMPTY_BV_KEPT_WHY, EMPTY_BV_REMOVED_WHY, isEmptyBvShell, fullEmptyBvNote, subtreeFileVersion, entryToken, enumerateForAll, dirStat } from './cache-facts.mjs';
const errCode = (e) => e && typeof e === 'object' && 'code' in e ? String(e.code || 'IO') : 'IO';
const errText = (e) => e && typeof e === 'object' && 'message' in e ? String(e.message || e) : String(e);
function bvFrameLockName(video, path) {
    const [part, batch, ...rest] = relative(join(video, 'frames'), path).split(sep);
    if (!part || !BV_PART_RE.test(part) || rest.length)
        return null;
    // 写端在分 P 的直接子目录取批次锁，目录名取决于 CLI 参数。
    return batch ? '.lock' : '.source.lock';
}
/**
 * 用户点「清除」走这条：删掉缓存根下**属于我们的**条目，别人的东西一个都不动。
 * `opts.dryRun` 为真时只枚举不删，`plan` 逐项列出「这次会删什么 / 多少文件 / 多少字节」。
 * 干跑与真删共用同一个循环和同一套归属判据 —— 单写一份干跑枚举迟早与真删分叉。
 *
 * 三道闸，缺一道就会删到用户文件：
 *   ① 不是带标记的缓存根 → 一个文件都不动（`isOurCacheRoot`）；
 *   ② 每一格都要过归属判据（`isOwnBvDir` / `OWN_CACHE_DIRS` + 内容校验 / `looksLikeOwnUrlDir`）；
 *      白名单目录**不能只认名字**：缓存根可以被指到任何目录，用户自建的 `frames/` 会被整棵删掉；
 *   ③ 删不掉的记 `failed`（不是「没动」），调用方据此改退出码——
 *      原来 EPERM 混在 skipped 里还说「没动」，用户以为清干净了。
 */
export function removeOwned(dir, opts = {}) {
    const dryRun = opts?.dryRun === true;
    // C236b：三档 deleteMode 共用这一个删除函数。这里只用字面量归一，不调外部函数——
    //   C10 的 vm 夹具会抠走本函数体单独编译，prelude 里没有那些依赖。
    const mode = opts?.mode === 'recycle' || opts?.mode === 'smart' ? opts.mode : 'permanent';
    let files = 0;
    let bytes = 0;
    let removedItems = 0;
    const plan = []; // 干跑时逐项记「这次会删什么」；与真删共用下面同一轮枚举，不另写一套判据
    const skipped = []; // 归属不足、受锁等本次保留的条目
    const failed = []; // 本插件条目但真没删掉（只读目录 / 权限）；根目录读取失败也记这里（X-12）；干跑无删除失败，但根读失败照记
    const overflow = { count: 0, bytes: 0 }; // 回收站放不下而跳过的重要文件，绝不静默降级成直删
    const recycled = [];
    const direct = []; // permanent 档真直删的条目，往外传给面板按实际处置显示（不能只在 deletePaths 内部有）
    const emptyRemoved = []; // 真删时确实收掉的空 BV 壳（无文件，单独记，不算删除文件）
    const emptyResult = (extraSkipped) => ({ files, bytes, removedItems, skipped: extraSkipped || skipped, failed, dryRun, plan, mode, overflow, recycled, direct, emptyRemoved });
    if (!isOurCacheRoot(dir))
        return emptyResult([{ kind: 'design', name: dir, why: '不是一个带标记的缓存根，不动' }]);
    let list = [];
    try {
        list = readdirSync(dir, { withFileTypes: true });
    }
    catch (e) {
        // X-12 P1-F1：根目录读失败不得伪装「已清理 0 项」成功（force 绕过 ls 守卫后走到这里）。
        //   记 failed（与 removeAllOwned 根读失败同形态），消费链据此改退出码 / ok:false。
        failed.push({ name: dir, why: `缓存根目录读取失败（${errCode(e)}），本次清理统计不完整：${errText(e)}` });
        return emptyResult();
    }
    // 干跑与真删只差「最后那一下删除」：归属判据、体积统计、跳过清单全部同一轮。
    const record = (name, f, b) => { files += f; bytes += b; plan.push({ name, files: f, bytes: b }); };
    /**
     * 单个条目的删除落点：先把目录展开成具体文件清单，两档都走 deletePaths（结构上删不了目录）。
     * 删完用 pruneDeletedDirs 自底向上收空壳，非空目录保留、不报错。
     * 返回 null=删掉 / '__SKIP__'=放不下跳过 / 字符串=失败原因。
     */
    const del = (p, name, held) => {
        let fps, dirs;
        try {
            if (lstatSync(p).isDirectory())
                ({ files: fps, dirs } = expandDir(p));
            else {
                fps = [p];
                dirs = [];
            }
        }
        catch {
            fps = [p];
            dirs = [];
        } // 已消失：交给 deletePaths 记 gone
        if (held) {
            // 仅处置锁覆盖的批次和分 P。枚举中看到晚到的目录时保留整项，避免删掉它正读取的共享源。
            if (dirs.some((d) => {
                const lockName = bvFrameLockName(p, d);
                return lockName && !held.has(join(d, lockName));
            })) {
                skipped.push({ kind: 'unreadable', name, why: '清理时出现本次未锁定的帧目录，已保留该视频，请重试' });
                return;
            }
            fps = fps.filter((fp) => !held.has(fp));
        }
        // 1825 返修：expandDir 只跳条目本身的链接，不核物理边界；交删前逐个 realpath 核在根内。
        const before = fps.length;
        fps = fps.filter((fp) => entryInsideDedicatedRoot(dir, fp));
        dirs = dirs.filter((d) => entryInsideDedicatedRoot(dir, d));
        if (fps.length !== before) {
            failed.push({ name, why: '有文件物理边界越界（junction/链接），已跳过不删' });
            return;
        }
        // 目录里一个文件都没有（空壳）：直接 prune，不调 deletePaths（避免 gone 空转）。
        // 空壳判断放在过滤掉本次持有的锁文件之后：含空帧子目录的 BV 初始没有真实文件，
        // 不能因为 withBvFrameLocks 刚建的 .lock/.source.lock 把它误当成有内容的 BV。
        const emptyShell = fps.length === 0;
        if (!fps.length) {
            const pruned = pruneDeletedDirs(dirs);
            return emptyShell ? { emptyShell: true, removedDir: pruned.collected.includes(p) } : null;
        }
        const entries = fps.map((fp) => {
            let sz = 0;
            try {
                sz = lstatSync(fp).size;
            }
            catch { }
            return { path: fp, name: basename(fp), rel: relative(dir, fp).replace(/\\/g, '/'), bytes: sz };
        });
        const r = deletePaths(entries, { mode, root: dir, probe: opts?.probe });
        files += r.removed;
        bytes += r.bytes;
        if (r.removed)
            removedItems++;
        overflow.count += r.overflow.count;
        overflow.bytes += r.overflow.bytes;
        if (r.overflow.count)
            skipped.push({ kind: 'overflow', name, why: '回收站空间不足，部分或全部成员保留' });
        for (const file of r.gone || [])
            skipped.push({ kind: 'changed', name: file, why: '处置前已消失' });
        failed.push(...r.failed);
        recycled.push(...r.recycled);
        direct.push(...r.direct);
        // 持锁时收空壳：等待重试的生产者已经建好了批次目录，解锁后还需要原路径。
        const pruned = pruneDeletedDirs(dirs);
        return emptyShell ? { emptyShell: true, removedDir: pruned.collected.includes(p) } : null;
    };
    for (const e of list) {
        const p = join(dir, e.name);
        // 日志不进删除路径，但要在 skipped 里点名说清原因。
        //   三处闸都绑在同一个 dirIsProvablyOurs 判定上：把上面那行改回可认领，这里就不再拦，
        //   一处改坏就能让 C367 红；也避免「改一处不生效、状态半新半旧」的机制分叉。
        if (e.name === '_logs' && !dirIsProvablyOurs(p, 0, { all: true })) {
            skipped.push({ kind: 'design', name: e.name, why: LOGS_SKIP_WHY });
            continue;
        }
        // 2026-11-01（X-02）：`OWN_CACHE_DIRS.has(name)` 原来是一票通过——只看名字，不看内容。
        //   缓存根可以被 BILI_WATCH_CACHE / deps-config.json 指到任何目录（只要有标记文件），
        //   用户在那种根下自建 frames/ 放素材，点「清除」就被整棵删掉，skipped 里还一个字不提。
        //   标记 + frames/用户.psd + 一个有 meta 的 BV → removed=2，psd 没了，skipped 是空数组。
        //   现在与自动清理（isOwnedEntry）共用同一个内容判据，两条删除路径只保留一个口径。
        const named = OWN_CACHE_DIRS.has(e.name);
        // 现在 includeLogs 只剩 dirStat 的面板占用一处用途，删除路径不再传这个标志。
        const namedOurs = named ? dirIsProvablyOurs(p, 0) : false;
        // 0.4.13：UNPROVABLE_DIRS 一律走 dirIsProvablyOurs 那一条判定，
        //   不许靠 looksLikeOwnUrlDir 绕过——`_hot` 里若碰巧有 .tool.txt，旧代码会在这里整棵认领，
        //   而 isOwnedEntry 走 UNPROVABLE 短路返回 false，两个删除入口结论相反（A5 矛盾 A）。
        //   统一成保守口径：这里对五个名字一律不通过 looksLikeOwnUrlDir。
        const urlDirOk = !UNPROVABLE_DIRS.has(e.name) && looksLikeOwnUrlDir(p, e.name);
        const bvOurs = e.isDirectory() && isOwnBvDir(p, e.name);
        if (e.isDirectory() && (bvOurs || namedOurs || urlDirOk)) {
            if (dryRun) {
                const st = dirStat(p);
                if (BV_DIR_RE.test(e.name) && st.files === 0)
                    skipped.push({ kind: 'empty', name: e.name, why: EMPTY_BV_WHY });
                else
                    record(e.name, st.files, st.bytes);
            }
            else if (bvOurs) {
                let outcome = { value: null };
                const retained = withBvFrameLocks(dir, p, e.name, opts.ttlMs, (held) => { outcome.value = del(p, e.name, held); });
                if (retained)
                    skipped.push(retained);
                else if (outcome.value?.emptyShell && outcome.value.removedDir) {
                    emptyRemoved.push({ kind: 'empty', name: e.name, why: EMPTY_BV_REMOVED_WHY });
                }
                else if (existsSync(p)) {
                    // 空 BV 壳会因持锁/等锁生产者留在原处；清完后再记一条空目录说明，不把它当失败。
                    let left = 0;
                    try {
                        left = dirStat(p).files;
                    }
                    catch { }
                    if (left === 0)
                        skipped.push({ kind: 'empty', name: e.name, why: EMPTY_BV_KEPT_WHY });
                }
            }
            else
                del(p, e.name);
        }
        else if (e.isFile() && e.name.startsWith('.') && isProvenDotName(e.name)) {
            try {
                if (dryRun)
                    record(e.name, 1, lstatSync(p).size);
                else
                    del(p, e.name);
            }
            catch (err) {
                failed.push({ name: e.name, why: errText(err) });
            }
        }
        else if (e.isFile() && e.name === 'login-qr.png') {
            // E7 顺带（2026-10-30）：登录二维码写在缓存根，而原判据只认 BV 目录与 10 个固定子目录，
            //   于是 clean 每次都把它当「不是 bili-watch 的数据」跳过——迁移函数却专门保留它，
            //   两处口径互相矛盾，结果是这张图永远留在缓存根。它确实是我们写的，该清。
            try {
                if (dryRun)
                    record(e.name, 1, lstatSync(p).size);
                else
                    del(p, e.name);
            }
            catch (err) {
                failed.push({ name: e.name, why: errText(err) });
            }
        }
        else if (e.isFile() && e.name === CACHE_MARK) {
            // 缓存根标记：静默保留，不进 skip 清单（这是我们自己写的，不是别人的东西）
        }
        else if (e.isDirectory() && named) {
            // 名字在白名单里但内容判据不认领：可能是真混了别人的东西，也可能是这五个目录
            //   的内部文件名给不出归属凭证（UNPROVABLE_DIRS）。两种都不动，别把后者说成前者
            //   ——旧措辞会把本插件产物说成用户误放的东西，改后只如实说「认不出归属」。
            skipped.push({ kind: 'design', name: e.name, why: `${e.name}/ 暂不自动清理（内部文件名无法区分归属，需手动处理）` });
        }
        else if (e.isDirectory() && /^https?/i.test(e.name)) {
            // 返修：URL 形目录整棵归属证明不足（没有强凭证，或混入用户文本类文件），
            //   保守跳过整棵、不做部分删除；skipped 里点名说清，别让用户以为清干净了。
            skipped.push({ kind: 'design', name: e.name, why: '整棵归属证明不足，跳过不删（没有删除任何文件）' });
        }
        else if (e.isDirectory() && (e.name === '_search' || e.name === '_hot' || LOCAL_UNIT.test(e.name))) {
            skipped.push({ kind: 'design', name: e.name, why: '请在面板「搜索、热门与本地缓存」中点选清理' });
        }
        else if (e.isDirectory() && e.name === '_tasks') {
            // gen- 单元不在普通清理白名单内：它们按单元/批次点选处置（/cache/gen/*）。
            //   整棵跳过时若还说「不是本插件的文件」，用户会以为抽帧产物成了别人的东西——
            //   说清该走哪条路，别让人以为「立即清理」已经把它清干净了。
            skipped.push({ kind: 'design', name: e.name, why: '_tasks/ 请用「按单元/批次清理」处置，这里不动' });
        }
        else if (e.isDirectory() && BV_DIR_RE.test(e.name)) {
            // 2026-12-15 2326 单：name 是 BV 形但整棵归属不全（混入 meta.json.tmp/notes.txt 等，
            //   或目录读不全）时，普通清理按全或无保留整个 BV。旧文案说成「不是缓存条目」会让用户
            //   以为它不是自己的东西；这里如实说清本次未能确认并清理，并指向面板点选路径。
            // The ownership gate already retained this unit. A read-only recheck refines the receipt only.
            const scan = lockState(p, opts.ttlMs, { scopes: [{ root: p, maxDepth: 4, reason: 'retained-video' }] });
            if (scan.state === 'locked' || scan.live)
                skipped.push({ kind: 'locked', name: e.name, why: '视频正在使用，已保留相关文件，请等任务结束后再清理' });
            else if (scan.state === 'unknown')
                skipped.push({ kind: 'unreadable', name: e.name, why: '无法核对视频锁，已保留相关文件，请重试' });
            else
                skipped.push({ kind: 'design', name: e.name, why: '该 BV 目录本次未能确认归属并清理，已保留整个目录；可在面板「按 BV / 分 P / 帧批次清理」查看并处置' });
        }
        else {
            skipped.push({ kind: 'design', name: e.name, why: '不是 bili-watch 的缓存条目，不动' });
        }
    }
    return emptyResult();
}
/**
 * C236b：`clean --all` / 面板「清空全部」的枚举与删除。目标是清到只剩 CACHE_MARK 一个条目。
 *
 * 与常规 clean 共用上面那一套归属判据（isOurCacheRoot → isOwnBvDir / 白名单内容校验 /
 * 正面文件名）。认不出归属的条目照样跳过——`--all` 是「强制清我们自己的产物」，不是
 * 「删掉这个目录里的一切」；只有带标记的缓存根才会被清，用户误放进来的文件一个都不动。
 *
 * 删除不再直接 rmSync：与常规 clean、自动清理一样交给 lib/recycle.mjs 的 deletePaths，
 * 三档 deleteMode、容量闸、失效面回落在三条路径上完全一致。
 */
function deleteConfirmedGenEntry(entry, fileEntries, dirs, { ttlMs, ...opts }) {
    const locks = makeLocks({ ttlMs });
    const held = [];
    const retained = (kind, why) => ({ retained: { kind, name: entry.name, why } });
    const changed = () => retained('changed', '确认后的 gen 帧批次已变化或无法核实，已保留，请重新预览');
    const verify = () => {
        const tasks = realpathSync.native(entry.path);
        if (tasks !== join(realpathSync.native(opts.root), entry.name))
            return changed();
        for (const batch of [...entry.genBatches.keys()].sort()) {
            const path = join(tasks, batch);
            const identity = genDirectoryIdentity(path, path);
            if (!identity)
                return changed();
            const lock = locks.tryLockSync(path, '.lock', { existingDir: true, processLifetime: true });
            if (!lock) {
                return classifyLock(readLock(join(path, '.lock')), ttlMs).state === 'live'
                    ? retained('locked', `gen 帧批次 ${batch} 正在被占用，已保留，请等任务结束后重新预览`)
                    : retained('unreadable', `无法取得 gen 帧批次 ${batch} 的锁，已保留，请重新预览`);
            }
            held.push(lock);
            if (genDirectoryIdentity(path, path)?.key !== identity.key)
                return changed();
        }
        // 顶层 _tasks 仍是一项确认。所有相关批次持锁后，复核同一次 token 枚举观察到的版本。
        for (const [batch, files] of entry.genBatches) {
            for (const { name, version } of files) {
                const path = join(tasks, batch, name);
                const st = lstatSync(path, { bigint: true });
                if (!st?.isFile() || realpathSync.native(path) !== path || subtreeFileVersion(path, st, true) !== version)
                    return changed();
            }
        }
        return null;
    };
    try {
        let refusal;
        try {
            refusal = verify();
        }
        catch (error) {
            refusal = errCode(error) === 'ENOENT' || errCode(error) === 'ENOTDIR' ? changed()
                : retained('unreadable', `无法完成 gen 帧批次核对（${errCode(error)}），已保留，请重新预览`);
        }
        if (refusal)
            return refusal;
        const deleted = deletePaths(fileEntries, opts);
        // 在锁还在时收空壳。正在等锁的生产者已经建好批次目录，释放后仍要能在原路径抢锁。
        pruneDeletedDirs(dirs);
        return { deleted };
    }
    finally {
        for (const lock of held)
            locks.unlock(lock);
    }
}
export function removeAllOwned(dir, opts = {}) {
    const mode = opts?.mode === 'recycle' || opts?.mode === 'smart' ? opts.mode : 'permanent';
    const dryRun = opts?.dryRun === true;
    if (!isOurCacheRoot(dir)) {
        return { items: 0, files: 0, removedFiles: 0, plannedFiles: 0, bytes: 0, skipped: [{ kind: 'design', name: dir, why: '不是一个带标记的缓存根，不动' }], failed: [], dryRun, plan: [], mode, overflow: { count: 0, bytes: 0 }, recycled: [], direct: [] };
    }
    const mm = activeRootMismatch(dir);
    if (mm) {
        return { items: 0, files: 0, removedFiles: 0, plannedFiles: 0, bytes: 0, skipped: [{ kind: 'design', name: dir, why: mm.why }], failed: [], dryRun, plan: [], mode, overflow: { count: 0, bytes: 0 }, recycled: [], direct: [], refused: mm.why };
    }
    let built;
    // 带 tokens 的确认清理要重算内容摘要与预览对齐；不带 tokens（CLI/老调用方）不开，契约不变。
    try {
        built = enumerateForAll(dir, Array.isArray(opts?.tokens) ? { ...opts, withContent: true } : opts);
    }
    catch (e) {
        return { items: 0, files: 0, removedFiles: 0, plannedFiles: 0, bytes: 0, skipped: [], failed: [{ name: dir, why: errText(e) }], dryRun, plan: [], mode, overflow: { count: 0, bytes: 0 }, recycled: [], direct: [] };
    }
    let { entries } = built;
    // N-F2（2026-11-25）：确认边界——只处理「用户确认过且仍匹配」的对象。
    //   opts.tokens 是 /cache/preview 返回的稳定标识清单；执行前逐个核对，清单里没有的
    //   （确认之后新增）或标识变了（同数量同字节替换）的一律跳过并计入 skipped，绝不误删。
    //   没带 tokens（老调用方/CLI 直接调）走老路，保持兼容。
    const extraSkipped = [];
    if (Array.isArray(opts?.tokens)) {
        // 空清单 = 确认时没有可删对象：一个都不删；仅实际变化才需要重新预览（区别于「没带 tokens 字段」的老调用方）。
        if (opts.tokens.length === 0) {
            extraSkipped.push({ kind: 'empty', scope: 'confirmation', name: '(确认清单为空)', why: '确认时没有可删对象，本次不删除任何文件' });
        }
        const allowed = new Set(opts.tokens);
        entries = entries.filter((e) => {
            if (allowed.has(entryToken(e)))
                return true;
            // kind:'changed' 机器可读——确认边界导致的变化/新增，前端据此单独分组，
            //   不再靠中文 why 正则猜（1939 A 件）。
            extraSkipped.push({ kind: 'changed', name: e.name, why: '确认之后新增或内容已变化，跳过不删（请重新预览确认）' });
            return false;
        });
    }
    // 全清同样不把空 BV 壳当可清项：预览与 CLI --all --dry-run 只列真实内容；
    // 空壳单列 skipped(empty)，实际全清保持现行边界（不删目录），回执按实况记“未清理空目录”。
    const emptyEntries = entries.filter(isEmptyBvShell);
    const visibleEntries = entries.filter((e) => !isEmptyBvShell(e));
    const sums = visibleEntries.reduce((a, e) => ({ files: a.files + e.files, bytes: a.bytes + e.bytes }), { files: 0, bytes: 0 });
    if (dryRun) {
        return { items: visibleEntries.length, ...sums, removedFiles: 0, plannedFiles: sums.files, skipped: [...built.skipped, ...extraSkipped, ...emptyEntries.map(fullEmptyBvNote)], failed: [], dryRun, plan: visibleEntries, mode, overflow: { count: 0, bytes: 0 }, recycled: [], direct: [] };
    }
    // 逐个顶层条目展开成具体文件清单，两档都走 deletePaths（结构上删不了目录树）。
    // 每个条目独立拿结果，计数按条目汇总；目录删完 pruneDeletedDirs 收空壳，非空保留、不报错。
    // 每个条目只查一次卷容量（不是每文件查一次），满足「避免反复探测同一卷」。
    const total = {
        removed: 0, bytes: 0, failed: [], overflow: { count: 0, bytes: 0 },
        recycled: [], direct: [], gone: [],
    };
    let removedItems = 0;
    for (const e of visibleEntries) {
        let fps, dirs;
        // 成员上限时间窗注入点（成员上限判据专用，生产 path 恒空）：在 fps 计算之前触发，
        //   让「冻结清单 vs 重扫」两条路径对被注入的文件产生不同结果，判据才分得开真假。
        //   与下面的 testHook（展开后换 junction、验边界闸）是两个不同时机，互不干扰。
        if (typeof opts?.memberHook === 'function')
            opts.memberHook({ dir, e });
        // 成员上限：执行只消费预览算 fp 同一次观察里冻结的 frozenFiles，不再 expandDir 重枚举磁盘。
        //   token 核准的成员与真实删除的清单同源；凭据校验后插进来的文件从没被核准，不会被删。
        //   没有 frozenFiles 的老调用方（CLI 直调/老夹具）走原展开路径，保持兼容。
        if (Array.isArray(e.frozenFiles)) {
            fps = e.frozenFiles.map((x) => resolve(x));
            // 空壳目录回收：只收本次成员涉及的目录，向上到当前根 dir 为止，不越过它。
            dirs = [];
            for (const fp of fps) {
                let d = dirname(fp);
                while (d && d !== resolve(dir)) {
                    dirs.push(d);
                    const parent = dirname(d);
                    if (parent === d)
                        break;
                    d = parent;
                }
            }
        }
        else {
            try {
                if (lstatSync(e.path).isDirectory())
                    ({ files: fps, dirs } = expandDir(e.path));
                else {
                    fps = [e.path];
                    dirs = [];
                }
            }
            catch {
                fps = [e.path];
                dirs = [];
            }
        }
        // 仅测试可见的最窄注入点：生产路径 opts.testHook 恒空，不执行。
        // 在展开之后、边界闸之前模拟「枚举完成后、执行前目录被换成 junction」的时间窗，
        // 用来把执行层过滤的稳定打红/打绿，不靠 sleep，也不改对外生产语义（1903 返修）。
        if (typeof opts?.testHook === 'function')
            opts.testHook({ dir, e, fps, dirs });
        // 1825 返修：expandDir 只跳「条目本身是链接」，不核物理边界。交 deletePaths 前逐文件
        // 再过一次 realpath 边界闸；中间某层被 junction 替换、解析到根外的文件一律挡下不删。
        const before = fps.length;
        fps = fps.filter((fp) => entryInsideDedicatedRoot(dir, fp));
        if (fps.length !== before)
            total.failed.push({ name: e.name, why: '展开后有文件物理边界越界（junction/链接），已跳过不删' });
        dirs = dirs.filter((d) => entryInsideDedicatedRoot(dir, d));
        const fileEntries = fps.map((fp) => {
            let sz = 0;
            try {
                sz = lstatSync(fp).size;
            }
            catch { }
            return { path: fp, name: basename(fp), rel: relative(dir, fp).replace(/\\/g, '/'), bytes: sz };
        });
        const deleteOpts = { mode, root: dir, probe: opts?.probe };
        let rr;
        if (Array.isArray(opts.tokens) && e.genBatches) {
            const attempt = deleteConfirmedGenEntry(e, fileEntries, dirs, { ...deleteOpts, ttlMs: opts.ttlMs });
            if (attempt.retained) {
                extraSkipped.push(attempt.retained);
                continue;
            }
            rr = attempt.deleted;
        }
        else {
            rr = deletePaths(fileEntries, deleteOpts);
            pruneDeletedDirs(dirs);
        }
        total.removed += rr.removed;
        total.bytes += rr.bytes;
        total.failed.push(...(rr.failed || []));
        total.recycled.push(...(rr.recycled || []));
        total.direct.push(...(rr.direct || []));
        total.gone.push(...(rr.gone || []));
        total.overflow.count += rr.overflow.count;
        total.overflow.bytes += rr.overflow.bytes;
        if (rr.removed)
            removedItems++;
    }
    const r = total;
    const emptyKept = emptyEntries.filter((e) => existsSync(e.path))
        .map((e) => ({ kind: 'empty', name: e.name, why: EMPTY_BV_KEPT_WHY }));
    const skipped = [...built.skipped, ...extraSkipped, ...emptyKept, ...r.gone.map((name) => ({ kind: 'changed', name, why: '处置前已消失' }))];
    if (r.overflow.count)
        skipped.push({ kind: 'overflow', name: `回收站空间不足（${r.overflow.count} 项）`, why: '跳过不删，没有改走永久删除' });
    return {
        items: r.removed, files: sums.files, removedFiles: r.removed, removedItems, plannedFiles: sums.files,
        bytes: r.bytes, skipped, failed: r.failed,
        dryRun, plan: visibleEntries, mode, overflow: r.overflow, recycled: r.recycled, direct: r.direct,
    };
}
