import { createHash } from 'node:crypto'
import { bvSheet } from '../../lib/bv-sheet.mjs'
import { parseGrid,gridProblem,sheetPlan } from '../../lib/sheet-plan.mjs'
import { budgetWarnLine,tokenEstimateLine } from '../../lib/sheet-token.mjs'
import { manifestPathOf,manifestLine } from '../../lib/sheet-manifest.mjs'
export function sheetFixture(logs,overrides={}){
  const members=[{cell:1,file:'frame-01.jpg',sec:0},{cell:2,file:'frame-03.jpg',sec:10}]
  return {parseGrid,gridProblem,plan:sheetPlan,budgetWarnLine,tokenEstimateLine,maxFrames:()=>500,
    hashAt:s=>createHash('sha1').update(s).digest('hex').slice(0,6),
    resolveOut:(name,out)=>out||'<TMP>/'+name,manifestPath:manifestPathOf,aliasConflict:()=>null,manifestConflict:()=>null,
    grab:async()=>({view:{p:2,dur:16},dir:'<TMP>/frames',files:members.map(x=>x.file),pick:()=>members,step:5}),
    acquire:async()=>({render:()=>({kind:'image',bytes:2048}),close:()=>{}}),
    writeManifest:manifestPathOf,manifestLine,fetchSubtitle:async()=>({ok:true,cues:[{from:0,to:5,content:'one'},{from:5,to:10,content:'two'}]}),
    fmtSec:String,fmtIdxLine:(r,c,s,e)=>'r'+r+'c'+c+' '+s+'-'+e,log:s=>logs.push(s),warn:()=>{},error:()=>{},ffmpegHint:'hint',...overrides}
}
export async function exerciseSheet(){
  const logs=[], writes=[], renders=[];let closed=0
  const ports=sheetFixture(logs,{acquire:async()=>({render:request=>{renders.push(request.members);return {kind:'image',bytes:2048}},close:()=>closed++}),
    writeManifest:(out,p)=>{writes.push(p);return manifestPathOf(out)}})
  const outcome=await bvSheet('BV19dJQ6sE9F',{p:2,grid:'3x3',cues:true},ports)
  return {logs,writes,renders,closed,outcome}
}