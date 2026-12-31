import {initFailureWhy} from './cache-path.mjs'
import {tuningDefaults,tuningRanges} from './tuning.mjs'
type Clean={removed:number;bytes:number;skipped?:boolean;failed?:unknown[];skipReason?:{state:string;why?:string}}
type CacheObservation={
 clean():Clean;lastRealClean():Clean|null;recordClean(cleaned:Clean):unknown
 stats():Record<string,unknown>;config():Record<string,unknown>;dir():string;mask(path:string):string
 defaultOut():string;archive():unknown;diagnostics():readonly unknown[]
}
type StatusPorts={
 cache:CacheObservation;version:string;overflow():{count:number;bytes:number}|null
 overflowSource():string|null;dependencies(fresh:boolean):Promise<Record<string,unknown>>
 downloadRuns():Record<string,unknown>;downloadProgress():unknown;legacyCache():unknown;tuning():unknown
 lastRun():unknown;ui():unknown;warnings():readonly unknown[]
}
function observation(p:CacheObservation){
 try{
  let cleaned=p.clean()
  const previous=p.lastRealClean()
  if(cleaned.skipReason?.state==='throttled'&&previous)cleaned=previous
  else p.recordClean(cleaned)
  return {...p.stats(),...p.config(),dir:p.mask(p.dir()),lastAutoClean:cleaned,
   defaultOut:p.defaultOut(),archive:p.archive(),initFailed:false}
 }catch(error){
  const raw=error instanceof Error?error.message:String(error)
  const code=error&&typeof error==='object'&&'code' in error?error.code:''
  const why=raw.startsWith('缓存初始化失败，本次不使用缓存目录：')?raw:initFailureWhy(error)
  return {...p.config(),dir:null,initFailed:true,why,error:'cache-init',
   diagnostic:[...p.diagnostics(),{target:'status-cache-block',code,raw}],
   defaultOut:p.defaultOut(),archive:p.archive(),lastAutoClean:{removed:0,bytes:0,skipped:true,failed:[],skipReason:{state:'init-unavailable',why}}}
 }
}
export async function panelStatus(p:StatusPorts,fresh:boolean){
 const cache=observation(p.cache)
 const dependencies=await p.dependencies(fresh)
 return {ok:true,data:{version:p.version,skippedOverflow:p.overflow()||{count:0,bytes:0},
  skippedOverflowSource:p.overflowSource(),...dependencies,downloadRuns:p.downloadRuns(),
  download:p.downloadProgress(),cache,legacyCache:p.legacyCache(),tuning:p.tuning(),
  tuningDefaults:tuningDefaults(),tuningRanges:tuningRanges(),lastRun:p.lastRun(),ui:p.ui(),warnings:p.warnings().filter(Boolean)}}
}