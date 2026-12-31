/// <reference path="./text-delivery-node.d.ts" />
declare module 'node:fs' {
 export function chmodSync(path:string,mode:number):void
 export function writeFileSync(path:string,data:string,options:{encoding:'utf8';mode:number}):void
}
