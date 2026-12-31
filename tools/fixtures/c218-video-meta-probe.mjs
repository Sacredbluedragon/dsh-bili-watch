// C218 / A5：验证六处 video 元信息出口真的共用同一个纯函数、键集合逐处一致。
// 不 import look.mjs（它会起命令层与网络），只读它的源码核调用点；
// 纯函数本身直接 import 真跑，六组不同形状的 v 各跑一次。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'
import { explicitSubtitle } from '../../lib/bv-sub.mjs'
import { projectComments } from '../../lib/comments.mjs'
import { videoMeta } from '../../lib/video-meta.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(root, 'tools', 'look.mjs'), 'utf8')

const LITERAL = 'p: v.p, pages: v.pages'
const lines = src.split(/\r?\n/)
const callLines = []
// Count the two sub and four text producer sites, not unrelated comments/danmaku sites.
let cmd = ''
const counts = {sub:0, text:0}
lines.forEach((line,i)=>{
  const start = /^(?:async )?function (\w+)\(/.exec(line)
  if (start) cmd = start[1] === 'cmdSub' ? 'sub' : start[1] === 'cmdText' ? 'text' : ''
  if (cmd && /\bvideo:\s*videoMeta\(bv, v\)/.test(line)) { counts[cmd]++; callLines.push(i+1) }
})
if (counts.text < 4) throw Error('Missing text videoMeta producer: '+JSON.stringify(counts))

// Exercise the actual sub Markdown branch. Check the metadata received by the renderer,
// not the spelling of the call that assembled it.
const sub = src.match(/^async function cmdSub\([\s\S]*?^\}/m)?.[0]
const v = { aid:1,cid:202,title:'episode', owner:'author', dur:113, pages:4, p:3 }
const cues = [{ from:0, content:'three' }]
let observed, emitted, received = []
const noop = ()=>{}
const run = vm.runInNewContext('('+sub+')', {
  setQuiet:noop, isQuiet:()=>true, credFor:noop, viewOf:async()=>v, say:noop, fmtSec:noop,
  fetchSubtitle:async()=>({ok:true,cues,lan:'fixture-lang',text:'three',tries:1}), headersFor:noop, explicitSubtitle, videoMeta:(bv,v)=>{received.push(v);return videoMeta(bv,v)},
  cuesToMd:(rows,meta)=>{ observed = {rows,meta}; return {text:'',count:1} }, printText:body=>{emitted=body}, textDelivery:()=>({dataText:body=>{emitted=body}}),
})
await run('BV-cues', null, 3, {format:'md'})
const m = observed?.meta
const cueShape = observed?.rows === cues && m?.bv === 'BV-cues' && m?.title === v.title &&
  m?.up === v.owner && m?.dur === v.dur && m?.p === v.p && m?.lan === 'fixture-lang' && !('pages' in m)

const fullRun = vm.runInNewContext('('+sub+')', {
  setQuiet:noop, isQuiet:()=>true, credFor:noop, viewOf:async()=>v, say:noop, fmtSec:noop,
  fetchSubtitle:async()=>({ok:true,cues,lan:'fixture-lang',text:'three',tries:1}), headersFor:noop, explicitSubtitle,
  videoMeta:(bv,v)=>{received.push(v);return videoMeta(bv,v)}, cuesToMd:noop, printText:body=>{emitted=JSON.parse(body)}, textDelivery:()=>({dataText:body=>{emitted=JSON.parse(body)}}),
})
await fullRun('BV-cues', null, 3, {format:'json'})
if (received.length!==1 || received[0]!==v || emitted.cues.length!==1 ||
    JSON.stringify(emitted.video)!==JSON.stringify(videoMeta('BV-cues',v))) throw Error('sub JSON valid metadata lost')
const blankRun = vm.runInNewContext('('+sub+')', {
  setQuiet:noop, isQuiet:()=>true, credFor:noop, viewOf:async()=>v, say:noop, fmtSec:noop,
  fetchSubtitle:async()=>({ok:true,cues:[{content:' '}],lan:'fixture-lang',text:' ',tries:1}), headersFor:noop, explicitSubtitle,
  videoMeta:(bv,v)=>{received.push(v);return videoMeta(bv,v)}, cuesToMd:noop, printText:body=>{emitted=JSON.parse(body)}, textDelivery:()=>({dataText:body=>{emitted=JSON.parse(body)}}),
})
await blankRun('BV-cues', null, 3, {format:'json'})
if (received.length!==2 || received[1]!==v || emitted.empty!==true || emitted.cues.length!==0 ||
    JSON.stringify(emitted.video)!==JSON.stringify(videoMeta('BV-cues',v))) throw Error('sub JSON empty metadata lost')
// Two logical producer branches now share one TS call; count each independently exercised output
// rather than forcing duplicated hand-written call sites back into cmdSub.
callLines.push('bv-sub:valid-JSON','bv-sub:empty-JSON')

const commentResult = projectComments({ok:true,list:[],total:0,shown:0,repliesTotal:0,pages:1,loggedIn:false,note:'',truncated:false},{bv:'BV-c',video:videoMeta('BV-c',v),format:'json',full:false,textCap:()=>2000,sourceTag:'s',fence:'```',scan:()=>[],untrusted:()=>null})
const out = {
  callCount: callLines.length,
  callLines,
  literalLeft: lines.filter((l) => l.includes(LITERAL)).length,
  importOk: /import \{ videoMeta \} from '\.\.\/lib\/video-meta\.mjs'/.test(src),
  // 两处形状不同的不许被收进 videoMeta
  cuesUntouched: cueShape,
  // C217 给这个 payload 末尾加了 video 键（加法，不是收编）。这里只锁「原六个键还在、
  // 没有把整个 payload 换成 videoMeta(...)」—— 写死完整旧串会被合法加法打红。
  commentsUntouched: commentResult.kind==='json' && ['ok','source','bv','title','count','items'].every(k=>Object.hasOwn(commentResult.payload,k)) && commentResult.payload.source==='comments',
  cases: [],
}

// 六处分别造一份不同的 v（模拟各自上下文：不同 UP、时长、分 P、pages 形态）
const samples = [
  { title: 'T1', owner: 'U1', dur: 10, p: 1, pages: [] },
  { title: 'T2', owner: 'U2', dur: 123.5, p: 2, pages: [{ part: 1 }, { part: 2 }] },
  { title: 'T3', owner: 'U3', dur: 0, p: 0, pages: null },
  { title: 'T4', owner: 'U4', dur: 3600, p: 12, pages: [{ part: 12 }] },
  { title: 'T5', owner: 'U5', dur: 59, p: 3, pages: undefined },
  { title: 'T6', owner: 'U6', dur: 999, p: 7, pages: [] },
]

samples.forEach((v, i) => {
  const bv = `BV-C218-${i + 1}`
  const m = videoMeta(bv, v)
  out.cases.push({
    i: i + 1,
    keys: Object.keys(m).sort().join(','),
    bv: m.bv,
    title: m.title,
    up: m.up,
    dur: m.dur,
    p: m.p,
    pagesIsSame: m.pages === v.pages,
    hasOwnP: Object.prototype.hasOwnProperty.call(m, 'p') && m.p === v.p,
    hasOwnPages: Object.prototype.hasOwnProperty.call(m, 'pages'),
  })
})

console.log(JSON.stringify(out))
