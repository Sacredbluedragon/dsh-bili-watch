// One automatic BV request, from its already-selected page to a delivery decision.
// The CLI owns effects and representation. Explicit sub/asr/ocr never enter this use case.
import { acquireText, ocrOutcome } from './text-acquisition.mjs'
import type { Caption, Speech, Origins, OcrRun, SpeechAction, Cost } from './text-acquisition.mjs'
import { selectedCid } from './frame-source.mjs'
import { captionDocument } from './cue-text.mjs'
import { assessAutoReading, assessFrameCheck } from './text-evidence.mjs'

type View = {readonly aid: number; readonly p:number; readonly cid:number|string|undefined; readonly dur:number; readonly title:string; readonly owner:string}
type Ready = {ok:boolean;stage?:string}
type Signals = {suspect:boolean;reasons:string[]}
type Credibility = {sp:{rate:number|null};ks:{hit:number;total:number}}
type Check = NonNullable<Parameters<typeof assessFrameCheck>[0]>
type Obs = {check:Check;counts?:NonNullable<Parameters<typeof assessFrameCheck>[1]>}
type Manifest = {bv?:string;p?:number;step?:number;scene?:boolean}
type Batch = {dir:string;files:string[];fileHashes:string[]}
type Decoded = {verified:string|null;total:number;ffmpegMissing:boolean}
type Existing = {dir:string;count:number;verified:string|null;ffmpegMissing:boolean;consistent:boolean;manifest:Manifest|null}
type Ocr = ReturnType<typeof ocrOutcome>
type RawSub = Caption & {lan?:string|null}
type RawSpeech = Speech & {text?:string;cached?:boolean;noCues?:boolean;cues?:Caption['cues'];why?:string;verify?:{suspect?:boolean;reasons?:string[]}|null}
type Run = {fast:boolean;formatted:boolean;verify:boolean;authorized:boolean;ffmpegBin:boolean;step:number;explicitFfmpeg:string;limits:Cost['limits'] & {maxFrames:number;asrTimeoutSec:number;subRateMin10:number;subRateMax10:number}}
export type BvTextResult<C extends RawSub,A extends RawSpeech> =
  | {kind:'subtitle';caption:C;document:ReturnType<typeof captionDocument>;auth:boolean;origin:Origins['subtitle'];quality:Credibility;bait:Signals;check:Check|null;frame:ReturnType<typeof assessFrameCheck>|undefined}
  | {kind:'asr';speech:A;origin:Origins['asr'];bait:Signals;quality:Credibility}
  | {kind:'ocr';ocr:Ocr;dir:string;origin:Origins['ocr']}
  | {kind:'vision';origin:Origins['vision'];note:string;nextStep:string;verifiedFrame:string|null}
type Ports<V extends View,C extends RawSub,A extends RawSpeech,B extends Batch> = {
  active():void; caption(v:V,auth:boolean):Promise<C>;
  checkFrames(v:V,s:string):Promise<Obs>; legacy(v:V):A|null|false|Promise<A|null|false>;
  readiness(k:'asr'|'ocr'):Ready; freeMB():number; speech(v:V,cacheOnly:boolean):Promise<A>;
  coverage(n:number|undefined,d:number):string|null; stageLabel(s:string|undefined):string;
  ocrStatus(r:Ready):string; fmtSec(s:number):string; track(s:string):void;
  grab(v:V):Promise<B>; ocr(b:B):Promise<OcrRun>; decode(b:Batch):Decoded;
  existing(v:V):Existing; proseMissCost():void; elapsed():number; freshFrames(v:V):Promise<Batch>;
  manifest(dir:string):Manifest|null; join(dir:string,file:string):string
}
const message=(e:unknown):string=>e instanceof Error?e.message:String(e)
const errText=(miss:Ocr|null,ready:boolean):string=>{
  if(!miss)return ready?'未能抽帧进行 OCR':'本机 OCR 环境不可用，未能识别画面文字'
  switch(miss.kind){
    case 'unknown':return 'OCR '+miss.why+'（这不代表图片一定损坏，也不能推翻一次真实的解码失败）'
    case 'crash':return 'OCR 进程失败：'+miss.why
    case 'failed':return '这批图片 OCR 识别未拿到文字：'+miss.why
    default:return 'OCR 未识别出画面文字'
  }
}

export async function bvText<V extends View,C extends RawSub,A extends RawSpeech,B extends Batch>(
  bv:string,v:V,r:Run,io:Ports<V,C,A,B>):Promise<BvTextResult<C,A>>{
  // Re-check between awaited effects. The host still owns process-tree cancellation.
  const effect=async<T,>(op:()=>Promise<T>):Promise<T>=>{io.active();const result=await op();io.active();return result}
  const track=(s:string)=>io.track('[track] '+s)
  let old:A|false|null=null,asr:Ready={ok:false},ocr:Ready={ok:false},mb=0
  let batch:B|null=null,frameError='',miss:Ocr|null=null
  const t=r.limits
  io.active()
  if(selectedCid(v.cid)===null)throw new Error('无法确认本次所选 P'+v.p+' 的 CID，未改用其他分集内容')
  return acquireText<C,A,Ocr,BvTextResult<C,A>>({
    authorized:r.authorized,caption:auth=>effect(()=>io.caption(v,auth)),
    async deliverCaption(s,auth,origin,document){
      const {quality,bait,requestFrames}=assessAutoReading({view:v,origin:origin.timeline.source,text:s.text,verify:r.verify},t)
      let observation:Obs|null=null
      if(bait.suspect){
        track('⚠ 字幕可疑：'+bait.reasons.join('；')+(r.verify?'':'（要看画面加 --verify）'))
        if(requestFrames){track('抽帧核对画面…');observation=await effect(()=>io.checkFrames(v,s.text))}
      }
      const check=observation?.check??null
      const frame=bait.suspect?assessFrameCheck(check,observation?.counts):undefined
      if(frame)track((r.verify?'⚠ ':'')+frame.note+(frame.detail?'：'+frame.detail:''))
      return {kind:'subtitle',caption:s,document,auth,origin,quality,bait,check,frame}
    },
    missCaption(why){track('字幕: miss（'+why+'）');if(!r.authorized&&/无字幕轨/.test(why))track('匿名未拿到字幕轨；登录后可拉 AI 字幕（node look.mjs login）')},
    async prepareSpeech(){
      io.active();old=!r.fast&&await effect(async()=>io.legacy(v));asr=old?{ok:true}:io.readiness('asr');ocr=io.readiness('ocr')
      const missing=[...(!r.ffmpegBin?['ffmpeg']:[]),...(!asr.ok?['asr']:[]),...(!ocr.ok?['ocr']:[])]
      if(missing.length)track('⚠ 本机缺：'+missing.join('、')+'（缺 ffmpeg / asr / ocr 时能走的分支仍走，缺的自动跳过；装依赖跑 node scripts/fetch-deps.mjs）')
      mb=io.freeMB()
      return {fast:r.fast,legacy:!!old,ready:asr.ok,duration:v.dur,limits:t,freeMB:mb}
    },
    speechPlan(action:SpeechAction){
      if(action==='duration')track('超过 '+Math.round(t.asrMaxSec/60)+' 分钟跳过本地转写，直接走抽帧 OCR（时长 '+io.fmtSec(v.dur)+'）')
      else if(action==='fast')track('转写: skip（--fast）')
      else if(action==='unavailable')track('转写: skip（环境不可用：'+io.stageLabel(asr.stage)+'）')
    },
    async speech(action){
      const probe=action==='probe-current'
      track(probe?'转写: 可用内存不足（'+Math.round(mb)+' < '+t.asrMemMB+' MiB），只核实本分集现有缓存，不抽音或推理':old?'已复用核实过的转写缓存，未重下音轨或运行模型':'转写: 开始（faster-whisper，最多等 '+Math.round(t.asrTimeoutSec/60)+' 分钟）…')
      return old||await effect(()=>io.speech(v,probe))
    },
    observeSpeech(a){if(a.ok){const note=io.coverage(a.chars,v.dur);if(note)track(note)}},
    deliverSpeech(a,origin){
      const {quality,bait}=assessAutoReading({view:v,origin:origin.timeline.source,text:a.text??'',verify:r.verify},t)
      if(bait.suspect)track('⚠ 转写可疑：'+bait.reasons.join('；')+'（机器转写本来就可能听错，本分支不会自动画面核对）')
      return {kind:'asr',speech:a,origin,bait,quality}
    },
    missSpeech(a){
      if(a.ok){
        if(a.verify?.suspect)track('转写: ⚠ 疑似幻觉（'+(a.verify.reasons||[]).join('；')+'），降级到抽帧/OCR')
        track('转写: 质量低（'+a.chars+' 字，'+(v.dur>0?Number(a.chars)/v.dur:0).toFixed(1)+' 字/秒），继续往下试')
      }else track('转写: miss（'+a.why+'）')
    },
    async screen(){
      io.active()
      if(!ocr.ok){track('画面 OCR: skip（'+io.ocrStatus(ocr)+'：'+io.stageLabel(ocr.stage)+'）');return null}
      track('画面 OCR: 抽帧…')
      try{batch=await effect(()=>io.grab(v))}catch(e){io.active();if(r.formatted)throw e;frameError=message(e);return null}
      const b=batch
      return ocrOutcome(await effect(()=>io.ocr(b)))
    },
    deliverScreen(result,origin){return {kind:'ocr',ocr:result,dir:batch!.dir,origin}},
    missScreen(result){miss=result;track('画面 OCR: miss（'+result.kind+(result.why?'：'+result.why:'')+'）')},
    async noText(origin){
      io.active()
      let dir=batch?.dir??'',rf=batch?io.decode(batch):null
      const existing=batch||rf?.total?null:io.existing(v)
      if(!r.formatted){
        io.proseMissCost()
        const matching=existing?.count&&(!existing.manifest||existing.consistent)
        if(!dir&&!frameError&&!matching&&r.ffmpegBin){
          track('兜底：这次没拿到文字，转入抽帧；帧目录由抽帧步骤输出（已耗时 '+io.elapsed()+'s）')
          try{const b=await effect(()=>io.freshFrames(v));dir=b.dir;rf=io.decode(b)}catch(e){io.active();frameError=message(e)}
        }
      }
      const mf=dir?io.manifest(dir):null
      const recBv=mf?.bv||bv,recP=Number.isFinite(mf?.p)?mf!.p!:v.p??1
      const step=Number.isFinite(mf?.step)?mf!.step!:r.step,scene=!!mf?.scene
      const ff=!r.formatted&&r.explicitFfmpeg?' --ffmpeg "'+r.explicitFfmpeg+'"':''
      const recover=(s:number,sc:boolean)=>'node tools/look.mjs frames '+recBv+' --p '+recP+(s>0?' --step '+s:'')+(sc?' --scene':'')+ff+' --fresh'
      const why=errText(miss,ocr.ok)
      let note:string,nextStep:string,verifiedFrame:string|null=null
      const install='node scripts/fetch-deps.mjs ffmpeg'
      if(rf?.verified){
        note=why+'。帧目录 '+dir+' 下的 '+rf.verified+' 已用 ffmpeg 解出像素、确认可打开。';verifiedFrame=io.join(dir,rf.verified);nextStep='read_image '+verifiedFrame
      }else if(rf&&rf.total>0){
        if(rf.ffmpegMissing){note=why+'。本机缺 ffmpeg，这批 '+rf.total+' 张图片尚未解码验证，无法判断能不能打开；不要去读未验证的图。装好 ffmpeg 后重跑 text；或设 BILI_WATCH_FFMPEG 指向 ffmpeg。';nextStep=install}
        else{note=why+'。帧目录 '+dir+' 下的 '+rf.total+' 张图片试遍都解不开（解码验证未通过），不要去读。原抽帧参数：step='+step+ (scene?'，scene 吸附':'，等间隔')+'。';nextStep=recover(step,scene)}
      }else if(existing&&existing.count>0){
        const mismatch=existing.manifest&&!existing.consistent?'；该批帧的 step/scene 与本次请求不一致':''
        const lead=why+'。磁盘上已有 '+existing.count+' 张缓存帧（目录 '+existing.dir+'）'
        if(existing.verified){note=lead+'，其中 '+existing.verified+' 已用 ffmpeg 解出像素、确认可打开'+mismatch+'。';verifiedFrame=io.join(existing.dir,existing.verified);nextStep='read_image '+verifiedFrame}
        else if(existing.ffmpegMissing){note=lead+'，但本机缺 ffmpeg，这批帧尚未解码验证，无法判断能不能打开；不要去读未验证的图'+mismatch+'。装好 ffmpeg 后重跑 text；或设 BILI_WATCH_FFMPEG 指向 ffmpeg。';nextStep=install}
        else{note=lead+'，但试遍都解不开（解码验证未通过），不要去读'+mismatch+'。';nextStep=recover(Number.isFinite(existing.manifest?.step)?existing.manifest!.step!:step,!!existing.manifest?.scene)}
      }else if(!r.formatted&&!r.ffmpegBin){note=why+'。本机缺 ffmpeg，无法抽帧。装好 ffmpeg 后重跑 text。';nextStep=install}
      else{
        note=why+'。本次未生成可读帧。'+(r.formatted?'生成帧后再用 read_image 读取。':'')
        const retry=frameError.startsWith('抽帧数超上限')?Math.ceil(v.dur/t.maxFrames):step
        nextStep='node tools/look.mjs frames '+bv+' --p '+(v.p??1)+(retry>0?' --step '+retry:'')+ff+(frameError.startsWith('ffmpeg 失败：')?' --fresh':'')
      }
      if(!r.formatted&&nextStep.endsWith(' --fresh')&&!frameError)note+='若重抽提示有无法确认归属的同名文件，先移开提示列出的文件，再重试。'
      if(frameError)note+='抽帧失败：'+frameError
      return {kind:'vision',origin,note,nextStep,verifiedFrame}
    }
  })
}
