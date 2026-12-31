// Automatic BV text acquisition. Each port performs one effect, never chooses its successor.
// Direct sub/asr/ocr do not use the cascade: their selected source is a user constraint.
import { asrAdmission } from './asr-admission.mjs';
import { hasSufficientSpeechCoverage } from './asr-coverage.mjs';
import { readableCaptionCount, subtitleTimeline, captionDocument } from './cue-text.mjs';
export type Caption = { ok: boolean; text: string; why?: string; cues?: Parameters<typeof readableCaptionCount>[0]; retryAuthorized?:boolean };
export type Speech = { ok: boolean; chars?: number; verify?: {suspect?: boolean}|null };
type Screen = { ok: boolean; text?: string; inferred?: number | null };
export type OcrRun = Screen & { why?:string; chars?:number|null; loadFail?:number|null; empty?:number|null; total?:number|null };
type OcrOutcome = { kind:'readable'|'partial'|'blank'|'failed'|'unknown'|'crash'; text:string; why:string };
export type SpeechAction = ReturnType<typeof asrAdmission>;
export type Cost = { fast: boolean; legacy: boolean; ready: boolean; duration: number | undefined;
  limits: {asrMaxSec:number; asrMemMB:number}; freeMB:number };
const origins = {
  subtitle:{source:'subtitle', timeline:subtitleTimeline([])},
  asr:{source:'asr',timeline:{exact:false,source:'asr-estimate',note:'无官方时间戳；按标点与字数估算'}},
  ocr:{source:'ocr',timeline:{exact:false,source:'frame-ocr'}},
  vision:{source:'vision',timeline:{exact:false,source:'frames-for-vision'}}
} as const;
export type Origins = typeof origins;
type Maybe<T> = Promise<T> | T;
interface Ports<C extends Caption,A extends Speech,O extends OcrOutcome,R=void> {
  authorized:boolean; caption(auth:boolean):Promise<C>; deliverCaption(s:C,auth:boolean,origin:typeof origins.subtitle, document:ReturnType<typeof captionDocument>):Maybe<R>;
  missCaption(why:string):void; prepareSpeech():Maybe<Cost>; speechPlan(action:SpeechAction):void;
  speech(action:'reuse'|'run'|'probe-current'):Promise<A>; observeSpeech(a:A):void; missSpeech(a:A):void;
  deliverSpeech(a:A,origin:typeof origins.asr):Maybe<R>;
  screen():Promise<O|null>; missScreen(o:O):void; deliverScreen(o:O,origin:typeof origins.ocr):Maybe<R>;
  noText(origin:typeof origins.vision):Maybe<R>;
}
export function readableOcr(o:Screen):boolean {
  return o.ok && !!o.text?.trim() && (o.inferred ?? 0)>0;
}
// Text mode only. peek's ordered JSON carries per-slot evidence, not a text transcript.
export function ocrOutcome(run:OcrRun):OcrOutcome {
  const no = (kind:OcrOutcome['kind'],why:string):OcrOutcome => ({kind,text:'',why});
  if (!run.ok) return no('crash', run.why || 'OCR 子进程失败');
  const {chars, loadFail, empty, total} = run;
  if (chars == null || loadFail == null || empty == null || total == null)
    return no('unknown','汇总缺失，无法确认识别结果');
  if (![chars,loadFail,empty,total].every(n=>Number.isSafeInteger(n) && n>=0) || total<1 || empty+loadFail>total)
    return no('unknown','汇总张数不一致，无法确认识别结果');
  if (loadFail===total) return no('failed', total+' 张图片全部解码/识别失败');
  if (chars===0 && loadFail>0) return no('failed', '未识别到文字，且 '+loadFail+'/'+total+' 张解码/识别失败');
  const lines = readableOcr(run);
  if (chars>0 && !lines) return no('unknown', '汇总字数大于 0，但出口没有实际识别行');
  if (chars===0 && !lines && empty===total) return no('blank','画面里没识别到文字');
  if (!lines || chars===0 || empty+loadFail===total)
    return no('unknown','汇总与识别行冲突，无法确认识别结果');
  return {kind:loadFail?'partial':'readable', text:run.text!,
    why:loadFail?'OCR 部分失败：'+loadFail+'/'+total+' 张解码/识别失败，已输出其余识别结果':''};
}
export async function acquireText<C extends Caption,A extends Speech,O extends OcrOutcome,R=void>(io:Ports<C,A,O,R>):Promise<R>{
  const anonymous = await io.caption(false);
  // A present but whitespace-only track is not a transport miss: never add a credentialed retry for it.
  const auth = !anonymous.ok && anonymous.retryAuthorized !== false && io.authorized;
  const caption = auth ? await io.caption(true) : anonymous;
  const document=captionDocument(caption.cues,caption.text);
  if (caption.ok && document.usable>0) return io.deliverCaption(caption,auth,{source:document.source,timeline:document.timeline},document);
  io.missCaption(caption.ok ? '字幕轨没有可读正文' : caption.why ?? '字幕不可用');
  const c = await io.prepareSpeech();
  const action = asrAdmission({via:'text',fast:c.fast,legacy:c.legacy,ready:c.ready},c.duration,c.limits,c.freeMB);
  io.speechPlan(action);
  if (action==='reuse' || action==='run' || action==='probe-current') {
    const a = await io.speech(action);
    io.observeSpeech(a);
    const duration = c.duration ?? 0;
    if (a.ok && hasSufficientSpeechCoverage(a.chars,duration) && !a.verify?.suspect)
      return io.deliverSpeech(a,origins.asr);
    io.missSpeech(a);
  }
  const o = await io.screen();
  if (o) {
    if (o.kind === 'readable' || o.kind === 'partial') return io.deliverScreen(o,origins.ocr);
    io.missScreen(o);
  }
  return io.noText(origins.vision);
}
