// C185/C186: actual generated bundle flow, deterministic clock/transport, no product rewrite.
import { readFileSync } from 'node:fs'
import { dirname,join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { panelBundleExports } from './panel-bundle-exports.mjs'
const src=readFileSync(join(dirname(fileURLToPath(import.meta.url)),'../..','client.js'),'utf8')
const report={fatal:null,defect:{},capability:{},notes:{}}, d=report.defect,c=report.capability,n=report.notes
let leaks=0; const leak=()=>leaks++;process.on('unhandledRejection',leak)
const tick=()=>new Promise(r=>setTimeout(r,0))
const drain=async()=>{await tick();await tick()}
const ready={ok:true,data:{deps:[],ui:{hintDismissed:false,activationSeen:false,showInSettings:true}}}
const missing={ok:true,data:{deps:[{id:'ffmpeg',name:'ffmpeg',ok:false}],ui:ready.data.ui}}
const defer=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j});return {promise,resolve,reject}}
const off=[]
try{
 const {createHintFlow}=panelBundleExports(src,['createHintFlow'])
 let now=1000
 const calls=[]
 const f=createHintFlow(path=>{const x=defer();calls.push({path,...x});return x.promise},async()=>({ok:false}),()=>now)
 // Three actual consumers of shared controller mount; panel ordinary read uses same promise.
 const seen=[[],[],[]]
 for(const a of seen)off.push(f.mount(()=>a.push(f.view())))
 const a=f.read(),b=f.read(),cc=f.read()
 d.C185_sharedPromise=a===b&&b===cc&&calls.length===1
 calls[0].resolve(ready)
 const all=await Promise.all([a,b,cc]);await drain()
 c.C185_initialReadback=all.every(x=>x===ready)&&seen.every(x=>x.at(-1)?.loaded===true)
 d.C185_firstScreenRequestCount1=calls.length===1
 // Wiring guard in generated client (without requiring obsolete local function names).
 c.C185_sharedWiring=/const hints\s*=\s*createHintFlow/.test(src)&&/createHintComponents\(React, hints\)/.test(src)&&
   /hints\.read\(fresh, !background\)/.test(src)&&/const unsubscribe\s*=\s*hints\.mount/.test(src)&&
   /const hintView\s*=\s*useHints\(\)/.test(src)&&/cache:\s*"no-store"/.test(src)
 // TTL: no repeat within 7999, exactly 1 request at 8s and new snapshot commits.
 now+=7999;f.refresh();f.refresh();c.C186_withinTTL=calls.length===1
 now+=1;f.refresh();f.refresh();d.C186_expiredRechecks=calls.length===2
 calls[1].resolve(missing);await drain()
 d.C186_newResultVisible=f.view().deps.length===1&&seen.every(x=>x.at(-1)?.deps.length===1)
 // Poll no-consumer HTTP 500 and rejected transport: both mark stale, retain confirmed state.
 now+=8000;f.refresh();calls[2].resolve({ok:false,why:'HTTP 500'});await drain()
 c.C185_http500Correct=f.view().stale&&f.view().deps.length===1
 now+=8000;f.refresh();calls[3].reject(Error('network'));await drain()
 c.C185_transportFailureCorrect=f.view().stale&&f.view().deps.length===1
 now+=8000;f.refresh();calls[4].resolve(ready);await drain()
 d.C186_failureThenSuccess=calls.length===5&&!f.view().stale&&f.view().deps.length===0
 // Direct retry remains immediate after failed transport; no indefinite failure cache.
 const r=f.read();calls[5].reject(Error('network'));await r.catch(()=>{});await drain()
 const r2=f.read(),r3=f.read();calls[6].resolve(ready);await Promise.all([r2,r3]);await drain()
 d.C186_failureRetriable=r2===r3&&calls.length===7&&!f.view().stale
 // Concurrent fresh is independent of ordinary request. Old settles after newer, cannot overwrite.
 const old=f.read(),fresh=f.read(true)
 c.C185_freshStillSeparate=old!==fresh&&calls[7].path==='/status'&&calls[8].path==='/status?fresh=1'
 calls[8].resolve(missing);await fresh;calls[7].resolve(ready)
 const stale=await old;await drain()
 d.C186_lateRejected=stale?.obsolete===true&&f.view().deps.length===1
 // Direct write/action readback is independent too; old finally cannot drop newer flight.
 const earlier=f.read(),action=f.read(false,true)
 calls[9].resolve(ready);const e=await earlier;await drain()
 const reused=f.read()
 c.C186_ownerFence=e?.obsolete===true&&reused===action&&calls.length===11
 calls[10].resolve(missing);await action;await drain()
 n.calls=calls.map(x=>x.path);n.total=calls.length
 await drain();c.C185_noRejectionLeak=leaks===0;c.C186_noRejectionLeak=leaks===0;n.unhandled=leaks
}catch(e){report.fatal=String(e?.stack||e).slice(0,700)}
finally{for(const fn of off.reverse())fn();process.off('unhandledRejection',leak)}
console.log(JSON.stringify(report))
