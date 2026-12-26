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
import { readLock } from '../../lib/locks.mjs'
import { fakeCtx } from './fake-ctx.mjs'

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bw-c726-'))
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
  const cfg = plugin.depsPathSnapshot().cacheCfg
  assert.equal(path.dirname(cfg), process.env.BILI_WATCH_DEPS)
  fs.writeFileSync(cfg, JSON.stringify({ autoClean: false, deleteMode: 'permanent' }))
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
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=10',
    '-t', '6', '-c:v', 'mpeg4', '-q:v', '5', media], { timeout: 15_000 })
  worker = new Worker(new URL('./c549-mock-server.mjs', import.meta.url))
  const [{ port, bv }] = await once(worker, 'message', { signal: AbortSignal.timeout(10_000) })
  const unit = path.join(root, bv)
  const source = sourceMp4(unit, 1)
  const batch = tagDir(unit, 1, '2s')
  const lock = path.join(batch, '.lock')
  const sourceLock = path.join(path.dirname(source), '.source.lock')
  const foreign = path.join(root, 'private.txt')
  fs.writeFileSync(foreign, 'user file')

  const sleep = new Int32Array(new SharedArrayBuffer(4))
  let sequence = 0
  const start = (phase = '', { fresh = false, step = 2 } = {}) => {
    const target = tagDir(unit, 1, step + 's')
    const marker = path.join(tmp, 'marker-' + ++sequence)
    const child = spawn(process.execPath, ['--import', new URL('./bili-mock-preload.mjs', import.meta.url).href,
      '--import', new URL('./c724-source-handoff-preload.mjs', import.meta.url).href,
      '--import', new URL('./c726-normal-clear-preload.mjs', import.meta.url).href,
      fileURLToPath(new URL('../look.mjs', import.meta.url)), 'frames', bv, '--step', String(step),
      '--ffmpeg', ffmpeg, ...(fresh ? ['--fresh'] : [])], {
      timeout: 25_000, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, BILI_WATCH_CACHE: root, BW_MOCK_PORT: String(port), C724_SOURCE: source,
        C724_MEDIA: media, C724_LOG: marker + '.jsonl', C724_PHASE: '', C726_BATCH: target,
        C726_MARKER: marker, C726_PHASE: phase },
    })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk })
    const done = new Promise((resolve) => {
      child.once('close', (code) => resolve({ code, output }))
      child.once('error', (err) => resolve({ error: err.message }))
    })
    children.set(child, done)
    void done.then(() => children.delete(child))
    return {
      pid: child.pid, done,
      wait() {
        const deadline = Date.now() + 8_000
        while (!fs.existsSync(marker)) {
          assert.ok(Date.now() < deadline, 'CLI did not reach ' + phase)
          Atomics.wait(sleep, 0, 0, 10)
        }
        assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), { pid: child.pid, phase })
      },
      resume() { fs.writeFileSync(marker + '.resume', '') },
    }
  }
  async function clear() {
    const req = new EventEmitter()
    Object.assign(req, { method: 'POST', url: '/api/bili-watch/cache/clear',
      headers: { host: '127.0.0.1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (raw) => { reply = JSON.parse(raw) } })
    setImmediate(() => { req.emit('data', '{}'); req.emit('end') })
    await handling
    assert.ok(reply)
    return reply
  }
  function assertProduced(result, dir = batch) {
    assert.equal(result.code, 0, result.output || result.error)
    const names = readManifest(dir)?.files
    assert.ok(names?.length, result.output)
    assert.match(result.output, new RegExp('帧: ' + names.length + ' 张'))
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.jpg')).sort(), names.toSorted())
    assert.deepEqual([...ledgerFilesOf(dir).shaVerified].sort(), names.toSorted())
    assert.equal(readLock(path.join(dir, '.lock')), null)
    return names.length
  }
  function snapshot(rootDir) {
    const files = new Map()
    const visit = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name)
        if (entry.isDirectory()) visit(file)
        else if (!entry.name.endsWith('.lock')) files.set(file, fileIdentity(file))
      }
    }
    if (fs.existsSync(rootDir)) visit(rootDir)
    return files
  }
  function assertRemoved(reply, before) {
    // 真实产物包括分 P 元数据。以本次落盘的成员和字节为准。
    assert.ok(before.has(source) && before.has(path.join(path.dirname(source), 'meta.json')))
    assert.ok(before.has(path.join(batch, 'manifest.json')) && before.has(path.join(batch, 'meta.json')))
    assert.equal([...before.keys()].filter((file) => file.endsWith('.jpg')).length, 3)
    const removed = [...before].filter(([file]) => !fs.existsSync(file))
    const bytes = removed.reduce((total, [, version]) => total + version.bytes, 0)
    assert.equal(reply.ok, true, JSON.stringify(reply))
    assert.equal(removed.length, before.size)
    const receipt = reply.data.receipt
    assert.deepEqual([reply.data.removed, reply.data.bytes, receipt.removedFiles, receipt.bytes, receipt.directFiles,
      receipt.removedItems], [removed.length, bytes, removed.length, bytes, removed.length, 1])
    assert.deepEqual(reply.data.direct.toSorted(), removed.map(([file]) => path.basename(file)).sort())
    assert.equal(fs.readFileSync(foreign, 'utf8'), 'user file')
    return { files: removed.length, bytes }
  }

  assert.equal(assertProduced(await start().done), 3)
  // The first cache-root listing from removeOwned is after the panel's lock preflight.
  // Keep the real producer paused after moving its frames into place, before committing the manifest.
  let writer
  let pending
  let busy
  const readdir = fs.readdirSync
  try {
    fs.readdirSync = (dir, ...args) => {
      if (dir === root && !writer && new Error().stack.includes('at removeOwned ')) {
        assert.equal(readLock(lock), null)
        writer = start('manifest', { fresh: true })
        writer.wait()
        assert.equal(readLock(lock)?.pid, writer.pid)
        pending = snapshot(unit)
      }
      return readdir(dir, ...args)
    }
    syncBuiltinESMExports()
    busy = await clear()
  } finally {
    fs.readdirSync = readdir
    syncBuiltinESMExports()
  }
  assert.ok(writer, 'ordinary panel branch not reached')
  const busySnapshot = snapshot(unit)
  const lockSurvived = readLock(lock)?.pid === writer.pid
  const early = lockSurvived ? await clear() : null
  writer.resume()
  const completed = await writer.done
  out.overlap = { removed: busy.data.removed, bytes: busy.data.bytes, pending: pending.size,
    survived: busySnapshot.size, lockSurvived, producerExit: completed.code,
    reportedFrames: Number(completed.output?.match(/帧: (\d+) 张/)?.[1]),
    manifestFrames: readManifest(batch)?.files?.length ?? 0 }
  assert.equal(busy.ok, false, JSON.stringify(out.overlap))
  assert.equal(busy.data.locked, true)
  assert.equal(busy.data.removed, 0)
  assert.equal(busy.data.bytes, 0)
  assert.equal(busy.data.receipt.removedFiles, 0)
  assert.equal(busy.data.receipt.needRepreview, false)
  assert.ok(busy.data.skipped.some(({ name, kind }) => name === bv && kind === 'locked'))
  assert.deepEqual(busySnapshot, pending)
  assert.equal(lockSurvived, true)
  assert.deepEqual([early.ok, early.data.locked, early.data.removed], [false, true, 0])
  assert.equal(assertProduced(completed), 3)
  const committed = snapshot(unit)
  out.retry = assertRemoved(await clear(), committed)

  // Cleaner first: a real producer reaches EEXIST after enumeration, before the first unlink.
  assert.equal(assertProduced(await start().done), 3)
  const beforeClear = snapshot(unit)
  const rm = fs.rmSync
  let waiting
  let cleaned
  try {
    fs.rmSync = (file, ...args) => {
      if (beforeClear.has(file) && !waiting) {
        assert.equal(readLock(lock)?.pid, process.pid)
        assert.equal(readLock(sourceLock)?.pid, process.pid)
        waiting = start('lock-busy', { fresh: true })
        waiting.wait()
      }
      if (beforeClear.has(file)) {
        assert.equal(readLock(lock)?.pid, process.pid)
        assert.equal(readLock(sourceLock)?.pid, process.pid)
      }
      return rm(file, ...args)
    }
    syncBuiltinESMExports()
    cleaned = await clear()
  } finally {
    fs.rmSync = rm
    syncBuiltinESMExports()
  }
  assert.ok(waiting)
  out.cleanerFirst = assertRemoved(cleaned, beforeClear)
  assert.equal(snapshot(unit).size, 0)
  assert.equal(readLock(lock), null)
  assert.equal(readLock(sourceLock), null)
  waiting.resume()
  out.cleanerFirst.writtenAfterRelease = assertProduced(await waiting.done)

  // A new batch can take its own lock after discovery but before the cleaner acquires the P lock.
  // A reader in that batch must also keep the older batch and shared source out of this removal.
  const sibling = tagDir(unit, 1, '3s')
  const write = fs.writeFileSync
  let late
  let lateSnapshot
  let retained
  try {
    fs.writeFileSync = (file, ...args) => {
      if (file === sourceLock && args[1]?.flag === 'wx' && !late) {
        late = start('manifest', { step: 3 })
        late.wait()
        assert.equal(readLock(path.join(sibling, '.lock'))?.pid, late.pid)
        lateSnapshot = snapshot(unit)
      }
      return write(file, ...args)
    }
    syncBuiltinESMExports()
    retained = await clear()
  } finally {
    fs.writeFileSync = write
    syncBuiltinESMExports()
  }
  assert.ok(late)
  assert.equal(retained.ok, false, JSON.stringify(retained))
  assert.equal(retained.data.receipt.removedFiles, 0)
  assert.equal(retained.data.receipt.bytes, 0)
  assert.deepEqual(snapshot(unit), lateSnapshot)
  assert.equal(readLock(lock), null)
  assert.equal(readLock(sourceLock), null)
  late.resume()
  assert.equal(assertProduced(await late.done, sibling), 2)
  out.lateSibling = { retained: lateSnapshot.size, frames: 2 }

  const foreignInUnit = path.join(unit, 'private.txt')
  fs.writeFileSync(foreignInUnit, 'mixed directory')
  const mixed = snapshot(unit)
  assert.equal((await clear()).data.receipt.removedFiles, 0)
  assert.deepEqual(snapshot(unit), mixed)
  assert.equal(fs.readFileSync(foreign, 'utf8'), 'user file')
  out.mixedDirectoryPreserved = true
  out.verdict = 'C726_OK'
} catch (error) {
  out.fatal = String(error?.stack || error)
  process.exitCode = 1
} finally {
  for (const child of children.keys()) child.kill()
  await Promise.allSettled(children.values())
  await worker?.terminate()
  fs.rmSync(tmp, { recursive: true, force: true })
  process.stdout.write('C726_JSON=' + JSON.stringify(out))
}
