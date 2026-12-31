/// <reference path="./bili-api-node.d.ts" />
/// <reference path="./artifact-node.d.ts" />
import { createHash } from 'node:crypto'
import zlib from 'node:zlib'
import { collectComments, type CommentOptions } from './comments.mjs'
import { readableCaptionCount } from './cue-text.mjs'
import { REF, UA } from './consts.mjs'

// The request port never knows the credential path, CLI output policy or selected P.
type Headers = Record<string,string>
type Get = (url:string, headers?:Headers) => Promise<unknown>
type Transport = { get:Get }
type Cred = Record<string,unknown>|null
type Base = {ua:string;ref:string}
type Diagnostic = (url:string,status:number,body:string)=>void
type Response = {status:number;ok:boolean;headers:{get(name:string):string|null};text():Promise<string>;arrayBuffer():Promise<ArrayBuffer>}
declare function fetch(url:string, init:{headers:Headers;signal?:unknown}):Promise<Response>
declare const AbortSignal:{timeout(ms:number):unknown}
declare const Buffer:{from(bytes:ArrayBuffer):Uint8Array & {toString(encoding:'utf8'):string}}
const record = (v:unknown):Record<string,unknown> => v!==null && typeof v==='object' ? v as Record<string,unknown> : {}
const field = (v:unknown,k:string):unknown => record(v)[k]
function wireString(v:unknown):string {
  if(typeof v!=='string') throw new TypeError('B 站响应字段不是字符串')
  return v
}
const sleep = (ms:number) => new Promise<void>((r) => setTimeout(r, ms))
const jitter = (base:number, spread:number) => base + Math.floor(Math.random() * spread)

// ── 9-1：网络错误友好化——把 fetch failed / ENOTFOUND / ECONNREFUSED 翻成中文 ──
export function netCauseCode(e:unknown) {
  const c = field(e,"cause")
  return field(c,'code') || field(c,'errno') || (c ? String(field(c,'message') || c).slice(0, 80) : '')
}

export function friendlyNetError(e:unknown, url?:string) {
  const code = netCauseCode(e)
  const msg = String(code || field(e,"message") || e)
  let kind = 'network'
  if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) kind = 'dns'
  else if (/ECONNREFUSED/i.test(msg)) kind = 'refused'
  else if (/ETIMEDOUT|UND_ERR_TIMEOUT|timeout|timed out/i.test(msg)) kind = 'timeout'
  const zh = kind === 'dns'
    ? '域名解析失败（DNS 不通）：检查网络连接后重试'
    : kind === 'refused'
      ? '连接被拒绝：检查网络连接，或稍后重试'
      : kind === 'timeout'
        ? '连接超时：检查网络连接，或稍后重试'
        : '网络不通（fetch 失败）：检查网络连接后重试'
  const err: Error & {netKind?:string} = new Error(`网络错误：${zh}${url ? `（请求：${String(url).slice(0, 140)}）` : ''}`)
  err.cause = e
  err.netKind = kind
  return err
}

// ── 9-4：B 站错误码翻译——删除/私密/会员/转码中四种状态各有中文说明 ──
export function biliCodeReason(code:unknown, message?:unknown) {
  const c = Number(code)
  const m = String(message || '')
  if (c === -404) return `视频不存在或已被 UP 删除（-404）：${m || '该视频已下架或 BV 号不对'}`
  if (c === -403) return `视频无访问权限（-403）：可能已设为私密/仅自己可见/仅好友可见${m ? `（${m}）` : ''}`
  if (c === -10403 || /会员|大会员/.test(m)) return `仅大会员可见（-10403）：该视频需要 B 站大会员才能播放${m ? `（${m}）` : ''}`
  if (c === -22007 || /转码|审核|处理中|上传中/.test(m)) return `视频正在转码/审核中，请稍后再试${m ? `（${m}）` : ''}`
  return `B 站返回错误码 ${c}：${m || '无 message'}`
}

/**
 * jget 的默认请求头 —— **刻意不空**。
 *
 * 这里原来是 `headers = {}`。搬进 lib 时 H 没法跟过来
 * （H 含匿名 Cookie，要读 deps/.anon-buvid3），于是默认值退化成空，结果是
 * **任何不显式传头的调用都裸奔**：Node 默认只发 `user-agent: node`，在 B 站上就是必 412 的形状。
 * 受害的是 tools/fixtures/jget-probe.mjs：它一直不传 headers，于是那条守卫
 * 「jget 能不能分类风控响应」验的是完全不带头的请求，跟真跑不是一回事。
 *
 * 现在默认值自带 UA + Referer（值来自 lib/consts.mjs，与两个入口同一份），
 * **Cookie 仍然只能由入口注入** —— lib 不该知道 buvid3 从哪个文件来。
 *
 * 注意：调用方传了 headers 就是**整体替换**，不是合并（默认参数语义）。
 * 所以 look.mjs 的薄壳 `const jget = (url, headers = H, ...)` 一旦传 H，这里就不再参与；
 * 这条是**有意**的，C78 里对此有专门注释，别把它当成漏断。
 */
const API_REQUEST_TIMEOUT_MS = 30000
const DEFAULT_HEADERS = { 'User-Agent': UA, Referer: REF }

/**
 * 发一次 GET 并把「B 站的各种非正常响应」翻成统一形状。
 *
 * @param {string} url
 * @param {{headers?: object, timeoutMs?: number, onDiag?: (url: string, status: number, body: string) => void}} [opts]
 *   onDiag：6-10 的失败现场记录。入口传 recordDiag 进来；不传就是纯请求，不落盘。
 */
export async function jget(url:string, { headers = DEFAULT_HEADERS, timeoutMs = API_REQUEST_TIMEOUT_MS, onDiag }: {headers?:Headers;timeoutMs?:number;onDiag?:Diagnostic} = {}):Promise<unknown> {
  // T36-P1-2：只对网络层抖动重试一次（B 站偶发 ECONNRESET）；业务 code（-352/-404）不重试
  let r:Response
  for (let attempt = 0; ; attempt++) {
    try {
      r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
      if (!(r.status >= 500) || attempt >= 1) break
    } catch (e) {
      if (attempt >= 1) throw friendlyNetError(e, url)
    }
    await sleep(300 + Math.floor(Math.random() * 400))
  }
  const t = await r.text()
  // 6-10：风控/错误响应把 URL 与响应体前 1000 字记下来，事后能靠 last-error.json 复现
  if (onDiag) onDiag(url, r.status, t)
  // B14：412 是风控（匿名频繁拉 playurl / view 被拦）。直接抛中文错误，中断 cmdText 的 ASR 分支，别再降级转写
  if (r.status === 412) throw new Error(`触发风控（HTTP 412）：B 站拦了当前请求，请稍后重试或加 --cred 登录后再跑。响应前 200 字：${t.slice(0, 200)}`)
  if (!r.ok) return { code: -r.status, message: `HTTP ${r.status}` }
  // W-36（2026-10-28 全量检查）：200 也可能是风控页（HTML 验证页 /「请求过于频繁」页）。
  //   原来只有 412 被认成风控，200 的 HTML 落到下面 JSON.parse 失败分支，被当成「不是 JSON」的普通业务错误；
  //   调用方（search/hot/text）按普通失败处理，cmdText 还会继续降级到 ASR——用户干等十几分钟，
  //   最后拿回一份没有字幕的转写。这里对 200 + HTML 走与 412 同一条处置路径（抛中文风控）。
  const ctype = String(r.headers.get('content-type') || '').toLowerCase()
  if (ctype.includes('text/html')) {
    throw new Error(`触发风控（HTTP ${r.status} 返回 HTML 页面，不是接口 JSON）：B 站拦了当前请求，请稍后重试或加 --cred 登录后再跑。响应前 200 字：${t.slice(0, 200)}`)
  }
  try {
    const j: unknown = JSON.parse(t)
    // W-36：-352 是 B 站的风控码。保留 code 让调用方原有的「非 0 就降级」逻辑不变，
    //   只把 message 翻成人话，否则日志里只有「热榜读取失败 code=-352」，用户不知道是被拦了。
    if (field(j,'code') === -352) {
      record(j).message = `触发风控（code=-352）${field(j,"message") ? "：" + String(field(j,"message")) : ""}，请稍后重试或加 --cred`
    }
    return j
  } catch {
    // -999 现在只表示「200、不是 HTML、也不是 JSON」；文案带上 content-type 与开头，方便事后定位
    return { code: -999, message: `响应不是 JSON（content-type=${ctype || '无'}），前 120 字：${t.slice(0, 120)}` }
  }
}

/**
 * 有凭证就带 Cookie，没有就原样返回匿名头。
 * @param {object|null} cred
 * @param {{ua: string, ref: string, anon: object}} base 入口那边的匿名头对象
 */
export function headersFor(cred:Cred, base:Base & {anon:Headers}):Headers {
  if (!cred) return base.anon
  const parts = [`SESSDATA=${cred.sessdata}`]
  if (cred.bili_jct) parts.push(`bili_jct=${cred.bili_jct}`)
  if (cred.buvid3) parts.push(`buvid3=${cred.buvid3}`)
  if (cred.buvid4) parts.push(`buvid4=${cred.buvid4}`)
  return { 'User-Agent': base.ua, Referer: base.ref, Cookie: parts.join('; ') }
}

/**
 * 评论接口专用的请求头：不带 buvid3 / buvid4。
 *   匿名态整条不带 Cookie；有凭证时只带 SESSDATA（bili_jct 有就带）。
 *   只给 comments 用，其它命令继续走 headersFor —— 不改动全局请求头。
 * @param {object|null} cred
 * @param {{ua: string, ref: string}} base
 */
export function commentsHeaders(cred:Cred, base:Base):Headers {
  const h:Headers = { 'User-Agent': base.ua, Referer: base.ref }
  if (!cred) return h
  const parts = []
  if (cred.sessdata) parts.push(`SESSDATA=${cred.sessdata}`)
  if (cred.bili_jct) parts.push(`bili_jct=${cred.bili_jct}`)
  if (parts.length) h.Cookie = parts.join('; ')
  return h
}

// ── wbi 签名（字幕主通道 x/player/wbi/v2 必需）──────────────────────────
const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38,
  41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
]
const getMixinKey = (orig:string) =>
  MIXIN_KEY_ENC_TAB.map((n) => orig[n])
    .join('')
    .slice(0, 32)

/** 拿 wbi 签名用的 imgKey/subKey。401/未登录也有 key，只是 isLogin=false——调用方自己决定要不要降级。 */
export async function wbiKeys({ get }:Transport, headers?:Headers) {
  const j = record(await get('https://api.bilibili.com/x/web-interface/nav', headers))
  const imgUrl = wireString(field(field(j.data,'wbi_img'),'img_url') ?? '')
  const subUrl = wireString(field(field(j.data,'wbi_img'),'sub_url') ?? '')
  const err = j?.code === 0 ? '' : `nav code=${j?.code} ${j?.message ?? ''}`
  return {
    imgKey: imgUrl.split('/').pop()?.split('.')[0],
    subKey: subUrl.split('/').pop()?.split('.')[0],
    err,
    isLogin: Boolean(field(j.data,"isLogin")),
  }
}

export function wbiSign(params:Record<string,unknown>, imgKey:string, subKey:string) {
  const mixinKey = getMixinKey(imgKey + subKey)
  const p:Record<string,unknown> = { ...params, wts: Math.round(Date.now() / 1000) }
  const query = Object.keys(p)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(p[k]).replace(/[!'()*]/g, ''))}`)
    .join('&')
  // md5 只为了 w_rid，与安全无关；node:crypto 的 createHash 是同步的
  const w_rid = createHash('md5').update(query + mixinKey).digest('hex')
  return query + '&w_rid=' + w_rid
}

// ── 元数据 ─────────────────────────────────────────────────────────────
// p = 第几个分P（从 1 起）。多 P 视频的 duration 是全部 P 的总和，必须按 pages[p-1] 取单 P 时长。
export async function viewOf({ get }:Transport, bv:string, p:unknown = 1) {
  const j = record(await get(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bv)}`))
  // 9-4：错误码翻译——删除(-404)/私密(-403)/会员(-10403)/转码中(-22007)各有中文说明
  if (j.code !== 0) throw new Error(biliCodeReason(j.code, j.message))
  if(j.data==null || typeof j.data!=='object') throw new TypeError('视频元数据格式错误')
  const d = record(j.data)
  if(d.pages!=null && !Array.isArray(d.pages)) throw new TypeError('分P列表格式错误')
  const pages:unknown[] = Array.isArray(d.pages) ? d.pages : []
  // 2026-11-01 分P 守卫：旧写法 `p < 1 || p > pages.length` 对 NaN 两边都是 false，
  //   NaN 会一路落进 pages[NaN-1]=undefined 再被 `?? pages[0]` 兜成 P1 —— 静默给出
  //   P1 的数据（"NaN"/"abc"/"2.7" 同理，CLI 的 --p 到手是字符串，全撞这个坑）。
  //   所以先把 p 归一成数字再判「必须是正整数」；后续取页与返回值一律用归一后的 pn，
  //   否则 "2.7" 这类会在 pages[1.7] 上再次静默回落到 P1。
  const pn = Number(p)
  if (!Number.isInteger(pn) || pn < 1) {
    const shown = typeof p === 'string' ? `"${p}"` : String(p)
    throw new Error(`分P 参数必须是 1 起的正整数：拿到的是 p=${shown}`)
  }
  if (pages.length && pn > pages.length) {
    throw new Error(`分P 超出范围：共 ${pages.length} 个，p=${pn}`)
  }
  const page = record(pages[pn - 1] ?? pages[0])
  return {
    aid: d.aid,
    cid: page?.cid,
    p: pn,
    pages: pages.length || 1,
    title: d.title,
    dur: page?.duration ?? d.duration,
    owner: field(d.owner,"name") ?? '',
    ownerMid: field(d.owner,"mid"),
    view: field(d.stat,"view"),
    reply: field(d.stat,"reply"),
    desc: d.desc ?? '',
  }
}

/**
 * 评论抓取的三道上限。写死在这里，不许为了「拿全」去掉：
 *   pageSize 是单页 ps 上限，maxPages/maxTop 挡深翻页风控，maxSubsPerRoot 挡 500 楼的贴。
 *   导出给判据真取值，避免夹具里另抄一份数字。
 */
// Compatibility binding for peek/view and old direct callers; transport only.
export { REPLY_LIMITS } from './comments.mjs'
export function commentsSource({ get, clip }:Transport & {clip:(s:string)=>string}) {
  return {
    rootPage: (aid:number, next:number, ps:number) => get(`https://api.bilibili.com/x/v2/reply/main?type=1&oid=${aid}&mode=3&next=${next}&ps=${ps}`),
    replyPage: (aid:number, root:number, ps:number, pn:number) => get(`https://api.bilibili.com/x/v2/reply/reply?type=1&oid=${aid}&root=${root}&ps=${ps}&pn=${pn}&nohot=1`),
    clip, pause: () => sleep(jitter(400, 300)),
  }
}
export function topComments(transport:Transport & {clip:(s:string)=>string}, aid:number, want:unknown, opts:CommentOptions = {}) {
  return collectComments(commentsSource(transport), aid, want, opts)
}

// ── 字幕 + 三判据 ──────────────────────────────────────────────────────
export async function fetchSubtitle({ get, ua }:Transport & {ua:string}, aid:unknown, cid:unknown, headers:Headers) {
  const notes = []
  let retryAuthorized = true
  let attempts = 0
  let navErr = ''
  for (let i = 0; i < 2; i++) {
    attempts++
    if (i > 0) await sleep(jitter(400, 300))
    const k = await wbiKeys({ get }, headers)
    // nav 失败时 wbi key 是空的：把原因记下来，别让它伪装成「无字幕轨」
    if (!k.imgKey || !k.subKey) {
      navErr = k.err || 'nav 没给 wbi 签名 key'
      notes.push(`第 ${i + 1} 次：${navErr}`)
      break
    }
    if (k.err && !k.isLogin) notes.push(`${k.err}（未登录）`)
    const q = wbiSign({ aid, cid }, k.imgKey, k.subKey)
    const j = record(await get(`https://api.bilibili.com/x/player/wbi/v2?${q}`, headers))
    if (j?.code !== 0) {
      const hint = j?.code === -101 ? '（凭证可能过期，重新 login 或换 --cred）' : ''
      notes.push(`第 ${i + 1} 次：wbi/v2 code=${j?.code} ${j?.message ?? ''}${hint}`)
      break
    }
    const rawSubs=field(field(j.data,"subtitle"),"subtitles");
    if(rawSubs!=null && !Array.isArray(rawSubs)) throw new TypeError('字幕轨列表格式错误')
    const subs:unknown[] = Array.isArray(rawSubs) ? rawSubs : []
    const selected = subs.find((s) => field(s,"subtitle_url"))
    const track = record(selected)
    if (!selected) {
      // 「无字幕轨」是确定结果，重试不会变；只有请求本身出错才值得再来一次
      notes.push(`第 ${i + 1} 次：无字幕轨`)
      break
    }
    const subtitleUrl = wireString(track.subtitle_url)
    const url = subtitleUrl.startsWith('//') ? 'https:' + subtitleUrl : subtitleUrl
    const sj = record(await get(url, { 'User-Agent': ua }))
    // A fetched subtitle file can be legitimately empty. Keep that distinct from a missing
    // file/body or a rejected request so sub can report its empty-track receipt, while text
    // can advance without spending another upstream request on the very same blank track.
    if (sj?.code !== undefined && sj.code !== 0) {
      // -101 explicitly requires login: stop anonymous retries but allow the caller's
      // existing one-time authorized lookup, which may return a different track URL.
      retryAuthorized = sj.code === -101
      notes.push(`第 ${i + 1} 次：字幕正文请求失败 code=${sj.code}`)
      break
    }
    const cues = sj?.body
    if (cues == null) {
      notes.push(`第 ${i + 1} 次：响应缺少字幕正文`)
      continue // Preserve the previous bounded retry for an incomplete response.
    }
    // Do not discard valid dialogue because a neighbouring cue is malformed. Keep its
    // position/time in wire formats, but never stringify a missing/foreign content value.
    const rows:unknown[]|null = Array.isArray(cues) ? cues : null
    const clean = rows ? rows.map((cue) =>
      typeof field(cue,'content') === 'string' ? {...record(cue),content:wireString(field(cue,'content'))} : { from: field(cue,'from'), to: field(cue,'to'), content: '' }
    ) : null
    if (!clean || (readableCaptionCount(clean) === 0 && rows?.some(cue => typeof field(cue,'content') !== 'string'))) {
      retryAuthorized = false
      notes.push(`第 ${i + 1} 次：字幕正文格式无效`)
      break
    }
    return { ok: true, text: clean.map(cue => cue.content).join(''), cues: clean, lan: track.lan, tries: i + 1, notes }
  }
  return { ok: false, text: '', notes, retryAuthorized, why: `试了 ${attempts} 次都没拿到（${notes.join('；')}）` }
}

/**
 * 弹幕 XML（comment.bilibili.com/{cid}.xml）。
 * 这个接口返回不带 content-encoding 头的 deflate 流，fetch 不会自动解——所以下面有四种解压兜底。
 * @param {{ua: string}} base
 * @param {number|string} cid
 */
export async function fetchDanmakuXml({ ua }:{ua:string}, cid:number|string) {
  const deadline = AbortSignal.timeout(API_REQUEST_TIMEOUT_MS) as {readonly aborted:boolean}
  const r = await fetch(`https://comment.bilibili.com/${cid}.xml`, {
    headers: { 'user-agent': ua, referer: `https://www.bilibili.com/video/BV1/` }, signal: deadline,
  }).catch((e:unknown)=>{if(deadline.aborted)throw new Error('弹幕请求超时');throw e})
  if (!r.ok) throw new Error(`弹幕接口 HTTP ${r.status}`)
  const buf = Buffer.from(await r.arrayBuffer().catch((e:unknown)=>{if(deadline.aborted)throw new Error('弹幕请求超时');throw e}))
  let xml = buf.toString('utf8')
  // 该接口返回不带 content-encoding 头的 deflate 流，fetch 不自动解
  if (!xml.includes('<d ') && !xml.includes('<i>')) {
    for (const fn of ['inflateRawSync', 'inflateSync', 'gunzipSync', 'brotliDecompressSync'] as const) {
      try {
        const out = zlib[fn](buf).toString('utf8')
        if (out.includes('<d ') || out.includes('<i>')) { xml = out; break }
      } catch { /* 试下一种 */ }
    }
  }
  return xml
}
