/**
 * C580：旧缓存混合目录逐项授权 + 完整确认链。
 *   1) frames 混用户文件 → 目录级 item + onlyFiles 子集，只列有凭证产物，用户文件不列入不删；
 *   2) 真走「confirmToken → verifyConfirmToken → clear」完整链（不再直调 clear 绕过凭据），
 *      token 必须非 null（P0：文件级 item 曾让 confirmToken 返回 null、永远清不掉）；
 *   3) 用户往目录里新放文件 → token 变 → verify 失败，新增文件不被删。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const lc = await import(pathToFileURL(path.join(ROOT, 'lib', 'legacy-cache.mjs')).href)
const { classify, plan, clear, confirmToken, verifyConfirmToken } = lc

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c580-mixed-'))
const out = {}
try {
  const dir = path.join(tmp, 'bili-watch')
  const frames = path.join(dir, 'frames')
  fs.mkdirSync(frames, { recursive: true })
  // 一个真产物（过 PROVEN_NAME_RE）+ 一个用户混进来的文件（无凭证）
  fs.writeFileSync(path.join(frames, 'f_1m30s.jpg'), 'PLUGIN-ARTIFACT')
  fs.writeFileSync(path.join(frames, '用户合同.docx'), 'USER-DOC')
  fs.mkdirSync(path.join(dir, '_logs'), { recursive: true })
  fs.writeFileSync(path.join(dir, '_logs', 'runs.jsonl'), 'LOG')
  fs.mkdirSync(path.join(dir, '_hot'), { recursive: true })
  fs.writeFileSync(path.join(dir, '_hot', 'cache.bin'), 'HOT')

  const c = classify(dir, { wholeEligible: false })
  out.kind = c.kind
  const framesItem = (c.items || []).find((x) => x.name === 'frames')
  out.itemNames = (c.items || []).map((x) => x.name).sort()
  out.framesIsDirItem = Boolean(framesItem && path.resolve(framesItem.path) === path.resolve(frames))
  out.onlyFiles = framesItem && Array.isArray(framesItem.onlyFiles) ? [...framesItem.onlyFiles].sort() : null

  const p = plan({ found: [{ ...c, path: dir }] }, { lockTtlMs: 60000 })
  const item = (p.items || []).find((x) => x.name === 'frames')
  out.planNames = (p.items || []).map((x) => path.basename(x.path)).sort()
  out.itemBytes = item?.bytes
  out.itemFiles = item?.files

  // ===== 完整确认链（DSH 5.2）：plan → confirmToken → verify → clear =====
  out.token = item ? confirmToken(item, 'permanent') : null
  out.tokenNotNull = typeof out.token === 'string' && out.token.length > 0
  out.verifyOk = Boolean(item && out.tokenNotNull && verifyConfirmToken(item, 'permanent', out.token))

  // ===== 两次验收（Astra 2307）：未选文件变动不重预览，已选文件变动要重预览 =====
  // ① 改「未选」的用户文件（用户合同.docx 改写）→ token 不变，旧凭据仍能验过（不重预览）。
  fs.writeFileSync(path.join(frames, '用户合同.docx'), 'USER-DOC-EDITED')
  const itemUnsel = (plan({ found: [{ ...c, path: dir }] }, { lockTtlMs: 60000 }).items || []).find((x) => x.name === 'frames')
  const tokenUnsel = itemUnsel ? confirmToken(itemUnsel, 'permanent') : null
  out.tokenStableOnUnselected = Boolean(out.tokenNotNull && tokenUnsel === out.token)
  out.verifyStillOkOnUnselected = Boolean(itemUnsel && verifyConfirmToken(itemUnsel, 'permanent', out.token))
  fs.writeFileSync(path.join(frames, '用户合同.docx'), 'USER-DOC') // 恢复

  // ② 改「已选」的产物（f_1m30s.jpg 改写）→ token 变，旧凭据验不过（要重预览）。
  fs.writeFileSync(path.join(frames, 'f_1m30s.jpg'), 'PLUGIN-ARTIFACT-EDITED')
  const itemSel = (plan({ found: [{ ...c, path: dir }] }, { lockTtlMs: 60000 }).items || []).find((x) => x.name === 'frames')
  const tokenSel = itemSel ? confirmToken(itemSel, 'permanent') : null
  out.tokenChangedOnSelected = Boolean(out.tokenNotNull && tokenSel && tokenSel !== out.token)
  out.staleAfterSelectedEdit = Boolean(itemSel && out.tokenNotNull && !verifyConfirmToken(itemSel, 'permanent', out.token))
  fs.writeFileSync(path.join(frames, 'f_1m30s.jpg'), 'PLUGIN-ARTIFACT') // 恢复原现场

  // ③ 新放一个「未选」文件 → token 不变、且新文件不被列入只删集（onlyFiles 快照来自预览）。
  fs.writeFileSync(path.join(frames, '用户新放的.docx'), 'NEW-USER-FILE')
  const itemAfter = (plan({ found: [{ ...c, path: dir }] }, { lockTtlMs: 60000 }).items || []).find((x) => x.name === 'frames')
  const tokenAfter = itemAfter ? confirmToken(itemAfter, 'permanent') : null
  out.tokenStableOnNewFile = Boolean(out.tokenNotNull && tokenAfter === out.token)
  fs.rmSync(path.join(frames, '用户新放的.docx'))
  const r = clear({ items: [item] }, { mode: 'permanent', root: tmp })
  out.removed = r.removed
  out.artifactGone = !fs.existsSync(path.join(frames, 'f_1m30s.jpg'))
  out.userFileKept = fs.existsSync(path.join(frames, '用户合同.docx'))
    && fs.readFileSync(path.join(frames, '用户合同.docx'), 'utf8') === 'USER-DOC'
  out.logsKept = fs.existsSync(path.join(dir, '_logs', 'runs.jsonl'))
  out.hotKept = fs.existsSync(path.join(dir, '_hot', 'cache.bin'))

  // ④ 子目录混合（P1）：产物在 proven 子目录里、用户文件在顶层，onlyFiles 记子目录名。
  //    执行必须按成员整棵展开删掉子目录产物，用户文件保留——旧实现按名字过滤文件路径会静默删不掉。
  const dir2 = path.join(tmp, 'bili-watch-2')
  const frames2 = path.join(dir2, 'frames')
  const seg = path.join(frames2, 'BV_segment')
  fs.mkdirSync(seg, { recursive: true })
  fs.writeFileSync(path.join(seg, 'f_2m00s.jpg'), 'ARTIFACT-IN-SUBDIR')
  fs.writeFileSync(path.join(frames2, '用户合同.docx'), 'USER-DOC-2')
  const c2 = classify(dir2, { wholeEligible: false })
  const p2 = plan({ found: [{ ...c2, path: dir2 }] }, { lockTtlMs: 60000 })
  const item2 = (p2.items || []).find((x) => x.name === 'frames')
  out.subdirOnlyFiles = item2 && Array.isArray(item2.onlyFiles) ? [...item2.onlyFiles].sort() : null
  out.subdirPlanBytes = item2 ? item2.bytes : 0
  const r2 = clear({ items: item2 ? [item2] : [] }, { mode: 'permanent', root: tmp })
  out.subdirRemoved = r2.removed
  out.subdirArtifactGone = !fs.existsSync(path.join(seg, 'f_2m00s.jpg'))
  out.subdirUserKept = fs.existsSync(path.join(frames2, '用户合同.docx'))
    && fs.readFileSync(path.join(frames2, '用户合同.docx'), 'utf8') === 'USER-DOC-2'
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('C580_JSON=' + JSON.stringify(out))
  process.exit(0)
}
