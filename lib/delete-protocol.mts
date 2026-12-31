/** Delete protocol. Eligibility is not an authorization to mutate: every request re-observes its targets. */
export const DELETABLE_IDS = ['ytdlp','model','cuda','credential'] as const
export type Target = typeof DELETABLE_IDS[number]
export interface Spot {id:string;label:string;path:string;managed:boolean}
export interface Location extends Spot {state:'absent'|'kept'|'failed'|'deleted';existedBefore:boolean;why:string}
export interface Remaining extends Spot {why:string}
export interface Receipt {id:string;status:'deleted'|'partial'|'failed'|'skipped';ok:boolean;why:string;locations:Location[];remaining:Remaining[];kept?:Remaining[]}
export function isCredentialConfirmed(value:unknown){return value===true || value===1 || value==='1'}
export function normalizeDeleteTargets(value:unknown):string[]{
  const ids=new Set<string>()
  for(const part of Array.isArray(value)?value:[value]){if(part!=null){const id=String(part).trim();if(id)ids.add(id)}}
  return [...ids]
}
export function deleteGate(row:{id?:string;removableWhy?:string},present:boolean,why:string){
  if(!DELETABLE_IDS.some(id=>id===row?.id))return {allowed:false,residue:false,why:row?.removableWhy||'不在插件目录内，不能从这里删'}
  return {allowed:present,residue:present,why:present?'':why||'本来就不存在'}
}
export function makeDeleteResult(id:string,status:Receipt['status'],why='',locations:Location[]=[],remaining:Remaining[]=[]):Receipt{
  return {id,status,ok:status==='deleted',why,locations,remaining}
}
export function summarizeDeleteResults(results:readonly Receipt[]){
  const list=Array.isArray(results)?results as readonly Receipt[]:[]
  const deleted=list.filter(r=>r.status==='deleted'||r.status==='partial').map(r=>r.id)
  const skipped=list.filter(r=>r.status!=='deleted').map(({id,why})=>({id,why:why||''}))
  const status=!skipped.length&&deleted.length?'ok':deleted.length?'partial':list.some(r=>r.status==='failed')?'failed':'skipped'
  return {status,deleted,skipped}
}
export interface Busy {migration:string;download:()=>string}
export function deleteBusyWhy(id:string,ctx:Busy){return ctx.migration || (id==='credential'?'':ctx.download())}
export interface BatchPorts<L extends object>{
  busy():Busy; acquire():L|null;release(lock:L):void;perform(id:Target):Receipt;invalidate():void;safe(s:string):string
}
/** One batch holds at most one dependency lock. Credential confirmation is per target, so no target can steal its neighbour’s turn. */
export function requestDelete<L extends object>(body:{target?:unknown;targets?:unknown;confirmed?:unknown},io:BatchPorts<L>){
  const targets=normalizeDeleteTargets(body.targets??body.target),confirmed=isCredentialConfirmed(body.confirmed)
  const busy=io.busy()
  const steps=targets.map(id=>{
    const supported=DELETABLE_IDS.find(t=>t===id)
    const why=id==='credential'&&!confirmed?'删除登录凭证需要显式确认（confirmed: true），本次未执行':deleteBusyWhy(id,busy)
    return {id,supported,why:io.safe(why)}
  })
  let lock:L|null=null
  const results:Receipt[]=[]
  try{
    if(steps.some(s=>!s.why&&s.supported&&s.id!=='credential'))lock=io.acquire()
    for(const {id,supported,why} of steps){
      if(why)results.push(makeDeleteResult(id,'skipped',why))
      else if(!supported)results.push(makeDeleteResult(id,'skipped',deleteGate({id},false,'').why))
      else if(id!=='credential'&&!lock)results.push(makeDeleteResult(id,'skipped','另一个依赖操作正占用依赖锁，等它结束再删'))
      else results.push(io.perform(supported))
    }
  }finally{
    try{if(lock)io.release(lock)}catch{}
    if(results.some(r=>r.status==='deleted'||r.status==='partial')){try{io.invalidate()}catch{}}
  }
  return {targets,confirmed,...summarizeDeleteResults(results),results}
}
