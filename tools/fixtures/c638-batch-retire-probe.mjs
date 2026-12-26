/**
 * C638 取证夹具：批次逐成员核验四件事（DSH 20261210-0109 授权）。
 *
 * 真 import 产品函数 verifyBatch / splitCredentials（lib/batch-retire.mjs）、
 * lockState / rootScopes / scopesFromEntryNames（lib/locks.mjs、lib/clean-scopes.mjs）、
 * deletePaths（lib/recycle.mjs），mkdtemp 隔离根真造批次目录 + manifest.json（带 at）
 * + meta.json（逐写盘点 v2）+ 真 JPG，真摆符合命名但未登记的图片、真锁体、真删真读回。
 * 时间判据不在这里写死（等裁定），manifest.at 原样带出供注入。stdout 一行 JSON。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, truncateSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const { verifyBatch, splitCredentials } = await import(pathToFileURL(join(ROOT, 'lib/batch-retire.mjs')).href)
const { lockState } = await import(pathToFileURL(join(ROOT, 'lib/locks.mjs')).href)
const { rootScopes, scopesFromEntryNames } = await import(pathToFileURL(join(ROOT, 'lib/clean-scopes.mjs')).href)
const { deletePaths } = await import(pathToFileURL(join(ROOT, 'lib/recycle.mjs')).href)

const BV = 'BV1aaaaaaaaa'
const NOW = Date.now()
const tmpRoots = []
const mkRoot = (tag) => {
  const d = mkdtempSync(join(tmpdir(), 'c638-' + tag + '-'))
  tmpRoots.push(d)
  return d
}
const putJpg = (dir, name, size = 64) => {
  const p = join(dir, name)
  writeFileSync(p, 'x')
  truncateSync(p, size)
  return p
}
// 逐写盘点 v2（ledgerFilesOf 读 meta.json.files[].name + boundFiles 的 dir/bytes/sha256）
// boundFiles 齐备才会进 shaVerified，删除授权才认；老账本只写 files 的另造在 aNoEvidence 场景。
import { createHash } from 'node:crypto'
const fileSha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const putLedger = (dir, names, { bound = true } = {}) => {
  const files = names.map((name) => ({ name, bytes: statSync(join(dir, name)).size, sha256: fileSha(join(dir, name)) }))
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({
    ledgerVersion: 2,
    files,
    boundFiles: bound ? files.map((f) => ({ ...f, dir: resolve(dir) })) : [],
  }))
}
// manifest.json 带 at（Astra 2146 的时间源，本夹具原样带出不判）
const putManifest = (dir, names, at = NOW) => {
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    ok: true, bv: BV, p: 1, frames: names.length, files: names, at,
  }))
}
const listNames = (dir) => () => readdirSync(dir).filter((n) => /\.(jpg|json)$/i.test(n))
const liveBody = (pid = process.pid) => JSON.stringify({ pid, at: Date.now(), ttlMs: 1800000 }) + '\n'

const out = {}
try {
  // ── A1 有效批次：manifest.files 与 meta ledger 齐全、盘上只有登记成员 ──────────────
  {
    const d = mkRoot('valid')
    const names = [1, 2, 3].map((i) => `${BV}-0${i}.jpg`)
    names.forEach((n) => putJpg(d, n))
    putLedger(d, names); putManifest(d, names)
    const r = verifyBatch(d, { bv: BV, listNames: listNames(d) })
    out.aValid = {
      memberNames: r.memberNames.length, registered: r.registered.length,
      proven: r.proven.length, unregistered: r.unregisteredMembers, unproven: r.unprovenMembers,
      removable: r.removable, keep: r.keep, missing: r.missing, keptNoEvidence: r.keptNoEvidence,
      credentialNames: r.credentialNames.sort(), allProven: r.allProven,
      retirable: r.retirable, frames: r.frames, atIsNow: r.manifestAt === NOW,
    }
  }
  // ── A2 夹入符合命名但未登记的图片 BV-04.jpg（成员级：04 保留原字节，01/02/03 照回收）──────
  {
    const d = mkRoot('intruder')
    const names = [1, 2, 3].map((i) => `${BV}-0${i}.jpg`)
    names.forEach((n) => putJpg(d, n))
    putLedger(d, names); putManifest(d, names)
    const intruder = putJpg(d, `${BV}-04.jpg`, 999)
    const before = statSync(intruder).size
    const r = verifyBatch(d, { bv: BV, listNames: listNames(d) })
    const mf = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'))
    out.aIntruder = {
      unregistered: r.unregisteredMembers, removable: r.removable, keep: r.keep,
      allProven: r.allProven, retirable: r.retirable,
      intruderBytesUnchanged: statSync(intruder).size === before && before === 999,
      manifestFilesIntact: mf.files.length === 3 && !mf.files.includes(`${BV}-04.jpg`),
    }
  }
  // ── A3 整树认领不代替逐成员：盘上 3 帧、清单只登记 2 帧，第 3 帧变未登记 ──────────
  {
    const d = mkRoot('partial')
    const onDisk = [1, 2, 3].map((i) => `${BV}-0${i}.jpg`)
    onDisk.forEach((n) => putJpg(d, n))
    const listed = onDisk.slice(0, 2)
    putLedger(d, listed); putManifest(d, listed)
    const r = verifyBatch(d, { bv: BV, listNames: listNames(d) })
    out.aPartial = {
      unregistered: r.unregisteredMembers, removable: r.removable, keep: r.keep,
      allProven: r.allProven, retirable: r.retirable,
      memberNamesLen: r.memberNames.length,
    }
  }
  // ── A4 登记但凭证核不过：manifest.files 有 04、meta ledger 没有 ────────────────────
  {
    const d = mkRoot('unproven')
    const listed = [1, 2, 3, 4].map((i) => `${BV}-0${i}.jpg`)
    listed.forEach((n) => putJpg(d, n))
    putLedger(d, listed.slice(0, 3)); putManifest(d, listed)
    const r = verifyBatch(d, { bv: BV, listNames: listNames(d) })
    out.aUnproven = {
      unproven: r.unprovenMembers, removable: r.removable, keep: r.keep,
      allProven: r.allProven, retirable: r.retirable,
    }
  }
  // ── A6 无可靠写入证据旧件：manifest 登记但 meta 无 boundFiles（只按名字命中）──────
  //   本轮保留并报占用（keptNoEvidence），不承诺永久不可回收。
  {
    const d = mkRoot('noevidence')
    const names = [1, 2, 3].map((i) => `${BV}-0${i}.jpg`)
    names.forEach((n) => putJpg(d, n))
    putLedger(d, names, { bound: false }); putManifest(d, names)
    const r = verifyBatch(d, { bv: BV, listNames: listNames(d) })
    out.aNoEvidence = {
      removable: r.removable, keep: r.keep,
      keptNoEvidence: r.keptNoEvidence, unproven: r.unprovenMembers,
      retirable: r.retirable,
    }
  }
  // ── A7 missing：manifest.files 记了但盘上没有 —— 残批状态单独输出，不阻断旁边成员 ──
  {
    const d = mkRoot('missing')
    const onDisk = [1, 2].map((i) => `${BV}-0${i}.jpg`)
    onDisk.forEach((n) => putJpg(d, n))
    const listed = [1, 2, 3].map((i) => `${BV}-0${i}.jpg`)
    putLedger(d, onDisk); putManifest(d, listed)
    const r = verifyBatch(d, { bv: BV, listNames: listNames(d) })
    out.aMissing = {
      missing: r.missing, removable: r.removable, keep: r.keep,
      allProven: r.allProven, retirable: r.retirable,
    }
  }
  // ── A5 缺 BV 上下文抛错（反向：没 BV 推不出成员）─────────────────────────────────
  {
    let threw = false
    try { verifyBatch(mkRoot('nobv'), { listNames: () => [] }) } catch { threw = true }
    out.aMissingBv = { threw }
  }
  // ── B 凭证先于成员：混合队列拆成 keep（凭证）与 candidates（帧）────────────────────
  {
    const entries = [
      { name: `${BV}-01.jpg`, size: 10 }, { name: 'manifest.json', size: 20 },
      { name: `${BV}-02.jpg`, size: 30 }, { name: 'meta.json', size: 40 },
    ]
    const { keep, candidates } = splitCredentials(entries)
    out.bOrder = {
      keep: keep.map((e) => e.name).sort(),
      candidates: candidates.map((e) => e.name).sort(),
      noCredentialInCandidates: !candidates.some((e) => e.name === 'manifest.json' || e.name === 'meta.json'),
    }
  }
  // ── C 两种锁：批次 .lock 与 P 层 .source.lock，走真实 lockState 注入 ─────────────────
  {
    const d = mkRoot('locks')
    const batch = join(d, BV, 'frames', 'p1', '2s')
    mkdirSync(batch, { recursive: true })
    const names = [1, 2, 3].map((i) => `${BV}-0${i}.jpg`)
    names.forEach((n) => putJpg(batch, n))
    putLedger(batch, names); putManifest(batch, names)
    // 批次级活锁
    writeFileSync(join(batch, '.lock'), liveBody())
    const ls = lockState(d, 1800000, { scopes: rootScopes(d, 'auto-root') })
    const r = verifyBatch(batch, {
      bv: BV, listNames: listNames(batch),
      lockVerdict: () => ({ locked: ls.state === 'locked', unknown: ls.state === 'unknown', state: ls.state }),
    })
    out.cBatchLock = { state: ls.state, locked: r.locked, retirable: r.retirable, allProven: r.allProven }
    // 释放（死 pid + 过期 TTL）后应可回收
    writeFileSync(join(batch, '.lock'), JSON.stringify({ pid: 99999999, at: Date.now() - 7200000, ttlMs: 1000 }) + '\n')
    const ls2 = lockState(d, 1800000, { scopes: rootScopes(d, 'auto-root') })
    const r2 = verifyBatch(batch, {
      bv: BV, listNames: listNames(batch),
      lockVerdict: () => ({ locked: ls2.state === 'locked', unknown: ls2.state === 'unknown', state: ls2.state }),
    })
    out.cBatchReleased = { state: ls2.state, locked: r2.locked, retirable: r2.retirable }
    // P 层 source.lock 精确指向该 BV（不误挡别的 BV）——判据6 的形态
    const d2 = mkRoot('srclock')
    const pDir = join(d2, BV, 'frames', 'p1')
    mkdirSync(pDir, { recursive: true })
    writeFileSync(join(pDir, '.source.lock'), liveBody())
    const srcMine = lockState(d2, 1800000, { scopes: scopesFromEntryNames(d2, [BV]) })
    const srcOther = lockState(d2, 1800000, { scopes: scopesFromEntryNames(d2, ['BV2other1234']) })
    out.cSourceLock = { mineLocked: srcMine.state === 'locked', otherFree: srcOther.state === 'free' }
  }
  // ── D 实际成功移出字节作为停止条件：deletePaths 真删真统计 ────────────────────────
  {
    const d = mkRoot('bytes')
    const files = [1, 2, 3].map((i) => putJpg(d, `${BV}-0${i}.jpg`, 100 + i))
    const plannedBytes = files.reduce((n, p) => n + statSync(p).size, 0)
    const entries = files.map((p) => ({ path: p, name: p.split(/[\\/]/).pop(), bytes: statSync(p).size }))
    const rr = deletePaths(entries, { mode: 'permanent', root: d })
    out.dBytes = {
      removed: rr.removed, bytes: rr.bytes, plannedBytes,
      actualEqualsSum: rr.bytes === plannedBytes && rr.removed === 3,
      allGone: files.every((p) => !existsSync(p)),
    }
  }
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  for (const d of tmpRoots) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
}

process.stdout.write(JSON.stringify(out))
