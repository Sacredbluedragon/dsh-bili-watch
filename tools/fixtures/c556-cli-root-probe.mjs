/**
 * C555 CLI 层探针：P1/P2 的修复都在 CLI / saveFrames 里，纯函数夹具守不到取根这一步。
 * 本夹具真起 save-frames.mjs 子进程，隔离临时目录 + 自定义缓存根，验：
 *   ① 自定义缓存根（BILI_WATCH_CACHE）下目标落缓存内 → rc≠0 且 stderr 含「缓存内」（P1）
 *   ② 源消失 → rc≠0、回执含「需要重新选择」、目标目录没被建出来（P2-2）
 *   ③ 坏 JSON → rc≠0、提示「不是合法 JSON」（P2-3）
 *   ④ 并发同名另存 → 两份都保住、名字不同、各有独占字节（P2-1）
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, spawn } from 'node:child_process'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI = join(ROOT, 'tools', 'save-frames.mjs')
const T = mkdtempSync(join(tmpdir(), 'c555cli-'))
const out = {}

function run(args, env = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, ...env },
  })
  return { rc: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }
}

try {
  // 顶层 await 需要 async 上下文；整段包在 async IIFE 里。
  await (async () => {
  // 新规则：工作根末段必须是专用名，否则 resolveCacheDir 会再拼一层，现场落到错位置。
  const cache = join(T, 'customcache', SPECIAL_ROOT_NAME)
  const frameDir = join(cache, 'frames', 'x')
  mkdirSync(frameDir, { recursive: true })
  writeFileSync(join(cache, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))       // 根标记（现在不参与认领，写上无害）
  writeFileSync(join(frameDir, '01.jpg'), Buffer.from('CLI-P1-CONTENT'))
  const resultPath = join(T, 'result.json')
  writeFileSync(resultPath, JSON.stringify({ dir: frameDir, files: ['01.jpg'] }))
  const home = join(T, 'home')
  mkdirSync(home, { recursive: true })
  const env = { BILI_WATCH_CACHE: cache, DSH_HOME: home }

  // ① P1：目标落自定义缓存内 → 拒绝、不建目录
  const toInside = join(cache, 'out')
  const r1 = run(['--result', resultPath, '--pick', '0', '--to', toInside], env)
  out.p1 = {
    rc: r1.rc, hasCacheWord: /缓存(根)?内|可清理的缓存/.test(r1.err),
    dirNotCreated: !existsSync(toInside), err: r1.err,
  }

  // ①对照：缓存外目标仍可用
  const toOutside = join(T, 'proj')
  const r1ok = run(['--result', resultPath, '--pick', '0', '--to', toOutside], env)
  out.p1.outsideWorks = r1ok.rc === 0 && existsSync(join(toOutside, '01.jpg'))

  // ② P2-2：源全部消失 → rc≠0、「需要重新选择」、目标目录没建出来
  const goneDir = join(T, 'gone-dir')
  const goneResult = join(T, 'gone.json')
  writeFileSync(goneResult, JSON.stringify({ dir: goneDir, files: ['01.jpg', '02.jpg'] }))
  const toGone = join(T, 'proj-gone')
  const r2 = run(['--result', goneResult, '--pick', '0,1', '--to', toGone], env)
  out.p2missing = {
    rc: r2.rc, hasRepick: /需要重新选择/.test(r2.err),
    dirNotCreated: !existsSync(toGone), err: r2.err,
  }

  // ③ P2-3：坏 JSON → rc≠0、提示「不是合法 JSON」
  const badJson = join(T, 'bad.json')
  writeFileSync(badJson, '{ this is not json')
  const r3 = run(['--result', badJson, '--pick', '0', '--to', join(T, 'proj-bad')], env)
  out.p2json = { rc: r3.rc, hasHint: /不是合法 JSON/.test(r3.err), err: r3.err }

  // ④ P2-1：并发同名另存 → 两份都在、名字不同、字节各自完整
  const manyDir = join(T, 'many')
  mkdirSync(manyDir, { recursive: true })
  writeFileSync(join(manyDir, 'a.jpg'), Buffer.from('CONCURRENT-A'))
  const manyResult = join(T, 'many.json')
  writeFileSync(manyResult, JSON.stringify({ dir: manyDir, files: ['a.jpg'] }))
  const toConc = join(T, 'proj-conc')
  // 真并发：两个进程同时起（spawn 非阻塞），不是 spawnSync 顺序执行——
  // 顺序执行测不到 spareName→copy 的竞态窗口，P2-1 扰动就转不了红。
  const runAsync = () => new Promise((resolve) => {
    const c = spawn(process.execPath,
      [CLI, '--result', manyResult, '--pick', '0', '--to', toConc],
      { cwd: ROOT, env: { ...process.env, ...env } })
    let err = ''
    c.stderr.on('data', (d) => { err += d })
    c.on('close', (code) => resolve({ rc: code, err }))
    c.on('error', () => resolve({ rc: -1, err: 'spawn error' }))
  })
  const [c1, c2] = await Promise.all([runAsync(), runAsync()])
  const names = existsSync(toConc) ? readdirSync(toConc).sort() : []
  const contents = names.map((n) => readFileSync(join(toConc, n), 'utf8'))
  out.p2concurrent = {
    rc1: c1.rc, rc2: c2.rc,
    count: names.length, distinct: new Set(names).size === names.length,
    allIntact: contents.length >= 2 && contents.every((c) => c === 'CONCURRENT-A'),
    names,
  }
  })()
} catch (e) {
  out.err = String(e?.stack || e)
} finally {
  try { rmSync(T, { recursive: true, force: true }) } catch {}
}
console.log(JSON.stringify(out))
