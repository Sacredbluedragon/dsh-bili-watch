/// <reference path="./artifact-node.d.ts" />
declare module 'node:fs' {
 interface HeldStats { dev:bigint;ino:bigint;nlink:bigint;size:bigint;isFile():boolean;isDirectory():boolean;isSymbolicLink():boolean }
 export function renameSync(from:string,to:string):void
 export function lstatSync(path:string,opts:{bigint:true}):HeldStats
 export function fstatSync(fd:number,opts:{bigint:true}):HeldStats
 export const realpathSync:{(path:string):string;native(path:string):string}
 export function mkdirSync(path:string):void
 export function openSync(path:string,flags:'r'):number
 export function readFileSync(fd:number):import('node:buffer').NodeBytes
 export function readFileSync(path:string):import('node:buffer').NodeBytes
 export function writeFileSync(fd:number,data:string,encoding:'utf8'):void
 export function writeFileSync(fd:number,data:Uint8Array):void
}
declare module 'node:crypto' {
 interface ArtifactHash {update(data:string,encoding?:'utf8'):ArtifactHash}
 export function randomUUID():string
}
declare module 'node:buffer' {
 export interface NodeBytes extends Uint8Array {toString(encoding?:'utf8'):string;equals(other:Uint8Array):boolean}
 export const Buffer: {from(text:string,encoding?:'utf8'):NodeBytes;alloc(size:number):NodeBytes}
}
declare module 'node:process' {
 const process:{once(event:'exit'|'SIGINT'|'SIGTERM',listener:()=>void):unknown;exit(code:number):never;connected?:boolean;send?:(msg:unknown,cb:(error:Error|null)=>void)=>void;stderr:{write(text:string):unknown};stdout:{write(text:string):unknown};exitCode?:number;pid:number;env:Record<string,string|undefined>}
 export default process
}
declare module 'node:console' {
 const console:{log:(...values:unknown[])=>void}
 export default console
}