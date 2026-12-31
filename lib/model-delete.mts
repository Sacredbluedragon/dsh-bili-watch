/**
 * 转写模型删除的归属判据（K1 D-O33 / D-O34 / G02-F04）。
 *
 * 模型在 HF 缓存里真正受插件管的只有：
 *   <installHome>/hub/models--Systran--faster-whisper-small
 * `.hf-home` 整棵目录可能同时放着用户的其它缓存/文件，也可能是指向别处的
 * junction/符号链接；因此这里只删上面这一个仓库目录，删除前后都核：
 *   1. installHome / hub / 仓库目录本身不得是链接；
 *   2. 仓库目录按 realpath 解析后必须仍在 installHome 的真实路径下；
 *   3. 只顺手清理已知的空锁目录/空容器，绝不递归清无关文件；
 *   4. 另一候选位置（如项目目录 .hf-home）只读报告，不删。
 *
 * 删除资格是「归属」判据（是否本插件受管的仓库路径），不是「完整性」判据：
 * 受管仓库即使不完整（空目录、缺 refs/main/model.bin 或体积不足）也允许删除，
 * 这是清理残片、重装模型所需的正常入口；是否可用仍由 lib/model-integrity.mjs
 * 的 modelRow/状态判定。删除成功时回报 completeBefore，供调用方说明原状态。
 * 其余候选/混放内容由调用方写进回执的 remaining/kept，不在这里猜。
 */
import { lstatSync, realpathSync, readdirSync } from './model-native.mjs'
import { rmdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { MODEL_REPO_DIR, inspectModelHomes } from './model-integrity.mjs'

import type { ArtifactStats } from 'node:fs'
type Lstat = (p: string) => ArtifactStats
type Realpath = (p: string) => string | null
type DirEntry = {name:string;isFile():boolean;isDirectory():boolean;isSymbolicLink():boolean}
interface ReadDir { (p:string): string[]; (p:string, opts:{withFileTypes:true}): DirEntry[] }
type Rmdir = (p:string)=>void
type ModelOptions = {lstat?: Lstat|undefined; realpath?: Realpath|undefined; readdir?: ReadDir|undefined; rmdir?: Rmdir|undefined; remove?:(p:string)=>void}
type ReadPorts = {lstat:Lstat;readdir:ReadDir;rmdir:Rmdir}
type ModelState = 'managed'|'absent'|'protected'|'not-dir'|'unreadable'
type ModelFact = {state:ModelState;why:string;path:string;home:string;realPath?:string;code?:string}
type Kept = {path:string;kind:'file'|'dir'|'link'|'other'}
type Removal = {removed:boolean;state:ModelState|'failed'|'removed';why:string;path:string;home:string;kept:Kept[];completeBefore?:boolean;removedKind?:'complete'|'incomplete';homeExistsAfter?:boolean}
function fields(e:unknown): Record<string,unknown> {return e!==null && typeof e==='object'?e as Record<string,unknown>:{}}
import { isWin } from './platform.mjs'
import { removeInstallArtifact } from './recycle.mjs'

const norm = (p: unknown) => {
  const s = String(p || '')
  return isWin() ? s.toLowerCase() : s
}
const realOf = (p: string) => {
  try { return (realpathSync.native || realpathSync)(p) } catch { return null }
}
const errCode = (e: unknown) => String(fields(e).code || fields(e).name || 'UNKNOWN')

/** 受管模型仓库目录的绝对路径（同一 installHome 下只有一个受管仓库）。 */
export function managedModelRepoPath(installHome: string) {
  return installHome ? join(installHome, 'hub', MODEL_REPO_DIR) : ''
}

function lstatSafe(p: string, lstat: Lstat): {ok:true;st:ArtifactStats|null}|{ok:false;code:string} {
  try {
    return { ok: true, st: lstat(p) }
  } catch (e) {
    if (fields(e).code === 'ENOENT' || fields(e).code === 'ENOTDIR') return { ok: true, st: null }
    return { ok: false, code: errCode(e) }
  }
}

/**
 * 只读核一个候选 home 下是否有「受插件管的模型仓库目录」。
 * state:
 *   managed   路径与落点都通过检查，可从 repoPath 删除；
 *   absent    没有该仓库目录（目录/hub 不存在也算 absent）；
 *   protected 链路上有链接、或解析后越出 installHome（不跟随、不删）；
 *   not-dir   命中的路径不是目录（是文件等，保留）；
 *   unreadable 无法读取/stat（保留并说明错误码）。
 * @param {string} home 安装候选 home（如 deps/.hf-home）
 * @param {{lstat?:Function, realpath?:Function}} [opts]
 */
export function inspectManagedModel(home: string, opts: ModelOptions = {}): ModelFact {
  const lstat = opts.lstat || lstatSync
  const realFn = opts.realpath || realOf
  const path = managedModelRepoPath(home)
  if (!home || !path) return { state: 'absent', why: '没有受管模型目录', path: '', home: home || '' }
  const homeInfo = lstatSafe(home, lstat)
  if (!homeInfo.ok) return { state: 'unreadable', why: `无法读取受管模型目录（${homeInfo.code}）`, code: homeInfo.code, path, home }
  if (!homeInfo.st) return { state: 'absent', why: '受管模型目录不存在', path, home }
  if (homeInfo.st.isSymbolicLink()) return { state: 'protected', why: '受管模型目录是链接，未跟随删除', path, home }
  if (!homeInfo.st.isDirectory()) return { state: 'not-dir', why: '受管模型路径不是目录，保留未动', path, home }
  const hub = join(home, 'hub')
  const hubInfo = lstatSafe(hub, lstat)
  if (!hubInfo.ok) return { state: 'unreadable', why: `无法读取模型缓存目录（${hubInfo.code}）`, code: hubInfo.code, path, home }
  if (!hubInfo.st) return { state: 'absent', why: '模型缓存目录不存在', path, home }
  if (hubInfo.st.isSymbolicLink()) return { state: 'protected', why: '模型缓存目录是链接，未跟随删除', path, home }
  if (!hubInfo.st.isDirectory()) return { state: 'not-dir', why: '模型缓存目录不是目录，保留未动', path, home }
  const repoInfo = lstatSafe(path, lstat)
  if (!repoInfo.ok) return { state: 'unreadable', why: `无法读取模型仓库目录（${repoInfo.code}）`, code: repoInfo.code, path, home }
  if (!repoInfo.st) return { state: 'absent', why: '受管模型仓库不存在', path, home }
  if (repoInfo.st.isSymbolicLink()) return { state: 'protected', why: '受管模型仓库是链接，保留未跟随', path, home }
  if (!repoInfo.st.isDirectory()) return { state: 'not-dir', why: '受管模型仓库不是目录，保留未动', path, home }
  const realHome = realFn(home)
  const realRepo = realFn(path)
  if (!realHome || !realRepo) return { state: 'protected', why: '无法确认真实落点，保留未删', path, home }
  const expected = join(realHome, 'hub', MODEL_REPO_DIR)
  if (norm(realRepo) !== norm(expected)) {
    return { state: 'protected', why: '模型仓库解析后落点越出受管目录，保留未删', path, home, realPath: realRepo }
  }
  return { state: 'managed', why: '', path, home, realPath: realRepo }
}

/**
 * 只删除能确认归属的受管仓库目录；不删其它候选位置。
 * kept 是删后仍在 installHome 内的无关条目（只列浅层，调用方负责脱敏）。
 * @param {string} installHome
 * @param {{lstat?:Function, realpath?:Function, remove?:Function, readdir?:Function, rmdir?:Function}} [opts]
 */
export function removeManagedModel(installHome: string, opts: ModelOptions = {}): Removal {
  const lstat = opts.lstat || lstatSync
  const readdir = opts.readdir || readdirSync
  const rmdir = opts.rmdir || rmdirSync
  const remove = opts.remove || ((p: string) => removeInstallArtifact(p, { recursive: true }))
  const before = inspectManagedModel(installHome, { lstat, realpath: opts.realpath })
  if (before.state !== 'managed') {
    return { removed: false, state: before.state, why: before.why, path: before.path, home: installHome, kept: listKeptModelEntries(installHome, { lstat, readdir }) }
  }
  let completeBefore = false
  try {
    // 删除前再核一次，避免检查后到删除前被换成链接（不承诺防纳秒竞速，只避免静态误删）。
    const again = inspectManagedModel(installHome, { lstat, realpath: opts.realpath })
    if (again.state !== 'managed' || norm(again.path) !== norm(before.path)) {
      return { removed: false, state: again.state, why: again.why || '删除前复核发现目标已变化', path: again.path, home: installHome, kept: listKeptModelEntries(installHome, { lstat, readdir }) }
    }
    try { completeBefore = inspectModelHomes([installHome]).perHome?.[0]?.state === 'complete' } catch {}
    remove(before.path)
    const after = lstatSafe(before.path, lstat)
    if (!after.ok || after.st) {
      const why = after.ok ? '删除后受管模型仓库仍然存在' : `删除后无法确认受管模型仓库状态（${after.code}）`
      return { removed: false, state: after.ok ? 'failed' : 'unreadable', why, path: before.path, home: installHome, kept: listKeptModelEntries(installHome, { lstat, readdir }) }
    }
  } catch (e) {
    return { removed: false, state: 'failed', why: String(fields(e).message || e || '删除失败'), path: before.path, home: installHome, kept: listKeptModelEntries(installHome, { lstat, readdir }) }
  }
  // 只清已知的 HF 空容器/空锁目录；任何还含文件或无关条目的目录都不动。
  pruneEmptyLocks(installHome, { lstat, readdir, rmdir })
  const kept = listKeptModelEntries(installHome, { lstat, readdir })
  const homeLeft = lstatSafe(installHome, lstat)
  return {
    removed: true,
    state: 'removed',
    why: '',
    path: before.path,
    home: installHome,
    completeBefore,
    removedKind: completeBefore ? 'complete' : 'incomplete',
    homeExistsAfter: Boolean(homeLeft.ok && homeLeft.st),
    kept,
  }
}

/** 递归删空目录（只 rmdir 空目录；遇到文件立即停止并保留）。 */
function pruneEmptyTree(dir: string, { lstat, readdir, rmdir }: ReadPorts): boolean {
  const info = lstatSafe(dir, lstat)
  if (!info.ok || !info.st || info.st.isSymbolicLink() || !info.st.isDirectory()) return false
  let entries: DirEntry[]
  try { entries = readdir(dir, { withFileTypes: true }) } catch { return false }
  for (const ent of entries) {
    if (ent.isDirectory() && !ent.isSymbolicLink()) pruneEmptyTree(join(dir, ent.name), { lstat, readdir, rmdir })
  }
  let rest: string[]
  try { rest = readdir(dir) } catch { return false }
  if (rest.length) return false
  try { rmdir(dir); return true } catch { return false }
}

function pruneEmptyLocks(installHome: string, tools: ReadPorts) {
  for (const lockRoot of [join(installHome, 'hub', '.locks'), join(installHome, '.locks')]) {
    pruneEmptyTree(lockRoot, tools)
  }
  const hub = join(installHome, 'hub')
  try {
    const rest = tools.readdir(hub)
    if (rest.length === 0) tools.rmdir(hub)
  } catch {}
  try {
    const rest = tools.readdir(installHome)
    if (rest.length === 0) tools.rmdir(installHome)
  } catch {}
}

/**
 * 删后（或删除资格判断时）仍留在 installHome 内的浅层无关条目。
 * 只列顶层与 hub 一层，避免把巨大的缓存树展开；不含受管仓库本身。
 * @returns {{path:string, kind:'file'|'dir'|'link'|'other'}[]}
 */
export function listKeptModelEntries(installHome: string, opts: ModelOptions = {}): Kept[] {
  const lstat = opts.lstat || lstatSync
  const readdir = opts.readdir || readdirSync
  if (!installHome) return []
  const out: Kept[] = []
  let top: DirEntry[]
  try { top = readdir(installHome, { withFileTypes: true }) } catch { return [] }
  const kindOf = (ent: DirEntry): Kept['kind'] => ent.isSymbolicLink() ? 'link' : (ent.isDirectory() ? 'dir' : (ent.isFile() ? 'file' : 'other'))
  for (const ent of top) {
    if (ent.name === 'hub' && ent.isDirectory() && !ent.isSymbolicLink()) {
      const hub = join(installHome, 'hub')
      let children: DirEntry[]
      try { children = readdir(hub, { withFileTypes: true }) } catch { out.push({ path: hub, kind: 'dir' }); continue }
      for (const child of children) {
        // The managed repository already has its own location/remaining entry.
        if (norm(child.name) === norm(MODEL_REPO_DIR)) continue
        out.push({ path: join(hub, child.name), kind: kindOf(child) })
      }
      if (!children.length) out.push({ path: hub, kind: 'dir' })
      continue
    }
    out.push({ path: join(installHome, ent.name), kind: kindOf(ent) })
  }
  return out
}

/**
 * 一个候选受管仓库里是否真有模型文件/残片（只做浅层读取，不遍历大模型树）。
 * 空仓库目录、只有空 hub/models 壳、只有 .locks 等不算「另一份模型」；
 * 目录存在但读不了时按有残留保守报告，不静默忽略。
 */
export function repoHasModelFiles(repo: string, { lstat = lstatSync, readdir = readdirSync }: ModelOptions = {}) {
  const info = lstatSafe(repo, lstat)
  if (!info.ok) return true
  if (!info.st || !info.st.isDirectory() || info.st.isSymbolicLink()) return false
  const list = (dir: string) => {
    try { return readdir(dir, { withFileTypes: true }) } catch { return null }
  }
  const entries = list(repo)
  if (entries === null) return true
  const direct = new Set(['model.bin', 'config.json', 'tokenizer.json'])
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue
    if (direct.has(ent.name) && (ent.isFile() || ent.isSymbolicLink())) return true
    if (ent.name === 'refs' && ent.isDirectory()) {
      const ref = lstatSafe(join(repo, 'refs', 'main'), lstat)
      if (!ref.ok || (ref.st && ref.st.isFile())) return true
    }
    if (ent.name === 'snapshots' && ent.isDirectory()) {
      const revs = list(join(repo, 'snapshots'))
      if (revs === null) return true
      for (const rev of revs) {
        if (rev.name.startsWith('.')) continue
        if (!rev.isDirectory() && !rev.isSymbolicLink()) return true
        const files = list(join(repo, 'snapshots', rev.name))
        if (files === null || files.some((f) => !f.name.startsWith('.'))) return true
      }
    }
    if (ent.name === 'blobs' && ent.isDirectory()) {
      const blobs = list(join(repo, 'blobs'))
      if (blobs === null || blobs.some((f) => !f.name.startsWith('.') && (f.isFile() || f.isSymbolicLink()))) return true
    }
  }
  return false
}

/**
 * 列出其它候选 home 中仍有本插件模型文件的位置（只读、不删）。
 * 只有空目录/空壳不算副本；真实文件与残片都报告，具体完整性由 model-integrity 判。
 * 明细路径用于 UI remaining；同物理路径（经 realpath）会被去重。
 * @param {string[]} homes
 * @param {string} managedHome 当前受管安装 home（由 pyEnv().model.installHome 给）
 * @returns {{home:string, path:string}[]}
 */
export function otherModelCopies(homes: string[], managedHome: string, opts: ModelOptions = {}): {home:string;path:string}[] {
  const lstat = opts.lstat || lstatSync
  const readdir = opts.readdir || readdirSync
  const realFn = opts.realpath || realOf
  const managedPath = managedModelRepoPath(managedHome)
  const managedReal = managedPath ? realFn(managedPath) : null
  const seen = new Set<string>()
  const out: {home:string;path:string}[] = []
  for (const home of (Array.isArray(homes) ? homes : [])) {
    if (!home) continue
    const path = managedModelRepoPath(home)
    if (norm(resolve(home)) === norm(resolve(managedHome || ''))) continue
    if (!repoHasModelFiles(path, { lstat, readdir })) continue
    const real = realFn(path)
    if (managedReal && real && norm(real) === norm(managedReal)) continue
    if (real && seen.has(norm(real))) continue
    if (real) seen.add(norm(real))
    out.push({ home, path })
  }
  return out
}
