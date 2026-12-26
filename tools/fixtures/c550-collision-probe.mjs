// C550（二轮返修）：默认命名/派生落点遇到未证实归属的同名件时，用户原字节必须保全。
//   四类碰撞：外部 txt / 外部 json / BV 目录 wrapped / 外部普通 meta.json。
//   另验：改道失败时原件不被覆盖且有明确提示；重跑不堆积；本产品产物原位覆盖。
//   测试侧只造受控 B 站 + 子进程接缝；判定靠真实文件字节，不看日志/返回值。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Worker } from 'node:worker_threads'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const TREE = join(HERE, '..', '..')
const LOOK = join(TREE, 'tools', 'look.mjs')
const PRELOAD = pathToFileURL(join(HERE, 'bili-mock-preload.mjs')).href
const HOOK = pathToFileURL(join(HERE, 'c549-exec-hook.mjs')).href
const WORKER = pathToFileURL(join(HERE, 'c549-mock-server.mjs'))

const put = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s, 'utf8') }
const rd = (p) => existsSync(p) ? readFileSync(p, 'utf8') : ''
const names = (d) => { try { return readdirSync(d).sort() } catch { return [] } }
// 原字节是否还在这棵目录树的某个文件里（不假设文件名，改道到哪都能找到）
const bytesSurvive = (root, needle) => {
  for (const n of names(root)) {
    const p = join(root, n)
    try { if (readFileSync(p, 'utf8') === needle) return true } catch {}
  }
  return false
}

const tmp = mkdtempSync(join(tmpdir(), 'c550-'))
const home = join(tmp, 'home'), deps = join(tmp, 'deps'), cache = join(tmp, 'cache'), outDir = join(tmp, 'out')
for (const d of [home, deps, cache, outDir]) mkdirSync(d, { recursive: true })
put(join(deps, '.bili-watch-root'), 'deps root\n')
writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ defaultOut: outDir }) + '\n', 'utf8')
put(join(deps, '.venv-ocr', 'Scripts', 'python.exe'), '')

const worker = new Worker(WORKER)
function run(port, bv, cmd, p, extraEnv = {}, cliOut = '') {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME', 'BILI_WATCH_FFMPEG', 'BILI_WATCH_OUT']) delete env[k]
  Object.assign(env, { BW_MOCK_PORT: String(port), DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_CACHE: cache }, extraEnv)
  const args = ['--import', PRELOAD, '--import', HOOK, LOOK, cmd, bv]
  if (p != null) args.push('--p', String(p))
  if (cliOut) args.push('--out', cliOut)
  const r = spawnSync(process.execPath, args, { cwd: TREE, env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
  return { status: r.status, stderr: String(r.stderr || ''), stdout: String(r.stdout || '') }
}

const out = { ok: false, bv: '', collisions: {}, failPath: {}, repeat: {}, meta: {}, err: '' }
try {
  const { port, bv } = await new Promise((resolve, reject) => {
    worker.once('message', resolve); worker.once('error', reject)
  })
  out.bv = bv
  // 真实落点根：initCachePath 在外部 cache 下再拼一层专用名（与产品 SPECIAL_ROOT_NAME 同源）。
  const root = join(cache, SPECIAL_ROOT_NAME)
  const bvDir = join(root, bv)
  mkdirSync(bvDir, { recursive: true })

  const U_TXT = 'ZZQ-USER-TXT-ORIGINAL-AAAA'
  const U_JSON = 'ZZQ-USER-JSON-ORIGINAL-BBBB'
  const U_WRAP = 'ZZQ-USER-WRAP-ORIGINAL-CCCC'
  const U_META = '{"project":"user-owned","note":"ZZQ"}'

  // ---- 四类碰撞：预置用户原字节，跑 P2 后原字节必须仍在这棵树里 ----
  put(join(outDir, `${bv}-ocr-p2.txt`), U_TXT)
  put(join(outDir, `${bv}-ocr-p2.json`), U_JSON)
  put(join(bvDir, 'ocr-p2.wrapped.txt'), U_WRAP)
  put(join(outDir, 'meta.json'), U_META)
  run(port, bv, 'ocr', 2)
  out.collisions = {
    txt: bytesSurvive(outDir, U_TXT),
    json: bytesSurvive(outDir, U_JSON),
    wrapped: bytesSurvive(bvDir, U_WRAP),
    metaKept: readFileSync(join(outDir, 'meta.json'), 'utf8') === U_META,
    metaKeys: Object.keys(JSON.parse(readFileSync(join(outDir, 'meta.json'), 'utf8'))).sort(),
  }
  // 外部普通 meta.json 不被接管：没有 boundFiles / ledgerVersion / files 被塞进去。
  const parsed = JSON.parse(readFileSync(join(outDir, 'meta.json'), 'utf8'))
  out.meta = { untouched: parsed.project === 'user-owned' && parsed.boundFiles === undefined && parsed.ledgerVersion === undefined && parsed.files === undefined }

  // ---- 第五类：显式 --out 指名目录里已有一份用户 meta.json，产品会真写产物进去（不改道），
  //   记账必须认不出这本账、整本跳过，不能把 files/ledgerVersion/boundFiles 塞进用户文件。
  //   （默认落点那条路径产品根本不写外部目录，meta 只是没被碰到，不足以证明 borrowed 防护。）
  const explicitDir = join(tmp, 'explicit-out')
  mkdirSync(explicitDir, { recursive: true })
  const U_META2 = '{"project":"user-owned-2","note":"ZZQ2"}'
  put(join(explicitDir, 'meta.json'), U_META2)
  const ex = run(port, bv, 'ocr', 2, {}, join(explicitDir, 'picked.txt'))
  const exMeta = JSON.parse(readFileSync(join(explicitDir, 'meta.json'), 'utf8'))
  out.explicitMeta = {
    status: ex.status,
    wroteProduct: names(explicitDir).some((n) => n.endsWith('.txt') && n !== 'meta.json'),
    rawKept: readFileSync(join(explicitDir, 'meta.json'), 'utf8') === U_META2,
    keys: Object.keys(exMeta).sort(),
    hijacked: exMeta.boundFiles !== undefined || exMeta.ledgerVersion !== undefined || exMeta.files !== undefined,
  }

  // ---- 重跑不堆积：同一 P2 连跑 3 次，用户备份件/安全落点增量 ≤1 ----
  const beforeRepeat = names(outDir).filter((n) => n.includes('user-backup') || n.includes('safe')).length
  run(port, bv, 'ocr', 2)
  run(port, bv, 'ocr', 2)
  const afterRepeat = names(outDir).filter((n) => n.includes('user-backup') || n.includes('safe')).length
  out.repeat = { before: beforeRepeat, after: afterRepeat, delta: afterRepeat - beforeRepeat }

  // ---- 本产品产物原位覆盖：第一次改道写入安全落点后，再跑应覆盖同一份、不新增 ----
  const safeFiles = names(join(bvDir, 'safe-output')).filter((n) => n.endsWith('.txt'))
  out.repeat.safeFiles = safeFiles.length

  // ---- 失败路径：另起一个干净缓存根，预置 text-p2.txt 用户件 + 用普通文件占道 safe-output，
  //   mkdir 失败时原件必须保住 + stderr 明确提示（不能吞错后照样覆盖）----
  const failCache = join(tmp, 'fail-cache')
  mkdirSync(failCache, { recursive: true })
  const failSpecial = join(failCache, SPECIAL_ROOT_NAME)
  mkdirSync(failSpecial, { recursive: true })
  // 前置接管检查要求专用根带合法标记才认领，否则当「用户资料占着」回退默认根。
  //   这条现场要测的是 safe-output 占道失败路径，先把缓存根建成合法专用根。
  put(join(failSpecial, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: '2026-01-01T00:00:00.000Z' }))
  const failRoot = join(failSpecial, bv)
  mkdirSync(failRoot, { recursive: true })
  const failTarget = join(failRoot, 'text-p2.txt')
  put(failTarget, U_TXT)
  put(join(failRoot, 'safe-output'), 'block')  // 占道使 mkdirSync 抛错
  const envFail = { BILI_WATCH_CACHE: failCache }
  const fp = run(port, bv, 'text', 2, envFail)
  out.failPath = {
    status: fp.status,
    kept: readFileSync(failTarget, 'utf8') === U_TXT,
    hinted: /未写入本次结果|安全落点无法创建/.test(fp.stderr),
    stderr: fp.stderr.slice(-300),
  }

  out.ok = out.collisions.txt && out.collisions.json && out.collisions.wrapped &&
    out.collisions.metaKept && out.meta.untouched && out.repeat.delta <= 1
} catch (e) {
  out.err = String(e && e.stack || e)
} finally {
  await worker.terminate()
  rmSync(tmp, { recursive: true, force: true })
}
console.log('C550_JSON=' + JSON.stringify(out))
