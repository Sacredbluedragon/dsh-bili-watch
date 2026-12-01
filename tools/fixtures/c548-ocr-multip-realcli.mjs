// C548（E04-02 二次返修）：默认输出目录下 OCR 产物 P1/P2 并存不覆盖——真 CLI 取证。
//   与 C547（VM 抠 printText）互补：这里起真 `node tools/look.mjs ocr --p N` 子进程，
//   printText / cmdOcr / textOutPath / textJsonPayload 全是产品真代码，只在测试侧用
//   module loader 拦 lib/exec.mjs 的 runSpawn/runExecFileSync，让 ffmpeg/OCR 进程受控返回，
//   其余（B站接口、缓存、配置）都用临时目录里的真实现 + 产品自带 bili-mock-preload。
//   BV 号固定 BV+10 字符，与 c548-mock-server.mjs 的 VIEW.bvid 一致。
//   目的：C547 的 textOut 为空串，走不到「配了 defaultOut 时 cmdOcr 的文件名」分支——
//   本判据专打那条分支：旧写法 `${bv}-ocr.txt` 会让 P2 覆盖 P1。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Worker } from 'node:worker_threads'

const HERE = dirname(fileURLToPath(import.meta.url))
const TREE = join(HERE, '..', '..')
const LOOK = join(TREE, 'tools', 'look.mjs')
const PRELOAD = pathToFileURL(join(TREE, 'tools', 'fixtures', 'bili-mock-preload.mjs')).href
const HOOK = pathToFileURL(join(TREE, 'tools', 'fixtures', 'c548-exec-hook.mjs')).href
const WORKER = new URL('./c548-mock-server.mjs', import.meta.url)

const tmp = mkdtempSync(join(tmpdir(), 'c548-'))
const home = join(tmp, 'home')
const deps = join(tmp, 'deps')
const cache = join(tmp, 'cache')
const outDir = join(tmp, 'out')
for (const d of [home, deps, cache, outDir]) mkdirSync(d, { recursive: true })
// 配 defaultOut：走 lib/default-out.mjs 的 dir 分支（不是 --out，也不是 cacheDir/sheets）
writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ defaultOut: outDir }) + '\n', 'utf8')
// ocrReady() 用 existsSync 查 OCR_PY / OCR_SCRIPT，exec-hook 拦不到——造一个空壳
// python.exe 让存在性检查通过；进程本身被 exec-hook 的 runSpawn 拦掉，不会真执行。
const fakePy = join(deps, '.venv-ocr', 'Scripts', 'python.exe')
mkdirSync(dirname(fakePy), { recursive: true })
writeFileSync(fakePy, '')

const worker = new Worker(WORKER)
const { port, bv } = await new Promise((resolve, reject) => {
  worker.once('message', resolve)
  worker.once('error', reject)
})

function run(p, extra = []) {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME', 'BILI_WATCH_FFMPEG', 'BILI_WATCH_OUT']) delete env[k]
  Object.assign(env, {
    BW_MOCK_PORT: String(port), DSH_HOME: home,
    BILI_WATCH_DEPS: deps, BILI_WATCH_CACHE: cache,
  })
  const args = ['ocr', bv, '--p', String(p), ...extra]
  const r = spawnSync(process.execPath, ['--import', PRELOAD, '--import', HOOK, LOOK, ...args], {
    cwd: TREE, env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  })
  return { args: args.join(' '), status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

function snapshot() {
  const files = {}
  for (const f of readdirSync(outDir).sort()) {
    const full = join(outDir, f)
    if (statSync(full).isFile()) files[f] = readFileSync(full, 'utf8')
  }
  return files
}

const result = { bv, outDir, run1: null, afterP1: null, run2: null, afterP2: null, runOut1: null, runOut2: null, afterOut: null }
try {
  result.run1 = run(1)
  result.afterP1 = snapshot()
  result.run2 = run(2)
  result.afterP2 = snapshot()
  // 显式 --out 回归：两 P 各写各的名字，不被加 -p2
  const explicitDir = join(tmp, 'explicit')
  mkdirSync(explicitDir, { recursive: true })
  result.runOut1 = run(1, ['--out', join(explicitDir, 'same-name.txt')])
  result.runOut2 = run(2, ['--out', join(explicitDir, 'same-name.txt')])
  result.afterOut = {}
  for (const f of readdirSync(explicitDir).sort()) result.afterOut[f] = readFileSync(join(explicitDir, f), 'utf8')
} finally {
  await worker.terminate()
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}
console.log(JSON.stringify(result, null, 2))
