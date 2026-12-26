// Diagnostic only. The sync point is on the parent's permanent-delete syscall boundary.
// Children use the same CLI and external media substitutes as C721.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { fileIdentity, ledgerFilesOf, readManifest, tagDir } from '../../lib/frames.mjs'
import { genFramesDir } from '../../lib/work-unit.mjs'
import { fakeCtx } from './fake-ctx.mjs'

const tmpRoot = fs.realpathSync(os.tmpdir())
const tmp = fs.mkdtempSync(path.join(tmpRoot, 'bw-c721-late-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
Object.assign(process.env, { DSH_HOME: home, BILI_WATCH_DEPS: deps })
delete process.env.BILI_WATCH_CACHE
delete process.env.BILI_WATCH_OUT
delete process.env.BILI_WATCH_PROJ
const look = fileURLToPath(new URL('../look.mjs', import.meta.url))
const bvMock = new URL('./bili-mock-preload.mjs', import.meta.url).href
const mediaMock = new URL('./c721-writer-preload.mjs', import.meta.url).href
const out = { cases: [], fatal: null }
let worker

try {
  const plugin = await import('../../index.js')
  const config = plugin.depsPathSnapshot().cacheCfg
  fs.mkdirSync(path.dirname(config), { recursive: true })
  fs.writeFileSync(config, JSON.stringify({ deleteMode: 'permanent', autoClean: false }))
  let route
  plugin.apply(fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } }))
  const { cacheDir } = await import('../../lib/cache-path.mjs')
  const root = fs.realpathSync(cacheDir())
  assert.ok(path.relative(tmp, root).startsWith('home' + path.sep), '缓存根未隔离')
  const rel = (file) => path.relative(root, file).replaceAll(path.sep, '/')
  const ffmpeg = path.join(tmp, 'ffmpeg.exe')
  const ytdlp = path.join(tmp, 'yt-dlp.exe')
  fs.writeFileSync(ffmpeg, '')
  fs.writeFileSync(ytdlp, '')
  worker = new Worker(new URL('./c549-mock-server.mjs', import.meta.url))
  const [{ port, bv }] = await once(worker, 'message', { signal: AbortSignal.timeout(10_000) })

  const post = async (family, action, body) => {
    const req = new EventEmitter()
    Object.assign(req, { method: 'POST', url: `/api/bili-watch/cache/${family}/${action}`,
      headers: { host: '127.0.0.1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (text) => { reply = JSON.parse(text) } })
    setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await handling
    assert.equal(reply?.ok, true, JSON.stringify(reply))
    return reply.data
  }

  const write = ({ source, page, revision, count, fresh = false }) => {
    const r = spawnSync(process.execPath, ['--import', bvMock, '--import', mediaMock, look, 'frames', source,
      '--step', '2', '--ffmpeg', ffmpeg, ...(page ? ['--p', String(page)] : []), ...(fresh ? ['--fresh'] : [])], {
      encoding: 'utf8', timeout: 15_000,
      env: { ...process.env, BILI_WATCH_CACHE: root, BILI_WATCH_YTDLP: ytdlp,
        BW_MOCK_PORT: String(port), C721_FFMPEG: ffmpeg, C721_YTDLP: ytdlp, C721_PAUSE: '',
        C721_REVISION: revision, C721_FRAMES: String(count) },
    })
    assert.equal(r.status, 0, JSON.stringify({ error: r.error?.message, signal: r.signal, stdout: r.stdout, stderr: r.stderr }))
    return { rc: r.status, report: r.stdout.trim().split(/\r?\n/).slice(-3) }
  }
  const identity = (file) => fs.existsSync(file) ? fileIdentity(file) : null
  const inventory = (dir) => {
    const listed = readManifest(dir)?.files ?? []
    const disk = fs.readdirSync(dir).filter((name) => name.endsWith('.jpg')).toSorted()
    const verified = [...ledgerFilesOf(dir).shaVerified].toSorted()
    return { listed, disk, verified, lock: fs.existsSync(path.join(dir, '.lock')) }
  }

  async function scenario(family, checkpoint, ordinal) {
    const page = family === 'bv' ? ordinal : undefined
    const source = page ? bv : `https://example.com/c721-late-${ordinal}`
    const tag = 'gen-' + createHash('sha256').update(source).digest('hex').slice(0, 10)
    const dir = page ? tagDir(path.join(root, bv), page, '2s') : genFramesDir(root, tag, 2)
    write({ source, page, revision: 'seed', count: 3 })
    const seed = inventory(dir)
    assert.equal(seed.listed.length, 3)
    assert.deepEqual(seed.verified, seed.disk)
    if (family === 'gen') {
      // Make an ordinary cache miss before preview so the generic CLI rebuilds rather than reuses.
      fs.unlinkSync(path.join(dir, seed.listed[2]))
    }
    const preview = await post(family, 'preview', { deleteMode: 'permanent' })
    const scope = preview.entries.find(({ name }) => name === rel(dir))
    assert.ok(scope, rel(dir))
    const token = preview.tokens.find((item) => item.split('|')[0] === scope.name)
    const members = scope.members.filter(({ name }) => name.endsWith('.jpg')).map(({ name, bytes }) => ({
      file: path.join(root, ...name.split('/')), bytes,
    }))
    assert.ok(token && members.length === (page ? 3 : 2))
    const frozen = new Map(members.map(({ file, bytes }) => {
      const old = fileIdentity(file)
      assert.equal(old.bytes, bytes)
      return [file, old]
    }))
    const beforeCredentials = ['manifest.json', 'meta.json'].map((name) => identity(path.join(dir, name)))

    const remove = fs.rmSync
    let observation
    let hit = false
    let hookError
    fs.rmSync = (file, ...args) => {
      if (hit || !frozen.has(file)) return remove(file, ...args)
      hit = true
      try {
        assert.deepEqual(identity(file), frozen.get(file), '目标在进同步点前已改变')
        assert.ok(!inventory(dir).lock, '同步点前不应有旧写入锁')
        if (checkpoint === 'after-unlink') remove(file, ...args)
        const writer = write({ source, page, revision: 'new-bytes-from-late-production-writer', count: 4, fresh: Boolean(page) })
        const written = identity(file)
        assert.ok(written && written.sha256 !== frozen.get(file).sha256 && written.bytes !== frozen.get(file).bytes)
        const produced = inventory(dir)
        assert.equal(produced.listed.length, 4)
        assert.deepEqual(produced.disk, produced.listed.toSorted())
        assert.deepEqual(produced.verified, produced.disk)
        assert.equal(produced.lock, false)
        const credentialWrites = ['manifest.json', 'meta.json'].map((name, i) => {
          const file = path.join(dir, name)
          const version = fileIdentity(file)
          assert.notEqual(version.sha256, beforeCredentials[i].sha256)
          return { name, ...version }
        })
        if (checkpoint === 'before-unlink') remove(file, ...args)
        observation = { name: rel(file), frozen: frozen.get(file), written, writer,
          writtenBatch: produced, credentialWrites, afterSyscall: identity(file) }
      } catch (error) {
        hookError = error
        throw error
      }
    }
    syncBuiltinESMExports()
    let clear
    try {
      clear = await post(family, 'clear', { confirmed: true, tokens: [token], deleteMode: 'permanent' })
    } finally {
      fs.rmSync = remove
      syncBuiltinESMExports()
    }
    if (hookError) throw hookError
    assert.ok(observation, '未到达任何被冻结帧的直删调用')
    const after = inventory(dir)
    const target = path.basename(observation.name)
    const missing = after.listed.filter((name) => !after.disk.includes(name))
    const terminalFile = identity(path.join(dir, target))
    const wroteThenLost = terminalFile === null && observation.writtenBatch.verified.includes(target)
    const ledger = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'))
    const remainingBinding = ledger.boundFiles.find(({ name }) => name === target)
    assert.equal(remainingBinding?.sha256, observation.written.sha256)
    assert.equal(remainingBinding?.bytes, observation.written.bytes)
    for (const { name, bytes, sha256 } of observation.credentialWrites) {
      assert.deepEqual(identity(path.join(dir, name)), { bytes, sha256 })
    }
    const receipt = { removed: clear.receipt.removedFiles, bytes: clear.receipt.bytes,
      direct: clear.receipt.directFiles, changed: clear.receipt.changed.map(({ name }) => name),
      failed: clear.receipt.failed, needRepreview: clear.needRepreview, removedPaths: clear.removedPaths }
    assert.deepEqual([receipt.removed, receipt.direct, receipt.bytes], [1, 1, observation.frozen.bytes])
    assert.ok(!receipt.changed.includes(observation.name))
    if (family === 'bv') assert.deepEqual(receipt.removedPaths, [observation.name])
    return { family, checkpoint, batch: rel(dir), observation, after, missing, terminalFile, wroteThenLost, receipt }
  }

  for (const family of ['bv', 'gen']) {
    out.cases.push(await scenario(family, 'before-unlink', 1))
    out.cases.push(await scenario(family, 'after-unlink', 2))
  }
} catch (error) {
  out.fatal = String(error?.stack || error)
  process.exitCode = 1
} finally {
  if (worker) await worker.terminate()
  try {
    const resolved = fs.realpathSync(tmp)
    if (resolved === tmp && path.dirname(resolved) === tmpRoot && path.basename(resolved).startsWith('bw-c721-late-')) {
      fs.rmSync(resolved, { recursive: true, force: true })
    }
  } catch {}
  process.stdout.write('C721_LATE_JSON=' + JSON.stringify(out) + '\n')
}
