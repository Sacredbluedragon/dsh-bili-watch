// C07 退回修复（Astra 2229）真 CLI 对照：--help 零副作用 + 无 --help 正反对照。
// 隔离 DSH_HOME / BILI_WATCH_CACHE / BILI_WATCH_DEPS；离线预加载拦截并计数所有联网尝试。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const LOOK = join(HERE, '..', 'look.mjs')
const OFFLINE = join(HERE, 'c07-offline-net.cjs')
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const listRel = (dir) => {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath || e.path, e.name)).replaceAll('\\', '/'))
    .sort()
}
const added = (before, after) => after.filter((x) => !before.includes(x))

const cases = [
  {
    id: 'help-original-existing-target', args: ['sub', 'bad', '--help', '--format=JSON', '--out=x.zzz'],
    setup: (d) => writeFileSync(join(d, 'x.zzz'), 'KEEP'),
    target: 'x.zzz', targetExpect: 'same', help: true, notice: true, net: 0,
  },
  {
    id: 'help-reversed-existing-target', args: ['sub', 'bad', '--format=JSON', '--out=x.zzz', '--help'],
    setup: (d) => writeFileSync(join(d, 'x.zzz'), 'KEEP'),
    target: 'x.zzz', targetExpect: 'same', help: true, notice: true, net: 0,
  },
  {
    id: 'help-nonexistent-target', args: ['sub', 'bad', '--help', '--format=JSON', '--out=new.zzz'],
    target: 'new.zzz', targetExpect: 'absent', help: true, notice: true, net: 0,
  },
  {
    id: 'help-no-format', args: ['sub', 'bad', '--help', '--out=x.zzz'],
    setup: (d) => writeFileSync(join(d, 'x.zzz'), 'KEEP'),
    target: 'x.zzz', targetExpect: 'same', help: true, notice: true, net: 0,
  },
  {
    id: 'help-missing-target', args: ['sub', '--help', '--format=json', '--out=x.zzz'],
    setup: (d) => writeFileSync(join(d, 'x.zzz'), 'KEEP'),
    target: 'x.zzz', targetExpect: 'same', help: true, notice: true, net: 0,
  },
  {
    id: 'help-bad-format', args: ['sub', 'bad', '--help', '--format=text', '--out=x.zzz'],
    setup: (d) => writeFileSync(join(d, 'x.zzz'), 'KEEP'),
    target: 'x.zzz', targetExpect: 'same', help: true, notice: true, net: 0,
  },
  {
    id: 'help-b23-shortlink', args: ['sub', 'https://b23.tv/abc', '--help', '--format=json', '--out=x.zzz'],
    setup: (d) => writeFileSync(join(d, 'x.zzz'), 'KEEP'),
    target: 'x.zzz', targetExpect: 'same', help: true, notice: true, net: 0,
  },
  {
    id: 'help-comments-existing-target', args: ['comments', 'bad', '--help', '--format=JSON', '--out=x.zzz'],
    setup: (d) => writeFileSync(join(d, 'x.zzz'), 'KEEP'),
    target: 'x.zzz', targetExpect: 'same', help: true, notice: true, net: 0,
  },
  {
    id: 'help-frames-b23-out-dir', args: ['frames', 'https://b23.tv/abc', '--help', '--format=json', '--out=outdir'],
    target: 'outdir', targetExpect: 'absent', help: true, notice: true, net: 0,
  },
  {
    id: 'help-sheet-existing-dir', args: ['sheet', 'BV1xx411c7mD', '--help', '--out=existingDir'],
    setup: (d) => mkdirSync(join(d, 'existingDir')),
    target: 'existingDir', targetExpect: 'dir', help: true, notice: true, net: 0,
  },
  {
    id: 'help-substrip-dryrun', args: ['substrip', 'BV1xx411c7mD', '--dry-run', '--help'],
    target: 'x.zzz', targetExpect: 'absent', help: true, notice: true, net: 0,
  },
  {
    id: 'help-clean-keep-source', args: ['clean', '--help', '--keep-source'],
    setup: (d) => {
      mkdirSync(join(d, 'cache', 'frames', 'BV1aaaaaaaaa'), { recursive: true })
      writeFileSync(join(d, 'cache', 'frames', 'BV1aaaaaaaaa', 'meta.json'), '{"bv":"BV1aaaaaaaaa"}')
    },
    target: 'cache/frames/BV1aaaaaaaaa/meta.json', targetExpect: 'same', help: true, notice: true, net: 0,
  },
  {
    id: 'help-unknown-flag-warning', args: ['sub', 'bad', '--help', '--bogus', '--out=x.zzz'],
    setup: (d) => writeFileSync(join(d, 'x.zzz'), 'KEEP'),
    target: 'x.zzz', targetExpect: 'same', help: true, notice: true, net: 0, stderrIncludes: ['未知参数 --bogus'],
  },
  {
    id: 'help-command-warning', args: ['help', '--format=json'],
    target: 'x.zzz', targetExpect: 'absent', help: true, notice: false, net: 0, stderrIncludes: ['本命令没有统一失败出口'],
  },
  {
    id: 'help-blacklist-retained', args: ['sub', 'bad', '--help', '--format=json', '--out=C:\\Windows\\Temp\\c07-denied.zzz'],
    target: 'x.zzz', targetExpect: 'absent', help: false, notice: false, net: 0, stderrIncludes: ['不能指向系统目录'], rc: 1,
  },
  {
    id: 'no-help-legal-failure-overwrite', args: ['sub', 'bad', '--format=json', '--out=x.zzz'],
    setup: (d) => writeFileSync(join(d, 'x.zzz'), 'KEEP'),
    target: 'x.zzz', targetExpect: 'changed', help: false, notice: false, net: 0, rc: 1,
  },
  {
    id: 'no-help-legal-failure-create', args: ['sub', 'bad', '--format=json', '--out=new.zzz'],
    target: 'new.zzz', targetExpect: 'created', help: false, notice: false, net: 0, rc: 1,
  },
  {
    id: 'no-help-reject-no-write', args: ['comments', 'bad', '--format=text', '--out=reject.json'],
    target: 'reject.json', targetExpect: 'absent', help: false, notice: false, net: 0, rc: 1,
  },
  {
    id: 'no-help-blacklist-reject', args: ['sub', 'bad', '--format=json', '--out=C:\\Windows\\Temp\\c07-denied.zzz'],
    target: 'x.zzz', targetExpect: 'absent', help: false, notice: false, net: 0, rc: 1, stderrIncludes: ['不能指向系统目录'],
  },
]

const root = mkdtempSync(join(tmpdir(), 'bw-c07-help-'))
const results = []
let failed = 0
try {
  for (const c of cases) {
    const work = join(root, c.id)
    mkdirSync(work, { recursive: true })
    if (c.setup) c.setup(work)
    const targetPath = join(work, c.target)
    const beforeFiles = listRel(work)
    const beforeHash = existsSync(targetPath) && !c.targetExpect.includes('dir') ? sha(targetPath) : ''
    const cacheBefore = listRel(join(work, 'cache'))
    const logsBefore = listRel(join(work, 'bili-watch', 'logs'))
    const countFile = join(root, 'meta', c.id + '.net.log')
    const exitFile = join(root, 'meta', c.id + '.net.count')
    mkdirSync(join(root, 'meta'), { recursive: true })
    const r = spawnSync(process.execPath, ['--require', OFFLINE, LOOK, ...c.args], {
      cwd: work, encoding: 'utf8', timeout: 30000,
      env: {
        ...process.env,
        DSH_HOME: work,
        BILI_WATCH_CACHE: join(work, 'cache'),
        BILI_WATCH_DEPS: join(work, 'deps'),
        BILI_WATCH_OUT: '',
        C07_NET_COUNT_FILE: countFile,
        C07_NET_EXIT_FILE: exitFile,
      },
    })
    if (r.error) throw r.error
    const afterFiles = listRel(work)
    const cacheAfter = listRel(join(work, 'cache'))
    const logsAfter = listRel(join(work, 'bili-watch', 'logs'))
    const targetExists = existsSync(targetPath)
    const targetHash = targetExists && !c.targetExpect.includes('dir') ? sha(targetPath) : ''
    const targetState = c.targetExpect === 'dir'
      ? (targetExists ? 'dir' : 'absent')
      : (!targetExists ? 'absent' : (beforeHash ? (targetHash === beforeHash ? 'same' : 'changed') : 'created'))
    const net = existsSync(exitFile) ? Number(readFileSync(exitFile, 'utf8').trim() || '0') : 0
    const stdout = r.stdout || ''
    const stderr = r.stderr || ''
    const expectedRc = c.rc === undefined ? 0 : c.rc
    const checks = {
      rc: r.status === expectedRc,
      help: c.help ? stdout.includes('用法:') : !stdout.includes('用法:'),
      notice: c.notice ? stderr.includes(`（--help 打印全文；暂无 ${c.args[0]} 的子命令帮助。本次没有执行 ${c.args[0]}）`) : !stderr.includes('（--help 打印全文；'),
      target: targetState === c.targetExpect,
      net: net === c.net,
      cacheNoNew: !c.help || added(cacheBefore, cacheAfter).length === 0,
      logsNoNew: !c.help || added(logsBefore, logsAfter).length === 0,
      stderrIncludes: (c.stderrIncludes || []).every((s) => stderr.includes(s)),
    }
    const ok = Object.values(checks).every(Boolean)
    if (!ok) failed++
    results.push({
      id: c.id, args: c.args, ok, checks, rc: r.status, net,
      stdoutBytes: Buffer.byteLength(stdout), stdoutHasHelp: stdout.includes('用法:'),
      stderr: stderr.trim(), target: c.target, targetBeforeHash: beforeHash, targetAfterHash: targetHash, targetState,
      cacheAdded: added(cacheBefore, cacheAfter), logsAdded: added(logsBefore, logsAfter),
      allNewFiles: added(beforeFiles, afterFiles),
    })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.id}  rc=${r.status} net=${net} target=${targetState} cacheAdded=${results.at(-1).cacheAdded.length} logsAdded=${results.at(-1).logsAdded.length}`)
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
const summary = { ok: failed === 0, total: results.length, failed, results }
console.log('C07_HELP_JSON=' + JSON.stringify(summary))
process.exit(failed ? 1 : 0)
