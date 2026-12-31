// Single, offline user-entry proof. Transport and optional ffmpeg double are confined to child.
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import cp from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import {syncBuiltinESMExports} from 'node:module'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import assert from 'node:assert/strict'
const fname=fileURLToPath(import.meta.url), cli=path.resolve(path.dirname(fname),'../look.mjs'), b='BV1AA411A7BC'
function board(page){
 const w=160,h=160,data=Buffer.alloc(w*h*3)
 for(let y=0;y<h;y++) for(let x=0;x<w;x++){
  const tile=page*100+(y>>4)*10+(x>>4), value=tile<187?16+tile:0
  const i=(y*w+x)*3;data.fill(value,i,i+3)
 }
 return Buffer.concat([Buffer.from('P6\n160 160\n255\n'),data])
}
function child(){
 const d=process.env.H_PEEK_HOME,mode=process.env.H_PEEK_MODE
 const log=(...x)=>fs.appendFileSync(path.join(d,'api.ndjson'),JSON.stringify(x)+'\n')
 const multi=mode==='multi'||mode==='sparse'||mode==='cid'
 globalThis.fetch=async input=>{
  const u=new URL(input),p=u.pathname,ok=data=>Response.json({code:0,data})
  log(p,u.searchParams.get('cid'))
  if(p==='/x/web-interface/view')return ok({aid:42,title:'isolated',pages:multi?[{cid:111,duration:60},{cid:fs.existsSync(path.join(d,'second-edition'))?333:222,duration:60}]:[{cid:111,duration:60}]})
  if(p.startsWith('/x/v2/reply'))return ok({replies:[],cursor:{is_end:true},page:{count:0}})
  if(p==='/x/player/videoshot')return ok({image:(mode==='missing'?['//fixture.test/board0']:['//fixture.test/board0','//fixture.test/board1']),index:Array.from({length:188},(_,i)=>i*5),img_x_len:10,img_y_len:10,img_x_size:16,img_y_size:16})
  if(p==='/x/player/playurl')return ok({durl:[{url:'https://fixture.test/movie'}]})
  if(p==='/movie')return new Response(Buffer.alloc(2048,fs.existsSync(path.join(d,'second-edition'))?33:22))
  if(/^\/board[01]$/.test(p))return new Response(board(Number(p.at(-1))))
  throw Error('unserved route '+p)
 }
 if (process.env.H_PEEK_REAL) return
 const old=cp.execFileSync
 cp.execFileSync=function(bin,args,opts){
  if(bin!=='h-peek-ffmpeg')return old.call(this,bin,args,opts)
  if(args[0]==='-version')return ''
  const dest=args.at(-1)
  assert(path.relative(path.join(d,'tmp'),dest).split(path.sep)[0]!=='..')
  if(args.includes('-vf')){
   const src=args[args.indexOf('-i')+1],vf=args[args.indexOf('-vf')+1]
   fs.writeFileSync(dest,'from '+path.basename(src)+' '+vf)
  }else if(args.includes('-ss'))fs.writeFileSync(dest,'source byte '+fs.readFileSync(args[args.indexOf('-i')+1])[0]+' second '+args[args.indexOf('-ss')+1])
  else throw Error('unexpected synthetic decoder invocation')
  return ''
 }
 syncBuiltinESMExports()
}
async function main(){
 const mode=process.argv[2],parent=fs.realpathSync(os.tmpdir())
 const d=fs.mkdtempSync(path.join(parent,'bw-peek-check-'))
 try{
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|NODE_OPTIONS|DOT_GATE_ALLOW|DOT_GATE_TRACE)$/i.test(k)))
  for(const [k,n] of Object.entries({USERPROFILE:'home',HOME:'home',DSH_HOME:'dsh',BILI_WATCH_CACHE:'cache',BILI_WATCH_DEPS:'deps',BILI_WATCH_PROJ:'proj',APPDATA:'roam',LOCALAPPDATA:'local',TMP:'tmp',TEMP:'tmp'})){
   env[k]=path.join(d,n);fs.mkdirSync(env[k],{recursive:true})
  }
  const real=process.env.H_PEEK_REAL
  env.H_PEEK_HOME=d;env.H_PEEK_MODE=mode;if(real)env.H_PEEK_REAL=real
  env.PATH=path.dirname(process.execPath)
  const multi=mode==='multi'||mode==='sparse'||mode==='cid'
  const dir=path.join(d,'cache','bili_watch_71675f71',b,'frames',multi?'p2':'p1','peek')
  fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(d,'cache','bili_watch_71675f71','.bili-watch-root'),'{"version":1,"createdAt":"2026-10-01T00:00:00Z"}')
  const run=async()=> (await promisify(cp.execFile)(process.execPath,['--import',import.meta.url,cli,'peek',b,'--p',multi?'2':'1','--ffmpeg',real||'h-peek-ffmpeg'],{cwd:d,env,encoding:'utf8',timeout:25000})).stdout
  const api=()=>fs.readFileSync(path.join(d,'api.ndjson'),'utf8').trim().split('\n').map(x=>JSON.parse(x))
  let result
  if(mode==='cid') {
   const first=await run(),mf=path.join(dir,'manifest.json')
   const m1=JSON.parse(fs.readFileSync(mf,'utf8'));assert.equal(m1.cid,222);assert.match(first,/新抽/);assert.match(fs.readFileSync(path.join(dir,m1.files[0]),'utf8'),/source byte 22 /)
   fs.writeFileSync(path.join(d,'second-edition'),'now')
   const second=await run(),m2=JSON.parse(fs.readFileSync(mf,'utf8')),frame=fs.readFileSync(path.join(dir,m2.files[0]),'utf8')
   console.log('CID evidence:',JSON.stringify({first:m1.cid,second:m2.cid,frame,requests:api().filter(([p])=>p==='/x/player/playurl')}))
   assert.equal(m2.cid,333);assert.match(second,/新抽/);assert.match(frame,/source byte 33 /)
   assert.deepEqual(api().filter(([p])=>p==='/x/player/playurl').map(x=>x[1]),['222','333'])
   result='same BV and p, new CID needs its own source bytes'
  }else if(mode==='sparse'){
   const files=['peek-05.jpg','peek-01.jpg','peek-03.jpg'];for(const f of [...files,'peek-99.jpg','pic.jpg'])fs.writeFileSync(path.join(dir,f),f)
   const boundFiles=files.map(name=>({name,dir,bytes:Buffer.byteLength(name),sha256:createHash('sha256').update(name).digest('hex')}))
   fs.writeFileSync(path.join(dir,'meta.json'),JSON.stringify({ledgerVersion:2,files:files.map(name=>({name})),boundFiles}))
   const rec=JSON.stringify({ok:true,bv:b,p:2,cid:222,frames:3,files,pcts:[.05,.25,.45,.65,.85],times:[0,9,null,32,55]})
   const mf=path.join(dir,'manifest.json');fs.writeFileSync(mf,rec)
   const expect=o=>{assert.match(o,/3 帧（复用）/);assert.match(o,/r1c1 00:00-00:00 @00:00 peek-01.jpg/);assert.match(o,/r1c2 时刻未知 peek-03.jpg/);assert.match(o,/r1c3 00:55-00:55 @00:55 peek-05.jpg/);assert(!/r1c4|peek-99|pic.jpg/.test(o))}
   const direct=await run();expect(direct)
   fs.unlinkSync(mf);const lock=path.join(dir,'.lock');fs.writeFileSync(lock,JSON.stringify({owner:'fixture',pid:process.pid,processLifetime:true,at:Date.now()}))
   setTimeout(()=>{fs.writeFileSync(mf,rec);fs.unlinkSync(lock)},700)
   const waited=await run();expect(waited);assert.equal(direct,waited);assert(!api().some(([p])=>p==='/x/player/playurl'||p==='/x/player/videoshot'))
   // Old record still names slot 03, but its current bytes no longer equal the old bound receipt.
   fs.writeFileSync(path.join(dir,'peek-03.jpg'),'changed by owner')
   const kept=await run()
   assert.match(kept,/2 帧（复用）/);assert(!kept.includes('peek-03.jpg'));assert.match(kept,/peek-05.jpg/)
   assert.equal(fs.readFileSync(path.join(dir,'peek-03.jpg'),'utf8'),'changed by owner')
   const old=JSON.parse(rec);delete old.cid;fs.writeFileSync(mf,JSON.stringify(old))
   const beforeRefusal=files.map(name=>fs.readFileSync(path.join(dir,name)))
   await assert.rejects(run,e=>e.code===1 && !/帧（复用）/.test(e.stdout) &&
    /未核实|无法核实|无法证明属于本批[^。\n]*peek-03\.jpg/.test(e.stdout))
   assert.deepEqual(files.map(name=>fs.readFileSync(path.join(dir,name))),beforeRefusal)
   result='direct/wait and sparse clocks; old altered slot and unknown CID never admitted or overwritten'
  }else{
   const out=await run(),m=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'))
   assert.equal(m.frames,5)
   if(mode==='multi'||mode==='missing'){
    assert.equal(m.source,'mp4');assert.equal(m.cid,multi?222:111);assert.deepEqual(m.times,[3,15,27,39,51]);assert.match(out,/5 帧（新抽 · mp4 抽帧）/)
    assert.deepEqual(api().filter(([p])=>p==='/x/player/playurl'),[['/x/player/playurl',String(m.cid)]])
    assert.equal(api().some(([p])=>p==='/x/player/videoshot'),!multi)
    result='selected CID '+m.cid+'; only supported source used; no missing sheet reused'
   }else{
    assert.equal(m.source,'videoshot');assert.deepEqual(m.times,[5,235,470,700,935])
    assert(api().some(([p])=>p==='/board0')&&api().some(([p])=>p==='/board1'))
    assert(!api().some(([p])=>p==='/x/player/playurl'));assert.match(out,/5 帧（新抽 · videoshot）/)
    const indices=[0,46,93,139,186]
    for(const [i,k] of indices.entries()){
     const f=path.join(dir,m.files[i])
     if(real){const rgb=cp.execFileSync(real,['-v','error','-i',f,'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);assert(Math.abs(rgb[0]-(16+k))<=3)}
     else assert.equal(fs.readFileSync(f,'utf8'),'from _sheet-'+Math.floor(k/100)+'.jpg crop=16:16:'+((k%10)*16)+':'+(Math.floor((k%100)/10)*16))
    }
    result='187 distinct cells on two sheets; selected '+indices.join(',')+' with real='+!!real
   }
  }
  console.log('H_PEEK_ENTRY_PASS '+mode+' '+result)
 }finally{assert.equal(path.dirname(fs.realpathSync(d)),parent);assert(path.basename(d).startsWith('bw-peek-check-'));fs.rmSync(d,{recursive:true,force:true})}
}
if(process.env.H_PEEK_HOME)child();else if(path.resolve(process.argv[1]||'.')===fname)await main()
