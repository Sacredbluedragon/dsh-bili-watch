/**
 * C634：混合处置成功计数判据（派单 20261209-1602-DSH 第二项）。
 *
 * 打的是「实际处置结果 → removeGenUnits 返回值」这条后端链路，不是给 formatter
 * 喂预填数。构造「成功 N 文件 + 失败 M 文件 + 回收站跳过 J 文件 + 变化 K 单元」
 * 的混合样本，真调 lib/cache-own.mjs 的 removeGenUnits（opts.probe 注入确定性
 * 回收站执行器 / capacity / binCount），真删真读回磁盘。
 *
 * 注入 vs 实测分界（如实标注）：
 *   注入：probe.recycle 成败、capacityMB 上限、binCount 已用字节——为确定性复现
 *         回收失败与容量不足而替换的环境依赖，不是本机回收站真实行为。
 *   实测：removeGenUnits 真实执行（enumerateGenUnits / subtreeFp 复核 / deletePaths
 *         统计 / uniqFrozenFiles 归一 / pruneDeletedDirs），磁盘存在性真读回。
 *
 * stdout 一行 C634_MIXED_JSON=<json>；不碰真实缓存。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const co = await import(pathToFileURL(path.join(ROOT, 'lib/cache-own.mjs')).href)
const { CACHE_MARK } = await import(pathToFileURL(path.join(ROOT, 'lib/consts.mjs')).href)
import { genAsrPath, writeGenAsr } from './gen-clean-sample.mjs'

const out = {}
const put = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body) }
const exists = (p) => fs.existsSync(p)
const mkRoot = () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'c634-'))
  fs.writeFileSync(path.join(r, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  return r
}
const UNITS = {
  ok: ['gen-ok000001', 'gen-ok000002'],   // 成功：2 单元，各两份有效 ASR 缓存
  fail: ['gen-fail0001'],                 // 失败：1 单元 2 文件（注入回收失败）
  over: ['gen-over001'],                  // 容量跳过：1 单元 2 文件（注入放不下）
  changed: ['gen-chang01'],               // 变化：1 单元（预览后改内容）
}
const mkUnit = (cache, id, body, pad = 0) => {
  const u = path.join(cache, '_tasks', id)
  writeGenAsr(u, String(body).padEnd(pad, 'x'))
  writeGenAsr(u, String(body).padEnd(pad, 'y'), 'e6550102')
  return u
}
const unitFiles = (u) => [genAsrPath(u), genAsrPath(u, 'e6550102')]
const toksForUnit = (toks, id) => toks.filter((t) => String(t).startsWith(`_tasks/${id}|`))
const unitToks = (pv, ids) => ids.flatMap((id) => toksForUnit(pv.tokens, id).slice(0, 1)) // 只取整单元 token（不含 batch，避免父子重叠）

let tmp
try {
  tmp = mkRoot()
  const okUnits = UNITS.ok.map((id) => mkUnit(tmp, id, 'OK-' + id))
  const failUnit = mkUnit(tmp, UNITS.fail[0], 'FAIL')
  const overUnit = mkUnit(tmp, UNITS.over[0], 'OVER', 2000) // 大文件 → 容量不足跳过
  const changedUnit = mkUnit(tmp, UNITS.changed[0], 'BEFORE')

  const pv = co.genUnitPreview(tmp)
  const okToks = unitToks(pv, UNITS.ok)
  const failToks = unitToks(pv, UNITS.fail)
  const overToks = unitToks(pv, UNITS.over)
  const chToks = unitToks(pv, UNITS.changed)
  out.injected = {
    okUnits: UNITS.ok.length, failUnits: UNITS.fail.length,
    overUnits: UNITS.over.length, changedUnits: UNITS.changed.length,
    okTokens: okToks.length, failTokens: failToks.length,
    overTokens: overToks.length, changedTokens: chToks.length,
    capacityMB: 0.5, binUsedBytes: 524288 - 600, roomBytes: 600,
  }

  // 删除前独立记录成功项字节数（不复用 rr.bytes）。
  let expectOkBytes = 0
  for (const [i, u] of okUnits.entries()) {
    for (const f of unitFiles(u, UNITS.ok[i])) expectOkBytes += fs.statSync(f).size
  }
  out.expectOkBytes = expectOkBytes

  // 注入的回收站执行器：成功项真删（rmSync，使磁盘读回有效）；gen-fail 单元恒失败；
  // room 只够成功项(约 60B)，gen-over 大文件(2000B/文件)放不下 → overflow（保留不删）。
  // 容量/失败是注入的环境依赖，删除动作本身对成功项是真删。
  const probe = {
    recycle: (p) => {
      if (String(p).includes('gen-fail')) return { ok: false, why: '注入：回收站调用失败' }
      try { fs.rmSync(p, { recursive: true, force: true }); return { ok: true } }
      catch (e) { return { ok: false, why: '注入删除失败:' + String(e?.message || e) } }
    },
    capacityMB: () => 0.5,
    binCount: () => ({ ok: true, size: 524288 - 600 }),
  }
  const sel = co.removeGenUnits(tmp, {
    mode: 'recycle', tokens: [...okToks, ...failToks, ...overToks], probe,
  })
  out.direct = {
    removedFiles: sel.removedFiles,
    items: sel.items,
    bytes: sel.bytes,
    failedLen: sel.failed.length,
    overflowCount: sel.overflow.count,
    overflowBytes: sel.overflow.bytes,
    okFilesGone: okUnits.every((u, i) => unitFiles(u, UNITS.ok[i]).every((f) => !exists(f))),
    failFilesKept: unitFiles(failUnit, UNITS.fail[0]).every(exists),
    overFilesKept: unitFiles(overUnit, UNITS.over[0]).every(exists),
  }

  // changed K=1：预览拿 token 后改内容，确认时 fp 不匹配 → changed 保留、零删除。
  put(path.join(changedUnit, UNITS.changed[0] + '-small-e6550101.txt'), 'AFTER-CHANGED')
  const ch = co.removeGenUnits(tmp, { mode: 'recycle', tokens: chToks, probe })
  out.changed = {
    removedFiles: ch.removedFiles,
    changedLen: ch.skipped.filter((x) => x.kind === 'changed').length,
    changedKept: exists(genAsrPath(changedUnit)),
    siblingGone: !exists(genAsrPath(changedUnit, 'e6550102')),
  }
} catch (e) {
  out.error = String((e && e.stack) || e)
} finally {
  try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}

// ── 真起 index.js 路由，验路由 data.removed 取的是实际成功数（permanent 真删）──
// 用 EventEmitter 造请求，起法与 c624-gen-route-probe 一致（已验证可用）。
{
  const EventEmitter = (await import('node:events')).EventEmitter
  const { fakeCtx } = await import(pathToFileURL(path.join(HERE, 'fake-ctx.mjs')).href)
  const t2 = fs.mkdtempSync(path.join(os.tmpdir(), 'c634-route-'))
  const home = path.join(t2, 'home'), deps = path.join(t2, 'deps')
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(deps, { recursive: true })
  const saved = { DSH_HOME: process.env.DSH_HOME, BILI_WATCH_DEPS: process.env.BILI_WATCH_DEPS, BILI_WATCH_CACHE: process.env.BILI_WATCH_CACHE }
  process.env.DSH_HOME = home; process.env.BILI_WATCH_DEPS = deps; delete process.env.BILI_WATCH_CACHE
  try {
    const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
    let captured = null
    const ctx = fakeCtx({ base: {
      effect: (fn) => { fn(); return () => {} },
      webServer: { register: (r) => { captured = r; return () => {} } },
      commands: { register: () => {} },
      on: () => {}, get: () => null,
      logger: { info() {}, warn() {}, error() {} },
    } })
    mod.apply(ctx)
    if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')
    const { cacheDir } = await import(pathToFileURL(path.join(ROOT, 'lib/cache-path.mjs')).href)
    const cache = cacheDir()
    put(mod.depsPathSnapshot().cacheCfg, JSON.stringify({ deleteMode: 'permanent' }))
    const okIds = ['gen-rok00001', 'gen-rok00002']
    const okUnits = okIds.map((id) => mkUnit(cache, id, 'R-' + id))
    const changedUnit = mkUnit(cache, 'gen-rchange1', 'BEFORE')
    let expectBytes = 0
    for (const [i, u] of okUnits.entries()) for (const f of unitFiles(u, okIds[i])) expectBytes += fs.statSync(f).size
    expectBytes += fs.statSync(genAsrPath(changedUnit, 'e6550102')).size
    const post = async (urlPath, body) => {
      const req = new EventEmitter()
      req.method = 'POST'; req.url = urlPath
      req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
      req.socket = { remoteAddress: '127.0.0.1' }
      let code = null, raw = null
      const res = { writeHead(c) { code = c }, end(s) { raw = s } }
      const p = captured.handler(req, res)
      setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') })
      await p
      return { code, json: JSON.parse(raw) }
    }
    const pv = await post('/api/bili-watch/cache/gen/preview', {})
    const allToks = Array.isArray(pv.json?.data?.tokens) ? pv.json.data.tokens : []
    const toks = okIds.flatMap((id) => toksForUnit(allToks, id).slice(0, 1))
    // 改一个额外单元内容 → changed（K=1），不应阻止成功项删除。
    put(path.join(changedUnit, 'gen-rchange1-small-e6550101.txt'), 'AFTER')
    const chTok = toksForUnit(allToks, 'gen-rchange1').slice(0, 1)
    const cl = await post('/api/bili-watch/cache/gen/clear', { tokens: [...toks, ...chTok], confirmed: true })
    out.route = {
      previewOk: pv.code === 200 && pv.json?.ok === true,
      tokenCount: toks.length + chTok.length,
      expectBytes,
      clearOk: cl.json?.ok === true,
      dataRemoved: cl.json?.data?.removed ?? -1,
      dataBytes: cl.json?.data?.bytes ?? -1,
      dataChanged: (cl.json?.data?.skipped || []).filter((x) => x.kind === 'changed').length,
      needRepreview: cl.json?.data?.needRepreview,
      okFilesGone: okUnits.every((u, i) => unitFiles(u, okIds[i]).every((f) => !exists(f))),
      changedKept: exists(genAsrPath(changedUnit)),
      changedSiblingGone: !exists(genAsrPath(changedUnit, 'e6550102')),
    }
  } catch (e) {
    out.route = { error: String((e && e.stack) || e) }
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    try { fs.rmSync(t2, { recursive: true, force: true }) } catch {}
  }
}

console.log('C634_MIXED_JSON=' + JSON.stringify(out))
