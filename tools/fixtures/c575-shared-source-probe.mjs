// C575：单删帧批次（tag）不碰 P 层共享源 source.mp4——真调 deletePaths 两档。
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const { deletePaths, expandDir, pruneDeletedDirs } = await import(pathToFileURL(join(ROOT, 'lib/recycle.mjs')).href)

function scene(mode, probe) {
  const t = mkdtempSync(join(tmpdir(), 'c575-'))
  const pDir = join(t, 'BV1shared001', 'frames', 'p1')
  mkdirSync(pDir, { recursive: true })
  const source = join(pDir, 'source.mp4')
  writeFileSync(source, 'x'.repeat(4096))
  for (const tag of ['10s', '5s']) {
    const d = join(pDir, tag)
    mkdirSync(d)
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({ ok: true, bv: 'BV1shared001', files: ['001.jpg'] }))
    writeFileSync(join(d, '001.jpg'), 'y'.repeat(64))
  }
  // recycle 探针只报告调用成功、不真移文件（Windows 回收站桩），所以 recycle 档验「调用路径不误伤源」，
  // 真删语义用 permanent 档验。两档都不许碰父级 source.mp4 与另一个 tag。
  // 新契约：deletePaths 只收文件。先展开 10s/ 目录成文件清单，删完收空壳。
  const tagDir = join(pDir, '10s')
  const { files, dirs } = expandDir(tagDir)
  const filesIn = files.map((fp) => ({ path: fp, name: fp.split(/[\\/]/).pop(), bytes: statSync(fp).size }))
  const r = deletePaths(filesIn, { mode, root: t, ...(probe ? { probe } : {}) })
  pruneDeletedDirs(dirs)
  const out = {
    mode,
    removed: r.removed > 0 ? 1 : 0, // 按顶层条目计（一个 tag），不再按展开后的文件数
    filesRemoved: r.removed,
    failed: r.failed.length,
    tagGone: !existsSync(join(pDir, '10s')),
    otherTagStill: existsSync(join(pDir, '5s', '001.jpg')),
    sourceStill: existsSync(source),
    sourceSize: existsSync(source) ? statSync(source).size : 0,
  }
  rmSync(t, { recursive: true, force: true })
  return out
}

const recycleProbe = {
  binCount: () => ({ ok: true, size: 0 }),
  capacityMB: () => 1024,
  recycle: () => ({ ok: true }),
}
const out = {
  permanent: scene('permanent'),
  recycle: scene('recycle', recycleProbe),
}
console.log(JSON.stringify(out))
