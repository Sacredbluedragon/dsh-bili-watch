import {test} from 'node:test'
import assert from 'node:assert/strict'
import {explicitAsr, completeBody, cachedSpeech, publishableSpeech} from '../../lib/bv-asr.mjs'

const view={p:2,cid:202,dur:231}
const body=(text,verify=null)=>({ok:true,text,chars:text.length,verify})
function fixture({root=true,legacy=null,ready=true,result=body('苹果')}={}) {
  const calls=[]
  const io={hasLegacyRoot(){calls.push('root');return root},async select(){calls.push('view');return view},
    legacy(v){assert.strictEqual(v,view);calls.push('legacy');return legacy},ready(){calls.push('ready');return ready},
    notReadyWhy(){calls.push('why');return '引擎缺失'},announce(){calls.push('announce')},
    async transcribe(v){calls.push('speech');assert.strictEqual(v,root?view:null);return result},
    reusedLegacy(){calls.push('old')}}
  return {io,calls}
}
test('verified old transcript can be delivered without an engine', async()=>{
  const f=fixture({ready:false,legacy:body('旧正文')})
  assert.deepEqual(await explicitAsr(f.io),{kind:'body',text:'旧正文',warning:null})
  assert.deepEqual(f.calls,['root','view','legacy','announce','old'])
})
test('miss binds selected view; no legacy root avoids eager view', async()=>{
  for(const root of [true,false]){
    const f=fixture({root})
    assert.equal((await explicitAsr(f.io)).text,'苹果')
    assert.deepEqual(f.calls,['root',...(root?['view','legacy']:[]),'ready','announce','speech'])
  }
})
test('no engine with miss returns unavailable; no body or run', async()=>{
  const f=fixture({ready:false})
  assert.deepEqual(await explicitAsr(f.io),{kind:'unavailable',why:'引擎缺失'})
  assert.deepEqual(f.calls,['root','view','legacy','ready','why'])
})
test('execution failure and suspect result remain distinct', async()=>{
  assert.deepEqual(await explicitAsr(fixture({result:{ok:false,why:'零字'}}).io),{kind:'failed',why:'零字'})
  const verify={suspect:true,reasons:['VAD']}
  assert.deepEqual(await explicitAsr(fixture({result:body('可疑',verify)}).io),{kind:'body',text:'可疑',warning:['VAD']})
  assert.equal(publishableSpeech('可疑',verify),false)
  assert.equal(publishableSpeech('',null),false)
  assert.equal(publishableSpeech('正文',null),true)
})
test('complete body, mismatch and ordering: sidecar cannot substitute',()=>{
  const end='<!--end-->',clean='苹果火车'
  assert.equal(completeBody(clean+'\n'+end+'\n',end),clean)
  assert.equal(completeBody(clean,end),null)
  assert.equal(completeBody(end,end),null)
  assert.equal(completeBody('  \n'+end,end),null)
  const a={from:0,to:5,content:'苹果'},b={from:4,to:10,content:'火车'}
  assert.equal(cachedSpeech(clean,[a,b]).noCues,false)
  for(const cues of [[b,a],[a,{...b,content:'另集'}],[a,{...b,from:null}],[],null]){
    const r=cachedSpeech(clean,cues);assert.equal(r.text,clean);assert.equal(r.noCues,true)
  }
})

test('asynchronous cache admission finishes before readiness and never calls engine on a verified hit',async()=>{
 const f=fixture({ready:false});
 f.io.legacy=async v=>{assert.equal(v,view);await Promise.resolve();f.calls.push('async cache');return body('可信缓存')};
 assert.equal((await explicitAsr(f.io)).text,'可信缓存');
 assert.deepEqual(f.calls,['root','view','async cache','announce','old']);
})

// Actual explicit CLI under a controlled resource/model readiness environment.
// Cross-platform: never execute the placeholder Python/FFmpeg or contact a network.
import {spawnSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,existsSync,truncateSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
test('direct low-memory ASR refuses new media before directory/partial mutation, but reads complete selected cache',()=>{
 const tree=mkdtempSync(join(tmpdir(),'bv-direct-admission-'))
 const cli=fileURLToPath(new URL('../../tools/look.mjs',import.meta.url))
 const script=fileURLToPath(new URL('../../deps/_bili-asr.py',import.meta.url))
 try{
  const guard=join(tree,'guard.mjs')
  writeFileSync(guard,`
import os from 'node:os';import cp from 'node:child_process';import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
os.freemem=()=>process.env.BW_BUDGET==='low'?16*1024*1024:8*1024*1024*1024;
const log=(row)=>fs.appendFileSync(process.env.BW_TRACE,JSON.stringify(row)+'\\n');
cp.execFileSync=(bin,args)=>{if(bin===process.env.BW_PY && args[0]==='-B' && args[1]==='-c'){log({worker:'ready'});return ''}throw Error('unexpected child')};
cp.spawn=()=>{throw Error('unexpected inference')};syncBuiltinESMExports();
globalThis.fetch=async(input)=>{
 const u=new URL(typeof input==='string'?input:input.url||input);log({path:u.pathname,cid:u.searchParams.get('cid')});
 let j;
 if(u.pathname==='/x/web-interface/view')j={code:0,data:{aid:10,title:'synthetic',owner:{name:'test'},duration:300,pages:[{cid:101,page:1,duration:40},{cid:202,page:2,duration:300}]}};
 else if(u.pathname==='/x/player/playurl')j={code:0,data:{dash:{audio:[]}}};
 else throw Error('forbidden source');
 return new Response(JSON.stringify(j),{status:200});
};`)
  const bv='BV1mock00001',tag=createHash('sha1').update(readFileSync(script)).digest('hex').slice(0,8)
  for(const [seed,budget] of [['missing','low'],['half','low'],['whole','low'],['missing','normal']]){
   const room=join(tree,seed+'-'+budget);mkdirSync(room)
   const env={PATH:process.env.PATH??'',SystemRoot:process.env.SystemRoot??'',LANG:process.env.LANG??'',BW_BUDGET:budget}
   for(const name of ['HOME','USERPROFILE','DSH_HOME','BILI_WATCH_CACHE','BILI_WATCH_DEPS','TMPDIR','TEMP','TMP']){
    env[name]=join(room,name);mkdirSync(env[name]);
   }
   env.BW_TRACE=join(room,'trace');writeFileSync(env.BW_TRACE,'')
   const cache=join(env.BILI_WATCH_CACHE,'bili_watch_71675f71');mkdirSync(cache)
   writeFileSync(join(cache,'.bili-watch-root'),JSON.stringify({version:1,createdAt:'2026-12-28T00:00:00Z'}))
   const deps=env.BILI_WATCH_DEPS;copyFileSync(script,join(deps,'_bili-asr.py'))
   env.BW_PY=join(deps,'.venv-asr',process.platform==='win32'?'Scripts':'bin',process.platform==='win32'?'python.exe':'python')
   mkdirSync(join(env.BW_PY,'..'),{recursive:true});writeFileSync(env.BW_PY,'not executable')
   const model=join(deps,'.hf-home','hub','models--Systran--faster-whisper-small'),snap=join(model,'snapshots','synthetic')
   mkdirSync(join(model,'refs'),{recursive:true});writeFileSync(join(model,'refs','main'),'synthetic');mkdirSync(snap,{recursive:true})
   for(const n of ['config.json','tokenizer.json','vocabulary.txt','model.bin'])writeFileSync(join(snap,n),'synthetic')
   truncateSync(join(snap,'model.bin'),400000001) // sparse readiness fixture; no model content
   const dir=join(cache,bv,'asr'),target=join(dir,bv+'-p2-202-small-'+tag+'.txt')
   const raw=seed==='half'?'partial\n':'本集可信口播\n<!--end-->\n'
   if(seed!=='missing'){mkdirSync(dir,{recursive:true});writeFileSync(target,raw)}
   const result=spawnSync(process.execPath,['--import',pathToFileURL(guard).href,cli,'asr',bv,'--p','2','--full'],{cwd:room,env,encoding:'utf8',timeout:20000})
   assert.equal(result.status,seed==='whole'?0:1,result.stderr+'\n'+result.stdout)
   const calls=readFileSync(env.BW_TRACE,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
   assert.equal(calls.filter(q=>q.path==='/x/player/playurl').length,budget==='normal'?1:0,seed+' '+budget)
   if(seed==='missing'&&budget==='low')assert.equal(existsSync(dir),false)
   if(seed!=='missing')assert.equal(readFileSync(target,'utf8'),raw)
   if(seed==='whole')assert.match(result.stdout,/本集可信口播/)
   if(budget==='normal')assert.ok(calls.some(q=>q.cid==='202'))
  }
 }finally{rmSync(tree,{recursive:true,force:true})}
})
