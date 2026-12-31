// Historical ordered-point cache key, not a security credential.
declare module 'node:crypto' {
 export function createHash(algorithm: 'sha1'): ArtifactHash
}
