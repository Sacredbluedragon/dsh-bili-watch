/**
 * C602 取证夹具：成图默认落点收归 BV 工作单元 + tmp 进单元 + 锁/tmp 分离 + 显式 out 不受影响。
 * 真 import 产品纯函数 + 真跑 CLI（sheet --dry-run 离线验落点），主断言靠行为产物，不断源码字面量。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const CLIO = join(ROOT, 'tools', 'cli-io.mjs')
const { spawnSync } = await import('node:child_process')
const WU = await import(pathToFileURL(join(ROOT, 'lib', 'work-unit.mjs')).href)
const DO = await import(pathToFileURL(join(ROOT, 'lib', 'default-out.mjs')).href)

const out = {}
try {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c602-'))
  const cache = join(tmp, SPECIAL_ROOT_NAME)
  const deps = join(tmp, 'deps')
  mkdirSync(deps, { recursive: true })
  const BV = 'BV19dJQ6sE9F'
  const FILE = `${BV}-p1-3x3.jpg`
  const env = { ...process.env, BILI_WATCH_CACHE: cache, BILI_WATCH_DEPS: deps, DSH_HOME: join(tmp, 'home') }
  delete env.BILI_WATCH_OUT

  const outPathOf = (s) => {
    const m = /→ 输出 (.+?)(?:；|\r?\n|$)/.exec(String(s || ''))
    return m ? m[1].trim().replace(/\\/g, '/') : ''
  }
  const runSheet = (extra = []) => spawnSync(process.execPath,
    [LOOK, 'sheet', BV, '--dry-run', '--dur', '60', '--grid', '3x3', ...extra],
    { cwd: ROOT, env, encoding: 'utf8', timeout: 30000 })

  // ① 默认落 <cache>/<BV>/sheets/<file>
  const rDef = runSheet()
  out.defaultSheetPath = outPathOf(rDef.stdout)
  out.expectedDefault = join(cache, BV, 'sheets', FILE).replace(/\\/g, '/')
  out.defaultOk = out.defaultSheetPath === out.expectedDefault && !out.defaultSheetPath.includes(`${SPECIAL_ROOT_NAME}/sheets/`)

  // ② 纯函数：不传 unitDir 仍走老公式（API 层零回归），传 unitDir 落单元、显式 out 优先
  out.pure = {
    plain: DO.pictureOutPath({ cfg: {}, env: {}, cacheDir: cache, filename: FILE }).replace(/\\/g, '/'),
    legacy: join(cache, 'sheets', FILE).replace(/\\/g, '/'),
    unit: DO.pictureOutPath({ cfg: {}, env: {}, cacheDir: cache, unitDir: join(cache, BV), filename: FILE }).replace(/\\/g, '/'),
    cfg: DO.pictureOutPath({ cfg: { defaultOut: join(tmp, 'cfgout') }, env: {}, cacheDir: cache, unitDir: join(cache, BV), filename: FILE }).replace(/\\/g, '/'),
    explicit: DO.pictureOutPath({ cfg: {}, env: {}, cacheDir: cache, unitDir: join(cache, BV), filename: FILE, explicitOut: join(tmp, 'x.jpg') }).replace(/\\/g, '/'),
  }
  out.pureOk = out.pure.plain === out.pure.legacy
    && out.pure.unit === join(cache, BV, 'sheets', FILE).replace(/\\/g, '/')
    && out.pure.cfg === join(tmp, 'cfgout', FILE).replace(/\\/g, '/')
    && out.pure.explicit === join(tmp, 'x.jpg').replace(/\\/g, '/')

  // ③ BV_标题 复用：已有 <BV>_标题 目录时不建纯 BV 兄弟目录
  const titled = join(cache, `${BV}_ my video`)
  mkdirSync(titled, { recursive: true })
  out.titledReused = WU.sheetDir(cache, BV) === join(titled, 'sheets')

  // ④ tmp/锁落点（纯函数真算）——用独立 BV，避免与③的标题目录复用场景串味
  const grid = '3x3'
  const BV2 = 'BV2tmpTest99'
  out.tmpDirs = {
    sheet: WU.sheetTmpDir(cache, BV2, grid).replace(/\\/g, '/'),
    substrip: WU.substripTmpDir(cache, BV2).replace(/\\/g, '/'),
    lock: WU.unitTmpRoot(cache, BV2).replace(/\\/g, '/'),
  }
  out.tmpOk = out.tmpDirs.sheet === join(cache, BV2, '_tmp', `sheet-${grid}`).replace(/\\/g, '/')
    && out.tmpDirs.substrip === join(cache, BV2, '_tmp', 'substrip').replace(/\\/g, '/')
    && out.tmpDirs.lock === join(cache, BV2, '_tmp').replace(/\\/g, '/')
    && out.tmpDirs.lock !== out.tmpDirs.sheet && out.tmpDirs.lock !== out.tmpDirs.substrip

  // ⑤ 显式 out / env / cfg 三组仍落指定位置，--out 压过 cfg+env
  writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ defaultOut: join(tmp, 'cfgout') }) + '\n', 'utf8')
  const envCfg = { ...env, BILI_WATCH_OUT: join(tmp, 'envout') }
  const cfgResp = spawnSync(process.execPath,
    [LOOK, 'sheet', BV, '--dry-run', '--dur', '60', '--grid', '3x3'],
    { cwd: ROOT, env: envCfg, encoding: 'utf8', timeout: 30000 })
  const explicitResp = spawnSync(process.execPath,
    [LOOK, 'sheet', BV, '--dry-run', '--dur', '60', '--grid', '3x3', '--out', join(tmp, 'explicit.jpg')],
    { cwd: ROOT, env: envCfg, encoding: 'utf8', timeout: 30000 })
  out.envOut = outPathOf(cfgResp.stdout)
  out.explicitOut = outPathOf(explicitResp.stdout)
  out.explicitWins = out.explicitOut === join(tmp, 'explicit.jpg').replace(/\\/g, '/')
    && out.envOut === join(tmp, 'envout', FILE).replace(/\\/g, '/')

  // ⑥ 根下旧 sheets 存量不被新入口读/覆盖：造旧文件，跑默认 dry-run 后 mtime+字节不变
  const oldDir = join(cache, 'sheets')
  mkdirSync(oldDir, { recursive: true })
  const oldFile = join(oldDir, FILE)
  writeFileSync(oldFile, 'OLD-USER-DATA', 'utf8')
  const beforeStat = statSync(oldFile)
  const beforeBytes = readFileSync(oldFile, 'utf8')
  runSheet()
  const afterStat = statSync(oldFile)
  out.oldRootUntouched = readFileSync(oldFile, 'utf8') === beforeBytes
    && afterStat.mtimeMs === beforeStat.mtimeMs && afterStat.size === beforeStat.size
} catch (e) {
  out.error = String((e && e.stack) || e)
}
process.stdout.write(`${JSON.stringify(out)}\n`)
