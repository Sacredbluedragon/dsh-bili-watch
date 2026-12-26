// 裸入口观察钩子（2026-12-11，Astra 0029 批准）。
//
// 为什么需要它：主闸裸命令要在「一条判据都没跑」的前提下 exit 2 打印用法。
//   这个性质不能靠「耗时短」推断 —— 一条判据可能在 50ms 内跑完并假绿。
//   必须在判据真正启动的位置上直接观察。
//
// 做法：--require 预载本文件（CJS，ESM 入口也会先跑它），做两件事：
//   ① 包一层 child_process 的六个启动函数，任何子进程启动都记一行 SPAWN；
//   ② 包一层 process.exit，退出时记录退出码，并带上调用栈里的行号。
//   判据读记录文件：有 EXIT 无 SPAWN = 「退出了、且没启动任何东西」的直接证据。
//
// 为什么不用纯 JS 计时：见上。为什么不用 ESM loader hook：实测 `--import` 在 Windows
//   上要求 file:// URL，多绕一层还容易受路径格式影响；--require 走 CJS，两条入口通吃。
'use strict'

const fs = require('node:fs')
const cp = require('node:child_process')

const LOG = process.env.BW_BARE_ENTRY_LOG
const guard = process.env.BW_BARE_ENTRY_GUARD === '1'
const rec = (line) => {
  // 记录失败不抛：钩子的存在不能让被测对象的行为发生变化。
  // 环境变量没给就不记，判据那边会因为「记录文件不存在」而红 —— 那是正确的失败方向。
  if (!LOG) return
  try { fs.appendFileSync(LOG, line + '\n', 'utf8') } catch {}
}

rec('PRELOAD')

// 自证期间置位：自证那一步自己也会启动一个空进程，它记成 SELFSPAWN 而不是 SPAWN，
//   否则判据「SPAWN 必须为 0」会被自己的自证动作打红。
let inSelfCheck = false

for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']) {
  const orig = cp[name]
  if (typeof orig !== 'function') continue
  cp[name] = function (...args) {
    // 只记命令行首段，够判据认出「启动了子进程」，不把整份 argv 铺开。
    rec((inSelfCheck ? 'SELFSPAWN:' : 'SPAWN:') + name + ':' + String(args[0]).slice(0, 160))
    if (guard && !inSelfCheck) process.exit(97)
    return orig.apply(this, args)
  }
}

// 自证（关键）：判据是靠「SPAWN 记录为空」来断言「没启动判据」的。
//   如果钩子根本没生效、或者记录写不进去，SPAWN 也是空的 —— 判据会假绿。
//   所以这里真启动一个空进程，走的是上面刚包好的那条路：
//   SELFSPAWN 出现 ⇔ 包装生效；SELFCHECK:ok 出现 ⇔ 预载生效 + 落盘生效。三件事一次证完。
//   判据据此区分「干净的没有」与「失效的没有」。
inSelfCheck = true
try {
  const child = cp.spawnSync(process.execPath, ['-e', '0'], { timeout: 15000 })
  if (child.status !== 0) throw child.error || new Error(`self-check rc=${child.status}`)
  rec('SELFCHECK:ok')
} catch (e) {
  rec('SELFCHECK:failed:' + String((e && e.message) || e).slice(0, 120))
} finally {
  inSelfCheck = false
}

const origExit = process.exit
process.exit = function (code) {
  const lines = new Error().stack.split('\n').slice(1, 6)
    .map((l) => (/:(\d+):\d+/.exec(l) || [])[1])
    .filter(Boolean)
  rec('EXIT:' + code + ':lines=' + lines.slice(0, 3).join(','))
  return origExit.call(this, code)
}

if (guard) {
  const { join } = require('node:path')
  const { pathToFileURL } = require('node:url')
  const { register, registerHooks, syncBuiltinESMExports } = require('node:module')
  syncBuiltinESMExports()

  // 只在 C710 子进程拦截判据。保留 check-run 的其余导出，让主闸照常解析参数。
  // 即使帮助分支失效，第一次调用 check 就硬退出，判据体从未被接收或执行。
  const checkerUrl = pathToFileURL(join(__dirname, '..', 'check-run.mjs')).href
  const source = `
    export * from ${JSON.stringify(checkerUrl + '?entry-probe-original')}
    import { appendFileSync } from 'node:fs'
    const record = (line) => appendFileSync(process.env.BW_BARE_ENTRY_LOG, line + '\\n')
    record('CHECKER_GUARD_READY')
    export function makeChecker() {
      return (name) => {
        record('CHECK:' + name)
        process.exit(97)
      }
    }
  `
  const guardedModule = { format: 'module', shortCircuit: true, source }
  if (registerHooks) {
    registerHooks({ load: (url, context, nextLoad) =>
      url === checkerUrl ? guardedModule : nextLoad(url, context) })
  } else {
    // Node 22.0–22.14 只有异步 loader 注册 API。
    register('data:text/javascript,' + encodeURIComponent(`
      export function load(url, context, nextLoad) {
        return url === ${JSON.stringify(checkerUrl)} ? ${JSON.stringify(guardedModule)} : nextLoad(url, context)
      }
    `))
  }
}
