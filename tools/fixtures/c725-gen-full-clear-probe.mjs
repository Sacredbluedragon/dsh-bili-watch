import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileIdentity, ledgerFilesOf, readManifest } from '../../lib/frames.mjs'
import { genFramesDir } from '../../lib/work-unit.mjs'
import { fakeCtx } from './fake-ctx.mjs'

const base = fs.realpathSync(os.tmpdir())
const tmp = fs.mkdtempSync(path.join(base, 'bw-c725-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
Object.assign(process.env, { DSH_HOME: home, BILI_WATCH_DEPS: deps })
for (const key of ['BILI_WATCH_CACHE', 'BILI_WATCH_OUT', 'BILI_WATCH_PROJ']) delete process.env[key]
const children = new Map()
const out = {}

try {
  fs.mkdirSync(deps)
  const plugin = await import('../../index.js')
  const config = plugin.depsPathSnapshot().cacheCfg
  assert.equal(path.dirname(config), deps)
  fs.writeFileSync(config, JSON.stringify({ autoClean: false, deleteMode: 'permanent' }))
  let route
  plugin.apply(fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } }))
  const { cacheDir } = await import('../../lib/cache-path.mjs')
  const { isDedicatedRoot } = await import('../../lib/cache-own.mjs')
  const root = fs.realpathSync(cacheDir())
  assert.ok(path.relative(tmp, root).startsWith('home' + path.sep) && isDedicatedRoot(root))
  const ffmpeg = path.join(tmp, 'ffmpeg.exe')
  const ytdlp = path.join(tmp, 'yt-dlp.exe')
  for (const exe of [ffmpeg, ytdlp]) fs.writeFileSync(exe, '')
  const look = fileURLToPath(new URL('../look.mjs', import.meta.url))
  const preload = new URL('./c721-writer-preload.mjs', import.meta.url).href
  const source = 'https://example.com/gen-full-clear'
  const tag = 'gen-' + createHash('sha256').update(source).digest('hex').slice(0, 10)
  const batch = genFramesDir(root, tag, 5)
  const sibling = genFramesDir(root, tag, 2)
  const lock = path.join(batch, '.lock')
  const siblingLock = path.join(sibling, '.lock')
  const sentinel = path.join(root, 'top-level.txt')
  const currentLock = (file = lock) => JSON.parse(fs.readFileSync(file, 'utf8'))

  async function post(action, body) {
    const req = new EventEmitter()
    Object.assign(req, { method: 'POST', url: '/api/bili-watch/cache/' + action,
      headers: { host: '127.0.0.1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (raw) => { reply = JSON.parse(raw) } })
    setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await handling
    assert.ok(reply, action)
    return reply
  }
  async function preview(files) {
    const reply = await post('preview', {})
    assert.equal(reply.ok, true)
    if (files !== undefined) assert.equal(reply.data.files, files, JSON.stringify(reply.data))
    return { tokens: reply.data.tokens, previewId: reply.data.previewId }
  }
  const clear = (selection) => post('clear', { all: true, confirmed: true, ...selection })
  const size = (files) => [...files.values()].reduce((sum, item) => sum + item.bytes, 0)
  const snap = (dir) => fs.existsSync(dir)
    ? new Map(fs.readdirSync(dir).filter((name) => name !== '.lock').map((name) => {
      const file = path.join(dir, name)
      return [file, fileIdentity(file)]
    })) : new Map()
  const assertUnchanged = (files) => {
    for (const [file, identity] of files) assert.deepEqual(fileIdentity(file), identity, file)
  }
  const assertRemoved = (reply, files, items, ok = true) => {
    assert.equal(reply.ok, ok, JSON.stringify(reply))
    const receipt = reply.data.receipt
    assert.deepEqual([reply.data.removed, reply.data.bytes, receipt.removedFiles, receipt.bytes,
      receipt.directFiles, receipt.removedItems], [files.size, size(files), files.size, size(files), files.size, items])
    for (const file of files.keys()) assert.equal(fs.existsSync(file), false, file)
    return { files: files.size, bytes: receipt.bytes }
  }
  const assertBound = (dir, count) => {
    const names = readManifest(dir)?.files
    assert.equal(names?.length, count)
    assert.deepEqual([...ledgerFilesOf(dir).shaVerified].sort(), names.toSorted())
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.jpg')).sort(), names.toSorted())
    assert.equal(fs.existsSync(path.join(dir, '.lock')), false)
  }

  let invocation = 0
  const writerArgs = (step) => ['--import', preload, look, 'frames', source, '--step', String(step), '--ffmpeg', ffmpeg]
  const writerEnv = (revision, count) => ({ ...process.env, BILI_WATCH_CACHE: root, BILI_WATCH_YTDLP: ytdlp,
    C721_FFMPEG: ffmpeg, C721_YTDLP: ytdlp, C721_REVISION: revision, C721_FRAMES: String(count), C721_PAUSE: '' })
  const write = (revision, count, step = 5) => {
    const result = spawnSync(process.execPath, writerArgs(step), {
      encoding: 'utf8', timeout: 12_000, env: writerEnv(revision, count),
    })
    assert.equal(result.status, 0, JSON.stringify({ error: result.error?.message, stdout: result.stdout, stderr: result.stderr }))
    assert.match(result.stdout, new RegExp('帧: ' + count + ' 张'))
  }
  const startPaused = (phase) => {
    const marker = path.join(tmp, 'phase-' + ++invocation)
    const child = spawn(process.execPath, writerArgs(5), {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000,
      env: { ...writerEnv(phase, 4), C721_PAUSE: phase, C721_MARKER: marker, C721_WATCH_LOCK: lock },
    })
    let output = ''
    for (const pipe of [child.stdout, child.stderr]) pipe.on('data', (chunk) => { output += chunk })
    const done = new Promise((resolve) => {
      child.once('error', (error) => resolve({ error }))
      child.once('close', (code, signal) => resolve({ code, signal }))
    })
    children.set(child, done)
    void done.then(() => children.delete(child))
    const waitFor = (file, expected) => {
      const deadline = Date.now() + 8_000
      const wait = new Int32Array(new SharedArrayBuffer(4))
      while (!fs.existsSync(file)) {
        assert.ok(Date.now() < deadline, '写端未到同步点 ' + expected)
        Atomics.wait(wait, 0, 0, 15)
      }
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { pid: child.pid, phase: expected })
    }
    waitFor(marker, phase)
    return {
      pid: child.pid,
      resumeToRetry() {
        fs.writeFileSync(marker + '.resume', '')
        waitFor(marker + '.retry', 'lock-retry')
      },
      async finish() {
        const last = phase === 'lock-incomplete' ? marker + '.retry' : marker
        fs.writeFileSync(last + '.resume', '')
        const exit = await done
        assert.equal(exit.code, 0, JSON.stringify(exit) + '\n' + output)
        assert.match(output, /帧: 4 张/)
      },
    }
  }
  const seedMiss = () => {
    write('seed', 3)
    assertBound(batch, 3)
    fs.unlinkSync(path.join(batch, readManifest(batch).files.at(-1)))
    return snap(batch)
  }

  // 写端在全清预检后先赢一个批次锁。先拿到的兄弟批次锁也必须释放。
  const old = seedMiss()
  write('sibling', 3, 2)
  const kept = new Map([...snap(sibling), ...old])
  fs.writeFileSync(sentinel, 'confirmed outside _tasks')
  const tokens = await preview(kept.size + 1)
  const removeSentinel = new Map([[sentinel, fileIdentity(sentinel)]])
  const writeFile = fs.writeFileSync
  let winner
  let busy
  try {
    fs.writeFileSync = (file, data, opts) => {
      if (file === lock && opts?.flag === 'wx' && !winner) {
        assert.equal(currentLock(siblingLock).pid, process.pid)
        winner = startPaused('frames')
      }
      return writeFile(file, data, opts)
    }
    syncBuiltinESMExports()
    busy = await clear(tokens)
  } finally {
    fs.writeFileSync = writeFile
    syncBuiltinESMExports()
  }
  assert.ok(winner)
  const busyReceipt = assertRemoved(busy, removeSentinel, 1, false)
  assert.equal(busy.data.locked, true)
  assert.equal(busy.data.needRepreview, true)
  assert.equal(busy.data.receipt.needRepreview, true)
  assert.match(busy.why, /正在被占用.*重新预览/)
  assert.deepEqual(busy.data.receipt.retained.map(({ kind, name }) => [kind, name]), [['locked', '_tasks']])
  assert.equal(currentLock().pid, winner.pid)
  assert.equal(fs.existsSync(siblingLock), false)
  assertUnchanged(kept)
  const early = await clear(tokens)
  assert.deepEqual([early.ok, early.data.locked, early.data.removed], [false, true, 0])
  assertUnchanged(kept)
  await winner.finish()
  assertBound(batch, 4)
  const current = new Map([...snap(sibling), ...snap(batch)])
  const stale = await clear(tokens)
  assert.deepEqual([stale.ok, stale.data.clearState, stale.data.removed, stale.data.needRepreview], [false, 'all-stale', 0, true])
  assertUnchanged(current)
  out.writerFirst = { busy: busyReceipt, precheckRemoved: early.data.removed, staleRemoved: stale.data.removed,
    retry: assertRemoved(await clear(await preview(current.size)), current, 1) }

  // 写端在首次核对后已经写完并放锁。最终版本核对必须拒绝旧 token。
  seedMiss()
  const lateToken = await preview(4)
  let written
  try {
    fs.writeFileSync = (file, data, opts) => {
      if (file === lock && opts?.flag === 'wx' && !written) {
        write('finished-before-lock', 4)
        assertBound(batch, 4)
        written = snap(batch)
      }
      return writeFile(file, data, opts)
    }
    syncBuiltinESMExports()
    const changed = await clear(lateToken)
    assert.ok(written)
    assert.deepEqual([changed.ok, changed.data.clearState, changed.data.removed, changed.data.needRepreview],
      [false, 'all-stale', 0, true])
    assert.deepEqual(changed.data.receipt.changed.map(({ name }) => name), ['_tasks'])
    assertUnchanged(written)
    assert.equal(fs.existsSync(lock), false)
    out.finishedBeforeLock = { removed: changed.data.removed, retained: written.size }
  } finally {
    fs.writeFileSync = writeFile
    syncBuiltinESMExports()
  }
  out.finishedBeforeLock.retry = assertRemoved(await clear(await preview(written.size)), written, 1)

  // 在清理锁已创建但锁体未写完时启动生产者。检查帧和两份凭证的每次删除均仍持锁。
  const frozen = seedMiss()
  const cleanerToken = await preview(frozen.size)
  const rm = fs.rmSync
  let waiting
  let owner
  let hookError
  const reached = []
  try {
    fs.writeFileSync = (file, data, opts) => {
      if (file !== lock || opts?.flag !== 'wx' || waiting) return writeFile(file, data, opts)
      const fd = fs.openSync(file, 'wx')
      try {
        waiting = startPaused('lock-incomplete')
        writeFile(fd, data)
      } finally {
        fs.closeSync(fd)
      }
    }
    fs.rmSync = (file, ...args) => {
      if (file !== lock && !frozen.has(file)) return rm(file, ...args)
      try {
        assert.notEqual(file, lock, '清理不能把自己的锁交给处置层')
        const holder = currentLock()
        assert.equal(holder.pid, process.pid)
        owner ??= holder.owner
        assert.equal(holder.owner, owner)
        if (reached.length === 0) {
          assert.ok(waiting)
          waiting.resumeToRetry()
          assert.equal(currentLock().owner, owner)
          assertUnchanged(frozen)
        }
        reached.push(file)
        return rm(file, ...args)
      } catch (error) {
        hookError = error
        throw error
      }
    }
    syncBuiltinESMExports()
    const cleared = await clear(cleanerToken)
    if (hookError) throw hookError
    assert.ok(waiting && owner)
    assert.deepEqual(reached.toSorted(), [...frozen.keys()].toSorted())
    assert.equal(cleared.data.needRepreview, false)
    out.cleanerFirst = assertRemoved(cleared, frozen, 1)
    assert.deepEqual(fs.readdirSync(batch), [])
  } finally {
    fs.writeFileSync = writeFile
    fs.rmSync = rm
    syncBuiltinESMExports()
  }
  await waiting.finish()
  assertBound(batch, 4)
  out.cleanerFirst.writtenAfterRelease = 4
  out.cleanerFirst.incompleteLockKept = true

  // 残留协议锁不计入预览/实删。部分处置失败后，同一目录能重新预览并确认。
  const beforeFailure = snap(batch)
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: 1, ttlMs: 1, owner: 'expired-test-lock' }))
  const failureToken = await preview(beforeFailure.size)
  const blocked = path.join(batch, readManifest(batch).files[0])
  const successes = new Map(beforeFailure)
  successes.delete(blocked)
  let failure
  try {
    fs.rmSync = (file, ...args) => {
      if (file !== blocked) return rm(file, ...args)
      throw Object.assign(new Error('隔离样本 EPERM'), { code: 'EPERM' })
    }
    syncBuiltinESMExports()
    failure = await clear(failureToken)
  } finally {
    fs.rmSync = rm
    syncBuiltinESMExports()
  }
  out.failure = assertRemoved(failure, successes, 1, false)
  assert.match(failure.data.receipt.failed[0]?.why, /EPERM/)
  assertUnchanged(new Map([[blocked, beforeFailure.get(blocked)]]))
  assert.equal(fs.existsSync(lock), false)
  const retry = snap(batch)
  assert.equal(retry.size, 1)
  out.failure.retry = assertRemoved(await clear(await preview(1)), retry, 1)
  out.verdict = 'C725_OK'
} catch (error) {
  out.fatal = String(error?.stack || error)
  process.exitCode = 1
} finally {
  for (const child of children.keys()) child.kill()
  await Promise.all(children.values())
  const real = fs.realpathSync(tmp)
  if (real === tmp && path.dirname(real) === base && path.basename(real).startsWith('bw-c725-')) {
    fs.rmSync(real, { recursive: true, force: true })
  }
  process.stdout.write('C725_JSON=' + JSON.stringify(out))
}
