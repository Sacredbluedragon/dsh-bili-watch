#!/usr/bin/env node
/**
 * 2026-12-22 16:55 Astra 裁定（ASR 误报）真 CLI 取证夹具。
 * 隔离临时树 + 加载前封闭的离线替身（--require 预加载拦截 execFileSync），
 * 只跑受控 doctor --format json 三场景：ASR 解释器正常/超时/缺失。
 * 不读真实凭证、不碰真实依赖/PATH 工具，不联网。
 */
import { spawnSync } from 'node:child_process'
import { closeSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MODEL_MIN_BYTES } from '../../lib/model-integrity.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')

function writeFile(p, text) {
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, text, 'utf8')
}

const tmp = mkdtempSync(join(tmpdir(), 'doctor-cli-'))
let out
try {
  const home = join(tmp, 'home')
  const deps = join(tmp, 'deps')
  const cache = join(tmp, 'cache', SPECIAL_ROOT_NAME)
  const uvCache = join(tmp, 'uv')
  const stubs = join(tmp, 'stubs')
  for (const d of [home, deps, cache, uvCache, stubs]) mkdirSync(d, { recursive: true })
  writeFile(join(home, 'bili-watch', 'credential.json'), JSON.stringify({
    sessdata: 'SYNTH_SESSDATA_NOT_A_REAL_COOKIE', bili_jct: 'SYNTH_BILI_JCT',
    buvid3: 'SYNTH_BUVID3', buvid4: 'SYNTH_BUVID4', updatedAt: new Date().toISOString(),
  }))
  writeFile(join(deps, 'ffmpeg.exe'), 'synthetic placeholder')
  writeFile(join(deps, 'ffprobe.exe'), 'synthetic placeholder')
  writeFile(join(deps, '.venv-asr', 'Scripts', 'python.exe'), 'synthetic placeholder')
  writeFile(join(deps, '_bili-asr.py'), '# synthetic placeholder\n')
  writeFile(join(deps, 'download.out.log'), 'synthetic log\n')
  const modelRepo = join(deps, '.hf-home', 'hub', 'models--Systran--faster-whisper-small')
  const snap = join(modelRepo, 'snapshots', 'rev')
  mkdirSync(join(modelRepo, 'refs'), { recursive: true })
  writeFileSync(join(modelRepo, 'refs', 'main'), 'rev', 'utf8')
  writeFile(join(snap, 'config.json'), '{}')
  writeFile(join(snap, 'tokenizer.json'), '{}')
  writeFile(join(snap, 'vocabulary.txt'), 'v')
  const fd = openSync(join(snap, 'model.bin'), 'w')
  ftruncateSync(fd, MODEL_MIN_BYTES)
  closeSync(fd)

  const preload = join(tmp, 'preload.cjs')
  writeFile(preload, `'use strict'\n` +
    `const cp = require('node:child_process')\n` +
    `const path = require('node:path')\n` +
    `cp.execFileSync = function (bin) {\n` +
    `  const base = path.basename(String(bin || '')).toLowerCase()\n` +
    `  if (base === 'python.exe' || base === 'python') {\n` +
    `    const mode = process.env.__DOCTOR_CLI_ASR_MODE || 'ok'\n` +
    `    if (mode === 'timeout') { const e = new Error('synthetic python --version timeout'); e.code = 'ETIMEDOUT'; throw e }\n` +
    `    if (mode === 'missing') { const e = new Error('synthetic python ENOENT'); e.code = 'ENOENT'; throw e }\n` +
    `    return Buffer.alloc(0)\n` +
    `  }\n` +
    `  if (base === 'ffmpeg.exe' || base === 'ffprobe.exe' || base === 'ffmpeg' || base === 'ffprobe') return Buffer.alloc(0)\n` +
    `  const e = new Error('blocked external process: ' + base); e.code = 'EACCES'; throw e\n` +
    `}\n` +
    `require('node:module').syncBuiltinESMExports()\n`)

  const baseEnv = { ...process.env }
  for (const k of ['BILI_WATCH_FFMPEG', 'BILI_WATCH_FFPROBE', 'BILI_WATCH_DEPS_CFG']) delete baseEnv[k]
  const envFor = (mode) => ({
    ...baseEnv,
    PATH: stubs,
    HOME: home,
    USERPROFILE: home,
    DSH_HOME: home,
    BILI_WATCH_DEPS: deps,
    BILI_WATCH_PROJ: deps,
    BILI_WATCH_CACHE: cache,
    UV_CACHE_DIR: uvCache,
    __DOCTOR_CLI_ASR_MODE: mode,
  })

  const runs = {}
  for (const mode of ['ok', 'timeout', 'missing']) {
    const r = spawnSync(process.execPath, ['--require', preload, LOOK, 'doctor', '--format', 'json'], {
      cwd: ROOT, encoding: 'utf8', timeout: 30000, env: envFor(mode),
    })
    let j = null
    try { j = JSON.parse(r.stdout || '') } catch { /* parse 失败由判据报 */ }
    const item = (id) => (j?.items || []).find((x) => x.id === id) || null
    runs[mode] = {
      rc: r.status,
      parsed: Boolean(j),
      count: Array.isArray(j?.items) ? j.items.length : 0,
      okMap: Object.fromEntries((j?.items || []).map((x) => [x.id, x.ok])),
      asr: item('asr'),
      ffmpeg: item('ffmpeg'),
      ffprobe: item('ffprobe'),
      stderr: String(r.stderr || '').slice(0, 400),
    }
  }
  out = { fatal: null, runs }
} catch (e) {
  out = { fatal: String(e && e.stack || e) }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
console.log('DOCTOR_CLI_JSON=' + JSON.stringify(out))
process.exit(out.fatal ? 1 : 0)
