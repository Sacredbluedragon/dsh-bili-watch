import fs from 'node:fs';
import cp from 'node:child_process';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {syncBuiltinESMExports} from 'node:module';
import {basename,join,relative} from 'node:path';
const env=process.env;
const read0=fs.readFileSync, append0=fs.appendFileSync, open0=fs.openSync, un0=fs.unlinkSync, rm0=fs.rmSync, st0=fs.fstatSync, cl0=fs.closeSync, write0=fs.writeFileSync;
const log=(...a)=>append0(env.Z_LOG,JSON.stringify(a)+'\n');
const deny=(s)=>{log('blocked',String(s));throw Error('fixture external action blocked')};
const cacheKind=(file)=>{
 const n=basename(String(file)).toLowerCase(); 
 if(!String(file).startsWith(env.BILI_WATCH_CACHE))return;
 if(n.startsWith('.bv27orchidaz-p')&&n.includes('.lock'))return 'lock';
 if(n.startsWith('bv27orchidaz-p')&&/\.txt(?:\.cues\.json|\.tmp)?$/.test(n))return 'cache';
};
fs.readFileSync=(f,...a)=>{const k=cacheKind(f); if(k)log(k+':read',basename(f),relative(env.BILI_WATCH_CACHE,f).replaceAll('\\','/')); return read0(f,...a)};
fs.unlinkSync=(f,...a)=>{const k=cacheKind(f); if(k)log(k+':unlink',basename(f)); return un0(f,...a)};
fs.rmSync=(f,...a)=>{const k=cacheKind(f); if(k)log(k+':rm',basename(f)); return rm0(f,...a)};
const rename0=fs.renameSync;
fs.renameSync=(from,to,...a)=>{
 if(String(to).startsWith(env.BILI_WATCH_CACHE)&&(
   (env.Z_CASE||'').startsWith('b-promote-fail') && /[.]txt$/.test(String(to)) && /[.]tmp$/.test(String(from)))){
   log('rename:refused',basename(from),basename(to));throw Object.assign(Error('controlled write refused'),{code:'EACCES'});
 }
 return rename0(from,to,...a);
};
const copy0=fs.copyFileSync;
fs.copyFileSync=(from,to,...a)=>{
 if(env.Z_CASE==='b-diag-fail' && String(to).startsWith(env.BILI_WATCH_CACHE) && String(to).endsWith('.zero.wav')){
   log('copy:refused',basename(from),basename(to));throw Object.assign(Error('controlled diagnostic write refused'),{code:'EACCES'});
 }
 return copy0(from,to,...a);
};
const fds=new Set();
fs.openSync=(f,...a)=>{
 const k=cacheKind(f); if(k)log(k+':open',basename(f),a[0]);
 const fd=open0(f,...a);
 if(String(f).startsWith(env.BILI_WATCH_DEPS)&&basename(String(f))==='model.bin')fds.add(fd);
 return fd;
};
fs.fstatSync=(fd,...a)=>{const v=st0(fd,...a); if(fds.has(fd))v.size=400000001; return v};
fs.closeSync=(fd,...a)=>{fds.delete(fd);return cl0(fd,...a)};
let memReads=0;os.freemem=()=>{const amount=env.Z_CASE==='initial-high-then-low-text'?(memReads++===0?4096:384):(env.Z_CASE==='initial-low-then-high-text'&&memReads++>0)?4096:Number(env.Z_MEM);log('memory',amount);return amount*1024*1024};
cp.execFileSync=(bin,a)=>{
 if(a[0]==='-version'&&/ffmpeg/i.test(bin)){log('probe:ffmpeg');return 'fixture ffmpeg'}
 if(a[0]==='-B'&&a[1]==='-c'&&/python/i.test(bin)){log(a[2].includes('faster_whisper')?'probe:asr':'probe:ocr');return ''}
 if(a.includes('-ac')&&String(a.at(-1)).endsWith('.wav')&&/ffmpeg/i.test(bin)){
  if(!String(a.at(-1)).startsWith(env.BILI_WATCH_CACHE))return deny('wav destination');
  const src=new URL(a[a.indexOf('-i')+1]);
  if(src.origin!==env.Z_ORIGIN || src.pathname!=='/stub-audio')return deny('wav source');
  log('audio:extract',src.searchParams.get('cid'),basename(a.at(-1))); write0(a.at(-1),'fixture wav'); return '';
 }
 return deny(basename(String(bin)));
};
const spawnWorker=cp.spawn.bind(cp);
cp.spawn=(bin,a)=>{
 if(env.Z_CASE==='b-real-late' && /ffmpeg/i.test(bin) && a.includes('-ac')){
  const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
  child.stdout.setEncoding=child.stderr.setEncoding=()=>{};child.kill=()=>true;
  const out=a.at(-1);if(!String(out).startsWith(env.BILI_WATCH_CACHE)||!out.endsWith('.wav'))return deny('hosted wav');
  write0(out,'fixture wav');log('audio:extract',env.Z_CID,basename(out));queueMicrotask(()=>child.emit('close',0,null));return child;
 }
 if(env.Z_CASE==='b-real-late' && basename(String(a[0]))==='_bili-asr.py'){
  const out=a[a.indexOf('-o')+1];if(!String(out).startsWith(env.BILI_WATCH_CACHE)||!/[.][a-f0-9]{32}[.]tmp$/.test(out))return deny('late worker target');
  // Real child signals readiness; write only on parent's acknowledgement of an actual IPC disconnect.
  const script="process.stdout.write('READY\\n');process.stdin.once('data',()=>{require('node:fs').writeFileSync(process.argv[1],'LATE-MUST-NOT-PUBLISH\\n<!--end-->\\n');process.stdout.write(JSON.stringify({text:'LATE-MUST-NOT-PUBLISH'})+'\\n');process.stdin.destroy()})";
  const w=spawnWorker(process.execPath,['-e',script,out],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{SystemRoot:env.SystemRoot,HOME:env.HOME,TEMP:env.TEMP,TMP:env.TMP}});
  let ready=false;w.stdout.on('data',s=>{if(!ready&&String(s).includes('READY')){ready=true;log('worker:ready',w.pid);process.send({bFixture:'ready'})}});
  process.once('disconnect',()=>{log('host:disconnected',process.connected);w.stdin.end('write')});
  w.once('close',code=>{log('worker:closed',code,read0(out,'utf8'))});return w;
 }
 const name=basename(String(a[0])); 
 if(name!=='ocr.py'&&name!=='_bili-asr.py')return deny(basename(String(bin)));
 const child=new EventEmitter();
 child.stdout=new EventEmitter();child.stderr=new EventEmitter();
 child.stdout.setEncoding=child.stderr.setEncoding=()=>{};child.kill=()=>true;
 if(name==='ocr.py'){
  if(!String(a[1]).startsWith(env.TMP)||!a.includes('--ordered-list'))return deny('ocr directory');
  const ord=JSON.parse(read0(join(a[1],'ocr-order.json'),'utf8')); log('engine:ocr',ord,ord.map(x=>read0(join(a[1],x),'utf8')));
  queueMicrotask(()=>{child.stdout.emit('data',Buffer.from('=== '+ord[0]+' ===\nSCREEN-P2-AMBER-904\n'));child.stderr.emit('data',Buffer.from('[ocr] summary chars=23 loadFail=0 empty=0 total=1\n'));child.emit('close',0,null)});
 }else{
  log('engine:asr',a[a.indexOf('--device')+1],basename(a[a.indexOf('-o')+1]));
  if(['c-execute-orphan-zero','b-second-zero','b-diag-fail'].includes(env.Z_CASE)){
   queueMicrotask(()=>{child.stderr.emit('data',Buffer.from('VAD no speech; chars=0'));child.emit('close',0,null)});
   return child;
  }
  if(env.Z_CASE==='c-execute-own-fallback'){
   write0(a[a.indexOf('-o')+1],'NEW-WORKER-FALLBACK-ONLY\n<!--end-->\n');
   queueMicrotask(()=>child.emit('close',0,null));return child;
  }
  if(['c-execute-fail','b-admitted-half-fail-text','b-admitted-half-fail-asr'].includes(env.Z_CASE)){
   write0(a[a.indexOf('-o')+1],'HALF-FROM-FAILED-WORKER');
   queueMicrotask(()=>{child.stderr.emit('data',Buffer.from('fixture controlled failure'));child.emit('close',5,null)});
   return child;
  }
  const seg=Array.from({length:7},(_,i)=>({start:i*Number(env.Z_DUR)/7,end:(i+1)*Number(env.Z_DUR)/7,no_speech_prob:0.01,text: 'YDAY-P2-COPPER-683 段'+i+'。这段合成字幕来自昨天的完整语音转写，明天能按原分集取回就不用再听一遍。'.repeat(3)}));
  queueMicrotask(()=>{child.stdout.emit('data',Buffer.from(JSON.stringify({vad:{ok:true,sec:212},text:seg.map(x=>x.text).join(''),segments:seg})+'\n'));child.emit('close',0,null)});
 }
 return child;
};
for(const fn of ['spawnSync','exec','execSync','execFile','fork'])cp[fn]=deny;
syncBuiltinESMExports();
const native=globalThis.fetch;
if(!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(env.Z_ORIGIN))throw Error('unsafe loopback origin');
const allowed=new Set(['/x/web-interface/view','/x/web-interface/nav','/x/player/wbi/v2','/x/player/playurl','/p1.json']);
globalThis.fetch=(input,init)=>{
 const u=new URL(input?.url??String(input));
 if(u.hostname!=='api.bilibili.com'||!allowed.has(u.pathname))return deny(u.hostname+u.pathname);
 const h=new Headers(init?.headers);
 if(h.has('authorization')||/(SESSDATA|bili_jct|DedeUserID)=/i.test(h.get('cookie')??''))return deny('unexpected authorization');
 h.delete('cookie');h.set('x-fixture-dur',env.Z_DUR);h.set('x-fixture-cid',env.Z_CID);h.set('x-fixture-case',env.Z_CASE);
 return native(env.Z_ORIGIN+u.pathname+u.search,{...init,headers:h,redirect:'error'});
};

