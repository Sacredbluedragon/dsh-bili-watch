/// <reference path="./substrip-node.d.ts" />
import {mkdirSync,rmSync,copyFileSync,statSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {ffExec} from './media.mjs'
import type {grabFrames,GrabOptions} from './bv-frames.mjs'
import type {HeldLock} from './locks.mjs'
type Batch=Awaited<ReturnType<typeof grabFrames>>
type Options={step?:number;p?:number;ffmpeg?:string|undefined;fresh?:boolean}
type Ports={
  grab(bv:string,opts:GrabOptions):Promise<Batch>;
  take():Promise<HeldLock|null>;release(lock:HeldLock):void;tmp():string;
  findFfmpeg(hint?:string):string|null;out(name:string):string;timeout():number;ffmpegHint:string;
  log(s:string):void;progress?(s:string):void;error(s:string):void;fail():void
}
// Rendering effects are explicit so the same coordinator can be tested without touching disk.
const localFiles={mkdirSync,rmSync,copyFileSync,statSync,ffExec}
export async function renderSubstrip(bv:string,opts:Options,io:Ports,files:typeof localFiles=localFiles){
  const step=Number(opts.step)>0?Number(opts.step):7
  const progress = io.progress || io.log
  progress(`字幕带 ${bv}（每 ${step} 秒一条，竖拼一张图）`)
  const r=await io.grab(bv,{step,p:opts.p??1,...(opts.ffmpeg!==undefined?{ffmpeg:opts.ffmpeg}:{}),...(opts.fresh!==undefined?{fresh:opts.fresh}:{})})
  if(!r.files.length){io.fail();io.error('✗ 没抽到帧');return null}
  const take=Math.min(r.files.length,12),picked=r.pick(take)
  const lock=await io.take()
  if(!lock){io.fail();io.error(`✗ 另一个进程正在拼 ${bv} 的字幕带，稍后再试`);return null}
  const tmp=io.tmp()
  try{
    files.rmSync(tmp,{recursive:true,force:true})
    files.mkdirSync(tmp,{recursive:true})
    picked.forEach(({file},i)=>files.copyFileSync(join(r.dir,file),join(tmp,`${String(i+1).padStart(2,'0')}.jpg`)))
    const bin=io.findFfmpeg(opts.ffmpeg)
    if(!bin){io.fail();io.error('✗ 找不到 ffmpeg：'+io.ffmpegHint);return null}
    const out=io.out(`${bv}-p${opts.p??1}-substrip.jpg`)
    files.mkdirSync(dirname(out),{recursive:true})
    files.ffExec(bin,['-y','-threads','2','-i',join(tmp,'%02d.jpg'),'-vf',`crop=iw:ih*0.20:0:ih*0.80,scale=1280:-1,tile=1x${take}`,'-frames:v','1',out],io.timeout())
    io.log(`字幕带: ${out}（${(files.statSync(out).size/1024).toFixed(0)} KiB，共 ${take} 条）`)
    io.log('一张图里是整片底部字幕；硬字幕视频用它比逐帧 OCR 省很多。')
    return {v:r.view,out,frames:take}
  }finally{
    io.release(lock)
    try{files.rmSync(tmp,{recursive:true,force:true})}catch{}
  }
}