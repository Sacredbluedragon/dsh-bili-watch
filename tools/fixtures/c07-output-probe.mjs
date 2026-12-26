// C07 输出参数离线成功/失败夹具（通用 URL + B 站固定文本路由）。
//
// 接缝只在进程外：yt-dlp 由 c07-generic-preload.mjs 替身响应，ASR 由临时 venv 里的 Python 脚本替身响应，
// B 站接口走本地 mock；CLI 入口、参数解析、分派、缓存/落盘与输出渲染全是真实实现。
// 用法：node tools/fixtures/c07-output-probe.mjs
// 输出：一行 JSON（ok / cases / failures），失败时退出码 1。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync, linkSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
  openSync, ftruncateSync, closeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startMockBili } from './bili-mock.mjs'
import { transcriptMdProblems } from './c07-md-structure.mjs'
import { MODEL_MIN_BYTES } from '../../lib/model-integrity.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { OUTPUT_RULES } from '../../lib/output-contract.mjs'
import { requiredCoverage, missingDetail } from './c07-output-coverage.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const PRELOAD = pathToFileURL(join(HERE, 'c07-generic-preload.mjs')).href
const MOCK_PRELOAD = pathToFileURL(join(HERE, 'bili-mock-preload.mjs')).href
const HOOK = pathToFileURL(join(HERE, 'c548-exec-hook.mjs')).href
const FFMPEG = process.env.BILI_WATCH_FFMPEG || 'ffmpeg'
const SENTINEL = 'C07-SENTINEL-ORIGINAL\n'
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')

function walk(root) {
  const out = {}
  const rec = (d) => {
    let ents = []
    try { ents = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const p = join(d, e.name)
      const rel = relative(root, p).split('\\').join('/')
      try {
        const st = statSync(p)
        if (st.isDirectory()) { out[rel] = { t: 'dir', sha: null }; rec(p) }
        else out[rel] = { t: 'f', sha: sha(p), size: st.size }
      } catch { /* ignore */ }
    }
  }
  rec(root)
  return out
}
const diff = (a, b) => {
  const added = Object.keys(b).filter((k) => !(k in a))
  const modified = Object.keys(b).filter((k) => k in a && b[k].sha !== a[k].sha)
  return { added: added.sort(), modified: modified.sort() }
}
function tryJson(s) {
  const t = String(s || '').trim()
  if (!t || !(t.startsWith('{') || t.startsWith('['))) return null
  try { return JSON.parse(t) } catch { return null }
}
function stderrOf(r) { return `${r.stderr || ''}` }

const tmp = mkdtempSync(join(tmpdir(), 'c07-output-'))
const failures = []
const cases = []
const coverage = []
let mock = null

function makeSandbox(id) {
  const dir = join(tmp, 'cases', id)
  const work = join(dir, 'work')
  mkdirSync(work, { recursive: true })
  return { dir, work }
}

async function main() {
  const deps = join(tmp, 'deps')
  mkdirSync(join(deps, '.venv-asr', 'Scripts'), { recursive: true })
  mkdirSync(join(deps, '.venv-ocr', 'Scripts'), { recursive: true })
  writeFileSync(join(deps, '.venv-ocr', 'Scripts', 'python.exe'), '')
  writeFileSync(join(deps, 'yt-dlp.exe'), '')
  // C07 R5：doctor 成功路径需要完整模型快照；体积真值来自 lib，不在夹具抄字面量。
  const modelRepo = join(deps, '.hf-home', 'hub', 'models--Systran--faster-whisper-small')
  const modelSnap = join(modelRepo, 'snapshots', 'rev')
  mkdirSync(join(modelRepo, 'refs'), { recursive: true })
  writeFileSync(join(modelRepo, 'refs', 'main'), 'rev', 'utf8')
  mkdirSync(modelSnap, { recursive: true })
  writeFileSync(join(modelSnap, 'config.json'), '{}', 'utf8')
  writeFileSync(join(modelSnap, 'tokenizer.json'), '{}', 'utf8')
  writeFileSync(join(modelSnap, 'vocabulary.txt'), 'v', 'utf8')
  const mfd = openSync(join(modelSnap, 'model.bin'), 'w')
  ftruncateSync(mfd, MODEL_MIN_BYTES)
  closeSync(mfd)
  // 合成凭证：login --check / doctor 的凭证项用；不读真实凭证。
  mkdirSync(join(tmp, 'home', 'bili-watch'), { recursive: true })
  writeFileSync(join(tmp, 'home', 'bili-watch', 'credential.json'), JSON.stringify({ sessdata: 'SYNTH', bili_jct: 'J', buvid3: '3', buvid4: '4' }), 'utf8')
  const py = join(deps, '.venv-asr', 'Scripts', 'python.exe')
  // R1 起就绪判定会真跑 `python -B -c "import faster_whisper"`；用本机真实 venv 入口
  //   + 空包让探针通过，转写脚本仍由本夹具提供（纯 Python 替身，输出同旧 node 替身）。
  const realPy = 'D:/DeepSeek-Harness/.dsh/bili-watch/deps/.venv-asr/Scripts/python.exe'
  const realCfg = 'D:/DeepSeek-Harness/.dsh/bili-watch/deps/.venv-asr/pyvenv.cfg'
  if (existsSync(realPy)) copyFileSync(realPy, py)
  else try { linkSync(process.execPath, py) } catch { copyFileSync(process.execPath, py) }
  if (existsSync(realCfg)) copyFileSync(realCfg, join(deps, '.venv-asr', 'pyvenv.cfg'))
  mkdirSync(join(deps, '.venv-asr', 'Lib', 'site-packages', 'faster_whisper'), { recursive: true })
  writeFileSync(join(deps, '.venv-asr', 'Lib', 'site-packages', 'faster_whisper', '__init__.py'), '', 'utf8')
  writeFileSync(join(deps, '_bili-asr.py'), `import json, os, sys
if os.environ.get('C07_ASR_FAIL') == '1':
    sys.stderr.write('模拟转写失败\\n')
    sys.exit(2)
text = os.environ.get('C07_ASR_TEXT') or '夹具转写正文'
print(json.dumps({'text': text, 'segments': [{'start': 0, 'end': 1, 'text': text}]}))
`, 'utf8')
  const seedMp4 = join(tmp, 'seed.mp4')
  const seedWav = join(tmp, 'seed.wav')
  // 130s 1fps：B 站夹具视频 125s，peek 回落抽帧的 5 个时间点都落在素材内（2s 素材会在 -ss 后无帧）。
  const ff1 = spawnSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:d=130:r=1', '-c:v', 'mpeg4', '-y', seedMp4], { encoding: 'utf8', timeout: 30000 })
  if (ff1.status !== 0) throw new Error('造合成 mp4 失败：' + String(ff1.stderr || '').slice(0, 300))
  const ff2 = spawnSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-y', seedWav], { encoding: 'utf8', timeout: 30000 })
  if (ff2.status !== 0) throw new Error('造合成 wav 失败：' + String(ff2.stderr || '').slice(0, 300))

  mock = await startMockBili({ dashAudio: true, mediaMp4: seedMp4, mediaWav: seedWav })

  const baseEnv = (extra = {}) => {
    const env = { ...process.env }
    for (const k of Object.keys(env)) if (/^BILI_WATCH_/i.test(k) || /^(DSH_HOME|HOME|USERPROFILE)$/i.test(k)) delete env[k]
    return {
      ...env,
      DSH_HOME: join(tmp, 'home'),
      HOME: join(tmp, 'userhome'),
      USERPROFILE: join(tmp, 'userhome'),
      BILI_WATCH_DEPS: deps,
      BILI_WATCH_YTDLP: join(deps, 'yt-dlp.exe'),
      BILI_WATCH_CACHE: join(tmp, 'cache'),
      BILI_WATCH_FFMPEG: FFMPEG,
      BW_MOCK_PORT: String(mock.port),
      C07_FAKE_YTDLP: '1',
      C07_FAKE_MP4: seedMp4,
      C07_FAKE_WAV: seedWav,
      ...extra,
    }
  }

  const run = (args, { env = {}, cwd, timeoutMs = 60000, hook = false } = {}) => {
    const t0 = Date.now()
    const imports = ['--import', MOCK_PRELOAD, '--import', PRELOAD]
    if (hook) imports.push('--import', HOOK)
    const r = spawnSync(process.execPath, [...imports, LOOK, ...args], {
      cwd, env: baseEnv({ ...env, BILI_WATCH_CACHE: join(cwd, '..', 'cache') }), encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    })
    return { rc: r.status, out: r.stdout || '', err: r.stderr || '', ms: Date.now() - t0, error: r.error }
  }

  const caseDefs = []
  const add = (c) => caseDefs.push(c)

  // ── 通用 URL：view / text / asr / frames ──
  add({
    id: 'generic-view-ok', args: () => ['view', 'https://example.com/v'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['视频: 夹具通用视频', 'UP: 夹具UP'], stderrNotContains: ['✗'] },
  })
  add({
    id: 'generic-view-format-out-ignored', args: (c) => ['view', 'https://example.com/v', '--format', 'json', '--out', join(c.work, 'out.json')],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['视频: 夹具通用视频'], stderrMatches: [/成功仍输出纯文本/, /统一失败出口/], watch: { 'work/out.json': 'absent' } },
  })
  add({
    id: 'generic-view-fail', args: () => ['view', 'https://example.com/v', '--format', 'json'],
    env: { C07_FAKE_YTDLP_FAIL: '1' },
    expect: { rc: 1, stderrMatches: [/模拟下载失败/], stdoutKindIn: ['empty', 'jsonFail'] },
  })
  add({
    id: 'generic-text-json-stdout', args: () => ['text', 'https://example.com/v', '--format', 'json'],
    expect: { rc: 0, stdout: 'json', jsonFields: { source: 'text', text: '夹具转写正文' }, stderrContains: ['夹具通用视频'] },
  })
  add({
    id: 'generic-text-json-out', setup: (c) => c.write('out.json', SENTINEL), args: (c) => ['text', 'https://example.com/v', '--format', 'json', '--out', join(c.work, 'out.json')],
    expect: { rc: 0, stdout: 'empty', stderrContains: ['✓ 已写入'], watch: { 'work/out.json': 'changed' }, fileJson: { rel: 'work/out.json', fields: { source: 'text', text: '夹具转写正文' } }, noTmp: true },
  })
  add({
    id: 'generic-text-md-out', args: (c) => ['text', 'https://example.com/v', '--format', 'md', '--out', join(c.work, 'out.md')],
    expect: { rc: 0, stdout: 'empty', stderrContains: ['✓ 已写入'], watch: { 'work/out.md': 'created' }, fileContains: { rel: 'work/out.md', text: ['# 夹具通用视频', '夹具转写正文'] }, noTmp: true },
  })
  add({
    id: 'generic-text-upper-json-out', args: (c) => ['text', 'https://example.com/v', '--format', 'JSON', '--out', join(c.work, 'out-upper.json')],
    expect: { rc: 0, stdout: 'empty', fileJson: { rel: 'work/out-upper.json', fields: { source: 'text', text: '夹具转写正文' } } },
  })
  add({
    id: 'generic-text-plain-out-reject', args: (c) => ['text', 'https://example.com/v', '--out', join(c.work, 'out.txt')],
    expect: { rc: 2, stdout: 'empty', stderrMatches: [/--out/, /--format/], watch: { 'work/out.txt': 'absent' } },
  })
  add({
    id: 'generic-text-fail-no-write', setup: (c) => c.write('out.json', SENTINEL), args: (c) => ['text', 'https://example.com/v', '--format', 'json', '--out', join(c.work, 'out.json')],
    env: { C07_FAKE_YTDLP_FAIL: '1' },
    expect: { rc: 1, stderrMatches: [/模拟下载失败/], watch: { 'work/out.json': 'same' }, stdoutKindIn: ['empty', 'jsonFail'] },
  })
  add({
    id: 'generic-asr-json-stdout', args: () => ['asr', 'https://example.com/v', '--format', 'json'],
    expect: { rc: 0, stdout: 'json', jsonFields: { source: 'asr', text: '夹具转写正文' }, stderrContains: ['夹具通用视频'] },
  })
  add({
    id: 'generic-asr-md-stdout', coverage: { cmd: 'asr', route: 'generic', format: 'md', out: 'stdout' },
    args: () => ['asr', 'https://example.com/v', '--format', 'md'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['# 夹具通用视频', '夹具转写正文'] },
  })
  add({
    id: 'generic-asr-json-out', args: (c) => ['asr', 'https://example.com/v', '--format', 'json', '--out', join(c.work, 'asr.json')],
    expect: { rc: 0, stdout: 'empty', stderrContains: ['✓ 已写入'], fileJson: { rel: 'work/asr.json', fields: { source: 'asr', text: '夹具转写正文' } }, noTmp: true },
  })
  add({
    id: 'generic-asr-md-out', args: (c) => ['asr', 'https://example.com/v', '--format', 'md', '--out', join(c.work, 'asr.md')],
    expect: { rc: 0, stdout: 'empty', stderrContains: ['✓ 已写入'], watch: { 'work/asr.md': 'created' }, fileMdTranscript: { rel: 'work/asr.md', title: '夹具通用视频', body: '夹具转写正文', source: 'asr' }, noTmp: true },
  })
  add({
    id: 'generic-asr-plain-out-reject', args: (c) => ['asr', 'https://example.com/v', '--format', 'text', '--out', join(c.work, 'asr.txt')],
    expect: { rc: 2, stdout: 'empty', stderrMatches: [/--out/, /--format/], watch: { 'work/asr.txt': 'absent' } },
  })
  add({
    id: 'generic-asr-fail-no-write', setup: (c) => c.write('asr.json', SENTINEL), args: (c) => ['asr', 'https://example.com/v', '--format', 'json', '--out', join(c.work, 'asr.json')],
    env: { C07_FAKE_YTDLP_FAIL: '1' },
    expect: { rc: 1, stderrMatches: [/模拟下载失败/], watch: { 'work/asr.json': 'same' }, stdoutKindIn: ['empty', 'jsonFail'] },
  })
  add({
    id: 'generic-asr-stub-fail-no-write', setup: (c) => c.write('asr.json', SENTINEL), args: (c) => ['asr', 'https://example.com/v', '--format', 'json', '--out', join(c.work, 'asr.json')],
    env: { C07_ASR_FAIL: '1' },
    expect: { rc: 1, stderrMatches: [/转写/], watch: { 'work/asr.json': 'same' }, stdoutKindIn: ['empty', 'jsonFail'] },
  })
  add({
    id: 'generic-frames-ok', args: (c) => ['frames', 'https://example.com/v', '--step', '1', '--ffmpeg', FFMPEG],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['下载视频', '帧:'], stderrNotContains: ['✗'] },
  })
  add({
    id: 'generic-frames-json-hint', args: (c) => ['frames', 'https://example.com/v', '--step', '1', '--format', 'json', '--ffmpeg', FFMPEG],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['下载视频', '帧:'], stderrMatches: [/--format|成功.*文本/] },
  })
  add({
    id: 'generic-frames-out-reject', args: (c) => ['frames', 'https://example.com/v', '--out', join(c.work, 'outdir'), '--format', 'json'],
    expect: { rc: 2, stdout: 'empty', stderrContains: ['通用 URL 的 frames 不支持 --out'], watch: { 'work/outdir': 'absent' } },
  })
  add({
    id: 'generic-frames-fail', args: () => ['frames', 'https://example.com/v', '--format', 'json'],
    env: { C07_FAKE_YTDLP_FAIL: '1' },
    expect: { rc: 1, stderrMatches: [/模拟下载失败/], stdoutKindIn: ['text', 'empty', 'jsonFail'] },
  })

  // ── B 站固定文本路由：view / asr / peek / search ──
  add({
    id: 'bili-view-ok', args: () => ['view', 'BV1mock00001'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['夹具视频标题', '夹具UP'], stderrNotContains: ['✗'] },
  })
  add({
    id: 'bili-view-format-ok-warns', args: () => ['view', 'BV1mock00001', '--format', 'json'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['夹具视频标题'], stderrMatches: [/成功仍输出纯文本/, /统一失败出口/] },
  })
  add({
    id: 'bili-view-fail-json-out', setup: (c) => c.write('out.json', SENTINEL), args: (c) => ['view', 'not-a-bv', '--format', 'json', '--out', join(c.work, 'out.json')],
    expect: { rc: 1, stdout: 'jsonFail', stderrMatches: [/✗/, /成功仍输出纯文本/, /统一失败出口/, /--out/], watch: { 'work/out.json': 'same' } },
  })
  add({
    id: 'bili-asr-ok', args: () => ['asr', 'BV1mock00001', '--ffmpeg', FFMPEG],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['本地转写', '夹具转写正文'] },
  })
  add({
    id: 'bili-asr-format-out-ignored', setup: (c) => c.write('out.json', SENTINEL), args: (c) => ['asr', 'BV1mock00001', '--format', 'json', '--out', join(c.work, 'out.json'), '--ffmpeg', FFMPEG],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['夹具转写正文'], stderrMatches: [/成功仍输出纯文本/, /统一失败出口/, /--out/], watch: { 'work/out.json': 'same' } },
  })
  add({
    id: 'bili-asr-fail-json-out', setup: (c) => c.write('out.json', SENTINEL), args: (c) => ['asr', 'not-a-bv', '--format', 'json', '--out', join(c.work, 'out.json')],
    expect: { rc: 1, stdout: 'jsonFail', stderrMatches: [/✗/, /成功仍输出纯文本/], watch: { 'work/out.json': 'same' } },
  })
  add({
    id: 'bili-peek-ok', args: () => ['peek', 'BV1mock00001', '--ffmpeg', FFMPEG],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['夹具视频标题', '5 帧'] },
  })
  add({
    id: 'bili-peek-fail-json', args: () => ['peek', 'not-a-bv', '--format', 'json'],
    expect: { rc: 1, stdout: 'jsonFail', stderrMatches: [/✗/, /成功仍输出纯文本/] },
  })
  add({
    id: 'bili-search-ok', args: () => ['search', '夹具'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['搜索「夹具」', '夹具搜索结果'], stderrNotContains: ['✗'] },
  })
  add({
    id: 'bili-search-fail-json', args: () => ['search', '--format', 'json'],
    expect: { rc: 2, stdout: 'jsonFail', stderrMatches: [/成功仍输出纯文本/] },
  })


  // ── C07 R5 覆盖补例：按 OUTPUT_RULES 的现行组合补齐真实成功渲染/去向 ──
  // 覆盖键只登记在真实用例上；检查端从 OUTPUT_RULES 现算全集，不把这张表当值域源。
  const BV = 'BV1mock00001'
  const addCov = (id, cov, spec) => add({ id, coverage: cov, ...spec })
  const biliCov = (cmd, format, out, route = 'bilibili') => ({ cmd, route, format, out })

  // 固定文本路由：login / help / hot / clean
  addCov('login-check-ok', biliCov('login', 'fixed', 'stdout'), {
    args: () => ['login', '--check'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['凭证有效', '夹具账号'] },
  })
  addCov('help-ok', biliCov('help', 'fixed', 'stdout'), {
    args: () => ['help'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['用法:', 'node look.mjs doctor'] },
  })
  addCov('hot-ok', biliCov('hot', 'fixed', 'stdout'), {
    args: () => ['hot'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['综合热门榜', '第二个视频'] },
  })
  addCov('clean-dry-ok', biliCov('clean', 'fixed', 'stdout'), {
    args: () => ['clean', '--dry-run'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['[dry-run]', '预演结束'] },
  })

  // sub：全部成功格式 stdout + 合法 --out 写盘（srt/json/md/txt）
  for (const fmt of ['text', 'srt', 'json', 'md', 'txt']) {
    addCov('sub-' + fmt + '-stdout', biliCov('sub', fmt, 'stdout'), {
      args: () => ['sub', BV, '--format', fmt],
      expect: {
        rc: 0, stdout: fmt === 'json' ? 'json' : 'text',
        stdoutContains: ['夹具字幕第一句'],
        ...(fmt === 'json' ? { jsonFields: { lan: 'zh' } } : {}),
      },
    })
  }
  for (const fmt of ['srt', 'json', 'md', 'txt']) {
    addCov('sub-' + fmt + '-out', biliCov('sub', fmt, 'file'), {
      args: (c) => ['sub', BV, '--format', fmt, '--out', join(c.work, 'sub.' + fmt)],
      expect: {
        rc: 0, stdout: 'empty', watch: { ['work/sub.' + fmt]: 'created' },
        fileContains: { rel: 'work/sub.' + fmt, text: ['夹具字幕第一句'] },
        ...(fmt === 'json' ? { fileJson: { rel: 'work/sub.json', fields: { lan: 'zh' } } } : {}),
        noTmp: true,
      },
    })
  }

  // comments：text/json stdout + json --out
  addCov('comments-text-stdout', biliCov('comments', 'text', 'stdout'), {
    args: () => ['comments', BV],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['好片子', '第二条热评'] },
  })
  addCov('comments-json-stdout', biliCov('comments', 'json', 'stdout'), {
    args: () => ['comments', BV, '--format', 'json'],
    expect: { rc: 0, stdout: 'json', jsonFields: { ok: true, source: 'comments', title: '夹具视频标题' }, stdoutContains: ['好片子'] },
  })
  addCov('comments-json-out', biliCov('comments', 'json', 'file'), {
    args: (c) => ['comments', BV, '--format', 'json', '--out', join(c.work, 'comments.json')],
    expect: { rc: 0, stdout: 'empty', watch: { 'work/comments.json': 'created' }, fileJson: { rel: 'work/comments.json', fields: { ok: true, source: 'comments' } }, fileContains: { rel: 'work/comments.json', text: ['好片子'] }, noTmp: true },
  })

  // danmaku：text/json stdout + json --out
  addCov('danmaku-text-stdout', biliCov('danmaku', 'text', 'stdout'), {
    args: () => ['danmaku', BV],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['夹具弹幕A', '夹具弹幕B'] },
  })
  addCov('danmaku-json-stdout', biliCov('danmaku', 'json', 'stdout'), {
    args: () => ['danmaku', BV, '--format', 'json'],
    expect: { rc: 0, stdout: 'json', jsonFields: { ok: true, source: 'danmaku', bv: BV }, stdoutContains: ['夹具弹幕A'] },
  })
  addCov('danmaku-json-out', biliCov('danmaku', 'json', 'file'), {
    args: (c) => ['danmaku', BV, '--format', 'json', '--out', join(c.work, 'danmaku.json')],
    expect: { rc: 0, stdout: 'empty', watch: { 'work/danmaku.json': 'created' }, fileJson: { rel: 'work/danmaku.json', fields: { ok: true, source: 'danmaku' } }, fileContains: { rel: 'work/danmaku.json', text: ['夹具弹幕A'] }, noTmp: true },
  })

  // asr generic：补 text stdout（json/md 已有）
  addCov('generic-asr-text-stdout', { cmd: 'asr', route: 'generic', format: 'text', out: 'stdout' }, {
    args: () => ['asr', 'https://example.com/v', '--format', 'text'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['夹具转写正文'] },
  })

  // frames bili：text/json stdout + 输出目录写盘
  for (const fmt of ['text', 'json']) {
    addCov('bili-frames-' + fmt + '-stdout', biliCov('frames', fmt, 'stdout'), {
      args: () => ['frames', BV, '--step', '40', '--ffmpeg', FFMPEG, '--format', fmt],
      expect: {
        rc: 0, stdout: fmt === 'json' ? 'json' : 'text',
        ...(fmt === 'json' ? { jsonFields: { ok: true, source: 'frames' } } : { stdoutContains: ['抽帧 ' + BV] }),
        stdoutContains: fmt === 'json' ? ['夹具视频标题'] : ['抽帧 ' + BV],
      },
    })
  }
  for (const fmt of ['text', 'json']) {
    addCov('bili-frames-' + fmt + '-out', { cmd: 'frames', route: 'bilibili', format: fmt, out: 'dir' }, {
      args: (c) => ['frames', BV, '--step', '40', '--format', fmt, '--out', join(c.work, 'frames-out'), '--ffmpeg', FFMPEG],
      expect: {
        rc: 0, stdout: fmt === 'json' ? 'json' : 'text',
        ...(fmt === 'json' ? { jsonFields: { ok: true, source: 'frames' } } : { stdoutContains: ['抽帧 ' + BV] }),
        watch: { 'work/frames-out': 'created-dir' }, dirFiles: { rel: 'work/frames-out', min: 1 },
      },
    })
  }

  // sheet / substrip：text/json stdout + 图片文件 --out
  for (const cmd of ['sheet', 'substrip']) {
    for (const fmt of ['text', 'json']) {
      const base = cmd === 'sheet' ? ['sheet', BV, '--grid', '2x2', '--step', '30'] : ['substrip', BV, '--step', '40']
      addCov(cmd + '-' + fmt + '-stdout', biliCov(cmd, fmt, 'stdout'), {
        args: () => [...base, '--format', fmt, '--ffmpeg', FFMPEG],
        expect: {
          rc: 0, stdout: fmt === 'json' ? 'json' : 'text',
          ...(fmt === 'json' ? { jsonFields: { ok: true, source: cmd } } : { stdoutContains: cmd === 'sheet' ? ['九宫格 ' + BV] : ['字幕带 ' + BV] }),
          ...(fmt === 'json' ? { stdoutContains: ['夹具视频标题'] } : {}),
        },
      })
      addCov(cmd + '-' + fmt + '-out', biliCov(cmd, fmt, 'file'), {
        args: (c) => [...base, '--format', fmt, '--out', join(c.work, cmd + '-' + fmt + '.jpg'), '--ffmpeg', FFMPEG],
        expect: {
          rc: 0, stdout: fmt === 'json' ? 'json' : 'text',
          ...(fmt === 'json' ? { jsonFields: { ok: true, source: cmd }, stdoutContains: ['夹具视频标题'] } : { stdoutContains: [cmd === 'sheet' ? '九宫格 ' + BV : '字幕带 ' + BV] }),
          watch: { ['work/' + cmd + '-' + fmt + '.jpg']: 'created' },
          fileImage: { rel: 'work/' + cmd + '-' + fmt + '.jpg' },
        },
      })
    }
  }

  // ocr：text/json stdout + 数据文件 --out（执行层用既有 OCR/ffmpeg 替身）
  for (const fmt of ['text', 'json']) {
    addCov('ocr-' + fmt + '-stdout', biliCov('ocr', fmt, 'stdout'), {
      hook: true,
      args: () => ['ocr', BV, '--step', '40', '--format', fmt, '--ffmpeg', FFMPEG],
      expect: {
        rc: 0, stdout: fmt === 'json' ? 'json' : 'text',
        stdoutContains: ['第一分P画面文字AAA'],
        ...(fmt === 'json' ? { jsonFields: { ok: true, source: 'ocr' } } : {}),
      },
    })
    addCov('ocr-' + fmt + '-out', biliCov('ocr', fmt, 'file'), {
      hook: true,
      args: (c) => ['ocr', BV, '--step', '40', '--format', fmt, '--out', join(c.work, 'ocr-' + fmt + '.txt'), '--ffmpeg', FFMPEG],
      expect: {
        rc: 0, stdout: fmt === 'json' ? 'json' : 'text',
        stdoutContains: ['第一分P画面文字AAA'],
        watch: { ['work/ocr-' + fmt + '.txt']: 'created' },
        fileContains: { rel: 'work/ocr-' + fmt + '.txt', text: ['第一分P画面文字AAA'] },
        ...(fmt === 'json' ? { fileJson: { rel: 'work/ocr-json.json', fields: { source: 'ocr', text: '第一分P画面文字AAA' } } } : {}),
        noTmp: true,
      },
    })
  }

  // text bili：text/json/md stdout + json/md 写盘
  for (const fmt of ['text', 'json', 'md']) {
    addCov('bili-text-' + fmt + '-stdout', biliCov('text', fmt, 'stdout'), {
      args: () => ['text', BV, '--format', fmt, '--ffmpeg', FFMPEG],
      expect: {
        rc: 0, stdout: fmt === 'json' ? 'json' : 'text',
        stdoutContains: fmt === 'md' ? ['# 夹具视频标题', '夹具字幕第一句'] : ['夹具字幕第一句'],
        ...(fmt === 'json' ? { jsonFields: { source: 'subtitle' } } : {}),
      },
    })
  }
  for (const fmt of ['json', 'md']) {
    addCov('bili-text-' + fmt + '-out', biliCov('text', fmt, 'file'), {
      args: (c) => ['text', BV, '--format', fmt, '--out', join(c.work, 'text.' + fmt), '--ffmpeg', FFMPEG],
      expect: {
        rc: 0, stdout: 'empty', watch: { ['work/text.' + fmt]: 'created' },
        fileContains: { rel: 'work/text.' + fmt, text: fmt === 'md' ? ['# 夹具视频标题', '夹具字幕第一句'] : ['夹具字幕第一句'] },
        ...(fmt === 'json' ? { fileJson: { rel: 'work/text.json', fields: { source: 'subtitle' } } } : {}),
        noTmp: true,
      },
    })
  }

  // text generic：补 text/md stdout（json stdout 已有）
  addCov('generic-text-text-stdout', { cmd: 'text', route: 'generic', format: 'text', out: 'stdout' }, {
    args: () => ['text', 'https://example.com/v', '--format', 'text'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['夹具转写正文'] },
  })
  addCov('generic-text-md-stdout', { cmd: 'text', route: 'generic', format: 'md', out: 'stdout' }, {
    args: () => ['text', 'https://example.com/v', '--format', 'md'],
    expect: { rc: 0, stdout: 'text', stdoutContains: ['# 夹具通用视频', '夹具转写正文'] },
  })

  // local：text/json stdout + json 写盘
  for (const fmt of ['text', 'json']) {
    addCov('local-' + fmt + '-stdout', { cmd: 'local', route: 'local', format: fmt, out: 'stdout' }, {
      args: () => ['local', seedWav, '--format', fmt, '--ffmpeg', FFMPEG],
      expect: {
        rc: 0, stdout: fmt === 'json' ? 'json' : 'text',
        stdoutContains: ['夹具转写正文'],
        ...(fmt === 'json' ? { jsonFields: { source: 'local', text: '夹具转写正文' } } : {}),
      },
    })
  }
  addCov('local-json-out', { cmd: 'local', route: 'local', format: 'json', out: 'file' }, {
    args: (c) => ['local', seedWav, '--format', 'json', '--out', join(c.work, 'local.json'), '--ffmpeg', FFMPEG],
    expect: { rc: 0, stdout: 'empty', watch: { 'work/local.json': 'created' }, fileJson: { rel: 'work/local.json', fields: { source: 'local', text: '夹具转写正文' } }, fileContains: { rel: 'work/local.json', text: ['夹具转写正文'] }, noTmp: true },
  })

  // doctor：text/json stdout（环境夹具齐备）
  for (const fmt of ['text', 'json']) {
    addCov('doctor-' + fmt + '-stdout', biliCov('doctor', fmt, 'stdout'), {
      setup: (c) => mkdirSync(join(c.dir, 'cache', SPECIAL_ROOT_NAME), { recursive: true }),
      args: () => ['doctor', '--format', fmt],
      expect: {
        rc: 0, stdout: fmt === 'json' ? 'json' : 'text',
        ...(fmt === 'json' ? { jsonFields: { ok: true, available: 7, total: 7 } } : { stdoutContains: ['合计 7/7', 'ffmpeg'] }),
      },
    })
  }

  // 给已有成功用例登记规则组合键（仍复用原断言）
  const COVER_BY_ID = {
    'generic-view-ok': ['view', 'generic', 'fixed', 'stdout'],
    'generic-view-format-out-ignored': ['view', 'generic', 'fixed', 'stdout'],
    'generic-text-json-stdout': ['text', 'generic', 'json', 'stdout'],
    'generic-text-json-out': ['text', 'generic', 'json', 'file'],
    'generic-text-md-out': ['text', 'generic', 'md', 'file'],
    'generic-text-upper-json-out': ['text', 'generic', 'json', 'file'],
    'generic-asr-json-stdout': ['asr', 'generic', 'json', 'stdout'],
    'generic-asr-json-out': ['asr', 'generic', 'json', 'file'],
    'generic-asr-md-out': ['asr', 'generic', 'md', 'file'],
    'generic-frames-ok': ['frames', 'generic', 'fixed', 'stdout'],
    'generic-frames-json-hint': ['frames', 'generic', 'fixed', 'stdout'],
    'bili-view-ok': ['view', 'bilibili', 'fixed', 'stdout'],
    'bili-view-format-ok-warns': ['view', 'bilibili', 'fixed', 'stdout'],
    'bili-asr-ok': ['asr', 'bilibili', 'fixed', 'stdout'],
    'bili-asr-format-out-ignored': ['asr', 'bilibili', 'fixed', 'stdout'],
    'bili-peek-ok': ['peek', 'bilibili', 'fixed', 'stdout'],
    'bili-search-ok': ['search', 'bilibili', 'fixed', 'stdout'],
  }
  for (const c of caseDefs) {
    const v = COVER_BY_ID[c.id]
    if (v) c.coverage = { cmd: v[0], route: v[1], format: v[2], out: v[3] }
  }

  for (const c of caseDefs) {
    const sb = makeSandbox(c.id)
    const ctx = {
      ...sb,
      write: (rel, text) => {
        const p = join(sb.work, rel)
        mkdirSync(dirname(p), { recursive: true })
        writeFileSync(p, text, 'utf8')
        return p
      },
    }
    if (c.setup) c.setup(ctx)
    const before = walk(sb.dir)
    const args = c.args(ctx)
    const r = run(args, { env: c.env || {}, cwd: sb.work, hook: c.hook === true })
    const after = walk(sb.dir)
    const checks = []
    const chk = (name, pass, detail) => {
      checks.push({ name, pass: !!pass, detail: String(detail ?? '') })
      if (!pass) failures.push({ id: c.id, name, detail: String(detail ?? '') })
    }
    const ex = c.expect || {}
    if (Array.isArray(ex.rc)) chk('rc', ex.rc.includes(r.rc), `rc=${r.rc} expected one of ${ex.rc.join(',')}`)
    else if (ex.rc !== undefined) chk('rc', r.rc === ex.rc, `rc=${r.rc} expected ${ex.rc}`)
    const j = tryJson(r.out)
    const kind = r.out.trim() === '' ? 'empty' : j ? (j.ok === false ? 'jsonFail' : 'json') : 'text'
    if (ex.stdout) {
      let pass = false
      if (ex.stdout === 'empty') pass = kind === 'empty'
      else if (ex.stdout === 'text') pass = kind === 'text'
      else if (ex.stdout === 'json') pass = kind === 'json'
      else if (ex.stdout === 'jsonFail') pass = kind === 'jsonFail'
      chk('stdout', pass, `kind=${kind} expected=${ex.stdout} len=${r.out.length}`)
    }
    if (ex.stdoutKindIn) chk('stdoutKindIn', ex.stdoutKindIn.includes(kind), `kind=${kind} expected one of ${ex.stdoutKindIn.join(',')}`)
    if (ex.jsonFields) {
      let pass = !!j
      const detail = []
      for (const [k, want] of Object.entries(ex.jsonFields)) {
        if (!j || j[k] !== want) { pass = false; detail.push(`${k}=${JSON.stringify(j?.[k])} want=${JSON.stringify(want)}`) }
      }
      chk('jsonFields', pass, detail.join('; ') || 'ok')
    }
    if (ex.stderrEmpty !== undefined) chk('stderrEmpty', (r.err.trim() === '') === ex.stderrEmpty, `stderrLen=${r.err.length}`)
    for (const s of ex.stdoutContains || []) chk(`stdout~${s}`, r.out.includes(s), `stdout includes check: ${s}`)
    for (const s of ex.stderrContains || []) chk(`stderr~${s}`, r.err.includes(s), `stderr includes check: ${s}`)
    for (const s of ex.stderrNotContains || []) chk(`stderr!~${s}`, !r.err.includes(s), `stderr excludes check: ${s}`)
    for (const re of ex.stderrMatches || []) chk(`stderr~${re}`, re.test(r.err), `stderr regex check: ${re}`)
    const d = diff(before, after)
    for (const [rel, want] of Object.entries(ex.watch || {})) {
      const b = before[rel], a = after[rel]
      let got = 'absent'
      if (b && a) got = b.sha === a.sha ? 'same' : 'changed'
      else if (!b && a) got = a.t === 'dir' ? 'created-dir' : 'created'
      else if (b && !a) got = 'removed'
      chk(`watch:${rel}`, got === want, `got=${got} want=${want}`)
    }
    if (ex.fileJson) {
      const p = join(sb.dir, ex.fileJson.rel)
      let parsed = null
      try { parsed = JSON.parse(readFileSync(p, 'utf8')) } catch {}
      let pass = !!parsed
      let detail = parsed ? 'parsed' : 'not parseable'
      for (const [k, want] of Object.entries(ex.fileJson.fields || {})) {
        if (!parsed || parsed[k] !== want) { pass = false; detail += `; ${k} mismatch` }
      }
      chk('fileJson', pass, detail)
    }
    if (ex.fileContains) {
      const p = join(sb.dir, ex.fileContains.rel)
      let text = ''
      try { text = readFileSync(p, 'utf8') } catch {}
      for (const s of ex.fileContains.text || []) chk(`file~${s}`, text.includes(s), `file contains: ${s}`)
    }
    if (ex.fileMdTranscript) {
      const p = join(sb.dir, ex.fileMdTranscript.rel)
      let text = ''
      try { text = readFileSync(p, 'utf8') } catch {}
      const problems = transcriptMdProblems(text, ex.fileMdTranscript)
      chk('fileMdTranscript', problems.length === 0, problems.join('; ') || 'ok')
    }
    if (ex.noTmp) {
      const leftovers = Object.keys(after).filter((k) => k.startsWith('work/') && /\.tmp$/.test(k))
      chk('noTmp', leftovers.length === 0, `tmp leftovers=${JSON.stringify(leftovers)}`)
    }
    if (ex.fileImage) {
      const p = join(sb.dir, ex.fileImage.rel)
      let pass = false, detail = 'missing'
      try {
        const b = readFileSync(p)
        const jpg = b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
        const png = b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
        const webp = b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'
        const bmp = b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d
        pass = b.length > 0 && (jpg || png || webp || bmp)
        detail = `bytes=${b.length} magic=${pass ? 'image' : 'unknown'}`
      } catch { /* detail stays missing */ }
      chk('imageFile', pass, detail)
    }
    if (ex.dirFiles) {
      const p = join(sb.dir, ex.dirFiles.rel)
      let pass = false, detail = 'missing'
      try {
        const names = readdirSync(p).filter((n) => /\.(jpe?g|png|webp|bmp)$/i.test(n))
        pass = names.length >= (ex.dirFiles.min || 1)
        detail = `images=${names.length}`
      } catch { /* detail stays missing */ }
      chk('dirFiles', pass, detail)
    }
    let covRec = null
    if (c.coverage) {
      const cv = c.coverage
      const passed = new Set(checks.filter((x) => x.pass).map((x) => x.name))
      const rcOk = passed.has('rc') && r.rc === 0
      let body = false, dest = false
      if (cv.out === 'stdout') {
        body = passed.has('jsonFields') || [...passed].some((n) => n.startsWith('stdout~'))
        dest = passed.has('stdout') && r.out.trim() !== ''
      } else if (cv.out === 'file') {
        body = ['fileJson', 'fileMdTranscript', 'fileContains', 'imageFile'].some((n) => passed.has(n)) || [...passed].some((n) => n.startsWith('file~'))
        dest = ['fileJson', 'fileMdTranscript', 'imageFile'].some((n) => passed.has(n)) || [...passed].some((n) => n.startsWith('watch:') || n.startsWith('file~'))
        dest = dest && passed.has('stdout')
        // 数据文件（file-data 且声明了 --out 配对）必须把正文送文件、stdout 为空；
        // 画面命令的 --out 是产物，stdout 仍可渲染（Astra 2116 裁定：独立于 stdout 格式）。
        const rule = OUTPUT_RULES[cv.cmd]?.[cv.route]
        if (rule?.out?.kind === 'file-data' && rule?.out?.pair !== null) dest = dest && r.out.trim() === ''
      } else if (cv.out === 'dir') {
        body = passed.has('jsonFields') || [...passed].some((n) => n.startsWith('stdout~'))
        dest = passed.has('dirFiles') && [...passed].some((n) => n.startsWith('watch:'))
      }
      const key = `${cv.cmd}/${cv.route}/${cv.format}/${cv.out}`
      covRec = { ...cv, key, rcOk, body, dest, ok: rcOk && body && dest }
      coverage.push(covRec)
    }
    cases.push({
      id: c.id, rc: r.rc, ms: r.ms,
      stdoutKind: kind,
      stdoutHead: r.out.slice(0, 500),
      stderrHead: r.err.slice(0, 800),
      added: d.added, modified: d.modified,
      checks, coverage: covRec,
    })
  }
}

try {
  await main()
} catch (e) {
  failures.push({ id: 'probe', name: 'exception', detail: String(e?.stack || e) })
} finally {
  if (mock) await mock.close()
  rmSync(tmp, { recursive: true, force: true })
}
const required = requiredCoverage(OUTPUT_RULES)
const covered = new Set(coverage.filter((c) => c.ok).map((c) => c.key))
const missing = required.filter((k) => !covered.has(k))
const extra = [...covered].filter((k) => !required.includes(k))
for (const k of missing) failures.push({ id: 'coverage', name: 'missing', detail: missingDetail(k, coverage) })
const coverageSummary = { required: required.length, covered: covered.size, missing, extra }
const ok = failures.length === 0
console.log(JSON.stringify({ ok, total: cases.length, cases, coverage, coverageSummary, failures }))
process.exit(ok ? 0 : 1)
