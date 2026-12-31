/// <reference path="./text-delivery-node.d.ts" />
declare const Buffer: {isBuffer(value: unknown): value is Uint8Array}
declare module 'node:fs/promises' {
  interface MediaFile { createWriteStream(): MediaWriteStream; close(): Promise<void> }
  interface MediaWriteStream { write(chunk: Uint8Array): boolean }
  export function open(path: string, flags: 'wx'): Promise<MediaFile>
}
declare module 'node:stream/promises' {
  export function pipeline(source: ReadableStream<Uint8Array>, transform: (source: AsyncIterable<Uint8Array>)=>AsyncIterable<Uint8Array>, sink: import('node:fs/promises').MediaWriteStream): Promise<void>
}