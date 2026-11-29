/**
 * 凭证：文件在哪、什么算「一份完整凭证」、旧位置那一次迁移。
 *
 * 2026-10-31：这三件事原来在 index.js（resolveCredPath）与 tools/look.mjs（credFor 的
 *   迁移分支）各写一份，四字段清单更是散在三个地方（index 的迁移判据、index 的 credState、
 *   look 的 loadCred）。两份实现的差别只有「怎么告诉用户」——index 要静默（面板靠 /status 展示
 *   凭证状态），look 要往 stderr 打一行提示——所以照 lib 的规矩拆开：
 *   **lib 只做行为并返回结构化结果，文案归调用方。**
 *
 * 位置规则（别再改回去）：
 *   只认自己这一份 $DSH_HOME/bili-watch/credential.json；没有就从 <deps>/credential.json
 *   迁一次；都没有就是未登录（匿名请求）。以前那套「跟随同机另一个 B 站工具写的凭证」的
 *   mtime 仲裁已经整套拿掉——那个目录只在特定机器上存在，用户侧是死分支，却把本机概念写进了公开源码。
 *
 * 迁移规则：迁移前先解析 JSON 并校验必填字段，
 *   残缺该拒就拒（继续用旧路径），不把坏凭证原样搬到新路径；只有真写成功才返回新路径。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeJsonAtomic } from './config.mjs'

/** 一份「能拿去请求」的凭证必须齐的字段。少任何一个都算残缺：残缺凭证会让部分接口静默返回空数据，
 *  比匿名更难排查（A-4 / W-28 的由来）。 */
export const CRED_FIELDS = ['sessdata', 'bili_jct', 'buvid3', 'buvid4']

/** 缺哪些字段（空数组 = 齐全）。不判断文件、不读盘，纯判据。 */
export function missingCredFields(obj) {
  return CRED_FIELDS.filter((k) => !obj?.[k])
}

/**
 * 两份凭证的位置。`deps` 由调用方给——两个入口的 DEPS 解析（包外/环境变量/包内）各自不同，
 * 属于它们自己的知识，不属于凭证。
 * @param {string} deps
 * @returns {{ shared: string, legacy: string }}
 */
export function credPaths(deps) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return {
    shared: join(home, 'bili-watch', 'credential.json'),
    legacy: join(deps, 'credential.json'),
  }
}

/**
 * 读一份凭证并校验。**不打印任何东西**——文案由调用方决定（见文件头）。
 * @param {string} path
 * @returns {{ ok: true, value: any } | { ok: false, why: 'enoent'|'unreadable'|'bad-json'|'incomplete', missing?: string[], message?: string, value?: any }}
 */
export function readCred(path) {
  let raw
  try {
    raw = readFileSync(path, 'utf8')
  } catch (e) {
    return { ok: false, why: e?.code === 'ENOENT' ? 'enoent' : 'unreadable', message: String(e?.message || e) }
  }
  let j
  try {
    j = JSON.parse(raw)
  } catch (e) {
    return { ok: false, why: 'bad-json', message: String(e?.message || e) }
  }
  const missing = missingCredFields(j)
  if (missing.length) return { ok: false, why: 'incomplete', missing, value: j }
  return { ok: true, value: j }
}

/**
 * 取「这次该用哪份凭证」，顺带做一次旧路径迁移。
 *
 * 返回值里 `path` 是**调用方该去读/写的路径**，`cred` 是迁移时顺手读出来的那份（没有就是 null）：
 *
 *   - shared 已存在        → { path: shared, cred: null, moved: false, sharedExists: true }
 *                            （不在这里读它：index 侧一直只看存在性，读内容的是它自己的 credState）
 *   - legacy 有一份好凭证  → 复制到 shared（0600），path=shared、moved=true
 *   - legacy 残缺/坏 JSON  → { path: legacy, cred: null, problem }（继续用旧的，不搬坏数据）
 *   - legacy 写 shared 失败 → { path: legacy, cred: <旧那份>, problem:'write-failed' }
 *                            （凭证本身是好的，照旧能用；只是这次没搬成，两个入口都不该因此变成未登录）
 *   - 两份都没有           → { path: shared, cred: null, sharedExists: false }
 *
 * @param {{ shared: string, legacy: string }} paths
 */
export function adoptLegacyCred({ shared, legacy }) {
  if (existsSync(shared)) return { path: shared, cred: null, moved: false, sharedExists: true }
  if (!existsSync(legacy)) return { path: shared, cred: null, moved: false, sharedExists: false }
  const r = readCred(legacy)
  if (!r.ok) {
    return { path: legacy, cred: null, moved: false, sharedExists: false, problem: r.why, missing: r.missing, message: r.message }
  }
  try {
    mkdirSync(dirname(shared), { recursive: true })
    // 改走原子写，mode 交给 writeJsonAtomic（tmp 建时 0600 + rename 前 chmod tmp）。
    //   原来「写完再 chmod 目标」那一步删掉了 —— rename 是 inode 替换，旧目标的权限不参与，它是空转；
    //   更要紧的是它多一条失败路径：文件若在这两步之间被删，chmod 就 ENOENT 抛，把「搬成功了」报成失败。
    writeJsonAtomic(shared, r.value, 2, { mode: 0o600 })
    return { path: shared, cred: r.value, moved: true, sharedExists: false }
  } catch (e) {
    return { path: legacy, cred: r.value, moved: false, sharedExists: false, problem: 'write-failed', message: String(e?.message || e) }
  }
}

/**
 * 只读地判断「这次运行时真正会读哪份凭证，以及那份能不能用」。
 *
 * 2026-11-28（0.4.21 A）：与 adoptLegacyCred 用同一套选份规则，但**纯只读**——
 *   不迁移、不写盘，doctor 可以调它而不破坏「本地只读」契约。
 *   为什么需要它：doctor 以前遍历 shared/legacy，两处任一「齐字段且没过 30 天」就判绿，
 *   于是「shared 残缺 + legacy 完整」会被判绿，可运行时因为 shared 存在（残缺）
 *   只用 shared，实际是匿名态——判据和运行时用了两份不同的口径。
 *
 * 选份规则（逐字对齐 adoptLegacyCred 的分支顺序）：
 *   · shared 存在          → 读 shared（哪怕它残缺）；ok=readCred(shared).ok
 *   · shared 无 + legacy 有 → adoptLegacyCred 会把完整 legacy 迁到 shared，
 *                             最终读的内容就是 legacy 那份；ok=readCred(legacy).ok
 *   · 两处都无             → ok=false
 *
 * @param {{ shared: string, legacy: string }} paths
 * @returns {{ ok: boolean, path: string, why?: string, missing?: string[], migrated?: boolean }}
 */
export function runtimeCredPick({ shared, legacy }) {
  if (existsSync(shared)) {
    const r = readCred(shared)
    return r.ok ? { ok: true, path: shared } : { ok: false, path: shared, why: r.why, missing: r.missing }
  }
  if (existsSync(legacy)) {
    const r = readCred(legacy)
    // 完整时 adoptLegacyCred 复制到 shared 再读，内容即这份；残缺时它继续用 legacy。
    return r.ok ? { ok: true, path: shared, migrated: true } : { ok: false, path: legacy, why: r.why, missing: r.missing }
  }
  return { ok: false, path: shared, why: 'enoent' }
}

/**
 * 从 poll 响应的 Set-Cookie 里挑登录需要的几个 cookie。
 * 两个入口（面板内扫码 / CLI 的 --poll）逐字相同，2026-10-31 收进来。
 * @param {string[]} list Set-Cookie 头（每条可能带 Path/Expires 等后缀）
 */
export function pickLoginCookies(list) {
  const jar = {}
  const want = { SESSDATA: 'sessdata', bili_jct: 'bili_jct', DedeUserID: 'dedeuserid', buvid3: 'buvid3', buvid4: 'buvid4' }
  for (const raw of list ?? []) {
    const first = String(raw).split(';')[0] || ''
    const i = first.indexOf('=')
    if (i <= 0) continue
    const k = first.slice(0, i).trim()
    const v = first.slice(i + 1).trim()
    if (want[k] && v) jar[want[k]] = v
  }
  return jar
}

/**
 * poll 往往只给 buvid3，buvid4 走 finger/spi 补。
 *
 * 两个入口的实现逐字相同，只有超时值不同——而超时值本身是**各侧自己的知识**：
 * 面板侧要与同文件的 QR_GEN / QR_POLL 保持一致（8 秒，超过 8 秒前端已经在转圈）；
 * CLI 侧是 --poll 循环里每轮一次，统一 15 秒（M-04 的由来）。所以收函数、收参数，不收默认值。
 *
 * @param {Record<string, string>} jar
 * @param {{ timeoutMs: number, ua: string, spi: string }} opts
 */
export async function fillBuvids(jar, { timeoutMs, ua, spi }) {
  if (jar.buvid3 && jar.buvid4) return jar
  try {
    const r = await fetch(spi, { headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(timeoutMs) })
    const j = await r.json()
    if (!jar.buvid3 && j?.data?.b_3) jar.buvid3 = j.data.b_3
    if (!jar.buvid4 && j?.data?.b_4) jar.buvid4 = j.data.b_4
  } catch {}
  return jar
}
