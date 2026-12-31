/** Host probe orchestration. Native IO and capability judgments remain ports. */
export interface ProbeResult<T> {value:T; ttl:number|null}
interface Hit<T>{value:T;at:number;ttl:number}
interface Flight<T>{fresh:boolean;promise:Promise<T>}
export const PROBE_TTL_MS=300_000
export const IMPORT_FAILURE_TTL_MS=30_000
export class ProbeCache<T>{
  private hits=new Map<string,Hit<T>>()
  private flights=new Map<string,Flight<T>>()
  private sequence=0
  private currentKey:string|null=null
  constructor(private readonly clock:()=>number,private readonly cached:(v:T)=>T,
    private readonly singleKey=false,private readonly maxHits=8){}
  probe(key:string,fresh:boolean,run:(seq:number)=>Promise<ProbeResult<T>>):Promise<T>{
    if(this.singleKey&&this.currentKey!==key){
      this.invalidate()
      this.currentKey=key
    }
    const active=this.flights.get(key)
    // A normal poll during refresh must join the fresh observation, not return the previous cache.
    if(active&&(!fresh||active.fresh))return active.promise
    const hit=this.hits.get(key)
    if(!fresh&&hit&&this.clock()-hit.at<hit.ttl)return Promise.resolve(this.cached(hit.value))
    const seq=++this.sequence
    const promise=Promise.resolve().then(()=>run(seq)).then(r=>{
      if(this.flights.get(key)?.promise===promise&&r.ttl!==null){
        this.hits.delete(key)
        this.hits.set(key,{value:r.value,at:this.clock(),ttl:r.ttl})
        while(this.hits.size>this.maxHits){
          const first=this.hits.keys().next().value
          if(first===undefined)break
          this.hits.delete(first)
        }
      }
      return r.value
    }).finally(()=>{
      if(this.flights.get(key)?.promise===promise)this.flights.delete(key)
    })
    this.flights.set(key,{fresh,promise})
    return promise
  }
  invalidate():void{this.hits.clear();this.flights.clear();this.sequence++;this.currentKey=null}
  invalidateWhere(match:(key:string)=>boolean):number{
    const keys=new Set([...this.hits.keys(),...this.flights.keys()])
    let count=0
    for(const key of keys)if(match(key)){
      this.hits.delete(key);this.flights.delete(key);count++
    }
    return count
  }
}
export class ProbeConfigSignature{
  private signature:string|null=null
  observe(next:string,invalidate:()=>void):string{
    if(this.signature!==null&&next!==this.signature)invalidate()
    this.signature=next
    return next
  }
  remember(next:string|null):void{this.signature=next}
}
interface ProcessError{code?:unknown;status?:unknown;killed?:boolean;stderr?:unknown;message?:unknown}
interface ExecObservation{ok:boolean;err?:ProcessError|null;stdout?:string}
export interface ImportObservation{ok:boolean;why:string;status:string;cached?:boolean}
export function interpretImport(r:ExecObservation,timeoutWhy:()=>string):ImportObservation{
  if(r.ok)return {ok:true,why:'',status:'ok'}
  const e=r.err
  if(e?.killed)return {ok:false,why:timeoutWhy(),status:'timeout'}
  const raw=String(e?.stderr||e?.message||e)
  const why=(raw.split('\n').map(s=>s.trim()).filter(Boolean).slice(-1)[0]||'未知原因').slice(0,160)
  const code=e?.code
  const exit=typeof e?.status==='number'?e.status:typeof code==='number'?code:0
  const status=code==='ENOENT'||code==='ENOTDIR'?'missing':
    code==='EACCES'||code==='EPERM'||code==='ENOEXEC'||code==='EISDIR'?'not_executable':exit!==0?'nonzero':'error'
  return {ok:false,why,status}
}
export function importResult(value:ImportObservation):ProbeResult<ImportObservation>{
  return {value,ttl:value.ok?PROBE_TTL_MS:IMPORT_FAILURE_TTL_MS}
}
export function observeGpu<T>(r:{val:T;confident:boolean}):ProbeResult<T>{
  return {value:r.val,ttl:r.confident===true&&r.val?PROBE_TTL_MS:null}
}
export function versionResult(r:ExecObservation):ProbeResult<string>{
  const value=r.ok?String(r.stdout||'').trim().split(/\s+/)[0]||'':''
  return {value,ttl:Infinity}
}