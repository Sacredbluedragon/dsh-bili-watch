import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { makeLocks } from '../../lib/locks.mjs'
import { discover, plan } from '../../lib/legacy-cache.mjs'
import { fakeCtx } from './fake-ctx.mjs'

const tmpRoot = fs.realpathSync(os.tmpdir())
assert.equal(tmpRoot,path.join(fs.realpathSync(process.env.BW_E_BOX),'tmp')); const tmp = fs.mkdtempSync(path.join(tmpRoot, 'c714-legacy-'))
const home = path.join(tmp, 'home')
const top = path.join(home, 'bili-watch')
const legacy = path.join(top, 'cache')
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = path.join(tmp, 'deps')
delete process.env.BILI_WATCH_CACHE
const put = (dir, name, value) => {
  const dest = path.join(dir, name)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, value)
  return dest
}
const seed = () => {
  put(legacy, '.bili-watch-root', JSON.stringify({ version: 1, createdAt: '2026-12-01T00:00:00.000Z' }))
  put(legacy, 'nested/artifact.jpg', 'frame')
  put(legacy, 'nested/personal.txt', 'same text')
}
const { tryLockSync, unlock } = makeLocks({ ttlMs: 60_000 })

try {
  seed()
  put(process.env.BILI_WATCH_DEPS, 'cache-config.json', JSON.stringify({autoClean:false}));
  const own = put(top, 'frames/f_1m30s.jpg', 'proven')
  const foreign = put(top, 'frames/personal.txt', 'personal')
  let route, replaceDuringCapacity = false
  const mod = await import('../../index.js')
  const probe = {
    capacityMB() {
      if (replaceDuringCapacity) {
        replaceDuringCapacity = false
        fs.renameSync(put(tmp, 'replacement', 'same text'), path.join(legacy, 'nested/personal.txt'))
        put(legacy, 'during-execution.txt', 'late')
      }
      return 50
    },
    binCount: () => ({ ok: true, size: 0 }),
    recycle: (file) => { fs.unlinkSync(file); return { ok: true } },
  }
  mod.apply(fakeCtx({ base: {
    biliWatchRecycleProbe: probe, effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } }))
  assert.equal(mod.depsPathSnapshot().dir,process.env.BILI_WATCH_DEPS); assert.equal(mod.depsMigrationSnapshot().inFlight,false);
  async function post(suffix, body) {
    const req = new EventEmitter()
    Object.assign(req, { method: 'POST', url: `/api/bili-watch/cache/legacy/${suffix}`,
      headers: { host: '127.0.0.1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (raw) => { reply = JSON.parse(raw) } })
    setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await handling
    return reply
  }
  const preview = async (mode = 'permanent') => (await post('preview', { mode })).data
  const confirm = (items, mode = 'permanent') => post('clear', { confirmed: true, items, mode })
  const wholeOf = (p) => p.clearable.find((item) => item.kind === 'whole')

  const deniedDir = path.join(top, 'frames-dl')
  put(deniedDir, 'personal.txt', 'held')
  const readdir = fs.readdirSync
  fs.readdirSync = (dir, ...args) => {
    if (dir === deniedDir) throw Object.assign(new Error('fixture directory read denied'), { code: 'EPERM' })
    return readdir(dir, ...args)
  }
  syncBuiltinESMExports()
  try {
    const denied = await preview()
    assert.ok(denied.skipped.some((item) => item.kind === 'unreadable' && item.name === 'frames-dl' && /frames-dl.*EPERM/.test(item.reason)))
    assert.ok(!denied.clearable.some((item) => item.name === 'frames-dl'))
  } finally {
    fs.readdirSync = readdir
    syncBuiltinESMExports()
  }

  const nestedCurrent = path.join(legacy, 'active-root')
  put(nestedCurrent, 'keep.txt', 'current')
  const nestedPlan = plan(discover({ home, currentRoot: nestedCurrent }))
  assert.ok(!nestedPlan.items.some((item) => item.kind === 'whole'))
  assert.ok(nestedPlan.skipped.some((item) => item.path === legacy && item.kind === 'boundary'))
  fs.unlinkSync(path.join(nestedCurrent, 'keep.txt'))
  fs.rmdirSync(nestedCurrent)

  const p = await preview()
  const whole = wholeOf(p)
  assert.deepEqual(whole.members, ['.bili-watch-root', 'nested/artifact.jpg', 'nested/personal.txt'])
  assert.equal(whole.files, 3)
  assert.ok(p.skipped.some((item) => item.kind === 'kept' && item.name === 'frames/personal.txt'))
  const partial = p.clearable.find((item) => item.kind === 'partial')
  assert.deepEqual(partial.members, ['f_1m30s.jpg'])
  assert.notEqual(whole.confirmToken, partial.confirmToken)
  const wrongItem = await confirm([{ ...partial, confirmToken: whole.confirmToken }])
  assert.equal(wrongItem.ok, false)
  assert.equal(wrongItem.data.removed, 0)
  const late = put(legacy, 'nested/after-preview.txt', 'late now')
  const first = await confirm([whole])
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.equal(first.data.removed, 1)
  assert.deepEqual(first.data.direct.slice().sort(), whole.members)
  assert.equal(first.data.bytes, whole.bytes)
  assert.ok(whole.members.every((file) => !fs.existsSync(path.join(legacy, file))))
  assert.ok([late, own, foreign].every((file) => fs.existsSync(file)))

  seed()
  const staleWhole = wholeOf(await preview())
  const target = path.join(legacy, 'nested/personal.txt')
  fs.renameSync(put(tmp, 'equal-replacement', 'same text'), target)
  const replaced = await confirm([staleWhole])
  assert.equal(replaced.data.removed, 0)
  assert.equal(replaced.data.needRepreview, true)
  assert.ok(staleWhole.members.every((file) => fs.existsSync(path.join(legacy, file))))

  const beforeLock = wholeOf(await preview())
  const deepLock = tryLockSync(path.join(legacy, 'a/b/c/d/e'))
  assert.ok(deepLock)
  try {
    const whileLocked = await preview()
    assert.ok(!wholeOf(whileLocked))
    assert.ok(whileLocked.skipped.some((item) => item.kind === 'locked' && item.name === 'cache'))
    const preLocked = await confirm([beforeLock])
    assert.equal(preLocked.data.removed, 0)
    assert.match(preLocked.data.skipped[0].why, /仍在使用/)
  } finally { unlock(deepLock) }

  const recycledPlan = wholeOf(await preview('recycle'))
  const expected = recycledPlan.members.filter((name) => name !== 'nested/personal.txt')
  const expectedBytes = expected.reduce((sum, name) => sum + fs.statSync(path.join(legacy, name)).size, 0)
  replaceDuringCapacity = true
  const during = await confirm([recycledPlan], 'recycle')
  assert.equal(during.data.needRepreview, true)
  assert.deepEqual(during.data.skipped.map((item) => item.name), ['nested/personal.txt'])
  assert.deepEqual(during.data.recycled.slice().sort(), expected)
  assert.equal(during.data.bytes, expectedBytes)
  assert.equal(fs.readFileSync(target, 'utf8'), 'same text')
  assert.ok(fs.existsSync(path.join(legacy, 'during-execution.txt')))
  assert.ok(expected.every((name) => !fs.existsSync(path.join(legacy, name))))
  console.log('C714_JSON=' + JSON.stringify({ selected: whole.files, bytes: whole.bytes, keptAfterPreview: true,
    replacementsKept: true, lockDepth: 5, recycledViaProbe: expected.length, recycledViaProbeBytes: expectedBytes }))
} finally {
  if (path.dirname(tmp) === tmpRoot && path.basename(tmp).startsWith('c714-legacy-')) fs.rmSync(tmp, { recursive: true, force: true })
}
