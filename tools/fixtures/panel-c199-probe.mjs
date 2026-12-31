// C199 夹具：把 client.js 的 lockNote 原样抠出来真跑。
// 0.4.11 扩到六条：跨进程锁样本 / 缺字段兜底 / 两处判定同源 / 回包字段存在 / 原有四条不许丢。
// 夹具只给原始返回值，结论由 verify.mjs 的判据自己算。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const src = readFileSync(join(ROOT, 'client.js'), 'utf8')
const idx = readFileSync(join(ROOT, 'index.js'), 'utf8')
const depSource=readFileSync(join(ROOT,'lib/dependency-panel.mts'),'utf8')
const statusSource=readFileSync(join(ROOT,'lib/host-panel-status.mjs'),'utf8')

import { panelBundleExports } from './panel-bundle-exports.mjs'
const {lockNote:good}=panelBundleExports(src,['lockNote'])
const legacy = new Function(`return (function lockNote(st) { return '' })`)()

const one = { downloading: ['ffmpeg'], download: {} }
const two = { downloading: ['ffmpeg', 'asr'], download: { why: '拿不到 .part 文件' } }
const AT = 1799750000000

console.log(JSON.stringify({
  // 原有四条（不许丢）
  empty: good({}),
  emptyArr: good({ downloading: [] }),
  nullSt: good(null),
  one: good(one),
  two: good(two),
  noDownloadObj: good({ downloading: ['model'] }),
  legacyTwo: legacy(two),
  srcUsesFn: src.includes('lockNote(st) ? h('),
  srcNoteAttr: /lockNote\(st\) \? h\(["']div["'], \{ ["']data-bl-note["']: ["']["'] \}/.test(src),

  // ① 跨进程锁样本：面板要能看见「谁占着」
  cross: good({ lock: { pid: 4242, target: 'deps-migration', startedAt: AT } }),
  // ② 缺字段兜底：target 空 → 目标未知、startedAt 0 → 未知时间、整把锁缺字段也不许编
  crossNoTarget: good({ lock: { pid: 4242, target: '', startedAt: AT } }),
  crossNoTime: good({ lock: { pid: 4242, target: 'deps-migration', startedAt: 0 } }),
  crossMinimal: good({ lock: { pid: 4242 } }),
  // 锁优先于本进程 downloading（不给锁让位就是又看不见跨进程）
  crossPriority: good({ lock: { pid: 4242, target: 'deps-migration', startedAt: AT }, downloading: ['ffmpeg'] }),
  crossNull: good({ lock: null, downloading: ['ffmpeg'] }),

  // ③ 同源静态：前端优先读 st.lock；后端 /status 复用 downloadLockBusy()（不另写一套判定）
  srcClientReadsLock: /(?:st\s*&&\s*st\.lock|st\?\.lock)/.test(src) && /另一个进程正在装依赖/.test(src),
  srcStatusLockField: /lock:lock\?\{pid:lock\.pid\?\?null,target:lock\.target\?\?'',startedAt:lock\.startedAt\?\?0\}:null/.test(depSource) &&
    /\.\.\.dependencies/.test(statusSource),
  srcStatusUsesBusy: (() => {
    const at=idx.indexOf('const statusPorts='),end=idx.indexOf('return mountPanelRoute({',at)
    if(at<0||end<at)return false
    const seg=idx.slice(at,end)
    return seg.includes('busyRead=downloadLockBusy()')&&seg.includes('panelDependencies(fresh,()=>credentialRead,()=>busyRead)')&&
      /await p\.dependencies\(fresh\)/.test(statusSource)&&/status:async \(\{url,send\}\)=>send\(200,await panelStatus\(statusPorts,/.test(idx)
  })(),
  // 两处判定同源：downloadLockBusy 的函数体里只有 depsLockVerdict 这一条三态判定
  srcBusySameVerdict: (() => {
    const at = idx.indexOf('function downloadLockBusy(')
    if (at < 0) return false
    const seg = idx.slice(at, at + 700)
    const shared = readFileSync(new URL('../../lib/deps-lock.mjs', import.meta.url), 'utf8')
    const inspect = shared.split('export function inspectDepsLockFile(')[1] || ''
    return seg.includes('inspectDepsLockFile(DEPS_LOCK_FILE)') && seg.includes("info.state === 'live'") &&
      inspect.includes('depsLockVerdict(cur,') && inspect.includes("v.state === 'live'")
  })(),
}))
