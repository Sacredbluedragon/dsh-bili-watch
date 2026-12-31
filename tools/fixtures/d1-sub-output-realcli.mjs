import {startMockBili} from './bili-mock.mjs'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
const root=dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const look=join(root,'tools','look.mjs'),pre=pathToFileURL(join(root,'tools','fixtures','bili-mock-preload.mjs')).href
const tmp=mkdtempSync(join(tmpdir(),'d1-sub-output-')),home=join(tmp,'home'),deps=join(tmp,'deps'),cache=join(tmp,'cache')
for(const dir of [home,deps,cache])mkdirSync(dir,{recursive:true})
const bv='BV1mock00001'
const clauses=[{from:0,to:4,content:'夹具字幕 START 开头第一句'},{from:4,to:5,content:'夹具字幕 中间\u200b句'}, {from:5,to:8,content:'夹具字幕 TAIL 末句'}]
const mock=await startMockBili({subtitleRawCues:clauses})
const assert=(c,msg)=>{if(!c)throw Error(msg)}
const records={}
let port=mock.port
function run(label,...args){
 const r=spawnSync(process.execPath,['--import',pre,look,...args],{cwd:root,env:{...process.env,DSH_HOME:home,BILI_WATCH_CACHE:cache,BILI_WATCH_DEPS:deps,BW_MOCK_PORT:String(port)},encoding:'utf8',timeout:15000})
 records[label]={rc:r.status,stdout:r.stdout,stderr:r.stderr}
 return r
}
try{
 const sub=run('sub-json','sub',bv,'--format','json')
 const sj=JSON.parse(sub.stdout);assert(sub.status===0&&sj.cues.length===3&&sj._untrusted?.hits?.length,'sub JSON with warning lost')
 const md=run('sub-md','sub',bv,'--format','md');assert(md.status===0&&md.stdout.includes('TAIL')&&md.stdout.includes('t=0'),'sub MD lost true zero')
 const txt=join(tmp,'中文 空格.txt')
 let exp=run('sub-export','sub',bv,'--format','txt','--out',txt);assert(exp.status===0&&readFileSync(txt,'utf8').includes('TAIL'),'sub export file missing')
 const text=run('text-json','text',bv,'--format','json','--fast');const tj=JSON.parse(text.stdout);assert(text.status===0&&tj.cues?.at(-1)?.content.includes('TAIL')&&tj._untrusted?.hits?.length,'auto text JSON missing tail/mark')
 const mdFile=join(tmp,'文本 空格.md'); exp=run('text-md','text',bv,'--format','md','--out',mdFile,'--fast');assert(exp.status===0&&readFileSync(mdFile,'utf8').includes('TAIL'),'auto text MD lost tail')
 const head=run('sub-head','sub',bv,'--head','5');assert(head.status===0&&!head.stdout.includes('TAIL')&&head.stdout.includes('全文：'),'head not truncated or file path absent')
 const line=head.stdout.split('\n').find(l=>l.includes('全文：'));const file=line.split('全文：').at(-1).trim()
 assert(readFileSync(file,'utf8').includes('TAIL'),'head full file loses last sentence')
 records.headFile={path:file,content:readFileSync(file,'utf8')}
 // Failure before production writer due target shape; preserve sentinel.
 const bad=join(tmp,'old','bad.txt');writeFileSync(dirname(bad),'OLD')
 const failure=run('sub-failed','sub',bv,'--format','txt','--out',bad);assert(failure.status!==0&&!existsSync(bad)&&readFileSync(dirname(bad),'utf8')==='OLD','explicit failed target damaged')
 const zero=await startMockBili({subtitleRawCues:[{from:0,to:4,content:' '}]})
 try{port=zero.port;writeFileSync(txt,'OLD');const r=run('empty','sub',bv,'--format','json','--out',txt)
 assert(r.status===0&&JSON.parse(r.stdout).empty===true&&readFileSync(txt,'utf8')==='OLD','empty official track overwrote old file')
 }finally{await zero.close()}
 console.log(JSON.stringify({ok:true,tmp,records}))
}catch(e){console.log(JSON.stringify({ok:false,error:String(e),tmp,records}));process.exitCode=1}
finally{await mock.close()}