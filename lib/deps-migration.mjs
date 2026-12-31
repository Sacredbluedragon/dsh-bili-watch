/** Synchronous root selection shared by host, CLI and installer. Reads are lazy; only the host prepares an empty default. */
export function chooseDepsRoot(pref, local, io) {
    if (io.same(pref, local) || io.preferred())
        return pref;
    if (io.hasLocal())
        return local;
    io.prepare();
    return pref;
}
const message = (e) => e instanceof Error ? e.message : String(e);
class Incomplete extends Error {
}
function validSource(snapshot) {
    const issues = [];
    for (const [key, e] of snapshot) {
        if (e.kind === 'other')
            issues.push(key + '（特殊类型）');
        if (e.kind === 'symlink' && !e.reachable)
            issues.push(key + '（链接目标不可达）');
    }
    if (issues.length)
        throw new Incomplete(issues.length + ' 个条目无法完整复制：' + issues.slice(0, 10).join('、'));
}
function compare(before, after, permitExtra) {
    const issues = [], links = [];
    for (const [rel, e] of before) {
        if (e.kind === 'symlink')
            links.push(rel + '/');
        const t = after.get(rel);
        if (!t || (e.kind !== 'symlink' && (t.kind !== e.kind || (e.kind === 'file' && t.size !== e.size))))
            issues.push(rel + '（副本缺失、类型或大小不同）');
    }
    if (!permitExtra)
        for (const rel of after.keys())
            if (!before.has(rel) && !links.some(prefix => rel.startsWith(prefix)))
                issues.push(rel + '（计划外条目）');
    if (issues.length)
        throw new Incomplete(issues.length + ' 个条目无法完整复制：' + issues.slice(0, 10).join('、'));
}
export function createDepsMigration(io) {
    let phase = 'idle', runs = 0, retries = 0, warning = null;
    const snapshot = () => ({ warning, inFlight: phase !== 'idle', runs, retries, lockFile: io.lockFile });
    const busy = (lock) => phase !== 'idle' || lock?.target === 'deps-migration' ? '依赖正在迁移中（把依赖目录搬到包外），等它结束再试' : '';
    const next = (src) => io.same(io.selected(), src) ? '按当前目录状态，重启后会从包内 deps 重新安排迁移。' : '按当前目录状态，重启会使用现有包外目录，不会自动覆盖它。';
    const schedule = (o = {}) => {
        const src = o.src || io.src, dst = o.dst || io.dst;
        if (phase !== 'idle' || io.same(src, dst) || (!o.force && !io.same(io.active(), src)))
            return;
        const tmp = dst + '.migrating', bak = dst + '.migrating.bak', rollback = dst + '.migrating.rollback';
        if ([dst, tmp, bak, rollback].some(p => io.overlaps(src, p))) {
            warning = '依赖迁移已停止：源与目标路径重叠；原目录未改动。';
            return;
        }
        const finite = (x, fallback) => x !== undefined && Number.isFinite(x) ? x : fallback;
        const retry = finite(o.retryMs, 15000), limit = finite(o.maxAttempts, 8);
        let attempt = 0;
        const run = () => {
            attempt++;
            const lock = io.acquire(dst);
            if (!lock) {
                if (attempt >= limit) {
                    phase = 'idle';
                    warning = '有下载在跑或依赖锁不可用，本次不迁移（' + io.lockName + ' 等 ' + attempt + ' 次 × ' + (retry / 1000) + 's 仍被占用）。本次继续用包内 deps；' + next(src) + ' 请先确认占用已结束，勿删除包内依赖。';
                    return;
                }
                retries++;
                phase = 'waiting';
                warning = '有下载在跑，本次迁移延后 ' + (retry / 1000) + 's 重试（第 ' + attempt + '/' + limit + ' 次）';
                io.defer(run, retry);
                return;
            }
            runs++;
            phase = 'copying';
            let ownStage = false, oldAtBackup = false, promoted = false;
            try {
                // Never discard a previous transaction's only remaining bytes on entry.
                const remnants = [bak, rollback, tmp].filter(p => io.exists(p));
                if (remnants.length)
                    throw Error('发现前次暂存或备份，请保留并核对：' + remnants.join('、'));
                io.newDir(tmp);
                ownStage = true;
                if (io.exists(dst)) {
                    const before = io.inventory(dst);
                    validSource(before);
                    io.copy(dst, tmp);
                    compare(before, io.inventory(tmp), false);
                }
                const bundled = io.inventory(src);
                validSource(bundled);
                io.copy(src, tmp);
                compare(bundled, io.inventory(tmp), true);
                if (io.exists(dst)) {
                    io.rename(dst, bak);
                    oldAtBackup = true;
                    phase = 'backup';
                }
                io.rename(tmp, dst);
                ownStage = false;
                promoted = true;
                phase = 'promoted';
                io.writeMark(io.mark, src);
                io.bind(dst);
                warning = '依赖目录已迁到 ' + dst + '，本次已生效；包内旧 deps\\ 可手动删除';
                if (oldAtBackup) {
                    try {
                        io.remove(bak);
                    }
                    catch {
                        warning += '；原目录备份未能清理，仍保留在 ' + bak;
                    }
                }
            }
            catch (err) {
                let restored = true, aside = false;
                try {
                    if (promoted) {
                        io.rename(dst, rollback);
                        aside = true;
                    }
                    if (oldAtBackup)
                        io.rename(bak, dst);
                    if (aside)
                        io.remove(rollback);
                    if (ownStage)
                        io.remove(tmp);
                }
                catch {
                    restored = false;
                }
                if (promoted && !io.same(io.active(), src)) {
                    try {
                        io.bind(src);
                    }
                    catch {
                        restored = false;
                    }
                }
                const reason = message(err);
                if (!restored) {
                    const kept = [dst, bak, rollback, tmp].filter(p => io.exists(p));
                    warning = '依赖目录后台迁移失败且自动复位未完成（' + reason + '）；请保留并核对现存目录：' + kept.join('、') + '。勿删除任何 deps 目录。';
                }
                else {
                    const text = err instanceof Incomplete ? '依赖目录后台迁移已停止：' + reason : '依赖目录后台迁移失败' + (promoted ? '，已完整复位到迁移前状态' : '') + '（' + reason + '）';
                    warning = text + '；本次继续用包内 deps，包内 deps 正在正常使用。' + next(src);
                }
            }
            finally {
                try {
                    io.release(lock);
                }
                finally {
                    phase = 'idle';
                }
            }
        };
        phase = 'scheduled';
        io.defer(run, finite(o.delayMs, 3000));
    };
    return { schedule, busy, snapshot };
}
