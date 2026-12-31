export function messageOf(e, stderr = false) {
    if (e && typeof e === 'object') {
        const item = e;
        return String((stderr ? item.stderr : undefined) ?? item.message ?? e);
    }
    return String(e);
}
export function sameLocalSource(a, b) {
    return Boolean(a && b && a.srcSize === b.srcSize && a.srcMtimeMs === b.srcMtimeMs);
}
