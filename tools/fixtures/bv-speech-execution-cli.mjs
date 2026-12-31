import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {dirname,resolve,join,basename} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const own=dirname(fileURLToPath(import.meta.url));
// node tools/fixtures/asr-cache-cli.mjs [package-or-tree] [fresh-evidence-directory] [--baseline|--budget-only|--cues-only]
// Read a real plugin entry; only external I/O and operating-system resources are supplied by the fixture.
const proof=resolve(process.argv[2] || join(own,'../..'));
const baseline=process.argv[4]==='--baseline';
const budgetOnly=process.argv[4]==='--budget-only';
const orderOnly=process.argv[4]==='--cues-order-only';
const cuesOnly=process.argv[4]==='--cues-only'||orderOnly;
const setup=process.argv[3]?resolve(process.argv[3]):fs.mkdtempSync(join(tmpdir(),'bw-asr-cache-'));
if(process.argv[3])fs.mkdirSync(setup);
const hash=(f)=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const put=(f,data)=>{fs.mkdirSync(dirname(f),{recursive:true});fs.writeFileSync(f,data)};
const root=join(setup,'bili_watch_71675f71'),deps=join(setup,'deps'),home=join(setup,'home'),tmp=join(setup,'tmp');
fs.mkdirSync(tmp);fs.mkdirSync(home);
const bv='BV27OrchidAz', p1=736561, p2=836572,p2new=936583,dur=231;
const bin=join(setup,'ffmpeg.exe');put(bin,'fixture');
put(join(deps,'_bili-asr.py'),'# clean fixture engine seam\n');
put(join(deps,'deps-config.json'),JSON.stringify({asrMaxSec:300,asrMemMB:1536,asrDevice:'cpu'}));
put(join(deps,'.venv-asr','Scripts','python.exe'),'inert');
put(join(deps,'.venv-ocr','Scripts','python.exe'),'inert');
const model=join(deps,'.hf-home','hub','models--Systran--faster-whisper-small');
put(join(model,'refs','main'),'fixture');
for(const n of ['model.bin','config.json','tokenizer.json','vocabulary.txt'])put(join(model,'snapshots','fixture',n),'inert');
put(join(root,'.bili-watch-root'),JSON.stringify({version:1,createdAt:'2026-12-26T06:00:00.000Z'}));
const frame=join(root,bv,'frames','p2','6s'), img=bv+'-01.jpg';
put(join(frame,img),'FIXTURE ACTUAL P2 FRAME');put(join(frame,'unlisted.jpg'),'UNLISTED WRONG CONTENT');
put(join(frame,'manifest.json'),JSON.stringify({ok:true,bv,p:2,step:6,scene:false,sceneTh:null,frames:1,files:[img],times:null}));
const asrDir=join(root,bv,'asr');
const serverLog=[];
const api=(data)=>({code:0,data});
const server=createServer((req,res)=>{
 const u=new URL(req.url,origin), cid=Number(req.headers['x-fixture-cid']), duration=Number(req.headers['x-fixture-dur']);
 serverLog.push({case:req.headers['x-fixture-case'],route:u.pathname,cid:u.searchParams.get('cid'),auth:Boolean(req.headers.authorization||req.headers.cookie)});
 let r;
 if(u.pathname==='/x/web-interface/view')r=api({aid:71129,bvid:bv,title:'合成的兰花样本',owner:{name:'fixture',mid:1},duration:29+duration,pages:[{cid:p1,page:1,part:'一集',duration:29},{cid,page:2,part:'二集',duration}]});
 else if(u.pathname==='/x/web-interface/nav')r=api({isLogin:false,wbi_img:{img_url:'https://i0.hdslb.com/00112233445566778899aabbccddeeff.png',sub_url:'https://i0.hdslb.com/ffeeddccbbaa99887766554433221100.png'}});
 else if(u.pathname==='/x/player/wbi/v2')r=api({subtitle:{subtitles:Number(u.searchParams.get('cid'))===p1?[{lan:'zh-CN',subtitle_url:'//api.bilibili.com/p1.json'}]:[]}});
 else if(u.pathname==='/p1.json')r={body:[{from:1,to:3,content:'P1-OFFICIAL-SUBTITLE-219'}]};
 else if(u.pathname==='/x/player/playurl')r=req.headers['x-fixture-case'].includes('offline')?{code:-503,message:'fixture offline'}:api({dash:{audio:[{baseUrl:origin+'/stub-audio?cid='+u.searchParams.get('cid'),bandwidth:27}]}});
 else {res.writeHead(404);res.end();return};
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify(r));
});
await new Promise((r,j)=>server.listen(0,'127.0.0.1',r).once('error',j));
const origin='http://127.0.0.1:'+server.address().port;
const results={};let raw,cues,rawSha,cueSha;
const statusFiles=()=>Object.fromEntries((fs.existsSync(asrDir)?fs.readdirSync(asrDir):[]).map(n=>[n,fs.statSync(join(asrDir,n)).isDirectory()?'directory':hash(join(asrDir,n))]));
async function call(id,cmd,mem,{cid=p2,page=2,fast=false,max,seconds=dur,format='json',noTime=false,out=null}={}){
 const zlog=join(setup,id+'.ndjson');put(zlog,'');
 const before=statusFiles(), begin=performance.now(); let stdout='',stderr='';
 const env={SystemRoot:process.env.SystemRoot||'C:\\Windows',PATH:join(setup,'bin'), BILI_WATCH_CACHE:root,BILI_WATCH_DEPS:deps,BILI_WATCH_PROJ:deps,
  HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,DSH_HOME:join(home,'dsh'),TMP:tmp,TEMP:tmp,TMPDIR:tmp,Z_LOG:zlog,Z_CASE:id,Z_DUR:''+seconds,Z_CID:''+cid,Z_MEM:''+mem,Z_ORIGIN:origin};
 const argv=[cmd,'https://www.bilibili.com/video/'+bv+'?p='+page+'&t=7','--ffmpeg',bin];
 if(cmd==='text'){if(format)argv.push('--format',format);argv.push('--step','6'); if(!format)argv.push('--full');}
 if(max!=null)argv.push('--asr-max',String(max));
 if(cmd==='asr')argv.push('--full');
 if(out)argv.push('--out',out);
 if(noTime)argv.push('--no-time');
 if(fast)argv.push('--fast');
 const child=spawn(process.execPath,['--import',pathToFileURL(join(own,'asr-cache-seams.mjs')).href,join(proof,'tools','look.mjs'),...argv],{env,cwd:setup,...(id==='b-real-late'?{stdio:['ignore','pipe','pipe','ipc']}:{})});
 if(id==='b-real-late')child.on('message',msg=>{if(msg?.bFixture==='ready'&&child.connected)child.disconnect()});
 child.stdout.setEncoding('utf8').on('data',s=>stdout+=s);child.stderr.setEncoding('utf8').on('data',s=>stderr+=s);
 let rc,signal;
 const timeout=setTimeout(()=>child.kill(),20000);
 try{
   // On Windows with explicitly disconnected IPC, 'close' can fail to follow 'exit' even after both pipes reach EOF.
   // The decision needs actual process exit AND the complete two streams, not an IPC close callback.
   if(id==='b-real-late'){
     const eof=s=>new Promise((r,j)=>s.readableEnded?r():s.once('end',r).once('error',j));
     const exited=new Promise((r,j)=>child.once('exit',(...a)=>r(a)).once('error',j));
     [[rc,signal]]=await Promise.all([exited,eof(child.stdout),eof(child.stderr)]);
   }else [rc,signal]=await new Promise((r,j)=>child.once('close',(...a)=>r(a)).once('error',j));
 }finally{clearTimeout(timeout)}
 let payload=null;if(cmd==='text')try{payload=JSON.parse(stdout)}catch{}
 const events=fs.readFileSync(zlog,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
 const requests=serverLog.filter(x=>x.case===id), after=statusFiles();
 const event=(...names)=>events.filter(x=>names.includes(x[0]));
 const record=results[id]={argv,rc,signal,wallMs:+(performance.now()-begin).toFixed(3),stdout,stderr,payload,before,after,events,requests,
  counted:{reads:event('cache:read').map(x=>x[1]),lock:event('lock:open','lock:unlink','lock:rm','lock:read'),playurl:requests.filter(x=>x.route.endsWith('/playurl')).length,
   download:requests.filter(x=>x.route==='/stub-audio').length,extract:event('audio:extract').length,inference:event('engine:asr').length,ocr:event('engine:ocr').length}};
 put(join(setup,'last-completed.json'),JSON.stringify(results));
 assert(!events.some(e=>e[0]==='blocked'));assert(requests.every(e=>!e.auth));assert(!signal);
 return record;
}
try {
 const first=await call('c-execute-cold','asr',4096);
 assert.equal(first.rc,0); assert.equal(first.counted.extract,1); assert.equal(first.counted.inference,1);
 const name=Object.keys(first.after).find(n=>n.includes('-p2-'+p2+'-')&&n.endsWith('.txt'));
 assert(name); const key=join(asrDir,name), good=hash(key);
 assert.match(fs.readFileSync(key,'utf8'),/YDAY-P2-COPPER-683/);
 assert.match(fs.readFileSync(key,'utf8'),/<!--end-->\s*$/);
 const absent=join(deps,'.venv-asr','Scripts','python.exe');
 fs.renameSync(absent,absent+'.keep');
 try {
   for(const cmd of ['asr','text']){
     const warm=await call('c-execute-warm-missing-engine-'+cmd,cmd,384);
     assert.equal(warm.rc,0); assert.match(warm.payload?.text??warm.stdout,/YDAY-P2-COPPER-683/);
     assert.equal(warm.counted.playurl,0); assert.equal(warm.counted.extract,0); assert.equal(warm.counted.inference,0);
     assert.equal(hash(key),good);
   }
   const missing=await call('b-missing-engine-no-cache','asr',4096,{cid:p2new+8});
   assert.equal(missing.rc,1);assert.equal(missing.counted.playurl,0);assert.equal(missing.counted.extract,0);
   assert.equal(missing.counted.inference,0);assert.deepEqual(missing.before,missing.after);
 } finally {fs.renameSync(absent+'.keep',absent)}
 const second=await call('c-execute-new-cid','text',4096,{cid:p2new});
 assert.equal(second.rc,0); assert.equal(second.payload.source,'asr');
 assert.equal(second.counted.extract,1);assert.equal(second.counted.inference,1);
 assert(second.after&&Object.keys(second.after).some(n=>n.includes('-p2-'+p2new+'-')&&n.endsWith('.txt')));
 assert.equal(hash(key),good);
 const newKey=join(asrDir,Object.keys(second.after).find(n=>n.includes('-p2-'+p2new+'-')&&n.endsWith('.txt')));
 fs.writeFileSync(newKey,'HALF-NEW-CID');
 const half=hash(newKey);
 const refuse=await call('c-execute-half-low','asr',384,{cid:p2new});
 assert.equal(refuse.rc,1);assert.equal(refuse.counted.extract,0);assert.equal(refuse.counted.inference,0);
 assert.equal(hash(newKey),half);
 // An interrupted older worker left a complete fixed .tmp. A zero/no-write
 // worker must not consume that orphan or export it as the requested result.
 const orphan=newKey+'.tmp',orphanBody='STALE-COMPLETE-ORPHAN-DO-NOT-READ';
 fs.writeFileSync(orphan,orphanBody+'\n<!--end-->\n');const orphanSha=hash(orphan);
 const exported=join(root,bv,'asr-p2.json'); const exportedSha=hash(exported);
 const zero=await call('c-execute-orphan-zero','asr',4096,{cid:p2new});
 assert.equal(zero.rc,1);assert.equal(zero.counted.inference,1);
 assert.match(zero.stdout+zero.stderr,/转写零字/);assert(!zero.stdout.includes(orphanBody));
 assert.equal(hash(orphan),orphanSha);assert.equal(hash(exported),exportedSha);assert(!fs.existsSync(newKey));
 const retained=Object.keys(zero.after).filter(n=>n.endsWith('.zero.wav'));
 assert.equal(retained.length,1); assert.equal(retained[0],basename(newKey)+'.zero.wav');
 const still=await call('b-second-zero','asr',4096,{cid:p2new});
 assert.equal(still.rc,1); assert.match(still.stdout+still.stderr,/已有文件，本次音频未另存/);
 assert.deepEqual(still.after,zero.after);assert.equal(hash(orphan),orphanSha);assert.equal(hash(exported),exportedSha);
 const fallback=await call('c-execute-own-fallback','asr',4096,{cid:p2new});
 assert.equal(fallback.rc,0);assert.match(fallback.stdout,/NEW-WORKER-FALLBACK-ONLY/);
 assert(!fallback.stdout.includes(orphanBody));assert.equal(hash(orphan),orphanSha);assert(!fs.existsSync(newKey));
 // Move old fixture aside (not a product deletion) so the previous fail/no-tmp assertion remains relevant.
 fs.renameSync(orphan,join(setup,'preserved-orphan.txt'));
 const fail=await call('c-execute-fail','asr',4096,{cid:p2new});
 assert.equal(fail.rc,1); assert.equal(fail.counted.inference,1);
 assert(!fs.existsSync(newKey)); assert(!Object.keys(fail.after).some(n=>n.endsWith('.tmp')||n.endsWith('.lock')||(n.endsWith('.wav')&&!n.endsWith('.zero.wav'))));
 assert.equal(hash(key),good);
 const retry=await call('c-execute-retry','asr',4096,{cid:p2new});
 assert.equal(retry.rc,0); assert.equal(retry.counted.inference,1);assert.match(fs.readFileSync(newKey,'utf8'),/<!--end-->\s*$/);
 // Use an unused CID so every refusal reaches a real worker and the real publication code.
 const cidF=p2new+1, explicit=join(setup,'指定 正文.json');
 const instant=await call('b-promote-fail-now','text',4096,{cid:cidF});
 assert.equal(instant.rc,0);assert.match(instant.payload.text,/YDAY-P2-COPPER-683/);
 assert.match(instant.stderr,/正文可读.*没有保存可复用/);assert(instant.events.some(x=>x[0]==='rename:refused'));
 assert(!Object.keys(instant.after).some(n=>n.includes('-'+cidF+'-')&&n.endsWith('.txt')));
 const specified=await call('b-promote-fail-export','text',4096,{cid:cidF,out:explicit});
 assert.equal(specified.rc,0);assert.match(JSON.parse(fs.readFileSync(explicit,'utf8')).text,/YDAY-P2-COPPER-683/);
 assert.match(specified.stderr,/正文可读.*没有保存可复用/);assert(!Object.keys(specified.after).some(n=>n.includes('-'+cidF+'-')&&n.endsWith('.txt')));
 const badTarget=join(setup,'blocked-parent');put(badTarget,'NOT A DIRECTORY');
 const bad=await call('b-promote-fail-export-refused','text',4096,{cid:cidF,out:join(badTarget,'指定 正文.json')});
 assert.notEqual(bad.rc,0);assert.equal(fs.readFileSync(badTarget,'utf8'),'NOT A DIRECTORY');assert(!fs.existsSync(join(badTarget,'指定 正文.json')));
 const noDiag=await call('b-diag-fail','asr',4096,{cid:cidF});
 assert.equal(noDiag.rc,1);assert.match(noDiag.stdout+noDiag.stderr,/转写零字/);assert.doesNotMatch(noDiag.stdout+noDiag.stderr,/音频已留在/);
 assert(noDiag.events.some(x=>x[0]==='copy:refused'));assert.deepEqual(noDiag.before,noDiag.after);
 assert.match(fallback.stderr,/正文可读.*没有保存可复用/);
 const late=await call('b-real-late','text',4096,{cid:cidF});
 assert.equal(late.rc,1);assert.match(late.stderr,/宿主已断开/);assert(!late.payload?.text);assert.deepEqual(late.before,late.after);
 const cancelEvents=late.events.filter(x=>['worker:ready','host:disconnected','worker:closed'].includes(x[0]));
 assert.deepEqual(cancelEvents.map(x=>x[0]),['worker:ready','host:disconnected','worker:closed']);
 assert.equal(cancelEvents[1][1],false);assert.equal(cancelEvents[2][1],0);assert.match(cancelEvents[2][2],/LATE-MUST-NOT-PUBLISH/);
 const again=await call('b-after-cancel-retry','text',4096,{cid:cidF});
 assert.equal(again.rc,0);assert.match(again.payload.text,/YDAY-P2-COPPER-683/);assert.equal(again.counted.inference,1);
 assert(Object.keys(again.after).some(n=>n.includes('-'+cidF+'-')&&n.endsWith('.txt')));assert.equal(hash(key),good);
 const lastCid=cidF+9, tag=name.slice(name.lastIndexOf('-')+1), halfKey=join(asrDir,bv+'-p2-'+lastCid+'-small-'+tag);
 const halfBytes='HALF-DO-NOT-RETIRE-UNTIL-ADMITTED';put(halfKey,halfBytes);const halfHash=hash(halfKey);
 const transition=await call('initial-high-then-low-text','text',4096,{cid:lastCid,seconds:231});
 assert.equal(transition.rc,1);assert.match(transition.stdout+transition.stderr,/可用内存/);
 assert.deepEqual(transition.events.filter(x=>x[0]==='memory').map(x=>x[1]),[4096,384]);
 assert.equal(transition.counted.extract,0);assert.equal(transition.counted.inference,0);
 assert.equal(hash(halfKey),halfHash);assert(!transition.events.some(x=>x[0]==='cache:rm'));
 for(const cmd of ['text','asr']){
  put(halfKey,halfBytes);
  const fail=await call('b-admitted-half-fail-'+cmd,cmd,4096,{cid:lastCid});
  if(cmd==='asr')assert.notEqual(fail.rc,0);else assert(!fail.payload?.text?.includes('HALF-DO-NOT-RETIRE'));
  assert.equal(fail.counted.extract,1);assert.equal(fail.counted.inference,1);
  assert(fail.events.some(x=>x[0]==='cache:rm'&&x[1]===basename(halfKey)));assert(!fs.existsSync(halfKey));
  assert(!Object.keys(fail.after).some(n=>n.includes('-'+lastCid+'-')&&n.endsWith('.tmp')));
  assert.equal(hash(key),good);
 }
 put(halfKey,halfBytes);const resume=await call('b-admitted-half-success','asr',4096,{cid:lastCid});
 assert.equal(resume.rc,0);assert.equal(resume.counted.extract,1);assert.equal(resume.counted.inference,1);
 assert.match(fs.readFileSync(halfKey,'utf8'),/<!--end-->\s*$/);assert.notEqual(hash(halfKey),halfHash);
 const nonces=new Set();
 for(const run of [first,second,zero,fallback,fail,retry]){
   const audio=run.events.find(e=>e[0]==='audio:extract')[2];
   const tmp=run.events.find(e=>e[0]==='engine:asr')[2];
   const a=audio.match(/-([a-f0-9]{32})\.wav$/),b=tmp.match(/\.([a-f0-9]{32})\.tmp$/);
   assert(a&&b);assert.equal(a[1],b[1]);assert(!nonces.has(a[1]));nonces.add(a[1]);
   assert(!run.after[tmp]);assert(!run.after[audio]);assert(!run.after['.'+bv+'-p2.lock']);
 }
 assert(!zero.events.some(e=>e[0]==='cache:read'&&e[1]===basename(orphan)));

}finally{
 await new Promise(r=>server.close(r));
 put(join(setup,'proof.json'),JSON.stringify({proof,cliSha:hash(join(proof,'tools/look.mjs')),cases:results},null,2));
 console.log(JSON.stringify({cases:Object.keys(results).length,proof:join(setup,'proof.json')}));
}
