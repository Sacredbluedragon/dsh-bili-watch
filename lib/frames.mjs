/**
 * lib/frames.mjs —— 「这批帧放在哪、有没有做完、别人是不是正在做」
 *
 * 2026-10-31。三处抽帧入口（peekFrames / grabFrames / grabFramesLocal）
 *   各自抄了同一套骨架，逐字重复：
 *     mkdir → jpgs() → readManifest → tryLock → 抢不到锁就每秒重读 manifest 等 → 等不到就抛错
 *   三处共有的结构行 8 条逐字相同，
 *   grabFramesLocal 的 29 个非空行里有 20 行能在 grabFrames 里原样找到。
 *
 * 这个模块只管「帧任务的目录与记账」：
 *   · 目录在哪（frames/<BV>-pN-<tag>）
 *   · 有没有做完（manifest.json）
 *   · 别人是不是正在做（抢不到锁时，等他的 manifest）
 * 抽帧本身（ffmpeg 命令、场景检测）不在这里——那是 lib/media.mjs 的事。
 *
 * 不含入口知识：缓存根、等待节奏（次数/间隔/等待函数）都由调用方给。
 *   「等多久」是入口的事：peek 等 30 秒、frames 等 60 秒、通用 URL 抽帧等 60 秒，
 *   lib 不该替它们决定。
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join, resolve, dirname, basename, relative, isAbsolute } from 'node:path'
import { writeJsonAtomic, renameWithRetry } from './config.mjs'
// 本文件与 cache-path 存在循环依赖，顶层勿做跨模块立即求值（三处入口都在函数体内调用）。
import { cacheDir } from './cache-path.mjs'
import { createHash } from 'node:crypto'
import { priorExport } from './legacy-bv-output.mjs'
import { statSync } from 'node:fs'

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 帧目录原语（v3 A.1 新布局，2026-12-02）。
 *
 * 新布局以「BV 目录」为原点，不再用「缓存根 + `<BV>-pN-<tag>` 前缀」编码：
 *   <BV目录>/frames/pN/source.mp4       每 P 一份源视频、不分 tag（三个批次共享同一份）
 *   <BV目录>/frames/pN/<tag>/           tag 批次目录（10s / scene-5s / at-... / peek）
 * bvDir 由 lib/cache-path.mjs 的 videoDir(bv) / bvDirOf(bv) 给出，调用方给，lib 不读环境变量。
 *
 * framesRoot / framesDir 保留给「没有 BV 归属」的通用抽帧（本地文件 cmdLocal、通用 URL grabFramesLocal）：
 * 它们没有 BV 可归属，仍落在 cacheRoot/frames/<调用方给的目录名> 下，形状不变。
 */
export function framesRoot(cacheRoot) {
  return join(cacheRoot, 'frames')
}

/** frames 下的某个子目录。name 由调用方给（通用抽帧用）。 */
export function framesDir(cacheRoot, name) {
  return join(framesRoot(cacheRoot), name)
}

/** 某 BV 的 frames 根：<bvDir>/frames。 */
export function bvFramesDir(bvDir) {
  return join(bvDir, 'frames')
}

/** 某 BV 某分 P 的目录：<bvDir>/frames/pN。 */
export function pDir(bvDir, page = 1) {
  return join(bvFramesDir(bvDir), `p${page}`)
}

/** 某 BV 某分 P 某 tag 的批次目录：<bvDir>/frames/pN/<tag>。tag 由调用方给（步长秒 / at 指纹 / scene-Ns / peek）。 */
export function tagDir(bvDir, page = 1, tag = '') {
  return join(pDir(bvDir, page), tag)
}

/** 某 BV 某分 P 的源视频：<bvDir>/frames/pN/source.mp4。每 P 一份、不分 tag，三个批次共享。 */
export function sourceMp4(bvDir, page = 1) {
  return join(pDir(bvDir, page), 'source.mp4')
}

/**
 * 列 pN 下的 tag 批次目录（绝对路径）。读不到目录返回空列表。
 * existingFramesOnDisk 用它做「一致性批次优先」的排序；源视频 source.mp4 是文件不是目录，不会被列进来。
 */
export function batchDirs(bvDir, page = 1) {
  const root = pDir(bvDir, page)
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(root, e.name))
  } catch {
    return []
  }
}

/**
 * 旧布局的目录名函数，保留给「没有 BV 归属」的场景（本地文件抽帧 cmdLocal / grabFramesLocal）
 * 与仍按旧形状造现场的夹具。新布局的 peek / grabFrames 走 tagDir(bvDir,page,tag)，不再用这两个。
 * 本地文件与通用 URL 抽帧有自己的来源标识，与 B 站 (bv, page, tag) 不是同一维度。
 * 本批保留旧函数；将来若统一路径管理，应在设计上容纳不同来源，不是把本地抽帧改造成 B 站形状。
 */
export function shotsDirName(bv, page = 1) {
  return `${bv}-p${page}-shots`
}

/** 旧布局 frames 目录名 `<BV>-pN-<tag>`，用途同上。 */
export function framesDirName(bv, page = 1, tag = '') {
  return `${bv}-p${page}-${tag}`
}

/** 建目录。原实现是 `mkdirSync(dir, { recursive: true })` 不带 catch——建不出来就该报错。 */
export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

/** 目录里的 jpg 列表（抽完帧数帧就是它）。 */
export function listJpgs(dir) {
  return readdirSync(dir).filter((f) => f.endsWith('.jpg'))
}

/**
 * 这一批里**属于本次抽帧产物**的那些文件名，写进 manifest.files（下一轮 --fresh 只按这份清单删）。
 *
 * 两种命名都要认：
 *   · `<bv>-NN.jpg`：等间隔 / scene 吸附的产物；
 *   · `f_<m>m<ss>s.jpg`：`--at` 逐点抽帧的产物。
 * P1（2026-10-30）：原来只认前一种，于是 at 模式的 files 恒为 `[]`，下次 `--fresh` 走
 *   「manifest 没有 files 清单 → 一律不碰」，同一个 `--out` 目录里的旧时刻帧永远删不掉
 *   （`--at 460` 与 `--at 750` 撞目录时尤其难看）。
 *
 * 从 grabFrames 里抽出来：抽之前在 verify 里只能 grep `const produced`
 * 那一行含不含 `f_`（等于问「源码里有没有这个字」），抽出来才能喂真文件名、看真输出。
 * 写成纯函数不损失忠实度——`jpgs()` 只是 `listJpgs(dir)`，这里本来就不碰 ffmpeg。
 */
export function frameFilesToKeep(bv, files) {
  const bvRe = new RegExp(`^${bv}-\\d+\\.jpg$`)
  return files.filter((f) => bvRe.test(f) || /^f_\d+m\d+s\.jpg$/.test(f))
}

/**
 * 批次完整性判据：manifest 与磁盘实际成员
 * 是否构成完整批次。三个抽帧入口六处命中点共用这一份，避免各写一套导致残批当完整批。
 * 保留各生产者差异：命名差异由「目录本身就是本批次」承载，不需要另造白名单；预期帧数
 * 由 manifest.frames 或显式 expectedFrames 给出，不硬编码成 5。
 *
 * 规则（按可用证据降级）：
 *   1. manifest.files 有本批次 JPG 产物（排除源视频）→ 逐个确认成员都在磁盘，以清单为准；
 *   2. 只有可信数值 frames（或显式 expectedFrames）→ 实际 JPG 数 === 预期数；
 *   3. 旧清单缺一项时用另一项；
 *   4. 两项都不足以证明完整 → 未命中。不再「只要有一张 JPG 即命中」。
 *
 * 额外 JPG 的取舍：有 files 清单时**以清单为准**（清单成员齐就算完整）。理由：files 是
 * 生产者本次产物的精确记账，目录里多出的 JPG 可能属别的批次或用户自放，不归本清单管；
 * 重建不预清同名帧（靠 ffmpeg 覆盖本次确定写出的位置），额外帧不会被写进新清单。
 *
 * 数量口径原来只数 `names.length === want`，
 *   两张真帧 + 一张 notes.jpg 也能凑够数 —— 这是「凑数」不是完整。判据必须拿到本生产者的
 *   命名规则：调用方传 nameFilter 谓词，先按命名筛出候选，再走清单/数量两套口径。
 *   不传 nameFilter 保持旧行为（兼容历史调用与夹具），但三条生产路径都必须传。
 *   两份证据矛盾时（frames=3 但只有 2 个符合命名）判未命中，不拿较弱证据宣称完整。
 *
 * @param m0 manifest 对象（readManifest 结果）
 * @param jpgNames 本批次目录里的实际 JPG 文件名数组（listJpgs(dir)）
 * @param expectedFrames 生产者固定预期帧数（仅当 manifest 自身没记 frames 时用），null=不用
 * @param nameFilter 可选谓词(name, want)=>boolean，本生产者产物命名规则；want 是本批期望帧数，
 *        调用方可据此限制序号范围（挡「缺 02、补 04 当第三张」的同前缀替身）。仅数量口径用到。
 */
export function framesBatchComplete(m0, jpgNames, expectedFrames = null, nameFilter = null) {
  if (!m0?.ok) return false
  const names = Array.isArray(jpgNames) ? jpgNames : []
  // files 里可能含 --out 源视频（.mp4），只取 JPG 产物；非字符串项忽略。
  const listed = Array.isArray(m0.files)
    ? m0.files.filter((f) => typeof f === 'string' && /\.jpg$/i.test(f))
    : []
  if (listed.length) {
    const present = new Set(names)
    return listed.every((f) => present.has(f))
  }
  const want = Number.isInteger(expectedFrames) && expectedFrames > 0 ? expectedFrames
    : (Number.isInteger(m0.frames) && m0.frames > 0 ? m0.frames : null)
  if (want === null) return false
  // 数量口径必须先按生产者命名 + 序号范围筛，再看个数：
  //   2 真帧 + 1 张 notes.jpg、缺 02 补 04 的同前缀替身都不能凑齐 want。
  //   两份证据矛盾（frames=3 但只有 2 个合格候选）→ 未命中，不拿弱证据宣称完整。
  const candidates = typeof nameFilter === 'function' ? names.filter((n) => nameFilter(n, want)) : names
  return candidates.length === want
}

/**
 * 写出前的冲突检测。
 * 场景：本次 ffmpeg -y 会写到某些位置，而这些位置上已有命名同构的文件，
 *   却无法证明它是本批产物。此时 -y 会静默覆盖用户自放的文件（如 BV-04.jpg）。
 * 处置：选「提示冲突并安全退出」而非隔离生成——安全退出零误删、零新命名，把决定权交还用户。
 * 零误伤：只有「本次要写的位置」∩「磁盘已有」∩「无法证明属本批」三条件同时成立才报冲突。
 *   命中走 framesCacheHit 直接 return，不进这里、不算哈希（不要求普通命中逐帧算 sha）。
 * 唯一覆写凭证 = shaVerified：ledgerFilesOf 产出的 byName Set 上挂着的子集，只收
 *   「目录绑定一致 + 当前磁盘 bytes/sha256 都吻合」的文件名。写侧（三入口写出登记）补了
 *   boundFiles+sha256，才让「有绑定且仍吻合 → 可重建/替换」对新批次成立；存量老批次无凭证，
 *   重建时报冲突、按面板提示移开或换目录，不填凭证、不一律判永久不可用。
 * 原「老清单无 files + 序号 <= frames」序号豁免已删——frames:3 只证明
 *   有 3 帧，不证明 BV-01.jpg 是本批产物。进一步收紧：manifest.files 点名（listed）
 *   和账本 byName 老记录只证明「曾登记过这个名字」，不能核实今天的磁盘内容——内容被换过时，
 *   即使 files 仍点名也必须保留。故 listed 与 byName 都不再放行，只认 shaVerified。
 * @param m0 manifest 对象（保留形状；点名不再作为放行凭证）
 * @param plannedNames 本次预计写出的文件名数组（各入口按写出模式算）
 * @param existingNames 磁盘上实际存在的同构文件名数组
 * @param boundNames 账本凭证载体（ledgerFilesOf(dir)：byName Set + 挂着的 .shaVerified 子集）
 * @returns 冲突文件名数组（空=可以安全写出）
 */
export function unprovenOverwrites(m0, plannedNames, existingNames, boundNames) {
  if (!Array.isArray(plannedNames) || !plannedNames.length) return []
  const existed = new Set(Array.isArray(existingNames) ? existingNames : [])
  // 唯一放行凭证：shaVerified（验实际字节）。裸 Set / files 点名都没有 .shaVerified，不放行。
  const sha = (boundNames && boundNames.shaVerified instanceof Set) ? boundNames.shaVerified : new Set()
  const out = []
  for (const name of plannedNames) {
    if (!existed.has(name)) continue
    if (sha.has(name)) continue                          // 有绑定且当前字节吻合 → 可重建/替换
    // 其余一律报冲突：①曾绑定但内容已换 ②只剩名字（老 byName/files 点名）③无凭证。
    out.push(name)
  }
  return out
}

/**
 * manifest 读。读不出来 / 不是合法 JSON → null（当作「没做完」）。
 * manifest 是「这批帧确实抽完了」的凭据，坏文件必须当没有，否则会把残帧当完整结果复用。
 */
export function readManifest(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  } catch {
    return null
  }
}

/**
 * manifest 写。带 at 时间戳（写入时刻），供事后判断这批帧是什么时候产出的。
 * 写失败不抛：manifest 只是记账，记账失败不该让已经抽好的帧白跑。
 */
export function writeManifest(dir, info, now = Date.now()) {
  try {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...info, at: now }), 'utf8')
  } catch {}
}

/** 逐写盘点版本号。v2 起 meta.files 只认「刚写成功的产物」，不再做全目录快照。 */
export const LEDGER_VERSION = 2

/**
 * 0.4.13（§5.8.7 R0）：meta.json 顶层的六样凭证字段——形状与默认口径。
 * 三处「给不出不许编」：
 *   · dependsOn 在 V1 只留空数组 [] 占位（不做实依赖图）；
 *   · validity.state 默认一律 'unknown'，只有本次刚抓过、调用方明确给了 fresh=true 才写 'valid'；
 *   · reacquirable.kind='remote' 不等于真能重取——note 里写清依赖什么条件（视频在线 / 直链可取）。
 * 缺值的字段写空串 / null，不编造 cid、aid、版本。
 */
export function makeMetaFields(info = {}) {
  const fresh = info.fresh === true
  const s = info.source || {}
  const pb = info.producedBy || {}
  return {
    source: {
      cid: s.cid ?? null,
      p: s.p ?? null,
      aid: s.aid ?? null,
      quality: s.quality ?? null,
      fetchedAt: s.fetchedAt ?? null,
    },
    producedBy: {
      toolVersion: pb.toolVersion ?? '',
      command: pb.command ?? '',
      method: pb.method ?? '',
      methodVer: pb.methodVer ?? '',
    },
    dependsOn: [],
    reacquirable: {
      kind: info.reacquirable?.kind === 'local' || info.reacquirable?.kind === 'never'
        ? info.reacquirable.kind : 'remote',
      ref: info.reacquirable?.ref ?? '',
      note: info.reacquirable?.note ?? '依赖源视频在线且直链可取；不能保证永远能重取',
    },
    validity: {
      state: fresh ? 'valid' : 'unknown',
      checkedAt: fresh ? (info.now || new Date().toISOString()) : null,
      invalidatedBy: null,
    },
    pinned: false,
  }
}

/**
 * 逐写盘点、只认刚写成功的产物、不信目录快照。
 * 旧版（ledgerVersion !== 2）若已带着 files 数组，那是一份「全目录 readdir 快照」：
 *   全仓无读取方、且可能混入用户文件（上一轮取证已证），故整段搬到 meta.legacyFiles
 *   后把 meta.files 清空，再由 entries 重新登记——采用「整段丢弃重记」而非信任旧快照。
 * entries 每项 {name, bytes}，按 name 去重合并，跳过 meta.json 与 *.tool.txt
 * （这两个不参与归属判定）。最后 ledgerVersion 置 2，返回 meta。
 */
export function mergeLedger(meta, entries = [], r0 = null) {
  meta = meta || {}
  if (meta.ledgerVersion !== 2 && Array.isArray(meta.files)) {
    meta.legacyFiles = { version: 1, files: meta.files, note: '旧版全目录快照不可信，不参与归属判定' }
    meta.files = []
  }
  if (!Array.isArray(meta.files)) meta.files = []
  const seen = new Set()
  const out = []
  for (const f of meta.files) {
    if (!f || seen.has(f.name)) continue
    seen.add(f.name)
    out.push(f)
  }
  for (const e of entries) {
    if (!e) continue
    const name = e.name
    if (name === 'meta.json' || name.endsWith('.tool.txt')) continue
    if (seen.has(name)) continue
    seen.add(name)
    out.push({ name, bytes: typeof e.bytes === 'number' ? e.bytes : 0 })
  }
  meta.files = out
  meta.ledgerVersion = 2
  // 0.4.13（§5.8.7）：只有新建账本（调用方传 r0）才落六字段；且只填空缺、不覆盖已有值——
  //   存量 v2 账本读改写时不传 r0，六字段不会被补上，做到「存量一律不动」。
  //   读侧遇缺字段不抛异常（见 ledgerFilesOf——它只读 files[].name，根本不碰这六字段）。
  if (r0) {
    for (const [k, v] of Object.entries(r0)) {
      if (meta[k] === undefined) meta[k] = v
    }
  }
  return meta
}

/**
 * 逐写盘点、只认刚写成功的产物、不信目录快照。
 * 读该目录 meta.json，只在 ledgerVersion === 2 时把 files 里的 name 收成 Set 返回；
 * 旧版（含 legacyFiles 快照）一律返回空 Set——快照不可信，不能在归属判定里用它。
 *
 * 0.4.15 判定层收敛：本函数是唯一的台账**数据源**，不是判定入口，不计入「3 个判定入口」。
 * Set 里只有 files[].name，装不下 BV 目录身份、白名单身份、URL 形状这三层凭证；
 * 它只回答「这批写成功了哪些文件」，不回答「归不归我们」「删不删」。调用方（cache-own.mjs）
 * 直接取用，不再经过 `manifestFilesOf` 别名；派生的 Set 不另算一个入口。
 */
export function ledgerFilesOf(dir) {
  let meta
  try {
    meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
  } catch {
    return withShaVerified(new Set())
  }
  if (!meta || meta.ledgerVersion !== 2) return withShaVerified(new Set())
  // 0.4.23 紧急返修：新写入记录（boundFiles）带目录绑定 + 内容身份，读侧严格校验后才能当授权。
  //   老记录（没有 boundFiles 条目）维持原行为：files[].name 命中即可 —— 守 C401/C411 冻结基线，
  //   存量账本不迁移、不回填、不批量改写。
  const boundByName = new Map()
  for (const f of (meta.boundFiles || [])) {
    if (f && f.name) boundByName.set(f.name, f)
  }
  const out = new Set()            // byName：所有 files[].name（含无 boundFiles 的老记录）
  const shaVerified = new Set()    // 真核过「目录绑定 + 字节数 + sha256」的成员，才配授权删除
  for (const f of (meta.files || [])) {
    const name = f && f.name
    if (!name) continue
    const bound = boundByName.get(name)
    if (bound) {
      // 目录必须就是这本账所在目录，且当前文件内容身份（字节数+sha256）须吻合登记值。
      // 任一项不满足 → 这条记录连 byName 身份都不给（同名替换/外部目录污染/内容变化都落这里）。
      if (typeof bound.dir !== 'string' || (resolve(bound.dir) !== resolve(dir) && !priorExport(dir, name, meta))) continue
      try {
        const cur = fileIdentity(join(dir, name))
        if (cur.bytes !== bound.bytes || cur.sha256 !== bound.sha256) continue
      } catch { continue }
      shaVerified.add(name)
    }
    // 无 boundFiles 条目的老记录只进 byName、不进 shaVerified：存量账本不迁移，
    // 但不能把「名字记过」当成「已核 sha256」——件 C 的删除授权只认后者。
    out.add(name)
  }
  return withShaVerified(out, shaVerified)
}

/**
 * 双集合载体：返回体本身仍是 byName（Set，向后兼容所有 .has/.size 调用方与 C401/C411），
 * .shaVerified 子集只含真正核过 dir+bytes+sha256 的成员，供删除授权单独取用。
 * 语义就是 { byName, shaVerified }，但不动现有调用方，避免大范围形状改造的中间态崩盘。
 */
function withShaVerified(byName, shaVerified = new Set()) {
  byName.shaVerified = shaVerified
  return byName
}

/**
 * 0.4.23 紧急返修：文件身份 = 字节数 + 内容 sha256。
 * 用它证明「账本登记的那份」就是「目录里当前这份」——同名替换后内容变了就对不上，
 * 因而旧记录无法授权删除后来换上去的同名用户文件。
 */
export function fileIdentity(p) {
  const st = statSync(p)
  return { bytes: st.size, sha256: createHash('sha256').update(readFileSync(p)).digest('hex') }
}

/**
 * 0.4.23 紧急返修：带目录绑定 + 内容身份的记账，供 printText 的实际落点分组调用。
 * · 每个实际写入目录各自记一本账，记录里 dir=该目录绝对路径 —— 读侧不再靠 basename 猜归属。
 * · 同时照常经 mergeLedger 写 files[].name，兼容既有按名字读账的判据（C221/C547 等）。
 * · boundFiles 只增不改：老条目原样留，存量无此字段的账本不回填。
 */
export function recordBoundArtifacts(dir, entries = []) {
  let meta = {}
  let isNew = false
  let borrowed = false
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
    // 只在「本插件自己的 v2 账本」上追加。用户普通目录里已有的 meta.json 原样保留，
    // 不借记账往里塞 files / ledgerVersion / boundFiles（二轮返修的第四类碰撞）。
    if (raw && raw.ledgerVersion === 2) meta = raw
    else if (raw) borrowed = true
  } catch { isNew = true }
  // 认不出是自己的账本 → 整本跳过：外部产物保守留存，绝不改写用户文件。
  //   外部目录已在 recordWrittenArtifacts 上游按 cacheDir 拦掉，本分支仅防御直接调用（是否移除留待后续版本）。
  if (borrowed) return []
  meta = mergeLedger(meta, entries, isNew ? makeMetaFields() : null)
  if (!Array.isArray(meta.boundFiles)) meta.boundFiles = []
  const bound = new Map()
  for (const f of meta.boundFiles) if (f && f.name) bound.set(f.name, f)
  for (const e of entries) {
    if (!e || e.name === 'meta.json' || e.name.endsWith('.tool.txt')) continue
    if (typeof e.sha256 !== 'string') continue
    bound.set(e.name, { name: e.name, dir: resolve(dir), bytes: e.bytes, sha256: e.sha256 })
  }
  meta.boundFiles = [...bound.values()]
  const p = join(dir, 'meta.json')
  const tmp = `${p}.tmp`
  // 2026-12-11 修 local 部分成功：tmp 写完裸 renameSync 在 Windows 会撞 EPERM/EBUSY
  // （杀软/索引器短暂持有刚写出的文件），失败被上层空 catch 吞掉 → 只剩 meta.json.tmp、
  // 正式 meta.json 缺 → 后台 shaVerified 空 → 帧判无凭证 removed=0。
  // 失败不再静默：清掉半截 tmp 后把 errno 抛给调用方（由它记诊断、保住帧），并留一次直写兜底。
  try {
    writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', 'utf8')
    renameWithRetry(tmp, p)
  } catch (e) {
    // 带重试的 rename 仍失败：只在「正式 meta.json 不存在」时新建写补凭证（这正是本次要救的症状——
    // 只剩 tmp、正式文件缺）。用 flag:'wx' 而非默认 'w'：p 已存在时直接 EEXIST 抛错，
    // 绝不覆盖/截断一份原本合法的旧账本（'w' 会先截为 0，中途失败就把 boundFiles/sha256 毁成半截，
    // 后台从此失去凭证、退回 removed=0 病根）。新建成功就清掉半截 tmp，失败把 errno 抛给调用方报"部分成功"。
    writeFileSync(p, JSON.stringify(meta, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
    try { rmSync(tmp, { force: true }) } catch {}
  }
  return meta.files
}

/**
 * 0.4.23 紧急返修：printText 收尾统一走这里，按产物**实际所在目录**分组记账。
 * · txt/json 跟随 target（可能在外部 defaultOut），wrapped 恒在 videoDir —— 按 dirname(path) 分组；
 * · 只登记真的写成功的路径（p 为空/文件不存在就跳过），并把 bytes+sha256 一起记，供读侧自证。
 * · 每个目录各自写自己那本账，不再把外部目录的 basename 塞进 videoDir 账本（B 的病根）。
 *
 * 0.4.23 起：外部输出目录只交付 txt/json 约定产物，不再落 meta.json。
 *   · 只给落在 cacheDir() 之下的目录记 files/boundFiles 账；外部目录的组直接跳过。
 *   · 判定用 path.relative 不以 .. 开头且非绝对路径，不用字符串前缀（cache 与 cache-evil 会误判）。
 *   · 外部写入凭证 recordWrites 不在这里，仍按完整路径记进缓存 meta.json，外部重跑照常命中。
 */
export function recordWrittenArtifacts(paths = []) {
  let root = null
  // 缓存根没初始化时 cacheDir 会抛错；这里静默跳过记账，不往外写账本，交由调用方处理初始化。
  try { root = resolve(cacheDir()) } catch { return }
  const groups = new Map()
  for (const p of paths) {
    if (!p) continue
    try {
      const st = statSync(p)
      if (!st.isFile()) continue
      const dir = resolve(dirname(p))
      const rel = relative(root, dir)
      if (rel.startsWith('..') || isAbsolute(rel)) continue // 外部目录：不在此记.files/boundFiles 账
      if (!groups.has(dir)) groups.set(dir, [])
      const id = fileIdentity(p)
      groups.get(dir).push({ name: basename(p), bytes: id.bytes, sha256: id.sha256 })
    } catch {}
  }
  for (const [dir, entries] of groups) {
    try { recordBoundArtifacts(dir, entries) } catch {}
  }
}

/**
 * 三轮返修（0832）：写入凭证——只服务「写入端重跑判归属」，绝不授予清理权限。
 *
 * 为什么单独一套凭证，不复用 files/boundFiles：
 *   · files/boundFiles 是**清理凭证**，决定删不删；把写入判据混进去，等于给用户目录的
 *     同名文件发删除授权，正是前两轮一直在堵的口子。
 *   · writes 只回答一个窄问题：「这个完整路径上的这份内容，是不是本产品上次成功写下的？」
 *     键用**绝对路径**（不是 basename），因为同一目录下的 txt/json/wrapped 必须逐份独立判定，
 *     不能让一份的授权顺着 basename 流到兄弟件。
 *   · 值记字节数 + sha256：内容吻合才算「自己刚写的」，用户换了内容就判未证实归属。
 *   · 写在视频缓存目录 videoDir(bv) 自己的 meta.json 里。缓存丢了/账本被用户换掉 → 查不到
 *     凭证 → 走保守保全（改道），不把它当作本产品写过的。
 *
 * 注意：本函数**只往 meta.writes 增改**，不碰 files/boundFiles/ledgerVersion 的语义；
 * 对外部借用的用户 meta.json 仍整本跳过（borrowed 防护），绝不改写用户的文件。
 */
export function recordWrites(dir, writes = []) {
  let meta = {}
  let borrowed = false
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
    if (raw && raw.ledgerVersion === 2) meta = raw
    else if (raw) borrowed = true
  } catch {}
  if (borrowed) return false
  // 空账（首次写入/文件不存在读出的 {}）按本产品 v2 账本初始化，
  // 否则 ownsWrite 认不出这本账、凭证白写。空对象 {} 是 truthy，不能只判 !meta。
  if (!meta || typeof meta !== 'object' || meta.ledgerVersion !== 2) meta = mergeLedger({}, [], makeMetaFields())
  if (meta.ledgerVersion !== 2) return false
  if (!meta.writes || typeof meta.writes !== 'object' || Array.isArray(meta.writes)) meta.writes = {}
  let changed = false
  for (const w of writes) {
    if (!w || !w.path) continue
    const key = resolve(w.path)
    const val = { bytes: w.bytes, sha256: w.sha256 }
    if (JSON.stringify(meta.writes[key]) !== JSON.stringify(val)) {
      meta.writes[key] = val
      changed = true
    }
  }
  if (!changed) return true // 无变化也视为成功（幂等重跑不反复写盘）
  // 复用 config.mjs 已有的原子写（writeJsonAtomic）：临时文件清理走它已登记的 rmSync 落点，
  // 这里不再新增一条产品删除路径，边界守卫与 LEGACY 快照都不用改。
  try {
    writeJsonAtomic(join(dir, 'meta.json'), meta, 2)
    return true
  } catch {
    return false
  }
}

/**
 * 这份路径的内容是否等于本产品上次成功写下的那份（凭证命中且内容身份吻合）。
 * credDir = 凭证所在目录（缓存内 videoDir(bv)），p = 待判定的落点完整路径（可能在外部目录）。
 * 凭证统一存缓存内、键用 p 的完整路径，故同一目录的 txt/json/wrapped 各自独立判定，互不授权。
 */
export function ownsWrite(credDir, p) {
  try {
    const key = resolve(p)
    const meta = JSON.parse(readFileSync(join(credDir, 'meta.json'), 'utf8'))
    if (!meta || meta.ledgerVersion !== 2) return false
    const rec = meta.writes?.[key] ?? (dirname(key) === resolve(credDir) ? priorExport(credDir, basename(key), meta) : null)
    if (!rec || typeof rec.bytes !== 'number' || typeof rec.sha256 !== 'string') return false
    const cur = fileIdentity(p)
    return cur.bytes === rec.bytes && cur.sha256 === rec.sha256
  } catch { return false }
}

/**
 * 逐写盘点、只认刚写成功的产物、不信目录快照。
 * 读该目录 meta.json → mergeLedger(entries) → 先写 .tmp 再 rename 原子替换，
 * 返回合并后的 files。供非 writeMeta 的写盘点（如抽帧产物）用：记账失败不该影响主流程。
 */
export function appendLedger(dir, entries = []) {
  let meta = {}
  let isNew = false
  try {
    meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
  } catch { isNew = true }
  // 0.4.13（§5.8.7）：新建账本落六字段；存量 v2 账本（读到 meta）一律不补——保持原样。
  //   抽帧子目录的 source/producedBy 在调用点给不出，makeMetaFields 写空值不编造。
  meta = mergeLedger(meta, entries, isNew ? makeMetaFields() : null)
  const p = join(dir, 'meta.json')
  const tmp = p + '.tmp'
  // 2026-12-11 同 recordBoundArtifacts：带重试的原子替换；rename 失败时仅新建写兜底（flag:'wx'），
  // p 已存在则 EEXIST 抛错、绝不截断旧账本。详见 recordBoundArtifacts 同段注释。
  try {
    writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', 'utf8')
    renameWithRetry(tmp, p)
  } catch (e) {
    writeFileSync(p, JSON.stringify(meta, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
    try { rmSync(tmp, { force: true }) } catch {}
  }
  return meta.files
}

/**
 * 抢不到锁时的等待：每隔 pollMs 重读一次 manifest，hit(m) 说「这份已经够用」就把它交回去。
 *
 * 存在的理由：三个入口原来各写一遍 for 循环（唯一差别是次数 30 / 60 / 60 与判据），
 * 而这段等待的语义很容易写歪——「等的是 manifest，不是目录里有多少文件」。
 * 命中判据由调用方给（peek 看 5 张、frames 看时刻集合、通用 URL 抽帧看 step）。
 *
 * 返回命中的 manifest，没等到返回 null（由调用方决定抛什么错）。
 */
export async function waitManifest(dir, hit, { tries = 60, pollMs = 1000, sleep = defaultSleep } = {}) {
  for (let i = 0; i < tries; i++) {
    await sleep(pollMs)
    const m = readManifest(dir)
    if (hit(m)) return m
  }
  return null
}
