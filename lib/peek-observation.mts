import {frameMembers} from './frame-members.mjs';
export const peekNames = Object.freeze(frameMembers('peek').names(5));
// A peek observation refers to a selected page and named members, never a directory census.
type Obj = Record<string,unknown>;
const obj = (v:unknown):Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const sec = (v:unknown):number|null => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
export type PeekSlot = {file:string; slot:number; second:number|null; hash:string|null};
export const videoshotEligible=(target:{p:number;pages:number}):boolean=>target.pages===1 && target.p===1;
export function peekSlots(raw:unknown,target:{bv:string;p:number;cid:unknown;pages:number}):PeekSlot[]{
  const m=obj(raw);
  if (m.ok!==true || m.bv!==target.bv || m.p!==target.p || !Array.isArray(m.files)) return [];
  const modern=m.peekVersion===2;
  if (m.peekVersion!==undefined && !modern) return [];
  if (modern) {
    if (!target.cid || m.cid!==target.cid || !['videoshot','mp4'].includes(String(m.source))) return [];
    if (m.source==='videoshot' && !videoshotEligible(target)) return [];
  } else if (!target.cid || m.cid!==target.cid || (!videoshotEligible(target) && !(Array.isArray(m.pcts) && m.source===undefined))) return [];
  const slots:PeekSlot[]=[]; const seen=new Set<number>();
  for(const name of m.files){
    if (typeof name!=='string' || !peekNames.includes(name)) continue;
    const slot=peekNames.indexOf(name)+1;
    if(seen.has(slot)) return [];
    seen.add(slot);
    const e=obj(obj(m.observations)[name]);
    const hash=typeof e.hash==='string' && /^[a-f0-9]{64}$/.test(e.hash)?e.hash:null;
    if(modern && !hash) continue;
    // Legacy times are indexed by planned ordinal, not zipped to sparse files.
    // A compact sparse array is ambiguous; do not shift the remaining values.
    const legacy=Array.isArray(m.times) && (m.times.length===5 || (m.source==='videoshot' && m.times.length===m.files.length && m.files.every((f,i)=>f===peekNames[i]))) ? m.times[slot-1]:null;
    slots.push({file:name,slot,second:sec(modern?e.second:legacy),hash});
  }
  return slots.sort((a,b)=>a.slot-b.slot);
}
type State='text'|'blank'|'unreadable'|'unverified';
export function peekText(slots:readonly PeekSlot[],raw:unknown):{file:string;slot:number;text:string;state:State}[]{
  const a=Array.isArray(raw)?raw:[];
  return slots.map(({file,slot},i)=>{
    const r=obj(a[i]); const valid=a.length===slots.length && r.file===file && typeof r.loadFail==='boolean' && Array.isArray(r.lines) && r.lines.every(x=>typeof x==='string');
    const text=valid && r.loadFail===false?(r.lines as string[]).join(' ').trim().slice(0,120):'';
    return {file,slot,text,state:!valid?'unverified':r.loadFail?'unreadable':text?'text':'blank'};
  });
}
