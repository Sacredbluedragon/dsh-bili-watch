/// <reference path="./lock-node.d.ts" />
import process from 'node:process';
import { warn } from 'node:console';
/**
 * 通用 URL 下载的产物目录：谁写谁删。
 *
 * 源视频/音轨动辄几十上百 MB，用完留在缓存根里常规 clean 又认不出归属，所以在
 * **下载的那一刻**登记独占目录，正常收尾主动清，进程退出 / 中断由钩子兜底。
 *
 * 2026-12-07（1850）：登记对象从「URL 单元根」改成「本次独占的 source/<runId> 目录」。
 * 调用方每次用 genSourceDir() 拿一个进程+时刻+随机得出的独占路径，登记/释放都只针对它。
 * 这样单元根下的持久 ASR 结果、frames/<step>s 帧批次、别的并发进程的 source/<runId>
 * 都不在本模块的释放范围内——生命周期分离靠「登记对象的粒度」实现，不靠文件名规则。
 *
 * 只有显式 --keep-source 才留。钩子只在 CLI 启动时装一次；判据注入假 process 验五种形态。
 */
import { rmSync, lstatSync, readdirSync, rmdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { makeLocks } from './locks.mjs';
const pending = new Set();
// 活动下载占位锁：key=源目录，value={f, owner}。下载在 tryLockSync 之后同步阻塞，
// 磁盘上有 .lock 才代表"我正在写源"，清理三入口（面板/CLI/自动）都扫得到。
const sourceLocks = new Map();
let keepSource = false;
const installedProcs = new WeakSet();
export function setKeepSource(v) { keepSource = !!v; }
export function pendingCount() { return pending.size; }
export function sourceLockCount() { return sourceLocks.size; }
/**
 * 登记本次独占的源目录。dir 必须是只属于本次调用的路径（source/<runId>），
 * 不能是单元根——登记根会把同单元的持久 ASR 与帧批次一起纳入释放范围。
 */
export function trackSource(dir) {
    if (!dir)
        return dir;
    if (!keepSource)
        pending.add(dir);
    return dir;
}
/**
 * 下载前落盘占位锁（活动下载早于结果锁的覆盖）。
 * 必须在 trackSource 之后、下载之前同步调用；同步阻塞下载期间心跳跑不了，
 * 所以锁体 at 固定、ttlMs 由调用方按"下载+抽帧整段"给足（详见方案草稿）。
 * 先落锁成功再返回；落不下去抛错，调用方应停止下载，绝不"没锁也继续写"。
 */
export function trackSourceLock(dir, ttlMs) {
    if (!dir)
        return;
    if (sourceLocks.has(dir))
        return;
    const { tryLockSync, unlock } = makeLocks({ ttlMs: () => ttlMs });
    const lock = tryLockSync(dir, '.source-download.lock');
    if (!lock)
        throw new Error(`无法为活动下载落占位锁：${dir}（可能另一个进程正在写同一目录）`);
    sourceLocks.set(dir, { lock, unlock });
}
/**
 * 释放占位锁。先 unlock（带 owner 自证，不误删别人的锁），再交给调用方 releaseSource 删目录。
 * 异常路径由 cleanupAllSources 兜底，保证锁不残留。
 */
export function releaseSourceLock(dir) {
    const rec = sourceLocks.get(dir);
    if (!rec)
        return;
    rec.unlock(rec.lock);
    sourceLocks.delete(dir);
}
const residual = new Map();
function fact(p) {
    const s = lstatSync(p, { bigint: true });
    if (s.isSymbolicLink() || (!s.isFile() && !s.isDirectory()))
        throw Error();
    if (s.ino === 0n)
        throw Error();
    const identity = JSON.stringify([String(s.dev), String(s.ino)]);
    const version = JSON.stringify([identity, String(s.size), String(s.nlink), String(s.mtimeNs), String(s.ctimeNs)]);
    return { path: p, dir: s.isDirectory(), identity, version };
}
function snapshot(dir) {
    const facts = [];
    const visit = (p) => {
        if (facts.length >= 2048)
            throw Error();
        const f = fact(p);
        facts.push(f);
        if (f.dir)
            for (const n of readdirSync(p).sort())
                visit(join(p, n));
    };
    try {
        visit(dir);
        return facts;
    }
    catch {
        return null;
    }
}
function sameFact(a, b) { return a.path === b.path && a.dir === b.dir && a.version === b.version; }
function retryResidual(dir, original) {
    const now = snapshot(dir);
    if (!original || !now || original.length !== now.length || original.some((f, i) => !sameFact(f, now[i]))) {
        warn('临时源残留已变化或无法确认，已保留，不再自动删除。');
        return;
    }
    const dirs = new Map(original.filter(f => f.dir).map(f => [f.path, f]));
    function verifyParents(path) {
        for (let p = dirname(path); dirs.has(p);) {
            const before = dirs.get(p), cur = fact(p);
            if (!cur.dir || cur.identity !== before.identity)
                throw Error('临时源目录已变化');
            const parent = dirname(p);
            if (parent === p)
                break;
            p = parent;
        }
    }
    try {
        // Unlike the initial release, never recursively enumerate or delete a new
        // object on retry. Check each original path and its ancestors immediately
        // before touching it. A concurrently added name prevents rmdir.
        for (const f of [...original].reverse()) {
            verifyParents(f.path);
            const cur = fact(f.path);
            if (f.dir) {
                if (!cur.dir || cur.identity !== f.identity)
                    throw Error('临时源目录已变化');
                rmdirSync(f.path);
            }
            else {
                if (!sameFact(f, cur))
                    throw Error('临时源文件已变化');
                rmSync(f.path, { force: true });
            }
        }
    }
    catch {
        warn('临时源残留未能安全清除，已停止自动重试。');
    }
}
function drop(dir) {
    releaseSourceLock(dir);
    if (residual.has(dir)) {
        const old = residual.get(dir) ?? null;
        retryResidual(dir, old);
        pending.delete(dir);
        residual.delete(dir);
        return;
    }
    const original = snapshot(dir);
    try {
        rmSync(dir, { recursive: true, force: true });
    }
    catch {
        warn('临时源目录未清理完；本进程退出前只重试未变化的残留。');
        residual.set(dir, original);
        return;
    }
    pending.delete(dir);
}
/** 正常收尾：只删本次登记的那一个独占源目录，不动单元根里别的东西。 */
export function releaseSource(dir) {
    if (keepSource) {
        // 源目录保留，但占位锁必须释放——否则下载完成后锁残留，清理永久拒绝。
        releaseSourceLock(dir);
        pending.delete(dir);
        residual.delete(dir);
        return;
    }
    drop(dir);
}
/** 退出 / 中断兜底：抛错、process.exit(1)、SIGINT、SIGTERM 都会走到。 */
export function cleanupAllSources() {
    for (const dir of [...pending])
        drop(dir);
    // keep-source 的源目录不在 pending 里（trackSource 不登记），但它的占位锁也要释放；
    // 只解锁不删目录——"保留源"是用户的选择，不能因为退出钩子改成删除。
    for (const dir of [...sourceLocks.keys()])
        releaseSourceLock(dir);
}
export function installSourceCleanup(proc = process) {
    // 按 proc 去重：同一进程只装一次，但判据可以注入多个假 process 分别验钩子。
    if (installedProcs.has(proc))
        return;
    installedProcs.add(proc);
    proc.once('exit', cleanupAllSources);
    proc.once('SIGINT', () => { cleanupAllSources(); proc.exit(130); });
    proc.once('SIGTERM', () => { cleanupAllSources(); proc.exit(143); });
}
