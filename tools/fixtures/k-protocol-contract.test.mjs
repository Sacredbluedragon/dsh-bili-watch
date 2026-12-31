// Offline contract: real jget and actual CLI child, only loopback transport.
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {spawn} from 'node:child_process'
import {mkdirSync,existsSync,writeFileSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import * as api from '../../lib/bili-api.mjs'
import {lazyAnonHeaders} from '../../lib/anonymous-device.mjs'
import * as keys from '../../lib/keys.mjs'
import {videoMeta} from '../../lib/video-meta.mjs'
const run=process.env.K_RUN
assert.ok(run && /^[dD]:[\\/]/.test(run),'require exclusive D drive K_RUN')
const tree=resolve(fileURLToPath(new URL('../..',import.meta.url)))
const anonRoot=join(run,'anon-device');const H=lazyAnonHeaders(anonRoot,{ua:'fixture-agent',ref:'fixture-ref'})
const marker=join(anonRoot,'.anon-buvid3')
assert.equal(existsSync(marker),false)
const cred={sessdata:'SYNTH_NOT_REAL_A',bili_jct:'SYNTH_NOT_REAL_B',buvid3:'SYNTH_NOT_REAL_C',buvid4:'SYNTH_NOT_REAL_D'}
const base={ua:'fixture-agent',ref:'fixture-ref',anon:H}
assert.equal(api.headersFor(null,base),H)
const logged=api.headersFor(cred,base);assert.equal(existsSync(marker),false)
assert.ok(logged.Cookie.includes(cred.sessdata));assert.ok(logged.Cookie.includes(cred.buvid4))
assert.ok(!('Cookie' in api.commentsHeaders(null,base)))
assert.ok(!api.commentsHeaders(cred,base).Cookie.includes(cred.buvid3))
assert.match(H.Cookie,/^buvid3=[0-9A-F]{32}infoc;/)
assert.ok(existsSync(marker))
assert.equal(lazyAnonHeaders(anonRoot,base).Cookie,H.Cookie)
assert.equal(api.headersFor(null,base).Cookie,H.Cookie)
assert.equal(keys.bvOf('https://www.bilibili.com/video/BV1mock00001?p=2'),'BV1mock00001')
assert.equal(keys.cleanKey('NUL.txt'),'_misc')
assert.equal(keys.cutCp('a🍀b',2),'a🍀')
assert.equal(keys.PROVEN_NAME_RE.test('sub-p2.txt'),false)
assert.equal(keys.PROVEN_NAME_RE.test('sub.txt'),true)
const log=[];let mode='normal';let p2cid=202
const server=createServer((req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1')
 const h=req.headers.cookie||''
 const state=h.includes('SESSDATA=')?'login':h.includes('buvid3=')?'anon':'none'
 log.push({path:u.pathname,cid:u.searchParams.get('cid'),state,hasWbi:u.searchParams.has('w_rid')})
 const send=(result,status=200,type='application/json')=>{res.writeHead(status,{'content-type':type});res.end(typeof result==='string'?result:JSON.stringify(result))}
 if(u.pathname==='/html')return send('<html>fixture challenge</html>',200,'text/html')
 if(u.pathname==='/412')return send('fixture challenge',412,'text/plain')
 if(u.pathname==='/code')return send({code:-352,message:'fixture gate'})
 if(u.pathname==='/bad')return send('broken',200,'text/plain')
 if(u.pathname.endsWith('/view')){
  if(mode==='html') return send('<html>fixture challenge</html>',200,'text/html')
  return send({code:0,data:{aid:999,title:'Fixture two pages',owner:{name:'fixture'},pages:[{cid:101,duration:9},{cid:p2cid,duration:13}],duration:22}})
 }
 if(u.pathname.endsWith('/nav') && mode==='missing') return send({code:-101,message:'fixture login required'})
 if(u.pathname.endsWith('/nav'))return send({code:state==='login'?0:-101,data:{isLogin:state==='login',wbi_img:{img_url:'https://fixture/aabbccddeeff00112233445566778899.png',sub_url:'https://fixture/11223344556677889900aabbccddeeff.png'}}})
 if(u.pathname.endsWith('/wbi/v2'))return send({code:0,data:{subtitle:{subtitles:[{lan:'zh',subtitle_url:'https://api.bilibili.com/subtitle-'+u.searchParams.get('cid')+'-'+state}]}}})
 if(u.pathname.includes('/subtitle-'))return send({body:[{from:0,to:2,content:u.pathname.split('/').at(-1)}]})
 return send({code:-404},404)
})
await new Promise((r,e)=>{server.once('error',e);server.listen(0,'127.0.0.1',r)})
const port=server.address().port, root='http://127.0.0.1:'+port
const guard=join(run,'guard.mjs')
writeFileSync(guard,`const original=globalThis.fetch;globalThis.fetch=(input,init)=>{const u=new URL(typeof input==='string'?input:input.url);if(u.hostname==='api.bilibili.com')return original('${root}'+u.pathname+u.search,{...init,redirect:'error'});if(u.hostname==='127.0.0.1' && u.port==='${port}')return original(input,{...init,redirect:'error'});throw Error('unexpected network destination blocked')}`)
const get=(url,headers)=>{const u=new URL(url);assert.equal(u.hostname,'api.bilibili.com');return api.jget(root+u.pathname+u.search,{headers:headers??H})}
const results=[]
try{
 const vp=await api.viewOf({get},'BV1mock00001','2')
 assert.equal(vp.cid,202);assert.equal(vp.dur,13)
 assert.deepEqual(videoMeta('BV1mock00001',vp),{bv:'BV1mock00001',title:'Fixture two pages',up:'fixture',dur:13,p:2,pages:2})
 await assert.rejects(api.viewOf({get},'BV1mock00001',0),/正整数/)
 await assert.rejects(api.viewOf({get},'BV1mock00001',3),/超出范围/)
 const sub=await api.fetchSubtitle({get,ua:'fixture-agent'},vp.aid,vp.cid,logged)
 assert.equal(sub.text,'subtitle-202-login')
 assert.equal(log.at(-1).state,'none')
 const subAnon=await api.fetchSubtitle({get,ua:'fixture-agent'},vp.aid,vp.cid,H)
 assert.equal(subAnon.text,'subtitle-202-anon')
 assert.ok(log.some(x=>x.cid==='202'&&x.state==='login'&&x.hasWbi))
 assert.ok(log.some(x=>x.cid==='202'&&x.state==='anon'&&x.hasWbi))
 await assert.rejects(api.jget(root+'/html'),/触发风控/)
 await assert.rejects(api.jget(root+'/412'),/HTTP 412/)
 assert.equal((await api.jget(root+'/code')).code,-352)
 assert.equal((await api.jget(root+'/bad')).code,-999)
 results.push('ports and response contracts passed')
 async function cli(label,args,synthetic=false){
   const d=join(run,label),home=join(d,'home'),deps=join(d,'deps'),cache=join(d,'cache'),temp=join(d,'temp')
   for(const dir of [home,deps,cache,temp])mkdirSync(dir,{recursive:true})
   if(synthetic)writeFileSync(join(deps,'credential.json'),JSON.stringify(cred))
   const env={...process.env,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,DSH_HOME:home,TEMP:temp,TMP:temp,TMPDIR:temp,BILI_WATCH_DEPS:deps,BILI_WATCH_CACHE:cache,BILI_WATCH_PROJ:d,NODE_OPTIONS:'--import='+pathToFileURL(guard).href}
   const start=log.length
   const r=await new Promise((done,reject)=>{
     const c=spawn(process.execPath,[join(tree,'tools','look.mjs'),...args],{cwd:d,env,windowsHide:true})
     let stdout='',stderr='';c.stdout.on('data',b=>stdout+=b);c.stderr.on('data',b=>stderr+=b);c.once('error',reject)
     const timer=setTimeout(()=>{c.kill();reject(Error('CLI timeout'))},20000)
     c.once('close',rc=>{clearTimeout(timer);done({rc,stdout,stderr})})
   })
   const output=r.stdout+r.stderr
   assert.ok(!Object.values(cred).some(v=>output.includes(v)),'synthetic credential echoed')
   const hits=log.slice(start)
   results.push({label,rc:r.rc,hits,stdout:r.stdout.slice(0,600),stderr:r.stderr.slice(0,300)})
   return {...r,hits}
 }
 const a=await cli('cli-p2-login',['sub','BV1mock00001','--p','2','--format','json'],true)
 assert.equal(a.rc,0);assert.ok(a.stdout.includes('subtitle-202-login'));assert.ok(a.hits.some(x=>x.cid==='202'&&x.state==='login'))
 p2cid=303
 const b=await cli('cli-p2-changed',['sub','BV1mock00001','--p','2','--format','json'],true)
 assert.equal(b.rc,0);assert.ok(b.stdout.includes('subtitle-303-login'));assert.ok(b.hits.some(x=>x.cid==='303'))
 const v=await cli('cli-view-anon',['view','BV1mock00001','--p','2'])
 assert.equal(v.rc,0);assert.ok(v.hits.some(x=>x.state==='anon'))
 mode='html'
 const f=await cli('cli-html',['sub','BV1mock00001','--p','2','--format','json'],true)
 assert.notEqual(f.rc,0);assert.match(f.stdout+f.stderr,/触发风控/)
 mode='missing'
 // A missing-key anonymous nav must fail; valid anonymous tracks are allowed.
 const miss=await cli('cli-no-cred',['sub','BV1mock00001','--p','2','--format','json'])
 assert.notEqual(miss.rc,0)
 results.push('all actual CLI assertions passed')
} finally{
 server.closeAllConnections();await new Promise(r=>server.close(r))
 console.log(JSON.stringify(results,null,2))
}
