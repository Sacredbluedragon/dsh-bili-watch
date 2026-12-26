/**
 * 面板首批（2026-12-23）：依赖行动作资格与删除回执规则 —— 真起宿主路由验。
 *
 *   覆盖落盘契约（_临时/20261223-面板首批/dsh/接口.md）：
 *     · /status 每行带 actions.download / actions.delete（allowed / why / busy / busyWhy），
 *       credential 行另带 credentialResidue{present, locations}；
 *     · /download 在路由层按行资格重判：已就绪、凭证、不适用一律拒；忙碌给具体原因（不拉子进程）；
 *     · /delete 未确认 credential（缺省 / 'true' / 'yes'）只跳过 credential、其它目标照常执行；
 *       confirmed 只认 true / 1 / '1'；
 *     · results 逐目标回执：deleted / partial / failed / skipped + locations + remaining；
 *       凭证删后回读；模型多副本只剩其它位置 → partial；未确认/不存在/锁占用 → skipped；
 *       迁移锁阻塞全部，普通下载锁只阻塞依赖类目标、不阻塞凭证。
 *
 *   隔离：DSH_HOME / BILI_WATCH_DEPS / BILI_WATCH_PROJ 全指 mkdtemp，不碰真实凭证与依赖。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeCtx } from './fake-ctx.mjs'
import { makeDeleteResult, summarizeDeleteResults } from '../../lib/dep-actions.mjs'
import { adoptLegacyCred } from '../../lib/cred.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const idxSrc = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8')
const lookSrc = fs.readFileSync(path.join(ROOT, 'tools', 'look.mjs'), 'utf8')
function fnBody(src, name) {
  const start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('no function ' + name)
  let i = src.indexOf('{', start), depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  if (end < 0) throw new Error('unbalanced ' + name)
  return src.slice(start, end)
}

// 子进程模式（D-O23 真互斥窗口）：父进程在 chlid 持 deps-delete 锁删除大量模型文件时并发请求 /delete 与 /download。
//   只跑一次 POST /delete model，输出 CHILD_DELETE_JSON=... 后退出。
if (process.env.PANEL_DEP_ACTIONS_CHILD === '1') {
  const tmpc = process.env.PANEL_DEP_ACTIONS_TMP
  process.env.DSH_HOME = path.join(tmpc, 'home')
  process.env.BILI_WATCH_DEPS = path.join(tmpc, 'deps')
  process.env.BILI_WATCH_PROJ = path.join(tmpc, 'proj')
  delete process.env.BILI_WATCH_CACHE
  const m = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  let cap = null
  const ctxc = fakeCtx({ base: {
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (r) => { cap = r; return () => {} } },
    commands: { register: () => {} }, on: () => {}, get: () => null,
    logger: { info() {}, warn() {}, error() {} },
  } })
  try { m.apply(ctxc); delete m.apply } catch {}
  const req = new EventEmitter()
  req.method = 'POST'; req.url = '/api/bili-watch/delete'
  req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
  req.socket = { remoteAddress: '127.0.0.1' }
  let rawc = null
  const resc = { writeHead() {}, end(s) { rawc = s } }
  const p = cap.handler(req, resc)
  setImmediate(() => { req.emit('data', JSON.stringify({ targets: ['model'] })); req.emit('end') })
  await p
  console.log('CHILD_DELETE_JSON=' + rawc)
  process.exit(0)
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-dep-actions-'))
const home = path.join(tmp, 'home')
const deps = path.join(tmp, 'deps')
const proj = path.join(tmp, 'proj')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(deps, { recursive: true })
fs.mkdirSync(proj, { recursive: true })
process.env.DSH_HOME = home
process.env.BILI_WATCH_DEPS = deps
process.env.BILI_WATCH_PROJ = proj
delete process.env.BILI_WATCH_CACHE

const ytdlpPath = path.join(deps, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
const modelManaged = path.join(deps, '.hf-home')
const modelOther = path.join(proj, '.hf-home')
const MODEL_REPO_REL = path.join('hub', 'models--Systran--faster-whisper-small')
const modelManagedRepo = path.join(modelManaged, MODEL_REPO_REL)
const modelOtherRepo = path.join(modelOther, MODEL_REPO_REL)
const credShared = path.join(home, 'bili-watch', 'credential.json')
const credLegacy = path.join(deps, 'credential.json')
const lockFile = path.join(tmp, '.fetch-deps.lock')
const CRED_OK = JSON.stringify({ sessdata: 'x', bili_jct: 'y', buvid3: 'z', buvid4: 'w', updatedAt: '2026-01-01T00:00:00Z' })
const CRED_BAD = JSON.stringify({ sessdata: 'x' })

function writeFile(p, s) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
function writeLock(target) { fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now(), target })) }
function clearLock() { try { fs.rmSync(lockFile, { force: true }) } catch {} }

const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
let captured = null
const baseCtx = {
  effect: (fn) => { fn(); return () => {} },
  webServer: { register: (r) => { captured = r; return () => {} } },
  commands: { register: () => {} },
  on: () => {},
  get: () => null,
  logger: { info() {}, warn() {}, error() {} },
}
const ctx = fakeCtx({ base: baseCtx })
try { mod.apply(ctx) } catch (e) { throw new Error('APPLY_THREW:' + String(e?.stack || e)) }
if (!captured || typeof captured.handler !== 'function') throw new Error('NO_ROUTE')

async function post(urlPath, body) {
  const req = new EventEmitter()
  req.method = urlPath.includes('/status') ? 'GET' : 'POST'
  req.url = urlPath
  req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
  req.socket = { remoteAddress: '127.0.0.1' }
  let code = null, raw = null
  const res = { writeHead(c) { code = c }, end(s) { raw = s } }
  const p = captured.handler(req, res)
  if (req.method === 'POST') setImmediate(() => { req.emit('data', JSON.stringify(body ?? {})); req.emit('end') })
  await p
  return { code, json: raw ? JSON.parse(raw) : null }
}
const status = () => post('/api/bili-watch/status')
const del = (body) => post('/api/bili-watch/delete', body)
const rowOf = (st, id) => (st?.json?.data?.deps || []).find((r) => r.id === id) || null
const resOf = (r, id) => (r?.json?.data?.results || []).find((x) => x.id === id) || null

const out = {}
const must = (cond, msg) => { if (!cond) throw new Error('ASSERT: ' + msg) }
try {
  // ── 初始现场：yt-dlp 就绪、凭证两处都有（共享完整 / legacy 残缺）、模型只有受管目录
  writeFile(ytdlpPath, 'FAKE-YTDLP')
  writeFile(credShared, CRED_OK)
  writeFile(credLegacy, CRED_BAD)
  writeFile(path.join(modelManagedRepo, 'model.bin'), 'MODEL')

  // 1) /status：行级动作资格
  const st1 = await status()
  must(st1.code === 200 && st1.json?.ok === true, '/status 200: ' + JSON.stringify(st1.json?.why || st1.json))
  const y1 = rowOf(st1, 'ytdlp')
  must(y1 && y1.actions, 'ytdlp 行缺 actions')
  must(y1.actions.download.allowed === false && /已就绪/.test(y1.actions.download.why || ''), '已就绪 ytdlp 下载应拒绝：' + JSON.stringify(y1.actions.download))
  must(y1.actions.delete.allowed === true && y1.actions.delete.residue === true, 'ytdlp 删除应允许：' + JSON.stringify(y1.actions.delete))
  const c1 = rowOf(st1, 'credential')
  must(c1 && c1.actions && c1.credentialResidue, 'credential 行缺 actions/credentialResidue')
  must(c1.actions.download.allowed === false && /扫码|凭证/.test(c1.actions.download.why || ''), 'credential 下载应拒绝：' + JSON.stringify(c1.actions.download))
  must(c1.actions.delete.allowed === true && c1.actions.delete.residue === true, 'credential 有残留应可删：' + JSON.stringify(c1.actions.delete))
  const locShared = c1.credentialResidue.locations.find((l) => l.id === 'shared')
  const locLegacy = c1.credentialResidue.locations.find((l) => l.id === 'legacy')
  must(c1.credentialResidue.present === true, 'credentialResidue.present 应为 true')
  must(locShared && locShared.exists === true && locShared.state === 'ok', '共享凭证应为 ok：' + JSON.stringify(locShared))
  must(locLegacy && locLegacy.exists === true && locLegacy.state === 'incomplete', 'legacy 残缺凭证应为 incomplete：' + JSON.stringify(locLegacy))
  must(!JSON.stringify(c1.credentialResidue).includes(home) && !JSON.stringify(c1.credentialResidue).includes(deps), 'credentialResidue 路径应脱敏')
  must(String(locShared?.path || '').startsWith('$ABS/') && !String(locShared?.path || '').includes('credential'), '凭证位置 path 应为脱敏占位且不含凭据文件名：' + JSON.stringify(locShared?.path))
  const m1 = rowOf(st1, 'model')
  must(m1 && m1.actions && m1.actions.delete.allowed === true && m1.actions.delete.residue === true, 'model 删除应允许：' + JSON.stringify(m1?.actions?.delete))
  const cuda1 = rowOf(st1, 'cuda')
  must(cuda1 && cuda1.actions, 'cuda 行缺 actions')
  must(cuda1.actions.delete.residue === (cuda1.actions.delete.allowed === true), 'cuda 无运行库目录时 delete 应与 residue 一致')
  out.statusShapes = {
    ytdlpDownload: y1.actions.download, ytdlpDelete: y1.actions.delete,
    credResidue: c1.credentialResidue, cudaDelete: cuda1.actions.delete,
  }

  // 2) /download 路由重判：已就绪 / 凭证 均拒且不拉子进程
  const dOk = await post('/api/bili-watch/download', { targets: ['ytdlp'] })
  must(dOk.code === 400 && dOk.json?.data?.started === 0, '已就绪 ytdlp /download 应 400 且 started=0：' + JSON.stringify(dOk))
  const dCred = await post('/api/bili-watch/download', { targets: ['credential'] })
  must(dCred.code === 400 && dCred.json?.data?.started === 0, 'credential /download 应 400 且 started=0：' + JSON.stringify(dCred))
  out.downloadReject = { ok: resOf({ json: { data: { results: dOk.json.data.results } } }, 'ytdlp'), cred: dCred.json.data.results[0] }

  // 3) /delete 未确认 credential：只跳过 credential，ytdlp 照删
  const del1 = await del({ targets: ['ytdlp', 'credential'] })
  must(del1.code === 200 && del1.json?.ok === true, '/delete 200: ' + JSON.stringify(del1))
  const d1y = resOf(del1, 'ytdlp'), d1c = resOf(del1, 'credential')
  must(d1y && d1y.status === 'deleted' && !fs.existsSync(ytdlpPath), '未确认时 ytdlp 应被删：' + JSON.stringify(d1y))
  must(d1c && d1c.status === 'skipped' && /确认/.test(d1c.why || ''), '未确认时 credential 应 skipped：' + JSON.stringify(d1c))
  must(fs.existsSync(credShared) && fs.existsSync(credLegacy), '未确认时凭证文件应原样存在')
  must(del1.json.data.deleted.includes('ytdlp') && del1.json.data.skipped.some((s) => s.id === 'credential'), '顶层 deleted/skipped 汇总不对：' + JSON.stringify({ d: del1.json.data.deleted, s: del1.json.data.skipped }))
  must(del1.json.data.results.map((x) => x.id).join(',') === 'ytdlp,credential', 'results 顺序应同 targets')
  must(del1.json.data.status === 'partial', '混合结果 status 应为 partial：' + del1.json.data.status)
  out.unconfirmedMixed = { status: del1.json.data.status, deleted: del1.json.data.deleted, skipped: del1.json.data.skipped }

  // 4) confirmed 字符串 'true' 不算确认；true / 1 / '1' 才算
  writeFile(credShared, CRED_OK); writeFile(credLegacy, CRED_BAD)
  const badStr = await del({ targets: ['credential'], confirmed: 'true' })
  must(resOf(badStr, 'credential').status === 'skipped' && fs.existsSync(credShared), "'true' 字符串不应确认删除：" + JSON.stringify(resOf(badStr, 'credential')))
  const yesStr = await del({ targets: ['credential'], confirmed: 'yes' })
  must(resOf(yesStr, 'credential').status === 'skipped' && fs.existsSync(credShared), "'yes' 不应确认删除")
  const good1 = await del({ targets: ['credential'], confirmed: '1' })
  const g1 = resOf(good1, 'credential')
  must(g1.status === 'deleted' && !fs.existsSync(credShared) && !fs.existsSync(credLegacy), "'1' 应确认并删两处：" + JSON.stringify(g1))
  must(g1.locations.find((l) => l.id === 'shared')?.state === 'deleted' && g1.locations.find((l) => l.id === 'legacy')?.state === 'deleted', '两处 locations 应 state=deleted：' + JSON.stringify(g1.locations))
  must(good1.json.data.status === 'ok' && good1.json.data.deleted.includes('credential'), '全删 status 应为 ok')
  for (const confirmed of [true, 1]) {
    writeFile(credShared, CRED_OK)
    const r = await del({ targets: ['credential'], confirmed })
    must(resOf(r, 'credential').status === 'deleted' && !fs.existsSync(credShared), `confirmed=${JSON.stringify(confirmed)} 应允许删除`)
  }
  // 两处都不存在：skipped
  const none = await del({ targets: ['credential'], confirmed: true })
  const noneR = resOf(none, 'credential')
  must(noneR.status === 'skipped' && /不存在/.test(noneR.why || ''), '两处均不存在应 skipped：' + JSON.stringify(noneR))
  out.confirmMatrix = { stringTrue: resOf(badStr, 'credential').status, yes: resOf(yesStr, 'credential').status, oneStr: g1.status, absent: noneR.status }

  // 5) 模型：受管删掉但其它候选位置仍有文件 → partial + remaining
  writeFile(path.join(modelOtherRepo, 'model.bin'), 'OTHER-MODEL')
  const delM = await del({ targets: ['model'] })
  const rm = resOf(delM, 'model')
  must(!fs.existsSync(modelManagedRepo) && fs.existsSync(path.join(modelOtherRepo, 'model.bin')), '模型只删受管仓库，不动其它候选位置')
  must(rm.status === 'partial', '其它位置仍有模型应 partial：' + JSON.stringify(rm))
  must(rm.remaining.some((x) => x.id === 'other-home' && x.managed === false), 'remaining 应含 other-home：' + JSON.stringify(rm.remaining))
  must(!JSON.stringify(rm).includes(tmp), '删除回执里的路径应脱敏：' + JSON.stringify(rm))
  must(delM.json.data.deleted.includes('model') && delM.json.data.status === 'partial', 'partial 应计进 deleted 且顶层 status=partial')
  out.modelPartial = { status: rm.status, locations: rm.locations, remaining: rm.remaining }
  fs.rmSync(modelOther, { recursive: true, force: true })
  // 再删一次：受管目录不存在，仅剩其它候选位置（刚才已清）→ skipped
  const delM2 = await del({ targets: ['model'] })
  must(resOf(delM2, 'model').status === 'skipped', '模型目录不存在应 skipped：' + JSON.stringify(resOf(delM2, 'model')))

  // 6) 不可删 / 未知目标
  const delU = await del({ targets: ['ffmpeg', 'asr', 'nope'] })
  for (const id of ['ffmpeg', 'asr', 'nope']) {
    const rr = resOf(delU, id)
    must(rr && rr.status === 'skipped' && /不在插件目录内/.test(rr.why || ''), `${id} 应 skipped 且 why 正确：` + JSON.stringify(rr))
  }
  out.unknownSkipped = resOf(delU, 'ffmpeg')

  // 7) 普通下载锁：阻塞依赖目标、不阻塞凭证；状态行 busy 与锁目标对应
  writeFile(ytdlpPath, 'FAKE-YTDLP')
  writeFile(credShared, CRED_OK)
  writeLock('deps-download')
  const stLock = await status()
  const yLock = rowOf(stLock, 'ytdlp'), cLock = rowOf(stLock, 'credential'), mLock = rowOf(stLock, 'model')
  must(yLock.actions.delete.allowed === true && yLock.actions.delete.busy === true && (yLock.actions.delete.busyWhy || '').length > 0, '下载锁下 ytdlp 删除应 busy：' + JSON.stringify(yLock.actions.delete))
  must(!JSON.stringify(yLock.actions.delete.busyWhy).includes(tmp), '状态行 busyWhy 应脱敏：' + yLock.actions.delete.busyWhy)
  must(cLock.actions.delete.busy === false && cLock.actions.delete.allowed === true, '下载锁不应阻塞凭证删除：' + JSON.stringify(cLock.actions.delete))
  must(mLock.actions.download.allowed === true && mLock.actions.download.busy === true, '下载锁下缺失 model 的下载应 busy：' + JSON.stringify(mLock.actions.download))
  const delBusy = await del({ targets: ['ytdlp', 'credential'], confirmed: true })
  must(resOf(delBusy, 'ytdlp').status === 'skipped' && fs.existsSync(ytdlpPath), '下载锁下 ytdlp 应 skipped：' + JSON.stringify(resOf(delBusy, 'ytdlp')))
  must(resOf(delBusy, 'credential').status === 'deleted' && !fs.existsSync(credShared), '下载锁下凭证应照删：' + JSON.stringify(resOf(delBusy, 'credential')))
  must(delBusy.json.data.status === 'partial', '一个删一个跳 status=partial')
  // /download 在锁占用时给 busy 原因，不拉子进程
  const dLock = await post('/api/bili-watch/download', { targets: ['model'] })
  must(dLock.code === 400 && dLock.json?.data?.started === 0 && (dLock.json.data.results[0]?.why || '').length > 0, '下载锁下 /download model 应被拒：' + JSON.stringify(dLock))
  out.downloadLock = { ytdlpDeleteBusy: yLock.actions.delete.busyWhy, modelDownloadBusy: mLock.actions.download.busyWhy, downloadRoute: dLock.json.data.results[0] }
  clearLock()

  // 8) 迁移锁（target=deps-migration）：全部目标（含凭证）都 busy
  writeLock('deps-migration')
  const stMig = await status()
  const cMig = rowOf(stMig, 'credential'), yMig = rowOf(stMig, 'ytdlp')
  must(yMig.actions.delete.busy === true && cMig.actions.delete.busy === true, '迁移锁应阻塞全部目标：' + JSON.stringify({ y: yMig.actions.delete, c: cMig.actions.delete }))
  writeFile(credShared, CRED_OK)
  const delMig = await del({ targets: ['ytdlp', 'credential'], confirmed: true })
  must(resOf(delMig, 'credential').status === 'skipped' && /迁移/.test(resOf(delMig, 'credential').why || ''), '迁移锁下凭证应 skipped：' + JSON.stringify(resOf(delMig, 'credential')))
  must(fs.existsSync(ytdlpPath) && fs.existsSync(credShared), '迁移锁下不得删任何东西')
  out.migrationLock = { credential: resOf(delMig, 'credential'), ytdlp: resOf(delMig, 'ytdlp') }
  clearLock()

  // 9) 空 targets
  const delEmpty = await del({})
  must(delEmpty.code === 200 && delEmpty.json?.data?.status === 'skipped' && Array.isArray(delEmpty.json.data.results) && delEmpty.json.data.results.length === 0, '空 targets 应 200/skipped：' + JSON.stringify(delEmpty.json))
  out.emptyTargets = delEmpty.json.data

  // 10) D-O23 真互斥窗口（delete→download/delete 次序）：子进程持 deps-delete 锁删除大量模型文件，
  //     父进程在锁文件出现后立刻并发 /delete ytdlp 与 /download ytdlp（先删掉本地文件让它可下载），
  //     两者都应被拒且不执行；子进程结束后锁释放、磁盘与回执一致、后续操作恢复。
  {
    const big = path.join(modelManagedRepo, 'big')
    for (let i = 0; i < 80; i++) {
      const d = path.join(big, 'd' + i)
      fs.mkdirSync(d, { recursive: true })
      for (let j = 0; j < 150; j++) fs.writeFileSync(path.join(d, 'f' + j), 'x')
    }
    writeFile(ytdlpPath, 'FAKE-YTDLP')
    clearLock()
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, PANEL_DEP_ACTIONS_CHILD: '1', PANEL_DEP_ACTIONS_TMP: tmp },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let childOut = '', childErr = ''
    child.stdout.on('data', (d) => { childOut += d })
    child.stderr.on('data', (d) => { childErr += d })
    const exited = new Promise((r) => child.on('exit', (code) => r(code)))
    let sawLock = false
    const t0 = Date.now()
    while (Date.now() - t0 < 30000) {
      if (fs.existsSync(lockFile)) { sawLock = true; break }
      if (child.exitCode !== null) break
      await new Promise((r) => setTimeout(r, 5))
    }
    must(sawLock, '子进程删除期间应出现依赖锁文件：stdout=' + childOut + ' stderr=' + childErr)
    const lockBody = JSON.parse(fs.readFileSync(lockFile, 'utf8'))
    must(lockBody.target === 'deps-delete' && lockBody.pid === child.pid, '锁文件应是子进程持的 deps-delete：' + JSON.stringify(lockBody))
    const delDuring = await del({ targets: ['ytdlp'] })
    must(resOf(delDuring, 'ytdlp')?.status === 'skipped' && fs.existsSync(ytdlpPath), '子进程持锁期间 ytdlp 真删应被拒：' + JSON.stringify(resOf(delDuring, 'ytdlp')))
    must(!JSON.stringify(resOf(delDuring, 'ytdlp')).includes(tmp), '持锁拒绝 why 里的锁路径应脱敏：' + JSON.stringify(resOf(delDuring, 'ytdlp')))
    // 让 ytdlp 变成「可下载」（文件不在），此时 /download 应因锁 busy 拒绝而不是去拉子进程
    fs.rmSync(ytdlpPath, { force: true })
    const dlDuring = await post('/api/bili-watch/download', { targets: ['ytdlp'] })
    must(dlDuring.code === 400 && dlDuring.json?.data?.started === 0, '子进程持锁期间 /download 应 400/started=0：' + JSON.stringify(dlDuring))
    const dlWhy = String(dlDuring.json?.data?.results?.[0]?.why || '')
    must(/锁|占用|正在/.test(dlWhy) && !/已就绪/.test(dlWhy), '/download 拒绝原因应是占用锁而非其它：' + dlWhy)
    const childCode = await exited
    must(childCode === 0, '子进程删除退出码非 0：' + childCode + ' stderr=' + childErr)
    const childLine = childOut.split(/\r?\n/).find((l) => l.startsWith('CHILD_DELETE_JSON=')) || ''
    const childJson = childLine ? JSON.parse(childLine.slice('CHILD_DELETE_JSON='.length)) : null
    must(childJson?.ok === true && resOf({ json: childJson }, 'model')?.status === 'deleted', '子进程模型删除应成功：' + childOut.slice(0, 300))
    must(!fs.existsSync(modelManaged), '子进程结束后模型目录应已删除')
    must(!fs.existsSync(lockFile), '子进程结束后依赖锁应释放（锁文件还在）')
    writeFile(ytdlpPath, 'FAKE-YTDLP')
    const delAfter = await del({ targets: ['ytdlp'] })
    must(resOf(delAfter, 'ytdlp')?.status === 'deleted' && !fs.existsSync(ytdlpPath), '锁释放后再删 ytdlp 应成功：' + JSON.stringify(resOf(delAfter, 'ytdlp')))
    out.realLockWindow = { sawLock, lock: lockBody, deleteDuring: resOf(delDuring, 'ytdlp'), downloadDuring: dlDuring.json.data.results[0], childModel: resOf({ json: childJson }, 'model') }
  }
  // 11) 合成错误覆盖删除回执剩余分支（一处失败/全失败/被跳过不写成「不存在」）与失败时锁释放。
  //     · deleteOneCredential 从真源码抽出，fs 换成受控桩，验两处逐位置结果；
  //     · deleteDeps 从真源码抽出，deleteOneYtdlp 抛错，验 finally 一定释放锁（失败释放）。
  {
    const delCred = new Function(
      'SHARED_CRED', 'LEGACY_CRED', 'lstatSync', 'unlinkSync', 'sanitizeDiagText', 'sanitizeWhy', 'makeDeleteResult',
      fnBody(idxSrc, 'deleteOneCredential') + '\nreturn deleteOneCredential',
    )
    const mkCred = (present, failSet) => {
      const files = new Set(present)
      const lstatStub = (p) => {
        if (!files.has(p)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e }
        return { isDirectory: () => false, isSymbolicLink: () => false }
      }
      const unlinkStub = (p) => { if (failSet.has(p)) throw new Error('EPERM: 模拟删除失败'); files.delete(p) }
      const fn = delCred(
        'SHARED', 'LEGACY', lstatStub, unlinkStub,
        (s) => String(s), (s) => String(s), makeDeleteResult,
      )
      return { fn, files }
    }
    // 一处成功、一处失败 → partial + remaining，不能说「不存在」。
    const oneFail = mkCred(['SHARED', 'LEGACY'], new Set(['LEGACY']))
    const r1 = oneFail.fn()
    must(r1.status === 'partial' && r1.ok === false, '一处失败应 partial：' + JSON.stringify(r1))
    must(r1.locations.find((l) => l.id === 'shared')?.state === 'deleted' && r1.locations.find((l) => l.id === 'legacy')?.state === 'failed', '逐个位置结果应区分成功与失败：' + JSON.stringify(r1.locations))
    must(r1.remaining.some((x) => x.id === 'legacy') && !oneFail.files.has('SHARED') && oneFail.files.has('LEGACY'), '残留位置与磁盘事实应一致：' + JSON.stringify(r1))
    // 两处都失败 → failed，不得显示「本来就不存在」。
    const allFail = mkCred(['SHARED', 'LEGACY'], new Set(['SHARED', 'LEGACY']))
    const r2 = allFail.fn()
    must(r2.status === 'failed' && r2.ok === false && r2.remaining.length === 2, '两处全失败应 failed：' + JSON.stringify(r2))
    must(/模拟删除失败/.test(r2.why || '') && !/不存在/.test(r2.why || ''), '全失败原因应保留真实失败且有脱敏：' + JSON.stringify(r2))
    must(r2.locations.every((l) => l.state === 'failed'), '全失败 locations 应全 failed：' + JSON.stringify(r2.locations))
    // 两处都成功 → deleted；之后重读（文件已不在）→ skipped。
    const bothOk = mkCred(['SHARED', 'LEGACY'], new Set())
    const r3 = bothOk.fn()
    must(r3.status === 'deleted' && r3.ok === true && r3.remaining.length === 0, '两处成功应 deleted：' + JSON.stringify(r3))
    const r4 = bothOk.fn()
    must(r4.status === 'skipped' && !/失败/.test(r4.why || ''), '删完重读应 skipped：' + JSON.stringify(r4))
    out.credResultMatrix = {
      oneFail: { status: r1.status, locations: r1.locations.map((l) => l.state), remaining: r1.remaining.length },
      allFail: { status: r2.status, why: r2.why, remaining: r2.remaining.length },
      bothOk: r3.status, reread: r4.status,
    }
    // 汇总口径（合成结果喂 summarizeDeleteResults）：一处成功一处失败→partial；全失败→failed。
    const sumPartial = summarizeDeleteResults([r1, r2])
    must(sumPartial.status === 'partial' && sumPartial.deleted.includes('credential'), '汇总一处成功应 partial 且计进 deleted：' + JSON.stringify(sumPartial))
    const sumFailed = summarizeDeleteResults([r2])
    must(sumFailed.status === 'failed' && sumFailed.deleted.length === 0, '汇总全失败应 failed：' + JSON.stringify(sumFailed))
    // 失败释放：deleteDeps 在 deleteOneYtdlp 抛错时 finally 仍释放自己取得的锁。
    let released = false, acquired = 0
    const delDeps = new Function(
      'DEPS', 'downloadLockBusy', 'deleteBusyWhy', 'acquireDepsLock', 'releaseDepsLock', 'sanitizeWhy',
      'deleteOneYtdlp', 'deleteOneModel', 'deleteOneCuda', 'deleteOneCredential', 'deleteGate',
      'makeDeleteResult', 'summarizeDeleteResults', 'invalidateDepsProbeCaches',
      fnBody(idxSrc, 'deleteDeps') + '\nreturn deleteDeps',
    )
    const run = delDeps('D', () => null, () => '', () => { acquired++; return { mine: true } }, (l) => { if (l?.mine) released = true },
      (s) => String(s), () => { throw new Error('BOOM') }, () => makeDeleteResult('model', 'skipped'), () => makeDeleteResult('cuda', 'skipped'),
      () => makeDeleteResult('credential', 'skipped'), () => ({ allowed: false, why: '' }), makeDeleteResult, summarizeDeleteResults, () => {})
    let threw = false
    try { run(['ytdlp']) } catch (e) { threw = true }
    must(threw && acquired === 1 && released, 'deleteOne 抛错后应释放依赖锁：' + JSON.stringify({ threw, acquired, released }))
    out.lockReleaseOnThrow = { threw, acquired, released }
    // 清后匿名：真 look.mjs credFor（无显式 --cred）在凭证两处都不存在时不回凭证、不复活文件。
    let loadCalled = 0
    const credFor = new Function('loadCred', 'SHARED_CRED', 'LEGACY_CRED', 'adoptLegacyCred',
      fnBody(lookSrc, 'credFor') + '\nreturn credFor')
    const cf = credFor(() => { loadCalled++; return { sessdata: 'REVIVED' } }, credShared, credLegacy, adoptLegacyCred)
    // 先清一次两处凭证，再调真 credFor；此时应为匿名（null），旧位置迁移也不重建文件。
    clearLock()
    try { fs.rmSync(credShared, { force: true }) } catch {}
    try { fs.rmSync(credLegacy, { force: true }) } catch {}
    const anon = cf(null)
    must(anon === null && loadCalled === 0, '清后无显式凭证应匿名：' + JSON.stringify({ anon, loadCalled }))
    must(!fs.existsSync(credShared) && !fs.existsSync(credLegacy), '清后 credFor 不得复活凭证文件')
    const stAfterClear = await status()
    const cAfter = rowOf(stAfterClear, 'credential')
    must(cAfter && cAfter.credentialResidue?.present === false && cAfter.actions?.delete?.allowed === false, '清后刷新残留应为 false 且删除资格不可用：' + JSON.stringify(cAfter?.actions?.delete))
    out.afterClearAnonymous = { anon, loadCalled, residuePresent: cAfter.credentialResidue.present, deleteAllowed: cAfter.actions.delete.allowed }
  }
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  console.log('PANEL_DEP_ACTIONS_JSON=' + JSON.stringify(out))
  if (out.fatal) process.exitCode = 1
}
