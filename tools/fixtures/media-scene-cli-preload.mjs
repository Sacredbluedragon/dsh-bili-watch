import fs from 'node:fs'
import cp from 'node:child_process'
import path from 'node:path'
import {syncBuiltinESMExports} from 'node:module'
const env=process.env
const log=(...v)=>fs.appendFileSync(env.E_LOG,JSON.stringify(v)+'\n')
function deny(...x){log('blocked',...x);throw Error('fixture denied external action')}
const nativeFetch=globalThis.fetch
globalThis.fetch=(input,opts={})=>{
 const u=new URL(input);let dest
 if(u.host==='api.bilibili.com')dest=env.E_ORIGIN+u.pathname+u.search
 else if(u.origin===env.E_ORIGIN)dest=u.href
 else return deny('fetch',u.host)
 // no real credentials or headers to loopback; content served by fixture.
 return nativeFetch(dest,{signal:opts.signal})
}
const real=cp.execFileSync
cp.execFileSync=(bin,args,opts)=>{
 if(path.resolve(bin)!==path.resolve(env.E_FF))return deny('process',String(bin))
 if(args.includes('-version')){log('probe');return real(bin,args,opts)}
 const input=args[args.indexOf('-i')+1],out=args.at(-1)
 if(!path.resolve(input).startsWith(path.resolve(env.BILI_WATCH_CACHE)+path.sep))return deny('input',input)
 if(out!=='-'&&!path.resolve(out).startsWith(path.resolve(env.BILI_WATCH_CACHE)+path.sep))return deny('output',out)
 log(args.includes('rawvideo')?'hsv':args.some(a=>a.includes('metadata=print'))?'scdet':'jpeg',args)
 if(env.E_FAIL==='scan'&&args.includes('rawvideo'))throw Object.assign(Error('controlled HSV failure'),{code:'EIO'})
 return real(bin,args,opts)
}
cp.exec=cp.execSync=cp.spawn=cp.spawnSync=(...a)=>deny('unexpected-process',String(a[0]))
syncBuiltinESMExports()