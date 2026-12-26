// C586-C589 观察结构真跑取证：discover/plan/clear 的语义字段与四组合事实、时间窗成员上限。
//   每个场景自建隔离临时 home，绝不碰真实缓存；只读磁盘快照，删除只在临时树内做。
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
const ROOT = join(resolve(join(import.meta.dirname || '.', '..', '..')))
const { discover, plan, clear } = await import(pathToFileURL(join(ROOT, 'lib', 'legacy-cache.mjs')).href)
const { SPECIAL_ROOT_NAME } = await import(pathToFileURL(join(ROOT, 'lib', 'special-root.mjs')).href)

const MARK = JSON.stringify({ version: 1, createdAt: '2026-10-27T04:39:01.743Z' })
const out = {}
function fresh() {
  const t = mkdtempSync(join(tmpdir(), 'obs586-'))
  const home = join(t, 'home')
  mkdirSync(home, { recursive: true })
  return { t, home }
}

// ① 顶层搜索容器不进任何字段 + 普通 deps 目录不触发全树扫描；有据 BV 子项提升为 found partial。
{
  const { t, home } = fresh()
  const bw = join(home, 'bili-watch')
  const deps = join(bw, 'deps')
  mkdirSync(deps, { recursive: true })
  writeFileSync(join(deps, 'big.bin'), Buffer.alloc(1024))
  const bv = join(bw, 'BV1a2b3c4d5e')
  mkdirSync(bv)
  writeFileSync(join(bv, 'meta.json'), JSON.stringify({ bv: 'BV1a2b3c4d5e', createdAt: '2026-01-01T00:00:00.000Z', files: [{ name: 'a.jpg' }] }))
  const current = join(bw, SPECIAL_ROOT_NAME)
  const visited = []
  const d = discover({ home, currentRoot: current, onStat: (p) => visited.push(resolve(p)) })
  const known = [...(d.found || []), ...(d.unreadable || [])]
  out.container = {
    topNotInFields: !known.some((c) => resolve(c.path) === resolve(bw)),
    topNotInUnreadable: !(d.unreadable || []).some((c) => resolve(c.path) === resolve(bw)),
    bvPromoted: (d.found || []).some((c) => resolve(c.path) === resolve(bv) && c.kind === 'partial'),
    depsNotScanned: !visited.some((p) => p === resolve(deps) || p.startsWith(resolve(deps) + sep)),
  }
  rmSync(t, { recursive: true, force: true })
}

// ② 带合法标记的 bw/cache 进 found 判 whole（默认历史根）。
{
  const { t, home } = fresh()
  const cache = join(home, 'bili-watch', 'cache')
  mkdirSync(cache, { recursive: true })
  writeFileSync(join(cache, '.bili-watch-root'), MARK)
  writeFileSync(join(cache, 'frame.jpg'), 'FRAME')
  const d = discover({ home, currentRoot: null })
  const p = plan(d)
  out.whole = {
    inFound: (d.found || []).some((c) => resolve(c.path) === resolve(cache) && c.kind === 'whole'),
    inPlan: (p.items || []).some((x) => resolve(x.path) === resolve(cache)),
    hasFrozen: (p.items || []).some((x) => resolve(x.path) === resolve(cache) && Array.isArray(x.frozenFiles)),
  }
  // P1 回归：整根清完后，顶层搜索容器 bili-watch 必须仍在（不能被当空壳 prune 掉）。
  //   清 cache 前先删掉场景里的标记文件之外的所有内容已完成——这里 cache 里只有 frame.jpg，
  //   清完 cache 空了，但 bili-watch 作为搜索容器必须保留。
  const r = clear(p, { mode: 'permanent', root: home })
  out.whole.topContainerKept = existsSync(join(home, 'bili-watch'))
  out.whole.cacheCleared = r.removed >= 1
  rmSync(t, { recursive: true, force: true })
}

// ③ 边界拒绝的位置进 unreadable 带原因，且不影响同批 found 照常列出。
//   用 home/deps（受保护位置）作为 configuredRoots 传入——boundaryCheck 必然挡下，
//   这是本机 Windows 能可靠造出的「查不清」现场（断链 junction 在 Windows 上 existsSync 返 false，进不了枚举）。
{
  const { t, home } = fresh()
  const bw = join(home, 'bili-watch')
  const cache = join(bw, 'cache')
  mkdirSync(cache, { recursive: true })
  writeFileSync(join(cache, '.bili-watch-root'), MARK)
  const deps = join(home, 'deps')
  mkdirSync(deps, { recursive: true })
  writeFileSync(join(deps, 'protected.bin'), 'PROTECTED')
  const d = discover({ home, currentRoot: null, configuredRoots: [deps] })
  const unc = d.unreadable || []
  out.unreadable = {
    foundStillWorks: (d.found || []).some((c) => resolve(c.path) === resolve(cache) && c.kind === 'whole'),
    depsInUnreadable: unc.some((c) => resolve(c.path) === resolve(deps)),
    reasonHasPosition: unc.some((c) => c.reason && /受保护|无法核实|保留/.test(c.reason)),
  }
  rmSync(t, { recursive: true, force: true })
}

// ④ 四组合事实：found-only / unreadable-only / 都有 / 都空，由数据直接算。
function factsOf(d) {
  const found = (d.found || []).length
  const incom = (d.unreadable || []).length
  return { clean: found === 0 && incom === 0, incomplete: incom > 0, found: found > 0 }
}
{
  const s = {}
  // 都空
  { const { t, home } = fresh(); mkdirSync(join(home, 'bili-watch')); s.empty = factsOf(discover({ home, currentRoot: null })); rmSync(t, { recursive: true, force: true }) }
  // found-only
  { const { t, home } = fresh(); const c = join(home, 'bili-watch', 'cache'); mkdirSync(c, { recursive: true }); writeFileSync(join(c, '.bili-watch-root'), MARK); s.foundOnly = factsOf(discover({ home, currentRoot: null })); rmSync(t, { recursive: true, force: true }) }
  // unreadable-only：只放受保护位置作 configuredRoots，没有带标记的旧缓存
  { const { t, home } = fresh(); mkdirSync(join(home, 'bili-watch')); const deps = join(home, 'deps'); mkdirSync(deps, { recursive: true }); s.unreadableOnly = factsOf(discover({ home, currentRoot: null, configuredRoots: [deps] })); rmSync(t, { recursive: true, force: true }) }
  // 两者都有：带标记旧缓存 + 受保护位置
  { const { t, home } = fresh(); const c = join(home, 'bili-watch', 'cache'); mkdirSync(c, { recursive: true }); writeFileSync(join(c, '.bili-watch-root'), MARK); const deps = join(home, 'deps'); mkdirSync(deps, { recursive: true }); s.both = factsOf(discover({ home, currentRoot: null, configuredRoots: [deps] })); rmSync(t, { recursive: true, force: true }) }
  out.facts = s
}

// ⑤ 时间窗：plan 冻结具体文件清单后，执行前插入的新文件不删（清只消费冻结清单）。
{
  const { t, home } = fresh()
  const cache = join(home, 'bili-watch', 'cache')
  mkdirSync(cache, { recursive: true })
  writeFileSync(join(cache, '.bili-watch-root'), MARK)
  writeFileSync(join(cache, 'previewed.jpg'), 'PREVIEWED')
  const d = discover({ home, currentRoot: null })
  const p = plan(d)
  const injected = join(cache, 'injected-after-preview.jpg')
  writeFileSync(injected, 'INJECTED')
  let hookFired = false
  const r = clear(p, { mode: 'permanent', root: home, testHook: () => { hookFired = true } })
  out.window = {
    hookFired,
    previewedGone: !existsSync(join(cache, 'previewed.jpg')),
    injectedStillThere: existsSync(injected),
    removed: r.removed,
  }
  rmSync(t, { recursive: true, force: true })
}

console.log('C586_JSON=' + JSON.stringify(out))
