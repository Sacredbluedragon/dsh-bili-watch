/**
 * C619 取证夹具：旧 frames/ 容器资格不变（真 import 产品判定，隔离临时根）。
 * 新落点把通用 URL 帧移出 frames/ 容器后，旧容器仍按原判据：一个认不出的子目录污染整棵。
 * stdout 一行纯 JSON。
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const { isOwnedEntry } = await import(pathToFileURL(join(ROOT, 'lib/cache-own.mjs')).href)

const out = {}
let root
try {
  root = mkdtempSync(join(tmpdir(), 'bw-c619-'))
  const frames = join(root, 'frames')
  const bvDir = join(frames, 'BV1C3kBzqEjT-p1-2s')
  mkdirSync(bvDir, { recursive: true })
  writeFileSync(join(bvDir, 'BV1C3kBzqEjT-01.jpg'), 'x')
  writeFileSync(join(bvDir, 'manifest.json'), '{}')
  out.cleanOwned = isOwnedEntry(root, frames)

  const genDir = join(frames, 'gen-a1b2c3d4e5-2s')
  mkdirSync(genDir, { recursive: true })
  writeFileSync(join(genDir, 'gen-a1b2c3d4e5-01.jpg'), 'x')
  writeFileSync(join(genDir, 'manifest.json'), '{}')
  out.pollutedOwned = isOwnedEntry(root, frames)
} catch (e) {
  out.error = String((e && e.stack) || e)
} finally {
  if (root) rmSync(root, { recursive: true, force: true })
}
process.stdout.write(JSON.stringify(out) + '\n')
