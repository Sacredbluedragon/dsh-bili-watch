/**
 * C633 返修补判据取证夹具（派单 20261209-1346-DSH 第3项「处置前复核」）。
 *
 * 【这条判据证明什么 / 不证明什么 —— 必读，防止过度解读】
 * 证明：产品 removeGenUnits 对「预览之后、确认之前内容已变化」有防护路径——选中项不会
 *   被静默删除，而是以 changed 保留并提示重新预览；同时 fmtGenClearMsg 在 ok:false
 *   但后端带实际处置结果时把三数（removed/changed/failed/overflow）透出、why 作前缀，
 *   recycle 零删除不加「已移入回收站」后缀。
 * 不证明：真实并发竞态下「绝不会误删」。removeGenUnits 是同步函数，内部「完整 token 命中
 *   后复核 subtreeFp」与「enumerateGenUnits 首次子树指纹」之间没有外部可注入的异步窗口；
 *   本夹具用受控时点注入（预览算 token 后、确认调用前，在独立的一次真实文件改动里改内容）
 *   模拟确认窗口的内容变化，验证防护路径存在。真实并发窗口的原子化属于产品侧实现责任，
 *   超出本判据可证范围。完整 token 命中分支的复核语句由代码走查确认（cache-own.mjs
 *   L1460-1466），本夹具覆盖其等效防护结果（changed 保留）。
 *
 * 真造 mkdtemp 隔离根、真调 genUnitPreview/genUnitScope/removeGenUnits、真删真读回，
 * 从 client.js 抠 fmtGenClearMsg 原样函数体 new Function 真求值；不断源码字面量。
 * stdout 一行 C633_RECHECK_JSON=<json>。
 */
import fs from 'node:fs'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { writeGenAsr, writeGenFrame } from './gen-clean-sample.mjs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const co = await import(pathToFileURL(join(ROOT, 'lib/cache-own.mjs')).href)
const { CACHE_MARK } = await import(pathToFileURL(join(ROOT, 'lib/consts.mjs')).href)
const clientSrc = fs.readFileSync(join(ROOT, 'client.js'), 'utf8')

const out = {}
const tmpRoots = []
const put = (p, body) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, body) }
const mkRoot = (tag) => {
  const r = mkdtempSync(join(tmpdir(), 'c633-' + tag + '-'))
  writeFileSync(join(r, CACHE_MARK), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
  tmpRoots.push(r); return r
}

// 抠 client.js 里 fmtGenClearMsg 的原始函数体，new Function 真求值。
function extractFn(name) {
  const start = clientSrc.indexOf(`function ${name}(`)
  if (start < 0) return null
  let i = clientSrc.indexOf('(', start), depth = 0, end = -1
  for (; i < clientSrc.length; i++) {
    if (clientSrc[i] === '{') depth++
    else if (clientSrc[i] === '}') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  if (end < 0) return null
  return clientSrc.slice(start, end)
}

try {
  const NOTE = 'gen-c633'
  const GEN_FRAME = NOTE + '-01.jpg'
  const frameRel = (r) => join(r, '_tasks', NOTE, 'frames', '2s', GEN_FRAME)
  const makeUnit = (r) => {
    const unit = join(r, '_tasks', NOTE)
    writeGenAsr(unit)
    writeGenFrame(unit, 2, 'JPEG-ORIGINAL')
    put(join(r, '_tasks', NOTE, 'source', 'r1', 'tool.bin'), 'BIN')
  }

  // ── 受控时点注入：预览算 token → 改内容 → 确认调用 → 应 changed 保留、零删。
  {
    const r = mkRoot('changed')
    makeUnit(r)
    const token = co.genUnitScope(r, NOTE + '/frames/2s').tokens[0]
    const pvCount = co.genUnitPreview(r).count
    // 独立的一次真实文件改动：模拟「预览之后、确认之前」内容变化（受控注入）。
    put(frameRel(r), 'JPEG-CHANGED-DIFFERENT-LENGTH-12345')
    const ex = co.removeGenUnits(r, { tokens: [token], mode: 'permanent' })
    const changed = (ex.skipped || []).filter((s) => s?.kind === 'changed')
    out.changedCase = {
      hadToken: !!token,
      pvCount,
      removedFiles: ex.removedFiles,
      changedLen: changed.length,
      changedWhy: changed[0]?.why || null,
      frameStill: existsSync(frameRel(r)),
      frameContent: existsSync(frameRel(r)) ? 'CHANGED' : 'GONE',
    }
  }
  // ── 正例：预览后不改内容直接确认 → 真删（证明防护不是恒拒绝）。
  {
    const r = mkRoot('normal')
    makeUnit(r)
    const token = co.genUnitScope(r, NOTE + '/frames/2s').tokens[0]
    const ex = co.removeGenUnits(r, { tokens: [token], mode: 'permanent' })
    out.normalCase = {
      hadToken: !!token,
      removedFiles: ex.removedFiles,
      changedLen: (ex.skipped || []).filter((s) => s?.kind === 'changed').length,
      frameGone: !existsSync(frameRel(r)),
    }
  }
  // ── fmtGenClearMsg：ok:false 带实际结果透出三数 + why 前缀；recycle 零删不加后缀。
  {
    const body = extractFn('fmtGenClearMsg')
    let fmt = null
    try { fmt = new Function(`${body}; return fmtGenClearMsg`)() }
    catch (e) { out.fmtEvalError = String(e?.message || e) }
    if (fmt) {
      const format = (n) => `${n} B`
      // 场景A：ok:false 但只有 changed 实际结果 → why 前缀 + 变化数透出（不能只剩笼统失败）。
      const changedOnly = fmt(
        { removed: 0, bytes: 0, skipped: [{ kind: 'changed' }, { kind: 'changed' }], mode: 'permanent' },
        { ok: false, why: '部分失败' }, format)
      // 场景B：ok:false 且 removed/failed/overflow 并存 → why 前缀 + 三个数都透出。
      const mixed = fmt(
        { removed: 2, bytes: 200, failed: [{ name: 'x.jpg' }], overflow: { count: 1 }, mode: 'permanent' },
        { ok: false, why: '部分失败' }, format)
      const recycleZero = fmt({ removed: 0, bytes: 0, mode: 'recycle' }, { ok: true }, format)
      const recycleWithDelete = fmt({ removed: 1, bytes: 10, mode: 'recycle' }, { ok: true }, format)
      out.fmt = {
        changedOnly,
        whyPrefixChanged: changedOnly.startsWith('部分失败'),
        hasChanged: changedOnly.includes('2 项因预览后内容变了') && changedOnly.includes('请重新预览'),
        mixed,
        whyPrefix: mixed.startsWith('部分失败'),
        hasRemoved: mixed.includes('已清理 2 个文件'),
        hasFailed: mixed.includes('1 项删不掉'),
        hasOverflow: mixed.includes('回收站空间不足跳过 1 项'),
        recycleZero,
        recycleZeroNoSuffix: !recycleZero.includes('回收站'),
        recycleWithDeleteHasSuffix: recycleWithDelete.includes('回收站'),
      }
    }
  }
  out.fatal = null
} catch (e) {
  out.fatal = String((e && e.stack) || e)
} finally {
  for (const r of tmpRoots) { try { rmSync(r, { recursive: true, force: true }) } catch {} }
}
console.log('C633_RECHECK_JSON=' + JSON.stringify(out))
