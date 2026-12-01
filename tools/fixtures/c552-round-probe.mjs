// C552 实测：Astra 收缩后两条硬要求的真实入口记录（不进全量闸判据，只做证据）。
//   要求1：defaultOut 有用户 meta.json，三轮喂不同文字，连续跑同一分P → 每轮产物文字跟着变、
//          都在配置目录、safe-output 空、用户 meta.json 字节不变。
//   要求2：只有派生 JSON、正文不存在 → JSON 原位保全、改道、明确提示。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'

const HERE = dirname(fileURLToPath(import.meta.url))
const TREE = join(HERE, '..', '..')
const LOOK = join(TREE, 'tools', 'look.mjs')
const PRELOAD = pathToFileURL(join(HERE, 'bili-mock-preload.mjs')).href
const HOOK = pathToFileURL(join(HERE, 'c552-round-hook.mjs')).href
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const put = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s) }
const names = (d) => { try { return readdirSync(d).sort() } catch { return [] } }
const exists = (p) => existsSync(p)

function makeEnv(cache, home, deps, out, text) {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME', 'BILI_WATCH_FFMPEG', 'BILI_WATCH_OUT']) delete env[k]
  Object.assign(env, { BW_MOCK_PORT: String(port), DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_CACHE: cache, BW_ROUND_TEXT: text })
  return env
}

const tmp = mkdtempSync(join(tmpdir(), 'c552-'))
let worker
const out = { err: '' }
try {
  worker = new Worker(pathToFileURL(join(HERE, 'c549-mock-server.mjs')))
  const { port: p, bv } = await new Promise((res, rej) => { worker.once('message', res); worker.once('error', rej) })
  var PORT = p, BV = bv
} catch (e) {
  out.err = String(e?.stack || e)
}
let port = PORT, bv = BV

try {
  // ── 要求1 ──
  const home = join(tmp, 'home'), deps = join(tmp, 'deps'), cache = join(tmp, 'cache'), outDir = join(tmp, 'out')
  for (const d of [home, deps, cache, outDir]) mkdirSync(d, { recursive: true })
  put(join(deps, '.bili-watch-root'), 'deps root\n')
  writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ defaultOut: outDir }) + '\n', 'utf8')
  put(join(deps, '.venv-ocr', 'Scripts', 'python.exe'), '')
  const userMeta = join(outDir, 'meta.json')
  put(userMeta, '{"note":"user","project":"keep-me"}')
  const metaBefore = sha(userMeta)
  const TEXTS = ['ROUND-ZERO', 'ROUND-ONE-DIFFERENT-TEXT', 'ROUND-TWO-THIRD-TEXT']
  const rounds = []
  for (const t of TEXTS) {
    const env = makeEnv(cache, home, deps, outDir, t)
    const r = spawnSync(process.execPath, ['--import', PRELOAD, '--import', HOOK, LOOK, 'ocr', bv, '--p', '2'], {
      cwd: TREE, env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    })
    const txt = join(outDir, `${bv}-ocr-p2.txt`)
    const js = join(outDir, `${bv}-ocr-p2.json`)
    const safeDir = join(cache, bv, 'safe-output')
    rounds.push({
      text: t, rc: r.status,
      txtHasOwnText: exists(txt) ? readFileSync(txt, 'utf8').includes(t) : false,
      txtHasPrevText: exists(txt) ? TEXTS.filter((x) => x !== t).some((x) => readFileSync(txt, 'utf8').includes(x)) : false,
      jsonHasOwnText: exists(js) ? readFileSync(js, 'utf8').includes(t) : false,
      outNames: names(outDir),
      safeNames: names(safeDir),
      stderrDivert: /改写到安全落点/.test(String(r.stderr || '')),
    })
  }
  out.requirement1 = {
    rounds,
    eachRoundFreshText: rounds.every((r) => r.rc === 0 && r.txtHasOwnText && !r.txtHasPrevText),
    jsonFresh: rounds.every((r) => r.jsonHasOwnText),
    allInOutDir: rounds.every((r) => r.outNames.includes(`${bv}-ocr-p2.txt`) && r.outNames.includes(`${bv}-ocr-p2.json`)),
    safeEmpty: rounds.every((r) => r.safeNames.length === 0),
    metaByteStable: sha(userMeta) === metaBefore,
    metaStillUser: readFileSync(userMeta, 'utf8') === '{"note":"user","project":"keep-me"}',
  }

  // ── 要求2 ──
  const home2 = join(tmp, 'home2'), deps2 = join(tmp, 'deps2'), cache2 = join(tmp, 'cache2'), out2 = join(tmp, 'out2')
  for (const d of [home2, deps2, cache2, out2]) mkdirSync(d, { recursive: true })
  put(join(deps2, '.bili-watch-root'), 'deps root\n')
  writeFileSync(join(deps2, 'deps-config.json'), JSON.stringify({ defaultOut: out2 }) + '\n', 'utf8')
  put(join(deps2, '.venv-ocr', 'Scripts', 'python.exe'), '')
  const loneJson = join(out2, `${bv}-ocr-p2.json`)
  const JSON_ORIGINAL = 'user-json-ORIGINAL'
  put(loneJson, JSON_ORIGINAL)
  const jsonBefore = sha(loneJson)
  const env2 = makeEnv(cache2, home2, deps2, out2, 'ROUND-JSON-ONLY')
  const r2 = spawnSync(process.execPath, ['--import', PRELOAD, '--import', HOOK, LOOK, 'ocr', bv, '--p', '2'], {
    cwd: TREE, env: env2, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  })
  out.requirement2 = {
    rc: r2.status,
    jsonKept: readFileSync(loneJson, 'utf8') === JSON_ORIGINAL,
    jsonShaStable: sha(loneJson) === jsonBefore,
    hinted: /结构化副本原位置已有未证实归属/.test(String(r2.stderr || '')),
    safeNames: names(join(cache2, bv, 'safe-output')),
  }
} catch (e) {
  out.err = String(e?.stack || e)
} finally {
  if (worker) await worker.terminate()
  rmSync(tmp, { recursive: true, force: true })
}
console.log(JSON.stringify(out, null, 2))
