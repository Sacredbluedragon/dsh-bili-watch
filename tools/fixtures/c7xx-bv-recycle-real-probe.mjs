/**
 * BV 手动清理 · 真 Windows 回收站实证夹具（不注入 probe）。
 *
 * 与 c7xx-bv-recycle-probe.mjs 的区别：那个夹具注入 biliWatchRecycleProbe，
 * 回收动作是把文件 rename 到隔离根内 tmp/bin 的 stub；本夹具全程不注入，
 * 让 deletePaths 走 lib/recycle.mjs 的 defaultProbe → PowerShell SendToRecycleBin，
 * 真进 Windows 回收站。隔离样本只在 mkdtemp 根里造，不碰用户真实缓存。
 *
 * 覆盖派单 20261211-1608-DSH 第二条的四类样本：
 *   1. 一帧 jpg（frames/p1/2s/<BV>-01.jpg）—— 可删
 *   2. 用户额外点选文件（extraTokens）—— 可删
 *   3. 用户未选文件 —— 必须留盘
 *   4. 共享源 source.mp4 —— 默认必须留盘
 *
 * stdout 一行 C7XXBVR_REAL_JSON=...，给 verify.mjs 读（本轮不接入 verify，单独真跑）。
 * 注意：真回收会把测试文件送进用户真实回收站，夹具只如实报告残留，不清空回收站。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileIdentity, recordBoundArtifacts, tagDir, writeManifest } from '../../lib/frames.mjs'
import { fakeCtx } from './fake-ctx.mjs'

const tmpRoot = fs.realpathSync(os.tmpdir())
const tmp = fs.mkdtempSync(path.join(tmpRoot, 'c7xx-bvr-real-'))
process.env.DSH_HOME = path.join(tmp, 'home')
process.env.BILI_WATCH_DEPS = path.join(tmp, 'deps')
delete process.env.BILI_WATCH_CACHE
const put = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, value)
  return file
}
const onDisk = (files) => files.every((file) => fs.existsSync(file))
const gone = (files) => files.every((file) => !fs.existsSync(file))
const nameRel = (root, file) => path.relative(root, file).replace(/\\/g, '/')
const out = { meta: { probeInjected: false } }

try {
  let route
  const mod = await import('../../index.js')
  // fakeCtx 的 declared 集不含 biliWatchRecycleProbe：读它抛错被 index.js catch 成 null，
  // 于是 probe 字段不传给 clear()，deletePaths 走 defaultProbe 真回收站。
  mod.apply(fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } }))
  const { cacheDir } = await import('../../lib/cache-path.mjs')
  const root = cacheDir()
  assert.ok(nameRel(tmp, fs.realpathSync(root)).startsWith('home/'), '缓存根没落在隔离根内')
  out.meta.root = root
  // 配置写 recycle；post body 不传 deleteMode，让配置生效。
  const cfgPath = mod.depsPathSnapshot().cacheCfg
  put(cfgPath, JSON.stringify({ deleteMode: 'recycle' }))
  out.meta.cfgMode = 'recycle'

  const post = async (suffix, body = {}, family = 'bv') => {
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = `/api/bili-watch/cache/${family}/${suffix}`
    req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
    req.socket = { remoteAddress: '127.0.0.1' }
    let reply
    const handling = route.handler(req, { writeHead() {}, end: (raw) => { reply = JSON.parse(raw) } })
    setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
    await handling
    assert.equal(reply?.ok, true, JSON.stringify(reply))
    return reply.data
  }
  const tokenOf = (preview, name) => {
    const token = preview.tokens.find((token) => token.split('|')[0] === name)
    assert.ok(token, `无范围 ${name}`)
    return token
  }
  const extraOf = (preview, file) => {
    const extra = preview.foreign.find((row) => row.name === nameRel(root, file))
    assert.ok(extra, `无额外候选 ${nameRel(root, file)}`)
    return extra.token
  }
  const makeBatch = (unit, p, tag) => {
    const bv = unit.slice(0, 12)
    const dir = tagDir(path.join(root, unit), p, tag)
    const leaf = `${bv}-01.jpg`
    const image = put(path.join(dir, leaf), `frame:${unit}/${p}/${tag}`)
    writeManifest(dir, { ok: true, bv, p, frames: 1, step: 2, scene: false, files: [leaf] })
    recordBoundArtifacts(dir, [{ name: leaf, ...fileIdentity(image) }])
    return { dir, image, manifest: path.join(dir, 'manifest.json'), meta: path.join(dir, 'meta.json') }
  }
  const productFiles = (batch) => [batch.image, batch.manifest, batch.meta].filter((f) => fs.existsSync(f))

  // ── 四类样本 ──
  const bv = 'BV1zz411c711'
  const bound = makeBatch(bv, 1, '2s')           // 1. 一帧 jpg（可删）
  const selectedExtra = put(path.join(bound.dir, 'pick.txt'), 'picked')   // 2. 额外点选（可删）
  const unselected = put(path.join(bound.dir, 'untouched.txt'), 'unselected') // 3. 未选（留盘）
  const sourcePath = put(path.join(path.dirname(bound.dir), 'source.mp4'), 'part 1 shared') // 4. 共享源（留盘）

  const byteOf = new Map()
  const expectedGone = [...productFiles(bound), selectedExtra]
  for (const f of expectedGone) byteOf.set(f, fs.statSync(f).size)
  const diskBefore = [...productFiles(bound), selectedExtra, unselected, sourcePath]
    .reduce((n, f) => n + fs.statSync(f).size, 0)
  out.meta.diskBytesBefore = diskBefore

  const preview = await post('preview')
  out.A_previewMode = preview?.mode
  const batchName = nameRel(root, bound.dir)
  const batchToken = tokenOf(preview, batchName)
  const batchEntry = preview.entries.find((e) => e.name === batchName)
  assert.ok(batchEntry, '主批次没出现在预览')
  const clear = await post('clear', { confirmed: true, tokens: [batchToken],
    extraTokens: [extraOf(preview, selectedExtra)] })

  const data = clear
  out.A = {
    mode: data.mode,
    ok: true,
    removed: data.removed,
    bytes: data.bytes,
    recycledLen: data.recycled?.length,
    directLen: data.direct?.length,
    overflowCount: data.overflow?.count,
    failedLen: data.failed?.length,
    failedWhy: (data.failed || []).map((f) => f.why),
    removedPaths: data.removedPaths,
    keptFiles: data.keptFiles,
    needRepreview: data.needRepreview,
  }

  // 主路径断言：真回收站、无降级直删、无溢出、无失败。
  assert.equal(data.mode, 'recycle', '配置 recycle 但回执 mode 不对')
  assert.ok(Array.isArray(data.recycled) && data.recycled.length > 0, 'recycled 为空')
  assert.equal(data.direct.length, 0, '回收档不该有 direct')
  assert.equal(data.overflow.count, 0, '回收档不该有 overflow')
  assert.deepEqual(data.failed, [], '回收失败清单非空')
  for (const rp of data.removedPaths) {
    assert.ok(typeof rp === 'string' && rp.length > 0, 'removedPaths 有空项')
    assert.ok(!path.isAbsolute(rp) && !rp.includes('\\'), `removedPaths 非相对路径: ${rp}`)
    assert.ok(!fs.existsSync(path.join(root, rp)), `removedPaths 指向的文件仍在盘: ${rp}`)
  }
  // 可删样本在删除前已固化到 expectedGone/byteOf；删后不能重新 existsSync 过滤（那样恒空会假绿）。
  const expectedBytes = expectedGone.reduce((n, f) => n + (byteOf.get(f) || 0), 0)
  out.A.pathsAllRelative = true // 上面循环已逐条断言相对路径且磁盘消失
  out.A.bytesMatch = data.bytes === expectedBytes
  out.A.removedMatch = data.removed === expectedGone.length
  out.A.goneAll = gone(expectedGone)
  out.A.keptUnselected = onDisk([unselected])
  out.A.keptSource = fs.existsSync(sourcePath)
  assert.ok(out.A.goneAll, '应删文件没消失')
  assert.equal(data.removed, expectedGone.length, `removed 数不对: ${data.removed}`)
  assert.equal(data.bytes, expectedBytes, `bytes 与实际消失字节不符: ${data.bytes} vs ${expectedBytes}`)
  assert.ok(out.A.keptUnselected, '未勾的自放文件被删了')
  assert.ok(out.A.keptSource, '共享源 source.mp4 被删了')
  assert.ok(!data.removedPaths.includes(nameRel(root, unselected)), '未选文件进了 removedPaths')
  assert.ok(!(data.recycled || []).includes(path.basename(unselected)), '未选文件进了 recycled')
  out.verdict = 'REAL_RECYCLE_OK'
} catch (e) {
  out.verdict = out.verdict || 'REAL_RECYCLE_ERROR'
  out.fatal = String((e && e.stack) || e)
}
console.log('C7XXBVR_REAL_JSON=' + JSON.stringify(out))
try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
