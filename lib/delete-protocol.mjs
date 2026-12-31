/** Delete protocol. Eligibility is not an authorization to mutate: every request re-observes its targets. */
export const DELETABLE_IDS = ['ytdlp', 'model', 'cuda', 'credential'];
export function isCredentialConfirmed(value) { return value === true || value === 1 || value === '1'; }
export function normalizeDeleteTargets(value) {
    const ids = new Set();
    for (const part of Array.isArray(value) ? value : [value]) {
        if (part != null) {
            const id = String(part).trim();
            if (id)
                ids.add(id);
        }
    }
    return [...ids];
}
export function deleteGate(row, present, why) {
    if (!DELETABLE_IDS.some(id => id === row?.id))
        return { allowed: false, residue: false, why: row?.removableWhy || '不在插件目录内，不能从这里删' };
    return { allowed: present, residue: present, why: present ? '' : why || '本来就不存在' };
}
export function makeDeleteResult(id, status, why = '', locations = [], remaining = []) {
    return { id, status, ok: status === 'deleted', why, locations, remaining };
}
export function summarizeDeleteResults(results) {
    const list = Array.isArray(results) ? results : [];
    const deleted = list.filter(r => r.status === 'deleted' || r.status === 'partial').map(r => r.id);
    const skipped = list.filter(r => r.status !== 'deleted').map(({ id, why }) => ({ id, why: why || '' }));
    const status = !skipped.length && deleted.length ? 'ok' : deleted.length ? 'partial' : list.some(r => r.status === 'failed') ? 'failed' : 'skipped';
    return { status, deleted, skipped };
}
export function deleteBusyWhy(id, ctx) { return ctx.migration || (id === 'credential' ? '' : ctx.download()); }
/** One batch holds at most one dependency lock. Credential confirmation is per target, so no target can steal its neighbour’s turn. */
export function requestDelete(body, io) {
    const targets = normalizeDeleteTargets(body.targets ?? body.target), confirmed = isCredentialConfirmed(body.confirmed);
    const busy = io.busy();
    const steps = targets.map(id => {
        const supported = DELETABLE_IDS.find(t => t === id);
        const why = id === 'credential' && !confirmed ? '删除登录凭证需要显式确认（confirmed: true），本次未执行' : deleteBusyWhy(id, busy);
        return { id, supported, why: io.safe(why) };
    });
    let lock = null;
    const results = [];
    try {
        if (steps.some(s => !s.why && s.supported && s.id !== 'credential'))
            lock = io.acquire();
        for (const { id, supported, why } of steps) {
            if (why)
                results.push(makeDeleteResult(id, 'skipped', why));
            else if (!supported)
                results.push(makeDeleteResult(id, 'skipped', deleteGate({ id }, false, '').why));
            else if (id !== 'credential' && !lock)
                results.push(makeDeleteResult(id, 'skipped', '另一个依赖操作正占用依赖锁，等它结束再删'));
            else
                results.push(io.perform(supported));
        }
    }
    finally {
        try {
            if (lock)
                io.release(lock);
        }
        catch { }
        if (results.some(r => r.status === 'deleted' || r.status === 'partial')) {
            try {
                io.invalidate();
            }
            catch { }
        }
    }
    return { targets, confirmed, ...summarizeDeleteResults(results), results };
}
