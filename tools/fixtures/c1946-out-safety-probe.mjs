// C1946：拼图导出的三条数据安全判据（Astra 2026-12-14 1946 单退回的三处）。
//
// 三处都是「命令报成功/报失败的同时，用户已有的文件被改了」：
//   ① `--out x.zzz` / 无后缀 / `x.mp4`：后缀不在图片白名单里。
//      ffmpeg 对 zzz 自己失败后，**失败回执会写进 --out**，把用户原文件毁掉；
//      mp4 更糟——ffmpeg 真能产出一帧 h264，命令报成功，用户拿到的不是图。
//      修法：起 ffmpeg 之前按后缀拒绝（rc=2），回执走 stdout。
//   ② 同主名不同格式争用同一个索引：`x.jpg` 与 `x.png` 都推导到 `x.manifest.json`，
//      后写的静默顶掉先写的。修法：索引记 out+signature，写前核对归属，不是同一张图就拒绝。
//   ③ 图与索引互为硬链接时，写索引等于把图片内容换成 JSON，命令还报成功。
//      修法：写前 stat 比 dev+ino，同一物理文件就拒绝。
//
// 每条都用**已有文件当哨兵**，比对拒绝前后的 sha256——只断言 rc 不够，
//   「拒绝了但仍然动过文件」和「没拒绝也没动」在这条命令里都会让 rc 看起来正常。
//
// 全部隔离：mkdtemp 缓存根 + mock 顶住网络，不碰真实缓存。
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { startMockBili } from './bili-mock.mjs'
import { writeSheetManifest } from '../../lib/sheet-manifest.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SPECIAL_ROOT = 'bili_watch_71675f71'
const MOCK_BV = 'BV1xx411c7mD'
const ffBin = process.env.BILI_WATCH_FFMPEG || 'ffmpeg'
const SENTINEL = 'SENTINEL-ORIGINAL-CONTENT-1946'

const mock = await startMockBili({})
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const tmp = mkdtempSync(join(tmpdir(), 'c1946-'))
const out = {}

/** 起一个隔离缓存根，里面放好 9 张真帧，让 sheet 能真拼出图。 */
const makeCache = (name, seed) => {
  const cache = join(tmp, name, SPECIAL_ROOT)
  mkdirSync(cache, { recursive: true })
  writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  const fdir = join(cache, MOCK_BV, 'frames', 'p1', '2s')
  mkdirSync(fdir, { recursive: true })
  for (let i = 1; i <= 9; i++) copyFileSync(seed, join(fdir, `${MOCK_BV}-${String(i).padStart(2, '0')}.jpg`))
  writeFileSync(join(fdir, 'manifest.json'), JSON.stringify({ ok: true, step: 2, scene: false, times: null, frames: 9, at: Date.now() }))
  return cache
}

const cliEnv = (cache) => {
  const env = { ...process.env, BILI_WATCH_CACHE: cache, DSH_HOME: join(tmp, 'home'), BW_MOCK_PORT: String(mock.port ?? '') }
  for (const k of ['BILI_WATCH_DEPS', 'BILI_WATCH_OUT', 'BILI_WATCH_FFMPEG', 'BILI_WATCH_PROJ']) delete env[k]
  return env
}

const runSheet = (cache, args) => spawnSync(process.execPath, [
  '--import', pathToFileURL(join(root, 'tools', 'fixtures', 'bili-mock-preload.mjs')).href,
  join(root, 'tools', 'look.mjs'), 'sheet', MOCK_BV, '--step', '2', '--ffmpeg', ffBin, ...args,
], { cwd: root, encoding: 'utf8', timeout: 180000, env: cliEnv(cache) })

try {
  // 造一张真 jpg 当帧源
  const seed = join(tmp, 'seed.jpg')
  const ff = spawnSync(ffBin, ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x90', '-frames:v', '1', seed], { encoding: 'utf8', timeout: 30000 })
  if (ff.status !== 0) throw new Error('造种子帧失败：' + String(ff.stderr || '').slice(0, 300))
  const cacheA = makeCache('a', seed)

  // ── ① 后缀闸：非图片 / 无后缀一律起 ffmpeg 前拒绝，且不动已有文件 ──────────
  const extRows = []
  for (const [label, name] of [['zzz', 'x.zzz'], ['bare', 'x'], ['mp4', 'x.mp4'], ['json', 'x.json'], ['txt', 'x.txt']]) {
    const f = join(tmp, `ext-${label}`, name)
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(f, SENTINEL)
    const before = sha(f)
    const r = runSheet(cacheA, ['--dur', '60', '--out', f, '--format', 'json'])
    extRows.push({
      label,
      rc: r.status,
      untouched: existsSync(f) && sha(f) === before,
      stdoutJson: (() => { try { return JSON.parse(r.stdout)?.ok === false } catch { return false } })(),
      hinted: /产物必须是图片|可用后缀/.test(String(r.stderr || '')),
    })
  }
  out.a_allRejected = extRows.every((x) => x.rc === 2)
  out.a_allUntouched = extRows.every((x) => x.untouched)
  out.a_allHinted = extRows.every((x) => x.hinted)
  out.a_stdoutJson = extRows.every((x) => x.stdoutJson)
  out.a_detail = extRows

  // 合法后缀仍必须能出图（防「一律拒绝」的假修）
  const okPic = join(tmp, 'ok', 'ok.jpg')
  mkdirSync(dirname(okPic), { recursive: true })
  const okRun = runSheet(cacheA, ['--dur', '60', '--out', okPic, '--format', 'json'])
  out.b_legalStillWorks = okRun.status === 0 && existsSync(okPic) && statSync(okPic).size > 500
  out.b_legalHasManifest = existsSync(join(tmp, 'ok', 'ok.manifest.json'))

  // ── ② 同主名不同格式争用同一索引 ──────────────────────────────────────
  const cacheB = makeCache('b', seed)
  const dir2 = join(tmp, 'stem')
  mkdirSync(dir2, { recursive: true })
  const jpg = join(dir2, 'x.jpg')
  const png = join(dir2, 'x.png')
  const idx2 = join(dir2, 'x.manifest.json')
  const r1 = runSheet(cacheB, ['--dur', '60', '--out', jpg, '--format', 'json'])
  const jpgSha = existsSync(jpg) ? sha(jpg) : ''
  const idxSha = existsSync(idx2) ? sha(idx2) : ''
  const r2 = runSheet(cacheB, ['--dur', '60', '--out', png, '--format', 'json'])
  out.c_firstOk = r1.status === 0 && existsSync(idx2)
  out.c_secondRc = r2.status
  out.c_oldImageUntouched = existsSync(jpg) && sha(jpg) === jpgSha
  out.c_indexUntouched = existsSync(idx2) && sha(idx2) === idxSha
  out.c_conflictWarned = /索引位置已被另一张图占用|另一张图占用/.test(String(r2.stderr || ''))
  // 第二张图本身还是要拼出来（主功能成功），只是索引不写
  out.c_secondImageExists = existsSync(png) && statSync(png).size > 500
  out.c_detail = { rc1: r1.status, rc2: r2.status, warn: String(r2.stderr || '').trim().split('\n').slice(-1)[0] || '' }

  // ── ③ 陌生已有索引 / 硬链接 ───────────────────────────────────────────
  const cacheC = makeCache('c', seed)
  // ③-1 预存一份「用户的」同名索引（无 signature），不得被覆盖
  const dir3 = join(tmp, 'stranger')
  mkdirSync(dir3, { recursive: true })
  const sImg = join(dir3, 'y.jpg')
  const sIdx = join(dir3, 'y.manifest.json')
  writeFileSync(sIdx, JSON.stringify({ bv: 'USER-OWNED', note: 'not ours' }))
  const strangerBefore = sha(sIdx)
  const r3 = runSheet(cacheC, ['--dur', '60', '--out', sImg, '--format', 'json'])
  out.d_strangerIndexUntouched = existsSync(sIdx) && sha(sIdx) === strangerBefore
  out.d_strangerWarned = /索引位置已被.*占住|不是本插件写的索引/.test(String(r3.stderr || ''))
  out.d_imageStillMade = existsSync(sImg) && statSync(sImg).size > 500

  // ③-2 图与索引互为硬链接：写索引会毁图，必须在 ffmpeg 之前拒绝
  //   1946 续修口径：物理别名预检在抽帧/ffmpeg 之前拒绝，所以 CLI 跑完图片与索引哈希都不变
  //   （旧实现 ffmpeg 会原地写 img，连带 idx 一起变；现在根本不会走到 ffmpeg）。
  //     · 纯函数层：直接调 writeSheetManifest，验证它抛错且图片字节一个都没变；
  //     · CLI 层：rc≠0、warn 说清原因、图片/索引哈希均为初值、图片仍能解码。
  const dir4 = join(tmp, 'linked')
  mkdirSync(dir4, { recursive: true })
  const lImg = join(dir4, 'z.jpg')
  const lIdx = join(dir4, 'z.manifest.json')
  copyFileSync(seed, lImg)
  linkSync(lImg, lIdx)
  const sameInode = statSync(lImg).ino === statSync(lIdx).ino
  // 纯函数层：硬链接下写索引必须抛错，且图片字节完全不动
  const pureBefore = sha(lImg)
  let pureThrew = ''
  try {
    writeSheetManifest(lImg, { bv: 'BV-C1946', grid: '3x3', cells: [] })
  } catch (e) { pureThrew = String(e?.message ?? e) }
  out.e_pureThrew = /同一个物理文件|硬链接/.test(pureThrew)
  out.e_pureImageIntact = sha(lImg) === pureBefore
  // CLI 层：整条命令跑下来，图片仍是图片、warn 说清原因
  const r4 = runSheet(cacheC, ['--dur', '60', '--out', lImg, '--format', 'json'])
  out.e_hardlinkDetected = sameInode
  out.e_linkWarned = /同一个物理文件|硬链接/.test(String(r4.stderr || ''))
  out.e_cliRefused = r4.status !== 0
  out.e_cliImageUntouched = sha(lImg) === pureBefore
  out.e_cliIndexUntouched = sha(lIdx) === pureBefore
  const dec = spawnSync(ffBin, ['-v', 'error', '-i', lImg, '-f', 'null', '-'], { encoding: 'utf8', timeout: 30000 })
  out.e_stillDecodable = dec.status === 0

  // ③-3 索引与第三文件硬链接（陌生内容）：写索引会连带改写第三文件，必须拒绝
  const dirK1 = join(tmp, 'third-index')
  mkdirSync(dirK1, { recursive: true })
  const kImg = join(dirK1, 't.jpg')
  const kIdx = join(dirK1, 't.manifest.json')
  const kThird = join(dirK1, 'third.bin')
  writeFileSync(kThird, 'THIRD-ORIGINAL-CONTENT')
  linkSync(kThird, kIdx)
  const kThirdBefore = sha(kThird)
  const rk1 = runSheet(cacheC, ['--dur', '60', '--out', kImg, '--format', 'json'])
  out.k_idxThirdRefused = rk1.status !== 0
  out.k_idxThirdUntouched = sha(kThird) === kThirdBefore
  out.k_idxThirdImageAbsent = !existsSync(kImg)
  out.k_idxThirdWarned = /硬链接|同一个物理文件/.test(String(rk1.stderr || ''))
  out.k_idxThirdStdoutJson = (() => { try { return JSON.parse(rk1.stdout).ok === false } catch { return false } })()

  // ③-4 索引与「长得像我们自己、out 也对」的第三文件硬链接（Sol 复核 reviewLinkedOwnedIndex 场景）：
  //      即使索引内容带我们的 signature 且 out 就是本次目标，与第三文件互为硬链接也拒绝
  const dirK2 = join(tmp, 'owned-link')
  mkdirSync(dirK2, { recursive: true })
  const oImg = join(dirK2, 'alias.jpg')
  const oIdx = join(dirK2, 'alias.manifest.json')
  const oThird = join(dirK2, 'unrelated.json')
  writeFileSync(oThird, JSON.stringify({ signature: 'bili-watch/sheet-manifest', out: oImg, cells: [], userData: 'sentinel' }))
  linkSync(oThird, oIdx)
  const oThirdBefore = sha(oThird)
  const rk2 = runSheet(cacheC, ['--dur', '60', '--out', oImg, '--format', 'json'])
  out.k_ownedIdxThirdRefused = rk2.status !== 0
  out.k_ownedIdxThirdUntouched = sha(oThird) === oThirdBefore
  out.k_ownedIdxThirdImageAbsent = !existsSync(oImg)

  // ③-5 图片目标与第三文件硬链接：ffmpeg 原地写图会连带改写第三文件，必须拒绝
  const dirK3 = join(tmp, 'third-image')
  mkdirSync(dirK3, { recursive: true })
  const mImg = join(dirK3, 'm.jpg')
  const mOther = join(dirK3, 'm-other.jpg')
  copyFileSync(seed, mImg)
  linkSync(mImg, mOther)
  const mBefore = sha(mImg)
  const rk3 = runSheet(cacheC, ['--dur', '60', '--out', mImg, '--format', 'json'])
  out.k_imgThirdRefused = rk3.status !== 0
  out.k_imgThirdUntouched = sha(mImg) === mBefore && sha(mOther) === mBefore
  out.k_imgThirdWarned = /硬链接|同一个物理文件/.test(String(rk3.stderr || ''))

  // ③-6 默认路径图与索引互为硬链接：不传 --out 也必须拒绝
  const cacheLk = makeCache('default-link', seed)
  const dlDir = join(cacheLk, MOCK_BV, 'sheets')
  mkdirSync(dlDir, { recursive: true })
  const dlImg = join(dlDir, `${MOCK_BV}-p1-3x3.jpg`)
  const dlIdx = join(dlDir, `${MOCK_BV}-p1-3x3.manifest.json`)
  copyFileSync(seed, dlImg)
  linkSync(dlImg, dlIdx)
  const dlBefore = sha(dlImg)
  const rl = runSheet(cacheLk, ['--dur', '60', '--format', 'json'])
  out.l_defaultHardlinkRefused = rl.status !== 0
  out.l_defaultHardlinkUntouched = sha(dlImg) === dlBefore && sha(dlIdx) === dlBefore
  out.l_defaultHardlinkWarned = /硬链接|同一个物理文件/.test(String(rl.stderr || ''))
  const decL = spawnSync(ffBin, ['-v', 'error', '-i', dlImg, '-f', 'null', '-'], { encoding: 'utf8', timeout: 30000 })
  out.l_defaultHardlinkDecodable = decL.status === 0

  // ③-7 旧版无签名默认索引（Astra 第 3 条）：默认路径整体拒绝，图片与索引都不动
  const cacheLegacy = makeCache('legacy-default', seed)
  const legDir = join(cacheLegacy, MOCK_BV, 'sheets')
  mkdirSync(legDir, { recursive: true })
  const legImg = join(legDir, `${MOCK_BV}-p1-3x3.jpg`)
  copyFileSync(seed, legImg)
  const legIdx = join(legDir, `${MOCK_BV}-p1-3x3.manifest.json`)
  writeFileSync(legIdx, JSON.stringify({
    bv: MOCK_BV, grid: '3x3', at: null, step: 2,
    cells: [{ cell: 1, file: 'x-01.jpg', sec: 0, mmss: '00:00' }],
  }))
  const legImgBefore = sha(legImg)
  const legIdxBefore = sha(legIdx)
  const rh = runSheet(cacheLegacy, ['--dur', '60', '--format', 'json'])
  out.h_legacyRefused = rh.status !== 0
  out.h_legacyImageUntouched = existsSync(legImg) && sha(legImg) === legImgBefore
  out.h_legacyIndexUntouched = existsSync(legIdx) && sha(legIdx) === legIdxBefore
  out.h_legacyReason = /无法安全确认归属|图片与索引均未改动/.test(String(rh.stderr || ''))
  out.h_legacyNoFake = !/^格位索引: /m.test(String(rh.stdout || ''))
  const decH = spawnSync(ffBin, ['-v', 'error', '-i', legImg, '-f', 'null', '-'], { encoding: 'utf8', timeout: 30000 })
  out.h_legacyDecodable = decH.status === 0
  out.h_legacyDetail = { rc: rh.status, errTail: String(rh.stderr || '').trim().split('\n').slice(-1)[0] || '' }

  // ③-8 默认路径全新缓存正常出图（防「一律拒绝」假修）
  const cacheFresh = makeCache('default-fresh', seed)
  const rf = runSheet(cacheFresh, ['--dur', '60', '--format', 'json'])
  const freshImg = join(cacheFresh, MOCK_BV, 'sheets', `${MOCK_BV}-p1-3x3.jpg`)
  const freshIdx = join(cacheFresh, MOCK_BV, 'sheets', `${MOCK_BV}-p1-3x3.manifest.json`)
  out.i_defaultFreshWorks = rf.status === 0 && existsSync(freshImg) && existsSync(freshIdx)
  out.i_defaultFreshSigned = (() => {
    try { return JSON.parse(readFileSync(freshIdx, 'utf8')).signature === 'bili-watch/sheet-manifest' } catch { return false }
  })()

  // ── ④ 同图重跑：索引允许安全更新（别把正常复跑也拦死）────────────────
  const cacheD = makeCache('d', seed)
  const dir5 = join(tmp, 'rerun')
  mkdirSync(dir5, { recursive: true })
  const rImg = join(dir5, 'r.jpg')
  const rIdx = join(dir5, 'r.manifest.json')
  const q1 = runSheet(cacheD, ['--dur', '60', '--out', rImg, '--format', 'json'])
  const idx1 = existsSync(rIdx) ? readFileSync(rIdx, 'utf8') : ''
  const q2 = runSheet(cacheD, ['--dur', '60', '--out', rImg, '--format', 'json'])
  const idx2b = existsSync(rIdx) ? readFileSync(rIdx, 'utf8') : ''
  out.f_firstOk = q1.status === 0 && !!idx1
  out.f_rerunOk = q2.status === 0
  out.f_indexUpdated = !!idx1 && !!idx2b
  out.f_noConflictWarn = !/另一张图占用|不是本插件写的索引/.test(String(q2.stderr || ''))

  // ── ⑤ 失败回执不写进图片 --out（撤销 Astra 报的「退出 1 却把错误 JSON 写进 --out」）──
  //   用一个 ffmpeg 不认的合法后缀之外的手段：让 ffmpeg 直接失败（传个假 ffmpeg 路径不现实），
  //   改用「帧目录为空」触发早退——那条走 emitFailureJson，正是不许写 --out 的路径。
  const cacheE = join(tmp, 'e', SPECIAL_ROOT)
  mkdirSync(cacheE, { recursive: true })
  writeFileSync(join(cacheE, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  const emptyDir = join(cacheE, MOCK_BV, 'frames', 'p1', '2s')
  mkdirSync(emptyDir, { recursive: true })
  writeFileSync(join(emptyDir, 'manifest.json'), JSON.stringify({ ok: true, step: 2, scene: false, times: null, frames: 0, at: Date.now() }))
  const failOut = join(tmp, 'fail', 'f.jpg')
  mkdirSync(dirname(failOut), { recursive: true })
  writeFileSync(failOut, SENTINEL)
  const failBefore = sha(failOut)
  const r5 = runSheet(cacheE, ['--dur', '60', '--out', failOut, '--format', 'json'])
  out.g_rc = r5.status
  out.g_outUntouched = existsSync(failOut) && sha(failOut) === failBefore
  out.g_stdoutHasReceipt = (() => { try { return JSON.parse(r5.stdout)?.ok === false } catch { return false } })()
} finally {
  try { await mock.close() } catch {}
  rmSync(tmp, { recursive: true, force: true })
}
console.log(JSON.stringify(out))
