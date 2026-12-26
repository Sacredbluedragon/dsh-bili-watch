import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { ASR_CACHE_END } from '../../lib/consts.mjs'
import { fileIdentity, recordBoundArtifacts, writeManifest } from '../../lib/frames.mjs'
import { genBatchName } from '../../lib/work-unit.mjs'

export function genAsrPath(unit, hash = 'e6550101') {
  return join(unit, `${basename(unit)}-small-${hash}.txt`)
}

export function writeGenAsr(unit, text = 'ASR', hash) {
  const file = genAsrPath(unit, hash)
  mkdirSync(unit, { recursive: true })
  writeFileSync(file, text + '\n' + ASR_CACHE_END + '\n')
  return file
}

export function genFramePath(unit, step) {
  return join(unit, 'frames', genBatchName(step), `${basename(unit)}-01.jpg`)
}

export function writeGenFrame(unit, step, text = 'JPEG') {
  const file = genFramePath(unit, step)
  const dir = dirname(file)
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, text)
  recordBoundArtifacts(dir, [{ name: basename(file), ...fileIdentity(file) }])
  writeManifest(dir, { ok: true, tag: basename(unit), step, scene: false, frames: 1, files: [basename(file)] })
  return file
}
