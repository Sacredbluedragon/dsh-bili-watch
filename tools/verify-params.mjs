#!/usr/bin/env node
/**
 * 参数契约组（2026-11-02）
 *
 * 为什么单开一个文件，而不是往 verify.mjs 里再加几条：
 *   这 7 条验的不是「某个函数的返回值」，是**参数层的契约**——
 *   HELP 文本 × 分派链 cmd === × KNOWN_FLAGS × README 四方对账，加 3 条真跑语义。
 *   塞进 6560 行的 verify.mjs，下一个改 HELP 的人不知道哪条该跟着改。
 *
 * 7 条靶子是怎么来的（别改成「抄台账」）：
 *   2026-11-02 在干净 worktree 上对 look.mjs:3373-3482 逐处扰动 11 组，
 *   观察到 7 个改动全绿的分支——这 7 条就是那 7 个分支。
 *   证据：_临时/20261102-dispatch/{mutate,mutate2}.js + result{,2}.json
 *
 * 现在的期望状态：**全部 11 条都应绿**。
 *   2026-11-02 第二步之后 ④⑦ 也满足了（--step 走域校验、--quiet 三处都认），
 *   原来「2 条靶子常红」的说法已失效——写在这里会让人把真回归当成「预期的靶子红」。
 *   看到红就是退化，别解释成靶子。
 *
 * 用法：node tools/verify-params.mjs
 * 不进 npm 包（files 白名单里没有它，与 verify.mjs / verify-todo.mjs 同理）；
 * 但要进 sync-release.ps1 的 $repoOnly —— 发布树就是 GitHub 仓库形态，clone 下来的人得能跑自检。
 */
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
// 执行器与失败信号只有一份（tools/check-run.mjs）。自己再写一份 = 又成了「验的和用的不是一个东西」，
// 那正是 C77 当初把 makeChecker 搬出去要解决的毛病。
import { makeChecker, must } from './check-run.mjs'
// 参数表本体（第一步）。它没有任何 IO、没有副作用，只导出声明与 audit()。
import { audit, COMMANDS, FLAGS, KNOWN_FLAG_NAMES, VALUE_FLAG_NAMES, flagKindOf, flagValueError, missingValueFlags, acceptedFlagsFor, unacceptedFlagNames } from '../lib/params.mjs'
// G06：工具 schema 字段分类只有一份，在 lib/tool-args.mjs；本文件只做对账，不再手抄第二份。
import { TOOL_HOST_FIELDS, TOOL_FIELD_FLAGS, TOOL_UNEXPOSED_FLAG_CLASSES, toolArgsError } from '../lib/tool-args.mjs'
// C07：输出参数（format/out）的唯一规则源。这里只做契约/派生校验，不在判据里维护第二份规则表。
import * as outputContract from '../lib/output-contract.mjs'
import { requiredCoverage, missingDetail } from './fixtures/c07-output-coverage.mjs'
// positional() 是纯函数（收一个数组、返一个数组），可以直接 import 来单测；
//   cli-io.mjs 顶层虽然会读本进程的 process.argv，但那只影响它导出的 cmd/pos 常量，与本文件无关。
import { positional } from './cli-io.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const LOOK = join(HERE, 'look.mjs')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

const results = []
const check = makeChecker(results)
const skip = (name, why) => results.push({ name, ok: false, skip: true, detail: why })

/** 起真进程跑 CLI。退出码与 stdout/stderr 分流只有真跑才验得到，读源码是猜。 */
function run(args) {
  const r = spawnSync(process.execPath, [LOOK, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000,
  })
  if (r.error) throw new Error(`起子进程失败（${args.join(' ') || '(无参数)'}）：${r.error.message}`)
  return { status: r.status, out: r.stdout || '', err: r.stderr || '' }
}

/** HELP 模板字面量的正文。锚点用「const HELP = 反引号」，不靠行号（行号一直在漂）。 */
function helpText(src) {
  const at = src.indexOf('const HELP = `')
  must(at >= 0, '找不到 HELP 模板（look.mjs 里 const HELP = 反引号）——锚点失效，先修断言再谈契约')
  const body = src.slice(at + 'const HELP = `'.length)
  const end = body.indexOf('`')
  must(end > 0, 'HELP 模板没有闭合反引号')
  return body.slice(0, end)
}

/** 分派链里的命令。只认 `} else if (cmd === 'xxx')` 这种形态，不去抓别处同名比较。 */
function dispatchCmds(src) {
  return [...new Set([...src.matchAll(/\} else if \(cmd === '([a-z0-9-]+)'/g)].map((m) => m[1]))]
}

/**
 * 分派链里「每个命令把哪些 flag 传下去了」。
 *
 * 为什么要按段切、而不是全文件 grep：同一个 flag 在不同命令下的去向不一样
 *   （`--out` 在 sub 是落盘、在 frames 是落目录），全文件 grep 只能得到「有人用过」，
 *   得不到「哪个命令认它」——而后者才是参数表要钉的东西。
 *
 * 段边界：从 `if (flag('help') && cmd !== 'help'` 起（那是分派前拦截，不属于任何命令），
 *   到顶层 `} catch (e) {` 止。段内出现 `} else if (cmd === 'x')` 就换段。
 * `src.type === 'generic'` 与 `'empty'` 两段**不是命令**（它们是源类型分支，
 *   generic 里确实传了 step/format/out/ffmpeg，但那属于「任意命令遇到通用 URL」，
 *   不是某一条命令的参数），所以遇到就把 cur 置空、不归属任何命令。
 */
/**
 * 分派前被统一读掉的全局常量：常量名 → 它代表的 flag。
 *
 * 第二步补（2026-11-02）：抽取器原来只认 `opt('x')` / `flag('x')` 字面形态，于是
 *   `step: STEP` / `p: P`（STEP / P 是 look.mjs 里预解析的两个常量）抽不到；
 *   「抽不到」在契约-8 的双向对账里被当成「没传」，第一步照现状抄就把 step / p
 *   从**所有命令**的 accepts 里删掉了 —— 判据看不清，改的却是被测对象。
 *   现在让判据认得这两个常量。以后新增全局常量，这里加一行即可。
 */
const GLOBAL_CONST = { STEP: 'step', P: 'p' }

/**
 * 一行（或一段）源码里真正读到的 flag。四种形态，缺一种就误报「没人读」：
 *   `opt('x')` / `flag('x')`      —— 主路径
 *   `=== '--x'` / `!== '--x'`     —— 2026-12-13 2018 单：--scope-extra 用它挑 token
 *   `startsWith('--x=')`          —— 同上，等号写法
 *   `.includes('--x')`            —— cli-io 里 --quiet 那种
 * 注释行不算：注释里写 opt('x') 不等于真读了。HELP 散文也不会命中以上形态。
 */
function flagReadsIn(text) {
  const names = []
  for (const line of text.split('\n')) {
    if (/^\s*\/\//.test(line)) continue
    for (const q of line.matchAll(/\b(?:opt|flag)\('([a-z0-9-]+)'\)/g)) names.push(q[1])
    for (const m of line.matchAll(/(?:===|!==|==|!=)\s*'--([a-z0-9-]+)'/g)) names.push(m[1])
    for (const m of line.matchAll(/startsWith\('--([a-z0-9-]+)='\)/g)) names.push(m[1])
    for (const m of line.matchAll(/\.includes\('--([a-z0-9-]+)'\)/g)) names.push(m[1])
  }
  return names
}

/** 顶层函数体。切到下一个顶格的 `}` 为止 —— 本文件风格里函数体收尾就在第 0 列。 */
function functionBody(src, name) {
  const re = new RegExp(`(?:^|\\n)[ \\t]*(?:export[ \\t]+)?(?:async[ \\t]+)?function[ \\t]+${name}[ \\t]*\\(`)
  const m = re.exec(src)
  if (!m) return ''
  const end = src.indexOf('\n}', m.index)
  return end > m.index ? src.slice(m.index, end) : ''
}

function dispatchParams(src) {
  const lines = src.split('\n')
  const st = lines.findIndex((l) => l.includes("if (flag('help') && cmd !== 'help'"))
  must(st >= 0, "找不到分派前的 --help 拦截（锚点 `if (flag('help') && cmd !== 'help'`）——分派链结构变了，先修抽取器")
  const en = lines.findIndex((l, i) => i > st && /^\} catch \(e\) \{/.test(l))
  must(en > st, '找不到分派链末尾的顶层 } catch (e) { —— 分派链结构变了')

  // 映射自己也要有牙：常量名在源码里必须真有定义，否则这份映射就是死代码，
  //   而「映射失效」会静默退化成第一步那个错误（抽不到 → 当成没传）。
  for (const cn of Object.keys(GLOBAL_CONST)) {
    must(
      new RegExp(`\\bconst ${cn} =`).test(src),
      `抽取器认的全局常量 ${cn} 在源码里找不到 const ${cn} = —— 常量改名了，GLOBAL_CONST 该同步`,
    )
  }

  const out = {}
  const seg = {}
  let cur = null
  for (let i = st; i < en; i++) {
    const l = lines[i]
    if (/^\s*\/\//.test(l)) continue // 注释里写 opt('x') 不等于真传了，跳过
    if (/\} else if \(src\.type === '(?:generic|empty)'/.test(l)) {
      cur = null
      continue
    }
    const m = l.match(/\} else if \(cmd === '([a-z0-9-]+)'/)
    if (m) {
      cur = m[1]
      out[cur] = out[cur] || []
      seg[cur] = []
      continue // 分支头本身不算内容：`cmd === '--help'` 里的 '--help' 会把自己算成读了 help
    }
    if (!cur) continue
    seg[cur].push(l)
    out[cur].push(...flagReadsIn(l))
    // 常量形态一（对象键）：`step: STEP` —— 键名与常量对得上才算传了这个 flag
    for (const [cn, fn] of Object.entries(GLOBAL_CONST)) {
      if (new RegExp(`\\b${fn}:\\s*${cn}\\b`).test(l)) out[cur].push(fn)
    }
    // 常量形态二（位置参数）：`cmdView(BV, P)` / `cmdDanmaku(BV, P, {...})`
    if (/\bcmd\w+\(.*\bP\b/.test(l)) out[cur].push(GLOBAL_CONST.P)
  }

  // 第五形态（2026-12-13 2018 单）：读取写在被调函数体里，分派行上只有函数名。
  //   comments 的 --full 在 cmdComments() 体内 flag('full')；clean 的三档删除方式在
  //   resolveCleanDeleteMode() 体内 flag('permanent'|'recycle'|'smart')。分派行上看不见它们，
  //   抽不到就会被契约-8 误报成「声明了却没传」。
  //   归属规则：**调用点全部落在这一条命令段里**才算它的（私有 helper / 专属 handler）。
  //   全项目共用的不要抢：tuning() 读 --asr-max 是全局配置解析，归给任何一条命令都是误判
  //   （它另有 GAPS 登记 asr-max-off-dispatch）。也不递归：递归会顺着共用工具把全项目参数
  //   都算给每个命令，那是另一种看不清。
  const defined = new Set(
    [...src.matchAll(/^[ \t]*(?:export[ \t]+)?(?:async[ \t]+)?function[ \t]+([A-Za-z_$][\w$]*)[ \t]*\(/gm)].map((x) => x[1]),
  )
  const countCalls = (text, fn) => [...text.matchAll(new RegExp(`\\b${fn}[ \\t]*\\(`, 'g'))].length
  const countDefs = (text, fn) => [...text.matchAll(new RegExp(`function[ \\t]+${fn}[ \\t]*\\(`, 'g'))].length
  for (const [c, ls] of Object.entries(seg)) {
    const text = ls.join('\n')
    for (const m of new Set([...text.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)].map((x) => x[1]))) {
      if (!defined.has(m)) continue
      if (countCalls(src, m) - countDefs(src, m) !== countCalls(text, m)) continue
      const body = functionBody(src, m)
      if (body) out[c].push(...flagReadsIn(body))
    }
  }
  // C07：format/out 的规则归 lib/output-contract.mjs，已从 COMMANDS[].accepts 移除；
  //   分派链仍会把 plan.format/plan.out 传给命令，但参数契约的 accepts 对账不再收这两项。
  for (const k of Object.keys(out)) {
    out[k] = [...new Set(out[k])].filter((f) => !outputContract.OUTPUT_FLAG_NAMES.includes(f)).sort()
  }
  return out
}

/**
 * 真正被读过的 flag。
 *
 * 第二步修了第一步的一个扫描缺陷：原来只认 `opt('x')` / `flag('x')`，于是
 *   `tools/cli-io.mjs:88` 的 `if (argv.includes('--quiet')) setQuiet(true)` 扫不到，
 *   把 --quiet 误判成「死 flag」。它其实有效，B33 还有整条判据守着。
 * 三种形态都要认：opt() / flag() / argv.includes('--x')。
 */
function consumedFlags(src, cliSrc, contractSrc) {
  // 2018 单：由 flagReadsIn 统一认五种形态（opt/flag、===、startsWith、includes、argv.includes），
  //   原来只认 opt/flag + argv.includes，于是 --scope-extra（`arg === '--scope-extra'`）被误判成死 flag。
  // C07：format/out 由 output-contract.mjs 用 rawFlagValue(argv, 'format'|'out') 消费，
  //   不在 look/cli 里再写 opt('format')；这里只认契约里真实的 rawFlagValue 消费点。
  const contractConsumed = [...String(contractSrc || '').matchAll(/rawFlagValue\(argv,\s*'([a-z0-9-]+)'\)/g)].map((m) => m[1])
  return uniq([...flagReadsIn(src), ...flagReadsIn(cliSrc), ...contractConsumed])
}

const uniq = (a) => [...new Set(a)]
const dash = (a) => a.map((x) => '--' + x).join(' ')

// 元命令白名单：跑 `node look.mjs help` 就是看这份文本本身，不列进命令清单。
// 白名单是**显式**的，且下面有一条断言钉住它不许腐烂（白名单里的名字必须真在分派链里）。
const META_CMDS = ['help']
// 参数白名单：--help 的行为由 C53 管（`<命令> --help` 只打帮助不执行），HELP 正文不重复解释它。
const META_FLAGS = ['help']

// ── ① 退出码语义 ───────────────────────────────────────────────
check('参数契约-1【真跑】缺参数的退出码：有命令名没给目标 rc=2 且提示走 stderr；一个参数都不给 rc=0 打全文', () => {
  const withCmd = run(['view'])
  must(withCmd.status === 2, `有命令名没给目标属用法错误，应 rc=2，实际 rc=${withCmd.status}`)
  must(withCmd.out.trim() === '', `用法错误时 stdout 必须为空（否则管道里拿到的是提示文本），实际 ${withCmd.out.length} 字节`)
  must(/需要 BV 号|缺少 BV|需要.{0,6}链接/.test(withCmd.err), `stderr 要说清缺什么，实际：${withCmd.err.slice(0, 160)}`)

  const bare = run([])
  must(bare.status === 0, `一个参数都不给是「想看用法」不是错误，应 rc=0，实际 rc=${bare.status}`)
  must(bare.out.includes('用法:'), '裸跑要打全文 HELP（stdout）')

  const f = facts()
  const unk0 = f.unknownCmdNoTarget
  must(unk0.status === 2, `未知命令无目标应保持 rc=2，实际 rc=${unk0.status}`)
  must(unk0.out.trim() === '', `未知命令提示应走 stderr，stdout 实际 ${unk0.out.length} 字节`)
  must(/未知命令/.test(unk0.err), `无目标未知命令应明确报「未知命令」，实际 stderr：${unk0.err.slice(0, 160)}`)
  must(/可用命令|help/.test(unk0.err), `未知命令应列可用命令/用法，实际 stderr：${unk0.err.slice(0, 200)}`)
  const unk1 = f.unknownCmdWithTarget
  must(unk1.status === 1, `未知命令带目标应保持 rc=1，实际 rc=${unk1.status}`)
  must(/未知命令/.test(unk1.err) && /可用命令|help/.test(unk1.err), `带目标未知命令应明确报未知命令并给可用命令/用法，实际 stderr：${unk1.err.slice(0, 200)}`)
})

// ── ② 失败时的 json 出口 ───────────────────────────────────────
check('参数契约-2【真跑】失败时的 json 出口：--format json 下 stdout 必须是能 parse 的 ok:false，不许 0 字节', () => {
  const r = run(['view', 'not-a-bv-xyz', '--format', 'json'])
  must(r.status !== 0, `认不出的输入必须 rc≠0，实际 rc=${r.status}`)
  must(r.out.trim().length > 0, 'stdout 不许 0 字节 —— 调用方 JSON.parse 会直接崩（X-18 修的就是这个）')
  let j
  try {
    j = JSON.parse(r.out)
  } catch (e) {
    throw new Error(`stdout 不是纯 JSON（${e.message}）：前 160 字 ${JSON.stringify(r.out.slice(0, 160))}`)
  }
  must(j && j.ok === false, `失败时 json 里必须 ok:false，实际 ok=${JSON.stringify(j && j.ok)}`)
})

// ── ③ 失败细节的分流 ───────────────────────────────────────────
check('参数契约-3【真跑】失败细节打 stderr、且不污染 stdout（json 模式下 ✗ 落进 stdout 会让它不可解析）', () => {
  const r = run(['view', 'not-a-bv-xyz', '--format', 'json'])
  must(r.err.includes('✗'), `失败细节要在 stderr 留一行 ✗，实际 stderr：${r.err.slice(0, 160)}`)
  must(!r.out.includes('✗'), '✗ 不许出现在 stdout（json 模式下会让整段不可解析）')
})

// ── ④ --step 的域（靶子，第二步修）────────────────────────────
check('参数契约-4【真跑·靶子】--step 的域：非数字/负数必须在做任何实际工作之前拒绝，不许等读到文件才报', () => {
  const bad = run(['local', '__no_such_file__.mp4', '--step', 'abc'])
  must(bad.status !== 0, `--step abc 应拒绝，实际 rc=${bad.status}`)
  must(/--step|步长|step 参数/.test(bad.err), `拒绝时要指名是 --step 的问题，实际 stderr：${bad.err.slice(0, 180)}`)
  must(
    !bad.err.includes('文件不存在'),
    '--step 非法时不该走到读文件那一步（现在报的是「文件不存在」，说明 --step 被静默当成合法值）',
  )

  const neg = run(['local', '__no_such_file__.mp4', '--step', '-5'])
  must(/--step|步长|step 参数/.test(neg.err), `--step -5 也要指名 --step 无效，实际 stderr：${neg.err.slice(0, 180)}`)
})

// ── ⑤ HELP 命令清单 × 分派链（静态）────────────────────────────
check('参数契约-5【静态】HELP 的命令清单 × 分派链 cmd === 双向一致，元命令白名单必须显式且不许腐烂', () => {
  const src = read('tools/look.mjs')
  const helpCmds = uniq([...helpText(src).matchAll(/node look\.mjs ([a-z][a-z0-9-]*)/g)].map((m) => m[1]))
  const dispCmds = dispatchCmds(src)
  must(dispCmds.length >= 10, `分派链只抽到 ${dispCmds.length} 个命令，抽取规则可能失效了（正常是 17 个左右）`)

  const missingInHelp = dispCmds.filter((c) => !helpCmds.includes(c) && !META_CMDS.includes(c))
  must(missingInHelp.length === 0, `分派链有、HELP 没列：${missingInHelp.join(' ')} —— 加命令忘了写 HELP 会红在这`)

  const missingInDisp = helpCmds.filter((c) => !dispCmds.includes(c))
  must(missingInDisp.length === 0, `HELP 列了、分派链里没有：${missingInDisp.join(' ')} —— HELP 在承诺一个不存在的命令`)

  // 白名单不许腐烂：META_CMDS 里的名字必须真在分派链里，否则白名单在替一个死命令放行
  const dead = META_CMDS.filter((c) => !dispCmds.includes(c))
  must(dead.length === 0, `元命令白名单里有分派链中不存在的命令：${dead.join(' ')}`)
})

// ── ⑥ 未知参数提示 ─────────────────────────────────────────────
check('参数契约-6【真跑】未知参数必须提示，近似拼错的要给建议（静默忽略等于让用户以为参数生效了）', () => {
  const typo = run(['help', '--stpe'])
  must(typo.err.includes('未知参数'), `拼错的参数要报「未知参数」，实际 stderr：${typo.err.slice(0, 160)}`)
  must(typo.err.includes('--step'), `近似的要给出建议（--stpe → --step），实际：${typo.err.slice(0, 160)}`)

  const far = run(['help', '--zzzzzz'])
  must(far.err.includes('未知参数'), `完全不像的参数也要提示，实际 stderr：${far.err.slice(0, 160)}`)
})

// ── ⑦ 参数的文档覆盖（静态，靶子，第二步修）──────────────────
check('参数契约-7【静态·靶子】参数表里的每个 flag 至少要在 HELP 或 README 有一处说明（不许「接受但没人知道」）', () => {
  const src = read('tools/look.mjs')
  const doc = helpText(src) + '\n' + read('README.md')
  const inDoc = uniq([...doc.matchAll(/--([a-z][a-z0-9-]*)/g)].map((m) => m[1]))
  // 第二步：KNOWN_FLAGS 已从表生成，这里直接读表。**不是自指** ——
  //   判的是「表里的名字在 HELP/README 里有没有出现」，文档是被测对象之外的东西。
  //   表被打空的话下面的条数护栏会先红。
  const kf = KNOWN_FLAG_NAMES
  must(kf.length >= 20, `参数表只有 ${kf.length} 项，抽取规则可能失效了`)

  const undocumented = kf.filter((f) => !inDoc.includes(f) && !META_FLAGS.includes(f))
  must(
    undocumented.length === 0,
    `这些 flag 被接受（不报未知参数）、但 HELP 与 README 都没写，用户查不到：${dash(undocumented)}`,
  )
})

// ── 参数表对账（第一步，2026-11-02）──────────────────────────────
// 表在 lib/params.mjs。这三条只做两件事：从 look.mjs 抽出「现状」，让表去和它比。
// 为什么表要和现状比、而不是直接当新标准：第一步的约束是**行为零变化**，
//   表是照现状抄的（差异登记在 GAPS 里），所以这三条现在必须全绿。
//   它们绿着的意思是「此刻表和代码一致」；下一次谁改了分派链没改表，这里就红。
// 第二步把分派链改用这张表之后，这三条的作用会变成「锁住新写法」，判据不用改。
var _facts = null
function facts() {
  if (_facts) return _facts
  const src = read('tools/look.mjs')
  const cli = read('tools/cli-io.mjs')
  const contract = read('lib/output-contract.mjs')
  const dp = dispatchParams(src)
  _facts = {
    helpCmds: uniq([...helpText(src).matchAll(/node look\.mjs ([a-z][a-z0-9-]*)/g)].map((m) => m[1])),
    dispCmds: dispatchCmds(src),
    // 第二步：KNOWN_FLAGS 改为从 lib/params.mjs 生成，两侧恒等 —— 再比「表 vs 手写清单」
    //   就成了自指判据（表被打空它也绿）。改成验「文档覆盖」与「运行时是否真接受」，
    //   见下面的契约-7（文档）与契约-9（真跑）。
    docFlags: uniq([...(helpText(src) + '\n' + read('README.md')).matchAll(/--([a-z][a-z0-9-]+)/g)].map((m) => m[1])),
    consumed: consumedFlags(src, cli, contract),
    dispatchParams: dp,
    dispatchParamsAny: uniq(Object.values(dp).flat()),
    // 未知命令新契约：明确报未知命令并给可用命令/用法；无目标 rc=2、有目标 rc=1（尽量保持既有码）。
    unknownCmdNoTarget: run(['nosuchcmd']),
    unknownCmdWithTarget: run(['nosuchcmd', 'https://example.invalid/nosuch.mp4']),
    // 真跑（给 GAPS 用）：view 不需要 --step，这里也不给 BV —— 正常的输出是「需要 BV 号」rc=2。
    //   只要 stderr 里没有「未知参数」，就说明**命令层面没有过滤参数的出口**：
    //   --step 在分派前被全局读掉，任何命令都不会因为「我不认它」而拒收。
    //   这条真跑比读源码硬：源码里看不出「不拒收」，只有喂一个不属于它的参数才知道。
    stepAcceptedByNonUser: !/未知参数/.test(run(['view', '--step', '5']).err),
  }
  return _facts
}

// ── ⑧ 命令层 ───────────────────────────────────────────────────
check('参数契约-8【静态】参数表 × 分派链 × HELP：命令三方一致，且每个命令声明的参数与分派链真传的一致', () => {
  const r = audit(facts())
  must(r.cmds.length === 0, `命令层对不上 ${r.cmds.length} 处：\n      - ${r.cmds.join('\n      - ')}`)
  // 抽取器自己也要防失效：抽不到命令时两边都是空，上面必然全绿，那是假绿
  must(facts().dispCmds.length >= 10, `分派链只抽到 ${facts().dispCmds.length} 个命令，抽取器可能失效了`)
})

// ── ⑨ flag 层 ──────────────────────────────────────────────────
// 第二步：KNOWN_FLAGS 已从参数表生成，「表 vs 手写清单」这条对账失去意义（两侧恒等，自指）。
//   换成**真跑**：表里每个 flag 必须真的被接受（不报未知参数），表外的一个必须被拒。
//   这条同时锁住「表 → KNOWN_FLAGS 的生成确实生效」和「未知参数警告确实在工作」——
//   两者都只有真跑才验得到，读源码只能验「字面量里有没有这个词」。
check('参数契约-9【真跑】参数表里的每个 flag 运行时都必须被接受；表外的一个必须被拒并给建议', () => {
  // 带值的 flag 要给一个合法值，否则校验会先把它当「缺值」拒掉，测的就不是「认不认得」了
  const SAMPLE = { step: '2', p: '1', limit: '5', days: '0', head: '10', 'asr-max': '30000', grid: '3x3' }
  const rejected = []
  for (const f of KNOWN_FLAG_NAMES) {
    const val = SAMPLE[f]
    // 用 help 命令：它只打 HELP、不做任何实际工作，是测「认不认这个 flag」最便宜的方式
    const r = run(['help', `--${f}`, ...(val ? [val] : [])])
    if (/未知参数/.test(r.err)) rejected.push(`--${f}`)
  }
  must(rejected.length === 0, `表里有、运行时却报未知参数：${rejected.join(' ')} —— 表与 KNOWN_FLAGS 的生成链断了`)

  const outside = run(['help', '--totallynotaflag'])
  must(/未知参数/.test(outside.err), '表外的 flag 没被拒 —— 未知参数警告失效了（这条判据没有牙了）')

  // 另一半：表里的每个 flag 必须有消费点（第一步的 dead 分类删掉了，改成「没人读就红」）
  const r = audit(facts())
  must(r.flags.length === 0, `flag 层对不上 ${r.flags.length} 处：\n      - ${r.flags.join('\n      - ')}`)
  return `${KNOWN_FLAG_NAMES.length} 个 flag 逐个真跑都被接受；表外的被拒；每个都有消费点`
})

// ── ⑩ GAPS 闭环 ────────────────────────────────────────────────
check('参数契约-10【静态】GAPS 两端咬：该在的差异还在，修好了必须撤登记（只咬一边的清单会腐烂）', () => {
  const r = audit(facts())
  must(r.gaps.length === 0, `GAPS 自身有问题 ${r.gaps.length} 处：\n      - ${r.gaps.join('\n      - ')}`)
  must(
    r.stale.length === 0,
    `这 ${r.stale.length} 条登记已经过期、代码里不复现了，请删掉对应 GAPS 条目：\n      - ${r.stale.join('\n      - ')}`,
  )
})

// ── ⑪ 带值 flag 的值不许被当成位置参数 ────────────────────────
// 这条是第二步修的真 bug 的直接判据：`at` 原来只在 KNOWN_FLAGS、不在 VALUE_OPTS，
//   于是 `frames --at 12:30 BV1xx` 里的 12:30 被 positional 当成第一个位置参数，
//   BV 落到 pos[2]，整个命令拿不到目标。两张表合成一张之后这类漏项不该再有，所以立一条盯着。
check('参数契约-11【单元】每个带值 flag 的值，都不许被 positional 当成位置参数', () => {
  const bad = []
  for (const f of VALUE_FLAG_NAMES) {
    const got = positional([`--${f}`, 'VAL', 'TARGET'])
    if (JSON.stringify(got) !== '["TARGET"]') bad.push(`--${f} → ${JSON.stringify(got)}`)
  }
  must(bad.length === 0, `这些带值 flag 的值被当成了位置参数：\n      - ${bad.join('\n      - ')}`)

  // 反向：布尔 flag 后面那个词**应该**被当成位置参数（它不带值）
  const b = positional(['--full', 'BV1xx411c7mD'])
  must(JSON.stringify(b) === '["BV1xx411c7mD"]', `布尔 flag 后面那个词被误吞了：${JSON.stringify(b)}`)

  // VALUE_OPTS 必须覆盖表里所有非 bool 的 flag —— 这条钉住「从表生成」这件事本身
  must(
    VALUE_FLAG_NAMES.length >= 12,
    `带值 flag 只认出 ${VALUE_FLAG_NAMES.length} 个，表可能被改坏了`,
  )
  return `${VALUE_FLAG_NAMES.length} 个带值 flag 的值都不进位置参数；布尔 flag 后面的词仍进`
})

// ── ⑫ 生效中的参数不许被 C230 判成「不接受」 ────────────────────
// 起因（C242 收口）：--keep-source 在分派链之前的 runGeneric() 里被 flag() 读，
//   dispatchParams 扫不到它，所以它不能写进 asr/frames/text 的 accepts（那是 BV 路径，
//   分派链没传，写了就是假声明，契约-8 会红）。正确归属是 RUNTIME_GLOBAL_PARAMS。
// 但如果只把 accepts 里的假声明删掉、忘了往 RUNTIME_GLOBAL_PARAMS 补，
//   契约-8 会变绿、GAPS check 仍为 true、C256 五形态也仍绿 —— 三条全绿，
//   而 `frames <URL> --keep-source` 会被 C230 打成「本命令不接受（不会生效）」，
//   参数其实正在生效。这比静默忽略更坏：是**说反了**。
// 所以这条不看表、只看真跑的 stderr：三条命令各跑一次，不许出现那句 warn。
// 修前红证据：把 RUNTIME_GLOBAL_PARAMS 里的 'keep-source' 摘掉，本条立刻红。
check('参数契约-12【真跑】生效中的 --keep-source 不许被 C230 判成「本命令不接受」', () => {
  // ① 行为断言在前：真跑三命令，stderr 不许出现「本命令不接受 --keep-source」
  const bad = []
  for (const c of ['frames', 'asr', 'text']) {
    const r = run([c, '--keep-source']) // run() 起子进程失败会自己抛，不需要恒真断言兜底
    if (/本命令不接受[^\n]*keep-source/.test(r.err)) bad.push(`${c}: ${r.err.trim().slice(0, 140)}`)
  }
  must(bad.length === 0, `这些命令把生效中的 --keep-source 判成了「不接受」：\n      - ${bad.join('\n      - ')}`)

  // ② 静态守卫在后：豁免与两端咬登记都要在，accepts 里不许回潮假声明
  const params = read('lib/params.mjs')
  const rgLine = params.match(/export const RUNTIME_GLOBAL_PARAMS[^\n]*/)?.[0] || ''
  must(rgLine.includes("'keep-source'"), 'RUNTIME_GLOBAL_PARAMS 没豁免 keep-source')
  must(params.includes("id: 'keep-source-off-dispatch'"), '消费点不在分派链这件事没登记，位置偏差会腐烂')
  const cmdsBlock = params.slice(params.indexOf('export const COMMANDS'), params.indexOf('// ── 现状偏差登记'))
  must(!/accepts:[^\n]*'keep-source'/.test(cmdsBlock),
    'keep-source 被写回命令 accepts —— 三段都是 BV 路径，分派链没传，属于假声明')
  return '三条命令真跑零误伤；豁免 + GAPS 登记在位；accepts 无假声明'
})

// ── ⑬ 工具 schema 字段 × execute 消费/透传（静态审计）────────────
// 显式宿主字段/FLAGS 映射/未暴露分类均由 lib/tool-args.mjs 导出（单一来源，见 imports）。

function schemaFieldNames(idxSrc) {
  const a = idxSrc.indexOf('    parameters: {')
  const b = idxSrc.indexOf('    output: {')
  must(a >= 0 && b > a, 'index.js 工具 schema 锚点 parameters/output 失效')
  const block = idxSrc.slice(a, b)
  return [...new Set([...block.matchAll(/^      ([A-Za-z][A-Za-z0-9]*): \{/gm)].map((m) => m[1]))]
}
function schemaFieldBlock(idxSrc, field) {
  const a = idxSrc.indexOf('    parameters: {')
  const b = idxSrc.indexOf('    output: {')
  must(a >= 0 && b > a, 'index.js 工具 schema 锚点 parameters/output 失效')
  const block = idxSrc.slice(a, b)
  const m = new RegExp(`^      ${field}: \\{([\\s\\S]*?)^      \\},?`, 'm').exec(block)
  must(m, `schema 中找不到 ${field} 字段`)
  return m[1]
}
function executeSource(idxSrc) {
  const a = idxSrc.indexOf('    execute: async (args, execCtx) => {')
  must(a >= 0, 'index.js execute 锚点失效')
  const b = idxSrc.indexOf('\n      } catch (e) {', a)
  must(b > a, 'index.js execute 收尾锚点失效')
  return idxSrc.slice(a, b)
}
function slashFlagNames(idxSrc) {
  const m = /const SLASH_FLAGS = Object\.freeze\(\[([\s\S]*?)\]\)/.exec(idxSrc)
  must(m, 'index.js SLASH_FLAGS 锚点失效')
  return [...m[1].matchAll(/'([a-z0-9-]+)'/g)].map((x) => x[1])
}

check('参数契约-13【静态审计】工具 schema 字段 = 显式宿主控制 + 真实 FLAGS 映射；每个字段在 execute 真实源码中有 args 消费/转发', () => {
  const idxSrc = read('index.js')
  const exBody = executeSource(idxSrc)
  const fields = schemaFieldNames(idxSrc)
  must(fields.length >= 20, `schema 只抽到 ${fields.length} 个字段，抽取器可能失效`)
  const host = Object.keys(TOOL_HOST_FIELDS)
  const mapped = Object.keys(TOOL_FIELD_FLAGS)
  const overlap = host.filter((f) => mapped.includes(f))
  must(overlap.length === 0, `宿主字段与 FLAGS 映射重复声明：${overlap.join(', ')}`)
  const declared = [...host, ...mapped].sort()
  const actual = [...fields].sort()
  const missing = actual.filter((f) => !declared.includes(f))
  const extra = declared.filter((f) => !actual.includes(f))
  must(missing.length === 0, `schema 有未分类字段：${missing.join(', ')}`)
  must(extra.length === 0, `分类表有 schema 不存在的字段：${extra.join(', ')}`)
  const badTargets = Object.entries(TOOL_FIELD_FLAGS).filter(([, flag]) => !(flag in FLAGS))
  must(badTargets.length === 0, `字段映射到不存在的 FLAGS：${badTargets.map(([f, x]) => `${f}→${x}`).join(', ')}`)
  const noConsume = []
  const noForward = []
  for (const field of actual) {
    if (!new RegExp(`\\bargs\\.${field}\\b`).test(exBody)) noConsume.push(field)
    const flag = TOOL_FIELD_FLAGS[field]
    if (flag && !exBody.includes(`--${flag}`)) noForward.push(`${field}→--${flag}`)
  }
  must(noConsume.length === 0, `这些 schema 字段在 execute 源码中没有 args.<field> 消费：${noConsume.join(', ')}`)
  must(noForward.length === 0, `这些映射 flag 在 execute 源码中没有转发：${noForward.join(', ')}`)
  const orderBlock = schemaFieldBlock(idxSrc, 'order')
  must(/import \{[^\n]*\bFLAGS\b[^\n]*\} from '\.\/lib\/params\.mjs'/.test(idxSrc),
    'index.js 没有从 lib/params.mjs 引入 FLAGS')
  must(/enum:\s*FLAGS\.order\.values\b/.test(orderBlock),
    '工具 schema 的 order enum 没有直接来自 FLAGS.order.values')
  // head/full 是宿主回复层参数：斜杠/工具只在 CLI 自己接受时才转发，CLI 不接受的命令（含 comments）不转发。
  must(/const cliAccept = acceptedFlagsFor\(command, \{ entry: 'cli' \}\)[\s\S]*?if \(!cliAccept\.has\(name\)\) continue/.test(idxSrc),
    'parseCommandLine 没按 CLI 接受度过滤 head/full 转发')
  must(/const cliAccept = acceptedFlagsFor\(args\.command, \{ entry: 'cli' \}\)[\s\S]*?if \(args\.head !== undefined && cliAccept\.has\('head'\)\)[\s\S]*?if \(args\.full === true && cliAccept\.has\('full'\)\)/.test(exBody),
    'execute 没按 CLI 接受度过滤 head/full 转发')
  return `${actual.length} 个 schema 字段 = ${host.length} 宿主控制 + ${mapped.length} FLAGS 映射；execute 全部引用/转发；head/full 按 CLI 接受度隔离`
})

check('参数契约-14【静态审计】SLASH_FLAGS 每项都对应真实 FLAGS 且 kind 一致（来源 index 字面量 × params.FLAGS）', () => {
  const idxSrc = read('index.js')
  const names = slashFlagNames(idxSrc)
  must(names.length >= 20, `SLASH_FLAGS 只抽到 ${names.length} 项，抽取器可能失效`)
  const dup = names.filter((n, i) => names.indexOf(n) !== i)
  must(dup.length === 0, `SLASH_FLAGS 重复项：${[...new Set(dup)].join(', ')}`)
  const unknown = names.filter((n) => !(n in FLAGS))
  must(unknown.length === 0, `SLASH_FLAGS 有表外/未知 FLAGS：${unknown.join(', ')}`)
  const badKind = []
  for (const n of names) {
    const want = FLAGS[n].kind === 'bool' ? 'bool' : 'value'
    const got = flagKindOf(n)
    if (got !== want) badKind.push(`${n}: declared=${got}, expected=${want}`)
  }
  must(badKind.length === 0, `SLASH_FLAGS 与 FLAGS kind 不一致：${badKind.join('; ')}`)
  must(/const SLASH_KIND = new Map\(SLASH_FLAGS\.map\(\(n\) => \[n, flagKindOf\(n\)\]\)\)/.test(idxSrc), 'SLASH_KIND 不再取 flagKindOf(n)，与 FLAGS 同源链断了')
  return `${names.length} 个斜杠 flag 均在 FLAGS 中且 bool/value kind 一致；SLASH_KIND 同源`
})

check('参数契约-15【静态审计】未暴露给工具 schema 的 FLAGS 显式分类、与 schema 映射互补且全覆盖', () => {
  const idxSrc = read('index.js')
  const fields = schemaFieldNames(idxSrc)
  const exposed = new Set(Object.keys(TOOL_FIELD_FLAGS).filter((f) => fields.includes(f)).map((f) => TOOL_FIELD_FLAGS[f]))
  const all = Object.keys(FLAGS)
  const unexposed = all.filter((n) => !exposed.has(n))
  const seen = new Set()
  const bad = []
  for (const [cls, arr] of Object.entries(TOOL_UNEXPOSED_FLAG_CLASSES)) {
    must(Array.isArray(arr) && arr.length > 0, `未暴露分类 ${cls} 为空`)
    for (const n of arr) {
      if (!(n in FLAGS)) bad.push(`${cls}:${n} 不在 FLAGS`)
      if (seen.has(n)) bad.push(`${cls}:${n} 重复分类`)
      seen.add(n)
    }
  }
  must(bad.length === 0, `未暴露分类表有问题：${bad.join('; ')}`)
  const missing = unexposed.filter((n) => !seen.has(n))
  const extra = [...seen].filter((n) => !unexposed.includes(n))
  must(missing.length === 0, `有 FLAGS 未显式分类（既未暴露给 schema，也不在未暴露分类表）：${missing.join(', ')}`)
  must(extra.length === 0, `分类表覆盖了已暴露或表外项：${extra.join(', ')}`)
  return `${all.length} 个 FLAGS = 已暴露 ${exposed.size} + 未暴露 ${unexposed.length}（${Object.keys(TOOL_UNEXPOSED_FLAG_CLASSES).length} 类全覆盖）`
})

// ── C07 输出参数契约（唯一规则源 + 派生文档 + 求值语义）──────────────
function outputRuleLines() {
  const lines = []
  for (const cmd of Object.keys(outputContract.OUTPUT_RULES)) {
    const d = outputContract.describeCommand(cmd)
    for (const [route, r] of Object.entries(d)) {
      const label = route === 'generic' ? '通用 URL' : route === 'local' ? '本地' : 'B 站'
      const succ = r.success ? `${r.success.join('|')}（默认 ${r.defaultFormat}）` : '固定文本'
      let out
      if (r.outKind === 'ignore') out = '忽略'
      else if (r.outKind === 'dir') out = '目录'
      else if (r.outKind === 'reject') out = '拒绝'
      else if (r.outKind === 'file-image') out = '图片文件（后缀 .jpg/.jpeg/.png/.webp/.bmp）'
      else if (r.outKind === 'file-data') out = r.outPair ? `数据文件（需配 ${r.outPair.join('|')}）` : '数据文件（任意成功格式）'
      else out = String(r.outKind)
      const fail = r.failFormats.join('|')
      let write = '否'
      if (r.allowFailureWrite && r.success) {
        const inter = r.success.filter((f) => r.failFormats.includes(f) && (!r.outPair || r.outPair.includes(f)))
        if (inter.length) write = `是（${inter.join('|')}）`
      }
      lines.push(`- \`${cmd}\`（${label}）：成功 ${succ}；out ${out}；失败回执 ${fail}；失败写权 ${write}`)
    }
  }
  return lines
}

check('参数契约-16【静态】输出规则唯一源：contract 覆盖全部命令；params 不再登记 format/out accepts 与 overrides；规则数值与派生名单符合裁定', () => {
  const params = read('lib/params.mjs')
  const cmdsBlock = params.slice(params.indexOf('export const COMMANDS'), params.indexOf('// ── 现状偏差登记'))
  must(!/overrides\s*:/.test(cmdsBlock), 'COMMANDS 仍保留 overrides（format/out 规则应只在 output-contract.mjs）')
  must(!/accepts:[^\n]*'(?:format|out)'/.test(cmdsBlock), 'COMMANDS 仍在 accepts 登记 format/out（应由 output-contract.mjs 统一求值）')
  const tableCmds = Object.keys(outputContract.OUTPUT_RULES).sort()
  const cmdNames = Object.keys(COMMANDS).sort()
  must(JSON.stringify(tableCmds) === JSON.stringify(cmdNames),
    `contract 命令集与 COMMANDS 不一致：contract=${tableCmds.join(',')} params=${cmdNames.join(',')}`)
  for (const cmd of cmdNames) {
    const d = outputContract.describeCommand(cmd)
    must(d && Object.keys(d).length > 0, `${cmd} 在 contract 无规则`)
    for (const [route, r] of Object.entries(d)) {
      must(r.defaultFormat === 'text', `${cmd}/${route} defaultFormat=${r.defaultFormat}，裁定默认 text`)
      // R2：不能许诺每个非零退出都有回执；login/help/clean 没有统一失败出口，允许且要求 failFormats 为空。
      const noFailureExit = ['login', 'help', 'clean'].includes(cmd)
      must(Array.isArray(r.failFormats) && (noFailureExit ? r.failFormats.length === 0 : (r.failFormats.length > 0 && r.failFormats.every((f) => f === 'json' || f === 'md'))),
        `${cmd}/${route} 失败回执格式${noFailureExit ? '应为空（无统一失败出口）' : '必须是 json/md 非空子集'}：${JSON.stringify(r.failFormats)}`)
      if (r.success) must(r.success.includes(r.defaultFormat), `${cmd}/${route} 默认格式 ${r.defaultFormat} 不在成功域 ${r.success.join('|')}`)
      must(['ignore', 'none', 'dir', 'file-data', 'file-image', 'reject'].includes(r.outKind),
        `${cmd}/${route} outKind 非法：${r.outKind}`)
      if (r.allowFailureWrite) {
        const allowed = ['sub', 'comments', 'danmaku', 'ocr', 'text'].includes(cmd) && !(cmd === 'text' && route === 'generic')
        must(allowed, `${cmd}/${route} allowFailureWrite=true 超出裁定白名单（generic text / generic asr 失败不获写权）`)
      }
    }
  }
  // R2/R5：既有 rc1 家族与新增 rc2 家族不得混；text 家族（含 generic）非法格式保留 rc1，generic asr 是新路由 rc2
  const r = (c, rt = 'bilibili') => outputContract.ruleFor(c, rt)
  must(r('sub').formatCode === 1 && r('sub').pairCode === 1, 'sub 非法格式/缺配对应保持 rc1')
  must(r('comments').formatCode === 1 && r('comments').pairCode === 1, 'comments 非法格式/缺配对应保持 rc1')
  must(r('danmaku').formatCode === 1 && r('danmaku').pairCode === 1, 'danmaku 非法格式/缺配对应保持 rc1')
  must(r('text').formatCode === 1 && r('text').pairCode === 1, 'B 站 text 非法格式/缺配对应保持 rc1')
  must(r('text', 'generic').formatCode === 1, 'generic text 非法格式按 text 家族既有 rc1（实施方案规则表）')
  must(r('text', 'generic').pairCode === 2, 'generic text 纯文本+out 是新增配对拒绝 rc2')
  must(r('local').formatCode === 1 && r('local').pairCode === 1, 'local 非法格式/缺配对应保持 rc1')
  must(r('asr', 'generic').formatCode === 2 && r('asr', 'generic').pairCode === 2, 'generic asr 非法格式/纯文本+out 新增拒绝 rc2')
  for (const c of ['doctor', 'frames', 'sheet', 'substrip', 'ocr']) {
    must(r(c).formatCode === 2, `${c} 非法成功格式（含 md）应执行前 rc2`)
  }
  must(r('text', 'generic').allowFailureWrite === false, 'generic text 失败不获写权（实施方案规则表）')
  must(r('asr', 'generic').allowFailureWrite === false, 'generic asr 失败不获写权（Astra R5）')
  // R2：不能许诺每个非零退出都有回执；login/help/clean 没有统一失败出口，规则表写「失败回执 无」
  for (const c of ['login', 'help', 'clean']) {
    must((r(c).failFormats || []).length === 0, `${c} 没有统一失败出口，失败回执应为「无」（规则表），现在却声明了 ${(r(c).failFormats || []).join('|')}`)
  }
  // 派生名单：成图命令与单文件命令只能来自规则表
  const pics = outputContract.pictureOutCommands().sort()
  must(JSON.stringify(pics) === JSON.stringify(['sheet', 'substrip']), `成图命令名单漂移：${pics.join(',')}`)
  const singles = outputContract.singleFileOutCommands().sort()
  must(JSON.stringify(singles) === JSON.stringify(['asr', 'comments', 'danmaku', 'local', 'ocr', 'sheet', 'sub', 'substrip', 'text']),
    `单文件 out 命令名单漂移：${singles.join(',')}`)
  must(outputContract.hasFileOut('asr') === true && outputContract.hasFileOut('view') === false && outputContract.hasFileOut('frames') === false,
    'hasFileOut 路由判定漂移（asr 通用可写 / view 不可 / frames 是目录）')
  return `${cmdNames.length} 个命令、${Object.values(outputContract.OUTPUT_RULES).reduce((n, t) => n + Object.keys(t).length, 0)} 条路由规则齐；派生名单一致`
})

check('参数契约-17【静态+真跑】输出规则派生到 HELP / README / 工具 schema / 斜杠提示，四处同源', () => {
  const h = run(['help'])
  must(h.status === 0, `help 命令退出码 ${h.status}`)
  must(h.out.includes(outputContract.helpFormatSection()), 'HELP 没包含 contract 生成的 format 段')
  must(h.out.includes(outputContract.helpOutSection()), 'HELP 没包含 contract 生成的 out 段')
  must(/已有文件.*覆盖/.test(h.out), 'HELP 的 --out 说明未提示显式 --out 可能覆盖已有文件')
  must(!/只认小写/.test(h.out), 'HELP 文案写「只认小写」与大小写不敏感裁定矛盾（消费按小写，但输入大小写不敏感）')
  must(/大小写不敏感/.test(h.out), 'HELP 应说明 --format 大小写不敏感（按小写消费）')
  const readme = read('README.md')
  const lines = outputRuleLines()
  const missing = lines.filter((l) => !readme.includes(l))
  must(missing.length === 0, `README 派生规则块缺失/漂移（应由 lib/output-contract.mjs 生成）：\n${missing.join('\n')}`)
  const idx = read('index.js')
  must(/from '\.\/lib\/output-contract\.mjs'/.test(idx), 'index.js 未引入 lib/output-contract.mjs')
  must(/slashOutputHint\s*\(/.test(idx), 'index.js 斜杠提示未使用 slashOutputHint()')
  const block = idx.slice(idx.indexOf('    parameters: {'), idx.indexOf('    output: {'))
  const fmtBlock = /^      format: \{([\s\S]*?)^      \},?/m.exec(block)
  must(fmtBlock && /toolFormatDescription|outputContract|slashOutputHint|successFormats|describeCommand/.test(fmtBlock[1]),
    '工具 schema format 描述未接规则派生（不能继续手写旧值域）')
  const outBlock = /^      out: \{([\s\S]*?)^      \},?/m.exec(block)
  must(outBlock && /toolOutDescription|outputContract|slashOutputHint|OUTPUT_RULES|describeCommand/.test(outBlock[1]),
    '工具 schema out 描述未接规则派生（不能继续手写旧能力）')
  // C07 退回（Astra 2229）：子进程里给 comments 的 success/out.pair 追加 csv，
  //   逐个用户出口必须同步出现 json|csv；HELP 与缺参提示用真实入口加载前注入验证。
  const driftProbe = join(HERE, 'fixtures', 'c07-output-drift-probe.mjs')
  const dr = spawnSync(process.execPath, [driftProbe], { cwd: ROOT, encoding: 'utf8', timeout: 30000, env: { ...process.env, C07_DRIFT: '1' } })
  must(dr.status === 0, `规则漂移探针退出码 ${dr.status}：${String(dr.stderr || '').slice(0, 300)}`)
  let dj = null
  try { dj = JSON.parse(String(dr.stdout || '')) } catch {}
  must(dj && dj.mutated === true, '规则漂移探针没输出合法 JSON / 没执行追加 csv 实验')
  const driftExits = {
    usageSuffix: dj.usageSuffix, pairError: dj.pairError, pairErrorNoFormat: dj.pairErrorNoFormat,
    helpOutSection: dj.helpOutSection, helpFormatSection: dj.helpFormatSection,
    slashOutputHint: dj.slashOutputHint, toolFormatDescription: dj.toolFormatDescription,
    toolOutDescription: dj.toolOutDescription, describeCommand: dj.describeCommand,
  }
  for (const [name, text] of Object.entries(driftExits)) {
    const okDrift = name === 'describeCommand'
      ? String(text || '').includes('"csv"') && String(text || '').includes('"json"')
      : String(text || '').includes('json|csv')
    must(okDrift, `规则加 csv 后出口 ${name} 仍没同步：${String(text || '').slice(0, 200)}`)
  }
  must(String(dj.usageSuffix).includes('text|json|csv'), 'usageSuffix 的成功格式没同步 csv')
  const driftPreload = pathToFileURL(join(HERE, 'fixtures', 'c07-output-drift-preload.mjs')).href
  const dh = spawnSync(process.execPath, ['--import', driftPreload, LOOK, 'help'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 })
  must(dh.status === 0, `规则漂移 help 退出码 ${dh.status}：${String(dh.stderr || '').slice(0, 200)}`)
  const helpDrift = String(dh.stdout || '')
  must(helpDrift.includes('comments：成功 text|json|csv（默认 text）；--out 为文件（需配 json|csv）'), 'HELP 格式/out 段没随规则加 csv 同步')
  must(/comments <BV或链接> \[条数\] \[--full\] \[--format text\|json\|csv\] \[--out 文件（配 json\|csv）\]/.test(helpDrift), 'HELP 的 comments 用法行没随规则加 csv 同步')
  const dm = spawnSync(process.execPath, ['--import', driftPreload, LOOK, 'comments'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 })
  must(dm.status === 2, `规则漂移缺参退出码 ${dm.status}，期望 2`)
  must(String(dm.stderr || '').includes('[--format text|json|csv]') && String(dm.stderr || '').includes('[--out 文件（配 json|csv）]'), '缺参 NEEDS_TARGET 的格式/配对值域没随规则加 csv 同步')
  return `HELP 两段派生一致；README ${lines.length} 行一致；schema format/out 与斜杠提示接规则源；规则加 csv 后 9 个出口 + 真实 HELP/缺参全部同步`
})

check('参数契约-18【单元】evaluateOutputPlan：大小写、固定文本提示、配对/格式错误码与优先级、失败写权、generic 路由', () => {
  const plan = (o) => outputContract.evaluateOutputPlan(o)
  const errs = []
  const ok = (cond, msg) => { if (!cond) errs.push(msg) }
  {
    const p = plan({ cmd: 'view', argv: ['--format', 'json'] })
    ok(p.format === 'text' && p.failureFormat === 'json', 'view --format json 应成功 text、失败回执 json')
    ok(p.warnings.some((w) => /成功仍输出纯文本/.test(w) && /统一失败出口/.test(w)), 'view --format json 提示缺「成功仍输出纯文本/统一失败出口」')
    ok(p.errors.length === 0, 'view --format json 不应报格式错误')
  }
  {
    const p = plan({ cmd: 'view', argv: ['--format', 'xml'] })
    ok(p.warnings.some((w) => /不接受 --format xml/.test(w) && /成功仍输出纯文本/.test(w) && /统一失败出口/.test(w)), 'view --format xml 警告应说明成功仍纯文本/仅失败回执可 json/md')
    ok(!p.warnings.some((w) => /没有统一失败出口/.test(w)), 'view --format xml 不能误称没有统一失败出口')
    ok(p.errors.length === 0, 'view --format xml 不应拦截')
  }
  {
    const p = plan({ cmd: 'sub', argv: ['--format', 'xml', '--out', 'x'] })
    ok(p.errors[0]?.kind === 'pair' && p.errors[0]?.code === 1, `sub --format xml --out 应先报配对（现为 ${JSON.stringify(p.errors[0])}）`)
  }
  {
    const p = plan({ cmd: 'sub', argv: ['--format', 'srt', '--out', 'x'] })
    ok(p.errors.length === 0 && p.format === 'srt' && p.failureWrite === false, 'sub srt+out 应合法且失败不写文件')
    const q = plan({ cmd: 'sub', argv: ['--format', 'json', '--out', 'x'] })
    ok(q.failureWrite === true, 'sub json+out 失败应获写权')
  }
  {
    const p = plan({ cmd: 'comments', argv: ['--format', 'md', '--out', 'x'] })
    ok(p.errors[0]?.code === 1 && p.errors[0]?.kind === 'format', 'comments md+out 应 rc1 格式拒绝')
    ok(p.failureFormat === 'md' && p.failureWrite === false, 'comments md 失败回执可用但失败写权必须 false')
  }
  {
    const p = plan({ cmd: 'sheet', argv: ['--format', 'md'] })
    ok(p.errors[0]?.code === 2 && p.failureFormat === 'md', 'sheet md 应 rc2 且失败回执格式 md')
    ok(plan({ cmd: 'sheet', argv: ['--format', 'JSON'] }).format === 'json', 'sheet --format JSON 应大小写不敏感命中 json')
    ok(plan({ cmd: 'doctor', argv: ['--format', 'JSON'] }).format === 'json', 'doctor --format JSON 应大小写不敏感命中 json')
  }
  {
    const p = plan({ cmd: 'text', route: 'generic', argv: ['--out', 'x'] })
    ok(p.errors[0]?.code === 2 && p.errors[0]?.kind === 'pair', 'generic text 纯文本+out 应 rc2 配对拒绝')
    const q = plan({ cmd: 'asr', route: 'generic', argv: ['--format', 'xml'] })
    ok(q.errors[0]?.code === 2 && q.errors[0]?.kind === 'format', 'generic asr 非法格式应 rc2')
    const t = plan({ cmd: 'text', route: 'generic', argv: ['--format', 'xml'] })
    ok(t.errors[0]?.code === 1, `generic text 非法格式应 rc1（现为 ${t.errors[0]?.code}）`)
    const w = plan({ cmd: 'text', route: 'generic', argv: ['--format', 'json', '--out', 'x'] })
    ok(w.failureWrite === false, 'generic text 失败不获写权')
    const a = plan({ cmd: 'asr', route: 'generic', argv: ['--format', 'json', '--out', 'x'] })
    ok(a.errors.length === 0 && a.failureWrite === false, 'generic asr json+out 成功可写、失败不获写权')
  }
  {
    const p = plan({ cmd: 'frames', route: 'generic', argv: ['--format', 'json'] })
    ok(p.errors.length === 0 && p.format === 'text', 'generic frames --format json 不应当非法格式拒，成功仍文本')
    ok(p.warnings.some((w) => /统一失败出口/.test(w)), 'generic frames --format json 应提示仅失败出口回执')
    const q = plan({ cmd: 'help', argv: ['--format', 'json'] })
    ok(q.warnings.some((w) => /统一失败出口/.test(w)), 'help 命令不应豁免忽略告警')
    const l = plan({ cmd: 'login', argv: ['--format', 'xml'] })
    ok(l.warnings.some((w) => /不接受 --format xml/.test(w)), 'login 非法 format 应准确告警')
  }
  {
    const p = plan({ cmd: 'ocr', argv: ['--format', 'json', '--out', 'x.zzz'] })
    ok(p.errors.length === 0 && p.failureWrite === true, 'ocr json+out(.zzz) 应合法且失败可写')
    const q = plan({ cmd: 'ocr', argv: ['--format', 'md', '--out', 'x.zzz'] })
    ok(q.errors[0]?.code === 2 && q.failureWrite === false, 'ocr md+out 应 rc2 且失败不写 out')
    const v = plan({ cmd: 'view', argv: ['--format', 'json', '--out', 'x'] })
    ok(v.warnings.some((w) => /--out/.test(w)) && v.failureWrite === false, 'view out 应告警且永不获写权')
  }
  must(errs.length === 0, `evaluateOutputPlan 语义不符 ${errs.length} 处：\n      - ${errs.join('\n      - ')}`)
  return '大小写/告警/rc1·rc2/配对优先级/失败写权/generic 路由全对'
})

check('参数契约-19【真跑】R5 输出覆盖全集：从 OUTPUT_RULES 动态生成，缺一即红', () => {
  // 覆盖键必须来自真实 CLI 执行记录；这里只跑探针并读它的 coverageSummary。
  // 规则新增/漂移（如 comments 加 csv）时，requiredCoverage 会多出对应组合，探针缺例即红并点名。
  const probe = join(HERE, 'fixtures', 'c07-output-probe.mjs')
  const r = spawnSync(process.execPath, [probe], { cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
  must(!r.error, `输出覆盖探针启动失败：${r.error?.message || ''}`)
  let j = null
  try { j = JSON.parse(String(r.stdout || '')) } catch {}
  if (r.status !== 0) {
    const detail = j ? (j.failures || []).map((f) => f.detail).join('; ') : String(r.stderr || '').slice(0, 500)
    must(false, `输出覆盖探针退出码 ${r.status}：${detail || '无详情'}`)
  }
  must(j && j.ok === true, `输出覆盖探针未返回 ok JSON：${String(r.stdout || '').slice(0, 300)}`)
  const sum = j.coverageSummary || {}
  // 漂移实验可能只在当前进程给 OUTPUT_RULES 追加组合（如 csv），探针子进程看不到；
  // 因此再用父进程规则现算一次，缺例同样点名。
  const parentRequired = requiredCoverage(outputContract.OUTPUT_RULES)
  const childCovered = new Set((Array.isArray(j.coverage) ? j.coverage : []).filter((c) => c.ok).map((c) => c.key))
  const parentMissing = parentRequired.filter((k) => !childCovered.has(k))
  if (parentMissing.length) {
    const detail = parentMissing.map((k) => missingDetail(k, j.coverage || [])).join('; ')
    must(false, `输出覆盖缺例（父进程规则与探针未同源）：${detail}`)
  }
  must(sum.required > 0 && sum.covered === sum.required, `输出覆盖缺例：required=${sum.required} covered=${sum.covered} missing=${JSON.stringify(sum.missing || [])}`)
  must(Array.isArray(sum.missing) && sum.missing.length === 0, `输出覆盖缺例：${JSON.stringify(sum.missing || [])}`)
  must(Array.isArray(sum.extra) && sum.extra.length === 0, `输出覆盖出现规则外组合：${JSON.stringify(sum.extra || [])}`)
  return `${sum.required} 个规则组合全部有真实 CLI 成功渲染/落盘用例；探针 ${j.total} 例`
})

// ── ⑳ G06 入口契约（静态对账：文档、参数表、三入口接线）────────────
check('参数契约-20【静态】G06 入口契约：CLI/斜杠/工具分层与共享值域表接线、README 与参数表缺口登记同步', () => {
  const readme = read('README.md')
  const paramsSrc = read('lib/params.mjs')
  const idxSrc = read('index.js')
  must(readme.includes('### 入口契约（CLI / 斜杠 / bili_watch 工具）'), 'README 缺「入口契约」段')
  for (const needle of ['--step 0', '--days 0', 'view --cred', '不拉起子进程', '--asr-max', '--keep-source', '--step` / `--p']) {
    must(readme.includes(needle), `README 入口契约缺要点：${needle}`)
  }
  const g = paramsSrc.slice(paramsSrc.indexOf('export const GAPS'), paramsSrc.indexOf('// ── 对账'))
  for (const id of ['asr-max-off-dispatch', 'keep-source-off-dispatch', 'global-step-p-accepted-everywhere']) {
    const m = new RegExp(`id: '${id}'[\\s\\S]*?removeWhen: '([^']+)'`).exec(g)
    must(m && m[1].trim().length > 0, `GAPS[${id}] 缺 removeWhen（撤销条件）`)
  }
  const gp = paramsSrc.match(/export const GLOBAL_PARAMS = \[([^\]]*)\]/)?.[1] || ''
  must(!/['"]cred['"]/.test(gp), 'GLOBAL_PARAMS 仍把 cred 列作全局参数')
  must(/view: \{[^\n]*compatAccepts: \['cred'\]/.test(paramsSrc), 'view 保留的 --cred 兼容声明丢了')
  must(FLAGS.format?.blank === true && FLAGS.out?.blank === true && FLAGS.order?.blank === true,
    'format/out/order 必须允许显式空值（blank:true）')
  must(/export function toolArgsError/.test(read('lib/tool-args.mjs')), 'lib/tool-args.mjs 缺 toolArgsError')
  // 三入口真接线：工具 execute 在校验前不 spawn；斜杠在 lookup 前断言；工具从 params/args 单源生成。
  const ex = executeSource(idxSrc)
  must(ex.includes('const badArgs = toolArgsError(args)') && ex.includes('if (badArgs) return { ok: false, text: badArgs }'),
    '工具 execute 顶部没有调用 toolArgsError 拦截')
  must(idxSrc.includes('function slashArgsError(command, opts)') && idxSrc.includes('const slashBad = slashArgsError(command, opts)'),
    '斜杠层缺 slashArgsError 严格校验接线')
  must(!/Math\.floor\(args\.(?:p|step|days|limit|head|num|asrMax)\)/.test(ex),
    'execute 仍在静默 floor 数字参数（校验通过后的整数应原样转发）')
  must(/if \(args\.days !== undefined\) extra\.push\('--days', String\(args\.days\)\)/.test(ex),
    'execute 对显式 days=0 会被 truthy/正数判断吞掉')
  must(/if \(args\.step !== undefined\) extra\.push\('--step', String\(args\.step\)\)/.test(ex),
    'execute 对显式 step=0 会被正数判断吞掉')
  return '入口契约文档、三条 GAPS removeWhen、cred 迁出/view 兼容、blank 规则、三入口接线均同源在位'
})

// ── ㉑ G06 共享值域/缺值/接收度与工具入参校验（纯函数真求值）──────
check('参数契约-21【单元】G06 共享值域与三入口校验：缺值/空值/整数范围/工具未知键/类型/不接受字段/必需目标', () => {
  const okVal = (name, raw) => flagValueError(name, raw) == null
  must(!okVal('head', '0'), '--head 0 应拒绝')
  must(!okVal('head', '1.5'), '--head 1.5 应拒绝（整数域）')
  must(!okVal('head', ''), '--head 空值应拒绝')
  must(!okVal('days', '-1'), '--days -1 应拒绝')
  must(okVal('days', '0') && okVal('step', '0') && okVal('step', '0.5') && okVal('p', '2'), 'days=0/step=0/step=0.5/p=2 应合法')
  must(!okVal('limit', 'abc') && !okVal('p', '0') && !okVal('asr-max', '1.2'), '非法数值域应拒绝')
  must(okVal('format', '') && okVal('out', '') && okVal('order', '') && okVal('order', 'pubdate'), 'format/out/order 空值与合法 order 应通过')
  must(!okVal('order', 'nope') && !okVal('cred', '') && !okVal('grid', ''), '非法 order / 空 cred / 空 grid 应拒绝')
  must(JSON.stringify(missingValueFlags(['--head'])) === '["head"]', '尾随 --head 应记缺值')
  must(JSON.stringify(missingValueFlags(['--head', '--full'])) === '["head"]', '--head 后跟开关应记缺值')
  must(JSON.stringify(missingValueFlags(['--head=', '--full'])) === '[]', '--head= 是显式空值，不算缺值')
  must(JSON.stringify(missingValueFlags(['--step', '0'])) === '[]', '--step 0 不算缺值')
  const accSlash = (c) => acceptedFlagsFor(c, { entry: 'slash' })
  must(accSlash('search').has('days') && !accSlash('search').has('keyword'), 'search 斜杠接受度不符')
  must(accSlash('comments').has('head') && !accSlash('comments').has('num'), 'comments 的宿主 --head 接受度不符')
  must(accSlash('view').has('cred') && !accSlash('hot').has('cred'), 'view --cred 兼容或 hot 拒 cred 不符')
  must(acceptedFlagsFor('comments', { entry: 'cli' }).has('head') === false, 'comments --head 不应算 CLI 接受')
  must(unacceptedFlagNames('text', ['fast', 'fresh'], { entry: 'slash' }).join(',') === 'fresh', 'text 斜杠应拒 fresh 但接受 fast')
  const T = (args) => toolArgsError(args)
  must(T({ command: 'search', keyword: 'x', days: 0 }) === '', 'search keyword+days=0 应通过')
  must(T({ command: 'text', bv: 'BV1xx', step: 0, head: 10 }) === '', 'text 显式 step/head 应通过')
  must(T({ command: 'comments', bv: 'BV1xx', head: 20, num: 3 }) === '', 'comments head+num 应通过')
  must(T({ command: 'view', bv: 'BV1xx', cred: 'c.json' }) === '', 'view cred 兼容应通过')
  const bad = [
    [{ command: 'text', bv: 'BV1xx', nope: 1 }, '未知键'],
    [{ command: 'text', bv: 'BV1xx', p: '2' }, '类型错（p 字符串）'],
    [{ command: 'text', bv: 'BV1xx', step: -1 }, '数值域（step 负数）'],
    [{ command: 'text', bv: 'BV1xx', days: 0 }, '命令不接受 days'],
    [{ command: 'search' }, '缺 keyword'],
    [{ command: 'search', keyword: ' ', days: 0 }, 'keyword 空串'],
    [{ command: 'text' }, '缺 bv'],
    [{ command: 'hot', bv: 'BV1xx' }, 'hot 不接受 bv'],
    [{ command: 'comments', bv: 'BV1xx', num: 0 }, 'num 非正整数'],
    [{ command: 'clean', bv: 'x' }, '工具不支持 clean'],
    [{ command: 'text', bv: 'BV1xx', fast: 'true' }, '布尔类型错'],
  ]
  for (const [args, label] of bad) must(T(args), `toolArgsError 应拒绝 ${label}（实际通过：${JSON.stringify(args)}）`)
  return '值域/缺值/空白/整数范围、斜杠与工具接受度、工具未知键/类型/不接受字段/必需目标全部按同一表拒绝'
})

// ── 汇总 ──────────────────────────────────────────────────────
// 与 verify.mjs 同一套口径：跳过不进通过数、也不算失败；失败才 exit 1。
let pass = 0, fail = 0, skipN = 0
for (const r of results) {
  if (r.skip) skipN++
  else if (r.ok) pass++
  else fail++
  const tag = r.skip ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'
  console.log(`${tag}  ${r.name}${r.detail ? '  —  ' + r.detail : ''}`)
}
console.log(`\n${pass} 通过 / ${fail} 失败 / ${skipN} 跳过`)

if (skipN > 0) {
  console.log(`\n跳过明细（${skipN} 条，不计入通过数、也不致红）：`)
  for (const r of results) if (r.skip) console.log(`  · ${r.name}\n    ${r.detail || '（没写原因 —— 这条要补）'}`)
}

// 红的分两类：预期中的靶子 / 意外回归。只看汇总行的人分不出这两者，所以这里点名。
// 判前缀而不是比截断后的短名 —— 中文字符串按码元截会切歪（slice(0,9) 拿到的是「参数契约-4【真跑」，
// 跟白名单里的「参数契约-4」对不上，于是 2 条预期红被误报成意外红）。
// 2026-11-02：原有两个靶子（④--step 域、⑦--quiet）第二步已修，这里清空。
//   留空意味着「任何红都是意外」，不再是「预期中的靶子红」。
const TARGETS = []
const reds = results.filter((r) => !r.ok && !r.skip)
const short = (r) => r.name.split('【')[0]
const redTargets = reds.filter((r) => TARGETS.some((t) => r.name.startsWith(t)))
const redUnexpected = reds.filter((r) => !TARGETS.some((t) => r.name.startsWith(t)))
if (reds.length) {
  if (redTargets.length) {
    console.log(`\n预期中的靶子红 ${redTargets.length} 条（${redTargets.map(short).join('、')}）：第二步修完才会绿，不是回归。`)
  }
  if (redUnexpected.length) {
    console.log(`\n意外红 ${redUnexpected.length} 条（${redUnexpected.map(short).join('、')}）：这几条本该是绿的，先查是不是真退化了。`)
  }
}

process.exit(fail ? 1 : 0)
