// Shared fixture bridge: execute the generated module body; substitute only the
// per-case IO/fixture inputs. Default bindings come from its real module imports.
import {readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename} from 'node:path'
import {createHash} from 'node:crypto'
import {hashesOf} from '../../lib/save-frames.mjs'
import {atDirTag,framesCacheHit} from '../../lib/media.mjs'
import {writeManifest,ledgerFilesOf} from '../../lib/frames.mjs'
const url=new URL('../../lib/bv-frames.mjs',import.meta.url), dependencies={}
let source=readFileSync(url,'utf8')
for(const m of source.matchAll(/^import\s*\{([^}]+)\}\s*from\s*'([^']+)';/gm)){
  const mod=await import(new URL(m[2],url))
  for(const name of m[1].split(',').map(n=>n.trim()))dependencies[name]=mod[name]
}
source=source.replace(/^import .*;[\r\n]*/gm,'').replace(/^export (?=(?:async )?function )/gm,'')
export function businessPorts(io={},negative=false){
  let body=source
  if(negative){
    const execute='return await execute(m);', before='beforeLock();'
    if(body.split(execute).length!==2||body.split(before).length!==2)throw Error('fresh-lock mutant cannot locate execution')
    body=body.replace(execute,'return resultBeforeLock;').replace(before,'const resultBeforeLock=await execute(initial); '+before)
  }
  const actual={...dependencies}
  for(const name of ['ffExec','ledgerFilesOf','waitManifest','readManifest','parseAtTimes'])if(io[name])actual[name]=io[name]
  const api=new Function(...Object.keys(actual),body+'\nreturn {grabFrames,peekFrames}')( ...Object.values(actual))
  const noop=()=>{}, src={inspect:()=>({regular:false}),basename,readLedger:()=>null,selectedReceipts:()=>[],
    downloadSelected:async (_target,path)=>writeFileSync(path,'synthetic source'),
    digest:async path=>createHash('sha256').update(readFileSync(path)).digest('hex'),
    trySourceLock:()=>noop,disposing:()=>false,now:Date.now,sleep:async()=>{}}
  const rt={hashesOf,tmpdir,atDirTag,viewOf:async()=>({aid:1,cid:1,p:1,pages:1,dur:60}),maxFrames:()=>1000,
    cacheHit:io.framesCacheHit||framesCacheHit,warn:noop,track:noop,source:src,ffTimeoutMs:()=>1000,findFfmpeg:()=>'fixture',
    writeManifest,recordFrameBindings:noop,appendLedger:noop,unlock:noop,sleep:async()=>{},...io}
  return {grabFrames:(bv,o)=>api.grabFrames(rt,bv,o),peekFrames:(bv,v,o)=>api.peekFrames(rt,bv,v,o)}
}
export function board(times){return {code:0,data:{image:['//fixture.invalid/story.jpg'],index:[0,...times]}}}
