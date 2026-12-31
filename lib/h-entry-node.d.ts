// Native APIs consumed by the two small direct entrypoints. Runtime supplied by Node 22+.
/// <reference path="./text-delivery-node.d.ts" />
/// <reference path="./recognition-execution-node.d.ts" />
declare module 'node:url' {export function fileURLToPath(file:string):string}
declare module 'node:os' {export function tmpdir():string}
declare module 'node:child_process' {
 export function spawnSync(cmd:string,args:string[],opts:{
  encoding:'utf8'|undefined;windowsHide:true;env:Record<string,string|undefined>;cwd:string|undefined;
  timeout:number;maxBuffer:number;stdio?:['ignore',number,number]
 }):{status:number|null;stdout:string|Uint8Array|null;stderr:string|Uint8Array|null;error?:Error & {code?:string}}
}
declare module 'node:net' {
 export class Socket {
  destroy():void
  setTimeout(ms:number):unknown
  once(event:'connect'|'error'|'timeout',listener:()=>void):unknown
  connect(port:number,host:string):unknown
 }
}
declare module 'node:readline' {
 export function createInterface(opts:{input:object;output:object}):{question(prompt:string,fn:(answer:string)=>void):void;close():void}
}