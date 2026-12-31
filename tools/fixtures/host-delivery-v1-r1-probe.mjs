import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {registerHooks} from 'node:module'
import {pathToFileURL} from 'node:url'
import {withHost,root} from './host-entry-probe.mjs'
const runtime=path.resolve(process.argv[2])
const child=path.join(root,'tools','fixtures','host-delivery-v1-r1-child.mjs')
const expectGreen=process.argv.includes('--green')
const hook=registerHooks({resolve(s,c,next){
 if(c.parentURL?.startsWith(pathToFileURL(root).href+'/') && (s==='qrcode'||s.startsWith('@deepseek-ai/'))){
  return next(s,{...c,parentURL:pathToFileURL(path.join(runtime,'loader.mjs')).href})
 }
 return next(s,c)
}})
const BV='BV1mock00001'
const hash=x=>createHash('sha256').update(x).digest('hex')
const rows=[]
try{
 await withHost(async({call,work})=>{
  const cases=['combined','missing-v1','wrong-v1','duplicate-v1','missing-r1','wrong-r1','duplicate-r1','json','sub','text','forged-path']
  for(const mode of cases){
   process.env.D2_CASE=mode
   process.env.NODE_OPTIONS='--import '+pathToFileURL(child).href
   const cmd=mode==='json'||mode==='combined'||mode.includes('-r1')||mode.includes('-v1')||mode==='forged-path'?'ocr':mode
   const entry=['sub','text','json'].includes(mode)?'slash':'tool'
   const leaf=mode+' 中文.json'
   const input=entry==='tool'?{command:cmd,bv:BV,p:2,format:'json',out:leaf}:cmd+' '+BV+' --p 2 --format json --out="'+leaf+'"'
   const {result,calls}=await call(entry,input)
   const ok=entry==='tool'?result.ok:result.kind==='success'
   const text=result.text??''
   const actual=path.join(work,leaf),file=fs.existsSync(actual)
   let payload=null;try{payload=JSON.parse(text)}catch{}
   const token=text.match(/^回执：(.*)$/m)?.[1],heldFile=text.match(/^文件：(.*)$/m)?.[1]
   let heldVerified=false
   if(token&&heldFile&&fs.existsSync(heldFile)){
    const i=token.lastIndexOf(':')
    heldVerified=hash(token.slice(0,i)+'\n'+fs.readFileSync(heldFile,'utf8'))===token.slice(i+1)&&fs.readFileSync(heldFile,'utf8').includes('第二集末句')
   }
   rows.push({mode,entry,ok,file,fileSha:file?hash(fs.readFileSync(actual)):null,childCode:calls[0]?.code,heldVerified,parsed:payload!==null,confirm:payload?.prose?.some(line=>line.includes(leaf))??text.includes(leaf),warning:payload?.prose?.some(line=>line.includes('真实本轮告警'))??false,text})
  }
 },{repo:root,runCli:true})
}finally{hook.deregister()}
console.log(JSON.stringify(rows,null,2))
const by=Object.fromEntries(rows.map(row=>[row.mode,row]))
assert.equal(rows.length,11)
const combined=by.combined
assert.ok(combined.file&&combined.childCode===42,'controlled producer must really write and exit42')
assert.ok(by.json.file&&by.json.childCode===0,'controlled JSON producer must really write and exit0')
if(expectGreen){
 assert.ok(combined.ok&&combined.heldVerified,'valid V1 + R1 must succeed and verify held bytes')
 for(const name of ['missing-v1','wrong-v1','duplicate-v1','missing-r1','wrong-r1','duplicate-r1','forged-path'])assert.ok(!by[name].ok&&!by[name].heldVerified,name+' cannot claim success')
 assert.ok(by.json.ok&&by.json.parsed&&by.json.confirm&&by.json.warning,'whole OCR JSON contains path and warning within prose')
 for(const name of ['sub','text'])assert.ok(by[name].ok&&by[name].file&&by[name].confirm,name+' legacy text')
}else{
 assert.ok(!combined.ok&&!combined.heldVerified,'old finish(raw42) rejects valid V1/R1')
 assert.equal(by.json.parsed,false,'old extra text breaks OCR JSON')
}