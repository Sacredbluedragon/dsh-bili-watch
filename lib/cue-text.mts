// Public JSON/SRT are legacy interchange formats. Human-readable clocks require actual evidence.
type Cue = { readonly content?: unknown; readonly text?: unknown; readonly from?: unknown; readonly to?: unknown } | null | undefined;
type Cues = readonly Cue[] | null | undefined;
type View = 'clock' | 'plain' | 'markdown' | 'srt';

// One eligibility fact for automatic stop, explicit empty-track receipts, and provenance notes.
// Explicit arrays, including [], take precedence over incidental concatenated text.
function cueBody(value:unknown):string { return String(value ?? '').trim(); }
export function readableCaptionCount(cues:Cues, fallback?:unknown):number {
  if (!Array.isArray(cues)) return cueBody(fallback) ? 1 : 0;
  return cues.reduce((n,c)=>n + (cueBody(c?.content) ? 1 : 0),0);
}

type Endpoint = { state:'known'; seconds:number } | {state:'missing'|'invalid'};
function endpoint(v:unknown):Endpoint {
  if(v==null || (typeof v==='string'&&v.trim()==='')) return {state:'missing'};
  if(typeof v!=='number' && typeof v!=='string') return {state:'invalid'};
  const n=Number(v);
  return Number.isFinite(n)&&n>=0&&Number.isSafeInteger(Math.floor(n)) ? {state:'known',seconds:n} : {state:'invalid'};
}
export function cueTiming(c:Cue) {
  const start=endpoint(c?.from), end=endpoint(c?.to);
  const range=start.state==='known'&&end.state==='known'
    ? (start.seconds<=end.seconds?'exact':'reversed') : 'incomplete';
  return {start,end,range};
}
// Blank rows keep their historical wire representation but cannot discredit a readable track.
export function subtitleTimeline(cues:Cues):{exact:boolean;source:'official-subtitle'} {
  return {exact:(cues??[]).every(c=>!cueBody(c?.content)||cueTiming(c).range==='exact'),source:'official-subtitle'};
}
const pad = (n: number, digits = 2) => String(n).padStart(digits, '0');
function srtTime(s: number, row: number): string {
  const ms = Math.max(0, Math.round((s || 0) * 1000));
  // Keep legacy endpoint defaults/rounding, but never emit a clock outside exact integer milliseconds.
  if (!Number.isSafeInteger(ms)) {
    throw new RangeError('第 ' + row + ' 条字幕的 SRT 时间码超出可表示范围；请保留原视频和分 P 参数，改用 --format txt 或 --format md 导出正文。');
  }
  return pad(Math.floor(ms / 3600000)) + ':' + pad(Math.floor(ms / 60000) % 60) + ':' +
    pad(Math.floor(ms / 1000) % 60) + ',' + pad(ms % 1000, 3);
}
// Number coercion is the historical wire contract. Malformed JSON object
// values can throw even during Number(); keep their legacy-compatible null
// representation after JSON serialization and preserve every readable row.
function compatibleNumber(value:unknown):number {
  try {return Number(value??0)} catch {return NaN}
}
export function subtitleWireCues(cues: Cues) {
  // Keep raw order, blank rows and the existing numeric defaults; do not feed these synthetic defaults into display.
  return (cues ?? []).map(c => {
    const timing=cueTiming(c);
    return { from: compatibleNumber(c?.from), to: compatibleNumber(c?.to), content: String(c?.content ?? ''),
      ...(cueBody(c?.content)&&timing.range!=='exact'?{timing}:{}) };
  });
}
export function cueRows(cues: Cues, view: View, bv = '', p = 1): { text: string; count: number } {
  const part = Number.isInteger(p) && p > 1 ? 'p=' + p + '&' : '';
  const lines: string[] = [];
  let count = 0;
  for (const [i, c] of (cues ?? []).entries()) {
    // ASR's alternate "text" belongs only to the plain/timed text renderer.
    const body = cueBody(c?.content ?? (view === 'clock' || view === 'plain' ? c?.text : ''));
    if (!body) continue;
    count++;
    if (view === 'srt') {
      const t=cueTiming(c);
      if(t.range!=='exact'||t.start.state!=='known'||t.end.state!=='known')
        throw new RangeError('第 '+(i+1)+' 条字幕的 SRT 时间码不完整或不可靠；请改用 --format txt 或 --format md 导出正文。');
      lines.push(String(count), srtTime(t.start.seconds, i + 1) + ' --> ' + srtTime(t.end.seconds, i + 1), body, '');
      continue;
    }
    if (view === 'plain') { lines.push(body); continue; }
    const t=cueTiming(c);
    const sec=t.start.state==='known'?Math.floor(t.start.seconds):null;
    const clock = sec === null ? '' : pad(Math.floor(sec / 60)) + ':' + pad(sec % 60);
    if (view === 'clock') lines.push(clock ? '[' + clock + '] ' + body : body);
    else if (!clock) lines.push('- ' + body);
    else lines.push('- ' + (bv ? '[' + clock + '](https://www.bilibili.com/video/' + bv + '?' + part + 't=' + sec + ')' : clock) + ' ' + body);
  }
  return { text: lines.join('\n') + (view === 'srt' ? '' : '\n'), count };
}

// The shared caption read contract: source, timing, eligibility and the raw body are
// interpreted once at source selection. Presentation cannot promote fallback values.
export function readingBody(text:string,cues:Cues,noTime:boolean):string {
  return !noTime&&cues?.length ? cueRows(cues,'clock').text : text;
}
export function captionDocument(cues:Cues,text:string) {
  return {
    source:'subtitle' as const, timeline:subtitleTimeline(cues),
    usable:readableCaptionCount(cues,text), raw:cues??[],
    wire:()=>subtitleWireCues(cues), read:(noTime:boolean)=>readingBody(text,cues,noTime),
  };
}
