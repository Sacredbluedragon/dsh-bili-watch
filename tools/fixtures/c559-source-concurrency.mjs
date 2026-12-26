// C559 夹具：v3 共享 source.mp4 的并发三情形（步骤2）。
//   真用 lib/locks.mjs 的 makeLocks + lib/media.mjs 的 downloadTo（本地 http），
//   验证：①两边同时首取只落一份、无 .part 残件；②一边 fresh 重下一边复用不踩坏；
//   ③一批清理 tag 目录碰不到父级共享源。
//   全程自建临时目录 + 隔离 DSH_HOME，不碰真实缓存。
import http from 'node:http'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { makeLocks } from '../../lib/locks.mjs'
import { downloadTo, partPathOf } from '../../lib/media.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ROOT = mkdtempSync(join(tmpdir(), 'bw-src-conc-'))
process.env.DSH_HOME = ROOT

// 一个慢速视频源：写入故意拖 60ms，制造两个进程同时进入下载临界区的窗口。
let hitCount = 0
const server = http.createServer((req, res) => {
  hitCount++
  res.writeHead(200, { 'content-type': 'video/mp4' })
  const buf = Buffer.alloc(4096, 7)
  res.write(buf.subarray(0, 2048))
  setTimeout(() => res.end(buf.subarray(2048)), 60)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const URL = `http://127.0.0.1:${server.address().port}/v.mp4`

const { tryLock, unlock } = makeLocks({ ttlMs: () => 60000, sleep })
const out = {}

// 复刻 look.mjs 的 ensureSourceMp4：P 级 source 锁包住 检查→下载→落位。
async function ensureSource(mp4) {
  mkdirSync(dirname(mp4), { recursive: true })
  const lk = await tryLock(dirname(mp4), '.source.lock')
  if (!lk) throw new Error('source lock busy')
  try {
    if (!existsSync(mp4)) await downloadTo(URL, mp4)
  } finally { unlock(lk) }
}

// 情形①：两个 tag 批次并发首取同一个 source.mp4（各自持自己的 tag 锁）。
{
  const bvDir = join(ROOT, 'BV1a', 'frames', 'p1')
  const mp4 = join(bvDir, 'source.mp4')
  const tagLocks = []
  for (const tag of ['2s', '5s']) tagLocks.push(await tryLock(join(bvDir, tag), '.lock'))
  const before = hitCount
  const results = await Promise.allSettled([ensureSource(mp4), ensureSource(mp4)])
  tagLocks.forEach(unlock)
  const partsLeft = readdirSync(bvDir).filter((f) => f.startsWith('source.mp4.part'))
  out.firstFetch = {
    bothOk: results.every((r) => r.status === 'fulfilled'),
    fileExists: existsSync(mp4),
    fileSize: existsSync(mp4) ? statSync(mp4).size : -1,
    downloads: hitCount - before, // 锁内重确认：第二个应看到已下好，不再下载
    partsLeft,
  }
}

// 情形②：一批 fresh 重下（删了再下），另一批同时复用——复用方要么等到新文件、要么读到完整的旧文件，
//   绝不能读到半截（size 必须是完整的 4096）。
{
  const bvDir = join(ROOT, 'BV1b', 'frames', 'p1')
  const mp4 = join(bvDir, 'source.mp4')
  await ensureSource(mp4) // 先有一份完整的
  const tagA = await tryLock(join(bvDir, '2s'), '.lock')
  const freshRun = (async () => {
    const lk = await tryLock(bvDir, '.source.lock')
    try {
      rmSync(mp4, { force: true })
      await downloadTo(URL, mp4)
    } finally { unlock(lk) }
  })()
  // 复用方也在同一把 P 级锁下确认存在
  const reuseRun = (async () => {
    const lk = await tryLock(bvDir, '.source.lock')
    try { if (!existsSync(mp4)) await downloadTo(URL, mp4); return statSync(mp4).size }
    finally { unlock(lk) }
  })()
  const [, size] = await Promise.all([freshRun, reuseRun])
  tagA && unlock(tagA)
  const partsLeft = readdirSync(bvDir).filter((f) => f.startsWith('source.mp4.part'))
  out.freshVsReuse = {
    finalSize: existsSync(mp4) ? statSync(mp4).size : -1,
    reuseSawSize: size,
    reuseSawComplete: size === 4096,
    partsLeft,
  }
}

// 情形③：清理一批的 tag 目录，父级共享源不受影响。
{
  const bvDir = join(ROOT, 'BV1c', 'frames', 'p1')
  const mp4 = join(bvDir, 'source.mp4')
  await ensureSource(mp4)
  const tagDir = join(bvDir, '2s')
  mkdirSync(tagDir, { recursive: true })
  writeFileSync(join(tagDir, '001.jpg'), Buffer.alloc(64, 1))
  writeFileSync(join(tagDir, 'meta.json'), '{}')
  // 只删 tag 目录里的本批产物（模拟清理），不碰父级
  rmSync(join(tagDir, '001.jpg'), { force: true })
  rmSync(join(tagDir, 'meta.json'), { force: true })
  out.cleanTag = {
    sourceStillThere: existsSync(mp4),
    sourceSize: statSync(mp4).size,
    tagGone: !readdirSync(tagDir).length,
  }
}

server.close()
rmSync(ROOT, { recursive: true, force: true })
console.log(JSON.stringify(out))
