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

function fmtDelLocation(l) {
  const state = { deleted: '已删除', failed: '清除失败', absent: '本来就不存在', remaining: '仍有残留', kept: '保留未动' }[l && l.state] || (l && l.state) || '结果未知'
  const why = l && l.why ? `：${l.why}` : ''
  const path = l && l.path ? `（${l.path}）` : ''
  return `${(l && (l.label || l.id)) || '位置'}${path}（${state}${why}）`
}
function fmtDelResult(r) {
  const id = (r && r.id) || '未知项'
  const state = { deleted: '已删除', partial: '部分完成', failed: '删除失败', skipped: '未删除' }[r && r.status] || (r && r.status) || '结果未知'
  let text = `${id}：${state}${r && r.why ? `（${r.why}）` : ''}`
  const locs = r && Array.isArray(r.locations) ? r.locations : []
  if (locs.length) text += `；位置：${locs.map(fmtDelLocation).join('、')}`
  const remaining = r && Array.isArray(r.remaining) ? r.remaining : []
  if (remaining.length) {
    const rem = remaining.map((x) => `${(x && (x.label || x.id)) || '残留'}${x && x.path ? `（${x.path}）` : ''}${x && x.why ? `：${x.why}` : ''}`).join('、')
    text += `；残留：${rem}`
  }
  const kept = r && Array.isArray(r.kept) ? r.kept : []
  if (kept.length) {
    const keptTxt = kept.map((x) => `${(x && (x.label || x.id)) || '保留项'}${x && x.path ? `（${x.path}）` : ''}${x && x.why ? `：${x.why}` : ''}`).join('、')
    text += `；保留未动：${keptTxt}`
  }
  // 凭证删除结果仍有残留时提示登录可能继续有效；
  //   按凭证本项结果判断，其他依赖失败的混合批量不会误报。
  if (credResultHasResidual(r)) text += '；登录状态可能仍然有效'
  return text
}
// 面板首批收尾：删除回执里「凭证」这一项的规则，单项删除与批量清理共用同一处。
function deleteCredResult(d) {
  const results = d && Array.isArray(d.results) ? d.results : []
  return results.find((r) => r && r.id === 'credential') || null
}
function credResultHasResidual(r) {
  return !!(r && r.id === 'credential' && (r.status === 'partial' || r.status === 'failed')
    && Array.isArray(r.remaining) && r.remaining.length > 0)
}
function credResultCleared(r) {
  if (!r || r.id !== 'credential') return false
  if (r.status === 'deleted') return true
  if (r.status === 'partial') return Array.isArray(r.locations) && r.locations.some((l) => l && l.state === 'deleted')
  return false
}
// 凭证至少有一处真被清掉（deleted，或 partial 里有已删除的位置）；旧形状回执看 deleted 列表。
//   failed / skipped 什么都没删，凭证事实没变，不作废旧登录检查结论。
function credentialClearedByReceipt(d) {
  const r = deleteCredResult(d)
  if (r && credResultCleared(r)) return true
  return !!(d && Array.isArray(d.deleted) && d.deleted.includes('credential'))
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
  const results = d && Array.isArray(d.results) ? d.results : []
  if (results.length) return results.map(fmtDelResult).join('；')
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

// 保留明细可以指文件或范围，只显示处置层提供的名称与原因。
function fmtSkippedNote(d) {
  const skipped = Array.isArray(d && d.skipped) ? d.skipped : []
  if (!skipped.length) return ''
  const one = (s) => {
    if (s && typeof s === 'object') return `${s.name || s.id || '（未命名）'}${s.why ? `（${s.why}）` : ''}`
    return String(s)
  }
  const list = skipped.slice(0, 3).map(one).join('、')
  const more = skipped.length > 3 ? ` 等 ${skipped.length} 项` : ''
  return `保留 ${skipped.length} 项（${list}${more}）`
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

// 面板级占用判据：正在下载，或 /status 报来了跨进程锁（issue #11 / #19）。
// 锁对象存在就按占用处理，即使 pid 缺失也不能当成「没锁」；按钮禁用只读这里，
// 真正的拒绝仍在后端。用同一个判据可避免「文案说占用、按钮还能点」。
function operationLocked(st) {
  if (anyDownloading(st && st.downloading)) return true
  const lk = st && st.lock
  return !!(lk && typeof lk === 'object')
}

// 面板消费后端 actions（唯一资格来源）的统一入口。字段缺失时（旧后端/旧夹具）
// 才退回旧的显示口径；只要 actions 存在，就不再拿 row.ok/removable/installable 重算。
function actionGate(d, kind) {
  const a = d && d.actions && d.actions[kind]
  if (!a || typeof a !== 'object') return null
  const allowed = a.allowed === true
  const busy = a.busy === true
  const why = !allowed
    ? (a.why || (busy ? a.busyWhy : '') || '')
    : (busy ? (a.busyWhy || a.why || '') : '')
  return { allowed, busy, enabled: allowed && !busy, why, legacy: false }
}
function legacyDownloadGate(d) {
  if (!d || d.ok) return { allowed: false, busy: false, enabled: false, why: '', legacy: true }
  if (d.na) return { allowed: false, busy: false, enabled: false, why: '', legacy: true }
  if (d.id === 'credential') return { allowed: false, busy: false, enabled: false, why: '', legacy: true }
  if (d.installable === false) return { allowed: false, busy: false, enabled: false, why: '', legacy: true }
  return { allowed: true, busy: false, enabled: true, why: '', legacy: true }
}
function legacyDeleteGate(d) {
  if (!d) return { allowed: false, busy: false, enabled: false, why: '', legacy: true }
  if (d.id === 'credential') {
    const ok = !!d.ok
    return { allowed: ok, busy: false, enabled: ok, why: ok ? '' : '仅有效的登录凭证可清除', legacy: true }
  }
  if (!d.removable) return { allowed: false, busy: false, enabled: false, why: d.removableWhy || '不在插件目录内', legacy: true }
  return { allowed: true, busy: false, enabled: true, why: '', legacy: true }
}
function downloadGate(d) {
  return actionGate(d, 'download') || legacyDownloadGate(d)
}
function deleteGate(d) {
  return actionGate(d, 'delete') || legacyDeleteGate(d)
}
function canDownloadRow(d) {
  return downloadGate(d).enabled
}
function canDeleteRow(d) {
  return deleteGate(d).enabled
}
function deleteRowLabel(d) {
  const a = d && d.actions && d.actions.delete
  if (a && typeof a === 'object') {
    if (!a.allowed) return a.why || '不可清理'
    if (a.busy) return a.busyWhy || a.why || '暂时忙碌'
    if (a.residue === false) return '无可清理项'
    return '可清理'
  }
  if (!d || !d.removable) return (d && d.removableWhy) || '不在插件目录内'
  return d.ok ? '可清理' : '无可清理项'
}
function downloadRowLabel(d) {
  const a = d && d.actions && d.actions.download
  if (a && typeof a === 'object') {
    if (!a.allowed) return a.why || '不可下载'
    if (a.busy) return a.busyWhy || a.why || '暂时忙碌'
    return ''
  }
  return ''
}
function credentialResidueText(d) {
  const r = d && d.credentialResidue
  if (!r || !Array.isArray(r.locations) || !r.locations.length) return ''
  const stateText = { ok: '可用', incomplete: '不完整', 'bad-json': '格式损坏', unreadable: '读不出', missing: '不存在' }
  const locs = r.locations.map((l) => `${l && (l.label || l.id) || '位置'}：${stateText[l && l.state] || (l && l.state) || '状态未知'}`).join('；')
  return `${r.present === true ? '凭证仍有残留' : '凭证无残留'}（${locs}）`
}

// 转写设备提示只读后端给出的 GPU 状态，不在面板里用 deviceCount/dllReady 重新推断。
// 未知/未检出/不适用都不得说成“无卡”或“缺库”；没有状态时保留保守文案。
function gpuDeviceNote(st) {
  const gpu = st && st.gpu
  const cuda = st && Array.isArray(st.deps) ? st.deps.find((d) => d && d.id === 'cuda') : null
  const state = (gpu && gpu.state) || (cuda && cuda.state)
  if (state === 'not_applicable') return '本平台不支持 GPU 运行库，开了也走 CPU。'
  if (state === 'not_detected') return '未检出 NVIDIA 显卡，开了也走 CPU。'
  if (state === 'unknown') return '显卡/运行库状态探测异常，开了可能仍走 CPU——见上方「GPU 运行库」那一行。'
  if (state === 'missing') return '有卡，但 GPU 运行库没装好——见上方「GPU 运行库」那一行。'
  if (state === 'ready') return '有卡且运行库就绪时比 CPU 约快 2 倍。'
  return 'GPU 运行库状态未知——见上方「GPU 运行库」那一行。'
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

// 第二阶段（FFmpeg 贯通）：安装器最近一次结果（后端 deps[].install）。
//   status: ok 已安装 / skipped 已存在且复检通过 / failed 失败 / guide 需自行安装（如 macOS 指引）。
//   失败细节仍由 data-bl-fail 的 note+tail 原样展示，这里不重复 note，只给状态与时间。
const INSTALL_STATUS_TEXT = { ok: '已安装', skipped: '已存在，已跳过', failed: '安装失败', guide: '需自行安装' }
function installLineText(install) {
  if (!install || typeof install !== 'object') return ''
  const st = INSTALL_STATUS_TEXT[install.status] || '结果未知'
  const time = install.at ? `，${fmtTime(install.at)}` : ''
  const note = (install.status === 'guide' && install.note) ? `：${install.note}` : ''
  return `最近一次安装：${st}${note}${time}`
}
// ffmpeg 行的 ffprobe 可选件：Windows 上 ffprobe 是可选件，失败不影响 ffmpeg 可用；
//   Linux 上 ffprobe 失败是硬失败（optional=false），照实说不可用。
function installFfprobeNote(install, id) {
  if (id !== 'ffmpeg' || !install || !install.ffprobe) return ''
  const fp = install.ffprobe
  if (fp.ok !== false) return ''
  const why = fp.note ? `：${fp.note}` : ''
  return fp.optional === false
    ? `ffprobe 不可用${why}`
    : `ffprobe 可选件未就绪（不影响 ffmpeg，缺时长信息）${why}`
}

// C7：下载互斥原来只有按钮置灰和一个 title，用户看不出「谁占着」。
//   /status 的 downloading 是正在跑的目标 id 列表，download.why 是「为什么量不到进度」，
//   两者拼成一句话；没有下载在跑就不占版面。与后端 downloadConflict 的全局互斥同口径。
function lockNote(st) {
  // issue #11 问题 3：跨进程锁优先读 /status.data.lock（后端复用 downloadLockBusy()）。
  //   老宿主回包没这个字段时，退回原来的 downloading 那一句，不编「没有锁」。
  const lk = st && st.lock
  if (lk && typeof lk === 'object') {
    if (lk.pid == null) return '锁文件在，但读不出占用方（pid 缺失），其它下载与清理暂不可用'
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

/**
 * 缓存子系统初始化失败时的不可用态（后端 /status 的 cache.initFailed === true）。
 *   必须替代整块占用/条目数字——否则 j.cache?.bytes ?? 0 会把失败显示成「0 B / 0 项」空缓存，
 *   比明确的报错更坏。这里只说不可用 + 原因，不渲染任何字节数/文件数。
 */
function cacheInitFailedNode(h, cache, pickDir) {
  const why = String((cache && cache.why) || '缓存目录无法初始化')
  // 失败态整块替代正常态：只给不可用提示 + 原因 + 改位置自救按钮，
  //   绝不再渲染 skipReason / 位置 / 三数那些正常态行（否则会漏出 init-unavailable 与「(未设置)」）。
  return h('div', { 'data-bl-row': '', 'data-bl-cache-init-failed': '' },
    h('span', { 'data-bl-name': '' }, '缓存目录不可用'),
    h('span', { 'data-bl-detail': '', style: { color: '#b36b00' } }, why),
    h('button', { 'data-bl-btn': '', 'data-bl-cache-pick': '', onClick: pickDir }, '改位置…'))
}

// 1228 第2条：取占用失败时是否静默，抽成具名纯函数供判据真求值。
//   只有确认是初始化失败（不可用态已把原因呈现）才静默；预览超时/500/预览出错、
//   以及 status 还没读到（null）时都要弹错，不能让用户看到三数空白且一句解释都没有。
function shouldSilenceFactsError(status) {
  return status?.cache?.initFailed === true
}

function clearAllConfirmWording(deleteMode) {
  if (deleteMode === 'recycle') return '移入回收站的文件仍占用磁盘空间，可从回收站还原'
  if (deleteMode === 'permanent') return '将永久删除，不可恢复'
  return '移入回收站的文件仍占用磁盘空间，可从回收站还原'
}

// 旧缓存确认框标题同样跟 deleteMode 走：写死「不可逆」在回收站档是假话
//   （与 0.4.11 的 clearAllLabel/clearAllConfirmWording 同一个毛病）。
function legacyClearTitle(deleteMode) {
  if (deleteMode === 'recycle') return '确认清理旧缓存（可从回收站还原）'
  if (deleteMode === 'permanent') return '确认清理旧缓存（不可恢复）'
  return '确认清理旧缓存（可从回收站还原）'
}

// 2026-12-05 2123 第一件：旧缓存状态区在无发现时区分「检查失败」与「真的没有」。
//   整体检查失败(checkFailed)不是「未发现」，且不能暴露原始异常文本；提示可重试。
//   具名纯函数供判据 compile 真求值，避免只断字面量的纸老虎。
function legacyStatusNote(cache) {
  if (cache?.checkFailed === true) return '本次旧缓存检查失败，可以重试；这不代表没有旧缓存'
  if (cache?.facts?.clean === true) return '本次未发现旧缓存位置。'
  return '本次未发现旧缓存位置（部分位置未能检查完整，见下）。'
}

// 2026-12-05 2123 第三件：旧缓存勾选取消再勾回时，必须从预览原条目按 id 取回完整对象
//   （尤其 confirmToken），否则提交时 token=undefined 被服务端判 stale 拒绝。
//   具名纯函数供判据真跑「取消→勾回→提交只带原始凭据」，避免断 JSX 字面量的纸老虎。
// 旧缓存的初始勾选：整根走原有默认清理路径；部分项可能混有自放文件，必须由用户看着清单主动勾选。
//   与 toggleOldPick 同形（id+confirmToken），不引入新的归属判断。
function defaultOldPick(clearable) {
  return (Array.isArray(clearable) ? clearable : [])
    .filter((x) => x && x.kind === 'whole')
    .map((x) => ({ id: x.id, name: x.name, kind: x.kind, confirmToken: x.confirmToken }))
}

function toggleOldPick(prev, x, clearable) {
  if (prev.some((p) => p.id === x.id)) return prev.filter((p) => p.id !== x.id)
  const orig = (Array.isArray(clearable) ? clearable : []).find((c) => c.id === x.id) || x
  return [...prev, { id: orig.id, name: orig.name, kind: orig.kind, confirmToken: orig.confirmToken }]
}

// 批次4 面板接通：按单元/批次清理的三个具名纯函数，供判据真求值（不靠断 JSX 字面量的纸老虎）。
// 标题跟 deleteMode 走，写死「不可恢复」在回收站档是假话（同 clearAllLabel / legacyClearTitle 的毛病）。
function genClearTitle(deleteMode, family) {
  const title = family === 'bv' ? '按 BV / 分 P / 帧批次清理'
    : family === 'other' ? '清理搜索、热门与本地缓存' : '按单元/批次清理'
  return `${title}（${deleteMode === 'permanent' ? '不可恢复' : '可从回收站还原'}）`
}
// 勾选键就是 entryToken（name|fp），自包含：取消再勾回原样带回，不会因重排/替换丢 token。
// 2026-12-08：此函数此前只在示例里出现过、模块内实际没有定义，openGenPreview 一运行就
//   ReferenceError: entryToken is not defined。补上定义，形态与后端 uniqFrozenFiles 的
//   冻结文件键一致（name + fp 两段，'|' 分隔，fp 缺省为空串）。
const entryToken = (e) => `${(e && e.name) || ''}|${(e && e.fp) || ''}`
function toggleGenPick(prev, token) {
  return prev.includes(token) ? prev.filter((t) => t !== token) : [...prev, token]
}
function genExtrasInSelection(preview, tokens) {
  const selected = new Set(tokens)
  const entries = (preview?.entries || []).filter((entry) => selected.has(entryToken(entry)))
  if (preview?.family === 'bv') {
    const allowed = new Set(entries.flatMap((entry) => entry.contents?.foreign || []))
    return (preview.foreign || []).filter((file) => allowed.has(file.name))
  }
  const prefixes = entries.map((entry) => entry.name + '/')
  return (preview?.foreign || []).filter((file) => prefixes.some((prefix) => file.name.startsWith(prefix)))
}
// 面板合计和提交共用这份选择。同一文件被视频、分 P 和批次重复覆盖时只算一次。
function scopeSelection(preview, tokens, extraPick, sourcePick) {
  const selected = new Set(tokens)
  const entries = preview.entries.filter((entry) => selected.has(entryToken(entry)))
  const planned = new Map(entries.flatMap((entry) => entry.members.map((file) => [file.name, file.bytes])))
  const extras = genExtrasInSelection(preview, tokens)
  const extraTokens = []
  for (const file of extras) {
    if (!extraPick.includes(file.token)) continue
    planned.set(file.name, file.bytes)
    extraTokens.push(file.token)
  }
  const sources = new Set()
  const sourceTokens = []
  for (const src of preview.sources || []) {
    // 每个依赖批次都应在所选范围内，且没有另行保留的成员。
    if (!src.deps.length || !src.deps.every((dep) => dep.cause === 'ok' &&
      entries.some((entry) => dep.name === entry.name || dep.name.startsWith(entry.name + '/')) &&
      !extras.some((file) => file.name.startsWith(dep.name + '/') && !planned.has(file.name)))) continue
    sources.add(src.token)
    if (!sourcePick.includes(src.token)) continue
    planned.set(src.name, src.bytes)
    sourceTokens.push(src.token)
  }
  const bytes = [...planned.values()].reduce((total, size) => total + Number(size || 0), 0)
  return { extras, extraTokens, sources, sourceTokens, files: planned.size, bytes }
}

// 回执按实际处置说人话：删除数 / 失败 / 回收站跳过 / 确认后内容变化 / 单元外活锁提示，
//   一律只读后端回执字段，不猜、不把 outsideNote 说成本次清理对象。
function fmtGenClearMsg(d, j, fmt, legacy = false) {
  // X06-F13（K4）：回执里的 why 可能来自底层异常（含绝对路径/长文本）。展示前统一脱敏限长，
  //   保留正常短诊断（如「正在被占用」「部分失败」）；服务端也会在回包前做同口径处理。
  const safeWhy = (v) => {
    let s = String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
    s = s.replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\s"'<>|，。；：、）)]+/g, '$ABS')
    s = s.replace(/(^|[\s(（:：=])\/(?:[^\s"'<>|，。；：、）)]+)/g, '$1$ABS')
    s = s.replace(/\b(sessdata|bili_jct|buvid3|buvid4|cookie)\b\s*[=:：]\s*[^\s;，,；]+/gi, '$1=[redacted]')
    return s.length > 160 ? s.slice(0, 159) + '…' : s
  }
  const oldSkipped = Array.isArray(d?.skipped) ? d.skipped : []
  const direct = d?.direct?.length || 0
  const recycled = d?.recycled?.length || 0
  const oldRemoved = legacy ? direct + recycled : Number(d?.removed || 0)
  const r = d?.receipt || {
    removedFiles: oldRemoved, removedItems: legacy ? Number(d?.removed || 0) : null, bytes: d?.bytes,
    directFiles: direct, recycledFiles: recycled || (d?.mode === 'recycle' && !Array.isArray(d?.recycled) ? oldRemoved : 0),
    changed: oldSkipped.filter((s) => s?.kind === 'changed' || (legacy && !s?.kind)),
    empty: oldSkipped.filter((s) => s?.kind === 'empty' && s.scope !== 'confirmation'),
    retained: oldSkipped.filter((s) => !['changed', 'empty', 'overflow'].includes(s?.kind) && (!legacy || s?.kind)),
    failed: d?.failed || [], overflow: d?.overflow || d?.skippedOverflow, needRepreview: d?.needRepreview,
  }
  const messages = []
  const size = (bytes) => Number(bytes || 0) < 1024 ? `${Number(bytes || 0)} B` : fmt(Number(bytes || 0))
  if (j?.ok === false && j.why) messages.push(safeWhy(j.why))
  const emptyShells = Array.isArray(r.empty) ? r.empty : []
  const emptyRemoved = Array.isArray(r.emptyRemoved) ? r.emptyRemoved : []
  const hasDetails = r.removedFiles || emptyRemoved.length || r.changed.length || r.retained.length || r.failed.length || r.overflow?.count
  // The root endpoint supplies its shared TS heading; scoped/older servers retain their own receipt.
  const rootHeading = d?.manualRoot?.protocol === 'dsh.manual-root-cleanup.facts' && d.manualRoot.version === 1 && d.manualRootSummary
  if (rootHeading) messages.push(rootHeading)
  else if (r.removedFiles > 0) {
    const items = r.removedItems === null ? '' : `（涉及 ${r.removedItems} 个条目）`
    messages.push(`已清理 ${r.removedFiles} 个文件 / ${size(r.bytes)}${items}`)
  } else if (j?.ok === true && !hasDetails && emptyShells.length) {
    messages.push('没有可清理的条目（仅剩空目录，已保留）')
  } else if (j?.ok === true && d?.clearState === 'empty' && !hasDetails) {
    messages.push('没有可清理的条目')
  } else if (hasDetails || !messages.length) messages.push('没有删除任何文件')
  if (r.directFiles) messages.push(`${r.directFiles} 个文件已直接删除`)
  if (r.recycledFiles) messages.push(`${r.recycledFiles} 个文件已移入回收站，可还原`)
  const describe = (list) => list.slice(0, 3).map((s) => typeof s === 'string' ? s :
    `${s.name || '未命名'}${s.why ? `（${safeWhy(s.why)}）` : ''}`).join('、') + (list.length > 3 ? ' 等' : '')
  if (r.changed.length) messages.push(`${r.changed.length} 项因预览后内容变了或已消失，未处置（${describe(r.changed)}）`)
  if (emptyRemoved.length) messages.push(`已移除空目录 ${emptyRemoved.length} 项（${describe(emptyRemoved)}）`)
  if (emptyShells.length) messages.push(`空目录未清理 ${emptyShells.length} 项（${describe(emptyShells)}）`)
  if (r.retained.length) messages.push(`保留 ${r.retained.length} 项（${describe(r.retained)}）`)
  if (r.failed.length) messages.push(`${r.failed.length} 项删不掉（${describe(r.failed)}）`)
  if (r.overflow?.count) messages.push(`回收站空间不足跳过 ${r.overflow.count} 项 / ${size(r.overflow.bytes)}，已原处保留`)
  if (!rootHeading && (d?.needRepreview || r.needRepreview || r.changed.length) && !messages.some((m) => m.includes('请重新预览'))) messages.push('请重新预览')
  if (d?.outsideNote) messages.push(safeWhy(d.outsideNote))
  return messages.join('；')
}

/**
 * 占用 X / 预计可清空 Y / 未计入 Z 都由后端 cacheBreakdown 给出。面板概要单独展示同一份占用，
 *   详情可省略 X。Z = X − Y，差额沿用后端统计。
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
    o.showOccupied === false ? null : h('div', { 'data-bl-row': '' },
      h('span', { 'data-bl-name': '' }, '当前占用'),
      h('span', { 'data-bl-detail': '', 'data-bl-fact-x': '' }, `${fmt(X)} / ${Number(b.occupied?.files || 0)} 个文件`)),
    h('div', { 'data-bl-row': '' },
      h('span', { 'data-bl-name': '' }, '预计可清空'),
      h('span', { 'data-bl-detail': '', 'data-bl-fact-y': '' }, `${fmt(Y)} / ${Number(b.removable?.count || 0)} 项`)),
    h('div', { 'data-bl-row': '' },
      h('span', { 'data-bl-name': '' }, '未计入清空范围'),
      h('span', { 'data-bl-detail': '', 'data-bl-fact-z': '' }, `${fmt(Z)} / ${Number(b.unrecognized?.files || 0)} 个文件`)),
    h('div', { 'data-bl-row': '' },
      h('span', { 'data-bl-name': '' }, '运行日志'),
      h('span', { 'data-bl-detail': '', 'data-bl-fact-logs': '' }, `${fmt(L)} / ${LF} 个文件`)),
  ]
  // X-12 P1-F3：枚举失败不得伪装「可清 0」；明说统计不完整，三数不是完整值。
  if (b.enumerateError) {
    rows.push(h('div', { 'data-bl-note': '', 'data-bl-fact-incomplete': '', style: { color: '#c0392b' } },
      `当前缓存目录未能完整统计（${b.enumerateError.code}）。请检查权限或占用后重试。`))
  }
  rows.push(h('div', { 'data-bl-note': '' },
    '以上按当前缓存目录统计。「彻底清空」须核实专用缓存目录，以确认清单为准。按项清理请看弹框里的「待清理」。'))
  // 归档结果按真实状态分档：没跑过/全完成/有跳过或冲突/有错误，四档文案不同，
  //   绝不无条件说「已归档」——那会把没跑或失败说成成功。
  let archiveNote = '运行日志单独统计；旧 cache/_logs 里的历史日志保留原字节，没有被删除'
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
  // 总占用(dirStat)递归全树含通用 URL 单元(_tasks)，但保留天数与自动上限只作用于自动管理范围；
  //   要释放这部分空间得点「按单元/批次清理」。只陈述现有行为，不加开关、不加轮询统计。
  rows.push(h('div', { 'data-bl-note': '', 'data-bl-fact-tasks-note': '' },
    '总占用包含通用 URL 单元；保留天数与自动上限只作用于自动管理范围。要释放这部分空间，请用「按单元/批次清理」。'))
  if (Z !== 0 || count > 0) {
    // 不写「另有 N 项没列出」：count 来自 skipped.length（读失败会让同一路径记两次），
    //   listCount 来自 unknownFiles.length，两者相减给不出「未列出的唯一文件数」。
    //   可勾选清单的项数上面那一行已经显示，这里不再重复。
    const tail = listCount > 0 ? `其中有 ${listCount} 个文件列在未识别归属清单。` : ''
    rows.push(h('div', { 'data-bl-note': '', 'data-bl-fact-note': '' },
      `未计入的大小为「当前占用」减去「预计可清空」。${tail}`))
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
  // #23：cuda 的 unknown / not_detected / not_applicable 不算缺（missing 才计）；
  //   非 cuda 行没有 missing 字段，缺省视为 true，凭证行旧口径不变。
  return (deps || []).filter((d) => d && !d.ok && !d.na && d.installable !== false && d.missing !== false)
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

// Follow only receipts returned to this click. An old failure, or another window’s run,
// is not evidence that this operation finished.
function followDownload(msg, status) {
  if (!msg?.downloads) return msg
  const downloads = msg.downloads.map((item) => {
    if (!['waiting', 'running'].includes(item.state)) return item
    const run = status.downloadRuns?.[item.target]
    if (run?.runId === item.runId && item.runId) return { ...item, state: run.state, note: run.note }
    return { ...item, state: 'unknown' }
  })
  return { ...msg, downloads }
}
function downloadNotice(msg) {
  const lines = msg.downloads.map(({ target, state, note }) =>
    state === 'ok' ? `${target}：本次下载完成，复检通过。`
      : state === 'failed' ? `${target}：本次下载失败：${note || '原因未知'}。可重试。`
      : state === 'running' ? `${target}：正在下载或复检，退出宿主会中断。`
      : state === 'waiting' ? `${target}：请求已受理，等待本次结果。`
      : `${target}：未取得本次结果，请查看依赖状态和日志。`)
  return [...lines, ...msg.refused].join('；')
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
      let r, text
      try {
        r = await fetch(API + p, { credentials: 'same-origin', signal: guard.signal, ...init })
        // fetch 在收到响应头时就会完成；响应体读完前不能撤掉超时。
        text = await r.text()
      } catch (e) {
        // AbortError 在浏览器里名字可能被包装，两种都判；文案给人看，不给英文异常名
        const aborted = e?.name === 'AbortError' || /abort/i.test(String(e?.message || ''))
        throw new Error(aborted ? `请求超时（${REQ_TIMEOUT_MS / 1000} 秒无响应）：${p}` : `连不上插件服务（${p}）：${String(e?.message || e)}`)
      } finally {
        guard.done()
      }
      // 先取文本再自己 parse：非 JSON 的响应体（HTML 错误页 / 空体）只会落到下面那条分支，
      //   不会像以前那样把 SyntaxError 弹给用户。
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
[data-bl-dot="unknown"]{background:#b58b00;}
[data-bl-dot="unknown"]~[data-bl-detail]{opacity:.85;}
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
/* 缓存区在设置侧栏和插件详情中宽度不同，按钮按所在容器排布。 */
[data-bl-cache-management]{container:bl-cache / inline-size;min-width:0;overflow-wrap:anywhere;}
[data-bl-cache-management] [data-bl-btn]:disabled{opacity:.45;cursor:not-allowed;}
[data-bl-cache-management] [data-bl-btn]:focus-visible{outline:2px solid currentColor;outline-offset:2px;}
[data-bl-cache-rules]{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;}
[data-bl-cache-rules] label{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;}
[data-bl-cache-actions]{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:2px 0;}
[data-bl-cache-actions] [data-bl-btn],[data-bl-cache-danger] [data-bl-btn]{min-height:30px;font-weight:600;}
[data-bl-cache-actions] [data-bl-manual-clean]:enabled{background:#2163c4;border-color:#2163c4;color:#fff;}
[data-bl-cache-actions] [data-bl-manual-clean]:enabled:hover{background:#174e9f;}
[data-bl-cache-actions] [data-bl-manual-clean]:focus-visible{outline-color:#4285e5;}
[data-bl-cache-more-body] > [data-bl-cache-actions]{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:stretch;}
[data-bl-cache-more-body] > [data-bl-cache-actions] [data-bl-btn]{min-width:0;white-space:normal;padding-inline:6px;}
[data-bl-cache-danger]{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;padding:8px 10px;border:1px solid rgba(217,65,60,.45);border-radius:7px;background:rgba(217,65,60,.06);font-size:12px;}
[data-bl-cache-danger] [data-bl-clear-all]{border-color:#d04a42;color:#b42318;color:color-mix(in srgb,#ee3630 68%,currentColor);}
[data-bl-cache-danger] [data-bl-clear-all]:enabled:hover,[data-bl-cache-management] [data-bl-clear-confirm]:enabled{background:#b42318;border-color:#b42318;color:#fff;}
@container bl-cache (max-width:475px){
  [data-bl-cache-more-body] > [data-bl-cache-actions]{grid-template-columns:1fr;}
  [data-bl-cache-danger]{flex-direction:column;align-items:stretch;}
}
[data-bl-cache-more] > summary,[data-bl-video-details] > summary{cursor:pointer;padding:4px 0;}
[data-bl-cache-more][open] > summary,[data-bl-video-details][open] > summary{margin-bottom:6px;}
[data-bl-cache-more-body]{display:flex;flex-direction:column;gap:6px;}
[data-bl-video-row] > [data-bl-row]{flex-wrap:nowrap;}
[data-bl-video-label]{flex:1;min-width:0;overflow-wrap:anywhere;}
[data-bl-video-label] > small{display:block;color:var(--dsw-alias-label-tertiary,#8a9099);}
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
    // C206：清理回显按实际大小显示——不足 1024 字节直接报 B，其余交给量级格式化，
    //   与 CLI 的容量口径同源。下载进度与依赖体积同样走 fmtBytes。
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

- 模型快照不完整：看依赖目录（或插件安装目录）下的 .hf-home，按 snapshots/<sha>/ 判。快照完整 = model.bin、config.json、tokenizer.json、vocabulary.txt 四个文件齐，且 model.bin 不小于 4 亿字节；四个齐但体积不足、或缺文件 = 有一半；目录不在、或 hub 下没有 models-- 开头的目录 = 没有。读不出来就写读不出来和错误码，不要当成没有。缺或不足时重跑命令是 fetch-deps model --force，但不要自己跑，列出来问。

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

- 模型没下全：看依赖目录（或插件安装目录）下的 .hf-home，按 snapshots/<sha>/ 判。快照完整 = model.bin、config.json、tokenizer.json、vocabulary.txt 四个文件齐，且 model.bin 不小于 4 亿字节；四个齐但体积不足、或缺文件 = 有一半；目录不在、或 hub 下没有 models-- 开头的目录 = 没有。读不出来就写读不出来和错误码，不要当成没有。缺或不足时重跑命令是 fetch-deps model --force，但不要自己跑，列出来问。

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

- 插件没加载：看 DSH 的插件列表里 dsh-bili-watch 是否显示为启用。如果面板已经渲染出来且有「运行依赖」区，把那七行的名字与状态原样贴出来（其中一行是 B 站登录凭证，它在面板上和别的不太一样）。model 行是红的时候，按 .hf-home 下 snapshots/<sha>/ 判模型快照完整不完整：model.bin、config.json、tokenizer.json、vocabulary.txt 四个文件齐且 model.bin 不小于 4 亿字节才算完整；缺文件或体积不足报「有一半：缺什么或只有 X MB」，目录不在报「没有」。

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
      const dlGate = downloadGate(d)
      const delGate = deleteGate(d)
      // actions 自带 busy 语义；只有旧后端缺 actions 时才把全局锁补到按钮上。
      const canDownload = dlGate.enabled && (!dlGate.legacy || !locked)
      const canDelete = delGate.enabled && (!delGate.legacy || !locked)
      const dlReason = !dlGate.enabled ? dlGate.why : (dlGate.legacy && locked ? '已有下载在跑，等它结束再点' : '')
      const delReason = !delGate.enabled ? delGate.why : (delGate.legacy && locked ? '已有下载在跑，等它结束再点' : '')
      // 显示范围沿用现有 UI：只有缺项才显示下载入口；资格只由 actions 决定。
      const showDownload = d.id !== 'credential' && !d.ok && !d.na && d.installable !== false
      const showDelete = d.id === 'credential' || d.removable || !!(d.actions && d.actions.delete && d.actions.delete.residue === true)
      // #23：未知/未检出不是「正常缺失」。独立用 unknown 点（中性样式）并展示诊断 detail，
      //   不挂红色 data-bl-bad；macOS 的 not_applicable 仍走 na 灰显。
      const uncertain = d.state === 'unknown' || d.state === 'not_detected'
      const dot = (d.na || d.state === 'not_applicable') ? 'na' : (d.ok ? 'ok' : (uncertain ? 'unknown' : 'bad'))
      return h('div', { 'data-bl-row': '', 'data-bl-state': d.state || undefined },
        h('span', { 'data-bl-dot': dot }),
        h('span', { 'data-bl-name': '' }, d.name),
        depPathNote(d) ? h('span', { 'data-bl-note': '', 'data-bl-dep-note': '' }, depPathNote(d)) : null,
        h('span', { 'data-bl-detail': '' }, uncertain && !d.detail
          ? '状态未知，等待首次探测'
          : ((d.ok || d.na || uncertain) ? humanizeDetail(d.detail) : h('span', { 'data-bl-bad': '' }, d.detail))),
        d.id === 'credential' && credentialResidueText(d)
          ? h('div', { 'data-bl-note': '', 'data-bl-cred-residue': '' }, credentialResidueText(d))
          : null,
        // 第二阶段：最近一次安装结果与当前运行状态并列显示——行状态仍以当前来源为准，
        //   托管安装失败/跳过/需自行安装各自成行，不覆盖当前来源（PATH 可用时 ok 仍为 true）。
        d.install
          ? h('div', { 'data-bl-install': '', 'data-bl-install-id': d.id, 'data-bl-install-status': d.install.status || '', 'data-bl-note': '' },
            installLineText(d.install))
          : null,
        installFfprobeNote(d.install, d.id)
          ? h('div', { 'data-bl-install': '', 'data-bl-install-id': d.id, 'data-bl-install-fp': '', 'data-bl-note': '' },
            installFfprobeNote(d.install, d.id))
          : null,
        // 0.4.15 T3：下载失败的 outLog 末几行（后端 /status 的 deps[].fail），原样透出，不另写措辞。
        //   第二阶段：d.ok 为 true 时也显示（系统副本可用但托管安装失败），与当前状态并列。
        d.fail
          ? h('div', { 'data-bl-fail': '', 'data-bl-fail-id': d.id, 'data-bl-note': '' }, (busy ? '上次失败（非本次结果）：' : '最近一次失败：') + failRecordText(d.fail))
          : null,
        d.id === 'credential' ? null : h('span', { 'data-bl-size': '' }, d.na ? '—' : (d.ok ? fmtBytes(d.size) : d.estimate)),
        d.id === 'credential'
          ? h('button', { 'data-bl-btn': '', onClick: () => onDownload('login') }, d.ok ? '重新扫码' : '去扫码登录')
          : showDownload
            ? h('button', {
              'data-bl-btn': '',
              disabled: busy || !canDownload,
              title: !canDownload ? (dlReason || undefined) : undefined,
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
          ? h('button', { 'data-bl-btn': '', disabled: !canDelete, title: !canDelete ? (delReason || undefined) : undefined, onClick: () => onDelete(d.id) }, '清除凭证')
          : showDelete
            ? h('button', { 'data-bl-btn': '', disabled: !canDelete, title: !canDelete ? (delReason || undefined) : undefined, onClick: () => onDelete(d.id) }, '删除')
            : h('button', { 'data-bl-btn': '', disabled: true, title: delReason || d.removableWhy || '不在插件目录内' }, '删除'),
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
      const [dlg, setDlg] = React.useState(null) // 'download' | 'clean'
      const [cacheDlg, setCacheDlg] = React.useState(null) // 'manual' | 'video' | 'clearAll' | 'legacyClear' | 'genClear'
      const [cacheMore, setCacheMore] = React.useState(false)
      const [cacheFeedback, setCacheFeedback] = React.useState('')
      const [cacheMoreFeedback, setCacheMoreFeedback] = React.useState('')
      const [cachePending, setCachePending] = React.useState('')
      const cacheActionRef = React.useRef(null)
      const [manualMode, setManualMode] = React.useState(null)
      const [picked, setPicked] = React.useState([])
      // #23：区分默认勾选和用户手动勾选。
      //   默认勾选只在行仍是 missing 时有效；用户手选过的 id 记在这里，刷新成 unknown/not_detected 后仍保持勾选可发。
      const manualPickRef = React.useRef(new Set())
      // C236b：两步确认的预览数据。只在点按钮那一下向 /cache/preview 要，绝不进 8 秒轮询。
      const [allPreview, setAllPreview] = React.useState(null)
      // 0.4.11 三数：占用 X / 本次可删 Y / 认不出 Z。只在挂载与清理动作后取一次，
      //   绝不放进 load()（那是 8 秒轮询）。Z 可见时「16 MB / 0 项」这类 P0 第一眼就能看出。
      const [cacheFacts, setCacheFacts] = React.useState(null)
      const [cacheFactsError, setCacheFactsError] = React.useState('')
      // 1228 第2条：refreshFacts 的 catch 要判当前 status 是否 initFailed（不可用态已呈现才静默），
      //   用 ref 读最新 status，避免为省 useCallback 依赖又把相邻失败场景的提示吞掉。
      const statusRef = React.useRef(null)
      // 2026-12-04（1638 第二件）：彻底清空按空间边界整根收，includeUnknown 勾选通道退场。
      //   cacheFacts 仍用于三数展示（unrecognizedCount 那栏），但全清不再有「第二类勾选」的概念。
      // 2026-12-03 C+D：旧缓存区的预览/确认。oldPreview 是后端 legacy/preview 返回的
      //   clearable + skipped 清单，只在点按钮那一下取，绝不进 8 秒轮询。
      const [oldPreview, setOldPreview] = React.useState(null)
      const [oldPick, setOldPick] = React.useState([]) // 勾选的 {name,kind} 实际条目
      // 批次4 面板接通：按单元/批次清理的预览与勾选。genPreview 只在点按钮那一下取，绝不进 8 秒轮询；
      //   genPick 存 entryToken（name|fp），确认时原样带回 /gen/clear 核对，取消再勾回不丢 token。
      const [genPreview, setGenPreview] = React.useState(null)
      const [genPick, setGenPick] = React.useState([])
      const [genExtraPick, setGenExtraPick] = React.useState([])
      // B-2 共享源可选：BV 面板里 source.mp4 默认保留，只有用户逐项勾选才进删除候选。
      //   genSourcePick 存 preview.sources 项的 token（s{index}|{fp}），与 scope/extra 勾选独立。
      const [genSourcePick, setGenSourcePick] = React.useState([])
      const [videoPick, setVideoPick] = React.useState(null)
      // 批次4返修任务5b：预览时记下删除方式快照；执行前若当前 deleteMode 与快照不一致，
      //   要求重新预览（用户看到的是旧预览），避免确认框显示的删除方式与实际执行的不一致。
      const [genPreviewMode, setGenPreviewMode] = React.useState(null)
      // N-F2（2026-11-25）：确认时记下预览返回的稳定标识清单，二次 clear 带上它——
      //   服务端执行前逐个核对，确认之后新增/被换掉的文件不删（同数量同字节替换也认得出）。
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

      // 凭证被清掉后，旧登录状态与在途检查结果不再有效。
      //   两处触发共用：load 发现凭证指纹变化、删除回执确认凭证至少清掉一处。
      //   递增 req 让旧在途检查的回包对不上号，setLoginCheck(null) 让已显示的旧结论立刻消失。
      const invalidateLoginCheck = React.useCallback(() => {
        loginReqRef.current += 1
        loginBusyRef.current = false
        setChecking(false)
        setLoginCheck(null)
      }, [])

      // fresh=true 只由手点「刷新」传（服务端据此跳过 GPU 5 分钟缓存与 import 探针 30 秒缓存）。
      //   8 秒轮询、保存后回读、删依赖后回读都不传 —— 那些路径刚改过的东西各有自己的 reset，
      //   没必要每 8 秒起两个 python 子进程。
      // 发出、发布、主动操作是三个不同的时点。发出后台请求不能使前一轮永远无法发布；
      // 手刷/写后回读则从发出起就作废更早的整页快照（含错误），不等收到响应。
      const statusOrder = React.useRef({ issued: 0, published: 0, action: 0, pendingAction: 0, probe: -1 })
      const downloadClick = React.useRef(0)
      const downloadBarrier = () => { const order = statusOrder.current; order.action = ++order.issued }
      const load = React.useCallback(async (fresh = false, background = false) => {
        const order = statusOrder.current
        const seq = ++order.issued
        if (!background) order.pendingAction = order.action = seq
        try {
          const j = await jget(fresh ? '/status?fresh=1' : '/status')
          if (seq < order.action) return
          // 旧后端可缺字段或显式给 null，都不是第 0 轮。相同轮次只比已发布结果。
          const probe = j.ok ? j.data?.ffmpegProbeSeq : undefined
          const tagged = Number.isFinite(probe)
          if (tagged && probe < order.probe) return
          if (seq < order.published && !(fresh && tagged && probe > order.probe)) return
          // A slow manual FFmpeg probe may be fresher for FFmpeg, but cannot resurrect an older download.
          if (seq < order.published && JSON.stringify(j.data?.downloadRuns) !== JSON.stringify(statusRef.current?.downloadRuns)) return
          order.published = Math.max(order.published, seq)
          if (tagged) order.probe = probe
          if (j.ok) {
            setSt(j.data)
            setMsg((previous) => followDownload(previous, j.data))
            statusRef.current = j.data
            if (j.data.cache?.initFailed === true) {
              setCacheDlg((kind) => kind === 'legacyClear' ? kind : null)
              if (cacheActionRef.current?.preview && !cacheActionRef.current.legacy) cacheActionRef.current.cancelled = true
            }
            setErr('')
            // 0.4.21：凭证行指纹变了（重扫 / 清除 / 换凭证）→ 作废在途检查，
            //   清掉上一次结果，避免旧凭证的在途返回覆盖新状态。load 只读 /status，不发检查请求。
            // 指纹只取稳定字段：state / updatedAt / exists / missing。
            //   不能用 deps 行的 detail——它含 ageDays，跨午夜 8 秒轮询会误判凭证变更、清掉在途结果。
            const c = j.data.credential || {}
            const fp = `${c.state || ''}|${c.updatedAt || ''}|${c.exists === true}|${(c.missing || []).join(',')}`
            if (credFpRef.current !== null && credFpRef.current !== fp) invalidateLoginCheck()
            credFpRef.current = fp
            // 参数分层：初值取 /status 的 tuning / tuningDefaults / tuningRanges
            const tv = j.data.tuning || {}
            const td = j.data.tuningDefaults || {}
            const tr = j.data.tuningRanges || {}
            setTuneMeta({ defaults: td, ranges: tr })
            setAutoClean(j.data.cache?.autoClean !== false)
            setDeleteMode(String(j.data.cache?.deleteMode || 'permanent'))
            if (!dirtyRef.current) {
              setDays(String(j.data.cache?.days ?? 7))
              setMaxMb(String(j.data.cache?.maxMb ?? 2048))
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
          if (seq < order.action || seq < order.published) return
          order.published = seq
          setErr(String(e?.message || e))
        } finally {
          if (order.pendingAction === seq) order.pendingAction = 0
        }
      }, [invalidateLoginCheck])

      // 三数随面板挂载显式取一次，不并进 load() 的 8 秒轮询。
      // 只取统计。用户点彻底清空时才请求带内容摘要的全清凭据。
      const refreshFacts = React.useCallback(async () => {
        try {
          const p = await jpost('/cache/preview?summary=1', {})
          const breakdown = p?.data?.breakdown
          if (p?.ok !== true || !Number.isFinite(breakdown?.occupied?.bytes) || !Number.isFinite(breakdown?.occupied?.files)) {
            throw new Error(p?.why || '服务端未返回缓存占用统计')
          }
          setCacheFacts(breakdown)
          setCacheFactsError('')
        } catch (e) {
          // 1228 第2条：只有初始化失败（不可用态已把原因呈现出来）才静默；
          //   10 秒超时 / 后端 500 / 预览出错时 initFailed 是 false，必须保留原提示，
          //   否则用户看到三数空白且一句解释都没有。
          if (!shouldSilenceFactsError(statusRef.current)) {
            setCacheFactsError(String(e?.message || e))
          }
        }
      }, [])

      React.useEffect(() => {
        // 1228 第2条：refreshFacts 的 catch 要读 statusRef 判断是否 initFailed，
        //   必须等 load 先设好 statusRef 再取占用，否则并发下 statusRef 还是 null 会把
        //   初始化失败也误判成「预览失败」弹错——又回到为过一个场景改坏相邻场景。
        load(false, true).then(() => refreshFacts())
        // 用户操作在途时无需再发后台读；无论成功或失败，finally 都让下个自然节拍恢复。
        const t = setInterval(() => {
          if (!statusOrder.current.pendingAction) return load(false, true)
        }, 8000)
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
        if (operationLocked(st)) {
          setMsg('已有下载/清理在跑，等它结束再点。')
          return
        }
        const click = ++downloadClick.current
        downloadBarrier()
        setBusy(target)
        setMsg('')
        try {
          const r = readDownloadResp(await jpost('/download', { target }))
          if (click !== downloadClick.current) return
          const downloads = r.good.map((x) => ({ target: x.target || target, runId: x.runId, state: 'waiting' }))
          if (!r.results.length && r.allStarted) downloads.push({ target, state: 'unknown' })
          setMsg({ downloads, refused: r.bad.length || !downloads.length ? [r.why || '启动失败'] : [] })
        } catch (e) {
          if (click === downloadClick.current) setMsg({ downloads: [], refused: [String(e?.message || e)] })
        } finally {
          if (click === downloadClick.current) {
            downloadBarrier()
            setBusy('')
            await load()
          }
        }
      }

      const runCacheAction = async (kind, run) => {
        if (cacheActionRef.current) return
        const action = { preview: kind === 'preview', advanced: false, legacy: false, cancelled: false }
        cacheActionRef.current = action
        setCachePending(kind)
        try { await run(action) } finally {
          cacheActionRef.current = null
          setCachePending('')
        }
      }
      const openCachePreview = (advanced, legacy, run) => runCacheAction('preview', async (action) => {
        action.advanced = advanced
        action.legacy = legacy
        setCacheDlg(null)
        const feedback = advanced ? setCacheMoreFeedback : setCacheFeedback
        feedback('')
        await run(() => !action.cancelled, feedback)
      })
      const toggleCacheMore = (e) => {
        e.preventDefault()
        if (cacheMore) {
          if (cacheActionRef.current?.advanced) cacheActionRef.current.cancelled = true
          setCacheDlg((kind) => kind === 'manual' || kind === 'video' ? kind : null)
        }
        setCacheMore(!cacheMore)
      }

      const openManualClean = () => {
        if (cacheActionRef.current) return
        setCacheFeedback('')
        setManualMode(deleteMode)
        setCacheDlg('manual')
      }
      // 普通清理用现有 removeOwned 路径。mode 绑定确认时文案，范围仍由后端按原规则判定。
      const doCleanNow = () => runCacheAction('clear', async () => {
        if (cacheDlg !== 'manual' || statusRef.current?.cache?.initFailed) return
        setCacheDlg(null)
        if (manualMode !== deleteMode) {
          setCacheFeedback('删除方式已变，请重新确认手动清理。')
          return
        }
        try {
          const j = await jpost('/cache/clear', { mode: manualMode })
          setCacheFeedback(fmtGenClearMsg(j?.data || {}, j, fmtBytes))
          await load()
          await refreshFacts()
        } catch (e) {
          setCacheFeedback('手动清理失败：' + String(e?.message || e))
        }
      })

      // 彻底清空 = 两步确认。第一次点只取预览（后端也守 needConfirm，不删任何东西），
      //   确认框写明「将删除 N 项 / X MB」，第二次点确认才带 confirmed=1 真执行。
      //   删除方式一律跟 deleteMode 走，按钮不覆盖 mode。
      // 0.4.10（23:38 段第 1 项）：彻底清空的确认框原来复用普通 [data-bl-dlg] 样式，
      //   且固定插在「运行依赖」下面，离触发按钮隔了四段。抽成具名纯函数，
      //   让判据能抠原样函数体在桩环境真求值；确认框与入口同在同一折叠区。
      function clearAllConfirmNode(h, o) {
        const allPreview = o.preview
        const fmtBytes = o.fmt
        const mode = o.deleteMode
        const unknownFiles = Array.isArray(allPreview?.unknownFiles) ? allPreview.unknownFiles : []
        // X-12 P1-F2 防御层：入口 openClearAll 已因无凭据不打开本框；纯函数自身也守——
        //   失败预览（enumerateError/refused）必须明说原因并禁用确认，不给「将删除 0 个文件」假象。
        const previewFailed = !!(allPreview?.enumerateError || allPreview?.refused)
        const failedWhy = allPreview?.refused
          || (allPreview?.enumerateError ? `缓存内容枚举失败（${allPreview.enumerateError.code}），预览不完整，不能据此清理` : '')
        const allSkipped = Array.isArray(o.skipped) ? o.skipped : []
        const emptySkipped = allSkipped.filter((s) => s?.kind === 'empty')
        const otherSkipped = allSkipped.filter((s) => s?.kind !== 'empty')
        const listText = (list) => list.slice(0, 8).map((s) => `${String(s?.name || '')}：${String(s?.why || '未纳入')}`).join('；')
          + (list.length > 8 ? ` 等 ${list.length} 处` : '')
        // 2026-12-04（1638 第二件）：彻底清空按空间边界——根内一切都在范围内，
        //   必须明说「包括你放进这个目录的文件」与实际根，不再靠 includeUnknown 勾选把部分清理伪装成彻底清空。
        const kids = [
          h('span', { 'data-bl-sec-title': '' }, `确认${clearAllLabel(mode)}（两步确认）`),
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, allPreview?.manualRoot?.version === 1 && allPreview.manualRoot.protocol === 'dsh.manual-root-cleanup.facts' && allPreview.manualRootSummary || `将删除 ${allPreview?.files ?? 0} 个文件 / ${fmtBytes(allPreview?.bytes ?? 0)}`)),
          previewFailed
            ? h('div', { 'data-bl-note': '', 'data-bl-clearall-failed': '', style: { color: '#c0392b' } }, failedWhy)
            : null,
          unknownFiles.length > 0
            ? h('div', { 'data-bl-note': '', 'data-bl-clearall-unknown': '' },
                `另有 ${unknownFiles.length} 个文件未识别归属，见下列清单。`,
                h('div', { 'data-bl-detail': '' },
                  unknownFiles.slice(0, 10).map((f) => `${String(f?.name || '')}（${fmtBytes(Number(f?.bytes || 0))}）`).join('；')
                  + (unknownFiles.length > 10 ? `；另有 ${unknownFiles.length - 10} 个未列出` : '')))
            : null,
          h('div', { 'data-bl-note': '', 'data-bl-clearall-wording': '' }, clearAllConfirmWording(mode)),
          h('div', { 'data-bl-note': '', 'data-bl-clearall-scope': '' },
            `清理当前专用缓存目录范围内可核实的内容，包括你放进这个目录的文件及通用 URL 缓存。目录本身、根标记和受保护的日志会保留。${o.dir ? `实际目录：${o.dir}` : ''}`),
          // 批次4返修任务2：受保护或跳过的项逐条列出原因（预览时服务端 /cache/preview 透出的
          //   只读 skipped）。fixture 传的 o 没有 skipped，用 Array.isArray 防护，空则整节点不渲染。
          // K8：空目录单列，不与“受保护/跳过”混在一起说“已原位置保留”。
          otherSkipped.length
            ? h('div', { 'data-bl-note': '', 'data-bl-clearall-skipped': '' },
                `本次预览有 ${otherSkipped.length} 处受保护或跳过，已原位置保留、不在删除范围内：`,
                h('div', { 'data-bl-detail': '' }, listText(otherSkipped)))
            : null,
          emptySkipped.length
            ? h('div', { 'data-bl-note': '', 'data-bl-clearall-empty': '' },
                `本次预览有 ${emptySkipped.length} 处空目录：`,
                h('div', { 'data-bl-detail': '' }, listText(emptySkipped)))
            : null,
          h('div', { 'data-bl-note': '' },
            `回收站容量有限时可能跳过部分条目，跳过的原位置保留；无法删除的会逐项列出原因。`),
        ]
        kids.push(
          h('div', { 'data-bl-row': '' },
            h('button', { 'data-bl-btn': '', 'data-bl-clear-confirm': '', disabled: previewFailed, onClick: o.confirm }, `确认${clearAllLabel(mode)}`),
            h('button', { 'data-bl-btn': '', onClick: o.cancel }, '取消')))
        return h('div', { 'data-bl-sec': '', 'data-bl-dlg': '', 'data-bl-danger': '' }, ...kids)
      }
      // 2026-12-03 C+D：旧缓存区的三个动作。预览先拿清单（含每一项的实际条目数），
      // 确认框逐条勾选，删除不可逆——确认文案必须列实际条目，不给一个笼统总数。
      const openOldPreview = () => openCachePreview(true, true, async (isCurrent) => {
        try {
          const mode = String(deleteMode || 'permanent')
          const p = await jpost('/cache/legacy/preview', { mode })
          if (!isCurrent()) return
          if (p?.ok === false) { setCacheMoreFeedback(p.why || '读取旧缓存清单失败'); return }
          const d = p?.data || {}
          // 整体检查失败不能用空可清单冒充成功：明确提示并可重试，不打开「没有可清理项」的确认框。
          if (d.checkFailed === true) {
            setCacheMoreFeedback(legacyStatusNote(d))
            return
          }
          const clearable = Array.isArray(d.clearable) ? d.clearable : []
          setOldPreview({ mode, clearable, skipped: Array.isArray(d.skipped) ? d.skipped : [], found: Array.isArray(d.found) ? d.found : [] })
          setOldPick(defaultOldPick(clearable)) // 只默认勾整根；部分项可能混有自放文件，由用户看过清单后手动勾选
          setCacheDlg('legacyClear')
        } catch (e) {
          if (isCurrent()) setCacheMoreFeedback('读取旧缓存清单失败：' + String(e?.message || e))
        }
      })
      const doOldClear = () => runCacheAction('clear', async () => {
        if (oldPreview.mode !== deleteMode) {
          setCacheDlg(null)
          setCacheMoreFeedback('删除方式已变，请重新检查旧缓存。')
          return
        }
        try {
          const picks = oldPick.map((p) => ({ id: p.id, name: p.name, kind: p.kind, confirmToken: p.confirmToken }))
          if (!picks.length) { setCacheMoreFeedback('没有勾选要清理的旧缓存条目'); return }
          const j = await jpost('/cache/legacy/clear', { items: picks, confirmed: true, mode: oldPreview.mode })
          setCacheMoreFeedback(fmtGenClearMsg(j?.data || {}, j, fmtBytes, true))
          setCacheDlg(null)
          setOldPreview(null)
          await load()
        } catch (e) {
          setCacheMoreFeedback('旧缓存清理失败：' + String(e?.message || e))
        }
      })
      const doOpenDir = async (which) => {
        try {
          const j = await jpost('/cache/open', { which })
          // Windows 的 explorer.exe 常常返回 rc=1 但其实已打开，后端按「发了就算」处理；
          // 这里只看后端 ok，不假设 rc=0 才算成功。
          setCacheMoreFeedback(j?.ok === false ? (j.why || '打开目录失败') : `已打开：${j?.data?.opened || '目录'}`)
        } catch (e) {
          setCacheMoreFeedback('打开目录失败：' + String(e?.message || e))
        }
      }
      const oldConfirmNode = (h) => {
        const list = (oldPreview?.clearable || [])
        // 按 id 勾选：三个旧根下同名 frames/ 时，勾选一个不能连带另外两个。
        const pickedSet = new Set(oldPick.map((p) => p.id))
        const pickedBytes = list.filter((x) => pickedSet.has(x.id)).reduce((a, b) => a + (Number(b.bytes) || 0), 0)
        return h('div', { 'data-bl-sec': '', 'data-bl-dlg': '', 'data-bl-danger': '', 'data-bl-legacy-confirm': '' },
          h('span', { 'data-bl-sec-title': '' }, legacyClearTitle(oldPreview.mode)),
          h('div', { 'data-bl-note': '' }, `${clearAllConfirmWording(oldPreview.mode)}；以下实际条目逐条核对，不勾选的条目和清单外的文件一律保留：`),
          ...list.map((x) => h('div', { 'data-bl-row': '', 'data-bl-legacy-item': '', key: x.id },
            h('input', {
              type: 'checkbox', checked: pickedSet.has(x.id),
              onChange: () => setOldPick((prev) => toggleOldPick(prev, x, oldPreview?.clearable)),
            }),
            h('span', { 'data-bl-name': '' }, `${x.kind === 'whole' ? '[整根]' : '[部分]'} ${x.path || x.name}`),
            h('span', { 'data-bl-detail': '' }, `${Number(x.files || 0)} 个文件 / ${fmtBytes(x.bytes || 0)}`),
            x.kind === 'whole'
              ? h('span', { 'data-bl-detail': '' }, '含下列已列出的自放文件，请核对后确认。')
              : h('span', { 'data-bl-detail': '', 'data-bl-legacy-partial-warning': '' },
                '可能混有自行放入的文件；勾选将删除下列清单中的全部文件（包括自行放入的），清单外保留。'),
            x.members?.length ? h('details', { 'data-bl-detail': '', open: x.kind !== 'whole' },
              h('summary', null, x.kind === 'whole' ? '查看本项文件清单' : '查看本项将删除的文件清单'),
              ...x.members.map((name) => h('div', { key: name }, name))) : null)),
          h('div', { 'data-bl-note': '' }, `已勾选 ${oldPick.length} 项 / ${fmtBytes(pickedBytes)}；占用不是可释放量，只有勾选的条目会删。`),
          (oldPreview?.skipped || []).length
            ? h('div', { 'data-bl-note': '', 'data-bl-legacy-skipped': '' },
                `另有 ${oldPreview.skipped.length} 处未纳入本次清理，已原处保留；逐条原因见下（仅作说明，不替你处置）`,
                ...oldPreview.skipped.map((s, i) => h('div', { 'data-bl-detail': '', key: `${s.id || s.name}:${i}` },
                  `${s.name}：${s.reason || '未纳入'}`)))
            : null,
          h('div', { 'data-bl-row': '' },
            h('button', { 'data-bl-btn': '', disabled: !!cachePending || pickedSet.size === 0, onClick: doOldClear }, '确认清理所选旧缓存'),
            h('button', { 'data-bl-btn': '', onClick: () => { setCacheDlg(null); setOldPreview(null) } }, '取消')))
      }

      const openClearAll = () => openCachePreview(true, false, async (isCurrent) => {
        try {
          const p = await jpost('/cache/preview', {})
          if (!isCurrent()) return
          const data = p?.data
          if (p?.ok !== true || !data?.previewId || !Array.isArray(data.tokens) ||
            !['permanent', 'recycle'].includes(data.mode)) {
            // X-12 P1-F2：枚举失败的预览后端不签发凭据（走这里），提示必须说真实失败原因，
            //   不能只说「凭据缺失」让用户以为重试预览就能清。
            setCacheMoreFeedback(data?.refused
              || (data?.enumerateError ? `缓存内容枚举失败（${data.enumerateError.code}），预览不完整，不能据此清理，请检查权限/占用后重试` : '')
              || p?.why || '无法取得清理预览凭据，请重新预览')
            return
          }
          setAllPreview(data)
          if (data.breakdown) {
            setCacheFacts(data.breakdown)
            setCacheFactsError('')
          }
          setCacheDlg('clearAll')
        } catch (e) {
          if (isCurrent()) setCacheMoreFeedback('读取待清理项失败：' + String(e?.message || e))
        }
      })
      // 带回服务端预览凭据和原清单，确认时由服务端比较当前配置。
      const doClearAll = () => runCacheAction('clear', async () => {
        setCacheDlg(null)
        try {
          const clearBody = { all: true, confirmed: true }
          if (Array.isArray(allPreview?.tokens)) clearBody.tokens = allPreview.tokens
          if (allPreview?.previewId) clearBody.previewId = allPreview.previewId
          const j = await jpost('/cache/clear', clearBody)
          setCacheMoreFeedback(fmtGenClearMsg(j?.data || {}, j, fmtBytes))
          dirtyRef.current = false
          await load()
          await refreshFacts()
        } catch (e) {
          setCacheMoreFeedback('彻底清空失败：' + String(e?.message || e))
        }
      })

      // 各类缓存共用预览与点选弹层，确认令牌来自对应的后端清单。
      //   删除方式一律传面板当前 deleteMode，按钮不覆盖。确认两步：第一次只取预览，
      //   第二次带 tokens + confirmed=true 才真删，与 /cache/clear 的两步确认同一纪律。
      const openGenPreview = (family = 'gen', quickVideo = false) => openCachePreview(!quickVideo, false, async (isCurrent, feedback) => {
        try {
          const endpoint = `/cache/${family}/preview`
          const p = await jpost(endpoint, { deleteMode: String(deleteMode || 'permanent') })
          if (!isCurrent()) return
          if (p?.ok === false) { feedback(p.why || '读取清理清单失败'); return }
          const d = p?.data || {}
          setGenPreview({ family, entries: Array.isArray(d.entries) ? d.entries : [],
            skipped: Array.isArray(d.skipped) ? d.skipped : [], foreign: Array.isArray(d.foreign) ? d.foreign : [],
            sources: Array.isArray(d.sources) ? d.sources : [],
            count: Number(d.count || 0), bytes: Number(d.bytes || 0) })
          // 批次4返修任务5b：默认空选，由用户显式勾选要清理的整单元/单批次。
          //   整单元与其下帧批次是包含关系，后端 uniqFrozenFiles 会去重物理文件（C623 守这条），
          //   但默认不替用户决定删什么——空选时确认按钮不可用，必须先点选。
          setGenPick([])
          setGenExtraPick([])
          setGenSourcePick([]) // B-2：共享源默认全部保留，必须逐项点选才进候选
          setVideoPick(null)
          setGenPreviewMode(d.mode || String(deleteMode || 'permanent'))
          setCacheDlg(quickVideo ? 'video' : 'genClear')
        } catch (e) {
          if (isCurrent()) feedback('读取清理清单失败：' + String(e?.message || e))
        }
      })
      const doGenClear = (selection) => runCacheAction('clear', async () => {
        const feedback = cacheDlg === 'video' ? setCacheFeedback : setCacheMoreFeedback
        // 批次4返修任务5b：删除方式在预览之后被改过，确认框显示的口径已失效，要求重新预览。
        //   不改请求体语义、不重试——只停手并要求重来，避免「显示回收站、实际永久删」。
        if (genPreviewMode !== null && String(deleteMode || 'permanent') !== genPreviewMode) {
          feedback('删除方式在预览之后变了，请关闭弹层重新预览再确认（没有删除任何文件）')
          setCacheDlg(null); setGenPreview(null); setGenPick([]); setGenExtraPick([]); setGenSourcePick([]); setGenPreviewMode(null)
          return
        }
        try {
          const endpoint = `/cache/${genPreview.family}/clear`
          const j = await jpost(endpoint, { ...selection,
            confirmed: true, deleteMode: String(deleteMode || 'permanent') })
          feedback(fmtGenClearMsg(j?.data || {}, j, fmtBytes))
          setCacheDlg(null)
          setGenPreview(null)
          setVideoPick(null)
          setGenPick([])
          setGenExtraPick([])
          setGenSourcePick([])
          setGenPreviewMode(null)
          await load()
          await refreshFacts()
        } catch (e) {
          feedback('清理所选缓存失败：' + String(e?.message || e))
        }
      })
      const videoListNode = () => {
        const entries = genPreview.entries
        const videos = entries.filter((entry) => entry.video)
          .sort((a, b) => b.video.bytes - a.video.bytes || a.name.localeCompare(b.name))
        const bvCounts = new Map()
        for (const { video } of videos) bvCounts.set(video.bv, (bvCounts.get(video.bv) || 0) + 1)
        const emptyNote = entries.length
          ? '当前根仅支持按项清理。可以展开下方的分 P 和批次清理。'
          : genPreview.skipped.length
            ? '暂时无法列出可清理的视频。展开下方查看原因。'
            : '当前没有视频缓存。'
        return h('div', { 'data-bl-sec': '', 'data-bl-dlg': '', 'data-bl-video-list': '' },
          h('span', { 'data-bl-sec-title': '' }, '按视频清理'),
          videos.length ? null : h('div', { 'data-bl-note': '' }, emptyNote),
          ...videos.map((entry) => {
            const { video } = entry
            const distinguishDir = bvCounts.get(video.bv) > 1
            return h('div', { 'data-bl-sec': '', 'data-bl-video-row': '', key: entry.name },
              h('div', { 'data-bl-row': '' },
                h('span', { 'data-bl-video-label': '' },
                  h('strong', null, video.title || video.bv),
                  video.title ? h('small', null, video.bv) : null,
                  distinguishDir ? h('small', null, entry.name) : null),
                h('span', { 'data-bl-size': '' }, fmtBytes(video.bytes)),
                !video.blocked && video.files > 0
                  ? h('button', { 'data-bl-btn': '', 'data-bl-video-clear': entry.name,
                      onClick: () => setVideoPick({ entry, keepSource: false }) }, '清理…')
                  : null),
              video.blocked ? h('div', { 'data-bl-note': '' }, `整视频清理受阻：${video.blocked}`)
                : video.files === 0 ? h('div', { 'data-bl-note': '' }, '没有可清理的文件。') : null)
          }),
          entries.length || genPreview.skipped.length
            ? h('details', { 'data-bl-video-details': '' },
                h('summary', null, '分 P、帧批次与检查详情'),
                genConfirmNode(h, true))
            : null,
          h('div', { 'data-bl-row': '' },
            h('button', { 'data-bl-btn': '', onClick: () => setCacheDlg(null) }, '关闭')))
      }
      const genConfirmNode = (h, detailOnly = false) => {
        const bv = genPreview?.family === 'bv'
        const other = genPreview?.family === 'other'
        const list = (genPreview?.entries || [])
        if (bv && videoPick) {
          const { entry, keepSource } = videoPick
          const video = entry.video
          // 保留源时会连该 P 的身份凭据 meta.json 一起留（lib/cache-own.mjs clearVideo 同口径），
          //   计数必须同步减掉，否则显示的待清理数比实际多一份。
          const credFiles = keepSource ? (video.sourceCredentialFiles || 0) : 0
          const credBytes = keepSource ? (video.sourceCredentialBytes || 0) : 0
          const files = video.files - (keepSource ? video.sourceFiles : 0) - credFiles
          const bytes = video.bytes - (keepSource ? video.sourceBytes : 0) - credBytes
          return h('div', { 'data-bl-sec': '', 'data-bl-dlg': '', 'data-bl-danger': '', 'data-bl-video-confirm': '' },
            h('span', { 'data-bl-sec-title': '' }, ['清空整视频缓存', video.title, video.bv].filter(Boolean).join(' · ')),
            h('div', { style: { overflowWrap: 'anywhere' } }, video.dir),
            h('div', { 'data-bl-note': '' }, `此目录共 ${fmtBytes(video.bytes)}，清理包括自行放入的文件。${clearAllConfirmWording(genPreviewMode)}。`),
            video.sourceFiles ? h('label', { 'data-bl-dlgrow': '' },
              h('input', { type: 'checkbox', checked: keepSource,
                onChange: () => setVideoPick({ entry, keepSource: !keepSource }) }),
              `保留共享源视频（${video.sourceFiles} 份，${fmtBytes(video.sourceBytes)}）`) : null,
            h('div', { 'data-bl-note': '' }, `待清理 ${files} 个文件 / ${fmtBytes(bytes)}。${video.sourceFiles
              ? keepSource ? `共享源及其身份记录将保留（含 ${credFiles} 份 meta.json）。` : '包含共享源，再次抽帧需要重新下载。' : ''}${files === 0 ? '没有剩余文件可清理。' : ''}`),
            h('div', { 'data-bl-row': '' },
              h('button', { 'data-bl-btn': '', disabled: !!cachePending || files === 0,
                onClick: () => doGenClear({ tokens: [entryToken(entry)], videoAction: keepSource ? 'keep-source' : 'clear' }) },
                keepSource ? '确认清理并保留源视频' : '确认清空此视频全部缓存'),
              h('button', { 'data-bl-btn': '', onClick: () => setVideoPick(null) }, '返回列表')))
        }
        if (cacheDlg === 'video' && !detailOnly) return videoListNode()
        const pickedSet = new Set(genPick)
        const selection = scopeSelection(genPreview, genPick, genExtraPick, genSourcePick)
        const { extras: extra, extraTokens, sourceTokens } = selection
        const pickedExtras = new Set(genExtraPick)
        const emptyScope = other ? '搜索、热门或本地缓存' : bv ? 'BV 单元、分 P 或帧批次' : '通用链接单元或帧批次'
        let pickNote = ''
        if (list.length && !genPick.length) {
          pickNote = '默认未勾选。请勾选要清理的条目。'
        } else if (genPick.length) {
          pickNote = `待清理 ${selection.files} 个文件 / ${fmtBytes(selection.bytes)}。`
          if (selection.files === 0) {
            pickNote += '所选范围没有默认可清理的文件。'
            if (extra.length) pickNote += '可在下方逐项纳入额外文件。'
            else if (selection.sources.size) pickNote += '也可在下方勾选符合条件的共享源。'
            const wholeVideo = list.find((x) => x.video?.files > 0 && !x.video.blocked && genPick.some((token) =>
              token === entryToken(x) || token.startsWith(x.name + '/')))
            if (wholeVideo) {
              pickNote += detailOnly ? '可在上方视频列表选整视频清理。'
                : `要清空整个视频，可在上方 ${wholeVideo.name} 的视频行点「清空此视频全部缓存…」。`
            }
          } else if (genPick.length > 1) {
            pickNote += '重复选中的文件只计一次。'
          }
          if (sourceTokens.length) pickNote += `含 ${sourceTokens.length} 份共享源。`
        }
        const changeSelection = (tokens, extras) => {
          const next = scopeSelection(genPreview, tokens, extras, genSourcePick)
          setGenPick(tokens)
          setGenExtraPick(next.extraTokens)
          setGenSourcePick(next.sourceTokens)
        }
        return h('div', { 'data-bl-sec': '', 'data-bl-dlg': '', 'data-bl-danger': '', 'data-bl-gen-confirm': '' },
          h('span', { 'data-bl-sec-title': '' }, genClearTitle(genPreviewMode, genPreview.family)),
          !list.length ? h('div', { 'data-bl-note': '' }, genPreview.skipped.length
            ? `未能列出可选的${emptyScope}，见下方保留原因。`
            : `当前没有可选的${emptyScope}。`)
            : h('div', { 'data-bl-note': '' }, `${clearAllConfirmWording(genPreviewMode)}。${other
              ? '本地原片会保留。' : bv
              ? '按项勾选默认保留共享源；只清帧批次时，转写和其他批次也会保留。'
              : '只清帧批次时，转写、下载源和其他批次会保留。'}`),
          !detailOnly && bv && list.length > 0 && !list.some((x) => x.video)
            ? h('div', { 'data-bl-note': '' }, '当前清单仅支持按项勾选。整视频清空需要已核实的专用缓存目录。') : null,
          ...list.map((x) => {
            const c = x.contents && pickedSet.has(entryToken(x)) ? x.contents : null
            const line = (label, arr) => Array.isArray(arr) && arr.length
              ? h('details', { 'data-bl-detail': '', 'data-bl-gen-content': label },
                  h('summary', null, `${label}（${arr.length} 项）`),
                  ...arr.map((item, i) => {
                    // B-1：保护项改用 keptDetails（{name,path,bytes}），面板要能显示字节；
                    //   其余 contents 仍是纯字符串数组，两种都兼容，不改 look.mjs 的 kept 口径。
                    const name = typeof item === 'string' ? item : (item?.name ?? '')
                    const bytes = item && typeof item === 'object' ? item.bytes : null
                    return h('div', { key: `${name}:${i}` }, bytes != null ? `${name}（${fmtBytes(bytes)}）` : name)
                  }))
              : null
            const row = h('label', { 'data-bl-dlgrow': '', 'data-bl-gen-item': '' },
              h('input', { type: 'checkbox', checked: pickedSet.has(entryToken(x)), onChange: () => changeSelection(toggleGenPick(genPick, entryToken(x)), genExtraPick) }),
              h('span', { 'data-bl-name': '' }, other
                ? ({ _search: '搜索结果', _hot: '热门结果', _misc: '旧工具回答' }[x.name] || x.name)
                : `${x.scope === 'unit' ? (bv ? '[BV 单元]' : '[整单元]') : x.scope === 'part' ? '[分 P]' : '[帧批次]'} ${x.name}`),
              h('span', { 'data-bl-detail': '' }, `默认可清 ${Number(x.files || 0)} 个文件 / ${fmtBytes(Number(x.bytes || 0))}`),
              c ? line('ASR', c.asr) : null,
              c ? line('帧', c.frames) : null,
              c ? line('留存源（含 --keep-source）', c.sources) : null,
              c ? line('其他插件产物', c.artifacts) : null,
              c ? line('保护项（保留）', (c.keptDetails || c.kept)?.filter((item) =>
                !genPreview.sources.some((src) => src.name === (item.name || item) && sourceTokens.includes(src.token)))) : null)
            if (detailOnly || !x.video) return row
            return h('div', { 'data-bl-sec': '' },
              h('div', { 'data-bl-row': '' },
                h('strong', null, [x.video.title, x.video.bv, fmtBytes(x.video.bytes)].filter(Boolean).join(' · ')),
                x.video.blocked ? h('span', { 'data-bl-note': '' }, `整视频清空不可用，${x.video.blocked}`) :
                  h('button', { 'data-bl-btn': '', 'data-bl-video-clear': x.name,
                    onClick: () => setVideoPick({ entry: x, keepSource: false }) }, '清空此视频全部缓存…')),
              row)
          }),
          pickNote ? h('div', { 'data-bl-note': '', 'data-bl-gen-pick-note': '' }, pickNote) : null,
          extra.length
            ? h('div', { 'data-bl-note': '', 'data-bl-gen-foreign': '' },
                '以下是自行放入或归属未确认的文件。勾选后才会清理。',
                ...extra.map((file) => h('label', { key: file.token, 'data-bl-dlgrow': '', 'data-bl-gen-extra': '' },
                  h('input', { type: 'checkbox', checked: pickedExtras.has(file.token),
                    onChange: () => changeSelection(genPick, toggleGenPick(genExtraPick, file.token)) }),
                  h('span', { 'data-bl-name': '' }, `${pickedExtras.has(file.token) ? '额外纳入' : '保留'} ${file.name}`),
                  h('span', { 'data-bl-detail': '' }, fmtBytes(file.bytes)))))
            : null,
          // B-2：BV 面板的共享源默认保留，逐项勾选才进候选；后端仍会因依赖不全而拒绝删源。
          bv && (genPreview?.sources || []).length
            ? h('div', { 'data-bl-note': '', 'data-bl-gen-sources': '' },
                '共享源视频（清理后再次抽帧需重新下载）',
                ...genPreview.sources.map((src) => h('label', { key: src.token, 'data-bl-dlgrow': '', 'data-bl-gen-source': '' },
                  h('input', { type: 'checkbox', checked: sourceTokens.includes(src.token), disabled: !selection.sources.has(src.token),
                    onChange: () => setGenSourcePick((prev) => toggleGenPick(prev, src.token)) }),
                  h('span', { 'data-bl-name': '' }, `${genSourcePick.includes(src.token) ? '连同依赖清理' : '保留'} ${src.name}`),
                  h('span', { 'data-bl-detail': '' }, `${fmtBytes(src.bytes)} · ${!src.deps.length
                    ? '没有可一同清理的依赖批次' : src.deps.some((dep) => dep.cause !== 'ok')
                    ? '有依赖批次无法纳入清理' : !selection.sources.has(src.token)
                    ? `请先选齐 ${src.deps.length} 个依赖批次及其中的额外文件` : `依赖 ${src.deps.length} 个批次`}`))))
            : null,
          (genPreview?.skipped || []).length
            ? h('div', { 'data-bl-note': '', 'data-bl-gen-skipped': '' },
                `另有 ${genPreview.skipped.length} 处未纳入（读不全/按设计保留），已原处保留：`,
                h('div', { 'data-bl-detail': '' },
                  genPreview.skipped.slice(0, 20).map((s) => `${String(s.name || '')}：${String(s.why || '未纳入')}`).join('；')
                  + (genPreview.skipped.length > 20 ? `；另有 ${genPreview.skipped.length - 20} 处未列出（共 ${genPreview.skipped.length} 处），均原处保留` : '')))
            : null,
          h('div', { 'data-bl-row': '' },
            h('button', { 'data-bl-btn': '', disabled: !!cachePending || selection.files === 0,
              onClick: () => doGenClear({ tokens: genPick, extraTokens, ...(bv ? { sourceTokens } : {}) }) },
              bv || other ? '确认清理所选缓存' : '确认清理所选单元/批次'),
            detailOnly ? null : h('button', { 'data-bl-btn': '', onClick: () => setCacheDlg(null) }, '取消')))
      }

      const saveDefaultOut = async () => {
        try {
          const r = await jpost('/config', { defaultOut: String(defaultOut || '').trim() })
          if (r?.ok === false) setCacheMoreFeedback('无法保存：' + (r.why || '未知错误'))
          else { setDefaultOut(String(r.data?.defaultOut || '')); setCacheMoreFeedback('默认输出目录已保存；未指定 --out 时生效。') }
        } catch (e) { setCacheMoreFeedback('无法保存：' + String(e?.message || e)) }
      }
      const saveCacheSetting = (field, value) => runCacheAction('setting', async () => {
        const auto = field === 'autoClean'
        const feedback = auto ? setCacheFeedback : setCacheMoreFeedback
        try {
          const r = await jpost('/config', { [field]: value })
          if (r?.ok === false) {
            feedback('无法保存：' + (r.why || '未知错误'))
            return
          }
          if (auto) {
            setAutoClean(r.data?.autoClean ?? value)
            feedback('')
          } else {
            setDeleteMode(r.data?.deleteMode || value)
            setCacheDlg(null)
            feedback('删除方式已保存；请按新方式重新选择清理范围。')
          }
        } catch (e) {
          feedback('无法保存：' + String(e?.message || e))
        }
      })
      const saveRule = async () => {
        // D-09（2026-10-29）：保留天数/总量上限填了非数字时，以前照样发、照样弹「已保存」，
        //   服务端 Number.isFinite(null)=false 直接跳过，规则其实没变。
        const d = Number(days)
        const m = Number(maxMb)
        if (!Number.isFinite(d) || !Number.isFinite(m)) {
          setCacheFeedback('保留天数与总量上限都要填数字，未保存。')
          return
        }
        try {
          // 失焦只保存两个阈值，避免同时点击开关时回写旧开关值。
          const j = await jpost('/config', { days: d, maxMb: m })
          setCacheFeedback(j?.ok === false ? ('无法保存：' + (j.why || '未知错误')) : '自动清理规则已保存。')
          if (j?.ok !== false) { dirtyRef.current = false; await load() }
        } catch (e) {
          // A2（2026-10-27）：原来 catch{} 静默吞，保存失败用户完全无感——现在显式提示
          setCacheFeedback('无法保存：' + String(e?.message || e))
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
        // #23：批量下载默认只勾「正常缺失且可下载」的行；unknown/not_detected 不默认勾选，
        //   但仍保留可手选资格（canDownloadRow），not_applicable/ready 不勾也不可手选。
        manualPickRef.current = new Set()
        if (kind === 'download') setPicked(rows.filter((d) => canDownloadRow(d) && d.missing !== false).map((d) => d.id))
        else setPicked(rows.filter((d) => canDeleteRow(d) && CHEAP_TO_REMOVE.has(d.id)).map((d) => d.id))
        setDlg(kind)
      }
      // #23 补漏：下载弹层的「当前是否勾选」由缺项资格与手选记录共同决定。
      //   默认勾选（不在 manualPickRef 里）随 missing 失效：刷新成 unknown/not_detected 后自动取消勾选，
      //   用户明确手选过的 id 不受刷新影响。
      const isDlChecked = (d) => {
        const canPick = canDownloadRow(d)
        if (!canPick || !picked.includes(d.id)) return false
        return manualPickRef.current.has(d.id) || d.missing !== false
      }
      const toggle = (id, kind = dlg) => {
        if (kind === 'download') {
          const d = rows.find((x) => x && x.id === id)
          if (d && isDlChecked(d)) {
            manualPickRef.current.delete(id)
            setPicked((p) => p.filter((x) => x !== id))
          } else {
            manualPickRef.current.add(id)
            // 手选加入必须产生新数组引用：p 里可能仍留着已失效的默认勾选 id（isDlChecked 已判未勾），
            // 若返回同一个数组，React 对 Object.is 相同会 bailout、受控复选框不重渲染 → 显示未勾却按手选提交。
            setPicked((p) => (p.includes(id) ? [...p] : [...p, id]))
          }
          return
        }
        setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
      }

      // 单项删除与批量清理使用相同的凭证回执处理：
      //   · 回执确认凭证至少清掉一处 → 立刻作废旧登录检查结论（在刷新之前生效，旧在途检查此后不被接纳）；
      //   · 凭证本项仍有残留 → fmtDelResult 已带「登录状态可能仍然有效」并保留已清/残留/脱敏原因。
      const applyDeleteReceipt = (j) => {
        const d = (j && j.data) || {}
        setMsg(fmtDelMsg(d, j))
        if (credentialClearedByReceipt(d)) invalidateLoginCheck()
      }

      const confirmDlg = async () => {
        const kind = dlg
        setDlg(null)
        if (kind === 'download') {
          // #23：弹层打开期间轮询/刷新可能改了行状态；发送前按当前 rows 逐项复核，
          //   过滤掉已不合资格、已不存在的旧勾选，以及随 missing 失效的默认勾选（用户没手选的）。
          const pickedNow = picked.filter((id) => {
            const d = rows.find((x) => x && x.id === id)
            return !!(d && canDownloadRow(d) && (manualPickRef.current.has(id) || d.missing !== false))
          })
          if (!pickedNow.length) {
            setMsg('没有勾选可下载的项。')
            return
          }
          // 下一批（2026-10-29）：原来这里是 `try { await jpost(...) } catch {}` 逐项吞错——
          //   N 个目标全部失败，照样弹「已启动 N 个下载」。request() 已经把超时/非 2xx 变成人话，
          //   这里再一吞就全白改。按 saveCache 同款口径收失败清单：全失败说「一个都没启动」，
          //   部分失败报成功数 + 失败清单（带目标名与原因）。
          const click = ++downloadClick.current
          downloadBarrier()
          const bad = [], downloads = []
          for (const t of pickedNow) {
            if (click !== downloadClick.current) return
            try {
              const j = await jpost('/download', { target: t })
              // #9（2026-10-30，P1）：原来这里只看 j.ok / j.why——后端 ok:true 但这一项没启动时
              //   （宿主 Job Object 被杀、脚本不存在、目标名不认识），批量会把失败算成成功。
              const r = readDownloadResp(j)
              if (!r.allStarted) bad.push(`${t} 未启动：${r.why || '后端未受理'}`)
              else downloads.push({ target: t, runId: r.good[0]?.runId, state: r.good[0]?.runId ? 'waiting' : 'unknown' })
            } catch (e) {
              bad.push(`${t}（${String(e?.message || e)}）`)
            }
          }
          if (click !== downloadClick.current) return
          setMsg({ downloads, refused: bad })
          downloadBarrier()
          await load()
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
        // PR #20：凭证删除必须带明确确认标记；混合批量里其余合格项照常处理。
        // 没有凭证的普通清理不带此字段，保持旧请求形状。
        const body = { targets: picked }
        if (picked.includes('credential')) body.confirmed = true
        try {
          const j = await jpost('/delete', body)
          applyDeleteReceipt(j)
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
        // PR #20：单项凭证删除同样要带明确确认标记。
        const body = { targets: [target] }
        if (target === 'credential') body.confirmed = true
        try {
          const j = await jpost('/delete', body)
          // E4-02：不能只看 deleted 非空就报成功——credential 会同时出现在 deleted 与 skipped 里
          // E09-2：把 j 一起传进去，宿主拒绝时说出原因而不是「未知原因」；收尾统一走 applyDeleteReceipt
          applyDeleteReceipt(j)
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
      // 任意一项在跑或后端报了跨进程锁 = 下载/清理入口都禁用；后端仍会按操作时状态重判。
      const dlLocked = operationLocked(st)
      const cleanConfirmBlocked = picked.length > 0 && picked.every((id) => {
        const d = deps.find((x) => x && x.id === id)
        const g = deleteGate(d)
        return !(g.enabled && (!g.legacy || !dlLocked))
      })
      const cache = st.cache || {}
      const occupied = cacheFacts?.occupied
      const hasOccupancy = Number.isFinite(occupied?.bytes) && Number.isFinite(occupied?.files)
      const occupiedText = hasOccupancy
        ? `${fmtBytes(occupied.bytes)} / ${occupied.files} 个文件${cacheFactsError ? '（上次统计）' : ''}`
        : cacheFactsError ? '暂无法读取' : '读取中…'
      const auto = cache.lastAutoClean
      const sourceProtection = auto?.receipt?.protectedSources || { bytes: auto?.protectedBytes, members: auto?.protectedSources }
      const batchProtection = auto?.receipt?.protectedBatches || { bytes: auto?.protectedBatchBytes, members: auto?.protectedNames }
      const remainingOverLimit = auto?.receipt?.remainingOverLimit ?? auto?.remainingOverLimit
      const autoFailures = auto?.receipt?.failed?.length ?? auto?.failed?.length ?? 0
      const autoOverflow = auto?.receipt?.overflow?.count ?? auto?.skippedOverflow?.count ?? 0
      const autoProblem = {
        'missing-root': '自动清理找不到缓存目录',
        noMark: '当前缓存目录不支持自动清理',
        unknown: '缓存目录检查不完整，自动清理已暂停',
        'bad-delete-mode': '删除方式配置无效，请在更多中重新选择',
      }[auto?.skipReason?.state]
      const autoAlerts = [
        remainingOverLimit > 0 && `上次自动清理后仍超出上限 ${fmtBytes(remainingOverLimit)}`,
        autoFailures > 0 && `上次自动清理有 ${autoFailures} 项失败`,
        (autoOverflow > 0 || st.skippedOverflow?.count > 0) && '上次清理有文件因回收站空间不足而保留',
        autoProblem,
      ].filter(Boolean)
      // 1228 第1条：初始化失败与否只在这里判一次，失败态整块替代正常态的缓存内容。
      const cacheInitFailed = st?.cache?.initFailed === true
      // 失败态里的「改位置…」自救按钮与正常态「选择目录…」同一个动作，抽出来共用。
      const pickDirSelf = async () => {
        try {
          const r = await jpost('/cache/pick', {})
          const feedback = cacheInitFailed ? setCacheFeedback : setCacheMoreFeedback
          if (r.ok && r.data?.dir) feedback(`已选择：${r.data.dir}（重启 DSH 生效）`)
          else if (r.ok === false) feedback(r.why || '已取消')
          else feedback('选择失败')
        } catch (e) { setCacheFeedback(`选择目录失败：${String(e?.message || e)}`) }
      }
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
          msg?.downloads ? h('div', { 'data-bl-note': '', 'data-bl-download-notice': '' }, downloadNotice(msg)) : null,
          lockNote(st) ? h('div', { 'data-bl-note': '' }, lockNote(st)) : null,
          allFailBanner(st) ? h('div', { 'data-bl-fail': '', 'data-bl-fail-id': 'all', 'data-bl-note': '' }, allFailBanner(st)) : null,
          ...deps.map((d) => h(DepRow, { key: d.id, d, busy: rowBusy(d.id, busy, st && st.downloading), locked: dlLocked, onDownload: download, onDelete: delOne, progress: st.download && st.download.dep === d.id ? st.download : null, loginCheck: d.id === 'credential' ? loginCheck : null, checking: !!checking, onCheckLogin: checkLogin })),
          h('div', { 'data-bl-note': '' },
            '下载由宿主进程执行，退出宿主会中断下载；关闭面板不会中断。体积为预估值，实际以完成后为准')),
        // 白名单：只有批量下载/批量清理两个 dlg 才渲染本弹层。
        //   原来用「有 dlg 且不是全清」的排除法，每加一个专用确认框就要补一个排除项，
        //   且旧缓存确认时批量弹层会与它同时渲染（既有 bug）。改成显式列举后，
        //   全清 / 旧缓存 / 单元清理各有自己的渲染分支，互不串台。
        (dlg === 'download' || dlg === 'clean')
          ? h('div', { 'data-bl-sec': '', 'data-bl-dlg': '' },
              h('span', { 'data-bl-sec-title': '' }, dlg === 'download' ? '批量下载' : '批量清理（默认全勾选，可取消）'),
              ...(dlg === 'download'
                ? deps
                    .filter((d) => d.id !== 'credential')
                    .map((d) => {
                      const canPick = canDownloadRow(d)
                      return h('label', { 'data-bl-dlgrow': '' },
                        h('input', {
                          type: 'checkbox',
                          checked: isDlChecked(d),
                          disabled: !canPick,
                          title: canPick ? undefined : (downloadGate(d).why || undefined),
                          onChange: () => { if (canPick) toggle(d.id, 'download') },
                        }),
                        h('span', { 'data-bl-name': '' }, d.name),
                        h('span', { 'data-bl-size': '' }, d.estimate),
                        d.ok ? h('span', { 'data-bl-good': '' }, '已就绪') : null,
                        d.na ? h('span', { 'data-bl-note': '' }, '不适用') : null,
                        !canPick && downloadGate(d).why ? h('span', { 'data-bl-note': '' }, downloadGate(d).why) : null,
                        (d.state === 'unknown' || d.state === 'not_detected')
                          ? h('span', { 'data-bl-note': '' }, '状态未知，可手动勾选') : null,
                      )
                    })
                : deps.map((d) => {
                    const delGate = deleteGate(d)
                    const canPick = delGate.enabled && (!delGate.legacy || !dlLocked)
                    return h('label', { 'data-bl-dlgrow': '' },
                      h('input', {
                        type: 'checkbox',
                        checked: picked.includes(d.id),
                        disabled: !canPick,
                        title: canPick ? undefined : (delGate.why || undefined),
                        onChange: () => { if (canPick) toggle(d.id) },
                      }),
                      h('span', { 'data-bl-name': '' }, d.name),
                      h('span', { 'data-bl-size': '' }, d.path || ''),
                      canPick
                        ? h('span', { 'data-bl-good': '' }, deleteRowLabel(d))
                        : h('span', { 'data-bl-note': '' }, deleteRowLabel(d)),
                    )
                  })),
              h('div', { 'data-bl-row': '' },
                h('button', {
                  'data-bl-btn': '',
                  disabled: dlg === 'download' ? dlLocked : cleanConfirmBlocked,
                  title: dlg === 'download'
                    ? (dlLocked ? '已有下载/清理在跑，等它结束再点' : undefined)
                    : (cleanConfirmBlocked ? '没有可清理的已选项' : undefined),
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
        h('div', { 'data-bl-sec': '', 'data-bl-cache-management': '' },
          h('span', { 'data-bl-sec-title': '' }, '缓存管理'),
          cacheInitFailed ? cacheInitFailedNode(h, cache, pickDirSelf) :
            h('div', { 'data-bl-row': '' },
              h('span', { 'data-bl-name': '' }, '当前占用'),
              h('span', { 'data-bl-detail': '', 'data-bl-fact-x': '', 'aria-live': 'polite' }, occupiedText)),
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, '自动清理'),
            h('label', { 'data-bl-dlgrow': '' },
              h('input', {
                type: 'checkbox', checked: autoClean, 'aria-label': '自动清理', 'data-bl-auto-clean': '',
                disabled: !!cachePending,
                onChange: (e) => saveCacheSetting('autoClean', e.target.checked),
              }),
              autoClean ? '已开启' : '已关闭')),
          h('div', { 'data-bl-row': '' },
            h('span', { 'data-bl-name': '' }, '自动清理规则'),
            h('span', { 'data-bl-detail': '', 'data-bl-cache-rules': '' },
              h('label', null, '保留',
                h('input', { 'data-bl-input': '', value: days, onChange: (e) => { markDirty(); setDays(e.target.value) }, onBlur: saveRule, inputMode: 'numeric' }), '天'),
              h('label', null, '容量上限',
                h('input', { 'data-bl-input': '', value: maxMb, onChange: (e) => { markDirty(); setMaxMb(e.target.value) }, onBlur: saveRule, inputMode: 'numeric' }), 'MB'),
              h('span', null, '自动保存'))),
          !cacheInitFailed && autoAlerts.length
            ? h('div', { 'data-bl-note': '', 'data-bl-cache-alert': '', 'data-bl-auto-over-limit': remainingOverLimit > 0 ? '' : undefined, role: 'status', style: { color: '#b36b00' } },
                autoAlerts.join('。') + '。') : null,
          cacheInitFailed ? null : h('div', { 'data-bl-cache-actions': '' },
            h('button', { 'data-bl-btn': '', 'data-bl-manual-clean': '', disabled: !!cachePending, 'data-bl-clean-now': '',
              onClick: openManualClean }, '手动清理…'),
            h('button', { 'data-bl-btn': '', 'data-bl-clean-by-video': '', disabled: !!cachePending,
              onClick: () => openGenPreview('bv', true) }, '按视频清理…')),
          !cacheInitFailed && cacheDlg === 'manual'
            ? h('div', { 'data-bl-sec': '', 'data-bl-dlg': '', 'data-bl-danger': '', 'data-bl-manual-confirm': '' },
                h('span', { 'data-bl-sec-title': '' }, '确认手动清理'),
                h('div', { 'data-bl-note': '' }, '清理当前目录内已识别的缓存（含未过期条目），可能一并清掉共享源视频。裸空 BV 目录可能移除；含空子目录的 BV 壳会保留。要保留共享源，可按视频选择。'),
                h('div', { 'data-bl-note': '' }, manualMode === 'recycle'
                  ? '移入回收站，可还原，仍占用磁盘空间。空间不足时保留原文件。'
                  : clearAllConfirmWording(manualMode) + '。'),
                h('div', { 'data-bl-row': '' },
                  h('button', { 'data-bl-btn': '', 'data-bl-manual-execute': '', disabled: !!cachePending, onClick: doCleanNow }, '确认清理'),
                  h('button', { 'data-bl-btn': '', onClick: () => setCacheDlg(null) }, '取消')))
            : null,
          !cacheInitFailed && cacheDlg === 'video' ? genConfirmNode(h) : null,
          cachePending === 'preview' && !cacheActionRef.current?.advanced
            ? h('div', { 'data-bl-note': '', role: 'status' }, '正在读取视频缓存…') : null,
          cacheFeedback ? h('div', { 'data-bl-note': '', 'data-bl-cache-feedback': '', role: 'status' }, cacheFeedback) : null,
          h('details', { 'data-bl-cache-more': '', open: cacheMore },
            h('summary', { onClick: toggleCacheMore }, '更多清理方式与缓存详情'),
            h('div', { 'data-bl-cache-more-body': '' },
              cacheInitFailed ? null : h('div', { 'data-bl-cache-actions': '' },
                h('button', { 'data-bl-btn': '', disabled: !!cachePending, 'data-bl-gen-preview': '', onClick: () => openGenPreview() }, '按单元/批次清理…'),
                h('button', { 'data-bl-btn': '', disabled: !!cachePending, 'data-bl-bv-preview': '', onClick: () => openGenPreview('bv') }, '按 BV / 分 P / 帧批次清理…'),
                h('button', { 'data-bl-btn': '', disabled: !!cachePending, 'data-bl-other-preview': '', onClick: () => openGenPreview('other') }, '搜索、热门与本地缓存…')),
              !cacheInitFailed && cacheDlg === 'genClear' ? genConfirmNode(h) : null,
              cacheInitFailed ? null : h('div', { 'data-bl-cache-danger': '' },
                h('span', null, '清空范围包括你自行放入缓存目录的文件。'),
                h('button', { 'data-bl-btn': '', disabled: !!cachePending, 'data-bl-clear-all': '', onClick: openClearAll }, clearAllLabel(deleteMode))),
              !cacheInitFailed && cacheDlg === 'clearAll' && allPreview ? clearAllConfirmNode(h, {
                preview: allPreview, breakdown: cacheFacts, deleteMode: allPreview.mode,
                fmt: fmtBytes, confirm: doClearAll, cancel: () => setCacheDlg(null),
                dir: cache.dir || '',
                skipped: Array.isArray(allPreview.skipped) ? allPreview.skipped : [],
              }) : null,
              cachePending === 'preview' && cacheActionRef.current?.advanced
                ? h('div', { 'data-bl-note': '', role: 'status' }, '正在检查缓存…') : null,
              cacheMoreFeedback ? h('div', { 'data-bl-note': '', 'data-bl-cache-more-feedback': '', role: 'status' }, cacheMoreFeedback) : null,
              h('div', { 'data-bl-row': '' },
                h('span', { 'data-bl-name': '' }, '删除方式'),
                h('span', { 'data-bl-detail': '' },
                  h('select', {
                    'data-bl-input': '', value: deleteMode, disabled: !!cachePending,
                    onChange: (e) => saveCacheSetting('deleteMode', e.target.value),
                  },
                    h('option', { value: 'permanent' }, '直删'),
                    h('option', { value: 'recycle' }, '回收站')),
                  ' 与 clean 命令一致。')),
              cacheInitFailed ? null : h(React.Fragment, null,
                cacheFactsError ? h('div', { 'data-bl-note': '', 'data-bl-bad': '' }, '读取缓存占用失败：' + cacheFactsError) : null,
                cacheFactsNode(h, { breakdown: cacheFacts, fmt: fmtBytes, archive: cache.archive, showOccupied: false }),
                // C236b：回收站放不下的跳过项标黄一行（低频信息，不加常驻横幅）。
                st.skippedOverflow?.count && st.skippedOverflowSource !== 'auto'
                  ? h('div', { 'data-bl-row': '' },
                    h('span', { 'data-bl-name': '' }, '回收站空间不足'),
                    h('span', { 'data-bl-detail': '', style: { color: '#b36b00' } },
                      `跳过 ${st.skippedOverflow.count} 项 / ${fmtBytes(st.skippedOverflow.bytes)}（原位置保留，没有改走永久删除）`))
                  : null,
                (auto?.receipt || auto?.failed?.length)
                  ? h('div', { 'data-bl-row': '' },
                    h('span', { 'data-bl-name': '' }, '上次自动清理'),
                    h('span', { 'data-bl-detail': '' }, fmtGenClearMsg(auto, null, fmtBytes)))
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
                        'bad-delete-mode': '配置里 deleteMode 无法识别，已停止自动清理，请改成 permanent / recycle 之一' }[cache.lastAutoClean.skipReason.state]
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
                // 2026-12-09 三项修复第1项：共享源因依赖保护被保留时，说清保留了多少字节、
                //   为什么（批次还在 / 有活锁 / 读不出）。零保留时不加噪音。
                sourceProtection.bytes > 0
                  ? h('div', { 'data-bl-row': '' },
                    h('span', { 'data-bl-name': '' }, '上次自动清理共享源留存'),
                    h('span', { 'data-bl-detail': '', style: { color: '#b36b00' } },
                      `${fmtBytes(sourceProtection.bytes)} 当时留在缓存：` +
                      (sourceProtection.members || []).slice(0, 5).map((s) =>
                        `${s.name}（${{ 'still-has-batch-files': '批次未清完', 'has-lock': '有任务在运行', unreadable: '读不出来', 'fresh-kept': '未到期且无需继续腾出容量' }[s.why] || s.why}）`).join('、') +
                      ((sourceProtection.members || []).length > 5 ? ' 等' : '')))
                  : null,
                batchProtection.members?.length
                  ? h('div', { 'data-bl-row': '', 'data-bl-auto-protected-batches': '' },
                    h('span', { 'data-bl-name': '' }, '上次自动清理批次成员留存'),
                    h('span', { 'data-bl-detail': '' }, `${fmtBytes(batchProtection.bytes)}；${fmtSkippedNote({
                      skipped: batchProtection.members.map((s) => ({ ...s, why: {
                        'time-unverifiable-batch-retained': '生成时间无法核实', 'batch-kept-member': '批次凭证或成员需要保留',
                        'batch-not-removable': '当前未获清理资格',
                      }[s.why] || s.why })),
                    })}`))
                  : null,
                remainingOverLimit > 0
                  ? h('div', { 'data-bl-note': '' }, '剩余超额按上次计入自动清理的文件计算。')
                  : null,
                h('div', { 'data-bl-row': '' },
                  h('span', { 'data-bl-name': '' }, '位置'),
                  h('span', { 'data-bl-detail': '' }, cache.dir || '(未设置)'),
                  h('button', {
                    'data-bl-btn': '',
                    onClick: pickDirSelf,
                  }, '选择目录…')),
                h('div', { 'data-bl-row': '' },
                  h('span', { 'data-bl-name': '' }, '改位置'),
                  h('span', { 'data-bl-detail': '' }, '或用环境变量 BILI_WATCH_CACHE / deps/deps-config.json 的 "cache"；改完重启 DSH 生效。'))),
              // 2026-12-03 C+D：旧缓存区——看得见旧位置、能安全清掉、能打开目录。
              //   清单只来自 /status 的 legacyCache（服务端 10 分钟节流），不在前端扫盘。
              h('div', { 'data-bl-sec': '', 'data-bl-legacy': '' },
                h('div', { 'data-bl-sechead': '' },
                  h('span', { 'data-bl-sec-title': '' }, '旧缓存'),
                  h('button', { 'data-bl-btn': '', 'data-bl-legacy-preview': '', disabled: !!cachePending, onClick: openOldPreview }, '查看并清理…'),
                  h('button', { 'data-bl-btn': '', 'data-bl-legacy-open-current': '', onClick: () => doOpenDir('current') }, '打开当前目录')),
                cacheDlg === 'legacyClear' ? oldConfirmNode(h) : null,
                (st.legacyCache?.found || []).length
                  ? h('div', { 'data-bl-note': '' }, (st.legacyCache.found || []).map((c) =>
                      h('div', { 'data-bl-row': '', 'data-bl-legacy-found': '' },
                        h('span', { 'data-bl-name': '' }, `${({ whole: '[整根]', partial: '[部分]' })[c.kind] || c.kind} ${c.path}`),
                        // 已识别但在用：它是「发现」也是「不能用」，区别于普通可清项。
                        h('span', { 'data-bl-detail': '' }, c.inUse
                          ? '发现旧缓存，目前在用（有任务在写），暂不能清理'
                          : `${Number(c.files || 0)} 个文件 / ${fmtBytes(c.bytes || 0)}`),
                        // 用稳定 id 打开，刷新/重排后仍指向这一处；目标失效服务端会明确提示。
                        h('button', { 'data-bl-btn': '', onClick: () => doOpenDir(`id:${c.id}`) }, '打开'))))
                  : h('div', { 'data-bl-note': '', 'data-bl-legacy-status-note': '' }, legacyStatusNote(st.legacyCache)),
                // 查不清楚的位置单列，带具体原因；它不是候选也不能清，绝不说成「仍在使用」。
                (st.legacyCache?.unreadable || []).length
                  ? h('div', { 'data-bl-note': '', 'data-bl-legacy-unreadable': '', style: { color: '#b36b00' } },
                      `部分位置无法检查（${st.legacyCache.unreadable.length} 处）：`,
                      h('div', { 'data-bl-detail': '' },
                        st.legacyCache.unreadable.slice(0, 5).map((u) => `${u.path}：${u.reason || '未说明原因'}`).join('；')
                        + (st.legacyCache.unreadable.length > 5 ? ` 等 ${st.legacyCache.unreadable.length} 处` : '')))
                  : null,
                h('div', { 'data-bl-note': '' }, st.legacyCache?.note || '占用不是可释放量；只有列入可清理的项会删。'),
                (st.legacyCache?.skipped || []).filter((s) => s.kind === 'locked').length
                  ? h('div', { 'data-bl-note': '', style: { color: '#b36b00' } },
                      `${st.legacyCache.skipped.filter((s) => s.kind === 'locked').length} 处旧缓存正在使用，已保留，可待任务结束后重新检查。`)
                  : null),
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
                  h('button', { 'data-bl-btn': '', onClick: saveDefaultOut }, '保存目录')))))),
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
            h('span', { 'data-bl-note': '', 'data-bl-gpu-note': '' }, gpuDeviceNote(st))),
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
        typeof msg === 'string' && msg ? h('div', { 'data-bl-note': '' }, msg) : null,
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
