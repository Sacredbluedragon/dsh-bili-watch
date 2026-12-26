/**
 * k8-empty-clean-feedback-probe.mjs —— K8 空目录反馈探针。
 * 1) CLI：裸空 BV、嵌套空 BV、混放样本分别跑 dry-run → clean → dry-run；
 * 2) 面板：真实路由 /cache/preview + /cache/clear，再抠 fmtGenClearMsg 原样求值；
 * 3) 面板确认框：抠 clearAllConfirmNode 原样函数体，验证空目录与受保护项分组。
 * 全部在 os.tmpdir 独立临时根，跑完清理；不改用户缓存。
 */
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'

const ROOT = path.resolve(process.argv[2] || '.')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k8-empty-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
fs.writeFileSync(path.join(deps, 'deps-config.json'), '{}\n')

const mkRoot = (tag) => {
  // BILI_WATCH_CACHE 指向父目录时 resolveCacheDir 会再拼一层专用子目录；探针直接指到专用根。
  const root = path.join(tmp, tag, SPECIAL_ROOT_NAME)
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  return root
}
const mkBv = (root, name, extra = {}) => {
  const d = path.join(root, name)
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ bv: name, ledgerVersion: 2, files: [] }) + '\n')
  for (const [n, c] of Object.entries(extra)) {
    const p = path.join(d, n)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, c)
  }
  return d
}
const mkBare = (root, name = 'BV1bare00000') => {
  const d = path.join(root, name)
  fs.mkdirSync(d, { recursive: true })
  return d
}
const mkNested = (root, name = 'BV1nest00000') => {
  const d = path.join(root, name, 'frames', 'p1', 'batch')
  fs.mkdirSync(d, { recursive: true })
  return path.join(root, name)
}
const exists = (p) => fs.existsSync(p)

const runCli = (root, args) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'look.mjs'), 'clean', '--permanent', ...args], {
    cwd: ROOT,
    env: { ...process.env, BILI_WATCH_CACHE: root, DSH_HOME: home, BILI_WATCH_DEPS: deps },
    encoding: 'utf8',
    timeout: 90000,
  })
  return { status: r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || ''), error: r.error ? String(r.error) : null }
}

const out = { tmp, cli: {}, panel: {}, confirm: {}, assert: {}, fatal: null }
try {
  // ── CLI 1：裸空 BV ──────────────────────────────────────────────
  const cb = mkRoot('cli-bare')
  mkBare(cb)
  const cbDry = runCli(cb, ['--dry-run'])
  const cbAct = runCli(cb, [])
  const cbAgain = runCli(cb, ['--dry-run'])
  out.cli.bare = { dry: cbDry, act: cbAct, again: cbAgain, existsAfter: exists(path.join(cb, 'BV1bare00000')) }

  // ── CLI 2：嵌套空 BV ────────────────────────────────────────────
  const cn = mkRoot('cli-nested')
  mkNested(cn)
  const cnDry = runCli(cn, ['--dry-run'])
  const cnAct = runCli(cn, [])
  const cnAgain = runCli(cn, ['--dry-run'])
  out.cli.nested = { dry: cnDry, act: cnAct, again: cnAgain, existsAfter: exists(path.join(cn, 'BV1nest00000')) }

  // ── CLI 3：混放（裸空 + 嵌套空 + 正常 + 零字节 + 真保留）───────────
  const cm = mkRoot('cli-mixed')
  mkBare(cm)
  mkNested(cm)
  mkBv(cm, 'BV1normal000', { 'text.txt': 'hello', 'frames/p1/at-3p-aabbccdd/f_0m00s.jpg': 'jpg' })
  mkBv(cm, 'BV1zero00000', { 'text.txt': '' })
  mkBv(cm, 'BV1mixed0000', { 'notes.txt': 'mine' })
  const cmDry = runCli(cm, ['--dry-run'])
  const cmAct = runCli(cm, [])
  const cmAgain = runCli(cm, ['--dry-run'])
  out.cli.mixed = {
    dry: cmDry, act: cmAct, again: cmAgain,
    tree: {
      bareGone: !exists(path.join(cm, 'BV1bare00000')),
      nestedKept: exists(path.join(cm, 'BV1nest00000')),
      normalGone: !exists(path.join(cm, 'BV1normal000', 'meta.json')),
      zeroGone: !exists(path.join(cm, 'BV1zero00000', 'meta.json')),
      mixedKept: exists(path.join(cm, 'BV1mixed0000', 'notes.txt')),
    },
  }

  // 全清：只保留预览时已空的 BV 壳；有文件的对照按既有全清边界处理。
  const ca = mkRoot('cli-all')
  const barePath = mkBare(ca), nestedPath = path.join(mkNested(ca), 'frames', 'p1', 'batch')
  const filePath = path.join(ca, 'login-qr.png')
  fs.writeFileSync(filePath, 'control')
  const allDry = runCli(ca, ['--all', '--dry-run'])
  const allBefore = exists(barePath) && exists(nestedPath) && exists(filePath)
  const allAct = runCli(ca, ['--all'])
  const allAgain = runCli(ca, ['--all', '--dry-run'])
  out.cli.all = { dry: allDry, act: allAct, again: allAgain, dryUntouched: allBefore,
    tree: { bare: exists(barePath), nested: exists(nestedPath), file: exists(filePath) } }

  // ── 面板：同一进程真起 index.js 路由 ────────────────────────────
  const pc = mkRoot('panel')
  process.env.BILI_WATCH_CACHE = pc
  process.env.DSH_HOME = home
  process.env.BILI_WATCH_DEPS = deps
  const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  const regs = []
  const ctx = {
    logger: { warn() {}, info() {}, error() {} },
    commands: { register() {} }, on() {},
    get() { return { register() {} } },
    effect(fn) { return fn() },
    webServer: { register(rt) { regs.push(rt); return () => {} } },
  }
  mod.apply(ctx)
  // apply 会 bootCache 自动清理一次，样本放到 apply 之后，避免启动清理抢在预览前移走裸空目录。
  mkBare(pc)
  const route = regs[0]
  if (!route) throw new Error('index.js 未注册路由')
  const mkRes = () => ({
    code: null, body: null,
    writeHead(c) { this.code = c; return this }, setHeader() { return this },
    end(b) { this.body = String(b); return this }, write() { return this },
  })
  const mkReq = (url, body) => ({
    method: 'POST', url,
    headers: { host: '127.0.0.1:1', 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
    on(ev, cb) { if (ev === 'data') setTimeout(() => cb(JSON.stringify(body)), 0); if (ev === 'end') setTimeout(cb, 0); return this },
  })
  const call = async (url, body) => {
    const res = mkRes()
    await route.handler(mkReq(url, body), res)
    let json = null
    try { json = JSON.parse(res.body) } catch {}
    return { code: res.code, json }
  }
  const clientSrc = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
  const fmtAt = clientSrc.indexOf('function fmtGenClearMsg(')
  const fmtEnd = clientSrc.indexOf('\n}', fmtAt) + 2
  const fmt = new Function(`${clientSrc.slice(fmtAt, fmtEnd)}; return fmtGenClearMsg`)()
  const msg = (r) => fmt(r?.json?.data || {}, r?.json, (n) => `${n} B`)

  const p1 = await call('/api/bili-watch/cache/preview?summary=1', {})
  const f1 = await call('/api/bili-watch/cache/preview', {})
  const c1 = await call('/api/bili-watch/cache/clear', { mode: 'permanent' })
  const p2 = await call('/api/bili-watch/cache/preview?summary=1', {})
  const f2 = await call('/api/bili-watch/cache/preview', {})
  out.panel.bare = {
    previewSummary: p1.json?.data?.breakdown?.removable,
    previewTokens: Array.isArray(f1.json?.data?.tokens) ? f1.json?.data?.tokens.length : null,
    previewSkipped: (f1.json?.data?.skipped || []).map((s) => ({ name: s.name, kind: s.kind })),
    clear: {
      ok: c1.json?.ok, removed: c1.json?.data?.removed,
      receiptEmptyRemoved: (c1.json?.data?.receipt?.emptyRemoved || []).map((s) => s.name),
      receiptEmpty: (c1.json?.data?.receipt?.empty || []).map((s) => s.name),
      msg: msg(c1),
    },
    afterSummary: p2.json?.data?.breakdown?.removable,
    afterSkipped: (f2.json?.data?.skipped || []).map((s) => ({ name: s.name, kind: s.kind })),
    existsAfter: exists(path.join(pc, 'BV1bare00000')),
  }

  // 加嵌套空、正常、零字节、真保留样本
  mkNested(pc)
  mkBv(pc, 'BV1normal000', { 'text.txt': 'hello', 'frames/p1/at-3p-aabbccdd/f_0m00s.jpg': 'jpg' })
  mkBv(pc, 'BV1zero00000', { 'text.txt': '' })
  mkBv(pc, 'BV1mixed0000', { 'notes.txt': 'mine' })
  const p3 = await call('/api/bili-watch/cache/preview?summary=1', {})
  const f3 = await call('/api/bili-watch/cache/preview', {})
  const c3 = await call('/api/bili-watch/cache/clear', { mode: 'permanent' })
  const p4 = await call('/api/bili-watch/cache/preview?summary=1', {})
  out.panel.mixed = {
    previewSummary: p3.json?.data?.breakdown?.removable,
    previewSkipped: (f3.json?.data?.skipped || []).map((s) => ({ name: s.name, kind: s.kind })),
    clear: {
      ok: c3.json?.ok, removed: c3.json?.data?.removed,
      receiptEmptyRemoved: (c3.json?.data?.receipt?.emptyRemoved || []).map((s) => s.name),
      receiptEmpty: (c3.json?.data?.receipt?.empty || []).map((s) => s.name),
      msg: msg(c3),
    },
    afterSummary: p4.json?.data?.breakdown?.removable,
    tree: {
      bareGone: !exists(path.join(pc, 'BV1bare00000')),
      nestedKept: exists(path.join(pc, 'BV1nest00000')),
      normalGone: !exists(path.join(pc, 'BV1normal000', 'meta.json')),
      zeroGone: !exists(path.join(pc, 'BV1zero00000', 'meta.json')),
      mixedKept: exists(path.join(pc, 'BV1mixed0000', 'notes.txt')),
    },
  }

  // 移除混放项和已清空成壳的 normal，留下纯嵌套空壳，验证“没有可清理的条目（仅剩空目录，已保留）”
  fs.rmSync(path.join(pc, 'BV1mixed0000'), { recursive: true, force: true })
  fs.rmSync(path.join(pc, 'BV1normal000'), { recursive: true, force: true })
  const p5 = await call('/api/bili-watch/cache/preview?summary=1', {})
  const f5 = await call('/api/bili-watch/cache/preview', {})
  const c5 = await call('/api/bili-watch/cache/clear', { mode: 'permanent' })
  const p6 = await call('/api/bili-watch/cache/preview?summary=1', {})
  const f6 = await call('/api/bili-watch/cache/preview', {})
  out.panel.nested = {
    previewSummary: p5.json?.data?.breakdown?.removable,
    previewTokens: Array.isArray(f5.json?.data?.tokens) ? f5.json?.data?.tokens.length : null,
    previewSkipped: (f5.json?.data?.skipped || []).map((s) => ({ name: s.name, kind: s.kind })),
    clear: {
      ok: c5.json?.ok, removed: c5.json?.data?.removed,
      receiptEmptyRemoved: (c5.json?.data?.receipt?.emptyRemoved || []).map((s) => s.name),
      receiptEmpty: (c5.json?.data?.receipt?.empty || []).map((s) => s.name),
      msg: msg(c5),
    },
    afterSummary: p6.json?.data?.breakdown?.removable,
    afterSkipped: (f6.json?.data?.skipped || []).map((s) => ({ name: s.name, kind: s.kind })),
    existsAfter: exists(path.join(pc, 'BV1nest00000')),
  }

  const panelBare = mkBare(pc), panelNested = path.join(pc, 'BV1nest00000', 'frames', 'p1', 'batch')
  const panelFile = path.join(pc, 'login-qr.png')
  fs.writeFileSync(panelFile, 'control')
  const ap = (await call('/api/bili-watch/cache/preview', {})).json
  const panelDryUntouched = exists(panelBare) && exists(panelNested) && exists(panelFile)
  const ac = await call('/api/bili-watch/cache/clear', { all: true, confirmed: true, tokens: ap.data.tokens, previewId: ap.data.previewId })
  const afterAll = (await call('/api/bili-watch/cache/preview', {})).json
  out.panel.all = { count: ap.data.count, files: ap.data.files, skipped: ap.data.skipped, dryUntouched: panelDryUntouched,
    ok: ac.json?.ok, receipt: ac.json?.data?.receipt, msg: msg(ac),
    again: { count: afterAll.data.count, skipped: afterAll.data.skipped },
    tree: { bare: exists(panelBare), nested: exists(panelNested), file: exists(panelFile) } }

  // ── 确认框原样函数求值：空目录单列，不再说“已原位置保留”────────
  const grabFn = (src, sig) => {
    const i = src.indexOf(sig)
    if (i < 0) return null
    const open = src.indexOf('{', i)
    let depth = 0
    for (let k = open; k < src.length; k++) {
      const c = src[k]
      if (c === '{') depth++
      else if (c === '}') { depth--; if (depth === 0) return src.slice(i, k + 1) }
    }
    return null
  }
  const fns = ['function clearAllLabel(deleteMode) {', 'function clearAllConfirmWording(deleteMode) {', 'function clearAllConfirmNode(h, o) {']
    .map((sig) => grabFn(clientSrc, sig))
  if (fns.some((x) => !x)) throw new Error('确认框函数抽取失败')
  const F = new Function(`${fns.join('\n')}\nreturn { clearAllConfirmNode }`)()
  const nodes = []
  const h = (tag, props, ...kids) => { const n = { tag, props: props || {}, kids }; nodes.push(n); return n }
  const texts = (n, acc = []) => {
    if (n == null || typeof n === 'boolean') return acc
    if (typeof n === 'string' || typeof n === 'number') { acc.push(String(n)); return acc }
    if (Array.isArray(n)) { n.forEach((x) => texts(x, acc)); return acc }
    if (n && n.tag) n.kids.forEach((x) => texts(x, acc))
    return acc
  }
  const dlg = F.clearAllConfirmNode(h, {
    preview: ap.data, deleteMode: 'permanent',
    skipped: [
      ...ap.data.skipped,
      { name: '_logs', why: '日志保护' },
    ],
    fmt: (b) => `${b} B`, confirm() {}, cancel() {},
  })
  const flat = texts(dlg)
  const emptyNode = nodes.find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-bl-clearall-empty'))
  const skipNode = nodes.find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-bl-clearall-skipped'))
  out.confirm = {
    hasEmptyNode: !!emptyNode,
    hasSkipNode: !!skipNode,
    emptyTexts: emptyNode ? texts(emptyNode) : [],
    skipTexts: skipNode ? texts(skipNode) : [],
    saysKept: flat.some((t) => t.includes('不会移除已有空目录')) && !flat.some((t) => t.includes('可能移除')),
    skipHasBare: skipNode ? texts(skipNode).some((t) => t.includes('BV1bare00000')) : null,
  }

  // ── 断言 ────────────────────────────────────────────────────────
  const has = (s, x) => String(s || '').includes(x)
  const bareDry = cbDry.stdout
  const bareAct = cbAct.stdout
  const nestedDry = cnDry.stdout
  const nestedAct = cnAct.stdout
  const mixedDry = cmDry.stdout
  const mixedAct = cmAct.stdout
  const mixedAgain = cmAgain.stdout
  const bvNames = ['BV1bare00000', 'BV1nest00000']
  const fullReasons = arr => bvNames.every(n => arr?.some(i => i.name === n && i.kind === 'empty' && i.why.includes('不会移除已有空目录')))
  const cliFullExplains = s => bvNames.every(n => s.includes(n)) && s.includes('不会移除已有空目录') && !s.includes('可能移除')
  const allR = out.panel.all.receipt
  out.assert = {
    cliExit: [cbDry, cbAct, cbAgain, cnDry, cnAct, cnAgain, cmDry, cmAct, cmAgain, allDry, allAct, allAgain].every(r => r.status === 0 && !r.error),
    cliFullPreview: cliFullExplains(allDry.stdout) && allDry.stdout.includes('1 项 / 1 个文件') && allDry.stdout.includes('login-qr.png') && allBefore,
    cliFullExecution: bvNames.every(n => allAct.stdout.includes('未清理空目录：' + n)) && allAct.stdout.includes('1 个文件') && out.cli.all.tree.bare && out.cli.all.tree.nested && !out.cli.all.tree.file,
    cliFullAgain: cliFullExplains(allAgain.stdout) && allAgain.stdout.includes('0 项 / 0 个文件'),
    panelFullPreview: ap.ok && ap.data.count === 1 && ap.data.files === 1 && fullReasons(ap.data.skipped) && panelDryUntouched,
    panelFullExecution: out.panel.all.ok && allR?.removedFiles === 1 && allR.empty.length === 2 && bvNames.every(n => allR.empty.some(i => i.name === n) && out.panel.all.msg.includes(n)) && out.panel.all.msg.includes('空目录未清理 2 项') && out.panel.all.tree.bare && out.panel.all.tree.nested && !out.panel.all.tree.file,
    panelFullAgain: afterAll.ok && afterAll.data.count === 0 && fullReasons(afterAll.data.skipped),
    // CLI 裸空
    cliBareDryPlan0: bareDry.includes('本次将删除 0 项 / 0 个文件'),
    cliBareDryEmptyGroup: bareDry.includes('实际清理时可能移除') && bareDry.includes('BV1bare00000'),
    cliBareDryNoSkipGroup: !bareDry.includes('跳过（不会删）：BV1bare00000'),
    cliBareDryPureMsg: bareDry.includes('没有可清理的文件'),
    cliBareActRemovedMsg: bareAct.includes('已移除空目录：BV1bare00000'),
    cliBareActPureMsg: bareAct.includes('没有可清理的文件（空目录已移除）'),
    cliBareGone: !out.cli.bare.existsAfter,
    cliBareAgainPlan0: cbAgain.stdout.includes('本次将删除 0 项 / 0 个文件') && !cbAgain.stdout.includes('BV1bare00000'),
    // CLI 嵌套空
    cliNestedDryPlan0: nestedDry.includes('本次将删除 0 项 / 0 个文件'),
    cliNestedDryEmptyGroup: nestedDry.includes('实际清理时可能移除') && nestedDry.includes('BV1nest00000'),
    cliNestedDryNoSkipGroup: !nestedDry.includes('跳过（不会删）：BV1nest00000'),
    cliNestedDryPureMsg: nestedDry.includes('没有可清理的文件'),
    cliNestedActKept: nestedAct.includes('未清理空目录：BV1nest00000'),
    cliNestedActPureMsg: nestedAct.includes('没有可清理的文件（仅剩空目录，已保留）'),
    cliNestedExists: out.cli.nested.existsAfter,
    cliNestedAgainPlan0: cnAgain.stdout.includes('本次将删除 0 项 / 0 个文件') && cnAgain.stdout.includes('实际清理时可能移除'),
    // CLI 混放
    cliMixedDryPlan: /本次将删除 \d+ 项 \/ \d+ 个文件/.test(mixedDry) && !mixedDry.includes('本次将删除 0 项 / 0 个文件'),
    cliMixedDryEmptyGroup: mixedDry.includes('实际清理时可能移除') && mixedDry.includes('BV1bare00000') && mixedDry.includes('BV1nest00000'),
    cliMixedDryNoEmptyInSkip: !/跳过（不会删）：[^\n]*BV1(?:bare|nest)/.test(mixedDry),
    cliMixedActEmptyRemoved: mixedAct.includes('已移除空目录：BV1bare00000'),
    cliMixedActEmptyKept: mixedAct.includes('未清理空目录：BV1nest00000'),
    cliMixedActMixedKept: mixedAct.includes('保留：BV1mixed0000'),
    cliMixedTree: out.cli.mixed.tree.bareGone && out.cli.mixed.tree.nestedKept && out.cli.mixed.tree.normalGone && out.cli.mixed.tree.zeroGone && out.cli.mixed.tree.mixedKept,
    cliMixedAgainNoWork: mixedAgain.includes('没有可清理的文件（未清理内容及原因见上）') && mixedAgain.includes('跳过（不会删）：BV1mixed0000') && mixedAgain.includes('实际清理时可能移除') && mixedAgain.includes('BV1nest00000'),
    // 面板 裸空
    panelBareSummary0: out.panel.bare.previewSummary?.count === 0 && out.panel.bare.previewSummary?.files === 0 && out.panel.bare.previewSummary?.bytes === 0,
    panelBareSkippedEmpty: out.panel.bare.previewSkipped.some((s) => s.kind === 'empty' && s.name === 'BV1bare00000'),
    panelBareTokens1: out.panel.bare.previewTokens === 1,
    panelBareClearEmptyRemoved: out.panel.bare.clear.ok === true && out.panel.bare.clear.removed === 0 && out.panel.bare.clear.receiptEmptyRemoved.length === 1 && out.panel.bare.clear.receiptEmpty.length === 0,
    panelBareClearMsg: /已移除空目录 1 项/.test(out.panel.bare.clear.msg || '') && /没有删除任何文件/.test(out.panel.bare.clear.msg || ''),
    panelBareGone: !out.panel.bare.existsAfter,
    panelBareAfterClean: out.panel.bare.afterSummary?.count === 0 && out.panel.bare.afterSkipped.filter((s) => s.kind === 'empty').length === 0,
    // 面板 混放
    panelMixedSkippedEmptyNested: out.panel.mixed.previewSkipped.some((s) => s.kind === 'empty' && s.name === 'BV1nest00000'),
    panelMixedClearRemoved: out.panel.mixed.clear.ok === true && out.panel.mixed.clear.removed > 0 && out.panel.mixed.clear.receiptEmptyRemoved.length === 0 && out.panel.mixed.clear.receiptEmpty.length === 2 && out.panel.mixed.clear.receiptEmpty.includes('BV1nest00000') && out.panel.mixed.clear.receiptEmpty.includes('BV1normal000'),
    panelMixedMsg: /空目录未清理 2 项/.test(out.panel.mixed.clear.msg || '') && /BV1mixed0000/.test(out.panel.mixed.clear.msg || '') && /BV1nest00000/.test(out.panel.mixed.clear.msg || '') && !/已原位置保留[^；]*BV1nest00000/.test(out.panel.mixed.clear.msg || ''),
    panelMixedTree: out.panel.mixed.tree.bareGone && out.panel.mixed.tree.nestedKept && out.panel.mixed.tree.normalGone && out.panel.mixed.tree.zeroGone && out.panel.mixed.tree.mixedKept,
    panelMixedAfterSummary: out.panel.mixed.afterSummary?.files === 2 && out.panel.mixed.afterSummary?.count === 1,
    // 面板 纯嵌套
    panelNestedSummary0: out.panel.nested.previewSummary?.count === 0 && out.panel.nested.previewSummary?.files === 0 && out.panel.nested.previewSummary?.bytes === 0,
    panelNestedSkippedEmpty: out.panel.nested.previewSkipped.some((s) => s.kind === 'empty' && s.name === 'BV1nest00000'),
    panelNestedTokens1: out.panel.nested.previewTokens === 1,
    panelNestedClearKept: out.panel.nested.clear.ok === true && out.panel.nested.clear.removed === 0 && out.panel.nested.clear.receiptEmptyRemoved.length === 0 && out.panel.nested.clear.receiptEmpty.length === 1 && out.panel.nested.clear.receiptEmpty[0] === 'BV1nest00000',
    panelNestedMsg: /没有可清理的条目（仅剩空目录，已保留）/.test(out.panel.nested.clear.msg || '') && /空目录未清理 1 项/.test(out.panel.nested.clear.msg || ''),
    panelNestedExists: out.panel.nested.existsAfter,
    panelNestedAfterClean: out.panel.nested.afterSummary?.count === 0 && out.panel.nested.afterSkipped.some((s) => s.kind === 'empty' && s.name === 'BV1nest00000'),
    // 确认框
    confirmHasEmpty: out.confirm.hasEmptyNode === true,
    confirmHasSkip: out.confirm.hasSkipNode === true,
    confirmEmptyExplainsFullMode: out.confirm.saysKept && bvNames.every(n => out.confirm.emptyTexts.some(t => t.includes(n))),
    confirmEmptyNotInSkip: out.confirm.skipHasBare === false,
  }
  const bad = Object.entries(out.assert).filter(([, v]) => !v).map(([k]) => k)
  out.fatal = bad.length ? bad.join(',') : null
} catch (e) {
  out.fatal = String(e?.stack || e).slice(0, 4000)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
console.log('K8_EMPTY_JSON=' + JSON.stringify(out))
