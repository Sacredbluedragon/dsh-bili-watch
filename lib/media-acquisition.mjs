import { chooseSource, selectedCid, sourceEvidence } from './frame-source.mjs';
import { videoshotEligible } from './peek-observation.mjs';
const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {};
const hash = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v) ? v : null;
function retainedHash(ports, path, state, externalReceipt, target) {
    if (!state?.regular)
        return null;
    if (externalReceipt !== undefined) {
        const files = obj(externalReceipt).files;
        return Array.isArray(files) && files.at(-1) === ports.basename(path) ? sourceEvidence(externalReceipt, target) : null;
    }
    try {
        const rec = obj(ports.readLedger(path));
        return rec.bytes === state.size ? hash(rec.sha256) : null;
    }
    catch {
        return null;
    }
}
async function withSourceLock(ports, path, operation) {
    const deadline = ports.now() + 120_000;
    let retries = 0;
    let release;
    while (!(release = ports.trySourceLock(path, false))) {
        const disposing = ports.disposing(path);
        if (ports.now() >= deadline || (!disposing && retries++ >= 3))
            break;
        await ports.sleep(500);
    }
    if (!release)
        throw Error('同分 P 有另一个实例正在处理源视频，等不到结果');
    try {
        return await operation();
    }
    finally {
        release();
    }
}
/** Batch lock is already held. The P lock protects shared-source choice, not
 * decoding. Private snapshots survive source changes independently. */
export async function acquireSelectedMedia(req, ports) {
    const { target, retained, snapshot, fresh, externalReceipt } = req;
    if (selectedCid(target.cid) === null)
        throw Error('无法核实本分集的 CID');
    const external = externalReceipt !== undefined;
    const fetchSelected = async () => {
        await ports.downloadSelected(target, snapshot);
        return await ports.digest(snapshot);
    };
    const chooseLocked = async () => {
        const state = ports.inspect(retained);
        let selectedHashes = [];
        let ownedHash = null;
        if (state?.regular && !fresh) {
            const stamps = external ? [externalReceipt] : ports.selectedReceipts(target);
            selectedHashes = stamps.map(m => sourceEvidence(m, target)).filter((v) => v !== null);
            if (selectedHashes.length)
                ownedHash = retainedHash(ports, retained, state, externalReceipt, target);
        }
        const choice = chooseSource({ present: state !== null, fresh, ownedHash, selectedHashes });
        if (choice === 'publish') {
            const actual = await fetchSelected();
            ports.copyExclusive(snapshot, retained);
            if (!external)
                try {
                    ports.bindPublished(retained, ports.inspect(snapshot).size, actual);
                }
                catch { }
            return { hash: actual, retained: true, disposition: 'published' };
        }
        if (choice === 'snapshot') {
            ports.copyExclusive(retained, snapshot);
            const actual = await ports.digest(snapshot);
            if (actual === ownedHash)
                return { hash: actual, retained: true, disposition: 'snapshot' };
            ports.removeOwnSnapshot(snapshot);
        }
        return null;
    };
    const result = external ? await chooseLocked() : await withSourceLock(ports, retained, chooseLocked);
    return result ?? { hash: await fetchSelected(), retained: false, disposition: 'private' };
}
/** A warm frame batch can be valid even when its former MP4 is absent, stale,
 * unknown or locked. Only the frames command asks for this optional path. */
export async function retainedVideoPath(ports, target, path, receipt, external) {
    const wanted = sourceEvidence(receipt, target);
    if (!wanted)
        return null;
    let release = null;
    try {
        const matches = (st) => retainedHash(ports, path, st, external ? receipt : undefined, target) === wanted;
        if (!matches(ports.inspect(path)))
            return null;
        if (!external) {
            release = ports.trySourceLock(path, true);
            if (!release)
                return null;
        }
        const before = ports.inspect(path);
        if (!before || !matches(before) || await ports.digest(path) !== wanted)
            return null;
        const after = ports.inspect(path);
        if (!after?.regular || before.size !== after.size || before.mtimeMs !== after.mtimeMs ||
            before.ctimeMs !== after.ctimeMs || before.ino !== after.ino || before.dev !== after.dev)
            return null;
        return path;
    }
    catch {
        return null;
    }
    finally {
        if (release)
            release();
    }
}
export async function acquirePeek(target, ports) {
    if (videoshotEligible(target)) {
        try {
            const observations = await ports.preview();
            if (observations.length)
                return { source: 'videoshot', sourceHash: null, observations };
        }
        catch (e) {
            ports.previewFailed(e);
        }
    }
    const r = await ports.selected();
    return { source: 'mp4', sourceHash: r.hash, observations: r.observations };
}
