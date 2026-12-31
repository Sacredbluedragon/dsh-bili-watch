/**
 * 把一次抽帧列出的若干张图保存到用户指定的目录。
 *
 * 只做一件事：把本次列出的文件复制到目标目录，原文件保持不动。
 * 不读视频、不下载、不抽帧。文件来自调用方给的清单（抽帧结果里的 dir + files），
 * 所以保存的正是这一次看到的那几张，不会把目录里其它文件一并带上。
 */
/// <reference path="./artifact-node.d.ts" />
import { existsSync, mkdirSync, readFileSync, writeSync, statSync, unlinkSync, openSync, closeSync } from 'node:fs'
import { sha256OfBytes } from './artifact-bytes.mjs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

/**
 * 目标是否落在缓存目录内（含缓存根本身）。缓存外、缓存上级都不算在内。
 * 按**路径段**判断父目录，不能只看字符串前缀：'..素材'/'...x' 是正常目录名，
 * 不是父目录；真正的父目录是 rel==='..' 或以 '..'+sep 开头。
 */
export function isInsideCache(target: string, cacheRoot?: string | null) {
  if (!cacheRoot) return false
  const t = resolve(target)
  const r = resolve(cacheRoot)
  const rel = relative(r, t)
  if (rel === '') return true                       // 就是缓存根自己
  if (isAbsolute(rel)) return false                  // 不同盘符
  const parts = rel.split(sep)
  return !(parts[0] === '..')                        // 首段是 '..' 才是父目录方向
}

/**
 * 本次选中文件的内容指纹（sha256）。
 * 抽帧结果多带一个平行数组 fileHashes，与 files 逐位对应；另存时重算当前盘上那份，
 * 只有字节完全一致才认定为"你刚才看到的那张"。等长同刻改写也躲不过。
 */
export function hashFile(p: string) {
  return sha256OfBytes(readFileSync(p))
}

export function hashesOf(dir: string, files: readonly string[]) {
  return files.map((name) => hashFile(join(dir, name)))
}

/** 同名另起名：base.jpg 已存在就试 base-2.jpg、base-3.jpg……保留原文件。 */
export function spareName(targetDir: string, name: string) {
  const full = join(targetDir, name)
  if (!existsSync(full)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 2; i < 10000; i++) {
    const cand = `${stem}-${i}${ext}`
    if (!existsSync(join(targetDir, cand))) return cand
  }
  throw new Error(`无法为 ${name} 找到可用文件名（目标目录里同名文件太多）`)
}

/**
 * 保存本次列出的文件。
 *   result    —— { dir, files: [basename, ...], fileHashes?: [sha256, ...] }
 *                files 与 fileHashes 逐位对应；fileHashes 缺失=旧结果，无法核对内容。
 *   picks     —— 序号数组（0 起）或 basename 字符串数组，**只能指向 result.files 里的项**
 *   to        —— 目标目录（绝对路径）
 *   cacheRoot —— 当前缓存根绝对路径；目标落在它里面会被拒绝
 *
 * 返回 { ok, saved:[{src,dst,name,bytes,verified}], needsRepick, unverifiable, refused?, why? }。
 *   verified      —— 该项与抽帧时记下的哈希一致（true/false=无哈希可核对）
 *   unverifiable  —— 旧结果无哈希、无法确认是否还是当时那张的名字清单
 */
type SaveInput = {result: unknown; picks?: readonly unknown[] | null; to: unknown; cacheRoot?: string | null | undefined}
type Saved = {src: string; dst: string; name: string; bytes: number; verified: boolean}
type Repick = {name: string; why: string}
export type SaveResult = {ok: boolean; saved: Saved[]; needsRepick: Repick[]; unverifiable: string[]; refused?: true; why: string}
function field(value: unknown, key: string): unknown {
  return value == null ? undefined : Reflect.get(Object(value), key)
}
function errorDetail(e: unknown): string {
  return String(field(e, 'code') || field(e, 'message') || String(e))
}
export function saveFrames({ result, picks, to, cacheRoot }: SaveInput): SaveResult {
  const files = field(result, 'files')
  const dir = field(result, 'dir')
  if (!result || !Array.isArray(files) || typeof dir !== 'string' || !dir) {
    return { ok: false, saved: [], needsRepick: [], unverifiable: [], why: '缺少抽帧结果（需要 dir 和 files）' }
  }
  if (!to || typeof to !== 'string') {
    return { ok: false, saved: [], needsRepick: [], unverifiable: [], why: '缺少目标目录（--to）' }
  }
  if (isInsideCache(to, cacheRoot)) {
    return {
      ok: false, saved: [], needsRepick: [], unverifiable: [], refused: true,
      why: `目标目录在可清理的缓存内（${resolve(to)}），保存的文件会被清理掉。请另选缓存外的目录。`,
    }
  }

  const entries: readonly unknown[] = files
  const evidence = field(result, 'fileHashes')
  const hashes: readonly unknown[] | null = Array.isArray(evidence) ? evidence : null
  const picked: {name: string; index: number}[] = []
  for (const p of picks || []) {
    let name: unknown, index: number
    if (typeof p === 'number') {
      index = p
      name = entries[p]
    } else {
      name = p
      index = entries.indexOf(p)
    }
    // 第 2 条：序号越界、文件名不在本次结果里、路径想要越界——一律拒绝，不做通用复制。
    if (
      !name || typeof name !== 'string' || index < 0 || index >= entries.length ||
      name !== entries[index] ||
      name.includes('/') || name.includes('\\') || name === '..' || name === '.' ||
      basename(name) !== name
    ) {
      return { ok: false, saved: [], needsRepick: [], unverifiable: [], why: `无效的文件选择（不在本次结果里）：${String(p)}` }
    }
    picked.push({ name, index })
  }
  if (!picked.length) {
    return { ok: false, saved: [], needsRepick: [], unverifiable: [], why: '没有选择要保存的文件（--pick 0 或文件名）' }
  }

  // 逐项流水线：读一次进 Buffer → 用这份字节核对哈希 → 用同一份字节独占写出。
  // 校验与写出共用同一 Buffer，中间不再回读源文件，避免两次读取之间被改写造成假成功。
  // 目标目录延迟到第一项校验通过才建：全部源都消失/都变了时不留空目录。
  const needsRepick: Repick[] = []
  const unverifiable: string[] = []
  const saved: Saved[] = []
  let toReady = false
  for (const item of picked) {
    const src = join(dir, item.name)
    let buf: Uint8Array
    try {
      buf = readFileSync(src)                    // 只读一次，校验与写出共用
    } catch (e) {
      needsRepick.push({ name: item.name, why: `无法读取源文件：${errorDetail(e)}` })
      continue
    }
    let verified = false
    if (hashes && typeof hashes[item.index] === 'string') {
      const now = sha256OfBytes(buf)
      if (now !== hashes[item.index]) {
        // 源在读取前就已被替换：这项必须重新选择，不能用后来看到的字节冒充。
        needsRepick.push({ name: item.name, why: '内容已变化，不是刚才看到的那张，需要重新选择' })
        continue
      }
      verified = true
    } else {
      // 旧结果无哈希：照存，但诚实标记为无法确认，回执里明说。
      unverifiable.push(item.name)
    }
    if (!toReady) {
      try {
        mkdirSync(to, { recursive: true })
        toReady = true
      } catch (e) {
        needsRepick.push({ name: item.name, why: `无法创建目标目录：${errorDetail(e)}` })
        continue
      }
    }
    let dstName: string | null = null
    let dstFull: string | null = null
    // 按「实际取得的独占创建结果」决定清理：openSync('wx') 成功才证明这个文件是本次刚创建的。
    // 创建本身失败时绝不 unlink——那个路径可能是别人的文件，errno 非 EEXIST + 路径存在推不出归属。
    for (let attempt = 0; attempt < 10000; attempt++) {
      const cand = spareName(to, item.name)
      const full = join(to, cand)
      let fd: number
      try {
        fd = openSync(full, 'wx')                  // 只有这一步成功才算「本次创建了 full」
      } catch (e) {
        if (field(e, 'code') === 'EEXIST') continue         // 换成下一个名字重试，复用已校验的 buf
        // 创建就没成功：full 处原有的内容一律不动，绝不清理。
        needsRepick.push({ name: item.name, why: `无法创建目标文件：${errorDetail(e)}` })
        break
      }
      // 到这里 fd 已拿到，full 确系本次创建。写入失败只清这个自己刚创建的半成品。
      // writeSync 可能短写，循环写满；句柄统一关一次，字节数从 statSync(full) 核对。
      try {
        let off = 0
        while (off < buf.length) {
          const n = writeSync(fd, buf, off, buf.length - off)
          if (!n) throw Object.assign(new Error('写入没有进展'), { code: 'EWRITE' })
          off += n
        }
        if (statSync(full).size !== buf.length) throw Object.assign(new Error('写入字节数不符'), { code: 'ESHORTWRITE' })
        dstName = cand
        dstFull = full
      } catch (e) {
        try { closeSync(fd) } catch {}              // 先关句柄再清，Windows 上句柄未关删不掉
        try { unlinkSync(full) } catch {}           // 只清本次创建的半成品，不动别人文件
        needsRepick.push({ name: item.name, why: `写入失败：${errorDetail(e)}` })
        break
      }
      try { closeSync(fd) } catch {}
      break
    }
    if (dstName && dstFull) {
      saved.push({ src, dst: dstFull, name: dstName, bytes: statSync(dstFull).size, verified })
    }
  }
  return {
    ok: saved.length > 0,
    saved,
    needsRepick,
    unverifiable,
    why: saved.length
      ? (needsRepick.length ? '部分保存成功，另有文件需重新选择' : '')
      : (needsRepick.some((n) => /内容已变化/.test(n.why))
        ? '所选文件内容已变化，需要重新选择后另存'
        : '全部保存失败，需要重新选择'),
  }
}
