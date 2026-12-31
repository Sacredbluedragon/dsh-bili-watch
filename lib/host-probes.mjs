export const PROBE_TTL_MS = 300_000;
export const IMPORT_FAILURE_TTL_MS = 30_000;
export class ProbeCache {
    clock;
    cached;
    singleKey;
    maxHits;
    hits = new Map();
    flights = new Map();
    sequence = 0;
    currentKey = null;
    constructor(clock, cached, singleKey = false, maxHits = 8) {
        this.clock = clock;
        this.cached = cached;
        this.singleKey = singleKey;
        this.maxHits = maxHits;
    }
    probe(key, fresh, run) {
        if (this.singleKey && this.currentKey !== key) {
            this.invalidate();
            this.currentKey = key;
        }
        const active = this.flights.get(key);
        // A normal poll during refresh must join the fresh observation, not return the previous cache.
        if (active && (!fresh || active.fresh))
            return active.promise;
        const hit = this.hits.get(key);
        if (!fresh && hit && this.clock() - hit.at < hit.ttl)
            return Promise.resolve(this.cached(hit.value));
        const seq = ++this.sequence;
        const promise = Promise.resolve().then(() => run(seq)).then(r => {
            if (this.flights.get(key)?.promise === promise && r.ttl !== null) {
                this.hits.delete(key);
                this.hits.set(key, { value: r.value, at: this.clock(), ttl: r.ttl });
                while (this.hits.size > this.maxHits) {
                    const first = this.hits.keys().next().value;
                    if (first === undefined)
                        break;
                    this.hits.delete(first);
                }
            }
            return r.value;
        }).finally(() => {
            if (this.flights.get(key)?.promise === promise)
                this.flights.delete(key);
        });
        this.flights.set(key, { fresh, promise });
        return promise;
    }
    invalidate() { this.hits.clear(); this.flights.clear(); this.sequence++; this.currentKey = null; }
    invalidateWhere(match) {
        const keys = new Set([...this.hits.keys(), ...this.flights.keys()]);
        let count = 0;
        for (const key of keys)
            if (match(key)) {
                this.hits.delete(key);
                this.flights.delete(key);
                count++;
            }
        return count;
    }
}
export class ProbeConfigSignature {
    signature = null;
    observe(next, invalidate) {
        if (this.signature !== null && next !== this.signature)
            invalidate();
        this.signature = next;
        return next;
    }
    remember(next) { this.signature = next; }
}
export function interpretImport(r, timeoutWhy) {
    if (r.ok)
        return { ok: true, why: '', status: 'ok' };
    const e = r.err;
    if (e?.killed)
        return { ok: false, why: timeoutWhy(), status: 'timeout' };
    const raw = String(e?.stderr || e?.message || e);
    const why = (raw.split('\n').map(s => s.trim()).filter(Boolean).slice(-1)[0] || '未知原因').slice(0, 160);
    const code = e?.code;
    const exit = typeof e?.status === 'number' ? e.status : typeof code === 'number' ? code : 0;
    const status = code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' :
        code === 'EACCES' || code === 'EPERM' || code === 'ENOEXEC' || code === 'EISDIR' ? 'not_executable' : exit !== 0 ? 'nonzero' : 'error';
    return { ok: false, why, status };
}
export function importResult(value) {
    return { value, ttl: value.ok ? PROBE_TTL_MS : IMPORT_FAILURE_TTL_MS };
}
export function observeGpu(r) {
    return { value: r.val, ttl: r.confident === true && r.val ? PROBE_TTL_MS : null };
}
export function versionResult(r) {
    const value = r.ok ? String(r.stdout || '').trim().split(/\s+/)[0] || '' : '';
    return { value, ttl: Infinity };
}
