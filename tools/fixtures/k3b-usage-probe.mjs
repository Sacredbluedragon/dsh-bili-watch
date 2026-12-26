// K3 B 专用隔离夹具（G07：B04-F03 / B06-F03 / A06-F01 / B07-F03 / C05-F02 / D-O36 / B10-F04 + D-O37 文档口径）
// 只离线验证：comments 空态（真跑 look.mjs + 本地 mock）、--pick 数字优先、--at 取整/去重/越界、
// fetch-deps 来源标签与 dry-run 无写盘、look 启动调参坏值提示（C07-F04 的 B 侧接线）。
// 运行：node tools/fixtures/k3b-usage-probe.mjs（stdout 输出 JSON；不联网、不碰真实缓存/真实配置）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const LOOK = path.join(ROOT, 'tools', 'look.mjs')
const PRELOAD = pathToFileURL(path.join(HERE, 'bili-mock-preload.mjs')).href
const WORKER = new URL('./k3b-comments-mock-worker.mjs', import.meta.url)
const NODE = process.execPath
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'k3b-fixture-'))
const out = { cases: {} }

function must(cond, msg) { if (!cond) throw new Error(msg) }
function run(cmd, args, env = {}, timeout = 60000) {
  return spawnSync(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 })
}
function startMock(scenario) {
  return new Promise((resolve, reject) => {
    const w = new Worker(WORKER, { workerData: { scenario } })
    const timer = setTimeout(() => { try { w.terminate() } catch {}; reject(new Error(`mock worker 启动超时：${scenario}`)) }, 10000)
    w.once('message', (m) => { clearTimeout(timer); resolve({ w, port: m.port }) })
    w.once('error', (e) => { clearTimeout(timer); reject(e) })
  })
}
function baseEnv(home) {
  const deps = path.join(home, 'bili-watch', 'deps')
  fs.mkdirSync(deps, { recursive: true })
  if (!fs.existsSync(path.join(deps, 'deps-config.json'))) fs.writeFileSync(path.join(deps, 'deps-config.json'), '{}')
  return { DSH_HOME: home, BILI_WATCH_DEPS: deps, BILI_WATCH_CACHE: path.join(home, 'cache'), BILI_WATCH_PROJ: path.join(home, 'proj') }
}
function runLook(args, env, port) {
  return run(NODE, ['--import', PRELOAD, LOOK, ...args], { ...env, ...(port ? { BW_MOCK_PORT: String(port) } : {}) })
}

try {
  // ── 1) comments 空态（真跑 look.mjs + 本地 mock）────────────────────────
  const comments = {}
  for (const scenario of ['empty0', 'emptyButTotal', 'topNoSubs', 'topWithSubs', 'fail']) {
    const home = path.join(tmpRoot, `c-${scenario}`)
    const env = baseEnv(home)
    const { w, port } = await startMock(scenario)
    try {
      const text = runLook(['comments', 'BV1mock00001', '3'], env, port)
      const json = runLook(['comments', 'BV1mock00001', '3', '--format', 'json'], env, port)
      let payload = null
      try { payload = JSON.parse(json.stdout) } catch {}
      const rec = {
        textRc: text.status, textOut: text.stdout, textErr: text.stderr,
        jsonRc: json.status, jsonErr: json.stderr,
        jsonOk: payload?.ok, count: payload?.count, items: payload?.items?.length,
        total: payload?.total, shown: payload?.shown, repliesTotal: payload?.repliesTotal,
        replies: payload?.replies?.length, note: payload?.note || '', truncated: payload?.truncated,
      }
      if (scenario === 'empty0') {
        must(text.status === 0, `empty0 text rc=${text.status} stderr=${text.stderr}`)
        must(text.stdout.includes('（空：该视频没有评论）'), `empty0 缺少空评论提示：${text.stdout.slice(0, 300)}`)
        must(json.status === 0 && payload?.ok === true && payload.count === 0 && Array.isArray(payload.items) && payload.items.length === 0, `empty0 JSON 空态不对：${json.stdout.slice(0, 300)}`)
        must(payload.total === 0 && payload.shown === 0 && payload.repliesTotal === 0 && Array.isArray(payload.replies) && payload.replies.length === 0 && payload.truncated === false, `empty0 JSON 计数不对：${JSON.stringify(payload)}`)
        const outPath = path.join(tmpRoot, 'empty0.json')
        const outRun = runLook(['comments', 'BV1mock00001', '3', '--format', 'json', '--out', outPath], env, port)
        must(outRun.status === 0 && outRun.stdout === '' && fs.existsSync(outPath), `empty0 JSON --out 未落盘：rc=${outRun.status} out=${outRun.stdout.slice(0, 200)} err=${outRun.stderr}`)
        must(fs.readFileSync(outPath, 'utf8').trim() === JSON.stringify(payload, null, 2), 'empty0 JSON --out 内容与 stdout 不一致')
        rec.outWritten = true
      } else if (scenario === 'emptyButTotal') {
        must(text.status === 0, `emptyButTotal text rc=${text.status} stderr=${text.stderr}`)
        must(text.stdout.includes('（空：上游显示有 3 条评论，但本次没有取到可显示的评论）'), `emptyButTotal 缺少上游有条数提示：${text.stdout.slice(0, 400)}`)
        must(!text.stdout.includes('（空：该视频没有评论）'), 'emptyButTotal 不应说成该视频没有评论')
        must(json.status === 0 && payload?.ok === true && payload.count === 0 && payload.total === 3 && payload.shown === 0 && payload.truncated === true, `emptyButTotal JSON 不对：${json.stdout.slice(0, 400)}`)
        must(String(payload.note).includes('3 条中的 0 条'), `emptyButTotal note 未说明降级：${payload.note}`)
      } else if (scenario === 'topNoSubs') {
        must(text.status === 0 && text.stdout.includes('顶层有楼中楼但本次为空'), `topNoSubs 顶层评论未显示：${text.stdout.slice(0, 300)}`)
        must(!text.stdout.includes('（空：'), 'topNoSubs 有顶层评论时不应出现空态')
        must(json.status === 0 && payload?.ok === true && payload.count === 1 && payload.repliesTotal === 0 && Array.isArray(payload.replies) && payload.replies.length === 0, `topNoSubs JSON 不对：${json.stdout.slice(0, 300)}`)
      } else if (scenario === 'topWithSubs') {
        must(text.status === 0 && text.stdout.includes('└ U2: 子回复一条'), `topWithSubs 楼中楼未显示：${text.stdout.slice(0, 400)}`)
        must(!text.stdout.includes('（空：'), 'topWithSubs 不应出现空态')
        must(json.status === 0 && payload?.ok === true && payload.count === 1 && payload.repliesTotal === 1 && payload.replies?.length === 1 && payload.replies[0].items?.length === 1, `topWithSubs JSON 不对：${json.stdout.slice(0, 400)}`)
      } else if (scenario === 'fail') {
        must(text.status === 1, `fail text 应 rc=1，实得 ${text.status}`)
        must(text.stderr.includes('✗ reply/main code=-1 mock reply failure'), `fail 缺少失败原因：${text.stderr}`)
        must(!text.stdout.includes('（空：'), 'fail 不应伪装成空评论成功')
        must(json.status === 1 && json.stdout.trim() === '' && json.stderr.includes('✗ reply/main code=-1 mock reply failure'), `fail JSON 应 rc=1 且无成功正文：rc=${json.status} out=${json.stdout.slice(0, 200)} err=${json.stderr}`)
      }
      comments[scenario] = rec
    } finally {
      try { await w.terminate() } catch {}
    }
  }
  out.cases.comments = comments

  // ── 2) --pick 数字优先于同名文件（纯函数 + CLI 真跑）────────────────────
  const src1 = path.join(tmpRoot, 'pick-src1')
  fs.mkdirSync(src1, { recursive: true })
  const files1 = ['f1.jpg', 'f2.jpg', 'f3.jpg']
  files1.forEach((n, i) => fs.writeFileSync(path.join(src1, n), `IMG-${i}`))
  const hashes1 = files1.map((n) => crypto.createHash('sha256').update(fs.readFileSync(path.join(src1, n))).digest('hex'))
  const result1 = path.join(tmpRoot, 'pick-result1.json')
  fs.writeFileSync(result1, JSON.stringify({ dir: src1, files: files1, fileHashes: hashes1 }))
  const pickHome1 = path.join(tmpRoot, 'pick-home1')
  const pickEnv1 = baseEnv(pickHome1)
  const out1 = path.join(tmpRoot, 'pick-out1')
  const r1 = run(NODE, [path.join(ROOT, 'tools', 'save-frames.mjs'), '--result', result1, '--pick', '0,2', '--to', out1], pickEnv1)
  must(r1.status === 0 && fs.existsSync(path.join(out1, 'f1.jpg')) && fs.existsSync(path.join(out1, 'f3.jpg')) && !fs.existsSync(path.join(out1, 'f2.jpg')), `pick 0,2 CLI 结果不对：rc=${r1.status} out=${r1.stdout} err=${r1.stderr}`)

  const src2 = path.join(tmpRoot, 'pick-src2')
  fs.mkdirSync(src2, { recursive: true })
  fs.writeFileSync(path.join(src2, '2'), 'FILE-NAMED-2')
  fs.writeFileSync(path.join(src2, 'x.jpg'), 'X')
  const files2 = ['2', 'x.jpg']
  const hashes2 = files2.map((n) => crypto.createHash('sha256').update(fs.readFileSync(path.join(src2, n))).digest('hex'))
  const result2 = path.join(tmpRoot, 'pick-result2.json')
  fs.writeFileSync(result2, JSON.stringify({ dir: src2, files: files2, fileHashes: hashes2 }))
  const out2 = path.join(tmpRoot, 'pick-out2')
  const r2 = run(NODE, [path.join(ROOT, 'tools', 'save-frames.mjs'), '--result', result2, '--pick', '2', '--to', out2], pickEnv1)
  must(r2.status === 1 && r2.stderr.includes('无效的文件选择（不在本次结果里）：2') && !fs.existsSync(out2), `pick "2" 应按越界序号拒绝（不能按同名文件）：rc=${r2.status} out=${r2.stdout} err=${r2.stderr}`)
  const out3 = path.join(tmpRoot, 'pick-out3')
  const r3 = run(NODE, [path.join(ROOT, 'tools', 'save-frames.mjs'), '--result', result2, '--pick', '0', '--to', out3], pickEnv1)
  must(r3.status === 0 && fs.existsSync(path.join(out3, '2')) && fs.readFileSync(path.join(out3, '2'), 'utf8') === 'FILE-NAMED-2', `pick "0" 应保存序号 0 的名为 2 的文件：rc=${r3.status} out=${r3.stdout} err=${r3.stderr}`)
  const out4 = path.join(tmpRoot, 'pick-out4')
  const r4 = run(NODE, [path.join(ROOT, 'tools', 'save-frames.mjs'), '--result', result2, '--pick', 'x.jpg', '--to', out4], pickEnv1)
  must(r4.status === 0 && fs.existsSync(path.join(out4, 'x.jpg')), `pick 文件名 x.jpg 应成功：rc=${r4.status} out=${r4.stdout} err=${r4.stderr}`)
  out.cases.pick = { indexList: true, numericOutOfRangeRejected: true, numericIndexSavedNamedFile: true, basenameSaved: true }

  // ── 3) --at 取整/去重/越界（lib/media.mjs 纯函数）──────────────────────
  const media = await import(pathToFileURL(path.join(ROOT, 'lib', 'media.mjs')).href)
  const at = {}
  at.roundDown = media.parseAtTimes('750.4', 936, 5)
  at.roundUp = media.parseAtTimes('750.5', 936, 5)
  at.dedupe = media.parseAtTimes('750.4,750.3', 936, 5)
  const warn = []
  at.partial = media.parseAtTimes('1798.4,1799.6', 1800, 5, (m) => warn.push(m))
  at.partialWarn = warn
  let allOutErr = ''
  try { media.parseAtTimes('1799.6', 1800, 5) } catch (e) { allOutErr = e.message }
  at.allOutError = allOutErr
  at.range = media.parseAtTimes('12:30-13:10', 1800, 5)
  must(JSON.stringify(at.roundDown) === '[750]' && JSON.stringify(at.roundUp) === '[751]', `--at 四舍五入不对：${JSON.stringify(at)}`)
  must(JSON.stringify(at.dedupe) === '[750]', `--at 取整后去重不对：${JSON.stringify(at.dedupe)}`)
  must(JSON.stringify(at.partial) === '[1798]' && at.partialWarn.length === 1 && at.partialWarn[0].includes('仅抽取范围内的时刻'), `--at 部分越界不对：${JSON.stringify(at)}`)
  must(allOutErr.includes('请指定早于片尾的时刻'), `--at 全部越界应报错：${allOutErr}`)
  must(at.range.length === 9 && at.range[0] === 750 && at.range[8] === 790, `--at 区间点数不对：${JSON.stringify(at.range)}`)
  out.cases.at = at

  // ── 4) fetch-deps 来源标签与 dry-run 不建目录（D-O36 / D-O37）──────────
  const fd = {}
  const fdHome = path.join(tmpRoot, 'fd-home')
  const fdEnv = { DSH_HOME: fdHome, BILI_WATCH_CACHE: path.join(fdHome, 'cache') }
  const localDeps = path.join(ROOT, 'deps')
  const nonexist = path.join(tmpRoot, 'fd-nonexistent')
  const rFallback = run(NODE, [path.join(ROOT, 'scripts', 'fetch-deps.mjs'), 'where'], { ...fdEnv, BILI_WATCH_DEPS: nonexist })
  must(rFallback.status === 0 && path.resolve(rFallback.stdout.trim()) === path.resolve(localDeps), `fetch-deps where 回落路径不对：rc=${rFallback.status} out=${rFallback.stdout} err=${rFallback.stderr}`)
  must(rFallback.stderr.includes('来源：包内'), `fetch-deps 回落来源标签仍误报 env：${rFallback.stderr}`)
  must(!fs.existsSync(nonexist), 'fetch-deps where 不应创建 BILI_WATCH_DEPS 指向的目录')
  fd.fallbackLabel = rFallback.stderr.trim()
  const custom = path.join(tmpRoot, 'fd-custom')
  fs.mkdirSync(custom, { recursive: true })
  const rCustom = run(NODE, [path.join(ROOT, 'scripts', 'fetch-deps.mjs'), 'where'], { ...fdEnv, BILI_WATCH_DEPS: custom })
  must(rCustom.status === 0 && path.resolve(rCustom.stdout.trim()) === path.resolve(custom) && rCustom.stderr.includes('来源：BILI_WATCH_DEPS'), `fetch-deps 显式 env 标签不对：rc=${rCustom.status} out=${rCustom.stdout} err=${rCustom.stderr}`)
  fd.envLabel = rCustom.stderr.trim()
  const dryHome = path.join(tmpRoot, 'fd-dry-home')
  const dryPref = path.join(dryHome, 'bili-watch', 'deps')
  const rDry = run(NODE, [path.join(ROOT, 'scripts', 'fetch-deps.mjs'), 'ytdlp', '--dry-run'], { DSH_HOME: dryHome, BILI_WATCH_CACHE: path.join(dryHome, 'cache') }, 90000)
  must(rDry.status === 0 && rDry.stdout.includes('[dry-run] 只打印命令和探测结果：不建目录、不下载、不安装、不写日志/回执/配置。'), `fetch-deps dry-run 文案/退出不对：rc=${rDry.status} out=${rDry.stdout.slice(0, 400)} err=${rDry.stderr.slice(0, 400)}`)
  must(!fs.existsSync(dryPref), `fetch-deps dry-run 创建了 deps 目录：${dryPref}`)
  must(!fs.existsSync(path.join(dryHome, '.fetch-deps.lock')), 'fetch-deps dry-run 写了锁')
  fd.dryRunNoWrite = true
  fd.dryRunNote = 'dry-run 未创建 deps 目录/锁；文案已说明只读探测'
  out.cases.fetchDeps = fd

  // ── 5) look 启动时调参坏值提示（C07-F04 B 侧接线）──────────────────────
  const tuneHome = path.join(tmpRoot, 'tune-home')
  const tuneEnv = baseEnv(tuneHome)
  const tuneFile = path.join(tuneEnv.BILI_WATCH_DEPS, 'deps-config.json')
  const badCfg = JSON.stringify({ maxFrames: 'abc', asrDevice: 'gpu', toolHead: 10 })
  fs.writeFileSync(tuneFile, badCfg)
  const rBad = runLook(['--help'], tuneEnv)
  must(rBad.status === 0, `look --help 坏配置应仍可启动：rc=${rBad.status} err=${rBad.stderr}`)
  must(rBad.stderr.includes('调参项 maxFrames 配置无效') && rBad.stderr.includes('调参项 asrDevice 配置无效') && rBad.stderr.includes('调参项 toolHead 配置无效'), `look 坏值提示缺少项名：${rBad.stderr}`)
  must(rBad.stderr.includes('已回退默认值') && rBad.stderr.includes('未替你改写配置'), `look 坏值提示缺少默认/不改写说明：${rBad.stderr}`)
  must(!rBad.stdout.includes('调参项'), 'look 坏值提示污染了 stdout')
  must(fs.readFileSync(tuneFile, 'utf8') === badCfg, 'look 启动提示时改写了 deps-config.json')
  fs.writeFileSync(tuneFile, '{}')
  const rGood = runLook(['--help'], tuneEnv)
  must(rGood.status === 0 && !rGood.stderr.includes('调参项'), `look 合法配置不应出现坏值提示：${rGood.stderr}`)
  out.cases.tuningFallback = { warned: true, items: ['maxFrames', 'asrDevice', 'toolHead'], stdoutClean: true, configUntouched: true, validSilent: true }

  out.ok = true
  process.stdout.write(JSON.stringify(out) + '\n')
} catch (e) {
  process.stderr.write(`K3B_FAIL: ${e?.stack || e}\n`)
  process.exitCode = 1
} finally {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
}
