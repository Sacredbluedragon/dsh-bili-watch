// No outbound I/O and no binaries. In-process fixture used by the CLI child only.
import cp from 'node:child_process'
import net from 'node:net'
import tls from 'node:tls'
import { syncBuiltinESMExports } from 'node:module'
import { appendFileSync } from 'node:fs'
import { basename } from 'node:path'
const log = kind => appendFileSync(process.env.K6_EVENTS, kind+'\n')
const nope = () => { throw new Error('offline fixture: external operation blocked') }
net.Socket.prototype.connect = nope
tls.connect = nope
for (const fn of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']) cp[fn] = (bin,...args) => {
  log('blocked-bin:'+basename(String(bin)).replace(/[^a-zA-Z0-9.-]/g,'_'))
  if(process.env.K6_OLD_ASR && args[0]?.[0]==='-version' && /ffmpeg/i.test(String(bin))){
    if(fn==='execFileSync')return 'ffmpeg version fixture'
    if(fn==='spawnSync')return {status:0,stdout:'ffmpeg version fixture',stderr:''}
  }
  if (fn === 'spawnSync') return { status: 1, stdout: '', stderr: 'offline', error: Object.assign(new Error('offline'),{code:'ENOENT'}) }
  return nope()
}
syncBuiltinESMExports()
globalThis.fetch = async(input) => {
  const u = new URL(typeof input === 'string' ? input : input.url), path = u.pathname
  const json = (obj) => Response.json(obj)
  if(u.hostname !== 'api.bilibili.com') return json({code:-404})
  if(path === '/x/web-interface/view') return json({code:0,data:{bvid:'BVC54900001X',aid:1234567,title:'K6 proof',owner:{name:'fixture',mid:1},stat:{view:1},pages:[{cid:111111,page:1,duration:8}],duration:8}})
  if(path === '/x/web-interface/nav') return json({code:0,data:{isLogin:true,mid:1,wbi_img:{img_url:'https://i0.hdslb.com/x.png',sub_url:'https://i0.hdslb.com/y.png'}}})
  if(path === '/x/player/wbi/v2') return json({code:0,data:{subtitle:{subtitles:process.env.K6_NOSUB ? [] : [{lan:'zh-CN',subtitle_url:'//api.bilibili.com/k6.json'}]}}})
  if(path === '/k6.json') return json({body:[{from:0,to:2,content:'K6 original reusable synthetic transcript.'}]})
  if(path === '/x/player/playurl'){
    log('media-request')
    if(process.env.K6_OLD_ASR)return json({code:0,data:{dash:{audio:[{bandwidth:1,baseUrl:'http://127.0.0.1/reject.bin'}]}}})
  }
  return json({code:-404})
}
