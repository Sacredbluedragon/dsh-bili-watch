// Search and hot share UTC date and play-count display, not ranking policy.
export function dayUtc(pubdate: unknown): string {
  return pubdate ? new Date(Number(pubdate) * 1000).toISOString().slice(0, 10) : '?'
}
export function fmtPlay(n: unknown): string {
  const v = Number(n) || 0
  return v >= 10000 ? `${(v / 10000).toFixed(1)}万` : String(v)
}