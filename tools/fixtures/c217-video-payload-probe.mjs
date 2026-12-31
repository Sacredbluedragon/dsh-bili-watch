// C217/A4: exercise the live projections; verify that the shared videoMeta supplies each branch.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { danmakuPayload,parseDanmaku } from '../../lib/danmaku-windows.mjs'
import { projectComments } from '../../lib/comments.mjs'
import { videoMeta } from '../../lib/video-meta.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(root, 'tools', 'look.mjs'), 'utf8')
const dm = readFileSync(join(root,'lib/danmaku-windows.mts'),'utf8')
const vdm={title:'T',owner:'U',dur:60,p:2,pages:3,cid:999},candidates=[]
for(const xml of ['<i><d p="0,1,24,1">T</d></i>','<html>error</html>']){
 const {all,blocked}=parseDanmaku(xml)
 const obj=danmakuPayload('BV-C217-TEST',vdm,all,blocked,s=>s)
 candidates.push({line:blocked?'danmaku blocked':'danmaku valid',usesVideoMeta:dm.split('\n').some(l=>l.includes('ok: '+(!blocked)+", source: 'danmaku'")&&l.includes('video: videoMeta(bv, v)')),
  keys:Object.keys(obj).sort().join(','),videoKeys:Object.keys(obj.video).sort().join(','),hasLegacy:['ok','source','bv','count','items'].every(k=>Object.hasOwn(obj,k)),error:obj.ok===!blocked&&obj.count===(blocked?0:1)?'':'incorrect projection'})
}

// comments now uses the actual production projection, not a scraped literal.
const v = { title:'T', owner:'U', dur:60, p:2, pages:3 }
const bv = 'BV-C217-TEST'
const actual = projectComments({ok:true,list:[{rpid:1,mid:1,name:'U',ctime:0,like:0,state:0,rcount:0,text:'T',tag:'',replies:[]}],
  total:1,shown:1,repliesTotal:0,pages:1,loggedIn:false,note:'',truncated:false},
  {bv,video:videoMeta(bv,v),format:'json',full:false,textCap:()=>2000,sourceTag:'s',fence:'```',scan:()=>[],untrusted:()=>null})
const obj = actual.payload
candidates.push({line:'comments projection',usesVideoMeta:/video: videoMeta\(bv, v\)/.test(src.match(/^async function cmdComments[\s\S]*?^}/m)?.[0]||''),
  keys:Object.keys(obj||{}).sort().join(','),videoKeys:Object.keys(obj?.video||{}).sort().join(','),
  hasLegacy:['ok','source','bv','count','items'].every(k=>Object.hasOwn(obj||{},k)),error:actual.kind==='json'?'':'not JSON'})
// sub/text 六处出口共用 videoMeta，基准键集合直接真跑一次
const baseline = Object.keys(videoMeta('BV-X', { title: 'T', owner: 'U', dur: 1, p: 1, pages: [] })).sort().join(',')
const providers=[src,dm,...['bv-sub.mts','command-json.mts'].map(f=>readFileSync(join(root,'lib',f),'utf8'))]
const videoMetaCalls=providers.flatMap(s=>s.match(/video:\s*(?:v\s*\?\s*)?(?:io\.)?videoMeta\(bv,\s*v\)/g)||[]).length
console.log(JSON.stringify({ count: candidates.length, candidates, baseline, videoMetaCalls }))
