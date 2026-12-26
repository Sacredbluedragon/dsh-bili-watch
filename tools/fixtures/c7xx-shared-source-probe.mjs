/**
 * B-2「共享源可选」实证夹具（隔离根，直删与注入回收，无真实回收站操作）。
 *
 * 骨架照 c7xx-bv-recycle-real-probe.mjs：mkdtemp 隔离根 + DSH_HOME/BILI_WATCH_DEPS
 * + 删 BILI_WATCH_CACHE + mod.apply(fakeCtx) 拿 route + cacheDir() + post(req EventEmitter)。
 * 默认按 permanent 直删隔离样本。注入回收的场景显式传 recycle，记录容量与实际移出。
 *
 * 基础场景：
 *   s1 默认保留       —— source + 单 2s 批次，clear 只传 batch token，不传 sourceTokens
 *   s2 显式选源+单依赖同删 —— source + 单 2s 批次，传 batch + source token
 *   s3 部分依赖保留   —— source + 2s/3s 两批，只传 2s batch + source token
 *   s4 全依赖同次清理 —— source + 2s/3s 两批，传两个 batch + source token
 *   s5 活锁保护       —— source + 单 2s 批次，p1 下造 .source.lock 活锁，传 batch + source token
 *   s6 回执与磁盘相符 —— 复用 s4 的删除结果逐条核对
 *   s7–s11 注入回收 —— 局部成功、分 P 独立、容量、残留凭证、重试及执行中变化
 *
 * stdout 一行 C7XX_SHARED_SOURCE_JSON=...，verdict 全绿=C711_SHARED_SOURCE_OK，
 * 任一情形不符=C711_SHARED_SOURCE_ERROR；末尾 fs.rmSync(tmp) 清掉临时根。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'
import { fileIdentity, recordBoundArtifacts, tagDir, writeManifest } from '../../lib/frames.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { fakeCtx } from './fake-ctx.mjs'

const tempPrefix = 'c7xx-shared-source-'
const systemTemp = os.tmpdir()
const projectRoot = fileURLToPath(new URL('../../', import.meta.url))
// 生产在调用注入回收前仍会拒绝超过 260 字符的路径。给最深的帧样本预留空间。
const recycleMember = path.join('home', 'bili-watch', SPECIAL_ROOT_NAME,
  'BV1zz411c707', 'frames', 'p1', '2s', 'BV1zz411c707-01.jpg')
function makeFixtureTemp() {
  const problems = []
  for (const candidate of [systemTemp, projectRoot]) {
    try {
      const parent = fs.realpathSync(candidate)
      const prefix = path.join(parent, tempPrefix)
      if (path.join(prefix + 'XXXXXX', recycleMember).length > 260) {
        problems.push(`${parent} 回收样本路径超过 260 字符`)
        continue
      }
      return { tmpRoot: parent, tmp: fs.mkdtempSync(prefix) }
    } catch (error) {
      problems.push(`${candidate} ${error.code || error.message}`)
    }
  }
  assert.fail(`C712 找不到可写且足够短的隔离目录。 ${problems.join('；')}`)
}
const { tmpRoot, tmp } = makeFixtureTemp()
process.env.DSH_HOME = path.join(tmp, 'home')
process.env.BILI_WATCH_DEPS = path.join(tmp, 'deps')
delete process.env.BILI_WATCH_CACHE
const put = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, value)
  return file
}
const nameRel = (root, file) => path.relative(root, file).replace(/\\/g, '/')
const onDisk = (file) => fs.existsSync(file)
const out = { meta: { deleteMode: 'permanent', probeInjected: true,
  tempLength: systemTemp.length, recycleMemberPathLength: path.join(tmp, recycleMember).length } }

try {
  let route
  let recycleScenario
  const mod = await import('../../index.js')
  mod.apply(fakeCtx({ base: {
    biliWatchRecycleProbe: {
      capacityMB() { recycleScenario.capacityChecks++; return 1 },
      binCount() {
        recycleScenario.usageChecks++
        return { ok: true, count: 0, size: 1048576 - recycleScenario.room }
      },
      recycle(file) {
        recycleScenario.attempts.push(file)
        if (recycleScenario.fail?.(file)) return { ok: false, why: '隔离夹具模拟回收失败' }
        fs.unlinkSync(file)
        recycleScenario.afterMove?.(file)
        return { ok: true }
      },
    },
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } }))
  const { cacheDir } = await import('../../lib/cache-path.mjs')
  const root = cacheDir()
  assert.ok(nameRel(tmp, fs.realpathSync(root)).startsWith('home/'), '缓存根没落在隔离根内')
  out.meta.root = root
  // permanent 直删隔离样本，post body 不传 deleteMode，让配置生效。
  const cfgPath = mod.depsPathSnapshot().cacheCfg
  put(cfgPath, JSON.stringify({ deleteMode: 'permanent' }))

  const post = async (suffix, body = {}, expectOk = true) => {
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = `/api/bili-watch/cache/bv/${suffix}`
    req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
    req.socket = { remoteAddress: '127.0.0.1' }
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (raw) => { reply = JSON.parse(raw) } })
    setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await handling
    assert.equal(reply?.ok, expectOk, JSON.stringify(reply))
    return reply.data
  }
  const tokenOf = (preview, name) => {
    const token = preview.tokens.find((token) => token.split('|')[0] === name)
    assert.ok(token, `无 scope token: ${name}`)
    return token
  }
  const sourceTokenOf = (preview, sourceName) => {
    const src = (preview.sources || []).find((s) => s.name === sourceName)
    assert.ok(src, `无共享源候选: ${sourceName}`)
    return src.token
  }
  // 在指定的 P 下造若干批次（每批一帧 jpg + manifest + meta）及共享源。
  // 返回 sourceRel/sourcePath、batches=[{tag,token,dir,name,rel}]，以及 preview 原始对象。
  const makeUnit = async (bv, tags, { p = 1, frameSize, sourceSize } = {}) => {
    const unitDir = path.join(root, bv)
    const partDir = path.join(unitDir, 'frames', `p${p}`)
    const batches = []
    for (const tag of tags) {
      const dir = tagDir(path.join(root, bv), p, tag)
      const leaf = `${bv.slice(0, 12)}-01.jpg`
      const image = put(path.join(dir, leaf), frameSize === undefined ? `frame:${bv}/p${p}/${tag}` : Buffer.alloc(frameSize, 1))
      // bvBatchContract 要求 tag === step+'s'（见 cache-own.mjs:1479）：3s 批次必须写 step:3，
      // 否则 manifest 被判 foreign、帧无 binding、残留触发 retained。
      writeManifest(dir, { ok: true, bv: bv.slice(0, 12), p, frames: 1,
        step: Number.parseFloat(tag), scene: false, files: [leaf] })
      recordBoundArtifacts(dir, [{ name: leaf, ...fileIdentity(image) }])
      batches.push({ tag, dir, name: nameRel(root, dir), rel: nameRel(root, dir),
        files: [image, path.join(dir, 'manifest.json'), path.join(dir, 'meta.json')] })
    }
    const sourcePath = put(path.join(partDir, 'source.mp4'), sourceSize === undefined ? `source:${bv}` : Buffer.alloc(sourceSize, 2))
    const sourceRel = nameRel(root, sourcePath)
    const preview = await post('preview')
    for (const b of batches) b.token = tokenOf(preview, b.name)
    const sourceToken = sourceTokenOf(preview, sourceRel)
    return { bv, unitDir, partDir, sourcePath, sourceRel, sourceToken, preview, batches }
  }
  const srcEntry = (data, unit) => (data.sourceReport || []).find((e) => e.name === unit.sourceRel)
  const whyText = (data) => (data.skipped || []).map((s) => `${s.kind}:${s.why}`).join(' || ')
  const recycleParts = async (parts, scenario, expectOk = true) => {
    const present = new Map(parts.flatMap(({ sourcePath, batches }) => [sourcePath, ...batches.flatMap(({ files }) => files)])
      .filter(onDisk).map((file) => [file, fs.statSync(file).size]))
    const preview = await post('preview', { deleteMode: 'recycle' })
    recycleScenario = { room: 100_000, capacityChecks: 0, usageChecks: 0, attempts: [], ...scenario }
    const data = await post('clear', { confirmed: true, deleteMode: 'recycle',
      tokens: parts.map(({ partDir }) => tokenOf(preview, nameRel(root, partDir))),
      sourceTokens: parts.map(({ sourceRel }) => sourceTokenOf(preview, sourceRel)),
    }, expectOk)
    const gone = [...present.keys()].filter((file) => !onDisk(file))
    const bytes = gone.reduce((total, file) => total + present.get(file), 0)
    assert.deepEqual(data.removedPaths.toSorted(), gone.map((file) => nameRel(root, file)).toSorted())
    assert.equal(data.removed, gone.length)
    assert.equal(data.bytes, bytes)
    assert.equal(data.receipt.removedFiles, gone.length)
    assert.equal(data.receipt.bytes, bytes)
    assert.equal(data.receipt.directFiles, 0)
    assert.equal(data.receipt.recycledFiles, gone.length)
    assert.ok(bytes <= recycleScenario.room)
    assert.equal(recycleScenario.capacityChecks, 1)
    assert.equal(recycleScenario.usageChecks, 1)
    const phase = (file) => file.endsWith('source.mp4') ? 2 : file.endsWith('.json') ? 1 : 0
    const order = recycleScenario.attempts.map(phase)
    assert.deepEqual(order, order.toSorted())
    return data
  }

  try {
    // ── s1 默认保留：只传 batch token，不传 sourceTokens ──
    const s1 = await makeUnit('BV1zz411c701', ['2s'])
    const s1data = await post('clear', { confirmed: true, tokens: [s1.batches[0].token] })
    out.s1 = {
      sourceStillOnDisk: onDisk(s1.sourcePath),
      sourceReportEmpty: (s1data.sourceReport || []).length === 0,
      notInRemovedPaths: !(s1data.removedPaths || []).includes(s1.sourceRel),
      sourceInSources: (s1data.sources || []).length === 0,
      sourceRel: s1.sourceRel,
      removed: s1data.removed,
    }
    out.s1.pass = out.s1.sourceStillOnDisk && out.s1.sourceReportEmpty &&
      out.s1.notInRemovedPaths && out.s1.sourceInSources

    // ── s2 显式选源 + 单依赖同次删 ──
    const s2 = await makeUnit('BV1zz411c702', ['2s'])
    const s2data = await post('clear', { confirmed: true, tokens: [s2.batches[0].token],
      sourceTokens: [s2.sourceToken] })
    const s2entry = srcEntry(s2data, s2)
    out.s2 = {
      sourceGone: !onDisk(s2.sourcePath),
      canDelete: s2entry?.canDelete === true,
      inRemovedPaths: (s2data.removedPaths || []).includes(s2.sourceRel),
      inSources: (s2data.sources || []).some((s) => s.name === s2.sourceRel),
      sourceRel: s2.sourceRel,
      entry: s2entry || null,
      counterexamples: s2entry?.counterexamples || [],
    }
    out.s2.pass = out.s2.sourceGone && out.s2.canDelete && out.s2.inRemovedPaths && out.s2.inSources

    // ── s3 部分依赖保留：只选 2s，3s 不选 ──
    const s3 = await makeUnit('BV1zz411c703', ['2s', '3s'])
    const s3data = await post('clear', { confirmed: true, tokens: [s3.batches[0].token],
      sourceTokens: [s3.sourceToken] })
    const s3entry = srcEntry(s3data, s3)
    const s3ce = s3entry?.counterexamples || []
    out.s3 = {
      sourceStillOnDisk: onDisk(s3.sourcePath),
      canDeleteFalse: s3entry?.canDelete === false,
      hasNotSelected3s: s3ce.some((c) => c.cause === 'not-selected' && String(c.batch).includes('3s')),
      notInRemovedPaths: !(s3data.removedPaths || []).includes(s3.sourceRel),
      sourceRel: s3.sourceRel,
      batchNames: s3.batches.map((b) => b.name),
      selectedBatch: s3.batches[0].name,
      entry: s3entry || null,
      counterexamples: s3ce,
    }
    out.s3.pass = out.s3.sourceStillOnDisk && out.s3.canDeleteFalse &&
      out.s3.hasNotSelected3s && out.s3.notInRemovedPaths

    // ── s4 全依赖同次清理成功：两个 batch token + source token ──
    const s4 = await makeUnit('BV1zz411c704', ['2s', '3s'])
    const s4data = await post('clear', { confirmed: true,
      tokens: s4.batches.map((b) => b.token), sourceTokens: [s4.sourceToken] })
    const s4entry = srcEntry(s4data, s4)
    const s4ExpectedGone = [...s4.batches.flatMap((b) => b.files), s4.sourcePath]
    out.s4 = {
      sourceGone: !onDisk(s4.sourcePath),
      canDelete: s4entry?.canDelete === true,
      inRemovedPaths: (s4data.removedPaths || []).includes(s4.sourceRel),
      allBatchFilesGone: s4ExpectedGone.every((f) => !onDisk(f)),
      sourceRel: s4.sourceRel,
      entry: s4entry || null,
      counterexamples: s4entry?.counterexamples || [],
      skippedWhy: whyText(s4data),
      removedPaths: s4data.removedPaths,
    }
    out.s4.pass = out.s4.sourceGone && out.s4.canDelete && out.s4.inRemovedPaths && out.s4.allBatchFilesGone

    // ── s5 活锁保护：p1 下造活的 .source.lock（进程在、未过期）──
    const s5 = await makeUnit('BV1zz411c705', ['2s'])
    const lockPath = path.join(s5.partDir, '.source.lock')
    // 锁体格式照 lib/locks.mjs newLockBody：{ pid, at, ttlMs, owner }。
    // pid 用当前进程（必活），at 当前，ttlMs 给足避免过期；classifyLock 判 live。
    put(lockPath, JSON.stringify({ pid: process.pid, at: Date.now(), ttlMs: 600000, owner: 'fixture-live-lock' }))
    const s5data = await post('clear', { confirmed: true, tokens: [s5.batches[0].token],
      sourceTokens: [s5.sourceToken] })
    const s5entry = srcEntry(s5data, s5)
    const s5ce = s5entry?.counterexamples || []
    out.s5 = {
      sourceStillOnDisk: onDisk(s5.sourcePath),
      canDeleteFalse: s5entry?.canDelete === false,
      hasLockOrUnreadable: s5ce.some((c) => c.cause === 'lock' || c.cause === 'unreadable'),
      // 活锁会让 bvScopeAvailable 挡掉整批 scope，依赖核对先看到 plan 未覆盖该批次而判 not-selected；
      // 锁本身在 skipped 里单独记 locked。两种形态都属「活锁导致依赖不可用」，源都保留。
      lockInSkipped: (s5data.skipped || []).some((s) => s.kind === 'locked' || /锁/.test(String(s.why))),
      notInRemovedPaths: !(s5data.removedPaths || []).includes(s5.sourceRel),
      lockShape: 'live JSON {pid:process.pid, at:Date.now(), ttlMs:600000, owner:"fixture-live-lock"} at <p1>/.source.lock',
      sourceRel: s5.sourceRel,
      entry: s5entry || null,
      counterexamples: s5ce,
      skippedWhy: whyText(s5data),
    }
    out.s5.pass = out.s5.sourceStillOnDisk && out.s5.canDeleteFalse &&
      (out.s5.hasLockOrUnreadable || out.s5.lockInSkipped) && out.s5.notInRemovedPaths

    // ── s6 回执与磁盘相符：复用 s4 的删除结果 ──
    const s6removedPaths = s4data.removedPaths || []
    const s6allRelative = s6removedPaths.every((rp) => typeof rp === 'string' && rp.length > 0 &&
      !path.isAbsolute(rp) && !rp.includes('\\'))
    const s6allGone = s6removedPaths.every((rp) => !fs.existsSync(path.join(root, rp)))
    out.s6 = {
      removedEqualDisk: s4data.removed === s6removedPaths.length && s4data.removed === s4ExpectedGone.length,
      removed: s4data.removed,
      removedPathsLen: s6removedPaths.length,
      expectedGoneLen: s4ExpectedGone.length,
      allRelative: s6allRelative,
      allRemovedPathsGoneOnDisk: s6allGone,
      reportMatchesDisk: s4entry?.removed === true && !onDisk(s4.sourcePath),
      removedPaths: s6removedPaths,
    }
    out.s6.pass = out.s6.removedEqualDisk && out.s6.allRelative &&
      out.s6.allRemovedPathsGoneOnDisk && out.s6.reportMatchesDisk

    // 同一 BV 的 p1 局部成功，p2 正常完成。p1 保留失败帧及其凭证，重新预览后可重试。
    const partial = await makeUnit('BV1zz411c707', ['2s', '3s'])
    const otherPart = await makeUnit(partial.bv, ['2s'], { p: 2 })
    const [failedFrame, ...failedBatchProofs] = partial.batches[1].files
    const firstBatch = partial.batches[0].files.map((file) => ({
      name: nameRel(root, file), pathLength: file.length, bytes: fs.statSync(file).size,
    }))
    const partialResult = await recycleParts([partial, otherPart], { fail: (file) => file === failedFrame }, false)
    for (const [i, file] of partial.batches[0].files.entries()) {
      const record = firstBatch[i]
      record.onDisk = onDisk(file)
      record.attempted = recycleScenario.attempts.includes(file)
      record.removed = partialResult.removedPaths.includes(record.name)
      record.failed = partialResult.failed.find(({ name }) => name === record.name)?.why
      record.retained = partialResult.skipped.find(({ name }) => name === record.name)?.why
    }
    const partialEvidence = { firstBatch, bytes: partialResult.bytes, removedPaths: partialResult.removedPaths,
      failed: partialResult.failed, overflow: partialResult.overflow, sources: partialResult.sourceReport,
      room: recycleScenario.room, remaining: recycleScenario.room - partialResult.bytes,
      capacityChecks: recycleScenario.capacityChecks, usageChecks: recycleScenario.usageChecks }
    out.s7 = partialEvidence
    assert.ok(firstBatch.every((record) => !record.onDisk), '首批去留：' + firstBatch.map((record) =>
      `${path.basename(record.name)}(${record.pathLength} 字符):${record.failed || record.retained || (record.onDisk ? '留存' : '已移出')}`).join('、'))
    assert.ok([partial.sourcePath, failedFrame, ...failedBatchProofs].every(onDisk))
    assert.ok([otherPart.sourcePath, ...otherPart.batches[0].files].every((file) => !onDisk(file)))
    assert.deepEqual(partialResult.receipt.failed.map((item) => item.name), [nameRel(root, failedFrame)])
    const failedReport = srcEntry(partialResult, partial)
    assert.equal(failedReport.canDelete, true)
    assert.equal(failedReport.removed, false)
    assert.equal(failedReport.reason, 'failed')
    assert.ok(partialResult.receipt.retained.some((item) => item.name === partial.sourceRel && item.why.includes('处置失败')))
    assert.equal(srcEntry(partialResult, otherPart).removed, true)
    const retry = await recycleParts([partial], {})
    assert.equal(retry.removed, 4)
    assert.equal(srcEntry(retry, partial).removed, true)
    out.s7 = { ...partialEvidence, pass: true, removed: partialResult.removed,
      retryRemoved: retry.removed, retryBytes: retry.bytes, sourceRetained: failedReport.reason, otherPartRemoved: true }

    const frameOverflow = await makeUnit('BV1zz411c708', ['2s', '3s'], { frameSize: 8, sourceSize: 2 })
    const noFrameSpace = await recycleParts([frameOverflow], { room: 10 })
    assert.equal(noFrameSpace.removed, 1)
    assert.equal(noFrameSpace.bytes, 8)
    assert.ok(onDisk(frameOverflow.sourcePath))
    assert.equal(frameOverflow.batches.filter(({ files: [frame] }) => onDisk(frame)).length, 1)
    assert.equal(noFrameSpace.overflow.count, 3)
    assert.equal(srcEntry(noFrameSpace, frameOverflow).canDelete, true)
    assert.equal(srcEntry(noFrameSpace, frameOverflow).removed, false)
    assert.equal(srcEntry(noFrameSpace, frameOverflow).reason, 'overflow')
    assert.ok(noFrameSpace.receipt.retained.some((item) => item.name === frameOverflow.sourceRel && item.why.includes('空间不足')))
    out.s8 = { pass: true, removed: noFrameSpace.removed, bytes: noFrameSpace.bytes, capacitySkips: noFrameSpace.overflow.count }

    // 两个冻结凭证都放不下，只有帧和源刚好放下。凭证原物仍在，不需要为删源额外处置凭证。
    const shells = await makeUnit('BV1zz411c709', ['2s'], { frameSize: 8, sourceSize: 4 })
    const [, ...proofs] = shells.batches[0].files
    const proofData = proofs.map((file) => fs.readFileSync(file))
    const shellResult = await recycleParts([shells], { room: 12 })
    assert.equal(shellResult.overflow.count, 2)
    assert.equal(shellResult.removed, 2)
    assert.equal(shellResult.bytes, 12)
    assert.equal(srcEntry(shellResult, shells).removed, true)
    assert.deepEqual(proofs.map((file) => fs.readFileSync(file)), proofData)
    assert.equal(onDisk(shells.sourcePath), false)
    out.s9 = { pass: true, removed: shellResult.removed, bytes: shellResult.bytes, credentialShells: proofs.length }

    const sourceOverflow = await makeUnit('BV1zz411c710', ['2s'])
    const room = sourceOverflow.batches[0].files.reduce((total, file) => total + fs.statSync(file).size, 0)
    const noSourceSpace = await recycleParts([sourceOverflow], { room })
    assert.equal(noSourceSpace.removed, 3)
    assert.equal(noSourceSpace.bytes, room)
    assert.equal(noSourceSpace.overflow.count, 1)
    assert.equal(noSourceSpace.overflow.bytes, fs.statSync(sourceOverflow.sourcePath).size)
    assert.equal(srcEntry(noSourceSpace, sourceOverflow).canDelete, true)
    assert.equal(srcEntry(noSourceSpace, sourceOverflow).removed, false)
    assert.equal(srcEntry(noSourceSpace, sourceOverflow).reason, 'source-overflow')
    assert.ok(noSourceSpace.receipt.retained.some((item) => item.name === sourceOverflow.sourceRel && item.why.includes('剩余容量')))
    const sourceRetry = await recycleParts([sourceOverflow], { room: noSourceSpace.overflow.bytes })
    assert.equal(sourceRetry.removed, 1)
    assert.equal(sourceRetry.bytes, noSourceSpace.overflow.bytes)
    assert.equal(srcEntry(sourceRetry, sourceOverflow).removed, true)
    out.s10 = { pass: true, removed: noSourceSpace.removed, bytes: room, sourceRetryBytes: sourceRetry.bytes }

    // 预演通过后再新增批次、建立活动锁、改写凭证和替换源。新增对象不进入回收尝试。
    const fresh = await makeUnit('BV1zz411c711', ['2s'])
    const busy = await makeUnit(fresh.bv, ['2s'], { p: 2 })
    const replacedProof = await makeUnit(fresh.bv, ['2s'], { p: 3 })
    const replacedSource = await makeUnit(fresh.bv, ['2s'], { p: 4 })
    const unreadable = await makeUnit(fresh.bv, ['2s'], { p: 5 })
    const newFrame = path.join(fresh.partDir, '5s', `${fresh.bv}-01.jpg`)
    const lateLock = path.join(busy.partDir, '.source.lock')
    const proofPath = replacedProof.batches[0].files[1]
    const changedParts = [[fresh, 'changed'], [busy, 'lock'], [replacedProof, 'changed'], [replacedSource, 'changed'],
      [unreadable, 'unknown']]
    const realReaddir = fs.readdirSync
    let late
    try {
      late = await recycleParts(changedParts.map(([part]) => part), {
        afterMove(file) {
          if (file === fresh.batches[0].files[0]) put(newFrame, '新依赖')
          if (file === busy.batches[0].files[0]) put(lateLock,
            JSON.stringify({ pid: process.pid, at: Date.now(), ttlMs: 600000, owner: 'fixture-late-lock' }))
          if (file === replacedProof.batches[0].files[0]) put(proofPath, '新凭证，未获授权')
          if (file === replacedSource.batches[0].files[0]) put(replacedSource.sourcePath, '新源，未获授权')
          if (file === unreadable.batches[0].files[0]) {
            fs.readdirSync = (dir, ...args) => {
              if (dir === unreadable.partDir) throw Object.assign(new Error('隔离夹具读失败'), { code: 'EACCES' })
              return realReaddir(dir, ...args)
            }
            syncBuiltinESMExports()
          }
        },
      })
    } finally {
      fs.readdirSync = realReaddir
      syncBuiltinESMExports()
    }
    assert.equal(late.needRepreview, true)
    assert.ok([newFrame, lateLock, proofPath, ...changedParts.map(([part]) => part.sourcePath)].every(onDisk))
    assert.ok(!recycleScenario.attempts.includes(newFrame))
    for (const [part, cause] of changedParts) {
      const report = srcEntry(late, part)
      assert.equal(report.canDelete, true)
      assert.equal(report.removed, false)
      assert.equal(report.reason, cause)
      assert.equal(report.executionCounterexamples[0].cause, cause)
    }
    out.s11 = { pass: true, removed: late.removed, bytes: late.bytes, reasons: late.sourceReport.map((item) => item.reason) }

    const cases = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11']
    const failed = cases.filter((k) => out[k]?.pass !== true)
    out.summary = { cases: cases.map((k) => ({ case: k, pass: out[k]?.pass === true })), failed }
    out.verdict = failed.length ? 'C711_SHARED_SOURCE_ERROR' : 'C711_SHARED_SOURCE_OK'
  } catch (e) {
    out.verdict = 'C711_SHARED_SOURCE_ERROR'
    out.fatal = String((e && e.stack) || e)
  }
} catch (e) {
  out.verdict = 'C711_SHARED_SOURCE_ERROR'
  out.fatal = String((e && e.stack) || e)
}
console.log('C7XX_SHARED_SOURCE_JSON=' + JSON.stringify(out))
try {
  const resolved = fs.realpathSync(tmp)
  if (resolved === tmp && path.dirname(resolved) === tmpRoot && path.basename(resolved).startsWith(tempPrefix)) {
    fs.rmSync(resolved, { recursive: true, force: true })
  }
} catch {}
