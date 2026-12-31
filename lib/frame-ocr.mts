import {join,lstatSync,copyFileSync,fsConstants,mkdtempSync,existsSync,readdirSync,rmSync,readManifest} from './nonbv-io.mjs'
import type {Lock,WorkerResult} from './nonbv-types.mjs'
import {messageOf} from './nonbv-types.mjs'
import {peekText,type PeekSlot} from './peek-observation.mjs'
export type OcrOptions={json?:boolean;files?:string[];batch?:{batchManifest?:unknown};fileHashes?:string[]}
type Counts={chars:number|null;loadFail:number|null;empty:number|null;total:number|null;inferred:number|null;summaryMismatch:string|null}
type Result=({ok:true;text:string}|{ok:false;why:string})&Counts
type Ports={
  tmpdir():string;python:string;script:string;env:Record<string,string|undefined>;timeout:number;
  newLock():{text:string;owner:unknown};writeExclusive(path:string,text:string):void;unlock(l:Lock):void;sleep(ms:number):Promise<void>;
  hashesOf(dir:string,files:string[]):string[];pyEnvNote(py:string):string;error(message:string):void;
  runVisible(bin:string,args:string[],opts:{timeoutMs:number;label:string;totalFrames:number;maxBuffer:number;encoding:string;stdio:string[];env:Record<string,string|undefined>}):Promise<WorkerResult>
}
const code=(e:unknown)=>e&&typeof e==='object'?'code' in e?e.code:undefined:undefined
const missing=():Counts=>({chars:null,loadFail:null,empty:null,total:null,inferred:null,summaryMismatch:null})
async function claim(rt:Ports,dir:string):Promise<Lock|null>{
  const f=join(dir,'.lock'),mine=rt.newLock()
  for(let i=0;i<4;i++){
    try{rt.writeExclusive(f,mine.text);return {f,owner:mine.owner}}
    catch(e){if(code(e)!=='EEXIST')throw e;if(i<3)await rt.sleep(500)}
  }
  return null
}
// A selected list is a snapshot, not a scan. Keep absent positions in the
// order receipt, but do not silently substitute another filename or changed bytes.
async function snapshot(rt:Ports,dir:string,input:string,opts:OcrOptions,files:string[]){
  let lock:Lock|null=null
  try{
    if(opts.batch&&!opts.fileHashes){
      if(!existsSync(dir)||!opts.batch.batchManifest)throw Error('抽帧批次已变化，无法核对 OCR 输入，请重试')
      lock=await claim(rt,dir)
      if(!lock)throw Error('批次正忙，无法核对 OCR 输入，请重试')
      if(JSON.stringify(readManifest(dir))!==JSON.stringify(opts.batch.batchManifest))throw Error('抽帧批次已变化，请重试 OCR')
    }
    for(const [i,name] of files.entries()){
      if(typeof name!=='string'||!name||/[\\/:\x00-\x1f]/.test(name)||name==='.'||name==='..')throw Error('OCR 成员不是有效文件名')
      try{
        if(!lstatSync(join(dir,name),{throwIfNoEntry:false})?.isFile())continue
        copyFileSync(join(dir,name),join(input,name),fsConstants.COPYFILE_EXCL)
      }catch(e){if(code(e)!=='ENOENT')throw e;continue}
      if(opts.fileHashes&&rt.hashesOf(input,[name])[0]!==opts.fileHashes[i])throw Error('帧回执与 OCR 输入不符，请重试')
    }
    rt.writeExclusive(join(input,'ocr-order.json'),JSON.stringify(files))
  }finally{if(lock)rt.unlock(lock)}
}
export function ocrCounts(raw:string,stderr:string,json:boolean):Counts{
  const counts=missing(),m=stderr.match(/\[ocr\] summary chars=(\d+) loadFail=(\d+) empty=(\d+) total=(\d+)/)
  if(m){counts.chars=Number(m[1]);counts.loadFail=Number(m[2]);counts.empty=Number(m[3]);counts.total=Number(m[4])}
  try{
    if(json){
      const data:unknown=JSON.parse(raw)
      if(Array.isArray(data))counts.inferred=data.reduce((n:number,it:{lines?:string[]})=>n+(it.lines||[]).join('').length,0)
    }else counts.inferred=raw.split(/\r?\n/).filter(l=>l.trim()&&!/^=== .+ ===$/.test(l.trim())).join('').length
  }catch{}
  if(counts.chars!==null&&counts.inferred!==null&&counts.chars!==counts.inferred)
    counts.summaryMismatch='summary chars='+counts.chars+' 与出口反推 chars='+counts.inferred+' 不一致（以汇总为准）'
  return counts
}
export async function runOcr(rt:Ports,dir:string,opts:OcrOptions={}):Promise<Result>{
  let input=dir
  try{
    const ordered=opts.batch!==undefined||opts.files!==undefined
    if(ordered){
      if(!Array.isArray(opts.files)||!opts.files.length)throw Error('OCR 没有入选图片（不会扫描目录）')
      input=mkdtempSync(join(rt.tmpdir(),'bili-watch-ocr-'))
      await snapshot(rt,dir,input,opts,opts.files)
    }
    const args=[rt.script,input]
    if(ordered)args.push('--ordered-list')
    if(opts.json)args.push('--json')
    let totalFrames=0
    try{totalFrames=ordered?opts.files!.length:readdirSync(input).filter(f=>/\.(jpe?g|png|webp|bmp)$/i.test(f)).length}catch{}
    const r=await rt.runVisible(rt.python,args,{timeoutMs:rt.timeout,label:'OCR',totalFrames,maxBuffer:32*1024*1024,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...rt.env,PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8',OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'2'}})
    if(r.error||r.status!==0)throw {stderr:r.stderr,message:r.error?messageOf(r.error):'exit '+r.status}
    const text=String(r.stdout||''),counts=ocrCounts(text,String(r.stderr||''),Boolean(opts.json))
    if(counts.summaryMismatch)rt.error('[ocr] '+counts.summaryMismatch)
    return {ok:true,text:text.trim(),...counts}
  }catch(e){return {ok:false,why:messageOf(e,true).slice(-300)+rt.pyEnvNote(rt.python),...missing()}}
  finally{if(input!==dir)try{rmSync(input,{recursive:true,force:true})}catch{}}
}
export async function peekOcrLines(r:{dir:string;slots:(PeekSlot&{hash:string})[]},readiness:()=>string|null,run:(dir:string,opts:OcrOptions)=>Promise<Result>){
  const why=readiness()
  if(why)return {lines:[],why}
  const raw=await run(r.dir,{json:true,files:r.slots.map(s=>s.file),fileHashes:r.slots.map(s=>s.hash)})
  if(!raw.ok)return {lines:[],why:'OCR 识别失败：'+raw.why}
  let data:unknown
  try{data=JSON.parse(raw.text)}catch{}
  return {lines:peekText(r.slots,data),why:null}
}