function count(value) {
    if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value)))
        return null;
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
/** Bili publication seconds; zero is the missing-date sentinel, not an uploaded video. */
export function publicationSeconds(value) {
    const n = count(value);
    return n !== null && n > 0 && n <= 8_640_000_000_000 ? n : null;
}
export function newestFirst(a, b) {
    return (publicationSeconds(b.pubdate) ?? -1) - (publicationSeconds(a.pubdate) ?? -1);
}
export function rankRecentSearch(rows, days, now, order = '') {
    const first = new Map();
    const cutoff = now - days * 86400;
    for (const row of rows) {
        const date = count(row?.pubdate), id = row?.bvid;
        if (date === null || date < cutoff || date > now || typeof id !== 'string' || id.length === 0)
            continue;
        if (!first.has(id))
            first.set(id, row);
    }
    return Array.from(first.values()).sort(order === 'pubdate' ? newestFirst : (a, b) => (count(b.play) ?? -1) - (count(a.play) ?? -1));
}
