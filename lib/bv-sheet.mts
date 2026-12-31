import { DEFAULT_SHEET_GRID } from './sheet-grid-default.mjs'
import { slotRange } from './frame-view.mjs'
import { cueTiming } from './cue-text.mjs'

export type SheetInput = {grid?: unknown; step?: number; p?: number; ffmpeg?: string; fresh?: boolean; at?: unknown; cues?: boolean; cred?: string; dryRun?: boolean; dur?: unknown; out?: string; tokenBudget?: unknown}
type Grid = {cols:number; rows:number; n:number}
type FrameCell = {cell:number; file:string; sec:number|null}
type Cell = FrameCell & {mmss:string}
type View = {dur?: unknown}
type Batch<V> = {dir:string; view:V; files:readonly string[]; pick:(n:number)=>FrameCell[]; step:number}
type Request = {step:number; p:number; ffmpeg:string|undefined; fresh:boolean|undefined; at:string}
type PlanRequest = {bv:string; grid:string; dur:number|null; out:string; manifestPath:string|null; at?:string; step?:number|undefined; maxFrames?:number|null}
type Plan = { token:number; area:number; lines:string[] }
type Packet = {bv:string; grid:string; at:string|null; step:number|null; cells:Cell[]}
type RawSubtitle = {ok:boolean; why?:unknown; cues?:unknown}
type Cue = {from:number; to:number; content:string}
type Caption = {ok:true;cues:Cue[];dur:number;untimed:number}|{ok:false;why:unknown;cues:[]}
type RenderResult = {kind:'image'; bytes:number}|{kind:'missingFfmpeg'}|{kind:'ffmpegFailure'; error:unknown}
type Lease = {render:(req:{dir:string; members:readonly FrameCell[];cols:number;rows:number;out:string;ffmpeg:string|undefined})=>RenderResult; close:()=>void}
export type SheetPorts<V> = {
  parseGrid:(grid:string)=>Grid|null; gridProblem:(grid:string)=>string|null;
  plan:(req:PlanRequest)=>Plan; budgetWarnLine:(token:number,budget:number)=>string; tokenEstimateLine:(token:number)=>string;
  maxFrames:()=>number; hashAt:(at:string)=>string; resolveOut:(filename:string,explicitOut:string|undefined)=>string;
  manifestPath:(out:string)=>string; aliasConflict:(out:string)=>string|null; manifestConflict:(out:string,mp:string)=>string|null;
  grab:(bv:string,req:Request)=>Promise<Batch<V>>; acquire:(bv:string,grid:string)=>Promise<Lease|null>;
  writeManifest:(out:string,p:Packet)=>string; manifestLine:(mp:string)=>string;
  fetchSubtitle:(v:V,cred:string|undefined)=>Promise<RawSubtitle>; fmtSec:(sec:number)=>string; fmtIdxLine:(row:number,col:number,start:number,end:number)=>string;
  log:(line:string)=>void; warn:(line:string)=>void; error:(line:string)=>void; ffmpegHint:string;
}
type Detail<V> = {v:V;out:string;grid:string;frames:number;cells:Cell[];manifest?:string;manifestError?:string}
export type SheetResult<V> = {kind:'failed'; detail?:{ok:false;why:string}} | {kind:'dryRun';detail:{dryRun:true;offline:true;grid:string}} | {kind:'made';detail:Detail<V>}
const field=(v:unknown,k:string):unknown=>v!==null&&typeof v==='object' ? (v as Record<string,unknown>)[k] : undefined
const message=(e:unknown):string=>String(field(e,'message')??e)

async function sheetCues<V extends View>(ports:SheetPorts<V>,v:V,cred:string|undefined):Promise<Caption>{
  try{
    const s=await ports.fetchSubtitle(v,cred)
    if(!s.ok)return {ok:false,why:s.why,cues:[]}
    const cues:Cue[]=[]
    let untimed=0
    for(const c of Array.isArray(s.cues)?s.cues:[]){
      const content=String(field(c,'content')??'').trim()
      if(!content)continue
      const timing=cueTiming({from:field(c,'from'),to:field(c,'to')})
      if(timing.range!=='exact'||timing.start.state!=='known'||timing.end.state!=='known'){
        untimed++
        continue
      }
      cues.push({from:timing.start.seconds,to:timing.end.seconds,content})
    }
    cues.sort((a,b)=>a.from-b.from)
    return {ok:true,cues,dur:Number(v.dur)||0,untimed}
  }catch(e){return {ok:false,why:message(e),cues:[]}}
}

/** The dialogue covers the interval to the *next selected* cell, whereas the
 * printed index preserves a single sampling window. No PTS or ASR inference. */
export function cuesTextInRange(cues:readonly Cue[],from:number,to:number,lineMax=48,maxLines=2):string[]{
  const txt=cues.filter(c=>c.from<to&&c.to>from).map(c=>c.content).join('')
  if(!txt.trim())return []
  const lines:string[]=[]
  let rest=txt
  while(rest&&lines.length<maxLines){
    if(lines.length===maxLines-1&&Array.from(rest).length>lineMax){
      lines.push(Array.from(rest).slice(0,lineMax-1).join('').trimEnd()+'…')
      rest=''
    }else{
      lines.push(Array.from(rest).slice(0,lineMax).join(''))
      rest=Array.from(rest).slice(lineMax).join('')
    }
  }
  return lines
}

/** BV sheet vertical use case. Entry supplies authority and IO; we own all
 * plan vs actual decisions, one ordered observation, and independent receipts. */
export async function bvSheet<V extends View>(bv:string,opts:SheetInput,ports:SheetPorts<V>):Promise<SheetResult<V>>{
  const grid=String(opts.grid??DEFAULT_SHEET_GRID).toLowerCase()
  const parsed=ports.parseGrid(grid)
  if(!parsed){ports.error(String(ports.gridProblem(grid)));return {kind:'failed'}}
  const {cols,rows,n}=parsed
  const at=String(opts.at??'').trim()
  const budget=Number(opts.tokenBudget)>0?Number(opts.tokenBudget):0
  const dur=Number(opts.dur)||null
  const plan=ports.plan({bv,grid,dur,out:'',manifestPath:null})
  const planToken=Number(plan.token)||0
  const budgetWarn=ports.budgetWarnLine(planToken,budget)
  const planArea=Number(plan.area)||0
  if(planArea>250_000_000)ports.warn(`按 16:9 源估算，${grid} 成图约 ${(planArea/1e6).toFixed(0)}M 像素，可能超过可编码上限；请减小网格（实际受源比例与编码器影响）`)
  // Naming is shared between preview and execution; the hash of raw at is
  // picture naming only, never proof of batch membership.
  const filename=`${bv}-p${opts.p??1}-${grid}${at?'-at-'+ports.hashAt(at):''}.jpg`
  if(opts.dryRun){
    const out=ports.resolveOut(filename,opts.out)
    for(const line of ports.plan({bv,grid,dur,out,manifestPath:ports.manifestPath(out),at,step:opts.step,maxFrames:at?ports.maxFrames():null}).lines)ports.log(line)
    if(budgetWarn)ports.warn(budgetWarn)
    return {kind:'dryRun',detail:{dryRun:true,offline:true,grid}}
  }
  ports.log(ports.tokenEstimateLine(planToken))
  if(budgetWarn)ports.warn(budgetWarn)
  const gridLabel=cols===3&&rows===3?'九宫格':'拼图'
  ports.log(`${gridLabel} ${bv}（${grid}，从抽帧里最多选 ${n} 帧拼一张图）${at?` · 指定时刻 ${at}`:''}`)
  const out=ports.resolveOut(filename,opts.out)
  const aliasWhy=ports.aliasConflict(out)
  if(aliasWhy){ports.error(`✗ ${aliasWhy}`);return {kind:'failed',detail:{ok:false,why:aliasWhy}}}
  if(!String(opts.out??'').trim()){
    const conflict=ports.manifestConflict(out,ports.manifestPath(out))
    if(conflict){
      const why=`拼图未执行：默认索引无法安全确认归属（可能是旧版无签名索引）；为免更新图片后固定路径消费者读到过期索引，图片与索引均未改动：${conflict}；请移走或改名该索引，或用 --out 指定新的输出名`
      ports.error(`✗ ${why}`);return {kind:'failed',detail:{ok:false,why}}
    }
  }
  const r=await ports.grab(bv,{step:opts.step??0,p:opts.p??1,ffmpeg:opts.ffmpeg,fresh:opts.fresh,at})
  if(!r.files.length){ports.error('✗ 没抽到帧');return {kind:'failed'}}
  const picked=r.pick(n)
  const lease=await ports.acquire(bv,grid)
  if(!lease){ports.error(`✗ 另一个进程正在拼 ${bv} 的 ${grid} 图，稍后再试`);return {kind:'failed'}}
  try{
    const image=lease.render({dir:r.dir,members:picked,cols,rows,out,ffmpeg:opts.ffmpeg})
    if(image.kind==='missingFfmpeg'){ports.error('✗ 找不到 ffmpeg：'+ports.ffmpegHint);return {kind:'failed'}}
    if(image.kind==='ffmpegFailure'){
      ports.warn('成图失败可能与该网格的像素规模有关，可尝试减小网格（--grid）；原始错误见上')
      throw image.error
    }
    ports.log(`拼图: ${out}（${(image.bytes/1024).toFixed(0)} KiB，共 ${picked.length} 帧）`)
    const stepUsed=at?Number(opts.step||0):r.step
    const cells=picked.map(x=>({...x,mmss:x.sec==null?'?':ports.fmtSec(x.sec)}))
    const detail:Detail<V>={v:r.view,out,grid,frames:picked.length,cells}
    try{
      const mp=ports.writeManifest(out,{bv,grid,at:at||null,step:stepUsed||null,cells})
      detail.manifest=mp
      ports.log(ports.manifestLine(mp))
    }catch(e){
      ports.warn(`格位索引没写成（图片已生成，可继续看图）：${message(e)}`)
      detail.manifestError=message(e)
    }
    let cues:Cue[]=[],cueDur=0
    if(opts.cues){
      const got=await sheetCues(ports,r.view,opts.cred)
      if(got.ok){
        cues=got.cues;cueDur=got.dur
        if(got.untimed)ports.warn(`字幕中 ${got.untimed} 条没有可靠时间范围，不挂到拼图；可用 sub 读取完整正文`)
        else if(!cues.length)ports.warn('字幕轨是空的（整条没有文字），台词不挂')
      }else ports.warn(`字幕取不到，台词不挂：${got.why}`)
    }
    ports.log('索引：')
    cells.forEach((x,i)=>{
      if(x.sec==null)return
      const row=Math.floor(i/cols)+1,col=(i%cols)+1
      const {displayEnd,cueEnd}=slotRange(x.sec,cells[i+1]?.sec??null,stepUsed,cueDur)
      ports.log('  '+ports.fmtIdxLine(row,col,x.sec,displayEnd))
      for(const line of cuesTextInRange(cues,x.sec,cueEnd))ports.log('    │ '+line)
    })
    ports.log('读这张图就能过一遍画面；要精确读字用 ocr <BV>。')
    return {kind:'made',detail}
  }finally{lease.close()}
}