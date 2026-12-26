/**
 * C545 夹具（0.4.22 入口贯通 / 20261130-0111-DSH P1）：
 *   把「正式 GET /api/bili-watch/status 的模型行」与「产品实际组装 argv/env 启动的
 *   ASR 子进程实收 HF_HOME」接到同一隔离配置下，按四组合对照两者是否同一目录。
 *
 * 不接管 fetch、不自己 POST 假 handler：走 index.js apply(ctx) → webServer.register
 * 真注册出来的 route.handler，用 Readable 假 req 真调 GET /status（c423 范式）。
 * ASR 这条不另拼命令：起真的 CLI `node tools/look.mjs local <wav>`，让产品自己
 *   pick ASR_PY/ASR_SCRIPT、自己拼 {env:{...,HF_HOME:HF_HOME_DIR}}；替身脚本只读
 *   process.env.HF_HOME 写到记录文件后立即退出。
 *
 * stdout 只吐一行 C545_ENTRY_JSON=... ，供 verify.mjs C545 判据解析。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync, openSync, closeSync, ftruncateSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const INDEX = join(ROOT, 'index.js')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const REAL_PY = 'D:/DeepSeek-Harness/.dsh/bili-watch/deps/.venv-asr/Scripts/python.exe'
const REAL_FFMPEG = 'D:/tools/bin/ffmpeg.exe'
const MODEL_MIN = 400_000_000 // 仅造现场的体量参照，选份逻辑由产品函数决定，不拿它当判据

const tmp = mkdtempSync(join(tmpdir(), 'c545-entry-'))
const deps = join(tmp, 'deps')
const proj = join(tmp, 'proj')
const cache = join(tmp, 'cache')
const home = join(tmp, 'home')
for (const d of [deps, proj, cache, home]) mkdirSync(d, { recursive: true })

// 替身 ASR：真 python 复制进 deps/.venv-asr/Scripts/python.exe，让产品 pick 到自己拼命令；
//   _bili-asr.py 只读 HF_HOME 写记录文件后立即退出（记录路径走 env，不进 argv）。
const asrPyDir = join(deps, '.venv-asr', 'Scripts')
mkdirSync(asrPyDir, { recursive: true })
if (existsSync(REAL_PY)) copyFileSync(REAL_PY, join(asrPyDir, 'python.exe'))
// venv 入口 python.exe 必须先找到 pyvenv.cfg 才会执行脚本，否则 exit 106 直接退出
const REAL_CFG = 'D:/DeepSeek-Harness/.dsh/bili-watch/deps/.venv-asr/pyvenv.cfg'
if (existsSync(REAL_CFG)) copyFileSync(REAL_CFG, join(deps, '.venv-asr', 'pyvenv.cfg'))
const recordOf = (tag) => join(tmp, `hf-${tag}.txt`)
const asrScript = `import os, sys, json\n` +
  `r = os.environ.get('C545_RECORD', '')\n` +
  `if r:\n` +
  `    open(r, 'w', encoding='utf-8').write(os.environ.get('HF_HOME', ''))\n` +
  `print(json.dumps({'text': 'c545', 'segments': []}))\n`
writeFileSync(join(deps, '_bili-asr.py'), asrScript, 'utf8')
// R1 起 CLI 就绪判定会真跑 `python -B -c "import faster_whisper"` 探针：
//   临时 venv 里放一个空的 faster_whisper 包，让探针通过；真正转写仍由 _bili-asr.py 记录 HF_HOME。
mkdirSync(join(deps, '.venv-asr', 'Lib', 'site-packages', 'faster_whisper'), { recursive: true })
writeFileSync(join(deps, '.venv-asr', 'Lib', 'site-packages', 'faster_whisper', '__init__.py'), '', 'utf8')

// 隔离 env：模块加载时 DEPS/PROJ/HF_HOME_DIR 都按这套算，四组合共用。
process.env.BILI_WATCH_DEPS = deps
process.env.BILI_WATCH_PROJ = proj
process.env.BILI_WATCH_CACHE = cache
process.env.DSH_HOME = home
process.env.BILI_WATCH_FFMPEG = REAL_FFMPEG

const bigFile = (p, size) => { const fd = openSync(p, 'w'); try { ftruncateSync(fd, size) } finally { closeSync(fd) } }
// kind: complete / partial-small / absent
const mkHome = (base, kind) => {
  const h = join(base, '.hf-home')
  if (kind === 'absent') { try { rmSync(h, { recursive: true, force: true }) } catch {}; return h }
  const repoDir = join(h, 'hub', 'models--Systran--faster-whisper-small')
  const snap = join(repoDir, 'snapshots', 'rev')
  mkdirSync(join(repoDir, 'refs'), { recursive: true })
  writeFileSync(join(repoDir, 'refs', 'main'), 'rev', 'utf8')
  mkdirSync(snap, { recursive: true })
  bigFile(join(snap, 'model.bin'), kind === 'complete' ? MODEL_MIN + 1024 : 1024)
  writeFileSync(join(snap, 'config.json'), '{}', 'utf8')
  writeFileSync(join(snap, 'tokenizer.json'), '{}', 'utf8')
  writeFileSync(join(snap, 'vocabulary.txt'), 'v', 'utf8')
  return h
}
const setScene = (tag, depsKind, projKind) => ({
  depsHome: mkHome(deps, depsKind),
  projHome: mkHome(proj, projKind),
  tag,
})

// 造 4 个不同名的短静音 wav（不同输入名 → 不同 tag/缓存锁，四组合互不串缓存）
const inputs = []
for (const tag of ['s1', 's2', 's3', 's4']) {
  const wav = join(tmp, `in-${tag}.wav`)
  const g = spawnSync(REAL_FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '1', wav], { encoding: 'utf8', timeout: 30000 })
  inputs.push({ tag, wav, rc: g.status })
}

// 真注册 GET /status 范式（c423）
let route = null
const ctx = {
  logger: { warn() {}, info() {}, error() {} },
  commands: { register() {} },
  on() {}, get() { return { register() {} } },
  effect(fn) { return fn() },
  webServer: { register(rt) { route = rt; return () => {} } },
}
function callStatus() {
  const req = Object.assign(Readable.from([]), {
    method: 'GET', url: 'http://127.0.0.1/api/bili-watch/status',
    headers: { host: '127.0.0.1', 'content-type': 'application/json' },
  })
  const acc = { code: 200, body: '' }
  const res = {
    writeHead(n) { acc.code = n; return this }, setHeader() { return this },
    write(s) { acc.body += String(s); return this },
    end(b) { if (b !== undefined) acc.body += String(b); return this },
  }
  return Promise.resolve(route.handler(req, res)).then(() => {
    let j = null
    try { j = JSON.parse(acc.body) } catch {}
    return { code: acc.code, json: j }
  })
}

const out = { fatal: null, inputs: inputs.map((x) => ({ tag: x.tag, rc: x.rc })), combos: [] }
try {
  const mod = await import(pathToFileURL(INDEX).href)
  mod.apply(ctx)
  if (!route) throw new Error('NO_ROUTE：假 ctx 没拿到 webServer.register')

  const scenes = [
    { tag: 's1', deps: 'partial-small', proj: 'complete', label: 'deps 残缺 + 项目完整' },
    { tag: 's2', deps: 'absent', proj: 'complete', label: 'deps 不存在 + 项目完整' },
    { tag: 's3', deps: 'complete', proj: 'complete', label: '两处完整' },
    { tag: 's4', deps: 'partial-small', proj: 'partial-small', label: '两处皆不可用' },
  ]
  for (const sc of scenes) {
    const built = setScene(sc.tag, sc.deps, sc.proj)
    // A-1 真路由取模型行
    const st = await callStatus()
    const data = (st.json && st.json.data) || {}
    const depsArr = Array.isArray(data.deps) ? data.deps : []
    const row = depsArr.find((d) => d.id === 'model') || {}
    // A-2 产品自己拼命令起 ASR 子进程：真 CLI local，替身记录 HF_HOME
    const rec = recordOf(sc.tag)
    try { rmSync(rec, { force: true }) } catch {}
    const child = spawnSync(process.execPath, [LOOK, 'local', inputs.find((x) => x.tag === sc.tag).wav, '--format', 'json'], {
      encoding: 'utf8', timeout: 60000,
      env: { ...process.env, C545_RECORD: rec },
    })
    let hf = ''
    try { hf = readFileSync(rec, 'utf8') } catch {}
    const norm = (p) => { try { return resolve(String(p || '')) } catch { return String(p || '') } }
    out.combos.push({
      tag: sc.tag, label: sc.label, scene: { deps: sc.deps, proj: sc.proj },
      statusRow: {
        ok: row.ok === true ? true : row.ok === false ? false : row.ok,
        detail: typeof row.detail === 'string' ? row.detail : '',
        path: typeof row.path === 'string' ? row.path : '',
        size: row.size,
        code: st.code,
      },
      child: { rc: child.status, recordedHfHome: hf, stderrTail: String(child.stderr || '').split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 300) },
      sameDir: Boolean(hf) && norm(row.path) === norm(hf),
      depsHome: built.depsHome, projHome: built.projHome,
    })
  }
  // 记录选份函数口径（供回执说明，不当判据）
  try {
    const mm = await import(pathToFileURL(join(ROOT, 'lib', 'model-integrity.mjs')).href)
    out.modelMinBytes = mm.MODEL_MIN_BYTES
  } catch {}
} catch (e) {
  out.fatal = String(e && e.stack ? e.stack : e).slice(0, 1200)
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}
process.stdout.write('C545_ENTRY_JSON=' + JSON.stringify(out) + '\n')
