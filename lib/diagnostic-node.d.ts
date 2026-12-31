/// <reference path="./text-delivery-node.d.ts" />
declare module 'node:fs' {
  export function appendFileSync(path: string, data: string, encoding: 'utf8'): void
  export function writeFileSync(path: string, data: Uint8Array): void
}
declare module 'node:url' {
  export class URL {
    constructor(url: string)
    protocol: string
    username: string
    password: string
    search: string
    hash: string
    toString(): string
  }
}
declare module 'node:util' {
  export class TextDecoder {
    constructor(encoding: 'utf-8')
    decode(chunk?: Uint8Array, opts?: {stream?: boolean}): string
  }
}
