/// <reference path="./text-delivery-node.d.ts" />
// Native Node path adapter; both native and win32 are the actual Node objects.
declare module 'node:path' {
  interface BoundaryPath {
    resolve(...paths:string[]):string
    dirname(path:string):string
    relative(from:string,to:string):string
    join(...paths:string[]):string
    sep:string
  }
  const nativePath: BoundaryPath
  export default nativePath
  export const win32: BoundaryPath
}
