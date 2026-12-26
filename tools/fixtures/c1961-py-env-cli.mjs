#!/usr/bin/env node
/**
 * C1961 夹具：0.5.0 Python 环境 · look.mjs doctor 真 CLI 隔离现场
 * 隔离：全部合成目录 + 进程替身预加载（c1961-iso-preload.cjs，纯 JS，无 attrib/csc 依赖）。
 *   - python 的 --version / -c import 结果由 C1961_PY_*_OK 控制，调用记录落 C1961_CP_LOG；
 *   - 任何非 ffmpeg/ffprobe/python 子进程或网络调用记 unexpected 并抛错；
 *   - 跨平台：venv 路径用 lib/py-env-plan.mjs 的 pythonExecutable，不写死 Scripts/python.exe。
 * 由 tools/verify.mjs C1961 调用：stdout 输出一个 JSON，判据在 verify 里。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, openSync, ftruncateSync, closeSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MODEL_MIN_BYTES } from '../../lib/model-integrity.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { pythonExecutable } from '../../lib/py-env-plan.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const PRELOAD = join(HERE, 'c1961-iso-preload.cjs')
const IS_WIN = process.platform === 'win32'
const tmp = mkdtempSync(join(HERE, 'tmp-c1961-'))

const stubDir = join(tmp, 'stubs')
mkdirSync(stubDir, { recursive: true })
const stubName = (n) => (IS_WIN ? `${n}.exe` : n)
for (const n of ['ffmpeg', 'ffprobe', 'python']) writeFileSync(join(stubDir, stubName(n)), '', 'utf8')
const FFMPEG_STUB = join(stubDir, stubName('ffmpeg'))
const FFPROBE_STUB = join(stubDir, stubName('ffprobe'))

const home = join(tmp, 'home')
mkdirSync(join(home, 'bili-watch'), { recursive: true })
writeFileSync(join(home, 'bili-watch', 'credential.json'), JSON.stringify({
  sessdata: 'SYNTH', bili_jct: 'SYNTH', buvid3: 'SYNTH', buvid4: 'SYNTH', updatedAt: new Date().toISOString(),
}), 'utf8')
const cacheDir = join(tmp, 'cache', SPECIAL_ROOT_NAME)
mkdirSync(cacheDir, { recursive: true })
const localAppData = join(tmp, 'localappdata')
mkdirSync(localAppData, { recursive: true })

function makeModel(homeDir, complete) {
  const repoDir = join(homeDir, '.hf-home', 'hub', 'models--Systran--faster-whisper-small')
  const snap = join(repoDir, 'snapshots', 'rev')
  mkdirSync(join(repoDir, 'refs'), { recursive: true })
  writeFileSync(join(repoDir, 'refs', 'main'), 'rev', 'utf8')
  mkdirSync(snap, { recursive: true })
  writeFileSync(join(snap, 'config.json'), '{}', 'utf8')
  if (complete) {
    writeFileSync(join(snap, 'tokenizer.json'), '{}', 'utf8')
    writeFileSync(join(snap, 'vocabulary.txt'), 'v', 'utf8')
    const fd = openSync(join(snap, 'model.bin'), 'w')
    try { ftruncateSync(fd, MODEL_MIN_BYTES) } finally { closeSync(fd) }
  } else {
    writeFileSync(join(snap, 'model.bin'), 'partial', 'utf8')
  }
}
function makeVenv(rootDir) {
  const venv = join(rootDir, '.venv-asr')
  const py = pythonExecutable(venv, { win: IS_WIN })
  mkdirSync(dirname(py), { recursive: true })
  writeFileSync(py, 'synth-python', 'utf8')
  writeFileSync(join(rootDir, '_bili-asr.py'), '# synth\n', 'utf8')
}
function mkCase(name, build) {
  const dir = join(tmp, name)
  const deps = join(dir, 'deps')
  const proj = join(dir, 'proj')
  mkdirSync(deps, { recursive: true })
  mkdirSync(proj, { recursive: true })
  const extra = build({ deps, proj }) || {}
  return { name, dir, deps, proj, projEnv: extra.noProjEnv ? '' : (extra.proj || proj), log: join(dir, 'cp.log'), extra }
}
function baseEnv(c, extraEnv = {}) {
  const env = {
    PATH: stubDir,
    TEMP: tmp, TMP: tmp,
    DSH_HOME: home,
    BILI_WATCH_DEPS: c.deps,
    BILI_WATCH_CACHE: cacheDir,
    BILI_WATCH_FFMPEG: FFMPEG_STUB,
    BILI_WATCH_FFPROBE: FFPROBE_STUB,
    C1961_CP_LOG: c.log,
  }
  if (IS_WIN) {
    env.SystemRoot = process.env.SystemRoot || ''
    env.SystemDrive = process.env.SystemDrive || 'C:'
    env.ComSpec = process.env.ComSpec || ''
    env.LOCALAPPDATA = localAppData
    env.USERPROFILE = home
  } else {
    env.HOME = home
    env.XDG_CACHE_HOME = join(tmp, 'xdg-cache')
  }
  if (c.projEnv) env.BILI_WATCH_PROJ = c.projEnv
  return { ...env, ...extraEnv }
}
function readCalls(file) {
  if (!existsSync(file)) return null
  const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '')
  return lines.map((l) => { try { return JSON.parse(l) } catch { return { raw: l } } })
}
function cli(c, args = ['--format', 'json'], extraEnv = {}) {
  const r = spawnSync(process.execPath, ['--require', PRELOAD, LOOK, 'doctor', ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000, env: baseEnv(c, extraEnv), maxBuffer: 8 * 1024 * 1024,
  })
  let j = null
  try { j = JSON.parse(r.stdout || '') } catch {}
  return {
    rc: r.status,
    available: j?.available ?? null, total: j?.total ?? null, ok: j?.ok ?? null,
    items: j ? Object.fromEntries(j.items.map((i) => [i.id, { ok: i.ok, detail: i.detail }])) : null,
    stdout: (r.stdout || '').slice(0, 4000), stderr: (r.stderr || '').slice(0, 400),
    calls: readCalls(c.log),
  }
}

const out = {}
try {
  // s1：DEPS 模型残缺 + PROJ 完整 → rc 1、5/7，detail 指向 DEPS 并提示 PROJ；ASR 探针应点名 DEPS 那份 python
  const s1 = mkCase('s1-deps-partial-proj-full', ({ deps, proj }) => {
    makeVenv(deps); makeModel(deps, false)
    makeVenv(proj); makeModel(proj, true)
  })
  out.s1 = cli(s1)
  out.s1Text = cli(s1, [])

  // s2：DEPS 空 + PROJ 完整（环境变量）→ rc 0、7/7；探针命中 PROJ 的 python
  const s2 = mkCase('s2-only-proj-full', ({ proj }) => { makeVenv(proj); makeModel(proj, true) })
  out.s2 = cli(s2)

  // s3：DEPS 空 + 环境变量不设 + deps-config.json 的 proj 指到完整目录 → rc 0、7/7（配置口径接通）
  const s3 = mkCase('s3-cfg-proj-full', ({ deps }) => {
    const alt = join(dirname(deps), 'proj2')
    makeVenv(alt); makeModel(alt, true)
    writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ proj: alt }), 'utf8')
    return { noProjEnv: true }
  })
  out.s3 = cli(s3)

  // s4：DEPS 全 + PROJ 残 → rc 0、7/7（只看选中的 DEPS，不被另一份残拖红）
  const s4 = mkCase('s4-deps-full-proj-partial', ({ deps, proj }) => {
    makeVenv(deps); makeModel(deps, true)
    makeModel(proj, false)
  })
  out.s4 = cli(s4)

  // s5：python --version 成功但 import faster_whisper 失败 → ASR 行报导入失败（退出码非零），仍 6/7
  const s5 = mkCase('s5-import-fail', ({ deps }) => {
    makeVenv(deps); makeModel(deps, true)
  })
  out.s5 = cli(s5, ['--format', 'json'], { C1961_PY_IMPORT_OK: '0' })

  // s6：普通 help 不启动任何 python（log 应为 null/不存在）
  const s6 = mkCase('s6-help-no-python', ({ deps }) => {
    makeVenv(deps); makeModel(deps, true)
  })
  const hr = spawnSync(process.execPath, ['--require', PRELOAD, LOOK, 'help'], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000, env: baseEnv(s6), maxBuffer: 8 * 1024 * 1024,
  })
  out.s6 = { rc: hr.status, helpLog: readCalls(s6.log), stderr: (hr.stderr || '').slice(0, 300) }

  console.log(JSON.stringify(out))
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}
