import test from 'node:test'
import assert from 'node:assert/strict'
import { cueRows, subtitleWireCues, subtitleTimeline } from '../../lib/cue-text.mjs'
const data = [
  { from: 0, to: 0.125, content: '开' }, { from: '61.5', content: '重复' },
  { content: '失钟' }, { from: null, content: '空值' }, { from: true, content: '布尔' },
  { from: 71, content: '重复' }, { from: '', content: '空串' }, { from: Infinity, content: '坏钟' },
  { from: -1, content: '负时' }, { from: 99, content: '  ' }, { text: '转写' },
]
test('clock/plain/Markdown preserve body order, evidence zero, unknown is unlinked; ASR text alias is text-only',()=>{
 assert.deepEqual(cueRows(data,'clock'),{count:10,text:'[00:00] 开\n[01:01] 重复\n失钟\n空值\n布尔\n[01:11] 重复\n空串\n坏钟\n负时\n转写\n'})
 assert.deepEqual(cueRows(data,'plain'),{count:10,text:'开\n重复\n失钟\n空值\n布尔\n重复\n空串\n坏钟\n负时\n转写\n'})
 const prefix='https://www.bilibili.com/video/BV1?t='
 assert.equal(cueRows(data,'markdown','BV1').text,'- [00:00]('+prefix+'0) 开\n- [01:01]('+prefix+'61) 重复\n- 失钟\n- 空值\n- 布尔\n- [01:11]('+prefix+'71) 重复\n- 空串\n- 坏钟\n- 负时\n')
 assert.equal(cueRows(data,'markdown').count,9)
 assert.equal(cueRows([{from:61.5,content:'v'}],'markdown').text,'- 01:01 v\n')
 for (const p of [2, 7]) {
  assert.equal(cueRows(data,'markdown','BV1',p).text, cueRows(data,'markdown','BV1').text.replaceAll('?t=', '?p='+p+'&t='))
  assert.equal(cueRows([{from:0,content:'v'}],'markdown','',p).text,'- 00:00 v\n')
 }
 assert.equal(cueRows(null,'plain').text,'\n')
})
test('official wire formats retain legacy numeric defaults and shape, raw whitespace in JSON; SRT millisecond carry and negative interval',()=>{
 const raw=[{content:' 甲 ', from:59.9999,to:2},{ content:' ' },{content:'无时'}]
 const wire=subtitleWireCues(raw)
 assert.deepEqual(wire.map(({timing,...q})=>q),[{from:59.9999,to:2,content:' 甲 '},{from:0,to:0,content:' '},{from:0,to:0,content:'无时'}])
 assert.equal(wire[0].timing.range,'reversed')
 assert.deepEqual(wire[2].timing,{start:{state:'missing'},end:{state:'missing'},range:'incomplete'})
 assert.equal(subtitleTimeline(raw).exact,false)
 assert.throws(()=>cueRows(raw,'srt'),/不完整或不可靠/)
 assert.deepEqual(cueRows([{from:59.9999,to:60.001,content:'甲'}],'srt'),{count:1,text:'1\n00:01:00,000 --> 00:01:00,001\n甲\n'})
 assert.equal(cueRows([],'srt').text,'')
})

test('SRT rejects an unrepresentable rendered clock before returning any cues, without changing readable or JSON exports', () => {
 for (const [from,to] of [['1e309','2'], ['2','1e309'], ['2','1e307'], ['2','1e18']]) {
  const rows = JSON.parse('[{"from":0,"to":1,"content":"A"},{"content":" "},{"from":'+from+',"to":'+to+',"content":"B"},{"from":4,"to":5,"content":"C"}]')
  assert.throws(()=>cueRows(rows,'srt'),/第 3 条字幕的 SRT 时间码.*--format txt/)
  assert.equal(cueRows(rows,'plain').text,'A\nB\nC\n')
  assert.equal(cueRows(rows,'markdown','BV1',2).count,3)
  assert.equal(subtitleWireCues(rows).length,4)
 }
 const old = [{to:2.125,content:'end'},{from:0,to:0.0004,content:'tiny'},{from:Infinity,content:' '}]
 assert.throws(()=>cueRows(old,'srt'),/不完整或不可靠/)
})

test('readable invalid endpoints cannot create an exact subtitle interval',()=>{
 const raw=[{from:0,to:0,content:'zero'},{from:4,content:'only start'},{to:5,content:'only end'},
  {from:-1,to:9,content:'negative'},{from:'bad',to:9,content:'invalid'},{from:null,to:' ',content:'null blank'},
  {content:'missing'},{from:7,to:3,content:'reverse'}]
 const rows=subtitleWireCues(raw)
 assert.equal(subtitleTimeline(raw).exact,false)
 assert.equal(subtitleTimeline([raw[0],{content:' '}]).exact,true)
 assert.equal(rows[0].timing,undefined)
 assert.deepEqual(rows[1].timing.start,{state:'known',seconds:4})
 assert.deepEqual(rows[2].timing.end,{state:'known',seconds:5})
 assert.equal(rows[3].timing.start.state,'invalid')
 assert.equal(rows[4].timing.start.state,'invalid')
 assert.equal(rows[5].timing.end.state,'missing')
 assert.equal(rows[6].timing.start.state,'missing')
 assert.equal(rows[7].timing.range,'reversed')
 assert.equal(rows[4].from,NaN)
 assert.match(cueRows(raw,'markdown','BV1',2).text,/\?p=2&t=4\) only start/)
 assert.match(cueRows(raw,'markdown','BV1',2).text,/- only end/)
})

test('non-coercible upstream JSON object and enormous clocks keep dialogue without fake jumps',()=>{
 const raw=[{from:0,to:1,content:'first'},{from:{toString:null},to:2,content:'bad object'},{from:1e40,to:1e40,content:'huge'},{from:3,to:4,content:'last'}];
 const rows=JSON.parse(JSON.stringify(subtitleWireCues(raw)));
 assert.deepEqual(rows.map(q=>q.content),raw.map(q=>q.content))
 assert.equal(rows[1].from,null);assert.equal(rows[1].timing.start.state,'invalid');
 assert.equal(rows[2].timing.start.state,'invalid');assert.equal(subtitleTimeline(raw).exact,false)
 const md=cueRows(raw,'markdown','BV1',2).text;
 assert.match(md,/- bad object\n- huge\n/);
 assert.ok(!md.includes('t=1e+40'));assert.match(md,/t=3\) last/)
})
