// Run against a physical, owned copy of the chosen repository; never the frozen input.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'bw-danmaku-frequency-'))
const base = {}
const prefix = '甲'.repeat(1000)
const same = prefix + '乙'
const distinct = prefix + '丙'
const longVisible = '甲'.repeat(30) + '…'
const fixtures = {
  names:['constructor','constructor','toString','__proto__','hasOwnProperty','valueOf','20','10'],
  spam:[...Array(21).fill('constructor'),'normal','ordinary'],
  near:[...Array(19).fill('constructor'),'ordinary'],
  numeric:['20','10','banana','banana','alpha','alpha'],
  longDistinct:[same,distinct],
  longRepeat:[same,same,distinct],
  longDiverse:[...Array.from({length:21},(_,i)=>prefix+String.fromCharCode(0x4e01+i)),'normal','ordinary'],
  longChant:[...Array(21).fill(same),'normal','ordinary'],
  longPunctuation:['!'.repeat(1001),'ordinary'],
  longSurrogate:[prefix.slice(1)+'🐉'+'乙',prefix]
}
try {
  for(const [key,sub] of Object.entries({HOME:'home',USERPROFILE:'home',DSH_HOME:'dsh',APPDATA:'app',LOCALAPPDATA:'local',BILI_WATCH_CACHE:'cache',BILI_WATCH_DEPS:'deps',BILI_WATCH_PROJ:'proj',TMP:'tmp',TEMP:'tmp',TMPDIR:'tmp'})){
    base[key]=path.join(tmp,sub); fs.mkdirSync(base[key],{recursive:true})
  }
  const env={...process.env}
  for(const key of Object.keys(env)) if(/^(?:BILI_WATCH_|BW_|DSH_|NODE_OPTIONS$|.*_PROXY$)/i.test(key))delete env[key]
  Object.assign(env,base)
  fs.writeFileSync(path.join(base.BILI_WATCH_DEPS,'deps-config.json'),JSON.stringify({unitLimit:1000}))
  const expectedJsonText = text => {
    if (text.length <= 1000) return text
    const last = text.charCodeAt(999), next = text.charCodeAt(1000)
    const end = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? 999 : 1000
    return text.slice(0,end) + '…（后略 ' + (text.length-end) + ' 字）'
  }
  const pre=path.join(tmp,'mock.cjs')
  fs.writeFileSync(pre,`const data=${JSON.stringify(fixtures)};globalThis.fetch=async function(input){const u=new URL(String(input?.url||input));if(u.origin==='https://api.bilibili.com'&&u.pathname==='/x/web-interface/view')return Response.json({code:0,data:{aid:113,title:'Fixture',owner:{name:'Fixture'},duration:65,pages:[{cid:120,duration:65}]}});if(u.href==='https://comment.bilibili.com/120.xml')return new Response('<i>'+data[process.env.E_CASE].map((t,i)=>'<d p="'+i+',1,24,1">'+t+'</d>').join('')+'</i>');throw Error('fixture denied')};`)
  const evidence={}
  for(const name of Object.keys(fixtures)) {
    for(const fmt of ['text','json']){
      const p=spawnSync(process.execPath,['--require',pre,'tools/look.mjs','danmaku','BV1xx411c7mD','--format',fmt],{cwd:root,encoding:'utf8',env:{...env,E_CASE:name}})
      assert.equal(p.status,0,p.stderr)
      evidence[name+':'+fmt]={stdout:p.stdout,stderr:p.stderr}
      if(fmt==='json'){
        const items=JSON.parse(p.stdout).items
        assert.deepEqual(items.map(x=>x.text),fixtures[name].map(expectedJsonText))
        assert.deepEqual(items.map(x=>x.time),fixtures[name].map((_,i)=>i))
        for (const x of items) assert.deepEqual(Object.keys(x),['time','mode','size','color','text'])
      }
    }
  }
  console.log(JSON.stringify(evidence,null,2))
  {
    const names=evidence['names:text'].stdout
    assert.match(names,/弹幕: constructor×2 \| 10 \| 20 \| toString \| __proto__/)
    assert.match(names,/高频弹幕（已剔刷屏）: constructor×2 \| 10×1 \| 20×1 \| toString×1 \| __proto__×1 \| hasOwnProperty×1 \| valueOf×1/)
    assert.doesNotMatch(names,/function\b/)
    const spam=evidence['spam:text'].stdout
    assert.match(spam,/命中 21 条/);assert.match(spam,/21 条  归一化: constructor/);assert.match(spam,/有效 2 条（原始 23 条）/);assert.doesNotMatch(spam,/constructor×[0-9]/)
    const near=evidence['near:text'].stdout
    assert.doesNotMatch(near,/疑似刷屏波/);assert.match(near,/constructor×19/);assert.match(near,/「constructor」×19 条（其余 18 条重复已折叠）/)
    const numeric=evidence['numeric:text'].stdout
    assert.match(numeric,/弹幕: banana×2 \| alpha×2 \| 10 \| 20/)
    assert.match(numeric,/高频弹幕（已剔刷屏）: banana×2 \| alpha×2 \| 10×1 \| 20×1/)
    const longDistinct=evidence['longDistinct:text'].stdout
    assert(longDistinct.includes('弹幕: '+longVisible+' | '+longVisible),longDistinct)
    assert(longDistinct.includes('高频弹幕（已剔刷屏）: '+longVisible+'×1 | '+longVisible+'×1'),longDistinct)
    assert.doesNotMatch(longDistinct,/×2/)
    const longRepeat=evidence['longRepeat:text'].stdout
    assert(longRepeat.includes('弹幕: '+longVisible+'×2 | '+longVisible),longRepeat)
    assert(longRepeat.includes('高频弹幕（已剔刷屏）: '+longVisible+'×2 | '+longVisible+'×1'),longRepeat)
    const longDiverse=evidence['longDiverse:text'].stdout
    assert.doesNotMatch(longDiverse,/疑似刷屏波|聚合折叠|×21/)
    assert.match(longDiverse,/有效 23 条（原始 23 条）/)
    assert.equal((longDiverse.match(/…×1/g)||[]).length,10)
    const longChant=evidence['longChant:text'].stdout
    assert.match(longChant,/命中 21 条/);assert.match(longChant,/有效 2 条（原始 23 条）/);assert.doesNotMatch(longChant,/×21/)
    const longPunctuation=evidence['longPunctuation:text'].stdout
    assert.match(longPunctuation,/有效 1 条（原始 2 条）/)
    assert.match(longPunctuation,/高频弹幕（已剔刷屏）: ordinary×1/)
    // Long raw keys and suffixes must not escape the display budget.
    for (const [id,val] of Object.entries(evidence)) if(id.startsWith('long')&&id.endsWith(':text')){
      assert.doesNotMatch(val.stdout,/甲{41}|!{41}/)
      assert(!val.stdout.includes('后略'),id)
    }
  }
} finally {
  assert.equal(path.dirname(tmp),path.resolve(os.tmpdir()));assert(path.basename(tmp).startsWith('bw-danmaku-frequency-'))
  fs.rmSync(tmp,{recursive:true,force:true})
}