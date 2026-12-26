/**
 * c236b CLI 回收站隔离 preload（2026-12-04，回收站污染修复）。
 *
 * 用法：node --import <本文件 file://URL> tools/look.mjs clean --all --recycle ...
 *
 * 接缝：lib/recycle.mjs:177 明写「probe 注入只用于判据隔离环境依赖，生产调用一律走
 *   defaultProbe」。defaultProbe 是一个 export const 对象，deletePaths 每次调用时读
 *   `opts.probe || defaultProbe` 的属性——所以预载时 mutate 它的三个方法即可让整条 CLI
 *   删除链走 stub，**产品代码零改动**，也不用为测试开环境变量分支。
 *
 * 行为与真实回收站等价但不碰系统回收站：
 *   · recycle 成功 → 让文件从原位置消失（等价 recycleOne），并把调用记到
 *     BILI_WATCH_RECYCLE_PROBE_LOG 指向的 jsonl，供判据直接数「删了几项」；
 *   · 不设容量闸（capacityMB→null）、binCount 恒 0，避免 stub 环境被判溢出。
 *
 * 只在 c236b 起的 CLI 子进程里加载，夹具进程与其它判据不受影响。
 */
import { rmSync, appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 默认改产品树的 defaultProbe；等效修前态副本用 BILI_WATCH_RECYCLE_MODULE 指向副本里的
// recycle.mjs（副本 look.mjs import 的是它自己的 lib，两个 ESM 实例不共享）。
const modulePath = process.env.BILI_WATCH_RECYCLE_MODULE
  || join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'recycle.mjs')
const { defaultProbe } = await import(pathToFileURL(modulePath).href)

const log = process.env.BILI_WATCH_RECYCLE_PROBE_LOG
defaultProbe.capacityMB = () => null
defaultProbe.binCount = () => ({ ok: true, count: 0, size: 0 })
defaultProbe.recycle = (p) => {
  // 模拟回收成功：原位消失（等价真实 recycleOne），只删夹具自建的临时目录。
  try { rmSync(p, { recursive: true, force: true }) } catch {}
  if (log) {
    try { appendFileSync(log, JSON.stringify({ path: String(p) }) + '\n', 'utf8') } catch {}
  }
  return { ok: true }
}
