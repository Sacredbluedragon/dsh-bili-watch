/** Search owns a bounded acquisition, selection, and text projection. No process or host imports. */
import { rankRecentSearch, newestFirst, publicationSeconds } from './recent-search.mjs'
import { dayUtc, fmtPlay } from './list-display.mjs'

export type SearchRequest = Readonly<{ keyword: string; limit: number; order: '' | 'pubdate' | 'click'; days: number }>
type WbiKeys = Readonly<{ imgKey: string; subKey: string; err?: string }>
export interface SearchSource {
  keys(): Promise<WbiKeys>
  fetchPage(params: Readonly<Record<string, string>>, keys: WbiKeys): Promise<unknown>
  nowSeconds(): number
}
/** Adapt the existing Bili transport/signature functions without importing the entry process. */
export function biliSearchSource(deps: Readonly<{
  keys(): Promise<WbiKeys>
  get(url: string): Promise<unknown>
  sign(params: Readonly<Record<string, string>>, imgKey: string, subKey: string): string
  nowSeconds(): number
}>): SearchSource {
  return {
    keys: () => deps.keys(),
    fetchPage: (params, keys) => deps.get(`https://api.bilibili.com/x/web-interface/search/type?${deps.sign(params, keys.imgKey, keys.subKey)}`),
    nowSeconds: () => deps.nowSeconds(),
  }
}
type Row = Readonly<Record<string, unknown>>
type Hit = Row & { readonly bvid: unknown }
export type SearchOutcome =
  | { readonly kind: 'incomplete-page'; readonly page:number }
  | { readonly kind: 'keys-failed'; readonly message: string }
  | { readonly kind: 'page-failed'; readonly page: number; readonly code: unknown; readonly message: unknown }
  | { readonly kind: 'results'; readonly request: SearchRequest; readonly matched: number; readonly items: readonly Hit[] }

function record(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function hit(value: unknown): value is Hit {
  return record(value) && Boolean(value.bvid)
}

/** Legacy semantics: ordinary search asks one page; recent search collects at most three pages.
 * Rank the collected sample by the requested order; omission preserves playback ranking.
 * Recent mode de-duplicates dated hits; ordinary mode intentionally does not.
 * A business failure drops the incomplete batch. Transport exceptions propagate to the entry boundary.
 */
export async function search(request: SearchRequest, source: SearchSource): Promise<SearchOutcome> {
  const { keyword, limit, order, days } = request
  const keys = await source.keys()
  if (!keys.imgKey || !keys.subKey) return { kind: 'keys-failed', message: keys.err || 'nav 异常' }

  const recent = days > 0
  const params: Record<string, string> = {
    search_type: 'video', keyword, page_size: recent ? '20' : String(Math.min(20, Math.max(1, limit))),
  }
  if (order) params.order = order
  const raw: unknown[] = []
  for (let page = 1; page <= (recent ? 3 : 1); page++) {
    const response = await source.fetchPage({ ...params, page: String(page) }, keys)
    // Preserve the original distinction: null has no code property; other malformed JSON
    // envelopes are the ordinary nonzero/undefined-code failure. No unproved success.
    if (response === null || response === undefined) throw new TypeError(`Cannot read properties of ${response} (reading 'code')`)
    if (!record(response)) return { kind: 'page-failed', page, code: undefined, message: undefined }
    if (response.code !== 0) return { kind: 'page-failed', page, code: response.code, message: response.message }
    const result = record(response.data) ? response.data.result : undefined
    if (result===undefined || result===null) return {kind:'incomplete-page',page}
    if (Array.isArray(result)) {
      raw.push(...result)
      if (!result.length) break
    } else {
      // Keep legacy handling of a present non-array item; absence cannot certify a complete page.
      if (result !== undefined && result !== null) raw.push(result)
      const length = typeof result === 'string' ? result.length : record(result) ? result.length : undefined
      if (!length) break
    }
  }
  return selectSearchResults(request, raw, recent ? source.nowSeconds() : 0)
}

export function selectSearchResults(request: SearchRequest, raw: readonly unknown[], nowSeconds: number): SearchOutcome {
  const { limit, days, order } = request
  const recent = days > 0
  if (!recent && raw.some(row => row === null || row === undefined)) {
    const bad = raw.find(row => row === null || row === undefined)
    throw new TypeError(`Cannot read properties of ${bad} (reading 'bvid')`)
  }
  const hits = raw.filter(hit)
  const list = recent
    ? rankRecentSearch(hits, days, nowSeconds, order)
    : hits.sort(order === 'pubdate' ? newestFirst : (a, b) => (Number(b.play) || 0) - (Number(a.play) || 0))
  const items = Number.isFinite(limit) && limit > 0 ? list.slice(0, Math.floor(limit)) : list
  return { kind: 'results', request, matched: list.length, items }
}

export function fmtSearchDuration(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '?'
  const s = String(raw).trim()
  if (!s) return '?'
  const m = /^(\d+):([0-5]?\d)$/.exec(s)
  const minutes = m?.[1], seconds = m?.[2]
  if (minutes === undefined || seconds === undefined) return s
  return `${minutes}分${seconds.padStart(2, '0')}秒`
}

export type SearchText = Readonly<{ stdout: readonly string[]; stderr: readonly string[]; exitCode: 0 | 1; projectionError?: Readonly<{ error: unknown }> }>
/** Formatting is pure; the CLI is responsible only for writing the two streams and setting exit code. */
export function searchText(outcome: SearchOutcome): SearchText {
  if (outcome.kind === 'incomplete-page') return {stdout:[],stderr:['✗ 搜索第'+outcome.page+'页返回不完整（缺少 result 列表），此次结果未确认，请重试。'],exitCode:1}
  if (outcome.kind === 'keys-failed') return {
    stdout: [], stderr: [`✗ wbi keys 拿不到（${outcome.message}）`], exitCode: 1,
  }
  if (outcome.kind === 'page-failed') return {
    stdout: [], stderr: [`✗ 搜索失败 code=${outcome.code} ${outcome.message ?? ''}（匿名搜索可能被风控；已登录仍未解除就换关键词或稍后再试）`], exitCode: 1,
  }
  const { keyword, days } = outcome.request
  const recent = days > 0
  if (!outcome.matched) return {
    stdout: [`搜索「${keyword}」：${recent ? `近 ${days} 天内` : ''}没有结果`], stderr: [], exitCode: 0,
  }
  const lines = [`搜索「${keyword}」：${outcome.items.length} 条${recent ? `（已筛近 ${days} 天）` : ''}${outcome.matched > outcome.items.length ? `，共 ${outcome.matched} 条命中` : ''}`]
  try {
    for (const it of outcome.items) {
      const title = String(it.title ?? '').replace(/<[^>]+>/g, '')
      const day = dayUtc(publicationSeconds(it.pubdate))
      lines.push(`  ${it.bvid}  ${fmtPlay(it.play)}播放  ${fmtSearchDuration(it.duration)}  ${day}  ${title}`)
      lines.push(`           UP ${it.author ?? '?'}`)
    }
    lines.push('\n挑中哪个就 view / text / comments 它。')
  } catch (error) {
    // CLI used to print the completed prefix, then let its outer exception handler report the error.
    return { stdout: lines, stderr: [], exitCode: 1, projectionError: { error } }
  }
  return { stdout: lines, stderr: [], exitCode: 0 }
}