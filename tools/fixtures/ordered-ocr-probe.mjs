// Real entry points and Python collection/output. Only the OCR engine and remote site are fixtures.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startMockBili } from './bili-mock.mjs'
import { atDirTag } from '../../lib/media.mjs'
const here=path.dirname(fileURLToPath(import.meta.url)), root=path.resolve(here,'../..'), join=path.join
const tmp=fs.mkdtempSync(join(os.tmpdir(),'ordered OCR ')), bv='BV1mock00001', cache=join(tmp,'bili_watch_71675f71')
const mk=p=>(fs.mkdirSync(p,{recursive:true}),p), put=(p,v)=>fs.writeFileSync(p,v), js=(p,v)=>put(p,JSON.stringify(v))
const env={...process.env, PYTHONDONTWRITEBYTECODE:'1',PYTHONUTF8:'1',BILI_WATCH_CACHE:mk(cache),NODE_OPTIONS:''}
for(const k of ['HOME','USERPROFILE','DSH_HOME','APPDATA','LOCALAPPDATA','TMP','TEMP','BILI_WATCH_DEPS','BILI_WATCH_PROJ','PYTHONPATH'])env[k]=mk(join(tmp,k))
const trace=join(tmp,'seen.jsonl');env.OCR_SEEN=trace
const run=(exe,args,more={})=>spawnSync(exe,args,{cwd:tmp,windowsHide:true,env:{...env,...more},encoding:'utf8',timeout:30000,maxBuffer:32*1024*1024})
const python=process.platform==='win32'?'python':'python3', seen=()=>fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s))
const name=n=>bv+'-'+String(n).padStart(2,'0')+'.jpg', seq=n=>Array.from({length:n},(_,i)=>name(i+1))
let mock
try {
  const boot=run(python,['-B','-m','venv','--without-pip',join(env.BILI_WATCH_DEPS,'.venv-ocr')])
  if(boot.error?.code==='ENOENT'){console.log(JSON.stringify({skip:'Python unavailable'}));process.exitCode=0}
  else {
    assert.equal(boot.status,0,boot.stderr)
    const engine=[
      'import os,json', 'class RapidOCR:', '    def __call__(self,p):',
      "        name=os.path.basename(p); source=os.environ['OCR_SOURCE']",
      "        assert not os.path.exists(os.path.join(source,'.lock')), 'batch lock held during recognition'",
      "        if os.environ.get('REMOVE_ORIGIN')==name: os.remove(os.path.join(source,name))",
      "        with open(os.environ['OCR_SEEN'],'a',encoding='utf8') as log: log.write(json.dumps([name,p])+'\\n')",
      "        with open(p,'rb') as f: text=f.read().decode('utf8')",
      "        if text=='BAD': raise ValueError('test decode failure')",
      '        return ([[[],text,1]] if text else []),0',
    ].join('\n')
    put(join(env.PYTHONPATH,'rapidocr_onnxruntime.py'),engine)
    js(join(cache,'.bili-watch-root'),{version:1,createdAt:new Date().toISOString()})
    mock=await startMockBili({subtitleOff:true})
    env.BW_MOCK_PORT=String(mock.port)
    const dirFor=tag=>mk(join(cache,bv,'frames','p1',tag))
    const dir=dirFor('2s'), metadata=(dir,files,times=null)=>js(join(dir,'manifest.json'),{ok:true,step:2,scene:false,times,frames:files.length,files:[...files].reverse()})
    const call=(cmd,source,flags=[],extra={})=>{
      put(trace,'')
      const args=['--import',pathToFileURL(join(here,'bili-mock-preload.mjs')).href,join(root,'tools','look.mjs'),cmd,bv,'--step','2','--format','json',...flags]
      return run(process.execPath,args,{OCR_SOURCE:source,...extra})
    }
    const success=(r,files,expected)=>{
      assert.equal(r.status,0,r.stderr)
      const j=JSON.parse(r.stdout), body=j.ocr??j.text
      const rows=seen(); assert.deepEqual(rows.map(x=>x[0]),files)
      for(const [,p] of rows)assert(!fs.existsSync(path.dirname(p)), 'snapshot leaked')
      const sections=[...body.matchAll(/^=== (.+?) ===\r?\n(?:([^\r\n]+)\r?$)?/gm)].map(m=>[m[1],m[2]||''])
      assert.deepEqual(sections,expected)
      return j
    }
    const files=seq(120)
    for(const [i,n] of files.entries())put(join(dir,n),'line '+i)
    put(join(dir,name(121)),'FOREIGN');put(join(dir,'notes.png'),'FOREIGN');metadata(dir,files)
    for(const cmd of ['frames','ocr','text']){
      const result=success(call(cmd,dir,cmd==='frames'?['--ocr']:[]),files,files.map((f,i)=>[f,'line '+i]))
      if(cmd==='frames')assert.deepEqual(result.files,files)
      if(cmd==='text')assert.equal(result.source,'ocr')
    }
    // Reader must neither replace nor remove an existing stale-looking lock.
    const lock=join(dir,'.lock'), stale=JSON.stringify({pid:2147483647,at:1,ttlMs:1,owner:'fixture'})
    put(lock,stale);const busy=call('ocr',dir)
    assert.equal(busy.status,1);assert.match(busy.stderr,/批次正忙/);assert.deepEqual(seen(),[])
    assert.equal(fs.readFileSync(lock,'utf8'),stale);fs.unlinkSync(lock)
    const sparse=[name(2),name(11),name(100)]
    metadata(dir,sparse);put(join(dir,sparse[0]),'BAD');put(join(dir,sparse[1]),'')
    const partial=call('ocr',dir,[],{REMOVE_ORIGIN:name(100)})
    success(partial,sparse,sparse.map((f,i)=>[f,i===2?'line 99':'']));assert.match(partial.stderr,/1\/3/)
    assert(!fs.existsSync(join(dir,name(100))))
    put(join(dir,sparse[0]),'');metadata(dir,sparse.slice(0,2))
    const blank=call('ocr',dir);assert.equal(blank.status,0,blank.stderr);assert.deepEqual(seen().map(x=>x[0]),sparse.slice(0,2))
    put(join(dir,sparse[0]),'BAD');const fail=call('ocr',dir);assert.equal(fail.status,1,fail.stderr);assert.match(fail.stderr,/未识别到文字|解码/)
    // An existing but noncanonical filename is not selected by frameMembers.read.
    // The directory still contains many real candidates; empty selection must not scan it.
    const outside=bv+'-001.jpg';put(join(dir,outside),'FOREIGN')
    metadata(dir,[outside]);const noMembers=call('ocr',dir)
    assert.equal(noMembers.status,1);assert.match(noMembers.stderr,/没有入选图片/);assert.deepEqual(seen(),[])
    const noText=call('text',dir);assert.equal(noText.status,1);assert(!JSON.parse(noText.stdout).text);assert.deepEqual(seen(),[])
    const first=seq(2);for(const [i,n] of first.entries())put(join(dir,n),'old '+i)
    for(const legacy of [{},{files:[]},{files:[bv+'.mp4']}]){
      js(join(dir,'manifest.json'),{ok:true,step:2,scene:false,times:null,frames:2,...legacy})
      fs.rmSync(join(dir,outside),{force:true})
      success(call('ocr',dir),first,first.map((f,i)=>[f,'old '+i]))
    }
    // Bad read/empty request in Python must never discover nearby images.
    const py=join(env.BILI_WATCH_DEPS,'.venv-ocr',process.platform==='win32'?'Scripts':'bin',process.platform==='win32'?'python.exe':'python')
    const direct=(args)=>run(py,[join(root,'tools','ocr.py'),...args],{OCR_SOURCE:dir})
    const box=mk(join(tmp,'direct'))
    put(join(box,'B.jpg'),'BB');put(join(box,'A.jpg'),'AA');put(join(box,'D.jpg'),'')
    js(join(box,'ocr-order.json'),['B.jpg','C.jpg','D.jpg','A.jpg'])
    const slots=direct([box,'--ordered-list','--json']);assert.equal(slots.status,0,slots.stderr)
    assert.deepEqual(JSON.parse(slots.stdout).map(x=>[x.file,x.loadFail,x.lines.join('')]),[['B.jpg',false,'BB'],['C.jpg',true,''],['D.jpg',false,''],['A.jpg',false,'AA']])
    assert.match(slots.stderr,/chars=4 loadFail=1 empty=1 total=4/)
    for(const bad of [[],['../A.jpg'],['sub\\A.jpg'],{},null]){
      js(join(box,'ocr-order.json'),bad);put(trace,'');assert.equal(direct([box,'--ordered-list']).status,2);assert.deepEqual(seen(),[])
    }
    for(const [src,expect] of [[box,['A.jpg','B.jpg','D.jpg']],[join(box,'B.jpg'),['B.jpg']]]){
      const compat=direct([src,'--json']);assert.equal(compat.status,0,compat.stderr);assert.deepEqual(JSON.parse(compat.stdout).map(x=>x.file),expect)
    }
    const times=[9,61,81], at=dirFor(atDirTag(times)), point=['f_0m09s.jpg','f_1m01s.jpg','f_1m21s.jpg']
    for(const n of [...point,'f_0m15s.jpg',name(2),'notes.png'])put(join(at,n),'at '+n)
    metadata(at,point,times);success(call('frames',at,['--ocr','--at','81,9,61']),point,point.map(n=>[n,'at '+n]))
    assert(!mock.hits().some(x=>x.path.includes('playurl')),'cache missed')
    console.log(JSON.stringify({ok:true,entries:3,n:120,sparse:true,partial:true,empty:true,compat:true,at:true,release:true}))
  }
}finally{if(mock)await mock.close();fs.rmSync(tmp,{recursive:true,force:true})}
