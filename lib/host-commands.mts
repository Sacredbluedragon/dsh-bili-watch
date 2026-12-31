// 宿主入口命令可见性：唯一的有序声明。
//   slash = /bili 斜杠命令白名单；tool = bili_watch 工具 command.enum。
//   只描述宿主向用户/模型公开的派发面；CLI 自己仍以 lib/params.mjs 的 COMMANDS 为全集，
//   CACHE_COMMANDS 由 tools/look.mjs 按缓存初始化职责维护，不并入这里。
//   help / doctor 是 CLI 专属，不在斜杠或工具入口列出；login / clean 只走斜杠；local 两边都可见。
type Role = 'none' | 'keyword' | 'source' | 'source-and-count' | 'path'
type HostCommand = {name:string} & (
  {slash:false; tool:false; target?:never} | {slash:true; tool:boolean; target:Role}
)
export const HOST_COMMANDS: readonly Readonly<HostCommand>[] = Object.freeze([
  Object.freeze({ name: 'search', target: 'keyword', slash: true, tool: true }),
  Object.freeze({ name: 'hot', target: 'none', slash: true, tool: true }),
  Object.freeze({ name: 'peek', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'view', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'sub', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'comments', target: 'source-and-count', slash: true, tool: true }),
  Object.freeze({ name: 'danmaku', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'asr', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'frames', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'sheet', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'substrip', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'ocr', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'text', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'login', target: 'none', slash: true, tool: false }),
  Object.freeze({ name: 'clean', target: 'none', slash: true, tool: false }),
  Object.freeze({ name: 'local', target: 'path', slash: true, tool: true }),
  Object.freeze({ name: 'help', slash: false, tool: false }),
  Object.freeze({ name: 'doctor', slash: false, tool: false }),
] satisfies readonly HostCommand[])

export const SLASH_COMMAND_NAMES = Object.freeze(
  HOST_COMMANDS.filter((c) => c.slash).map((c) => c.name),
)

export const TOOL_COMMAND_NAMES = Object.freeze(
  HOST_COMMANDS.filter((c) => c.tool).map((c) => c.name),
)

type Words = readonly string[]
export type SpanWord = {text:string; start:number; end:number}
type SlashTarget = {bv?:string; count?:string; targetError?:string}

// Read exactly the option-free spans of the original line; never retokenize a path or share title.
export function slashTarget(command:string, raw:string, words:readonly SpanWord[]): SlashTarget {
  const role = HOST_COMMANDS.find(c => c.slash && c.name === command)?.target
  const first = words[0]
  const missing = {targetError: `缺少 BV 号，用法：/bili ${command} <BV>`}
  if (role === 'keyword') {
    const bv = slashSearchKeyword(words.map(w => w.text))
    return bv ? {bv} : {targetError:'缺少搜索关键词，用法：/bili search <关键词>'}
  }
  if (role === 'source-and-count') return first ? {bv:first.text, count:words[1]?.text ?? ''} : missing
  if (role !== 'source' && role !== 'path') return {}
  if (!first) return role === 'path' ? { targetError: '缺少文件路径：/bili local <文件路径>' } : missing
  // 已独立给出裸号/URL 时，后续普通文字不是目标的一部分，兼容旧式选项位置。
  // 仍禁止选项穿过标题（即使其值顺手吃掉标题的闭合括号），不改变选项的准入规则。
  if (role === 'source' && /^(?:https?:\/\/\S+|BV[0-9A-Za-z]{10}|av\d+)$/i.test(first.text)) {
    const titles = words.slice(1)
    const interrupted = hasGap(raw, titles)
    const closing: Record<string,string> = { '【': '】', '《': '》', '「': '」', '『': '』', '“': '”', '"': '"' }
    const groupedFlag = titles.some(({start:a}) => {
      const close = closing[raw.charAt(a)]
      if (!close) return false
      const end = raw.indexOf(close, a + 1)
      return /\s--\S/.test(raw.slice(a + 1, end < 0 ? raw.length : end))
    })
    if (interrupted || groupedFlag) return { targetError: '目标中间含选项：请把选项放在完整路径或分享文案的前面或后面。' }
    return { bv: first.text }
  }
  // 路径和分享文案是连续的一段原文。不得跨选项拼路径，或把标题里的 --out 等当作操作。
  const end = words.at(-1)!.end, start = first.start
  const target = raw.slice(start, end)
  if (hasGap(raw, words)) {
    return { targetError: '目标中间含选项：请把选项放在完整路径或分享文案的前面或后面。' }
  }
  if (role === 'source') {
    // 需要识别整段的分享文案交给 CLI resolveSource。
    // 有尾随选项且多词目标不以链接或闭合标题结尾时，无法区分选项与文案，宁可提示重排。
    if (words.length > 1 && raw.slice(end).trim() && !/^https?:\/\//i.test(words.at(-1)!.text) && !target.endsWith('】'))
      return { targetError: '分享文案与尾部选项的边界不明确：请将选项放在文案前，或只贴视频链接。' }
    return { bv: target }
  }
  // 只去整条路径外的一对英文双引号；不做 shell 转义，不按文件存在性选路径。
  const quoted = /^"([^"]*)"$/.exec(target)
  if (target.includes('"') && !quoted) return { targetError: '路径引号不配对或有多组：请用一对英文双引号包住完整文件路径。' }
  const bv = quoted ? quoted[1]! : target
  if (!bv.trim() || bv.startsWith('--')) return { targetError: '缺少可用文件路径。以 -- 开头的文件名请加目录前缀。' }
  return { bv }
}

// 仅组合 search 的位置参数；选项及其值已分离，comments 等仍保留独立位置。
function slashSearchKeyword(parts:Words):string {
  const text = parts.join(' ')
  if (text === '""') return ''
  if (parts.length < 2) return text // 原先单词两侧的双引号是字面字符
  const group = /^"([^"]*)"$/.exec(text)
  if (!group) return text // 内部或未配对的双引号不猜测
  const inner = group[1]!.trim()
  // CLI 会把 -- 开头的 argv 当选项，不能因去引号把用户文本变成选项。
  return inner.startsWith('--') ? text : inner
}

function hasGap(raw:string, words:readonly SpanWord[]):boolean {
  return words.some((word, i) => i > 0 && /\S/.test(raw.slice(words[i - 1]!.end, word.start)))
}

export function toolTarget(command:string, args:Readonly<Record<string,unknown>>) {
  const role = HOST_COMMANDS.find(c => c.tool && c.name === command)?.target
  const errors:string[] = []
  let bv = '', count = ''
  if (!role) return {errors:['工具不支持 command='+command], bv, count}
  const has = (key:string) => Object.hasOwn(args,key) && args[key] !== undefined
  const needsBv = role !== 'none' && role !== 'keyword'
  if (has('keyword')) {
    if (role !== 'keyword') errors.push(`command=${command} 不接受 keyword（仅 search 使用）`)
    else if (typeof args.keyword !== 'string' || !args.keyword.trim()) errors.push('search 需要非空的 keyword')
    else bv = args.keyword.trim()
  } else if (role === 'keyword') errors.push('search 需要 keyword 参数')
  if (has('bv')) {
    if (!needsBv) errors.push(`command=${command} 不接受 bv（${role === 'keyword' ? '搜索用 keyword' : '热门榜没有目标'}）`)
    else if (typeof args.bv !== 'string' || !args.bv.trim()) errors.push(`${command} 需要非空的 bv 参数`)
    else bv = args.bv.trim()
  } else if (needsBv) errors.push(`${command} 需要 bv 参数`)
  if (has('num')) {
    if (role !== 'source-and-count') errors.push(`command=${command} 不接受 num（仅 comments 评论条数使用）`)
    const n = args.num
    if (typeof n !== 'number' || !Number.isFinite(n)) errors.push('num 必须是正整数')
    else if (!Number.isInteger(n) || n < 1) errors.push(`num 必须是正整数，收到 ${n}`)
    else count = String(n)
  }
  return {errors, bv, count}
}
