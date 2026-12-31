import test from 'node:test'
import assert from 'node:assert/strict'
import {readSlashOutputValue as read,ambiguousBareOutput as ambiguity} from '../../lib/slash-output.mjs'
const bv='BV1mK411c7Zs'
const quote='exports/项目 (左)（source=fixture）.json'
test('quoted output spans in both separator spellings, preserving repeated spaces and literal backslashes',()=>{
 for(const prefix of ['--out ','--out=']){
  const v='目录\\a  b（source=fixture）.json',raw=prefix+'"'+v+'" --format json'
  const r=read(raw,prefix.length,raw.indexOf(' ',prefix.length))
  assert.equal(r.value,v);assert.equal(r.quoted,true);assert.equal(r.end,prefix.length+v.length+2);assert.equal(r.error,'')
 }
})
test('reject malformed or partial quote, no shell expansion',()=>{
 for(const raw of ['--out "a b','--out "a b"tail','--out=a"b']){
   const start=6,end=raw.indexOf(' ',start)===-1?raw.length:raw.indexOf(' ',start)
   assert.match(read(raw,start,end).error,/路径不明确/)
 }
 const raw='--out="$HOME a"';assert.equal(read(raw,6,12).value,'$HOME a')
})
const spans=(raw,words)=>{let at=0;return words.map(text=>{const start=raw.indexOf(text,at);at=start+text.length;return {text,start,end:at}})}
test('bare out must not silently use short path when extra target words could be filename',()=>{
 for(const [cmd,raw,words] of [
  ['sub','sub '+bv+' --out exports/bare space.json',[bv,'space.json']],
  ['sub','sub --out exports/bare space.json '+bv,['space.json',bv]],
  ['local','local "input a.mp4" --out exports/bare space.json',['"input','a.mp4"','space.json']],
  ['local','local --out exports/bare input a.mp4',['input','a.mp4']],
  ['comments','comments '+bv+' --out file.json 2',[bv,'2']]
 ]){
  const os=raw.indexOf('--out'),end=raw.indexOf(' ',os+6)
  assert.match(ambiguity(cmd,raw,spans(raw,words),[{optionStart:os,end}]),/路径不明确/)
 }
})
test('legacy option before source, explicit numeric count and quoted source retained',()=>{
 for(const [cmd,raw,words] of [
  ['sub','sub --out file.json '+bv,[bv]],
  ['comments','comments '+bv+' 2 --out file.json',[bv,'2']],
  ['local','local --out file.json "input a.mp4"',['"input','a.mp4"']],
  ['local','local input a.mp4 --out file.json',['input','a.mp4']]
 ]){
  const os=raw.indexOf('--out'),end=raw.indexOf(' ',os+6)
  assert.equal(ambiguity(cmd,raw,spans(raw,words),[{optionStart:os,end:end<0?raw.length:end}]),'')
 }
})
test('competing standalone video targets are not ignored after a BV-shaped filename word',()=>{
 const raw='sub --out out/bvish '+bv+' --format json https://www.bilibili.com/video/'+bv+'/?p=2'
 const url=raw.slice(raw.indexOf('https:'))
 const words=spans(raw,[bv,url])
 const end=raw.indexOf(' ',raw.indexOf('out/bvish'))
 assert.match(ambiguity('sub',raw,words,[{optionStart:raw.indexOf('--out'),end}]),/视频目标不明确/)
 assert.match(ambiguity('sub',raw,words,[],true),/视频目标不明确/)
 assert.equal(ambiguity('sub',raw,words,[],false),'')
})
test('discarded bare option span does not turn explicit count into a rejected effective filename',()=>{
 const url='https://www.bilibili.com/video/'+bv+'/?p=2'
 const raw='comments '+url+' --out out/discarded.json 2 --out=out/selected.json --format json'
 const words=spans(raw,[url,'2'])
 const start=raw.indexOf('--out=');const end=raw.indexOf(' ',start)
 assert.equal(ambiguity('comments',raw,words,[{optionStart:start,end}],true),'')
})