/// <reference path="./diagnostic-node.d.ts" />
declare module 'node:fs' {
 export function copyFileSync(src:string,dst:string):void
 export function openSync(path:string,flags:'a'):number
}
declare module 'node:os' {export function tmpdir():string}
declare module 'node:process' {
 export const execPath:string
 export const versions:{electron?:string}
 export function kill(pid:number,signal:'SIGKILL'):true
}
declare module 'node:console' {export function warn(...values:unknown[]):void}
declare module 'node:util' {export function getSystemErrorName(code:number):string}
declare module 'node:url' {export function fileURLToPath(url:string):string}
declare module 'node:child_process' {
 interface HostExecError {code?:unknown;status?:unknown;killed?:boolean;signal?:unknown;stderr?:unknown;message?:unknown}
 export function execFile(file:string,args:string[],opts:{timeout:number;encoding?:'utf8';windowsHide?:boolean;stdio?:string|string[]},callback:(error:HostExecError|null,stdout:string|Uint8Array)=>void):unknown
}
declare function setImmediate(callback:()=>void):unknown
declare module 'qrcode' {
 const qr:{toString(url:string,opts:{type:'svg';margin:number;width:number;errorCorrectionLevel:'M'}):Promise<string>}
 export default qr
}
