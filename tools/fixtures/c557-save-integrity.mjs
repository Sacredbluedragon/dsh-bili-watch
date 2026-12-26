/**
 * C557 夹具：0805 四条退回的回归判据，真跑 CLI + 纯函数。
 * 自建临时目录、隔离缓存根，不联网不抽帧不碰真实缓存。
 * 覆盖：①看过后原位替换不冒充 ②--pick 限本次结果/删旁路/缺省提示 ③..素材 段边界 ④随包入口(bin/files/pack 带文件)。
 */
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { isInsideCache, hashFile, saveFrames } from '../../lib/save-frames.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SAVE = join(ROOT, 'tools', 'save-frames.mjs')
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const T = mkdtempSync(join(tmpdir(), 'c557-'))
const CACHE = join(T, 'cache')
mkdirSync(CACHE, { recursive: true })
writeFileSync(join(CACHE, '.bili-watch-root'), JSON.stringify({ version: 1, createdAt: new Date().toISOString() }))
const Env = { ...process.env, BILI_WATCH_CACHE: CACHE }
const out = {}

function cli(args) {
  const r = spawnSync(process.execPath, [SAVE, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000, env: Env,
  })
  return { rc: r.status, out: r.stdout || '', err: r.stderr || '' }
}
function mkResult(dir, files, withHash = true) {
  const j = { dir, files }
  if (withHash) j.fileHashes = files.map((f) => sha(join(dir, f)))
  const p = join(T, `r-${Math.random().toString(36).slice(2, 8)}.json`)
  writeFileSync(p, JSON.stringify(j))
  return p
}

try {
  // ===== ① 看过后原位被替换 → 按已读进 Buffer 的 viewed 字节成功写出，不冒充后来的字节 =====
  //    源在读取之前就被替换（这里在造 result 之后、跑 CLI 之前改写）才应重新选择——见 s1before。
  {
    const d = join(T, 'seen'); mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'a.jpg'), Buffer.from('SEEN-BYTES'))
    const rp = mkResult(d, ['a.jpg'])
    writeFileSync(join(d, 'a.jpg'), Buffer.from('LATER-BYTES'))
    const to = join(T, 'seen-out')
    const r = cli(['--result', rp, '--pick', '0', '--to', to])
    // 读取前就已被替换：结果哈希记的是 SEEN，磁盘已是 LATER → 读到后哈希不符 → 拒绝重选。
    out.s1 = {
      rc: r.rc, hasRepick: /内容已变化|重新选择/.test(r.err),
      noTarget: !existsSync(join(to, 'a.jpg')),
      err: r.err.slice(0, 300),
    }
    // 纯函数层复刻 Astra-c62 探针：mkdir 时点改写源，校验字节已读进 Buffer → 应成功写出 viewed。
    const dI = join(T, 'interleave'); mkdirSync(dI, { recursive: true })
    const srcI = join(dI, 'a.jpg')
    fs.writeFileSync(srcI, 'viewed')
    const hashI = hashFile(srcI)
    const toI = join(T, 'interleave-out')
    const origMkdir = fs.mkdirSync
    fs.mkdirSync = function (loc, opts) {
      if (resolve(loc) === resolve(toI)) fs.writeFileSync(srcI, 'after-validation')
      return origMkdir(loc, opts)
    }
    syncBuiltinESMExports()
    let retI
    try {
      retI = saveFrames({ result: { dir: dI, files: ['a.jpg'], fileHashes: [hashI] }, picks: [0], to: toI, cacheRoot: CACHE })
    } finally {
      fs.mkdirSync = origMkdir
      syncBuiltinESMExports()
    }
    out.s1interleave = {
      ok: retI.ok === true && retI.saved[0]?.verified === true,
      actualViewed: retI.saved[0] ? fs.readFileSync(retI.saved[0].dst, 'utf8') === 'viewed' : false,
    }
  }

  // ===== ② pick 边界 / 删旁路 / 缺省提示 / 旧JSON兼容 =====
  {
    const d = join(T, 'pick'); mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'a.jpg'), Buffer.from('IN-RESULT'))
    writeFileSync(join(d, 'other.jpg'), Buffer.from('OUT'))
    const rp = mkResult(d, ['a.jpg'])
    const outside = cli(['--result', rp, '--pick', 'other.jpg', '--to', join(T, 'p-out1')])
    const bypass = cli(['--from', d, '--files', 'a.jpg', '--pick', '0', '--to', join(T, 'p-out2')])
    const cacheOverride = cli(['--result', rp, '--pick', '0', '--to', join(T, 'p-out3'), '--cache', join(T, 'different-root')])
    const noPick = cli(['--result', rp, '--to', join(T, 'p-out4')])
    // 旧JSON（无哈希）：照存但标记无法确认
    const rpOld = mkResult(d, ['a.jpg'], false)
    const oldTo = join(T, 'p-old')
    const old = cli(['--result', rpOld, '--pick', '0', '--to', oldTo])
    const saved = existsSync(oldTo) && readdirSync(oldTo).includes('a.jpg')
    out.s2 = {
      outside: outside.rc !== 0 && /不在本次结果|无效/.test(outside.err) && !existsSync(join(T, 'p-out1')),
      bypass: bypass.rc !== 0 && /缺输入|--result/.test(bypass.err),
      cacheOverride: cacheOverride.rc !== 0 && /--cache/.test(cacheOverride.err) && !existsSync(join(T, 'p-out3')),
      noPick: noPick.rc !== 0 && /--pick/.test(noPick.err),
      oldJson: old.rc === 0 && saved && /无法确认/.test(old.out + old.err),
    }
  }

  // ===== ③ ..素材 段边界（纯函数真跑）=====
  {
    const root = join(T, 'seg'); mkdirSync(root, { recursive: true })
    out.s3 = {
      dianSuCai: isInsideCache(join(root, '..素材'), root) === true,
      tripleDot: isInsideCache(join(root, '...x'), root) === true,
      parent: isInsideCache(join(root, '..'), root) === false,
      parentOut: isInsideCache(join(root, '..', 'out'), root) === false,
      child: isInsideCache(join(root, 'sub', 'out'), root) === true,
      rootItself: isInsideCache(root, root) === true,
    }
    // parent/parentOut 字段的值本身就是「期望 isInsideCache 为 false」，成立即 true。
    out.s3.ok = out.s3.dianSuCai && out.s3.tripleDot && out.s3.parent && out.s3.parentOut && out.s3.child && out.s3.rootItself
  }

  // ===== ④ 随包入口：bin 字段 + files 白名单 + hashFile 真跑 =====
  {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    const d = join(T, 'h'); mkdirSync(d, { recursive: true })
    const f = join(d, 'x.jpg'); writeFileSync(f, Buffer.from('HASHME'))
    out.s4 = {
      bin: pkg.bin?.['bili-save-frames'] === 'tools/save-frames.mjs',
      files: (pkg.files || []).includes('tools/save-frames.mjs') && (pkg.files || []).includes('lib/'),
      hashOk: hashFile(f) === sha(f),
    }
  }

  // ===== ⑤ 写入失败收尾两分支（故障注入，断言看最终字节与回执）=====
  const mkRes = (dir, files) => ({ dir, files, fileHashes: files.map((f) => sha(join(dir, f))) })
  const strOf = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null)
  // ⑤a 创建本身失败：openSync 抛非 EEXIST，目标位置别人的文件内容必须原样、无残件。
  {
    const d = join(T, 'fault-a'); mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'a.jpg'), 'SRC')
    const to = join(T, 'fault-a-out'); mkdirSync(to, { recursive: true })
    const others = join(to, 'a.jpg')
    writeFileSync(others, 'OTHERS-FILE-BYTES')
    const rExists = fs.existsSync, rOpen = fs.openSync
    fs.existsSync = (p) => (resolve(p) === resolve(others) ? false : rExists(p))
    fs.openSync = (p, ...rest) => {
      if (resolve(p) === resolve(others)) throw Object.assign(new Error('模拟创建失败'), { code: 'EACCES' })
      return rOpen(p, ...rest)
    }
    syncBuiltinESMExports()
    let ret
    try { ret = saveFrames({ result: mkRes(d, ['a.jpg']), picks: [0], to, cacheRoot: CACHE }) }
    finally { fs.existsSync = rExists; fs.openSync = rOpen; syncBuiltinESMExports() }
    const listing = readdirSync(to).sort()
    out.s5a = {
      othersUnchanged: strOf(others) === 'OTHERS-FILE-BYTES',
      noResidue: listing.length === 1 && listing[0] === 'a.jpg',
      needsRepick: ret.needsRepick?.length === 1 && /无法创建/.test(ret.needsRepick[0].why || ''),
      noSaved: ret.saved?.length === 0,
    }
  }
  // ⑤b 已创建而写入失败：writeSync 抛 ENOSPC，只清自己半成品，保住同批成功项。
  {
    const d = join(T, 'fault-b'); mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'a.jpg'), 'GOOD-BYTES')
    writeFileSync(join(d, 'b.jpg'), 'BAD-BYTES')
    const to = join(T, 'fault-b-out')
    const rOpen = fs.openSync, rWrite = fs.writeSync
    const fdMap = new Map()
    fs.openSync = (p, ...rest) => { const fd = rOpen(p, ...rest); fdMap.set(fd, resolve(p)); return fd }
    fs.writeSync = (fd, ...rest) => {
      if (fdMap.get(fd) === resolve(join(to, 'b.jpg'))) throw Object.assign(new Error('模拟写入失败'), { code: 'ENOSPC' })
      return rWrite(fd, ...rest)
    }
    syncBuiltinESMExports()
    let ret
    try { ret = saveFrames({ result: mkRes(d, ['a.jpg', 'b.jpg']), picks: [0, 1], to, cacheRoot: CACHE }) }
    finally { fs.openSync = rOpen; fs.writeSync = rWrite; syncBuiltinESMExports() }
    const listing = existsSync(to) ? readdirSync(to).sort() : []
    out.s5b = {
      halfCleared: !existsSync(join(to, 'b.jpg')),
      noZeroResidue: !listing.some((f) => { const p = join(to, f); return existsSync(p) && readFileSync(p).length === 0 }),
      goodStillThere: strOf(join(to, 'a.jpg')) === 'GOOD-BYTES',
      savedGoodOnly: ret.saved?.length === 1 && ret.saved[0].name === 'a.jpg',
      badNeedsRepick: ret.needsRepick?.length === 1 && ret.needsRepick[0].name === 'b.jpg' && /写入失败/.test(ret.needsRepick[0].why || ''),
    }
  }
} catch (e) {
  out.err = String(e?.stack || e)
}
console.log(JSON.stringify(out))
