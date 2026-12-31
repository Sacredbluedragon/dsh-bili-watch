// Read-only projection of already classified frozen preview members.
// Credentials, filesystem identity, reuse, confirmation and locks remain with their authorities.
type Member = {name: string; bytes: number}
type Entry = {name: string; fp: string; members: readonly Member[]; contents?: {foreign?: readonly string[]}}
type Extra = Member & {token: string}
type Dependency = {name: string; cause: string}
type Source = Extra & {deps: readonly Dependency[]}
type Preview = {family?: string; entries: readonly Entry[]; foreign?: readonly Extra[]; sources?: readonly Source[]}
type KindMember = Member & {kind: string}
type Kept = Member & {path: string}

export function memberMap(entries: readonly {members: readonly Member[]}[]): Map<string, number> {
  const result = new Map<string, number>()
  for (const entry of entries) for (const file of entry.members) result.set(file.name, file.bytes)
  return result
}

export function memberTotals(members: ReadonlyMap<string, number>) {
  return {files: members.size, bytes: [...members.values()].reduce((total, size) => total + Number(size || 0), 0)}
}

export function scopedSummary(scope: {name: string; scope: string}, owned: readonly KindMember[],
  extra: readonly Member[], kept: readonly Kept[], fp: string) {
  const kinds: Record<string, string[]> = {
    asr: [], frames: [], sources: [], foreign: extra.map(file => file.name),
  }
  for (const file of owned) {
    const names = kinds[file.kind]
    if (names) names.push(file.name)
    else kinds[file.kind] = [file.name]
  }
  const contents: Record<string, string[] | readonly Kept[]> = kinds
  if (kept.length) {
    contents.kept = kept.map(file => file.name)
    contents.keptDetails = kept
  }
  return {name: scope.name, scope: scope.scope, fp, contents,
    files: owned.length, bytes: owned.reduce((total, file) => total + file.bytes, 0),
    members: owned.map(({name, bytes}) => ({name, bytes}))}
}

export const panelEntryToken = (entry: {name?: string; fp?: string} | null | undefined) =>
  `${entry?.name || ''}|${entry?.fp || ''}`

function extrasInSelection(preview: Preview, entries: readonly Entry[]) {
  if (preview.family === 'bv') {
    const allowed = new Set(entries.flatMap(entry => entry.contents?.foreign || []))
    return (preview.foreign || []).filter(file => allowed.has(file.name))
  }
  const prefixes = entries.map(entry => entry.name + '/')
  return (preview.foreign || []).filter(file => prefixes.some(prefix => file.name.startsWith(prefix)))
}

export function scopeSelection(preview: Preview, tokens: readonly string[], extraPick: readonly string[], sourcePick: readonly string[]) {
  const selected = new Set(tokens)
  const entries = preview.entries.filter(entry => selected.has(panelEntryToken(entry)))
  const planned = memberMap(entries)
  const extras = extrasInSelection(preview, entries)
  const extraTokens: string[] = []
  for (const file of extras) {
    if (!extraPick.includes(file.token)) continue
    planned.set(file.name, file.bytes)
    extraTokens.push(file.token)
  }
  const sources = new Set<string>()
  const sourceTokens: string[] = []
  const sourceReasons = new Map<string, string>()
  for (const src of preview.sources || []) {
    const count = src.deps.length
    if (!count) {
      sourceReasons.set(src.token, '没有可一同清理的依赖批次')
    } else if (src.deps.some(dep => dep.cause !== 'ok')) {
      sourceReasons.set(src.token, '有依赖批次无法纳入清理')
    } else if (!src.deps.every(dep =>
      entries.some(entry => dep.name === entry.name || dep.name.startsWith(entry.name + '/')) &&
      !extras.some(file => file.name.startsWith(dep.name + '/') && !planned.has(file.name)))) {
      sourceReasons.set(src.token, `请先选齐 ${count} 个依赖批次及其中的额外文件`)
    } else {
      sources.add(src.token)
      sourceReasons.set(src.token, `依赖 ${count} 个批次`)
      if (!sourcePick.includes(src.token)) continue
      planned.set(src.name, src.bytes)
      sourceTokens.push(src.token)
    }
  }
  return {extras, extraTokens, sources, sourceTokens, sourceReasons, ...memberTotals(planned)}
}