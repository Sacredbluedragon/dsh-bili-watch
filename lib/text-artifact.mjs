/// <reference path="./text-delivery-node.d.ts" />
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { ownsWrite } from './artifact-ledger.mjs';
import { sha256OfBytes } from './artifact-bytes.mjs';
function errorCode(e) { return e && typeof e === 'object' && 'code' in e ? e.code : undefined; }
function existing(path) {
    try {
        return lstatSync(path, { bigint: true });
    }
    catch (e) {
        if (errorCode(e) === 'ENOENT')
            return null;
        throw e;
    }
}
function sameFile(a, b) {
    return a.dev === b.dev && a.ino === b.ino;
}
function identityOf(bytes) { return { bytes: bytes.length, sha256: sha256OfBytes(bytes) }; }
function bytesMatch(a, b) { return a.bytes === b.bytes && a.sha256 === b.sha256; }
// Storage choice only. Callers own the existing export boundary, failure target,
// and batch ledger policy. A default artefact never inherits another file's authority.
export function writeTextArtifact(req) {
    const { target, body, defaultDerived, credDir } = req;
    let path = target;
    if (defaultDerived) {
        if (!credDir)
            throw new Error('默认产物缺少所属工作单元');
        const mayUse = (p) => !existing(p) || (existsSync(p) && ownsWrite(credDir, p));
        if (!mayUse(target)) {
            const safeDir = join(credDir, 'safe-output');
            path = join(safeDir, basename(target));
            for (let n = 2; !mayUse(path); n++)
                path = join(safeDir, String(n), basename(target));
        }
    }
    mkdirSync(dirname(path), { recursive: true });
    const previous = existing(path);
    if (previous && (!previous.isFile() || previous.isSymbolicLink()))
        throw new Error('输出目标不是普通文件');
    const oldIdentity = previous ? identityOf(readFileSync(path)) : null;
    if (defaultDerived && previous && (!credDir || !ownsWrite(credDir, path)))
        throw new Error('输出目标归属已改变');
    const tmp = path + '.' + randomUUID() + '.tmp';
    const bytes = Buffer.from(body, 'utf8');
    const identity = identityOf(bytes);
    let fd;
    let owned;
    try {
        fd = openSync(tmp, 'wx');
        owned = lstatSync(tmp, { bigint: true });
        for (let offset = 0; offset < bytes.length;) {
            const n = writeSync(fd, bytes, offset, bytes.length - offset);
            if (n <= 0)
                throw new Error('正文写入未完成');
            offset += n;
        }
        closeSync(fd);
        fd = undefined;
        if (!sameFile(owned, lstatSync(tmp, { bigint: true })) || !bytesMatch(identity, identityOf(readFileSync(tmp))))
            throw new Error('正文暂存身份不一致');
        const current = existing(path);
        if (previous ? !current || !sameFile(previous, current) || !oldIdentity || !bytesMatch(oldIdentity, identityOf(readFileSync(path))) : !!current) {
            throw new Error('输出目标在写入期间已改变');
        }
        // Same-directory atomic publication. Do not use an overwrite fallback on error.
        renameSync(tmp, path);
        return { path, diverted: path !== target, identity };
    }
    finally {
        if (fd !== undefined)
            try {
                closeSync(fd);
            }
            catch { }
        if (owned)
            try {
                if (sameFile(owned, lstatSync(tmp, { bigint: true })))
                    unlinkSync(tmp);
            }
            catch { }
    }
}
