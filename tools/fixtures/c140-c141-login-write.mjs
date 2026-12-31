// C140/C141: real CLI, synthetic challenges, actual atomic-file success/failure.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
const ROOT=join(import.meta.dirname,'..','..'), LOOK=join(ROOT,'tools','look.mjs')
const dir=mkdtempSync(join(tmpdir(),'bw-c140-c141-')), out={fatal:null,lanes:{}}
const p=join(dir,'preload.cjs')
const preload=`
const fs=require('node:fs')
for(const k of ['node:http','node:https','node:net','node:tls']){
  const m=require(k), deny=()=>{throw Error('fixture: real network denied')}
  for(const n of ['request','get','connect','createConnection'])if(typeof m[n]==='function')m[n]=deny
}
global.fetch=async input=>{
 const u=new URL(input), h=new Headers({'content-type':'application/json'})
 const count=process.env.BW_LOGIN_WRITE_CALLS
 if(u.pathname==='/x/passport-login/web/qrcode/generate'){
   fs.appendFileSync(count,'generate\\n')
   return new Response(JSON.stringify({data:{url:'https://invalid.example/synthetic',qrcode_key:'synthetic-new'}}),{headers:h})
 }
 if(u.pathname==='/x/passport-login/web/qrcode/poll' && u.searchParams.get('qrcode_key')==='synthetic-new'){
   fs.appendFileSync(count,'poll\\n')
   for(const s of ['SESSDATA=INVALID-A; Path=/','bili_jct=INVALID-B; Path=/','buvid3=INVALID-C; Path=/','buvid4=INVALID-D; Path=/'])h.append('set-cookie',s)
   return new Response(JSON.stringify({data:{code:0}}),{headers:h})
 }
 throw Error('fixture: unexpected fetch denied')
}
`
try{
 writeFileSync(p,preload)
 const env={}
 for(const k of ['SystemRoot','WINDIR','NODE_OPTIONS','DOT_GATE_ALLOW','DOT_GATE_TRACE'])if(process.env[k])env[k]=process.env[k]
 for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','TMPDIR','DSH_HOME','BILI_WATCH_DEPS','BILI_WATCH_PROJ','BILI_WATCH_CACHE','XDG_CACHE_HOME','HF_HOME','PIP_CACHE_DIR','UV_CACHE_DIR','PATH','ProgramFiles']){
   env[k]=join(dir,k);mkdirSync(env[k],{recursive:true})
 }
 const key=join(env.BILI_WATCH_DEPS,'login-key.json'), cred=join(env.DSH_HOME,'bili-watch','credential.json')
 const count=join(dir,'calls'), rjson=f=>JSON.parse(readFileSync(f,'utf8'))
 function invoke(name,args){
   writeFileSync(count,'')
   const r=spawnSync(process.execPath,['--require',p,LOOK,'login',...args],{cwd:dir,env:{...env,BW_LOGIN_WRITE_CALLS:count},encoding:'utf8',timeout:10000})
   const k=existsSync(key)&&statSync(key).isFile(), c=existsSync(cred)&&statSync(cred).isFile()
   out.lanes[name]={rc:r.status,calls:readFileSync(count,'utf8').split('\n').filter(Boolean),key:k,keyCorrect:k&&rjson(key).qrcode_key==='synthetic-new',cred:c,credCorrect:c&&rjson(cred).sessdata==='INVALID-A'&&rjson(cred).note==='扫码登录（look.mjs login），只用于读取 AI 字幕',keyError:(r.stderr||'').includes('登录信息写入失败'),credError:(r.stderr||'').includes('凭证写入失败'),success:(r.stdout||'').includes('登录成功')}
 }
 invoke('first',[])
 invoke('confirmed',['--poll'])
 invoke('second',[])
 // Make the actual destination a directory: real atomic rename must fail.
 rmSync(cred);mkdirSync(cred)
 invoke('credWriteFail',['--poll'])
 rmSync(key);mkdirSync(key)
 invoke('keyWriteFail',[])
}catch{out.fatal='fixture setup or observation failed'}
finally{rmSync(dir,{recursive:true,force:true})}
console.log('C140_141_JSON='+JSON.stringify(out))
