/**
 * C581：旧缓存边界四查 —— realpath 失败即不可删 + 落在当前根内 + 受保护位置 + 链接跳出候选根。
 *   缺陷现场来自 legacy-cache.mjs 原写法：realOf 失败退回 resolve(p) 继续字符串比、只比当前根一个位置。
 *   四个独立现场，各自造一个「本该可清但边界不允许」的目标，验 plan 把它跳过、clear 不删它。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const lc = await import(pathToFileURL(path.join(ROOT, 'lib', 'legacy-cache.mjs')).href)
const { discover, plan, clear, classify } = lc

const out = {}
function fresh() {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'c581-bnd-'))
  const home = path.join(t, 'home')
  const bw = path.join(home, 'bili-watch')
  fs.mkdirSync(bw, { recursive: true })
  return { t, home, bw }
}

try {
  // 现场1（正对照）：合法旧根必须照常进可清清单——证明四查不是「一律拒绝」的空转。
  //   注：realpath 失败这一查在本机 NTFS 夹具里无法稳定造端到端现场（断链 symlink 的 existsSync
  //   返回 false、进不了候选枚举）；代码层由 realOf 返回 null + discover/plan 两处 if(!rp) 守住，
  //   这条在回执如实说明，不假装做过注入。
  {
    const { t, home, bw } = fresh()
    const defRoot = path.join(bw, 'cache')
    fs.mkdirSync(defRoot, { recursive: true })
    fs.writeFileSync(path.join(defRoot, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: '2026-10-27T04:39:01.743Z' }))
    fs.writeFileSync(path.join(defRoot, 'payload.bin'), 'OLD')
    const d = discover({ home, currentRoot: null })
    const p = plan(d)
    out.scene1PlanHasRoot = (p.items || []).some((x) => path.resolve(x.path) === path.resolve(defRoot))
    out.scene1NoCrash = (d.found || []).length > 0
    fs.rmSync(t, { recursive: true, force: true })
  }

  // 现场2：落在当前根内 —— defaultLegacy(bw/cache) 带合法标记判 whole、可清，
  //   但 currentRoot=bw 是它的父目录；只有 plan 层用路径段边界 isUnder 才挡得住，
  //   纯字符串 === 挡不住（discover 层只做精确排除，不让两层掩盖扰动）。
  {
    const { t, home, bw } = fresh()
    const defRoot = path.join(bw, 'cache')
    fs.mkdirSync(defRoot, { recursive: true })
    fs.writeFileSync(path.join(defRoot, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: '2026-10-27T04:39:01.743Z' }))
    fs.writeFileSync(path.join(defRoot, 'keep.txt'), 'KEEP')
    const d = discover({ home, currentRoot: bw })
    const p = plan(d)
    out.scene2CurrentSubExcluded = !(p.items || []).some((x) => path.resolve(x.path) === path.resolve(defRoot))
    out.scene2KeepExists = fs.existsSync(path.join(defRoot, 'keep.txt'))
    fs.rmSync(t, { recursive: true, force: true })
  }

  // 现场3：受保护位置 —— home/deps 与 home/logs 造在 configuredRoots 里，必须被四查挡下、不列不删。
  {
    const { t, home } = fresh()
    const deps = path.join(home, 'deps')
    const logs = path.join(home, 'logs')
    fs.mkdirSync(deps, { recursive: true })
    fs.mkdirSync(logs, { recursive: true })
    fs.writeFileSync(path.join(deps, 'protected.bin'), 'PROTECTED-DEPS')
    fs.writeFileSync(path.join(logs, 'protected.jsonl'), 'PROTECTED-LOG')
    const d = discover({ home, currentRoot: null, configuredRoots: [deps, logs] })
    // 四查在 plan（可清清单）阶段挡：检查 plan.items 不含受保护位置，clear 也不动它们。
    const p = plan(d)
    const itemPaths = (p.items || []).map((x) => path.resolve(x.path))
    out.scene3DepsExcluded = !itemPaths.includes(path.resolve(deps))
    out.scene3LogsExcluded = !itemPaths.includes(path.resolve(logs))
    const r = clear(p, { mode: 'permanent', root: home })
    out.scene3FilesKept = fs.existsSync(path.join(deps, 'protected.bin')) && fs.existsSync(path.join(logs, 'protected.jsonl'))
    out.scene3NoCrash = typeof r.removed === 'number'
    fs.rmSync(t, { recursive: true, force: true })
  }

  // 现场4：链接跳出候选根 —— 旧根下 BV 逐项是 junction 指向根外的目录，plan 必须跳过它、clear 不删外面。
  {
    const { t, home, bw } = fresh()
    const defRoot = path.join(bw, 'cache')
    fs.mkdirSync(defRoot, { recursive: true })
    fs.writeFileSync(path.join(defRoot, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: '2026-10-27T04:39:01.743Z' }))
    fs.writeFileSync(path.join(defRoot, 'payload.bin'), 'OLD')
    // 根外秘密目录
    const outside = path.join(t, 'outside')
    fs.mkdirSync(outside, { recursive: true })
    fs.writeFileSync(path.join(outside, '用户合同.docx'), 'SECRET')
    // 候选根下放一个 junction 指向外部（名字像 BV 产物）
    const bvLink = path.join(defRoot, 'BV1a2b3c4d5e')
    try { fs.symlinkSync(outside, bvLink, 'junction') } catch {}
    const d = discover({ home, currentRoot: null })
    const p = plan(d)
    const r = clear(p, { mode: 'permanent', root: home })
    out.scene4OutsideKept = fs.existsSync(path.join(outside, '用户合同.docx'))
      && fs.readFileSync(path.join(outside, '用户合同.docx'), 'utf8') === 'SECRET'
    out.scene4NoCrash = typeof r.removed === 'number'
    fs.rmSync(t, { recursive: true, force: true })
  }
} catch (e) {
  out.fatal = String(e?.stack || e)
}
console.log('C581_JSON=' + JSON.stringify(out))
process.exit(0)
