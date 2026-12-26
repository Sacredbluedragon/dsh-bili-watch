import { manualExecution } from '../../lib/manual-root.mjs'
import { fullClearBody } from './cache-panel-action-body.mjs'
// C360 取证夹具：清理口径与收口文案的真跑证据。
//   A1 专用根（bili_watch_71675f71）同一自放样本：常规预演保留点名 / 全清预演纳入，
//      两次干跑后样本仍在盘上。A2 兼容路径（随机根）includeUnknown 两向独立测试保留。
//   B 抠 client.js 的 doClearAll 原样函数体 + 桩，真收 setMsg 的四类文案。
//   C 用真实手动根解释器 + 四组源形回执，真求 ok / why。
//   D 读 README「缓存路径」章的清理口径与警示（对外文案，只能静态）。
// stdout 只吐一行 JSON；结论由 verify.mjs 的判据自己算。删除只落 mkdtemp 假根。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { basename, join, dirname } from 'node:path'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const own = await import(pathToFileURL(join(ROOT, 'lib', 'cache-own.mjs')).href)
const clientSrc = readFileSync(join(ROOT, 'client.js'), 'utf8')
const readmeSrc = readFileSync(join(ROOT, 'README.md'), 'utf8')

const USER_FILES = ['IMG_2043.jpg', '读书笔记.md', '我的素材']
const SAMPLE = '读书笔记.md'
const SAMPLE_BYTES = Buffer.from('abcdef', 'utf8') // 6 字节，与隔离实验同形态
const out = { fatal: null }
const roots = []

// ---------- A1：当前专用根 + 同一自放样本，常规/全清两种预演 ----------
const buildDedicated = () => {
  const parent = mkdtempSync(join(tmpdir(), 'bw-c360d-'))
  roots.push(parent)
  const root = join(parent, SPECIAL_ROOT_NAME)
  mkdirSync(root)
  writeFileSync(join(root, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  writeFileSync(join(root, SAMPLE), SAMPLE_BYTES)
  // own 产物对照：login-qr.png 是常规 clean 也删的可证文件，证明常规预演不是「什么都不删」。
  writeFileSync(join(root, 'login-qr.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  return root
}
const sampleAlive = (root) => {
  try { return readFileSync(join(root, SAMPLE)).equals(SAMPLE_BYTES) } catch { return false }
}

// ---------- A2：兼容路径（随机根，非专用名），includeUnknown 开关两向 ----------
const buildRoot = () => {
  const root = mkdtempSync(join(tmpdir(), 'bw-c360-'))
  roots.push(root)
  writeFileSync(join(root, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  writeFileSync(join(root, 'meta.json'), JSON.stringify({ ledgerVersion: 2, files: [] }))
  for (const n of USER_FILES) writeFileSync(join(root, n), 'user-data')
  return root
}

// ---------- B：抠 doClearAll 原样函数体，喂四类回包桩 ----------
const fnBody = () => fullClearBody(clientSrc)
const runPanel = (body, reply) => {
  if (!body) return { error: 'doClearAll 函数体抠不出来' }
  const msgs = []
  const ctx = {
    jpost: async () => reply,
    setCacheDlg: () => {},
    setCacheMoreFeedback: (s) => msgs.push(String(s)),
    dirtyRef: { current: true },
    load: async () => {},
    refreshFacts: async () => {},
  }
  // 执行全清确认回调，采集实际送入详情区的反馈。
  const fmtAt = clientSrc.indexOf('function fmtGenClearMsg(')
  const formatter = clientSrc.slice(fmtAt, clientSrc.indexOf('\n}', fmtAt) + 2)
  const fn = new Function(
    'ctx',
    `${formatter}
     const fmtBytes = (n) => n + ' B'
     const { jpost, setCacheDlg, setCacheMoreFeedback, dirtyRef, load, refreshFacts } = ctx
     const allPreview = ctx.allPreview
     return (async () => { ${body} })()`,
  )
  return fn(ctx).then(() => ({ msgs })).catch((e) => ({ msgs, error: String(e?.message || e) }))
}

// C: the root HTTP route now takes its decision from the TS interpreter, not a substring of index.js.
const runReply = ({failed, overflow}) => {
  const raw = {dryRun:false,files:0,bytes:0,removedItems:0,plan:[],skipped:[],failed,
    emptyRemoved:[],direct:[],recycled:[],overflow:{count:overflow.count,bytes:overflow.count}}
  const report = manualExecution(raw, false, true)
  return {ok: !report.partial, why: report.why, phase: report.manualRoot.facts?.phase}
}

try {
  // A1 专用根：同一自放样本，常规预演保留 / 全清预演纳入；两次干跑后样本仍在。
  {
    const root = buildDedicated()
    const normal = own.removeOwned(root, { mode: 'permanent', dryRun: true })
    const aliveAfterNormal = sampleAlive(root)
    const all = own.removeAllOwned(root, { mode: 'permanent', dryRun: true })
    const names = (plan) => plan.map((e) => typeof e === 'string' ? e : e.name)
    out.dedicated = {
      rootName: basename(root),
      sampleName: SAMPLE,
      sampleBytes: SAMPLE_BYTES.length,
      normal: {
        plan: names(normal.plan),
        skipped: normal.skipped.map((s) => ({ name: s.name, why: s.why })),
        sampleAlive: aliveAfterNormal,
      },
      all: {
        plan: all.plan.map((e) => ({ name: e.name, files: e.files, bytes: e.bytes })),
        sampleAlive: sampleAlive(root),
      },
    }
  }

  // A2 兼容路径：随机根默认全保留 / includeUnknown 后全进 plan（独立测试保留）。
  {
    const r = buildRoot()
    const def = own.removeAllOwned(r, { mode: 'permanent', dryRun: true })
    const chk = own.removeAllOwned(r, { mode: 'permanent', dryRun: true, includeUnknown: true })
    out.compat = {
      defaultPlan: def.plan.map((e) => typeof e === 'string' ? e : e.name),
      checkedPlan: chk.plan.map((e) => typeof e === 'string' ? e : e.name),
      userFiles: USER_FILES,
    }
  }

  // B
  const body = fnBody()
  out.bodyLength = body.length
  out.panel = {}
  // 退役 fallback：回收失败走 failed 带真实原因（why 已写「已保留原文件」），不再有 fallback 字段。
  out.panel.failed = await runPanel(body, {
    ok: false, why: '部分失败：1 项',
    data: { items: 2, removed: 2, failed: [{ name: 'BV1xx.mp4', why: 'EPERM: 已保留原文件，没有改走永久删除' }] },
  })
  out.panel.zero = await runPanel(body, {
    ok: true, data: { items: 0, skippedOverflow: { count: 3 } },
  })
  out.panel.partial = await runPanel(body, {
    ok: false, why: '部分失败：2 项；回收站空间不足跳过 3 项',
    data: {
      items: 0, failed: [{ name: '卡住的.log', why: 'EPERM: 已保留原文件' }],
      skipped: [{ name: '我的照片.jpg', why: '认不出归属' }],
    },
  })
  out.panel.normal = await runPanel(body, {
    ok: true, data: { items: 3, removed: 3 },
  })

  // C
  out.reply = {
    overflowOnly: runReply({ failed: [], overflow: { count: 3 } }),
    failedOnly: runReply({ failed: [{ name: 'x' }], overflow: { count: 0 } }),
    clean: runReply({ failed: [], overflow: { count: 0 } }),
    both: runReply({ failed: [{ name: 'x' }, { name: 'y' }], overflow: { count: 3 } }),
  }

  // D：只截「缓存路径」本章，到下一个二级标题为止。固定字数会跨到「卸载后残留」，
  //   那边也有「不会删/一并删」字样，会把文案断言拼成假绿。
  const at = readmeSrc.indexOf('## 缓存路径')
  let stop = at >= 0 ? readmeSrc.indexOf('\n## ', at) : -1
  if (stop < at) stop = readmeSrc.length
  out.readme = {
    section: at >= 0 ? readmeSrc.slice(at, stop) : '',
    found: at >= 0,
    warningLines: at >= 0
      ? readmeSrc.slice(at, stop).split('\n').filter((l) => /^>\s?/.test(l))
      : [],
  }
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 1200)
} finally {
  for (const r of roots) { try { rmSync(r, { recursive: true, force: true }) } catch {} }
}
console.log(JSON.stringify(out))
