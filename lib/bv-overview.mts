import type {PeekSlot} from './peek-observation.mjs'
type View={title:string;owner:string;ownerMid?:unknown;dur:number;view?:unknown;reply?:unknown;pages:number;p:number;aid:number;cid?:unknown;desc?:string}
type Comment={like:number;name:string;text:string;tag?:string}
type Peek={dir:string;cached:boolean;source:string;slots:(PeekSlot&{hash:string})[]}
type Observation={file:string;state:'text'|'blank'|'unreadable'|'unverified';text:string}
type Services<V extends View>={view(bv:string,p:number):Promise<V>;comments(aid:number,want:number):Promise<{ok:true;list:Comment[]}|{ok:false;why:string}>;fmtSec(s:number):string;log(s:string):void;error(s:string):void;persist(bv:string,v:V):void;fail():void}
type PeekPorts<V extends View>={grab(v:V):Promise<Peek>;ocr(r:Peek):Promise<{lines:Observation[];why:string|null}>;fmtIndex(row:number,col:number,start:number,end:number):string}
function message(e:unknown):string{return (e as {message?:string}|null)?.message??String(e)}
export async function inspectBv<V extends View>(bv:string,p:number,kind:'view'|'peek',io:Services<V>,peek?:PeekPorts<V>):Promise<V>{
  const v=await io.view(bv,p)
  const pTag=v.pages>1?`  共 ${v.pages} 个分P（看的是 P${v.p}）`:''
  io.log(`视频: ${v.title??'?'}`)
  io.log(`UP: ${v.owner||'?'}${kind==='view'?` (mid ${v.ownerMid??'?'})`:''}  时长 ${v.dur==null?'?':io.fmtSec(v.dur)}  播放 ${v.view??'?'}  评论 ${v.reply??'?'}${pTag}`)
  if(kind==='view')io.log(`aid=${v.aid??'?'} cid=${v.cid??'?'}`)
  if(v.desc)io.log(`简介: ${v.desc.replace(/\s+/g,' ').slice(0,kind==='view'?300:260)}`)
  try{io.persist(bv,v)}catch(e){io.error('✗ 无法写入元数据；请检查缓存目录权限：'+message(e))}
  const c=await io.comments(v.aid,5)
  if(!c.ok)io.error(`[track] 评论拉取失败，已跳过（${c.why}）`)
  else if(c.list.length){
    io.log('\n热评:')
    for(const x of c.list)io.log(kind==='view'?`  ${x.tag?`[${x.tag}] `:`[赞${x.like}] `}${x.name}: ${x.text.slice(0,80)}`:`  [${x.like}] ${x.name}: ${x.text.slice(0,70)}`)
  }
  if(kind==='peek'&&peek){
    try{
      const r=await peek.grab(v),srcLabel=r.source==='videoshot'?'videoshot':'mp4 抽帧'
      io.log('\n'+r.slots.length+' 帧（'+(r.cached?'复用':'新抽 · '+srcLabel)+'）: '+r.dir)
      io.log('索引：')
      for(const [i,x] of r.slots.entries())io.log('  '+(x.second===null?'r1c'+(i+1)+' 时刻未知':peek.fmtIndex(1,i+1,x.second,x.second))+' '+x.file)
      const {lines,why}=await peek.ocr(r)
      io.log('画面文字（OCR；不是台词或独立证明）：')
      if(why)io.log('  '+why)
      const label:Partial<Record<Observation['state'],string>>={blank:'（无文字）',unreadable:'（无法读取）',unverified:'（未核实）'}
      for(const x of lines)io.log('  '+x.file+': '+(label[x.state]||x.text))
    }catch(e){io.log(`\n✗ 无法抽取帧：${message(e)}；请确认 ffmpeg 可用`);io.fail()}
    io.log('\n含较多画面文字、图表或歌词时，请执行 ocr；以口播为主时，请执行 text；仅需初步查看时可在此结束')
  }
  return v
}