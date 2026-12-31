// Batch locks first, then shared-source locks. Ownership facts stay read-only.
/// <reference path="./cache-scope-node.d.ts" />
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { BV_PART_RE } from './work-unit.mjs';
import { classifyLock, makeLocks, readLock, SOURCE_CLEAR_LOCK_PURPOSE } from './locks.mjs';
import { entryInsideDedicatedRoot, isOwnBvDir } from './cache-facts.mjs';
const errCode = (e) => e && typeof e === 'object' && 'code' in e ? String(e.code || 'IO') : 'IO';
export function withBvFrameLocks(root, video, name, ttlMs, remove, { wholeVideo = false } = {}) {
    const locks = makeLocks({ ttlMs });
    const held = new Map();
    const retained = (kind, why) => ({ kind, name, why });
    const unreadable = () => retained('unreadable', '无法核对帧批次或共享源的锁，已保留该视频，请重试');
    const acquire = (path, lockName) => {
        if (!entryInsideDedicatedRoot(root, path))
            return unreadable();
        const lock = locks.tryLockSync(path, lockName, {
            existingDir: true, processLifetime: true,
            ...(lockName === '.source.lock' ? { purpose: SOURCE_CLEAR_LOCK_PURPOSE } : {}),
        });
        if (!lock) {
            return classifyLock(readLock(join(path, lockName)), ttlMs).state === 'live'
                ? retained('locked', '帧批次或共享源正在使用，已保留该视频，请等任务结束后再清理')
                : unreadable();
        }
        held.set(lock.f, lock);
        return null;
    };
    const childDirs = (dir, accept = () => true) => readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && accept(entry.name))
        .map((entry) => join(dir, entry.name));
    let parts, batches;
    try {
        const frames = join(video, 'frames');
        let frameStat;
        try {
            frameStat = lstatSync(frames);
        }
        catch (error) {
            if (errCode(error) !== 'ENOENT' && errCode(error) !== 'ENOTDIR')
                throw error;
        }
        parts = frameStat?.isDirectory()
            ? childDirs(frames, (name) => BV_PART_RE.test(name)) : [];
        batches = parts.flatMap((part) => childDirs(part));
    }
    catch {
        return unreadable();
    }
    try {
        // 与 CLI 同序：先锁已有批次，再锁 P 层的共享源。遇忙立即保留，不等待。
        for (const batch of batches) {
            const blocked = acquire(batch, '.lock');
            if (blocked)
                return blocked;
        }
        // 普通清理须复核归属。明确清空视频时由调用方在持锁后核对整个目录的预览清单。
        if (!wholeVideo && parts.length && !isOwnBvDir(video, name)) {
            return retained('design', '清理前无法确认当前文件的归属，已保留该视频');
        }
        for (const part of parts) {
            const blocked = acquire(part, '.source.lock');
            if (blocked)
                return blocked;
        }
        return remove(held);
    }
    finally {
        for (const lock of [...held.values()].reverse())
            locks.unlock(lock);
    }
}
