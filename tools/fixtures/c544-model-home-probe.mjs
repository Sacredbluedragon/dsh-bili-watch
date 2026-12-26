/**
 * C544 夹具：面板模型行必须按「该顺序下运行时实际会选中的目录」判断（B1 / Astra 2338 C4 乙）。
 *
 * 真造四现场的 HF_HOME 目录树，直接 import 产品函数 lib/model-integrity.mjs 的
 * modelHomeCands / pickModelHome / modelRow，不另写一份候选顺序或选份推理。
 * 面板 ok/detail/path 必须与 pickModelHome 选中的那份一致；另一落点完整只作提示，
 * 绝不翻 ok。体积下限仍从产品常量取，夹具不抄数字。
 */
import { existsSync, mkdirSync, mkdtempSync, openSync, closeSync, ftruncateSync, writeFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const sandbox = mkdtempSync(join(tmpdir(), 'bw-c544-'))
const defect = {}
const capability = {}
const notes = {}

const bigFile = (p, size) => {
  const fd = openSync(p, 'w')
  try { ftruncateSync(fd, size) } finally { closeSync(fd) }
}
// 造一份 .hf-home。state: complete / partial-small / missing-file / empty / absent
const mkHome = (name, kind) => {
  const home = join(sandbox, name, '.hf-home')
  if (kind === 'absent') return home
  mkdirSync(join(home, 'hub'), { recursive: true }) // empty = hub 在但没有 models-- 目录
  if (kind === 'empty') return home
  const repoDir = join(home, 'hub', 'models--Systran--faster-whisper-small')
  const snap = join(repoDir, 'snapshots', 'rev')
  mkdirSync(join(repoDir, 'refs'), { recursive: true })
  writeFileSync(join(repoDir, 'refs', 'main'), 'rev', 'utf8')
  mkdirSync(snap, { recursive: true })
  bigFile(join(snap, 'model.bin'), kind === 'complete' ? REAL_BYTES : 1024)
  if (kind !== 'missing-file') {
    writeFileSync(join(snap, 'config.json'), '{}', 'utf8')
    writeFileSync(join(snap, 'tokenizer.json'), '{}', 'utf8')
    writeFileSync(join(snap, 'vocabulary.txt'), 'v', 'utf8')
  }
  return home
}

let REAL_BYTES
try {
  const mod = await import(pathToFileURL(join(ROOT, 'lib', 'model-integrity.mjs')).href)
  const { modelHomeCands, pickModelHome, modelRow, MODEL_MIN_BYTES } = mod
  REAL_BYTES = MODEL_MIN_BYTES + 1024 // 用产品下限上方造「完整」，不抄真值
  const mask = (p) => String(p || '')
  const dirStat = (p) => ({ bytes: existsSync(p) ? statSync(p).size : 0 })

  // 产品函数：候选顺序来自 modelHomeCands(deps, proj)，从中按 pickModelHome 选实际会用的那份。
  // deps/project 各用一个沙盒子目录，顺序固定 deps 在前、proj 在后。
  const run = (tag, depsKind, projKind) => {
    const depsRoot = join(sandbox, tag, 'deps')
    const projRoot = join(sandbox, tag, 'proj')
    mkdirSync(depsRoot, { recursive: true })
    mkdirSync(projRoot, { recursive: true })
    const cands = modelHomeCands(depsRoot, projRoot)
    const depsHome = mkHome(join(tag, 'deps'), depsKind)
    const projHome = mkHome(join(tag, 'proj'), projKind)
    // 用真实造出来的 home 覆盖候选（modelHomeCands 给出的路径与 mkHome 一致）
    const homes = [depsHome, projHome]
    const runtime = pickModelHome(homes)
    const row = modelRow(homes, { mask, dirStat })
    return { tag, cands, homes, runtime, row,
      orderOk: cands[0] === join(depsRoot, '.hf-home') && cands[1] === join(projRoot, '.hf-home'),
      runtimeIsFirstExisting: runtime === (existsSync(homes[0]) ? homes[0] : homes[1]),
      pathIsRuntime: row.path === mask(runtime),
    }
  }

  // 现场① 首处残缺 + 次处完整 → 面板报残缺，path 指首处，独立提示另有一份完整，ok=false
  const s1 = run('s1', 'partial-small', 'complete')
  notes.s1 = { s1 }
  defect.C544_s1_pathIsRuntime = s1.pathIsRuntime && s1.runtimeIsFirstExisting && s1.orderOk
  defect.C544_s1_notOk = s1.row.ok === false && s1.row.state === 'partial'
  defect.C544_s1_pathFirst = s1.row.path === s1.homes[0]
  defect.C544_s1_otherHintNoFlip = /另有一份完整模型在/.test(s1.row.detail) && s1.row.ok === false

  // 现场② 首处不存在 + 次处完整 → 面板报完整，path 指项目那处
  const s2 = run('s2', 'absent', 'complete')
  notes.s2 = { s2 }
  defect.C544_s2_pathIsRuntime = s2.pathIsRuntime && s2.runtimeIsFirstExisting
  defect.C544_s2_ok = s2.row.ok === true && s2.row.state === 'complete'
  defect.C544_s2_pathProj = s2.row.path === s2.homes[1]

  // 现场③ 两处完整 → 面板报完整，path 指首处 deps
  const s3 = run('s3', 'complete', 'complete')
  notes.s3 = { s3 }
  defect.C544_s3_ok = s3.row.ok === true && s3.row.state === 'complete'
  defect.C544_s3_pathDeps = s3.row.path === s3.homes[0] && s3.pathIsRuntime

  // 现场④ 两处皆不可用（都残缺）→ 面板报不可用，path 指实际会用的那个（首处存在）
  const s4 = run('s4', 'partial-small', 'partial-small')
  notes.s4 = { s4 }
  defect.C544_s4_notOk = s4.row.ok === false && s4.row.state === 'partial'
  defect.C544_s4_pathIsRuntime = s4.row.path === s4.homes[0] && s4.pathIsRuntime

  // 单一落点回归：原来 C176 单 home 的所有状态不能被新逻辑破坏
  const one = (tag, kind) => {
    const depsRoot = join(sandbox, tag, 'deps')
    mkdirSync(depsRoot, { recursive: true })
    const h = mkHome(join(tag, 'deps'), kind)
    return { row: modelRow([h], { mask, dirStat }), h }
  }
  const oneComplete = one('one-c', 'complete')
  const oneEmpty = one('one-e', 'empty')
  capability.C544_singleStillWorks = oneComplete.row.ok === true && oneComplete.row.state === 'complete'
    && oneEmpty.row.ok === false && oneEmpty.row.state === 'empty'
  notes.single = { complete: oneComplete.row.state, empty: oneEmpty.row.state }
  notes.minBytes = MODEL_MIN_BYTES
} catch (e) {
  notes.fatal = String(e && e.stack ? e.stack : e).slice(0, 900)
} finally {
  try { rmSync(sandbox, { recursive: true, force: true }) } catch {}
}

process.stdout.write('C544_JSON=' + JSON.stringify({ defect, capability, notes }) + '\n')
