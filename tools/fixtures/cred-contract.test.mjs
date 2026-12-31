import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {credPaths,readCred,adoptLegacyCred,runtimeCredPick,missingCredFields,pickLoginCookies,fillBuvids} from '../../lib/cred.mjs'
import {classifyLoginResponse,classifyLoginError} from '../../lib/login-check.mjs'
const valid={sessdata:'synthetic-a',bili_jct:'synthetic-b',buvid3:'synthetic-c',buvid4:'synthetic-d'}
const make=()=>{const dir=mkdtempSync(join(tmpdir(),'g-cred-contract-'));return {shared:join(dir,'shared','credential.json'),legacy:join(dir,'legacy','credential.json')}}
const put=(p,raw)=>{mkdirSync(join(p,'..'),{recursive:true});writeFileSync(p,raw)}
test('shared wins even broken; doctor observes without migrating; no implicit fallback',()=>{
 const p=make()
 assert.deepEqual(runtimeCredPick(p),{ok:false,path:p.shared,why:'enoent'})
 assert.equal(adoptLegacyCred(p).path,p.shared)
 put(p.legacy,JSON.stringify(valid))
 assert.deepEqual(runtimeCredPick(p),{ok:true,path:p.shared,migrated:true})
 assert.equal(existsSync(p.shared),false)
 put(p.shared,'bad-json')
 assert.equal(runtimeCredPick(p).why,'bad-json')
 assert.equal(adoptLegacyCred(p).sharedExists,true)
 assert.equal(readFileSync(p.shared,'utf8'),'bad-json')
})
test('legacy complete migrated byte-for-byte serialization, incomplete and write failure stay legacy',()=>{
 const p=make()
 put(p.legacy,JSON.stringify(valid))
 assert.equal(adoptLegacyCred(p).moved,true)
 assert.equal(readFileSync(p.shared,'utf8'),JSON.stringify(valid,null,2))
 assert.equal(readFileSync(p.legacy,'utf8'),JSON.stringify(valid))
 const q=make()
 put(q.legacy,JSON.stringify({sessdata:'synthetic'}))
 assert.equal(runtimeCredPick(q).why,'incomplete')
 assert.equal(adoptLegacyCred(q).problem,'incomplete')
 assert.equal(existsSync(q.shared),false)
 const r=make()
 put(r.legacy,JSON.stringify(valid))
 put(join(r.shared,'..'),'block')
 const a=adoptLegacyCred(r)
 assert.equal(a.problem,'write-failed')
 assert.equal(a.path,r.legacy)
 assert.equal(a.moved,false)
 assert.equal(Boolean(a.cred),true)
})
test('read boundary distinguishes missing, malformed and incomplete; truthy non-string preserved',()=>{
 const p=make()
 assert.equal(readCred(p.legacy).why,'enoent')
 put(p.legacy,'null')
 assert.deepEqual(missingCredFields(null),['sessdata','bili_jct','buvid3','buvid4'])
 assert.equal(readCred(p.legacy).why,'incomplete')
 put(p.legacy,JSON.stringify({...valid,buvid4:7}))
 assert.equal(readCred(p.legacy).ok,true)
 const before=process.env.DSH_HOME
 try{process.env.DSH_HOME=join(p.shared,'..','..');const cp=credPaths(join(p.legacy,'..'))
 assert.equal(cp.legacy,p.legacy);assert.equal(cp.shared,join(process.env.DSH_HOME,'bili-watch','credential.json'))}
 finally{if(before===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=before}
})
test('cookie collection and SPI supplement: no extra call if both already set; failed response preserves jar',async()=>{
 const jar=pickLoginCookies(['SESSDATA=synthetic-a;k=v','bili_jct=synthetic-b','buvid3=synthetic-c','unknown=omitted'])
 assert.equal(Object.keys(jar).length,3)
 const original=globalThis.fetch;let calls=0
 try{
  globalThis.fetch=async (url,init)=>{assert.equal(url,'http://127.0.0.1/mock');assert.equal(init.headers['User-Agent'],'synthetic');calls++;return {json:async()=>({data:{b_3:'replacement',b_4:'synthetic-d'}})}}
  assert.equal(await fillBuvids(jar,{timeoutMs:50,ua:'synthetic',spi:'http://127.0.0.1/mock'}),jar)
  await fillBuvids(jar,{timeoutMs:50,ua:'synthetic',spi:'http://127.0.0.1/mock'})
  assert.equal(calls,1)
  assert.equal(jar.buvid3,'synthetic-c');assert.equal(jar.buvid4,'synthetic-d')
  globalThis.fetch=async()=>{throw new Error('synthetic fail')}
  assert.deepEqual(await fillBuvids({},{timeoutMs:50,ua:'synthetic',spi:'http://127.0.0.1/mock'}),{})
 }finally{globalThis.fetch=original}
})
test('login verdict is strict, no spoofed success or false expired',()=>{
 for(const [j,state] of [[{code:0,data:{isLogin:true}},'ok'],[{code:0,data:{isLogin:false}},'expired'],[{code:-101},'expired'],[{code:0,data:{isLogin:'false'}},'unknown'],[{code:0,data:{isLogin:1}},'unknown'],[{code:0,data:{}},'unknown'],[{code:-352},'unknown'],[null,'unknown']]){
  const v=classifyLoginResponse(j);assert.equal(v.state,state)
  assert.ok(!('data' in v))
 }
 for(const [e,why] of [[{netKind:'dns'},'DNS'],[new Error('HTTP 412'),'412'],[new Error('返回 HTML'),'HTML'],[new Error('timeout'),'超时']])assert.ok(classifyLoginError(e).why.includes(why))
})
