/**
 * 参数分层（2026-10-28 阶段B）：面板可调的数值全部并进 deps\deps-config.json，
 * 不新开第四份配置文件。优先级 CLI flag > deps-config.json > 这里的常量默认。
 *
 * 2026-10-31：这份表原来在 index.js 与 tools/look.mjs 各写一遍，靠 `C17` 断言逐键比对
 *   绑在一起。两份表 + 一条「必须一致」的断言，等于用守卫替代单一来源——真有人只改一边，
 *   C17 会红，但红的时候已经有人改错了一版。现在物理上只有一份，两个进程各自 import。
 *
 * 本模块是**纯**的：不读盘、不碰 CACHE、不写模块级状态。读盘由调用方做（index.js 的 depsCfg()、
 * tools/look.mjs 的 readDepsCfg()），传进来的 cfg 对象就是全部输入。
 */

export const TUNING_DEFS = {
  asrMaxSec: { def: 1800, min: 300, max: 3600 },
  maxFrames: { def: 500, min: 100, max: 1000 },
  asrTimeoutSec: { def: 900, min: 300, max: 3600 },
  ffmpegTimeoutSec: { def: 300, min: 60, max: 1800 },
  cmdTimeoutSec: { def: 180, min: 60, max: 900 },
  // 高级设置放开，能调的都给调：下面 8 项原来是硬编码。
  // 全部整数（tuneOne 会 Math.floor，别写小数）。
  asrMemMB: { def: 1536, min: 512, max: 16384 },   // 跑本地转写要多少可用内存（MB），不够就跳
  lockTtlMin: { def: 30, min: 5, max: 240 },       // 残留锁多久算过期（分钟）
  unitLimit: { def: 5000, min: 1000, max: 20000 }, // 单个内容单元（字幕段/评论）字符上限
  textLimit: { def: 6000, min: 200, max: 10000 },  // 文本层默认给多少字
  toolTextCap: { def: 6000, min: 500, max: 12000 },// 工具层单次回给模型的总字数（调大会挤占对话上下文）
  toolHead: { def: 2000, min: 200, max: 5000 },    // 工具层默认 head 字数
  dmBucketSec: { def: 30, min: 5, max: 120 },      // 弹幕热区按多少秒一桶
  dmTop: { def: 5, min: 1, max: 20 },              // 弹幕热区取前几桶
  // 2026-10-28 补的 3 项：都是「撞上了只能报 bug、自己没法自救」的。
  // 语速用 ×10 整数存（20 = 2.0 字/秒），因为 tuneOne 会 Math.floor，不能写小数。
  downloadMaxMB: { def: 512, min: 64, max: 4096 }, // 单个视频/音频下载上限（4K 素材会撞）
  subRateMin10: { def: 20, min: 5, max: 60 },      // 字幕语速下限×10，低于判「可疑」
  subRateMax10: { def: 85, min: 30, max: 200 },    // 字幕语速上限×10，高于判「可疑」
  textBrief: { def: 2000, min: 100, max: 3000 },   // 超长文本只给开头多少字（其余落盘）
  // ASR 推理设备。枚举项不走数值钳制（tuneOne 先看 kind）。
  //   只有 auto / cpu 两态：auto = 有可用 CUDA 就用、失败回落 CPU（_bili-asr.py 里实现）。
  //   不暴露 cuda 是因为「强制 cuda」在没有 GPU 的机器上只会多一次失败日志，没有收益。
  asrDevice: { def: 'auto', kind: 'enum', values: ['auto', 'cpu'] },
  // C233：sheet 视觉 token 预算。一张 9 格拼图约 6300 token，12000 是「两张拼图」的余量。
  //   只走配置（deps-config.json），不暴露 CLI flag；超预算只给一行提示、不阻断。
  sheetTokenBudget: { def: 12000, min: 100, max: 200000 },
}

export const TUNING_KEYS = Object.keys(TUNING_DEFS)

export const tuningDefaults = () => Object.fromEntries(TUNING_KEYS.map((k) => [k, TUNING_DEFS[k].def]))

// 枚举项（asrDevice）的「范围」是可选值数组，不是 [min, max]
export const tuningRanges = () =>
  Object.fromEntries(TUNING_KEYS.map((k) => [k, TUNING_DEFS[k].kind === 'enum' ? TUNING_DEFS[k].values : [TUNING_DEFS[k].min, TUNING_DEFS[k].max]]))

/**
 * 单键取值与判因的唯一实现（K3 A：tuneOne、写入校验、坏值回退提示共用这一份，避免三处判据漂移）。
 * ok=true 时 val 就是最终生效值；ok=false 时 kind 供提示分类（enum / non-numeric / out-of-range），
 * why 不含原始输入值（原始值可能含敏感串或注入文本，一律不回显、不落日志）。
 */
export function evalTuning(key, raw) {
  const d = TUNING_DEFS[key]
  if (!d) return { ok: false, kind: 'unknown', why: '未定义的调参项' }
  if (d.kind === 'enum') {
    const s = String(raw ?? '').trim().toLowerCase()
    if (d.values.includes(s)) return { ok: true, val: s }
    return { ok: false, kind: 'enum', why: `只能是 ${d.values.join(' / ')}` }
  }
  // 数值语义保持原 tuneOne 口径：字符串数字（面板 <input type=number> 传来的值）合法；
  // 空串提前标 non-numeric（原 Number('')=0 在所有 min>=1 项上同样回退 def，结果不变）。
  if (raw === '') {
    return { ok: false, kind: 'non-numeric', why: `需要 ${d.min}–${d.max} 的数字` }
  }
  const n = Number(raw)
  if (!Number.isFinite(n)) return { ok: false, kind: 'non-numeric', why: `需要 ${d.min}–${d.max} 的数字` }
  if (n < d.min || n > d.max) return { ok: false, kind: 'out-of-range', why: `超出范围 ${d.min}–${d.max}` }
  return { ok: true, val: Math.floor(n) }
}

/**
 * 单个键的钳制：非法 / 超界 / 非数字一律静默回落默认值，不抛错、不中断命令。
 * 原来叫 tuneOne（index.js）和 clampTuning（tools/look.mjs），两份实现逐字同义——
 * 现在只留这一个名字，两个入口都走它。
 */
export function tuneOne(key, raw) {
  const r = evalTuning(key, raw)
  return r.ok ? r.val : TUNING_DEFS[key].def
}

/** cfg（deps-config.json 的对象）→ 全量调优值。缺键/坏值都回落到 TUNING_DEFS 的默认值。 */
export function normalizeTuning(cfg) {
  const out = {}
  for (const k of TUNING_KEYS) out[k] = tuneOne(k, cfg?.[k])
  return out
}

/**
 * 面板/写入侧校验一批调参 patch（K3 A07-F04 / C07-F04 共用的纯校验）。
 * 规则与原 writeTuning 一致：白名单外的键忽略；null 是合法「恢复默认」（标记 delete）；其余按 evalTuning 判。
 * 纯函数：不读盘、不写盘。返回 { ok, bad: string[], patch: { [key]: value|null } }，bad 里含键名但不含原始敏感值全文
 * ——数值项报转换后的数值，字符串/枚举只报白名单说明，不拼原始字符串（避免把文件路径/token 之类回显到响应与日志）。
 */
export function validateTuningPatch(body) {
  const bad = []
  const patch = {}
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: true, bad, patch }
  for (const k of TUNING_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(body, k)) continue
    const v = body[k]
    if (v === null) { patch[k] = null; continue }
    const r = evalTuning(k, v)
    if (!r.ok) {
      const d = TUNING_DEFS[k]
      bad.push(d.kind === 'enum' ? `${k} 的值无效，只能是 ${d.values.join(' / ')}` : `${k} ${r.why}（收到非合法数值）`)
      continue
    }
    patch[k] = r.val
  }
  return { ok: bad.length === 0, bad, patch }
}

/**
 * C07-F04：逐项找出 cfg（deps-config.json 已解析出的对象）里「存在但非法、本次会被 tuneOne 静默回退」的调参项。
 * 区分范围：
 *  - 缺项（undefined）、显式 null：正常回落，不报。
 *  - 合法值（含恰好等于默认值的合法值、字符串数字、大小写可容忍的枚举）：不报。
 *  - 整份配置文件损坏：由调用方的配置 problem 通道（cfgWarnings / look.mjs configProblems）负责，本函数只看已解析出的对象。
 * 返回值不含原始输入值，也不含任何文件路径；纯函数、无副作用、不写回默认。
 */
export function tuningFallbackProblems(cfg) {
  const out = []
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return out
  for (const k of TUNING_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(cfg, k)) continue
    const raw = cfg[k]
    if (raw === undefined || raw === null) continue
    const r = evalTuning(k, raw)
    if (r.ok) continue
    const d = TUNING_DEFS[k]
    const label = r.kind === 'non-numeric' ? '非数字' : r.kind === 'out-of-range' ? '超出范围' : '不在允许值内'
    out.push({
      key: k,
      kind: r.kind === 'enum' ? 'enum' : r.kind === 'out-of-range' ? 'out-of-range' : 'non-numeric',
      def: d.def,
      why: r.why,
      message: `调参项 ${k} 配置无效（${label}：${r.why}）`.replace('（超出范围：超出范围 ', '（超出范围 ') + `，本次已回退默认值 ${d.def}；请修改 deps-config.json 中的 ${k}，或在设置页保存有效值后恢复（未替你改写配置）`,
    })
  }
  return out
}

/**
 * 锁过期时长（毫秒）。放在这里而不是 lib/locks.mjs：它读的是配置语义，不是锁判据。
 *
 * X-14（2026-10-29）：TTL 还必须覆盖一次最长转写——asrTimeoutSec 上限 60 分钟 >
 *   默认 TTL 30 分钟，转写跑满时锁先被判过期、别的进程抢进来 → 双持。所以取两者较大值。
 *
 * 早先它被留在两个入口文件里（因为两边读盘函数名不同：readTuning / tuning），
 * 于是 lib/locks.mjs 只能收一个 ttlMs 参数——参数洞就是这么来的。算式后来收到这里，
 * 两个入口只负责「把配置读出来」这一件事，算式不再有第二份。
 */
export const lockTtlMsOf = (t) =>
  Math.max(t.lockTtlMin * 60 * 1000, (t.asrTimeoutSec + 120) * 1000)
