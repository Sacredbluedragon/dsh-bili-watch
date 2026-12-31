import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { ASR_CACHE_END } from '../../lib/consts.mjs'
import { makeLocks } from '../../lib/locks.mjs'
import { atDirTag } from '../../lib/media.mjs'
import { fileIdentity, recordBoundArtifacts, tagDir, writeManifest } from '../../lib/frames.mjs'
import { fakeCtx } from './fake-ctx.mjs'

const tmpRoot = fs.realpathSync(os.tmpdir())
const tmp = fs.mkdtempSync(path.join(tmpRoot, 'bw-c711-'))
process.env.DSH_HOME = path.join(tmp, 'home')
process.env.BILI_WATCH_DEPS = path.join(tmp, 'deps')
fs.mkdirSync(process.env.BILI_WATCH_DEPS)
delete process.env.BILI_WATCH_CACHE
const put = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, value)
  return file
}
const onDisk = (files) => files.every((file) => fs.existsSync(file))
const gone = (files) => files.every((file) => !fs.existsSync(file))
const { tryLockSync, unlock } = makeLocks({ ttlMs: 60_000 })
const out = {}

try {
  let route
  let slash
  const recycle = {
    capacityMB: () => 1,
    binCount: () => ({ ok: true, size: 1048570 }),
    recycle: (file) => {
      if (path.basename(file) === 'blocked.txt') return { ok: false, why: '测试回收失败' }
      assert.ok(path.relative(tmp, file).startsWith('home' + path.sep))
      fs.renameSync(file, path.join(tmp, 'recycled-' + path.basename(file)))
      return { ok: true }
    },
  }
  const mod = await import('../../index.js')
  mod.apply(fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: (cmd) => { if (cmd.name === 'bili') slash = cmd.handler } },
    on: () => {}, get: () => null,
    biliWatchRecycleProbe: recycle,
    logger: { info() {}, warn() {}, error() {} },
  } }))
  const { cacheDir } = await import('../../lib/cache-path.mjs')
  const root = cacheDir()
  assert.ok(path.relative(tmp, fs.realpathSync(root)).startsWith('home' + path.sep))
  put(mod.depsPathSnapshot().cacheCfg, JSON.stringify({ deleteMode: 'permanent' }))

  // 斜杠入口曾把预演和指定范围都降成全局清理。用两个视频核对实际落盘结果。
  const initial = fs.readdirSync(root, { recursive: true }).sort()
  const videos = ['BV1zz411c713', 'BV1zz411c714']
  for (const bv of videos) put(path.join(root, bv, 'meta.json'), JSON.stringify({ bv }))
  const before = fs.readdirSync(root, { recursive: true }).sort()
  for (const rawInput of ['clean --dry-run', 'clean --scope ' + videos[0], 'clean --all',
    'clean --recycle', 'clean --p 1', 'clean ' + videos[0]]) {
    const reply = await slash({ rawInput })
    assert.equal(reply.kind, 'error', rawInput)
    assert.deepEqual(fs.readdirSync(root, { recursive: true }).sort(), before, rawInput)
    for (const bv of videos) {
      assert.equal(fs.readFileSync(path.join(root, bv, 'meta.json'), 'utf8'), JSON.stringify({ bv }))
    }
  }
  const receipt = await slash({ rawInput: ' clean ' })
  assert.equal(receipt.kind, 'success', receipt.text)
  assert.match(receipt.text, /2 个文件/)
  assert.deepEqual(fs.readdirSync(root, { recursive: true }).sort(), initial, '清理回执不应写回缓存')

  const post = async (suffix, body = {}, family = 'bv', ok = true) => {
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = `/api/bili-watch/cache/${family}/${suffix}`
    req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
    req.socket = { remoteAddress: '127.0.0.1' }
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (raw) => { reply = JSON.parse(raw) } })
    setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await handling
    assert.equal(reply?.ok, ok, JSON.stringify(reply))
    return reply.data
  }
  const nameOf = (file) => path.relative(root, file).replaceAll(path.sep, '/')
  const tokenOf = (preview, name) => {
    const token = preview.tokens.find((token) => token.split('|')[0] === name)
    assert.ok(token, `无范围 ${name}`)
    return token
  }
  const extraOf = (preview, file) => {
    const extra = preview.foreign.find((row) => row.name === nameOf(file))
    assert.ok(extra, `无额外候选 ${nameOf(file)}`)
    return extra.token
  }
  const makeBatch = (unit, p, tag, options = {}) => {
    const bv = unit.slice(0, 12)
    const dir = tagDir(path.join(root, unit), p, tag)
    const leaf = options.frame || `${bv}-01.jpg`
    const image = put(path.join(dir, leaf), `frame:${unit}/${p}/${tag}`)
    const members = options.countOnly ? {} : { files: [leaf] }
    writeManifest(dir, { ok: true, bv, p, frames: 1, step: 2, scene: false, ...members, ...options.fields })
    if (!options.countOnly && !options.unbound) recordBoundArtifacts(dir, [{ name: leaf, ...fileIdentity(image) }])
    return { dir, image, manifest: path.join(dir, 'manifest.json'), meta: path.join(dir, 'meta.json') }
  }
  const productFiles = (batch) => [batch.image, batch.manifest, batch.meta]
  const checkRemoval = (data, planned, files) => {
    assert.deepEqual(planned.map((f) => f.name).sort(), files.map(nameOf).sort())
    assert.deepEqual(data.removedPaths.slice().sort(), files.map(nameOf).sort())
    assert.equal(data.removed, files.length, JSON.stringify(data))
    assert.equal(data.bytes, planned.reduce((n, file) => n + file.bytes, 0))
    assert.ok(gone(files))
  }

  const bv = 'BV1zz411c711', oldDir = bv + '_旧标题'
  const bound = makeBatch(oldDir, 1, '2s')
  const scenes = makeBatch(oldDir, 1, 'scene-2s', { fields: { scene: true } })
  const old = makeBatch(oldDir, 1, '3s', { countOnly: true, fields: { step: 3 } })
  const peek = makeBatch(oldDir, 2, 'peek', { frame: 'peek-01.jpg', unbound: true })
  const at = makeBatch(oldDir, 2, atDirTag([5]), { frame: 'f_0m05s.jpg', fields: { times: [5] } })
  const unit = path.join(root, oldDir)
  const sourcePath = put(path.join(path.dirname(bound.dir), 'source.mp4'), 'part 1 shared')
  const userFiles = [put(path.join(unit, '个人.txt'), 'top'), put(path.join(bound.dir, 'notes', 'keep.txt'), 'nested')]
  const pick = put(path.join(bound.dir, 'pick.txt'), 'picked')
  const changed = put(path.join(bound.dir, 'changed.txt'), 'before')
  const asr = put(path.join(unit, 'asr', `${bv}-p1-123-small-aabbccdd.txt`), `asr\n${ASR_CACHE_END}\n`)
  const speechDir = path.dirname(asr)
  const unproven = put(path.join(speechDir, `${bv}-p1-124-small-aabbccdd.txt`), `unbound\n${ASR_CACHE_END}\n`)
  const replaced = put(path.join(speechDir, `${bv}-p1-125-small-aabbccdd.txt`), `before\n${ASR_CACHE_END}\n`)
  const neighborAsr = put(path.join(speechDir, `${bv}-p2-126-small-aabbccdd.txt`), `P2 kept\n${ASR_CACHE_END}\n`)
  // The old layout is still used, but scoped deletion requires the original byte-bound receipt.
  recordBoundArtifacts(speechDir, [asr, replaced, neighborAsr].map(file => ({ name: path.basename(file), ...fileIdentity(file) })))
  const replacedText = `edited\n${ASR_CACHE_END}\n`
  assert.equal(Buffer.byteLength(replacedText), fs.statSync(replaced).size)
  fs.writeFileSync(replaced, replacedText)
  const speechLedger = path.join(speechDir, 'meta.json')
  const preservedSpeech = [unproven, replaced, speechLedger, neighborAsr].map(file => [file, fs.readFileSync(file)])
  const assertSpeechPreserved = (rows) => {
    for (const [file, bytes] of rows) {
      assert.ok(fs.existsSync(file), `旧 ASR 保护失效，非授权项被删除: ${nameOf(file)}`)
      assert.deepEqual(fs.readFileSync(file), bytes, `旧 ASR 保护失效，非授权项被修改: ${nameOf(file)}`)
    }
  }
  const output = put(path.join(unit, `${bv}-p1-substrip.jpg`), 'rendered')
  recordBoundArtifacts(unit, [{ name: path.basename(output), ...fileIdentity(output) }])
  const unitMeta = path.join(unit, 'meta.json')

  const preview = await post('preview')
  const batchName = nameOf(bound.dir)
  const batch = preview.entries.find((entry) => entry.name === batchName)
  const batchToken = tokenOf(preview, batchName)
  const oldScope = preview.entries.find((entry) => entry.name === nameOf(old.dir))
  assert.equal(oldScope.files, 0)
  assert.ok(oldScope.contents.foreign.includes(nameOf(old.image)))
  assert.equal((await post('clear', { tokens: [batchToken] })).needConfirm, true)
  const otherRoute = await post('clear', { confirmed: true, tokens: [batchToken.replace(/\|b2-/, '|g2-')] })
  assert.equal(otherRoute.needRepreview, true)
  const rootExtra = extraOf(preview, userFiles[0])
  const outside = await post('clear', { confirmed: true, tokens: [batchToken], extraTokens: [rootExtra] })
  assert.equal(outside.needRepreview, true)
  assert.ok(onDisk([...productFiles(bound), pick, changed]))

  const fresh = put(path.join(bound.dir, 'arrived.txt'), 'post-preview')
  const replacement = put(path.join(tmp, 'replacement'), 'after!')
  fs.renameSync(replacement, changed)
  const batchClear = await post('clear', { confirmed: true, tokens: [batchToken], extraTokens: [extraOf(preview, pick), extraOf(preview, changed)] })
  checkRemoval(batchClear, [...batch.members, { name: nameOf(pick), bytes: 6 }], [...productFiles(bound), pick])
  assert.equal(batchClear.needRepreview, true)
  assert.deepEqual(batchClear.skipped.filter((item) => item.kind === 'changed').map((item) => item.name), [nameOf(changed)])
  assert.equal(fs.readFileSync(changed, 'utf8'), 'after!')
  assert.ok(onDisk([fresh, ...userFiles, sourcePath, asr, scenes.image, old.image, peek.image, at.image]))
  out.batch = { files: batchClear.removed, bytes: batchClear.bytes, changed: batchClear.needRepreview }

  const p1 = nameOf(path.dirname(bound.dir))
  const partPreview = await post('preview')
  const partEntry = partPreview.entries.find((entry) => entry.name === p1)
  const sceneLock = tryLockSync(scenes.dir)
  assert.ok(sceneLock)
  try {
    const blocked = await post('clear', { confirmed: true, tokens: [tokenOf(partPreview, p1)] })
    assert.equal(blocked.removed, 0)
    assert.deepEqual(blocked.skipped.map((item) => item.kind), ['locked'])
    assert.ok(onDisk([scenes.image, asr, output]))
  } finally { unlock(sceneLock) }
  const corrupt = put(path.join(scenes.dir, '.lock'), '{')
  const unknown = await post('clear', { confirmed: true, tokens: [tokenOf(partPreview, p1)] })
  assert.equal(unknown.removed, 0)
  assert.deepEqual(unknown.skipped.map((item) => item.kind), ['unreadable'])
  assert.ok(onDisk([scenes.image, asr, output]))
  fs.unlinkSync(corrupt)
  const partClear = await post('clear', { confirmed: true, tokens: [tokenOf(partPreview, p1)] })
  assertSpeechPreserved(preservedSpeech)
  assert.deepEqual(partEntry.contents.asr, [nameOf(asr)])
  assert.ok(partEntry.contents.foreign.includes(nameOf(unproven)))
  assert.ok(partEntry.contents.foreign.includes(nameOf(replaced)))
  checkRemoval(partClear, partEntry.members, [...productFiles(scenes), asr, output])
  assert.ok(onDisk([sourcePath, old.image, old.manifest, ...userFiles, unitMeta, peek.image, at.image]))
  out.part = { files: partClear.removed, bytes: partClear.bytes, sourceKept: fs.existsSync(sourcePath) }

  const whole = await post('preview')
  const wholeEntry = whole.entries.find((entry) => entry.name === oldDir)
  const p2 = nameOf(path.dirname(peek.dir))
  const wholeClear = await post('clear', { confirmed: true, tokens: [tokenOf(whole, oldDir), tokenOf(whole, p2), tokenOf(whole, nameOf(at.dir))] })
  assertSpeechPreserved(preservedSpeech.slice(0, 3))
  checkRemoval(wholeClear, wholeEntry.members, [peek.image, peek.manifest, ...productFiles(at), neighborAsr])
  assert.ok(onDisk([sourcePath, old.image, old.manifest, ...userFiles, fresh, changed, unitMeta]))
  out.whole = { files: wholeClear.removed, bytes: wholeClear.bytes, scopes: ['unit', 'part', 'batch'] }

  const cliUnit = 'BV1zz411c712'
  const cliBatch = makeBatch(cliUnit, 1, '2s')
  const cliExtra = put(path.join(cliBatch.dir, 'pick me.txt'), 'choice')
  const cliKeep = put(path.join(cliBatch.dir, 'untouched.txt'), 'keep')
  const cliSource = put(path.join(path.dirname(cliBatch.dir), 'source.mp4'), 'kept source')
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../look.mjs', import.meta.url)), 'clean',
    '--permanent', ...args], { encoding: 'utf8', timeout: 15_000, env: { ...process.env, BILI_WATCH_CACHE: root } })
  const scopeArg = nameOf(cliBatch.dir)
  const dry = cli('--scope', scopeArg, '--dry-run')
  assert.equal(dry.status, 0, dry.stderr)
  assert.ok(dry.stdout.includes(nameOf(cliBatch.image)) && dry.stdout.includes('保留自行放入或未证文件'), dry.stdout)
  assert.ok(onDisk([...productFiles(cliBatch), cliExtra, cliKeep, cliSource]))
  assert.notEqual(cli('--scope-extra', nameOf(cliExtra)).status, 0)
  assert.notEqual(cli('--scope=').status, 0)
  assert.notEqual(cli('--sc', scopeArg).status, 0)
  const lockedCli = tryLockSync(path.dirname(cliBatch.dir), '.source.lock')
  assert.ok(lockedCli)
  try {
    const denied = cli('--scope', scopeArg)
    assert.notEqual(denied.status, 0)
    assert.match(denied.stderr, /活动任务锁/)
  } finally { unlock(lockedCli) }
  const secondPhysical = put(path.join(root, cliUnit + '_旧标题', 'keep.txt'), 'other copy')
  const ambiguous = cli('--scope', scopeArg)
  assert.notEqual(ambiguous.status, 0)
  assert.match(ambiguous.stderr, /多个物理目录/)
  const expected = [...productFiles(cliBatch), cliExtra].reduce((sum, file) => sum + fs.statSync(file).size, 0)
  const exec = cli('--scope', './' + scopeArg, '--scope-extra', nameOf(cliExtra))
  assert.equal(exec.status, 0, exec.stdout + exec.stderr)
  assert.ok(exec.stdout.includes(`4 个文件 / ${expected} 字节`), exec.stdout)
  assert.ok(gone([...productFiles(cliBatch), cliExtra]))
  assert.ok(onDisk([cliKeep, cliSource, secondPhysical]))
  out.cli = { files: 4, bytes: expected, locked: true, ambiguous: true }

  // 整视频是另一次明确选择，包含自放文件和元数据。先保源，再单独清掉孤立源。
  const video = videos[0]
  const videoBatch = makeBatch(video, 1, '2s')
  const source = put(path.join(root, video, 'frames/p1/source.mp4'), 'media')
  const meta = put(path.join(root, video, 'meta.json'), JSON.stringify({ bv: video, title: '演示视频' }))
  const note = put(path.join(root, video, 'my-note.txt'), 'personal')
  const answer = put(path.join(root, video, 'view.tool.txt'), 'reply')
  const contents = [...productFiles(videoBatch), source, meta, note, answer]
  const snapshot = await post('preview')
  const total = snapshot.entries.find((entry) => entry.name === video).video
  assert.equal(total.title, '演示视频')
  assert.equal(total.dir, path.join(root, video))
  assert.equal(total.files, contents.length)
  assert.equal(total.bytes, contents.reduce((n, file) => n + fs.statSync(file).size, 0))
  const clearVideo = (pv, videoAction) => post('clear', { confirmed: true, tokens: [tokenOf(pv, video)], videoAction })
  const previewRecycle = await post('preview', { deleteMode: 'recycle' })
  const mismatched = await post('clear', { confirmed: true, tokens: [tokenOf(previewRecycle, video)],
    deleteMode: 'recycle', videoAction: 'clear' })
  assert.equal(mismatched.needRepreview, true)
  assert.ok(onDisk(contents))
  const busy = tryLockSync(videoBatch.dir, '.lock')
  assert.ok(busy)
  try {
    const blocked = await clearVideo(snapshot, 'clear')
    assert.equal(blocked.removed, 0)
    assert.equal(blocked.skipped[0].kind, 'locked')
  } finally { unlock(busy) }
  const arrival = put(path.join(root, video, 'later.txt'), 'new')
  const stale = await clearVideo(snapshot, 'clear')
  assert.equal(stale.needRepreview, true)
  assert.ok(onDisk([...contents, arrival]))
  const kept = await clearVideo(await post('preview'), 'keep-source')
  assert.equal(kept.bytes, total.bytes + 3 - total.sourceBytes, JSON.stringify(kept))
  assert.ok(gone([...contents.filter((file) => file !== source), arrival]))
  assert.equal(fs.readFileSync(source, 'utf8'), 'media')
  const cleared = await clearVideo(await post('preview'), 'clear')
  assert.equal(cleared.bytes, total.sourceBytes)
  assert.ok(gone([path.join(root, video)]))
  assert.ok(onDisk([cliKeep, cliSource, secondPhysical]))
  const small = put(path.join(root, video, 'a.txt'), '12345')
  const refused = put(path.join(root, video, 'blocked.txt'), '1')
  const big = put(path.join(root, video, 'large.txt'), '1234567')
  put(mod.depsPathSnapshot().cacheCfg, JSON.stringify({ deleteMode: 'recycle' }))
  const recyclePreview = await post('preview')
  const recycled = await post('clear', { confirmed: true, tokens: [tokenOf(recyclePreview, video)], videoAction: 'clear' }, 'bv', false)
  assert.equal(recycled.bytes, 5)
  assert.equal(recycled.receipt.recycledFiles, 1)
  assert.equal(recycled.receipt.directFiles, 0)
  assert.equal(recycled.receipt.failed.length, 1)
  assert.equal(recycled.receipt.overflow.count, 1)
  assert.ok(gone([small]) && onDisk([refused, big, path.join(tmp, 'recycled-a.txt')]))
  out.video = { files: kept.removed + cleared.removed, bytes: kept.bytes + cleared.bytes }
  console.log('C711_JSON=' + JSON.stringify(out))
} finally {
  if (path.dirname(tmp) === tmpRoot && path.basename(tmp).startsWith('bw-c711-')) fs.rmSync(tmp, { recursive: true, force: true })
}
