/**
 * C1544 夹具的子进程预加载：在 look.mjs 真正启动之前截获 index.js 交给它的 argv。
 *
 * 为什么在子进程里截、不在父进程 patch spawn：
 *   lib/exec.mjs 用 `import { spawn } from 'node:child_process'` 拿的是链接期快照，
 *   父进程后改 child_process.spawn 影响不到它（实测 binding 仍是原函数）。
 *   而 `--import` 预加载会在**每个**子进程里先跑，正是「argv 真的传到了子进程」的现场。
 *
 * 只拦 look.mjs：其它子进程（面板登录、taskkill 之类）照常执行。
 * BW_FAKE_OUT_CHARS>0 时往 stdout 打指定长度正文再退出——用来验宿主截断（full / head）。
 */
import fs from 'node:fs'

const LOG = process.env.BW_ARGV_LOG
const script = process.argv[1] || ''
if (process.env.BW_INTERCEPT_LOOK === '1' && LOG && /look\.mjs$/.test(script)) {
  try {
    fs.appendFileSync(LOG, JSON.stringify({ argv: process.argv.slice(2) }) + '\n')
  } catch {}
  const n = Number(process.env.BW_FAKE_OUT_CHARS || 0)
  if (Number.isFinite(n) && n > 0) {
    try { process.stdout.write('A'.repeat(n)) } catch {}
  }
  process.exit(0)
}
