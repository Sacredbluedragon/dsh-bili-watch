import test from 'node:test'
import assert from 'node:assert/strict'
import {classifyQrPoll,parseQrChallenge,pollStep,checkStep} from '../../lib/login-protocol.mjs'
import {createHostLogin,checkHostLogin} from '../../lib/login-host.mjs'

const challenge = {data:{url:'http://127.0.0.1/INVALID-SENTINEL',qrcode_key:'synthetic-key'}}
const response = code => ({data:{code}})
test('纯协议：确认不同于成功，未知和显式失败都不会成功', () => {
  assert.equal(classifyQrPoll(response(0)), 'confirmed')
  for (const [code,state] of [[86101,'waiting'],[86090,'scanned'],[86038,'expired'],['86101','waiting'],['0','unknown'],[null,'unknown'],[7,'unknown']]) {
    assert.equal(classifyQrPoll(response(code)),state)
  }
  assert.equal(parseQrChallenge(challenge)?.key,'synthetic-key')
  assert.equal(parseQrChallenge({data:{url:5,qrcode_key:'x'}}),null)
  assert.equal(pollStep({state:'ok',ok:true}).act,'ok')
  assert.equal(pollStep({state:'ok'}).act,'ok')
  assert.equal(pollStep({state:'ok',ok:false}).act,'retry')
  for(const state of ['waiting','scanned'])assert.equal(pollStep({state,ok:false}).act,'wait')
  for(const state of ['expired','error'])assert.equal(pollStep({state,ok:false}).act,'stop')
  assert.equal(pollStep({ok:false}).act,'retry')
  assert.equal(checkStep({state:'expired',ok:false}).state,'expired')
  assert.equal(checkStep({state:'ok',ok:false}).state,'unknown')
  assert.equal(checkStep({state:'wrong'}).state,'unknown')
})
test('宿主：不回显错误；等待、扫码、过期不会写凭证；成功只在写入之后', async()=>{
  let writes=0, code=86101, reject=false, jar={sessdata:'INVALID-SECRET',dedeuserid:'INVALID-MID'}
  const h=createHostLogin({
    generate:async()=>challenge,render:async()=>'<svg/>',
    poll:async()=>({body:response(code),cookies:[]}),
    prepare:async()=>jar,save:()=>{if(reject)throw Error('INVALID-SECRET');writes++}
  })
  assert.equal((await h.qr()).ok,true)
  for(const [next,expected] of [[86101,'waiting'],[86090,'scanned'],[86038,'expired'],[13,'error']]){
    code=next;assert.equal((await h.poll('synthetic-key')).state,expected);assert.equal(writes,0)
  }
  code=0;reject=true
  assert.deepEqual(await h.poll('synthetic-key'),{ok:false,state:'error',why:'凭证写入失败'})
  reject=false;jar={};assert.equal((await h.poll('synthetic-key')).state,'error')
  jar={sessdata:'INVALID-SECRET',dedeuserid:'INVALID-MID'}
  assert.deepEqual(await h.poll('synthetic-key'),{ok:true,state:'ok',data:{mid:'INVALID-MID'}})
  assert.equal(writes,1)
})
test('同进程在途旧轮被新发起替代；后来的显式独立 key 保持旧调用权限', async()=>{
  let writes=0, release
  const pending=new Promise(resolve=>{release=resolve})
  const h=createHostLogin({
    generate:async()=>challenge,render:async()=>'<svg/>',
    poll:async()=>({body:response(0),cookies:[]}),
    prepare:async()=>{await pending;return {sessdata:'INVALID-SECRET'}},
    save:()=>writes++
  })
  await h.qr()
  const old=h.poll('old-key')
  await Promise.resolve()
  await h.qr()
  release()
  assert.equal((await old).state,'error');assert.equal(writes,0)
  assert.equal((await h.poll('explicit-legacy-key')).state,'ok');assert.equal(writes,1)
})
test('后续独立检查严格三态，四种凭证读失败零请求，故障不泄露原文',async()=>{
  let requests=0
  for(const why of ['enoent','incomplete','bad-json','unreadable']){
    const r=await checkHostLogin(()=>({ok:false,why}),async()=>{requests++;return {}})
    assert.equal(r.state,'unknown')
  }
  assert.equal(requests,0)
  const read=()=>({ok:true,value:{sessdata:'INVALID-SECRET'}})
  for(const [data,state] of [[{code:0,data:{isLogin:true}},'ok'],[{code:0,data:{isLogin:false}},'expired'],[{code:-101},'expired'],[{code:0,data:{isLogin:'false'}},'unknown'],[{code:-352},'unknown'],[{code:'INVALID-SECRET'},'unknown']]){
    const r=await checkHostLogin(read,async()=>data)
    assert.equal(r.state,state);assert.ok(!JSON.stringify(r).includes('INVALID-SECRET'))
  }
  assert.equal((await checkHostLogin(read,async()=>{throw Error('INVALID-SECRET')})).state,'unknown')
})
