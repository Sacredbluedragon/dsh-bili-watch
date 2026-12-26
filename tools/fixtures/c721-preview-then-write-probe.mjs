// C721：隔离 BV/gen 生产路由确认，覆盖外部改写和 CLI 自写凭证两条路径。
// CLI 的 B 站响应、媒体下载和抽帧使用本地替身。锁、路径、落盘、清单及绑定均走产品。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter, once } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { fileIdentity, ledgerFilesOf, readManifest, recordBoundArtifacts, tagDir, writeManifest } from '../../lib/frames.mjs'
import { genFramesDir } from '../../lib/work-unit.mjs'
import { fakeCtx } from './fake-ctx.mjs'

const tmpRoot = fs.realpathSync(os.tmpdir())
const tmp = fs.mkdtempSync(path.join(tmpRoot, 'bw-c721-'))
process.env.DSH_HOME = path.join(tmp, 'home')
process.env.BILI_WATCH_DEPS = path.join(tmp, 'deps')
delete process.env.BILI_WATCH_CACHE
delete process.env.BILI_WATCH_OUT
delete process.env.BILI_WATCH_PROJ

const put = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, value)
  return file
}
const out = { fatal: null }
const children = new Map()
let worker

try {
  fs.mkdirSync(process.env.BILI_WATCH_DEPS, { recursive: true })
  let route
  const mod = await import('../../index.js')
  mod.apply(fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } }))
  const { cacheDir } = await import('../../lib/cache-path.mjs')
  const root = fs.realpathSync(cacheDir())
  assert.ok(path.relative(tmp, root).startsWith('home' + path.sep), '实际缓存根未隔离')
  const config = mod.depsPathSnapshot().cacheCfg
  assert.equal(path.dirname(config), process.env.BILI_WATCH_DEPS, '依赖配置未隔离')
  put(config, JSON.stringify({ autoClean: false, deleteMode: 'permanent' }))
  let lastReply
  const post = async (suffix, body = {}, family = 'bv', expectOk = true) => {
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = `/api/bili-watch/cache/${family}/${suffix}`
    req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
    req.socket = { remoteAddress: '127.0.0.1' }
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (raw) => { reply = JSON.parse(raw) } })
    setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await handling
    assert.equal(reply?.ok, expectOk, JSON.stringify(reply))
    lastReply = reply
    return reply.data
  }
  const client = fs.readFileSync(new URL('../../client.js', import.meta.url), 'utf8')
  const formatter = client.match(/^function fmtGenClearMsg\([^\n]+\{\r?\n[\s\S]*?^}/m)?.[0]
  assert.ok(formatter, '找不到生产面板回执函数')
  const fmt = new Function(`${formatter}\nreturn fmtGenClearMsg`)()
  const panelText = () => fmt(lastReply.data, lastReply, (bytes) => `${bytes} B`)
  const nameOf = (file) => path.relative(root, file).replaceAll(path.sep, '/')
  const setup = (bv, unit, count) => {
    const dir = tagDir(path.join(root, unit), 1, '2s')
    const frames = Array.from({ length: count }, (_, i) => put(path.join(dir, `${bv}-0${i + 1}.jpg`), `frame-0${i + 1}`))
    writeManifest(dir, { ok: true, bv, p: 1, frames: count, step: 2, scene: false,
      files: frames.map((file) => path.basename(file)) })
    recordBoundArtifacts(dir, frames.map((file) => ({ name: path.basename(file), ...fileIdentity(file) })))
    return { dir, frames }
  }
  const tokenFor = (preview, dir) => {
    const token = preview.tokens.find((t) => t.split('|')[0] === nameOf(dir))
    assert.ok(token, `预览没列出批次：${JSON.stringify(preview.tokens)}`)
    return token
  }
  const previewFor = async (family, dir) => {
    const preview = await post('preview', {}, family)
    const entry = preview.entries.find((entry) => entry.name === nameOf(dir))
    assert.ok(entry, `预览未返回 ${nameOf(dir)}`)
    return { preview, entry, token: tokenFor(preview, dir) }
  }
  const confirm = (family, token, extraTokens, expectOk, sourceTokens) => post('clear',
    { confirmed: true, tokens: [].concat(token), ...(extraTokens && { extraTokens }), ...(sourceTokens && { sourceTokens }) },
    family, expectOk)
  const credentials = (dir) => ['manifest.json', 'meta.json'].map((file) => path.join(dir, file))
  const batchFiles = (dir) => [...readManifest(dir).files.map((name) => path.join(dir, name)), ...credentials(dir)]
  const snap = (files) => new Map(files.map((file) => [file, fileIdentity(file)]))
  const assertUnchanged = (expected) => {
    for (const [file, identity] of expected) assert.deepEqual(fileIdentity(file), identity, nameOf(file))
  }
  const assertRemoved = (clear, expected) => {
    const bytes = [...expected.values()].reduce((n, identity) => n + identity.bytes, 0)
    assert.deepEqual([clear.removed, clear.bytes, clear.receipt.removedFiles, clear.receipt.bytes,
      clear.receipt.directFiles, clear.receipt.removedItems], [expected.size, bytes, expected.size, bytes, expected.size, null])
    assert.deepEqual(clear.failed, [])
    for (const file of expected.keys()) assert.ok(!fs.existsSync(file), `仍在磁盘：${nameOf(file)}`)
    if (clear.removedPaths) assert.deepEqual(clear.removedPaths.toSorted(), [...expected.keys()].map(nameOf).toSorted())
    return { files: expected.size, bytes }
  }
  const assertChanged = (clear, files) => {
    assert.equal(clear.needRepreview, true)
    for (const file of files) {
      assert.ok(clear.receipt.changed.some(({ name }) => name === nameOf(file)), JSON.stringify(clear.receipt))
    }
    assert.match(panelText(), /请重新预览/)
  }
  const assertBound = (dir, count, expectedRevision) => {
    const names = readManifest(dir).files
    assert.equal(names.length, count)
    const bound = ledgerFilesOf(dir).shaVerified
    assert.ok(names.every((name) => bound.has(name)), JSON.stringify({ names, bound: [...bound] }))
    assert.ok(!fs.existsSync(path.join(dir, '.lock')), '写端结束后未释放批次锁')
    if (expectedRevision) {
      assert.deepEqual(names.map(n => fs.readFileSync(path.join(dir, n), 'utf8')).sort(),
        Array.from({ length: count }, (_, i) => `C721 ${expectedRevision} frame ${i + 1}`).sort())
      assert.ok(!fs.readdirSync(dir).some(n => n.startsWith('.grab-tmp-')), '写端结束后不得遗留暂存目录')
    }
    return names
  }
  const summarize = (clear, dir, frames) => ({
    removed: clear.removed, bytes: clear.bytes, needRepreview: clear.needRepreview,
    skipped: (clear.skipped || []).map((s) => ({ kind: s.kind, name: s.name, why: s.why })),
    removedPaths: (clear.removedPaths || []).map((p) => path.basename(p)),
    framesLeft: frames.map((f) => path.basename(f)).filter((n) => fs.existsSync(path.join(dir, n))),
    manifestLeft: fs.existsSync(path.join(dir, 'manifest.json')),
    metaLeft: fs.existsSync(path.join(dir, 'meta.json')),
  })

  // 场景一：预览后追加第 4 帧并重写 manifest
  const s1 = setup('BV1zz411c721', 'BV1zz411c721_预览后写入', 3)
  const p1 = await previewFor('bv', s1.dir)
  const extra = put(path.join(s1.dir, 'BV1zz411c721-04.jpg'), 'frame-04')
  writeManifest(s1.dir, { ok: true, bv: 'BV1zz411c721', p: 1, frames: 4, step: 2, scene: false,
    files: [...s1.frames, extra].map((file) => path.basename(file)) })
  const originalMembers = snap(s1.frames)
  const newFrame = snap([extra])
  const c1 = await confirm('bv', p1.token)
  assertRemoved(c1, originalMembers)
  assertUnchanged(newFrame)
  assertChanged(c1, [credentials(s1.dir)[0]])
  out.append = { previewFiles: p1.entry.files, ...summarize(c1, s1.dir, s1.frames), panelText: panelText(),
    newFrameLeft: fs.existsSync(extra),
    manifestFrames: JSON.parse(fs.readFileSync(path.join(s1.dir, 'manifest.json'), 'utf8')).files.length,
    framesOnDisk: [...s1.frames, extra].filter((f) => fs.existsSync(f)).length }

  // 场景二：预览后原地改写已列帧
  const s2 = setup('BV1zz411c722', 'BV1zz411c722_改写', 3)
  const p2 = await previewFor('bv', s2.dir)
  put(s2.frames[0], 'rewritten-after-preview')
  const surviving = snap([s2.frames[0], ...credentials(s2.dir)])
  const unchangedPeers = snap(s2.frames.slice(1))
  const c2 = await confirm('bv', p2.token)
  assertRemoved(c2, unchangedPeers)
  assertUnchanged(surviving)
  assertChanged(c2, [s2.frames[0]])
  out.rewrite = { previewFiles: p2.entry.files, ...summarize(c2, s2.dir, s2.frames),
    rewrittenContent: fs.existsSync(s2.frames[0]) ? fs.readFileSync(s2.frames[0], 'utf8') : null }

  // 断言：预览时列出的帧按授权处置，预览后新增/改写的产物一律保留。
  assert.equal(out.append.removed, 3, JSON.stringify(out.append))
  assert.deepEqual(out.append.removedPaths.sort(), ['BV1zz411c721-01.jpg', 'BV1zz411c721-02.jpg', 'BV1zz411c721-03.jpg'])
  assert.equal(out.append.newFrameLeft, true, '预览后追加的新帧不得被删')
  assert.equal(out.append.needRepreview, true, '追加新帧后应要求重新预览')
  assert.ok(out.append.skipped.some((s) => s.kind === 'changed' && /manifest\.json$/.test(s.name)),
    'manifest 被写端重写后应报 changed 保留')
  assert.equal(out.append.manifestFrames, 4)
  assert.equal(out.append.framesOnDisk, 1, '盘上应只剩预览后新增的那一帧')
  assert.equal(out.rewrite.removed, 2, JSON.stringify(out.rewrite))
  assert.deepEqual(out.rewrite.removedPaths.sort(), ['BV1zz411c722-02.jpg', 'BV1zz411c722-03.jpg'])
  assert.equal(out.rewrite.rewrittenContent, 'rewritten-after-preview', '预览后改写的帧内容必须原样保留')
  assert.ok(out.rewrite.skipped.some((s) => s.kind === 'changed' && /BV1zz411c722-01\.jpg$/.test(s.name)),
    '改写的帧应被点名 changed')
  assert.equal(out.rewrite.needRepreview, true)
  // 无旧绑定的新路径可按逐名清单兼容。已有绑定的同名改写则由旧绑定反证，默认无法删。
  assert.equal(ledgerFilesOf(s1.dir).shaVerified.has(path.basename(extra)), false)
  const residual = await previewFor('bv', s1.dir)
  const residualMembers = snap([extra, ...credentials(s1.dir)])
  assert.deepEqual(residual.entry.members.map(({ name }) => name).toSorted(),
    [...residualMembers.keys()].map(nameOf).toSorted())
  const residualClear = await confirm('bv', residual.token)
  out.manifestOnlyRetry = assertRemoved(residualClear, residualMembers)
  assert.equal(residualClear.needRepreview, false)
  const unbound = await previewFor('bv', s2.dir)
  assert.equal(ledgerFilesOf(s2.dir).shaVerified.has(path.basename(s2.frames[0])), false)
  const extraChoice = unbound.preview.foreign.find(({ name }) => name === nameOf(s2.frames[0]))
  assert.ok(extraChoice)
  assert.ok(!unbound.entry.members.some(({ name }) => name === extraChoice.name))
  const defaultClear = await confirm('bv', unbound.token)
  out.unboundRetry = assertRemoved(defaultClear, new Map())
  assertUnchanged(surviving)
  assert.ok(defaultClear.receipt.retained.some(({ name }) => name === extraChoice.name))
  const explicit = await previewFor('bv', s2.dir)
  const explicitExtra = explicit.preview.foreign.find(({ name }) => name === extraChoice.name)
  const explicitClear = await confirm('bv', explicit.token, [explicitExtra.token])
  out.explicitExtra = assertRemoved(explicitClear, new Map([[s2.frames[0], surviving.get(s2.frames[0])]]))
  for (const file of credentials(s2.dir)) assert.deepEqual(fileIdentity(file), surviving.get(file))

  // 真 CLI，只替换 B 站响应和外部媒体程序。用后者的调用点暂挂实际写进程。
  worker = new Worker(new URL('./c549-mock-server.mjs', import.meta.url))
  const [{ port, bv }] = await once(worker, 'message', { signal: AbortSignal.timeout(10_000) })
  const look = fileURLToPath(new URL('../look.mjs', import.meta.url))
  const bvMock = new URL('./bili-mock-preload.mjs', import.meta.url).href
  const writerPreload = new URL('./c721-writer-preload.mjs', import.meta.url).href
  const ffmpeg = put(path.join(tmp, 'ffmpeg.exe'), '')
  const ytdlp = put(path.join(tmp, 'yt-dlp.exe'), '')
  let invocation = 0
  const startWriter = (source, { step = 2, page, count = 3, revision = 'original', fresh = false, pause, watchLock } = {}) => {
    const marker = path.join(tmp, 'writer-' + ++invocation)
    const child = spawn(process.execPath, ['--import', bvMock, '--import', writerPreload, look, 'frames', source,
      '--step', String(step), '--ffmpeg', ffmpeg, ...(page ? ['--p', String(page)] : []), ...(fresh ? ['--fresh'] : [])], {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
      env: { ...process.env, BILI_WATCH_CACHE: root, BILI_WATCH_YTDLP: ytdlp,
        BW_MOCK_PORT: String(port), C721_FFMPEG: ffmpeg, C721_YTDLP: ytdlp, C721_MARKER: marker,
        C721_REVISION: revision, C721_FRAMES: String(count), C721_PAUSE: pause ?? '', C721_WATCH_LOCK: watchLock ?? '' },
    })
    let output = ''
    for (const pipe of [child.stdout, child.stderr]) pipe.on('data', (chunk) => { output += chunk })
    const done = new Promise((resolve) => {
      child.once('error', (error) => resolve({ error }))
      child.once('close', (code, signal) => resolve({ code, signal }))
    })
    children.set(child, done)
    void done.then(() => children.delete(child))
    return { child, done, marker, output: () => output }
  }
  const finished = async (run) => {
    const exit = await run.done
    assert.equal(exit.code, 0, JSON.stringify(exit) + '\n' + run.output())
  }
  const whilePaused = async (run, phase, check) => {
    try {
      const deadline = Date.now() + 10_000
      while (!fs.existsSync(run.marker)) {
        assert.ok(children.has(run.child), '写端未到同步点：' + run.output())
        assert.ok(Date.now() < deadline, '未按时到达写端同步点')
        await delay(15)
      }
      assert.deepEqual(JSON.parse(fs.readFileSync(run.marker, 'utf8')), { pid: run.child.pid, phase })
      return await check()
    } finally {
      put(run.marker + '.resume', 'continue')
    }
  }
  const lockOwnedBy = (lock, pid) => assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).pid, pid)
  const waitWriterSync = (run, phase) => {
    const deadline = Date.now() + 8000
    const sleep = new Int32Array(new SharedArrayBuffer(4))
    while (!fs.existsSync(run.marker)) {
      assert.ok(Date.now() < deadline, `真实写端未到达同步点 ${phase}`)
      Atomics.wait(sleep, 0, 0, 15)
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(run.marker, 'utf8')), { pid: run.child.pid, phase })
  }
  const bvDir = tagDir(path.join(root, bv), 1, '2s')
  await finished(startWriter(bv))
  assertBound(bvDir, 3)
  const bvOriginal = snap(batchFiles(bvDir))
  const oldBv = await previewFor('bv', bvDir)
  const refresh = startWriter(bv, { count: 4, revision: 'refreshed', fresh: true, pause: 'frames' })
  out.bvLiveLock = await whilePaused(refresh, 'frames', async () => {
    lockOwnedBy(path.join(bvDir, '.lock'), refresh.child.pid)
    assertUnchanged(bvOriginal)
    const clear = await confirm('bv', oldBv.token)
    assertRemoved(clear, new Map())
    assertUnchanged(bvOriginal)
    assert.ok(clear.receipt.retained.some(({ kind, name }) => kind === 'locked' && name === nameOf(bvDir)))
    return { removed: clear.removed, reason: 'locked' }
  })
  await finished(refresh)
  assertBound(bvDir, 4)
  const bvNew = snap(batchFiles(bvDir))
  const staleBv = await confirm('bv', oldBv.token)
  out.bvWriterStale = assertRemoved(staleBv, new Map())
  assertUnchanged(bvNew)
  assertChanged(staleBv, [...bvOriginal.keys()])
  assert.ok(!staleBv.receipt.changed.some(({ name }) => name.endsWith('-04.jpg')), '新增帧不在冻结清单')
  const newBv = await previewFor('bv', bvDir)
  const reapplyBv = await confirm('bv', newBv.token)
  out.bvWriterRetry = assertRemoved(reapplyBv, bvNew)
  assert.equal(reapplyBv.needRepreview, false)

  const genTarget = (url, step) => genFramesDir(root, 'gen-' + createHash('sha256').update(url).digest('hex').slice(0, 10), step)
  const batchUrl = 'https://example.com/c721-batch'
  const genBatch = genTarget(batchUrl, 2)
  await finished(startWriter(batchUrl))
  const genNames = assertBound(genBatch, 3)
  // 预览前造出少帧的旧批次，让真实 gen 命令走未命中重建。
  for (const file of genNames.slice(1)) fs.unlinkSync(path.join(genBatch, file))
  const originalGen = snap([path.join(genBatch, genNames[0]), ...credentials(genBatch)])
  const oldGen = await previewFor('gen', genBatch)
  const fill = startWriter(batchUrl, { count: 4, revision: 'rebuilt', pause: 'download' })
  let sourceLock
  out.genLiveLock = await whilePaused(fill, 'download', async () => {
    const unit = path.dirname(path.dirname(genBatch))
    const runDir = path.join(unit, 'source')
    const runs = fs.readdirSync(runDir)
    assert.equal(runs.length, 1)
    sourceLock = path.join(runDir, runs[0], '.source-download.lock')
    lockOwnedBy(sourceLock, fill.child.pid)
    assert.ok(!fs.existsSync(path.join(genBatch, '.lock')), '下载阶段尚未取得结果锁')
    const clear = await confirm('gen', oldGen.token, undefined, false)
    assert.equal(clear.removed, 0)
    assert.equal(clear.locked, true)
    assertUnchanged(originalGen)
    assert.match(panelText(), /活动任务锁/)
    return { removed: clear.removed, reason: 'source-download-lock' }
  })
  await finished(fill)
  assert.ok(!fs.existsSync(sourceLock), 'gen 写端结束后未释放下载锁')
  assertBound(genBatch, 4)
  const genNew = snap(batchFiles(genBatch))
  const staleGen = await confirm('gen', oldGen.token)
  out.genBatchStale = assertRemoved(staleGen, new Map())
  assertUnchanged(genNew)
  assertChanged(staleGen, [...originalGen.keys()])
  const newGen = await previewFor('gen', genBatch)
  const reapplyGen = await confirm('gen', newGen.token)
  out.genBatchRetry = assertRemoved(reapplyGen, genNew)
  assert.equal(reapplyGen.needRepreview, false)

  // 整单元预览后添一个兄弟批次，不改任何已列文件。第一次确认仍限冻结清单。
  const unitUrl = 'https://example.com/c721-unit'
  const firstBatch = genTarget(unitUrl, 2)
  const secondBatch = genTarget(unitUrl, 5)
  await finished(startWriter(unitUrl))
  assertBound(firstBatch, 3)
  const originalUnit = snap(batchFiles(firstBatch))
  const unit = path.dirname(path.dirname(firstBatch))
  const oldUnit = await previewFor('gen', unit)
  await finished(startWriter(unitUrl, { step: 5, revision: 'second-batch' }))
  assertBound(secondBatch, 3)
  const newUnitBatch = snap(batchFiles(secondBatch))
  const clearUnit = await confirm('gen', oldUnit.token)
  out.genUnitAppend = { ...assertRemoved(clearUnit, originalUnit), needRepreview: clearUnit.needRepreview,
    preservedNewFiles: newUnitBatch.size, panelText: panelText() }
  assertUnchanged(newUnitBatch)
  assert.equal(clearUnit.needRepreview, false)
  assert.deepEqual(clearUnit.receipt.changed, [])
  assert.ok(!/请重新预览|保留/.test(out.genUnitAppend.panelText))
  const newUnit = await previewFor('gen', unit)
  const finishUnit = await confirm('gen', newUnit.token)
  out.genUnitNoChange = assertRemoved(finishUnit, newUnitBatch)
  assert.equal(finishUnit.needRepreview, false)
  const clearWithWaitingWriter = async ({ family, source, dir, tokens, expected, writerOpts }) => {
    const old = snap(batchFiles(dir).filter((file) => fs.existsSync(file)))
    const lock = path.join(dir, '.lock')
    const reached = []
    const rm = fs.rmSync
    let late
    let hookError
    let lockOwner
    let cleared
    let result
    try {
      fs.rmSync = (file, ...args) => {
        if (!old.has(file)) return rm(file, ...args)
        try {
          const holder = JSON.parse(fs.readFileSync(lock, 'utf8'))
          assert.equal(holder.pid, process.pid)
          lockOwner ??= holder.owner
          assert.equal(holder.owner, lockOwner)
          if (!late) {
            late = startWriter(source, { ...writerOpts, count: 4, revision: 'after-clear',
              pause: 'lock-busy', watchLock: lock })
            waitWriterSync(late, 'lock-busy')
            assertUnchanged(old)
            assert.deepEqual(fs.readdirSync(dir).toSorted(), [...old.keys()].map((file) => path.basename(file)).concat('.lock').toSorted())
          }
          const result = rm(file, ...args)
          reached.push(path.basename(file))
          return result
        } catch (error) {
          hookError = error
          throw error
        }
      }
      syncBuiltinESMExports()
      cleared = await confirm(family, tokens)
      if (hookError) throw hookError
      assert.ok(late && lockOwner, '未到达晚启动写端的同步点')
      assert.deepEqual(reached.toSorted(), [...old.keys()].map((file) => path.basename(file)).toSorted())
      // 本样本中 gen 收掉已空批次；BV 保留空壳。两者均不能遗留锁，其他读取错误照常抛出。
      if (family === 'gen') assert.equal(fs.lstatSync(dir, { throwIfNoEntry: false }), undefined, '已清空的 gen 批次应收壳')
      else assert.deepEqual(fs.readdirSync(dir), [], '清理结束应已释放锁，且当时写端仍在等待')
      assert.equal(cleared.needRepreview, false)
      result = { ...assertRemoved(cleared, expected ?? old), writerContended: true }
    } finally {
      fs.rmSync = rm
      syncBuiltinESMExports()
      if (late) put(late.marker + '.resume', 'continue')
    }
    await finished(late)
    const newNames = assertBound(dir, 4, 'after-clear')
    assert.deepEqual(newNames.toSorted(), fs.readdirSync(dir).filter((name) => name.endsWith('.jpg')).toSorted())
    return { ...result, writtenAfterRelease: newNames.length }
  }
  out.cleanerFirst = {}
  for (const [family, source, dir] of [
    ['bv', bv, bvDir],
    ['gen', batchUrl, genBatch],
  ]) {
    await finished(startWriter(source, { fresh: family === 'bv' }))
    const names = assertBound(dir, 3)
    if (family === 'gen') {
      // gen 进入正常重建路径，无需改变命令的缓存命中语义。
      const missing = path.join(dir, names.at(-1))
      fs.unlinkSync(missing)
      const writerFirst = startWriter(source, { pause: 'frames', revision: 'writer-first' })
      const beforeWrite = snap(batchFiles(dir).filter((file) => fs.existsSync(file)))
      const frozen = await previewFor(family, dir)
      out.genBatchLiveLock = await whilePaused(writerFirst, 'frames', async () => {
        lockOwnedBy(path.join(dir, '.lock'), writerFirst.child.pid)
        const clear = await confirm(family, frozen.token, undefined, false)
        assert.equal(clear.removed, 0)
        assert.equal(clear.locked, true)
        assertUnchanged(beforeWrite)
        assert.equal(fs.existsSync(missing), false)
        return { removed: clear.removed, reason: 'locked' }
      })
      await finished(writerFirst)
      assertBound(dir, 3)
      fs.unlinkSync(missing)
    }
    const selected = await previewFor(family, dir)
    out.cleanerFirst[family] = await clearWithWaitingWriter({ family, source, dir, tokens: selected.token,
      writerOpts: { fresh: family === 'bv' } })
  }
  const failFrameThenRetry = async (dir, selection) => {
    const blockedFrame = path.join(dir, readManifest(dir).files[0])
    const blockedIdentity = fileIdentity(blockedFrame)
    const beforeFailure = await previewFor('bv', selection)
    const realRemove = fs.rmSync
    try {
      fs.rmSync = (file, ...args) => {
        if (file !== blockedFrame) return realRemove(file, ...args)
        lockOwnedBy(path.join(dir, '.lock'), process.pid)
        throw Object.assign(new Error('模拟目标暂时无法删除'), { code: 'EBUSY' })
      }
      syncBuiltinESMExports()
      const failure = await confirm('bv', beforeFailure.token, undefined, false)
      assert.deepEqual(failure.receipt.failed.map(({ name }) => name), [nameOf(blockedFrame)])
      assert.equal(failure.removed, 3)
    } finally {
      fs.rmSync = realRemove
      syncBuiltinESMExports()
    }
    assert.ok(!fs.existsSync(path.join(dir, '.lock')))
    assert.deepEqual(fileIdentity(blockedFrame), blockedIdentity)
    const retryScope = await previewFor('bv', selection)
    const retryMembers = snap([blockedFrame, ...credentials(dir)])
    return assertRemoved(await confirm('bv', retryScope.token), retryMembers)
  }
  out.batchLockFailureRetry = await failFrameThenRetry(bvDir, bvDir)

  const clearWithLateBusyBatch = async ({ family, source, dir, ancestor, tokens, writerOpts, kept, removed, sourceToken }) => {
    const lock = path.join(dir, '.lock')
    const write = fs.writeFileSync
    let contender
    let result
    try {
      fs.writeFileSync = (file, value, opts) => {
        if (file === lock && opts?.flag === 'wx' && !contender) {
          // Entrypoint checks already ran. Let the actual writer win the O_EXCL race.
          contender = startWriter(source, { ...writerOpts, count: 4, revision: 'late-writer-first', pause: 'frames' })
          waitWriterSync(contender, 'frames')
          lockOwnedBy(lock, contender.child.pid)
        }
        return write(file, value, opts)
      }
      syncBuiltinESMExports()
      const cleared = await confirm(family, tokens, undefined, true, sourceToken && [sourceToken])
      assert.ok(contender, '清理未尝试取得冻结批次的锁')
      lockOwnedBy(lock, contender.child.pid)
      assert.equal(cleared.receipt.retained.filter(({ kind, name }) => kind === 'locked' && name === nameOf(dir)).length, 1)
      assertUnchanged(kept)
      result = assertRemoved(cleared, removed)
      if (sourceToken) {
        const [report] = cleared.sourceReport
        assert.equal(report.canDelete, true, JSON.stringify(report))
        assert.equal(report.removed, false)
        assert.equal(report.reason, 'lock')
        result.sourceKept = true
      }
      const prechecked = await confirm(family, tokens, undefined, family === 'bv')
      assert.equal(prechecked.removed, 0)
      if (family === 'bv') {
        assert.ok(prechecked.receipt.retained.some(({ kind, name }) => kind === 'locked' && name === nameOf(ancestor)))
      } else assert.equal(prechecked.locked, true)
      assertUnchanged(kept)
      result.precheckPreserved = true
    } finally {
      fs.writeFileSync = write
      syncBuiltinESMExports()
      if (contender) put(contender.marker + '.resume', 'continue')
    }
    await finished(contender)
    assertBound(dir, 4, 'late-writer-first')
    return result
  }

  out.ancestorBatchLocks = {}
  for (const [scope, family, source, page] of [
    ['bvPart', 'bv', bv, 2],
    ['bvUnit', 'bv', bv, 3],
    ['genUnit', 'gen', 'https://example.com/c723-ancestor'],
  ]) {
    const dirFor = (step) => family === 'bv' ? tagDir(path.join(root, bv), page, `${step}s`) : genTarget(source, step)
    const dir = dirFor(2)
    const other = dirFor(5)
    const ancestor = scope === 'bvPart' ? path.dirname(dir) : family === 'bv' ? path.join(root, bv)
      : path.dirname(path.dirname(dir))
    await finished(startWriter(source, { page }))
    await finished(startWriter(source, { page, step: 5 }))
    const names = assertBound(dir, 3)
    const missing = path.join(dir, names.at(-1))
    fs.unlinkSync(missing)
    const initial = await previewFor(family, ancestor)
    const sourceFile = path.join(path.dirname(dir), 'source.mp4')
    const sourceToken = scope === 'bvPart'
      ? initial.preview.sources.find(({ name }) => name === nameOf(sourceFile))?.token : undefined
    if (scope === 'bvPart') assert.ok(sourceToken, '分 P 测试缺显式源 token')
    const busy = await clearWithLateBusyBatch({ family, source, dir, ancestor, writerOpts: { page },
      tokens: initial.token, removed: snap(batchFiles(other)),
      kept: snap(batchFiles(dir).filter((file) => fs.existsSync(file)).concat(sourceToken ? [sourceFile] : [])), sourceToken })

    fs.unlinkSync(missing)
    const waiting = await previewFor(family, ancestor)
    await finished(startWriter(source, { page, step: 7, revision: 'new-batch-after-preview' }))
    const newcomer = dirFor(7)
    const lateFiles = snap(batchFiles(newcomer))
    const guarded = await clearWithWaitingWriter({ family, source, dir, writerOpts: { page }, tokens: waiting.token })
    assertUnchanged(lateFiles)
    const retry = await previewFor(family, ancestor)
    const expected = snap([...batchFiles(dir), ...lateFiles.keys()])
    const normal = await confirm(family, [retry.token, tokenFor(retry.preview, dir)])
    assert.equal(normal.needRepreview, false)
    const ancestorFirst = assertRemoved(normal, expected)
    await finished(startWriter(source, { page, count: 4, revision: 'after-clear' }))
    await finished(startWriter(source, { page, step: 7, revision: 'new-batch-after-preview' }))
    const reverse = await previewFor(family, ancestor)
    const expectedReverse = snap([...batchFiles(dir), ...batchFiles(newcomer)])
    const childFirst = assertRemoved(await confirm(family, [tokenFor(reverse.preview, dir), reverse.token]), expectedReverse)
    assert.deepEqual(childFirst, ancestorFirst)
    out.ancestorBatchLocks[scope] = { busy, guarded, newBatchKept: lateFiles.size, ancestorFirst, childFirst }
    if (scope === 'bvPart') {
      await finished(startWriter(source, { page, count: 4 }))
      out.ancestorFailureRetry = await failFrameThenRetry(dir, ancestor)
    }
  }
  out.verdict = 'C721_OK'
} catch (error) {
  out.fatal = String(error?.stack || error)
} finally {
  for (const child of children.keys()) child.kill()
  await Promise.all(children.values())
  if (worker) await worker.terminate()
  try {
    const resolved = fs.realpathSync(tmp)
    if (resolved === tmp && path.dirname(resolved) === tmpRoot && path.basename(resolved).startsWith('bw-c721-')) {
      fs.rmSync(resolved, { recursive: true, force: true })
    }
  } catch {}
  process.stdout.write('C721_JSON=' + JSON.stringify(out))
}
