import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { fileIdentity, ledgerFilesOf, readManifest, sourceMp4, tagDir } from '../../lib/frames.mjs'
import { SOURCE_CLEAR_LOCK_PURPOSE, readLock } from '../../lib/locks.mjs'
import { fakeCtx } from './fake-ctx.mjs'

const tmpBase = fs.realpathSync(os.tmpdir())
const tmp = fs.mkdtempSync(path.join(tmpBase, 'bw-c724-'))
const ffmpeg = process.env.BILI_WATCH_FFMPEG || 'ffmpeg'
const media = path.join(tmp, 'sample.mp4')
const children = new Map()
const out = {}
let worker

try {
  Object.assign(process.env, { DSH_HOME: path.join(tmp, 'home'), BILI_WATCH_DEPS: path.join(tmp, 'deps') })
  for (const key of ['BILI_WATCH_CACHE', 'BILI_WATCH_OUT', 'BILI_WATCH_PROJ']) delete process.env[key]
  fs.mkdirSync(process.env.BILI_WATCH_DEPS)
  const plugin = await import('../../index.js')
  const config = plugin.depsPathSnapshot().cacheCfg
  assert.equal(path.dirname(config), process.env.BILI_WATCH_DEPS)
  fs.writeFileSync(config, JSON.stringify({ autoClean: false, deleteMode: 'permanent' }))
  let route
  plugin.apply(fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } }))
  const { cacheDir } = await import('../../lib/cache-path.mjs')
  const root = fs.realpathSync(cacheDir())
  assert.ok(path.relative(tmp, root).startsWith('home' + path.sep))
  const rel = (file) => path.relative(root, file).replaceAll(path.sep, '/')
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=10',
    '-t', '8', '-c:v', 'mpeg4', '-q:v', '5', media], { timeout: 15000 })
  const clip = fileIdentity(media)
  worker = new Worker(new URL('./c549-mock-server.mjs', import.meta.url))
  const [{ port, bv }] = await once(worker, 'message', { signal: AbortSignal.timeout(10000) })
  const unit = path.join(root, bv)
  const workerUrl = new URL('./bili-mock-preload.mjs', import.meta.url).href
  const seam = new URL('./c724-source-handoff-preload.mjs', import.meta.url).href
  const look = fileURLToPath(new URL('../look.mjs', import.meta.url))
  const sleep = new Int32Array(new SharedArrayBuffer(4))
  let sequence = 0
  const start = (sample, command, { step = 3, phase = '', fresh = false, exportDir } = {}) => {
    const marker = path.join(tmp, String(++sequence))
    const log = marker + '.jsonl'
    const trace = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').slice(0, -1).map(JSON.parse) : []
    const child = spawn(process.execPath, ['--import', workerUrl, '--import', seam, look, command, bv,
      '--p', String(sample.page), '--ffmpeg', ffmpeg, ...(command === 'frames' ? ['--step', String(step)] : []),
      ...(fresh ? ['--fresh'] : []), ...(exportDir ? ['--out', exportDir] : [])], {
      timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, BILI_WATCH_CACHE: root, BW_MOCK_PORT: String(port),
        C724_SOURCE: sample.source, C724_MEDIA: media, C724_LOG: log, C724_MARK: marker, C724_PHASE: phase },
    })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk })
    const done = new Promise((resolve) => {
      child.once('close', (code) => resolve({ code, output, trace: trace() }))
      child.once('error', (error) => resolve({ error: error.message }))
    })
    children.set(child, done)
    void done.then(() => children.delete(child))
    return { pid: child.pid, marker, trace, done }
  }
  const finished = async (run) => {
    const result = await run.done
    assert.equal(result.code, 0, result.output || result.error)
    return result.trace
  }
  const until = (condition, label) => {
    const deadline = Date.now() + 10000
    while (!condition()) {
      assert.ok(Date.now() < deadline, '没有到达同步点：' + label)
      Atomics.wait(sleep, 0, 0, 15)
    }
  }
  const wait = (run, phase) => {
    until(() => fs.existsSync(run.marker), phase)
    assert.deepEqual(JSON.parse(fs.readFileSync(run.marker, 'utf8')), { pid: run.pid, phase })
  }
  const resume = (run) => fs.writeFileSync(run.marker + '.resume', 'continue')
  const frames = (dir) => {
    const names = readManifest(dir).files.toSorted()
    assert.deepEqual(names, fs.readdirSync(dir).filter((name) => name.endsWith('.jpg')).toSorted())
    assert.deepEqual(names, [...ledgerFilesOf(dir).shaVerified].toSorted())
    assert.equal(readLock(path.join(dir, '.lock')), null)
    return names
  }
  const setup = async (page) => {
    const source = sourceMp4(unit, page)
    const dir = tagDir(unit, page, '2s')
    const sample = { page, source, dir, lock: path.join(path.dirname(source), '.source.lock') }
    fs.mkdirSync(path.dirname(source), { recursive: true })
    fs.copyFileSync(media, source)
    const trace = await finished(start(sample, 'frames', { step: 2 }))
    assert.equal(trace.filter((row) => row.event === 'source-decode' && row.exists && !row.sourceLockExists).length, 1)
    assert.ok(!trace.some((row) => row.path === '/video.bin'))
    const members = [...frames(dir), 'meta.json', 'manifest.json'].map((name) => path.join(dir, name))
    sample.files = new Map(members.map((file) => [file, fs.statSync(file).size]))
    return sample
  }
  const post = async (suffix, body) => {
    const req = new EventEmitter()
    Object.assign(req, { method: 'POST', url: '/api/bili-watch/cache/bv/' + suffix,
      headers: { host: '127.0.0.1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (raw) => { reply = JSON.parse(raw) } })
    setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await handling
    return reply
  }
  const selection = async (sample, part = false) => {
    const preview = await post('preview', { deleteMode: 'permanent' })
    assert.equal(preview.ok, true)
    const name = rel(part ? path.dirname(sample.source) : sample.dir)
    const token = preview.data.tokens.find((value) => value.split('|')[0] === name)
    const source = preview.data.sources.find((entry) => entry.name === rel(sample.source))
    assert.ok(token && source)
    return { confirmed: true, deleteMode: 'permanent', tokens: [token], sourceTokens: [source.token] }
  }
  const totals = (reply, files) => {
    const bytes = [...files.values()].reduce((sum, size) => sum + size, 0)
    const { data } = reply
    assert.deepEqual(data.removedPaths.toSorted(), [...files.keys()].map(rel).toSorted())
    assert.deepEqual([data.removed, data.bytes, data.receipt.directFiles, data.receipt.bytes], [files.size, bytes, files.size, bytes])
    assert.ok([...files.keys()].every((file) => !fs.existsSync(file)))
    return { files: files.size, bytes }
  }

  const control = await setup(1)
  const controlTrace = await finished(start(control, 'peek'))
  assert.ok(controlTrace.some((row) => row.path === '/x/player/videoshot'))
  assert.ok(!controlTrace.some((row) => row.path === '/x/player/playurl' || row.path === '/video.bin'))
  assert.equal(controlTrace.filter((row) => row.event === 'source-decode' && row.exists && !row.sourceLockExists).length, 5)
  assert.equal(frames(tagDir(unit, 1, 'peek')).length, 5)
  out.fastReuse = true

  out.cleanerFirst = {}
  for (const [page, command] of [[2, 'peek'], [3, 'frames']]) {
    const sample = await setup(page)
    const confirm = await selection(sample)
    const remove = fs.rmSync
    let reader, hookError, reply, waited
    try {
      fs.rmSync = (file, ...args) => {
        if (file !== sample.source) return remove(file, ...args)
        try {
          assert.equal(readLock(sample.lock)?.pid, process.pid)
          assert.equal(readLock(sample.lock)?.purpose, SOURCE_CLEAR_LOCK_PURPOSE)
          reader = start(sample, command, { phase: 'contend' })
          wait(reader, 'contend')
          const attempts = () => reader.trace().filter((row) => row.event === 'source-contended').length
          if (command === 'peek') until(() => attempts() >= 5, 'peek 等待超过普通抢锁次数')
          waited = attempts()
          assert.ok(!reader.trace().some((row) => row.event === 'source-decode' || row.path === '/video.bin'))
          return remove(file, ...args)
        } catch (error) {
          hookError = error
          throw error
        }
      }
      syncBuiltinESMExports()
      reply = await post('clear', confirm)
      if (hookError) throw hookError
      assert.ok(reader && reply.ok)
      assert.equal(reply.data.sourceReport[0].removed, true)
      const removed = totals(reply, new Map([...sample.files, [sample.source, clip.bytes]]))
      out.cleanerFirst[command] = { ...removed, waited }
    } finally {
      fs.rmSync = remove
      syncBuiltinESMExports()
      if (reader) resume(reader)
    }
    const trace = await finished(reader)
    assert.equal(trace.filter((row) => row.path === '/video.bin').length, 1)
    assert.deepEqual(fileIdentity(sample.source), clip)
    assert.equal(readLock(sample.lock), null)
    const count = frames(tagDir(unit, page, command === 'peek' ? 'peek' : '3s')).length
    assert.ok(command === 'peek' ? count === 5 : count > 0)
    out.cleanerFirst[command].frames = count
  }

  out.readerFirst = {}
  for (const [page, phase] of [[4, 'decode'], [5, 'download']]) {
    const sample = await setup(page)
    const confirm = await selection(sample)
    const write = fs.writeFileSync
    const readers = []
    try {
      fs.writeFileSync = (file, ...args) => {
        if (file === sample.lock && args.at(-1)?.flag === 'wx' && !readers.length) {
          if (phase === 'decode') {
            for (const command of ['peek', 'frames']) {
              const child = start(sample, command, { phase })
              readers.push(child)
              wait(child, phase)
              const batch = tagDir(unit, page, command === 'peek' ? 'peek' : '3s')
              assert.equal(readLock(path.join(batch, '.lock'))?.pid, child.pid)
              assert.equal(readLock(sample.lock), null)
            }
          } else {
            const downloader = start(sample, 'frames', { phase, fresh: true })
            readers.push(downloader)
            wait(downloader, phase)
            assert.equal(readLock(sample.lock)?.pid, downloader.pid)
          }
        }
        return write(file, ...args)
      }
      syncBuiltinESMExports()
      const reply = await post('clear', confirm)
      assert.ok(reply.ok && readers.length > 0, JSON.stringify(reply))
      const [report] = reply.data.sourceReport
      assert.deepEqual([report.canDelete, report.removed, report.reason], [true, false, 'lock'])
      assert.ok(reply.data.receipt.retained.some(({ kind, name }) => kind === 'locked' && name === rel(sample.source)))
      assert.deepEqual(fileIdentity(sample.source), clip)
      out.readerFirst[phase] = { ...totals(reply, sample.files), readers: readers.length, sourceReason: report.reason }
    } finally {
      fs.writeFileSync = write
      syncBuiltinESMExports()
      for (const child of readers) resume(child)
    }
    for (const child of readers) await finished(child)
    assert.equal(readLock(sample.lock), null)
    if (phase === 'decode') assert.equal(frames(tagDir(unit, page, 'peek')).length, 5)
    assert.ok(frames(tagDir(unit, page, '3s')).length > 0)
  }

  const failure = await setup(6)
  const confirm = await selection(failure)
  const realRemove = fs.rmSync
  try {
    fs.rmSync = (file, ...args) => {
      if (file !== failure.source) return realRemove(file, ...args)
      assert.equal(readLock(failure.lock)?.pid, process.pid)
      throw Object.assign(new Error('C724 模拟源直删失败'), { code: 'EBUSY' })
    }
    syncBuiltinESMExports()
    const first = await post('clear', confirm)
    assert.equal(first.ok, false)
    assert.equal(first.data.sourceReport[0].reason, 'failed')
    assert.deepEqual(first.data.receipt.failed.map(({ name }) => name), [rel(failure.source)])
    totals(first, failure.files)
    assert.deepEqual(fileIdentity(failure.source), clip)
  } finally {
    fs.rmSync = realRemove
    syncBuiltinESMExports()
  }
  assert.equal(readLock(failure.lock), null)
  const retry = await post('clear', await selection(failure, true))
  assert.equal(retry.ok, true)
  assert.equal(retry.data.sourceReport[0].removed, true)
  out.retry = totals(retry, new Map([[failure.source, clip.bytes]]))
  assert.equal(readLock(failure.lock), null)

  const external = { page: 7, source: sourceMp4(unit, 7) }
  const exportDir = path.join(tmp, 'export')
  const externalTrace = await finished(start(external, 'frames', { exportDir }))
  assert.ok(externalTrace.some((row) => row.path === '/video.bin'))
  assert.ok(!fs.existsSync(external.source))
  assert.ok(fs.readdirSync(exportDir).some((name) => name.endsWith('.jpg')))
  out.external = true
  out.verdict = 'C724_OK'
} catch (error) {
  out.fatal = String(error?.stack || error)
  process.exitCode = 1
} finally {
  for (const child of children.keys()) child.kill()
  await Promise.all(children.values())
  if (worker) await worker.terminate()
  try {
    const resolved = fs.realpathSync(tmp)
    if (resolved === tmp && path.dirname(resolved) === tmpBase && path.basename(resolved).startsWith('bw-c724-')) {
      fs.rmSync(resolved, { recursive: true, force: true })
    }
  } catch {}
  console.log('C724_JSON=' + JSON.stringify(out))
}
