/** Host-side output persistence and last-run projection; root ownership and
 * atomic JSON writing are the same shared services used by the host settings. */
import { mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { publishTextAtomic } from './config.mjs';
import { join } from 'node:path';
import { unitDirForTag } from './work-unit.mjs';
export function createHostResultStore(paths) {
    function persist(tag, bv, unit, content) {
        const base = String(tag || 'out').replace(/[^\w.-]/g, '') || 'out';
        const name = `${base}.${Date.now().toString(36)}${randomUUID().replace(/-/g, '')}`;
        let dir;
        if (tag === 'search') {
            dir = join(paths.cacheDir(), '_search');
            mkdirSync(dir, { recursive: true });
        }
        else if (unit?.startsWith('gen-') || unit?.startsWith('local-')) {
            dir = unitDirForTag(paths.cacheDir(), unit);
            mkdirSync(dir, { recursive: true });
        }
        else
            dir = paths.videoDir(tag === 'hot' ? '_hot' : unit || bv);
        const f = join(dir, `${name}.tool.txt`);
        publishTextAtomic(f, content);
        return f;
    }
    function writeLastRun(command, code, ms) {
        try {
            paths.writeAtomic(paths.lastRunFile(), { time: new Date().toISOString(), command, code, ok: code === 0, ms: Number.isFinite(ms) ? ms : null }, 0);
        }
        catch { } // Best-effort diagnostics cannot change result.
    }
    function readLastRun() {
        const empty = { time: null, command: null, code: null, ok: null, ms: null };
        try {
            const raw = JSON.parse(readFileSync(paths.lastRunFile(), 'utf8'));
            if (!raw || typeof raw !== 'object')
                return empty;
            const j = raw;
            return { time: j.time ?? null, command: j.command ?? null, code: j.code ?? null, ok: j.ok ?? null, ms: Number.isFinite(j.ms) ? j.ms : null };
        }
        catch {
            return empty;
        }
    }
    return { persist, writeLastRun, readLastRun };
}
