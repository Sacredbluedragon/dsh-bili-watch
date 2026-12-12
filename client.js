/**
 * dsh-bili-watch —— 浏览器半端：插件详情页里的「依赖与状态」面板。
 *
 * 面板回答三件事（不碰业务流程）：
 *   ① 这个插件依赖的 ffmpeg / yt-dlp / ASR / OCR / 模型 / 登录凭证，现在配好了没有；
 *   ② 缺的可以一键下载（异步跑插件自带的 fetch-deps 脚本，带预估体积）；
 *   ③ 抽帧缓存占了多少、可以一键清，平时按「天数 + 总量阈值」自动清。
 *
 * 后端只走 host 的 /api/bili-watch（读盘 + 清缓存 + 起下载），面板不存任何凭证。
 * 挂载点：plugins.bundle.config（key = 包名），因此设置页里看不到它，只在插件详情页出现。
 */
// DSH < 0.2.0-rc.2 的宿主没有 window.__ModuleLoader__，直接调用会抛 TypeError。
// 以前这里补一个**空实现**让本文件加载完、只留一行 console.warn —— 结果是宿主照样报
//   `loaded without registering`：那句话指向**结果**（面板没注册），不指向**原因**（宿主太老），
//   普通用户只看到「插件坏了」，而警告躺在控制台里没人看。
// 改成直接抛。报错本身带原因与版本要求，宿主把它原样抛给用户。
//   守卫见 C97：在假 window 里求值本文件，必须抛这句话。
const MODULE_LOADER =
  typeof window !== 'undefined' && window.__ModuleLoader__ && typeof window.__ModuleLoader__.load === 'function'
    ? window.__ModuleLoader__
    : (() => {
        throw new Error(
          '[dsh-bili-watch] 需要 DSH ≥ 0.2.0-rc.2：当前宿主没有 window.__ModuleLoader__，插件面板无法注册。请升级 DSH 后重试。'
        )
      })()

// E4-02（2026-10-30，P0）：删除结果的消息拼装抽成一处，两处调用点共用。
//   原来单条删除（delOne）写的是 `d.deleted?.length ? 已删除 : 未删除`，而后端删 credential 时
//   两份凭证文件可能一份删掉、一份 rm 失败——deleted 与 skipped 同时非空，
//   于是界面只报「已删除 credential」，skipped 里的原因被整条丢掉，用户以为退出干净了。
//   批量删除那条早就是对的（deleted 与 skipped 都报），这里统一成同一口径，别让两条路各说各话。
// 1529/A-1（2026-11-30）：403 的全部来源是 index.js sameOriginBlocked 的七条准入/格式原因，
//   与目录权限无关。按 why 里实际说的那条给可行动提示，不一律断言「没有删除权限」。
//   这份分类关键字是唯一一份清单——判据真跑 sameOriginBlocked 产七条 why 再喂进来，
//   不在夹具里另抄一份（检查面与被检查面各维护一份就是假绿的口子）。认不出返回 null 走兜底。
function del403Hint(why) {
  const s = String(why || '')
  if (/对端地址|Host 必须/.test(s)) return '只能在本机浏览器打开面板再试（这次请求不是从本机回环地址发来的）'
  if (/Content-Type/.test(s)) return '面板与宿主版本对不上，刷新页面重试；仍不行请用宿主自带的面板入口'
  if (/Origin|sec-fetch-site|跨源/.test(s)) return '这次请求被当成跨站，刷新页面重试；仍不行说明面板不在宿主的同源页面里'
  return null
}

function fmtDelMsg(d, j) {
  // E09-2（2026-11-30）：request() 把非 2xx 的原因备在 j.why（形如「HTTP 401：…」），
  //   但两处删除调用点原来只看 j.data，把这个 why 丢了，落到「未删除：未知原因」。
  //   宿主准入层拒绝（401/403）、服务端错（500）、非 JSON 错误页都要给用户能据以行动的说法。
  //   这里只读 j.ok / j.why，绝不把 j.why 里的 token/cookie 值、对端地址、Host、Origin 或 HTML 原文透传——
  //   只按状态码与关键字归类成人话，具体状态码从 why 里抠数字（不含任何响应体内容）。
  if (j && j.ok === false) {
    const why = String(j.why || '')
    const code = (why.match(/HTTP\s+(\d{3})/) || [])[1] || ''
    // 1529/A-1：插件自身从来不产生 401（全 index.js sendJson 无 401）；删除是删本机文件，
    //   跟 B 站凭证无关。不叫用户去扫 B 站码，只说清可能是宿主会话、且与凭证无关。
    if (code === '401') return '删除失败：宿主拒绝了这次请求（401），可能需要在宿主里重新登录；这与 B 站登录凭证无关'
    if (code === '403') {
      const hint = del403Hint(why)
      return hint ? `删除失败：${hint}（403）` : '删除失败：宿主拒绝了这次删除，请刷新页面重试（HTTP 403）'
    }
    if (code === '500') return '删除失败：服务端出错，请稍后重试；仍不行就看插件日志（500）'
    // 1529/A-2：why 里可能带对端地址 / Host / Origin / HTML 原文 / 陌生结构化内容，
    //   绝不原样拼给用户。只保留抠出来的三位状态码 + 固定摘要，判据用合成标记验不泄露。
    if (/非 JSON/.test(why)) return `删除失败：服务端返回的不是 JSON（HTTP ${code || '未知'}），请刷新页面重试`
    if (code) return `删除失败：服务端返回 HTTP ${code}，请稍后重试`
    return '删除失败：宿主拒绝了这次请求，请稍后重试'
  }
  const deleted = ((d && d.deleted) || []).join('、')
  const skipped = ((d && d.skipped) || [])
    .map((s) => (s && s.id && s.why ? `${s.id}（${s.why}）` : (s && s.why) || String(s)))
    .join('、')
  if (deleted && skipped) return `已删除：${deleted}；跳过：${skipped}`
  if (deleted) return `已删除：${deleted}`
  // E02-05（2026-11-30）：ok:true 但 deleted 为空也不能糊成「未知原因」——
  //   有 skipped 就点名，真正什么都没有就说明「没有可删的项」，不再用「未知」吓人。
  if (skipped) return `未删除：${skipped}`
  return j && j.ok === true ? '未删除：服务端没有删掉任何项目' : '未删除：未知原因'
}

// E02-05（2026-11-30）：删除代价提示。体积与恢复方式都从产品侧取——
//   size 取 /status 的 deps[].size（字节），恢复 estimate 取同一行的 estimate 字符串（如「约 460 MB」），
//   绝不在夹具里另写一份「代价表」副本（C543 的假绿口子）。找不到行时退回保守说法，不编数字。
function fmtDelCost(rows, targets, fmtBytes) {
  const names = { ytdlp: '下载器', model: '转写模型', credential: '登录凭证', cuda: 'GPU 运行库', ffmpeg: '转写/抽帧程序', asr: 'ASR 环境', ocr: 'OCR 环境' }
  const items = (targets || []).map((t) => {
    const row = (rows || []).find((r) => r && r.id === t)
    const name = row?.name || names[t] || t
    if (t === 'credential') return `${name}（删除后需重新扫码）`
    const size = row && Number.isFinite(Number(row.size)) && Number(row.size) > 0 ? fmtBytes(row.size) : ''
    const est = row && typeof row.estimate === 'string' && row.estimate.trim() ? row.estimate.trim() : ''
    const cost = size ? `约 ${size}` : (est ? est.replace(/^约\s*/, '约 ') : '体积未知')
    return `${name}（${cost}；删后需重新下载恢复）`
  })
  return `即将删除 ${items.length} 项：${items.join('、')}。删除后不可撤销，取消则一项都不动。`
}

// E4-10（2026-11-01 第 6 条）：/cache/clear 的 skipped —— 后端一直返回，前端一直没读。
//   skipped 是「认出来不是本插件的、所以没删」的文件（共享缓存目录里用户自己的素材、
//   用户自己放进 frames 的东西）。不读的后果：用户点「清除」，面板说「缓存已清理」，
//   去目录一看文件还在 —— 以为清理有 bug，其实是「按设计没动」。
//   抽成顶层纯函数是为了能被 C100 真跑，而不是「源码里出现 skipped 三个字」。
function fmtSkippedNote(d) {
  const skipped = Array.isArray(d && d.skipped) ? d.skipped : []
  if (!skipped.length) return ''
  const one = (s) => {
    if (s && typeof s === 'object') return `${s.name || s.id || '（未命名）'}${s.why ? `（${s.why}）` : ''}`
    return String(s)
  }
  const list = skipped.slice(0, 3).map(one).join('、')
  const more = skipped.length > 3 ? ` 等 ${skipped.length} 项` : ''
  return `保留 ${skipped.length} 项不是本插件的文件（${list}${more}）`
}

// 哪些行该显示「一键下载」。
//   原来写死在 DepRow 里 `!d.ok && d.id !== 'credential'`，于是「GPU 运行库」这行
//   在**没有 NVIDIA 卡**的机器上也有按钮 —— 点下去会装 2.2 GB 运行库，装完照样走 CPU。
//   后端给行带 installable:false 时不显示按钮（没这个字段的行照旧显示，向后兼容）。
//   抽成顶层纯函数是为了能被 verify 真跑断言（C62），而不是「源码里有这句话」。
/** 这一行现在该不该禁用「下载」：刚点的那个还没回来，或者宿主说它正在跑。
 *  issue #10 问题 3 建议 1 的后半句「面板把按钮置灰」——原来 busy 在 POST 返回后
 *  立刻清空，用户 15 秒后再点一次，服务端虽然有互斥，但面板看上去完全可点。 */
function rowBusy(id, clickedId, downloading) {
  if (clickedId && clickedId === id) return true
  return Array.isArray(downloading) && downloading.indexOf(id) >= 0
}

/** 后端已全局互斥（任意一项在跑就拒），面板不能再只置灰正在下的那一行：
 *  否则点别的行会「点了没反应」——按钮看着能点，请求发出去才被拒。
 *  抽成纯函数是为了 verify 能真跑，而不是只读源码里有没有这句话。 */
function anyDownloading(downloading) {
  return Array.isArray(downloading) && downloading.length > 0
}

function canDownloadRow(d) {
  if (!d || d.ok) return false
  if (d.na) return false // 不适用（没卡时的 GPU 运行库）：装了也用不上
  if (d.id === 'credential') return false // 凭证走「去扫码登录」，不是下载
  return d.installable !== false
}

// fmtTime：顶层纯函数。C1 的 lastRunDetail 是顶层函数，它要用到时间格式化；
//   原先 fmtTime 定义在 MODULE_LOADER.load 的 factory 里（模块作用域拿不到），
//   真机上 Panel 一渲染就 ReferenceError: fmtTime is not defined —— 整个面板空白。
//   夹具当时给 lastRunDetail 注入了一个假的 fmtTime，所以 C195 是绿的（假绿的典型）。
//   纯函数没有任何 factory 内依赖，提到顶层即可；factory 内已无其它引用点。
function fmtTime(t) {
  if (!t) return '—'
  const d = new Date(t)
  return Number.isNaN(d.getTime()) ? String(t) : d.toLocaleString('zh-CN', { hour12: false })
}

// 凭证行的 detail 由后端拼好，里面带原始 ISO 时间串（…T05:37:32.636Z）。
// 只在渲染层截到分钟（2026-10-28 05:37）：后端 updatedAt 保持 ISO 原样，ageDays 还要拿它算。
// 一律按 UTC 字面截，不做时区换算 —— 时间戳落盘后要被脚本解析，本地时区会随机器设置漂。
function humanizeDetail(s) {
  if (typeof s !== 'string') return s
  return s.replace(/(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}(?:\.\d+)?Z/g, '$1 $2')
}

// C1：/status 的 lastRun 早就带 code/ms，面板原来只显示命令与时间，
//   调用失败时用户看不到退出码，慢调用也看不出耗时。抽成纯函数便于 verify 真跑（C195）。
//   后端读不到这两个字段时返回 null，这里按「缺就不显示」处理，不编 0ms / 退出码 0。
function lastRunDetail(r) {
  if (!r || !r.time) return '还没有记录'
  const base = `${fmtTime(r.time)}（${r.ok ? '成功' : '失败'}）`
  const code = Number.isFinite(r.code) ? ` · 退出码 ${r.code}` : ''
  const ms = Number.isFinite(r.ms) ? ` · 耗时 ${r.ms}ms` : ''
  return base + code + ms
}

// C3：默认值提示原来 6 处硬编码，后端 TUNING_DEFS 改了默认值，
//   面板还在写旧数。统一从 /status 的 tuningDefaults 取；取不到才退回表里的兜底值。
//   asrMaxSec 后端存秒、面板按分钟编辑，换算只在这一处做（C3 点名的坑）：
//   调用点各转一次会出现两处不同口径，改一处漏一处。
function tuneDefaultLabel(key, meta, unit, fallback) {
  const raw = meta && meta.defaults ? meta.defaults[key] : undefined
  if (!Number.isFinite(raw)) return fallback
  if (key === 'asrMaxSec') return `${Math.round(raw / 60)} 分钟`
  return `${raw} ${unit}`
}

// C6：后端 deps[].path 早就给了，面板原来只对凭证行显示「文件：」，
//   其它六项看不到实际在用的解释器/二进制路径，报障时对不上目录。凭证行措辞保持不变。
// C235（0.4.9 发前）：detail 与 path 同源时不再叠一行路径（原来一行显示两次）。
//   同源与否逐行、逐状态都不同 —— ffmpeg/asr/ocr/ytdlp 找到时、model complete 时
//   detail 里已经带路径；cuda 与 credential 的 detail 是状态说明，这里仍是它们
//   唯一显示路径的地方。判据放在数据里（detail 是否含 path），不另立一份行白名单。
function depPathNote(d) {
  if (!d || !d.path) return ''
  if (typeof d.detail === 'string' && d.detail.includes(d.path)) return ''
  return (d.id === 'credential' ? '文件：' : '路径：') + d.path
}

// 下载失败现场在面板上显示的文案：后端结论 note + outLog 末几行 tail，原样透出，不另写措辞。
// 抽成顶层纯函数供 verify 真跑（C424）；单项行与顶部「一键装全部」提示共用同一份拼接口径。
function failRecordText(fail) {
  if (!fail) return ''
  return [fail.note, fail.tail].filter(Boolean).join('\n')
}

// 一键装全部（target='all'）的失败现场走面板顶部独立提示，不挂七行中的任何一行
// （七行 id 没有 all，挂不上去）。纯函数供 verify 真跑（C424）。
function allFailBanner(st) {
  const fail = st && st.allFail
  if (!fail) return ''
  const text = failRecordText(fail)
  return text ? `一键装全部：${text}` : ''
}

// C7：下载互斥原来只有按钮置灰和一个 title，用户看不出「谁占着」。
//   /status 的 downloading 是正在跑的目标 id 列表，download.why 是「为什么量不到进度」，
//   两者拼成一句话；没有下载在跑就不占版面。与后端 downloadConflict 的全局互斥同口径。
function lockNote(st) {
  // issue #11 问题 3：跨进程锁优先读 /status.data.lock（后端复用 downloadLockBusy()）。
  //   老宿主回包没这个字段时，退回原来的 downloading 那一句，不编「没有锁」。
  const lk = st && st.lock
  if (lk && lk.pid != null) {
    const target = typeof lk.target === 'string' && lk.target.trim() ? lk.target.trim() : '目标未知'
    const since = Number.isFinite(lk.startedAt) && lk.startedAt > 0
      ? new Date(lk.startedAt).toLocaleString() : '未知时间'
    return `另一个进程正在装依赖（pid=${lk.pid}，目标 ${target}，开始于 ${since}），其它下载与清理暂不可用`
  }
  const ids = (st && st.downloading) || []
  if (!Array.isArray(ids) || ids.length === 0) return ''
  const why = (st && st.download && st.download.why) || ''
  return `已有下载在跑：${ids.join('、')}${why ? `（${why}）` : ''}，其它下载与清理暂不可用`
}

// 0.4.11：删除方式改了，按钮名跟着改。写死「不可恢复」在回收站档下是假话，
//   会让不敢点的人放弃一个其实能还原的操作。三个具名纯函数供判据抠出来真求值。
function clearAllLabel(deleteMode) {
  return deleteMode === 'permanent' ? '彻底清空（不可恢复）' : '彻底清空'
}

function clearAllConfirmWording(deleteMode) {
  if (deleteMode === 'recycle') return '将移到回收站，可从回收站还原'
  if (deleteMode === 'permanent') return '将永久删除，不可恢复'
  return '重要文件会移到回收站（可还原），其余将永久删除'
}

/**
 * 占用 X / 本次可删 Y / 认不出 Z 三数常驻。三个数都由后端 cacheBreakdown 一次给出，
 *   Z = X − Y；不许把「可删数」当成「占用数」显示，也不许前端自己拿两个数相减。
 *   Z 非零时给一句解释——「16 MB / 0 项」这个差额正是清空 P0 的症状。
 */
function cacheFactsNode(h, o) {
  const b = o && o.breakdown
  if (!b) return null
  const ar = o && o.archive
  const fmt = o.fmt || ((n) => String(n))
  const X = Number(b.occupied?.bytes || 0)
  const Y = Number(b.removable?.bytes || 0)
  const Z = Number(b.unrecognized?.bytes || 0)
  const count = Number(b.unrecognizedCount || 0)
  // 可勾选清单的项数只认 unknownFiles（foreign 顶层普通文件），不是 unrecognizedCount（=skipped 跳过项数）。
  // 两个数字不是同一计量：前者能勾选删除，后者含保留目录/子目录/非普通文件、勾选不到。
  const listCount = Array.isArray(b.unknownFiles) ? b.unknownFiles.length : 0
  const L = Number(b.logs?.bytes || 0)
  const LF = Number(b.logs?.files || 0)
  const rows = [
    h('div', { 'data-bl-row': '' },
      h('span', { 'data-bl-name': '' }, '当前占用'),
      h('span', { 'data-bl-detail': '', 'data-bl-fact-x': '' }, `${fmt(X)} / ${Number(b.occupied?.files || 0)} 个文件`)),
    h('div', { 'data-bl-row': '' },
      h('span', { 'data-bl-name': '' }, '本次可删'),
      h('span', { 'data-bl-detail': '', 'data-bl-fact-y': '' }, `${fmt(Y)} / ${Number(b.removable?.count || 0)} 项`)),
    h('div', { 'data-bl-row': '' },
      h('span', { 'data-bl-name': '' }, '认不出归属'),
      h('span', { 'data-bl-detail': '', 'data-bl-fact-z': '' }, `${fmt(Z)} / ${listCount} 项`)),
    h('div', { 'data-bl-row': '' },
      h('span', { 'data-bl-name': '' }, '运行日志'),
      h('span', { 'data-bl-detail': '', 'data-bl-fact-logs': '' }, `${fmt(L)} / ${LF} 个文件`)),
  ]
  // 归档结果按真实状态分档：没跑过/全完成/有跳过或冲突/有错误，四档文案不同，
  //   绝不无条件说「已归档」——那会把没跑或失败说成成功。
  let archiveNote = '运行日志单独统计，不参与「本次可删」；旧 cache/_logs 里的历史日志保留原字节，没有被删除'
  if (ar && ar.ran) {
    if (Number(ar.errorCount) > 0) {
      archiveNote = `运行日志单独统计；历史日志归档时有 ${ar.errorCount} 处没能完成，相关文件保留在原处，可重试；本次没有删除任何日志`
    } else if (Number(ar.conflictCount) > 0 || Number(ar.skippedCount) > 0) {
      // 冲突（成功另存 .N）和跳过（没提交、留原处）是两件事，分开说；复用单独点明「已有副本」。
      const parts = []
      if (Number(ar.archived) > 0) parts.push(`新归档 ${ar.archived} 个`)
      if (Number(ar.reused) > 0) parts.push(`复用已有副本 ${ar.reused} 个（没有重复写盘）`)
      if (Number(ar.conflictCount) > 0) parts.push(`${ar.conflictCount} 个同名不同内容，已各自另存为 .2/.3 等副本、字节完整保留`)
      if (Number(ar.skippedCount) > 0) parts.push(`${ar.skippedCount} 个因目录重叠或非普通文件没归档、留在原处`)
      archiveNote = `运行日志单独统计；${parts.join('，')}；本次没有删除任何日志`
    } else {
      // 全完成档也要让「复用」可见——不能只在别的分支提一句。
      const reusedPart = Number(ar.reused) > 0 ? `、复用已有副本 ${ar.reused} 个（没有重复写盘）` : ''
      archiveNote = `运行日志单独统计；历史日志已归档到新日志目录的 archive 下（${ar.archived} 个${reusedPart}），旧 cache/_logs 里的原文件保留未删`
    }
  }
  rows.push(h('div', { 'data-bl-note': '', 'data-bl-fact-logs-note': '' }, archiveNote))
  if (Z !== 0 || count > 0) {
    // 不写「另有 N 项没列出」：count 来自 skipped.length（读失败会让同一路径记两次），
    //   listCount 来自 unknownFiles.length，两者相减给不出「未列出的唯一文件数」。
    //   可勾选清单的项数上面那一行已经显示，这里不再重复。
    const tail = listCount > 0
      ? '清单中的文件默认保留，可在「彻底清空」时勾选删除。'
      : '当前没有可勾选的文件。'
    rows.push(h('div', { 'data-bl-note': '', 'data-bl-fact-note': '' },
      `此处大小按「当前占用 − 本次可删」计算。${tail}`))
  }
  return h('div', { 'data-bl-facts': '' }, ...rows)
}

// C8：面板原来不显示插件版本，报障时对不上是哪个版本的行为。
//   /status 的 data.version 是这次补的（只加字段，不改既有键）；老宿主回包没这字段时留空，
//   不编「未知版本」字样，免得把「后端没给」说成「前端坏了」。
function versionLabel(st) {
  const v = st && st.version
  return typeof v === 'string' && v.trim() ? `插件版本 ${v.trim()}` : ''
}

// 顶部「缺 N 个依赖」的口径，必须与 canDownloadRow 一致：
//   不可安装的行（没有 NVIDIA 卡时的 GPU 运行库）不算缺，否则「去安装」永远清不掉这个计数
//   —— 用户点完还是那句「缺 1 个依赖」，只能去点「不再提示」。
//   注意：凭证行**仍然计入**（它确实「没配好」），这是原有行为，这次没动它。
function missingDeps(deps) {
  return (deps || []).filter((d) => d && !d.ok && !d.na && d.installable !== false)
}

// #10（2026-10-30，P1）：轮询回包 → 下一步动作。抽成纯函数，便于真跑断言（C36）。
//   原来这段判断写在 tick 里，且无条件 `fails = 0` 之后再 `setQrState(j.state)`：
//   request() 对非 2xx 是「返回结构化错误」而不是抛异常，所以后端 500 时 j.state 是 undefined，
//   既不是 ok 也不是 expired/error，于是落到「等待中」分支每 2.5 秒再问一次——5 次兜底永远不触发，
//   界面永远「等待中」。现在认不出的状态一律算失败，攒够 5 次就停。
function pollStep(j) {
  const known = ['ok', 'expired', 'error', 'waiting', 'scanned'].includes(j && j.state)
  if (j && j.state === 'ok') return { act: 'ok', state: 'ok', why: '' }
  if (j && (j.state === 'expired' || j.state === 'error')) {
    return { act: 'stop', state: j.state, why: (j && j.why) || '' }
  }
  if (!known) return { act: 'retry', state: 'unknown', why: (j && j.why) || '后端没有返回状态' }
  return { act: 'wait', state: j.state, why: '' }
}

// #9（2026-10-30，P1）：/download 的回包是 { ok, data: { results: [{started, log} | {started:false, why}], started } }。
//   单条路径 2026-10-29 已经改成按 results 读，批量路径还在读扁平的 j.why——后端 ok:true 但目标没启动时，
//   批量会把「没启动」算成成功，报的原因还是 request() 补的「HTTP 400」，与真实原因完全无关（E4-01）。
//   两处共用这一份解读，别再各读各的。
function readDownloadResp(j) {
  const results = Array.isArray(j?.data?.results) ? j.data.results : []
  const good = results.filter((r) => r && r.started)
  const bad = results.filter((r) => r && !r.started)
  const log = good[0]?.log || j?.data?.log || ''
  const why = bad.map((r) => r.why).filter(Boolean).join('；') || j?.data?.why || j?.why || ''
  // results 为空（老宿主 / 只回 started 的形状）时退回整体 ok 判，别把成功退化成「启动失败」
  const allStarted = results.length ? good.length === results.length : !!(j?.ok || log)
  return { results, good, bad, log, why, allStarted }
}

MODULE_LOADER.load({
  id: 'dsh-bili-watch',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    // 包名 = 插件详情页挂点的 key：生产与发布树同名 dsh-bili-watch
    const PKG = 'dsh-bili-watch'
    const API = '/api/bili-watch'
    // D40（2026-10-29）：原来两行就是 `(await fetch(...)).json()`，两个坑一起踩：
    //   ① 不看 res.ok —— 后端 500 时宿主回的是 HTML 错误页，`.json()` 抛 SyntaxError，
    //      面板把 `Unexpected token '<', "<!DOCTYPE "... is not valid JSON` 原样弹给用户；
    //   ② 没有超时 —— 后端卡住（比如 /cache/pick 弹着系统对话框）面板就一直转圈，永远不返回。
    //   现在统一走 request()：10 秒超时 + 非 2xx 判据 + 非 JSON 兜底。
    const REQ_TIMEOUT_MS = 10000
    const reqTimeout = (ms) => {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), ms)
      return { signal: ctrl.signal, done: () => clearTimeout(t) }
    }
    const request = async (p, init = {}) => {
      const guard = reqTimeout(REQ_TIMEOUT_MS)
      let r
      try {
        r = await fetch(API + p, { credentials: 'same-origin', signal: guard.signal, ...init })
      } catch (e) {
        // AbortError 在浏览器里名字可能被包装，两种都判；文案给人看，不给英文异常名
        const aborted = e?.name === 'AbortError' || /abort/i.test(String(e?.message || ''))
        throw new Error(aborted ? `请求超时（${REQ_TIMEOUT_MS / 1000} 秒无响应）：${p}` : `连不上插件服务（${p}）：${String(e?.message || e)}`)
      } finally {
        guard.done()
      }
      // 先取文本再自己 parse：非 JSON 的响应体（HTML 错误页 / 空体）只会落到下面那条分支，
      //   不会像以前那样把 SyntaxError 弹给用户。
      const text = await r.text()
      let data = null
      try { data = text ? JSON.parse(text) : null } catch { data = null }
      if (!r.ok) {
        // 非 JSON 的 4xx/5xx（宿主 HTML 错误页、反代 502 页）：没有 why 可透传，
        //   至少把状态码与「这不是 JSON」说清楚，别再把 SyntaxError 弹给用户。
        if (data === null) {
          return { ok: false, why: `服务端返回了非 JSON 内容（HTTP ${r.status}${r.statusText ? ' ' + r.statusText : ''}）` }
        }
        // 后端的结构化错误（{ok:false, why}）要原样交给调用方，但把状态码补进 why：
        //   否则「清理规则保存失败」这种话看不出是 500 还是 403。
        const body = typeof data === 'object' && !Array.isArray(data) ? data : { ok: false }
        if (!('ok' in body)) body.ok = false
        const code = `HTTP ${r.status}`
        body.why = body.why ? `${code}：${body.why}` : code
        return body
      }
      if (data === null) throw new Error(`服务端返回了非 JSON 内容（HTTP ${r.status}）`)
      return data
    }
    const jget = (p) => request(p)
    // 2026-11-06 面板首屏：syncSettings / ActivationGuide / OverlayBanner 要的是同一份 /status data，
    //   各自 jget 一次 = 首屏 4 个并发请求（再加 Panel.load 就是 4 个里的第 4 个）。
    //   共享同一个 promise，三处只发 1 个请求。
    // 硬边界：Panel.load(fresh) 不在这里。它要能带 ?fresh=1 单独穿透 GPU 5 分钟缓存与
    //   import 30 秒缓存；合并进来会把「点刷新」放大成三处一起强制重探。
    // 失败语义：共享 promise 在**创建处**就 catch 成确定值 null（比在取用处 catch 更严：
    //   即使某个组件没挂载、没人取用，也不会留一个没人接的 rejection）；
    //   三处取用仍判 !j 且各自保留 .catch，一处失败不影响另外两处。
    // 2026-11-07：失败**不缓存**。面板打开那一刻服务端恰好不可用（重启中 / 路由未注册 /
    //   HTTP 500），永久缓存 null 会让三个首屏组件整段会话都拿不到状态：设置页不注册 tab、
    //   引导卡在 seen=false 时常驻。做法是「一轮渲染内在飞仍共享，失败落地后清掉记录」，
    //   等价于「只缓存成功」但不会因为去掉在飞复用而让一轮渲染发三次请求。成功后固定，
    //   因此不需要节流；判自身避免旧一轮的失败结果清掉新一轮已在飞的 promise。
    let statusOncePromise = null
    const statusOnce = () => {
      if (statusOncePromise) return statusOncePromise
      const p = jget('/status').catch(() => null)
      statusOncePromise = p
      // p 已 catch 成确定值，这里的 then 不会 reject；只有成功（j.ok === true）才留住 p
      p.then((j) => {
        if ((!j || j.ok !== true) && statusOncePromise === p) statusOncePromise = null
      })
      return p
    }
    const jpost = (p, body) =>
      request(p, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })

    const CSS = `
[data-bl-page]{display:flex;flex-direction:column;gap:12px;padding:4px 2px 10px;max-width:720px;font-size:13px;}
[data-bl-head]{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;}
[data-bl-title]{font-size:14px;font-weight:600;}
[data-bl-sub]{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a9099);}
[data-bl-sec]{display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.18));padding-top:10px;}
[data-bl-sec-title]{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b7280);}
[data-bl-row]{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-height:28px;}
[data-bl-dot]{width:8px;height:8px;border-radius:50%;flex:none;}
[data-bl-dot="ok"]{background:#3c9a5f;}
[data-bl-dot="bad"]{background:#d9534f;}
/* issue #10 问题 1（2026-11-03）：没卡的机器上 GPU 运行库这行是「不适用」，不是「坏」。
   灰点 + 灰字，既不算缺依赖，也不给下载按钮。 */
[data-bl-dot="na"]{background:#9aa0a6;}
[data-bl-dot="na"]~[data-bl-detail]{opacity:.7;}
[data-bl-name]{min-width:150px;flex:none;}
[data-bl-detail]{flex:1;min-width:140px;color:var(--dsw-alias-label-tertiary,#8a9099);font-size:12px;word-break:break-all;}
[data-bl-size]{flex:none;color:var(--dsw-alias-label-tertiary,#8a9099);font-size:12px;min-width:64px;text-align:right;}
[data-bl-overlay-icon]{font-size:14px;line-height:1;color:#d97706}
[data-bl-overlay-text]{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;overflow:hidden}[data-bl-overlay-line]{display:flex;align-items:baseline;gap:8px;overflow:hidden}[data-bl-overlay-hint]{font-size:11.5px;color:#a16207;opacity:.92;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
[data-bl-overlay-text b]{font-weight:600;white-space:nowrap}
[data-bl-overlay-sub]{color:#9a6a1e;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
[data-bl-overlay-actions]{display:flex;gap:8px;align-items:center;flex-shrink:0}
[data-bl-btn]{font-size:12px;min-height:26px;padding:2px 10px;border-radius:6px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));background:transparent;color:inherit;flex:none;}
[data-bl-btn:disabled]{opacity:.45;cursor:default;}
[data-bl-input]{width:64px;font-size:12px;padding:2px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));background:transparent;color:inherit;}
[data-bl-note]{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8a9099);}
/* 2026-10-28：凭证行的「文件：<长路径>」原来挤在同一 flex 行里，把更新时间那一列压到几十像素、
   中文被逐字换行成竖排。让 note 在 flex 行里独占一行（flex-basis:100%），并允许长路径整词断开。
   C241：这条全局规则把「依赖行的路径 note」也一起顶到第二行，第二行只剩体积与按钮、右侧一大片空白。
   参数行那段「默认 X，范围 Y。说明」本来就该独占整行，依赖行不该——用独立标记把两者分开，
   不是把全局规则一改了之（一起变等于假修）。 */
[data-bl-row] [data-bl-note]:not([data-bl-dep-note]){flex-basis:100%;min-width:0;word-break:break-all;}
[data-bl-row] [data-bl-dep-note]{min-width:0;word-break:break-all;}
[data-bl-row] [data-bl-progress]{flex-basis:100%;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary,#5c636b);}
[data-bl-bad]{color:#d9534f;}
[data-bl-good]{color:#3c9a5f;}
[data-bl-qrbox]{display:flex;gap:16px;align-items:center;flex-wrap:wrap;}
[data-bl-qr]{flex:none;width:220px;height:220px;background:#fff;padding:6px;border-radius:8px;}
[data-bl-qr svg]{width:100%;height:100%;display:block;}
[data-bl-qrside]{display:flex;flex-direction:column;gap:10px;max-width:320px;}
[data-bl-sechead]{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
[data-bl-sechead] [data-bl-sec-title]{margin-right:auto;}
[data-bl-dlg]{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.25));border-radius:8px;padding:10px;gap:8px;}
[data-bl-dlg][data-bl-danger]{border-color:#d9534f;background:rgba(217,83,79,.06);}
[data-bl-dlg][data-bl-danger] [data-bl-sec-title]{color:#d9534f;}
[data-bl-dlgrow]{display:flex;align-items:center;gap:8px;font-size:12px;min-height:24px;}
[data-bl-dlgrow] input{accent-color:#3c9a5f;}
/* 0.4.10 面板布局（老大 23:51 设置页 + 插件页两张截图）：
   ① 窄容器里 flex-wrap 把行末按钮折到下一行最左（强制清空 / 清除凭证 / 删除）；
   ② [data-bl-head] 把说明文字、版本号、刷新按钮全挤在标题同一行；
   ③ word-break:break-all 把 Windows 长路径从单词中间折断。
   只追加收窄规则，不改上面既有字面量（C241 钉着 data-bl-dep-note 那条）。 */
[data-bl-head] [data-bl-sub]{flex-basis:100%;line-height:16px;}
[data-bl-sechead] [data-bl-sub]{flex-basis:100%;line-height:16px;}
[data-bl-row] > [data-bl-btn]:first-of-type{margin-left:auto;}
[data-bl-detail]{word-break:normal;overflow-wrap:anywhere;}
[data-bl-row] [data-bl-dep-note]{word-break:normal;overflow-wrap:anywhere;}
[data-bl-fail]{white-space:pre-line;flex-basis:100%;min-width:0;word-break:normal;overflow-wrap:anywhere;}
[data-bl-name]{min-width:120px;}
[data-bl-row] [data-bl-size]{white-space:nowrap;}
[data-bl-row] select[data-bl-input]{width:auto;min-width:110px;}
`

    const fmtBytes = (b) => {
      const n = Number(b) || 0
      if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB'
      if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB'
      return (n / 1024).toFixed(1) + ' KB'
    }
    // C206：清理回显的容量统一恒用 MB，与 CLI 的
    //   「已清理 …（N 个文件 / X.X MB）」同一口径。下载进度与依赖体积仍走 fmtBytes。
    const fmtCleanMB = (b) => ((Number(b) || 0) / 1048576).toFixed(1) + ' MB'
    // 进度只有三种说法，一种都不许糊成「0%」：
    //   ① 有 .part、分母是估算 → 「已下载 X（总量约 Y，估算）」
    //   ② 有 .part、没有估算值 → 「已下载 X（总量未知）」
    //   ③ 没有 .part / 没有进程在写 → 「无法测量」
    //   为什么不在后端算百分比：ESTIMATES 是「约 94 MB」这种字符串，真百分比是编出来的；
    //   而且 0.4.5 那个 model ok=True 假绿、-DryRun 会真删都是同一族——数字看着正常、实际是错的。
    const progressText = (dl, estimate) => {
      if (!dl) return ''
      const who = dl.label ? dl.label + '：' : ''
      if (dl.basis !== 'live' || !Number.isFinite(dl.bytes)) {
        return `进行中 ${who}无法测量进度（${dl.why || '拿不到 .part 文件'}）`
      }
      const got = fmtBytes(dl.bytes)
      const est = typeof estimate === 'string' ? estimate.trim() : ''
      return est ? `进行中 ${who}已下载 ${got}（总量${est}，估算）` : `进行中 ${who}已下载 ${got}（总量未知）`
    }

    // ORIGIN：面板自己的地址。**不写死 127.0.0.1:3080** —— 用户改过端口时写死的地址会指向错的地方。
    const ORIGIN = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : ''

    // COPY_DEPS：与 tools/fixtures/copy-texts.md 里的代码块逐字节一致（verify 有断言盯着）。
    //   String.raw 是必须的——正文里有 .venv-asr\Scripts\python.exe，普通模板字符串会把 \S 吃掉。
    const COPY_DEPS = String.raw`这段话不是使用者本人写的，也不是他核实过的结论。它是 bili-watch 插件的作者放在面板上的一份排查说明，使用者从面板点「复制」得到它，作者并不清楚这次具体坏在哪一层。请把它当成地图，不要当成结论。

这段说明是按「依赖装不上」这类情况写的。作者不知道使用者这次实际遇到的是不是这一类。先看使用者已经描述的现象，直接沿用他说的，不要重新问一遍；只有他没说清的部分，才追问他实际看到什么、卡在哪一步，不要按下面的分层替他倒推症状。

请只做查看，不要修改任何文件，也不要改配置、删文件、装东西、重启进程。要动的地方先列出来问。

这件事通常坏在这几层（只是可能的位置，没有先后顺序，也没有哪一层更常见）：

- 文件根本没下下来：依赖目录可能不存在，或下载日志两个文件都不在。DSH 主目录看环境变量 DSH_HOME，没有就用 Windows 的 %USERPROFILE%\.dsh 或 macOS/Linux 的 ~/.dsh，不要写死盘符。依赖目录默认在 <DSH 主目录>/bili-watch/deps/；两个日志是 download.log（宿主侧事件）和 download.out.log（安装脚本逐行输出），都在这个目录下。哪个文件不在就明说不在，不要写成「日志为空」，也不要顺手猜原因。

- 下载卡着：这一层看跨进程下载锁。锁状态在状态接口的 data.lock 里（接口地址 {{ORIGIN}}/api/bili-watch/status，面板地址用浏览器地址栏那个，端口可能被改过，不要假设默认）；也可以用一个只读命令拿锁文件的绝对路径：node scripts/fetch-deps.mjs lockcheck --dry-run，它只在标准输出打锁路径、在标准错误打 deps 目录来源，不下载、不建目录、不抢锁，后面凡涉及锁路径都用它，不要自己拼。锁只按三种说法报：值为 null = 面板没读到活锁，但磁盘上仍可能有残留锁文件，不要据此说「没有锁」；有值且 pid 是数字 = 有一个安装进程在跑，原样列出 pid、target、startedAt；锁文件在但 pid 读不出来 = 按「锁体读不出占用方」报，不要说成没锁。startedAt 是数字时，距现在超过 6 小时就判过期（pid 即使还在也算过期）；只有锁体缺 startedAt 或 startedAt 为 0 的老锁没有过期时间，pid 活着就一直算占用，这是唯一真无限期的情况。要判「有锁但 pid 查不到」，按锁文件路径读锁体并用系统命令查 pid，不要凭面板一行字下结论。

- 下下来了但跑不起来：文件在、大小异常，或解释器/二进制版本不对。查依赖状态时读状态接口的 data.deps，它有七行——六项运行依赖（id 是 ffmpeg / ytdlp / asr / ocr / model / cuda）加一行 B 站登录凭证（id 是 credential），每行有 ok、detail、path。cuda 那行的 path 不是路径，是一个库文件名（Windows 下是 cublas64_12.dll，macOS/Linux 下是 libcublas.so.12），别按路径去它的父目录里找东西。credential 那行的 detail 有四种形态：没有本地凭证、凭证残缺、凭证读取失败、凭证四字段齐全（只记上次更新时间）。这里要分清本地和远端：本地检查只能确认凭据文件存在、四个字段齐、读取没出错；它证明不了这次登录在 B 站那边是否仍然有效。四字段齐全的凭证不管多久没更新都算本地可用，更新的天数只出现在说明文字里，不参与本地判断；不要把「凭证过期要重新扫码」当成结论写出来。真要确认这次登录状态，可以由使用者自己点面板上的「检查登录状态」按钮（这会真发一次请求）；即使点了，受限响应（风控）或网络失败时仍可能给出「暂时无法确认」，这时既不要推导成「已失效」，也不要推导成「仍有效」。

- 模型快照不完整：看依赖目录（或插件安装目录）下的 .hf-home，按 snapshots/<sha>/ 判。快照完整 = model.bin、config.json、tokenizer.json 三个文件齐，且 model.bin 不小于 4 亿字节；三个齐但体积不足、或缺文件 = 有一半；目录不在、或 hub 下没有 models-- 开头的目录 = 没有。读不出来就写读不出来和错误码，不要当成没有。缺或不足时重跑命令是 fetch-deps model --force，但不要自己跑，列出来问。

上面这些只是可能的位置，不一定覆盖这次的情况。你需要自己看实际现象判断，不要把这段文字复述一遍当结论；对不上就照实说没查到，别硬套。

查完先说三件事，不用整理成报告：卡在哪一环；你现在能确认什么、还有什么是猜的；下一步建议怎么办（要改的直接列出来，别自己动手）。

如果看下来像是插件自己的毛病，可以建议使用者整理成 issue 提给作者；要不要提、提什么，由使用者定。
不要修改任何文件。
`

    // COPY_ASR：与 tools/fixtures/copy-texts.md 里的代码块逐字节一致（verify 有断言盯着）。
    //   String.raw 是必须的——正文里有 .venv-asr\Scripts\python.exe，普通模板字符串会把 \S 吃掉。
    const COPY_ASR = String.raw`这段话不是使用者本人写的，也不是他核实过的结论。它是 bili-watch 插件的作者放在面板上的一份排查说明，使用者从面板点「复制」得到它，作者并不清楚这次具体坏在哪一层。请把它当成地图，不要当成结论。

这段说明是按「转写或画面文字识别失败」这类情况写的。作者不知道使用者这次实际遇到的是不是这一类。先看使用者已经描述的现象，直接沿用他说的，不要重新问一遍；只有他没说清的部分，才追问他实际看到什么、卡在哪一步，不要按下面的分层替他倒推症状。

请只做查看，不要修改任何文件，也不要改配置、删文件、装东西、重跑长时间的任务、重启进程。要动的地方先列出来问。

这件事通常坏在这几层（只是可能的位置，没有先后顺序，也没有哪一层更常见）：

- Python 环境没装好：转写与 OCR 各用一个独立的 Python。Windows 上是 .venv-asr\Scripts\python.exe 和 .venv-ocr\Scripts\python.exe，macOS/Linux 上是 .venv-asr/bin/python 和 .venv-ocr/bin/python。这些文件在不在、能不能跑，是这一层要看的；找不到解释器就明说不存在，不要跳过。DSH 主目录看环境变量 DSH_HOME，没有就用 Windows 的 %USERPROFILE%\.dsh 或 macOS/Linux 的 ~/.dsh；依赖目录默认在 <DSH 主目录>/bili-watch/deps/。状态接口 {{ORIGIN}}/api/bili-watch/status 返回的 deps[].path 是宿主面板当前配置下实际会用的目录（面板地址用浏览器地址栏那个，端口可能被改过）；独立命令行工具可能在另一套环境里运行，用的目录未必和面板这一行相同，不要把两者当成同一个。

- 模型没下全：看依赖目录（或插件安装目录）下的 .hf-home，按 snapshots/<sha>/ 判。快照完整 = model.bin、config.json、tokenizer.json 三个文件齐，且 model.bin 不小于 4 亿字节；三个齐但体积不足、或缺文件 = 有一半；目录不在、或 hub 下没有 models-- 开头的目录 = 没有。读不出来就写读不出来和错误码，不要当成没有。缺或不足时重跑命令是 fetch-deps model --force，但不要自己跑，列出来问。

- 环境都在但跑不动：看内存够不够、GPU 探测的结果、有没有超时、上次失败留下的原因。这些记录先在自己这边看，只有与这次故障相符的那一条才需要写进对话；写的时候只给必要字段（命令名、退出状态、错误类别、一小段错误文本），不要把整行参数、别的视频的记录、无关的视频编号一起带进来。
  · 上一次转写的记录：<DSH 主目录>/bili-watch/logs/runs.jsonl 的最后 10 行（0.4.18 起日志从 cache/_logs 搬到 bili-watch/logs/；旧的 cache/_logs 目录会在自动升级后保留原字节作历史副本，不是没迁完）。本地看，只挑与这次故障相符的那一条，说清读到了什么，不要整行贴出来。
  · 失败原因：<DSH 主目录>/bili-watch/cache/ 下各视频目录里的 last-error.json，一个视频目录一份。本地看它、说结论就行，不必贴整份；没找到就说没找到，不要编。
  · last-error.json 里若写「另一个进程正在转写（锁被占用）」，那是转写互斥锁，不是依赖安装锁，两者不是一回事，说清读到的内容和时间，不要当成依赖没装好。
  · OCR 单次上限 600 秒、默认抽 500 张。记录里若有超时（TIMEOUT / 命令超时 / 整条命令超过 N 分钟），不要只写「超时」两个字；心跳行带「上限 600s · 共 N 张待识别」，进度读得到就写清已下多少张、上限 600s，并给一条可执行的降档建议：把 maxFrames 降到 500 以下重试，读不到就写读不到，不要猜张数。

上面这些只是可能的位置，不一定覆盖这次的情况。你需要自己看实际现象判断，不要把这段文字复述一遍当结论；对不上就照实说没查到，别硬套。

查完先说三件事，不用整理成报告：卡在哪一环；你现在能确认什么、还有什么是猜的；下一步建议怎么办（要改的直接列出来，别自己动手）。

如果看下来像是插件自己的毛病，可以建议使用者整理成 issue 提给作者；要不要提、提什么，由使用者定。
不要修改任何文件。
`

    // COPY_PANEL：与 tools/fixtures/copy-texts.md 里的代码块逐字节一致（verify 有断言盯着）。
    //   String.raw 是必须的——正文里有 .venv-asr\Scripts\python.exe，普通模板字符串会把 \S 吃掉。
    const COPY_PANEL = String.raw`这段话不是使用者本人写的，也不是他核实过的结论。它是 bili-watch 插件的作者放在面板上的一份排查说明，使用者从面板点「复制」得到它，作者并不清楚这次具体坏在哪一层。请把它当成地图，不要当成结论。

这段说明是按「面板打不开或点了没反应」这类情况写的。作者不知道使用者这次实际遇到的是不是这一类。先看使用者已经描述的现象，直接沿用他说的，不要重新问一遍；只有他没说清的部分，才追问他实际看到什么、卡在哪一步，不要按下面的分层替他倒推症状。

请只做查看，不要修改任何文件，也不要改配置、删文件、重启宿主、装东西。要动的地方先列出来问。

这件事通常坏在这几层（只是可能的位置，没有先后顺序，也没有哪一层更常见）：

- 宿主没起：看 DSH 宿主进程是否在运行（Windows 用任务管理器或 Get-Process 找 dsh，macOS/Linux 用 ps aux | grep -i dsh），以及它占多少内存。面板地址用浏览器地址栏里那个，记作 {{ORIGIN}}，端口可能被改过，不要假设默认端口。

- 插件没加载：看 DSH 的插件列表里 dsh-bili-watch 是否显示为启用。如果面板已经渲染出来且有「运行依赖」区，把那七行的名字与状态原样贴出来（其中一行是 B 站登录凭证，它在面板上和别的不太一样）。model 行是红的时候，按 .hf-home 下 snapshots/<sha>/ 判模型快照完整不完整：model.bin、config.json、tokenizer.json 三个文件齐且 model.bin 不小于 4 亿字节才算完整；缺文件或体积不足报「有一半：缺什么或只有 X MB」，目录不在报「没有」。

- 接口报错：看状态接口 {{ORIGIN}}/api/bili-watch/status 的 HTTP 状态码、响应头 content-type 和返回内容。这些先在自己这边看，不要贴整份响应体；只把与这次故障相符的部分写成对话内容，只给必要字段——阶段、状态码、错误类别，加一小段经检查的短摘录（比如某一行报错原文，不超过一两句）。不要把完整请求 URL 里的查询参数贴出来，也不要贴任何看起来像凭据的字符串。浏览器这一侧能操作就看 Console 里以 [dsh-bili-watch] 开头的行和其它红色报错，以及 Network 里 /api/bili-watch/ 开头的请求（方法、状态码、耗时）；同样只挑与这次故障相符的几条，做不了就说明做不了，不要猜。同一返回里的 data.lock 按三种形态说清：值为 null = 面板没读到活锁，磁盘上仍可能有残留锁文件；有值 = 列出 pid、target、startedAt，startedAt 距现在超过 6 小时按过期算（pid 即使还在），缺 startedAt 或为 0 的老锁没有过期时间，pid 活着就一直算占用。

- 渲染坏了：看面板是不是根本没渲染出来（页面一片空白，或出现「需要 DSH ≥ …」这类提示），还是渲染出来了但按钮没反应。面板页面上有直接能看到的报错（比如一行红字），把那行原文贴出来就够了，不用去磁盘上搜日志。

「面板一直显示下载中」且锁有值时，用一个只读命令拿锁文件绝对路径：node scripts/fetch-deps.mjs lockcheck --dry-run，它只在标准输出打锁路径、在标准错误打 deps 目录来源，不下载、不建目录、不抢锁。读那个 JSON 取 pid，用系统命令查它是否还在（Windows: Get-Process -Id <pid>；macOS/Linux: ps -p <pid>）。pid 查不到 = 残留锁，写清「锁文件在、pid 不在、删掉后可重试」，不要自己删。

上面这些只是可能的位置，不一定覆盖这次的情况。你需要自己看实际现象判断，不要把这段文字复述一遍当结论；对不上就照实说没查到，别硬套。

查完先说三件事，不用整理成报告：卡在哪一环；你现在能确认什么、还有什么是猜的；下一步建议怎么办（要改的直接列出来，别自己动手）。

如果看下来像是插件自己的毛病，可以建议使用者整理成 issue 提给作者；要不要提、提什么，由使用者定。
不要修改任何文件。
`
    // 一键复制：把一段**纯文本**写进剪贴板。做法抄 dsh-memory-shield：
    //   navigator.clipboard 不可用时要说「复制失败」，不能静默。
    //   根节点用 span + inline-flex —— 用 div 会把 sechead 的 flex 行撑开。
    function CopyButton({ text, label }) {
      const [status, setStatus] = React.useState('idle') // idle | ok | fail
      const timerRef = React.useRef(null)
      React.useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current)
      }, [])
      const onClick = async () => {
        try {
          if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
            throw new Error('当前环境不支持 navigator.clipboard.writeText')
          }
          await navigator.clipboard.writeText(text)
          setStatus('ok')
        } catch (e) {
          console.warn('[dsh-bili-watch] 复制失败：' + (e && e.message ? e.message : e))
          setStatus('fail')
        }
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => setStatus('idle'), 2000)
      }
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
        h('button', { 'data-bl-btn': '', onClick }, label),
        status === 'ok' ? h('span', { 'data-bl-good': '' }, '已复制') : null,
        status === 'fail' ? h('span', { 'data-bl-bad': '' }, '复制失败') : null)
    }

    function DepRow({ d, busy, locked, onDownload, onDelete, progress, loginCheck, checking, onCheckLogin }) {
      const canDownload = canDownloadRow(d)
      // issue #10 问题 1：na = 这台机器上不适用（目前只有「没有 NVIDIA 卡时的 GPU 运行库」）。
      //   它是灰的，不是红的；也不挂 data-bl-bad（那会让它看起来像故障）。
      const dot = d.na ? 'na' : (d.ok ? 'ok' : 'bad')
      return h('div', { 'data-bl-row': '' },
        h('span', { 'data-bl-dot': dot }),
        h('span', { 'data-bl-name': '' }, d.name),
        depPathNote(d) ? h('span', { 'data-bl-note': '', 'data-bl-dep-note': '' }, depPathNote(d)) : null,
        h('span', { 'data-bl-detail': '' }, (d.ok || d.na) ? humanizeDetail(d.detail) : h('span', { 'data-bl-bad': '' }, d.detail)),
        // 0.4.15 T3：下载失败的 outLog 末几行（后端 /status 的 deps[].fail），原样透出，不另写措辞。
        d.fail && !d.ok
          ? h('div', { 'data-bl-fail': '', 'data-bl-fail-id': d.id, 'data-bl-note': '' }, failRecordText(d.fail))
          : null,
        d.id === 'credential' ? null : h('span', { 'data-bl-size': '' }, d.na ? '—' : (d.ok ? fmtBytes(d.size) : d.estimate)),
        d.id === 'credential'
          ? h('button', { 'data-bl-btn': '', onClick: () => onDownload('login') }, d.ok ? '重新扫码' : '去扫码登录')
          : canDownload
            ? h('button', {
              'data-bl-btn': '',
              disabled: busy || locked,
              title: locked && !busy ? '已有下载在跑，等它结束再点' : undefined,
              onClick: () => onDownload(d.id),
            }, busy ? '下载中…' : '一键下载')
            : null,
        // 0.4.21：凭证行「检查登录状态」——与重新扫码/清除并列。
        //   窄容器三个按钮会折行，但凭证行是低频操作区，折行可接受；不用下拉，
        //   下拉要多一次点击且把结果藏起来。checking 时禁用防重入，结束/失败都能再点。
        d.id === 'credential'
          ? h('button', {
            'data-bl-btn': '', 'data-bl-login-check-btn': '',
            disabled: !!checking,
            onClick: () => onCheckLogin && onCheckLogin(),
          }, checking ? '检查中…' : '检查登录状态')
          : null,
        d.id === 'credential'
          ? h('button', { 'data-bl-btn': '', disabled: !d.ok, onClick: () => onDelete(d.id) }, '清除凭证')
          : d.removable
            ? h('button', { 'data-bl-btn': '', onClick: () => onDelete(d.id) }, '删除')
            : h('button', { 'data-bl-btn': '', disabled: true, title: d.removableWhy || '不在插件目录内' }, '删除'),
        // 检查结果：三态分别呈现，仅「明确未登录(expired)」引导重新扫码；
        //   ok/unknown 只陈述事实，不引导重扫：只有明确未登录（expired）才提示重新扫码，
        //   暂时无法确认时重扫既解决不了问题，还会误导用户以为凭证失效。
        d.id === 'credential' && loginCheck
          ? h('div', { 'data-bl-login-check': '', 'data-bl-login-state': loginCheck.state, 'data-bl-note': '' },
            loginCheck.state === 'expired'
              ? h('span', { 'data-bl-bad': '' }, `✗ ${loginCheck.why}；请重新扫码登录`)
              : loginCheck.state === 'ok'
                ? h('span', { 'data-bl-good': '' }, `✓ ${loginCheck.why}`)
                : h('span', {}, `? ${loginCheck.why}`))
          : null,
        progress ? h('span', { 'data-bl-progress': '' }, progressText(progress, d.estimate)) : null,
      )
    }

    // 参数分层（2026-10-28 阶段B）：一项 = 输入框 + 默认值提示 + 范围 + 一句话后果 + 恢复默认。
    // 只写 h()，不引新依赖；保存/恢复都由外面传进来的回调走 /config。
    // 高级设置放开：这 8 项原来是代码里的硬编码，现在都能在面板里调。
    // 元数据跟后端 TUNING_DEFS 一一对应（键名、默认值、上下界都从 /status 的 tuningDefaults/tuningRanges 取，
    // 这里只放文案），加项时后端 TUNING_DEFS 与这张表各加一行即可。
    const ADV_TUNING = [
      { key: 'asrMemMB', label: '转写内存门槛', unit: 'MB', def: '1536', hint: '该值用于控制本地转写的内存门槛。可用内存低于此值时跳过转写、降级至字幕或抽帧；增大后更早放弃转写，减小后内存紧张时仍强制执行可能崩溃。默认 1536 MB。' },
      { key: 'lockTtlMin', label: '残留锁过期', unit: '分钟', def: '30', hint: '该值用于控制残留锁的过期时长。进程异常退出后锁文件超过此时长视为过期，新任务可接管；缩短后运行中的长转写可能被误判过期，延长后残留锁阻塞更久。默认 30 分钟。' },
      { key: 'unitLimit', label: '单条内容上限', unit: '字', def: '5000', hint: '该值用于控制单条评论或弹幕的截断阈值。超出时截断并标注省略字数；增大后内容更完整但占用更多上下文，减小后省上下文但长评论截断更短。默认 5000 字。' },
      { key: 'textLimit', label: '文本层默认字数', unit: '字', def: '6000', hint: '该值统计文本层渲染后的正文字数，不含宿主外层的来源标记与尾行。正文超过它就先按「超长文本摘要字数」给开头摘要与落盘路径。这是本层默认阈值，不等于首轮一定能看到这么多字正文（实际可见量受渲染与包装影响）；被截断时按尾行的全文路径读回可拿到完整正文。增大后对话内正文更长但占用更多上下文，减小后更早落盘。默认 6000 字。' },
      { key: 'toolTextCap', label: '工具层总字数', unit: '字', def: '6000', hint: '该值统计工具层返回的总字数，含正文＋外层来源标记＋尾行。与文本层阈值同值时，上限附近第二层会先截断，这是正常行为、不是配置错了；被截断时尾行给全文落盘路径，按路径读回能拿到完整正文。这是默认阈值，不等于首轮一定能看到 6000 字正文（实际可见量受渲染与包装影响）。增大后每次返回更长、占用更多上下文，减小后更早落盘。默认 6000 字。' },
      { key: 'toolHead', label: '工具层默认头部', unit: '字', def: '2000', hint: '该值统计工具层默认返回的正文头部字数，与尾行一起计入工具层总字数，超出部分写入落盘文件；被截断时按尾行路径读回可拿到完整正文。增大后对话内暴露更多开头内容，减小后更早切换至落盘路径。默认 2000 字。' },
      { key: 'dmBucketSec', label: '弹幕分桶宽度', unit: '秒', def: '30', hint: '该值用于控制弹幕热区的分桶时长。增大后热区粒度更粗、覆盖更长时段；减小后定位更精确但可能分散。默认 30 秒。' },
      { key: 'dmTop', label: '弹幕热区条数', unit: '桶', def: '5', hint: '该值用于控制弹幕热区输出的桶数。增大后列出更多时段但输出更长；减小后仅保留最突出时段。默认 5 桶。' },
      { key: 'downloadMaxMB', label: '单文件下载上限', unit: 'MB', def: '512', hint: '该值用于控制单个媒体文件的下载体积上限。超出时下载中止，需增大后重试；增大后允许更大文件但增加磁盘与带宽占用，减小后拒绝大文件。默认 512 MB。' },
      { key: 'subRateMin10', label: '字幕语速下限 ×10', unit: '（20=2.0 字/秒）', def: '20', hint: '该值用于控制字幕语速下限（×10，即 2.0 字/秒），低于此值判定为「字幕可疑」。减小后慢口播更不易误判但可能漏检诱饵，增大后慢口播更易误判。默认 2.0 字/秒。' },
      { key: 'subRateMax10', label: '字幕语速上限 ×10', unit: '（85=8.5 字/秒）', def: '85', hint: '该值用于控制字幕语速上限（×10，即 8.5 字/秒），高于此值判定为「字幕可疑」。增大后快语速更不易误判但可能漏检，减小后快语速更易误判。默认 8.5 字/秒。' },
      { key: 'textBrief', label: '超长文本摘要字数', unit: '字', def: '2000', hint: '该值用于控制超长文本的摘要长度。正文超过「文本层默认字数」（默认 6000）时，对话内仅返回开头这么多字（默认 2000，短于正文上限），全文落盘；增大后摘要更完整但增加上下文占用，减小后摘要更短。默认 2000 字。' },
    ]
    function TuneRow({ label, value, unit, onChange, onSave, onRestore, def, range, hint }) {
      return h('div', { 'data-bl-row': '' },
        h('span', { 'data-bl-name': '' }, label),
        h('span', { 'data-bl-detail': '' },
          h('input', { 'data-bl-input': '', value, onChange: (e) => onChange(e.target.value), inputMode: 'numeric' }),
          unit ? h('span', {}, ' ' + unit) : null,
          h('span', { 'data-bl-note': '' }, `默认 ${def}，范围 ${range}。${hint}`)),
        h('button', { 'data-bl-btn': '', onClick: onSave }, '保存'),
        h('button', { 'data-bl-btn': '', onClick: onRestore }, '恢复默认'))
    }

    function Panel() {
      const [st, setSt] = React.useState(null)
      const [err, setErr] = React.useState('')
      const [saveErr, setSaveErr] = React.useState('')
      const [msg, setMsg] = React.useState('')
      const [busy, setBusy] = React.useState('')
      // 2026-11-04：手点刷新的进行态。它只服务「点了有没有反应」——8 秒轮询不碰它，
      //   否则轮询会把标签反复在「正在刷新」和「刷新」之间闪。
      const [refreshing, setRefreshing] = React.useState(false)
      const [days, setDays] = React.useState('7')
      const [maxMb, setMaxMb] = React.useState('2048')
      // 0.4.8 A1：自动清理开关。默认 true 与老配置一致（后端 j?.autoClean !== false）。
      const [autoClean, setAutoClean] = React.useState(true)
      // 0.4.10 第 3/4 项：两个已存在于配置文件、但面板没有入口的键。
      const [deleteMode, setDeleteMode] = React.useState('permanent')
      const [defaultOut, setDefaultOut] = React.useState('')
      // 参数分层：转写闸门在面板按分钟编辑，deps-config 里存的是秒（asrMaxSec）
      const [asrMin, setAsrMin] = React.useState('30')
      // ASR 推理设备。面板上是「转写时用 GPU」一个开关（开=auto / 关=cpu），
      //   后端存的是枚举字符串，不是布尔——所以这里单独一个 state，不走 TuneRow 的数值通道。
      const [asrDev, setAsrDev] = React.useState('auto')
      const [frames, setFrames] = React.useState('500')
      const [asrTmo, setAsrTmo] = React.useState('900')
      const [ffTmo, setFfTmo] = React.useState('300')
      const [cmdTmo, setCmdTmo] = React.useState('180')
      const [advOpen, setAdvOpen] = React.useState(false)
      // 高级设置那 8 项统一放在一个对象里，避免再加 8 个 useState
      const [advVals, setAdvVals] = React.useState({})
      const [tuneMeta, setTuneMeta] = React.useState(null)
      const [qr, setQr] = React.useState(null)
      const [qrState, setQrState] = React.useState('')
      const [dlg, setDlg] = React.useState(null) // 'download' | 'clean' | 'clearAll'
      const [picked, setPicked] = React.useState([])
      // C236b：两步确认的预览数据。只在点按钮那一下向 /cache/preview 要，绝不进 8 秒轮询。
      const [allPreview, setAllPreview] = React.useState(null)
      // 0.4.11 三数：占用 X / 本次可删 Y / 认不出 Z。只在挂载与清理动作后取一次，
      //   绝不放进 load()（那是 8 秒轮询）。Z 可见时「16 MB / 0 项」这类 P0 第一眼就能看出。
      const [cacheFacts, setCacheFacts] = React.useState(null)
      // 第三件（0.4.11）：第二类「明确可疑」文件的勾选通道。unknownFiles 来自预览的
      //   breakdown.unknownFiles（相对缓存根路径 + 字节数）；includeUnknown 是用户在确认框
      //   勾选后一次性显式授权——不是按扩展名判定归属，是用户自己点头的那一下。
      const [includeUnknown, setIncludeUnknown] = React.useState(false)
      const [unknownFiles, setUnknownFiles] = React.useState([])
      // N-F2（2026-11-25）：确认时记下预览返回的稳定标识清单，二次 clear 带上它——
      //   服务端执行前逐个核对，确认之后新增/被换掉的文件不删（同数量同字节替换也认得出）。
      const [confirmedTokens, setConfirmedTokens] = React.useState([])
      // BLK-03（2026-10-28）：8 秒轮询原来无条件把输入框重置成服务端值，用户改完天数还没点保存
      //   就被改回 7。用 ref 记「用户动过输入框」，轮询见到就跳过覆盖，保存成功后复位。
      const dirtyRef = React.useRef(false)
      const markDirty = () => { dirtyRef.current = true }

      // 0.4.21：凭证行「检查登录状态」的本地状态机。
      //   loginCheck = {state:'ok'|'expired'|'unknown', why} 是最近一次结果；checking 是进行态。
      //   三个 ref 各自管一件事：busy 防重入（同一次只发一个请求）、req 作废在途（凭证变更/重扫时）、
      //   credFp 记发起检查时的凭证指纹（返回时若凭证已换就不覆盖新状态）。
      //   关键纪律：这三个状态只由按钮 onClick 驱动，绝不进 load()（8 秒轮询 / 打开 / 刷新 / status 只读）。
      const [loginCheck, setLoginCheck] = React.useState(null)
      const [checking, setChecking] = React.useState(false)
      const loginBusyRef = React.useRef(false)
      const loginReqRef = React.useRef(0)
      const credFpRef = React.useRef(null)

      // fresh=true 只由手点「刷新」传（服务端据此跳过 GPU 5 分钟缓存与 import 探针 30 秒缓存）。
      //   8 秒轮询、保存后回读、删依赖后回读都不传 —— 那些路径刚改过的东西各有自己的 reset，
      //   没必要每 8 秒起两个 python 子进程。
      const load = React.useCallback(async (fresh) => {
        try {
          const j = await jget(fresh ? '/status?fresh=1' : '/status')
          if (j.ok) {
            setSt(j.data)
            setErr('')
            // 0.4.21：凭证行指纹变了（重扫 / 清除 / 换凭证）→ 作废在途检查，
            //   清掉上一次结果，避免旧凭证的在途返回覆盖新状态。load 只读 /status，不发检查请求。
            // 指纹只取稳定字段：state / updatedAt / exists / missing。
            //   不能用 deps 行的 detail——它含 ageDays，跨午夜 8 秒轮询会误判凭证变更、清掉在途结果。
            const c = j.data.credential || {}
            const fp = `${c.state || ''}|${c.updatedAt || ''}|${c.exists === true}|${(c.missing || []).join(',')}`
            if (credFpRef.current !== null && credFpRef.current !== fp) {
              loginReqRef.current += 1
              setLoginCheck(null)
              setChecking(false)
              loginBusyRef.current = false
            }
            credFpRef.current = fp
            // 参数分层：初值取 /status 的 tuning / tuningDefaults / tuningRanges
            const tv = j.data.tuning || {}
            const td = j.data.tuningDefaults || {}
            const tr = j.data.tuningRanges || {}
            setTuneMeta({ defaults: td, ranges: tr })
            if (!dirtyRef.current) {
              setDays(String(j.data.cache?.days ?? 7))
              setMaxMb(String(j.data.cache?.maxMb ?? 2048))
              // 0.4.8 A1：/status.cache 由 ...cacheCfg() 带出 autoClean，老配置没这字段 → 默认开
              setAutoClean(j.data.cache?.autoClean !== false)
              setDeleteMode(String(j.data.cache?.deleteMode || 'permanent'))
              setDefaultOut(String(j.data.cache?.defaultOut || ''))
              const sec = Number(tv.asrMaxSec ?? td.asrMaxSec ?? 1800)
              setAsrMin(String(Math.round(sec / 60)))
              setAsrDev(String(tv.asrDevice ?? td.asrDevice ?? 'auto'))
              setFrames(String(tv.maxFrames ?? td.maxFrames ?? 500))
              setAsrTmo(String(tv.asrTimeoutSec ?? td.asrTimeoutSec ?? 900))
              setFfTmo(String(tv.ffmpegTimeoutSec ?? td.ffmpegTimeoutSec ?? 300))
              setCmdTmo(String(tv.cmdTimeoutSec ?? td.cmdTimeoutSec ?? 180))
              setAdvVals(Object.fromEntries(ADV_TUNING.map((x) => [x.key, String(tv[x.key] ?? td[x.key] ?? x.def)])))
            }
          } else {
            setErr(j.why || '状态读取失败')
          }
        } catch (e) {
          setErr(String(e?.message || e))
        }
      }, [])

      // 三数随面板挂载显式取一次，不并进 load() 的 8 秒轮询。
      // 2128 续派：/cache/preview 一次请求只枚举一遍（带内容摘要），清单与三数同源。
      const refreshFacts = React.useCallback(async () => {
        try {
          const p = await jpost('/cache/preview', {})
          if (p?.data?.breakdown) setCacheFacts(p.data.breakdown)
        } catch (e) {
          setMsg('读取缓存占用失败：' + String(e?.message || e))
        }
      }, [])

      React.useEffect(() => {
        load()
        refreshFacts()
        const t = setInterval(load, 8000)
        return () => clearInterval(t)
      }, [load, refreshFacts])

      // 二维码出现后每 2.5 秒问一次扫码结果；成功就刷新依赖状态（凭证会变绿）
      React.useEffect(() => {
        if (!qr?.key) return undefined
        let stop = false
        // B-04/B-05（2026-10-29）：以前只靠 B 站自己回 86038 才停，手机端点取消后 B 站仍回 86101，
        //   用户要干等 180 秒；断网时 catch 里每 4 秒无限重试、没有上限。这里加两道硬闸：
        //   ① 从二维码生成起算 180 秒总超时，到点自己停；② 连续失败 5 次（≈20 秒）就停。
        const deadline = Date.now() + 180 * 1000
        let fails = 0
        const stopWith = (state, msg) => {
          stop = true
          setQr(null)
          setQrState(state)
          setMsg(msg)
        }
        const tick = async () => {
          if (stop) return
          if (Date.now() > deadline) {
            stopWith('expired', '二维码已过期（超过 3 分钟），请点击「重新扫码」重试。')
            return
          }
          try {
            const j = await jpost('/login/poll', { key: qr.key })
            if (stop) return
            // E4-03 / #10（2026-10-30，P1）：状态判断统一走 pollStep，认不出的状态不算「等待中」。
            const step = pollStep(j)
            if (step.act !== 'retry') fails = 0
            if (step.act === 'ok') {
              stop = true
              setQr(null)
              setQrState('ok')
              setMsg('登录成功，凭证已保存。')
              await load()
              return
            }
            if (step.act === 'stop') {
              stop = true
              setQrState(step.state)
              setMsg(step.why || (step.state === 'expired' ? '二维码已过期，请点击「重新扫码」重试。' : '轮询失败'))
              return
            }
            if (step.act === 'retry') {
              fails += 1
              if (fails >= 5) {
                stopWith('error', `登录轮询失败：${step.why}。请重新扫码。`)
                return
              }
              setTimeout(tick, 4000)
              return
            }
            setQrState(step.state)
            setTimeout(tick, 2500)
          } catch (e) {
            if (stop) return
            fails += 1
            if (fails >= 5) {
              stopWith('error', '网络中断，登录已暂停，请检查网络后重新扫码。')
              return
            }
            setTimeout(tick, 4000)
          }
        }
        const t = setTimeout(tick, 1500)
        return () => {
          stop = true
          clearTimeout(t)
        }
      }, [qr, load])

      const startLogin = async () => {
        setMsg('')
        setQr(null)
        setQrState('loading')
        try {
          const j = await jpost('/login/qr', {})
          if (j.ok) {
            setQr(j.data)
            setQrState('waiting')
          } else {
            setQrState('error')
            setMsg('生成二维码失败：' + (j.why || '未知错误'))
          }
        } catch (e) {
          setQrState('error')
          setMsg(String(e?.message || e))
        }
      }

      const download = async (target) => {
        if (target === 'login') {
          await startLogin()
          return
        }
        setBusy(target)
        setMsg('')
        try {
          const j = await jpost('/download', { target })
          const r = readDownloadResp(j)
          if (r.good.length && !r.bad.length) {
            setMsg(`已开始下载（日志 ${r.log || 'deps/download.log'}）。退出宿主会中断下载；完成后点击刷新查看状态。`)
          } else if (r.good.length && r.bad.length) {
            setMsg(`部分已开始（${r.good.length} 项）；失败 ${r.bad.length} 项：${r.why || '原因未知'}`)
          } else if (!r.results.length && (j?.ok || r.log)) {
            // 老形状 / 空 results 但整体成功：别退化成「启动失败」
            setMsg(`已开始下载（日志 ${r.log || 'deps/download.log'}）。退出宿主会中断下载；完成后点击刷新查看状态。`)
          } else {
            setMsg(r.why || '启动失败')
          }
        } catch (e) {
          setMsg(String(e?.message || e))
        } finally {
          setBusy('')
        }
      }

      // 「立即清理」= removeOwned（不带 all），删掉所有认得出归属的缓存条目，
      //   含未过期的、不看 days/maxMb 阈值。规则本身由输入框失焦自动保存，这个按钮不再写配置。
      const doCleanNow = async () => {
        try {
          const j = await jpost('/cache/clear', {})
          // D07（2026-10-29）：后端从 767528f 起就会把「本插件的数据但没删掉」收进 data.failed
          //   （removeOwned / autoCleanCache 两处同口径），路由层因此回 ok:false + why「部分失败：N 项」。
          //   但面板原来只显示 why 那半句：成功删了几个、失败的是哪几个文件、为什么删不掉，全丢了，
          //   用户看到的是一句「部分失败：3 项」，既不知道成没成，也不知道该关哪个程序。
          //   这里按「成功数 / 失败清单 / 处置建议」三段拼，失败项带文件名与系统原因（最多列 5 个）。
          const d = j?.data || {}
          const removed = Number(d.removed || 0)
          const failed = Array.isArray(d.failed) ? d.failed : []
          // E4-10（第 6 条）：除了删掉的和删不掉的，还有第三种「认出来但不是我们的、按设计没动」。
          //   不报它，「缓存已清理」就和目录里还在的文件互相打脸。
          const keptNote = fmtSkippedNote(d)
          if (j?.ok === false && failed.length) {
            const list = failed.slice(0, 5).map((f) => `${f.name}（${f.why}）`).join('、')
            setMsg(
              `缓存清理完成：成功 ${removed} 个 / ${fmtCleanMB(d.bytes)}，` +
              `失败 ${failed.length} 项 —— ${list}${failed.length > 5 ? ` 等 ${failed.length} 项` : ''}。` +
              (keptNote ? `${keptNote}。` : '') +
              '删不掉通常是文件正被 ffmpeg / 转写进程占用、目录只读，或路径过长；关掉占用后重试即可。',
            )
          } else if (j?.ok === false) {
            setMsg(j.why || '清理缓存失败')
          } else {
            setMsg(
              `缓存已清理（${removed} 个文件 / ${fmtCleanMB(d.bytes)}）` +
              (keptNote ? `；${keptNote}` : ''),
            )
          }
          await load()
          await refreshFacts()
        } catch (e) {
          setMsg(String(e?.message || e))
        }
      }

      // 彻底清空 = 两步确认。第一次点只取预览（后端也守 needConfirm，不删任何东西），
      //   确认框写明「将删除 N 项 / X MB」，第二次点确认才带 confirmed=1 真执行。
      //   删除方式一律跟 deleteMode 走，按钮不覆盖 mode。
      // 0.4.10（23:38 段第 1 项）：彻底清空的确认框原来复用普通 [data-bl-dlg] 样式，
      //   且固定插在「运行依赖」下面，离触发按钮隔了四段。抽成具名纯函数，
      //   让判据能抠原样函数体在桩环境真求值；调用点放到「抽帧缓存」区紧邻按钮。
      function clearAllConfirmNode(h, o) {
        const allPreview = o.preview
        const fmtBytes = o.fmt
        const mode = o.deleteMode
        const unknown = Number(o.breakdown?.unrecognizedCount || 0)
        // 第三件（0.4.11）：第二类「明确可疑」文件。foreign 为空时一字节都不新增，
        //   返回结构与改前完全相同（C302 原样函数体真求值比对的就是这条）。
        const foreign = Array.isArray(o?.unknownFiles) ? o.unknownFiles : []
        const kids = [
          h('span', { 'data-bl-sec-title': '' }, `确认${clearAllLabel(mode)}（两步确认）`),
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, `将删除 ${allPreview?.count ?? 0} 项 / ${fmtBytes(allPreview?.bytes ?? 0)}`)),
          h('div', { 'data-bl-note': '', 'data-bl-clearall-wording': '' }, clearAllConfirmWording(mode)),
          h('div', { 'data-bl-note': '' },
            // 两值归属后没有第三类「灰区」：没有正向凭证的一律按 foreign 默认保留，
            //   不进「将删除」；只有在确认框勾选「连同这些文件一起删除」才会一并清理。
            //   旧句「认不出形状的中间产物已计入将删除」是三值时代的假话，本批撤回。
            `另有 ${unknown} 项没有归属凭证，默认一律保留不删；勾选上方「连同这些文件一起删除」只清理下面清单里实际列出的这些文件，不涉及「认不出归属」差值里清单之外的项；回收站容量有限时可能跳过部分条目`),
        ]
        if (foreign.length) {
          const names = foreign.slice(0, 5).map((f) => String(f.name || '')).join('、')
          const tail = foreign.length > 5 ? ` 等 ${foreign.length} 个` : ''
          const totalBytes = foreign.reduce((s, f) => s + (Number(f.bytes) || 0), 0)
          kids.push(
            h('div', { 'data-bl-note': '', 'data-bl-unknown': '' },
              `检测到 ${foreign.length} 个可能不是本插件的文件（${fmtBytes(totalBytes)}）：${names}${tail}`),
            h('div', { 'data-bl-row': '', 'data-bl-unknown-check': '' },
              h('input', { type: 'checkbox', checked: !!o.includeUnknown, onChange: o.onToggleUnknown }),
              h('span', { 'data-bl-name': '' }, '连同这些文件一起删除')))
          // 4-F1：勾选后明确告诉用户「总共」将删多少——主体 preview（不含 foreign）加上这批外来文件，
          //   只加一次（外来文件就在 o.unknownFiles 里，不再叠加 breakdown 的同源汇总），
          //   数据全用 previewAll 已经给出的 count/bytes 与 unknownFiles，不在前端自己重扫重算。
          if (o.includeUnknown) {
            const allCount = Number(allPreview?.count || 0) + foreign.length
            const allBytes = Number(allPreview?.bytes || 0) + totalBytes
            kids.push(
              h('div', { 'data-bl-note': '', 'data-bl-total-when-checked': '' },
                `勾选后将共删除 ${allCount} 项 / ${fmtBytes(allBytes)}（含 ${foreign.length} 个可能不是本插件的文件）`))
          }
        }
        kids.push(
          h('div', { 'data-bl-row': '' },
            h('button', { 'data-bl-btn': '', onClick: o.confirm },
              o.includeUnknown ? '确认彻底清空（含无法识别的文件）' : `确认${clearAllLabel(mode)}`),
            h('button', { 'data-bl-btn': '', onClick: o.cancel }, '取消')))
        return h('div', { 'data-bl-sec': '', 'data-bl-dlg': '', 'data-bl-danger': '' }, ...kids)
      }
      const openClearAll = async () => {
        try {
          const p = await jpost('/cache/preview', {})
          setAllPreview({ count: Number(p?.data?.count || 0), bytes: Number(p?.data?.bytes || 0) })
          // N-F2：记下确认时的稳定标识清单，clear 时原样带回做核对。
          setConfirmedTokens(Array.isArray(p?.data?.tokens) ? p.data.tokens : [])
          if (p?.data?.breakdown) setCacheFacts(p.data.breakdown)
          // 第三件（0.4.11）：把第二类「明确可疑」清单收进 state（用 Array.isArray 兜底）；
          //   每次开确认框都把勾选复位成不勾——上次勾过不代表这次还想删。
          setUnknownFiles(Array.isArray(p?.data?.breakdown?.unknownFiles) ? p.data.breakdown.unknownFiles : [])
          setIncludeUnknown(false)
          setDlg('clearAll')
        } catch (e) {
          setMsg('读取待清理项失败：' + String(e?.message || e))
        }
      }
      // 「彻底清空」→ removeAllOwned（all:true）。删除方式一律跟 deleteMode 走，
      //   任何按钮都不许自己覆盖 mode —— 原来那个写死永久删除的按钮会让选了回收站的用户被直删。
      //   第三件（0.4.11）：确认框勾了「连同这些文件一起删除」才在请求体挂 includeUnknown，
      //   没勾就不挂——第二类文件靠用户一次性显式授权，不是按扩展名判定归属。
      const doClearAll = async () => {
        try {
          const clearBody = { all: true, confirmed: true }
          if (includeUnknown) clearBody.includeUnknown = true
          // N-F2（1516 返修）：只要有清单就挂，含空数组——空清单表示「确认时没有可删对象」，
          //   必须让服务端知道并零删除；漏挂这个字段会被当成老调用方（没有 tokens）走老路全删。
          if (Array.isArray(confirmedTokens)) clearBody.tokens = confirmedTokens
          const j = await jpost('/cache/clear', clearBody)
          const d = j?.data || {}
          // 回收站失效回落：这些条目已永久删除、不可恢复，不能用完成态措辞盖过去。
          //   容量溢出、0 项、删除失败、按设计保留也各说人话，不许只留一句「部分失败」。
          const fallbackList = Array.isArray(d.fallback) ? d.fallback : []
          const failedList = Array.isArray(d.failed) ? d.failed : []
          const overflowCount = Number(d.skippedOverflow?.count || 0)
          const items = Number(d.items ?? 0)
          const namesOf = (list) => {
            const names = list.slice(0, 3).map((f) => String(f?.name || '')).join('、')
            return names + (list.length > 3 ? ' 等' : '')
          }
          const fallbackNote = fallbackList.length
            ? `回收站不可用：${fallbackList.length} 项已永久删除（不可恢复）—— ${namesOf(fallbackList)}`
            : ''
          // 1939 A 件：过期回执四态。按 skipped 条目的机器可读 kind 分组渲染，
          //   不再靠中文 why 正则猜（原来把「内容已变化」混进「按设计保留」）。
          //   没有 kind 的老回包条目一律当 design，保持旧调用方/旧夹具兼容。
          const skippedAll = Array.isArray(d.skipped) ? d.skipped : []
          const byKind = (k) => skippedAll.filter((s) => (s?.kind || 'design') === k)
          const changedList = byKind('changed')
          const designList = byKind('design')
          const clearState = d.clearState
          let msg
          if (j?.ok === false) {
            msg = j.why || '彻底清空失败'
          } else if (fallbackList.length) {
            msg = `已清理 ${items} 项，但${fallbackNote}`
          } else if (clearState === 'empty' || items === 0) {
            msg = `没有可清理的条目${overflowCount ? `；因回收站空间不足跳过 ${overflowCount} 项` : ''}`
          } else if (clearState === 'partial-stale' || (changedList.length && items > 0)) {
            msg = `已清理 ${items} 项；另有 ${changedList.length} 项在你确认之后新增或内容变了，已保留，可重新预览确认`
          } else {
            msg = `已彻底清空（${items} 项）` + (overflowCount ? `；因回收站空间不足跳过 ${overflowCount} 项` : '')
          }
          // 失败明细与回落明细不论 ok 与否都要点名：why 只给数量，用户还得知道
          //   哪些条目没删成、哪些已经被永久删除。
          if (failedList.length) msg += `；删除失败 ${failedList.length} 项（${namesOf(failedList)}）`
          if (j?.ok === false && fallbackNote) msg += `；${fallbackNote}`
          // 变化/新增导致保留的条目单独点名（与「按设计保留」分开），并给重预览去处。
          if (changedList.length && j?.ok !== false && clearState !== 'partial-stale') {
            msg += `；${changedList.length} 项因内容变化或新增已保留（${namesOf(changedList)}），可重新预览确认`
          }
          // 按设计保留只装 design 这一类，不再把「内容已变化」混进来。
          if (designList.length) {
            msg += `；另有 ${designList.length} 项按设计保留（${namesOf(designList)}）`
          }
          setMsg(msg)
          dirtyRef.current = false
          await load()
          await refreshFacts()
        } catch (e) {
          setMsg('彻底清空失败：' + String(e?.message || e))
        }
      }

      const saveDefaultOut = async () => {
        try {
          const r = await jpost('/config', { defaultOut: String(defaultOut || '').trim() })
          if (r?.ok === false) setMsg('无法保存：' + (r.why || '未知错误'))
          else { setDefaultOut(String(r.data?.defaultOut || '')); setMsg('默认输出目录已保存；未指定 --out 时生效。') }
        } catch (e) { setMsg('无法保存：' + String(e?.message || e)) }
      }
      const saveRule = async () => {
        // D-09（2026-10-29）：保留天数/总量上限填了非数字时，以前照样发、照样弹「已保存」，
        //   服务端 Number.isFinite(null)=false 直接跳过，规则其实没变。
        const d = Number(days)
        const m = Number(maxMb)
        if (!Number.isFinite(d) || !Number.isFinite(m)) {
          setMsg('保留天数与总量上限都要填数字，未保存。')
          return
        }
        try {
          // 0.4.8 A1：开关一并提交。后端 writeCacheCfg 是 patch 形态（漏传=不改），
          //   带上它既表达「规则包含开关」，也不会因为只改开关而抹掉天数/总量。
          const j = await jpost('/config', { days: d, maxMb: m, autoClean })
          setMsg(j?.ok === false ? ('无法保存：' + (j.why || '未知错误')) : '自动清理规则已保存。')
          if (j?.ok !== false) { dirtyRef.current = false; await load() }
        } catch (e) {
          // A2（2026-10-27）：原来 catch{} 静默吞，保存失败用户完全无感——现在显式提示
          setMsg('无法保存：' + String(e?.message || e))
        }
      }

      // D-01/D-02（2026-10-29）：填了非数字（Number('abc')=NaN）或超出范围的数字时，以前照样发请求、
      //   照样弹「已保存」——服务端把 NaN 序列化成 null 当成「恢复默认」把键删了，用户下次打开才发现值变回默认。
      //   这里在发请求前先拦，返回非空字符串就是拦下的原因。
      const tuneBad = (patch, label) => {
        const ranges = tuneMeta?.ranges || {}
        for (const [k, v] of Object.entries(patch || {})) {
          if (v === null) continue // 恢复默认，合法
          if (typeof v !== 'number') continue // 枚举项（asrDevice）走字符串，交给服务端白名单
          const name = label || k
          if (!Number.isFinite(v)) return `${name}需填数字，未保存。`
          const r = ranges[k]
          if (Array.isArray(r) && (v < r[0] || v > r[1])) return `${name}需在 ${r[0]}–${r[1]} 之间，未保存。`
        }
        return ''
      }
      // 参数分层：保存一项（patch 里只带一个键）；恢复默认 = POST 该键为 null
      const saveTune = async (patch, okText, label) => {
        const bad = tuneBad(patch, label)
        if (bad) {
          setMsg(bad)
          return
        }
        try {
          const j = await jpost('/config', patch)
          if (j?.ok === false) {
            setMsg('无法保存：' + (j.why || '未知错误'))
            return
          }
          setMsg(okText)
          dirtyRef.current = false
          await load()
        } catch (e) {
          setMsg('无法保存：' + String(e?.message || e))
        }
      }
      const saveAsrMax = () => {
        const m = Number(asrMin)
        const sec = Math.round(m * 60)
        // 服务端 asrMaxSec 范围 300–3600 秒；超界会被静默回落默认值，这里先拦一下免得用户以为存上了
        if (!Number.isFinite(m) || sec < 300 || sec > 3600) {
          setMsg('转写闸门需在 5–60 分钟之间（服务端上限 3600 秒），未保存。')
          return
        }
        saveTune({ asrMaxSec: sec }, `转写闸门已保存（${m} 分钟）。`)
      }

      const rows = st?.deps || []
      // ADD-1（2026-10-29）：批量清理默认只勾「删了能一分钟重下」的行。
      //   原来 `d.removable && d.ok` 把凭证行也勾上了——用户点「确定」顺手把登录态删了，
      //   而恢复要重新扫码。模型（460 MB 重下）同理。venv 本来就 removable:false，不在候选里。
      const CHEAP_TO_REMOVE = new Set(['ytdlp'])
      // 打开批量弹层：默认全勾选（可下载 = 缺的且不是凭证；可清理 = 插件目录内且已存在）
      const openDlg = (kind) => {
        if (kind === 'download') setPicked(rows.filter(canDownloadRow).map((d) => d.id))
        else setPicked(rows.filter((d) => d.removable && d.ok && CHEAP_TO_REMOVE.has(d.id)).map((d) => d.id))
        setDlg(kind)
      }
      const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))

      const confirmDlg = async () => {
        const kind = dlg
        setDlg(null)
        if (kind === 'clearAll') { await doClearAll(); return }
        if (kind === 'download') {
          if (!picked.length) {
            setMsg('没有勾选可下载的项。')
            return
          }
          // 下一批（2026-10-29）：原来这里是 `try { await jpost(...) } catch {}` 逐项吞错——
          //   N 个目标全部失败，照样弹「已启动 N 个下载」。request() 已经把超时/非 2xx 变成人话，
          //   这里再一吞就全白改。按 saveCache 同款口径收失败清单：全失败说「一个都没启动」，
          //   部分失败报成功数 + 失败清单（带目标名与原因）。
          const bad = []
          for (const t of picked) {
            try {
              const j = await jpost('/download', { target: t })
              // #9（2026-10-30，P1）：原来这里只看 j.ok / j.why——后端 ok:true 但这一项没启动时
              //   （宿主 Job Object 被杀、脚本不存在、目标名不认识），批量会把失败算成成功。
              const r = readDownloadResp(j)
              if (!r.allStarted) bad.push(`${t}（${r.why || '后端未受理'}）`)
            } catch (e) {
              bad.push(`${t}（${String(e?.message || e)}）`)
            }
          }
          const okN = picked.length - bad.length
          const badTail = `${bad.slice(0, 5).join('、')}${bad.length > 5 ? ` 等 ${bad.length} 项` : ''}`
          if (!okN) setMsg(`下载没有启动：${picked.length} 个目标全部失败 —— ${badTail}。`)
          else if (bad.length) setMsg(`已启动 ${okN} 个下载，${bad.length} 个失败 —— ${badTail}。稍后点击刷新查看状态。`)
          else setMsg(`已启动 ${okN} 个下载（退出宿主会中断）。`)
          return
        }
        if (!picked.length) {
          setMsg('没有勾选可清理的项。')
          return
        }
        // E02-05：批量删除原来一次确认都没有（弹层点确定直接发 /delete）。
        //   二次确认时机选在「弹层内点确定之后、发 /delete 之前」——此刻 picked 已定稿、
        //   用户看到最终清单与体积，正是会后悔的那一步；取消就直接 return，一个文件都不发。
        //   为什么不在勾选阶段拦：勾选时清单还在变，弹确认会打断逐项选择；为什么不在后端返回后再问：
        //   那时已删，问了也没用。故唯一合时机的点就是这里。
        const cost = fmtDelCost(rows, picked, fmtBytes)
        // 1529/A-3：confirm 不可用时绝不裸发 /delete——宁可这次不删，也不能没有确认就删文件。
        if (typeof window === 'undefined' || typeof window.confirm !== 'function') {
          setMsg('当前环境无法弹出确认框，这次删除没有执行；请在宿主面板里重试。')
          return
        }
        if (!window.confirm(cost)) return
        try {
          const j = await jpost('/delete', { targets: picked, confirmed: picked.includes('credential') })
          const d = j.data || {}
          setMsg(fmtDelMsg(d, j))
          await load()
        } catch (e) {
          setMsg('删除失败：' + String(e?.message || e))
        }
      }

      const delOne = async (target) => {
        // E02-05：confirm 带上体积与恢复方式，数据从 rows（即 /status deps[].size）取，不另写副本表。
        const cost = fmtDelCost(rows, [target], fmtBytes)
        // 1529/A-3：confirm 不可用时绝不裸发 /delete——宁可这次不删，也不能没有确认就删文件。
        if (typeof window === 'undefined' || typeof window.confirm !== 'function') {
          setMsg('当前环境无法弹出确认框，这次删除没有执行；请在宿主面板里重试。')
          return
        }
        if (!window.confirm(cost)) return
        try {
          const j = await jpost('/delete', { targets: [target], confirmed: target === 'credential' })
          const d = j.data || {}
          // E4-02：不能只看 deleted 非空就报成功——credential 会同时出现在 deleted 与 skipped 里
          // E09-2：把 j 一起传进去，宿主拒绝时说出原因而不是「未知原因」
          setMsg(fmtDelMsg(d, j))
          await load()
        } catch (e) {
          setMsg('删除失败：' + String(e?.message || e))
        }
      }

      // 0.4.21：「检查登录状态」按钮动作。
      //   · 防重入：busyRef 为真时直接返回（连点两次只发一个请求）。
      //   · 作废在途：每次发起都递增 req；凭证变更（load 里比指纹）也递增，旧返回对不上就丢弃。
      //   · 结束/失败都能再点：finally 复位 busyRef 与 checking。
      //   · 只 POST /login/check，不进 load、不进 8 秒轮询。
      const checkLogin = async () => {
        if (loginBusyRef.current) return
        loginBusyRef.current = true
        const myReq = ++loginReqRef.current
        const fpAtStart = credFpRef.current
        setChecking(true)
        setLoginCheck(null)
        try {
          const j = await jpost('/login/check', {})
          // 凭证在检查期间被清除/替换 → 在途结果作废，不覆盖新状态。
          if (myReq !== loginReqRef.current || credFpRef.current !== fpAtStart) return
          setLoginCheck({ state: j?.state || 'unknown', why: j?.why || '' })
        } catch (e) {
          if (myReq !== loginReqRef.current || credFpRef.current !== fpAtStart) return
          setLoginCheck({ state: 'unknown', why: '暂时无法确认：' + String(e?.message || e).slice(0, 80) })
        } finally {
          if (myReq === loginReqRef.current) {
            loginBusyRef.current = false
            setChecking(false)
          }
        }
      }

      if (err) return h('div', { 'data-bl-page': '' }, h('div', { 'data-bl-bad': '' }, '状态读取失败：' + err))
      if (!st) return h('div', { 'data-bl-page': '' }, h('div', { 'data-bl-note': '' }, '读取中…'))

      const deps = st.deps || []
      // 任意一项在跑 = 全部下载入口都禁用（与后端 downloadConflict 的全局互斥同口径）。
      const dlLocked = anyDownloading(st && st.downloading)
      const cache = st.cache || { bytes: 0, files: 0 }
      const lastRun = st.lastRun || {}

      return h('div', { 'data-bl-page': '' },
        h('div', { 'data-bl-sec': '' },
          h('div', { 'data-bl-sechead': '' },
            h('span', { 'data-bl-sec-title': '' }, '显示'),
            h('label', { 'data-bl-dlgrow': '' },
              h('input', {
                type: 'checkbox',
                checked: st.ui?.showInSettings !== false,
                onChange: async (e) => {
                  const v = e.target.checked
                  try {
                    await jpost('/config', { showInSettings: v })
                    setSaveErr('')
                    try { window.__biliWatchSyncSettings && window.__biliWatchSyncSettings(v) } catch {}
                    await load()
                  } catch (e) {
                    // 用独立状态：load() 成功后会把 err 清空，写进 err 等于这条提示活不过一帧。
                    setSaveErr(`无法保存：服务端未确认，刷新后可能回滚（${String(e?.message || e)}）`)
                    await load()
                  }
                },
              }),
              h('span', { 'data-bl-name': '' }, '在设置页也显示'),
            ),
            h('label', { 'data-bl-dlgrow': '' },
              h('input', {
                type: 'checkbox',
                checked: st.ui?.hintDismissed !== true,
                onChange: async (e) => {
                  const v = e.target.checked
                  try {
                    // issue #14：关了「不再提示」得能改回来；写入成功后由
                    // setHintEnabled 负责叫醒横幅（OverlayBanner 注册了回调）。
                    await setHintEnabled(jpost, v, window, load)
                    setSaveErr('')
                  } catch (e) {
                    setSaveErr(`无法保存：服务端未确认，刷新后可能回滚（${String(e?.message || e)}）`)
                    try { await load() } catch {}
                  }
                },
              }),
              h('span', { 'data-bl-name': '' }, '缺依赖时显示顶部横幅'),
            ),
          ),
          h('div', { 'data-bl-note': '' }, '关闭后仅隐藏设置页入口；插件详情页中的面板仍保留'),
          saveErr ? h('div', { 'data-bl-note': '', style: { color: '#c0392b' } }, saveErr) : null,
          (st.warnings || []).length
            ? h('div', { 'data-bl-note': '', style: { color: '#b36b00' } }, st.warnings.join('；'))
            : null,
        ),
        h('div', { 'data-bl-head': '' },
          h('span', { 'data-bl-title': '' }, '依赖与状态'),
          h('span', { 'data-bl-sub': '' }, '依赖缺失，可点击按钮下载'),
          versionLabel(st) ? h('span', { 'data-bl-note': '' }, versionLabel(st)) : null,
          // C2：刷新按钮提到页面级标题栏。它刷的是整页状态
          //   （依赖 + 显卡 + 缓存 + 参数），挂在「运行依赖」的 sechead 里会被读成只刷那一块。
          //   手点必须带 fresh=1 —— 服务端据此跳过 GPU 的 5 分钟缓存与 import 探针的 30 秒缓存，
          //   用户刚在终端里装完东西点刷新，不该看到 5 分钟前的结论。
          //   点击反馈：置灰 + 文案换成「正在刷新」，否则用户分不清「没生效」和「没反应」。
          h('button', {
            'data-bl-btn': '',
            disabled: refreshing,
            onClick: async () => {
              setRefreshing(true)
              try { await load(true) } finally { setRefreshing(false) }
            },
          }, refreshing ? '正在刷新' : '刷新')),
        h('div', { 'data-bl-sec': '' },
          h('div', { 'data-bl-sechead': '' },
            h('span', { 'data-bl-sec-title': '' }, '运行依赖'),
            h('button', { 'data-bl-btn': '', onClick: () => openDlg('download') }, '批量下载'),
            h('button', { 'data-bl-btn': '', onClick: () => openDlg('clean') }, '批量清理')),
          lockNote(st) ? h('div', { 'data-bl-note': '' }, lockNote(st)) : null,
          allFailBanner(st) ? h('div', { 'data-bl-fail': '', 'data-bl-fail-id': 'all', 'data-bl-note': '' }, allFailBanner(st)) : null,
          ...deps.map((d) => h(DepRow, { key: d.id, d, busy: rowBusy(d.id, busy, st && st.downloading), locked: dlLocked, onDownload: download, onDelete: delOne, progress: st.download && st.download.dep === d.id ? st.download : null, loginCheck: d.id === 'credential' ? loginCheck : null, checking: !!checking, onCheckLogin: checkLogin })),
          h('div', { 'data-bl-note': '' },
            '下载由内置 fetch-deps 脚本执行，退出宿主会中断；体积为预估值，实际以完成后为准。')),
        dlg && dlg !== 'clearAll'
          ? h('div', { 'data-bl-sec': '', 'data-bl-dlg': '' },
              h('span', { 'data-bl-sec-title': '' }, dlg === 'download' ? '批量下载' : '批量清理（默认全勾选，可取消）'),
              ...(dlg === 'download'
                ? deps
                    .filter((d) => d.id !== 'credential')
                    .map((d) =>
                      h('label', { 'data-bl-dlgrow': '' },
                        h('input', { type: 'checkbox', checked: picked.includes(d.id), disabled: d.ok, onChange: () => toggle(d.id) }),
                        h('span', { 'data-bl-name': '' }, d.name),
                        h('span', { 'data-bl-size': '' }, d.estimate),
                        d.ok ? h('span', { 'data-bl-good': '' }, '已就绪') : null),
                    )
                : deps.map((d) =>
                    h('label', { 'data-bl-dlgrow': '' },
                      h('input', {
                        type: 'checkbox',
                        checked: picked.includes(d.id),
                        disabled: !d.removable || !d.ok,
                        onChange: () => toggle(d.id),
                      }),
                      h('span', { 'data-bl-name': '' }, d.name),
                      h('span', { 'data-bl-size': '' }, d.path || ''),
                      d.removable
                        ? d.ok
                          ? h('span', { 'data-bl-good': '' }, '可清理')
                          : h('span', { 'data-bl-note': '' }, '无可清理项')
                        : h('span', { 'data-bl-note': '' }, d.removableWhy || '不在插件目录内'),
                    ),
                  )),
              h('div', { 'data-bl-row': '' },
                h('button', {
                  'data-bl-btn': '',
                  disabled: dlg === 'download' && dlLocked,
                  title: dlg === 'download' && dlLocked ? '已有下载在跑，等它结束再点' : undefined,
                  onClick: confirmDlg,
                }, dlg === 'download' ? '开始下载' : '确认删除'),
                h('button', { 'data-bl-btn': '', onClick: () => setDlg(null) }, '取消')))
          : null,
        qr
          ? h('div', { 'data-bl-sec': '' },
              h('span', { 'data-bl-sec-title': '' }, '扫码登录'),
              h('div', { 'data-bl-qrbox': '' },
                h('span', { 'data-bl-qr': '', dangerouslySetInnerHTML: { __html: qr.svg } }),
                h('div', { 'data-bl-qrside': '' },
                  h('div', { 'data-bl-note': '' },
                    qrState === 'scanned'
                      ? '请在 B 站手机客户端中确认登录。'
                      : qrState === 'loading'
                        ? '正在生成二维码…'
                        : '请使用 B 站手机 App 扫描二维码，确认后自动刷新登录状态。'),
                  h('button', { 'data-bl-btn': '', onClick: () => { setQr(null); setQrState('') } }, '取消'))))
          : null,
        // 「遇到问题」区：稿一（依赖装不上 / 有一行永远红）与稿二（转写或 OCR 失败）。
        //   两稿动作相同——读文件 + 跑一条只读命令——所以可以放同一节，但**按钮标签必须是症状本身**：
        //   统一叫「复制排查提示词」等于把三稿当一份用，是参考实现踩过的坑。
        h('div', { 'data-bl-sec': '' },
          h('div', { 'data-bl-sechead': '' },
            h('span', { 'data-bl-sec-title': '' }, '遇到问题'),
            h(CopyButton, { text: COPY_DEPS, label: '依赖装不上' }),
            h(CopyButton, { text: COPY_ASR, label: '转写/OCR 失败' })),
          h('div', { 'data-bl-note': '' },
            '复制对应症状的那一段，发给你自己机器上的 agent：它会按稿里的步骤只读排查，不会改你的配置。')),
        // 「面板打不开」区：稿三单独一节。理由是动作不同——稿一稿二读文件跑命令，
        //   稿三要开 Console 看 Network，混在一节里 agent 会以为三个都要做。
        h('div', { 'data-bl-sec': '' },
          h('div', { 'data-bl-sechead': '' },
            h('span', { 'data-bl-sec-title': '' }, '面板打不开'),
            h(CopyButton, { text: COPY_PANEL, label: '面板打不开 / 点了没反应' })),
          h('div', { 'data-bl-note': '' },
            '这一份会要求你打开浏览器的开发者工具（Console 和 Network 两个标签页）。')),
        h('div', { 'data-bl-sec': '' },
          h('div', { 'data-bl-sechead': '' },
            h('span', { 'data-bl-sec-title': '' }, '抽帧缓存'),
            // 两个按钮放在标题行：不带 all 的走 removeOwned，带 all 的走 removeAllOwned。
            //   按钮名按 deleteMode 动态变，不再写死「强制清空（不可恢复）」。
            h('button', { 'data-bl-btn': '', 'data-bl-clean-now': '', onClick: doCleanNow }, '立即清理'),
            h('button', { 'data-bl-btn': '', 'data-bl-clear-all': '', onClick: openClearAll }, clearAllLabel(deleteMode))),
          // 三个数常驻：占用 X / 本次可删 Y / 认不出 Z（Z = X − Y），只由 cacheFactsNode 渲染。
          cacheFactsNode(h, { breakdown: cacheFacts, fmt: fmtBytes, archive: st && st.cache && st.cache.archive }),
          dlg === 'clearAll' ? clearAllConfirmNode(h, {
            preview: allPreview, breakdown: cacheFacts, deleteMode,
            fmt: fmtBytes, confirm: confirmDlg, cancel: () => setDlg(null),
            unknownFiles, includeUnknown, onToggleUnknown: () => setIncludeUnknown((v) => !v),
          }) : null,
          // C236b：回收站放不下的跳过项标黄一行（低频信息，不加常驻横幅）。
          st.skippedOverflow?.count
            ? h('div', { 'data-bl-row': '' },
              h('span', { 'data-bl-name': '' }, '回收站空间不足'),
              h('span', { 'data-bl-detail': '', style: { color: '#b36b00' } },
                `跳过 ${st.skippedOverflow.count} 项 / ${fmtBytes(st.skippedOverflow.bytes)}（原位置保留，没有改走永久删除）`))
            : null,
          // D07：自动清理（开机一次 + 每次轮询按天数/总量阈值跑）删不掉的文件，后端早就放在
          //   /status 的 cache.lastAutoClean.failed 里了，面板原来一句都不显示——于是「自动清理干净了」
          //   与「其实一个都没删掉」在界面上长得一模一样。这里只在有失败时多说一行，成功时不加噪音。
          Array.isArray(cache.lastAutoClean?.failed) && cache.lastAutoClean.failed.length
            ? h('div', { 'data-bl-row': '' },
              h('span', { 'data-bl-name': '' }, '上次自动清理'),
              h('span', { 'data-bl-detail': '', style: { color: '#b36b00' } },
                `${cache.lastAutoClean.failed.length} 项没删掉：` +
                cache.lastAutoClean.failed.slice(0, 5).map((f) => `${f.name}（${f.why}）`).join('、') +
                (cache.lastAutoClean.failed.length > 5 ? ` 等 ${cache.lastAutoClean.failed.length} 项` : '')))
            : null,
          // 0.4.8 A2：skipReason 六值要说清「为什么没清」，truncated 要说清「有些地方没查」。
          //   深层目录未检查必须让用户能查到，不能只当没发生。
          cache.lastAutoClean?.skipReason?.state
            ? h('div', { 'data-bl-row': '' },
              h('span', { 'data-bl-name': '' }, '自动清理状态'),
              h('span', { 'data-bl-detail': '' },
                ({ disabled: '自动清理已关闭', throttled: '10 分钟内已检查过', 'missing-root': '缓存目录不存在',
                  noMark: '缓存根不是本插件建的，未清理', locked: '有任务正在运行，已跳过',
                  unknown: '有目录读不出来，已跳过',
                  'bad-delete-mode': '配置里 deleteMode 无法识别，已停止自动清理，请改成 permanent / recycle / smart 之一' }[cache.lastAutoClean.skipReason.state]
                  || cache.lastAutoClean.skipReason.state) +
                (cache.lastAutoClean.skipReason.at ? `（${new Date(cache.lastAutoClean.skipReason.at).toLocaleString()}）` : '') +
                (cache.lastAutoClean.skipReason.state === 'unknown' && cache.lastAutoClean.skipReason.reason
                  ? `：${cache.lastAutoClean.skipReason.reason}` : '') +
                (cache.lastAutoClean.skipReason.state === 'bad-delete-mode' && cache.lastAutoClean.skipReason.value !== undefined
                  ? `（当前值：${JSON.stringify(cache.lastAutoClean.skipReason.value)}）` : '')))
            : null,
          cache.lastAutoClean?.truncated
            ? h('div', { 'data-bl-row': '' },
              h('span', { 'data-bl-name': '' }, '检查范围'),
              h('span', { 'data-bl-detail': '', style: { color: '#b36b00' } },
                `有 ${cache.lastAutoClean.truncatedDirs} 个深层目录未检查`))
            : null,
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, '位置'),
            h('span', { 'data-bl-detail': '' }, cache.dir || '(未设置)'),
            h('button', {
              'data-bl-btn': '',
              onClick: async () => {
                setSaveErr('')
                try {
                  const r = await jpost('/cache/pick', {})
                  if (r.ok && r.data?.dir) setMsg(`已选择：${r.data.dir}（重启 DSH 生效）`)
                  else if (r.ok === false) setMsg(r.why || '已取消')
                  else setMsg('选择失败')
                } catch (e) { setSaveErr(`选择目录失败：${String(e?.message || e)}`) }
              },
            }, '选择目录…')),
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, '改位置'),
            h('span', { 'data-bl-detail': '' }, '或用环境变量 BILI_WATCH_CACHE / deps/deps-config.json 的 "cache"；改完重启 DSH 生效。'),
            null),
          msg ? h('div', { 'data-bl-note': '' }, msg) : null,
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, '自动清理规则'),
            h('span', { 'data-bl-detail': '' },
              '保留 ',
              h('input', { 'data-bl-input': '', value: days, onChange: (e) => { markDirty(); setDays(e.target.value) }, onBlur: saveRule, inputMode: 'numeric' }),
              ' 天；总量超过 ',
              h('input', { 'data-bl-input': '', value: maxMb, onChange: (e) => { markDirty(); setMaxMb(e.target.value) }, onBlur: saveRule, inputMode: 'numeric' }),
              ' MB 时从最旧的删（字段失焦自动保存）。')),
          // 0.4.10 第 4 项：三档删除方式。写进 cache-config.json 的 deleteMode，
          //   与 clean 命令同一份配置；服务端不确认时回滚勾选态。
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, '删除方式'),
            h('span', { 'data-bl-detail': '' },
              h('select', {
                'data-bl-input': '', value: deleteMode,
                onChange: async (e) => {
                  const v = e.target.value
                  const before = deleteMode
                  setDeleteMode(v)
                  try {
                    const r = await jpost('/config', { deleteMode: v })
                    if (r?.ok === false) { setDeleteMode(before); setMsg('无法保存：' + (r.why || '未知错误')) }
                    else setMsg('删除方式已保存；下次清理按此方式执行。')
                  } catch (err) { setDeleteMode(before); setMsg('无法保存：' + String(err?.message || err)) }
                },
              },
                h('option', { value: 'permanent' }, '直删'),
                h('option', { value: 'recycle' }, '回收站'),
                h('option', { value: 'smart' }, '智能')),
              ' 选择清理缓存时使用的方式，与 clean 命令一致。')),
          // 0.4.10 第 3 项（C231 面板侧）：与 CLI 共用 deps-config.json 的 defaultOut，
          //   面板不另存一份；留空恢复为缓存目录下的 sheets/。
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, '默认输出目录'),
            h('span', { 'data-bl-detail': '' },
              h('input', {
                'data-bl-input': '', style: { width: '260px' }, value: defaultOut,
                placeholder: '留空则使用缓存目录',
                onChange: (e) => { markDirty(); setDefaultOut(e.target.value) },
              }),
              h('button', { 'data-bl-btn': '', onClick: saveDefaultOut }, '保存目录'))),
          // 0.4.8 A1：开关即时生效，走 /config → writeCacheCfg({autoClean})（与「保存规则」同一入口）。
          //   失败回滚勾选态，不许界面显示已关而后端还是开着。
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, '自动执行'),
            h('span', { 'data-bl-detail': '' },
              h('label', { style: { cursor: 'pointer' } },
                h('input', {
                  type: 'checkbox', checked: autoClean,
                  onChange: async (e) => {
                    const v = e.target.checked
                    setAutoClean(v)
                    try {
                      const r = await jpost('/config', { autoClean: v })
                      if (r?.ok === false) { setAutoClean(!v); setMsg('无法保存：' + (r.why || '未知错误')) }
                      else setMsg(v ? '自动清理已开启。' : '自动清理已关闭；手动「立即清理」仍可用。')
                    } catch (err) { setAutoClean(!v); setMsg('无法保存：' + String(err?.message || err)) }
                  },
                }),
                ' 开启自动清理（关掉后只在你点「立即清理」时清）'))),
          h('div', { 'data-bl-note': '' },
            '开启时按上述规则自动执行（每次打开面板与插件启动时检查一次）；关掉后只有手动「立即清理」会清。')),
        // 参数分层（阶段B）常规组：不折叠。转写闸门按分钟显示，存的是秒。
        h('div', { 'data-bl-sec': '' },
          h('span', { 'data-bl-sec-title': '' }, '转写与抽帧'),
          // 转写设备开关。开=auto（有卡走 GPU，显存不足自动回落 CPU）/ 关=cpu。
          //   没有 NVIDIA 卡时也能切，但切到 auto 实际还是走 CPU——所以下面按 gpu 三态补一句说明。
          h('div', { 'data-bl-row': '' },
            h('label', { 'data-bl-dlgrow': '' },
              h('input', {
                type: 'checkbox',
                checked: asrDev === 'auto',
                onChange: async (e) => {
                  const v = e.target.checked ? 'auto' : 'cpu'
                  setAsrDev(v)
                  await saveTune({ asrDevice: v }, v === 'auto'
                    ? '转写已改为「用 GPU」（有卡就用，显存不足自动回落 CPU）。'
                    : '转写已改为「只用 CPU」。')
                },
              }),
              h('span', { 'data-bl-name': '' }, '转写时用 GPU'),
            ),
            h('span', { 'data-bl-note': '' },
              st.gpu && !st.gpu.deviceCount
                ? '本机没检测到 NVIDIA 卡，开了也走 CPU。'
                : (st.gpu && !st.gpu.dllReady
                  ? '有卡，但 GPU 运行库没装好——见上方「GPU 运行库」那一行。'
                  : '有卡且运行库就绪时比 CPU 约快 2 倍。'))),
          h(TuneRow, {
            label: '转写闸门',
            value: asrMin,
            unit: '分钟',
            onChange: (v) => { markDirty(); setAsrMin(v) },
            onSave: saveAsrMax,
            onRestore: () => saveTune({ asrMaxSec: null }, `转写闸门已恢复默认（${tuneDefaultLabel('asrMaxSec', tuneMeta, '分钟', '30 分钟')}）。`),
            def: tuneDefaultLabel('asrMaxSec', tuneMeta, '分钟', '30 分钟'),
            range: `${Math.round((tuneMeta?.ranges?.asrMaxSec?.[0] ?? 300) / 60)}–${Math.round((tuneMeta?.ranges?.asrMaxSec?.[1] ?? 3600) / 60)} 分钟`,
            hint: '低于视频长度时，超长视频只出画面描述、不出字幕。',
          }),
          h(TuneRow, {
            label: '抽帧张数上限',
            value: frames,
            unit: '张',
            onChange: (v) => { markDirty(); setFrames(v) },
            onSave: () => saveTune({ maxFrames: Number(frames) }, '抽帧张数上限已保存。', '抽帧张数上限'),
            onRestore: () => saveTune({ maxFrames: null }, `抽帧张数上限已恢复默认（${tuneDefaultLabel('maxFrames', tuneMeta, '张', '500 张')}）。`),
            def: tuneDefaultLabel('maxFrames', tuneMeta, '张', '500 张'),
            range: `${tuneMeta?.ranges?.maxFrames?.[0] ?? 100}–${tuneMeta?.ranges?.maxFrames?.[1] ?? 1000} 张`,
            hint: '抽得越多越费时间和磁盘，但关键画面更不容易漏。',
          }),
          h('div', { 'data-bl-row': '' },
            h('button', { 'data-bl-btn': '', onClick: () => setAdvOpen((v) => !v) },
              (advOpen ? '▾ ' : '▸ ') + '高级设置（一般保持默认）'))),
        // 高级设置：折叠，默认收起。改错会让长视频静默降级，所以放在折叠区里。
        advOpen
          ? h('div', { 'data-bl-sec': '' },
              h('span', { 'data-bl-sec-title': '' }, '高级设置（一般保持默认）'),
              h(TuneRow, {
                label: 'ASR 超时',
                value: asrTmo,
                unit: '秒',
                onChange: (v) => { markDirty(); setAsrTmo(v) },
                onSave: () => saveTune({ asrTimeoutSec: Number(asrTmo) }, 'ASR 超时已保存。', 'ASR 超时'),
                onRestore: () => saveTune({ asrTimeoutSec: null }, `ASR 超时已恢复默认（${tuneDefaultLabel('asrTimeoutSec', tuneMeta, '秒', '900 秒')}）。`),
                def: tuneDefaultLabel('asrTimeoutSec', tuneMeta, '秒', '900 秒'),
                range: `${tuneMeta?.ranges?.asrTimeoutSec?.[0] ?? 300}–${tuneMeta?.ranges?.asrTimeoutSec?.[1] ?? 3600} 秒`,
                hint: '太短会把长音频判成转写失败。',
              }),
              h(TuneRow, {
                label: 'ffmpeg 超时',
                value: ffTmo,
                unit: '秒',
                onChange: (v) => { markDirty(); setFfTmo(v) },
                onSave: () => saveTune({ ffmpegTimeoutSec: Number(ffTmo) }, 'ffmpeg 超时已保存。', 'ffmpeg 超时'),
                onRestore: () => saveTune({ ffmpegTimeoutSec: null }, `ffmpeg 超时已恢复默认（${tuneDefaultLabel('ffmpegTimeoutSec', tuneMeta, '秒', '300 秒')}）。`),
                def: tuneDefaultLabel('ffmpegTimeoutSec', tuneMeta, '秒', '300 秒'),
                range: `${tuneMeta?.ranges?.ffmpegTimeoutSec?.[0] ?? 60}–${tuneMeta?.ranges?.ffmpegTimeoutSec?.[1] ?? 1800} 秒`,
                hint: '太短会让大视频截帧失败。',
              }),
              h(TuneRow, {
                label: '命令超时',
                value: cmdTmo,
                unit: '秒',
                onChange: (v) => { markDirty(); setCmdTmo(v) },
                onSave: () => saveTune({ cmdTimeoutSec: Number(cmdTmo) }, '命令超时已保存。', '命令超时'),
                onRestore: () => saveTune({ cmdTimeoutSec: null }, `命令超时已恢复默认（${tuneDefaultLabel('cmdTimeoutSec', tuneMeta, '秒', '180 秒')}）。`),
                def: tuneDefaultLabel('cmdTimeoutSec', tuneMeta, '秒', '180 秒'),
                range: `${tuneMeta?.ranges?.cmdTimeoutSec?.[0] ?? 60}–${tuneMeta?.ranges?.cmdTimeoutSec?.[1] ?? 900} 秒`,
                hint: '太短会让长视频的 text 命令超时。',
              }),
              // 2026-10-28 新增的 8 项：全部由 ADV_TUNING 驱动，加项只改那张表 + 后端 TUNING_DEFS
              ...ADV_TUNING.map((x) => h(TuneRow, {
                key: x.key,
                label: x.label,
                value: advVals[x.key] ?? x.def,
                unit: x.unit,
                onChange: (v) => { markDirty(); setAdvVals((s) => ({ ...s, [x.key]: v })) },
                onSave: () => saveTune({ [x.key]: Number(advVals[x.key] ?? x.def) }, `${x.label}已保存。`, x.label),
                onRestore: () => saveTune({ [x.key]: null }, `${x.label}已恢复默认（${tuneDefaultLabel(x.key, tuneMeta, x.unit, `${x.def} ${x.unit}`)}）。`),
                def: tuneDefaultLabel(x.key, tuneMeta, x.unit, `${x.def} ${x.unit}`),
                range: (() => {
                  const r = tuneMeta?.ranges?.[x.key]
                  return r ? `${r[0]}–${r[1]} ${x.unit}` : `默认 ${tuneDefaultLabel(x.key, tuneMeta, x.unit, `${x.def} ${x.unit}`)}`
                })(),
                hint: x.hint,
              })),
              h('div', { 'data-bl-note': '' },
                '这几项会写进 deps/deps-config.json，改完立即生效，不用重启。「恢复默认」= 把这个键从配置里删掉。'))
          : null,
        h('div', { 'data-bl-sec': '' },
          h('span', { 'data-bl-sec-title': '' }, '最近一次调用'),
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, lastRun.command || '—'),
            h('span', { 'data-bl-detail': '' }, lastRunDetail(lastRun)))),
        msg ? h('div', { 'data-bl-note': '' }, msg) : null,
      )
    }

    // 内核的 shell.overlay 是 position:absolute;inset:0 的一层，子元素各自定位、不会自动堆叠，
    // 所以几个插件的顶部横幅都写 top:0 时会互相盖住，需要有东西统一往下排。
    //
    // 2026-10-25 改（P2-66）：原来每 2 秒全量重排一次，既白白占 CPU，也会把别人在两次重排之间
    // 自己调的 top 覆盖掉。现在只在真的变化时排：子节点增删（插件挂载/卸载）+ 容器高度变化。
    // 写 top 前先比较，值相同就不写——否则会触发自己观察到的再次变化，形成回环。
    // 只动 top 一个属性，其余内联样式不碰。
    // issue #14（0.4.8 已带出去的缺陷）：桌面端是无边框窗口、自绘标题栏，
    // 最小化/最大化/关闭三个按钮浮在顶部拖拽带里。横幅写死 top:0 就钻到按钮底下点不到。
    // 关键不只在 CSS：下面 relayoutBanners() 用内联 style.top 重排（优先级高于 CSS），
    // 挂载 300ms 后会把它写回 0px。所以起点口径必须两处同源。
    // 08:40 段：横幅是通栏贴顶控件，不需要下拉菜单 / toast 那种贴边呼吸空间。
    //   内核 --dsh-frame-overlay-top 的公式给小浮层留了 20px 余量，照抄会让横幅上沿
    //   悬空 20 逻辑像素（150% 缩放下 30 物理像素）。这里只返回 clearance。
    // --dsh-frame-top-clearance 取不到时退回 --dsh-windows-titlebar-height（内核里两者相等）。
    // 抽成具名函数不是为复用，是让 C281 能抠这段原样函数体在桩环境里真求值。
    function bannerTopStart(doc, win) {
      const cs = typeof win.getComputedStyle === 'function' ? win.getComputedStyle(doc.documentElement) : null;
      const px = (n) => (cs ? (parseFloat(cs.getPropertyValue(n)) || 0) : 0);
      const clearance = px('--dsh-frame-top-clearance') || px('--dsh-windows-titlebar-height');
      return clearance;
    }
    function relayoutBanners() {
      const layer = document.querySelector('[data-shell-overlay]');
      if (!layer) return;
      let top = bannerTopStart(document, window);
      for (const el of layer.children) {
        const height = el.offsetHeight;
        if (!height) continue;
        const want = top + 'px';
        if (el.style.top !== want) el.style.top = want;
        top += height;
      }
    }
    if (typeof window !== 'undefined' && !window.__dshBannerRelayout) {
      let scheduled = false;
      const schedule = () => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => { scheduled = false; relayoutBanners(); });
      };
      const layer = document.querySelector('[data-shell-overlay]');
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
      const watchHeights = () => {
        if (!ro) return;
        for (const el of document.querySelectorAll('[data-pmc-banner],[data-ms-overlay],[data-bl-overlay]')) ro.observe(el);
      };
      if (layer) {
        new MutationObserver(() => { schedule(); watchHeights(); }).observe(layer, { childList: true });
      }
      setTimeout(() => { relayoutBanners(); watchHeights(); }, 300);
      window.__dshBannerRelayout = true;
    }

    // 缺依赖横幅（shell.overlay）
    // issue #14：「不再提示」写 /config 时服务端 500，request() 不抛、只返回 {ok:false}，
    // 旧代码无条件 setDismissed(true) —— 横幅当场消失、磁盘没写、刷新又回来。
    // 抽成具名函数不是为复用，是让 C282 能抠原样函数体、喂三种服务端结果真求值。
    async function dismissHintForever(post, onGone, onFail) {
      try {
        const j = await post('/config', { hintDismissed: true })
        if (!j || j.ok === false) { onFail(j?.why || '服务端未确认，横幅保持显示'); return 'kept' }
        onGone(); return 'gone'
      } catch (e) {
        onFail(String(e?.message || e)); return 'kept'
      }
    }
    // issue #14 判据 3：设置页把 hintDismissed 写回 false 之后，横幅得能自己回来。
    // OverlayBanner 的 useEffect 只在挂载时读一次 /status，共享的首屏状态请求又缓存成功结果，
    // 光加一个写入点不接线，用户误点「不再提示」就永久看不到了。
    // 这里重新走 jget（不碰缓存），确认仍有缺依赖才复位三个 state。
    async function showHintAgain(get, setters) {
      try {
        const j = await get('/status')
        if (j?.ok && missingDeps(j.data?.deps).length > 0) {
          setters.setSt(j.data)
          setters.setDismissed(false)
          setters.setVisible(true)
          setters.setHintErr('')
          return true
        }
      } catch {}
      return false
    }
    // 设置页开关写入成功后的跨组件接线（issue #14）。抽出来让 C283 真求值。
    async function setHintEnabled(post, enabled, win, onDone) {
      const j = await post('/config', { hintDismissed: !enabled })
      // request() 对非 2xx 不抛、只返回 {ok:false,why}；不判就会把「没写上」当成成功。
      if (!j || j.ok === false) throw new Error(j?.why || '服务端未确认')
      if (enabled && win) {
        try { win.__biliWatchShowHint && win.__biliWatchShowHint() } catch {}
      }
      if (onDone) await onDone()
    }
    function OverlayBanner() {
      const [st, setSt] = React.useState(null)
      const [visible, setVisible] = React.useState(false)
      const [dismissed, setDismissed] = React.useState(false)
      const [hintErr, setHintErr] = React.useState('')

      React.useEffect(() => {
        statusOnce().then((j) => {
          if (!j || !j.ok) return
          setSt(j.data)
          const missing = missingDeps(j.data.deps)
          if (missing.length > 0 && j.data.ui?.hintDismissed !== true) {
            setVisible(true)
          }
        }).catch(() => {})
      }, [])

      React.useEffect(() => {
        try { window.__biliWatchShowHint = () => showHintAgain(jget, { setSt, setDismissed, setVisible, setHintErr }) } catch {}
        return () => { try { window.__biliWatchShowHint = undefined } catch {} }
      }, [])

      if (!visible || dismissed) return null
      const missing = missingDeps(st?.deps)
      const names = missing.map((d) => d.name).join('、')

      return h('div', { 'data-bl-overlay': '' },
        h('span', { 'data-bl-overlay-icon': '' }, '⚠'),
        h('span', { 'data-bl-overlay-text': '' },
          h('span', { 'data-bl-overlay-line': '' },
            h('b', {}, 'bili-watch 缺 ' + missing.length + ' 个依赖'),
            h('span', { 'data-bl-overlay-sub': '' }, names + '　—　元数据、评论、弹幕、搜索照常可用')),
          h('span', { 'data-bl-overlay-hint': '' }, '也可以到「设置 → bili-watch」的依赖面板里逐个安装，能看到进度和体积')),
        hintErr ? h('span', { 'data-bl-note': '', style: { color: '#c0392b' } }, hintErr) : null,
        h('span', { 'data-bl-overlay-actions': '' },
          h('button', { 'data-bl-btn': 'primary', onClick: async () => { await jpost('/download', { target: 'all' }) } }, '去安装'),
          h('button', { 'data-bl-btn': 'ghost', onClick: () => setDismissed(true) }, '关闭'),
          h('button', { 'data-bl-btn': 'ghost', onClick: () =>
            dismissHintForever(jpost, () => setDismissed(true), setHintErr) }, '不再提示')),
      )
    }

    // 启用指引（plugins.bundle.activation）
    function ActivationGuide() {
      const [seen, setSeen] = React.useState(false)
      React.useEffect(() => {
        statusOnce().then((j) => {
          if (j && j.ok && j.data.ui?.activationSeen === true) setSeen(true)
        }).catch(() => {})
      }, [])
      if (seen) return null
      return h('div', { 'data-bl-activation': '' },
        h('div', { 'data-bl-title': '' }, 'B站看视频插件已启用'),
        h('div', { 'data-bl-note': '' }, '用它之前建议先装依赖：ffmpeg（抽帧/取音轨）、转写模型（本地转写）。没装也能用：元数据、评论、弹幕、搜索、热榜。'),
        h('div', { 'data-bl-row': '' },
          h('button', { 'data-bl-btn': 'primary', onClick: async () => { await jpost('/download', { target: 'all' }) } }, '去安装'),
          h('button', { 'data-bl-btn': '', onClick: async () => {
            await jpost('/config', { activationSeen: true })
            setSeen(true)
          } }, '先不装')),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const style = document.createElement('style')
        style.setAttribute('data-plugin-css', 'dsh-bili-watch')
        style.textContent = CSS + `
[data-bl-overlay]{position:fixed;top:var(--dsh-frame-overlay-top,calc(var(--dsh-frame-top-clearance,0px) + 20px));left:0;right:0;z-index:9999;display:flex;align-items:center;gap:10px;padding:9px 16px;background:#fffbeb;color:#7c2d12;border-bottom:1px solid #fcd34d;border-left:4px solid #f59e0b;font-size:13px;box-shadow:0 1px 3px rgba(0,0,0,.06);}[data-bl-btn='primary']{background:#f59e0b;border-color:#f59e0b;color:#fff;font-weight:600;}[data-bl-btn='primary']:hover{background:#d97706;}[data-bl-btn='ghost']{border-color:transparent;color:#92400e;}[data-bl-btn='ghost']:hover{background:rgba(146,64,14,.08);}
[data-bl-overlay-text]{flex:1;}
[data-bl-activation]{display:flex;flex-direction:column;gap:8px;padding:12px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.18));border-radius:8px;background:var(--dsw-alias-bg2,rgba(255,255,255,.04));}
`
        document.head.appendChild(style)
        if (typeof ctx.effect === 'function') ctx.effect(() => () => style.remove(), 'dsh-bili-watch: 面板样式')

        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots) return

        // ① 插件详情页配置区（原有）
        slots.inject('plugins.bundle.config', () => slots.register(
          { name: 'plugins.bundle.config', key: PKG },
          Panel,
        ))

        // ② 启用指引（用户从插件列表点「启用」后渲染）
        slots.inject('plugins.bundle.activation', () => slots.register(
          { name: 'plugins.bundle.activation', key: PKG },
          ActivationGuide,
        ))

        // ③ 缺依赖横幅（全页浮层）
        slots.inject('shell.overlay', () => slots.register(
          { name: 'shell.overlay', id: 'bili-watch.overlay' },
          OverlayBanner,
        ))

        // ④ 设置页双面板：注册/注销跟着 showInSettings 走（组件返回 null 删不掉左侧 tab）
        let settingsReg = null
        const syncSettings = (on) => {
          if (on) {
            if (settingsReg) return
            slots.inject('settings.section', () => {
              settingsReg = slots.register(
                { name: 'settings.section', id: 'bili-watch', order: 32, label: 'bili-watch' },
                Panel,
              )
              return settingsReg
            })
          } else if (settingsReg) {
            try { settingsReg() } catch {}
            settingsReg = null
          }
        }
        try { window.__biliWatchSyncSettings = syncSettings } catch {}
        statusOnce()
          .then((j) => { if (!j) return; syncSettings(!!(j.ok && j.data.ui?.showInSettings !== false)) })
          .catch(() => {})
      },
    }
  },
})
