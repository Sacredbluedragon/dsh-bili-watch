/** Panel settings use case. No filesystem, HTTP, cache deletion, or request snapshot authority here. */
import { validateTuningPatch, type TuningValues } from './tuning.mjs'

type JsonObject = Record<string, unknown>
type UiKey = 'hintDismissed'|'activationSeen'|'showInSettings'|'autoHint'
type UiPatch = Partial<Record<UiKey,boolean>>
type CachePatch = { days?:number; maxMb?:number; autoClean?:boolean; deleteMode?:string }
type CacheValues = { days:number; maxMb:number; autoClean:boolean; deleteMode:string }
type TuningPatch = ReturnType<typeof validateTuningPatch>['patch']
type WriteResult = {ok:true}|{ok:false;why?:string}
type Plan = { ui:UiPatch; cache:CachePatch; defaultOut:string|null; tuning:TuningPatch }
type PlanResult = {ok:true;plan:Plan}|{ok:false;why:string}
type SaveReply = {code:number;body:{ok:false;why:string}|{ok:true;data:JsonObject & {tuning:TuningValues}}}
const UI_KEYS: readonly UiKey[] = ['hintDismissed','activationSeen','showInSettings','autoHint']
export const DEFAULT_UI_CFG = { hintDismissed:false, activationSeen:false, showInSettings:true, autoHint:true }
const DEFAULT_CACHE_DAYS=7, DEFAULT_CACHE_MAX_MB=2048
const finite = (x:unknown): x is number => typeof x==='number' && Number.isFinite(x)
const record = (x:unknown):JsonObject => x!==null && typeof x==='object' ? Object.fromEntries(Object.entries(x)) : {}
const daysOf = (v:number) => Math.max(1,Math.floor(v))
const maxMbOf = (v:number) => Math.max(100,Math.floor(v))
export function effectiveUi(raw:unknown):JsonObject {
  // Preserve historical object spread, including legacy unknown fields.
  return {...DEFAULT_UI_CFG,...Object(raw)}
}
export function effectiveCache(raw:unknown, normalizeMode:(value:unknown)=>string):CacheValues {
  const j=record(raw)
  return {
    days:finite(j.days)?Math.max(1,j.days):DEFAULT_CACHE_DAYS,
    maxMb:finite(j.maxMb)?Math.max(100,j.maxMb):DEFAULT_CACHE_MAX_MB,
    autoClean:j.autoClean!==false,
    deleteMode:normalizeMode(j.deleteMode),
  }
}
export function mergeCacheSettings(cur:CacheValues, patch:CachePatch, normalizeMode:(value:unknown)=>string):CacheValues {
  // Shared with the existing cache-rule writer, not with cleanup authorization.
  const next={...cur}
  if(finite(patch.days))next.days=daysOf(patch.days)
  if(finite(patch.maxMb))next.maxMb=maxMbOf(patch.maxMb)
  if(typeof patch.autoClean==='boolean')next.autoClean=patch.autoClean
  if(typeof patch.deleteMode==='string')next.deleteMode=normalizeMode(patch.deleteMode)
  return next
}
export function planSettings(input:unknown, deleteModes:readonly string[]):PlanResult {
  const body=record(input), has=(key:string)=>Object.hasOwn(body,key)
  const bad=(why:string):PlanResult=>({ok:false,why})
  const ui:UiPatch={}
  for(const k of UI_KEYS){
    if(!has(k))continue
    const value=body[k]
    if(typeof value!=='boolean')return bad(`${k} 必须是布尔值，未写入任何配置`)
    ui[k]=value
  }
  const days=body.days, maxMb=body.maxMb
  if((has('days')&&(!finite(days)||days<=0))||(has('maxMb')&&(!finite(maxMb)||maxMb<=0)))return bad('days / maxMb 必须是正数 number，未写入任何配置')
  if(has('autoClean')&&typeof body.autoClean!=='boolean')return bad('autoClean 必须是布尔值，未写入任何配置')
  const cache:CachePatch={}
  if(finite(days)&&days>0)cache.days=daysOf(days)
  if(finite(maxMb)&&maxMb>0)cache.maxMb=maxMbOf(maxMb)
  if(typeof body.autoClean==='boolean')cache.autoClean=body.autoClean
  if(has('deleteMode')){
    if(typeof body.deleteMode!=='string'||!deleteModes.includes(body.deleteMode))return bad('删除方式须为 permanent / recycle（旧值 smart 读作 recycle）')
    cache.deleteMode=body.deleteMode
  }
  let defaultOut:string|null=null
  if(has('defaultOut')){
    if(typeof body.defaultOut!=='string')return bad('默认输出目录必须是字符串（清空请传空字符串），未写入任何配置')
    defaultOut=body.defaultOut.trim()
    if(defaultOut.length>500)return bad('默认输出目录过长（上限 500 字符），未写入任何配置')
  }
  const tuned=validateTuningPatch(body)
  if(!tuned.ok)return bad(`参数校验未通过：${tuned.bad.join('；')}`)
  return {ok:true,plan:{ui,cache,defaultOut,tuning:tuned.patch}}
}
export function applyTuningPatch(cur:JsonObject, patch:TuningPatch):{next:JsonObject;touched:boolean} {
  const next={...cur};let touched=false
  for(const [k,value] of Object.entries(patch)){
    if(value===null){if(Object.hasOwn(next,k)){delete next[k];touched=true}}
    else {next[k]=value;touched=true}
  }
  return {next,touched}
}
export type SettingsPorts = {
  readUi():JsonObject; writeUi(patch:UiPatch):JsonObject;
  readCache():CacheValues; writeCache(patch:CachePatch):WriteResult;
  readDeps():JsonObject; writeDefaultOut(value:string):WriteResult;
  writeTuning(next:JsonObject):WriteResult; readTuning():TuningValues;
}
export function saveSettings(body:unknown, modes:readonly string[], ports:SettingsPorts):SaveReply {
  const fail=(code:number,why:string):SaveReply=>({code,body:{ok:false,why}})
  const prepared=planSettings(body,modes)
  if(!prepared.ok)return fail(400,prepared.why)
  const plan=prepared.plan
  // Preserve the established sequence. Atomic per file, NOT a cross-file transaction.
  // UI failure throws to route; output failure still attempts cache; either prevents tuning.
  const done:string[]=[], failed:string[]=[], pending=new Set([
    ...Object.keys(plan.ui),...(plan.defaultOut!==null?['defaultOut']:[]),...Object.keys(plan.cache),...Object.keys(plan.tuning)])
  const errors:string[]=[]
  function attempt(keys:string[],label:string,write:()=>WriteResult){
    for(const k of keys)pending.delete(k)
    let w:WriteResult
    try{w=write()}catch(error){w={ok:false,why:error instanceof Error?error.message:String(error)}}
    if(w.ok)done.push(...keys)
    else{failed.push(...keys);errors.push(label+(w.why||'未知错误'))}
    return w.ok
  }
  // Preserve status, single-group errors and old write order. Never replay a successful write.
  const rejected=()=>{
    const detail=errors.join('；')
    return fail(500,done.length||pending.size||errors.length>1
      ? detail+'；已保存：'+(done.join('、')||'无')+'；保存失败：'+failed.join('、')+
        (pending.size?'；未执行：'+[...pending].join('、'):'')+'。仅重试失败或未执行的设置。'
      : detail)
  }
  let next:JsonObject={},rule:JsonObject={}
  const ui=Object.keys(plan.ui),cache=Object.keys(plan.cache),tuned=Object.keys(plan.tuning)
  if(ui.length){if(!attempt(ui,'界面设置保存失败：',()=>{next=ports.writeUi(plan.ui);return {ok:true}}))return rejected()}
  else next=ports.readUi()
  if(plan.defaultOut!==null){const value=plan.defaultOut;attempt(['defaultOut'],'默认输出目录保存失败：',()=>ports.writeDefaultOut(value))}
  if(cache.length&&attempt(cache,'清理规则保存失败：',()=>ports.writeCache(plan.cache))){
    const saved=ports.readCache();rule={days:saved.days,maxMb:saved.maxMb,autoClean:saved.autoClean}
    if(plan.cache.deleteMode!==undefined)rule.deleteMode=saved.deleteMode
  }
  if(errors.length)return rejected()
  if(tuned.length&&!attempt(tuned,'无法写入参数：',()=>{
    const {next,touched}=applyTuningPatch(ports.readDeps(),plan.tuning)
    return touched?ports.writeTuning(next):{ok:true}
  }))return rejected()
  return {code:200,body:{ok:true,data:{...next,...rule,...(plan.defaultOut!==null?{defaultOut:plan.defaultOut}:{}),tuning:ports.readTuning()}}}
}