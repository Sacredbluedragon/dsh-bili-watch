import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'
import { writeGenAsr, writeGenFrame } from './gen-clean-sample.mjs'
import { fileIdentity, recordBoundArtifacts, writeManifest } from '../../lib/frames.mjs'

const tmpRoot = fs.realpathSync(os.tmpdir())
const tmp = fs.mkdtempSync(path.join(tmpRoot, 'c715-receipt-'))
const home = path.join(tmp, 'home')
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = path.join(tmp, 'deps')
delete process.env.BILI_WATCH_CACHE
const MiB = 1024 * 1024
const put = (dir, name, value) => {
  const file = path.join(dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, value)
  return file
}

try {
  const plugin = await import('../../index.js')
  const config = plugin.depsPathSnapshot().cacheCfg
  put(path.dirname(config), path.basename(config), JSON.stringify({ autoClean: false, deleteMode: 'permanent' }))
  let route
  const probe = {
    capacityMB: () => 1,
    binCount: () => ({ ok: true, size: MiB - 3 }),
    recycle(file) {
      if (path.basename(file) === 'f_0m01s.jpg') return { ok: false, why: '隔离样本 EPERM' }
      fs.unlinkSync(file)
      return { ok: true }
    },
  }
  plugin.apply(fakeCtx({ base: {
    biliWatchRecycleProbe: probe, effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } }))
  const root = (await import('../../lib/cache-path.mjs')).cacheDir()
  assert.ok(path.relative(tmp, fs.realpathSync(root)).startsWith('home' + path.sep))
  async function request(url, body) {
    const req = new EventEmitter()
    Object.assign(req, { method: body ? 'POST' : 'GET', url: '/api/bili-watch/' + url,
      headers: { host: '127.0.0.1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (raw) => { reply = JSON.parse(raw) } })
    if (body) setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await handling
    assert.ok(reply, url)
    return reply
  }
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../look.mjs', import.meta.url)), 'clean',
    '--permanent', ...args], { encoding: 'utf8', timeout: 12_000, env: { ...process.env, BILI_WATCH_CACHE: root } })
  const full = async (mode = 'permanent') => {
    assert.equal((await request('config', { deleteMode: mode })).ok, true)
    const pv = (await request('cache/preview', {})).data
    return request('cache/clear', { all: true, confirmed: true, tokens: pv.tokens, previewId: pv.previewId })
  }
  const logs = put(root, '_logs/retain.txt', 'history')
  const mixed = () => [put(root, 'frames/f_0m01s.jpg', 'p'), put(root, 'frames/f_0m02s.jpg', 'abc'), put(root, 'frames/f_0m03s.jpg', 'overflow')]
  const out = {}
  for (const entry of ['full', 'ordinary']) {
    const [failed, good, overflowed] = mixed()
    const preview = (await request('cache/preview', {})).data
    assert.equal(preview.breakdown.unrecognizedCount, 1)
    assert.deepEqual(preview.unknownFiles, [])
    const result = entry === 'full' ? await full('recycle') : await request('cache/clear', { mode: 'recycle' })
    const r = result.data.receipt
    assert.equal(result.ok, false)
    assert.equal(result.data.removed, 1)
    assert.equal(r.removedFiles, 1)
    assert.equal(r.removedItems, 1)
    assert.equal(r.bytes, 3)
    assert.equal(r.recycledFiles, 1)
    assert.equal(r.directFiles, 0)
    assert.match(r.failed[0].why, /EPERM.*已保留原文件/)
    assert.deepEqual(r.overflow, { count: 1, bytes: 8 })
    assert.ok(r.retained.some((state) => state.name === '_logs'))
    assert.ok(!fs.existsSync(good) && [failed, overflowed, logs].every((file) => fs.existsSync(file)))
    out[entry] = { files: r.removedFiles, bytes: r.bytes, failed: r.failed.length, overflow: r.overflow.count }
    fs.unlinkSync(failed)
    fs.unlinkSync(overflowed)
  }
  const empty = await full()
  assert.equal(empty.data.receipt.removedFiles, 0)
  assert.equal(empty.data.receipt.recycledFiles, 0)

  const legacy = path.join(home, 'bili-watch', 'cache')
  put(legacy, '.bili-watch-root', '{"version":1,"createdAt":"2026-12-01T00:00:00.000Z"}')
  const personal = put(legacy, 'one/personal.txt', 'aaa')
  const old = put(legacy, 'two/artifact.jpg', 'bbbb')
  const oldPreview = (await request('cache/legacy/preview', { mode: 'permanent' })).data
  const oldReply = (await request('cache/legacy/clear', { confirmed: true, items: oldPreview.clearable, mode: 'permanent' })).data
  assert.equal(oldReply.removed, 1)
  assert.equal(oldReply.receipt.removedItems, 1)
  assert.equal(oldReply.receipt.removedFiles, 3)
  assert.equal(oldReply.receipt.directFiles, 3)
  assert.equal(oldReply.receipt.bytes, oldPreview.totalBytes)
  assert.ok(!fs.existsSync(personal) && !fs.existsSync(old))
  out.legacy = { items: oldReply.removed, files: oldReply.receipt.removedFiles, bytes: oldReply.receipt.bytes }

  const genName = 'gen-c715a'
  const gen = path.join(root, '_tasks', genName)
  const bv = 'BV1zz411c715'
  const part = path.join(root, bv, 'frames/p1')
  const makeGen = () => { writeGenAsr(gen); writeGenFrame(gen, 2, 'sample') }
  const makeBv = (step, at = Date.now()) => {
    const batch = path.join(part, `${step}s`)
    const frame = put(batch, `${bv}-01.jpg`, 'sample frame')
    const name = path.basename(frame)
    recordBoundArtifacts(batch, [{ name, ...fileIdentity(frame) }])
    writeManifest(batch, { ok: true, bv, p: 1, step, scene: false, frames: 1, files: [name] }, at)
    return frame
  }
  makeGen()
  makeBv(2)
  for (const family of ['gen', 'bv']) {
    const preview = (await request(`cache/${family}/preview`, { deleteMode: 'permanent' })).data
    const selected = preview.entries.find((entry) => entry.scope === 'batch')
    const result = (await request(`cache/${family}/clear`, { confirmed: true, tokens: [`${selected.name}|${selected.fp}`], deleteMode: 'permanent' })).data
    assert.equal(result.receipt.removedFiles, selected.files)
    assert.equal(result.receipt.directFiles, selected.files)
    assert.equal(result.receipt.bytes, selected.bytes)
    assert.ok(selected.members.every((f) => !fs.existsSync(path.join(root, f.name))))
    out[family] = { files: result.receipt.removedFiles, bytes: result.receipt.bytes }
  }
  makeGen()
  makeBv(2)
  for (const scope of [`${genName}/frames/2s`, `${bv}/frames/p1/2s`]) {
    const result = cli('--scope', scope)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /已永久删除 3 个文件/)
  }
  const wholeCli = cli('--all')
  assert.equal(wholeCli.status, 0, wholeCli.stderr)
  assert.match(wholeCli.stdout, /已永久删除 1 个文件/)

  const day = 24 * 60 * 60 * 1000
  const keptFrame = makeBv(3, Date.now() + day)
  const source = put(part, 'source.mp4', 'source')
  fs.truncateSync(source, 101 * MiB)
  const expired = put(root, 'frames/f_0m09s.jpg', 'expired')
  const past = new Date(Date.now() - 6 * day)
  fs.utimesSync(expired, past, past)
  put(path.dirname(config), path.basename(config), JSON.stringify({ autoClean: true, days: 1, maxMb: 100, deleteMode: 'permanent' }))
  const status = await request('status')
  const auto = status.data.cache.lastAutoClean
  assert.ok(auto.receipt, JSON.stringify({ skip: auto.skipReason, cache: status.data.cache.dir }))
  assert.equal(auto.receipt.removedFiles, 1)
  assert.equal(auto.receipt.bytes, 7)
  assert.ok(!fs.existsSync(expired) && [keptFrame, source].every((file) => fs.existsSync(file)))
  assert.equal(auto.receipt.protectedSources.bytes, 101 * MiB)
  assert.ok(auto.receipt.protectedBatches.bytes > 0)
  assert.equal(auto.receipt.remainingOverLimit, auto.remainingOverLimit)
  assert.ok(auto.remainingOverLimit >= MiB)
  out.auto = { files: auto.receipt.removedFiles, bytes: auto.receipt.bytes, over: auto.remainingOverLimit,
    sources: auto.receipt.protectedSources.bytes, batches: auto.receipt.protectedBatches.bytes }
  console.log('C715_JSON=' + JSON.stringify(out))
} finally {
  if (path.dirname(tmp) === tmpRoot && path.basename(tmp).startsWith('c715-receipt-')) fs.rmSync(tmp, { recursive: true, force: true })
}
