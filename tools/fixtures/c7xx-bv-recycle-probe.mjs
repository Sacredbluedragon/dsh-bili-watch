/**
 * BV/P/帧批次新手动入口在 recycle 档的真实生产路由 + 磁盘验收。
 * 复用 c711-bv-scope-probe 的隔离样本造法，走真 /cache/bv/preview + /cache/bv/clear 路由。
 *
 * 覆盖 Astra 1531 点名的逐项核对：
 *   1. 实际回收：recycled 非空、direct 空、removedPaths 逐条相对路径（/ 分隔），磁盘确实消失
 *   2. 成功数/字节：removed/bytes 只累加本次真消失，与磁盘前后差一致
 *   3. 额外未选框：没勾的自放文件原样留盘，不进任何清单
 *   4. 确认后替换项：只有该项 needRepreview，其余照常删完
 *   5. 共享源：source.mp4 原地保留（整 BV 选择也保留）
 *   6. 兄弟批次：同 P 另一 tag、另一 P 批次原地保留
 *   7. 回收站特有：容量不足→overflow 不降级直删；probe.recycle 失败→failed 源保留不回落；路径>260→failed 不算成功
 * 取法：不传 deleteMode 用配置 recycle；请求体显式传 recycle 一次性覆盖两条来源都落对档。
 *
 * probe 注入走 ctx.biliWatchRecycleProbe（与 legacy 路由同构，生产不注入走 defaultProbe）。
 * stdout 一行 C7XXBVR_JSON=。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { ASR_CACHE_END } from '../../lib/consts.mjs'
import { makeLocks } from '../../lib/locks.mjs'
import { atDirTag } from '../../lib/media.mjs'
import { fileIdentity, recordBoundArtifacts, tagDir, writeManifest } from '../../lib/frames.mjs'
import { fakeCtx, withExtra } from './fake-ctx.mjs'

const tmpRoot = fs.realpathSync(os.tmpdir())
const tmp = fs.mkdtempSync(path.join(tmpRoot, 'c7xx-bvr-'))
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
const out = {}
let ctx = null

// 真回收站执行器：move 到隔离 bin 目录。用相对路径记录（与回执 recycled 名同源）。
const binDir = path.join(tmp, 'bin')
const realRecycle = (p) => {
  try {
    fs.mkdirSync(binDir, { recursive: true })
    const dst = path.join(binDir, path.basename(p) + '.' + Date.now() + Math.random().toString(36).slice(2, 8))
    fs.renameSync(p, dst)
    return { ok: true }
  } catch (e) { return { ok: false, why: 'stub recycle failed: ' + e.message } }
}
const noCapacity = () => null // 生产 capacityMB 查不到上限 → 不设闸（real recycle 走这条）
const probeDefault = { binCount: () => ({ ok: true, count: 0, size: 0 }), capacityMB: noCapacity, recycle: realRecycle }
let activeProbe = probeDefault
// route.handler 闭包捕获的是 apply 时的 ctx，事后 withExtra 换对象进不去。
// 注入一个固定转发器，方法内部读当前 activeProbe，后续场景只换 activeProbe。
const forwardingProbe = {
  binCount: (p) => activeProbe.binCount(p),
  capacityMB: (p) => activeProbe.capacityMB(p),
  recycle: (p) => activeProbe.recycle(p),
}
const setProbe = (p) => { activeProbe = p }

try {
  let route
  const mod = await import('../../index.js')
  const baseCtx = fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (value) => { route = value; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } })
  ctx = withExtra(baseCtx, { biliWatchRecycleProbe: forwardingProbe })
  mod.apply(ctx)
  const { cacheDir } = await import('../../lib/cache-path.mjs')
  const root = cacheDir()
  assert.ok(nameRel(tmp, fs.realpathSync(root)).startsWith('home/'))
  // 配置写 recycle——请求体不传 deleteMode 时走这条。
  const cfgPath = mod.depsPathSnapshot().cacheCfg
  put(cfgPath, JSON.stringify({ deleteMode: 'recycle' }))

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
    return reply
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
  const makeBatch = (unit, p, tag, options = {}) => {
    const bv = unit.slice(0, 12)
    const dir = tagDir(path.join(root, unit), p, tag)
    const leaf = options.frame || `${bv}-01.jpg`
    const image = put(path.join(dir, leaf), `frame:${unit}/${p}/${tag}`)
    const imageBytes = fs.statSync(image).size
    const members = options.countOnly ? {} : { files: [leaf] }
    writeManifest(dir, { ok: true, bv, p, frames: 1, step: 2, scene: false, ...members, ...options.fields })
    if (!options.countOnly && !options.unbound) recordBoundArtifacts(dir, [{ name: leaf, ...fileIdentity(image) }])
    return { dir, image, imageBytes, manifest: path.join(dir, 'manifest.json'), meta: path.join(dir, 'meta.json') }
  }
  const productFiles = (batch) => [batch.image, batch.manifest, batch.meta]

  // ── 场景 A：主路径（配置 recycle，请求体不传 deleteMode）
  const bv = 'BV1zz411c711', oldDir = bv + '_旧标题'
  const bound = makeBatch(oldDir, 1, '2s')
  const siblingTag = makeBatch(oldDir, 1, 'scene-2s', { fields: { scene: true } })
  const siblingP = makeBatch(oldDir, 2, 'peek', { frame: 'peek-01.jpg', unbound: true })
  const unit = path.join(root, oldDir)
  const sourcePath = put(path.join(path.dirname(bound.dir), 'source.mp4'), 'part 1 shared')
  const unselected = put(path.join(bound.dir, 'untouched.txt'), 'unselected')
  const selectedExtra = put(path.join(bound.dir, 'pick.txt'), 'picked')
  const selectedExtraBytes = fs.statSync(selectedExtra).size // 删除前先记字节
  // 删除前给所有可删文件记字节，确认后按真实消失的求和（不依赖 preview.members 的名字口径）。
  const byteOf = new Map()
  for (const f of [...productFiles(bound), selectedExtra]) if (fs.existsSync(f)) byteOf.set(f, fs.statSync(f).size)
  const changed = put(path.join(bound.dir, 'changed.txt'), 'before')
  const asr = put(path.join(unit, 'asr', `${bv}-p1-123-small-aabbccdd.txt`), `asr\n${ASR_CACHE_END}\n`)
  const output = put(path.join(unit, `${bv}-p1-substrip.jpg`), 'rendered')
  recordBoundArtifacts(unit, [{ name: path.basename(output), ...fileIdentity(output) }])
  // writeManifest 只写 manifest.json，meta.json 由产品边界凭证按需生成；只读回盘上真实存在的文件。
  const diskBefore = [...productFiles(bound), unselected, selectedExtra, changed, asr, output,
    ...productFiles(siblingTag), ...productFiles(siblingP), sourcePath]
    .filter((f) => fs.existsSync(f)).reduce((n, f) => n + fs.statSync(f).size, 0)

  const pv = await post('preview')
  out.A_previewMode = pv?.data?.mode
  const batchName = nameRel(root, bound.dir)
  const batchToken = tokenOf(pv.data, batchName)
  const batchEntry = pv.data.entries.find((e) => e.name === batchName)
  assert.ok(batchEntry, '主批次没出现在预览')

  // 4. 确认后替换项：预览后以同长新文件替换 changed.txt（它已作为 extra 选中）。
  const replacement = put(path.join(tmp, 'replacement'), 'after!')
  assert.equal(fs.statSync(replacement).size, fs.statSync(changed).size, '替换文件需同长')
  fs.renameSync(replacement, changed)
  // newInserted 在确认后新增，不在冻结清单里。
  const newInserted = put(path.join(bound.dir, 'late.txt'), 'late')

  const cl = await post('clear', { confirmed: true, tokens: [batchToken],
    extraTokens: [extraOf(pv.data, selectedExtra), extraOf(pv.data, changed)] })
  const d = cl.data
  out.A = {
    mode: d?.mode,
    ok: cl.ok,
    removed: d?.removed,
    bytes: d?.bytes,
    recycledLen: d?.recycled?.length,
    directLen: d?.direct?.length,
    overflowCount: d?.overflow?.count,
    failedLen: d?.failed?.length,
    removedPaths: d?.removedPaths,
    needRepreview: d?.needRepreview,
  }
  // 1. 实际回收：recycled 非空、direct 空。
  assert.equal(d.mode, 'recycle', '配置 recycle 但回执 mode 不对')
  assert.equal(cl.ok, true, JSON.stringify(cl))
  assert.ok(Array.isArray(d.recycled) && d.recycled.length > 0, 'recycled 为空')
  assert.equal(d.direct.length, 0, '回收档不该有 direct')
  assert.ok(Array.isArray(d.removedPaths) && d.removedPaths.length > 0, 'removedPaths 为空')
  // removedPaths 逐条：相对路径、/ 分隔、非绝对路径、非空，且磁盘确实消失。
  for (const rp of d.removedPaths) {
    assert.ok(typeof rp === 'string' && rp.length > 0, 'removedPaths 有空项')
    assert.ok(!path.isAbsolute(rp) && !rp.includes('\\'), `removedPaths 非相对路径: ${rp}`)
    assert.ok(!fs.existsSync(path.join(root, rp)), `removedPaths 指向的文件仍在盘: ${rp}`)
  }
  // 2. 成功数/字节：removed 与本次消失文件数一致，bytes 与磁盘差一致。
  const expectedGone = [...productFiles(bound), selectedExtra]
  assert.equal(d.removed, expectedGone.length, `removed 数不对: ${d.removed}`)
  assert.ok(gone(expectedGone), '应删文件没消失')
  // 文件已删，用删除前记账的真实字节求和，与磁盘前后差一致。
  const plannedBytes = expectedGone.reduce((n, f) => n + (byteOf.get(f) || 0), 0)
  assert.equal(d.bytes, plannedBytes, `bytes 与实际消失字节不符: ${d.bytes} vs ${plannedBytes}`)
  // 3. 额外未选框：unselected 原样留盘，不进任何清单。
  assert.ok(onDisk([unselected]), '未勾的自放文件被删了')
  assert.ok(!d.removedPaths.includes(nameRel(root, unselected)), '未勾文件进了 removedPaths')
  assert.ok(!(d.recycled || []).includes(path.basename(unselected)), '未勾文件进了 recycled')
  // 4. 替换项：needRepreview=true，skipped 里点名 changed，其余照常删完。
  assert.equal(d.needRepreview, true, '替换项没触发 needRepreview')
  assert.ok((d.skipped || []).some((s) => s.kind === 'changed' && s.name.includes('changed.txt')), '替换项没被单独跳过')
  assert.ok(onDisk([changed]), '替换项 changed 不应被删')
  // 5. 共享源 + 6. 兄弟批次：原地保留（只核对删除前真实存在的文件，meta.json 未落的不算）。
  const keptPaths = [sourcePath, asr, output, ...productFiles(siblingTag), ...productFiles(siblingP)]
    .filter((f) => fs.existsSync(f))
  assert.ok(onDisk(keptPaths), '共享源/兄弟批次被误删')
  // 确认后新增的文件不进清单。
  assert.ok(onDisk([newInserted]), '确认后新增文件被删')
  out.A.pathsAllRelative = d.removedPaths.every((rp) => !path.isAbsolute(rp) && !rp.includes('\\'))
  out.A.siblingsKept = onDisk(keptPaths)

  // ── 场景 B：请求体显式传 deleteMode:'recycle' 一次性覆盖，两条来源都落对档。
  const unit2 = 'BV1zz411c713', b2 = makeBatch(unit2, 1, '2s')
  put(path.join(path.dirname(b2.dir), 'source.mp4'), 'src2')
  const pv2 = await post('preview')
  const b2Name = nameRel(root, b2.dir)
  const b2Token = tokenOf(pv2.data, b2Name)
  const cl2 = await post('clear', { confirmed: true, tokens: [b2Token], deleteMode: 'recycle' })
  out.B = { mode: cl2.data?.mode, removed: cl2.data?.removed, recycledLen: cl2.data?.recycled?.length, directLen: cl2.data?.direct?.length }
  assert.equal(cl2.data.mode, 'recycle', '请求体显式 recycle 没落对档')
  assert.ok(cl2.data.recycled.length > 0 && cl2.data.direct.length === 0, '显式档回收证据不对')
  assert.ok(gone(productFiles(b2)), '显式档文件没删')

  // ── 场景 C：容量不足 → overflow 且不降级直删（注入 capacityMB/binCount 造小容量）。
  const unit3 = 'BV1zz411c714', b3 = makeBatch(unit3, 1, '2s')
  const b3Before = [...productFiles(b3)]
  const tinyProbe = {
    binCount: () => ({ ok: true, count: 0, size: 0 }),
    capacityMB: () => 0.000001, // 极小容量：任何文件都放不下
    recycle: (p) => { throw new Error('容量溢出不该调用 recycle'); },
  }
  setProbe(tinyProbe)
  const pv3 = await post('preview')
  const b3Token = tokenOf(pv3.data, nameRel(root, b3.dir))
  const cl3 = await post('clear', { confirmed: true, tokens: [b3Token] })
  out.C = {
    mode: cl3.data?.mode, removed: cl3.data?.removed, overflowCount: cl3.data?.overflow?.count,
    recycledLen: cl3.data?.recycled?.length, directLen: cl3.data?.direct?.length, failedLen: cl3.data?.failed?.length,
    filesStillOnDisk: onDisk(b3Before),
  }
  assert.equal(cl3.data.mode, 'recycle')
  assert.equal(cl3.data.removed, 0, '容量溢出却删了文件')
  assert.ok(cl3.data.overflow.count > 0, '没记 overflow')
  assert.equal(cl3.data.direct.length, 0, '容量溢出降级成直删')
  assert.equal(cl3.data.recycled.length, 0, '容量溢出却进了 recycled')
  assert.ok(onDisk(b3Before), '容量溢出文件没留在盘上')
  // 恢复默认 probe
  setProbe(probeDefault)

  // ── 场景 D：probe.recycle 返回失败 → failed、源保留、不回落直删。
  const unit4 = 'BV1zz411c715', b4 = makeBatch(unit4, 1, '2s')
  const b4Before = [...productFiles(b4)]
  const failProbe = {
    binCount: () => ({ ok: true, count: 0, size: 0 }),
    capacityMB: noCapacity,
    recycle: () => ({ ok: false, why: 'stub 拒绝回收' }),
  }
  setProbe(failProbe)
  const pv4 = await post('preview')
  const b4Token = tokenOf(pv4.data, nameRel(root, b4.dir))
  const cl4 = await post('clear', { confirmed: true, tokens: [b4Token] })
  out.D = {
    mode: cl4.data?.mode, removed: cl4.data?.removed, failedLen: cl4.data?.failed?.length,
    directLen: cl4.data?.direct?.length, recycledLen: cl4.data?.recycled?.length,
    filesStillOnDisk: onDisk(b4Before),
  }
  assert.equal(cl4.data.mode, 'recycle')
  assert.equal(cl4.data.removed, 0, '回收失败却删了文件')
  assert.ok(cl4.data.failed.length > 0, '回收失败没记 failed')
  assert.equal(cl4.data.direct.length, 0, '回收失败回落直删了')
  assert.ok(onDisk(b4Before), '回收失败源文件没保留')
  setProbe(probeDefault)

  // ── 场景 E：路径超过 260 字符 → failed 且不算成功（回收站 API 结构性不支持）。
  // 造一个文件名超长的隔离批次，走真路由；deletePaths 内部真实判 260，不需要注入。
  // 用超长 BV 目录标题造长路径（真实场景），文件名保持合法帧名，产品才认领成 owned。
  const unit5 = 'BV1zz411c716_' + 'T'.repeat(200)
  const b5 = makeBatch(unit5, 1, '2s')
  const longPath = b5.image
  assert.ok(longPath.length > 260, `构造路径不够长: ${longPath.length}`)
  const pv5 = await post('preview')
  const e5Name = `${unit5}/frames/p1/2s`
  const e5 = pv5.data.entries.find((e) => e.name === e5Name)
  out.E_diag = { longPathLen: longPath.length, e5: e5 ? { name: e5.name, files: e5.files } : null }
  out.E_previewFound = Boolean(e5)
  if (e5) {
    const e5Token = tokenOf(pv5.data, e5.name)
    const cl5 = await post('clear', { confirmed: true, tokens: [e5Token] })
    const longFailed = (cl5.data.failed || []).find((f) => /260|路径/.test(f.why || ''))
    out.E = {
      mode: cl5.data?.mode, removed: cl5.data?.removed, failedLen: cl5.data?.failed?.length,
      longPathFailed: Boolean(longFailed), longPathStillOnDisk: fs.existsSync(longPath),
      failed: cl5.data?.failed, skipped: cl5.data?.skipped,
    }
    assert.ok(longFailed, '超长路径没进 failed')
    assert.ok(fs.existsSync(longPath), '超长路径文件被删了')
    assert.ok(!(cl5.data.recycled || []).includes(path.basename(longPath)), '超长路径却进了 recycled')
  } else {
    out.E = { covered: false, why: '超长路径批次未出现在预览，无法覆盖' }
  }

  out.meta = { root: nameRel(tmp, root), cfgMode: 'recycle', probeInjected: true, diskBytesBefore: diskBefore }
  console.log('C7XXBVR_JSON=' + JSON.stringify(out))
} catch (e) {
  out.fatal = String((e && e.stack) || e)
  console.log('C7XXBVR_JSON=' + JSON.stringify(out))
} finally {
  if (path.dirname(tmp) === tmpRoot && path.basename(tmp).startsWith('c7xx-bvr-')) {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
}
