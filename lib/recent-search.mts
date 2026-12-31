/** Rank only dated search results from the bounded sample; the caller owns page acquisition and display. */
type Hit = { bvid?: unknown; pubdate?: unknown; play?: unknown };
function count(value: unknown): number | null {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
/** Bili publication seconds; zero is the missing-date sentinel, not an uploaded video. */
export function publicationSeconds(value: unknown): number | null {
  const n = count(value);
  return n !== null && n > 0 && n <= 8_640_000_000_000 ? n : null;
}
export function newestFirst(a: Hit, b: Hit): number {
  return (publicationSeconds(b.pubdate) ?? -1) - (publicationSeconds(a.pubdate) ?? -1);
}
export function rankRecentSearch<T extends Hit>(rows: readonly T[], days: number, now: number, order: '' | 'click' | 'pubdate' = ''): T[] {
  const first = new Map<string, T>();
  const cutoff = now - days * 86400;
  for (const row of rows) {
    const date = count(row?.pubdate), id = row?.bvid;
    if (date === null || date < cutoff || date > now || typeof id !== 'string' || id.length === 0) continue;
    if (!first.has(id)) first.set(id, row);
  }
  return Array.from(first.values()).sort(order === 'pubdate' ? newestFirst : (a,b) => (count(b.play) ?? -1) - (count(a.play) ?? -1));
}
