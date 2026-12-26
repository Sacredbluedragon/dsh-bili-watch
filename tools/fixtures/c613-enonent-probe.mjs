/**
 * C613 取证夹具：ENOENT 不再冒充 unknown，且不掩盖真活锁。
 *
 * 真 import lockState，用注入 readdir 覆盖各 errno（不依赖本机权限），隔离临时根造真实现场：
 * 正向 6a/6b + 注入 ENOENT，反向 EACCES/ELOOP/ENOENT+EACCES 并存/并存里真活锁不丢，
 * 加一条无 code 的 TypeError（fail-closed）。stdout 一行纯 JSON。
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = join(HERE, '..', '..')
const { lockState } = await import(pathToFileURL(join(ROOT, 'lib/locks.mjs')).href)

const out = {}
const TTL = 1800000
const err = (code) => { const e = new Error(code); e.code = code; return e }
const scopes = (roots) => roots.map((r, i) => ({ root: r, maxDepth: 3, reason: `scope-${i}` }))
const liveBody = () => JSON.stringify({ pid: process.pid, at: Date.now(), ttlMs: TTL }) + '\n'
const putLive = (dir) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, '.lock'), liveBody(), 'utf8') }

let tmp
try {
  tmp = mkdtempSync(join(tmpdir(), 'bw-c613-'))
  const real = readdirSync

  // ── 正向 6a：真删场景——两个顶层条目，删掉一个，面板 scopes 反推后 ENOENT 不再整体拒绝。
  const root6a = join(tmp, 'case6a')
  const dirA = join(root6a, 'dirA')
  const bvA = 'BV6a0000123'  // BV + 7 位，非严格 12 位但走 dir: 兜底分支，够用
  const bvDir = join(root6a, bvA)
  mkdirSync(dirA, { recursive: true })
  mkdirSync(bvDir, { recursive: true })
  // 面板 scopes 含一个还存在的合法 BV 目录（candidate 'bv' 走兜底 dir: 分支）
  const s6a = scopes([dirA, bvDir])
  rmSync(dirA, { recursive: true, force: true })  // 用户现场：预览后条目消失
  const r6a = lockState(root6a, TTL, { scopes: s6a })
  out.case6a = {
    state: r6a.state,
    free: r6a.state === 'free' && !r6a.reason && !r6a.code && !r6a.live,
  }

  // ── 正向 6b：ENOENT 放行不掩盖真活锁。
  const root6b = join(tmp, 'case6b')
  const goneDir = join(root6b, 'gone')
  const liveDir = join(root6b, 'live')
  mkdirSync(goneDir, { recursive: true })
  putLive(liveDir)
  const s6b = scopes([goneDir, liveDir])
  rmSync(goneDir, { recursive: true, force: true })
  const r6b = lockState(root6b, TTL, { scopes: s6b })
  out.case6b = {
    state: r6b.state,
    lockedWithLive: r6b.state === 'locked' && !!r6b.live && !r6b.code,
  }

  // ── 正向注入：路径中间某一级被删（scope 指向 <root>/BV_A/frames，BV_A 没了）。
  const rootInj = join(tmp, 'inject')
  const mid = join(rootInj, 'BV_A')
  mkdirSync(join(mid, 'frames'), { recursive: true })
  const injScope = [{ root: join(mid, 'frames'), maxDepth: 3, reason: 'bv-tree:BV_A' }]
  rmSync(mid, { recursive: true, force: true })
  const rInj = lockState(rootInj, TTL, { scopes: injScope })
  out.caseInjectEnoent = { state: rInj.state, free: rInj.state === 'free' && !rInj.code }

  // ── 反向 1：EACCES 仍 unknown。
  const rEacces = lockState(rootInj, TTL, { scopes: injScope, readdir: (d, o) => { throw err('EACCES') } })
  out.revEacces = { state: rEacces.state, code: rEacces?.code, ok: rEacces.state === 'unknown' && rEacces.code === 'EACCES' }

  // ── 反向 2：ELOOP 仍 unknown（钉住「ELOOP 不加」「无法确定倒向拦」）。
  const rLoop = lockState(rootInj, TTL, { scopes: injScope, readdir: (d, o) => { throw err('ELOOP') } })
  out.revLoop = { state: rLoop.state, code: rLoop?.code, ok: rLoop.state === 'unknown' && rLoop.code === 'ELOOP' }

  // ── 反向 3：ENOENT 与 EACCES 并存（两个 scope 各抛一个）→ 仍 unknown。
  const rMix = lockState(rootInj, TTL, {
    scopes: scopes([join(rootInj, 's0'), join(rootInj, 's1')]),
    readdir: (d, o) => { if (String(d).endsWith('s0')) throw err('ENOENT'); throw err('EACCES') },
  })
  out.revMix = { state: rMix.state, code: rMix?.code, ok: rMix.state === 'unknown' && rMix.code !== 'ENOENT' }

  // ── 反向 4：并存场景给另一个 scope 造真活锁 → live 仍在。
  const rootLive = join(tmp, 'mixlive')
  putLive(join(rootLive, 'live'))
  const rLive = lockState(rootLive, TTL, {
    scopes: [
      ...scopes([join(rootLive, 'live')]),
      { root: join(rootLive, 'gone'), maxDepth: 3, reason: 'gone' },
      { root: join(rootLive, 'unreadable'), maxDepth: 3, reason: 'unreadable' },
    ],
    readdir: (d, o) => {
      if (String(d).includes('gone')) throw err('ENOENT')
      if (String(d).includes('unreadable')) throw err('EACCES')
      return real(d, o)
    },
  })
  out.revMixLive = { state: rLive.state, hasLive: !!rLive.live, ok: rLive.state === 'unknown' && !!rLive.live }

  // ── 反向 5：无 code 的 TypeError 一律 unknown（fail-closed）。
  const rType = lockState(rootInj, TTL, { scopes: injScope, readdir: (d, o) => { throw new TypeError('x') } })
  out.revNoCode = { state: rType.state, code: rType?.code, ok: rType.state === 'unknown' && rType.code === 'UNKNOWN' }
} catch (e) {
  out.error = String((e && e.stack) || e)
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true })
}
process.stdout.write(`${JSON.stringify(out)}\n`)
