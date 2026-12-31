declare module 'node:fs' {
 export function createReadStream(path:string):AsyncIterable<Uint8Array>
 export function copyFileSync(from:string,to:string,flags:number):void
 export function writeFileSync(path:string,data:string,options:{flag:'wx'}):void
}
declare module 'node:os' {export function freemem():number;export function tmpdir():string}
declare module 'node:url' {export function fileURLToPath(url:string):string}
declare module 'node:crypto' {export function createHash(algorithm:'sha1'): {update(data:string|Uint8Array):ReturnType<typeof createHash>;digest(encoding:'hex'):string}}
declare module 'node:module' {
 export function createRequire(path:string):(id:'qrcode')=>{toString(url:string,opts:{type:'utf8';small:boolean}):Promise<string>;toFile(path:string,url:string):Promise<void>}
}
declare module 'node:dns/promises' {export class Resolver {constructor(opts:{timeout:number;tries:number});setServers(servers:string[]):void;resolve4(host:string):Promise<string[]>}}
declare module 'node:https' {
 type LookupCallback=(...args:[null,{address:string;family:number}[]]|[null,string,number])=>void
 type Response={headers:{location?:string};setEncoding(enc:'utf8'):void;on(event:'data',fn:(chunk:string)=>void):void;on(event:'end'|'error',fn:()=>void):void;destroy():void}
 type Request={on(event:'error',fn:(e:unknown)=>void):void;on(event:'timeout',fn:()=>void):void;destroy(e:Error):void;end():void}
 export function request(opts:{host:string;servername:string;port:number;path:string;method:string;headers:Record<string,string>;lookup(hostname:string,opts:{all?:boolean},cb:LookupCallback):void;timeout:number;autoSelectFamily:boolean},cb:(res:Response)=>void):Request
}
