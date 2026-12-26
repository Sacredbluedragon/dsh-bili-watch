// CLI 侧的输出层与参数层（2026-10-31）。
//
// 放 tools/ 不放 lib/：index.js（面板）不用这一层——面板没有命令行参数，也不往 stdout 打给人看的东西。
// 放这儿是给 tools/commands 目录下那批命令文件用的：15 个 cmd 全都要 say() / opt() / flag() / track()，
// 而它们原来散在 look.mjs 的四个不相邻位置（205 / 1722 / 2165 / 3119 行）。搬命令之前得先有一份公共的。
//
// 搬运纪律：每一段都是从 look.mjs 原样切出来的，一行没改。唯一的新增是 QUIET 的读写入口——
//   ESM 的 import 绑定是只读的，别处不能写 `QUIET = true`，所以补 setQuiet() / isQuiet()。
//   语义与原来的模块级 let 完全一致：一个进程一份状态。

import { mkdirSync, writeFileSync, writeSync, statSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
// 2026-11-02：VALUE_OPTS 的唯一来源。lib/params.mjs 没有任何 IO 与副作用，
//   也不 import 本文件，所以不构成循环依赖。
import { VALUE_FLAG_NAMES, boolValueOf } from '../lib/params.mjs'
// hasTailSeparator：尾分隔符按平台判（POSIX 上反斜杠是合法文件名字符）。
//   default-out.mjs 是纯函数模块、不 import 本文件，不构成循环依赖。
import { hasTailSeparator } from '../lib/default-out.mjs'
// A 批：诊断字段的统一脱敏/限长规则（why、DIAG 摘要）。正常内容输出不经过这里。
import { collectSecretValues, sanitizeWhy, sanitizeDiagUrl, sanitizeDiagBody, sanitizeLogLine } from '../lib/diag.mjs'


// ── 6-10/6-11：失败现场记录——jget 风控页 URL+响应体前 1000 字、[track] 尾部落 last-error.json ──
const DIAG = { url: '', status: 0, body: '', at: '' }
let _secretCache = []
function refreshSecrets() {
  _secretCache = collectSecretValues(process.argv.slice(2))
  return _secretCache
}
function recordDiag(url, status, body) {
  try {
    const secrets = refreshSecrets()
    DIAG.url = sanitizeDiagUrl(url, undefined, secrets)
    DIAG.status = Number(status) || 0
    DIAG.body = sanitizeDiagBody(body, undefined, secrets)
    DIAG.at = new Date().toISOString()
  } catch {}
}
const TRACK_BUF = []
// track() 与 say() 行为一致（QUIET 时走 stderr），额外把 [track] 行存进环形缓冲，失败时落 last-error.json
function track(...a) {
  try {
    const secrets = refreshSecrets()
    const line = sanitizeLogLine(a.map((x) => (typeof x === 'string' ? x : String(x))).join(' '), undefined, secrets)
    TRACK_BUF.push(line)
    if (TRACK_BUF.length > 30) TRACK_BUF.shift()
  } catch {}
  // say 在下方定义（const 箭头），运行到这里时已初始化
  say(...a)
}

// --format 输出结构化数据时，过程说明一律走 stderr，保证 stdout 能被 jq / 管道直接消费
let QUIET = false
const say = (...a) => (QUIET ? console.error : console.log)(...a)
// A3（2026-10-27）：warn() 专门给「值得让用户看见的警告」——不管 QUIET 与否，
//   永远走 stderr 且带 ⚠ 前缀。工具层（index.js）在成功分支里读 stderr，把含 ⚠ 的行拼到结果末尾。
const warn = (...a) => console.error('⚠', ...a)

// 2026-10-31：QUIET 搬进模块后，写只能走函数（import 到的 let 是只读绑定）。
export function setQuiet(v) { QUIET = Boolean(v) }
export function isQuiet() { return QUIET }

// P1（2026-10-28 全量检查）：resolve() 是纯词法变换，不做 Win32 的尾部点/空格裁剪、也不展开 NT 前缀，
//   于是 `C:\Windows.\Temp\x`、`C:\Windows \Temp\x`、`\\?\C:\Windows\Temp\x` 都能穿过黑名单，
//   而 Win32 会把它们归一成 `C:\Windows\Temp`（普通用户可写）——黑名单形同虚设。
//   现在先按 Win32 的归一规则处理（剥 NT 前缀、逐段剥尾部点/空格），再比对；同时补上 POSIX 黑名单
//   （原来全是 c:\ 开头，mac/Linux 下 `--out /etc/x` 直接放行，而插件自带 fetch-deps.sh 说明跨平台是目标场景）。
function checkOutDir(out) {
  const raw = String(out || '')
  if (!raw) return
  // 核对（2026-10-28 09:3x）：这里原来有一条「含 .. 段一律拒绝」。
  //   它把 `--out ..\out`（用户照 README「相对路径相对当前目录」写的正常用法）也一起拒了，
  //   属于我自己上一轮引入的行为回退——`resolve()` 本来就把 `..` 折叠成绝对路径，
  //   折叠完再比黑名单就够了，不需要额外的 `..` 禁令。
  const norm = (p) => String(p)
    .replace(/^[\\/]{2}[?.][\\/]/, '') // \\?\ / \\.\ 这类 NT 前缀
    .split(/[\\/]+/)
    .map((seg) => seg.replace(/[\s.]+$/, '')) // 每段尾部的点/空格：Win32 会静默吃掉
    .join('\\')
  const abs = norm(resolve(raw))
  // 任一盘符根：X:\
  if (/^[a-zA-Z]:\\?$/.test(abs)) {
    throw new Error('--out 不能指向系统目录或磁盘根，换一个普通文件夹')
  }
  const low = abs.toLowerCase()
  const blacklist = [
    'c:\\windows', 'c:\\program files (x86)', 'c:\\program files', 'c:\\programdata',
    '/etc', '/usr', '/bin', '/sbin', '/boot', '/dev', '/proc', '/sys',
    '/library', '/system', '/applications', '/private/etc', '/var/root',
  ]
  for (const b of blacklist) {
    const nb = norm(b).toLowerCase()
    if (low === nb || low.startsWith(nb + '\\')) {
      throw new Error('--out 不能指向系统目录或磁盘根，换一个普通文件夹')
    }
  }
}

// ── 分发 ───────────────────────────────────────────────────────────────
const argv = process.argv.slice(2)
const cmd = argv[0]
// B33：工具层（index.js）无条件带 --quiet——此时 [track]/进度类走 say() 一律进 stderr，stdout 只留正文
if (argv.includes('--quiet')) setQuiet(true)
// 带值的选项：解析位置参数时必须跳过它们的值，否则 `hot --limit 2` 会把 "2" 当成 BV。
// 2026-11-02：改为从 lib/params.mjs 生成。原来这里手写 13 项，与 look.mjs 的
//   KNOWN_FLAGS 是两张各自维护的表 —— 结果 `at` 只进了 KNOWN_FLAGS、没进这张表，
//   于是 `frames --at 12:30 BV1xx` 里那个 12:30 被当成第一个位置参数（BV 落到了 pos[2]）。
//   两张表合成一张之后，这类「一边有一边没有」在结构上不会再有。
const VALUE_OPTS = new Set(VALUE_FLAG_NAMES)
function positional(list) {
  const out = []
  for (let i = 0; i < list.length; i++) {
    const a = list[i]
    if (a.startsWith('--')) {
      const name = a.slice(2).split('=')[0]
      if (VALUE_OPTS.has(name) && !a.includes('=')) i++
      continue
    }
    out.push(a)
  }
  return out
}
const pos = positional(argv)
// 2026-11-24：取值纯函数从 opt 里抽出来，和 flagFromArgv 同款「可注入 argv」——判据要验
//   恢复命令实收的 --step/--p，不能只在模块顶层 argv 上取值，也不许在判据里重写一份。
//   opt 变薄包装，行为与原来逐字一致；C290 注释保持原样（布尔开关同源在 flagFromArgv）。
function optFromArgv(list, name, dflt) {
  // 兼容 `--name value` 与 `--name=value`（后者以前会被静默忽略，退回默认值）
  //   C290：布尔开关的同源实现见下面的 flagFromArgv —— 两处都认 `=` 形态，别只修一处。
  const eq = list.find((a) => a.startsWith(`--${name}=`))
  if (eq) return eq.slice(name.length + 3)
  const i = list.indexOf(`--${name}`)
  return i >= 0 && list[i + 1] && !list[i + 1].startsWith('--') ? list[i + 1] : dflt
}
const opt = (name, dflt) => optFromArgv(argv, name, dflt)
// C290：--dry-run=1 被静默忽略后真删，根因是 flag() 只认独立 token 而 opt() 认 `=` 形态。
//   纯函数 flagFromArgv 可注入 argv（C292 单元判据真求值用），flag() 只是它的默认实参版本。
//   FALSY 表与 opt 的「值形态」注释同源：--dry-run=0 应真删，--permanent=0 不应永久删。
//   1544：表本体搬进 lib/params.mjs（FALSY_FLAG_VALUES + boolValueOf），宿主斜杠层读同一份——
//   这里只保留「从 argv 找这个开关」的读法，不再抄第二份真假口径。
//   --quiet 不在这里：它由本文件顶层的 argv.includes('--quiet') 直接读，见 B33 那条链。
function flagFromArgv(list, name) {
  for (const a of list) {
    if (a === `--${name}`) return true
    if (a.startsWith(`--${name}=`)) return boolValueOf(a.slice(name.length + 3))
  }
  return false
}
const flag = (name) => flagFromArgv(argv, name)

// X-18（2026-10-29）：--format json/md 时，异常或提前退出也必须吐出可解析的 payload。
//   原来这类路径直接 console.error + process.exit(1)，stdout 0 字节，调用方 JSON.parse 直接崩
//   （连 {"ok":false} 都没有）。这里统一兜底，任何命令都能用。
// 失败回执只消费入口计算的输出计划：
//   · format 与目标路径只由调用方（入口的输出计划）传入，不再在这里重读 --format/--out；
//     只接受已通过目录/黑名单/边界检查的显式文件目标，接口是 { format, target }。
//   · 目标文件写入改为「同目录临时文件完整写入 → 原子替换」，失败保留旧文件、清理自己的临时件；
//     落盘失败时脱敏提示并回退 stdout 一份，调用方原有的 rc 保持不变。
const FAIL_TMP_SEQ = { n: 0 }
/**
 * 失败回执的出口。
 *
 * @param {string} why 拒绝原因
 * @param {{format?:string,target?:string}} [ctx] 入口求值一次的失败格式与已核准的显式目标
 */
function emitFailureJson(why, ctx = {}) {
  const fmt = String(ctx?.format || '').toLowerCase()
  if (fmt !== 'json' && fmt !== 'md') return false
  // A 批：why 只做脱敏/限长（≤1000），失败回执的字段名、类型与退出码契约保持不变。
  const safeWhy = sanitizeWhy(why, undefined, refreshSecrets())
  const payload = {
    ok: false,
    source: 'error',
    timeline: { exact: false, source: 'error' },
    text: null,
    empty: true,
    reason: 'exception',
    why: safeWhy,
  }
  const body = fmt === 'md' ? ['# 失败', '', payload.why, ''].join('\n') : JSON.stringify(payload, null, 2)
  const rawTarget = typeof ctx?.target === 'string' ? ctx.target.trim() : ''
  let file = rawTarget && !hasTailSeparator(rawTarget) ? resolve(rawTarget) : ''
  if (file) {
    try { if (statSync(file).isDirectory()) file = '' } catch {}
  }
  if (file) {
    let tmp = ''
    let wrote = false
    try {
      mkdirSync(dirname(file), { recursive: true })
      tmp = `${file}.${process.pid}-${++FAIL_TMP_SEQ.n}.tmp`
      writeFileSync(tmp, body, 'utf8')
      renameSync(tmp, file)
      wrote = true
    } catch {
      if (tmp) { try { unlinkSync(tmp) } catch {} }
    }
    if (wrote) {
      // 已完成写入：即便提示失败也不再走 stdout 重复输出。
      try {
        process.stderr.write(sanitizeLogLine(`✓ 已写入 ${file}（source=error）`, undefined, refreshSecrets()) + '\n')
      } catch {}
      return true
    }
    // 文件写失败：脱敏提示（不回显目标路径），回退 stdout 一份，rc 由调用方保持。
    try {
      process.stderr.write(sanitizeLogLine('⚠ 失败回执写入文件失败（已保留原文件），改从 stdout 输出', undefined, refreshSecrets()) + '\n')
    } catch {}
  }
  try { writeSync(1, body + '\n'); return true } catch { return false }
}

// 统一在这里导出，而不是给上面每一行加 export：搬运的块保持与 look.mjs 原样逐字相同，
//   diff 才能证明「一行没改」（判据：真搬运 = 新增只来自函数声明头 + 调用行 + import）。
export { DIAG, TRACK_BUF, argv, cmd, pos, opt, optFromArgv, flag, flagFromArgv, positional, say, warn, track, recordDiag, checkOutDir, emitFailureJson }
