// 工具入口（bili_watch）的入参契约：字段清单 + 纯校验。
//
// 为什么需要单独一层：
//   DSH 的 defineTool 把 parameters 隐式编译为 open object root（无 additionalProperties:false），
//   未知键会穿过外层 schema 校验；数值字段也没有 minimum/maximum 约束。只靠 schema 会把
//   未知键、越界数字、错误命令静默送进子进程。本模块是 execute 的第一道检查，也是
//   verify-params / fixtures 共用的唯一字段表，避免「schema 一份、校验一份、测试一份」。
//
// 入口契约（与 CLI / 斜杠不同，不照抄）：
//   · 未知键：工具层直接拒绝（CLI 仍只提示并忽略；斜杠解析层也拒绝未知）。
//   · command：只允许 TOOL_COMMAND_NAMES（login / clean 虽在斜杠可达，不在工具公开面）。
//   · 需要值的字段：类型不符、空串（format/out/order 的显式空值按未提供）、非整数/越界都拒绝。
//   · 已知但命令不接受的字段：工具层拒绝（CLI 仍是只警告忽略；斜杠层也拒绝）。
//   · 全局/兼容：step/p/asr-max/format/out 全局可传；view --cred 保留兼容；
//     comments --head 仅宿主回复层可传，不进 CLI argv。
import { FLAGS, acceptedFlagsFor, flagValueError } from './params.mjs'
import { TOOL_COMMAND_NAMES } from './host-commands.mjs'

// 不是 CLI flag、由宿主拼命令/位置参数的字段。
export const TOOL_HOST_FIELDS = Object.freeze({
  command: '工具路由：决定执行哪个命令',
  keyword: 'search 关键词（成为目标/位置参数，仅 search）',
  bv: '视频或本地文件目标（宿主组 target；search/hot 不需要且不接受）',
  num: 'comments 第二个位置参数（正整数，仅 comments）',
})

// 声明顺序同时是工具原有的 argv 顺序，不取决于调用者的对象键序。
// 显式字段 → 真实 FLAGS 映射。verify-params 的 schema 对账也从这里取，不再手抄第二份。
export const TOOL_FIELD_FLAGS = Object.freeze({
  p: 'p',
  step: 'step',
  ocr: 'ocr',
  fast: 'fast',
  scene: 'scene',
  grid: 'grid',
  days: 'days',
  limit: 'limit',
  format: 'format',
  head: 'head',
  full: 'full',
  verify: 'verify',
  fresh: 'fresh',
  out: 'out',
  cred: 'cred',
  order: 'order',
  at: 'at',
  ffmpeg: 'ffmpeg',
  asrMax: 'asr-max',
  markSeen: 'mark-seen',
  noTime: 'no-time',
})

export const TOOL_ARG_NAMES = Object.freeze([
  ...Object.keys(TOOL_HOST_FIELDS),
  ...Object.keys(TOOL_FIELD_FLAGS),
])

// 未暴露给 bili_watch 工具的 FLAGS 显式分类（契约-15 的全集对账也读这一份）。
export const TOOL_UNEXPOSED_FLAG_CLASSES = Object.freeze({
  'login-only': ['check', 'poll', 'key'],
  'generic-download': ['keep-source'],
  'clean-or-preview-only': ['all', 'permanent', 'recycle', 'smart', 'dry-run', 'force-unknown', 'scope', 'scope-extra'],
  'sheet-only': ['dur', 'cues'],
  'local-only': ['frames'],
  'meta-internal': ['help', 'quiet'],
})

function typeLabel(field, flag) {
  const kind = FLAGS[flag]?.kind
  if (kind === 'bool') return 'boolean'
  if (kind === 'num') return 'number'
  return 'string'
}

function positiveIntegerError(label, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return `${label} 必须是正整数`
  if (!Number.isInteger(value) || value < 1) return `${label} 必须是正整数，收到 ${value}`
  return null
}

/**
 * 校验工具入参；返回错误串（多条用「；」连接），空串表示通过。
 * 纯函数，不读环境/不碰 IO。
 */
export function toolArgsError(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '工具参数必须是一个对象'
  const errors = []
  const keys = Object.keys(args)
  const unknown = keys.filter((k) => !TOOL_ARG_NAMES.includes(k))
  if (unknown.length) errors.push(`不支持的工具参数：${unknown.join('、')}（可用：${TOOL_ARG_NAMES.join('、')}）`)

  const command = args.command
  if (command === undefined) {
    errors.push('缺少 command 参数')
    return errors.join('；')
  }
  if (typeof command !== 'string') {
    errors.push('command 必须是字符串')
    return errors.join('；')
  }
  if (!TOOL_COMMAND_NAMES.includes(command)) {
    errors.push(`工具不支持 command=${command}（可用：${TOOL_COMMAND_NAMES.join(' / ')}）`)
    return errors.join('；')
  }

  const has = (k) => Object.prototype.hasOwnProperty.call(args, k) && args[k] !== undefined
  const needTarget = command !== 'search' && command !== 'hot'

  // ── 宿主控制字段 ──────────────────────────────────────────────
  if (has('keyword')) {
    if (command !== 'search') errors.push(`command=${command} 不接受 keyword（仅 search 使用）`)
    else if (typeof args.keyword !== 'string' || args.keyword.trim() === '') errors.push('search 需要非空的 keyword')
  } else if (command === 'search') {
    errors.push('search 需要 keyword 参数')
  }

  if (has('bv')) {
    if (!needTarget) errors.push(`command=${command} 不接受 bv（${command === 'search' ? '搜索用 keyword' : '热门榜没有目标'}）`)
    else if (typeof args.bv !== 'string' || args.bv.trim() === '') errors.push(`${command} 需要非空的 bv 参数`)
  } else if (needTarget) {
    errors.push(`${command} 需要 bv 参数`)
  }

  if (has('num')) {
    if (command !== 'comments') errors.push(`command=${command} 不接受 num（仅 comments 评论条数使用）`)
    const bad = positiveIntegerError('num', args.num)
    if (bad) errors.push(bad)
  }

  // ── FLAGS 映射字段 ────────────────────────────────────────────
  const accepted = acceptedFlagsFor(command, { entry: 'tool' })
  for (const [field, flag] of Object.entries(TOOL_FIELD_FLAGS)) {
    if (!has(field)) continue
    const value = args[field]
    const f = FLAGS[flag]
    const want = f.kind === 'bool' ? 'boolean' : f.kind === 'num' ? 'number' : 'string'
    const typeOk = want === 'boolean' ? typeof value === 'boolean'
      : want === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : typeof value === 'string'
    if (!typeOk) {
      errors.push(`${field} 类型不正确：需要 ${typeLabel(field, flag)}`)
      continue
    }
    if (f.kind !== 'bool') {
      const bad = flagValueError(flag, String(value))
      if (bad) errors.push(`${field}（--${flag}）：${bad.replace(/^--[a-z-]+\s*/, '')}`)
    }
    if (!accepted.has(flag)) errors.push(`command=${command} 不接受参数 ${field}（--${flag}）`)
  }

  return errors.join('；')
}

// 仅处理已通过工具校验的字段：字符串先 trim，允许留空的字段在工具端表示未传。
export function* toolOptionEntries(args) {
  for (const [field, flag] of Object.entries(TOOL_FIELD_FLAGS)) {
    if (!Object.hasOwn(args, field) || args[field] === undefined) continue
    const value = typeof args[field] === 'string' ? args[field].trim() : args[field]
    if (value === '' && FLAGS[flag].blank) continue
    yield [flag, value]
  }
}
