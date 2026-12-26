import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fileIdentity, recordBoundArtifacts, writeManifest } from '../../lib/frames.mjs'
import { writeGenAsr, writeGenFrame } from './gen-clean-sample.mjs'
import { fakeCtx } from './fake-ctx.mjs'

// 进程内计量实际返回给 Node 的正文，不把 stat/readdir、OS 缓存命中或磁盘 I/O 量混入。
function observeReads(fs, path, root) {
  const original = Object.fromEntries(['openSync', 'closeSync', 'readSync', 'readFileSync'].map((name) => [name, fs[name]]))
  const opened = new Map()
  const rows = new Map()
  let readingFile = false
  const account = (file, bytes) => {
    if (typeof file !== 'string') return
    const relative = path.relative(root, file).replaceAll(path.sep, '/')
    if (!relative || relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) return
    const row = rows.get(relative) || { bytes: 0, reads: 0 }
    row.bytes += bytes
    row.reads++
    rows.set(relative, row)
  }
  fs.openSync = function (file, ...args) {
    const fd = original.openSync(file, ...args)
    opened.set(fd, file)
    return fd
  }
  fs.closeSync = function (fd) {
    opened.delete(fd)
    return original.closeSync(fd)
  }
  fs.readSync = function (fd, ...args) {
    const n = original.readSync(fd, ...args)
    if (!readingFile && n > 0) account(opened.get(fd), n)
    return n
  }
  fs.readFileSync = function (file, ...args) {
    readingFile = true
    try {
      const data = original.readFileSync(file, ...args)
      account(typeof file === 'number' ? opened.get(file) : file, Buffer.isBuffer(data) ? data.length : Buffer.byteLength(data))
      return data
    } finally { readingFile = false }
  }
  const snapshot = () => ({ files: rows.size, bytes: [...rows.values()].reduce((n, row) => n + row.bytes, 0), paths: Object.fromEntries(rows) })
  return { reset: () => rows.clear(), snapshot, restore: () => Object.assign(fs, original) }
}

function remainingEntries(dir) {
  try { return fs.readdirSync(dir) } catch (e) { if (e.code === 'ENOENT') return []; throw e }
}
const tmpRoot = fs.realpathSync(os.tmpdir())
const tmp = fs.mkdtempSync(path.join(tmpRoot, 'c716-reads-'))
const home = path.join(tmp, 'home')
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = path.join(tmp, 'deps')
delete process.env.BILI_WATCH_CACHE
const put = (dir, leaf, text) => {
  const file = path.join(dir, leaf)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}
const media = (dir, leaf, mb) => {
  const file = put(dir, leaf, 'media')
  fs.truncateSync(file, mb * 1048576)
  return file
}

try {
  const plugin = await import('../../index.js')
  const config = plugin.depsPathSnapshot().cacheCfg
  put(path.dirname(config), path.basename(config), JSON.stringify({ autoClean: false, deleteMode: 'permanent' }))
  let route
  const recycleProbe = {
    capacityMB: () => 0,
    recycle(file) {
      if (file.endsWith('.jpg')) return { ok: false, why: 'C716 模拟依赖帧未移出' }
      fs.unlinkSync(file)
      return { ok: true }
    },
  }
  plugin.apply(fakeCtx({ base: {
    biliWatchRecycleProbe: recycleProbe, effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } }))
  const root = fs.realpathSync((await import('../../lib/cache-path.mjs')).cacheDir())
  assert.ok(path.relative(tmp, root).startsWith('home' + path.sep))

  for (const [tag, mb] of [['gen-c716a', 16], ['gen-c716b', 32]]) {
    const u = path.join(root, '_tasks', tag)
    writeGenAsr(u)
    writeGenFrame(u, 2)
    writeGenFrame(u, 5)
    media(u, 'source/r1-abcd-qwerty/video.mp4', mb)
  }
  const makeBv = (bv, step) => {
    const dir = path.join(root, bv, 'frames/p1', `${step}s`)
    const leaf = `${bv}-01.jpg`
    const frame = put(dir, leaf, 'JPEG')
    recordBoundArtifacts(dir, [{ name: leaf, ...fileIdentity(frame) }])
    writeManifest(dir, { ok: true, bv, p: 1, step, scene: false, frames: 1, files: [leaf] })
    return frame
  }
  const bv = 'BV1zz411c716'
  const bvFrame = makeBv(bv, 2)
  makeBv(bv, 5)
  const bvSource = media(root, `${bv}/frames/p1/source.mp4`, 16)
  media(root, `${bv}/frames/p2/source.mp4`, 12)
  const otherBv = 'BV1zz411c717'
  makeBv(otherBv, 2)
  media(root, `${otherBv}/frames/p1/source.mp4`, 32)

  async function post(routePath, body) {
    const req = new EventEmitter()
    Object.assign(req, { method: 'POST', url: '/api/bili-watch/cache/' + routePath,
      headers: { host: '127.0.0.1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (raw) => { reply = JSON.parse(raw) } })
    setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await handling
    assert.ok(reply, routePath)
    return reply
  }

  const observer = observeReads(fs, path, root)
  syncBuiltinESMExports()
  const measurements = {}
  const measure = async (key, work) => {
    observer.reset()
    const start = performance.now()
    const result = await work()
    measurements[key] = { ...observer.snapshot(), ms: Math.round(performance.now() - start) }
    return result
  }
  try {
    const summary = await measure('panelSummary', () => post('preview?summary=1', {}))
    assert.ok(summary.data.breakdown && !summary.data.previewId && !summary.data.tokens)
    await measure('fullPreview', () => post('preview', {}))
    for (const family of ['gen', 'bv']) {
      const pv = await measure(`${family}PanelPreview`, () => post(`${family}/preview`, { deleteMode: 'permanent' }))
      const prefix = family === 'gen' ? '_tasks/gen-c716a/frames/' : `${bv}/frames/p1/`
      const selected = pv.data.entries.find(({ name }) => name === prefix + '2s')
      assert.equal(selected.files, 3)
      const result = await measure(`${family}PanelApply`, () => post(`${family}/clear`, {
        confirmed: true, deleteMode: 'permanent', tokens: [`${selected.name}|${selected.fp}`],
      }))
      assert.equal(result.data.removed, 3)
      assert.ok(selected.members.every((file) => !fs.existsSync(path.join(root, file.name))))
    }
  } finally { observer.restore(); syncBuiltinESMExports() }

  // 单位重建后，起真实 CLI 进程。preload 只在夹具临时目录，执行器和参数解析均为生产入口。
  writeGenFrame(path.join(root, '_tasks/gen-c716a'), 2)
  makeBv(bv, 2)
  const preload = put(tmp, 'observe.mjs', `import fs from 'node:fs'; import path from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    const observer = (${observeReads.toString()})(fs, path, process.env.C716_ROOT);
    syncBuiltinESMExports();
    process.on('exit', () => fs.writeFileSync(process.env.C716_METRICS, JSON.stringify(observer.snapshot())));`)
  const cli = fileURLToPath(new URL('../look.mjs', import.meta.url))
  for (const [key, scope, dry] of [['genCliPreview', 'gen-c716a/frames/2s', true],
    ['bvCliPreview', `${bv}/frames/p1/2s`, true], ['genCliUnitPreview', 'gen-c716a', true],
    ['bvCliPartPreview', `${bv}/frames/p1`, true], ['ordinaryCliPreview', null, true], ['genCliApply', 'gen-c716a/frames/2s', false],
    ['bvCliApply', `${bv}/frames/p1/2s`, false]]) {
    const file = path.join(tmp, `${key}.json`)
    const start = performance.now()
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, cli, 'clean', '--permanent',
      ...(scope ? ['--scope', scope] : []), ...(dry ? ['--dry-run'] : [])],
      { encoding: 'utf8', timeout: 15_000, env: { ...process.env, BILI_WATCH_CACHE: root, C716_ROOT: root, C716_METRICS: file } })
    assert.equal(result.status, 0, result.stderr + result.stdout)
    assert.match(result.stdout, scope?.endsWith('/2s') ? /3 个文件/ : /个文件/)
    measurements[key] = { ...JSON.parse(fs.readFileSync(file, 'utf8')), ms: Math.round(performance.now() - start) }
  }

  for (const batch of [`${bv}/frames/p1/2s`, '_tasks/gen-c716a/frames/2s']) {
    assert.deepEqual(remainingEntries(path.join(root, batch)), [])
  }
  assert.ok(fs.existsSync(bvSource))
  const single = put(root, 'root-confirm-sample.dat', 'selection')
  const fullPreview = (await post('preview', {})).data
  const token = fullPreview.tokens.find((item) => item.startsWith('root-confirm-sample.dat|'))
  assert.ok(token)
  // 用隔离的只选一个 top-level token 请求观察全清确认是否仍重读其余范围。
  const fullObserver = observeReads(fs, path, root)
  syncBuiltinESMExports()
  try {
    const start = performance.now()
    const result = await post('clear', { all: true, confirmed: true, tokens: [token], previewId: fullPreview.previewId })
    measurements.fullConfirmOneToken = { ...fullObserver.snapshot(), ms: Math.round(performance.now() - start) }
    assert.equal(result.data.removed, 1)
    assert.ok(!fs.existsSync(single) && fs.existsSync(bvSource))
  } finally { fullObserver.restore(); syncBuiltinESMExports() }
  // 单独运行共享源诊断样本。真实系统回收站不参与。
  let sourceFailure = null
  if (process.argv.includes('--probe-source-failure')) {
    makeBv(bv, 2)
    const preview = (await post('bv/preview', { deleteMode: 'recycle' })).data
    const entry = preview.entries.find(({ name }) => name === `${bv}/frames/p1`)
    const source = preview.sources.find(({ name }) => name === `${bv}/frames/p1/source.mp4`)
    assert.ok(entry && source)
    const applied = await post('bv/clear', { confirmed: true, deleteMode: 'recycle', tokens: [`${entry.name}|${entry.fp}`], sourceTokens: [source.token] })
    sourceFailure = { sourceKept: fs.existsSync(bvSource), frameKept: fs.existsSync(bvFrame),
      failed: applied.data.failed.length, sourceWasPlanned: applied.data.sourceReport.some((item) => item.canDelete) }
  }
  console.log('C716_JSON=' + JSON.stringify({ measurements, sourceFailure }))
} finally {
  if (path.dirname(tmp) === tmpRoot && path.basename(tmp).startsWith('c716-reads-')) fs.rmSync(tmp, { recursive: true, force: true })
}
