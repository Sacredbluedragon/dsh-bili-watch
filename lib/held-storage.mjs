/// <reference path="./text-delivery-node.d.ts" />
// Filesystem adapter for R1 delivery only. Existing generic cache writers do
// not inherit new privileges. Bind to the actual adopted root and use ordinary
// directory components; never follow a unit junction or a ledger link.
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { recordBoundArtifacts } from './artifact-ledger.mjs';
import { presentHeld, validHeldPacket } from './held-text.mjs';
import { HELD_DIAGNOSTICS_SUFFIX } from './host-budget.mjs';
import { isValidCacheMark } from './cache-mark.mjs';
import { SPECIAL_ROOT_NAME } from './special-root.mjs';
import { CACHE_MARK } from './consts.mjs';
import { bvDirOf, unitDirForTag } from './work-unit.mjs';
const stat = (p) => lstatSync(p, { bigint: true });
const real = (p) => realpathSync.native(p);
const eqPath = (a, b) => relative(a, b) === '';
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const sha = (b) => createHash('sha256').update(b).digest('hex');
function denied() { throw new Error('持有副本的缓存位置或账本身份未能确认'); }
function absent(p) { try {
    return stat(p);
}
catch (e) {
    if (e && typeof e === 'object' && 'code' in e && e.code === 'ENOENT')
        return null;
    throw e;
} }
function ordinaryDir(p) { const s = stat(p); if (!s.isDirectory() || s.isSymbolicLink() || !eqPath(p, real(p)))
    denied(); return s; }
function ordinaryFile(p) { const s = stat(p); if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1n || !eqPath(p, real(p)))
    denied(); return s; }
export function captureHeldRoot(root) {
    if (typeof root !== 'string' || !root)
        return null;
    try {
        const physical = real(root);
        if (basename(physical).toLowerCase() !== SPECIAL_ROOT_NAME.toLowerCase())
            return null;
        ordinaryFile(join(physical, CACHE_MARK));
        if (!isValidCacheMark(physical))
            return null;
        return { root: resolve(root), physical, identity: ordinaryDir(physical) };
    }
    catch {
        return null;
    }
}
function checkRoot(a) {
    if (!a || !eqPath(a.physical, real(a.root)) || !same(a.identity, ordinaryDir(a.physical)))
        denied();
    ordinaryFile(join(a.physical, CACHE_MARK));
    if (!isValidCacheMark(a.physical))
        denied();
}
export function prepareHeldStorage(anchor, unit, bv) {
    checkRoot(anchor);
    const target = unit?.startsWith('gen-') || unit?.startsWith('local-') ? unitDirForTag(anchor.physical, unit) : bvDirOf(anchor.physical, bv);
    const rel = relative(anchor.physical, target);
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep))
        denied();
    const dirs = [];
    let current = anchor.physical;
    const verify = () => {
        checkRoot(anchor);
        for (const x of dirs)
            if (!same(x.identity, ordinaryDir(x.path)))
                denied();
    };
    for (const part of rel.split(sep)) {
        if (!part || part === '.' || part === '..')
            denied();
        verify();
        current = join(current, part);
        if (!absent(current))
            try {
                mkdirSync(current);
            }
            catch (e) {
                if (!e || typeof e !== 'object' || !('code' in e) || e.code !== 'EEXIST')
                    throw e;
            }
        dirs.push({ path: current, identity: ordinaryDir(current) });
    }
    const dir = current;
    verify();
    const assertChild = (file) => { if (!eqPath(dirnameOf(file), dir))
        denied(); verify(); };
    function dirnameOf(file) { return resolve(file, '..'); }
    function checkedFile(file, fd) {
        assertChild(file);
        const a = ordinaryFile(file), b = fstatSync(fd, { bigint: true });
        if (!b.isFile() || b.nlink !== 1n || !same(a, b))
            denied();
        return b;
    }
    function ownedFile(file, identity) {
        assertChild(file);
        return same(ordinaryFile(file), identity);
    }
    function readChecked(file) {
        assertChild(file);
        const first = ordinaryFile(file);
        const fd = openSync(file, 'r');
        try {
            if (!same(first, checkedFile(file, fd)))
                denied();
            return { body: readFileSync(fd), identity: first };
        }
        finally {
            closeSync(fd);
        }
    }
    const meta = join(dir, 'meta.json');
    if (absent(meta))
        ordinaryFile(meta);
    let prior;
    function readMeta() {
        verify();
        if (!absent(meta)) {
            prior = null;
            const e = Object.assign(new Error('账本尚未建立'), { code: 'ENOENT' });
            throw e;
        }
        const old = readChecked(meta);
        prior = { identity: old.identity, digest: sha(old.body) };
        return old.body.toString('utf8');
    }
    function verifyPrior() {
        verify();
        if (prior === undefined)
            denied();
        if (prior === null) {
            if (absent(meta))
                denied();
            return;
        }
        const now = readChecked(meta);
        if (!same(prior.identity, now.identity) || prior.digest !== sha(now.body))
            denied();
    }
    function publishMeta(text) {
        verifyPrior();
        const tmp = join(dir, 'meta.json.held-' + randomUUID() + '.tmp');
        let fd, identity;
        try {
            fd = openSync(tmp, 'wx');
            identity = checkedFile(tmp, fd);
            writeFileSync(fd, text, 'utf8');
            closeSync(fd);
            fd = undefined;
            if (!ownedFile(tmp, identity))
                denied();
            verifyPrior();
            renameSync(tmp, meta);
            if (!ownedFile(meta, identity))
                denied();
        }
        finally {
            if (fd !== undefined)
                try {
                    closeSync(fd);
                }
                catch { }
            if (identity)
                try {
                    if (ownedFile(tmp, identity))
                        unlinkSync(tmp);
                }
                catch { }
        }
    }
    function confirm(entries) {
        const m = JSON.parse(readChecked(meta).body.toString('utf8'));
        if (m?.ledgerVersion !== 2 || !Array.isArray(m.files) || !Array.isArray(m.boundFiles))
            denied();
        for (const e of entries) {
            if (e.name !== basename(e.name))
                denied();
            const b = m.boundFiles.find(x => x?.name === e.name);
            const data = readChecked(join(dir, e.name)).body;
            if (!m.files.some(x => x?.name === e.name) || !b || typeof b.dir !== 'string' || !eqPath(resolve(b.dir), dir) || b.bytes !== e.bytes || b.sha256 !== e.sha256 || data.length !== e.bytes || sha(data) !== e.sha256)
                denied();
        }
    }
    return { dir, leaseRoot: anchor.physical, verify, checkedFile, ownedFile, readMeta, publishMeta, confirm };
}
// One completed invocation, one source-bound sidecar and optional diagnostics.
// Only the verified ledger publication permits the reply to contain a read path.
export function deliverHeld(anchor, pkt, unit, notices, cap, head) {
    try {
        if (!validHeldPacket(pkt) || (unit && unit !== pkt.bv))
            denied();
        const storage = prepareHeldStorage(anchor, unit, pkt.bv);
        const dir = storage.dir;
        const name = [pkt.source, pkt.bv, 'p' + pkt.part, pkt.form].join('.') + '.' + randomUUID().replace(/-/g, '');
        const target = join(dir, name + '.tool.txt');
        const reply = presentHeld(pkt, target, notices, cap, head);
        if (!reply)
            return { ok: false, text: '回执与路径超过回复预算，无法确认本次可续读。' };
        const products = [[target, pkt.body]];
        if (reply.diagnostics !== null)
            products.push([target + HELD_DIAGNOSTICS_SUFFIX, reply.diagnostics]);
        const owned = [];
        const entries = [];
        let fd;
        try {
            for (const [file, body] of products) {
                storage.verify();
                fd = openSync(file, 'wx');
                const identity = storage.checkedFile(file, fd);
                owned.push({ file, identity });
                const bytes = Buffer.from(body, 'utf8');
                writeFileSync(fd, bytes);
                closeSync(fd);
                fd = undefined;
                entries.push({ name: basename(file), bytes: bytes.length, sha256: sha(bytes), held: true });
            }
            recordBoundArtifacts(dir, entries, storage);
            storage.confirm(entries);
        }
        catch (e) {
            if (fd !== undefined)
                try {
                    closeSync(fd);
                }
                catch { }
            for (const { file, identity } of owned)
                try {
                    if (storage.ownedFile(file, identity))
                        unlinkSync(file);
                }
                catch { }
            throw e;
        }
        return { ok: true, text: reply.text };
    }
    catch {
        return { ok: false, text: '本次正文或诊断未能安全交付，不能确认可续读；请检查缓存位置、目录或账本后重试，未用当前稿或重取结果替代。' };
    }
}
