// The CLI has already validated any explicit value. Hosts forward omission unchanged.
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

export function toolLimitDescription(): string {
  return `command=hot/search 的结果条数（正整数，hot 默认 ${defaultLimit.hot}，search 默认 ${defaultLimit.search}）。`
}
