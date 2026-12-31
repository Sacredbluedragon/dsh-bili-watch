import { writeSync } from 'node:fs'

/**
 * 断言执行器：一条断言怎么算「跑过」、怎么算「通过」。
 *
 * 为什么单独成文件（2026-10-31 单独成文件）：
 *   原来这个函数是 tools/verify.mjs 里的一个局部 const，**外面碰不到**，于是它自己是唯一
 *   没有任何断言的代码——而它恰恰是「所有断言是否真跑」的唯一开关。
 *   今天实证的假绿（`check('X', async () => {...})` → 记一笔 PASS、断言体一行没跑）就住在
 *   这几行里：反向测试救不了它（反向也不跑），三问也救不了它（它连问题都不进场）。
 *
 *   所以把判据抽到这里，让 verify.mjs 里的 C77 能**直接 import 它**、喂一个 async 回调，
 *   验「它必须记 FAIL」。这条自检与 fnBody 的编译自检同一优先级：验的是「我们还在检查」。
 *
 * 契约（别改，改了 C77 会红）：
 *   - 入参 results 是调用方的结果数组，本函数只往里 push，不持有状态；
 *   - 回调返回 thenable → 记 FAIL（本验证器是同步的，Promise 永远不会被 await）；
 *   - 回调内部已 push 过结果（skip()）→ 不再补 PASS，避免同一条断言 PASS+SKIP 各记一笔；
 *   - 回调抛错 → 记 FAIL，detail 取错误消息。
 *
 * 第二参数 select（C247）：可选函数，返回 false 时**在调用 fn 之前直接 return**。
 *   不传（或传 null）时行为与加这个参数之前逐字节一致 —— C77 与 verify-params 都不传，
 *   默认路径不因 `--only` 多跑或漏跑任何一条。过滤只做「不执行」，不做「跑了再过滤输出」。
 */

/**
 * @param {Array<{name: string, ok: boolean, skip?: boolean, detail?: string}>} results
 * @returns {(name: string, fn: () => unknown) => void}
 */
/**
 * 把抛出物转成 detail 字符串，**任何情况下都不许再抛**（2026-11-01，P1-7）。
 *
 * 为什么不能直接 `String(e)`：它不是安全的。
 *   - `Object.create(null)` → TypeError: Cannot convert object to primitive value
 *   - 自定义 `toString()` 自己抛的对象 → 原样抛出来
 *   - 把 Symbol 拼进模板串 → TypeError
 * 而那行原来就在 `catch` 里 —— 于是「记录失败」这一步自己失败，验证器崩在做记录这一行，
 * 一条结果都没 push，进程退出码还不是 1（是 uncaughtException 的 1，但汇总一行都没打，
 * 看上去像是「验证器根本跑不起来」，而不是「有一条断言失败」）。
 *
 * 顺序：先要 message（最常见，Error 实例）→ 再 String() → 再 Object.prototype.toString
 *   （这个对 null 原型对象也是安全的，返回 '[object Object]'）→ 最后给一句人话兜底。
 */
function safeMsg(e) {
  try {
    if (e !== null && e !== undefined) {
      const m = e.message
      if (m != null) return String(m)
    }
  } catch {}
  try {
    return String(e)
  } catch {}
  try {
    return Object.prototype.toString.call(e)
  } catch {}
  return '<抛出物无法转成字符串>'
}

export function makeChecker(results, select = null, dryRun = false, timings = null, onCheckComplete = null) {
  if (!Array.isArray(results)) throw new TypeError('makeChecker 需要一个结果数组')
  if (select !== null && typeof select !== 'function') throw new TypeError('makeChecker 的 select 必须是函数或 null')
  // 计时账本（可选）：只记「判据体本身」的进程内墙钟，不记 select/登记的耗时。
  //   单独一个数组，不塞进 results —— results 的每一项都被断言按字段严格比对过
  //   （C77 的 ④/⑤ 直接 `r[0].detail === '同步炸了'`），往里加字段会改掉那些对象的形状。
  //   不传这个参数时行为与之前逐字节一致（老调用方 / 喂桩 selftest 全都不传）。
  if (timings !== null && !Array.isArray(timings)) throw new TypeError('makeChecker 的 timings 必须是数组或 null')
  if (onCheckComplete !== null && typeof onCheckComplete !== 'function') {
    throw new TypeError('makeChecker 的 onCheckComplete 必须是函数或 null')
  }

  return function check(name, fn) {
    // C247：这一行必须在 try / fn() 之前。放在后面就成了「跑了再丢结果」，
    // 那既没省上下文也没省时间，还让「只跑了 N 条」变成一句谎话。
    if (select && !select(name)) return
    const before = results.length
    const t0 = timings ? Date.now() : 0
    // 轻量探针模式（C416 用）：select 照常判定跳过、累计数与提示行走真逻辑，
    //   但不执行判据体 —— 秒级返回，专供"从输出反推跳过决策"的判据取证。
    //   默认 false，C77 等喂桩调用不传第三参，行为一字不变。
    if (dryRun) { results.push({ name, ok: true, detail: '(dry probe)' }); return }
    try {
      const detail = fn()
      // 本验证器是同步的：async 回调返回的 Promise 不会被 await，也就不会抛到下面的 catch 里——
      //   结果是「断言体一行没跑，却记了一笔 PASS」。这是最省事的一种假绿（比 C73 那版还隐蔽），
      //   所以在这里直接拦住，而不是靠写的人记得「别写 async」。
      //   C77 就是钉这一条的：喂 async 回调，必须看到 FAIL。
      if (detail && typeof detail.then === 'function') {
        // 2026-11-01（P1-6）：既然我们把 Promise 拒之门外，就得负责接住它的拒绝。
        //   不接的后果：那个 Promise 的 reject 没人处理 → unhandledRejection。
        //   实测 C77 自己 ① 的 selftest（async 回调里 `throw new Error('这行永远进不了 catch')`）
        //   就是靠这一句，在 verify 末尾的「延迟异步检测」里被报成「断言体之外起的异步里抛了错」
        //   —— 假阳性。执行器造成的未处理拒绝，应该在执行器这里消掉。
        if (typeof detail.catch === 'function') detail.catch(() => {})
        throw new Error('check 的回调返回了 Promise：验证器是同步的，异步断言会被记成通过（假绿）。改成同步写法')
      }
      // 2026-10-30（WB-CN）：断言内部调了 skip() 再 return 时，这里不能再补一条 PASS——
      //   skip() 已经自己 push 过一笔，补进去就成了「同一条断言 SKIP + PASS 各一行」，
      //   通过数虚高 1（发布树的 C11 一直是这样：53 通过/3 跳过，真实是 52/3）。
      //   判据用「这一趟有没有新结果」，不猜名字——skip() 传的是短名，与 check 的全名对不上。
      //
      // 局部 skip 例外（C164）：只跳过某一个子项、其余子项仍跑完并返回了实质说明串，
      // 这时主 check 必须补一条 PASS，否则硬判结果和 return 的 detail 都被吞掉，
      // 汇总里只剩一条短名 SKIP。整体 skip 的写法统一是 return 'ok' / return（无值），
      // 只有返回了非空、非 'ok' 的说明串才算局部 skip —— 不会碰 C114/C11/C41/C115 等。
      const skippedHere = results.slice(before).some((r) => r.skip)
      const partialSkip = skippedHere && typeof detail === 'string'
        && detail.length > 0 && detail !== 'ok'
      if (results.length === before || partialSkip) {
        results.push({ name, ok: true, detail: detail ?? '' })
      }
    } catch (e) {
      // 2026-11-01（P1-7）：原来是 `e?.message ?? String(e)` —— String(e) 自己会抛（见 safeMsg 注释）。
      results.push({ name, ok: false, detail: safeMsg(e) })
    } finally {
      // 计时收尾：无论通过、失败、内部 skip 都记一笔，取编号供汇总排序。
      //   用 finally 而不是各分支各写一次——漏一个分支就会出现「某类判据永远不进耗时榜」，
      //   而它恰好可能是最慢的那条（失败的判据常是超时导致的）。
      if (timings) timings.push({ name, id: checkId(name), ms: Date.now() - t0 })
      onCheckComplete?.(before)
    }
  }
}

// 中途留痕只走 stderr，不是第二份成绩。短行同步写给外层记录器，不等下一次进度或正常收尾。
export function makeFullProgress(results, writeLine = (line) => writeSync(2, line + '\n')) {
  let completed = 0, observed = 0
  // 非 check() 的确定失败可立即补记，但不占普通判据的 50 项进度计数。
  return (before, countCheck = true) => {
    if (results.length <= observed) return // 同一完成通知重复到达
    const end = results.length
    for (let i = Math.max(before, observed); i < end; i++) {
      const r = results[i]
      if (r.ok || r.skip) continue
      const id = checkId(r.name)
      if (/^(?:C\d+[A-Z]*|W-\d+)$/.test(id)) writeLine('[全量失败编号] ' + id)
    }
    observed = end
    if (countCheck && ++completed % 50 === 0) {
      const failed = results.filter((r) => !r.ok && !r.skip).length
      writeLine(`[全量进度] 已完成 ${completed} 条，失败 ${failed} 条，耗时 ${process.uptime().toFixed(1)} 秒`)
    }
  }
}

/**
 * 断言的失败信号：`must(cond, msg)` 判据不成立就抛。
 *
 * 为什么也搬进来（2026-11-01，P0-3）：
 *   verify.mjs 里 700 多处断言全靠它把「不成立」变成异常。它原来只是 verify.mjs 的
 *   文件局部常量，**外面碰不到，所以它自己是唯一没有任何断言的代码**——和上面 check()
 *   当初一模一样的处境。把它打空（`const must = () => {}`）实测：97 通过 / 7 失败 / 2 跳过，
 *   而 C77 当时仍然 PASS —— 那个 97 里的每一条都是假绿。
 *
 *   搬到这里之后，C77 能 import 同一个绑定、直接喂 false 验「必须抛」。
 *   注意 C77 验的是**这个文件导出的 must**；verify.mjs 必须 import 它而不是另写一份
 *   （另写一份 = 又回到「验的和用的不是一个东西」）。
 *
 * 契约（别改，改了 C77 会红）：
 *   - 只有 falsy 算失败（false / 0 / '' / null / undefined / NaN）；
 *   - 抛 Error，消息就是 msg 原文——C77 靠消息是不是原文判「抛的是不是 this must」。
 */
export function must(cond, msg) {
  if (!cond) throw new Error(msg)
}

// ── C247 · `--only` 的三个纯函数 ──
// 抽出来不是为了复用，是为了让 C271 能**真求值**被测对象：解析 / 匹配 / 提示行
// 三件事都在生产代码里，判据直接喂输入输出，不抠 verify.mjs 的源码文本猜行为。
// 分母口径（C286 统一后）：总数 = 判据单元数 = 所有 check() 调用数 + 顶层独立 skip 数；
// 分子 = 实际调用过断言体的条数。「其余 = 总数 − 分子」才自洽，且这个总数与默认全量
// 汇总行「通过 + 失败 + 跳过」同源。本函数不猜单位，由调用方把算好的总数传进来。
// 2026-11-14 20:56 老大指示（覆盖 2037 段 §三「不改解析语义、只加警告」）：
//   --only 后面写多个编号时，**空格分隔也要真跑多条**，不许静默忽略后续参数。
//   原先只取紧邻的一个 argv → `--only C370 C371` 只跑 1 条，写报告的人会拿到假凭证。
//   现在把 --only 之后连续的不带 '-' 的位置参数全收进来，再按 ',' 展开；
//   遇到 flag（--verbose / --fast / 任何 - 开头）即停止，不吞别的开关。
//   逗号形态、--only= 形态、'=Cxxx' 精确 spec、空值返回 [] 四种既有行为逐字节保持。
export function parseOnlySpecs(argv) {
  let first = null
  let restFrom = -1
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--only') {
      first = argv[i + 1] ?? ''
      restFrom = i + 2
      break
    }
    if (argv[i].startsWith('--only=')) {
      first = argv[i].slice('--only='.length)
      restFrom = i + 1
      break
    }
  }
  if (first === null) return null
  const raw = [first]
  for (let i = restFrom; i < argv.length; i++) {
    if (argv[i].startsWith('-')) break
    raw.push(argv[i])
  }
  return raw.join(',').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
}

/**
 * 编号或编号前缀：C268 精确、C24 前缀。
 * C284（0750 §四 bug 1）：以前这里只拼 'C' + 数字，把 C124b / W-07 / W-22 这类
 *   名字的字母后缀与 W- 前缀全丢了，--only C124b 永远选不中。
 *   现在统一走 checkId()：C124b → C124B、W-07 → W-07、中文开头 → null。
 *   --only C124B 只选 C124b 一条（精确）；--only C124 选 C124 与 C124b 两条（前缀）。
 *   W-07 这类非 C 编号同样支持 --only W-07 —— 派单要求「支持或文档写明不支持」，
 *   这里选支持，不改 README。
 *
 * 1300 §二② 新增精确 spec：'=C20' 只命中 checkId === 'C20' 的一条判据。
 *   旧 spec 是「相等或前缀」，短编号（C1 / C2 / C20 / C29 / C124）会连带命中一大片，
 *   没办法「单独跑一条」量墙钟；精确 spec 给 3c 的分档实测用。
 *   不带 '=' 的分支逐字节不变：C305 精确、C302,C305,C306 多选、C999999 空集、C1 前缀
 *   四种既有形态都不进新分支。C314 真跑这几种形态对照，改动这里必须同步看它。
 */
export function matchOnly(name, specs) {
  if (specs === null) return true
  const id = checkId(name)
  if (id === null) return false
  return specs.some((s) => s.startsWith('=')
    ? id === s.slice(1)
    : id === s || id.startsWith(s))
}

/** 默认路径（active=false）必须返回 null —— 不许天天冒出这行凭证变成噪音。 */
export function onlyNoticeLine(total, ran, active) {
  if (!active) return null
  return `[--only] 本 run 只跑了 ${ran} / ${total} 条，其余 ${total - ran} 条未执行`
}

// C376（2037 段 §一 B）：元判据汇总必须把「整趟总墙钟」与「最慢单次 spawn」分开报。
//   900000ms 是**每次 spawn 一个子进程**的上限，不是整趟的上限；把 911s 总墙钟和
//   900s 单次上限放一起会得出「差点被超时杀掉」的错误结论。放共享模块是为了让 C376
//   能 import 真求值（喂桩数据看两行输出），而不是读 verify-self.mjs 源码抠 console.log。
export function timingSummaryLines(totalMs, slowestSpawnMs, capMs = 900000) {
  const sec = (ms) => (ms / 1000).toFixed(1)
  const slow = Math.round(slowestSpawnMs)
  const rest = capMs - slow
  return [
    `总墙钟 = ${sec(totalMs)}s`,
    `最慢单次 spawn = ${sec(slowestSpawnMs)}s / ${slow}ms（上限 ${sec(capMs)}s / ${capMs}ms，余量 ${sec(rest)}s / ${rest}ms）`,
  ]
}

// ── C272 · 输出瘦身（2026-11-10，0750 派单第一层）──
// 抽出来不是为复用，是为让 C272 能**真求值**被测对象：默认该打什么、--verbose 该打什么，
// 判据直接喂一个结果数组看返回的 lines，不读 verify.mjs 的源码文本抠 console.log。
//
// 口径（与 0750 §二 的示例一致，两处例外是对派单的更正，见交付报告）：
//   - verbose=false（默认全量 / --fast）：只打 FAIL 与 SKIP 明细；PASS 不逐条列，
//     改成一行「[N 条 PASS 未列明细，加 --verbose 看]」；全绿时整段 ≤2 KB。
//   - verbose=true（--verbose，以及 --only 路径）：逐条打全明细，与瘦身之前逐字节同形。
//     --only 本来就是「只想看这几条」，把它们也瘦掉会违背它的用途，所以不瘦。
//   - 汇总行、空行位置、跳过明细块都不归本函数管（跳过明细仍在 verify.mjs 里），
//     这样「默认路径与今天逐字节一致」只剩「PASS 行换成计数行」这一处变化。
export function renderResults(results, opts = {}) {
  // forLog：落盘专用开关，强制全明细，与 stdout 的 verbose 解耦。
  //   stdout 走 verbose（默认瘦、--verbose/--only 全），落盘走 forLog（恒全明细）：
  //   日志是「半年后拿来做发版依据」的那份，PASS 明细不能被 stdout 的瘦身策略吞掉。
  const verbose = !!opts.verbose || !!opts.forLog
  const lines = []
  let pass = 0, fail = 0, skipN = 0
  for (const r of results) {
    if (r.skip) skipN++
    else if (r.ok) pass++
    else fail++

    if (verbose || !r.ok || r.skip) {
      const tag = r.skip ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'
      lines.push(`${tag}  ${r.name}${r.detail ? '  —  ' + r.detail : ''}`)
    }
  }
  if (!verbose && pass > 0) lines.push(`[${pass} 条 PASS 未列明细，加 --verbose 看]`)
  lines.push('')
  lines.push(`${pass} 通过 / ${fail} 失败 / ${skipN} 跳过`)
  return { lines, pass, fail, skipN }
}

// ── C275–C277 · 第二层「--fast 分档」（2026-11-10，0750 派单 §三）──
//
// 不许靠「看名字像不像慢判据」来跳：那是又一个按形状猜的坑（0.4.7 拿扩展名当归属证据
// 把用户文件删了）。这里三条路都是可枚举、可被判据真求值的：
//   ① 老判据走 SLOW_CHECKS（下面这份过渡清单，按编号，C276 用双向差集守着不漂）；
//   ② 本轮新判据一律用 slowCheck() 显式声明，工厂把「登记」做成可注入回调，
//      C276 真求值它必须真的调了 register 与 check，而不是一份空实现；
//   ③ 提示行是纯函数，判据直接喂数字，不读源码文本。
//
// 清单口径（对 0750 §三 的更正，见二层报告）：派单写「50 条 / 64 处」，那是只数
// spawnSync 与 execFileSync 的结果；派单判据 2 又要求把 runFixture 一起扫，两者合并
// 后是 93 条 / 114 处。本清单按后者，且排除 const runFixture = ... 定义体本身
// （它含 spawnSync，容易被误算到前一个判据头上）。处数明细在 _临时/r-verify/slow-draft.json。

/** 从判据全名取编号：C124b… → C124B、W-07… → W-07、C29… → C29；中文开头 → null。 */
export function checkId(name) {
  const m = /^([A-Za-z]+(?:-\d+|\d+[a-z]*)?)/.exec(name)
  return m ? m[1].toUpperCase() : null
}

/**
 * 过渡清单：存量 92 条（3a 移除 C271 后）含子进程调用的老判据，
 * 加上 3c 按 1300 口径归位的 6 条实测慢条目/产出判据。
 * 为什么慢：块内真起子进程（spawnSync / execFileSync / runFixture），或真跑一遍发布链 /
 * 真跑另一个主闸。每项都不按「名字长得像」挑，是同一份扫描脚本切块扫出来的。
 * 编号一律大写，与 checkId() 的返回值同源；C276 会验「每项 === 自身 toUpperCase()」。
 */
// 1300 §二/§三：C276 的判据源从「含子进程」扩成「含子进程 ∪ 实测慢」。
// 下面两组常量是「实测慢」的独立来源，取自 _临时/20261111-0938/probe-3c-full.json
// 的逐条 =Cxxx 真跑（202 条全量核）。C316 再逐条验证本轮新增条目 >= 3 秒，
// C315 守它们全部进清单 —— 不是「数出多少就断言多少」的同义反复。
//   SLOW_BY_TIMING  = 按实测归慢档、C316 逐条验 >=3s 的条目（不含产出判据自身）。
//     C721–C723 单跑实测约 9.6–11.3s（多次触及 10s 线、远高于 3s），归慢档；
//     原 C248–C250 实测已回落至约 1.7–1.87s（<3s），移出本表并回快档。
//   TIMING_PRODUCERS = 产出/执行实测的判据自身，按 1300 §三 必须 slowCheck 声明且在清单内。
export const SLOW_BY_TIMING = Object.freeze(['C721', 'C722', 'C723'])
export const TIMING_PRODUCERS = Object.freeze(['C313', 'C314', 'C316'])

export const SLOW_CHECKS = Object.freeze([
  'C73', 'W-33', // real SDK and atomic text fixture children.
  'C113', // Mutated lock ordering is exercised in an isolated fixture process.
  'W-07', 'W-22', 'W-25', 'C6', 'C20', 'C29', 'C133', 'C40', 'C43', 'C45', 'C46', 'C48', 'C50', 'C53', 'C54', 'C115',
  'C116', 'C55', 'C56', 'C57', 'C58', 'C59', 'C64', 'C65', 'C67', 'C68', 'C69',
  'C78', 'C82', 'C83', 'C80', 'C87', 'C88', 'C93', 'C98', 'C99', 'C100', 'C104', 'C107', 'C118',
  'C119', 'C121', 'C122', 'C124', 'C124B', 'C125', 'C127', 'C142', 'C146',
  'C151', 'C162', 'C163', 'C164', 'C166', 'C174', 'C177', 'C176', 'C182', 'C183',
  'C184', 'C185', 'C186', 'C187', 'C188', 'C189', 'C193', 'C194', 'C195', 'C196', 'C197',
  'C235', 'C199', 'C200', 'C207', 'C208', 'C216', 'C218', 'C223', 'C226', 'C224',
  'C217', 'C219', 'C220', 'C221', 'C222', 'C225', 'C229', 'C230', 'C231', 'C232',
  'C233', 'C234', 'C245', 'C246', 'C253', 'C255', 'C258', 'C261', 'C266', 'C267', 'C268',
  'C269', 'C270',
  // C297 真渲染下载面板；C1986 在旧缓存上运行真实 sheet CLI。
  'C31', 'C35', 'C424', 'C297', 'C1986', 'C1987', 'C1988',
  // 3c 新增（1300 §二②/§三）：按实测归位的慢条目 + 产出判据自身（0.5.0 计时实测由 C248–250 换为 C721–723）。
  'C721', 'C722', 'C723', 'C313', 'C314', 'C316',
  // C437 起子进程回放夹具（fixtures/c437-probe.mjs），实测约 0.1 秒（单次 82ms）
  'C437',
  // E04-02：C547 用 runFixture 真跑多 P 产物夹具，登记为含子进程调用（C276 双向差集口径）
  'C547', 'C538',  // C538 运行真实设置页夹具。
  // E04-02 二次返修：C548 真 CLI 起 look.mjs ocr 子进程（两分 P + 两次显式 out），含子进程调用。
  'C548',
  // 0.4.23 紧急返修：C549 真 CLI 写 P2/P10 + 真 lib/cache-own 四入口，含子进程调用。
  'C549',
  // 二轮返修：C550 真 CLI 四类同名碰撞 + 改道/失败路径，含子进程调用。
  'C550',
  // 三轮返修：C551 真 CLI 三轮连跑 + 只有派生 JSON 现场，含子进程调用。
  'C551',
  // Astra 1104 裁定：C552 真 CLI 空目录导出，验外部不落账本，含子进程调用。
  'C552',
  // E16-01：C554 子进程真跑转写段，验文案分钟数与实际超时读同一份 tuning 配置。
  'C554',
  // 2321 首批「看完再保存」：C555 起子进程真跑夹具，验六条保存语义，含子进程调用。
  'C555',
  // 0016 复核返修：C556 起真 CLI 子进程，验自定义缓存根取根与三条 P2，含子进程调用。
  'C556',
  // 0805 退回：C557 起真 CLI + 纯函数，验内容指纹/拾取边界/段边界/随包入口，含子进程调用。
  'C557',
  // 1237 缓存切换步骤2：C558 起本地 http + 真锁 + 真 downloadTo，验共享源并发三情形，含子进程调用。
  'C558',
  // 2026-12-03 C569：doctor CLI 不传 home 真跑夹具，验旧缓存提示报真实可清档数，含子进程调用。
  'C569',
  'C570',
  'C571',
  // 2026-12-03 第一批步3：确认凭据真跑夹具，含子进程调用。
  'C572',
  // 2026-12-04 第一批步2：逐项提取三者互证真跑夹具，含子进程调用。
  'C573',
  // 2026-12-04 第一批步5：共享源真删保护夹具，含子进程调用。
  'C575',
  // 2026-12-04 1638 第二件：专用根按空间边界整根全清真跑夹具，含子进程调用。
  'C577',
  // 2026-12-04 1903 返修：执行层边界时间窗真跑夹具，含子进程调用。
  'C578',
  // 2026-12-05 2310 单：完整链 plan→token→面板渲染→执行→回执，真起路由夹具含子进程调用。
  'C583',
  // 2026-12-05 0146 返修：direct 字段完整链，真起路由真删+面板原样函数体真跑，含子进程调用。
  'C584',
  // 2026-12-05 1300 单：回收失败 why 人话，真调 recycleOne 起 powershell 的夹具，含子进程调用。
  'C585',
  // 2026-12-06 0101 单：前置接管四场景真跑夹具（pickCacheDir/initCachePath/删除资格），含子进程调用。
  'C596',
  // 2026-12-06 0259 拍板：/status 降级边界真起服务 + 真渲染面板两夹具，含子进程调用。
  'C597',
  // 2026-12-06 1421 单：文案归一真读盘造碰撞现场 + 真求值五类错误文案，含子进程调用。
  'C598',
  // 2026-12-06 1712 批次1：工作单元定位三件 + 纯 BV 命名，真 import 隔离根造现场，含子进程调用。
  'C599',
  // 2026-12-06 1712 批次A：search 落 _search 平铺，真跑 trimForModel 抠函数体在桩里写盘。
  'C600',
  // 2026-12-06 1712 批次B：两路 ASR/本地/通用落点收归工作单元，真 import 落点函数+读接线。
  'C601',
  // 2026-12-06 1712 批次C：成图落 BV 单元 + tmp 进单元，真跑 CLI sheet --dry-run + import 纯函数。
  'C602',
  // 2026-12-07 1850 实施：C618 六点生命周期分离真 import 夹具、C619 旧 frames 资格真判定夹具，含子进程调用。
  'C618', 'C619',
  // 2026-12-14 1946 单 + 2026-12-15 续修：C1946 用 runFixture 真跑 c1946-out-safety-probe.mjs，含子进程调用。
  'C1946',
  // 2026-12-15 2326 单：C1947 用 runFixture 真跑 c1947-v17-bv-clean-probe.mjs，含子进程调用。
  'C1947',
  // 2026-12-21 FFmpeg 两阶段施工：C1948/C1949/C1950/C1951/C1952 判据块里直接 spawnSync 跑隔离探针，含子进程调用。
  'C1948', 'C1949', 'C1950', 'C1951', 'C1952',
  // K5 CLI 行为探针；C59 和 C1949 已有登记。
  'C94', 'C1979', 'C1980', 'C1981',
  // 2026-12-22 FFmpeg 终验返修：C1954/C1955/C1956 判据块里直接 spawnSync 跑隔离探针，含子进程调用。
  'C1954', 'C1955', 'C1956',
  // 2026-12-22 0.5.0 Python 环境：C1961 用 runFixture 真跑 c1961-py-env-cli.mjs（look.mjs doctor 隔离现场），含子进程调用。
  'C1961',
  // 0.5.0 Python 安装器：C1963 调用 c1962Fetch()（内部 spawnSync 真跑 c1962-fetchdeps-script-probe.mjs），含子进程调用。
  'C1963',
  // 2026-12-23 R1 就绪判据统一：C1968 用 runFixture 真跑 r1-readiness-cli-probe.mjs（look.mjs asr/ocr/doctor 隔离现场），含子进程调用。
  'C1968',
  // 2026-12-24 K1-A：C1969 用 runFixture 真跑 k1a-lock-and-delete-boundary-probe.mjs。
  'C1969',
  // 2026-12-24 K1-B：C1970 直接 spawnSync 真跑 k1b-legacy-and-gen-residue-probe.mjs。
  'C1970',
  // 2026-12-24 K2-A：C1971 直接 spawnSync 真跑 k2a-input-contract-probe.mjs（工具/斜杠/CLI 三入口）。
  'C1971',
  // 2026-12-24 K2-B：C1972 跑 B 夹具（C1973 真起影子 look 进程，走既有 C435 同型 helper，不在静态子进程集合内）。
  'C1972',
  // 2026-12-24 K2-B：C1974 跑 B 宿主输出夹具（tool/slash search/hot head/full；入口/断言登记归 DSH）。
  'C1974',
  // 2026-12-24 K3：C1975 配置/来源/调参提示（A），C1976 空评论/选帧说明/where 来源/CLI 提示（B）；入口登记归 DSH。
  'C1975',
  'C1976',
  // 2026-12-24 K4-A：C1977 错误/状态/缓存现场（A07-F02/F10-02/X08-F02/F03/D-O27/D-O31/D-O32）。
  'C1977',
  // 2026-12-24 K4-B：C1978 B 夹具（X06-F08/F10/F13、D-O17/G03-F04/B15-F02/C07-F06、D-O37、E05-F02 日志截尾）。
  'C1978',
  // 2026-12-25 K7-A：C1982 三入口状态矩阵（正常/半坏/恢复、面板 fresh/缓存 vs doctor vs CLI）。
  'C1982',
  // 2026-12-25 K7-A：C1983 模型快照 vocabulary.txt 必需性（三件套齐不误判完整，缺词表恢复闭环）。
  'C1983',
  // 2026-12-25 K7-C：C1984 旧缓存部分项默认不勾/范围提示/取消与混选保留/凭证变化重预览。
  'C1984',
  // 2026-12-25 K7-C：C1985 普通清理后二次预览空 BV 壳（预览计数、skipped(empty) 与 CLI/面板文案同源）。
  'C1985',
  // C426 判据块之后紧跟 withTextFrameMock 定义体（含 spawnSync），C276 静态切块把它算进 C426 块。
  'C426',
])

/**
 * 返回 slowCheck(name, fn)：与本文件 makeChecker 的 check 完全同签名，
 * 只是在调用 check 之前把名字登记进调用方给的 register。
 *
 * 用工厂而不是模块级可变绑定，是因为「绑定一份模块级 check」正是 §五 点名要防的
 * 「同名重导出一份空实现」——工厂让绑定显式、也让 C276 能喂假 check 真求值注册行为。
 * register 必须先于 check：verify.mjs 的 select 在 check 内部第一行就跑，
 * 那时 declaredSlow 里必须已经有这个名字，--fast 才跳得掉。
 */
export function makeSlowChecker(check, register) {
  if (typeof check !== 'function') throw new TypeError('makeSlowChecker 需要一个 check 函数')
  if (typeof register !== 'function') throw new TypeError('makeSlowChecker 需要一个 register 函数')
  return function slowCheck(name, fn) {
    register(name)
    return check(name, fn)
  }
}

/**
 * 1120 发版阻断：慢判据口径必须单一来源。
 * 从源码文本抽出所有 slowCheck() 声明的编号——**不读运行时 declaredSlow**：
 * C313 定义在前（12787），绝大多数慢判据在它之后才注册，运行时集合那时还是空的。
 * 行首锚点（可空白）+ 紧跟引号，注释里的 `slowCheck(` 不会误命中。
 */
export function declaredSlowIdsFromSource(src) {
  const out = new Set()
  const re = /^\s*slowCheck\(\s*'([^']+)'/
  for (const l of String(src).split('\n')) {
    const m = re.exec(l)
    if (!m) continue
    const id = checkId(m[1])
    if (id) out.add(id)
  }
  return out
}

/**
 * 「算不算慢」的唯一构造入口。extraGroups 是若干编号数组（三份常量清单）。
 * 返回冻结的编号集合 = 所有 extraGroups ∪ 源码 slowCheck 声明。
 * --fast 的 isSlow 与 C313 的慢集合都从这里取，杜绝「检查面与被检查面各算一份」。
 */
export function makeSlowSet(src, extraGroups = []) {
  const set = new Set()
  for (const group of extraGroups) for (const id of group) set.add(id)
  for (const id of declaredSlowIdsFromSource(src)) set.add(id)
  return Object.freeze(set)
}

/** --fast 的跳过提示。默认路径（active=false）返回 null，不许冒出这行噪音。 */
export function fastNoticeLine(skipped, ran, active) {
  if (!active) return null
  return `[--fast] 本次跳过 ${skipped} 条含子进程判据，其余 ${ran} 条已跑`
}

/**
 * 元判据自检（TIMING_PRODUCERS）跳过提示。只要默认路径跳过数 > 0 就出这行，
 * 让「这次没跑 C313/C314/C316」对读输出的人可见，不留沉默的雷。
 * 与 fastNoticeLine 是两条独立提示：同时带 --fast 时两行都出、互不吞。
 * 前缀特意不用 [--fast]/[--only]，免得撞 C277「默认路径无分档提示」的判据。
 */
export function selfNoticeLine(skipped, ids = TIMING_PRODUCERS) {
  if (!skipped) return null
  return `[元判据] 本次跳过 ${skipped} 条验证器自检（${ids.join('/')}，默认全量闸不跑；发版前由 release.ps1 单独跑）`
}

/**
 * --only 里是否点名了元判据（TIMING_PRODUCERS）。判法与 matchOnly 同源：
 *   spec 以 '=' 开头则精确相等，否则 id === spec 或 id.startsWith(spec)（前缀命中）。
 * 点中任何一条 → 三条都不跳（人点名要跑就得跑）。默认路径 specs=null → 不点名 → 跳。
 * 抽成纯函数是为了让判据真求值喂桩数据，不读 verify.mjs 源码文本猜。
 */
export function hasTimingProducerSpec(specs, timingProducers = TIMING_PRODUCERS) {
  if (specs === null) return false
  return specs.some((s) => timingProducers.some((id) => matchOnly(id, [s])))
}
