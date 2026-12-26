/**
 * C555 夹具：真跑 lib/save-frames.mjs 的纯函数，逐条固化「看完再保存」六条语义。
 * 不联网、不抽帧、不碰真实缓存——全部在自建临时目录里造现场。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { saveFrames, isInsideCache, spareName } from '../../lib/save-frames.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const tmp = mkdtempSync(join(tmpdir(), 'c555-'))
const cache = join(tmp, 'cache')
const frameDir = join(cache, 'frames', 'BV2321-p2-1s')
mkdirSync(frameDir, { recursive: true })
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const out = { tmp }

try {
  // 造这次列出的三张帧
  writeFileSync(join(frameDir, 'a.jpg'), Buffer.from('FRAME-AAA-CONTENT'))
  writeFileSync(join(frameDir, 'b.jpg'), Buffer.from('FRAME-BBB-CONTENT'))
  writeFileSync(join(frameDir, 'c.jpg'), Buffer.from('FRAME-CCC-CONTENT'))
  const result = {
    dir: frameDir,
    files: ['a.jpg', 'b.jpg', 'c.jpg'],
  }
  const srcA = join(frameDir, 'a.jpg')

  // 语义1：保存到成功 = 缓存清理后仍可用（源与目标不同文件；删源后目标字节不变）
  const proj = join(tmp, 'proj')
  const r1 = saveFrames({ result, picks: [0, 1], to: proj, cacheRoot: cache })
  out.s1 = {
    ok: r1.ok, count: r1.saved?.length,
    srcKeptAfterSave: existsSync(srcA),
    targetBytesEqual: r1.saved?.length === 2 && r1.saved[0].bytes === statSync(join(proj, 'a.jpg')).size,
  }
  const targetA = join(proj, 'a.jpg')
  const shaBeforeDel = sha(targetA)
  rmSync(srcA)                       // 模拟缓存里这张帧被清掉
  out.s1.targetSurvivesCacheClear = existsSync(targetA) && sha(targetA) === shaBeforeDel
  out.s1.targetSha = shaBeforeDel

  // 语义2：目标落缓存内 → 拒绝让用户另选
  const inside = join(cache, 'export')
  const r2 = saveFrames({ result, picks: [2], to: inside, cacheRoot: cache })
  out.s2 = { ok: r2.ok, refused: r2.refused === true, why: r2.why || '' }

  // 语义3：目标在缓存上级、实际文件在缓存外 → 可用
  const parent = join(tmp, 'parent-out')
  const r3 = saveFrames({ result, picks: [2], to: parent, cacheRoot: cache })
  out.s3 = { ok: r3.ok, count: r3.saved?.length, landed: existsSync(join(parent, 'c.jpg')) }

  // 语义5后半：同名另起名，原件不动（用 b.jpg，a.jpg 已在语义1被模拟清掉）
  const proj2 = join(tmp, 'proj2')
  mkdirSync(proj2, { recursive: true })
  writeFileSync(join(proj2, 'b.jpg'), Buffer.from('ORIGINAL-USER-FILE'))
  const r5 = saveFrames({ result, picks: [1], to: proj2, cacheRoot: cache })
  out.s5 = {
    ok: r5.ok, savedName: r5.saved?.[0]?.name,
    originalKept: readFileSync(join(proj2, 'b.jpg'), 'utf8') === 'ORIGINAL-USER-FILE',
    extraName: existsSync(join(proj2, 'b-2.jpg')),
  }

  // 语义6：保存的正是这次列出的那份（逐字节相等），且保存模块不下载不抽帧
  const r6src = join(frameDir, 'b.jpg')
  const savedB = join(proj, 'b.jpg')
  out.s6 = {
    byteEqual: existsSync(savedB) && sha(savedB) === sha(r6src),
    savedSha: existsSync(savedB) ? sha(savedB) : null,
    srcSha: existsSync(r6src) ? sha(r6src) : null,
  }
  const saveSrc = readFileSync(join(ROOT, 'lib', 'save-frames.mjs'), 'utf8')
  const cliSrc = readFileSync(join(ROOT, 'tools', 'save-frames.mjs'), 'utf8')
  out.s6.noFetch = !/\bfetch\s*\(|downloadTo|ffExec|grabFrames/.test(saveSrc + cliSrc)

  // 语义4/5前半：不碰 defaultOut、不改显式 --out 契约（静态锚点，证明本批没扩写盘范围）
  const lookSrc = readFileSync(join(ROOT, 'tools', 'look.mjs'), 'utf8')
  // 第4条守的是「不拿 defaultOut/opts.out 当保存目标、不扩大写盘范围」。
  // 允许 CLI 读 deps-config 的 cache 字段——那是 P1 用来确定缓存根做拒绝判断的只读路径，
  // 不是写盘目标；把它算进来会把正确的 P1 修法误判成违规。
  out.s4 = {
    saveNoDefaultOut: !/default-out|defaultOut|defaultOutPath|opts\.out\b|outDir/.test(saveSrc + cliSrc),
    framesOutIntact: /checkOutDir\(opts\.outDir\)/.test(lookSrc) && /目录: \$\{r\.dir\}/.test(lookSrc) && /视频: \$\{r\.mp4\}/.test(lookSrc),
  }

  // 纯函数自身的两个白盒守卫：缓存内判定、另起名
  out.guards = {
    insideTrue: isInsideCache(join(cache, 'x'), cache) === true,
    parentFalse: isInsideCache(tmp, cache) === false,
    spareNameWorks: spareName(proj2, 'b.jpg') === 'b-3.jpg',
  }

  console.log(JSON.stringify(out))
} catch (e) {
  console.log(JSON.stringify({ ...out, err: String(e?.stack || e) }))
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}
