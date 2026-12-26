// 2023 切根单 Workstream A 取证夹具：启动时不再静默搬移旧缓存。
//   独立子进程设隔离 DSH_HOME，在旧根 bili-watch/ 下造 BV* 与 OWN_CACHE_DIRS 项，
//   调一次 initCachePath()，报告旧数据是否原地保留、专用根下是否多出被搬来的目录。
//   判据断行为（旧文件在不在原位），不断源码字面量，避免等价改写假红（C137 教训）。
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const fileUrl = (p) => 'file://' + p.replace(/\\/g, '/')

function child(home) {
  const cp = join(ROOT, 'lib', 'cache-path.mjs')
  const script = `
import { initCachePath, cacheDir, defaultCacheRoot } from ${JSON.stringify(fileUrl(cp))}
import { existsSync, readFileSync } from 'node:fs'
import { join, basename } from 'node:path'
const home = ${JSON.stringify(home)}
const oldBv = join(home, 'bili-watch', 'BV1a2b3c4d5e')
const oldBvData = join(oldBv, 'data.txt')
const oldFrames = join(home, 'bili-watch', 'frames', 'keep.txt')
const before = { bv: existsSync(oldBv), frames: existsSync(oldFrames) }
const r = initCachePath(undefined)
const dir = cacheDir()
const out = {
  before,
  oldBvStillThere: existsSync(oldBv),
  oldBvContent: existsSync(oldBvData) ? readFileSync(oldBvData, 'utf8') : null,
  oldFramesStillThere: existsSync(oldFrames),
  newRootHasBv: existsSync(join(defaultCacheRoot(), 'BV1a2b3c4d5e')),
  newRootHasFrames: existsSync(join(defaultCacheRoot(), 'frames')),
  dir,
  dirBasename: basename(dir),
  first: r.first,
}
console.log(JSON.stringify(out))
`
  const env = { ...process.env, DSH_HOME: home }
  delete env.BILI_WATCH_CACHE
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', env, cwd: ROOT, timeout: 30000,
  })
  return { rc: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }
}

function main() {
  const base = mkdtempSync(join(tmpdir(), 'c563-'))
  try {
    const home = join(base, 'home')
    const oldBv = join(home, 'bili-watch', 'BV1a2b3c4d5e')
    mkdirSync(oldBv, { recursive: true })
    writeFileSync(join(oldBv, 'data.txt'), 'ORIGINAL-USER-DATA', 'utf8')
    const oldFrames = join(home, 'bili-watch', 'frames')
    mkdirSync(oldFrames, { recursive: true })
    writeFileSync(join(oldFrames, 'keep.txt'), 'KEEP-ME', 'utf8')
    const r = child(home)
    let json = null
    try { json = JSON.parse(r.out) } catch {}
    process.stdout.write('C563_JSON=' + JSON.stringify({ rc: r.rc, err: r.err, json }) + '\n')
  } finally { rmSync(base, { recursive: true, force: true }) }
}

if (process.argv[2] === '--run') main()
else main()
