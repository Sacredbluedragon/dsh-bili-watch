/**
 * 共享假 ctx（2026-12-03 / 1451）：模拟 cordis 的 ctx Proxy，专抓
 *   `typeof ctx.X === 'function'` 这类「读未声明属性当成 undefined」的假绿。
 *
 * 真 cordis（@deepseek-ai/cordis ReflectService.handler.get，lib/index.js:1250-1258）：
 *   · symbol / prototype / then / 数字串 / _开头 → 直通（isSpecialProperty）；
 *   · Reflect.has(target, prop) 为真 → 返回值；
 *   · 其余一律先抛 `cannot get property "X" without inject`，不会返回 undefined。
 * 所以 `typeof ctx.anything` 在真宿主会抛，try/catch 或 ctx.get?.() 才兜得住。
 *
 * API：
 *   fakeCtx({ base, inject, extras })
 *     base    —— 底层普通对象（真实要提供的服务实现）
 *     inject  —— 额外"已声明"的属性名（值可为 undefined，模拟 cordis 声明过但未注入）
 *     extras  —— 显式注入的测试字段（等价于 base，分开写只为语义清楚）
 *   withExtra(ctx, { ... }) —— 在已有 fakeCtx 上显式追加注入字段，返回新 Proxy。
 *     夹具注入 opener 这类测试替身必须走这里 —— 注入行为是显式的，不会掩盖真实约束。
 *
 * 判据用法：默认场景**不要**把 opener 塞进声明集，产品代码读它必须 try 兜住；
 *   需要 opener 的场景才 withExtra 显式注入。
 *
 * 适用范围：只用于 `mod.apply(ctx)` 的 ctx。不要套到普通函数参数里的同名变量——
 *   例如 downloadVerdict(..., ctx = {}) 的 ctx 是退出处理器给的现场，不是服务代理；
 *   照 `grep ctx\.` 的结果批量套会把这类正常调用打断。
 */

const STATE = Symbol('fake-ctx-state')

/** 与 cordis isSpecialProperty 同口径：这些属性永远直通，不参与 inject 校验。 */
const isSpecial = (prop) => {
  if (typeof prop === 'symbol') return true
  const s = String(prop)
  return s === 'prototype' || s === 'then' || /^\d+$/.test(s) || s.startsWith('_')
}

function makeProxy(state) {
  const { target, declared } = state
  return new Proxy(target, {
    get(t, prop, recv) {
      if (isSpecial(prop)) return Reflect.get(t, prop, recv)
      if (!declared.has(prop)) {
        throw new Error(`cannot get property "${String(prop)}" without inject`)
      }
      const v = Reflect.get(t, prop, recv)
      return typeof v === 'function' ? v.bind(t) : v
    },
    has(t, prop) {
      return isSpecial(prop) || declared.has(prop) || Reflect.has(t, prop)
    },
  })
}

/** 造一个模拟 cordis Proxy 的假 ctx。 */
export function fakeCtx({ base = {}, inject = [], extras = {} } = {}) {
  const target = { ...base, ...extras }
  const declared = new Set([
    ...Object.keys(base),
    ...Object.keys(extras),
    ...inject.map(String),
  ])
  const state = { target, declared }
  Object.defineProperty(target, STATE, { value: state, enumerable: false })
  return makeProxy(state)
}

/** 在已有 fakeCtx 上显式追加注入字段，返回一个新的 Proxy；原 ctx 不变。 */
export function withExtra(ctx, extras = {}) {
  const state = ctx[STATE]
  if (!state) throw new Error('withExtra 需要 fakeCtx 造出来的 ctx')
  const target = { ...state.target, ...extras }
  const declared = new Set([...state.declared, ...Object.keys(extras)])
  const next = { target, declared }
  Object.defineProperty(target, STATE, { value: next, enumerable: false })
  return makeProxy(next)
}
