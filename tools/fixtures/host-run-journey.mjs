// Actual plugin registration with minimal defineTool service replacement.
// Real CLI case uses local nonexistent input; long/receipt and process-family
// experiments substitute controlled programs at the existing spawn boundary.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {once,EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {withHost} from './host-entry-probe.mjs'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const bv='BV17x411c7mD'
const worker=`
const fs=require('node:fs'),cp=require('node:child_process');
const base=process.argv[1],mode=process.argv[2];
if(mode==='family'){
  fs.writeFileSync(base+'.pid',String(process.pid));
  const worker=cp.spawn(process.execPath,['-e',"const fs=require('node:fs');const base=process.argv[1];fs.writeFileSync(base+'.grandpid',String(process.pid));setInterval(()=>fs.appendFileSync(base+'.beat','x'),25)",base],{stdio:'ignore'});
  setInterval(()=>fs.appendFileSync(base+'.direct','x'),25);
}else if(mode==='long'){
  const b=Buffer.from('长正文😀'.repeat(9000));
  process.stdout.write(b.subarray(0,2));setTimeout(()=>{process.stdout.write(b.subarray(2));process.stderr.write('⚠ 合成尾注\\n');},5);
}else if(mode==='receipt'){
  const target=process.argv[3];
  fs.writeFileSync(target,'receipt-bytes');
  process.send({biliWatchExport:{v:1,command:'sub',path:target}},()=>{process.stderr.write('✓ 已写入 '+target);process.exitCode=19;process.disconnect()});
}else if(mode==='plain'){
  process.stdout.write('重试正常');
}
`
let mode='cli',base,target
const children=[]
const stopChildren=[]
function transport(argv,{cmd,args,opts,spawn,launch}){
  assert.equal(opts.detached,true);assert.equal(opts.env.ELECTRON_RUN_AS_NODE,'1')
  if(mode==='cli'){
    const child=spawn(cmd,args,opts);children.push(child)
    return child
  }
  if(mode==='startup'){
    return spawn(path.join(base,'missing-runtime'),[],opts)
  }
  if(mode==='fake-late'){
    const fake=new EventEmitter()
    fake.stdout=new PassThrough();fake.stderr=new PassThrough()
    queueMicrotask(()=>{fake.emit('error',new Error('launch controlled'));fake.emit('message',{biliWatchExport:{v:1,command:'sub',path:target}});fake.emit('close',0)})
    return fake
  }
  if(mode==='family-no-kill'||mode==='family'){
    // The production options carry detached:true. The negative control
    // below swaps only termination in test scope.
    const child=spawn(cmd,['-e',worker,base,'family'],opts)
    children.push(child); stopChildren.push(child)
    return child
  }
  const child=spawn(cmd,['-e',worker,base,mode,target||''],opts)
  children.push(child)
  return child
}
const ready=async base=>{
  for(let i=0;i<100;i++){if(fs.existsSync(base+'.grandpid')&&fs.existsSync(base+'.beat')&&fs.existsSync(base+'.direct'))return;await sleep(20)}
  assert.fail('family did not start')
}
const size=(base,suffix)=>fs.statSync(base+suffix).size
const state=pid=>{
  try{return fs.readFileSync('/proc/'+pid+'/stat','utf8').split(') ')[1].split(' ')[0]}catch{return 'gone'}
}
const groupOf=pid=>Number(fs.readFileSync('/proc/'+pid+'/stat','utf8').split(') ')[1].split(' ')[2])
const family=base=>['.pid','.grandpid'].map(s=>Number(fs.readFileSync(base+s,'utf8')))
const frozen=async base=>{
  let before=['.beat','.direct'].map(s=>size(base,s))
  await sleep(250)
  return before.every((v,i)=>v===size(base,['.beat','.direct'][i]))
}
const isStopped=pid=>['gone','Z'].includes(state(pid))
const kill=process.kill
try{
await withHost(async({call,tool,tmp,work})=>{
  const request={command:'sub',bv}
  base=path.join(work,'run')
  mode='cli'
  let r=await call('tool',{command:'local',bv:path.join(work,'missing.mp4')})
  assert.equal(r.calls.length,1);assert.equal(r.result.ok,false)
  console.log('real hosted CLI missing local file:',r.result.text.slice(0,200))
  r=await call('slash','clean')
  assert.equal(r.calls.length,1);assert.equal(r.result.kind,'success',r.result.text)
  console.log('real hosted CLI fresh-empty cleanup:',r.result.text.slice(0,180))
  mode='long'
  r=await call('tool',request)
  assert(r.result.ok,r.result.text);assert.equal(r.calls.length,1)
  assert(!r.result.text.includes('�'))
  const files=fs.readdirSync(process.env.BILI_WATCH_CACHE,{recursive:true}).filter(f=>f.endsWith('.tool.txt'))
  const longFile=files.find(f=>fs.readFileSync(path.join(process.env.BILI_WATCH_CACHE,f),'utf8').includes('长正文😀'.repeat(9000)))
  assert(longFile,'full body must persist');console.log('long full file:',longFile)
  mode='receipt';target=path.join(work,'report.txt')
  r=await call('tool',{...request,out:'report.txt'})
  assert.equal(r.result.ok,false);assert.equal(fs.readFileSync(target,'utf8'),'receipt-bytes')
  assert.doesNotMatch(r.result.text,/结果已写入/)
  mode='fake-late'
  r=await call('tool',{...request,out:'report.txt'})
  assert.equal(r.result.ok,false);assert.match(r.result.text,/launch controlled/);assert.doesNotMatch(r.result.text,/结果已写入/)
  mode='startup'
  r=await call('tool',request)
  assert.equal(r.result.ok,false);assert.match(r.result.text,/ENOENT/)
  // Start a distinct real family. Production should never stop it on another
  // invocation's cancellation. All PIDs and process groups are checked.
  mode='family';base=path.join(work,'peer')
  const peerBase=base
  const peerAbort=new AbortController()
  const peer=tool.execute(request,{signal:peerAbort.signal})
  await ready(peerBase)
  for(const kind of ['cancel','timeout','negative']){
    base=path.join(work,kind); mode=kind==='negative'?'family-no-kill':'family'
    const b=base, controller=new AbortController()
    let oldTimer=global.setTimeout
    if(kind==='timeout')global.setTimeout=(fn,ms,...xs)=>oldTimer(fn,ms>=1200000?1100:ms,...xs)
    const pending=tool.execute(request,{signal:controller.signal})
    global.setTimeout=oldTimer
    await ready(b)
    const [pid,grand]=family(b)
    assert.equal(groupOf(pid),pid);assert.equal(groupOf(grand),pid)
    assert.notEqual(groupOf(family(peerBase)[0]),pid)
    if(kind==='negative')process.kill=(requested,signal)=>{
      assert.equal(requested,-pid);assert.equal(signal,'SIGKILL');return true
    }
    try{
      if(kind!=='timeout')controller.abort()
      const stopped=await pending
      assert.equal(stopped.ok,false)
      assert.match(stopped.text,kind==='timeout'?/超时/:/取消/)
    }finally{process.kill=kill}
    mode='plain'
    const retry=await call('tool',request)
    assert.equal(retry.result.ok,true);assert.match(retry.result.text,/重试正常/)
    if(kind==='negative'){
      assert.equal(await frozen(b),false,'missed-stop negative control must retain heartbeat')
      kill(-pid,'SIGKILL')
    }
    assert(await frozen(b),'stopped heartbeat')
    assert(isStopped(pid)&&isStopped(grand),'family not running')
    assert.equal(await frozen(peerBase),false,'unrelated task still writing')
    console.log(kind, {pid,grand,state:[state(pid),state(grand)],peer:'writes',retry:true})
  }
  peerAbort.abort();assert.equal((await peer).ok,false);assert(await frozen(peerBase))
  const history=path.join(process.env.DSH_HOME,'bili-watch','logs','runs.jsonl')
  const entries=fs.readFileSync(history,'utf8').trim().split('\n').map(JSON.parse)
  const actual=entries.map(e=>e.code)
  for(const code of [0,1,19,-1,-2,-3])assert(actual.includes(code),'missing run log code '+code)
  console.log('runs codes',actual)

  const lastRun=JSON.parse(fs.readFileSync(path.join(process.env.BILI_WATCH_DEPS,'last-run.json'),'utf8'))
  assert.equal(lastRun.ok,false);assert.equal(lastRun.code,-3)
},{transport})
}finally{
 process.kill=kill
 for(const child of stopChildren){
   if(child.pid&&state(child.pid)!=='gone'&&state(child.pid)!=='Z'&&groupOf(child.pid)===child.pid)try{kill(-child.pid,'SIGKILL')}catch{}
 }
}
