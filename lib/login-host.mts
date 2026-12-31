/** Host-side decision and response shaping. Network, IO and authorization stay at existing ports. */
import {classifyLoginError, classifyLoginResponse} from './login-check.mjs'
import {classifyQrPoll, parseQrChallenge} from './login-protocol.mjs'
type Fields = Record<string,unknown>
type CredRead = {ok:true;value:Fields}|{ok:false;why:string}
type CheckReply = {ok:true;state:'ok';why:string}|{ok:false;state:'expired'|'unknown';why:string}
type QrReply = {ok:true;data:{key:string;url:string;svg:string}}|{ok:false;why:string}
type PollReply =
  | {ok:true;state:'ok';data:{mid:unknown}}
  | {ok:false;state:'waiting'|'scanned'|'expired'|'error';why:string}

const CRED_FAIL_WHY: Readonly<Record<string,string>> = {
  enoent:'未找到本地凭证',incomplete:'凭证字段不完整',
  'bad-json':'凭证文件格式错误',unreadable:'凭证文件无法读取',
}
export async function checkHostLogin(read:()=>CredRead, request:(cred:Fields)=>Promise<unknown>):Promise<CheckReply> {
  const r = read()
  if (!r.ok) return {ok:false,state:'unknown',why:CRED_FAIL_WHY[r.why] ?? '凭证文件无法读取'}
  let j:unknown
  try { j = await request(r.value) }
  catch(e) {return {ok:false,state:'unknown',why:'暂时无法确认：'+classifyLoginError(e).why}}
  const v = classifyLoginResponse(j)
  if(v.state==='ok')return {ok:true,state:'ok',why:'凭证有效'}
  if(v.state==='expired')return {ok:false,state:'expired',why:'凭证已失效'}
  // classifyLoginResponse's restricted reason is fixed; no raw upstream text is echoed.
  if(v.why==='收到受限响应（code=-352）')return {ok:false,state:'unknown',why:'暂时无法确认：收到受限响应，请稍后重试'}
  return {ok:false,state:'unknown',why:'暂时无法确认：未取得预期的接口数据'}
}
type Ports = {
  generate:()=>Promise<unknown>;
  render:(url:string)=>Promise<string>;
  poll:(key:string)=>Promise<{body:unknown;cookies:readonly unknown[]}>;
  prepare:(cookies:readonly unknown[])=>Promise<Fields>;
  save:(jar:Fields)=>void;
}
const error = (why:string):PollReply=>({ok:false,state:'error',why})
export function createHostLogin(io:Ports) {
  // Local process generation only guards in-flight responses. This does not
  // impose a new global account lock or revoke an old explicit-key caller.
  let generation=0
  return {
    async qr():Promise<QrReply> {
      const here=++generation
      let challenge:ReturnType<typeof parseQrChallenge>
      try { challenge=parseQrChallenge(await io.generate()) }
      catch {throw Error('生成二维码失败：网络或响应异常')}
      if(!challenge)return {ok:false,why:'生成二维码失败'}
      try {
        const svg=await io.render(challenge.url)
        if(here!==generation)return {ok:false,why:'本次二维码已被重新发起取代'}
        return {ok:true,data:{...challenge,svg}}
      } catch {return {ok:false,why:'二维码渲染失败'}}
    },
    async poll(key:string):Promise<PollReply> {
      if(!key)return error('缺少二维码 key')
      const here=generation
      try {
        const reply=await io.poll(key)
        if(here!==generation)return error('本次轮询已被重新发起取代')
        const state=classifyQrPoll(reply.body)
        if(state==='unknown')return error('poll 返回异常')
        if(state!=='confirmed')return {ok:false,state,why:''}
        const jar=await io.prepare(reply.cookies)
        if(here!==generation)return error('本次轮询已被重新发起取代')
        if(!jar.sessdata)return error('登录成功但响应里没有 SESSDATA')
        try {io.save(jar)}
        catch {return error('凭证写入失败')}
        return {ok:true,state:'ok',data:{mid:jar.dedeuserid || ''}}
      } catch {return error('轮询失败：网络或响应异常')}
    }
  }
}
