import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
const here=path.dirname(fileURLToPath(import.meta.url))
const root=process.env.BW_CASE_ROOT??path.join(os.tmpdir(),'bw-source-input')
fs.mkdirSync(root,{recursive:true})
const box=fs.mkdtempSync(path.join(root,'run-'))
const prod=process.env.BW_CASE_PRODUCT??path.resolve(here,'../..')
const cli=path.join(prod,'tools/look.mjs'),pre=new URL('./source-input-transport.mjs',import.meta.url).href
const bv='BV1Cid7Ab9Q2', url='https://www.bilibili.com/video/'+bv, short='https://b23.tv/good'
const report=(name,result)=>fs.writeFileSync(path.join(box,name,'result.json'),JSON.stringify(result,null,2))
function run(name,args){
 const dir=path.join(box,name);fs.mkdirSync(dir);const env={}
 for(const k of ['SystemRoot','SystemDrive','WINDIR','PATH','PATHEXT','COMSPEC','NODE_OPTIONS','DOT_GATE_ALLOW','DOT_GATE_TRACE'])if(process.env[k])env[k]=process.env[k]
 for(const k of ['HOME','USERPROFILE','TEMP','TMP','TMPDIR','DSH_HOME','LOCALAPPDATA','APPDATA','BILI_WATCH_PROJ','BILI_WATCH_DEPS'])fs.mkdirSync(env[k]=path.join(dir,k))
 fs.writeFileSync(path.join(env.BILI_WATCH_DEPS,'.anon-buvid3'),'0123456789ABCDEF0123456789ABCDEFinfoc')
 const cache=env.BILI_WATCH_CACHE=path.join(dir,'bili_watch_71675f71'), log=env.BW_C116_REQUEST_LOG=path.join(dir,'trace.jsonl')
 if(name.startsWith('clean-')){fs.mkdirSync(cache);fs.writeFileSync(path.join(cache,'sentinel.txt'),'retain')}
 const argv=args.map(x=>x==='<cache>'?path.join(cache,'x.json'):x==='<local>'?path.join(dir,'not here clip.mp4'):x)
 const t=Date.now(),r=spawnSync(process.execPath,['--import',pre,cli,...argv],{env,cwd:dir,encoding:'utf8',timeout:10000,windowsHide:true})
 const tr=fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse):[]
 const result={argv,rc:r.status,ms:Date.now()-t,error:r.error?.message,stdout:r.stdout,stderr:r.stderr,trace:tr,cache:fs.existsSync(cache)?fs.readdirSync(cache):[],sentinel:fs.existsSync(path.join(cache,'sentinel.txt'))}
 report(name,result);return result
}
const journey=(name,target,p,ids,cid)=>test(name,()=>{
 const argv=['danmaku',target,...(p?['--p',String(p)]:[]),'--format','json'],r=run(name,argv)
 assert.equal(r.rc,0,r.stderr);assert.deepEqual(r.trace[0].id.slice(1),argv)
 assert.deepEqual(r.trace.slice(1).map(i=>i.kind),ids);assert.equal(r.trace.at(-1).id,cid);assert.match(r.stdout,new RegExp('C116-CID-'+cid))
})
journey('bare',bv,0,['view','dm'],81401)
journey('av','av708114',0,['aid','view','dm'],81401)
journey('share','【标题 BV0OtherAb9Q2】 '+url+'?p=2。',0,['view','dm'],81593)
journey('override',url+'?p=1',2,['view','dm'],81593)
journey('dup-p',url+'?p=3&p=2',0,['view','dm'],81401)
journey('short','标题 '+short+'。',0,['dns','short','aid','view','dm'],81274)
journey('short-selected-av-before-recommendation','https://b23.tv/related',0,['dns','short','aid','view','dm'],81274)
for(const [name,extra,cid] of [['bodybv',[],81401],['bodyav',['aid'],81401],['bodyurl',[],81593],['canonical',[],81593]])
  journey('short-'+name,'https://b23.tv/'+name,0,['dns','short',...extra,'view','dm'],cid)
journey('short-override','https://b23.tv/canonical',3,['dns','short','view','dm'],81274)
journey('fragment',url+'#timeline',0,['view','dm'],81401)
const stop=(name,argv,rc,rx,calls,json=false)=>test(name,()=>{
 const r=run(name,argv);assert.equal(r.rc,rc,r.stderr);assert.match(r.stdout+r.stderr,rx);assert.deepEqual(r.trace.slice(1).map(x=>x.kind),calls);if(json)assert.equal(JSON.parse(r.stdout).ok,false)
 if(name.startsWith('clean-'))assert.equal(r.sentinel,true)
 if(['bad-p','bad-output','preview','help','bad-cacheout','unknown'].includes(name))assert.deepEqual(r.cache,[])
})
stop('bad-p',['danmaku','av708114','--p','x'],2,/--p/,[])
stop('bad-output',['sheet',short,'--out','illegal.exe'],2,/图片|后缀/,[])
stop('preview',['substrip',short,'--dry-run'],2,/预演/,[])
stop('help',['substrip',short,'--dry-run','--help'],0,/用法/,[])
stop('bad-cacheout',['danmaku','av708114','--format','json','--out','<cache>'],1,/缓存根/,[],true)
stop('unknown',['xx','av708114'],1,/未知命令/,[])
stop('clean-extra',['clean','av708114','--dry-run'],1,/不接受视频目标/,[])
stop('clean-garbage',['clean','???','--dry-run'],1,/无法识别输入/,[])
stop('generic',['sub','https://example.invalid/clip','--format','json'],1,/B 站|B站/,[])
stop('empty',['danmaku','--format','json'],2,/需要 BV/,[])
stop('foreign',['danmaku','https://example.invalid/'+bv,'--format','json'],1,/别的网站/,[],true)
stop('av-fail',['danmaku','av999','--format','json'],1,/转换失败/,['aid'],true)
stop('short-fail',['danmaku','https://b23.tv/missing','--format','json'],1,/短码不存在/,['dns','short'],true)
for(const name of ['recommend','prose','foreign','redirfail','contradict','disagree','fake'])
  stop('short-stop-'+name,['danmaku','https://b23.tv/'+name,'--format','json'],1,/完整链接.*BV/,['dns','short',...(name==='redirfail'?['aid']:[])],true)
stop('local',['local','<local>'],1,/not here clip/,[])
test('keyword and ignored hot surplus are not sources',()=>{
 const a=run('keyword',['search','two words av708114']);assert.ok(a.trace.some(x=>x.kind==='list'&&x.id.includes('two words av708114')),JSON.stringify(a))
 const b=run('hot',['hot','av708114']);assert.ok(b.trace.some(x=>x.kind==='list'),JSON.stringify(b))
 for(const r of [a,b])assert.ok(!r.trace.some(x=>['aid','dns','short','view'].includes(x.kind)))
})

