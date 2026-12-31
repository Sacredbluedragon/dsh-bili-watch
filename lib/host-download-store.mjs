import { join } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { writeJsonAtomic } from './config.mjs';
import { stepsForTarget, updateInstallFails } from './download-action.mjs';
import { sanitizeLogLine } from './diag.mjs';
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
const parse = (file) => { try {
    return record(JSON.parse(readFileSync(file, 'utf8')));
}
catch {
    return null;
} };
export function createDownloadStore(dir) {
    const file = () => join(dir(), '.download-fail.json');
    function readDownloadFails() {
        const raw = parse(file());
        const out = {};
        if (raw)
            for (const [key, value] of Object.entries(raw)) {
                const r = record(value);
                if (r && typeof r.at === 'number' && typeof r.tail === 'string' && typeof r.note === 'string')
                    out[key] = { at: r.at, tail: r.tail, note: r.note };
            }
        return out;
    }
    function readInstallResults() {
        const raw = parse(join(dir(), '.install-result.json')), steps = {};
        for (const [key, value] of Object.entries(record(raw?.steps) ?? {})) {
            const r = record(value);
            if (r)
                steps[key] = { ...r, ...(typeof r.at === 'number' ? { at: r.at } : {}), ...(typeof r.target === 'string' ? { target: r.target } : {}),
                    ...(typeof r.status === 'string' ? { status: r.status } : {}), ...(typeof r.note === 'string' ? { note: r.note } : {}), ...(typeof r.runId === 'string' ? { runId: r.runId } : {}) };
        }
        return { at: Number(raw?.at) || 0, lastTarget: String(raw?.lastTarget || ''), steps };
    }
    function persistInstallFails(target, outText, verdict, steps, ids = stepsForTarget(target)) {
        const tail = String(outText || '').split(/\r?\n/).map(s => s.trimEnd()).filter(s => s.trim()).slice(-8).map(s => sanitizeLogLine(s)).join('\n');
        writeJsonAtomic(file(), updateInstallFails(readDownloadFails(), target, verdict, steps, ids, tail, Date.now(), sanitizeLogLine));
    }
    return { readDownloadFails, readInstallResults, persistInstallFails };
}
export function downloadProgress(dir, opts = {}) {
    const read = opts.read ?? (p => readFileSync(p, 'utf8')), stat = opts.stat ?? statSync;
    let st;
    try {
        st = record(JSON.parse(read(join(dir, '.download-part.json'))));
    }
    catch {
        return null;
    }
    if (!st?.part)
        return null;
    const base = { dep: String(st.dep || ''), label: String(st.label || ''), part: String(st.part), since: st.at || null };
    if (opts.owner) {
        const o = opts.owner();
        if (!o || !base.dep || !Number.isInteger(o.pid) || Number(o.pid) <= 0 || o.pid !== st.pid ||
            !Number.isFinite(o.startedAt) || Number(o.startedAt) <= 0 || typeof st.at !== 'number' || st.at < Number(o.startedAt) ||
            (o.target !== base.dep && o.target !== 'all'))
            return { ...base, basis: 'unmeasurable', bytes: null, why: '无法把进度文件与当前安装工人对应；请刷新查看' };
    }
    else if (opts.activeDepIds && base.dep) {
        const active = new Set(opts.activeDepIds);
        if (!active.has(base.dep) && !(active.has('all') && base.dep !== 'all'))
            return { ...base, basis: 'unmeasurable', bytes: null, why: '没有下载进程在写这个文件（上次可能被中断）' };
    }
    let bytes;
    try {
        bytes = stat(base.part).size;
    }
    catch {
        return { ...base, basis: 'unmeasurable', bytes: null, why: '.part 文件不在了（这项不走断点续传，或已完成/失败时清掉了）' };
    }
    if (!Number.isFinite(bytes) || bytes < 0)
        return { ...base, basis: 'unmeasurable', bytes: null, why: `读到的体积不是数字（${String(bytes)}）` };
    return { ...base, basis: 'live', bytes };
}
export function beforeRecheck(target, hooks = {}) {
    if (target === 'cuda')
        hooks.resetGpu?.();
    if (target === 'ffmpeg' || target === 'all')
        hooks.resetFfmpeg?.();
}
