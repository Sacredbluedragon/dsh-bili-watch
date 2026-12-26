// C549（0.4.23 紧急返修）：撤回 -pN 名字认领后，新产物靠「写入记录目录绑定」清理。
//   真 CLI 写 P2/P10 产物 → 真 lib/cache-own.mjs 的四入口对四现场一致取舍 →
//   用户文件 sha256 前后逐字节一致；产品新写产物仍能清掉。
//   测试侧只造受控 B 站与子进程接缝；判定/记账函数全用产品真实现，不另写规则。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const TREE = join(HERE, '..', '..')
const LOOK = join(TREE, 'tools', 'look.mjs')
const PRELOAD = pathToFileURL(join(HERE, 'bili-mock-preload.mjs')).href
const HOOK = pathToFileURL(join(HERE, 'c549-exec-hook.mjs')).href
const WORKER = new URL('./c549-mock-server.mjs', import.meta.url)
const MOD_CACHE = pathToFileURL(join(TREE, 'lib', 'cache-own.mjs')).href
const MOD_FRAMES = pathToFileURL(join(TREE, 'lib', 'frames.mjs')).href
const MOD_KEYS = pathToFileURL(join(TREE, 'lib', 'keys.mjs')).href

const co = await import(MOD_CACHE)
const fr = await import(MOD_FRAMES)
const ky = await import(MOD_KEYS)
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const put = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s) }
const names = (d) => { try { return readdirSync(d).sort() } catch { return [] } }
const exists = (p) => existsSync(p)

const tmp = mkdtempSync(join(tmpdir(), 'c549-'))
const home = join(tmp, 'home')
const deps = join(tmp, 'deps')
// 新规则：工作根末段必须是专用名，否则 resolveCacheDir 会再拼一层，现场落到错位置。
const cache = join(tmp, SPECIAL_ROOT_NAME)
const outDir = join(tmp, 'out')
for (const d of [home, deps, cache, outDir]) mkdirSync(d, { recursive: true })
put(join(deps, '.bili-watch-root'), 'deps root\n')
writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ defaultOut: outDir }) + '\n', 'utf8')
put(join(deps, '.venv-ocr', 'Scripts', 'python.exe'), '')

const worker = new Worker(WORKER)
const { port, bv } = await new Promise((resolve, reject) => {
  worker.once('message', resolve)
  worker.once('error', reject)
})
function run(cmd, p) {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME', 'BILI_WATCH_FFMPEG', 'BILI_WATCH_OUT']) delete env[k]
  Object.assign(env, { BW_MOCK_PORT: String(port), DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_CACHE: cache })
  const r = spawnSync(process.execPath, ['--import', PRELOAD, '--import', HOOK, LOOK, cmd, bv, '--p', String(p)], {
    cwd: TREE, env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  })
  return { status: r.status, stderr: String(r.stderr || '').slice(-200) }
}

const out = { bv, write: {}, claims: {}, scenes: {}, all: {} }
try {
  // ---------- D1：真 CLI 写 P2 / P10（ocr 与 text 两条命令各真跑） ----------
  out.write.p2 = run('ocr', 2)
  out.write.p10 = run('ocr', 10)
  out.write.textP2 = run('text', 2)
  out.write.outNames = names(outDir)
  const rd = (f) => exists(join(outDir, f)) ? readFileSync(join(outDir, f), 'utf8') : ''
  out.write.p2txt = rd(`${bv}-ocr-p2.txt`)
  out.write.p10txt = rd(`${bv}-ocr-p10.txt`)
  // text 命令不带 textOut，落点固定在 videoDir（cache/BV/），不去 defaultOut。
  const cacheBv = join(cache, bv)
  out.write.textNames = names(cacheBv)
  out.write.textP2txt = exists(join(cacheBv, 'text-p2.txt')) ? readFileSync(join(cacheBv, 'text-p2.txt'), 'utf8') : ''

  // ---------- A1：撤回后名字不再构成凭证，P1 旧名仍认 ----------
  out.claims = {
    p2name: ky.PROVEN_NAME_RE.test('ocr-p2.txt'),
    p10name: ky.PROVEN_NAME_RE.test('ocr-p10.txt'),
    upperp2: ky.PROVEN_NAME_RE.test('OCR-P2.TXT'),
    p1name: ky.PROVEN_NAME_RE.test('ocr.txt'),
  }

  // 每个现场一个独立缓存根（带标记），避免 previewAll 枚举互相干扰。
  const sceneRoot = (tag) => { const d = join(cache, tag); mkdirSync(d, { recursive: true }); put(join(d, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() })); return d }
  // 每个现场根必须是「我们的缓存根」（isOurCacheRoot 查标记），否则 previewAll 直接 emptyPreview()。

  const USER = (tag) => `USER-FILE-${tag}-${'X'.repeat(24)}`

  // ① 缺账：BV 目录有 meta.json（BV 身份过）但这件 -p2 产物没有 bound 记录 → foreign 保留
  //    = 撤回名字认领后，旧版本写的 -pN 产物因没登记而清不掉（保守残留）。
  const s1 = sceneRoot('s1-noledger')
  const s1f = join(s1, bv, 'text-p2.txt'); put(s1f, USER('s1')); const s1sha = sha(s1f)
  put(join(s1, bv, 'meta.json'), JSON.stringify({ ledgerVersion: 2, files: [], boundFiles: [] }, null, 2) + '\n')

  // ② 旧记录同名替换：账本登记 text-p2.txt 旧 sha，当前是同名用户文件（sha 不符）→ 不授权
  const s2 = sceneRoot('s2-samename')
  const s2f = join(s2, bv, 'text-p2.txt'); put(s2f, USER('s2')); const s2sha = sha(s2f)
  // bytes 故意吻合当前文件、只让 sha 不符 —— 专打「只按字节数就会被同名替换骗过」的口子。
  fr.recordBoundArtifacts(join(s2, bv), [{ name: 'text-p2.txt', bytes: statSync(s2f).size, sha256: 'a'.repeat(64) }])

  // ③ 外部目录同名碰撞：BV 目录里是用户文件，账本登记的 dir 却指向外部 outDir
  //    （旧代码把外部产物 basename 塞进 videoDir 账本造成的串味）→ dir 不合 → 不授权
  const s3 = sceneRoot('s3-outcollision')
  const s3f = join(s3, bv, 'text-p2.txt'); put(s3f, USER('s3')); const s3sha = sha(s3f)
  // recordBoundArtifacts 会把 dir 强制写成 resolve(本目录)，故此处直写 meta.json 造「登记目录指向外部」的串味账本。
  put(join(s3, bv, 'meta.json'), JSON.stringify({
    ledgerVersion: 2,
    files: [{ name: 'text-p2.txt' }],
    boundFiles: [{ name: 'text-p2.txt', dir: outDir, bytes: statSync(s3f).size, sha256: s3sha }],
  }, null, 2) + '\n')

  // ④ 大小写变体：账本登记 sub-p2.txt，目录里是 SUB-P2.TXT → 名字对不上 → 不授权
  const s4 = sceneRoot('s4-case')
  const s4f = join(s4, bv, 'SUB-P2.TXT'); put(s4f, USER('s4')); const s4sha = sha(s4f)
  fr.recordBoundArtifacts(join(s4, bv), [{ name: 'sub-p2.txt', bytes: 3, sha256: sha(s4f) }])

  // ⑤ 产品产物正常：真记账 dir=本目录、bytes/sha 吻合 → own → 删得掉
  const s5 = sceneRoot('s5-owned')
  const s5f = join(s5, bv, 'text-p2.txt'); put(s5f, 'OUR-ARTIFACT-P2-' + 'Q'.repeat(24))
  fr.recordBoundArtifacts(join(s5, bv), [{ name: 'text-p2.txt', bytes: statSync(s5f).size, sha256: sha(s5f) }])

  // ---------- 四入口 dryRun 判定（同一归属应一致） ----------
  // 预览：previewAll.entries 是否含该 BV；手动 clean：removeOwned(dryRun).plan；
  // 自动清理：isOwnedEntry；--all：removeAllOwned(dryRun).plan。
  function fourDry(root) {
    // previewAll 返回 tokens（entryToken 形如 `${name}|${fp}`），没有 .entries 字段。
    const prev = co.previewAll(root).tokens.some((t) => t.startsWith(bv + '|'))
    const manual = co.removeOwned(root, { dryRun: true, mode: 'permanent' }).plan.some((e) => e.name === bv)
    const auto = co.isOwnedEntry(root, join(root, bv))
    const allp = co.removeAllOwned(root, { dryRun: true, mode: 'permanent' }).plan.some((e) => e.name === bv)
    return { previewHas: prev, manualHas: manual, auto, allHas: allp }
  }
  out.scenes.s1 = { four: fourDry(s1), nameBefore: names(join(s1, bv)) }
  out.scenes.s2 = { four: fourDry(s2), nameBefore: names(join(s2, bv)) }
  out.scenes.s3 = { four: fourDry(s3), nameBefore: names(join(s3, bv)) }
  out.scenes.s4 = { four: fourDry(s4), nameBefore: names(join(s4, bv)) }
  out.scenes.s5 = { four: fourDry(s5), nameBefore: names(join(s5, bv)) }

  // ---------- 真删：用户文件保留且 sha 不变（D4）；产品产物删得掉（D5） ----------
  const real1 = co.removeOwned(s1, { mode: 'permanent' })
  const real2 = co.removeOwned(s2, { mode: 'permanent' })
  const real3 = co.removeOwned(s3, { mode: 'permanent' })
  const real4 = co.removeOwned(s4, { mode: 'permanent' })
  const real5 = co.removeOwned(s5, { mode: 'permanent' })
  out.scenes.s1.after = { names: names(join(s1, bv)), userKept: exists(s1f) && sha(s1f) === s1sha, removed: real1.files }
  out.scenes.s2.after = { names: names(join(s2, bv)), userKept: exists(s2f) && sha(s2f) === s2sha, removed: real2.files }
  out.scenes.s3.after = { names: names(join(s3, bv)), userKept: exists(s3f) && sha(s3f) === s3sha, removed: real3.files }
  out.scenes.s4.after = { names: names(join(s4, bv)), userKept: exists(s4f) && sha(s4f) === s4sha, removed: real4.files }
  out.scenes.s5.after = { names: names(join(s5, bv)), artifactGone: !exists(s5f), removed: real5.files }

  // ---------- --all 真删路径 ----------
  const s6 = sceneRoot('s6-all')
  const s6f = join(s6, bv, 'text-p2.txt'); put(s6f, 'OUR-ALL-P2-' + 'E'.repeat(24))
  fr.recordBoundArtifacts(join(s6, bv), [{ name: 'text-p2.txt', bytes: statSync(s6f).size, sha256: sha(s6f) }])
  const allReal = co.removeAllOwned(s6, { mode: 'permanent' })
  out.all = { removed: allReal.removedFiles, plan: allReal.plan.map((e) => e.name), after: names(join(s6, bv)) }

  out.ok = true
} catch (e) {
  out.ok = false
  out.error = String(e?.stack || e)
} finally {
  await worker.terminate()
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}
console.log(JSON.stringify(out, null, 2))
