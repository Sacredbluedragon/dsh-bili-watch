// 独立预期：不从产品映射或解析函数生成 argv。无落盘用例停在 spawn 边界；
// 显式落盘用例跑真 CLI，只将上游改写到回环字幕夹具。不伪造写出回执或执行媒体任务。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { startMockBili } from './bili-mock.mjs'
import { withHost, root } from './host-entry-probe.mjs'
const bv='BV1mock00001'
const fields = [
 ['p','sub','p',2],['step','frames','step',2],['days','search','days',0],['ocr','frames','ocr',true],
 ['fast','text','fast',true],['scene','frames','scene',true],['grid','sheet','grid','3x3'],['cred','sub','cred','sample.json'],
 ['order','search','order','click'],['at','sheet','at','12:30'],['ffmpeg','frames','ffmpeg','sample.exe'],
 ['asrMax','asr','asr-max',1000],['markSeen','text','mark-seen',true],['noTime','sub','no-time',true],
 ['format','sub','format','json'],['out','sub','out','result.txt'],['head','sub','head',3],['full','text','full',true],
 ['verify','text','verify',true],['fresh','frames','fresh',true],['limit','hot','limit',2],
]
const cues = [
 {from:0,to:62,content:'海岸字幕甲：潮水沿着石岸缓缓升起，礁石映着晨光。'.repeat(8)},
 {from:62,to:125,content:'海岸字幕乙：海风越过灯塔，归来的船经过平静的港湾。'.repeat(8)},
]
const outputFromExpected = argv => {
 for (const [i, token] of (argv ?? []).entries()) {
  if (token === '--out') return argv[i + 1]
  if (token.startsWith('--out=')) return token.slice('--out='.length)
 }
}
let realExport = false
async function matrix({ call, launches, work }, mock) {
 let cases = 0
 const exports = [], refusals = []
 const target = cmd => cmd==='search'?{keyword:'demo'}:cmd==='hot'?{}:{bv}
 const one = async (entry,input,argv,check=()=>{}) => {
   const file = outputFromExpected(argv), context = JSON.stringify(input)
   // Select real execution from the expected request, not the observed argv:
   // a dropped --out must not silently switch this case to the fake child.
   realExport = Boolean(file)
   const formatAt = argv?.indexOf('--format') ?? -1
   const format = formatAt >= 0 ? argv[formatAt + 1] : undefined
   // The old argv cases with only --out still launch with those exact args.
   // The CLI already rejects that pair; an apparent successful fake was not the contract.
   const missingFormat = file && argv[0]==='sub' && !format
   const expectedCid = argv?.includes('--p') ? '790' : '789'
   if (file) {
    assert.equal(path.basename(file),file)
    assert.deepEqual(fs.readdirSync(work), [],context)
    mock.clearHits()
   }
   const {result,calls} = await call(entry,input)
   assert.deepEqual(calls.map(c=>c.argv), argv ? [argv] : [],context)
   const disk = file ? fs.readdirSync(work) : []
   const detail = file ? ' (child rc='+calls[0].code+', files='+JSON.stringify(disk)+')' : ''
   assert.equal(entry==='slash'?result.kind==='success':result.ok,argv!==null&&!missingFormat,context+detail+': '+result.text)
   if (missingFormat) {
    assert.equal(calls[0].code,1,context)
    assert.match(result.text,/需指定 --format/,context)
    assert.deepEqual(fs.readdirSync(work), [],context)
    assert.deepEqual(mock.hits(), [],context)
    refusals.push({entry,file,code:calls[0].code})
   } else if (file) {
    assert.equal(calls[0].code,0,context)
    assert(result.text.includes(file),context)
    assert.deepEqual(disk,[file],context)
    const hits = mock.hits()
    assert(hits.every(h=>['/','/x/web-interface/view','/x/web-interface/nav','/x/player/wbi/v2'].includes(h.path)),context+' unexpected upstream path')
    assert(hits.some(h=>h.host==='subtitle.json'&&h.path==='/'),context)
    assert(hits.some(h=>h.path==='/x/player/wbi/v2'&&new URLSearchParams(h.query).get('cid')===expectedCid),context)
    assert(hits.every(h=>!h.cookie||h.cookie.split(';').every(part=>/^(?:buvid3|LIVE_BUVID|PVID)=/.test(part.trim()))),context+' unexpectedly used credentials')
    const dest = path.join(work,file), bytes = fs.readFileSync(dest)
    if (format==='json') {
     const body = JSON.parse(bytes)
     assert.equal(body.timeline.source,'official-subtitle',context)
     assert.deepEqual(body.cues,cues,context)
    } else {
     for (const {content} of cues) assert(bytes.includes(content),context)
    }
    exports.push({entry,command:argv[0],file,cid:expectedCid,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')})
    fs.unlinkSync(dest) // only the just-asserted own file; duplicate names must be written anew
   }
   check(result)
   cases++
 }
 const group = {}
 for(const [field,cmd,name,v] of fields) {
   const pos = cmd==='search'?['demo']:cmd==='hot'?[]:[bv]
   const flags = v===true?['--'+name]:['--'+name,String(v)]
   await one('tool',{command:cmd,...target(cmd),[field]:v},[cmd,...pos,'--quiet',...flags])
   await one('slash',[cmd,...pos,...flags].join(' '),[cmd,...pos,...flags])
   group[field]=2
 }
 // Corresponding legal exports go through both host entries and real IPC.
 await one('tool',{command:'sub',...target('sub'),format:'txt',out:'result.txt'},['sub',bv,'--quiet','--format','txt','--out','result.txt'])
 await one('slash','sub '+bv+' --out result.txt --format txt',['sub',bv,'--out','result.txt','--format','txt'])
 const head5 = r=>{assert(r.text.startsWith('AAAAA'));assert(!r.text.startsWith('AAAAAA'))}
 const t=(cmd,opts,argv,cb)=>one('tool',{command:cmd,...target(cmd),...opts},argv,cb)
 const s=(input,argv,cb)=>one('slash',input,argv,cb)
 // 13 个原邻例，包括其不同入口语义。
 await t('text',{step:0,head:5,markSeen:true,noTime:false},['text',bv,'--quiet','--step','0','--head','5','--mark-seen'],head5)
 await t('view',{num:2},null) // SDK 数字类型合法，插件在创建子进程前拒绝非计数角色。
 await t('comments',{num:0},null)
 await t('comments',{},['comments',bv,'--quiet'])
 await t('comments',{num:2,head:5},['comments',bv,'2','--quiet'],head5)
 await s('comments '+bv+' 2 --head 5',['comments',bv,'2'],head5)
 await t('view',{cred:'sample.json'},['view',bv,'--quiet','--cred','sample.json'])
 await t('sub',{out:'report.json',format:'json'},['sub',bv,'--quiet','--format','json','--out','report.json'])
 await t('sub',{out:' ',format:''},['sub',bv,'--quiet'])
 await s('sub '+bv+' --out= --format=',['sub',bv,'--out=','--format='])
 await t('sub',{out:'../blocked'},null)
 await s('clean --dry-run',null)
 await t('text',{fresh:true},null)
 await s('frames '+bv+' --fresh=false --step 3 --step=2',['frames',bv,'--step','2'])
 await t('hot',{limit:5},['hot','--quiet','--limit','5'])
 await t('search',{days:0},['search','demo','--quiet','--days','0'])
 // 输入属性逆序，工具保持既有输出次序；斜杠保留首次出现顺序、首个等号值优先。
 await t('text',{noTime:true,markSeen:true,asrMax:500,ffmpeg:' ff.exe ',cred:' c.json ',out:' --notes.json ',verify:true,full:true,head:3,format:' json ',fast:true,step:0,p:2},
   ['text',bv,'--quiet','--p','2','--step','0','--fast','--format','json','--head','3','--full','--verify','--out=--notes.json','--cred','c.json','--ffmpeg','ff.exe','--asr-max','500','--mark-seen','--no-time'])
 await s('sub --out first '+bv+' --full=off --head 3 --out=--notes.json --out=third --full',['sub',bv,'--out=--notes.json','--head','3'])
 await s('sub --out first '+bv+' --full=off --head 3 --out=--notes.json --out=third --full --format json',['sub',bv,'--out=--notes.json','--head','3','--format','json'])
 await t('search',{keyword:' demo ',full:true,days:0,limit:3},['search','demo','--quiet','--days','0','--limit','3'])
 await s('search demo --full',['search','demo'])
 // search 独有折叠空白与多词引号规则。独立字面预期，不能只断言有结果。
 await s('search Rust 异步编程 教程',['search','Rust 异步编程 教程'])
 await s('search "arch needle"',['search','arch needle'])
 await s('search --order pubdate 《边城》 --limit 3 夜读 --head 5',['search','《边城》 夜读','--order','pubdate','--limit','3'],head5)
 await s('search "arch"',['search','"arch"'])
 await s('search "one" "two"',['search','"one" "two"'])
 await s('search "one two',['search','"one two'])
 await s("search Ada's 编程",['search',"Ada's 编程"])
 await s('search --limit 3',null)
 await s('search ""',null)
 await s('search "   "',null)
 await s('search --unknown-option two words',null)
 await s('search two words --limit --full',null)
 await s('search "--special two"',['search','"--special two"'])
 await t('comments',{num:3,full:true,head:5},['comments',bv,'3','--quiet','--full'])
 const link='https://www.bilibili.com/video/'+bv, share='【海岸 星图】 '+link
 for (const cmd of ['view','peek','text','sub','danmaku','asr','frames','sheet','substrip','ocr'])
   await s(cmd+' --p 2 '+share,[cmd,share,'--p','2'])
 await s('view '+share+' --p=2',['view',share,'--p','2'])
 await s('view '+link+' 【海岸 星图】 --p 2',['view',link,'--p','2'])
 await s('view '+link+' 海岸 星图 --p 2',['view',link,'--p','2'])
 await s('view '+bv+' 海岸 星图 --p=2',['view',bv,'--p','2'])
 await s('view '+link+' --p 2 【海岸 星图】',['view',link,'--p','2'])
 await s('view av123 --p 2 后置 标题',['view','av123','--p','2'])
 await s('view '+link+' 标题 --p 1 其余',null)
 await s('view '+link+' 「标题 --out trap.txt」',null)
 await s('view '+bv+' 【标题 --out trap.txt】',null)
 await s('view '+link+' 【标题 --p 1 星图】',null)
 await s('view '+link+' 标题 --unknown-option',null)
 await s('view '+link+' 标题 --p',null)
 await s('view 【标题 --out trap.txt 】 '+link,null)
 await s('view '+link+' 【标题 --out trap.txt】',null)
 await s('local 月面 录音.wav',['local','月面 录音.wav'])
 await s('local --fresh "目录\\月面  Ω 录音.wav"',['local','目录\\月面  Ω 录音.wav','--fresh'])
 await s('local 月面  录音.wav --step 3',['local','月面  录音.wav','--step','3'])
 for(const raw of ['local "月面 录音.wav','local "a" "b"','local 月面 --fresh 录音.wav','local 月面 --unknown 录音.wav','local "--fresh"','local ""','local 月面 录音.wav --frames','local 月面 --step','clean unrelated']) await s(raw,null)
 const before = launches.length
 await assert.rejects(call('tool',{command:'search',keyword:'demo',order:'  '}),/must be one of/)
 assert.equal(launches.length,before) // 真实 DSH enum 早于工具自己的 trim/blank 规则。
 const abortController=new AbortController();abortController.abort()
 const cancelled=await call('tool',{command:'sub',bv},{signal:abortController.signal})
 assert.equal(cancelled.result.ok,false);assert.match(cancelled.result.text,/已被用户取消/)
 assert.equal(exports.length,5)
 assert.equal(refusals.length,3)
 const sample = exports.filter(row=>row.file==='result.txt')
 assert.deepEqual(sample.map(row=>row.entry),['tool','slash'])
 assert.equal(sample[0].sha256,sample[1].sha256)
 return {fields:group,neighbours:13,mixedAndRouting:6,cases,exports,refusals}
}
const results = await withHost(async ctx => {
 const mock = await startMockBili({subtitleRawCues:cues, secondPage:true})
 try {
  process.env.BW_MOCK_PORT = String(mock.port)
  // Rewrite known URLs, then reject every fetch not addressed to this loopback mock.
  const preloads = ['list-export-wire.mjs', 'bili-mock-preload.mjs']
  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, ...preloads.map(n=>'--import '+new URL(n,import.meta.url).href)].filter(Boolean).join(' ')
  return await matrix(ctx,mock)
 } finally {
  await mock.close()
 }
},{repo:path.resolve(process.argv[2]||root),runCli:()=>realExport})
console.log(JSON.stringify(results))

