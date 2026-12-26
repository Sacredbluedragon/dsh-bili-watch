// C1643：sheet 指定 --out 时索引覆盖图片。
//
// 原实现 manifestPathOf 只认小写 .jpg，其它后缀推导结果 == 图片路径本身，
//   于是 writeSheetManifest 把 JSON 写进图片，图片被覆盖、命令仍报成功。
//
// 本夹具四层：
//   ① 纯函数：七种输入推导出的索引路径恒不等于图片路径（含默认 .jpg、.png/.JPG/.jpeg/.webp/无后缀）
//   ② 真 ffmpeg 拼图 + 真写索引：图片字节前后一致、索引另存且可解析
//   ③ 哨兵：无关文件不被碰、同名索引可重写、图片仍在
//   ④ 真 CLI：索引落点被目录占住 → 图片照出、退出码 0，但必须 warn 说清「索引没写成」
//      （原实现空 catch 吞掉 EISDIR，stdout 照打「索引：」，用户以为盘上有那份文件）
import { mkdtempSync, existsSync, readFileSync, rmSync, mkdirSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'
import { manifestPathOf, writeSheetManifest } from '../../lib/sheet-manifest.mjs'
import { startMockBili } from './bili-mock.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SPECIAL_ROOT = 'bili_watch_71675f71'
const MOCK_BV = 'BV1xx411c7mD'
const ffBin = process.env.BILI_WATCH_FFMPEG || 'ffmpeg'
// ④ 走真 CLI，需要 mock 顶住 view / playurl（缓存帧命中时不该真下载）
const mock = await startMockBili({})
// CLI 侧环境：摘掉会改判据的变量，缓存指向隔离根，mock 端口给 preload
const cliEnv = (cache, home, ff) => {
  const env = { ...process.env, BILI_WATCH_CACHE: cache, DSH_HOME: home, BW_MOCK_PORT: String(mock.port ?? '') }
  delete env.BILI_WATCH_DEPS
  delete env.BILI_WATCH_OUT
  delete env.BILI_WATCH_FFMPEG
  if (ff) env.BILI_WATCH_FFMPEG = ff
  return env
}

const tmp = mkdtempSync(join(tmpdir(), 'c1643-'))
const out = {}
try {
  // ① 纯函数：推导结果恒不等于输入
  const cases = ['a.jpg', 'a.png', 'a.JPG', 'a.jpeg', 'a.webp', 'a', 'a.bmp']
  const derived = cases.map((n) => {
    const input = join(tmp, n)
    const mp = manifestPathOf(input)
    return { name: n, mp: mp.replace(tmp, '<TMP>'), same: mp === input, endsJson: mp.endsWith('.manifest.json') }
  })
  out.a_allDiffer = derived.every((x) => !x.same && x.endsJson)
  out.a_detail = derived
  // 默认命名必须保持不变（已有消费者按 <BV>-p1-3x3.manifest.json 找）
  out.a_default = manifestPathOf(join(tmp, 'BV-x-p1-3x3.jpg')).replace(tmp, '<TMP>')

  // ② 真 ffmpeg：图片字节前后一致、索引另存可解析
  //   1946：每个后缀用**独立目录**。`s.jpg` 与 `s.png` 都推导到 `s.manifest.json`，
  //   同目录连跑会被冲突保护挡下（那是 1946 要的正确行为），这里验的是「图片不被索引覆盖」，
  //   不是冲突，所以各给一个目录，避免两条判据互相干扰。
  const tile = join(tmp, 'tile')
  mkdirSync(tile)
  for (let i = 1; i <= 4; i++) {
    execFileSync(ffBin, ['-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=1', '-frames:v', '1', '-y', join(tile, `0${i}.jpg`)], { stdio: 'ignore' })
  }
  const real = []
  for (const [i, name] of ['s.jpg', 's.png', 's.JPG', 's.jpeg', 's.webp'].entries()) {
    const dir = join(tmp, `case-${i}`)
    mkdirSync(dir)
    const img = join(dir, name)
    execFileSync(ffBin, ['-y', '-i', join(tile, '%02d.jpg'), '-vf', 'scale=64:-1,tile=2x2', '-frames:v', '1', img], { stdio: 'ignore' })
    const before = readFileSync(img)
    const mp = writeSheetManifest(img, { bv: 'BV-C1643', grid: '2x2', cells: [{ cell: 1, sec: 0 }] })
    const after = readFileSync(img)
    let ok = false
    try { JSON.parse(readFileSync(mp, 'utf8')); ok = true } catch {}
    real.push({ name, imgIntact: before.equals(after), manifestDiffers: mp !== img, manifestOk: ok })
  }
  out.b_allIntact = real.every((x) => x.imgIntact && x.manifestDiffers && x.manifestOk)
  out.b_detail = real

  // ③ 哨兵：无关文件不被碰、同名索引可重写、图片仍在
  //   1946：可重写的前提是「同一张图复跑」——索引里有 out+signature 才认作我们自己的旧产物。
  const sentinel = join(tmp, 'unrelated.txt')
  writeFileSync(sentinel, 'KEEP-ME')
  const img2 = join(tmp, 's2.jpg')
  execFileSync(ffBin, ['-y', '-i', join(tile, '%02d.jpg'), '-vf', 'scale=64:-1,tile=2x2', '-frames:v', '1', img2], { stdio: 'ignore' })
  const mp2 = writeSheetManifest(img2, { bv: 'BV-C1643-2', grid: '2x2', cells: [] })
  const mp2First = readFileSync(mp2, 'utf8')
  writeSheetManifest(img2, { bv: 'BV-C1643-3', grid: '3x3', cells: [] })
  const mp2Second = readFileSync(mp2, 'utf8')
  out.c_unrelatedUntouched = readFileSync(sentinel, 'utf8') === 'KEEP-ME'
  out.c_manifestRewritable = mp2First !== mp2Second && JSON.parse(mp2Second).bv === 'BV-C1643-3'
  out.c_imageStillIntact = existsSync(img2) && statSync(img2).size > 1000

  // ④ 真 CLI：索引落点被目录占住，writeFileSync 抛 EISDIR。
  //   图片主功能成功（rc=0、图在），但必须 warn 说清「索引没写成」，且 stdout 不得出现假的「格位索引:」行。
  const cache = join(mkdtempSync(join(tmpdir(), 'c1643c-')), SPECIAL_ROOT)
  mkdirSync(cache)
  writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  const fdir = join(cache, MOCK_BV, 'frames', 'p1', '2s')
  mkdirSync(fdir, { recursive: true })
  for (let i = 1; i <= 9; i++) copyFileSync(join(tile, '01.jpg'), join(fdir, `${MOCK_BV}-${String(i).padStart(2, '0')}.jpg`))
  writeFileSync(join(fdir, 'manifest.json'), JSON.stringify({ ok: true, step: 2, scene: false, times: null, frames: 9, at: Date.now() }))
  const outDir = join(tmp, 'blocked')
  mkdirSync(outDir, { recursive: true })
  const img = join(outDir, 'o.jpg')
  mkdirSync(join(outDir, 'o.manifest.json'))
  writeFileSync(join(outDir, 'o.manifest.json', 'blocker.txt'), 'x')
  const r = spawnSync(process.execPath, [
    '--import', pathToFileURL(join(root, 'tools', 'fixtures', 'bili-mock-preload.mjs')).href,
    join(root, 'tools', 'look.mjs'), 'sheet', MOCK_BV, '--step', '2', '--out', img, '--ffmpeg', ffBin,
  ], { cwd: root, encoding: 'utf8', timeout: 180000, env: cliEnv(cache, join(tmp, 'home-blocked'), ffBin) })
  const err = String(r.stderr || '')
  const stdout = String(r.stdout || '')
  out.e_rc = r.status
  out.e_imageStillThere = existsSync(img) && statSync(img).size > 500
  out.e_warned = /格位索引没写成/.test(err)
  // 1946：索引落点被目录占住时，冲突保护会先于 EISDIR 命中，报的是「被同名目录占住」。
  //   两种说法都算说清了原因：要么带系统错误码，要么点名占位者是什么。
  out.e_reasonVisible = /EISDIR|EEXIST|EACCES|EPERM|ENOSPC|同名目录|已被别的文件/.test(err)
  out.e_noFakePath = !/^格位索引: /m.test(stdout)
  out.e_detail = { rc: r.status, errTail: err.trim().split('\n').slice(-1)[0] || '' }
  rmSync(cache, { recursive: true, force: true })
} finally {
  try { await mock.close() } catch {}
  rmSync(tmp, { recursive: true, force: true })
}
console.log(JSON.stringify(out))
