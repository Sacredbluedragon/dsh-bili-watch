// C646（2026-12-10，B 节裁定 1502 真实验收）：
//   在隔离缓存里用正常 BV 生产路径自身写成一批（真 CLI `frames` 命令，不带 --out、不手工造目录），
//   产品自己写 manifest.json + meta.json(boundFiles 带真 sha256)；再从后台实际入口 autoCleanCache
//   跑到期限处置，核验四件事：同批成员有 shaVerified、到期帧确实离盘、同名未登记成员原字节保留、
//   实际回执字段对得上。另覆盖重建/--fresh 既有路径与 peek/grab/local 三条写出分支的据实区分。
//
// 媒体输入本地化（回件明示替代哪一层）：
//   bili-mock-preload 替代 B 站 HTTP API 层（view/playurl/nav），
//   c549-exec-hook 替代 ffmpeg 转码层（按 .jpg 参数写真 1x1 JPEG，含 %02d pattern），
//   c549-mock-server 提供假 video.bin 供下载层。
//   look.mjs 的写入侧 recordFrameBindings/fileIdentity/recordBoundArtifacts 与
//   后台 autoCleanCache/verifyBatch/ledgerFilesOf 全部是真实现。
// 唯一注入：把产品自己写出的 manifest.at 推到过期（模拟时间流逝）；夹入一个符合命名但未登记的
//   同名用户帧（反面样本）。批次目录、帧、manifest、meta 都是产品真实写出的。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, basename, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { CACHE_MARK } from '../../lib/consts.mjs'
import { ledgerFilesOf } from '../../lib/frames.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const TREE = join(HERE, '..', '..')
const LOOK = join(TREE, 'tools', 'look.mjs')
const IDX = join(TREE, 'index.js')
const CHILD = join(HERE, 'c1a1a2-child.mjs')
const PRELOAD = pathToFileURL(join(HERE, 'bili-mock-preload.mjs')).href
const HOOK = pathToFileURL(join(HERE, 'c549-exec-hook.mjs')).href
const WORKER = new URL('./c549-mock-server.mjs', import.meta.url)

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const jpgNames = (d) => { try { return readdirSync(d).filter((n) => /\.jpg$/i.test(n)).sort() } catch { return [] } }
const DAY = 86400000
const NOW = Date.now()
const stamp = (daysAgo) => new Date(NOW - daysAgo * DAY)

const baseEnv = (over) => {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME', 'BILI_WATCH_FFMPEG', 'BILI_WATCH_OUT']) delete env[k]
  return { ...env, ...over }
}

const worker = new Worker(WORKER)
const { port, bv } = await new Promise((resolve, reject) => {
  worker.once('message', resolve)
  worker.once('error', reject)
})

function makeRoot(tag) {
  const root = mkdtempSync(join(tmpdir(), 'c646-' + tag + '-'))
  const cache = join(root, SPECIAL_ROOT_NAME)
  const home = join(root, 'home')
  const deps = join(root, 'deps')
  for (const d of [cache, home, deps]) mkdirSync(d, { recursive: true })
  writeFileSync(join(cache, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  writeFileSync(join(deps, CACHE_MARK), 'deps root\n')
  writeFileSync(join(deps, 'cache-config.json'), JSON.stringify({ days: 1, maxMb: 100000, autoClean: true, deleteMode: 'permanent' }))
  return { tag, root, cache, home, deps }
}

// 真 CLI 跑 frames 命令：走 grabFrames → 真 recordFrameBindings → 自己写 manifest+meta
function cliWrite(s, extra = []) {
  const env = baseEnv({ BW_MOCK_PORT: String(port), DSH_HOME: s.home, BILI_WATCH_DEPS: s.deps, BILI_WATCH_CACHE: s.cache })
  const r = spawnSync(process.execPath, ['--import', PRELOAD, '--import', HOOK, LOOK, 'frames', bv, '--p', '1', '--step', '2', ...extra], {
    cwd: TREE, env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  })
  return { status: r.status, stdoutTail: String(r.stdout || '').slice(-400), stderrTail: String(r.stderr || '').slice(-300) }
}

// 递归找产品自己写出的批次目录（含 manifest.json + meta.json）
function findBatch(s) {
  const p1 = join(s.cache, bv, 'frames', 'p1')
  const walk = (d) => {
    let ents = []
    try { ents = readdirSync(d, { withFileTypes: true }) } catch { return null }
    if (ents.some((e) => e.name === 'manifest.json') && ents.some((e) => e.name === 'meta.json')) return d
    for (const e of ents) {
      if (!e.isDirectory()) continue
      const got = walk(join(d, e.name))
      if (got) return got
    }
    return null
  }
  return walk(p1)
}

function runStatus(s, watchPaths) {
  const plan = { calls: [{ method: 'GET', path: '/api/bili-watch/status' }], watchPaths }
  const r = spawnSync(process.execPath, [CHILD, JSON.stringify(plan), IDX], {
    env: baseEnv({ DSH_HOME: s.home, BILI_WATCH_CACHE: s.cache, BILI_WATCH_DEPS: s.deps }),
    encoding: 'utf8', timeout: 90000, cwd: TREE, maxBuffer: 8 * 1024 * 1024,
  })
  const lines = String(r.stdout || '').trim().split('\n').filter(Boolean)
  let parsed = null
  try { parsed = JSON.parse(lines[lines.length - 1]) } catch {}
  const call0 = parsed && parsed.calls && parsed.calls[0]
  const cache = call0 && call0.payload && call0.payload.data && call0.payload.data.cache
  return {
    rc: r.status, code: call0 ? call0.code : null,
    lastAutoClean: cache && cache.lastAutoClean,
    stderrTail: String(r.stderr || '').slice(-200),
  }
}

const out = { bv, ok: false, fatal: null }
try {
  // ── 主场景：真 CLI 自写批次 → 后台处置 → 四件事 ────────────────────────────────
  const s = makeRoot('live')
  const w = cliWrite(s)
  const dir = findBatch(s)
  if (!dir) throw new Error('产品真 CLI 没写出含 manifest+meta 的批次目录；stdout=' + w.stdoutTail + ' stderr=' + w.stderrTail)

  const mfPath = join(dir, 'manifest.json')
  const metaPath = join(dir, 'meta.json')
  const manifest = JSON.parse(readFileSync(mfPath, 'utf8'))
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
  const produced = Array.isArray(manifest.files) ? manifest.files.filter((n) => String(n).endsWith('.jpg')) : []
  // 真凭证：产品自己写的 boundFiles（带 sha256）
  const bound = Array.isArray(meta.boundFiles) ? meta.boundFiles : []
  const shaVerifiedNames = bound.filter((b) => typeof b.sha256 === 'string' && b.sha256).map((b) => b.name)
  // 用真 ledgerFilesOf 复核产品写的绑定
  const ledger = ledgerFilesOf(dir)
  const ledgerVerified = ledger && typeof ledger.shaVerified === 'function' ? [...ledger.shaVerified()] : (ledger && ledger.shaVerified ? [...ledger.shaVerified] : [])

  // 夹入一个符合 BV 命名但未登记的同名用户帧（反面样本，原字节要保留）
  const intruder = join(dir, `${bv}-99.jpg`)
  const intruderContent = 'USER-INTRUDER-DO-NOT-DELETE-' + 'X'.repeat(40)
  writeFileSync(intruder, intruderContent)
  const intruderBytes = statSync(intruder).size
  const intruderSha = sha(intruder)
  utimesSync(intruder, stamp(0), stamp(0))

  // 唯一注入：把产品自己写出的 manifest.at 推到过期（days=1，at 8 天前必过期）
  manifest.at = NOW - 8 * DAY
  writeFileSync(mfPath, JSON.stringify(manifest))
  for (const n of produced) {
    try { utimesSync(join(dir, n), stamp(0), stamp(0)) } catch {}
  }
  utimesSync(metaPath, stamp(0), stamp(0))

  const watch = [...produced.map((n) => join(dir, n)), intruder, mfPath, metaPath]
  const before = {
    produced, producedCount: produced.length,
    manifestAt: manifest.at,
    ledgerVersion: meta.ledgerVersion,
    boundNames: bound.map((b) => b.name),
    shaVerifiedNames,
    ledgerVerified,
    productWroteDir: relative(s.cache, dir),
    intruderBytes, intruderSha,
  }

  const r = runStatus(s, watch)
  const ac = r.lastAutoClean || {}
  const verdicts = Array.isArray(ac.batchVerdicts) ? ac.batchVerdicts : []
  // batchVerdicts[].dir 本来就是相对 cache 根的路径（index.js:1580 relative(cacheDir(),dir)），
  // 不能再 relative 一次——那样 find 永远失败、只能靠 verdicts[0] 兜底，多批次会选错批次。
  const mineFound = verdicts.find((v) => v.dir === before.productWroteDir)
  const mine = mineFound || verdicts[0] || {}
  const removable = Array.isArray(mine.removable) ? mine.removable : []
  const keep = Array.isArray(mine.keep) ? mine.keep : []

  const after = {
    framesGone: produced.map((n) => !existsSync(join(dir, n))),
    intruderAlive: existsSync(intruder),
    intruderBytesUnchanged: existsSync(intruder) && statSync(intruder).size === intruderBytes,
    intruderContentUnchanged: existsSync(intruder) && sha(intruder) === intruderSha,
    manifestAlive: existsSync(mfPath), metaAlive: existsSync(metaPath),
    verdictRemovable: removable,
    verdictKeep: keep,
    // batchVerdicts[].dir 本来就是相对 cache 根的路径，不再 relative 一次
    verdictDir: mine.dir || null,
    // 按 dir 精确定位自己批次是否成功（不靠 verdicts[0] 兜底）；多批次场景防选错批次
    mineLocatedByDir: !!mineFound,
  }
  // 第二次跑：不累积删、未删成员原字节不变
  const r2 = runStatus(s, [intruder, mfPath, metaPath])
  after.secondRun = {
    rc: r2.rc,
    removed: r2.lastAutoClean && r2.lastAutoClean.removed,
    intruderBytesUnchanged: existsSync(intruder) && statSync(intruder).size === intruderBytes,
    intruderContentUnchanged: existsSync(intruder) && sha(intruder) === intruderSha,
  }

  // 四件事
  const four = {
    // 1. 同批成员有 shaVerified：产品写的 boundFiles 覆盖全部 produced，且该批 verdict removable 含它们
    sameBatchShaVerified: produced.length > 0 && produced.every((n) => shaVerifiedNames.includes(n)) && produced.every((n) => removable.includes(n)),
    // 2. 到期帧确实离盘
    expiredFramesGone: produced.length > 0 && after.framesGone.every(Boolean),
    // 3. 同名未登记成员原字节保留：alive + bytes/content 不变，verdict keep 含它、removable 不含
    intruderKeptByteIdentical: after.intruderAlive && after.intruderBytesUnchanged && after.intruderContentUnchanged && keep.includes(basename(intruder)) && !removable.includes(basename(intruder)),
    // 4. 实际回执字段对得上
    receiptMatches: Number.isInteger(ac.removed) && ac.removed >= produced.length && after.verdictDir === before.productWroteDir && Array.isArray(ac.protectedNames),
  }
  out.main = {
    cli: w, before, after,
    clean: { rc: r.rc, code: r.code, removed: ac.removed, batchVerdicts: verdicts, protectedNames: ac.protectedNames, protectedBytes: ac.protectedBytes },
    four,
  }

  // ── 重建 / --fresh 既有路径：真 CLI 再跑一次带 --fresh，产品重建同目录帧 ──────────
  // 首次写出的批次已被上面删掉帧（manifest/meta 留着），--fresh 强制重抽应重新产出帧。
  const wf = cliWrite(s, ['--fresh'])
  const dirAfterFresh = findBatch(s)
  let manifestFresh = {}
  try { manifestFresh = JSON.parse(readFileSync(join(dirAfterFresh, 'manifest.json'), 'utf8')) } catch {}
  const freshFiles = Array.isArray(manifestFresh.files) ? manifestFresh.files.filter((n) => String(n).endsWith('.jpg')) : []
  const freshOnDisk = freshFiles.filter((n) => existsSync(join(dirAfterFresh, n)))
  out.freshPath = {
    cli: wf,
    producedAgain: freshFiles.length,
    onDiskAgain: freshOnDisk.length,
    rebuilt: freshFiles.length > 0 && freshOnDisk.length === freshFiles.length,
  }

  // ── Astra 1600 第一节：fresh 顺序回归的两条样本（独立隔离根，不干扰主场景） ────────
  // 反向：产品写批次并登记凭证 → 等长改写同名帧（字节数不变、只换内容）→ --fresh。
  //   断言改写后的字节仍在盘上（sha256 对得上），且命令按冲突口径处理而非静默成功。
  const sRev = makeRoot('fresh-rev')
  const wr0 = cliWrite(sRev)
  const dirRev = findBatch(sRev)
  if (!dirRev) throw new Error('反向样本：真 CLI 没写出批次；stdout=' + wr0.stdoutTail + ' stderr=' + wr0.stderrTail)
  const revNames = jpgNames(dirRev)
  if (!revNames.length) throw new Error('反向样本：产品批次目录里没有帧')
  const victim = join(dirRev, revNames[0])
  const origSha = sha(victim)
  const origLen = statSync(victim).size
  const changed = Buffer.from(readFileSync(victim))
  changed[0] = changed[0] ^ 0xff  // 等长改写：只换第一个字节的内容，长度不变
  writeFileSync(victim, changed)
  const rewrittenSha = sha(victim)
  const wr1 = cliWrite(sRev, ['--fresh'])
  const victimStill = existsSync(victim) ? sha(victim) : null
  out.freshReverse = {
    victim: revNames[0], origSha, rewrittenSha, onDiskSha: victimStill,
    bytesSameLength: existsSync(victim) && statSync(victim).size === origLen,
    byteStillThere: victimStill === rewrittenSha && rewrittenSha !== origSha,
    conflictReported: /无法证明属于本批|已停止/.test(String(wr1.stdoutTail || '') + String(wr1.stderrTail || '')),
    cli: wr1,
  }

  // 正向：普通有效旧帧（内容未变、有凭证）→ --fresh → 按既定方式重建成功。
  const sPos = makeRoot('fresh-pos')
  const wp0 = cliWrite(sPos)
  const dirPos = findBatch(sPos)
  if (!dirPos) throw new Error('正向样本：真 CLI 没写出批次；stdout=' + wp0.stdoutTail + ' stderr=' + wp0.stderrTail)
  const posBefore = jpgNames(dirPos)
  const wp1 = cliWrite(sPos, ['--fresh'])
  const dirPos2 = findBatch(sPos) || dirPos
  const posAfter = jpgNames(dirPos2)
  out.freshPositive = {
    before: posBefore.length, after: posAfter.length,
    namesMatch: posBefore.join(',') === posAfter.join(','),
    rebuilt: wp1.status === 0 && posAfter.length > 0 && posBefore.join(',') === posAfter.join(','),
    cli: wp1,
  }

  out.mediaSubstitution = {
    api: 'bili-mock-preload',
    ffmpeg: 'c549-exec-hook',
    download: 'c549-mock-server video.bin',
    note: 'look.mjs 写入侧与后台清理全是真实现；唯一注入=manifest.at 推过期 + 夹入未登记用户帧',
  }
  out.ok = Object.values(four).every(Boolean)
} catch (e) {
  out.fatal = String((e && e.stack) || e).slice(0, 900)
}

process.stdout.write('C646_WRITE_LIVE_JSON=' + JSON.stringify(out) + '\n')
worker.terminate()
