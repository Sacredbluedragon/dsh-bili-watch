import {deliverListJson,type ListPublicationPorts} from './list-publication.mjs'
import {videoMeta} from './video-meta.mjs'

type Entry = {t:number;text:string}
type Row = Entry & {hasTime:boolean;mode:number;size:number;color:number}
type Video = {cid:number;title:string;owner:string;dur:number;p:number;pages:number}
type Bucket<T extends Entry> = {start:number;end:number;raw:number;real:T[]}
type Options = {format:string;out:string}
type Ports = ListPublicationPorts & {
  view:(bv:string,p:number)=>Promise<Video>; xml:(cid:number)=>Promise<string>
  tuning:()=>{dmBucketSec:number;dmTop:number;unitLimit:number}
  clip:(text:string,limit:number)=>string;fmtSec:(sec:number)=>string
  info:(line:string)=>void
}
const message=(e:unknown)=>e instanceof Error?e.message:String(e)
const entities:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}
function decode(text:string):string{
  return text.replace(/&(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);/g,(original:string,key:string)=>{
    if(key[0]!=='#')return entities[key]??original
    const n=key[1]==='x'?parseInt(key.slice(2),16):Number(key.slice(1))
    // XML 1.0 Char ranges. Keep invalid references literal rather than throw.
    return n===9||n===10||n===13||n>=32&&n<=0xd7ff||n>=0xe000&&n<=0xfffd||n>=0x10000&&n<=0x10ffff?String.fromCodePoint(n):original
  })
}
export function parseDanmaku(xml:string):{blocked:boolean;all:Row[]}{
  // Require the actual root, not HTML italics or marker text inside a challenge.
  const document=xml.trim().replace(/^<\?xml\b[^?]*\?>\s*/,'').replace(/<!--[\s\S]*?-->/g,'').trim()
  const envelope=/^<i(?:\s+[^<>]*?)?\s*>([\s\S]*)<\/i\s*>$/.exec(document)
  if(!envelope)return {blocked:!/^<i(?:\s+[^<>]*?)?\s*\/>$/.test(document),all:[]}
  const all:Row[]=[]
  for(const match of envelope[1]!.matchAll(/<d\b([^<>]*)>([^<]*)<\/d\s*>/g)){
    const attr=/(?:^|\s)p\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(match[1]!)
    if(!attr)continue
    const [raw='',mode,size,color]=(attr[1]??attr[2]??'').split(',')
    const t=Number(raw)
    if(Number.isFinite(t))all.push({t,hasTime:raw.trim()!=='',mode:Number(mode)||0,size:Number(size)||0,color:Number(color)||0,text:decode(match[2]!)})
  }
  return {blocked:false,all}
}

// Presentation only. The raw danmaku JSON remains a source-order record.
export function inPlaybackRange(time:number, duration:number) {
  return Number.isFinite(time) && time >= 0 && (!(Number.isFinite(duration) && duration > 0) || time < duration)
}
export function rankDanmakuWindows<T extends Entry>(items:readonly T[], width:number, limit:number, duration:number, isSpam:(text:string)=>boolean) {
  const buckets = new Map<number,Bucket<T>>()
  let realTotal = 0
  for (const x of items) {
    const start = Math.floor(x.t / width) * width
    let b = buckets.get(start)
    if (!b) {
      const end = Number.isFinite(duration) && duration > 0 ? Math.min(start + width, duration) : start + width
      buckets.set(start, b = { start, end, raw: 0, real: [] })
    }
    b.raw++
    if (!isSpam(x.text)) { realTotal++; b.real.push(x) }
  }
  const avg = realTotal / Math.max(1, buckets.size)
  const peaks = [...buckets.values()].filter(b => b.real.length)
    .sort((a,b) => b.real.length - a.real.length || a.start - b.start).slice(0,limit)
  return { size:buckets.size, realTotal, avg, peaks }
}
function presentWindows(all:readonly Row[],width:number,limit:number,duration:number,info:(line:string)=>void,fmtSec:(sec:number)=>string){
  // 文本只建议能定位的区段；JSON 是原始采样，不改变其顺序、数量或时间。

  const located = all.filter(x => x.hasTime && inPlaybackRange(x.t, duration))
  if (located.length !== all.length) info(`有 ${all.length - located.length} 条时间缺失或不在可定位范围，不参与热区统计`)
  // 剔刷屏：归一化后单句占全片 >30% 且 ≥20 条 → 仪式弹幕
  const norm = (s:string) => s.replace(/[\s\p{P}\p{S}]/gu, '')
  const keyCounts:Record<string,number> = Object.create(null)
  for (const x of located) {
    const k = norm(x.text) || '<纯符号>'
    keyCounts[k] = (keyCounts[k] ?? 0) + 1
  }
  const spamKeys = Object.entries(keyCounts).filter(([, c]) => c >= 20 && c / located.length > 0.3).map(([k]) => k)
  const isSpam = (text:string) => { const k = norm(text); return k.length === 0 || spamKeys.some((s) => k.includes(s)) }
  const spamHits = located.filter((x) => isSpam(x.text)).length
  if (spamKeys.length) {
    info(`⚠️ 疑似刷屏波（已剔除；命中 ${spamHits} 条 / ${((spamHits / located.length) * 100).toFixed(0)}%）：`)
    for (const k of spamKeys) info(`     ${keyCounts[k]} 条  归一化: ${k.slice(0, 40)}`)
  }

  const {size,realTotal,avg,peaks} = rankDanmakuWindows(located, width, limit, duration, isSpam)
  info(`本次有记录的 ${size} 桶；剔刷屏后共 ${realTotal} 条，平均 ${avg.toFixed(1)} 条/桶`)
  if (!peaks.length) { info('没有可推荐的有效弹幕区段'); return }
  info(`\n--- 本次样本中靠前的 ${peaks.length} 段（按有效条数排序，同数按时间先后）---`)
  for (const b of peaks) {
    const hot = b.real.length >= 2 && b.real.length >= avg * 1.5 ? '🔥' : '  '
    info(`\n${hot} [${fmtSec(b.start)}–${fmtSec(b.end)}]  有效 ${b.real.length} 条（原始 ${b.raw} 条）`)
    const counts:Record<string,number> = Object.create(null)
    for (const x of b.real) counts[x.text] = (counts[x.text] ?? 0) + 1
    const ranked = Object.entries(counts).sort((a, b2) => b2[1] - a[1]).slice(0, 5)
    // 7-5：长文案截 30 字，同文案折叠成「文案×N」一行摘要，不重复进上下文
    const short = (t:string) => (t.length > 30 ? t.slice(0, 30) + '…' : t)
    info(`     弹幕: ${ranked.length ? ranked.map(([t, c]) => (c > 1 ? `${short(t)}×${c}` : short(t))).join(' | ') : '（无有效内容）'}`)
  }
  const allFreq:Record<string,number> = Object.create(null)
  for (const x of located) if (!isSpam(x.text) && x.text.length >= 2) allFreq[x.text] = (allFreq[x.text] ?? 0) + 1
  const topAll = Object.entries(allFreq).sort((a, b2) => b2[1] - a[1]).slice(0, 10)
  const short = (t:string) => (t.length > 30 ? t.slice(0, 30) + '…' : t)
  info(`\n全程高频弹幕（已剔刷屏）: ${topAll.map(([t, c]) => `${short(t)}×${c}`).join(' | ')}`)
  // 7-5：同文案刷屏聚合——单条文案 ≥10 次就折成一行摘要，避免几十条同文案原样进上下文
  const chants = Object.entries(allFreq).filter(([, c]) => c >= 10).sort((a, b2) => b2[1] - a[1]).slice(0, 5)
  if (chants.length) {
    info(`\n聚合折叠（同文案 ≥10 次，已折成摘要）:`)
    for (const [t, c] of chants) info(`  「${short(t)}」×${c} 条（其余 ${c - 1} 条重复已折叠）`)
  }
}

export function danmakuPayload(bv:string,v:Video,rows:readonly Row[],blocked:boolean,clip:(s:string)=>string){
  const items=rows.map(x=>({time:x.t,mode:x.mode,size:x.size,color:x.color,text:clip(x.text)}))
  return blocked
    ? { ok: false, source: 'danmaku', bv, cid: v.cid, count: 0, items: [], reason: 'danmaku-blocked-or-empty', video: videoMeta(bv, v) } as const
    : { ok: true, source: 'danmaku', bv, cid: v.cid, count: items.length, items, video: videoMeta(bv, v) } as const
}

export async function runDanmaku(bv:string,page:number,opts:Options,port:Ports):Promise<0|1>{
  const v=await port.view(bv,page), json=opts.format==='json',log=json?port.error:port.info
  if(!v.cid){log('✗ 无法获取弹幕：该视频缺少必要标识；请确认视频地址');return 1}
  log('弹幕热区: '+v.title+'  UP '+v.owner+'  时长 '+port.fmtSec(v.dur))
  let xml:string
  try{xml=await port.xml(v.cid)}
  catch(e){log('✗ 无法获取弹幕：'+message(e)+'；请稍后重试或确认该视频是否关闭弹幕');return 1}
  const {all,blocked}=parseDanmaku(xml), {dmBucketSec:width,dmTop:limit,unitLimit}=port.tuning()
  if(json){
    const payload=danmakuPayload(bv,v,all,blocked,s=>port.clip(s,unitLimit))
    return deliverListJson(opts.out,payload,port)
  }
  if(!all.length){
    if(blocked)port.error('✗ 无法解析弹幕数据；请稍后重试，或确认该视频是否允许读取弹幕')
    else port.info('未获取到弹幕：该视频可能已关闭弹幕，或当前没有弹幕')
    return blocked?1:0
  }
  port.info('拿到 '+all.length+' 条弹幕（XML 是采样集，绝对数不能当全集说）')
  presentWindows(all,width,limit,v.dur,port.info,port.fmtSec)
  return 0
}
