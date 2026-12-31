/// <reference path="./text-delivery-node.d.ts" />
declare module 'node:fs' {

 export function rmdirSync(path:string):void
 export function readSync(fd:number,buffer:Uint8Array,offset:number,length:number,position:number|null):number
 interface HeldStats { mtimeNs:bigint; ctimeNs:bigint }
}
declare module 'node:os' { export function homedir():string }
declare module 'node:process' {
 export function cwd():string
 export const env:Record<string,string|undefined>
}
declare module 'node:buffer' {
 export interface NodeBytes {toString(encoding:'base64'):string;subarray(start?:number,end?:number):NodeBytes}
}
