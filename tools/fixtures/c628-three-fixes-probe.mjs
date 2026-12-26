/**
 * C629 / C630 取证夹具：2026-12-09 三项修复的第2、3项。
 *   C629：隔离样本验证默认范围、显式额外文件、确认后变化及 CLI。
 *   第3项（C630）：真调 removeGenUnits 验「选中但内容变了」报 changed 而非静默未选，
 *     单选 A 变 / 选 A+B 且 A 变 / 未选兄弟 C 不进 skipped；
 *     再真起 index.js 路由，走 /gen/preview → 改 A → /gen/clear 读 needRepreview 真值。
 * 全部真造 mkdtemp 隔离根、真删真读回，不断源码字面量。stdout 一行 JSON（带前缀）。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, renameSync, existsSync, statSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import { genFramePath, writeGenAsr, writeGenFrame } from './gen-clean-sample.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { makeLocks } from '../../lib/locks.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const co = await import(pathToFileURL(join(ROOT, 'lib/cache-own.mjs')).href)
const { CACHE_MARK } = await import(pathToFileURL(join(ROOT, 'lib/consts.mjs')).href)

const out = {}
const tmpRoots = []
const put = (p, body) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, body) }
const markRoot = (dir) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
}
const mkRoot = (tag) => {
  const r = mkdtempSync(join(tmpdir(), 'c628-' + tag + '-'))
  markRoot(r); tmpRoots.push(r); return r
}

try {
  /* ── C629：默认保留、逐文件额外纳入与 CLI ── */
  const NOTE = 'gen-note'
  const makeNoteUnit = (cache) => {
    const unit = join(cache, '_tasks', NOTE)
    const frame = writeGenFrame(unit, 2, 'JPEG')
    const asr = writeGenAsr(unit)
    const other = writeGenFrame(unit, 5, 'OTHER')
    const source = join(unit, 'source', 'r1-abc-1234', 'video.mp4')
    const top = join(unit, '我的备注.txt')
    const nested = join(unit, 'frames', '2s', 'notes', '我的备注.txt')
    put(source, 'MEDIA'); put(top, 'TOPNOTE'); put(nested, 'BATCHNOTE')
    return { unit, asr, frame, other, source, top, nested }
  }
  const pathsBytes = (paths) => paths.reduce((bytes, path) => bytes + statSync(path).size, 0)
  const managed = ({ asr, frame, other, source }) => [
    asr, frame, other, source,
    ...[frame, other].flatMap((p) => ['manifest.json', 'meta.json'].map((name) => join(dirname(p), name))),
  ]

  const r = mkRoot('note-batch')
  const batch = makeNoteUnit(r)
  const scoped = co.genUnitScope(r, NOTE + '/frames/2s')
  const dry = co.removeGenUnits(r, { tokens: scoped.tokens, dryRun: true })
  const actual = co.removeGenUnits(r, { tokens: scoped.tokens })
  out.c629 = {
    dry: {
      files: dry.files, bytes: dry.bytes, nestedKept: dry.keptFiles.some((name) => name.includes('/notes/')),
      defaultOnly: dry.planned.every((f) => !f.name.includes('/notes/')),
    },
    batch: {
      removed: actual.removedFiles, bytes: actual.bytes, frameGone: !existsSync(batch.frame),
      kept: [batch.nested, batch.top, batch.source, batch.asr, batch.other].every(existsSync),
    },
  }

  const rd = mkRoot('note-default')
  const d = makeNoteUnit(rd)
  const all = managed(d)
  const expected = pathsBytes(all)
  const pv = co.genUnitPreview(rd)
  const cleared = co.removeGenUnits(rd, { tokens: pv.tokens })
  out.c629.unitDefault = {
    count: all.length, expected, removed: cleared.removedFiles, bytes: cleared.bytes,
    allGone: all.every((p) => !existsSync(p)), topKept: existsSync(d.top), nestedKept: existsSync(d.nested),
    failed: cleared.failed.length, kept: cleared.keptFiles.length,
  }

  const rl = mkRoot('note-legacy')
  const l = makeNoteUnit(rl)
  // Older gen manifests had frame counts and no per-file bindings.
  rmSync(join(dirname(l.frame), 'meta.json'))
  put(join(dirname(l.frame), 'manifest.json'), JSON.stringify({ ok: true, tag: NOTE, step: 2, scene: false, frames: 1 }))
  const legacy = co.genUnitPreview(rl)
  const oldBatch = legacy.entries.find((item) => item.name.endsWith('/2s'))
  out.c629.legacy = { files: oldBatch.files, extra: legacy.foreign.some((item) => item.name.endsWith('/2s/gen-note-01.jpg')) }
  put(join(dirname(l.frame), 'manifest.json'), JSON.stringify({ ok: true, tag: NOTE, step: 2, scene: false,
    frames: 1, files: ['gen-note-01.jpg'] }))
  out.c629.legacy.listedFiles = co.genUnitPreview(rl).entries.find((item) => item.name.endsWith('/2s')).files

  const rproof = mkRoot('note-broken-binding')
  const proof = makeNoteUnit(rproof)
  put(proof.frame, 'USER') // 等长替换已绑定帧，不能退回 manifest 的旧名单授权。
  put(join(proof.unit, NOTE + '-memo-small-e6550101.txt'), 'user notes\n<!--end-->\n')
  const proofPreview = co.genUnitPreview(rproof)
  const proofClear = co.removeGenUnits(rproof, { tokens: proofPreview.tokens })
  out.c629.proof = {
    frameKept: readFileSync(proof.frame, 'utf8') === 'USER',
    credentialsKept: ['manifest.json', 'meta.json'].every((name) => existsSync(join(dirname(proof.frame), name))),
    namedNoteKept: existsSync(join(proof.unit, NOTE + '-memo-small-e6550101.txt')),
    neighborGone: !existsSync(proof.other), removed: proofClear.removedFiles,
  }

  const cliRoot = mkRoot('note-cli')
  const cliCache = join(cliRoot, SPECIAL_ROOT_NAME)
  markRoot(cliCache)
  const cliFiles = makeNoteUnit(cliCache)
  const frameSet = [cliFiles.frame, ...['manifest.json', 'meta.json'].map((name) => join(dirname(cliFiles.frame), name))]
  const cliExpected = pathsBytes(frameSet)
  const runCli = (extra) => spawnSync(process.execPath,
    [join(ROOT, 'tools', 'look.mjs'), 'clean', '--scope', NOTE + '/frames/2s', '--permanent', ...extra], {
      cwd: ROOT, encoding: 'utf8', timeout: 30000, env: {
        ...process.env, DSH_HOME: join(cliRoot, 'home'), BILI_WATCH_CACHE: cliCache, BILI_WATCH_DEPS: join(cliRoot, 'deps'),
      },
    })
  const cliDry = runCli(['--dry-run'])
  const cliDrySafe = frameSet.every(existsSync)
  const cli = runCli([])
  out.c629.cli = {
    dryRc: cliDry.status, dryOut: cliDry.stdout, drySafe: cliDrySafe, rc: cli.status,
    out: cli.stdout, err: cli.stderr, expected: cliExpected,
    gone: frameSet.every((p) => !existsSync(p)),
    kept: [cliFiles.nested, cliFiles.top, cliFiles.source, cliFiles.other, cliFiles.asr].every(existsSync),
  }

  /* ── 第3项 / C630 纯函数：选中但变了 → changed，未选中静默 ─────────────── */
  const CHG = 'gen-chg'
  const chgPaths = (root) => ({
    A: genFramePath(join(root, '_tasks', CHG), 2),
    B: genFramePath(join(root, '_tasks', CHG), 5),
    C: genFramePath(join(root, '_tasks', CHG), 10),
  })
  const makeChgUnit = (tag) => {
    const r = mkRoot('chg-' + tag)
    const p = chgPaths(r)
    const unit = join(r, '_tasks', CHG)
    writeGenFrame(unit, 2, 'AAAA'); writeGenFrame(unit, 5, 'BBBB'); writeGenFrame(unit, 10, 'CCCC')
    writeGenAsr(unit)
    put(join(r, '_tasks', CHG, 'source', 'r1', 'tool.bin'), 'BIN')
    return { r, p }
  }
  const tokenOf = (pv, suffix) => pv.entries
    .filter((e) => e.scope === 'batch' && e.name.endsWith(suffix))
    .map((e) => `${e.name}|${e.fp}`)
  const changedNames = (ex) => (ex.skipped || []).filter((s) => s && s.kind === 'changed').map((s) => s.name)

  // op1：只选 A，确认前改 A 内容。
  {
    const { r, p } = makeChgUnit('op1')
    const pv = co.genUnitPreview(r)
    const tokA = tokenOf(pv, 'frames/2s')
    writeFileSync(p.A, 'AAAA-CHANGED')
    const ex = co.removeGenUnits(r, { tokens: tokA, mode: 'permanent' })
    out.c630 = out.c630 || {}
    out.c630.op1 = {
      tokensSelected: tokA.length,
      removed: ex.removedFiles,
      changedNames: changedNames(ex),
      AExists: existsSync(p.A),
      ASize: existsSync(p.A) ? statSync(p.A).size : 0,
      BExists: existsSync(p.B),
      CExists: existsSync(p.C),
    }
  }
  // op2：选 A + B，确认前改 A；B 应被删、A 保留、未选的 C 静默不进 skipped。
  {
    const { r, p } = makeChgUnit('op2')
    const pv = co.genUnitPreview(r)
    const tokA = tokenOf(pv, 'frames/2s')
    const tokB = tokenOf(pv, 'frames/5s')
    writeFileSync(p.A, 'AAAA-CHANGED')
    const ex = co.removeGenUnits(r, { tokens: [...tokA, ...tokB], mode: 'permanent' })
    out.c630.op2 = {
      tokensSelected: tokA.length + tokB.length,
      removed: ex.removedFiles,
      changedNames: changedNames(ex),
      AExists: existsSync(p.A),
      ASize: existsSync(p.A) ? statSync(p.A).size : 0,
      BExists: existsSync(p.B),
      CExists: existsSync(p.C),
    }
  }

  /* ── 第3项 / C630 路由层：needRepreview 取真实值（changedCount > 0）────── */
  {
    const rt = mkdtempSync(join(tmpdir(), 'c628-route-'))
    tmpRoots.push(rt)
    const home = join(rt, 'home'), deps = join(rt, 'deps')
    mkdirSync(home, { recursive: true }); mkdirSync(deps, { recursive: true })
    process.env.DSH_HOME = home
    process.env.BILI_WATCH_DEPS = deps
    delete process.env.BILI_WATCH_CACHE

    const idx = await import(pathToFileURL(join(ROOT, 'index.js')).href + '?c628route=' + Date.now())
    let route = null
    const ctx = {
      effect: (fn) => { fn(); return () => {} },
      webServer: { register: (r) => { route = r; return () => {} } },
      commands: { register: () => {} },
      on: () => {}, get: () => null,
      logger: { info() {}, warn() {}, error() {} },
    }
    idx.apply(ctx)
    if (!route || typeof route.handler !== 'function') throw new Error('NO_ROUTE')
    const { cacheDir } = await import(pathToFileURL(join(ROOT, 'lib/cache-path.mjs')).href)
    const cache = cacheDir()
    const UNIT = 'gen-route1234567'
    const udir = join(cache, '_tasks', UNIT)
    const A = writeGenFrame(udir, 2, 'AAAA')
    const B = writeGenFrame(udir, 5, 'BBBB')
    writeGenAsr(udir)
    put(join(udir, 'source', 'r1', 'tool.bin'), 'BIN')

    const post = async (urlPath, body) => {
      const req = new EventEmitter()
      req.method = 'POST'; req.url = urlPath
      req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
      req.socket = { remoteAddress: '127.0.0.1' }
      let code = null, raw = null
      const res = { writeHead(c) { code = c; return this }, setHeader() { return this },
        write() { return this }, end(s) { raw = s; return this } }
      const p = route.handler(req, res)
      setImmediate(() => { req.emit('data', JSON.stringify(body || {})); req.emit('end') })
      await p
      let json = null
      try { json = JSON.parse(raw) } catch {}
      return { code, json }
    }
    const pv = await post('/api/bili-watch/cache/gen/preview', {})
    const ents = pv.json?.data?.entries || []
    const tokA = ents.filter((e) => e.scope === 'batch' && e.name.endsWith('frames/2s')).map((e) => `${e.name}|${e.fp}`)
    const tokB = ents.filter((e) => e.scope === 'batch' && e.name.endsWith('frames/5s')).map((e) => `${e.name}|${e.fp}`)
    writeFileSync(A, 'AAAA-CHANGED')
    const cl = await post('/api/bili-watch/cache/gen/clear', { tokens: [...tokA, ...tokB], confirmed: true })
    const data = cl.json?.data || {}
    out.c630.route = {
      code: cl.code,
      ok: cl.json?.ok,
      needRepreview: data.needRepreview,
      removed: data.removed,
      changedCount: (data.skipped || []).filter((s) => s && s.kind === 'changed').length,
      AExists: existsSync(A),
      BExists: existsSync(B),
    }

    const mixed = makeNoteUnit(cache)
    const changedExtra = join(mixed.unit, 'extras', 'to-replace.txt')
    put(changedExtra, 'before')
    const preview = (await post('/api/bili-watch/cache/gen/preview', {})).json.data
    const tokens = preview.tokens.filter((token) => token.startsWith('_tasks/gen-note|') || token.startsWith('_tasks/gen-note/frames/2s|'))
    const extra = (suffix) => preview.foreign.find((file) => file.name.endsWith(suffix)).token
    const topToken = extra('/gen-note/我的备注.txt')
    const changedToken = extra('/extras/to-replace.txt')
    const confirm = (scopeTokens, extraTokens) => post('/api/bili-watch/cache/gen/clear', {
      tokens: scopeTokens, extraTokens, confirmed: true,
    })
    const old = await confirm(['_tasks/gen-note|0123456789abcdef'], [])
    const outside = await confirm(tokens, [extra('/gen-route1234567/source/r1/tool.bin')])
    const locks = makeLocks({ ttlMs: 1800000 })
    const lock = locks.tryLockSync(dirname(mixed.source), '.source-download.lock')
    const locked = await confirm(tokens, [topToken, changedToken])
    locks.unlock(lock)
    const rejectedSafely = [mixed.frame, mixed.top, changedExtra].every(existsSync)
    const inserted = join(mixed.unit, 'new.txt')
    put(inserted, 'new')
    const newOwned = writeGenAsr(mixed.unit, 'new ASR', 'e6550102')
    put(changedExtra + '.new', 'after!')
    renameSync(changedExtra + '.new', changedExtra)
    const planned = [...managed(mixed), mixed.top]
    const expectedBytes = pathsBytes(planned)
    const receipt = await confirm(tokens, [topToken, changedToken])
    const rr = receipt.json.data
    out.c629.mixedRoute = {
      oldRejected: old.json.data.needRepreview && old.json.data.removed === 0,
      outsideRejected: outside.json.data.needRepreview && outside.json.data.removed === 0,
      lockCreated: Boolean(lock), lockRejected: locked.json.data.locked && locked.json.data.removed === 0, rejectedSafely,
      code: receipt.code, ok: receipt.json.ok, count: planned.length, expectedBytes,
      removed: rr.removed, bytes: rr.bytes, failed: rr.failed.length, needRepreview: rr.needRepreview,
      changed: rr.skipped.filter((item) => item.kind === 'changed').map((item) => item.name),
      allPlannedGone: planned.every((p) => !existsSync(p)), changedBytes: readFileSync(changedExtra, 'utf8'),
      nestedBytes: readFileSync(mixed.nested, 'utf8'), insertedKept: existsSync(inserted) && existsSync(newOwned),
    }
  }
  out.fatal = null
} catch (e) {
  out.fatal = String((e && e.stack) || e)
} finally {
  for (const r of tmpRoots) { try { rmSync(r, { recursive: true, force: true }) } catch {} }
}
process.stdout.write('C628_THREE_JSON=' + JSON.stringify(out) + '\n')
