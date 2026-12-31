/** Installer ownership, bounded acquisition and user-facing recovery. The native
 * adapter supplies the shared deps-lock verdict and atomic filesystem operations. */
export type LockInfo = {state:'absent'|'live'|'stale'|'pending'|'corrupt'|'unreadable';cur:{pid?:number;startedAt?:number;target?:unknown}|null;code?:string}
type Ports = {
 inspect():LockInfo
 removeStale():void
 writeExclusive(body:string):void
 readOwner():{pid?:number;startedAt?:number}|null
 removeOwned():void
 now():number
 onExit(fn:()=>void):void
 print(line:string):void
 error(line:string):void
}
export function createInstallLock(file:string,pid:number,target:string,p:Ports){
 function busy(info:LockInfo){
  if(info.state==='pending'){
   p.error('✗ 安装锁文件刚出现但内容还没写完整，可能有另一个安装进程刚启动（正在写锁）')
   p.error('  等一两秒再重试；若确认没有安装进程在跑，再删除这个文件后重来：')
  }else if(info.state==='unreadable'){
   p.error(`✗ 安装锁文件存在但读不出来（${info.code||'UNKNOWN'}），无法判断是否有人在安装`)
   p.error('  检查这个文件的权限（或是否被其它程序锁住）后重试；确认没进程在跑再删除它：')
  }else{
   const cur=info.cur
   const since=cur?.startedAt?new Date(cur.startedAt).toLocaleString():'未知时间'
   const owner=Number.isFinite(cur?.pid)?cur?.pid:'?'
   p.error(`✗ 已经有一个安装进程在跑（pid=${owner}，目标 ${cur?.target||'?'}，开始于 ${since}）`)
   p.error('  等它结束再重试。确认它已经不在了的话，删掉这个文件后重来：')
  }
  p.error(`  ${file}`)
 }
 const blocked=(i:LockInfo)=>i.state==='live'||i.state==='pending'||i.state==='unreadable'
 let startedAt:number|undefined
 function release(){
  if(startedAt===undefined)return
  try{
   const cur=p.readOwner()
   if(cur?.pid===pid&&cur.startedAt===startedAt)p.removeOwned()
  }catch{}
 }
 function acquire():boolean{
  for(let attempt=0;attempt<3;attempt++){
   const info=p.inspect()
   if(blocked(info)){busy(info);return false}
   if(info.state==='stale'||info.state==='corrupt'){
    try{
     const again=p.inspect()
     if(again.state===info.state){
      p.removeStale()
      p.print(info.state==='corrupt'?'    清掉了损坏的锁（读不出合法锁体），继续':'    清掉了上次残留的锁')
     }
    }catch{}
   }
   try{
    const at=p.now()
    p.writeExclusive(JSON.stringify({pid,startedAt:at,target}))
    startedAt=at
    p.onExit(release)
    return true
   }catch(e){
    if(typeof e!=='object'||e===null||!('code' in e)||e.code!=='EEXIST')throw e
    const now=p.inspect()
    if(blocked(now)){busy(now);return false}
   }
  }
  busy(p.inspect());return false
 }
 return {acquire,release}
}
