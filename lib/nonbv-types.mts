import type {OcrRun} from './text-acquisition.mjs'
import type {TuningValues} from './tuning.mjs'
export type LocalVersion = {srcSize:number;srcMtimeMs:number}
export type FrameManifest = {ok?:boolean;step?:number;frames?:number;files?:unknown;srcSize?:number;srcMtimeMs?:number}
export type FrameResult = {dir:string;frames:number;files?:string[];cached?:boolean}
export type LocalOptions = {format?:string;out?:string;ffmpeg?:string;step?:number|string;fresh?:boolean;ocr?:boolean;frames?:boolean}
export type GenericOptions = Pick<LocalOptions,'format'|'out'|'ffmpeg'|'step'> & {p?:number;keepSource?:boolean}
type ProcessOptions = {timeout?:number;timeoutMs?:number;label?:string;maxBuffer?:number;encoding?:string;stdio?:string|string[];env?:Record<string,string|undefined>}
export type WorkerResult = {stdout?:string;stderr?:string;status:number|null;signal?:string|null;error?:unknown}
export type Verify = {suspect:boolean;reasons:string[]}
export type Speech = {ok:true;text:string;chars:number;cached?:true;verify?:Verify|null}|{ok:false;why:string}
export type Readiness = {ok:boolean;stage:string}
export type GenericMeta = {ok:true;title:string;duration:number;uploader:string;description:string;view_count:number;like_count:number;upload_date:string}|{ok:false;error:string}
export type Download = {ok:true;path:string}|{ok:false;error:string}
export type Lock = {f:string;owner:unknown}
export type Runtime = {
  depsDir:string;ffmpegHint:string;asrPython:string;asrScript:string;hfHome:string;ocrTimeoutMs:number;
  tuning():TuningValues;
  findFfmpeg(arg?:string):string|null;
  runVisible(bin:string,args:string[],opts:ProcessOptions):Promise<WorkerResult>;
  readinessFor(kind:'asr'|'ocr'):Readiness;
  readyStageText:Readonly<Record<string,string>>;
  asrNotReadyWhy():string;
  asrFailWhy(result:WorkerResult,timeoutMs:number):string;
  verifyAsr(payload:unknown):Verify;
  asrScriptTag():string;
  runOcr(dir:string,opts:{files?:string[]|undefined}):Promise<OcrRun>;
  ocrStatusHead(readiness:Readiness):string;
  lockTtlMs():number;
  ffTimeoutMs():number;
  sleep(ms:number):Promise<void>;
  tryLock(dir:string,name?:string,opts?:{preserveUnreadable:boolean}):Promise<Lock|null>;
  unlock(lock:Lock):void;
  recordFrameBindings(dir:string,names:string[]):void;
  reportUnit(tag:string):void;
  fmtSec(seconds:number):string;
  clearFailureTarget():void;
  notifyWritten(command:string,target:string):void;
  emitText(opts:GenericOptions,payload:GenericPayload):boolean;
  printText(text:string,opts:GenericOptions & {dataOnly?:boolean;_noFrameCheck?:boolean},tag:string,kind:string,part?:number,unitDir?:string):void;
  emitFailureJson(message:string,opts:{format:string}):void;
  say(message:string):void;track(message:string):void;log(message:string):void;error(message:string):void;
  setQuiet(v:boolean):void;isQuiet():boolean;
  writeStdout(body:string):void;exit(code:number):never;fail():void;hasFailure():boolean;
}
export type GenericPayload = {
  video:{title:string;up:string;dur:number}|null;source:'text'|'asr';
  timeline:{exact:false;source:'generic-asr'};text:string;chars:number;cached:boolean;
}
export function messageOf(e:unknown,stderr=false):string {
  if(e && typeof e==='object'){
    const item=e as {message?:unknown;stderr?:unknown}
    return String((stderr?item.stderr:undefined)??item.message??e)
  }
  return String(e)
}
export function sameLocalSource(a:Partial<LocalVersion>|null,b:LocalVersion|null):boolean {
  return Boolean(a && b && a.srcSize===b.srcSize && a.srcMtimeMs===b.srcMtimeMs)
}
