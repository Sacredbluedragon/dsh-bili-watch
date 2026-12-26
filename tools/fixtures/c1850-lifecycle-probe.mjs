/**
 * C1850 取证夹具：通用 URL「下载源与持久结果分离」的六个验收点（真 import 产品函数）。
 *
 * 组件层验证，不联网、不跑真实缓存、不动用户回收站：
 *   ① 源目录释放后，单元根下的 ASR 缓存文件字节不变（cached 命中的前提成立）
 *   ② 帧批次目录不在释放范围，释放后 jpg 仍可读
 *   ③ 同 URL 两个并发 runId 各有独占源，一个释放不碰另一个
 *   ④ --keep-source 时源目录保留
 *   ⑤ 帧批次按 step 分成多个、落在 _tasks 单元内，不在根下 frames/ 容器
 *   ⑥ 活锁保护范围：本 BV 的 _tmp / frames 深层锁能扫到、无关 BV 的活锁不阻断本 BV
 * stdout 一行纯 JSON。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const ROOT = process.argv[2] || join(process.cwd())
const wu = await import(pathToFileURL(join(ROOT, 'lib/work-unit.mjs')).href)
const sc = await import(pathToFileURL(join(ROOT, 'lib/source-cleanup.mjs')).href)
const { lockState } = await import(pathToFileURL(join(ROOT, 'lib/locks.mjs')).href)
const { rootScopes, scopesFromEntryNames } = await import(pathToFileURL(join(ROOT, 'lib/clean-scopes.mjs')).href)

const out = {}
let tmp
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const put = (p, body) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, body) }
const liveBody = () => JSON.stringify({ pid: process.pid, at: Date.now(), ttlMs: 1800000 }) + '\n'

try {
  tmp = mkdtempSync(join(tmpdir(), 'bw-c1850-'))
  const root = join(tmp, 'cache')
  mkdirSync(root, { recursive: true })
  const tag = 'gen-a1b2c3d4e5'
  const unit = wu.genTaskDir(root, tag)

  // ① ASR 缓存保留：cacheTxt 落在单元根（transcribeLocal 的落点），源落在独占子目录。
  const cacheTxt = join(wu.unitDirForTag(root, tag), `${tag}-small-e6550101.txt`)
  put(cacheTxt, '转写结果\n<!--end-->\n')
  const cacheShaBefore = sha(cacheTxt)
  const run1 = wu.genRunId()
  const src1 = wu.genSourceDir(root, tag, run1)
  put(join(src1, 'audio.wav'), 'AUDIO')
  sc.setKeepSource(false)
  sc.trackSource(src1)
  sc.releaseSource(src1)
  out.asrKept = {
    sourceGone: !existsSync(src1),
    cacheStillThere: existsSync(cacheTxt),
    cacheByteIdentical: existsSync(cacheTxt) && sha(cacheTxt) === cacheShaBefore,
    unitStillThere: existsSync(unit),
  }

  // ② 帧目录可读：帧批次在 frames/<step>s/，不在源释放范围。
  const frames2 = wu.genFramesDir(root, tag, 2)
  const jpg = join(frames2, 'gen-a1b2c3d4e5-01.jpg')
  put(jpg, 'JPEG')
  put(join(frames2, 'manifest.json'), JSON.stringify({ ok: true, tag, step: 2, frames: 1 }))
  const framesShaBefore = sha(jpg)
  const run2 = wu.genRunId()
  const src2 = wu.genSourceDir(root, tag, run2)
  put(join(src2, 'video.mp4'), 'VIDEO')
  sc.trackSource(src2)
  sc.releaseSource(src2)
  out.framesReadable = {
    sourceGone: !existsSync(src2),
    jpgStillThere: existsSync(jpg),
    jpgByteIdentical: existsSync(jpg) && sha(jpg) === framesShaBefore,
  }

  // ③ 并发隔离：两个 runId 各登记一个源，先收尾一个不碰另一个。
  const runA = wu.genRunId()
  const runB = wu.genRunId()
  out.runIdsDistinct = runA !== runB && runA !== run1 && runB !== run1
  const srcA = wu.genSourceDir(root, tag, runA)
  const srcB = wu.genSourceDir(root, tag, runB)
  put(join(srcA, 'video.mp4'), 'A')
  put(join(srcB, 'video.mp4'), 'B')
  sc.trackSource(srcA)
  sc.trackSource(srcB)
  sc.releaseSource(srcA)
  out.concurrent = { firstGone: !existsSync(srcA), secondAlive: existsSync(srcB) }
  sc.releaseSource(srcB)

  // ④ keep-source：声明保留时源目录不动。
  const runK = wu.genRunId()
  const srcK = wu.genSourceDir(root, tag, runK)
  put(join(srcK, 'video.mp4'), 'K')
  sc.setKeepSource(true)
  sc.trackSource(srcK)
  sc.releaseSource(srcK)
  out.keepSource = { stillThere: existsSync(srcK) }
  sc.setKeepSource(false)

  // ⑤ 多批次 + 不落根下 frames 容器：一个 URL 两个 step 是两个独立批次，都在 _tasks 单元内。
  const frames5 = wu.genFramesDir(root, tag, 5)
  out.batches = {
    step2: wu.genBatchName(2),
    step5: wu.genBatchName(5),
    distinct: frames2 !== frames5,
    insideUnit: frames2.startsWith(unit) && frames5.startsWith(unit),
    notInRootFrames: !frames2.startsWith(join(root, 'frames')) && !frames5.startsWith(join(root, 'frames')),
  }

  // ⑥ 活锁保护范围：成图任务读 frames/pN/<tag>、写 _tmp 与 sheets，都在本 BV 子树内。
  //    rootScopes 深度 4 覆盖 <BV>/frames/pN/<tag>；scopesFromEntryNames 对本 BV 深度 3 覆盖 _tmp/frames。
  const bvA = 'BV1C3kBzqEjT'
  const bvB = 'BV2D4kBzqEjU'
  put(join(root, bvA, '_tmp', `.${bvA}-3x3.lock`), liveBody())      // sheet 正在拼图
  put(join(root, bvA, 'frames', 'p1', '2s', '.lock'), liveBody())   // 抽帧中（深层锁）
  put(join(root, bvB, '_tmp', `.${bvB}.lock`), liveBody())          // 无关 BV 的活锁
  const all = lockState(root, 1800000, { scopes: rootScopes(root, 'clear-root') })
  const scopedA = lockState(root, 1800000, { scopes: scopesFromEntryNames(root, [bvA]) })
  // 无关活锁不阻断：另造一个干净根，只删 BV_C（无锁），旁边 BV_D 有活锁。
  // 不能在上面的 root 上测——BV_A 自己就有活锁，扫它的子树必然 locked，测不出「无关」这一项。
  const root2 = join(tmp, 'cache2')
  const bvC = 'BV3E5kBzqEjV'
  const bvD = 'BV4F6kBzqEjW'
  mkdirSync(join(root2, bvC), { recursive: true })
  put(join(root2, bvD, '_tmp', `.${bvD}.lock`), liveBody())
  const scopedC = lockState(root2, 1800000, { scopes: scopesFromEntryNames(root2, [bvC]) })
  out.lockScope = {
    allRootLocked: all.state === 'locked' && !!all.live,             // 全根清：任一活锁都拦
    bvAScopedLocked: scopedA.state === 'locked' && !!scopedA.live,   // 只删 BV_A：它的 _tmp/深层锁能扫到
    unrelatedNotScoped: scopedC.state === 'free' && !scopedC.live,   // 只删干净的 BV_C：旁边 BV_D 的活锁不算进来
  }
} catch (e) {
  out.error = String((e && e.stack) || e)
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true })
}
process.stdout.write(JSON.stringify(out) + '\n')
