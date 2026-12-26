// issue #23：安装器脚本的平台资格真跑（darwin 模拟）。
// 不联网、不实装：只跑 --dry-run，并在隔离 DSH_HOME / BILI_WATCH_DEPS 下观察退出码与输出。
// 红法：拿掉 scripts/fetch-deps.mjs 顶部的 cuda 平台闸，cuda --dry-run 会 rc=0 并打印安装计划。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const tmp = mkdtempSync(join(tmpdir(), 'c23-darwin-'))
const preload = join(tmp, 'darwin-preload.mjs')
writeFileSync(preload, "Object.defineProperty(process, 'platform', { value: 'darwin' })\n", 'utf8')
const env = {
  ...process.env,
  DSH_HOME: join(tmp, 'dsh'),
  BILI_WATCH_DEPS: join(tmp, 'deps'),
  NO_COLOR: '1',
}
const run = (args) => {
  const r = spawnSync(process.execPath, [
    '--import', pathToFileURL(preload).href,
    join(root, 'scripts/fetch-deps.mjs'), ...args,
  ], { encoding: 'utf8', timeout: 120000, env })
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}`.trim(), err: r.error ? String(r.error.message || r.error) : '' }
}
let cuda, all, isolatedHomeCreated
try {
  cuda = run(['cuda', '--dry-run'])
  all = run(['all', '--gpu', 'yes', '--dry-run'])
  isolatedHomeCreated = existsSync(join(tmp, 'dsh')) || existsSync(join(tmp, 'deps'))
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}
const j = { cuda, all, isolatedHomeCreated }
console.log('C23_DARWIN_JSON=' + JSON.stringify(j))
