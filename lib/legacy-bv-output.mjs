/// <reference path="./text-delivery-node.d.ts" />
// Compatibility for 0.4.24's single rename of a plain BV unit. Never rewrite a ledger on read.
import { lstatSync, readFileSync, realpathSync, existsSync } from 'node:fs';
import { join, resolve, basename, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { bvDirCandidates } from './work-unit.mjs';
import { isValidCacheMark } from './cache-mark.mjs';
function physical(path) {
    try {
        return realpathSync.native(path) === resolve(path);
    }
    catch {
        return false;
    }
}
function originalDir(dir, bv) {
    if (typeof bv !== 'string' || !/^BV[0-9a-z]{10}$/i.test(bv) || !basename(dir).startsWith(bv + '_'))
        return null;
    const root = dirname(dir);
    if (!isValidCacheMark(root) || !physical(dir) || !physical(join(dir, 'meta.json')))
        return null;
    const rows = bvDirCandidates(root, bv);
    return rows.length === 1 && resolve(rows[0].path) === resolve(dir) ? resolve(root, bv) : null;
}
const same = (a, b) => !!a && Number.isSafeInteger(a.bytes) && /^[0-9a-f]{64}$/.test(a.sha256) &&
    a.bytes === b?.bytes && a.sha256 === b?.sha256;
// Only a direct default export with BOTH historical receipts. Caller still checks the current bytes.
export function priorExport(dir, name, value) {
    const meta = value;
    if (meta?.ledgerVersion !== 2 || !/^(?:text|asr|ocr|sub)(?:-p[1-9]\d*)?(?:\.wrapped\.txt|\.txt|\.json)$/.test(name))
        return null;
    try {
        if (!physical(join(dir, name)) || !lstatSync(join(dir, name)).isFile())
            return null;
    }
    catch {
        return null;
    }
    const old = originalDir(dir, meta.bv);
    if (!old || !Array.isArray(meta.files) || !Array.isArray(meta.boundFiles))
        return null;
    const bounds = meta.boundFiles.filter(b => b?.name === name);
    const rec = meta.writes?.[join(old, name)], b = bounds[0];
    if (bounds.length !== 1 || !b || b.dir !== old || !same(b, rec) ||
        !meta.files.some(f => f?.name === name && f.bytes === b.bytes))
        return null;
    return rec ?? null;
}
// Read only: old ASR lived in a shared asr/ tree. Its key includes BV, part, cid, model and
// script identity. Additionally corroborate the raw text against a ledger-backed export. No
// permission to modify the old ASR, cues, source movie, or legacy root is implied.
export function legacyTranscript({ roots, active, bv, part, cid, tag }) {
    try {
        if (!/^BV[a-z0-9]{10}$/i.test(bv) || !Number.isSafeInteger(part) || part < 1 ||
            !/^\d+$/.test(String(cid)) || !/^[a-f0-9]{8}$/.test(tag))
            return null;
        const key = `${bv}-p${part}-${cid}-small-${tag}.txt`;
        const current = bvDirCandidates(active, bv);
        if (current.length > 1 || current.some(x => existsSync(join(x.path, 'asr', key))))
            return null;
        const matches = [];
        for (const root of new Set(roots.filter(Boolean).map(r => resolve(r)))) {
            if (!isValidCacheMark(root))
                continue;
            const rows = bvDirCandidates(root, bv);
            const raw = join(root, 'asr', key);
            if (!existsSync(raw))
                continue;
            if (rows.length !== 1 || !physical(raw) || !lstatSync(raw).isFile())
                return null;
            const dir = rows[0].path, mp = join(dir, 'meta.json');
            if (!physical(mp))
                return null;
            const meta = JSON.parse(readFileSync(mp, 'utf8'));
            if (meta.bv !== bv || meta.ledgerVersion !== 2)
                return null;
            const source = readFileSync(raw, 'utf8').trim();
            if (!source.endsWith('\n<!--end-->'))
                return null;
            const text = source.slice(0, -'\n<!--end-->'.length).trim();
            if (!text)
                return null;
            const buf = Buffer.from(text), id = { bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
            const ok = ['', 'safe-output'].some(sub => {
                const leaf = 'asr' + (part > 1 ? '-p' + part : '') + '.txt', path = join(dir, sub, leaf);
                const rec = meta.writes?.[path] ?? (!sub && existsSync(path) ? priorExport(dir, leaf, meta) : null);
                return same(id, rec) && physical(path) && buf.equals(readFileSync(path));
            });
            if (!ok)
                return null;
            matches.push(text);
        }
        return matches.length === 1 ? { ok: true, text: matches[0], chars: matches[0].length, cached: true, noCues: true } : null;
    }
    catch {
        return null;
    }
}
