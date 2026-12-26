#!/usr/bin/env node
/**
 * C569：doctor 的旧缓存提示在 CLI 直跑（不传 home）时是否报真实档数。
 *
 * 复刻 2026-12-03 缺陷：doctorReport 的 home 参数在 CLI 路径没人传，
 *   旧代码 `const home = ctx.home || homedir()` 会落到用户主目录，legacyHome()
 *   没被用上 → discover 扫 0 个候选 → 「发现 N 处旧缓存」这句永远不出现。
 *
 * 现场：隔离临时 home，其下 bili-watch/cache 带合法标记（whole），
 *   顶层 bili-watch/ 只有 my-photos.txt 文件（判 none，无目录项）。
 *   于是 whole=1 / partial=0 / none=1 / candidates.length=2，而可清档数 found=1。
 *   断言 detail 报「发现 1 处」而不是「发现 2 处」——守住 DSH 修的计数点。
 *
 * 只读：不碰真实缓存、不联网；全部现场在临时目录。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c569-doctor-home-'))
const home = path.join(tmp, 'home')
const bw = path.join(home, 'bili-watch')
const cache = path.join(bw, 'cache')
fs.mkdirSync(cache, { recursive: true })
fs.writeFileSync(
  path.join(cache, '.bili-watch-root'),
  JSON.stringify({ version: 1, createdAt: '2026-10-27T04:39:01.743Z' }),
)
fs.writeFileSync(path.join(cache, 'old-frame.jpg'), 'OLD')
// 顶层放一个普通文件，没有任何 OWN_CACHE_DIRS 子目录或 BV 目录 → classify(bw) 判 none。
fs.writeFileSync(path.join(bw, 'my-photos.txt'), 'USER-DATA')

// legacyHome() 每次现算读 process.env.DSH_HOME，doctorReport 内部也用同一份。
process.env.DSH_HOME = home
delete process.env.BILI_WATCH_CACHE

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const { doctorReport } = await import(pathToFileURL(path.join(ROOT, 'lib', 'doctor.mjs')).href)
const { discover, legacyHome } = await import(pathToFileURL(path.join(ROOT, 'lib', 'legacy-cache.mjs')).href)
const { previewCacheDir } = await import(pathToFileURL(path.join(ROOT, 'lib', 'cache-path.mjs')).href)

// 旁证：独立跑一次 discover，确认现场确实是 found whole=1（顶层普通目录是背景，不进字段）。
const d = discover({ home: legacyHome(), currentRoot: previewCacheDir('') })
const foundList = d.found || []
const kinds = foundList.map((c) => c.kind).sort()

// 关键：不传 home，模拟 CLI 直跑。probe 全 true，让除 cache 外其余项不影响结构。
const report = doctorReport({
  env: process.env,
  pluginRoot: ROOT,
  probe: () => true,
})
const cacheItem = (report.items || []).find((x) => x.id === 'cache')
const detail = String(cacheItem?.detail || '')

const NOTE_RE = /发现 (\d+) 处旧缓存（可整根清 (\d+)、仅部分有据 (\d+)）/
const m = detail.match(NOTE_RE)

const out = {
  homeIsOurs: legacyHome() === home,
  foundLen: foundList.length,
  unreadableLen: (d.unreadable || []).length,
  kinds,
  wholeCount: kinds.filter((k) => k === 'whole').length,
  hasNote: Boolean(m),
  found: m ? Number(m[1]) : null,
  wholeNote: m ? Number(m[2]) : null,
  partialNote: m ? Number(m[3]) : null,
  saysTwo: detail.includes('发现 2 处旧缓存'),
  detailHasPath: detail.includes(home) || detail.includes(bw),
}
console.log(JSON.stringify(out))
