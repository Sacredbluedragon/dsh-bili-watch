/// <reference path="./artifact-node.d.ts" />
import { createHash } from 'node:crypto'

/** Identity of bytes already read. Callers retain their own source, ownership and publication checks. */
export function sha256OfBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}
