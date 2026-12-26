// Run with an existing scratch directory under _临时 as the sole argument.
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../../scripts/fetch-deps.mjs', import.meta.url))
const ZIP = 'bili-watch-ffmpeg.zip'
const UNPACK = 'bili-watch-ffmpeg-bin'

if (process.env.O24_PROBE_MODE) {
  stubInstaller()
} else {
  runCases()
}

function stubInstaller() {
  const { O24_PROBE_MODE: mode, O24_PROBE_PLATFORM: platform, O24_PROBE_RM_FAIL: rmFail } = process.env
  const tmp = process.env.TMP
  process.env.SystemRoot = process.env.O24_PROBE_SYSTEM
  if (platform !== process.platform) Object.defineProperty(process, 'platform', { value: platform })
  const suffix = platform === 'win32' ? '.exe' : ''
  const copyFileSync = fs.copyFileSync
  fs.copyFileSync = (source, dest) => {
    if (mode === 'archive-copy-fail' && source.endsWith('.part')) throw new Error('simulated archive copy failure')
    if (mode === 'binary-copy-fail' && basename(dest) === `ffmpeg${suffix}`) throw new Error('simulated binary copy failure')
    return copyFileSync(source, dest)
  }
  const rmSync = fs.rmSync
  fs.rmSync = (file, options) => {
    const matches = basename(file) === rmFail || (rmFail === 'linux-scratch' && /^bili-watch-ffmpeg-\d+-/.test(basename(file)))
    if (dirname(file) === tmp && fs.existsSync(file) && matches) {
      throw new Error('simulated cleanup EPERM')
    }
    return rmSync(file, options)
  }

  const result = (status, stdout = '', stderr = '') => ({ status, stdout, stderr })
  cp.spawnSync = (cmd, args, options) => {
    const bin = basename(cmd)
    if (bin === `curl${suffix}`) {
      const out = args[args.indexOf('-o') + 1]
      assert.ok(out.startsWith(tmp + sep))
      fs.appendFileSync(join(process.cwd(), 'downloads'), 'curl\n')
      fs.writeFileSync(out, 'archive sample')
      return result(mode === 'download-fail' ? 7 : 0)
    }
    if (bin === `tar${suffix}`) {
      if (args[0] === '-tJf') {
        return mode === 'list-fail' ? result(1) : result(0, 'pkg/ffmpeg\npkg/ffprobe\n')
      }
      assert.ok(['-xf', '-xJf'].includes(args[0]))
      const out = args[args.indexOf('-C') + 1]
      assert.ok(out.startsWith(tmp + sep))
      fs.writeFileSync(join(out, 'partial.tmp'), 'partial extraction')
      if (mode === 'tar-fail') {
        if (Array.isArray(options.stdio)) fs.writeSync(options.stdio[2], 'simulated tar failure\n')
        return result(2)
      }
      if (mode !== 'missing') {
        fs.writeFileSync(join(out, `ffmpeg${suffix}`), mode === 'bad-version' ? 'bad' : 'good')
        fs.writeFileSync(join(out, `ffprobe${suffix}`), 'probe')
      }
      return result(0)
    }
    assert.equal(bin, `ffmpeg${suffix}`, 'unexpected subprocess')
    assert.deepEqual(args, ['-version'])
    assert.equal(dirname(cmd), process.env.BILI_WATCH_DEPS)
    return result(fs.readFileSync(cmd, 'utf8') === 'good' ? 0 : 1, 'ffmpeg version test')
  }
  syncBuiltinESMExports()
}

function runCases() {
  const base = fs.realpathSync(resolve(process.argv[2] || '.'))
  assert.ok(base.split(sep).includes('_临时'), 'provide an existing directory under _临时')
  const run = fs.mkdtempSync(join(base, 'o24-ffmpeg-'))
  function scenario(platform, name) {
    const root = join(run, `${platform}-${name}`)
    const [tmp, deps, home, cache, system] = ['tmp', 'deps', 'home', 'cache', 'system'].map((p) => join(root, p))
    for (const dir of [tmp, deps, home, cache, join(system, 'System32')]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(join(system, 'System32', 'tar.exe'), '')
    const calls = join(root, 'downloads')
    let expectedDownloads = 0
    return (mode, status, { downloads = 1, error, rmFail = '', remaining = [] } = {}) => {
      const result = cp.spawnSync(process.execPath, [
        '--import', import.meta.url, SCRIPT, 'ffmpeg', '--mirror', 'global', '--no-proxy',
      ], {
        cwd: root,
        env: {
          SystemRoot: process.env.SystemRoot, TEMP: tmp, TMP: tmp, TMPDIR: tmp, HOME: home, USERPROFILE: home,
          DSH_HOME: home, BILI_WATCH_CACHE: cache, BILI_WATCH_DEPS: deps,
          BILI_WATCH_FFMPEG_URL: 'https://mirror.invalid/ffmpeg.tar.xz',
          O24_PROBE_MODE: mode, O24_PROBE_PLATFORM: platform, O24_PROBE_RM_FAIL: rmFail, O24_PROBE_SYSTEM: system,
        },
        encoding: 'utf8',
        timeout: 15000,
      })
      assert.ifError(result.error)
      const label = `${platform}/${name}/${mode}`
      assert.equal(result.status, status, `${label}\n${result.stdout}\n${result.stderr}`)
      if (error) assert.match(result.stderr, error, label)
      if (rmFail) assert.match(result.stderr, /清理 ffmpeg 临时物失败.*simulated cleanup EPERM/, label)
      expectedDownloads += downloads
      const actualDownloads = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').length : 0
      assert.equal(actualDownloads, expectedDownloads, label)
      const entries = fs.readdirSync(tmp).map((name) => /^bili-watch-ffmpeg-\d+-/.test(name) ? 'linux-scratch' : name)
      assert.deepEqual(entries.sort(), [...remaining].sort(), label)
      assert.ok(!fs.existsSync(join(deps, '.download-part.json')), label)
      console.log(`PASS ${label}`)
    }
  }

  for (const platform of ['win32', 'linux']) {
    const install = scenario(platform, 'retry')
    install('bad-version', 1, { error: /ffmpeg -version 跑不起来/ })
    install('bad-version', 1, { error: /ffmpeg -version 跑不起来/ })
    install('good', 0)
    install('good', 0, { downloads: 0 })
    scenario(platform, 'download')('download-fail', 1, { error: /下载失败/ })
    scenario(platform, 'archive-copy')('archive-copy-fail', 1, { error: /simulated archive copy failure/ })
    scenario(platform, 'binary-copy')('binary-copy-fail', 1, { error: /simulated binary copy failure/ })
    scenario(platform, 'extract')('tar-fail', 1, { error: /simulated tar failure/ })
    scenario(platform, 'missing')('missing', 1, { error: /解压后没找到 ffmpeg/ })
  }
  scenario('linux', 'listing')('list-fail', 1, { error: /归档校验失败/ })
  scenario('linux', 'cleanup-failure')('tar-fail', 1, {
    error: /simulated tar failure/, rmFail: 'linux-scratch', remaining: ['linux-scratch'],
  })
  scenario('win32', 'unpack-cleanup')('tar-fail', 1, {
    error: /simulated tar failure/, rmFail: UNPACK, remaining: [UNPACK],
  })
  scenario('win32', 'zip-cleanup')('missing', 1, {
    error: /解压后没找到 ffmpeg/, rmFail: ZIP, remaining: [ZIP],
  })
  scenario('win32', 'cleanup-warning')('good', 0, { rmFail: UNPACK, remaining: [UNPACK] })
  console.log(`O24 samples: ${run}`)
}
