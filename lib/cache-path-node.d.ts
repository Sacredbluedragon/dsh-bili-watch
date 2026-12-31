/// <reference path="./legacy-recycle-node.d.ts" />
declare module 'node:fs' {
  interface ArtifactStats { mtimeMs:number }
  export function linkSync(existingPath:string,newPath:string):void
  export function writeFileSync(path:string,data:string|Uint8Array):void
}
