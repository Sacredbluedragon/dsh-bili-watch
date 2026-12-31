// 导出目的地与启用缓存根的物理重叠核对：显式导出落进缓存根时，清理会一并删掉成果，写前拒绝。
//
// 只读文件系统来解析物理路径，不创建目录或文件。产品码在写前点调用 guardExportBoundary：
//   ① tools/look.mjs 的 --out 统一预检
//   ② tools/look.mjs cmdFrames 的 outDir（frames 目录输出）
//   ③ tools/look.mjs artifactOut / textArtifactOut（sheet/substrip + OCR 派生落点）
//   ④ tools/save-frames.mjs --to（另存到缓存外，注释与行为此前不符）
//   ⑤ tools/look.mjs printText 的 customTextOut（其他显式文本写出）
//   注意：默认工作单元产物（未配置时 <BV>/sheets、printText 的 videoDir 原路径）不是导出，
//   包装层只在「显式 --out 或已配置 defaultOut/env 派生」时才调 guard，否则工具自身产物会被全拦。
//
// 原则（1811 第四条）：以实际会写入的文件/目录及其派生结果为对象；落点在缓存根内 → 写前明确拒绝；
//   配置目录恰好是缓存根的上级、实际落点在根外 → 照常写。只拦「落点在内」，不做反向判断。
/// <reference path="./export-boundary-node.d.ts" />
import { existsSync, realpathSync } from 'node:fs'
import nativePath, { win32, resolve } from 'node:path'

type PathPort = { resolve(...parts:string[]):string; dirname(path:string):string; relative(from:string,to:string):string; join(...parts:string[]):string; sep:string }
type FsPort = { existsSync(path:string):boolean; realpathSync(path:string):string }
const nativeFs: FsPort = { existsSync, realpathSync: realpathSync.native }

/** Win32 词法归一：剥 NT 前缀、逐段剥尾部点空格（与 checkOutDir 的 norm 同规则），不改大小写。 */
function normalizeWin32(p:unknown) {
  const s = String(p || '')
  if (!s) return ''
  const stripped = s.replace(/^[\\/]{2}[?.][\\/]/, '')
  return stripped.split(/[\\/]+/).map((x) => x.replace(/[\s.]+$/, '')).join('\\')
}

/**
 * 落点真身：Windows 先做 Win32 词法归一，POSIX 保留原路径字符；
 *   不存在的部分退到最近已存在祖先做 realpath，再把 suffix 拼回去。
 *   保留 suffix 可以区分尚未创建的同级路径。
 */
function realOf(p:string, path:PathPort = nativePath, fs:FsPort = nativeFs) {
  const windows = path === win32
  const abs = path.resolve(windows ? normalizeWin32(p) : p)
  let cur = abs
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  let base
  try { base = fs.realpathSync(cur) } catch { base = cur }
  const suffix = path.relative(cur, abs)
  return suffix ? path.join(base, suffix) : base
}

/** 按路径段判断；Windows 忽略大小写，POSIX 保留大小写。 */
function isInside(child:string, parent:string, path:PathPort = nativePath) {
  let c = path.resolve(child)
  let p = path.resolve(parent)
  if (path === win32) {
    c = c.toLowerCase()
    p = p.toLowerCase()
  }
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
}

/**
 * 导出目标是否与启用缓存根物理重叠。
 * @param {string} target 实际写入目的地（文件或目录，可不存在）
 * @param {string} cacheRoot 启用缓存根；空串表示当前无启用根 → 放行
 * @returns {{overlap:boolean, reason:string, targetReal:string, rootReal:string}}
 */
export function exportOverlap(target:string | null | undefined, cacheRoot:string | null | undefined) {
  return overlapForPath(target, cacheRoot, nativePath, nativeFs)
}

function overlapForPath(target:string | null | undefined, cacheRoot:string | null | undefined, path:PathPort, fs:FsPort) {
  const empty = { overlap: false, reason: '', targetReal: '', rootReal: '' }
  if (!target || !cacheRoot) return empty
  if (path === win32 && (!normalizeWin32(target) || !normalizeWin32(cacheRoot))) return empty
  const tp = realOf(target, path, fs)
  const rp = realOf(cacheRoot, path, fs)
  const both = { targetReal: tp, rootReal: rp }
  if (isInside(tp, rp, path)) {
    return { ...both, overlap: true, reason: '导出目的地位于已启用的缓存根内（含其自身），清理时会一并删除，请改选缓存外的路径' }
  }
  // 父目录例外：target 是 cacheRoot 的上级（字符串前缀但物理在外）→ 不拦，isInside 反向不成立。
  return { ...both, overlap: false, reason: '' }
}

/**
 * 写前闸：重叠则抛错，让调用方既有错误处理 fail-fast（退出码非 0、目标不创建）。
 *   文案只说用户能懂的话，不带英文原生错误码。
 */
export function guardExportBoundary(target:string | null | undefined, cacheRoot:string | null | undefined) {
  const r = exportOverlap(target, cacheRoot)
  if (r.overlap) throw new Error(r.reason)
}

// P1（2026-10-28 全量检查）：resolve() 是纯词法变换，不做 Win32 的尾部点/空格裁剪、也不展开 NT 前缀，
//   Windows 系统目录的点、空格和 NT 前缀变体，词法处理后的拼写可能不同，
//   Win32 最终仍可能打开系统临时目录，即使普通账号可以写入，也不能允许导出。
//   现在先按 Win32 的归一规则处理（剥 NT 前缀、逐段剥尾部点/空格），再比对；同时补上 POSIX 黑名单
//   其他平台也必须拒绝系统目录，不能只检查 Windows 盘符。
export function checkOutDir(out:unknown) {
  const raw = String(out || '')
  if (!raw) return
  // 核对（2026-10-28 09:3x）：这里原来有一条「含 .. 段一律拒绝」。
  //   它把 `--out ..\out`（用户照 README「相对路径相对当前目录」写的正常用法）也一起拒了，
  //   属于我自己上一轮引入的行为回退——`resolve()` 本来就把 `..` 折叠成绝对路径，
  //   折叠完再比黑名单就够了，不需要额外的 `..` 禁令。
  const norm = normalizeWin32
  const abs = norm(resolve(raw))
  // 任一 Windows 盘符的卷根。
  if (/^[a-zA-Z]:\\?$/.test(abs)) {
    throw new Error('--out 不能指向系统目录或磁盘根，换一个普通文件夹')
  }
  const low = abs.toLowerCase()
  const blacklist = [
    'c:\\windows', 'c:\\program files (x86)', 'c:\\program files', 'c:\\programdata',
    '/etc', '/usr', '/bin', '/sbin', '/boot', '/dev', '/proc', '/sys',
    '/library', '/system', '/applications', '/private/etc', '/var/root',
  ]
  for (const b of blacklist) {
    const nb = norm(b).toLowerCase()
    if (low === nb || low.startsWith(nb + '\\')) {
      throw new Error('--out 不能指向系统目录或磁盘根，换一个普通文件夹')
    }
  }
}


/** 供判据真求值归一规则；产品其他处不用。 */
export const _exportBoundaryInternals = { normalizeWin32, realOf, isInside, overlapForPath }
