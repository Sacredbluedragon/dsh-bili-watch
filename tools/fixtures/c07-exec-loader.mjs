// C07 通用成功夹具的 ESM loader：只把 lib/exec.mjs 换成带 yt-dlp 替身的同接口 shim。
// 其它模块（含 look.mjs 的入口、渲染、缓存、清理）一律按真实源码加载。
import { readFileSync } from 'node:fs'

const SHIM = new URL('./c07-exec-shim.mjs', import.meta.url)

export async function load(url, context, nextLoad) {
  if (/\/lib\/exec\.mjs$/.test(url)) {
    return { format: 'module', source: readFileSync(SHIM, 'utf8'), shortCircuit: true }
  }
  return nextLoad(url, context)
}
