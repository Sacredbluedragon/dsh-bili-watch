// C554：把 cmdLocal 的 ASR 转写段抠出来真跑，验「最多等 N 分钟」文案与实际超时读同一份配置。
//   判据只采信两处真值：文案是 track() 实收到的那一行字符串；超时是 transcribeLocal 第三个实参的
//   timeoutMs。夹具不自己复刻 Math.round 算法、不采信源码里的数字字面量。
//   三种配置值（默认 / 1800 / 300）与一次文案回退写死都在这里真跑取证，由判据侧断言。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { TUNING_DEFS } from '../../lib/tuning.mjs'

const SRC = fileURLToPath(new URL('../../lib/local-media.mjs', import.meta.url))
const source = readFileSync(SRC, 'utf8')
const lines = source.split('\n')

// 只从 cmdLocal 的函数体里取这一段，避免全文搜「转写: 开始」误命中别的入口。
const start = lines.findIndex((l) => /^export async function cmdLocal\(/.test(l))
const end = lines.findIndex((l, i) => i > start && /^}/.test(l))
if (start < 0 || end < 0) throw new Error('找不到 cmdLocal 函数边界')

/**
 * 抽取 ASR 转写段（从 `if (!asrReady())` 到 `// ②` 之前）并在隔离 sandbox 真跑。
 * asrReady=true 才会走到文案与超时那两行；track 收集文案，transcribeLocal 收集实参。
 */
function runSegment(srcLines, seconds) {
  const a = srcLines.findIndex((l, i) => i >= start && i < end && /if \(!asrR\.ok\) \{/.test(l))
  const b = srcLines.findIndex((l, i) => i > a && i < end && /^\s*\/\/ ②/.test(l))
  if (a < 0 || b < 0) throw new Error('找不到 ASR 转写段边界')
  const segment = srcLines.slice(a, b).join('\n')
  const tracks = []
  let timeoutMs = null
  const S = {
    // 文案与超时都必须读这个注入值；写死数字就不会跟着变。
    tuning: () => ({ asrTimeoutSec: seconds, cmdTimeoutSec: 180 }),
    track: (s) => tracks.push(String(s)),
    join: (...p) => p.join('/'),
    cacheDir: () => '/fake-cache',
    mkdirSync: () => {},
    process: { pid: 42 },
    findFfmpeg: () => '/fake-ffmpeg',
    ffExec: () => {},
    existsSync: () => true,
    rmSync: () => {},
    transcribeLocal: (...args) => { timeoutMs = args[3]?.timeoutMs ?? null; return { ok: true, text: '', chars: 0 } },
    localSourceVersion: () => ({ srcSize: 1, srcMtimeMs: 1 }),
    sameLocalSource: (a, b) => Boolean(a && b && a.srcSize === b.srcSize && a.srcMtimeMs === b.srcMtimeMs),
    out: {},
  }
  // 段里用到的名字都由 new Function 形参注入，函数体只留产品源码那一段，不另写一份实现。
  // transcribeLocal 是 async 调用，包一层 async 函数真跑整段。
  const run = new Function(
    'rt', 'asrR', 'join', 'cacheDir', 'mkdirSync', 'pid', 'tag',
    'abs', 'opts', 'ffExec', 'existsSync', 'rmSync', 'transcribeLocal', 'unitDirForTag',
    'localSourceVersion', 'sameLocalSource', 'out', 'messageOf',
    `return async function () {\n${segment}\n}`,
  )(
    {tuning:S.tuning,track:S.track,findFfmpeg:S.findFfmpeg,readyStageText:{}}, { ok: true }, S.join, S.cacheDir, S.mkdirSync, ()=>42, 'test-tag',
    '/fake/input.mp4', { ffmpeg: null }, S.ffExec, S.existsSync, S.rmSync, S.transcribeLocal,
    () => '/fake-cache/local-test-tag', S.localSourceVersion, S.sameLocalSource, S.out, String,
  )
  return run().then(() => ({ tracks, timeoutMs, err: tracks.find((s) => s.includes('转写: fail')) || null })).catch((e) => ({ tracks, timeoutMs, err: String(e?.message || e) }))
}

const out = { def: TUNING_DEFS.asrTimeoutSec.def, cases: [] }
try {
  for (const sec of [out.def, 1800, 300]) {
    const r = await runSegment(lines, sec)
    out.cases.push({ sec, startLine: r.tracks.find((s) => s.includes('转写: 开始')) ?? '', timeoutMs: r.timeoutMs, err: r.err || '' })
  }
  // 真扰动：只把文案那一行改回写死数字，超时那行不动；仍注入 1800 秒。
  const hardIdx = lines.findIndex((l, i) => i >= start && i < end && /track\([`'"]\[track\] 转写: 开始/.test(l))
  if (hardIdx < 0) throw new Error('找不到转写开始文案的真赋值行')
  const mutated = lines.slice()
  mutated[hardIdx] = "    rt.track('[track] 转写: 开始（faster-whisper，最多等 4 分钟）…')"
  const r = await runSegment(mutated, 1800)
  out.perturb = { sec: 1800, startLine: r.tracks.find((s) => s.includes('转写: 开始')) ?? '', timeoutMs: r.timeoutMs, err: r.err || '' }
} catch (e) {
  out.err = String(e?.stack || e)
}
console.log('C554_JSON=' + JSON.stringify(out))
