import { createTextDelivery } from '../../lib/text-delivery.mjs'
import { createHash } from 'node:crypto'
import { costOf,costProse } from '../../lib/cost-line.mjs'
export function fixtureDelivery(overrides={}){
 const store={files:{},logs:[],errors:[],writes:[],held:[],notices:[],cleared:0,failed:false}
 const runtime={
 log:s=>store.logs.push(s),error:s=>store.errors.push(s),say:s=>store.logs.push(s),stdout:s=>store.logs.push(s),
 fail:()=>{store.failed=true},clearFailureTarget:()=>{store.cleared++},
 notifyWritten:(command,path)=>store.notices.push({command,path}),
 writeArtifact:({target,body})=>{store.files[target]=body;store.writes.push({target,body});return {path:target,diverted:false,identity:{bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex')}}},
 resolve:p=>p,join:(...a)=>a.join('/'),videoDir:()=>'<TMP>/vid',guardExportBoundary:()=>{},
 writeMeta:()=>{},recordWrittenArtifacts:()=>{},recordWrites:()=>{},emitWarn:()=>{},
 costOf,costProse,cutCp:(s,n)=>Array.from(s).slice(0,n).join(''),
 tuning:()=>({textLimit:100000,textBrief:400,toolTextCap:20000}),hosted:false,sendHeld:p=>{store.held.push(p);return true},nextStepPrefix:'下一步：',
 ...overrides
 }
 return {store,runtime,...createTextDelivery(runtime)}
}
