// C648 补充：注入 rename 恒失败，验证 recordBoundArtifacts 的「直写兜底」分支。
// Real production imports; inject EPERM only for this isolated fixture's ledger renames.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import { recordBoundArtifacts, ledgerFilesOf } from '../../lib/frames.mjs'

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'c648b-fallback-'))
const out = { verdict: 'C648B_ERROR', cases: {} }
const oldRename = fs.renameSync
let injected = 0
fs.renameSync = (from, to) => {
  if (typeof from === 'string' && typeof to === 'string' &&
      from.startsWith(tmp + path.sep) && to.startsWith(tmp + path.sep) &&
      path.basename(from)==='meta.json.tmp' && path.basename(to)==='meta.json') {
    injected++
    throw Object.assign(new Error('simulated EPERM'), { code: 'EPERM' })
  }
  return oldRename(from,to)
}
syncBuiltinESMExports()
try {
  const dir = path.join(tmp, 'batch')
  fs.mkdirSync(dir, { recursive: true })
  const frames = []
  for (let i = 0; i < 3; i++) {
    const f = path.join(dir, `frame-${i + 1}.jpg`)
    fs.writeFileSync(f, Buffer.from(`C648B-FRAME-${i}-` + 'y'.repeat(160)))
    frames.push({
      name: path.basename(f),
      bytes: fs.statSync(f).size,
      sha256: createHash('sha256').update(fs.readFileSync(f)).digest('hex'),
    })
  }
  const metaPath = path.join(dir, 'meta.json')
  const tmpPath = metaPath + '.tmp'
  // rename 恒失败 → 应走 catch 直写 meta.json 成功、清掉 tmp、不抛错、帧不动。
  let threw = null
  try { recordBoundArtifacts(dir, frames) } catch (e) { threw = e }
  const metaExists = fs.existsSync(metaPath)
  let meta = null
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) } catch {}
  const ledger = metaExists ? ledgerFilesOf(dir) : null
  const verified = ledger && ledger.shaVerified ? [...ledger.shaVerified] : []
  const framesIntact = frames.every((f) => fs.existsSync(path.join(dir, f.name)))

  out.cases.fallback = {
    renameFailedAsExpected: injected > 0,
    injectedRenames: injected,
    threw: threw ? String(threw.message || threw).slice(0, 120) : null,
    metaWrittenDespiteRenameFail: metaExists && Array.isArray(meta?.boundFiles),
    boundCount: meta?.boundFiles?.length ?? 0,
    tmpCleaned: !fs.existsSync(tmpPath),
    shaVerified: verified.length,
    shaVerifiedMatches: verified.length === frames.length && frames.every((f) => verified.includes(f.name)),
    framesIntact,
  }
  out.cases.fallback.pass = out.cases.fallback.renameFailedAsExpected && !threw && out.cases.fallback.metaWrittenDespiteRenameFail &&
    out.cases.fallback.tmpCleaned && out.cases.fallback.shaVerifiedMatches && framesIntact

  // 场景 2：p 已存在一份合法旧账本 + rename 恒失败 → 'wx' 必抛 EEXIST，旧账本字节不动。
  //   锁住审查发现的回归：默认 'w' 会截断旧 meta.json 成半截、后台失去凭证退回 removed=0。
  const dir2 = path.join(tmp, 'batch-existing')
  fs.mkdirSync(dir2, { recursive: true })
  const oldMeta = JSON.stringify({
    ledgerVersion: 2, files: [{ name: 'old-frame.jpg' }],
    boundFiles: [{ name: 'old-frame.jpg', dir: dir2, bytes: 10, sha256: 'old-sha' }],
  }, null, 2) + '\n'
  fs.writeFileSync(path.join(dir2, 'meta.json'), oldMeta, 'utf8')
  const extra = [{
    name: 'new-frame.jpg', bytes: 20, sha256: 'new-sha',
  }]
  const beforeSecond = injected
  let threw2 = null
  try { recordBoundArtifacts(dir2, extra) } catch (e) { threw2 = e }
  const afterMeta = fs.readFileSync(path.join(dir2, 'meta.json'), 'utf8')
  out.cases.existingProtected = {
    threwOnExisting: Boolean(threw2),
    errno: threw2 ? (threw2.code || 'unknown') : null,
    oldBytesKept: afterMeta === oldMeta,
    injectedRenames: injected-beforeSecond,
  }
  out.cases.existingProtected.pass = out.cases.existingProtected.threwOnExisting &&
    out.cases.existingProtected.injectedRenames > 0 && out.cases.existingProtected.errno === 'EEXIST' && out.cases.existingProtected.oldBytesKept

  out.verdict = out.cases.fallback.pass && out.cases.existingProtected.pass
    ? 'C648B_FALLBACK_OK' : 'C648B_FALLBACK_ERROR'
} catch (e) {
  out.fatal = String(e && e.stack || e).slice(0, 900)
} finally {
  fs.renameSync=oldRename
  syncBuiltinESMExports()
}
console.log('C648B_FALLBACK_JSON=' + JSON.stringify(out))
try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
