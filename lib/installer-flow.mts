/** Installer process lifecycle and composition. Native effects are supplied only
 * by the public CLI; existing installer modules own transfer and step decisions. */
import { parseSession, depsSource, redactProxyUserinfo, resolveProxy, proxyEnvironment, initialMirror, mirrorEndpoints, type Env } from './installer-session.mjs'
import { createInstallLock } from './installer-lock.mjs'
import { createToolSelector, curlArguments, createInstallReporter, type RunOptions } from './installer-native.mjs'
import { createLoggedRunner, createDownload, createReceipt } from './installer-transfer.mjs'
import { pythonInstallPlan, createPythonSelector, windowsPythonCandidates } from './installer-python.mjs'
import { createVenvInstaller } from './installer-venv.mjs'
import { createRecognitionInstaller } from './installer-recognition.mjs'
import { createOptionalRecognitionInstaller } from './installer-model-gpu.mjs'
import { installFfmpeg } from './installer-ffmpeg.mjs'
import { verifyExecutable, installYtdlp, recordBinaryVersions } from './installer-binary.mjs'
import { executeInstallPlan, type Step } from './download-action.mjs'
import { sanitizeLogLine } from './diag.mjs'

type Session=Extract<ReturnType<typeof parseSession>,{session:unknown}>['session']
type LockPorts=Parameters<typeof createInstallLock>[3]
type PathPorts={
 resolve(path:string):string; join(...paths:string[]):string; dirname(path:string):string; basename(path:string):string
 deps(mkdirPref:boolean):{chosen:string;pref:string;local:string}; lockFile():string
 exists(path:string):boolean; mkdir(path:string):void
}
type Messages={print(s:string):void;warn(s:string):void;error(s:string):void}
type Context={root:string;home:string;temp:string;cwd:string;win:boolean;mac:boolean;cudaSupported:boolean;arch:string;pid:number;env:Env}
type NativeIO={
 read(path:string):string; readRecovery(path:string):string; write(path:string,s:string):void
 writeExclusive(path:string,s:string):void; appendBounded(path:string,s:string):{error?:string}|void; append(path:string,s:string):void
 outLogSize(path:string):number; readOutLogFrom(path:string,offset:number):string
 entries:Parameters<typeof installFfmpeg>[1]['entries']; mkdirTemp(prefix:string):string
 mkdirOne(path:string):void; kind:Parameters<typeof createVenvInstaller>[1]['kind']; scriptReady(path:string):boolean
 isFile(path:string):boolean; copy(from:string,to:string):void; rename(from:string,to:string):void
 remove(path:string,recursive?:boolean):void; chmod(path:string,mode:number):void
 preview(path:string):string; hash(path:string):string; size(path:string):number
}
type ProcessPorts={
 run:Parameters<typeof createLoggedRunner>[1]['run'];spawn:Parameters<typeof createLoggedRunner>[1]['spawn']
 schedule:Parameters<typeof createLoggedRunner>[1]['schedule'];onExit(fn:()=>void):void
 now():number;isoNow():string;wait(ms:number):void;unique():string
 reachable(host:string):Promise<boolean>;isTTY():boolean;ask(prompt:string):Promise<string>
 inspectLock(file:string):ReturnType<LockPorts['inspect']>;readOwner(file:string):ReturnType<LockPorts['readOwner']>
}
const message=(e:unknown)=>e instanceof Error?e.message:String(e)

// Entry checks syntax before even resolving paths or constructing install effects.
export async function runInstaller(argv:readonly string[],ctx:Context,paths:PathPorts,io:NativeIO,proc:ProcessPorts,msg:Messages):Promise<number>{
 const parsed=parseSession(argv,ctx.env,ctx.cudaSupported)
 if(!parsed.ok){parsed.messages.forEach(msg.error);return 2}
 if('help' in parsed){msg.print(parsed.messages.join('\n'));return 0}
 const s=parsed.session
 for(const key of s.clearProxyKeys)delete ctx.env[key]
 const {chosen:deps,pref,local}=paths.deps(!s.dry&&s.target!=='where')
 const envDeps=ctx.env.BILI_WATCH_DEPS?paths.resolve(ctx.env.BILI_WATCH_DEPS):''
 const source=depsSource(paths.resolve(deps),envDeps,paths.resolve(local),paths.resolve(pref),()=>paths.exists(pref))
 msg.error(`==> deps 目录：${deps}（来源：${source}）`)
 if(s.target==='where'){msg.print(deps);return 0}
 if(!s.dry&&s.target!=='lockcheck'){
  try{paths.mkdir(deps)}catch(e){
   msg.error('✗ 依赖目录无法准备：'+sanitizeLogLine(message(e))+'；请检查该路径是否为普通目录及写入权限，处理后重试。')
   return 1
  }
 }
 const lockFile=paths.lockFile()
 const lock=createInstallLock(lockFile,ctx.pid,s.target,{
  inspect:()=>proc.inspectLock(lockFile),readOwner:()=>proc.readOwner(lockFile),
  removeStale:()=>io.remove(lockFile),removeOwned:()=>io.remove(lockFile),
  writeExclusive:body=>io.writeExclusive(lockFile,body),now:proc.now,onExit:proc.onExit,print:msg.print,error:msg.error,
 })
 if(s.target==='lockcheck'){
  msg.print(lockFile)
  if(!s.dry){try{paths.mkdir(paths.dirname(lockFile))}catch{};if(!lock.acquire())return 3}
  if(s.holdMs>0)proc.wait(s.holdMs)
  return 0
 }
 if(!s.dry&&!lock.acquire())return 3
 return install(s,ctx,deps,paths,io,proc,msg)
}

async function install(s:Session,ctx:Context,deps:string,paths:PathPorts,io:NativeIO,proc:ProcessPorts,msg:Messages):Promise<number>{
 const {join,dirname,basename,exists}=paths
 const {print,warn,error}=msg
 const logFile=join(deps,'download.log'),outLog=join(deps,'download.out.log')
 let logWarned=false
 const log=(line:string)=>{
  if(s.dry)return
  try{if(!io.appendBounded(logFile,`[${proc.isoNow()}] ${sanitizeLogLine(line)}`)?.error)return}catch{/* best-effort file */}
  if(!logWarned){logWarned=true;warn('下载日志 download.log 无法写入；本次请查看终端输出。')}
 }
 const step=(line:string)=>{print('==> '+line);log('==> '+line)}
 const skip=(line:string)=>{print(`    ${line}（已存在，跳过；--force 重下）`);log(`跳过：${line}（已存在）`)}
 const {cleanResultText,commandFailureDetail,persist}=createReceipt({target:s.target,runId:s.installRunId,dry:s.dry,deps,root:ctx.root,file:join(deps,'.install-result.json'),pid:ctx.pid},{
  read:io.read,write:io.write,rename:io.rename,remove:io.remove,now:proc.now,warn,log,
 })
 const run=proc.run
 const verify=(path:string,args:string[])=>verifyExecutable(path,args,{exists,run,clean:cleanResultText})
 const runLogged=createLoggedRunner(s.dry,{run,spawn:proc.spawn,schedule:proc.schedule,
  outLogSize:()=>io.outLogSize(outLog),readOutLogFrom:offset=>io.readOutLogFrom(outLog,offset),appendOutLog:line=>io.append(outLog,line)})
 const {whichAll,which,wininetProxy,curlBin,tarBin}=createToolSelector(ctx.win,ctx.env,{run:(cmd,args)=>run(cmd,args,{}),join,exists})
 let proxy:string
 try{proxy=resolveProxy(s.noProxy,s.proxyArg,ctx.env,wininetProxy)}catch(e){error('✗ '+message(e));return 2}
 const proxySafe=redactProxyUserinfo(proxy)
 Object.assign(ctx.env,proxyEnvironment(proxy,ctx.env))
 print(proxy?`    代理：${proxySafe}（curl/pip 显式 --proxy；huggingface_hub 走 HTTP(S)_PROXY）`:s.noProxy?'    代理：--no-proxy，不读系统代理；已清除本进程与子进程的环境代理设置':'    代理：未探测到（直连）')
 log(`==== fetch-deps 开始：Target=${s.target} Mirror=${s.mirror} DryRun=${s.dry}`)
 log('依赖目录：'+deps);log('代理：'+(proxySafe||'未配置（直连）'))
 const mirror=initialMirror(s.mirror,ctx.env,s.dry,proxy)
 let cn=mirror.useCN
 if(mirror.probe&&!(await proc.reachable('huggingface.co'))&&await proc.reachable('hf-mirror.com')){
  cn=true;print('    探测到 huggingface.co 不可达、hf-mirror.com 可达，自动切国内镜像（要直连请加 --mirror global）')
 }
 const {GH_PROXY,PY_INDEX,HF_ENDPOINT}=mirrorEndpoints(s.mirror,cn)
 const partFile=join(deps,'.download-part.json')
 const part:Parameters<typeof createDownload>[1]['part']=v=>{
  if(!v){try{io.remove(partFile)}catch{};return}
  const tmp=partFile+'.'+ctx.pid+'.tmp'
  try{io.write(tmp,JSON.stringify(v));io.rename(tmp,partFile)}
  catch{try{io.remove(tmp)}catch{};warn('下载进度暂无法保存，请以当前依赖复检为准')}
 }
 const download=createDownload({dry:s.dry,proxy,proxySafe,verifyHash:s.verifyHash},{
  exists,size:io.size,remove:io.remove,copy:io.copy,hash:io.hash,part,now:proc.now,pid:ctx.pid,print,log,curlBin,curlBase:()=>curlArguments(proxy),runLogged,
 })
 const pythonSelector=createPythonSelector({win:ctx.win,explicit:s.pythonArg,env:ctx.env,home:ctx.home},{
  run:(cmd,args,additions)=>run(cmd,args,{env:{...ctx.env,...additions},timeout:15000}),
  whichAll:cmd=>ctx.win?windowsPythonCandidates(cmd,{cwd:ctx.cwd,env:ctx.env},{join,resolve:paths.resolve,isFile:io.isFile}):whichAll(cmd),
  exists,join,resolve:paths.resolve,print,
 })
 const plan=()=>pythonInstallPlan({deps,root:ctx.root,win:ctx.win,env:ctx.env},{read:io.read,exists,join})
 const {pipInstall,ensureVenv}=createVenvInstaller({deps,root:ctx.root,win:ctx.win,force:s.force,dry:s.dry,proxy,index:PY_INDEX,explicitPython:!!s.pythonArg},{
  kind:io.kind,exists,join,dirname,basename,mkdir:io.mkdirOne,rename:io.rename,remove:io.remove,
  read:io.readRecovery,writeExclusive:io.writeExclusive,unique:proc.unique,plan:pythonSelector.plan,systemPython:pythonSelector.systemPython,uvPath:pythonSelector.availableUv,
  run,runLogged,download,step,skip,print,error,log,clean:sanitizeLogLine,
 })
 const optional=createOptionalRecognitionInstaller({win:ctx.win,cudaSupported:ctx.cudaSupported,dry:s.dry,force:s.force,gpu:s.gpu,inAll:s.inAll,pyIndex:PY_INDEX,hfEndpoint:HF_ENDPOINT,proxy,proxySafe},{
  plan,env:()=>ctx.env,isTTY:proc.isTTY,exists,which,run:(cmd,args)=>run(cmd,args,{}),runLogged,pipInstall,removeSnapshot:path=>io.remove(path,true),
  ask:proc.ask,print,log,step,skip,cleanResultText,commandFailureDetail,
 })
 const recognition=createRecognitionInstaller({root:ctx.root,dry:s.dry},{plan,exists,scriptReady:io.scriptReady,join,dirname,mkdir:paths.mkdir,copy:io.copy,print,ensureVenv,applyAsrGpu:optional.applyAsrGpu})
 const ffmpeg=join(deps,ctx.win?'ffmpeg.exe':'ffmpeg'),ffprobe=join(deps,ctx.win?'ffprobe.exe':'ffprobe')
 const ydName=ctx.win?'yt-dlp.exe':'yt-dlp',ytdlp=join(deps,ydName)
 const nativeInstallers:Record<string,()=>Promise<Step|void>>={
  ffmpeg:()=>installFfmpeg({exe:ffmpeg,probe:ffprobe,deps,win:ctx.win,mac:ctx.mac,arch:ctx.arch,force:s.force,dry:s.dry,ghProxy:GH_PROXY,linuxUrl:ctx.env.BILI_WATCH_FFMPEG_URL||'',tempPrefix:join(ctx.temp,'bili-watch-ffmpeg-'+ctx.pid)},{
   exists,verify,join,dirname,entries:io.entries,mkdirTemp:io.mkdirTemp,mkdir:io.mkdirOne,copy:io.copy,rename:io.rename,chmod:io.chmod,remove:io.remove,preview:io.preview,
   download,partClear:()=>part(null),tarBin,run:(cmd,args)=>run(cmd,args,{}),runLogged,step,skip,log,print,warn,error,
  }),
  ytdlp:()=>installYtdlp({exe:ytdlp,win:ctx.win,mac:ctx.mac,force:s.force,dry:s.dry,githubProxy:GH_PROXY},{
   exists,verify,step,skip,print,error,warn,log,download,
   stage:()=>{const dir=io.mkdirTemp(join(deps,'.ytdlp-stage-'));return {dir,candidate:join(dir,ydName),backup:join(dir,'previous-'+ydName)}},
   chmod:io.chmod,copy:io.copy,rename:io.rename,remove:io.remove,removeStage:dir=>io.remove(dir,true),
  }),
  asr:recognition.ensureAsr,ocr:recognition.ensureOcr,model:optional.ensureModel,cuda:optional.installCudaLibs,
 }
 if(s.dry){
  print('[dry-run] 只打印命令和探测结果：不建目录、不下载、不安装、不写日志/回执/配置。')
  try{print('    [dry-run] Python：'+pythonSelector.plan().desc)}catch(e){print('    [dry-run] Python：'+message(e))}
 }
 const out=join(deps,'last-bin.json')
 const reporter=createInstallReporter(s.target,{log,warn,print,recordVersions:()=>recordBinaryVersions(s.dry,ffmpeg,ytdlp,out,{verify,now:proc.isoNow,save:r=>io.write(out,JSON.stringify(r)),print})})
 const result=await executeInstallPlan(s.steps,{execute:id=>{const installer=nativeInstallers[id];if(!installer)throw Error('无效安装步骤');return installer()},persist,event:reporter.event})
 return reporter.finish(result)
}
