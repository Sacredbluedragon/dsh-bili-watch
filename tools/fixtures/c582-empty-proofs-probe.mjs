/**
 * C582：判不出归属的目录不进可清清单 —— frames-dl/audio-dl 的 v1 账本在旧根失效，
 *   provableNamesIn 返空集；目录里全是无凭证的网络下载文件名 → 一条凭证都没有。
 *   真走 plan（不是只测 classify），断言：
 *     ① plan.items 不含 frames-dl；② skipped 里有 frames-dl 且 reason 说清「判不出归属」；③ 文件一个没被删。
 *   这四种情形分开：空目录壳(整目录列入)/全有凭证(整目录列入)/部分有凭证(onlyFiles 子集)/一条都没有(不列入)。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const lc = await import(pathToFileURL(path.join(ROOT, 'lib', 'legacy-cache.mjs')).href)
const { discover, plan, clear } = lc

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c582-empty-'))
const out = {}
try {
  const home = path.join(tmp, 'home')
  const bw = path.join(home, 'bili-watch')
  const cache = path.join(bw, 'cache')
  const dl = path.join(cache, 'frames-dl', 'tag1')
  fs.mkdirSync(dl, { recursive: true })
  // 网络下载来的文件名：过不了 PROVEN_NAME_RE，v1 账本在旧根失效，provableNamesIn 返空集
  fs.writeFileSync(path.join(dl, 'video_abc123.mp4'), 'VIDEO-DATA')
  fs.writeFileSync(path.join(dl, 'audio_xyz.m4a'), 'AUDIO-DATA')

  const d = discover({ home, currentRoot: null })
  const p = plan(d)
  out.itemNames = (p.items || []).map((x) => x.name)
  out.dlInItems = out.itemNames.includes('frames-dl')
  const sk = (p.skipped || []).find((x) => x.name === 'frames-dl')
  out.dlInSkipped = Boolean(sk)
  out.skipReason = String(sk?.reason || '')
  out.skipSaysUnknown = out.skipReason.includes('无法确认') || out.skipReason.includes('判不出')

  const r = clear(p, { mode: 'permanent', root: home })
  out.videoKept = fs.existsSync(path.join(dl, 'video_abc123.mp4'))
    && fs.readFileSync(path.join(dl, 'video_abc123.mp4'), 'utf8') === 'VIDEO-DATA'
  out.audioKept = fs.existsSync(path.join(dl, 'audio_xyz.m4a'))
    && fs.readFileSync(path.join(dl, 'audio_xyz.m4a'), 'utf8') === 'AUDIO-DATA'
  out.removed = r.removed
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('C582_JSON=' + JSON.stringify(out))
  process.exit(0)
}
