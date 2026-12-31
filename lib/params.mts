// 参数表：命令 × 参数的唯一事实源。
//
// 2026-11-02 第一步（第二步之后 look.mjs:115 已 import 本文件，见 24 行的说明）。
//   行为还是原来那套（分派链 3373-3482 手写 18 段 if-else、HELP 手写 39 行、
//   KNOWN_FLAGS 手写 27 项、README 再手写一份）。本文件只是把「现状」抄成一张表，
//   然后让 `audit()` 去和那四处对账 —— 第二步才让分派链改用这张表。
//
// 为什么不直接改分派链（原计划 7.3 就是先搬）：
//   参数层的四处声明里，**三处是给人读的**（HELP / README / 工具 description），
//   一处是给机器用的（KNOWN_FLAGS + 分派链）。先搬代码，等于把「机器那份」搬走了、
//   留下三份人读的继续各自漂移；而且搬的时候判据是「输出逐字节相同」，
//   那条判据恰好禁止了任何收口（失败路径要修，行为就必须变）。
//   所以顺序反过来：先把表立起来、让它咬住现状，再让代码去用表。
//
// 表与现状不一致时怎么办：
//   **不许改表去迁就现状、也不许改现状来迁就表**（第一步零行为变化）。有差异就登记进 GAPS，
//   每条 GAPS 带一个 check()——check 为 true 表示「这个差异现在还真的在」。
//   · 未登记的新差异 → audit 报 errors → 红
//   · 登记了但已经修好（check 变 false）→ audit 报 stale → **也红**
//   两个方向都咬，是因为只咬一边就会腐烂：只报新差异，修好的人不会回来撤登记，
//   半年后 GAPS 全是一堆早就没了的条目，没人再看得懂它。
//
// 谁在用：`tools/verify-params.mjs` 的「参数契约-8/9/10」三条静态断言。
// 第二步之后 look.mjs 也 import 本文件，那时这三条的作用从「记录现状」变成「锁住新写法」。

// ── flag 声明 ────────────────────────────────────────────────────
// kind：bool 不带值；num 带数值域；enum 带可选值；path/str 是自由文本。
// C07（2026-12-20）：format/out 的值域、默认值、配对与失败回执能力由 lib/output-contract.mjs
//   的「命令 × 源路由」规则表统一声明；这里只登记 flag 存在与用途，不再写第二份域/命令名单。
//
// **本表是「有这个 flag」的唯一来源**（第二步）：`tools/cli-io.mjs` 的 VALUE_OPTS 与
//   `tools/look.mjs` 的 KNOWN_FLAGS 都从这里生成，不再各写一份。加一个 flag 只改这里。
//
// range：数值域，只设「显然无意义」的边界。**刻意不设上限** —— 上限是各命令自己的语义
//   （search 的 limit 实际被 `Math.min(20, …)` 截到 20，hot 没有上限），在这一层写死
//   会造出「表说 100、代码截到 20」的第二处不一致，正是这张表要消灭的那种东西。
import { DEFAULT_SHEET_GRID } from './sheet-grid-default.mjs'
import { searchDays } from './list-input.mjs'

type NumericRange = { readonly min?: number; readonly max?: number; readonly int?: boolean }
type FlagSpec = { readonly doc: string; readonly blank?: boolean } & (
  | { readonly kind: 'bool' }
  | { readonly kind: 'num'; readonly range: NumericRange; readonly def?: number; readonly unit?: string }
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | { readonly kind: 'path' | 'str'; readonly def?: string }
)
const NUM = (min: number, int = true): NumericRange => ({ min, int })

export const FLAGS = {
  // 全局：所有命令都读，但只有一部分命令真的用
  help: { kind: 'bool', doc: '打印全文 HELP，不执行任何命令（分派前拦截）' },
  cred: { kind: 'path', doc: '凭证文件路径（只有 sub / sheet / text 使用；view 保留兼容但不消费，不因此使用登录态）' },
  step: { kind: 'num', range: NUM(0, false), def: 0, doc: '抽帧步长（秒）；0 / 不传 = 按视频时长自动；分派前全局读取，未使用该参数的命令忽略' },
  p: { kind: 'num', range: NUM(1), def: 1, doc: '多 P 视频的第几个分P；显式值优先于视频页链接的有效 p，皆无时取 1；不支持分 P 的命令忽略' },

  // 逐命令
  limit: { kind: 'num', range: NUM(1), doc: '条数（search / hot）' },
  order: { kind: 'enum', values: ['pubdate', 'click'], blank: true, doc: 'search 排序；pubdate 按发布时间 / click 按播放量；空 = 综合' },
  days: searchDays,
  format: { kind: 'str', blank: true, doc: '输出格式（按小写消费；成功格式与失败回执能力随命令与源路由在 lib/output-contract.mjs 声明；显式空值按未提供）' },
  out: { kind: 'path', blank: true, doc: '落盘路径（产物类型/配对随命令，受 checkOutDir 黑名单拦；详见 output-contract.mjs；显式空值按未提供）' },
  head: { kind: 'num', range: NUM(1), doc: '只取前 N 字/句（CLI 仅 B 站 text/sub/asr 普通文本生效；宿主回复层（斜杠与工具）对所有可调用命令按传入的 --head 截断，CLI 不接受的命令不转发；--format 数据输出不截断）' },
  full: { kind: 'bool', doc: '取全文（CLI 仅 B 站 text/sub/asr 普通文本生效；宿主回复层（斜杠与工具）对所有可调用命令放宽回传上限；comments 另用于展开楼中楼并放宽整体预算）' },
  'no-time': { kind: 'bool', doc: '去掉 [mm:ss] 时间码' },
  fast: { kind: 'bool', doc: '跳过慢路径（不跑本地转写）' },
  verify: { kind: 'bool', doc: '字幕可疑且 OCR 可用时抽 5 帧 OCR 核对画面（仅 B 站 text；5 帧沿用 peek 缓存）' },
  'mark-seen': { kind: 'bool', doc: '标记为已看过' },
  ffmpeg: { kind: 'path', doc: '指定 ffmpeg 可执行文件' },
  fresh: { kind: 'bool', doc: '忽略已有缓存强制重做（B 站 frames/peek/sheet/substrip 与 local；通用 URL 的 frames 不读取）' },
  // C236b：clean --all 与三档一次性覆盖。它们是 bool 开关，不是配置项；
  // 长期的 deleteMode 在 cache-config.json 里，这里只覆盖「这一次」。
  all: { kind: 'bool', doc: 'clean 用：清到只剩缓存根标记（面板需两步确认）' },
  'keep-source': { kind: 'bool', doc: '通用 URL 的 frames / text / asr：显式保留本次下载的原视频或音轨（默认用完即删）' },
  permanent: { kind: 'bool', doc: 'clean --all 一次性覆盖：全部直删，不进回收站' },
  recycle: { kind: 'bool', doc: 'clean --all 一次性覆盖：全部走系统回收站' },
  smart: { kind: 'bool', doc: 'clean --all 兼容别名，等同 recycle（全部走系统回收站）' },
  ocr: { kind: 'bool', doc: 'frames 时顺带 OCR；local 时抽帧并 OCR（不是只抽帧）' },
  scene: { kind: 'bool', doc: '吸附画面变化点抽帧' },
  frames: { kind: 'bool', doc: 'local 时额外抽帧（仍先尝试转写；不是只抽帧）' },
  'dry-run': { kind: 'bool', doc: 'sheet 只出计划（不抽帧/不下载/不写图片或索引；CLI 仍初始化缓存并记日志，短链/AV 可先联网解析）；clean 只列出会删什么，一个文件都不删' },
  dur: { kind: 'num', range: NUM(1, false), doc: 'sheet --dry-run 计划的视频时长（秒）；省略时时长未知，不取元数据' },
  at: { kind: 'str', doc: '指定时刻列表（750 / 12:30 / 12:30-13:10）' },
  grid: { kind: 'str', def: DEFAULT_SHEET_GRID, doc: '拼图列数×行数（如 3x3）' },
  // 2026-11-02：宫格挂台词。加它只改了本文件一处 + COMMANDS.sheet.accepts + HELP 一句，
  //   KNOWN_FLAGS / VALUE_OPTS / 未知参数提示全部自动跟上 —— 这是第二步把三张表合成一张之后
  //   第一次加 flag，正好验那张表是不是真的降低了成本。
  cues: { kind: 'bool', doc: 'sheet 的每格下方挂该时段的台词（视频要有字幕轨）' },
  key: { kind: 'str', doc: '登录二维码 key（login --poll 用）' },
  poll: { kind: 'bool', doc: '轮询扫码状态' },
  check: { kind: 'bool', doc: '只检查凭证是否还有效' },
  'asr-max': { kind: 'num', range: NUM(1), unit: 'ms', doc: '转写闸门覆盖（毫秒），仅 B 站 text/asr 的本地转写生效（通用 URL 与 local 不应用）；在 tuning() 里读，不在分派链上，不入 COMMANDS[].accepts' },
  // 2026-11-02 第二步更正（第一步判错了）：这不**不是**死 flag。
  //   `tools/cli-io.mjs:88` 有 `if (argv.includes('--quiet')) setQuiet(true)` —— 它真的生效，
  //   只是没用 flag() 这个辅助函数读，所以按 `opt()/flag()` 扫消费点会漏掉它。
  //   `tools/verify-todo.mjs` 的 B33 还有一整条判据守着这条链（解析 → setQuiet(true) →
  //   say 走 stderr → index 无条件下发 → look 不许再定义第二份 say）。
  //   它真正的问题只有一个：**HELP 和 README 都不写它**。
  quiet: { kind: 'bool', doc: '把过程说明改走 stderr，stdout 只留正文（面板会无条件加它）' },
  // 0.4.8 C1：只给 clean 用。缓存根有目录读不出来（unknown）时默认拒绝清理，
  //   加这个 flag 才放行；对 locked（真有活锁）一律无效 —— 不能拿它跳过占用检查。
  'force-unknown': { kind: 'bool', doc: 'clean 遇「缓存根有目录读不出来」仍强制清理；只对 unknown 生效，活锁一律拒绝' },
  // 批次4 第二笔：显式点选通用 URL 单元清理，独立通道。scope 是 gen-xxx 或 gen-xxx/frames/<step>s。
  scope: { kind: 'str', doc: 'clean 用：点选 gen- 单元、BV 单元、分 P 或帧批次，不改无范围 clean 范围' },
  'scope-extra': { kind: 'str', doc: 'clean --scope BV 用：额外点名预览中的单个文件（缓存根相对路径，可重复）' },
} as const satisfies Record<string, FlagSpec>

export type FlagName = keyof typeof FLAGS
function isFlagName(name: unknown): name is FlagName {
  return typeof name === 'string' && Object.hasOwn(FLAGS, name)
}
function flagSpec(name: unknown): FlagSpec | undefined {
  return isFlagName(name) ? FLAGS[name] : undefined
}

/** 带值的 flag（`--x v` / `--x=v`）。cli-io 的 VALUE_OPTS 从这里生成。 */
export const VALUE_FLAG_NAMES = Object.freeze(Object.keys(FLAGS).filter(isFlagName).filter((n) => FLAGS[n].kind !== 'bool'))

/** 全部已知 flag。look.mjs 的 KNOWN_FLAGS 从这里生成（未知参数警告用）。 */
export const KNOWN_FLAG_NAMES = Object.freeze(Object.keys(FLAGS).filter(isFlagName))

/**
 * 布尔开关的「假值」表（1544）：`--x=false` / `--x=0` / `--x=no` / `--x=off` / `--x=`（空）都算关。
 * 以前只有 CLI 侧（`tools/cli-io.mjs` 的 `flagFromArgv`）认得这套口径，宿主斜杠层把 `=` 后面的值
 * 原样丢给位置参数，`--fresh=false` 于是变成「开启 + 多一个位置参数」。
 * 现在表放在这里，CLI 与宿主两边都读这一份——物理上只有一处可改。
 */
export const FALSY_FLAG_VALUES = Object.freeze(new Set(['', '0', 'false', 'no', 'off']))

/** 把 `--x=<原始值>` 解释成布尔。纯函数：不读环境、不碰 IO、不看命令。 */
export function boolValueOf(raw: unknown) {
  return !FALSY_FLAG_VALUES.has(String(raw ?? '').trim().toLowerCase())
}

/** flag 的形态：`bool` 不带值，其余（num / enum / path）都带值。未知 flag 返回 null。 */
export function flagKindOf(name: unknown): 'bool' | 'value' | null {
  const f = flagSpec(name)
  if (!f) return null
  return f.kind === 'bool' ? 'bool' : 'value'
}

/**
 * 取一个 flag 的原始字符串值，语义与 cli-io 的 `opt()` **逐字相同**：
 *   `--name=v` 优先；否则找 `--name` 且下一个词不以 `--` 开头。
 * 两处必须一致，否则会出现「校验的是 A、用的是 B」——verify-params 有一条真跑断言钉这个。
 */
export function rawValue(argv: readonly string[], name: string): string | undefined {
  const eq = argv.find((a) => a.startsWith(`--${name}=`))
  if (eq) return eq.slice(name.length + 3)
  const i = argv.indexOf(`--${name}`)
  const next = argv[i + 1]
  return i >= 0 && next && !next.startsWith('--') ? next : undefined
}

/**
 * 参数值校验入口（G06）：单个 flag 的值域校验函数见 flagValueError。
 * 这里只判**值本身有没有意义**，不判「这个命令认不认它」——命令接受度由
 *   acceptedFlagsFor / unacceptedFlagNames 单独判（CLI 仅告警；斜杠与工具入口严格拒绝）。
 * 第二步之前这些非法值全部被静默接受：`--step abc` 走 `Number()` 得 NaN、
 *   `NaN > 0` 为假，于是落进「自动」分支——用户以为设了 2 秒，实际按自动抽。
 */
/** --order 固定枚举校验：只收 pubdate / click（空值合法=默认综合），三侧共用同一口径。 */
export function orderError(value: unknown): string | null {
  if (value === undefined || value === null) return null
  const s = String(value)
  if (s === '') return null
  if (FLAGS.order.values.some(v => v === s)) return null
  return `--order 只接受 ${FLAGS.order.values.join(' / ')}（或留空用默认综合），收到「${s}」`
}

export type SearchOrder = typeof FLAGS.order.values[number] | ''
export function normalizeOrder(value: unknown): SearchOrder {
  const s = value === undefined || value === null ? '' : String(value)
  return FLAGS.order.values.find(v => v === s) ?? ''
}

/**
 * 单个带值 flag 的取值校验（三入口共用）。只判值，不判命令接受度。
 *   bool 由各自入口用 boolValueOf 解析（空值=false 是既有语法）；
 *   blank:true（order / format / out）允许显式空值；其它带值 flag 空值无效。
 */
export function flagValueError(name: string, raw: unknown): string | null {
  const f = flagSpec(name)
  if (!f || f.kind === 'bool') return null
  const s = raw === undefined || raw === null ? '' : String(raw)
  if (f.kind === 'enum') {
    if (name === 'order') return orderError(s)
    if ((f.blank === true && s === '') || f.values.includes(s)) return null
    return `--${name} 只接受 ${f.values.join(' / ')}，收到「${s}」`
  }
  if (f.kind === 'num') {
    if (s.trim() === '') return `--${name} 要一个数字，收到空值`
    const n = Number(s)
    const r = f.range || {}
    if (!Number.isFinite(n)) return `--${name} 要一个数字，收到「${s}」`
    if (r.int !== false && !Number.isInteger(n)) return `--${name} 要整数，收到「${s}」`
    if (r.min !== undefined && n < r.min) return `--${name} 不能小于 ${r.min}，收到「${s}」`
    if (r.max !== undefined && n > r.max) return `--${name} 不能大于 ${r.max}，收到「${s}」`
    return null
  }
  if (f.blank !== true && s.trim() === '') return `--${name} 需要一个非空值`
  return null
}

/**
 * 找出 argv 里「带值 flag 后面没有值」的位置：尾随，或下一项以 -- 开头。
 * `--name=` 是显式空值（交给 flagValueError 按各 flag 的空值口径判），不算缺值。
 * 纯函数；CLI 与斜杠用同一判据，避免阳奉阴违的 --head --full 被当成默认。
 */
export function missingValueFlags(argv: readonly unknown[] = []): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (typeof a !== 'string' || !a.startsWith('--') || a.includes('=')) continue
    const name = a.slice(2)
    if (flagKindOf(name) !== 'value') continue
    const next = argv[i + 1]
    if (next === undefined || (typeof next === 'string' && next.startsWith('--'))) {
      if (!out.includes(name)) out.push(name)
      continue
    }
    i++ // 吃掉这个 flag 的值，避免把值误当选项
  }
  return out
}

export function checkFlagValues(argv: readonly string[]): string[] {
  const errors = []
  for (const name of missingValueFlags(argv)) {
    errors.push(`--${name} 需要一个值（写成 --${name} 值 或 --${name}=值）`)
  }
  for (const name of KNOWN_FLAG_NAMES) {
    if (flagKindOf(name) !== 'value') continue
    const raw = rawValue(argv, name)
    if (raw === undefined) continue
    const bad = flagValueError(name, raw)
    if (bad) errors.push(bad)
  }
  return errors
}

// 全局参数：在分派链之前被统一读掉（look.mjs 的 STEP / P 常量），
//   所以**任何命令都"接受"它们**——哪怕这个命令根本用不到。
//   这是登记在案的现状（GAPS），不是设计意图：第二步要把它们挪进各命令的声明里。
//   --cred 已迁出：只有 sub / sheet / text 的 accepts 声明消费；view 的 compatAccepts 保留
//   「接受参数但不读取或使用该凭证」的兼容行为。
export const GLOBAL_PARAMS = ['help', 'step', 'p'] satisfies FlagName[]

// C230 / B3 缩小版：运行时「该命令认不认这个参数」的唯一判据来源。
//   额外豁免不是拍脑袋加的，是现算出来的：求值 COMMANDS 的 accepts 并集，
//   KNOWN_FLAG_NAMES 里从未出现的恰好是 help / asr-max / quiet / keep-source 这 4 个
//   （help 已在 GLOBAL_PARAMS；其余 3 个就是下面的额外豁免）。
//     · asr-max：在 tuning() 里读，从不在分派链上出现，但真的生效（HELP 也宣传了它）；
//     · quiet：index.js 的 execute 对**所有命令**无条件下发，CLI 侧由 setQuiet() 统一读；
//     · keep-source：通用 URL 的下载产物收尾开关，在 runGeneric() 里由 flag() 读，
//       而 runGeneric() 位于分派链之前（dispatchParams 的扫描起点是 --help 拦截那行），
//       所以它和 asr-max 一样「真生效但不在任何命令段里」。它不能写进 asr/frames/text
//       的 accepts —— 那三个命令段是 B 站 BV 路径，根本不下载原片，写进去就是假声明。
//   少了这几条，`asr --asr-max 1000`、面板发来的任何一次调用、以及
//   `frames <通用URL> --keep-source` 都会被 C230 打成「本命令不接受」——参数明明生效。
//   这份集合只做「不误伤」，不用来放宽任何现有校验；新增全局读的 flag 必须同步这里，
//   同时补一条 GAPS 登记，让「消费点不在分派链」这件事有两端咬的记录。
//   clean 是例外：它不读 keep-source，由 unsupportedKeepSource() 在分派前明确拒绝（rc=2）。
//   豁免只是不打那句会误导人的「已按忽略处理」，不代表参数可以静默无效。
// v2026-11-02 第二步之后：format / out 由 lib/output-contract.mjs 在入口统一求值（所有命令共用），
//   不再逐个写进 COMMANDS[].accepts（R1：去掉重复登记与死 overrides）。
export const RUNTIME_GLOBAL_PARAMS = Object.freeze([...GLOBAL_PARAMS, 'asr-max', 'quiet', 'keep-source', 'format', 'out'] satisfies FlagName[])

/**
 * 近似参数名判定的「安全档」：带上它会更安全，或至少不会更危险。
 *
 * 原来一刀切的「长度差 > 2 不比前缀」把方向搞反了 —— 被放过去的恰好是
 *   --dry / --recy / --rec / --sm 这类「砍掉尾巴」的手打缩写，它们本想启用保护，
 *   被忽略后 clean 按默认 permanent 直删；而被拒掉的 --sma / --recycl（差 1–2）
 *   反而只是让用户重敲一次。错拒的代价是再敲一遍，误放的代价是文件没了。
 * 所以安全档的前缀匹配不设长度差门槛；其余参数（尤其 permanent / all /
 *   force-unknown，误放与不带它们一样）沿用差 ≤ 2 的旧门槛，避免 --p 这类
 *   单字母全局参数被前缀吃掉。短名门槛（已知名归一化长度 < 3 只比相等）两档都保留。
 */
export const SAFE_NEAR_FLAGS = Object.freeze(['dry-run', 'recycle', 'smart', 'keep-source', 'scope', 'scope-extra'] satisfies FlagName[])

/**
 * 某命令在某入口的「接受参数」基集。
 *   · accepts 是分派链真传的命令参数；
 *   · RUNTIME_GLOBAL_PARAMS 是 step/p/asr-max/quiet/keep-source/format/out（见 GAPS）；
 *   · compatAccepts 是保留但明确不消费的兼容参数（目前只有 view --cred）；
 *   · --head / --full 在斜杠/工具入口是所有宿主可调用命令的宿主回复层参数（由 trimForModel
 *     消费，不改变 CLI 是否接受；CLI 仍只按 accepts/RUNTIME_GLOBAL_PARAMS 判断）。
 */
export type ParamEntry = 'cli' | 'slash' | 'tool'
type EntryOptions = { readonly entry?: ParamEntry }
export function acceptedFlagsFor(cmd: string, { entry = 'cli' }: EntryOptions = {}): Set<FlagName> {
  const c = commandSpec(cmd)
  if (!c) return new Set()
  const set = new Set([...(c.accepts || []), ...RUNTIME_GLOBAL_PARAMS, ...(c.compatAccepts || [])])
  if (entry === 'slash' || entry === 'tool') {
    set.add('head')
    set.add('full')
  }
  return set
}

// 两个宿主入口共用值编码；入口先按自己的规则接纳，回复层独用的选项不进 CLI。
export function cliOptionArgv(command: string, entries: Iterable<readonly [string, unknown]>): string[] {
  const allowed = acceptedFlagsFor(command, { entry: 'cli' })
  const argv = []
  for (const [name, value] of entries) {
    if (!isFlagName(name) || !allowed.has(name)) continue
    const flag = '--' + name
    if (flagKindOf(name) === 'bool') {
      if (value === true) argv.push(flag)
    } else {
      const word = String(value)
      if (word === '' || word.startsWith('--')) argv.push(flag + '=' + word)
      else argv.push(flag, word)
    }
  }
  return argv
}

/** 已知 flag 名里，本命令本入口不接受的集合（排序去重）。未知 flag 一律不返回。 */
export function unacceptedFlagNames(cmd: string, names: readonly unknown[] = [], opts: EntryOptions = {}): string[] {
  if (!commandSpec(cmd)) return []
  const accepted = acceptedFlagsFor(cmd, opts)
  const out = new Set<string>()
  for (const n of names) {
    if (!isFlagName(n)) continue
    if (!accepted.has(n)) out.add(n)
  }
  return [...out].sort()
}

/**
 * 返回 argv 里「本命令不接受」的已知 flag 名（排序去重）。
 * 纯函数：不读环境、不碰 IO、不改退出码。CLI 只用来打一行 ⚠ 用，不拦执行、不下发参数；
 * 斜杠/工具入口在 spawn 前用 unacceptedFlagNames 直接拒绝（入口契约不同，判据同源）。
 *  · 未知 flag 不在返回里 —— 那条已有「未知参数」提示，别对同一个参数报两遍。
 *  · COMMANDS 里没有的命令返回空 —— 元命令与裸跑不归这条管。
 */
export function unacceptedFlags(cmd: string, argv: readonly unknown[] = []): string[] {
  if (!commandSpec(cmd)) return []
  const names = []
  for (const a of argv) {
    if (typeof a !== 'string' || !a.startsWith('--')) continue
    const n = a.slice(2).split('=')[0]
    if (n) names.push(n)
  }
  return unacceptedFlagNames(cmd, names)
}

/**
 * 删除类命令的干跑契约：`deletes: true` 的命令必须自己实现 --dry-run。
 *
 * 没实现却收到 --dry-run 时返回拒绝原因，调用方据此 rc=2 拒绝执行；不许退化成
 * 「打一行『已按忽略处理』后照删」——那正是会真删用户缓存的形态。
 * 纯函数：不读环境、不碰 IO、不改退出码。`commands` 可注入，于是「将来新增一个
 * 删除类命令却忘了实现干跑」也能被同一条判据当场验到，不必等它先出一次事故。
 */
export function unsupportedDryRun(cmd: string, argv: readonly unknown[] = [], commands: CommandTable = COMMANDS): string | null {
  const c = commandSpec(cmd, commands)
  if (!c || c.deletes !== true) return null
  const wantsDry = argv.some((a) => typeof a === 'string' && (a === '--dry-run' || a.startsWith('--dry-run=')))
  if (!wantsDry) return null
  if ((c.accepts || []).includes('dry-run')) return null
  return `${cmd} 是删除类命令，但还没实现 --dry-run；为防止误删，本次已拒绝执行（去掉 --dry-run 才会真正执行）`
}

/**
 * 单文件产物命令收到 `--dry-run` 时必须明确拒绝，不许先警告「已按忽略处理」再照跑。
 *
 * 与 unsupportedDryRun 的区别：那条管的是**删除类**命令（`deletes: true`），怕的是误删；
 * 这条管的是**没实现预演、却又会下载/抽帧/联网**的成图命令，怕的是用户以为在预演、
 * 实际已经跑起来了。substrip 原来正是这个形态：`--dry-run` 落在 unacceptedFlags 里
 * 打一行「本命令不接受 --dry-run（这些参数不会生效，已按忽略处理）」之后照旧进入
 * `resolveSource` → 短链展开（联网）→ `viewOf`（联网）→ 下载 → 抽帧。
 *
 * `wantsPreview` 由调用方用 `flag('dry-run')` 求得，不在本函数里自己解析 argv：
 *   `--dry-run=0` / `=false` / `=off` 是「明确不要预演」，那种形态该照常跑，不能拒。
 *   布尔值解释与 flagFromArgv 共用本模块的 boolValueOf。
 *
 * 纯函数：不读环境、不碰 IO、不改退出码；`commands` 可注入。将来 substrip 真实现了预演，
 * 把 `dry-run` 写进 accepts 就自动放行，不用再拆闸。
 */
export function unsupportedPreviewReject(cmd: string, wantsPreview = false, commands: CommandTable = COMMANDS): string | null {
  const c = commandSpec(cmd, commands)
  if (!c || c.rejectsPreview !== true) return null
  if (!wantsPreview) return null
  if ((c.accepts || []).includes('dry-run')) return null
  return `${cmd} 没有预演（--dry-run）：本命令会下载并抽帧，无法只出计划。本次已拒绝执行（去掉 --dry-run 才会真正执行）`
}

/**
 * 清缓存命令收到 --keep-source 时必须明确拒绝，不许静默忽略后照删。
 *
 * --keep-source 在 RUNTIME_GLOBAL_PARAMS 里（消费点在分派链之前的 runGeneric()），
 * 所以 unacceptedFlags() 对它一律豁免、连一行「本命令不接受」都不会打；而 clean 段
 * 完全不读它。用户显式表达了「我要保留原片」，程序却按默认策略把 gen-<hash> 下的
 * 原视频/音轨永久删掉 —— 承诺与行为相反，和 C236 的「--dry-run 被忽略后照删」同一家族。
 *
 * 与 unsupportedDryRun 同构：靠 deletes: true 认删除类命令，可注入 commands，
 * 纯函数、不读环境、不碰 IO、不改退出码。将来某条命令真把 keep-source 写进 accepts
 * 并实现了保留，这里自动放行，不需要再拆闸。
 */
export function unsupportedKeepSource(cmd: string, argv: readonly unknown[] = [], commands: CommandTable = COMMANDS): string | null {
  const c = commandSpec(cmd, commands)
  if (!c || c.deletes !== true) return null
  const wants = argv.some((a) => typeof a === 'string' && (a === '--keep-source' || a.startsWith('--keep-source=')))
  if (!wants) return null
  if ((c.accepts || []).includes('keep-source')) return null
  return `${cmd} 不接受 --keep-source：它是通用 URL 下载产物的保留开关，对清缓存没有作用。为避免「以为原片留着、实际被删除」，本次已拒绝执行（去掉 --keep-source 才会真正执行）`
}

/**
 * 删除类命令收到「近似已知参数名」的未知 token 时明确拒绝，不许静默忽略后照删。
 *
 * 近似基准不是全项目参数表，而是「本命令真的吃的参数 ∪ 运行时全局参数」：
 * 别的脚本的合法参数（如依赖安装脚本的 --proxy / --gpu / --mirror）不在其中，
 * 不该被当成拼错的开关。归一化（去连字符、转小写）后比较，相等或互为非空
 * 真前缀算近似；前缀比不比长度差，按 SAFE_NEAR_FLAGS 分档决定（见该常量注释）。
 * 单字母 / 双字母的已知名只参与相等比较，不参与前缀比较 —— 否则分P参数会把
 * 所有以它开头的他处参数一律误判成拼错。等于基准中任一名的 token 一律放过；
 * 不扩大到「所有未知 token 一律拒」，免得把 --out /path 这类自由值也打掉。
 * 纯函数、不读环境、可注入 commands；只在 deletes: true 的命令上生效。
 */
export function unsupportedNearFlag(cmd: string, argv: readonly unknown[] = [], commands: CommandTable = COMMANDS): string | null {
  const hit = findNearFlag(cmd, argv, commands)
  if (!hit) return null
  return `${cmd} 收到 --${hit.name}，它和已知参数 --${hit.near} 只差一点；删除类命令不猜你的意思，本次已拒绝执行（请写完整的 --${hit.near}）`
}

/**
 * 只返回被拒的 token 与它最近似的已知名，不带文案。
 *
 * CLI 的未知参数拼写提示靠它避开同一个 token：一句「已按忽略处理」与一句
 * 「已拒绝执行」并排时，用户只读到第一句，等于把拒绝说成了放行。
 * 与 unsupportedNearFlag 同源，不会出现「拦下的是 A、提示跳过的是 B」。
 */
export function nearFlagHit(cmd: string, argv: readonly unknown[] = [], commands: CommandTable = COMMANDS): NearFlag | null {
  return findNearFlag(cmd, argv, commands)
}

function findNearFlag(cmd: string, argv: readonly unknown[] = [], commands: CommandTable = COMMANDS): NearFlag | null {
  const c = commandSpec(cmd, commands)
  if (!c || c.deletes !== true) return null
  const basis = [...new Set([...(c.accepts || []), ...RUNTIME_GLOBAL_PARAMS])]
  const norm = (s: string) => s.replace(/-/g, '').toLowerCase()
  const safe = new Set(SAFE_NEAR_FLAGS.map(norm))
  for (const a of argv) {
    if (typeof a !== 'string' || !a.startsWith('--')) continue
    const name = a.slice(2).split('=')[0]
    if (!name || basis.some(k => k === name)) continue
    const n = norm(name)
    const near = basis.find((k) => {
      const nk = norm(k)
      if (nk === n) return true
      // 短名门槛两档都留着：p 是分P参数，--pe / --pr / --proxy 都不许被它吃掉。
      if (nk.length < 3) return false
      // 安全档不设长度差门槛，危险档与其余全局参数仍按差 ≤ 2 比前缀。
      if (!safe.has(nk) && Math.abs(nk.length - n.length) > 2) return false
      return n.startsWith(nk) || nk.startsWith(n)
    })
    if (near) return { name, near }
  }
  return null
}

// ── 命令表 ──────────────────────────────────────────────────────
// accepts：该命令在分派链上真的把哪些参数传下去了。
//   判据是**代码**，不是抽取器的眼睛：`step: STEP` / `p: P` 这类经全局常量的传参
//   也是真传了。第一步起草时抽取器认不出常量形态（当时的抽取器已修），
//   那批就把 step / p 从全表删掉了 —— 判据的盲区不该由被测对象来补。
// overrides 已删除（C07）：format/out 的域与配对只在 lib/output-contract.mjs 声明。
// target：缺目标时提示里该说「缺什么」。
type CommandSpec = {
  readonly accepts: readonly FlagName[]
  readonly compatAccepts?: readonly FlagName[]
  readonly deletes?: boolean
  readonly rejectsPreview?: boolean
  readonly meta?: boolean
  readonly target: string
  readonly doc: string
}
// Guard injection only needs the rule subset. Existing JS tests inject partial commands.
type CommandRule = Pick<CommandSpec, 'accepts' | 'compatAccepts' | 'deletes' | 'rejectsPreview' | 'meta'>
type CommandTable = Readonly<Record<string, CommandRule | undefined>> | null | undefined
type NearFlag = { name: string; near: FlagName }
function commandSpec(name: unknown, commands: CommandTable = COMMANDS): CommandRule | undefined {
  return typeof name === 'string' && commands && Object.hasOwn(commands, name) ? commands[name] : undefined
}

export const COMMANDS = {
  login: { accepts: ['check', 'key', 'poll'], target: '（无目标）', doc: '扫码登录 / 检查凭证' },
  help: { accepts: [], target: '（无目标）', meta: true, doc: '打印 HELP（元命令，不列进 HELP 的命令清单）' },
  search: { accepts: ['days', 'limit', 'order'], target: '搜索关键词', doc: '搜视频' },
  hot: { accepts: ['limit'], target: '（无目标）', doc: '综合热门榜' },
  peek: { accepts: ['ffmpeg', 'fresh', 'p'], target: 'BV 号或链接', doc: '标题/简介/热评 + 5 帧' },
  view: { accepts: ['p'], compatAccepts: ['cred'], target: 'BV 号 / 链接 / 通用 URL（热评仅 B 站分支；通用 URL 需 yt-dlp）', doc: '元数据与热评（--cred 仅保留兼容：不消费指定凭证，也不因此使用登录态）' },
  sub: { accepts: ['cred', 'full', 'head', 'no-time', 'p'], target: 'BV 号或链接', doc: '字幕' },
  comments: { accepts: ['full'], target: 'BV 号或链接', doc: '评论区' },
  danmaku: { accepts: ['p'], target: 'BV 号或链接', doc: '弹幕热区' },
  asr: { accepts: ['ffmpeg', 'full', 'head', 'p'], target: 'BV 号 / 链接 / 通用 URL', doc: '本地转写' },
  frames: { accepts: ['at', 'ffmpeg', 'fresh', 'ocr', 'p', 'scene', 'step'], target: 'BV 号 / 链接 / 通用 URL', doc: '抽帧' },
  sheet: { accepts: ['at', 'cred', 'cues', 'dry-run', 'dur', 'ffmpeg', 'fresh', 'grid', 'p', 'step'], target: 'BV 号或链接', doc: 'N 帧按网格拼图（--cues 挂台词；--dry-run 只出计划）' },
  substrip: { accepts: ['ffmpeg', 'fresh', 'p', 'step'], target: 'BV 号或链接', rejectsPreview: true, doc: '底部字幕带竖拼' },
  ocr: { accepts: ['ffmpeg', 'p', 'step'], target: 'BV 号或链接', doc: '抽帧 + OCR' },
  text: { accepts: ['cred', 'fast', 'ffmpeg', 'full', 'head', 'mark-seen', 'no-time', 'p', 'step', 'verify'], target: 'BV 号 / 链接 / 通用 URL', doc: '字幕 + 转写 + OCR 的合一入口' },
  local: { accepts: ['ffmpeg', 'frames', 'fresh', 'ocr', 'step'], target: '本地文件路径', doc: '本地视频/音频转写 + 抽帧 OCR' },
  clean: { accepts: ['dry-run', 'force-unknown', 'all', 'permanent', 'recycle', 'smart', 'scope', 'scope-extra'], deletes: true, target: '（无目标）', doc: '清缓存（--dry-run 只列不删，--all 清到只剩标记，--scope 点选清理范围）' },
  doctor: { accepts: [], target: '（无目标）', doc: '七项环境自检：ffmpeg / ffprobe / ASR / B 站凭证 / 缓存 / deps / 模型（不联网 / 不改文件 / 不写缓存）' },
} satisfies Record<string, CommandSpec>

export type CommandName = keyof typeof COMMANDS

// ── 现状偏差登记 ────────────────────────────────────────────────
// 每条 check 接收 audit 采集到的 facts，返回 true = 「差异现在还真的在」。
// 修好之后 check 会变 false，audit 立刻报 stale —— 逼着人回来撤登记。
//
// **这里只放静态可判的**。行为类的偏差（--step 拿到 NaN、--grid 传 abc 会怎样、
//   text --format xml 报错却 rc=0）静态读源码判不了，归到 verify-params 的真跑断言
//   （参数契约-4 已覆盖 --step），第二步逐条转成真跑判据。
export type AuditFacts = {
  readonly helpCmds: readonly string[]
  readonly dispCmds: readonly string[]
  readonly consumed: readonly string[]
  readonly dispatchParamsAny: readonly string[]
  readonly dispatchParams: Readonly<Record<string, readonly string[] | undefined>>
  readonly stepAcceptedByNonUser: boolean
}
type Gap = {
  readonly id: string
  readonly what: string
  readonly removeWhen: string
  readonly check: (facts: AuditFacts) => boolean
}
export const GAPS = [
  // 已消：quiet-undocumented（第一步登记，第二步撤）。HELP 补上了 `--quiet` 的说明，
  //   差异不复现 —— 蹭到的是常驻断言「参数契约-7：表里每个 flag 都要在 HELP/README 有一处说明」，
  //   不需要在 GAPS 里再留一条。顺带更正第一步的错判：--quiet **不是**死 flag，
  //   `tools/cli-io.mjs:88` 的 `argv.includes('--quiet')` 就是它的消费点，B33 还有整条判据守着；
  //   第一步判错是因为消费点扫描器只认 opt()/flag()，已在 verify-params 里补上第三种形态。
  {
    id: 'asr-max-off-dispatch',
    what: '--asr-max 不在分派链上：它在 tuning() 内部 opt(\'asr-max\') 读，仅 B 站 text/asr 的本地转写闸门生效（通用 URL 与 local 不应用），从不入 COMMANDS[].accepts',
    removeWhen: '把 asr-max 从 tuning() 的隐式 opt 读取改为分派链按命令传参，并在 text/asr 的 accepts 声明后撤本条',
    check: (f) => f.consumed.includes('asr-max') && !f.dispatchParamsAny.includes('asr-max'),
  },
  {
    // 与 asr-max 同构：消费点在分派链**之前**的 runGeneric() 里（通用 URL 下载产物收尾开关），
    //   dispatchParams 的扫描起点是 --help 拦截那行，根本扫不到它。
    // 判据作者早已把 src.type === 'generic' 段排除在命令归属外（「任意命令遇到通用 URL，
    //   不是某一条命令的参数」），所以这个 flag 天然不属于任何 COMMANDS[].accepts。
    // 唯一正确的归属是 RUNTIME_GLOBAL_PARAMS（运行时不误伤）+ 本条登记（位置偏差两端咬）。
    // 谁把它挪进分派链命令段，check 会变 false → 判据报 stale，逼他撤登记并同步 accepts。
    id: 'keep-source-off-dispatch',
    what: '--keep-source 不在分派链上：它在分派链之前的 runGeneric() 里由 flag() 读，靠 RUNTIME_GLOBAL_PARAMS 豁免，不能写进 asr/frames/text 的 accepts（那三段是 B 站 BV 路径，不下载原片）',
    removeWhen: '把 keep-source 的消费点移进分派链通用 URL 分支并按命令声明，或清理删除类命令的显式拒绝后撤本条',
    check: (f) => f.consumed.includes('keep-source') && !f.dispatchParamsAny.includes('keep-source'),
  },
  {
    id: 'global-step-p-accepted-everywhere',
    what: '--step / --p 在分派链之前被统一读掉（STEP / P 常量），所以 clean / login / view 这些命令也"接受"它们（传了不报错、也不生效）；--cred 已从全局迁出（sub/sheet/text 声明消费，view 仅 compatAccepts 兼容），不在本条',
    removeWhen: '把 step/p 从分派前全局常量迁进各命令 accepts（或未声明命令拒绝/告警），并同步现有命令参数表后撤本条',
    // 2026-11-02：这条原来还包含 --cred。--cred 后来从「分派前统一读的 CRED 常量」
    //   改成 sub / sheet / text 各自在分派链里 opt('cred')，它不再是「全局接受」，
    //   所以本条收窄成 step / p 两个 —— 它们确实还是 STEP / P 常量。
    //   注意这**没修掉** clean / login / view 收到 --cred 也不报错这件事：那属于
    //   「没有任何机制检查命令认不认某参数」（见 verify-params 契约-9 的注释），是另一件事。
    // 2026-11-02 第二步补（抽取器认常量之后）：原来的 check 是
    //   `!f.dispatchParamsAny.includes('step')` —— 抽取器一认出 `step: STEP`，这个条件
    //   就恒为 false，这条登记会立刻被判「过期」。可差异其实还在，是判据表达错了。
    //   现在改成**真跑**：给 view 一个它不用的 --step（也不给 BV），只要 stderr 里
    //   没有「未知参数」，就说明命令层面没有过滤参数的出口。
    //   后面把那个出口做出来之后，这条会自然变 false → 判据提示撤登记。
    check: (f) => ['step', 'p'].every((n) => f.consumed.includes(n)) && f.stepAcceptedByNonUser,
  },
] satisfies Gap[]

// ── 对账 ────────────────────────────────────────────────────────
// facts 由调用方从 look.mjs 源码抽出来（抽取器在 tools/verify-params.mjs，
//   因为「解析被测对象」这件事不该住在被测对象将来要 import 的模块里）。
//   helpCmds        HELP 正文里 `node look.mjs <cmd>` 出现的命令
//   dispCmds        分派链 `} else if (cmd === 'x')` 的命令
//   knownFlags      KNOWN_FLAGS 的条目
//   consumed        全文件真正被 opt('x') / flag('x') 读过的 flag
//   dispatchParams  { 命令: [该命令段内出现的 flag] }
// 返回 { cmds, flags, gaps, stale }：前三组是「未登记的差异」，最后一组是「已登记但已失效」。
//   分四组而不是一个扁平数组，是为了让三条断言各盯一组——红了能直接看出是哪一层对不上，
//   不用去猜一串中文里哪句是关于命令的、哪句是关于 flag 的。
export function audit(facts: AuditFacts) {
  const cmds = []
  const flags = []
  const gaps = []
  const stale = []
  const setOf = (a: readonly string[]) => new Set(a)
  const tableCmds = Object.keys(COMMANDS)
  const bizCmds = tableCmds.filter((c) => !commandSpec(c)?.meta)

  // ① 命令表 × 分派链：双向一致（元命令豁免 HELP 清单，但必须真的在分派链里）
  const disp = setOf(facts.dispCmds)
  const notInDisp = tableCmds.filter((c) => !disp.has(c))
  if (notInDisp.length) {
    cmds.push(`参数表有、分派链没有：${notInDisp.join(' ')} —— 表在承诺一个不存在的命令`)
  }
  const notInTable = facts.dispCmds.filter((c) => !tableCmds.includes(c))
  if (notInTable.length) {
    cmds.push(`分派链有、参数表没登记：${notInTable.join(' ')} —— 加了命令没进表，下一次改动会漏掉它`)
  }

  // ② 命令表 × HELP：业务命令必须都在 HELP 清单里
  const help = setOf(facts.helpCmds)
  const notInHelp = bizCmds.filter((c) => !help.has(c))
  if (notInHelp.length) {
    cmds.push(`参数表有、HELP 没列：${notInHelp.join(' ')} —— 用户查不到这个命令`)
  }
  const helpNotInTable = facts.helpCmds.filter((c) => !tableCmds.includes(c))
  if (helpNotInTable.length) {
    cmds.push(`HELP 列了、参数表没登记：${helpNotInTable.join(' ')}`)
  }

  // ③ 命令表 accepts × 分派链实际传的：逐命令逐个比
  //    这是整张表最有用的一条 —— 它把「这个命令认 X」和「代码真的把 X 传下去了」钉在一起。
  for (const c of tableCmds) {
    const declared = [...(commandSpec(c)?.accepts || [])].sort()
    const actual = [...(facts.dispatchParams[c] || [])].sort()
    const onlyDeclared = declared.filter((x) => !actual.includes(x))
    const onlyActual = actual.filter((x) => !declared.some(d => d === x))
    if (onlyDeclared.length) {
      cmds.push(`${c}：参数表声明 ${onlyDeclared.join(' ')}，分派链没传 —— 声明了却没生效`)
    }
    if (onlyActual.length) {
      cmds.push(`${c}：分派链传了 ${onlyActual.join(' ')}，参数表没声明 —— 表漏了`)
    }
  }

  // ④ 每个 flag 都要有消费点。
  //    第一步这里还兼管「dead 分类」——那是错的：`--quiet` 有消费点（argv.includes 形态），
  //    只是判据的扫描器不认那种写法。现在**没有 dead 这个分类**：一个 flag 要么有人读，
  //    要么它就是多余的，不该靠一个标记留在表里。
  //    `consumed` 由调用方采集，必须同时认 `opt('x')` / `flag('x')` / `argv.includes('--x')` 三种形态。
  const tableFlags = Object.keys(FLAGS)
  const consumed = setOf(facts.consumed)
  for (const f of tableFlags) {
    if (!consumed.has(f)) {
      flags.push(`--${f} 在表里，但全文件没人读它 —— 要么补消费点，要么从表里删掉（不许静默留着）`)
    }
  }

  // ⑤ GAPS 两端咬：该在的必须还在，修好了必须撤登记；每条还必须写清何时可撤
  for (const g of GAPS) {
    if (!g.removeWhen || !String(g.removeWhen).trim()) {
      gaps.push(`GAPS[${g.id}] 缺 removeWhen：保留理由与撤销条件要写清，不能只登记不复核`)
    }
    let still
    try {
      still = g.check(facts)
    } catch (e) {
      gaps.push(`GAPS[${g.id}] 的 check 抛了：${e instanceof Error ? e.message : String(e)}`)
      continue
    }
    if (!still) {
      stale.push(
        `${g.id}：这个差异已经不复现了 —— 先确认是真修好了，再把这条从 GAPS 删掉` +
          `（过期登记会让后来的人以为还有坑，比没登记更费时间）`,
      )
    }
  }

  return { cmds, flags, gaps, stale }
}
