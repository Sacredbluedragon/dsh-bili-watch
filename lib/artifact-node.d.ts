// Node ports used by frame, ledger, index and save IO; types only.
// Node runtime supplies the actual functions. No permissive unknown/any return values.
declare module 'node:fs' {
  interface ArtifactStats {
    dev: number; ino: number; nlink: number; size: number
    isFile(): boolean
    isDirectory(): boolean
    isSymbolicLink(): boolean
  }
  export function readdirSync(path: string): string[]
  export function readdirSync(path: string, options: {withFileTypes: true}): {name: string; isDirectory(): boolean; isSymbolicLink(): boolean; isFile(): boolean}[]
  export function rmSync(path:string, options?:{force?:boolean;recursive?:boolean}):void
  export function existsSync(path: string): boolean
  export function lstatSync(path: string): ArtifactStats
  export function statSync(path: string): ArtifactStats
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function readFileSync(path: string): Uint8Array
  export function writeFileSync(path: string, data: string, options: 'utf8' | {encoding:'utf8';flag:'wx'}): void
  export function mkdirSync(path: string, options: {recursive: true}): string | undefined
  export function openSync(path: string, flags: 'wx'): number
  export function writeSync(fd: number, bytes: Uint8Array, offset: number, length: number): number
  export function closeSync(fd: number): void
  export function unlinkSync(path: string): void
}
declare module 'node:path' {
  export function dirname(path: string): string
  export function extname(path: string): string
  export function basename(path: string): string
  export function resolve(...paths: string[]): string
  export function join(...paths: string[]): string
  export function relative(from: string, to: string): string
  export function isAbsolute(path: string): boolean
  export const sep: string
}
declare module 'node:crypto' {
  interface ArtifactHash {
    update(bytes: Uint8Array): ArtifactHash
    digest(encoding: 'hex'): string
  }
  export function createHash(algorithm: 'sha256'): ArtifactHash
}

declare function setTimeout(callback: () => void, ms: number): unknown
