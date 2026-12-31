// Explicit BV transcription owns the journey; automatic text has a separate cascade.
import { readFileSync, lstatSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileIdentity, recordBoundArtifacts } from './artifact-ledger.mjs';
import { writeJsonAtomic } from './config.mjs';
import { sha256OfBytes } from './artifact-bytes.mjs';
export const SPEECH_BOOK = 'speech-ledger.json';
function receiptAt(dir) {
    try {
        const path = join(dir, SPEECH_BOOK);
        if (!lstatSync(path).isFile())
            return null;
        const m = JSON.parse(readFileSync(path, 'utf8'));
        return m?.ledgerVersion === 2 && Array.isArray(m.files) && Array.isArray(m.boundFiles) ? m : null;
    }
    catch {
        return null;
    }
}
export function speechMember(leaf, bv, part) {
    const m = /^speech-(BV[0-9A-Za-z]{10})-(p[1-9]\d*)-\d+-[a-zA-Z0-9_-]+-(?:[0-9a-f]{8}|noscript)\.(?:json|zero\.wav)$/.exec(leaf);
    return !!m && m[1] === bv && m[2] === part;
}
export function sameSpeechBinding(meta, dir, name, bytes, sha) {
    return meta?.ledgerVersion === 2 && Array.isArray(meta.files) && Array.isArray(meta.boundFiles) &&
        meta.files.some(r => r?.name === name) && meta.boundFiles.some(r => r?.name === name && r.dir === dir && r.bytes === bytes && r.sha256 === sha);
}
// Separate filename matters on rollback: old v2 meta readers trust files by name if boundFiles is missing.
export function publishedSpeechMember(dir, name, bv, part) {
    const meta = receiptAt(dir);
    if (!meta)
        return false;
    if (name === SPEECH_BOOK)
        return meta.boundFiles?.some(r => typeof r?.name === 'string' && speechMember(r.name, bv, part) && r.dir === dir &&
            typeof r.bytes === 'number' && typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/.test(r.sha256) && meta.files?.some(f => f?.name === r.name)) === true;
    if (!speechMember(name, bv, part))
        return false;
    try {
        const file = join(dir, name);
        if (!lstatSync(file).isFile())
            return false;
        const id = fileIdentity(file);
        return sameSpeechBinding(meta, dir, name, id.bytes, id.sha256);
    }
    catch {
        return false;
    }
}
export function readSpeechFile(file, end) {
    try {
        const dir = dirname(file);
        if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile())
            return null;
        const bytes = readFileSync(file), g = JSON.parse(bytes.toString('utf8'));
        if (g?.key !== basename(file) || typeof g.body !== 'string')
            return null;
        const text = completeBody(g.body, end);
        if (!text)
            return null;
        const bound = sameSpeechBinding(receiptAt(dir), dir, basename(file), bytes.length, sha256OfBytes(bytes));
        return cachedSpeech(text, bound ? g.cues : undefined);
    }
    catch {
        return null;
    }
}
export function prepareSpeechDir(dir) {
    if (!existsSync(dir))
        mkdirSync(dir, { recursive: true });
    if (!lstatSync(dir).isDirectory())
        throw Error('转写缓存目录不是普通目录');
}
export function bindSpeechFile(file) {
    try {
        const dir = dirname(file), name = basename(file), meta = join(dir, SPEECH_BOOK);
        if (existsSync(meta) && !receiptAt(dir))
            return false; // never overwrite foreign/damaged evidence
        const id = fileIdentity(file);
        recordBoundArtifacts(dir, [{ name, ...id }], {
            readMeta: () => readFileSync(meta, 'utf8'), publishMeta: data => writeJsonAtomic(meta, JSON.parse(data))
        });
        return sameSpeechBinding(receiptAt(dir), dir, name, id.bytes, id.sha256);
    }
    catch {
        return false;
    }
}
export async function explicitAsr(io) {
    let selected = null, old = null;
    // No historical root means no eager view request. A historical hit is independent of
    // current engine readiness; legacyTranscript remains the authority on old receipts.
    if (io.hasLegacyRoot()) {
        selected = await io.select();
        old = await io.legacy(selected);
    }
    if (!old && !io.ready())
        return { kind: 'unavailable', why: io.notReadyWhy() };
    io.announce();
    const r = old || await io.transcribe(selected);
    if (old)
        io.reusedLegacy();
    if (!r.ok)
        return { kind: 'failed', why: r.why };
    return { kind: 'body', text: r.text, warning: r.verify?.suspect ? r.verify.reasons : null };
}
// Shared by automatic text and explicit ASR, under the existing per-page lock.
// A verified current body outranks its optional sidecar, not vice versa.
function isCue(c) {
    if (!c || typeof c !== 'object')
        return false;
    const q = c;
    return typeof q.content === 'string' && !!q.content.trim() &&
        typeof q.from === 'number' && Number.isFinite(q.from) && q.from >= 0 &&
        typeof q.to === 'number' && Number.isFinite(q.to) && q.to >= q.from;
}
export function completeBody(raw, end) {
    const t = raw.trim();
    if (!t || !t.endsWith(end))
        return null;
    return t.slice(0, -end.length).trim() || null;
}
export function cachedSpeech(clean, sidecar) {
    const cues = Array.isArray(sidecar) && sidecar.length > 0 && sidecar.every(isCue) &&
        sidecar.every((c, i) => i === 0 || c.from >= sidecar[i - 1].from) &&
        sidecar.map(c => c.content.trim()).join('') === clean ? sidecar : undefined;
    return { ok: true, text: clean, chars: clean.length, cached: true, ...(cues ? { cues } : {}), noCues: !cues };
}
// Model verification remains the same existing authority. Preserve the legacy fallback
// to the worker's complete text when stdout is unavailable.
export function publishableSpeech(text, verify) {
    return !!text && !verify?.suspect;
}
export function deliverExplicitAsr(bv, p, opts, r, io) {
    if (r.kind === 'unavailable') {
        io.fail();
        io.error(`✗ ${r.why}`);
        io.log('  跑 node scripts/fetch-deps.mjs asr 装环境，或用 text 走字幕/OCR 降级');
        return;
    }
    if (r.kind === 'failed') {
        io.log(`\n✗ ${r.why}`);
        io.fail();
        return;
    }
    io.printText(r.text, opts, bv, 'asr', p);
    if (r.warning) {
        io.log(`\n⚠ 转写可信度存疑：${r.warning.join('；')}`);
        io.log('  可能是 ASR 在没人声时填的模板句，别当台词用；要确认先抽帧看画面或跑 OCR。');
    }
}
