/** A single hosted CLI attempt owns its child, streams, IPC terminal facts and
 * timer. The host supplies platform facilities and paths, not business decisions. */
import {TextDecoder} from 'node:util'
import {invocationFacts,type Exit,type Terminal} from './host-terminal.mjs'
import {logRun} from './runs.mjs'

import {encodeHostedTuning,type HostedTuning} from './tuning.mjs'
type Tuning = HostedTuning
type Abort = {
  aborted:boolean
  addEventListener(type:'abort',listener:()=>void,opts:{once:true}):void
  removeEventListener(type:'abort',listener:()=>void):void
}
type Options = {timeoutMs?:number;signal?:Abort|null;tuning?:Tuning|null}
type Stream = {on(event:'data',callback:(data:Uint8Array)=>void):unknown}
type Child = {
  pid?:number
  connected?:boolean
  disconnect():void
  stdout:Stream
  stderr:Stream
  on(event:'message',listener:(message:unknown)=>void):unknown
  on(event:'error',listener:(error:unknown)=>void):unknown
  on(event:'close',listener:(code:number|null)=>void):unknown
}
type SpawnOptions = {
  windowsHide:true
  detached:boolean
  stdio:['ignore','pipe','pipe','ipc']
  env:Record<string,string|undefined>
}
type Runtime = {
  script:string
  interpreter:{path:string;electron:boolean}
  env:Record<string,string|undefined>
  windows:()=>boolean
  spawn(bin:string,argv:string[],opts:SpawnOptions):Child
  execSync(bin:string,argv:string[],opts:{windowsHide:true}):unknown
  kill(pid:number,signal:'SIGKILL'):unknown
  error(message:string):void
  readTuning():Tuning
  runsFile():string
  videoDir(bv:string):string
  version:string
}
// Existing fixture shortens the actual global timeout for controlled tests.
declare function clearTimeout(handle:unknown):void
const describe=(e:unknown)=>e instanceof Error?e.message:String(e)
function outerBudgetMs(readTuning:Runtime['readTuning'],tuning:Tuning|null):number{
  try{return Math.max(1_200_000,((tuning??readTuning()).asrTimeoutSec+180)*1000)}
  catch{return 1_200_000}
}
// Keep complete representation: budget/truncation and held receipts belong to
// host-delivery; cutting a stream here could turn JSON into a bogus result.
// A decoder owns the UTF-8 byte boundary independently for each pipe.
function collector(){
  const decoder=new TextDecoder('utf-8')
  let chunks:string[]=[]
  return {
    add(value:Uint8Array){chunks.push(decoder.decode(value,{stream:true}))},
    take(){const result=(chunks.join('')+decoder.decode()).trim();chunks=[];return result},
  }
}
export function createHostRunner(runtime:Runtime) {
  function killTree(child:Child|undefined):boolean{
    if(!child?.pid)return false
    try{
      if(runtime.windows())runtime.execSync('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true})
      else runtime.kill(-child.pid,'SIGKILL')
      return true // Signal submission is not observed process-family exit.
    }catch(e){
      runtime.error(`[dsh-bili-watch] killTree 杀 pid=${child.pid} 失败：${describe(e)}`)
      return false
    }
  }
  return function runLook(args:string[],{timeoutMs=0,signal=null,tuning=null}:Options={}):Promise<Terminal&{ms:number}>{
    const limitMs=timeoutMs>0?timeoutMs:outerBudgetMs(runtime.readTuning,tuning)
    const facts=invocationFacts(args,runtime.interpreter)
    const t0=Date.now()
    return new Promise(resolve=>{
      const stdout=collector(),stderr=collector()
      let child:Child|undefined,timer:unknown,done=false
      const finish=(result:Exit)=>{
        if(done)return
        const final=facts.finish(result)
        if(!final)return
        done=true
        try{if(timer!==undefined)clearTimeout(timer)}catch{}
        try{signal?.removeEventListener('abort',onAbort)}catch{}
        const ms=Date.now()-t0
        const command=String(args[0]||'')
        const bv=['clean','login','hot'].includes(command)?'':String(args[1]||'')
        logRun(runtime.runsFile,{command,bv,argv:args,code:final.code,ms,stderr:final.err,version:runtime.version},{videoDirOf:runtime.videoDir})
        resolve({...final,ms})
      }
      const stop=(code:-2|-3,why:string)=>{
        if(done)return
        if(args[0]==='text'&&child?.connected)try{child.disconnect()}catch{}
        finish(facts.stop(code,why,stdout.take(),killTree(child)))
      }
      const onAbort=()=>stop(-3,'本次宿主调用已被用户取消')
      if(signal?.aborted){
        finish({code:-3,out:'',err:'本次宿主调用已被用户取消；未启动子进程，本次没有由该子进程写入的输出。'})
        return
      }
      try{
        child=runtime.spawn(runtime.interpreter.path,[runtime.script,...args],{
          windowsHide:true,
          stdio:['ignore','pipe','pipe','ipc'],
          env:{...runtime.env,ELECTRON_RUN_AS_NODE:'1',BILI_WATCH_REQUEST_V1:encodeHostedTuning(tuning)},
          detached:!runtime.windows(),
        })
      }catch(e){
        finish({code:-1,out:'',err:`启动失败：${describe(e)}`})
        return
      }
      child.on('message',message=>{if(!done)facts.receive(message)})
      child.stdout.on('data',d=>{if(!done)stdout.add(d)})
      child.stderr.on('data',d=>{if(!done)stderr.add(d)})
      child.on('error',e=>{if(!done)finish({code:-1,out:stdout.take(),err:describe(e)})})
      child.on('close',code=>{if(!done)finish({code,out:stdout.take(),err:stderr.take()})})
      timer=setTimeout(()=>{
        if(done)return
        const mins=Math.round(limitMs/60000)
        stop(-2,(stderr.take()+`\n[超时] 整条命令超过 ${mins} 分钟，宿主已停止等待（不是转写自己报的超时）`).trim())
      },limitMs)
      if(signal){
        if(signal.aborted)onAbort()
        else signal.addEventListener('abort',onAbort,{once:true})
      }
    })
  }
}
