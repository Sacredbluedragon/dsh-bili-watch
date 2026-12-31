import test from 'node:test'
import assert from 'node:assert/strict'
import {matchSingleVideoLink,textOfUserMessage,installAutoHint} from '../../lib/auto-hint.mjs'
import * as legacy from '../../auto-trigger.js'
const bv='BV1234567890', full='https://www.bilibili.com/video/'+bv+'?p=2&t=30', short='https://b23.tv/ABCDE'
const msg=(id,text,source='user')=>({id,source:{kind:source},content:[{type:'text',text}]})
test('old entry identity; strict single-link and quoted/attached/non-user-text boundaries',()=>{
 assert.equal(legacy.matchSingleVideoLink,matchSingleVideoLink)
 assert.equal(legacy.textOfUserMessage,textOfUserMessage)
 for(const [s,kind,id] of [[bv,'bare',bv],[full,'full',bv],[short,'short',''],['<'+full+'>','full',bv],['<user_query>'+bv+'</user_query>','bare',bv],['https://www.bilibili.com/video/sample?bvid='+bv,'full',bv]])
   assert.deepEqual(matchSingleVideoLink(s),{hit:true,kind,bv:id})
 for(const s of ['','/bili '+bv,'看一下 '+bv,bv+' '+bv,'> '+bv,'<system-reminder>'+bv+'</system-reminder>'+bv,'https://example.invalid/?bvid='+bv])
   assert.equal(matchSingleVideoLink(s).hit,false,s)
 assert.deepEqual(textOfUserMessage({content:[{type:'text',text:bv},{type:'image'}]}),{ok:false,text:''})
 assert.deepEqual(textOfUserMessage(msg(1,bv)),{ok:true,text:bv})
})
function setup(enabled=true,createMessage=x=>x,overrides={}) {
 let hook
 const log=[]
 installAutoHint({on(event,fn){assert.equal(event,'agent/pre-step');hook=fn},logger:{info(m){log.push(m)}}},{enabled:()=>enabled,createMessage,name:'dsh-bili-watch',...overrides})
 return {hook,log}
}
test('first step, user-only, repeat suppression and exact original result on no notice',async()=>{
 const {hook}=setup()
 const d={kind:'enter',messages:[msg('u',full),msg('assistant',bv,'assistant'),msg('external','看 '+bv)],other:4}
 let calls=0;const next=async()=>{calls++;return d}
 for(const payload of [{step:2},{step:1,signal:{aborted:true}}]) assert.equal(await hook(payload,next),d)
 const x=await hook({step:1},next)
 assert.equal(x.messages.length,4);assert.equal(x.other,4);assert.equal(x.messages[0],d.messages[0]);assert.equal(d.messages.length,3)
 assert.deepEqual(x.messages.at(-1).source,{kind:'dsh-bili-watch',form:'notice',summary:'检测到单条 B 站视频链接'})
 assert.match(x.messages.at(-1).content[0].text,/command=peek/);assert.equal(await hook({step:1},next),d);assert.equal(calls,4)
 const s=await hook({step:1},async()=>({kind:'enter',messages:[msg('short',short)]}))
 assert.match(s.messages.at(-1).content[0].text,/公共 DNS/)
 assert.doesNotMatch(s.messages.at(-1).content[0].text,/command=peek/)
})
test('optional SDK, setting and recoverable constructor error do not swallow host next rejection',async()=>{
 assert.equal(setup(false).hook,undefined);assert.equal(setup(true,null).hook,undefined)
 let fail=true;const {hook,log}=setup(true,x=>{if(fail)throw Error('injected');return x})
 const d={kind:'enter',messages:[msg('same',bv)]}
 assert.equal(await hook({step:1},async()=>d),d);assert.match(log[0],/injected/)
 fail=false;assert.equal((await hook({step:1},async()=>d)).messages.length,2)
 await assert.rejects(hook({step:1},async()=>{throw Error('host-next')}),/host-next/)
})
test('legacy cap semantics (not unbounded state), including restart',async()=>{
 const {hook}=setup()
 const decision=id=>({kind:'enter',messages:[msg(id,bv)]})
 for(let i=0;i<=500;i++){const x=await hook({step:1},async()=>decision(i));assert.equal(x.messages.length,2)}
 assert.equal((await hook({step:1},async()=>decision(0))).messages.length,2)
 const fresh=setup()
 assert.equal((await fresh.hook({step:1},async()=>decision(0))).messages.length,2)
})