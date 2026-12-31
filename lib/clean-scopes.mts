// 活锁检查范围：由待删对象反推「锁检查根」。
//
// 不做「允许出现的文件名清单」：这里的 names 只是告诉扫描器「从缓存根这一层只关心与待删 BV
// 对应的那把根级 meta 锁」，其余条目既不算活锁也不截断，避免删 BV_A 被 BV_B 的 meta 锁挡住。
// 它对应 writeMeta 的真实写入点（.meta-<cleanKey(bvOf(bv))>.lock），不是归属判据的文件名白名单。
/// <reference path="./artifact-node.d.ts" />
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { OWN_CACHE_DIRS } from './consts.mjs'
import { bvOf, cleanKey } from './keys.mjs'
// BV 目录名正则单一来源：与 work-unit.mjs 的 bvDirCandidates 共用同一份，不各写一遍。
import { BV_BATCH_RE, BV_DIR_RE, BV_PART_RE, GEN_BATCH_NAME_RE } from './work-unit.mjs'
// 锁检查三态与点选范围共用一份：CLI 与面板都调 genScopeLockState，不再各算一次。
import { lockState, type LockScope, type LockScan, type OwnedLocks } from './locks.mjs'

/** 自动清理 / CLI 全清：没有细分 target，扫根 + 深度 4 兜住最深产物 <BV>/frames/pN/<tag>/.lock。 */
export function rootScopes(root: string, reason = 'auto-root'): LockScope[] {
  return [{ root, maxDepth: 4, reason }]
}

/**
 * 批次4 第二笔：通用 URL 单元按点选范围算锁检查 scope（DSH 补充5）。
 * tokens 是 /gen/preview 的两级 token（name|fp），name 是相对 cache root 的 POSIX 路径：
 *   整单元 _tasks/gen-xxx        → scope 根=单元根，maxDepth=4（覆盖 source/<runId>/.lock）
 *   单批次 _tasks/gen-xxx/frames/2s → scope 根=该批次，maxDepth=2（只覆盖批次自己，兄弟不扫）
 * 深度按点选范围算，不按目录层级：选单批次时不会误伤兄弟批次/source/ASR 上的锁。
 * 空 tokens 返回空数组，调用方据此拒绝（不静默当全根兜底）。
 */
export function genScopesFromTokens(root: string, tokens: readonly unknown[] | null | undefined): LockScope[] {
  const scopes: LockScope[] = []
  const seen = new Set<string>()
  for (const raw of tokens || []) {
    const name = String(raw || '').split('|')[0]
    if (!name || seen.has(name)) continue
    seen.add(name)
    // 只认 _tasks/gen-<tag> 与其下 frames/<step>s，其它形状一律不进 scope（拒绝越界）。
    const m = new RegExp(`^_tasks\\/gen-[0-9a-z]+\\/frames\\/(${GEN_BATCH_NAME_RE.source})$`, 'i').exec(name)
    const u = /^_tasks\/(gen-[0-9a-z]+)$/i.exec(name)
    if (m) {
      // name 本身就是相对 cache root 的 POSIX 路径（_tasks/gen-xxx/frames/2s）。
      scopes.push({ root: join(root, ...name.split('/')), maxDepth: 2, reason: `gen-batch:${name}` })
      // 写入端先占 source/<runId> 的下载锁、随后才取用帧批次；本单元还有 source 在写时，
      // 分不清选中批次是否与这次写入冲突，保守判 locked（「按实际读写对象保护」）。
      // names 过滤只在锁文件所在那一层的 readdir 生效，根必须给到单元根 + maxDepth≥3
      // 才覆盖 source/<runId>/.source-download.lock（给到 source 层 maxDepth:0 会漏检）。
      // 只扫本单元，兄弟单元的 source 锁不进 inside scope，不会误挡无关任务。
      const parts = name.split('/')
      scopes.push({ root: join(root, parts[0]!, parts[1]!), maxDepth: 3, names: ['.source-download.lock'], reason: `gen-source:${name}` })
    } else if (u) {
      scopes.push({ root: join(root, '_tasks', u[1]!), maxDepth: 4, reason: `gen-unit:${name}` })
      scopes.push({ root, maxDepth: 0, names: [`.meta-${u[1]}.lock`], reason: `gen-meta:${name}` })
    }
  }
  return scopes
}

/**
 * 通用 URL 单元的活锁检查（CLI 与面板共用的唯一一份）：按点选范围算锁，不按目录层级。
 * ttlMs 由调用方算好传入（与 lockState 惯例一致，算式只在 lib/tuning.mjs 一处）。
 * scopes 由 token 反解：选单批次只扫该批次（兄弟/ASR/source 的锁不阻塞），选整单元扫全部成员。
 * 单元外的锁不在这些 scope 里——不是本次删除对象，按设计不阻塞；另用全根 scope 扫一遍，
 * 把扫到的活锁作为 outsideLive 信息带回回执，但「扫描到某处本身不授予删除」。
 */
export type UnidentifiedScope = { state: 'unknown'; code?: string; reason: string }
export type GenScopeVerdict = (LockScan & { outsideLive: string | null; outsideState: LockScan['state'] }) | UnidentifiedScope
export function genScopeLockState(root: string, tokens: readonly unknown[] | null | undefined, ttlMs: number | undefined): GenScopeVerdict {
  const scopes = genScopesFromTokens(root, tokens)
  if (!scopes.length) return { state: 'unknown', code: 'NO_SCOPE', reason: '确认清单里没有可识别的单元/批次，拒绝清理' }
  const inside = lockState(root, ttlMs, { scopes })
  const outside = lockState(root, ttlMs, { scopes: rootScopes(root, 'gen-outside-check') })
  const outsideLive = outside.live ? (outside.live.lockPath || '').replace(root, '') : null
  const insidePath = inside.live ? inside.live.lockPath : null
  const outsideOnly = outsideLive && outside.live?.lockPath !== insidePath ? outsideLive : null
  return { ...inside, outsideLive: outsideOnly, outsideState: outside.state }
}

/** BV 手动点选的锁范围。批次还需核对同 P 的源下载锁。 */
export function bvScopeLockState(root: string, name: string, ttlMs: number | undefined, { ownedLocks }: {ownedLocks?: OwnedLocks | undefined} = {}): LockScan | UnidentifiedScope {
  const [unit, frames, part, batch, ...rest] = name.split('/')
  if (!unit || !BV_DIR_RE.test(unit) || unit.includes('\\') || rest.length ||
    (frames !== undefined && (frames !== 'frames' || !BV_PART_RE.test(part || ''))) ||
    (batch !== undefined && !BV_BATCH_RE.test(batch))) return { state: 'unknown', reason: '无法识别所选范围' }
  const bv = unit.slice(0, 12)
  const unitDir = join(root, unit)
  const partDir = join(unitDir, 'frames', part || '')
  const scopes: LockScope[] = batch ? [
    { root: join(partDir, batch), maxDepth: 2 },
    { root: partDir, maxDepth: 0, names: ['.source.lock'] },
  ] : [
    { root: part ? partDir : unitDir, maxDepth: part ? 2 : 4 },
    { root, maxDepth: 0, names: [`.meta-${cleanKey(bv)}.lock`] },
  ]
  if (part && !batch) {
    scopes.push({ root: join(unitDir, 'asr'), maxDepth: 0, names: [`.${bv}-${part}.lock`] })
    // 宫格/字幕带的生产锁按视频命名，同一 BV 的分 P 都可能受影响。
    scopes.push({ root: join(unitDir, '_tmp'), maxDepth: 0 })
  }
  const result = lockState(root, ttlMs, { scopes, ownedLocks })
  if (result.state === 'free' && result.staleLocks.some((lock) => lock.why === 'corrupt')) {
    return { ...result, state: 'unknown', reason: '所选范围的锁读不出来或内容不完整' }
  }
  return result
}

/**
 * 手动清理：从 preview tokens 的顶层 entry 名反推精确 scopes。
 * names 是 entry 名数组（token 里 '|' 前的部分）。BV 目录按整棵子树扫，根级 meta 锁按 BV 号精确挑。
 */
export function scopesFromEntryNames(root: string, names: readonly unknown[] | null | undefined): LockScope[] {
  const scopes: LockScope[] = []
  const seen = new Set<string>()
  for (const raw of names || []) {
    const name = String(raw || '').split('|')[0]
    if (!name || seen.has(name)) continue
    seen.add(name)
    if (BV_DIR_RE.test(name)) {
      const bv = bvOf(name)
      scopes.push({ root: join(root, name), maxDepth: 3, reason: `bv-tree:${name}` })
      scopes.push({ root, maxDepth: 0, names: [`.meta-${cleanKey(bv)}.lock`], reason: `bv-meta:${name}` })
    } else if (OWN_CACHE_DIRS.has(name)) {
      scopes.push({ root: join(root, name), maxDepth: 3, reason: `entry:${name}` })
    } else if (name.startsWith('local-') || name.startsWith('_tasks')) {
      scopes.push({ root: join(root, name), maxDepth: 3, reason: `unit:${name}` })
    } else {
      // 兜底分支按实际类型分流，不能假设顶层条目是文件。
      //   顶层目录（_search / https.../ tmp_<时刻>-<pid> / 用户目录）若按 maxDepth:0 当文件查，
      //   目录里的深层活锁会被截断漏检——面板「彻底清空」正好走这条路径。
      //   普通的顶层锁文件才用 maxDepth:0 + names 精确挑。
      const p = join(root, name)
      let kind = 'missing'
      try {
        const st = lstatSync(p)
        kind = st.isDirectory() ? 'dir' : (st.isSymbolicLink() ? 'link' : 'file')
      } catch {}
      if (kind === 'file') {
        // 真正的顶层锁文件：只看根这一层的这个文件。
        scopes.push({ root, maxDepth: 0, names: [name], reason: `file:${name}` })
      } else {
        // 目录 / 链接 / 读不到：按子树扫（保守，宁可多查不漏查）。
        // 不给 file: 同名 scope——目录里不可能有叫目录名的 .lock 文件，那个 scope 只会空转。
        scopes.push({ root: p, maxDepth: 3, reason: `dir:${name}` })
      }
    }
  }
  return scopes
}
