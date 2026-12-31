#!/usr/bin/env node
// R 原型：可靠落盘的发版命令包装器。
// 关键点：逐块同步写 fd，子进程 close 后写最终标记再关闭；不 createWriteStream，不在写完前 process.exit。
// 用法：node release-log.mjs --log <file> [--cwd <dir>] [--redact] [--timeout <ms>] [--encoding auto|utf8|gbk] -- <cmd> [args...]
// 输出行尾带 [out] / [err] 标记，便于分流；auto 会识别 UTF-8 / GBK（Windows PowerShell 5.1 在 windowsHide:true 下默认 GBK）。
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { TextDecoder } from 'node:util'

const argv = process.argv.slice(2)
const sep = argv.indexOf('--')
if (sep < 0) {
  console.error('用法：node release-log.mjs --log <file> [--cwd <dir>] [--redact] [--timeout <ms>] [--encoding auto|utf8|gbk] -- <cmd> [args...]')
  process.exit(64)
}
const opts = { log: '', cwd: '', redact: false, timeout: 0, encoding: 'auto' }
for (let i = 0; i < sep; i += 1) {
  const a = argv[i]
  if (a === '--redact') opts.redact = true
  else if (a === '--log' && i + 1 < sep) { opts.log = argv[++i] }
  else if (a === '--cwd' && i + 1 < sep) { opts.cwd = argv[++i] }
  else if (a === '--timeout' && i + 1 < sep) { opts.timeout = Number(argv[++i]) || 0 }
  else if (a === '--encoding' && i + 1 < sep) { opts.encoding = String(argv[++i]).toLowerCase() }
  else { console.error('未知参数：' + a); process.exit(64) }
}
const cmd = argv[sep + 1]
const args = argv.slice(sep + 2)
if (!opts.log || !cmd) { console.error('缺少 --log 或命令'); process.exit(64) }
if (!['auto', 'utf8', 'gbk'].includes(opts.encoding)) { console.error('未知编码：' + opts.encoding); process.exit(64) }

function isAscii(buf) {
  for (let i = 0; i < buf.length; i += 1) if (buf[i] >= 0x80) return false
  return true
}
function classifyUtf8(buf) {
  let i = 0
  while (i < buf.length) {
    const b = buf[i]
    if (b < 0x80) { i += 1; continue }
    let need
    if (b >= 0xC2 && b <= 0xDF) need = 1
    else if (b >= 0xE0 && b <= 0xEF) need = 2
    else if (b >= 0xF0 && b <= 0xF4) need = 3
    else return 'invalid'
    if (i + need >= buf.length) return 'incomplete'
    for (let j = 1; j <= need; j += 1) {
      if ((buf[i + j] & 0xC0) !== 0x80) return 'invalid'
    }
    i += need + 1
  }
  return 'valid'
}
// 3/4 字节 UTF-8 序列 GBK 不可能产出；仅 2 字节序列与 GBK 重叠（如 GBK「一」d2 bb
// 恰好是合法 UTF-8 U+04BB），不能靠「是否合法 UTF-8」判编码。
function hasMultiByteUtf8Sequence(buf) {
  for (let i = 0; i < buf.length; i += 1) {
    const b = buf[i]
    if (b >= 0xE0 && b <= 0xEF && i + 2 < buf.length) {
      const b1 = buf[i + 1], b2 = buf[i + 2]
      if ((b1 & 0xC0) === 0x80 && (b2 & 0xC0) === 0x80 &&
          !(b === 0xE0 && b1 < 0xA0) && !(b === 0xED && b1 >= 0xA0)) return true
    } else if (b >= 0xF0 && b <= 0xF4 && i + 3 < buf.length) {
      const b1 = buf[i + 1], b2 = buf[i + 2], b3 = buf[i + 3]
      if ((b1 & 0xC0) === 0x80 && (b2 & 0xC0) === 0x80 && (b3 & 0xC0) === 0x80 &&
          !(b === 0xF0 && b1 < 0x90) && !(b === 0xF4 && b1 > 0x8F)) return true
    }
  }
  return false
}
function createDecoder(enc) {
  if (enc !== 'auto') {
    const td = new TextDecoder(enc)
    return {
      mode: enc,
      push: (buf) => td.decode(buf, { stream: true }),
      end: () => td.decode(),
    }
  }
  const utf8 = new TextDecoder('utf-8')
  const gbk = new TextDecoder('gbk')
  const td = { mode: null }
  let buffered = Buffer.alloc(0)
  // 按整行判编码：避免 chunk 切断多字节序列造成 U+FFFD，也避免单块首字节误锁。
  // 优先 GBK：Windows PowerShell 5.1 在 windowsHide:true 下默认 GBK；
  // 只有出现 3/4 字节 UTF-8 序列（GBK 不可能产出）才判 UTF-8。
  function decodeLine(line) {
    if (td.mode === 'utf8') return utf8.decode(line, { stream: true })
    if (td.mode === 'gbk') return gbk.decode(line, { stream: true })
    if (isAscii(line)) return line.toString('ascii')
    if (classifyUtf8(line) === 'valid' && hasMultiByteUtf8Sequence(line)) {
      td.mode = 'utf8'
      return utf8.decode(line, { stream: true })
    }
    td.mode = 'gbk'
    return gbk.decode(line, { stream: true })
  }
  return {
    get mode() { return td.mode || 'undecided' },
    push(chunk) {
      buffered = Buffer.concat([buffered, chunk])
      let out = ''
      let idx
      while ((idx = buffered.indexOf(0x0A)) >= 0) {
        const line = buffered.subarray(0, idx + 1)
        buffered = buffered.subarray(idx + 1)
        out += decodeLine(line)
      }
      // 超长无换行输出：在最后一个 ASCII 边界切出安全前缀，防止缓冲无界增长或切断多字节。
      if (buffered.length > 65536) {
        let safe = buffered.length - 1
        while (safe > 0 && buffered[safe] >= 0x80) safe -= 1
        if (safe > 0) {
          const head = buffered.subarray(0, safe)
          buffered = buffered.subarray(safe)
          out += decodeLine(head)
        }
      }
      return out
    },
    end() {
      let tail = ''
      if (buffered.length) tail = decodeLine(buffered)
      buffered = Buffer.alloc(0)
      if (td.mode === 'utf8') return tail + utf8.decode()
      if (td.mode === 'gbk') return tail + gbk.decode()
      return tail
    },
  }
}
const encoding = opts.encoding

// 敏感键统一口径：长键在前避免被短键前缀截走；同时覆盖 JSON 键、key=value、环境变量与 CLI 参数。
const SECRET_KEY = '(?:client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|password|passwd|secret|api[_-]?key|apikey|token|credentials?|authorization)'
const JSON_SECRET = new RegExp(`(["'])(${SECRET_KEY})\\1(\\s*:\\s*)(["'])([^"']*)\\4`, 'gi')
const KV_QUOTED_SECRET = new RegExp(`\\b(${SECRET_KEY})(\\s*[:=]\\s*)(["'])([^"']*)\\3`, 'gi')
const KV_BARE_SECRET = new RegExp(`\\b(${SECRET_KEY})(\\s*[:=]\\s*)(?!["'])([^\\s&"',;}]+)`, 'gi')

function redact(text) {
  return String(text)
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1***:***@')
    // Authorization 裸行与 JSON 引号键两种写法都覆盖
    .replace(/(["']?)((?:(?:Proxy-)?Authorization))\1\s*[:=]\s*(?:(["'])[^"']*\3|[^\r\n]+)/gi, '$1$2$1: ***')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/-]+/g, '$1***')
    // JSON 风格：{"password": "..."} / {"client_secret": "..."}；保留键名与引号，掩掉值
    .replace(JSON_SECRET, '$1$2$1$3$4***$4')
    .replace(KV_QUOTED_SECRET, '$1$2$3***$3')
    // key: value / key=value（不带引号）
    .replace(KV_BARE_SECRET, '$1$2***')
    // 环境变量式（大小写皆可）：BILI_PASS=... / bili_pass=... / DB_PASSWD=...
    .replace(/\b([A-Za-z_][A-Za-z0-9_]*(?:PASS|PASSWORD|PASSWD|TOKEN|SECRET|API[_-]?KEY)\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s]+)/gi, '$1***')
    // OpenAI 风格 key（含短形式）
    .replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, 'sk-***')
    // 命令行空格分隔的凭据参数（值可带引号或以 - 开头）
    .replace(/(^|\s)(--(?:token|password|passwd|secret|api[-_]?key|auth[-_]?token)\s+)(?:"[^"]*"|'[^']*'|[^\s]+)/gi, '$1$2***')
    .replace(/(\/\/[^:\s]+\/:_authToken=)[^\s]+/gi, '$1***')
    .replace(/\b(npm_[A-Za-z0-9]{20,})\b/g, 'npm_***')
    .replace(/\b(SESSDATA|bili_jct|DedeUserID__ckMd5)\s*=\s*[^;\s]+/gi, '$1=***')
}

const logPath = path.resolve(opts.log)
fs.mkdirSync(path.dirname(logPath), { recursive: true })
const fd = fs.openSync(logPath, 'w')

function writeAll(text) {
  const buf = Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8')
  let off = 0
  while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off)
}
function stamp() { return new Date().toISOString() }
const startedAt = Date.now()
const shownCmd = [cmd, ...args].join(' ')
writeAll(`${opts.redact ? redact('[log] start ' + shownCmd) : '[log] start ' + shownCmd}\n`)
writeAll(`[log] startedAt=${stamp()} cwd=${opts.cwd || process.cwd()} pid=${process.pid} encoding=${encoding}\n`)

let finished = false
let timedOut = false
let child = null
const decoders = { out: createDecoder(encoding), err: createDecoder(encoding) }
const pending = { out: '', err: '' }

function emitLine(stream, line) {
  const m = String(line).match(/(\r?\n)$/)
  const body = m ? line.slice(0, -m[1].length) : line
  const text = opts.redact ? redact(body) : body
  // 标记放行尾而不是行首：保留子进程原始行首（现有探针/日志按 ^CHILD_OUT 计数），同时仍能逐行区分流。
  writeAll(`${text} [${stream}]${m ? m[1] : '\n'}`)
}
function emit(stream, text) {
  if (!text) return
  pending[stream] += text
  let idx
  while ((idx = pending[stream].indexOf('\n')) >= 0) {
    const line = pending[stream].slice(0, idx + 1)
    pending[stream] = pending[stream].slice(idx + 1)
    emitLine(stream, line)
  }
}
function flushPending() {
  for (const stream of ['out', 'err']) {
    const tail = decoders[stream].end()
    if (tail) emit(stream, tail)
    if (pending[stream]) {
      // 子进程末尾没有换行时，补一个换行再写最终标记，避免标记粘在最后一行上。
      emitLine(stream, pending[stream] + '\n')
      pending[stream] = ''
    }
  }
}
function finish(code, signal, error) {
  if (finished) return
  finished = true
  if (timer) clearTimeout(timer)
  try { flushPending() } catch (e) { writeAll(`[log] flushError=${e.message}\n`) }
  const realCode = timedOut ? 124 : (code === null || code === undefined ? (error ? 127 : 1) : code)
  writeAll(`[log] finishedAt=${stamp()} exitCode=${realCode} signal=${signal || 'none'} timeout=${timedOut} durationMs=${Date.now() - startedAt} error=${error ? String(error.message || error) : 'none'} encodingResolved=out:${decoders.out.mode},err:${decoders.err.mode}\n`)
  try { fs.closeSync(fd) } catch {}
  process.exitCode = realCode
}

let timer = null
function killChild() {
  if (!child) return
  if (process.platform === 'win32' && child.pid) {
    // Windows 下 child.kill() 只结束直接子进程，npm/git 等孙进程可能残留；用 taskkill /T 结束整棵树。
    try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch {}
  } else {
    try { child.kill('SIGTERM') } catch {}
  }
}
try {
  child = spawn(cmd, args, {
    cwd: opts.cwd || undefined,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
} catch (e) {
  finish(null, null, e)
}

if (child) {
  if (opts.timeout > 0) {
    timer = setTimeout(() => {
      timedOut = true
      killChild()
    }, opts.timeout)
  }
  child.stdout.on('data', (chunk) => emit('out', decoders.out.push(chunk)))
  child.stderr.on('data', (chunk) => emit('err', decoders.err.push(chunk)))
  child.on('error', (e) => {
    // spawn 失败时 close 可能不触发；立刻收尾，close 晚到会被 finished 挡住。
    finish(null, null, e)
  })
  child.on('close', (code, signal) => finish(code, signal, null))
}
