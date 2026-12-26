// Run with node tools/fixtures/local-json-out-probe.mjs [path-to-ffmpeg].
// Uses a generated video, isolated plugin state, and the real CLI.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isWin } from '../../lib/platform.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const look = fileURLToPath(new URL('../look.mjs', import.meta.url))
const ffmpeg = process.argv[2] || 'ffmpeg'
const tmp = mkdtempSync(join(tmpdir(), 'bw-local-json-out-'))

try {
  const home = join(tmp, 'home')
  const cache = join(tmp, SPECIAL_ROOT_NAME)
  const deps = join(tmp, 'deps')
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: tmp,
    TMP: tmp,
    HOME: home,
    USERPROFILE: home,
    DSH_HOME: home,
    BILI_WATCH_DEPS: deps,
    BILI_WATCH_CACHE: cache,
  }
  mkdirSync(cache, { recursive: true })
  mkdirSync(deps, { recursive: true })
  const run = (bin, args) => {
    const result = spawnSync(bin, args, { cwd: tmp, env, encoding: 'utf8', timeout: 20000 })
    if (result.error) throw result.error
    return result
  }
  const call = (...args) => run(process.execPath, [look, ...args])
  const source = join(tmp, 'input.mp4')
  const video = run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=64x64:r=5:d=3',
    '-c:v', 'mpeg4', source])
  assert.equal(video.status, 0, video.stderr)
  const local = (target) => call('local', source, '--format', 'json', '--frames', '--step', '1',
    '--ffmpeg', ffmpeg, '--out', target)
  const assertBlocked = (target) => {
    const result = local(target)
    assert.equal(result.status, 1, result.stderr)
    const failure = JSON.parse(result.stdout)
    assert.equal(failure.ok, false)
    assert.match(failure.why, /缓存根内/)
  }

  const inside = join(cache, 'new', 'result.json')
  assertBlocked(inside)
  assert.equal(existsSync(dirname(inside)), false)
  const old = join(cache, 'old-export.json')
  writeFileSync(old, 'old export')
  assertBlocked(old)
  assert.equal(readFileSync(old, 'utf8'), 'old export')

  const alias = join(tmp, 'alias-to-cache')
  symlinkSync(cache, alias, isWin() ? 'junction' : 'dir')
  assertBlocked(join(alias, 'alias-result.json'))
  assert.equal(existsSync(join(cache, 'alias-result.json')), false)

  const relativeOut = join(`${SPECIAL_ROOT_NAME}-exports`, 'result.json')
  const outside = join(tmp, relativeOut)
  const exported = local(relativeOut)
  assert.equal(exported.status, 0, exported.stderr)
  assert.equal(exported.stdout, '')
  assert.ok(exported.stderr.includes(`✓ 已写入 ${outside}`), exported.stderr)
  const body = readFileSync(outside, 'utf8')
  const result = JSON.parse(body)
  assert.equal(result.source, 'local')
  assert.equal(result.file.path, source)
  assert.ok(result.frames.count > 0)
  assert.ok(existsSync(result.frames.dir))

  const cleared = call('clean', '--all', '--permanent')
  assert.equal(cleared.status, 0, cleared.stderr)
  assert.equal(existsSync(result.frames.dir), false)
  assert.equal(existsSync(old), false)
  assert.equal(readFileSync(outside, 'utf8'), body)
  console.log('PASS: in-cache rejection, aliased rejection, external JSON export, and isolated full clear')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
