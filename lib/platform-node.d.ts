/// <reference path="./text-delivery-node.d.ts" />
// Native, runtime-supplied APIs used by the platform and I/O adapters.
declare module 'node:fs' {
 interface ArtifactStats {mtime:Date;mtimeMs:number}
 export function accessSync(path:string,mode:number):void
 export const constants:{W_OK:number;COPYFILE_EXCL:number}
 export function statfsSync(path:string):{bavail:number;bsize:number}
 export function mkdtempSync(prefix:string):string
 export function lstatSync(path:string,options:{throwIfNoEntry:false}):ArtifactStats|undefined
 export function copyFileSync(src:string,dst:string,mode?:number):void
}
declare module 'node:path' {export function basename(path:string,suffix?:string):string}
declare module 'node:crypto' {export function createHash(algorithm:string):ArtifactHash}
declare module 'node:child_process' {
 export type ProductStdio = string | readonly (string|number|null|undefined)[]
 export type ProductExecOptions = {timeout?:number;encoding?:string|null;stdio?:ProductStdio;maxBuffer?:number;windowsHide?:boolean;cwd?:string;env?:Record<string,string|undefined>}
 export type ProductSpawnOptions = ProductExecOptions & {detached?:boolean}
 export interface ProductStream {
   on(event:'data',fn:(data:Uint8Array)=>void):unknown
   on(event:'data',fn:(data:string)=>void):unknown
   setEncoding(encoding:string):unknown
 }
 export interface ProductChild {
   pid?:number
   connected:boolean
   stdout:ProductStream|null
   stderr:ProductStream|null
   disconnect():void
   kill(signal?:string):boolean
   unref():void
   on(event:'error',fn:(error:Error & {code?:string})=>void):unknown
   on(event:'close'|'exit',fn:(code:number|null,signal:string|null)=>void):unknown
   on(event:'message',fn:(message:unknown)=>void):unknown
 }
 export interface ProductPipedChild extends ProductChild {stdout:ProductStream;stderr:ProductStream}
 export function execFileSync(file:string,args:readonly string[],opts:ProductExecOptions):string|import('node:buffer').NodeBytes|null
 export function spawn(file:string,args:readonly string[],opts:ProductSpawnOptions):ProductChild
}