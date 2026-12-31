import { makeLocks, framesDir, cacheDir, ensureDir, readdirSync, framesBatchComplete, readManifest, waitManifest, mkdtempSync, join, ffExec, listJpgs, ledgerFilesOf, lstatSync, unprovenOverwrites, rmSync, renameSync, copyFileSync, fsConstants, writeJsonAtomic } from './nonbv-io.mjs';
import { sameLocalSource } from './nonbv-types.mjs';
import { localSourceVersion } from './nonbv-source.mjs';
import { frameMembers, countAccepted } from './frame-members.mjs';
import { resolveStep } from './frame-sampling.mjs';
export async function grabFramesLocal(rt, source, mp4, tag, dur, { step = 0, ffmpeg = '', outDir = '', fresh = false, onFrames } = {}) {
    const local = source === 'local';
    const localFrameLocks = makeLocks({ ttlMs: () => Math.max(rt.lockTtlMs(), rt.ffTimeoutMs() + rt.ocrTimeoutMs + 120_000), sleep: rt.sleep });
    const useStep = resolveStep(step, dur, source);
    // local 的 -v2 与旧版裸写目录隔离。通用 URL 保留调用方传入的落点。
    const dir = outDir || framesDir(cacheDir(), `${tag}-${useStep}s-v2`);
    ensureDir(dir);
    const members = frameMembers('local', { tag, flags: '' });
    const isMember = (name) => members.accept(name);
    const batchJpgs = () => readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && isMember(e.name)).map((e) => e.name);
    const cachedResult = (m) => {
        if (!m?.ok || m.step !== useStep)
            return null;
        const names = batchJpgs();
        if (!framesBatchComplete(m, names, null, members.accept))
            return null;
        if (!local)
            return { dir, frames: countAccepted(m, names, isMember), cached: true };
        const files = m.files;
        if (!Array.isArray(files) || !files.length || new Set(files).size !== files.length
            || !files.every((name) => typeof name === 'string' && isMember(name))
            || !sameLocalSource(m, localSourceVersion(mp4)))
            return null;
        return { dir, frames: files.length, files: files, cached: true };
    };
    // 通用 URL 下载文件的 mtime 每次变化，仍按原 manifest 语义复用。
    if (!local && !fresh) {
        const hit = cachedResult(readManifest(dir));
        if (hit)
            return hit;
    }
    let lock = await (local ? localFrameLocks.tryLock(dir) : rt.tryLock(dir, '.lock', { preserveUnreadable: true }));
    if (!lock && local) {
        // 等到能持锁后再读清单或重抽。强刷从不把等待前的清单当本次结果。
        for (let i = 0; !lock && i < 60; i++) {
            await rt.sleep(1000);
            lock = localFrameLocks.tryLockSync(dir);
        }
    }
    if (!lock && !local && !fresh) {
        const m = await waitManifest(dir, (mm) => Boolean(cachedResult(mm)), { tries: 60, sleep: rt.sleep });
        if (m) {
            const hit = cachedResult(m);
            if (hit)
                return hit;
        }
    }
    if (!lock)
        throw new Error('同目录有另一个实例在抽帧，等不到结果');
    const finish = async (result) => {
        if (onFrames)
            await onFrames(result);
        return result;
    };
    let tmp;
    try {
        const m0 = readManifest(dir);
        const hit = fresh ? null : cachedResult(m0);
        if (hit)
            return await finish(hit);
        const bin = rt.findFfmpeg(ffmpeg);
        if (!bin)
            throw new Error('找不到 ffmpeg：' + rt.ffmpegHint);
        tmp = mkdtempSync(join(dir, '.grab-tmp-'));
        const pattern = join(tmp, `${tag}-%02d.jpg`);
        const sourceAtStart = local ? localSourceVersion(mp4) : null;
        // Cap newly decoded generic frames, not a previously published batch. One extra
        // frame distinguishes exactly-at-limit from an oversized stream without trusting duration.
        const max = local ? null : rt.tuning().maxFrames;
        const stop = max === null ? [] : ['-frames:v', String(max + 1)];
        ffExec(bin, ['-y', '-threads', '2', '-i', mp4, '-vf', `fps=1/${useStep}`, ...stop, '-q:v', '2', pattern], rt.ffTimeoutMs());
        const produced = listJpgs(tmp).filter(isMember);
        if (max !== null && produced.length > max)
            throw new Error(`抽帧数超上限（上限 ${max} 帧）：请改大 --step`);
        if (!produced.length)
            throw new Error('抽帧没产出图片（可能源流异常）');
        // 与 BV 等间隔抽帧一样，以暂存目录的实际产物核对正式落点。
        // 逐路径查占位，同时识别大小写别名、目录和符号链接。
        const bound = ledgerFilesOf(dir);
        const existing = produced.filter((name) => {
            const st = lstatSync(join(dir, name), { throwIfNoEntry: false });
            if (st && !st.isFile())
                bound.shaVerified.delete(name);
            return Boolean(st);
        });
        const clashes = unprovenOverwrites(m0, produced, existing, bound);
        if (clashes.length)
            throw new Error(`抽帧位置有无法证明属于本批的文件，已停止、没有覆盖或删除：${clashes.join('、')}。请确认后移走或改名，再重试`);
        const producedSet = new Set(produced);
        const retired = local || fresh
            ? batchJpgs().filter((name) => !producedSet.has(name) && bound.shaVerified.has(name))
            : [];
        // 先撤销旧完整性凭据。替换或清理若中途失败，下一次只能重建这批。
        const manifestPath = join(dir, 'manifest.json');
        rmSync(manifestPath, { force: true });
        const installed = [];
        try {
            for (const name of produced) {
                const from = join(tmp, name);
                const to = join(dir, name);
                if (bound.shaVerified.has(name))
                    renameSync(from, to);
                else
                    copyFileSync(from, to, fsConstants.COPYFILE_EXCL);
                installed.push(name);
            }
            for (const name of retired)
                rmSync(join(dir, name), { force: true });
        }
        finally {
            // 即使只装入一部分，已写入的帧也留下凭证，下一次可以安全续建。
            rt.recordFrameBindings(dir, installed);
        }
        const sourceFields = !local ? {} : sameLocalSource(sourceAtStart, localSourceVersion(mp4))
            ? sourceAtStart : { srcUnstable: true };
        const result = { dir, frames: produced.length, files: produced };
        try {
            writeJsonAtomic(manifestPath, {
                ok: true, tag, step: useStep, scene: false, frames: result.frames, files: produced,
                ...sourceFields, at: Date.now(),
            }, 0);
        }
        catch {
            rt.error('部分成功：本次帧可读取，但未保存批次清单；下次会重新抽帧。');
        }
        return await finish(result);
    }
    finally {
        if (tmp) {
            try {
                rmSync(tmp, { recursive: true, force: true });
            }
            catch { }
        }
        rt.unlock(lock);
    }
}
