// Offline preloader: no child process, socket, prompt or hardware access escapes this fixture.
import fs from 'node:fs'
import cp from 'node:child_process'
import net from 'node:net'
import tls from 'node:tls'
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import dgram from 'node:dgram'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { syncBuiltinESMExports } from 'node:module'
import { basename, relative, isAbsolute, resolve, sep, join } from 'node:path'

const c = JSON.parse(process.env.K5_CASE)
const fakeUv = c.feedback === 'uv' || c.feedback === 'dll'
const root = process.env.K5_ROOT
if (!root || !isAbsolute(root) || !basename(root).startsWith('k5-installer-') ||
    resolve(process.argv[1]) !== join(root, 'scripts', 'fetch-deps.mjs')) throw Error('isolated copy required')
// Node on Windows needs the real SystemRoot to initialize; hide it before loading the installer.
process.env.SystemRoot = join(root,'sys')
const dry = process.argv.includes('--dry-run'), events = []
const deny = label => { events.push({kind:'blocked',label}); throw Error('fixture blocked ' + label) }
const inside = p => {
  if (p instanceof URL && p.protocol === 'file:') p = fileURLToPath(p)
  if (typeof p !== 'string') return false
  const d = relative(root, resolve(p))
  return !isAbsolute(d) && d !== '..' && !d.startsWith('..' + sep)
}
for (const name of ['existsSync','statSync','lstatSync','readFileSync','readdirSync','realpathSync']) {
  const orig = fs[name]
  fs[name] = (p,...rest) => {
    if (inside(p)) return orig(p,...rest)
    if (name === 'existsSync') return false
    throw Object.assign(Error('outside fixture'), {code:'ENOENT'})
  }
}
for (const name of ['writeFileSync','appendFileSync','renameSync','copyFileSync','mkdirSync','rmSync','unlinkSync','openSync','chmodSync','mkdtempSync']) {
  const orig = fs[name]
  fs[name] = (p,...rest) => {
    if (!inside(p) || (['renameSync','copyFileSync'].includes(name) && !inside(rest[0])) ||
        (dry && !(name === 'openSync' && rest[0] === 'r'))) return deny('write:' + name)
    // 下载反馈样本只允许释放本轮自建的安装锁，拒绝所有产品清理分支。
    if (c.feedback && ['rmSync','unlinkSync'].includes(name) &&
        (resolve(p) !== join(root, '.fetch-deps.lock') || rest[0]?.recursive)) return deny('feedback-delete:' + name)
    return orig(p,...rest)
  }
}
for (const [mod,keys] of [[net,['connect','createConnection']],[tls,['connect']],[dns,['lookup','resolve']],
  [dgram,['createSocket']],[http,['get','request']],[https,['get','request']]]) {
  for (const k of keys) mod[k] = () => deny('network')
}
net.Socket.prototype.connect = globalThis.fetch = () => deny('network')
Object.defineProperty(process,'platform',{value:c.platform ?? 'win32'})
Object.defineProperty(process.stdin,'isTTY',{value:!!c.tty})
readline.createInterface = () => ({question(_p,cb){events.push({kind:'ask'});cb(c.answer || '')},close(){}})
const keys = e => Object.keys(e).filter(k=>/^(?:https?_proxy|all_proxy|bili_watch_proxy|pip_proxy)$/i.test(k)).map(k=>k.toUpperCase()).sort()
function record(kind, opts, args) {
  const env = opts.env || process.env
  const pick = args.indexOf('--proxy')
  events.push({kind,keys:keys(env),arg:pick >= 0,explicitArg:pick >= 0 && args[pick+1] === process.env.K5_EXPLICIT,
    explicitHttp:Object.entries(env).some(([k,v])=>k.toUpperCase() === 'HTTPS_PROXY' && v === process.env.K5_EXPLICIT), keep:env.K5_KEEP === 'yes' && env.NO_PROXY === 'localhost',
    modelEnv:env.HF_HUB_DISABLE_XET === '1' && inside(env.HF_HOME), wheels:args.filter(v=>v.startsWith('nvidia-'))})
}
const initial = keys(process.env)
const stub=(status=0,stdout='')=>({status,stdout,stderr:'',signal:null})
cp.spawnSync = (cmd,args,opts={}) => {
  if (['where','which'].includes(cmd)) {
    record('which:'+args[0],opts,args)
    if (fakeUv && args[0] === 'uv') return stub(0,join(root,'bin','uv'))
    return args[0] === 'nvidia-smi' ? stub(0,join(root,'bin','nvidia-smi')) : stub(1)
  }
  if (fakeUv && cmd === join(root,'bin','uv') && args[0] === 'python' && args[1] === 'find') {
    record('uv-python-find',opts,args);return stub(0,join(root,'bin','python'))
  }
  if (cmd === 'reg' && args[0] === 'query') { record('reg',opts,args); return stub(1) }
  if (basename(cmd) === 'nvidia-smi' && args[0].startsWith('--query-gpu=')) {
    record('gpu',opts,args);return stub(0,c.hardware === false ? '500.0, 4096 MiB' : '530.0, 4096 MiB')
  }
  if (inside(cmd) && args[0] === '-c' && args[1].includes('sys.version_info')) {
    record('python',opts,args);return stub(0,'3.12')
  }
  if (inside(cmd) && args[0] === '-B' && args[1] === '-c') { record('import',opts,args); events.at(-1).venv=cmd.match(/\.venv-(?:asr|ocr)/)?.[0];return stub() }
  if(c.target==='ffmpeg' && inside(cmd) && ['ffmpeg','ffprobe'].includes(basename(cmd)) && args.length===1 && args[0]==='-version'){
    const tool=basename(cmd);record('version',opts,args);events.at(-1).tool=tool
    return {...stub(tool==='ffmpeg' ? c.verRc : 0,'fixture-version\nsecond line'),stderr:'fixture-loader-error'}
  }
  if(c.archive && basename(cmd)==='tar' && args[0]==='-tJf' && inside(args[1])){
    record('archive-list',opts,args);const rows=['pkg/ffmpeg',...(c.missing?[]:['pkg/ffprobe'])]
    while(rows.length<6000)rows.push('item-'+rows.length);return stub(0,rows.join('\n'))
  }
  if (inside(cmd) && args.includes('--probe-gpu')) {
    record('load',opts,args)
    return c.feedback === 'dll' ? { ...stub(9), stderr: 'fixture DLL load failure' } : stub()
  }
  return deny('sync:'+basename(cmd))
}
cp.spawn = (cmd,args,opts={}) => {
  const kind = fakeUv && cmd === join(root,'bin','uv') && args[0] === 'pip' && args[1] === 'install' ? 'uv-pip' :
    args[0] === '-m' && args[1] === 'pip' && args[2] === 'install' && inside(cmd) ? 'pip' :
    args[0] === '-c' && args[1]?.includes('snapshot_download') && inside(cmd) ? 'model' :
    /^curl(?:\.exe)?$/i.test(basename(cmd)) && args.includes('-o') ? 'curl' : ''
  if(c.archive && kind==='curl'){
    const out=args[args.indexOf('-o')+1];if(!inside(out))return deny('archive-output');fs.writeFileSync(out,'fixture')
  }
  const unpack=c.archive && basename(cmd)==='tar' && args[0]==='-xJf' && args[2]==='-C' && inside(args[1]) && inside(args[3])
  if(unpack){for(const f of ['ffmpeg','ffprobe'])fs.writeFileSync(join(args[3],f),'fixture')}
  if (!kind && !unpack) return deny('async:'+basename(cmd))
  record(unpack?'unpack':kind,opts,args)
  const child=new EventEmitter()
  const err = kind === 'model' && c.feedback === 'model'
    ? 'fixture metadata request\nAuthorization: Bearer FIXTURE-FEEDBACK-HEADER\nHfHubHTTPError: HTTP 500 (fixture metadata)\n'
    : kind === 'uv-pip' && c.feedback === 'uv' ? 'fixture uv write failure\n' : ''
  if (err) {
    child.stderr = new PassThrough()
    child.stderr.once('end', () => child.emit('close', kind === 'uv-pip' ? 7 : 1))
    queueMicrotask(() => child.stderr.end(err))
  } else queueMicrotask(()=>child.emit('close', kind === 'pip' || kind === 'uv-pip' || c.archive ? 0 : 1))
  return child
}
for (const k of ['exec','execSync','execFile','execFileSync','fork']) cp[k]=()=>deny(k)
process.on('exit',()=>process.stderr.write('\nK5='+JSON.stringify({events,initial,final:keys(process.env)})+'\n'))
syncBuiltinESMExports()
