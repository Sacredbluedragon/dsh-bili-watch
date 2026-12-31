import { join, basename, ensureDir, existsSync, readManifest, listJpgs, ledgerFilesOf, unprovenOverwrites, statSync, lstatSync, mkdtempSync, readdirSync, rmSync, copyFileSync, renameSync, fsConstants, ffExec, waitManifest } from './nonbv-io.mjs';
import { frameMembers } from './frame-members.mjs';
import { frameView } from './frame-view.mjs';
import { parseAtTimes, resolveStep } from './frame-sampling.mjs';
import { batchProof, selectedCid } from './frame-source.mjs';
import { peekNames, peekSlots } from './peek-observation.mjs';
import { acquirePeek, acquireSelectedMedia, retainedVideoPath } from './media-acquisition.mjs';
import { messageOf } from './nonbv-types.mjs';
const record = (x) => x !== null && typeof x === 'object' ? x : {};
const receipt = (dir) => readManifest(dir);
const hasLock = (dir) => existsSync(join(dir, '.lock'));
const hashAt = (rt, dir, file) => rt.hashesOf(dir, [file])[0];
function matches(rt, dir, name, hash) {
    try {
        return Boolean(lstatSync(join(dir, name), { throwIfNoEntry: false })?.isFile() && hashAt(rt, dir, name) === hash);
    }
    catch {
        return false;
    }
}
// Preserve receipt order. Missing or unproved bytes are not reading candidates.
export function verifiedMembers(rt, dir, entries) {
    const files = [];
    for (const [name, hash] of entries)
        if (hash && matches(rt, dir, name, hash))
            files.push(name);
    return files;
}
// Shared transaction ordering: warm read, wait for a compatible published receipt,
// reread while holding the writer lease, then execute with an exclusive lifetime.
async function transaction(rt, dir, fresh, external, tries, hit, execute, beforeLock, waitFresh, why, preserveStale = false) {
    ensureDir(dir);
    const initial = receipt(dir);
    if (!fresh && !hasLock(dir)) {
        const result = hit(initial);
        if (result)
            return result;
    }
    beforeLock();
    const lock = external ? await rt.tryLock(dir) : await rt.tryLock(dir, '.lock', { processLifetime: true, ...(preserveStale ? { preserveStale: true } : {}) });
    if (!lock) {
        let result = null;
        await waitManifest(dir, m => !hasLock(dir) && (!waitFresh || !fresh || Boolean(m?.at && m.at !== initial?.at)) && Boolean(result = hit(m)), { tries, sleep: rt.sleep });
        if (result)
            return result;
        throw Error(why);
    }
    try {
        const m = receipt(dir);
        if (!fresh) {
            const result = hit(m);
            if (result)
                return result;
        }
        return await execute(m);
    }
    finally {
        rt.unlock(lock);
    }
}
const conflictMessage = (names) => '抽帧位置有无法证明属于本批的文件，已停止、没有覆盖或删除：' + names.join('、') + '。请确认后移走或改名，再重试';
function assertDestinations(dir, m, names) {
    const bound = ledgerFilesOf(dir);
    const clashes = unprovenOverwrites(m, names, names.filter(name => Boolean(lstatSync(join(dir, name), { throwIfNoEntry: false }))), bound);
    if (clashes.length)
        throw Error(conflictMessage(clashes));
    return bound.shaVerified;
}
// Publication is one lock-held operation, including the caller's receipt check.
// Back up precisely the destinations already in the write/retire plan and the
// two protocol files. No change takes place until every backup has been read
// back. This is rollback for ordinary IO errors, not a crash recovery journal.
function publish(rt, dir, stage, m, names, retire, finish) {
    const bound = assertDestinations(dir, m, names);
    const protocol = ['manifest.json', 'meta.json'];
    const affected = [...new Set([...names, ...retire, ...protocol])];
    const backup = mkdtempSync(join(dir, '.publish-backup-'));
    const prior = new Map(), changed = new Set();
    let keepBackup = false;
    try {
        for (const name of affected) {
            if (basename(name) !== name || name === '.' || name === '..' || name === '.lock')
                throw Error('无法安全备份出版成员：' + name);
            const path = join(dir, name), st = lstatSync(path, { throwIfNoEntry: false });
            if (!st) {
                prior.set(name, null);
                continue;
            }
            if (!st.isFile())
                throw Error('无法安全备份非普通文件：' + name);
            const hash = hashAt(rt, dir, name);
            if (!hash)
                throw Error('无法核对旧产物：' + name);
            copyFileSync(path, join(backup, name), fsConstants.COPYFILE_EXCL);
            if (!matches(rt, backup, name, hash) || !matches(rt, dir, name, hash))
                throw Error('旧产物已变化，停止发布：' + name);
            prior.set(name, hash);
        }
        try {
            changed.add('manifest.json');
            rmSync(join(dir, 'manifest.json'), { force: true });
            for (const name of retire) {
                changed.add(name);
                rmSync(join(dir, name), { force: true });
            }
            for (const name of names) {
                // Existing owned destinations can be partially changed by a failed copy.
                // A new EXCL destination reported EEXIST belongs to someone else.
                changed.add(name);
                try {
                    copyFileSync(join(stage, name), join(dir, name), bound.has(name) ? 0 : fsConstants.COPYFILE_EXCL);
                }
                catch (e) {
                    if (prior.get(name) === null && e && typeof e === 'object' && 'code' in e && e.code === 'EEXIST')
                        changed.delete(name);
                    throw e;
                }
            }
            changed.add('meta.json');
            rt.recordFrameBindings(dir, names);
            const hashes = rt.hashesOf(dir, names);
            return finish(hashes);
        }
        catch (e) {
            const failed = [];
            // Restore members before the index; exact previous bytes also restore
            // historical timestamps *inside* the receipts and binding digests.
            const ordered = [...changed].filter(name => name !== 'manifest.json' && name !== 'meta.json').concat(protocol.filter(name => changed.has(name)).reverse());
            for (const name of ordered) {
                // A failed member restore cannot become a complete old result. Keep
                // the original manifest backup untouched for explicit recovery.
                if (name === 'manifest.json' && failed.length)
                    continue;
                const hash = prior.get(name), path = join(dir, name);
                try {
                    if (hash === null) {
                        const st = lstatSync(path, { throwIfNoEntry: false });
                        if (st && !st.isFile())
                            throw Error('落点已变成非普通文件');
                        if (st)
                            rmSync(path, { force: true });
                        if (lstatSync(path, { throwIfNoEntry: false }))
                            throw Error('新产物仍存在');
                    }
                    else if (hash !== undefined && !matches(rt, dir, name, hash)) {
                        if (!matches(rt, backup, name, hash))
                            throw Error('备份已变化');
                        const st = lstatSync(path, { throwIfNoEntry: false });
                        if (st && !st.isFile())
                            throw Error('落点已变成非普通文件');
                        renameSync(join(backup, name), path);
                        if (!matches(rt, dir, name, hash))
                            throw Error('回滚字节不一致');
                    }
                }
                catch (err) {
                    failed.push(name + ': ' + messageOf(err));
                }
            }
            if (failed.length) {
                keepBackup = true;
                // Do not advertise a complete batch after incomplete restoration.
                try {
                    rmSync(join(dir, 'manifest.json'), { force: true });
                }
                catch (err) {
                    failed.push('撤销不完整回执失败：' + messageOf(err));
                }
                throw Error('发布失败且无法完整恢复旧批次；没有确认成功，请先核对残件再重试，备份保留在 ' + backup + '：' + failed.join('；') + '；原错误：' + messageOf(e));
            }
            throw Error('发布失败，已恢复原批次字节与回执（可重试）：' + messageOf(e));
        }
    }
    finally {
        if (!keepBackup)
            rmSync(backup, { recursive: true, force: true });
    }
}
function sourceRequest(rt, bv, v, path, snapshot, fresh, external) {
    return acquireSelectedMedia({ target: { bv, p: v.p, cid: v.cid, aid: v.aid }, retained: path, snapshot, fresh, ...(external === undefined ? {} : { externalReceipt: external }) }, rt.source);
}
export async function retainedFrameVideo(rt, bv, r, outDir) {
    return retainedVideoPath(rt.source, { bv, p: r.view.p, cid: r.view.cid, aid: r.view.aid }, outDir ? join(r.dir, bv + '.mp4') : rt.sourceMp4(rt.videoDir(bv), r.view.p), r.batchManifest, Boolean(outDir));
}
export function readPeek(rt, dir, m, target, cached) {
    const items = peekSlots(m, target);
    const legacy = items.some(x => x.hash === null) ? ledgerFilesOf(dir).shaVerified : null;
    const slots = [];
    for (const item of items) {
        try {
            const st = lstatSync(join(dir, item.file), { throwIfNoEntry: false });
            if (!st?.isFile() || !st.size)
                continue;
            const hash = hashAt(rt, dir, item.file);
            if (!hash || (item.hash === null ? !legacy?.has(item.file) : hash !== item.hash))
                continue;
            slots.push({ ...item, hash });
        }
        catch { }
    }
    return slots.length ? { dir, cached, source: m?.source || (m?.pcts ? 'mp4' : 'unknown'), slots } : null;
}
export function videoShotPlan(raw) {
    const p = record(raw), d = record(p.data);
    if (p.code !== 0)
        throw Error('videoshot code=' + p.code);
    const image = d.image, index = d.index;
    if (!Array.isArray(image) || !image.length || !Array.isArray(index) || !index.length)
        throw Error('videoshot 没给 image/index');
    const usable = index.length - 1, n = Math.min(5, usable);
    if (n < 3)
        throw Error('index 只有 ' + index.length + ' 个时间点，太少');
    const cols = Number(d.img_x_len) || 10, rows = Number(d.img_y_len) || 10, w = Number(d.img_x_size) || 480, h = Number(d.img_y_size) || 270;
    return Array.from({ length: n }, (_, i) => {
        const k = Math.floor((usable - 1) * i / (n - 1)), sheet = Math.floor(k / (cols * rows)), inside = k % (cols * rows), url = image[sheet], second = index[k + 1];
        if (typeof url !== 'string' || !url)
            throw Error('该时间点没有对应拼版图');
        if (typeof second !== 'number' || !Number.isFinite(second) || second < 0)
            throw Error('videoshot 时间不可核实');
        return { file: peekNames[i], second, sheet, url: url.startsWith('//') ? 'https:' + url : url, crop: 'crop=' + w + ':' + h + ':' + (inside % cols * w) + ':' + (Math.floor(inside / cols) * h) };
    });
}
export async function peekFrames(rt, bv, v, { ffmpeg, fresh = false } = {}) {
    const page = v.p ?? 1, target = { bv, p: page, cid: v.cid, pages: v.pages }, dir = rt.tagDir(rt.videoDir(bv), page, 'peek');
    return transaction(rt, dir, fresh, false, 30, m => readPeek(rt, dir, m, target, true), async (m) => {
        assertDestinations(dir, m, [...peekNames]);
        const bin = rt.findFfmpeg(ffmpeg);
        if (!bin || !v.cid)
            throw Error('无法核实本分集画面：缺少 cid 或可用 ffmpeg');
        const stage = mkdtempSync(join(rt.tmpdir(), 'bili-peek-'));
        try {
            const { source, sourceHash, observations } = await acquirePeek(target, {
                preview: async () => {
                    const out = [];
                    const archive = join(stage, 'sheet');
                    ensureDir(archive);
                    for (const shot of videoShotPlan(await rt.videoShot(bv))) {
                        const sheet = join(archive, '_sheet-' + shot.sheet + '.jpg'), path = join(archive, shot.file);
                        if (!existsSync(sheet))
                            await rt.download(shot.url, sheet);
                        ffExec(bin, ['-y', '-threads', '1', '-i', sheet, '-vf', shot.crop, '-frames:v', '1', '-q:v', '3', path], rt.ffTimeoutMs());
                        if (!existsSync(path))
                            throw Error('裁帧失败：' + shot.file);
                        out.push({ file: shot.file, path, second: shot.second });
                    }
                    for (const o of out) {
                        copyFileSync(o.path, join(stage, o.file), fsConstants.COPYFILE_EXCL);
                        o.path = join(stage, o.file);
                    }
                    return out;
                },
                previewFailed: e => rt.track('[track] videoshot 失败，回落抽帧：' + messageOf(e)),
                selected: async () => {
                    const mp4 = join(stage, 'selected.mp4');
                    const { hash } = await sourceRequest(rt, bv, v, rt.sourceMp4(rt.videoDir(bv), page), mp4, fresh);
                    const observations = [];
                    for (const [i, pct] of [0.05, 0.25, 0.45, 0.65, 0.85].entries()) {
                        const second = Math.max(0, Math.floor((v.dur || 60) * pct)), file = peekNames[i], path = join(stage, file);
                        try {
                            ffExec(bin, ['-y', '-threads', '1', '-ss', String(second), '-i', mp4, '-frames:v', '1', '-q:v', '3', path], rt.ffTimeoutMs());
                            if (existsSync(path) && statSync(path).size > 0)
                                observations.push({ file, second, path });
                        }
                        catch (e) {
                            rt.track('[track] ' + file + ' 未取得：' + messageOf(e));
                        }
                    }
                    return { hash, observations };
                }
            });
            if (!observations.length)
                throw Error('本次未取得可归属到所选分集的画面');
            const files = observations.map(o => o.file);
            return publish(rt, dir, stage, m, files, [], hashes => {
                const evidence = Object.fromEntries(observations.map((o, i) => [o.file, { second: o.second, hash: hashes[i] }]));
                const batch = { ok: true, bv, p: page, cid: v.cid, peekVersion: 2, source, sourceHash, frames: files.length, files, observations: evidence, times: observations.map(o => o.second) };
                rt.writeManifest(dir, batch);
                const result = readPeek(rt, dir, receipt(dir), target, false);
                if (!result)
                    throw Error('无法核对写出的画面');
                return result;
            });
        }
        finally {
            rmSync(stage, { recursive: true, force: true });
        }
    }, () => { }, false, '同目录有另一个实例正在抽帧，等不到可归属到本分集的结果');
}
function sampleEvenly(pts, n) {
    if (n <= 1 || pts.length <= 1)
        return pts.slice(0, 1);
    return Array.from({ length: Math.min(n, pts.length) }, (_, i) => pts[Math.round(i * (pts.length - 1) / (Math.min(n, pts.length) - 1))]);
}
function scenePoints(rt, mp4, v, step, bin) {
    const target = Math.max(3, Math.ceil(v.dur / step));
    let points = [], threshold = 0;
    for (const th of [0.3, 0.15, 0.08]) {
        const s = rt.sceneTimes(mp4, th, bin, { onFallback: why => rt.track('[track] ⚠ HSV 网格分失败，回落 scdet：' + why) });
        if (!s.ok)
            rt.track('[track] ⚠ 场景检测失败：' + s.why + '（阈值 ' + th + ' 这轮按零切点处理，可能退化为等间隔抽帧）');
        if (s.times.length > points.length) {
            threshold = th;
            points = sampleEvenly(s.times, target);
        }
        if (s.times.length >= target)
            break;
    }
    if (!points.length)
        throw Error('scene 检测没找到任何变化点（试试去掉 --scene 走等间隔）');
    return { points, threshold };
}
export async function grabFrames(rt, bv, { step = 0, outDir, ffmpeg, fresh = false, p: page = 1, scene = false, at = '', selectedView = null, preserveForeignBatchLock = false } = {}) {
    const max = rt.maxFrames(), v = selectedView || await rt.viewOf(bv, page);
    if (selectedCid(v.cid) === null || (selectedView && outDir))
        throw Error('无法确认所选分集的 CID 或输出范围');
    const points = at ? parseAtTimes(at, v.dur, step, rt.warn) : null, interval = resolveStep(step, v.dur, 'bv');
    const tag = rt.atDirTag(points) || (scene ? 'scene-' : '') + interval + 's';
    const dir = outDir || rt.tagDir(rt.videoDir(bv), v.p, tag), mp4 = outDir ? join(dir, bv + '.mp4') : rt.sourceMp4(rt.videoDir(bv), v.p);
    const ord = frameMembers('bv', { bv, flags: '' }), reader = points ? frameMembers('at', { times: points, flags: '' }) : ord;
    const planned = points ? reader.planned(points.length) : null, target = { bv, p: v.p, cid: v.cid };
    const hit = (m) => {
        const proof = batchProof(m, target), disk = listJpgs(dir);
        if (!m || !proof || !rt.cacheHit(m, interval, scene, points, disk, null, reader.accept, planned))
            return null;
        const { files, pick } = frameView(reader, m, disk);
        if (files.length !== proof.size || files.some(name => !proof.has(name) || !matches(rt, dir, name, proof.get(name))))
            return null;
        return { dir, view: v, mp4: null, cached: true, frames: files.length, files, pick, batchManifest: m, step: m.step, times: m.times ?? null, fileHashes: files.map(name => proof.get(name)) };
    };
    return transaction(rt, dir, fresh, Boolean(outDir), 60, hit, async (m) => {
        const bin = rt.findFfmpeg(ffmpeg);
        if (!bin)
            throw Error('找不到 ffmpeg：' + rt.ffmpegHint);
        const stage = mkdtempSync(join(dir, '.grab-tmp-'));
        try {
            const decode = join(stage, 'selected.mp4');
            const media = await sourceRequest(rt, bv, v, mp4, decode, fresh, outDir ? m : undefined);
            const selection = scene && !points ? scenePoints(rt, decode, v, interval, bin) : { points: points ?? [], threshold: 0 };
            const expected = points ? planned : scene ? ord.planned(selection.points.length) : null;
            if (expected) {
                assertDestinations(dir, m, expected);
                for (const [i, t] of selection.points.entries())
                    ffExec(bin, ['-y', '-threads', '2', '-ss', String(t), '-i', decode, '-frames:v', '1', '-q:v', '2', join(stage, expected[i])], rt.ffTimeoutMs());
            }
            else {
                ffExec(bin, ['-y', '-threads', '2', '-i', decode, '-vf', 'fps=1/' + interval, '-q:v', '2', join(stage, bv + '-%02d.jpg')], rt.ffTimeoutMs());
            }
            const names = (expected ?? listJpgs(stage).filter(f => ord.accept(f))).filter(f => statPresent(stage, f));
            if (!names.length)
                throw Error('抽帧没产出图片（可能源流异常）');
            const old = ledgerFilesOf(dir).shaVerified;
            // External outputs keep their explicit historical receipt scope, never remove
            // the just-acquired MP4, and never consider unrelated names.
            const retire = fresh ? (outDir ? (Array.isArray(m?.files) ? m.files.filter((f) => typeof f === 'string' && basename(f) === f && f !== basename(mp4)) : []) : readdirSync(dir).filter(f => f !== '.lock' && old.has(f))) : [];
            return publish(rt, dir, stage, m, names, retire.filter(f => !names.includes(f)), hashes => {
                const files = media.retained && outDir ? [...names, basename(mp4)] : names;
                rt.writeManifest(dir, { ok: true, bv, p: v.p, step: interval, scene, sceneTh: scene ? selection.threshold : 0, frames: names.length, files, times: points, cid: v.cid, sourceHash: media.hash, frameHashes: hashes });
                try {
                    rt.appendLedger(dir, files.map(name => ({ name, bytes: statSync(join(dir, name)).size })));
                }
                catch { }
                // appendLedger may refresh metadata; record current bytes after both writes.
                rt.recordFrameBindings(dir, names);
                const batch = receipt(dir), proof = batchProof(batch, target);
                if (!batch || !proof || batch.sourceHash !== media.hash || names.some((name, i) => proof.get(name) !== hashes[i]))
                    throw Error('无法确认写出的帧批次');
                const projected = frameView(reader, batch, names);
                return { dir, view: v, mp4: media.retained ? mp4 : null, frames: projected.files.length, ...projected, batchManifest: batch, step: interval, sceneTh: scene ? selection.threshold : 0, times: points, fileHashes: projected.files.map(name => proof.get(name)) };
            });
        }
        finally {
            rmSync(stage, { recursive: true, force: true });
        }
    }, () => {
        const estimate = points ? points.length : v.dur > 0 ? Math.ceil(v.dur / interval) : 0;
        if (estimate > max)
            throw Error('抽帧数超上限（预计 ' + estimate + ' 帧，上限 ' + max + '）：请改大 --step');
    }, true, '同目录有另一个实例在抽帧，等不到符合本次分集的结果', preserveForeignBatchLock);
}
function statPresent(dir, file) {
    try {
        const s = lstatSync(join(dir, file), { throwIfNoEntry: false });
        return Boolean(s?.isFile() && s.size > 0);
    }
    catch {
        return false;
    }
}
export function findReadableFrame(rt, dir, bin, members, bv) {
    let files = [];
    try {
        if (rt.inside(dir) && !/[\r\n]/.test(dir)) {
            const m = receipt(dir), tag = basename(dir), reader = frameMembers(tag === 'peek' ? 'peek' : tag.startsWith('at-') ? 'at' : 'bv', { bv, ...(m?.times ? { times: m.times } : {}), flags: '' });
            if (Array.isArray(members))
                files = members.filter(n => reader.accept(n) && Boolean(lstatSync(join(dir, n), { throwIfNoEntry: false })?.isFile()));
            else {
                files = readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && reader.accept(e.name, m?.frames)).map(e => e.name).sort();
                if (Array.isArray(m?.files)) {
                    const listed = new Set(m.files);
                    files = files.filter(n => listed.has(n));
                }
            }
        }
    }
    catch { }
    if (bin)
        for (const name of files)
            try {
                const bytes = rt.decode(dir, name, bin);
                if (bytes > 0)
                    return { total: files.length, verified: name, ffmpegMissing: false, pixelBytes: bytes };
            }
            catch { }
    return { total: files.length, verified: null, ffmpegMissing: !bin };
}
export function existingFramesOnDisk(rt, bv, page, opts = {}, bin = '') {
    const empty = { dir: '', count: 0, verified: null, ffmpegMissing: false, consistent: false, manifest: null };
    try {
        const step = Number.isFinite(opts.step) && opts.step > 0 ? opts.step : 0, scene = Boolean(opts.scene);
        const candidates = rt.batchDirs(bv, page).flatMap(dir => {
            const count = listJpgs(dir).length;
            if (!count)
                return [];
            const m = receipt(dir);
            let members;
            if (opts.selectedView) {
                const proof = batchProof(m, { bv, p: page, cid: opts.selectedView.cid });
                if (!proof)
                    return [];
                members = verifiedMembers(rt, dir, proof);
                if (!members.length)
                    return [];
            }
            return [{ dir, count, m, members, consistent: Boolean(m && (!step || Number(m.step) === step) && Boolean(m.scene) === scene) }];
        });
        candidates.sort((a, b) => Number(b.consistent) - Number(a.consistent) || b.count - a.count);
        for (const c of candidates) {
            const r = findReadableFrame(rt, c.dir, bin, c.members, bv);
            if (r.total)
                return { dir: c.dir, count: r.total, verified: r.verified, ffmpegMissing: r.ffmpegMissing, consistent: c.consistent, manifest: c.m };
        }
    }
    catch { }
    return empty;
}
