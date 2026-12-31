// 登录状态严格三态：不将非布尔、受限响应和网络异常误判为失效。
type LoginVerdict={state:'ok'}|{state:'expired';code:0|-101;message:unknown}|{state:'unknown';why:string}
type Fields=Record<string,unknown>
const field=(v:unknown,k:string):unknown => v!==null&&(typeof v==='object'||typeof v==='function')?(v as Fields)[k]:undefined

export function classifyLoginResponse(j:unknown):LoginVerdict {
  const code=field(j,'code'), isLogin=field(field(j,'data'),'isLogin')
  if(code===0&&isLogin===true)return {state:'ok'}
  if(code===-101||(code===0&&isLogin===false))return {state:'expired',code,message:field(j,'message')??''}
  if(code===-352)return {state:'unknown',why:'收到受限响应（code=-352）'}
  return {state:'unknown',why:`未取得预期的接口数据或响应形状不认识（code=${code??'无'} ${field(j,'message')??''}）`}
}
export function classifyLoginError(e:unknown):{state:'unknown';why:string;msg:string}{
  const msg=String(field(e,'message')||e)
  const netKind=field(e,'netKind')||(/timeout|AbortSignal|超时|timed out/i.test(msg)?'timeout':'unknown')
  let why:string
  if(netKind==='dns')why='域名解析失败（DNS 不通）'
  else if(netKind==='refused')why='连接被拒绝'
  else if(netKind==='timeout')why='请求超时'
  else if(/HTTP 412/i.test(msg))why='收到受限响应（HTTP 412），未取得预期的接口数据'
  else if(/返回 HTML/i.test(msg))why='未取得预期的接口数据（响应是 HTML 页面，不是接口 JSON）'
  else if(/触发风控/i.test(msg))why='未取得预期的接口数据'
  else why='网络请求失败'
  return {state:'unknown',why,msg}
}
