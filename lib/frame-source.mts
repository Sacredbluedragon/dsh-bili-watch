// Evidence only: never grants permission to overwrite, delete, save or open a path.
type Obj = Record<string, unknown>
type Target = {bv:string; p:number; cid:unknown}
const obj = (v:unknown):Obj => v && typeof v==='object' && !Array.isArray(v) ? v as Obj : {}
const sha = (s:unknown):s is string => typeof s==='string' && /^[a-f0-9]{64}$/.test(s)
export function selectedCid(cid:unknown):number|null {
  return typeof cid==='number' && Number.isSafeInteger(cid) && cid>0 ? cid : null
}
function selected(m:Obj,t:Target):boolean {
  return m.ok===true && m.bv===t.bv && Number.isSafeInteger(t.p) && t.p>0 && m.p===t.p &&
    selectedCid(t.cid)!==null && m.cid===t.cid && sha(m.sourceHash)
}
// Historical selected text receipts list only JPG; --out may append exactly the selected BV MP4.
export function batchProof(raw:unknown,t:Target):Map<string,string>|null {
  const m=obj(raw)
  if(!selected(m,t) || !Array.isArray(m.files) || !Array.isArray(m.frameHashes)) return null
  const names = m.files.at(-1)===t.bv+'.mp4' ? m.files.slice(0,-1) : m.files
  if(!names.length || names.length!==m.frames || names.length!==m.frameHashes.length) return null
  const proof = new Map<string,string>()
  for(const [i,n] of names.entries()){
    const h:unknown=m.frameHashes[i]
    if(typeof n!=='string' || !/\.jpg$/i.test(n) || /[\\/:\x00-\x1f]/.test(n) || !sha(h) || proof.has(n)) return null
    proof.set(n,h)
  }
  return proof
}
export function sourceEvidence(raw:unknown,t:Target):string|null {
  const m=obj(raw)
  return selected(m,t) && (m.peekVersion===2 && m.source==='mp4' || batchProof(m,t)!==null) ? m.sourceHash as string : null
}
export function chooseSource(state:{present:boolean;fresh:boolean;ownedHash:string|null;selectedHashes:readonly string[]}):'publish'|'snapshot'|'private' {
  if(!state.present) return 'publish'
  return !state.fresh && sha(state.ownedHash) && state.selectedHashes.includes(state.ownedHash) ? 'snapshot' : 'private'
}
