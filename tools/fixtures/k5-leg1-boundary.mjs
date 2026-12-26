// K5 定向探针的外部边界。只用在具名临时目录里的真 fetch-deps CLI 子进程。
import fs from 'node:fs'
import cp from 'node:child_process'
import net from 'node:net'
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import dgram from 'node:dgram'
import { syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { depsLockFile } from '../../lib/plugin-paths.mjs'

const c = JSON.parse(process.env.K5_LEG1_CASE || 'null')
const is = (a, b) => resolve(a) === resolve(b)
const [,, target, ...args] = process.argv
const deps = process.env.BILI_WATCH_DEPS
if (!c || !deps || !basename(c.box).startsWith(c.kind === 'venv' ? 'bw-c146-' : 'bw-c175c177-') ||
    basename(process.argv[1]) !== 'fetch-deps.mjs' || !['venv', 'lock', 'race'].includes(c.kind)) {
  throw Error('K5 边界仅允许指定安装器夹具')
}
const deny = (kind) => { throw Error('K5 拒绝外部调用：' + kind) }
for (const [mod, names] of [[net,['connect','createConnection']],[dns,['lookup','resolve']],[http,['request','get']],
  [https,['request','get']],[tls,['connect']],[dgram,['createSocket']]]) {
  for (const name of names) mod[name] = () => deny('network')
}
net.Socket.prototype.connect = globalThis.fetch = () => deny('network')
for (const method of ['exec','execFile','execSync','execFileSync','fork','spawn','spawnSync']) cp[method] = () => deny(method)

if (c.kind === 'venv') {
  if (target !== 'ocr' || !args.includes('--no-proxy') || !is(deps, join(c.box, 'deps')) ||
      !is(c.preferred, join(c.box, 'bin', 'explicit-python.exe')) ||
      !is(c.fallback, join(c.box, 'bin', 'fallback-python.exe'))) throw Error('C146 子进程未隔离')
  const checked = []
  const retval = (status, stdout = '') => ({ status, stdout, stderr: '', signal: null })
  cp.spawnSync = (cmd, argv) => {
    if (['where', 'which'].includes(cmd) && argv.length === 1) {
      return /^python3?$/.test(argv[0]) ? retval(0, c.fallback) : retval(1)
    }
    if ((cmd === c.preferred || cmd === c.fallback) && argv[0] === '-c' && argv.length === 2) {
      if (argv[1].includes('sys.version_info')) { checked.push(cmd); return retval(0, '3.12') }
      if (argv[1].includes('sys.executable')) return retval(0, cmd)
    }
    return deny('spawnSync:' + basename(cmd))
  }
  // 观测的是真 runLogged 发出的命令。到这里就停，不伪造安装结果、不运行解释器。
  cp.spawn = (cmd, argv) => {
    if (argv?.[0] !== '-m' || argv[1] !== 'venv') return deny('spawn:' + basename(cmd))
    fs.writeSync(1, 'K5_LEG1_VENV=' + JSON.stringify({cmd, args: argv, checked}) + '\n')
    process.exit(0)
  }
} else if (c.kind === 'race') {
  if (target !== 'lockcheck' || !is(deps, join(c.box, 'eexist', 'deps')) ||
      !is(c.lock, depsLockFile())) throw Error('C175 子进程未隔离')
  const write = fs.writeFileSync
  let inserted = false
  fs.writeFileSync = (file, ...args) => {
    if (typeof file !== 'string' || !is(file, c.lock) || inserted) return write(file, ...args)
    // 生产 acquireLock 已读到 absent，恰在它调用真实写操作前让对手占位。
    inserted = true
    write(file, JSON.stringify(c.owner), { encoding: 'utf8', flag: 'wx' })
    try { return write(file, ...args) } catch (e) {
      if (e.code === 'EEXIST') fs.writeSync(2, 'K5_LEG1_SAW_EEXIST\n')
      throw e
    }
  }
} else if (target !== 'lockcheck' || !is(dirname(dirname(deps)), c.box) || basename(deps) !== 'deps') {
  throw Error('C175 lockcheck 子进程未隔离')
}
syncBuiltinESMExports()
