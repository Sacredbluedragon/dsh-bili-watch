// Narrow declarations for the actual Node functions used by this module; no runtime replacement.
declare module 'node:crypto' {
  interface BiliHash { update(text:string):BiliHash; digest(encoding:'hex'):string }
  export function createHash(algorithm:'md5'):BiliHash
  export function randomBytes(length:number):{toString(encoding:'hex'):string}
}
declare module 'node:zlib' {
  type Inflate = (bytes:Uint8Array)=>{toString(encoding:'utf8'):string}
  const zlib:{inflateRawSync:Inflate;inflateSync:Inflate;gunzipSync:Inflate;brotliDecompressSync:Inflate}
  export default zlib
}
