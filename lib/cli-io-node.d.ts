/// <reference path="./text-delivery-node.d.ts" />
declare module 'node:process' { export const argv:string[] }
declare module 'node:fs' { export function writeSync(fd:number,text:string):number }
declare module 'node:console' { export function error(...values:unknown[]):void }