// 宿主模型公开面：显式选择与专用文案放在一起；机械类型/枚举取自 FLAGS。
import { FLAGS, type FlagName } from './params.mjs'
import { TOOL_COMMAND_NAMES } from './host-commands.mjs'
import { toolCommentCountDescription, toolLimitDescription, toolSearchDaysParameter, searchOrderHelp } from './list-input.mjs'
import { toolFormatDescription, toolOutDescription } from './output-contract.mjs'

type Parameter = { type: 'string' | 'integer' | 'number' | 'boolean'; description: string; enum?: readonly string[]; required?: true }
type Field = readonly [FlagName, () => string]
// 由真实域生成模型能看懂的范围说明；具体业务缺省不由 SDK 代填。
function numericDomain(flag: FlagName, unit = ''): string {
  const f = FLAGS[flag]
  if (f.kind !== 'num') throw Error(`非数值参数：${flag}`)
  const { min, int } = f.range
  const max = 'max' in f.range ? f.range.max : undefined
  const kind = int === false ? `${unit}数` : `整数${unit}`
  if (min === 1 && int !== false && max === undefined) return `正${kind}`
  if (min === 0 && max === undefined) return `非负${kind}`
  const bounds = [min === undefined ? '' : `≥${min}`, max === undefined ? '' : `≤${max}`].filter(Boolean)
  return bounds.length ? `${kind}（${bounds.join('，')}）` : kind
}

// 唯一的字段→flag白名单，顺序也是宿主既有 argv 顺序。不从 FLAGS 自动公开。
const TOOL_FIELDS = {
  p: ['p', () => `多 P 视频的分P序号（${numericDomain('p')}，${FLAGS.p.range.min} 起）；不传时取视频页链接上的有效 p，没有则 P1。`],
  step: ['step', () => `抽帧间隔秒数（${numericDomain('step','秒')}${FLAGS.step.range.min === 0 ? '，0 表示自动' : ''}；frames/ocr/text 用）；不传则按视频时长自适应（长视频更疏，省 CPU）。`],
  ocr: ['ocr', () => 'command=frames 时顺带识别画面文字；command=local 时在本地转写尝试后抽帧并识别画面文字（不要求 --frames，工具层也没有只抽帧开关）。'],
  fast: ['fast', () => 'command=text 时跳过本地转写，字幕拿不到就直接抽帧 OCR（画面类视频更快）。'],
  scene: ['scene', () => 'command=frames 时按画面变化点抽帧（吸附到变化最多的时刻，比等间隔更准，默认关）。'],
  grid: ['grid', () => `command=sheet 时的格子，如 3x3 或 4x4（默认 ${FLAGS.grid.def}）。`],
  days: ['days', () => toolSearchDaysParameter().description],
  limit: ['limit', () => toolLimitDescription(numericDomain('limit'))],
  format: ['format', () => '成功输出格式（按小写；缺省值见各命令）。规则由 lib/output-contract.mjs 派生：' +
          TOOL_COMMAND_NAMES.map((c) => `command=${c}：${toolFormatDescription(c)}`).join('；') +
          '。srt/md 等格式的时间戳与内容语义见 HELP/README。'],
  head: ['head', () => `只取前 N 字/句（${numericDomain('head')}，宿主回复层参数）：CLI 侧仅 B 站 text/sub/asr 的普通文本输出生效并给全文路径；--format json/srt/md/txt 等数据输出不截断、不应用 --head，通用 URL 的 text/asr 分支当前也不应用。comments --head 仅宿主回复层（斜杠与工具）生效，CLI comments 不生效（不认 --head，已按整体预算裁剪，--full 才放宽到 20000 并展开楼中楼）。宿主回复层按 head 截断回给模型的文本；超长 JSON 会整体落盘并返回文件路径，不截成半截 JSON。`],
  full: ['full', () => '直接返回全文（工具层传 --full）。CLI 侧对 B 站 text/sub/asr 的普通文本输出直接打全文（--format json/srt/md/txt 等数据输出本身不截断；通用 URL 的 text/asr 当前不应用 --full）；comments 的 --full 用于展开楼中楼并放宽整体预算。宿主层把总上限提高到 20000 字（comments 同时展开楼中楼，仍受整体预算约束）；超长 JSON 整体落盘并返回路径，不返回半截 JSON。长视频文本较长，仅在需要完整内容时使用。'],
  verify: ['verify', () => 'command=text 的 B 站字幕分支：仅当字幕可疑（语速不在 2–8.5 字/秒，语速阈值可在设置中调整；字幕自称实验/钓鱼；关键词低命中只在语速异常时作补充）且 OCR 环境可用时，才用本次实得的至多 5 帧 OCR 与字幕作文字比对，不核实口播。画面沿用 peek 的帧缓存（先试 B 站 videoshot 官方截帧，失败才回落下载抽帧；已有 peek 帧可复用），每次重新 OCR 比对；正常字幕不触碰画面，默认不开启。'],
  fresh: ['fresh', () => 'command=B站 frames/peek/sheet/substrip 或 local 时跳过已有缓存强制重做：B 站 frames/sheet/substrip 重下源视频并重抽帧；peek 跳过 5 帧缓存，先重试 B 站 videoshot 官方截帧（成功时不下视频），失败才重下视频并抽帧；local 跳过本地转写与抽帧缓存重做。通用 URL 的 frames 分支当前不读取此参数（可能复用已有抽帧）；text/sub/asr 不接受 --fresh。默认复用缓存，只在怀疑缓存损坏或过期时用。'],
  out: ['out', () => '输出文件/目录（规则由 lib/output-contract.mjs 派生；只接受工作区内的相对路径）：' +
          TOOL_COMMAND_NAMES.map((c) => `command=${c}：${toolOutDescription(c)}`).join('；') +
          '。不传时结果打印到标准输出（图片类走默认落点）。'],
  cred: ['cred', () => '登录凭证 JSON 路径。显式指定时只读该文件；若不可用则匿名，不改用其他身份。未指定时先用插件共享凭证；共享文件不存在时可沿用完整旧凭证并尝试迁移；所选文件无效或均不存在则匿名。'],
  order: ['order', () => 'command=search：' + searchOrderHelp + '。不传/空值用默认综合抓取。'],
  at: ['at', () => 'command=frames/sheet 精看某一刻，支持 750（秒）、12:30（分:秒）、12:30-13:10（区间）。'],
  ffmpeg: ['ffmpeg', () => 'ffmpeg 可执行文件路径；不传按 deps 目录 / PATH 依次找。'],
  asrMax: ['asr-max', () => `转写时长闸门（${numericDomain('asr-max')}，毫秒），仅 B 站 text/asr 的本地转写生效（通用 URL 与 local 不应用）；超过就只出画面描述，不跑本地转写。`],
  markSeen: ['mark-seen', () => 'command=text 时标记为已读。'],
  noTime: ['no-time', () => 'text/sub 默认带 [mm:ss] 时间码，加这个退回纯文本。'],
} as const satisfies Record<string, Field>

const HOST_PARAMETERS = {
  command: { type: 'string', required: true, enum: [...TOOL_COMMAND_NAMES], description: '要看哪一类材料；想要「讲了什么」的原料用 text，想先看有什么可看的用 search/hot。' },
  keyword: { type: 'string', description: 'command=search 时的搜索关键词（如「DeepSeek」「AI 编程」）。' },
  bv: { type: 'string', description: 'BV 号（如 BV1xx411c7mD），或直接贴 B 站分享链接（https://www.bilibili.com/video/BV.../?...），会自动提取 BV 号。search/hot 不需要；command=local 时传入本地视频/音频文件路径（含空格原样传入，不要求 BV 或 URL）。' },
  num: { type: 'integer', description: toolCommentCountDescription() },
} as const satisfies Record<string, Parameter>

export const TOOL_HOST_FIELDS = Object.freeze(Object.fromEntries(Object.entries(HOST_PARAMETERS).map(([field, spec]) => [field, spec.description])))
export const TOOL_FIELD_FLAGS = Object.freeze(Object.fromEntries<FlagName>(Object.entries(TOOL_FIELDS).map(([field, [flag]]) => [field, flag])))

// DSH 的 author-facing spec 不支持范围约束与 additionalProperties:false；运行校验仍由
// decodeToolArgs / flagValueError / acceptedFlagsFor 完成。不要把宿主专用描述当作授权。
function projectFlag([flag, explain]: Field): Parameter {
  const f = FLAGS[flag]
  const description = explain()
  switch (f.kind) {
    case 'bool': return { type: 'boolean', description }
    case 'num': return { type: f.range.int === false ? 'number' : 'integer', description }
    case 'enum': return { type: 'string', enum: [...f.values], description }
    case 'path':
    case 'str': return { type: 'string', description }
  }
}

export function toolParameters(): Record<string, Parameter> {
  return { ...HOST_PARAMETERS, ...Object.fromEntries(Object.entries(TOOL_FIELDS).map(([field, spec]) => [field, projectFlag(spec)])) }
}
