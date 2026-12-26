// C553（Astra 1104 裁定）：空普通导出目录跑一次 ocr 后，outDir 里不再出现 meta.json，
//   产物清单恰为 <bv>-ocr-p2.txt + <bv>-ocr-p2.json（缓存内 wrapped 不落外部）。
//   反向扰动（verify 内做）：把 recordWrittenArtifacts 的 cacheDir 过滤改成恒不过滤 → 本夹具 meta.json 复现 → C553 红。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Worker } from 'node:worker_threads'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const TREE = join(HERE, '..', '..')
const LOOK = join(TREE, 'tools', 'look.mjs')
const PRELOAD = pathToFileURL(join(HERE, 'bili-mock-preload.mjs')).href
const HOOK = pathToFileURL(join(HERE, 'c552-round-hook.mjs')).href
const put = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s) }
const names = (d) => { try { return readdirSync(d).sort() } catch { return [] } }

const tmp = mkdtempSync(join(tmpdir(), 'c553-'))
let worker
const out = { err: '' }
let PORT, BV
try {
  worker = new Worker(pathToFileURL(join(HERE, 'c549-mock-server.mjs')))
  const m = await new Promise((res, rej) => { worker.once('message', res); worker.once('error', rej) })
  PORT = m.port; BV = m.bv
} catch (e) {
  out.err = String(e?.stack || e)
}

try {
  // 新规则：工作根末段必须是专用名，否则 resolveCacheDir 会再拼一层，现场落到错位置。
  const home = join(tmp, 'home'), deps = join(tmp, 'deps'), cache = join(tmp, SPECIAL_ROOT_NAME), outDir = join(tmp, 'out')
  for (const d of [home, deps, cache, outDir]) mkdirSync(d, { recursive: true })
  put(join(deps, '.bili-watch-root'), 'deps root\n')
  writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ defaultOut: outDir }) + '\n', 'utf8')
  put(join(deps, '.venv-ocr', 'Scripts', 'python.exe'), '')
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME', 'BILI_WATCH_FFMPEG', 'BILI_WATCH_OUT']) delete env[k]
  Object.assign(env, { BW_MOCK_PORT: String(PORT), DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_CACHE: cache, BW_ROUND_TEXT: 'C553-EXTERNAL-NO-LEDGER' })
  const r = spawnSync(process.execPath, ['--import', PRELOAD, '--import', HOOK, LOOK, 'ocr', BV, '--p', '2'], {
    cwd: TREE, env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  })
  const got = names(outDir)
  const want = [`${BV}-ocr-p2.json`, `${BV}-ocr-p2.txt`].sort()
  out.rc = r.status
  out.outNames = got
  out.hasMeta = existsSync(join(outDir, 'meta.json'))
  out.productsExactly = JSON.stringify(got) === JSON.stringify(want)
  out.want = want
  out.cacheMetaExists = existsSync(join(cache, BV, 'meta.json'))
  out.wrappedInCache = names(join(cache, BV)).filter((n) => n.endsWith('.wrapped.txt'))
} catch (e) {
  out.err = String(e?.stack || e)
} finally {
  if (worker) await worker.terminate()
  rmSync(tmp, { recursive: true, force: true })
}
console.log('C553_JSON=' + JSON.stringify(out))
