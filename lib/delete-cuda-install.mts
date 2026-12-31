/** The install plan names a writable venv. Runtime selection (including project fallbacks) is deliberately not an input. */
interface State {isFile():boolean;isDirectory():boolean;isSymbolicLink():boolean;size:number}
interface Ports {stat(p:string):State;names(p:string):string[];join(...parts:string[]):string;parent(p:string):string;real(p:string):string;win:boolean}
export function managedCuda(plan:{deps:string;install:{asrVenv:string;asrPython:string}},io:Ports){
  const {asrVenv:venv,asrPython:py}=plan.install
  const absent='受管 ASR 环境中没有可删除的 GPU 运行库；系统和项目候选仅供运行探测，不从这里卸载'
  const deny=(why:string)=>({python:'',bytes:0,why})
  const norm=(s:string)=>io.win?s.toLowerCase():s
  const get=(p:string)=>{try{return io.stat(p)}catch(e){if(e&&typeof e==='object'&&'code' in e&&(e.code==='ENOENT'||e.code==='ENOTDIR'))return null;throw e}}
  const directory=(p:string)=>{const st=get(p);if(!st)return false;if(st.isSymbolicLink()||!st.isDirectory())throw new Error('protected');return true}
  try {
    if(!directory(plan.deps)||!directory(venv)||!directory(io.parent(py)))return deny(absent)
    const pyStat=get(py);if(!pyStat)return deny(absent)
    if(!pyStat.isFile()||pyStat.isSymbolicLink()||norm(io.real(py))!==norm(py))return deny('受管解释器的真实落点无法确认，不卸载')
    // Never treat a read/inspection failure as zero remaining bytes, nor follow a linked package tree.
    const lib=io.join(venv,io.win?'Lib':'lib')
    let bytes=0
    if(directory(lib)){
      const roots=io.win?[lib]:io.names(lib).filter(s=>/^python[0-9]+(?:\.[0-9]+)*$/.test(s)).map(s=>io.join(lib,s))
      for(const root of roots){
        const site=io.join(root,'site-packages'),packages=io.join(site,'nvidia')
        if(!directory(root)||!directory(site)||!directory(packages))continue
        const pending=[packages]
        while(pending.length){const dir=pending.pop();if(!dir)break
          for(const name of io.names(dir)){const p=io.join(dir,name),s=io.stat(p);if(s.isSymbolicLink())throw new Error('protected');if(s.isDirectory())pending.push(p);else if(s.isFile())bytes+=s.size;else throw new Error('unsupported')}
        }
      }
    }
    return {python:py,bytes,why:bytes?'':absent}
  }catch{return deny('无法确认受管 ASR 环境真实目录或运行库残留，保留未动')}
}