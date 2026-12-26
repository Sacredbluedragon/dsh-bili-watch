/**
 * 派单 20261209-2355-DSH 第二件（命名与成员识别抽取）取证夹具。
 *
 * 纪律：真 import 产品那一份 frameMembers / countAccepted / PROVEN_NAME_RE，真造隔离临时根、
 *   真写读 manifest、真摆 JPG，stdout 只吐一行 JSON，结论在 verify.mjs C637 里。
 *
 * 三块证据：
 *   A kinds   四类命名规则真跑（names / accept / count 同源），与历史字面量逐字对拍。
 *   B missing 缺上下文反向：摘掉 BV/tag/times 后对应识别器认不出成员或名单为空（牙）。
 *   C sameSrc 淘汰侧同源：FRAME_SHAPE_SRC 拼出的正则与 PROVEN_NAME_RE 对一批样本逐个一致；
 *     源码里不再留旧字面量副本（静态补强，结论靠真跑对拍）。
 *   D cross   名单长度与回执 frames 交叉核（countAccepted 三级口径：files → frames → 目录成员数）。
 */
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { frameMembers, countAccepted, FRAME_SHAPE_SRC } from '../../lib/frame-members.mjs'
import { PROVEN_NAME_RE } from '../../lib/keys.mjs'
import { writeManifest, readManifest, listJpgs } from '../../lib/frames.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const BV = 'BV1c635batch'
const TAG = 'gen-c635'

const out = { ok: true, kinds: {}, missing: {}, sameSrc: {}, cross: {} }
let tmp = null
const jpgs = (names) => names.filter((n) => /\.jpg$/i.test(n))

try {
  tmp = mkdtempSync(join(tmpdir(), 'bw-c637-'))

  // ── A 四类命名规则真跑 ────────────────────────────────────────────────
  {
    const peek = frameMembers('peek')
    const bv = frameMembers('bv', { bv: BV, flags: '' })
    const at = frameMembers('at', { times: [460, 750] })
    const local = frameMembers('local', { tag: TAG, flags: '' })

    const peekNames = peek.names(3)
    const bvNames = bv.names(3)
    const atNames = at.names()
    const localNames = local.names(3)

    out.kinds.peek = {
      names: peekNames,
      acceptIn: peek.accept('peek-01.jpg', 3),
      acceptOut: peek.accept('peek-06.jpg', 3),      // 缺 04 补 06 的替身
      acceptForeign: peek.accept('notes.jpg', 3),
      seqOf: peek.seqOf('peek-02.jpg'),
      legacyEq: JSON.stringify(peekNames) === JSON.stringify([1, 2, 3].map((i) => `peek-0${i}.jpg`)),
    }
    out.kinds.bv = {
      names: bvNames,
      acceptIn: bv.accept(`${BV}-01.jpg`, 3),
      acceptOut: bv.accept(`${BV}-04.jpg`, 3),
      acceptForeign: bv.accept('notes.jpg', 3),
      seqOf: bv.seqOf(`${BV}-02.jpg`),
      legacyEq: JSON.stringify(bvNames) === JSON.stringify([1, 2, 3].map((i) => `${BV}-0${i}.jpg`)),
    }
    out.kinds.at = {
      names: atNames,
      acceptAt: at.accept('f_7m40s.jpg'),
      acceptOtherTime: at.accept('f_9m12s.jpg'),      // 形状对但时刻 552 不在 times=[460,750]：件 B 后应 false
      acceptSeq: at.accept(`${BV}-01.jpg`),
      legacyEq: JSON.stringify(atNames) === JSON.stringify(['f_7m40s.jpg', 'f_12m30s.jpg']),
    }
    out.kinds.local = {
      names: localNames,
      acceptIn: local.accept(`${TAG}-01.jpg`, 3),
      acceptOut: local.accept(`${TAG}-04.jpg`, 3),
      acceptForeign: local.accept('photo.jpg', 3),
      seqOf: local.seqOf(`${TAG}-02.jpg`),
      legacyEq: JSON.stringify(localNames) === JSON.stringify([1, 2, 3].map((i) => `${TAG}-0${i}.jpg`)),
    }

    // planned 与 names 同源（冲突检测复用同一份预期名单）
    out.kinds.plannedSame = {
      bv: JSON.stringify(bv.planned(3)) === JSON.stringify(bvNames),
      at: JSON.stringify(at.planned()) === JSON.stringify(atNames),
      local: JSON.stringify(local.planned(3)) === JSON.stringify(localNames),
    }
  }

  // ── B 缺上下文反向：摘掉 BV / tag / times 后识别器认不出成员 ────────────
  {
    let bvThrew = false, localThrew = false
    try { frameMembers('bv', {}) } catch { bvThrew = true }
    try { frameMembers('local', {}) } catch { localThrew = true }
    let atNoTimesThrew = false
    try { frameMembers('at', {}) } catch { atNoTimesThrew = true }
    // peek 不需要额外上下文，仍应正常认
    const peekStill = frameMembers('peek').accept('peek-01.jpg', 3)
    out.missing = {
      bvNoBvThrew: bvThrew,
      localNoTagThrew: localThrew,
      atNoTimesThrew,                                  // 件 B：缺 times 抛错，与 bv/local 同款
      peekStillWorks: peekStill,
    }
  }

  // ── C 淘汰侧同源：FRAME_SHAPE_SRC 拼出的正则与 PROVEN_NAME_RE 对拍 ───────
  {
    const rebuilt = new RegExp('^(?:' + [
      FRAME_SHAPE_SRC.bvSeq,
      FRAME_SHAPE_SRC.atTime,
      FRAME_SHAPE_SRC.peekSeq,
      'BV[0-9A-Za-z]{10}-p\\d+-.*\\.jpg',
      'BV[0-9A-Za-z]{10}-p\\d+-.*\\.manifest\\.json',
      'BV[0-9A-Za-z]{10}-p\\d+-.*\\.(?:txt|wav|tmp)',
      'BV[0-9A-Za-z]{10}-p\\d+-.*\\.cues\\.json',
      '(?:text|sub|sub-txt|sub-md|sub-srt|sub-json|asr|ocr|ocr-frames|local-json)(?:\\.wrapped)?\\.txt',
      '(?:text|sub|sub-txt|sub-md|sub-srt|sub-json|asr|ocr|ocr-frames|local-json)\\.json',
      'last-error\\.json',
    ].join('|') + ')$', 'i')
    const samples = [
      `${BV}-01.jpg`, 'f_7m40s.jpg', 'peek-01.jpg',
      `${BV}-p2-sub.jpg`, `${BV}-p2-sub.manifest.json`, `${BV}-p2-a.wav`, `${BV}-p2-x.cues.json`,
      'sub.txt', 'sub.wrapped.txt', 'sub.json', 'last-error.json',
      'notes.jpg', 'photo.jpg', `${TAG}-01.jpg`, '01.jpg', '0001.jpg',
    ]
    const diff = samples.filter((s) => rebuilt.test(s) !== PROVEN_NAME_RE.test(s))
    const keysSrc = readFileSync(join(ROOT, 'lib', 'keys.mjs'), 'utf8')
    const cacheSrc = readFileSync(join(ROOT, 'lib', 'cache-own.mjs'), 'utf8')
    out.sameSrc = {
      samples: samples.length,
      diff,
      keysImportsShape: /import\s*\{[^}]*FRAME_SHAPE_SRC[^}]*\}\s*from\s*'\.\/frame-members\.mjs'/.test(keysSrc),
      keysNoOldLiteral: !keysSrc.includes("'BV[0-9A-Za-z]{10}-\\\\d{2,}\\\\.jpg'"),
      cacheImportsShape: /import\s*\{[^}]*FRAME_SHAPE_SRC[^}]*\}\s*from\s*'\.\/frame-members\.mjs'/.test(cacheSrc),
      cacheNoOldLiteral: !cacheSrc.includes("'-' + '\\\\d+' + '\\\\.jpg$'"),
      shapes: { ...FRAME_SHAPE_SRC },
    }
  }

  // ── D 名单长度 × 回执 frames 交叉核 ────────────────────────────────────
  {
    const d = mkdtempSync(join(tmp, 'cross-'))
    const names = [1, 2, 3].map((i) => `${BV}-0${i}.jpg`)
    names.forEach((n) => writeFileSync(join(d, n), 'fake-jpg'))
    const extra = 'user-BV-04.jpg'
    writeFileSync(join(d, extra), 'fake-jpg')
    const bv = frameMembers('bv', { bv: BV, flags: '' })

    // ① files 清单齐：清单长度 = 回执 frames = 名单长度（额外帧不算）
    writeManifest(d, { ok: true, bv: BV, frames: 3, files: names, times: null })
    const m1 = readManifest(d)
    const c1 = countAccepted(m1, listJpgs(d), (n) => bv.accept(n))
    out.cross.files = { count: c1, frames: m1.frames, namesLen: bv.names(m1.frames).length, diskJpgs: listJpgs(d).length }

    // ② 无 files、只有 frames=3：回执 = frames = 名单长度，不是目录 4 张
    writeManifest(d, { ok: true, bv: BV, frames: 3, times: null })
    const m2 = readManifest(d)
    const c2 = countAccepted(m2, listJpgs(d), (n) => bv.accept(n))
    out.cross.framesOnly = { count: c2, frames: m2.frames, namesLen: bv.names(3).length, diskJpgs: listJpgs(d).length }

    // ③ 无 files 无 frames：三级兜底走目录成员数（只认本入口命名，4 张里只有 3 张 BV 名）
    writeManifest(d, { ok: true, bv: BV, times: null })
    const m3 = readManifest(d)
    const c3 = countAccepted(m3, listJpgs(d), (n) => bv.accept(n))
    out.cross.fallback = { count: c3, namedOnDisk: listJpgs(d).filter((n) => bv.accept(n)).length, diskJpgs: listJpgs(d).length }

    // ④ local 同口径交叉核
    const ld = mkdtempSync(join(tmp, 'cross-local-'))
    const lnames = [1, 2, 3].map((i) => `${TAG}-0${i}.jpg`)
    lnames.forEach((n) => writeFileSync(join(ld, n), 'fake-jpg'))
    writeFileSync(join(ld, `${TAG}-04.jpg`), 'fake-jpg')
    writeManifest(ld, { ok: true, tag: TAG, frames: 3, files: lnames, step: 20 })
    const lm = readManifest(ld)
    const local = frameMembers('local', { tag: TAG, flags: '' })
    const lc = countAccepted(lm, listJpgs(ld), (n) => local.accept(n))
    out.cross.local = { count: lc, frames: lm.frames, namesLen: local.names(lm.frames).length, diskJpgs: listJpgs(ld).length }
  }

  console.log(JSON.stringify(out))
} finally {
  if (tmp) { try { rmSync(tmp, { recursive: true, force: true }) } catch {} }
}
