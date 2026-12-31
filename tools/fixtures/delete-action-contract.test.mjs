import test from 'node:test'
import assert from 'node:assert/strict'
import {requestDelete,makeDeleteResult} from '../../lib/delete-protocol.mjs'
import {deleteCredentials,deleteResidue,performDelete} from '../../lib/delete-targets.mjs'

test('auth and lock policy per requested target; keep order and invalidate only changed outcomes',()=>{
  const calls=[]
  const io={busy:()=>({migration:'',download:()=>''}),acquire:()=>{calls.push('lock');return{}},release:()=>calls.push('release'),safe:String,
    perform:id=>{calls.push(id);return makeDeleteResult(id,'deleted')},invalidate:()=>calls.push('invalidate')}
  const x=requestDelete({targets:[' credential ','credential','ytdlp','ffmpeg'],confirmed:'true'},io)
  assert.deepEqual(calls,['lock','ytdlp','release','invalidate']);assert.deepEqual(x.results.map(r=>[r.id,r.status]),[['credential','skipped'],['ytdlp','deleted'],['ffmpeg','skipped']])
  calls.length=0;const l=requestDelete({targets:['credential','cuda'],confirmed:'1'},{...io,busy:()=>({migration:'',download:()=>'busy'})})
  assert.deepEqual(calls,['credential','invalidate']);assert.equal(l.results[1].why,'busy')
})
test('credential retry reports concrete protected location and never unlinks it',()=>{
 const files=new Set(['S','L']),deleted=[]
 const io={lstat:p=>{if(!files.has(p))throw Object.assign(Error(),{code:'ENOENT'});return {isFile:()=>p==='S',isDirectory:()=>p==='L',isSymbolicLink:()=>false}},
 unlink:p=>{deleted.push(p);files.delete(p)},safe:String,mask:String},paths={shared:'S',legacy:'L'}
 const first=deleteCredentials(io,paths),retry=deleteCredentials(io,paths)
 assert.equal(first.status,'partial');assert.deepEqual(first.remaining.map(r=>r.id),['legacy']);assert.equal(retry.status,'failed');assert.match(retry.why,/目录/);assert.deepEqual(deleted,['S'])
})
test('CUDA readback is authoritative; a vanished interpreter or failed reinspection cannot report success',()=>{
 const samples=[{python:'owned',bytes:20,why:''},{python:'',bytes:0,why:'unknown'}],calls=[]
 const io={cuda:()=>samples.shift(),uninstall:(p,args)=>calls.push([p,...args]),resetGpu:()=>calls.push('reset'),safe:String}
 const r=performDelete(io,'cuda');assert.equal(r.status,'failed');assert.equal(r.remaining.length,1);assert.deepEqual(calls,[['owned','-m','pip','uninstall','-y','nvidia-cublas-cu12','nvidia-cudnn-cu12','nvidia-cuda-nvrtc-cu12'],'reset'])
})
test('non-files never admitted by status; broken links are unlinkable objects, not absent',()=>{
 const io={ytdlp:()=>'fixed',mask:String,safe:String,lstat:()=>({isFile:()=>false,isDirectory:()=>true,isSymbolicLink:()=>false})}
 assert.equal(deleteResidue(io,{id:'ytdlp'},{present:false}).present,false)
 assert.equal(performDelete(io,'ytdlp').locations[0].state,'kept')
 assert.equal(deleteResidue({...io,lstat:()=>({isFile:()=>false,isSymbolicLink:()=>true})},{id:'ytdlp'},{present:false}).present,true)
})