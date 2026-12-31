type LinkKind = 'full'|'short'|'bare'
type Match = {hit:false;why:string} | {hit:true;kind:LinkKind;bv:string}
type Hit = {kind:LinkKind;bv:string;start:number;end:number}
/**
 * dsh-bili-watch —— 「用户只贴了一条视频链接」的识别器。
 *
 * 只做判定，不做 IO：不请求接口、不抽帧、不写盘。
 * 判定口径：剥壳 → 命中恰好 1 条 → 残余为空。
 */

// 完整视频页：允许 ?p=2&t=30 与尾斜杠
const RE_FULL = /https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/(BV[0-9A-Za-z]{10})(?:[/?#][^\s<>"'）)]*)?/gi
// 短链：能识别，但本模块只判定、不做 IO，拿不到短码背后的 BV（命中时返回 kind='short', bv=''）；
// 真正展开成 BV 由下游 look.mjs 的 resolveSource() → expandB23() 完成
const RE_SHORT = /https?:\/\/b23\.tv\/[0-9A-Za-z]{5,12}(?:[/?#][^\s<>"'）)]*)?/gi
// ?bvid=BV… 形态（由 look.mjs resolveSource() 提取）；必须挂在 bilibili.com 域名下，避免任意站点的同名参数被当成视频
const RE_BVID_Q = /https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/[^\s<>"'）)]*?[?&]bvid=(BV[0-9A-Za-z]{10})[^\s<>"'）)]*/gi
// 裸 BV 号：前后不许粘字母数字
const RE_BARE = /(?<![0-9A-Za-z])BV[0-9A-Za-z]{10}(?![0-9A-Za-z])/g

// 客户端包在用户文本外的壳；剥掉后剩下的才是用户真打的字
const WRAPPERS = [
  /<system-reminder[\s\S]*?<\/system-reminder>/gi,
  /<attached_files>[\s\S]*?<\/attached_files>/gi,
  /<user_query>/gi,
  /<\/user_query>/gi,
]
const LINK_ANY = /bilibili\.com\/video\/|b23\.tv\/|BV[0-9A-Za-z]{10}/

/** 剥壳；壳里若出现链接，记「引用」（引用不自动触发）。 */
function stripWrappers(raw: unknown) {
  let text = String(raw ?? '')
  let quoted = false
  for (const re of WRAPPERS) {
    text = text.replace(re, (m) => {
      if (LINK_ANY.test(m)) quoted = true
      return ' '
    })
  }
  // `<https://…>` 是常见自动链接写法；标签块已整段删掉之后，再剥掉包着单个
  // 无空格 token 的尖括号，避免把 <system-reminder> 这类壳提前破坏。
  text = text.replace(/<([^<>\s]{8,})>/g, '$1')
  const kept = []
  for (const ln of text.split('\n')) {
    if (/^\s*>/.test(ln)) {
      if (LINK_ANY.test(ln)) quoted = true
      continue
    }
    kept.push(ln)
  }
  return { text: kept.join('\n'), quoted }
}

/**
 * 判定一条用户文本是否「只有一条视频链接」。
 * @returns {{hit: false, why: string} | {hit: true, kind: 'full'|'short'|'bare', bv: string}}
 */
export function matchSingleVideoLink(raw: unknown): Match {
  const { text, quoted } = stripWrappers(raw)
  if (quoted) return { hit: false, why: '链接出现在引用/附件里' }
  if (!text.trim()) return { hit: false, why: '空消息' }
  if (/^\s*\//.test(text)) return { hit: false, why: '斜杠命令' }

  const hits: Hit[] = []
  let m: RegExpExecArray | null
  RE_FULL.lastIndex = 0
  while ((m = RE_FULL.exec(text))) hits.push({ kind: 'full', bv: m[1] ?? '', start: m.index, end: m.index + m[0].length })
  RE_SHORT.lastIndex = 0
  while ((m = RE_SHORT.exec(text))) hits.push({ kind: 'short', bv: '', start: m.index, end: m.index + m[0].length })
  RE_BVID_Q.lastIndex = 0
  while ((m = RE_BVID_Q.exec(text))) hits.push({ kind: 'full', bv: m[1] ?? '', start: m.index, end: m.index + m[0].length })
  RE_BARE.lastIndex = 0
  while ((m = RE_BARE.exec(text))) hits.push({ kind: 'bare', bv: m[0], start: m.index, end: m.index + m[0].length })

  // 区间去重：整条 URL 覆盖它内部的 BV 号，只算一个
  hits.sort((a, b) => a.start - b.start || b.end - a.end)
  const uniq: Hit[] = []
  for (const x of hits) {
    const last = uniq[uniq.length - 1]
    if (last && x.start < last.end) continue
    uniq.push(x)
  }
  if (uniq.length === 0) return { hit: false, why: '没有视频链接' }
  if (uniq.length > 1) return { hit: false, why: `有 ${uniq.length} 个链接` }

  const one = uniq[0]
  if (!one) return { hit: false, why: '没有视频链接' }
  // 承重墙：链接之外还剩字，就说明用户在说别的事
  const residual = (text.slice(0, one.start) + text.slice(one.end))
    .replace(/\s+/g, '')
    .replace(/[。，、！？!?,.;；:：·…~～—\-"'“”‘’（）()【】\[\]]/g, '')
  if (residual) return { hit: false, why: `链接外还有字：「${residual.slice(0, 20)}」` }

  return { hit: true, kind: one.kind, bv: one.bv }
}

/** 从一条 UserMessage 里取纯文本（只认 text 块；有图片/文件块就不算「只贴了链接」）。 */
function field(value: unknown, key: string): unknown {
  if ((typeof value === 'object' && value !== null) || typeof value === 'function') return (value as Record<string, unknown>)[key]
  return undefined
}
export function textOfUserMessage(message: unknown): {ok: boolean; text: string} {
  const content = field(message, 'content')
  const blocks: unknown[] = Array.isArray(content) ? content : []
  if (blocks.some(b => b && field(b, 'type') !== 'text')) return {ok: false, text: ''}
  const text = blocks.filter(b => b && field(b, 'type') === 'text').map(b => field(b, 'text') || '').join('\n')
  return {ok: true, text}
}

// SDK boundary: only the constructor and event registration are ports. No IO here.
type NoticeInput = {
  content: {type: 'text'; text: string}[]
  source: {kind: string; form: 'notice'; summary: string}
}
type PreStepDecision = {
  kind: string
  messages: unknown[]
  [key: string]: unknown
}
type StepPayload = {step: number; signal?: {aborted?: boolean}}
type StepHook = (payload: StepPayload, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>
type HostPort = {
  on(event: 'agent/pre-step', hook: StepHook): unknown
  logger?: {info?(message: string): void}
}
type HintPorts = {
  enabled: () => boolean
  createMessage?: ((notice: NoticeInput) => unknown) | null
  summarize?: ((text: string) => string | null | undefined) | null
  name: string
}
function reason(error: unknown): unknown { return field(error, 'message') ?? error }

export function installAutoHint(ctx: HostPort, ports: HintPorts): void {
  try {
    const create = ports.createMessage
    if (create && ports.enabled()) {
      const hinted = new Set<unknown>()
      const HINT_CAP = 500
      const hint = (msg: unknown): unknown => {
        const {ok, text} = textOfUserMessage(msg)
        if (!ok) return null
        const r = matchSingleVideoLink(text)
        if (!r.hit) return null
        const line = r.kind === 'short'
          ? '[bili-watch] 这条消息只有一条 b23.tv 短链。要读内容就调 bili_watch，它会先按公共 DNS 展开短链；只有展开失败时才请用户贴 BV 号。不要凭短链猜内容。'
          : `[bili-watch] 这条消息只有一条 B 站视频链接（BV ${r.bv}）。要读内容就调 bili_watch（command=peek：先试 B 站 videoshot 官方截帧，成功时不下视频；取不到才回落下载 360p 约每分钟 1 MB + 抽帧约 2 秒）；用户没说要看时不要自己跑。`
        return create({
          content: [{type: 'text', text: line}],
          source: {kind: ports.name, form: 'notice', summary: ports.summarize?.('检测到单条 B 站视频链接') ?? '检测到单条 B 站视频链接'},
        })
      }
      ctx.on('agent/pre-step', async (payload, next) => {
        const decision = await next()
        try {
          if (decision.kind !== 'enter' || payload.step !== 1) return decision
          if (payload.signal?.aborted) return decision
          const fresh: unknown[] = []
          for (const msg of decision.messages) {
            if (field(field(msg, 'source'), 'kind') !== 'user') continue
            const id = field(msg, 'id')
            if (hinted.has(id)) continue
            const extra = hint(msg)
            if (!extra) continue
            hinted.add(id)
            if (hinted.size > HINT_CAP) hinted.clear()
            fresh.push(extra)
          }
          if (!fresh.length) return decision
          return {...decision, messages: [...decision.messages, ...fresh]}
        } catch (error) {
          try { ctx.logger?.info?.(`[dsh-bili-watch] 自动提示跳过：${reason(error)}`) } catch {}
          return decision
        }
      })
    }
  } catch (error) {
    try { ctx.logger?.info?.(`[dsh-bili-watch] pre-step 钩子没挂上：${reason(error)}`) } catch {}
  }
}

