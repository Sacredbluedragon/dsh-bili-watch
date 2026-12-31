import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {createRuntimeProbes} from '../../lib/host-runtime-probes.mjs'

// Drive the three real runtime probe entry points, not extracted JS bodies or a second cache.
const report={fatal:null,defect:{},capability:{},notes:{rows:{}}}
const plan={asr:{python:{found:false,selected:''},script:{found:false,selected:''}}}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
const svg=(i)=>({ok:true,stdout:Array.from({length:i+1},(_,n)=>'GPU '+n+': controlled').join('\n')})
try{
 for(const key of ['ffmpeg','ytdlp','gpu']){
  const pending=[]
  const defer=()=>new Promise(resolve=>pending.push(resolve))
  const runtime=createRuntimeProbes({
   execFileP:(file,args)=>{
    assert.ok(key==='gpu'&&args[0]==='-L'||key==='ytdlp'&&args[0]==='--version',
      'unexpected native probe '+file+' '+args.join(' '))
    return defer()
   },
   isWin:()=>false,cudaRuntimeSupported:()=>true,existsSync:()=>true,
   statSync:()=>({size:1,mtimeMs:1}),dirname:p=>p.split('/').slice(0,-1).join('/'),
   join:(...a)=>a.join('/'),readdirSync:()=>[],readEntries:()=>[],dirStat:()=>({bytes:0}),
  })
  const start=(fresh=true)=>key==='ffmpeg'?runtime.ffmpegInfo('same',fresh,defer)
    :key==='ytdlp'?runtime.ytdlpVersion('/isolated',fresh):runtime.gpuStatus(plan,{},fresh)
  const clear=()=>key==='ffmpeg'?runtime.invalidateFfmpeg():key==='gpu'?runtime.resetGpu():runtime.invalidate()
  const value=i=>key==='ffmpeg'?{selected:{bin:'ffmpeg-'+i,source:'managed'},attempts:[]}
    :key==='ytdlp'?{ok:true,stdout:'2026.01.0'+(i+1)}:svg(i)
  const identity=v=>key==='ffmpeg'?v.selected?.bin:key==='ytdlp'?v:v.deviceCount
  const expected=i=>key==='ffmpeg'?'ffmpeg-'+i:key==='ytdlp'?'2026.01.0'+(i+1):i+1
  const a=start();await tick();assert.equal(pending.length,1,key+' A did not start')
  clear();const b=start();await tick();assert.equal(pending.length,2,key+' B did not start')
  pending[0](value(0));const old=await a
  const c=start();const ordinary=start(false);await tick()
  const stillB=pending.length===2
  assert.equal(pending.length,2,key+' A finally cleared B / duplicate probe')
  pending[1](value(1));const got=await Promise.all([b,c,ordinary])
  const identities=got.map(identity)
  const warm=await start(false)
  const d=start();await tick()
  const cleared=pending.length===3
  assert.equal(pending.length,3,key+' completed flight did not clear')
  pending[2](value(2));const next=await d
  report.defect['C187_'+key+'OldFinallyNotClearNew']=stillB&&identity(old)===expected(0)&&identities.every(x=>x===expected(1))
  report.notes.rows[key]={active:true,stillB,cleared,calls:pending.length,preResetCalls:2,joined:identities,warm:identity(warm),next:identity(next)}
  assert.equal(identity(warm),expected(1),key+' current cache was not B')
  assert.equal(identity(next),expected(2),key+' fresh probe did not deliver D')
 }
 const rows=Object.values(report.notes.rows)
 report.capability.C187_normalClearsAfterDone=rows.length===3&&rows.every(x=>x.cleared)
 report.capability.C187_noExtraProbe=rows.length===3&&rows.every(x=>x.stillB&&x.calls===3)
 // Preserve the mechanism anchor against an implementation that happens to pass due to mocked sequencing.
 const cache=readFileSync(new URL('../../lib/host-probes.mjs',import.meta.url),'utf8')
 const probes=readFileSync(new URL('../../lib/host-runtime-probes.mjs',import.meta.url),'utf8')
 const index=readFileSync(new URL('../../index.js',import.meta.url),'utf8')
 report.capability.C187_lexicalSelfCheck=/\.finally\(\(\)\s*=>\s*\{\s*if\s*\(this\.flights\.get\(key\)\?\.promise\s*===\s*promise\)/.test(cache)
  && ['ffmpeg','ytdlp','gpu'].every(id=>new RegExp('const '+id+' = new ProbeCache\\(').test(probes))
  && /createRuntimeProbes\(/.test(index)
}catch(e){report.fatal=String(e.stack||e)}
console.log(JSON.stringify(report))