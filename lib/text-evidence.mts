// Interpret the same source identifiers as the published payload. No extra producer-side classification.
type Origin = 'official-subtitle' | 'asr-estimate' | 'generic-asr' | 'frame-ocr' | 'frames-for-vision';
type Claim = 'caption' | 'speech' | 'screen' | 'vision';
const rules = {
  'official-subtitle': { accepts: ['subtitle'], claim: 'caption' },
  'asr-estimate': { accepts: ['asr'], claim: 'speech' },
  'generic-asr': { accepts: ['text','asr'], claim: 'speech' },
  'frame-ocr': { accepts: ['ocr'], claim: 'screen' },
  'frames-for-vision': { accepts: ['vision'], claim: 'vision' },
} satisfies Record<Origin,{accepts: string[]; claim: Claim}>;
type FrameCheck = { ok?: unknown; flagFirst?: unknown; first?: unknown; overlap?: unknown; why?: unknown };
type BigramCounts = { subtitle?: unknown; frame?: unknown };
const validCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
type Decision = { note: string; detail?: string };
type Acquisition = { suspect?: boolean; frame?: Decision };
// The two views receive this one decision. Details belong in diagnostics, not the export.
export function assessFrameCheck(check?: FrameCheck | null, counts?: BigramCounts): Decision {
  if (check == null) return { note: '未做画面核对' };
  if (check.ok === false) return { note: '画面核对未完成', detail: typeof check.why === 'string' ? check.why : '' };
  const unknown = { note: '画面比对结果未知' };
  if (check.ok !== true) return unknown;
  const first = typeof check.first === 'string' ? check.first : '';
  if (check.flagFirst === true) return { note: '最先读出的画面文字含可疑标记，未验证口播', detail: first.slice(0, 60) };
  // A zero legacy overlap can mean no comparable bigram on either side, not measured disagreement.
  const subtitle = counts?.subtitle, frame = counts?.frame;
  if (!validCount(subtitle) || !validCount(frame)) return unknown;
  if (subtitle === 0 && frame === 0) return { note: '字幕和画面均无可比对文字，未验证口播' };
  if (subtitle === 0) return { note: '未取得可比对的字幕文字，未验证口播' };
  if (frame === 0) return { note: '未取得可比对的画面文字，未验证口播' };
  const value = check.overlap;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return unknown;
  const pct = '重合度 ' + (value * 100).toFixed(1) + '%';
  if (value < 0.05) return { note: '画面文字与字幕重合度低，未验证口播', detail: pct + (first ? '，画面文字「' + first.slice(0, 50) + '」' : '') };
  return { note: '已比对画面文字，未验证口播', detail: pct };
}
const known = (o: unknown): o is Origin => typeof o === 'string' && Object.hasOwn(rules, o);
export function evidenceNotes(source: unknown, origin: unknown, trust?: Acquisition, hasBody?: boolean): string[] {
  // New/contradictory products may still deliver their body; don't silently infer speech or a clock.
  if (!known(origin) || typeof source !== 'string' || !rules[origin].accepts.includes(source)) return ['来源：未确认'];
  const claim = rules[origin].claim;
  switch (claim) {
    case 'caption': {
      const items = ['来源：' + source + '（字幕轨）'];
      if (trust?.frame) items.push('字幕可疑；' + trust.frame.note);
      if (hasBody === false) items.push('字幕轨没有可读正文');
      return items;
    }
    case 'speech': return ['来源：' + source + '（机器转写）', '时间轴：估算（不是官方字幕）；本导出无逐句时间码', ...(trust?.suspect ? ['转写可疑；未做画面核对'] : [])];
    case 'screen': return ['来源：ocr（画面文字，不是口播）'];
    case 'vision': return ['来源：vision（未取得文字）'];
    default: { const missing: never = claim; return missing; }
  }
}

type RateLimits={subRateMin10:number;subRateMax10:number}
type ContentView={title:string;owner:string;dur:number}
type Quality=ReturnType<typeof credibility>
type FrameBatch={slots:{file:string;second:number|null;hash:string;slot:number}[];dir:string;cached?:boolean}
type FrameObservation={lines:{text:string;state:'text'|'blank'|'unreadable'|'unverified'}[];why:string|null}
type FramePorts<B extends FrameBatch>={unavailable():string|null;peek():Promise<B>;ocr(r:B):Promise<FrameObservation>}
export function extractKeywords(...texts: readonly string[]) {
  const s = texts.filter(Boolean).join(' ')
  const out = new Set<string>()
  for (const m of s.matchAll(/[A-Za-z][A-Za-z0-9._-]{1,30}/g)) {
    const w = m[0].toLowerCase()
    if (w.length >= 2) out.add(w)
  }
  for (const m of s.matchAll(/[\u4e00-\u9fa5]{2,}/g)) {
    const run = m[0]
    for (let i = 0; i + 2 <= run.length; i++) out.add(run.slice(i, i + 2))
    for (let i = 0; i + 3 <= run.length; i++) out.add(run.slice(i, i + 3))
  }
  return [...out]
}
const normKey = (s:unknown) => String(s ?? '').toLowerCase().replace(/[\s\u3000.,:;!?'"“”‘’()（）[\]【】\-_/\\|·~`]+/g, '')
export function keywordScore(subText:string, keywords:readonly string[]) {
  const t = normKey(subText)
  let hit = 0
  const hits = []
  for (const k of keywords) {
    const nk = normKey(k)
    if (nk.length >= 2 && t.includes(nk)) {
      hit++
      hits.push(k)
    }
  }
  return { hit, total: keywords.length, hits: hits.slice(0, 8) }
}
export function speedScore(subText:string, durSec:number, limits:RateLimits) {
  if (!durSec || durSec <= 0) return { ok: true, rate: null, why: '无时长，跳过语速判据' }
  const rate = subText.length / durSec
  const lo = limits.subRateMin10 / 10
  const hi = limits.subRateMax10 / 10
  const ok = rate >= lo && rate <= hi
  return { ok, rate: Math.round(rate * 10) / 10, why: ok ? '' : `${rate.toFixed(1)} 字/秒，超出 ${lo.toFixed(1)}–${hi.toFixed(1)} 正常口播区间` }
}
// ── 反钓鱼自查（2026-10-26 加，来源 BV19bna6NE7i 那类实验）──────────────
// 有些视频的标题/简介/字幕是故意错配的诱饵（画面放歌词、字幕讲假的日报），
// 只读字幕就会复述一套不存在的内容。默认不抽帧，只有字幕自己露出马脚才付抽帧成本。
const BAIT_WORD = /实验说明|实验\s*\d+\s*[/／]\s*\d+|这是实验|钓鱼视频|测试视频|诱饵| bait\b/i

function bigramSet(s:string) {
  const t = String(s || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '')
  const set = new Set<string>()
  for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2))
  return set
}

/** 可疑判据：语速不在口播区间、字幕自称实验/钓鱼，任一命中；关键词命中率低只在语速也异常时作为补充理由。 */
export function baitSignals(text:string, c:Quality, limits:RateLimits) {
  const reasons = []
  let speedBad = false
  if (c?.sp && typeof c.sp.rate === 'number' && Number.isFinite(c.sp.rate)) {
    const lo0 = limits.subRateMin10 / 10
    const hi0 = limits.subRateMax10 / 10
    if (c.sp.rate < lo0) { reasons.push(`语速 ${c.sp.rate} 字/秒（低于口播常见的 ${lo0}–${hi0}）`); speedBad = true }
    else if (c.sp.rate > hi0) { reasons.push(`语速 ${c.sp.rate} 字/秒（高于口播常见的 ${lo0}–${hi0}）`); speedBad = true }
  }
  if (BAIT_WORD.test(String(text || ''))) reasons.push('字幕自称「实验/钓鱼」')
  // 命中率不能单独触发：ASR 常把英文读成中文谐音（DeepSeek→deep sick），
  // 正常视频也会低命中（BV19dJQ6sE9F 命中 2/13、语速 5 字/秒）。
  if (speedBad && c?.ks && c.ks.total >= 8 && c.ks.hit / c.ks.total < 0.3) {
    reasons.push(`关键词只命中 ${c.ks.hit}/${c.ks.total}（字幕和标题/UP 对不上）`)
  }
  return { suspect: reasons.length > 0, reasons }
}

/** 可疑时抽 5 帧（复用 peek 的缓存）+ OCR，拿画面文字跟字幕对一遍。 */
export async function checkBaitFrames<B extends FrameBatch>(p:number, subtitleText:string, io:FramePorts<B>) {
  const unavailable=io.unavailable(); if(unavailable)return {check:{ok:false,why:unavailable}}
  try {
    const r = await io.peek()
    const observation = await io.ocr(r)
    const lines = observation.lines.filter(x => x.state === 'text')
    const observed={p, frames:r.slots.length, members:r.slots.map((x,i)=>({file:x.file,second:x.second,ocr:observation.lines[i]?.state ?? 'unverified'}))}
    if (!lines.length) return { check: { ok: false, observed, why: observation.why || (observation.lines.every(x => x.state === 'blank') ? '入选画面识别成功，但没有文字' : '入选画面没有可确认的文字（含无法读取或未核实项）') } }
    const frameText = lines.map((x) => x.text || '').join(' ')
    const first = String(lines.map((x) => String(x?.text || '').trim()).find(Boolean) || '')
    const a = bigramSet(subtitleText)
    const b = bigramSet(frameText)
    const small = Math.min(a.size, b.size)
    const shared = small ? [...a].filter((g) => b.has(g)).length : 0
    const overlap = small ? shared / small : 0
    return {
      counts: { subtitle: a.size, frame: b.size },
      check: {
        ok: true,
        overlap,
        observed,
        first,
        flagFirst: BAIT_WORD.test(first),
        frameText: frameText.slice(0, 400),
        dir: r.dir,
        cached: !!r.cached,
      },
    }
  } catch (e) {
    return { check: { ok: false, why: `抽帧/OCR 失败：${String(e instanceof Error?e.message:e).slice(0, 160)}` } }
  }
}

export function credibility(v:ContentView, text:string, limits:RateLimits) {
  const sp = speedScore(text, v.dur, limits)
  const ks = keywordScore(text, extractKeywords(v.title, v.owner))
  return { sp, ks, ok: sp.ok && ks.hit > 0 }
}


// Facts at automatic BV delivery, not a global environment or a producer callback.
// The selected page is already validated and the source is the acquisition result.
type AutoReading = Readonly<{
 view: Readonly<ContentView & {aid:number;p:number;cid:number|string|undefined}>;
 origin: 'official-subtitle'|'asr-estimate';
 text:string;
 verify:boolean;
}>
export function assessAutoReading(input:AutoReading, limits:RateLimits) {
 const quality=credibility(input.view,input.text,limits)
 const bait=baitSignals(input.text,quality,limits)
 return {quality,bait,requestFrames:input.origin==='official-subtitle'&&input.verify&&bait.suspect}
}

export type ContentGuide = {
 source:'subtitle'|'asr'; material:'readable'|'empty'; heuristics:{characters:number;duration:number|null;rate:number|null;keywordHits:number;keywordTotal:number;signals:string[]};
 frameCheck:{state:'not-requested'|'not-triggered'|'attempted';mayCost:boolean;note:string}; recommendation:string
}
export function contentGuide(source:ContentGuide['source'], text:string, dur:number, quality:{sp:{rate:number|null};ks:{hit:number;total:number}}, bait:{suspect:boolean;reasons:string[]}, verify:boolean, frame?:Decision):ContentGuide {
 const material=text.trim()?'readable':'empty'
 const attempted=source==='subtitle'&&bait.suspect&&verify&&frame!==undefined
 const state=attempted?'attempted':verify?'not-triggered':'not-requested'
 const note=attempted?frame.note:'未做画面核对'
 return {source,material,heuristics:{characters:text.length,duration:Number.isFinite(dur)&&dur>0?dur:null,rate:quality.sp.rate,keywordHits:quality.ks.hit,keywordTotal:quality.ks.total,signals:[...bait.reasons]},
 frameCheck:{state,mayCost:source==='subtitle'&&bait.suspect,note},
 recommendation:material==='empty'?'无可读正文，需补充材料':bait.suspect?'先读已有文字，疑点需另核原片；关键词/语速仅是线索，不证明内容真假':'先读已有文字；需要确认视觉细节时另核原片，关键词/语速仅是线索'}
}
export function guideNote(g:ContentGuide):string {
 return '阅读建议：'+g.recommendation+'；'+g.frameCheck.note+(g.frameCheck.state!=='attempted'&&g.frameCheck.mayCost?'；额外核对可能产生取帧/OCR成本':'')
}
