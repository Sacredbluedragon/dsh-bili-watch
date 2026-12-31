/// <reference path="./recognition-execution-node.d.ts" />
/// <reference path="./artifact-node.d.ts" />
declare module 'node:fs' {
 interface ArtifactStats {mtimeMs:number}
 export function writeFileSync(path:string,data:string,opts:{flag:'wx'}):void
}
declare module 'node:crypto' { export function randomBytes(size:number):{toString(encoding:'hex'):string} }
declare module 'node:process' { export const pid:number; export function kill(pid:number,signal:0):true; export function exit(code:number):never }
