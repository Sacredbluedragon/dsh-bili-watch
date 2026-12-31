/** CLI delivery of automatic BV reading; acquisition and text publication retain their own facts. */
import {contentGuide, guideNote} from './text-evidence.mjs'
import {readingBody} from './cue-text.mjs'
import {cacheNotice} from './text-notice.mjs'
import type {BvTextResult} from './bv-text.mjs'
import type {Caption,Speech} from './text-acquisition.mjs'
import type {createTextDelivery} from './text-delivery.mjs'
type Delivery = ReturnType<typeof createTextDelivery>
type Options = Parameters<Delivery['emitText']>[0] & {step?:number|string; verify?:boolean; noTime?:boolean}
type Payload = Parameters<Delivery['emitText']>[1] & {lan?:string|null; warnings?:unknown; contentEvidence?:unknown; empty?:boolean; reason?:string; timeline?:{source?:string;exact?:boolean;step?:number|string}}
type View = {p:number;dur:number;title:string;owner:string;pages:number}
type Subtitle = Caption & {lan?:string|null}
type Transcript = Speech & {text?:string;cached?:boolean;noCues?:boolean;cues?:Caption['cues']}
type Ports = {
  videoMeta(bv:string,v:View):Payload['video'];
  emitText(opts:Options,payload:Payload,trust?:Parameters<Delivery['emitText']>[2]):boolean;
  printText:Delivery['printText'];
  done():void; error(s:string):void; rawError(s:string):void; track(s:string):void;
  safeError(s:string):string; fail():void; sendFrame(path:string):boolean; nextStepPrefix:string;
}
export function deliverBvReading(bv:string,v:View,opts:Options,formatted:boolean,result:BvTextResult<Subtitle,Transcript>,io:Ports):void {
  // Deliver the normalized result, preserving stdout/stderr and host IPC distinctions.
  const { origin } = result
  if (result.kind === 'subtitle') {
    const { caption:s, document, auth, quality:c, bait, check, frame } = result
    const guide=contentGuide('subtitle',s.text,v.dur,c,bait,!!opts.verify,frame)
    io.error('⚠ '+guideNote(guide))
    const via = auth ? '字幕（带凭证）' : '字幕（匿名）'
    if (io.emitText(opts, {
      video: io.videoMeta(bv, v),
      source: origin.source,
      lan: s.lan ?? null,
      timeline: origin.timeline,
      cues: opts.format === 'json' ? document.wire() : document.raw,
      text: s.text,
      warnings: check ? { suspect: bait.suspect, reasons: bait.reasons, ...check } : undefined,
      contentEvidence:guide,
    }, { ...(frame ? {frame} : {}), guide })) {
      io.done()
      return
    }
    io.track(`[track] ${via}: ok ${s.text.length} 字（语速 ${c.sp.rate ?? '?'} 字/秒，关键词 ${c.ks.hit}/${c.ks.total}）`)
    // A1：默认 text 格式带时间码，--no-time 退回纯文本
    const _noTime = !!(opts && opts.noTime)
    if (!_noTime && !origin.timeline.exact) io.error('⚠ 字幕时间轴不完整，仅显示已知起点')
    io.printText(document.read(_noTime), { ...opts, _noFrameCheck: !bait.suspect }, bv, 'text', v.p)
    io.done()
    return
  }
  if (result.kind === 'asr') {
    const { speech:a, bait:asrBait, quality } = result
    const guide=contentGuide('asr',a.text??'',v.dur,quality,asrBait,!!opts.verify)
    io.error('⚠ '+guideNote(guide))
    const rate = v.dur > 0 ? Number(a.chars) / v.dur : 0
    opts.costCached = !!a.cached
    if (io.emitText(opts, {
      video: io.videoMeta(bv, v),
      source: origin.source,
      timeline: origin.timeline,
      text: a.text,
      contentEvidence:guide,
    }, { suspect: asrBait.suspect, guide })) {
      io.done()
      return
    }
    io.track(`[track] 转写: ok ${a.chars} 字（${rate.toFixed(1)} 字/秒${a.cached ? '，缓存命中' : ''}；机器转写，专有名词可能有错）`)
    // B4：这句只在 text 默认路径（emitText 的 json 出口已经 return）。带 ⚠ 才会被
    //   工具层 filter(⚠) 回灌给模型；上面那条 [track] 不带 ⚠，AI 一条都看不到。
    if (a.cached) io.track(`[track] ${cacheNotice(a.cached)}`)
    // A1 补充：老缓存（没有 .cues.json）时在 stderr 说一句，别在正文里吵
    if (a.cached && a.noCues && !opts?.dataOnly) {
      io.error('（这份转写缓存缺少可用的时间码，本次仅返回正文）')
    }
    // A1：默认 text 格式带时间码，--no-time 退回纯文本；缓存命中时可能没有 cues
    const _noTime = !!(opts && opts.noTime)
    io.printText(readingBody(a.text ?? "",a.cues,_noTime), { ...opts, _noFrameCheck: true }, bv, 'asr', v.p)
    io.done()
    return
  }
  if (result.kind === 'ocr') {
    const { ocr:rOcr, dir:frameDir } = result
    if (rOcr.kind === 'partial') io.error(`⚠ ${rOcr.why}`)
    if (io.emitText(opts, {
      video: io.videoMeta(bv, v),
      source: origin.source,
      timeline: { ...origin.timeline, step: opts.step ?? 'auto' },
      text: rOcr.text,
    })) {
      io.done()
      return
    }
    io.track(`[track] 画面 OCR: ok（${frameDir}；这是画面上的字，不是口播内容）`)
    io.printText(rOcr.text, opts, bv, 'ocr', v.p)
    io.done()
    return
  }
  const { verifiedFrame, nextStep, note } = result
  const frameSentToHost = Boolean(verifiedFrame && io.sendFrame(verifiedFrame))
  if (formatted) io.emitText(opts, {
    ok: false,
    video: io.videoMeta(bv, v),
    source: origin.source,
    timeline: origin.timeline,
    text: null,
    empty: true,
    reason: 'no-subtitle-no-asr-no-ocr',
    note: io.safeError(note),
    nextStep,
  })
  // N05-B3（2026-10-27 改）：全 miss 在 text 模式同样是失败。原来只有 json/md（emitText 命中上面那个 if）
  //   才置退出码，text 模式一路 rc=0，工具层据此判 ok=true，把「没有文本」当成成功返回。
  //   帧目录照样抽出来交给模型读图，但退出码必须说清楚这次没拿到文字。
  io.fail()
  if (!formatted) {
    // 等到抽帧与解码结果确定后再发唯一的下一步；同源前缀让工具层将这行提到失败输出最前。
    if (verifiedFrame && !frameSentToHost) io.rawError(io.nextStepPrefix + nextStep)
    else if (!verifiedFrame) io.error(io.nextStepPrefix + nextStep)
    io.error(`[bili-watch] 指引：${note}`)
  }
}
