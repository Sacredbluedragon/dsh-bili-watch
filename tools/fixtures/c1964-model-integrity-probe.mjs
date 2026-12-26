/**
 * C1964 模型完整性专测（20261223 模型完整性任务）：
 * 只认目标仓库当前 refs/main 的快照；造离线合成 HF_HOME（临时目录）验证：
 *   正常完整、只装了别的仓库、旧版本完整而当前 ref 残缺、体积达标但拒读、
 *   refs/main 缺失/内容无效/指向不存在、缺必要文件、blob 链接布局、
 *   以及 DEPS 坏 PROJ 好时面板行与 doctor 只判选中的 DEPS、另一份只提示。
 *
 * 只导入产品纯函数（lib/model-integrity.mjs + lib/doctor.mjs），不加载模型、不联网、
 * 不碰用户模型。拒读用临时文件 ACL（仅 Windows，结束恢复并删临时目录）。
 */
import {
  closeSync, existsSync, ftruncateSync, linkSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const REPO = 'models--Systran--faster-whisper-small'
const OTHER = 'models--other--repo'
const REV_OLD = 'oldrev0000000000000000000000000000000000'
const REV_NEW = 'newrev1111111111111111111111111111111111'
const sandbox = mkdtempSync(join(tmpdir(), 'bw-c1964-'))
const isWin = process.platform === 'win32'
const user = process.env.USERNAME || process.env.USER || ''

const bigFile = (p, size) => {
  mkdirSync(dirname(p), { recursive: true })
  const fd = openSync(p, 'w')
  try { ftruncateSync(fd, size) } finally { closeSync(fd) }
}
const tiny = (p, s = '{}') => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s, 'utf8') }
const makeRepo = (home, repo, rev, { bytes, missing = [], ref = null } = {}) => {
  const repoDir = join(home, 'hub', repo)
  const snap = join(repoDir, 'snapshots', rev)
  mkdirSync(snap, { recursive: true })
  bigFile(join(snap, 'model.bin'), bytes)
  if (!missing.includes('config.json')) tiny(join(snap, 'config.json'))
  if (!missing.includes('tokenizer.json')) tiny(join(snap, 'tokenizer.json'))
  if (!missing.includes('vocabulary.txt')) tiny(join(snap, 'vocabulary.txt'))
  mkdirSync(join(repoDir, 'blobs'), { recursive: true })
  mkdirSync(join(repoDir, 'refs'), { recursive: true })
  if (ref !== null) tiny(join(repoDir, 'refs', 'main'), ref)
  return { repoDir, snap }
}
const baseOf = (name) => join(sandbox, name)
const mkLight = (name) => {
  const base = baseOf(name)
  const deps = join(base, 'deps')
  const proj = join(base, 'proj')
  mkdirSync(deps, { recursive: true })
  mkdirSync(proj, { recursive: true })
  return { base, deps, proj, depsHome: join(deps, '.hf-home'), projHome: join(proj, '.hf-home') }
}
const homesFor = (s) => [s.depsHome, s.projHome]
const doctorFor = async (s, doctorReport) => doctorReport({
  env: {
    BILI_WATCH_DEPS: s.deps,
    BILI_WATCH_PROJ: s.proj,
    BILI_WATCH_CACHE: join(s.base, 'cache'),
    DSH_HOME: join(s.base, 'home'),
    BILI_WATCH_FFMPEG: join(s.base, 'stub-ffmpeg.exe'),
    BILI_WATCH_FFPROBE: join(s.base, 'stub-ffprobe.exe'),
  },
  pluginRoot: ROOT,
  home: join(s.base, 'home'),
  cfg: {},
  probe: () => true,
  checkImport: () => true,
})

const out = { isWin, scenarios: {}, acl: null, fatal: null }
let aclFile = ''
try {
  const mi = await import(pathToFileURL(join(ROOT, 'lib', 'model-integrity.mjs')).href)
  const { modelRow, MODEL_MIN_BYTES } = mi
  const { doctorReport } = await import(pathToFileURL(join(ROOT, 'lib', 'doctor.mjs')).href)
  const REAL_BYTES = MODEL_MIN_BYTES + 1024

  const S = {}
  // 正常完整（35 位 hex 以外的短 rev 也合法；这里用真实 40 位）
  {
    const s = mkLight('proper'); S.proper = s
    makeRepo(s.depsHome, REPO, REV_NEW, { bytes: REAL_BYTES, ref: REV_NEW })
  }
  // 只有别的仓库完整，没有目标仓库
  {
    const s = mkLight('other-only'); S.otherOnly = s
    makeRepo(s.depsHome, OTHER, 'otherrev', { bytes: REAL_BYTES, ref: 'otherrev' })
  }
  // 目标仓库旧 revision 完整，但 refs/main 指向的当前 revision 残缺
  {
    const s = mkLight('old-complete-current-partial'); S.oldCompleteCurrentPartial = s
    makeRepo(s.depsHome, REPO, REV_OLD, { bytes: REAL_BYTES, ref: null })
    makeRepo(s.depsHome, REPO, REV_NEW, { bytes: 1024, ref: REV_NEW })
  }
  // 当前 ref 完整，但 model.bin 体积达标却拒读（临时文件 ACL）
  {
    const s = mkLight('unreadable'); S.unreadable = s
    const r = makeRepo(s.depsHome, REPO, REV_NEW, { bytes: REAL_BYTES, ref: REV_NEW })
    aclFile = join(r.snap, 'model.bin')
    if (isWin && user) {
      const a = spawnSync('icacls', [aclFile, '/deny', `${user}:(R)`], { encoding: 'utf8' })
      out.acl = { status: a.status, ok: a.status === 0 }
    } else {
      try { const fs = await import('node:fs'); fs.chmodSync(aclFile, 0) } catch {}
    }
  }
  // refs/main 缺失
  {
    const s = mkLight('ref-missing'); S.refMissing = s
    makeRepo(s.depsHome, REPO, REV_NEW, { bytes: REAL_BYTES, ref: null })
  }
  // refs/main 内容无效（含路径分隔符）
  {
    const s = mkLight('ref-invalid'); S.refInvalid = s
    makeRepo(s.depsHome, REPO, REV_NEW, { bytes: REAL_BYTES, ref: 'bad/rev' })
  }
  // refs/main 指向不存在的快照
  {
    const s = mkLight('ref-dangling'); S.refDangling = s
    makeRepo(s.depsHome, REPO, REV_NEW, { bytes: REAL_BYTES, ref: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' })
  }
  // 缺必要文件 config.json
  {
    const s = mkLight('missing-required'); S.missingRequired = s
    makeRepo(s.depsHome, REPO, REV_NEW, { bytes: REAL_BYTES, missing: ['config.json'], ref: REV_NEW })
  }
  // 目标仓库当前 ref 完整，model.bin 通过硬链接指向 blobs（常见链接布局的离线近似）
  {
    const s = mkLight('blob-link'); S.blobLink = s
    const r = makeRepo(s.depsHome, REPO, REV_NEW, { bytes: 1024, ref: REV_NEW })
    const blob = join(r.repoDir, 'blobs', 'blob-model')
    bigFile(blob, REAL_BYTES)
    rmSync(join(r.snap, 'model.bin'), { force: true })
    linkSync(blob, join(r.snap, 'model.bin'))
  }
  // 两处落点：DEPS 当前残缺 + PROJ 完整 → 只判 DEPS，另一份只提示
  {
    const s = mkLight('deps-bad-proj-good'); S.depsBadProjGood = s
    makeRepo(s.depsHome, REPO, REV_NEW, { bytes: 1024, ref: REV_NEW })
    makeRepo(s.projHome, REPO, REV_NEW, { bytes: REAL_BYTES, ref: REV_NEW })
  }

  for (const [name, s] of Object.entries(S)) {
    const homes = homesFor(s)
    const row = modelRow(homes, { mask: (p) => p })
    const doc = await doctorFor(s, doctorReport)
    const item = (doc.items || []).find((i) => i.id === 'model') || null
    out.scenarios[name] = {
      row: { ok: row.ok, state: row.state, path: row.path, snapshotDir: row.snapshotDir, detail: row.detail },
      doctor: item ? { ok: item.ok, detail: item.detail, fix: item.fix } : null,
      doctorAsr: (doc.items || []).find((i) => i.id === 'asr') || null,
    }
  }
} catch (e) {
  out.fatal = String(e && e.stack ? e.stack : e).slice(0, 2000)
} finally {
  if (aclFile) {
    if (isWin && user) {
      try { spawnSync('icacls', [aclFile, '/remove:d', user], { encoding: 'utf8' }) } catch {}
    } else {
      try { (await import('node:fs')).chmodSync(aclFile, 0o600) } catch {}
    }
  }
  try { rmSync(sandbox, { recursive: true, force: true }) } catch {}
}
process.stdout.write(JSON.stringify(out))
