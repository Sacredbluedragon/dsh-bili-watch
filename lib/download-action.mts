/** Download business rules shared by the registered route, panel rows and installer.
 * Inputs contain observations only; native locks, probes and child I/O stay with their owners. */
export const INSTALL_ALL = ['ffmpeg','ytdlp','asr','ocr','model'] as const
export const DOWNLOADABLE_IDS: readonly string[] = [...INSTALL_ALL,'cuda']
export const stepsForTarget=(t:string):readonly string[]=>t==='all'?INSTALL_ALL:DOWNLOADABLE_IDS.includes(t)?[t]:[]
type Gate={allowed:boolean;why:string;busy?:boolean;busyWhy?:string}
type Fact={id?:string;ok?:boolean;na?:boolean;installable?:boolean}
export function downloadGate(row:Fact):Gate {
 const id=String(row?.id||'')
 if(id==='credential')return {allowed:false,why:'登录凭证需通过扫码登录，不能下载'}
 if(!DOWNLOADABLE_IDS.includes(id))return {allowed:false,why:'不支持的依赖：'+id}
 if(row.ok)return {allowed:false,why:'已就绪，无需下载'}
 if(row.na)return {allowed:false,why:'不适用：当前平台不支持'}
 if(row.installable===false)return {allowed:false,why:id==='cuda'?'不适用：macOS 不支持本插件的 CUDA 运行库安装途径（ASR 使用 CPU；其他依赖不受影响）':'当前状态不允许下载'}
 return {allowed:true,why:''}
}
export interface PanelRow extends Fact {id:string;actions?:{download?:Gate}}
type Start={started:boolean;target?:string;why?:string;runId?:string;log?:string;outLog?:string}
type GateFailure={id:string;why:string}
function inspectGate(id:string,rows:Map<string,PanelRow>):string {
 const g=rows.get(id)?.actions?.download
 return !g?'未取得本次依赖状态，请刷新后重试':!g.allowed?g.why||'当前不可安装':g.busy?g.busyWhy||'已有依赖操作在跑，等它结束再试':''
}
export async function requestDownload(body:{target?:unknown;targets?:unknown},observe:()=>Promise<PanelRow[]>,start:(t:string,ids:readonly string[])=>Start,safe:(s:string)=>string) {
 const raw:unknown[]=Array.isArray(body.targets)?body.targets:body.target===undefined?[]:[body.target]
 if(!raw.length||!raw.every((x):x is string=>typeof x==='string'&&!!x.trim()))return {status:400,body:{ok:false,why:'缺少有效的下载目标（target 或 targets），未启动任何下载'}}
 const targets=raw.map(x=>x.trim())
 let rows=new Map<string,PanelRow>()
 if(targets.some(t=>stepsForTarget(t).length||t==='credential')){
  try{rows=new Map((await observe()).map(r=>[r.id,r]))}catch{/* Fail closed; do not start without a current row. */}
 }
 const results=targets.map(target=>{
  const refused:GateFailure[]=[],ids=stepsForTarget(target)
  if(!ids.length)return {started:false,why:safe(target==='credential'?downloadGate({id:target}).why:'不支持的依赖：'+target)}
  const eligible=ids.filter(id=>{const why=inspectGate(id,rows);if(why)refused.push({id,why:safe(why)});return !why})
  if(!eligible.length)return {started:false,why:refused.map(x=>(target==='all'?x.id+'：':'')+x.why).join('；')}
  const r=start(target,eligible)
  return {...r,...(r.why?{why:safe(r.why)}:{}),...(refused.length?{refused}: {})}
 })
 const started=results.filter(r=>r.started).length
 return {status:started?200:400,body:{ok:!!started,data:{results,started}}}
}
export function installPlan(target:string,subset:string|undefined):readonly string[]{
 const all=stepsForTarget(target)
 if(subset===undefined)return all
 const vals=subset.split(',')
 if(!vals.length||vals.some(x=>!all.includes(x))||new Set(vals).size!==vals.length)throw Error('无效的安装步骤范围')
 return all.filter(x=>vals.includes(x))
}
export type Step={at?:number;target?:string;status?:string;note?:string;runId?:string;[key:string]:unknown}
type Steps=Record<string,Step|undefined>
export function stepRecord(target:string,runId:string|undefined,at:number,res:Step):Step{
 return {...res,status:res.status||'ok',at,target,...(runId?{runId}:{})}
}
export function installStepsForRun(store:{steps?:Steps},target:string,startedAt:number,runId:string,ids:readonly string[]=stepsForTarget(target)):Steps{
 const found:Steps={}
 for(const id of ids){const s=store.steps?.[id];if(s&&s.target===target&&s.runId===runId&&Number(s.at)>=startedAt)found[id]=s}
 return found
}
type Verdict={ok:boolean;note:string}
type VerdictCtx={outLogAvailable?:boolean;lockBusy?:string;emptyOutput?:boolean;shell?:string;install?:{steps:Steps};ids?:readonly string[]}
export function downloadVerdict(target:string,code:number|null,signal:string|null,rows:readonly Fact[]|null,ctx:VerdictCtx={}):Verdict {
 const fail=(note:string)=>({ok:false,note}),success=(note:string)=>({ok:true,note})
 const detail=ctx.outLogAvailable===false?'详细输出文件未能完整写入':'详见 deps\\download.out.log'
 if(ctx.lockBusy)return fail(ctx.lockBusy)
 if(signal)return fail('信号 '+signal)
 const inst=ctx.install?.steps,ids=ctx.ids??stepsForTarget(target)
 if(code!==0){
  const why=Object.values(inst||{}).filter(s=>s?.status==='failed'||s?.status==='guide').map(s=>s?.note).filter(Boolean).join('；')
  return fail(why?why+'（安装器退出码 '+(code??'未知')+'）':'退出码 '+(code??'未知')+'；安装进程已结束，未取得完整结果，具体原因未知')
 }
 if(ctx.emptyOutput)return fail('退出码 0，但子进程没有执行脚本（解释器不对？）shell='+(ctx.shell??'?')+'；'+detail)
 if(inst){
  const bad=ids.filter(id=>inst[id]&&!['ok','skipped'].includes(inst[id]?.status||''))
  if(bad.length)return fail('安装失败：'+bad.map(id=>id+'（'+(inst[id]?.status==='guide'?'仅指引、未安装':inst[id]?.note||inst[id]?.status||'失败')+'）').join('、'))
  const missing=ids.filter(id=>!inst[id]);if(missing.length)return fail('退出码 0，但没有本次安装复检结果（未证实）：'+missing.join('、')+'；'+detail)
  if(target==='all'||target==='ffmpeg')return success('安装器逐项复检通过')
 }
 if(!Array.isArray(rows))return fail('退出码 0，但没能复查产物（depRows 失败）')
 const miss=ids.filter(id=>!rows.some(r=>r?.id===id&&r.ok))
 if(miss.length)return fail('退出码 0，但 '+miss.map(id=>inst?.[id]?id+'（安装包已写入，但'+(id==='cuda'?'加载探测':'复检')+'未通过）':id).join('、')+' 仍不可用（可能装到一半被中断、装到了别的解释器，或包装上了但 import 仍失败；'+detail+'）')
 return success('退出码 0，产物已复查')
}
type Busy={at?:number;pid?:number}
export function downloadConflict(target:string,running:Map<string,Busy>|Iterable<string>):string {
 const meta=running instanceof Map?running:null
 const keys=meta?Array.from(meta.keys()):Array.from(running as Iterable<string>)
 const first=keys[0];if(!first)return ''
 const key=keys.includes(target)?target:keys.includes('all')?'all':first,label=key==='all'?'一键装全部':key,m=meta?.get(key)
 const who=m?'pid='+(m.pid??'?')+'，目标 '+label+'，开始于 '+(m.at?new Date(m.at).toLocaleString():'未知时间'):label
 if(keys.includes(target))return '这个依赖正在下载中（'+who+'），等这次结束再点'
 return '已有下载在跑（'+who+'），等它结束再点'+(key!=='all'&&target!=='all'?'（同时下两个只会互相抢带宽）':'')
}
type Run={runId:string;state:'running'|'ok'|'failed';note?:string}
export function claimDownload(target:string,busy:Map<string,Busy>,runs:Map<string,Run>,p:{scriptPresent:boolean;cudaSupported:boolean;locked:()=>string;now:()=>number;pid:number;id:()=>string}){
 const why=!p.scriptPresent?'插件目录里没有 scripts/fetch-deps.mjs':!stepsForTarget(target).length?'不支持的依赖：'+target:target==='cuda'&&!p.cudaSupported?downloadGate({id:target,installable:false}).why:downloadConflict(target,busy)||p.locked()
 if(why)return {started:false as const,why}
 const at=p.now(),runId=p.id();busy.set(target,{at,pid:p.pid});runs.set(target,{runId,state:'running'})
 return {started:true as const,runId,at}
}
export function finishDownload(target:string,runId:string,busy:Map<string,Busy>,runs:Map<string,Run>,v:Verdict,persist:()=>void) {
 const current=runs.get(target);if(!current||current.runId!==runId||current.state!=='running')return false
 try{persist()}finally{runs.set(target,{runId,state:v.ok?'ok':'failed',note:v.note});busy.delete(target)}
 return true
}
type FailRecord={at:number;tail:string;note:string}
export function updateInstallFails(previous:Record<string,FailRecord>,target:string,v:Verdict,steps:Steps,ids:readonly string[],tail:string,now:number,safe:(s:string)=>string) {
 const fails={...previous},put=(id:string,note:string)=>{fails[id]={tail,at:now,note:safe(note)}}
 const got=ids.some(id=>steps[id])
 if(!got){if(v.ok)delete fails[target];else {put(target,v.note||'安装失败');if(target!=='all')delete fails.all}return fails}
 for(const id of ids){
  const s=steps[id];if(!s){if(!v.ok)put(id,'本次安装未取得该步复检结果：'+v.note);else delete fails[id];continue}
  if(s.status==='ok'||s.status==='skipped'){if(!v.ok&&target===id)put(id,v.note);else delete fails[id]}
  else put(id,(s.status==='guide'?'仅提供指引、未安装成功':'安装失败')+'：'+(s.note||s.status||'失败'))
 }
 if(target==='all'){if(v.ok)delete fails.all;else put('all',v.note||'一键安装失败')}
 return fails
}
export async function recheckDownload(target:string,code:number|null,signal:string|null,ctx:VerdictCtx,ports:{prepare:()=>void;rows:()=>Promise<Fact[]>;drop:()=>number;log:(n:number)=>void}):Promise<Verdict>{
 if(code!==0||signal)return downloadVerdict(target,code,signal,null,ctx)
 try{
  ports.prepare()
  const rows=await ports.rows();let v=downloadVerdict(target,code,signal,rows,ctx)
  if(!v.ok&&!Object.keys(ctx.install?.steps||{}).length){const n=ports.drop();if(n){ports.log(n);try{v=downloadVerdict(target,code,signal,await ports.rows(),ctx)}catch{/* retain first observation */}}}
  return v
 }catch{return downloadVerdict(target,code,signal,null,ctx)}
}

/** The CLI owns print, file I/O and platform installers. This owns the sequential
 * attempt ledger and aggregate exit: later steps are still attempted after a failed
 * one. A successful native call may return void (old ASR/OCR installers); a dry-run
 * guide is only a plan, whereas a thrown guide means the real install did not run. */
type StepEvent = {kind:'start'|'done';id:string} | {kind:'failed';id:string;note:string}
type InstallPorts = {
 execute(id:string):Promise<Step|void>
 persist(id:string,result:Step):void
 event(event:StepEvent):void
}
const objectRecord=(value:unknown):Record<string,unknown> =>
 value!==null && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : {}
export async function executeInstallPlan(ids:readonly string[],ports:InstallPorts) {
 let failed=0
 for(const id of ids){
  ports.event({kind:'start',id})
  try{
   const res=await ports.execute(id)
   ports.persist(id,res && typeof res==='object' ? res : {status:'ok'})
   ports.event({kind:'done',id})
  }catch(error){
   failed++
   const e=objectRecord(error)
   const status=e.installStatus==='guide'?'guide':'failed'
   const note=typeof e.message==='string' && e.message ? e.message : String(error)
   ports.persist(id,{...objectRecord(e.installDetails),status,note})
   ports.event({kind:'failed',id,note})
  }
 }
 return {failed,exitCode:failed>0?1:0}
}
