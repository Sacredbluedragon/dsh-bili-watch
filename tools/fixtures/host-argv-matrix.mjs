// 独立预期：不从产品映射或解析函数生成 argv。真实注册、入口、lookup 到 spawn 边界；不运行媒体命令。
import assert from 'node:assert/strict'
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
const results = await withHost(async ({ call, launches }) => {
 const target = cmd => cmd==='search'?{keyword:'demo'}:cmd==='hot'?{}:{bv}
 const one = async (entry,input,argv,check=()=>{}) => {
   const {result,calls} = await call(entry,input)
   assert.equal(entry==='slash'?result.kind==='success':result.ok,argv!==null,JSON.stringify(input))
   assert.deepEqual(calls.map(c=>c.argv), argv ? [argv] : [],JSON.stringify(input))
   check(result)
 }
 const group = {}
 for(const [field,cmd,name,v] of fields) {
   const pos = cmd==='search'?['demo']:cmd==='hot'?[]:[bv]
   const flags = v===true?['--'+name]:['--'+name,String(v)]
   await one('tool',{command:cmd,...target(cmd),[field]:v},[cmd,...pos,'--quiet',...flags])
   await one('slash',[cmd,...pos,...flags].join(' '),[cmd,...pos,...flags])
   group[field]=2
 }
 const head5 = r=>{assert(r.text.startsWith('AAAAA'));assert(!r.text.startsWith('AAAAAA'))}
 const t=(cmd,opts,argv,cb)=>one('tool',{command:cmd,...target(cmd),...opts},argv,cb)
 const s=(input,argv,cb)=>one('slash',input,argv,cb)
 // 13 个原邻例，包括其不同入口语义。
 await t('text',{step:0,head:5,markSeen:true,noTime:false},['text',bv,'--quiet','--step','0','--head','5','--mark-seen'],head5)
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
 return {fields:group,neighbours:13,mixedAndRouting:6}
},{repo:process.argv[2]||root})
console.log(JSON.stringify(results))

