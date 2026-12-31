import {invalidDeleteModeOf,normalizeDeleteMode,type DeleteMode} from './recycle.mjs'
type ConfigProblem = {kind:string;error?:unknown}
export type CleanMode = {ok:true;mode:DeleteMode}|{ok:false;source:'config'|'request';hint:string}
/** Validate original configuration before a one-shot choice. The caller owns override capability. */
export function resolveCleanMode(cfg:unknown,problem:ConfigProblem|null|undefined,...choices:unknown[]):CleanMode {
  const bad=invalidDeleteModeOf(cfg,problem)
  if(bad!==null){
    const hint=bad.problem
      ? `配置文件读取/解析失败（${bad.problem}${bad.detail?'：'+bad.detail:''}），原文件保留未动，请修改其中的 deleteMode`
      : (bad.shape?'配置顶层必须是对象':`缓存配置里的删除方式 ${JSON.stringify(bad.value)} 无法识别`)
    return {ok:false,source:'config',hint}
  }
  let selected:DeleteMode|undefined
  for(const choice of choices){
    if(choice===undefined||choice===null||choice==='')continue
    if(invalidDeleteModeOf({deleteMode:choice})!==null)
      return {ok:false,source:'request',hint:'本次清理方式无效；请仅传 permanent 或 recycle（smart 同 recycle），或省略本次覆盖'}
    const mode=normalizeDeleteMode(choice)
    if(selected!==undefined&&selected!==mode)
      return {ok:false,source:'request',hint:'本次清理方式冲突：--permanent 不能与 --recycle 或 --smart 同时启用，请只选一种方式'}
    selected=mode
  }
  const configured=cfg!==null&&typeof cfg==='object'?(cfg as Record<string,unknown>).deleteMode:undefined
  return {ok:true,mode:selected??normalizeDeleteMode(configured)}
}
export function cleanModeFailure(failure:Extract<CleanMode,{ok:false}>,file:string):string {
  const {hint}=failure
  if(failure.source==='request')return hint+'；已停止清理（没有删除任何文件）'
  return `${hint}，已停止清理（没有删除任何文件）。合法值只有 permanent / recycle（旧值 smart 读作 recycle），请修改 ${file} 中的 deleteMode 后重试`
}
export type CleanLockAction='refuse-live'|'refuse-unknown'|'proceed'
/** Decide already-scanned facts only; scope, force capability and diagnostics stay at each entry. */
export function cleanLockAction(ls:{state?:'free'|'locked'|'unknown';live?:unknown},forceUnknown:boolean):CleanLockAction {
  if(ls.state==='locked'||ls.live)return 'refuse-live'
  if(ls.state==='unknown'&&!forceUnknown)return 'refuse-unknown'
  return 'proceed'
}
