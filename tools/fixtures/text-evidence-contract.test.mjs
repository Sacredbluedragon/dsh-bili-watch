import assert from 'node:assert/strict'
import {test} from 'node:test'
import {evidenceNotes as n, assessFrameCheck as assess} from '../../lib/text-evidence.mjs'
test('一份画面核对决定；正常轨不暗示已核对，导出不包含诊断原文', () => {
 const notes = frame => n('subtitle','official-subtitle',{frame}).join(' ')
 assert.equal(notes(undefined),'来源：subtitle（字幕轨）')
 assert.equal(assess({ok:true,overlap:.2}).note,'画面比对结果未知')
 const counts={subtitle:20,frame:20}
 for (const [input,msg,evidence=counts] of [
   [null,'未做画面核对'],[{ok:false,why:'独有诊断'},'画面核对未完成'],
   [{ok:true,flagFirst:true,overlap:0,first:'独有诊断'},'可疑标记',{subtitle:0,frame:20}],
   [{ok:true,first:'',overlap:0},'未取得可比对的画面文字',{subtitle:20,frame:0}],
   [{ok:true,first:'有字',overlap:0},'未取得可比对的字幕文字',{subtitle:0,frame:20}],
   [{ok:true,first:'',overlap:0},'字幕和画面均无可比对文字',{subtitle:0,frame:0}],
   [{ok:true,first:'有字',overlap:0},'重合度低'],
   ...[0,.049999].map(overlap=>[{ok:true,overlap},'重合度低']),
   ...[.05,.050001,1].map(overlap=>[{ok:true,overlap},'已比对画面文字']),
   ...[undefined,-.01,1.01,NaN,Infinity,null,'0'].map(overlap=>[{ok:true,overlap},'结果未知']),
   ...[{}, {subtitle:1,frame:-1}, {subtitle:'1',frame:2}, {subtitle:.1,frame:2}].map(count=>[{ok:true,overlap:0},'结果未知',count]),
   [{ok:'false',overlap:1},'结果未知']
 ]) {
   const frame = assess(input,evidence)
   assert.ok(frame.note.includes(msg),frame.note)
   assert.equal(notes(frame),'来源：subtitle（字幕轨） 字幕可疑；'+frame.note)
   assert.ok(!notes(frame).includes('独有诊断'))
   if (input?.first === '独有诊断' || input?.why === '独有诊断') assert.equal(frame.detail,'独有诊断')
 }
})
test('转写兼容别名、读图失败与画面文字不得混同，未知来源不编造',()=>{
 for(const source of ['asr','text']) assert.match(n(source,'generic-asr',{suspect:true}).join(' '),/机器转写.*无逐句时间码.*转写可疑/)
 assert.deepEqual(n('ocr','frame-ocr'),['来源：ocr（画面文字，不是口播）'])
 assert.deepEqual(n('vision','frames-for-vision'),['来源：vision（未取得文字）'])
 for(const [source,origin] of [['asr','frame-ocr'],['ocr','mystery'],['vision','__proto__'],[null,null]]) assert.deepEqual(n(source,origin),['来源：未确认'])
}) 
test('仅确知字幕轨无正文时报告空轨，未知不猜',()=>{
 const note='字幕轨没有可读正文'
 assert.ok(n('subtitle','official-subtitle',{suspect:true,check:null},false).includes(note))
 assert.ok(!n('subtitle','official-subtitle',undefined,true).includes(note))
 assert.ok(!n('subtitle','official-subtitle').includes(note))
 for (const [source,origin] of [['vision','frames-for-vision'],['ocr','frame-ocr'],['asr','asr-estimate'],['subtitle','generic-asr']]) assert.ok(!n(source,origin,undefined,false).includes(note))
})
test('真正的 text --out：没有 OCR 时两端保留同一未完成结论，导出不夹带本机诊断', async t=>{
 const fs=await import('node:fs'), path=await import('node:path'), os=await import('node:os')
 const {spawnSync}=await import('node:child_process'), {fileURLToPath}=await import('node:url')
 const box=fs.mkdtempSync(path.join(os.tmpdir(),'text-evidence-'))
 t.after(()=>fs.rmSync(box,{recursive:true,force:true}))
 const fake=path.join(box,'routes.mjs')
 fs.writeFileSync(fake, `globalThis.fetch=async input=>{
   const u=new URL(typeof input==='string'?input:input?.url??input)
   const paths={
    '/x/web-interface/view':{code:0,data:{aid:1,bvid:'BV1mock00001',title:'样本',owner:{name:'sample'},duration:125,pages:[{cid:789,page:1,duration:125}]}},
    '/x/web-interface/nav':{code:0,data:{wbi_img:{img_url:'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',sub_url:'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'}}},
    '/x/player/wbi/v2':{code:0,data:{subtitle:{subtitles:[{lan:'zh',subtitle_url:'https://fixture.invalid/sub'}]}}},
    '/sub':{body:[{from:2,to:3,content:'第二章'}]}
   }
   if(!paths[u.pathname])throw Error('unexpected fetch '+u.pathname)
   return Response.json(paths[u.pathname])
 }`)
 const env={SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,PATHEXT:process.env.PATHEXT,
  HOME:box,USERPROFILE:box,DSH_HOME:box,APPDATA:box,LOCALAPPDATA:box,TMP:box,TEMP:box,
  BILI_WATCH_DEPS:path.join(box,'deps'),BILI_WATCH_PROJ:box,BILI_WATCH_CACHE:path.join(box,'cache')}
 for(const opt of [[],['--verify']]){
  const out=path.join(box,'subtitle-'+opt.length+'.md')
  const r=spawnSync(process.execPath,['--import',(await import('node:url')).pathToFileURL(fake).href,fileURLToPath(new URL('../look.mjs',import.meta.url)),
   'text','BV1mock00001','--format','md','--out',out,...opt],{env,cwd:box,encoding:'utf8',timeout:30000})
  assert.equal(r.status,0,r.stderr);const file=fs.readFileSync(out,'utf8')
  const status=opt.length?'画面核对未完成':'未做画面核对'
  assert.ok(r.stderr.includes(status),r.stderr);assert.ok(file.includes(status)&&file.includes('第二章'))
  assert.ok(!file.includes('未验证口播')&&!file.includes('核实不了画面'))
 }
})
