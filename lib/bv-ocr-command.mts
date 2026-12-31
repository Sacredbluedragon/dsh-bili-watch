import {ocrOutcome} from './text-acquisition.mjs'
import {partSuffix} from './text-naming.mjs'
import type {OcrOptions,runOcr} from './frame-ocr.mjs'
import type {GrabOptions,View} from './bv-frames.mjs'
type Batch = {dir:string;cached?:boolean;frames:number;view:View;files:string[];fileHashes:string[];batchManifest:unknown}
import type {Cost} from './cost-line.mjs'
type DeliveryOptions={textOut?:string;textOutDerived?:boolean;deliveryCommand?:'ocr'}
export type OcrCommandOptions=GrabOptions & DeliveryOptions & {out?:string;format?:string;costT0?:number;structuredTarget?:string;result?:Record<string,unknown>}
type Readiness={ok:true}|{ok:false;head:string;detail:string;hint:string}
type Ports={
  readiness():Readiness;
  grab(bv:string,opts:GrabOptions):Promise<Batch>;
  run(dir:string,opts:OcrOptions):ReturnType<typeof runOcr>;
  say(s:string):void; log(s:string):void; error(s:string):void; fail():void;
  costOf(o:{t0?:number;frames:number;text:string;cached:boolean}):Cost; costProse(c:Cost):string;
  textOut(filename:string,explicitOut:string|undefined):string;
  print(text:string,opts:OcrCommandOptions,bv:string,kind:'ocr'|'ocr-frames',part?:number):void;
  warnForeign(bv:string,text:string):void;
}
type FrameOcrOptions=Pick<OcrCommandOptions,'p'|'result'|'format'|'out'|'costT0'|'outDir'>
// A single selected-view operation: the same exact member list and digests enter the worker
// for both explicit OCR and an optional OCR attachment. Never scan another batch.
async function observe(io:Pick<Ports,'run'>,batch:Batch,fileHashes=batch.fileHashes){
  return ocrOutcome(await io.run(batch.dir,{files:batch.files,batch,fileHashes}))
}
export async function runAttachedOcr(io:Ports,bv:string,r:Batch,opts:FrameOcrOptions,fileHashes:string[]){
  const ready=io.readiness()
  if(!ready.ok){
    io.log('\n⚠ '+ready.head+'（'+ready.detail+'），跳过识别，直接看帧；'+ready.hint.replace(/^；/,''))
    return
  }
  io.log('\nOCR 识别画面文字…')
  const observation=await observe(io,r,fileHashes)
  if(observation.kind==='crash'){io.error('✗ OCR 失败：'+observation.why);io.fail();return}
  // frames remain successful if supplemental OCR cannot prove usable text.
  if(opts.result)opts.result.ocr=observation.text
  if(observation.kind==='failed'|| observation.kind==='unknown'){io.error('⚠ 已取得帧；附带 OCR 未成功：'+observation.why);return}
  if(observation.kind==='partial')io.error('⚠ '+observation.why)
  if(observation.kind==='blank'){io.log('（画面里没识别到文字）');return}
  io.print(observation.text,opts,bv,'ocr-frames',opts.p)
}
export async function runDirectOcr(io:Ports,bv:string,opts:OcrCommandOptions){
  const ready=io.readiness()
  if(!ready.ok){io.fail();io.error('✗ '+ready.head+'（'+ready.detail+'）'+ready.hint);return}
  io.say('画面 OCR '+bv+((opts.p??1)>1?' P'+opts.p:''))
  const r=await io.grab(bv,{...opts,preserveForeignBatchLock:true})
  io.say('抽帧目录: '+r.dir+(r.cached?'（复用）':''))
  io.say('OCR 识别画面文字…\n')
  const observation=await observe(io,r)
  if(observation.kind==='crash'||observation.kind==='failed'||observation.kind==='unknown'){
    io.error('✗ OCR 失败：'+observation.why);io.fail();return
  }
  if(observation.kind==='partial')io.error('⚠ '+observation.why)
  const ocrCost=io.costOf({...(opts.costT0===undefined?{}:{t0:opts.costT0}),frames:Number(r.frames)||0,text:observation.text||'',cached:!!r.cached})
  opts.result={v:r.view,dir:r.dir,text:observation.text||'',chars:(observation.text||'').length,cost:ocrCost}
  io.say(io.costProse(ocrCost))
  if(!observation.text.trim()){
    io.log('（画面里没识别到文字）')
    if(opts.out)io.error('⚠ 本次未写指定输出文件，原有文件保持不动。')
    return
  }
  if(opts.structuredTarget){io.warnForeign(bv,observation.text);return}
  io.print(observation.text,{...opts,textOut:io.textOut(bv+'-ocr'+partSuffix(r.view.p)+'.txt',opts.out),textOutDerived:!opts.out,deliveryCommand:'ocr'},bv,'ocr',r.view.p)
}