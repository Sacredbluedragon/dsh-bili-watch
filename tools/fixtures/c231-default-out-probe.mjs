// C231 / A3 默认输出目录取证夹具：stdout 只吐 JSON。
// ① 真 CLI 跑 sheet --dry-run（离线、不抽帧、不写盘），四组配置形态验落点；
// ② 真 lib 纯函数直接调用，交叉核优先级与零回归；
// ③ 静态接线由判据核（这里只给源码字符串）。
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pictureOutPath, textOutPath, defaultOutValue, hasExternalOut } from '../../lib/default-out.mjs'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const tmp = mkdtempSync(join(tmpdir(), 'c231-'))
// 新规则：工作根末段必须是专用名，否则 resolveCacheDir 会再拼一层，现场落到错位置。
const cache = join(tmp, SPECIAL_ROOT_NAME)
const deps = join(tmp, 'deps')
const cfgDir = join(tmp, 'cfgout')
const envDir = join(tmp, 'envout')
mkdirSync(deps, { recursive: true })

const BV = 'BV19dJQ6sE9F'
const FILE = `${BV}-p1-3x3.jpg`
// 第三行计划：「[dry-run] 将拼成：… → 输出 <path>；格位索引将写 …」
const outPathOf = (stdout) => {
  const m = /→ 输出 (.+?)(?:；|\r?\n|$)/.exec(String(stdout || ''))
  return m ? m[1].trim() : ''
}

function runCli({ depsCfg = null, envOut = null, explicit = '' } = {}) {
  writeFileSync(join(deps, 'deps-config.json'), JSON.stringify(depsCfg || {}) + '\n', 'utf8')
  const env = {
    ...process.env,
    BILI_WATCH_CACHE: cache,
    BILI_WATCH_DEPS: deps,
    DSH_HOME: join(tmp, 'home'),
  }
  // M-10 P2-F7（2026-12-13）：envOut 要区分三态——null＝变量缺席、''＝变量存在但为空串、
  //   其他＝正常值。原来只判 `if (envOut)`，空串被当成「没传」，于是「空串 env 压掉配置」
  //   这个真实缺陷在夹具里永远造不出来，判据全绿也证明不了什么。
  if (envOut === null) delete env.BILI_WATCH_OUT
  else env.BILI_WATCH_OUT = envOut
  const args = [LOOK, 'sheet', BV, '--dry-run', '--dur', '60', '--grid', '3x3']
  if (explicit) args.push('--out', explicit)
  const r = spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: 'utf8', timeout: 30000 })
  return { rc: r.status, out: String(r.stdout || ''), err: String(r.stderr || ''), path: outPathOf(r.stdout) }
}

const result = { cli: {}, pure: {}, stat: {} }
try {
  const explicitPath = join(tmp, 'explicit.jpg')
  result.cli.noCfg = runCli()
  result.cli.cfg = runCli({ depsCfg: { defaultOut: cfgDir } })
  result.cli.envOut = runCli({ depsCfg: {}, envOut: envDir })
  result.cli.explicit = runCli({ depsCfg: { defaultOut: cfgDir }, envOut: envDir, explicit: explicitPath })
  result.cli.blank = runCli({ depsCfg: { defaultOut: '   ' }, envOut: null })

  // ── 附加对照（M-10 P2-F7，2026-12-13 0012 裁定）───────────────────────────
  // 不进 result.cli：外层判据有「五组真 CLI 没齐」的数量断言，加键会把它打红。
  // 单独放 result.extra 并在本夹具内自己断言，失败经 result.error 透出给判据。
  const base = { filename: FILE, cacheDir: cache }
  const extra = {}
  const failures = []
  const eq = (name, got, want) => {
    extra[name] = got
    if (String(got ?? '').replace(/\\/g, '/') !== String(want ?? '').replace(/\\/g, '/')) {
      failures.push(`${name}: 期望 ${want}，实得 ${got}`)
    }
  }
  // ① 真 CLI：env 存在但为空串，配置有效 → 必须回落到配置目录，不能落 BV 缓存单元。
  //    修复前这里会落 <cache>/<bv>/sheets/<file>，即「配了外部目录、产物静默进缓存」。
  const emptyEnv = runCli({ depsCfg: { defaultOut: cfgDir }, envOut: '' })
  eq('cliEmptyEnvPath', emptyEnv.path, join(cfgDir, FILE))
  // ② 真 CLI：env 为纯空白，配置有效 → 同样回落配置目录。
  const wsEnv = runCli({ depsCfg: { defaultOut: cfgDir }, envOut: '   ' })
  eq('cliWsEnvPath', wsEnv.path, join(cfgDir, FILE))
  // ③ 真 CLI：env 有效、配置为空白 → 用 env（空白配置不压 env，这一点修复前已成立，防回退）。
  const wsCfg = runCli({ depsCfg: { defaultOut: '  ' }, envOut: envDir })
  eq('cliWsCfgEnvPath', wsCfg.path, join(envDir, FILE))

  // ④ 纯函数：图片落点、文本落点、导出边界判断三者必须同一口径。
  //    空串 env + 有效 cfg：三者都要认为「有外部导出」，且都指向配置目录。
  const cfgOnly = { defaultOut: cfgDir }
  const emptyEnvObj = { BILI_WATCH_OUT: '' }
  eq('pureEmptyEnvPicture', pictureOutPath({ ...base, cfg: cfgOnly, env: emptyEnvObj }), join(cfgDir, FILE))
  eq('pureEmptyEnvText', textOutPath({ cfg: cfgOnly, env: emptyEnvObj, filename: 'x-ocr.txt' }), join(cfgDir, 'x-ocr.txt'))
  eq('pureEmptyEnvHasExternal', hasExternalOut({ cfg: cfgOnly, env: emptyEnvObj }), true)
  // 纯空白 env 同口径。
  eq('pureWsEnvPicture', pictureOutPath({ ...base, cfg: cfgOnly, env: { BILI_WATCH_OUT: '  ' } }), join(cfgDir, FILE))
  eq('pureWsEnvHasExternal', hasExternalOut({ cfg: cfgOnly, env: { BILI_WATCH_OUT: '  ' } }), true)
  // 三态：都没配时不是外部导出（仍是工作单元产物，导出边界闸不该拦）。
  eq('pureNoCfgHasExternal', hasExternalOut({ cfg: {}, env: {} }), false)
  eq('pureEmptyBothHasExternal', hasExternalOut({ cfg: { defaultOut: '' }, env: { BILI_WATCH_OUT: '' } }), false)
  // 有效 --out 仍最高优先，且空串 env 不影响它。
  eq('pureExplicitBeatsEmptyEnv', pictureOutPath({ ...base, cfg: cfgOnly, env: emptyEnvObj, explicitOut: explicitPath }), explicitPath)

  result.extra = extra
  if (failures.length) result.error = `附加对照（M-10 P2-F7）失败：\n${failures.join('\n')}`

  // 真 lib 纯函数：期望值全部写死，不拿被测函数自己的读表结果当答案。
  result.pure = {
    plain: pictureOutPath({ ...base, cfg: {}, env: {} }),
    legacy: join(cache, 'sheets', FILE),
    cfg: pictureOutPath({ ...base, cfg: { defaultOut: cfgDir }, env: {} }),
    env: pictureOutPath({ ...base, cfg: {}, env: { BILI_WATCH_OUT: envDir } }),
    explicitWins: pictureOutPath({ ...base, cfg: { defaultOut: cfgDir }, env: { BILI_WATCH_OUT: envDir }, explicitOut: explicitPath }),
    blank: defaultOutValue({ defaultOut: '   ' }, {}),
    textPlain: textOutPath({ cfg: {}, env: {}, filename: 'x-ocr.txt' }),
    textCfg: textOutPath({ cfg: { defaultOut: cfgDir }, env: {}, filename: 'x-ocr.txt' }),
    textExplicit: textOutPath({ cfg: { defaultOut: cfgDir }, env: {}, filename: 'x-ocr.txt', explicitOut: explicitPath }),
  }

  // 静态接线由判据自己读源码，夹具只给可比对的路径常量（Windows 反斜杠归一）。
  // bv 供判据拼「<cache>/<BV>/sheets/<file>」新落点期望（1712 批次C：CLI 层挪进 BV 单元）。
  result.stat = { cfgDir, envDir, explicitPath, cache, file: FILE, bv: BV }
  for (const k of ['cfgDir', 'envDir', 'explicitPath', 'cache']) result.stat[k] = result.stat[k].replace(/\\/g, '/')
} catch (e) {
  result.error = String(e?.stack || e?.message || e)
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}
console.log(JSON.stringify(result, null, 2))
