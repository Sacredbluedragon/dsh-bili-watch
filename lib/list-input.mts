// The CLI has already validated any explicit value. Hosts forward omission unchanged.

// The search-only time window. Hosts validate or forward; only the CLI fills omission.
// Admission keeps using the common numeric grammar from params; this rule grants no entry access.
type SearchDays = { readonly kind: 'num'; readonly range: { readonly min: 0; readonly int: boolean }; readonly def: number; readonly doc: string }
export const searchDays: SearchDays = {
  kind: 'num', range: {min: 0, int: true}, def: 0, doc: 'search 时间窗口（天）；0 = 不限',
}

export const searchOrderHelp = '只排实际取回的结果：pubdate 按发布时间降序，click 或不传按播放量降序'

export function searchDaysHelp(): string {
  return (searchDays.def === 0 ? '不传或传 0 不限时间' : '不传默认近 ' + searchDays.def + ' 天，传 0 不限时间') + '；' + searchOrderHelp
}

export function searchDaysReadme(): string {
  return searchDays.def === 0 ? '不传或传 0 表示不限时间' : '不传默认近 ' + searchDays.def + ' 天，传 0 表示不限时间'
}

export function resolveSearchDays(accepted: string | undefined): number {
  return accepted === undefined ? searchDays.def : Number(accepted)
}

export function toolSearchDaysParameter() {
  return {
    type: searchDays.range.int ? 'integer' : 'number',
    description: `command=search 时只保留最近 N 天发布的（非负${searchDays.range.int ? '整数' : '数'}，0 表示不限；${searchOrderHelp}）；不传则${searchDays.def === 0 ? '不限时间' : '取最近 ' + searchDays.def + ' 天'}。`,
  }
}

type ListCommand = 'search' | 'hot'
const defaultLimit = {
  search: 10,
  hot: 10,
} as const satisfies Record<ListCommand, number>

export function resolveListLimit(command: ListCommand, accepted: string | undefined): number {
  return accepted === undefined ? defaultLimit[command] : Number(accepted)
}

export function listLimitUsage(command: ListCommand): string {
  return `[--limit ${defaultLimit[command]}]`
}

export function toolLimitDescription(domain = '正整数'): string {
  return `command=hot/search 的结果条数（${domain}，hot 默认 ${defaultLimit.hot}，search 默认 ${defaultLimit.search}）。`
}

/** comments 请求的顶层数量。view 小样和每根楼中楼展示数量是独立策略。 */
export const commentCount = Object.freeze({ default: 10, min: 1, max: 200 })

function commentRange(): string {
  return `${commentCount.min}–${commentCount.max}`
}

export function commentCountHelp(): string {
  return `${commentRange()} 的整数，默认 ${commentCount.default}`
}

export function toolCommentCountDescription(): string {
  return `command=comments 时取多少条顶层评论（${commentCountHelp()}）；只管顶层根数，每根楼中楼显示几条由输出策略决定，不合并成一个数。`
}

export function resolveCommentCount(raw: string | undefined): { ok: true; value: number } | { ok: false; why: string } {
  if (raw === undefined || raw === '') return { ok: true, value: commentCount.default }
  const n = Number(raw)
  if (!Number.isInteger(n) || n < commentCount.min || n > commentCount.max) {
    return { ok: false, why: `✗ comments 条数需为 ${commentRange()} 的整数，收到「${raw}」` }
  }
  return { ok: true, value: n }
}
