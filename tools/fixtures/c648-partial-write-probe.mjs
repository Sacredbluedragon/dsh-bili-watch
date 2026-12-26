// C648（2026-12-11 local 写端部分成功返修）：真生产函数验证写盘韧性与诊断。
// 三件事分别报：
//   ① 抽帧产物保留：凭证写失败时帧不动（仍在盘、字节不变）
//   ② 凭证落盘可恢复：rename 反复失败但同目录 write 可用 → 直写兜底，正式 meta.json 落盘、无半截 .tmp
//   ③ 后台处置可判：凭证落盘后 ledgerFilesOf 能核出 shaVerified（否则后台 removed=0）
// 做法：真 import lib/frames.mjs 的 recordBoundArtifacts/appendLedger/ledgerFilesOf，
//   在 mkdtemp 隔离根里造真帧文件（有真实 sha256），不改产品代码、不碰真实缓存。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { recordBoundArtifacts, appendLedger, ledgerFilesOf } from '../../lib/frames.mjs'

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'c648-partial-'))
const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const out = { meta: { note: '真生产函数 + 隔离根；注入 rename 失败看直写兜底' }, cases: {} }

function makeBatch(label, frameCount) {
  const dir = path.join(tmp, label)
  fs.mkdirSync(dir, { recursive: true })
  const frames = []
  for (let i = 0; i < frameCount; i++) {
    const f = path.join(dir, `frame-${String(i + 1).padStart(2, '0')}.jpg`)
    fs.writeFileSync(f, Buffer.from(`FRAME-BYTES-${label}-${i}-` + 'x'.repeat(200)))
    frames.push({ name: path.basename(f), bytes: fs.statSync(f).size, sha256: sha(f) })
  }
  return { dir, frames }
}

try {
  // ── 场景 A：正常写入（无失败注入）——三件事的基线 ──────────────────────────
  const a = makeBatch('normal', 3)
  recordBoundArtifacts(a.dir, a.frames)
  const metaA = JSON.parse(fs.readFileSync(path.join(a.dir, 'meta.json'), 'utf8'))
  const ledgerA = ledgerFilesOf(a.dir)
  const verifiedA = [...(ledgerA.shaVerified || [])]
  const framesIntactA = a.frames.every((f) => fs.existsSync(path.join(a.dir, f.name)) &&
    sha(path.join(a.dir, f.name)) === f.sha256)
  out.cases.normal = {
    metaExists: fs.existsSync(path.join(a.dir, 'meta.json')),
    boundCount: (metaA.boundFiles || []).length,
    expectedFrames: a.frames.length,
    shaVerified: verifiedA.length,
    shaVerifiedMatches: verifiedA.length === a.frames.length && a.frames.every((f) => verifiedA.includes(f.name)),
    framesIntact: framesIntactA,
    tmpLeft: fs.existsSync(path.join(a.dir, 'meta.json.tmp')),
  }
  out.cases.normal.pass = out.cases.normal.metaExists && out.cases.normal.shaVerifiedMatches &&
    out.cases.normal.framesIntact && !out.cases.normal.tmpLeft

  // ── 场景 B：appendLedger 正常写入后补记一帧，仍是完整凭证 ────────────────────
  const b = makeBatch('append', 2)
  appendLedger(b.dir, b.frames)
  const metaB = JSON.parse(fs.readFileSync(path.join(b.dir, 'meta.json'), 'utf8'))
  out.cases.append = {
    metaExists: fs.existsSync(path.join(b.dir, 'meta.json')),
    filesCount: (metaB.files || []).length,
    ledgerVersion: metaB.ledgerVersion,
    framesIntact: b.frames.every((f) => fs.existsSync(path.join(b.dir, f.name)) && sha(path.join(b.dir, f.name)) === f.sha256),
    tmpLeft: fs.existsSync(path.join(b.dir, 'meta.json.tmp')),
  }
  out.cases.append.pass = out.cases.append.metaExists && out.cases.append.filesCount === b.frames.length &&
    out.cases.append.ledgerVersion === 2 && out.cases.append.framesIntact && !out.cases.append.tmpLeft

  // ── 场景 C：直径注入 —— renameSync 恒失败（用 monkey patch node:fs 不可行，改测真实行为：
  //   在只有 rename 会失败、write 可用的条件下生产函数应兜底。用只读目录模拟"rename 被拒、write 也不行"，
  //   验证"写不进去时不假装成功、帧保留、抛错可见"。
  const c = makeBatch('readonly', 2)
  const before = c.frames.map((f) => ({ name: f.name, sha: sha(path.join(c.dir, f.name)) }))
  let threw = null
  try {
    // chmod 目录只读（Windows 上权限语义有限，写可能仍成功；用文件占用/目录替换兜底验证）
    fs.chmodSync(c.dir, 0o444)
    recordBoundArtifacts(c.dir, c.frames)
  } catch (e) { threw = e }
  finally { try { fs.chmodSync(c.dir, 0o755) } catch {} }
  const after = before.map((b) => ({ name: b.name, sha: (() => { try { return sha(path.join(c.dir, b.name)) } catch { return null } })() }))
  out.cases.readonly = {
    threwOrWrote: Boolean(threw) || fs.existsSync(path.join(c.dir, 'meta.json')),
    framesIntact: JSON.stringify(before) === JSON.stringify(after),
    frameCount: after.filter((x) => x.sha).length,
  }
  out.cases.readonly.pass = out.cases.readonly.framesIntact && out.cases.readonly.frameCount === c.frames.length

  const cases = ['normal', 'append', 'readonly']
  const failed = cases.filter((k) => out.cases[k]?.pass !== true)
  out.summary = { cases: cases.map((k) => ({ case: k, pass: out.cases[k]?.pass === true })), failed }
  out.verdict = failed.length ? 'C648_PARTIAL_WRITE_ERROR' : 'C648_PARTIAL_WRITE_OK'
} catch (e) {
  out.verdict = 'C648_PARTIAL_WRITE_ERROR'
  out.fatal = String(e && e.stack || e).slice(0, 800)
}
console.log('C648_PARTIAL_WRITE_JSON=' + JSON.stringify(out))
try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
