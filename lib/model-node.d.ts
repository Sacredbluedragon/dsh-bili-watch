/// <reference path="./text-delivery-node.d.ts" />
/// <reference path="./legacy-recycle-node.d.ts" />
declare module 'node:fs' {
  export function fstatSync(fd: number): ArtifactStats
}