// Pure cache-name matching and read-only directory identity; no ownership or deletion authority.
/// <reference path="./cache-scope-node.d.ts" />
import { lstatSync, realpathSync } from 'node:fs'
export interface Identity { real: string; key: string }
export function genDirectoryIdentity(path:string, expectedPath?:string):Identity|null {
  try {
    const st = lstatSync(path, { bigint: true })
    const real = realpathSync.native(path)
    if (st.isDirectory() && (!expectedPath || real === expectedPath)) {
      return { real, key: JSON.stringify([real, String(st.dev), String(st.ino)]) }
    }
  } catch {}
  return null
}

export function oldSpeechPart(bv:string,name:string){
  const m=/^(BV[0-9A-Za-z]{10})-(p[1-9]\d*)-\d+-small-(?:[a-f0-9]{8}|noscript)\.txt(?:\.cues\.json|\.zero\.wav)?$/.exec(name)
  return m?.[1]===bv?m?.[2]:undefined
}

export const LOCAL_UNIT = /^local-[\w\u4e00-\u9fa5-]*-[a-f0-9]{12}$/
