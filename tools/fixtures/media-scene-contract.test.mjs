import test from 'node:test'
import assert from 'node:assert/strict'
import { sceneTimes, ffExec, pickEvenly, downloadTo, partPathOf, cachedMp4, framesCacheHit, findFfmpeg } from '../../lib/media.mjs'
import {hsvSceneTimes,hsvGridHistogram,hsvFrameDistance,rgbToHsv} from '../../lib/scene-hsv.mjs'
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
test('native process output mode retains text, raw buffer and numeric timeout',()=>{
 assert.equal(ffExec(process.execPath,['-e','process.stdout.write("abc")'],1000),'abc')
 assert.deepEqual(ffExec(process.execPath,['-e','process.stdout.write("abc")'],{encoding:'buffer'}),Buffer.from('abc'))
 assert.equal(ffExec(process.execPath,['-e','process.stdout.write("abc")'],{encoding:'utf8',maxBuffer:2000}),'abc')
 assert.throws(()=>ffExec(process.execPath,['-e','process.stderr.write("one\\ntwo\\nthree\\nfour");process.exit(4)'],1000),/two \/ three \/ four/)
 const notes=[];assert.equal(findFfmpeg('not-a-real-tool-92411',[process.execPath],['--version'],v=>notes.push(v)),process.execPath);assert.equal(notes.length,1)
})
test('HSV detects across a segment boundary and actual zero does not fall back',()=>{
 const red=Buffer.from([255,0,0]),blue=Buffer.from([0,0,255]);let calls=0;const stats=[]
 const s=hsvSceneTimes('fixture','fixture',{run:()=>++calls===1?Buffer.concat([red,red]):calls===2?Buffer.concat([red,blue]):Buffer.alloc(0),width:1,height:1,grid:1,bins:8,fps:2,chunkSec:1,onStats:x=>stats.push(x)})
 assert.deepEqual(s,{times:[1.5],ok:true,why:''});assert.equal(stats[0].maxResidentFrames,2);assert.equal(stats[0].totalFrames,4)
 let notified=0;assert.deepEqual(sceneTimes('unused',0.3,'unused',{hsv:()=>({times:[],ok:true,why:''}),onFallback:()=>notified++}),{times:[],ok:true,why:''});assert.equal(notified,0)
 assert.deepEqual(sceneTimes('unused',0.3,'unused',{method:'hsv',hsv:()=>({times:[],ok:false,why:'bad'}),onFallback:()=>notified++}),{times:[],ok:false,why:'bad'});assert.equal(notified,0)
 const failed=sceneTimes('fixture',.3,'missing-ffmpeg-92411',{hsv:()=>({times:[],ok:false,why:'bad'}),onFallback:()=>notified++});assert.equal(failed.ok,false);assert.equal(notified,1)
 assert.deepEqual(rgbToHsv(255,0,0),[0,1,1]);assert.equal(hsvFrameDistance(hsvGridHistogram(red,1,1,1),hsvGridHistogram(red,1,1,1),.1,1).mean,0)
 assert.deepEqual(pickEvenly([0,1,2],2),[0,2]);assert.deepEqual(pickEvenly([],1),[undefined])
 assert.equal(framesCacheHit({ok:true,step:5,scene:false,frames:1},5,false,null,['x.jpg']),true)
 assert.equal(framesCacheHit({ok:true,step:5,scene:true,frames:1},5,false,null,['x.jpg']),false)
})
test('download validates actual bytes and owns only its own part',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'media-download-')); const buffer=Buffer.alloc(2048,47)
 const server=createServer((req,res)=>{
  const route=req.url
  res.setHeader('Content-Type',route==='/html'?'text/html':'video/mp4')
  if(route==='/declared'){res.setHeader('Content-Length',buffer.length);return res.end(buffer)}
  if(route==='/short')return res.end(buffer.subarray(0,10))
  res.write(buffer.subarray(0,1024));res.end(buffer.subarray(1024))
 })
 try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+server.address().port
  const dest=join(dir,'source.mp4')
  await downloadTo(url+'/good',dest);assert.deepEqual(readFileSync(dest),buffer);assert(!existsSync(partPathOf(dest)))
  for(const [route,opts,err] of [['/html',{},/风控/],['/declared',{maxBytes:1024},/Content-Length/],['/good',{maxBytes:1024},/下载太大/],['/short',{},/太小/]]){
   await assert.rejects(downloadTo(url+route,dest,opts),err);assert.deepEqual(readFileSync(dest),buffer);assert(!existsSync(partPathOf(dest)))
  }
  const part=partPathOf(dest);writeFileSync(part,'other');await assert.rejects(downloadTo(url+'/good',dest),/EEXIST/);assert.equal(readFileSync(part,'utf8'),'other')
  assert.equal(cachedMp4(dir,'BVtest',2),null)
 }finally{await new Promise(r=>server.close(r));rmSync(dir,{recursive:true,force:true})}
})