// 0.4.21：登录状态严格三态判断——CLI（tools/look.mjs login --check）与
// 面板路由（index.js POST /login/check）共用同一份判断，避免两条路各写一套走偏。
//
// 本模块是纯函数：只吃 nav 接口响应 j 或捕获到的异常 e，只回「判断 + 简短原因」，
// 绝不回账号详情（uname/mid/lv）、凭证字段（sessdata/bili_jct/buvid3/buvid4）
// 或原始响应体。账号详情由需要它的调用方（CLI 打印）自己从 j 里取。
//
// 三态判定用严格相等：字符串 'false'、数字 1、缺字段在 JS 里都是真值，若用宽松判断会把
// 未登录/异常形状误判成已登录，所以 isLogin 只认布尔 true/false：
//   ① ok      —— code===0 && data.isLogin === true（严格 === true）
//   ② expired —— code===-101 或 code===0 && data.isLogin === false（严格 === false）
//   ③ unknown —— 其余一切（isLogin 缺失/非布尔/不认识的形状/受限/网络），
//                文案不写「这不是凭证失效」这类反向断言，因为状态本身并不能排除凭证失效。
// jget 内部已对 5xx/网络抖动重试一次，这里不套重试。

/** 判断 nav 接口响应。返回 { state, code?, message?, why? }。 */
export function classifyLoginResponse(j) {
  if (j?.code === 0 && j?.data?.isLogin === true) {
    return { state: 'ok' }
  }
  if (j?.code === -101 || (j?.code === 0 && j?.data?.isLogin === false)) {
    return { state: 'expired', code: j?.code, message: j?.message ?? '' }
  }
  if (j?.code === -352) {
    return { state: 'unknown', why: '收到受限响应（code=-352）' }
  }
  return {
    state: 'unknown',
    why: `未取得预期的接口数据或响应形状不认识（code=${j?.code ?? '无'} ${j?.message ?? ''}）`
  }
}

/** 分类 nav 请求捕获到的异常。返回 { state:'unknown', why, msg }。 */
export function classifyLoginError(e) {
  const msg = String(e?.message || e)
  const netKind = e?.netKind || (/timeout|AbortSignal|超时|timed out/i.test(msg) ? 'timeout' : 'unknown')
  let why
  if (netKind === 'dns') why = '域名解析失败（DNS 不通）'
  else if (netKind === 'refused') why = '连接被拒绝'
  else if (netKind === 'timeout') why = '请求超时'
  // 412 是明确的受限响应；HTML 只能说明「没拿到预期接口数据」，不能说成风控/受限——
  // 拿到 HTML 只证明响应不是接口 JSON，证明不了触发风控，文案不能越证据说话。
  else if (/HTTP 412/i.test(msg)) why = '收到受限响应（HTTP 412），未取得预期的接口数据'
  else if (/返回 HTML/i.test(msg)) why = '未取得预期的接口数据（响应是 HTML 页面，不是接口 JSON）'
  else if (/触发风控/i.test(msg)) why = '未取得预期的接口数据'
  else why = '网络请求失败'
  return { state: 'unknown', why, msg }
}
