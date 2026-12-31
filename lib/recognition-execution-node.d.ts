declare module 'node:timers' {
  interface TimerHandle { unref():TimerHandle }
  export function setInterval(callback:()=>void, ms:number):TimerHandle
  export function setTimeout(callback:()=>void, ms:number):TimerHandle
  export function clearInterval(handle:TimerHandle):void
  export function clearTimeout(handle:TimerHandle):void
}
