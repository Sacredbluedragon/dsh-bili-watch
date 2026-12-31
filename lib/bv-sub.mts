import {guideNote,type ContentGuide} from './text-evidence.mjs'
// Explicit official subtitles: selected-page source, result/format policy and delivery plan.
// Automatic text uses its own acquisition cascade; do not infer its fallback from this result.
import {cueRows,captionDocument} from './cue-text.mjs';
type Cue = {readonly from?:unknown;readonly to?:unknown;readonly content?:unknown;readonly text?:unknown}|null|undefined;
type View = {readonly aid:number;readonly cid:number|undefined;readonly p:number;readonly pages:number;readonly title:string;readonly owner:string;readonly dur:number};
type Source = {readonly ok:false;readonly why:string}|{readonly ok:true;readonly text:string;readonly cues?:readonly Cue[];readonly lan?:string|null;readonly tries:number};
type Format = 'json'|'srt'|'md'|'txt';
type Ports<V extends View> = {
 select():Promise<V>;
 announce(v:V):void;
 fetch(v:V):Promise<Source>;
 guide?(v:V,text:string):ContentGuide;
 videoMeta(bv:string,v:V):unknown;
 markdown(cues:readonly Cue[],meta:{bv:string;p:number;title:string;up:string;dur:number;lan:string;notes?:string[]}):{text:string;count:number};
};
type Options = {readonly format:string;readonly out:string;readonly noTime:boolean;readonly authenticated:boolean};
type Delivery<V extends View> =
 |{kind:'failed';why:string;hints:readonly string[]}
 |{kind:'empty';notice:string;json:string|null}
 |{kind:'read';video:V;sourceText:string;text:string;tries:number;lan:string|null;timingIncomplete?:true}
 |{kind:'data';format:Format;text:string;target:string;annotation:string};
function dataFormat(format:string):format is Format{return format==='json'||format==='srt'||format==='md'||format==='txt';}
export async function explicitSubtitle<V extends View>(bv:string,options:Options,io:Ports<V>):Promise<Delivery<V>>{
 const v=await io.select();
 io.announce(v);
 // The same selected view supplies request identity, metadata, and all time links.
 const s=await io.fetch(v);
 if(!s.ok){
  const target=v.p>1?bv+' --p '+v.p:bv;
  const hints=/无字幕轨/.test(s.why)
   ?['  该视频无 AI 字幕，可用 text 走本地转写：node look.mjs text '+target]
   :['  '+(options.authenticated?'换匿名再试：':'有凭证可加 --cred：')+'node look.mjs sub '+target+(options.authenticated?'':' --cred <凭证>'),
      '  无字幕轨时走：node look.mjs text '+target+'（ASR → OCR）'];
  return {kind:'failed',why:s.why,hints};
 }
 const cues=Array.isArray(s.cues)?s.cues:[];
 const format=options.format;
 const document=captionDocument(cues,s.text);
 const usable=document.usable;
 const timeline=document.timeline;
 const guide=(format==='json'||format==='md')?io.guide?.(v,s.text):undefined;
 const jsonPayload=()=>({video:io.videoMeta(bv,v),lan:s.lan??null,timeline,...(guide?{contentEvidence:guide}:{})});
 if(usable===0){
  // Empty is a successful read, never a successful write. JSON alone carries an stdout receipt.
  const json=format==='json'?JSON.stringify({...jsonPayload(),cues:[],empty:true,written:false,reason:'subtitle-track-empty'},null,2):null;
  return {kind:'empty',notice:options.out?'⚠ 字幕轨为空（0 条可用文案）；本次未写指定输出文件，原有文件保持不动。':'',json};
 }
 if(!dataFormat(format)){
  return {kind:'read',video:v,sourceText:s.text,text:document.read(options.noTime),tries:s.tries,lan:s.lan??null,...(!document.timeline.exact?{timingIncomplete:true}: {})};
 }
 let text:string,annotation:string;
 switch(format){
  case 'srt':
   if(!timeline.exact)return {kind:'failed',why:'字幕时间码不完整或不可靠，SRT 无法表示；请改用 --format txt 或 --format md 导出正文（未写入目标）',hints:[]};
   text=cueRows(cues,'srt').text;annotation=usable+' 条，官方时间戳';break;
  case 'txt': {const r=cueRows(cues,'plain');text=r.text;annotation=r.count+' 行，纯文本';break;}
  case 'md': {const r=io.markdown(cues,{bv,p:v.p,title:v.title,up:v.owner,dur:v.dur,lan:s.lan??'',notes:[...(!timeline.exact?['时间轴：不完整，仅链接已知起点']:[]),...(guide?[guideNote(guide)]:[])]});text=r.text;annotation=r.count+(timeline.exact?' 条，时间戳可跳回原片':' 条，时间轴不完整');break;}
  case 'json': {const wire=document.wire();text=JSON.stringify({...jsonPayload(),cues:wire},null,2);annotation=wire.length+' 条';break;}
 }
 // --out permission/value already validated by the entry output contract. No receipt until actual write.
 return {kind:'data',format,text,target:options.out,annotation};
}
import {type credibility} from './text-evidence.mjs'
import type {createTextDelivery} from './text-delivery.mjs'
type TextDelivery=ReturnType<typeof createTextDelivery>
type DeliverPorts<V extends View>={say(s:string):void;error(s:string):void;fail():void;printText:TextDelivery['printText'];dataText:TextDelivery['dataText'];credibility(v:V,text:string):ReturnType<typeof credibility>;readingGuide(v:V,text:string):ContentGuide}
export function deliverExplicitSubtitle<V extends View>(bv:string,opts:Parameters<TextDelivery['printText']>[1]&{noTime?:boolean},r:Delivery<V>,io:DeliverPorts<V>):void{
  if (r.kind === 'failed') {
    io.say(`\n✗ 字幕取不到：${r.why}`)
    for (const hint of r.hints) io.say(hint)
    io.fail()
    return
  }
  if (r.kind === 'empty') {
    if (r.notice) io.error(r.notice)
    if (r.json !== null) io.printText(r.json, { ...opts, dataOnly: true }, bv, 'sub-json')
    else io.say('\n✓ 字幕轨为空（0 条可用文案），不写空文件')
    return
  }
  if (r.kind === 'data') {
    const kind = 'sub-' + r.format
    io.dataText(r.text, opts, bv, kind, r.target, r.annotation)
    return
  }
  if (r.timingIncomplete && !opts.noTime) io.error('⚠ 字幕时间轴不完整，仅显示已知起点')
  const c = io.credibility(r.video, r.sourceText)
  // Official source is stronger evidence than the optional rate/keyword hints.
  io.say(`\n字幕取到了：${r.sourceText.length} 字（第 ${r.tries} 次，lan=${r.lan ?? '?'}）`)
  if (c.sp.rate != null) {
    io.say(`  提示 · 语速 ${c.sp.rate} 字/秒${c.sp.ok ? '' : '（不在 2.0–8.5 常见口播区间，字幕本身仍可用）'}`)
  }
  io.say(
    c.ks.total === 0 ? '  提示 · 标题和 UP 名称中没有可比对的关键词' :
    `  提示 · 关键词重合 ${c.ks.hit}/${c.ks.total}${c.ks.hits.length ? `（${c.ks.hits.join('、')}）` : ''}${c.ks.hit === 0 ? '（零命中，可能标题与主题词不同）' : ''}`,
  )
  io.say(guideNote(io.readingGuide(r.video,r.sourceText)))
  io.printText(r.text, opts, bv, 'sub', r.video.p)
}
