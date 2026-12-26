/**
 * C585：回收站真失效时 why 必须是人话——不带命令行/base64/CLIXML/本机绝对路径，源保留。
 * 三个现场用真 recycleOne，但只用确定性现场（文件不存在 / 超长路径），
 * 不依赖「另起 powershell 开独占句柄 sleep 8 秒」那种不稳现场。
 * 被占用那条用注入到 deletePaths 的桩 probe 造 IOException 错误形态，断包装后的 why。
 * stdout 只吐一行 JSON，结论由 verify.mjs 判据自己算。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const m = await import(pathToFileURL(path.join(ROOT, 'lib', 'recycle.mjs')).href)
const { recycleOne, deletePaths } = m

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c585-why-'))
const out = {}
// 人话 why 的硬口径：不含命令行、base64、CLIXML、盘符绝对路径、本机用户目录。
const bad = (why) => {
  const s = String(why || '')
  return {
    hasCommand: /powershell\.exe|EncodedCommand|Command failed/.test(s),
    hasBase64: /[A-Za-z0-9+/]{60,}={0,2}/.test(s),
    hasClixml: /CLIXML|<Objs|_x[0-9A-F]{4}_|FullyQualifiedErrorId/.test(s),
    hasAbsPath: /[D-Z]:\\|[D-Z]:\/|\/Users\/|\\Users\\/.test(s),
    tooLong: s.length > 120,
  }
}
try {
  // 现场①：文件真不存在（确定性，不 sleep）。recycleOne 内部 PS 抛 FileNotFoundException。
  const missing = path.join(tmp, 'no-such-file.txt')
  const rMissing = recycleOne(missing)
  out.missingWhy = rMissing.why
  out.missingOk = rMissing.ok === false
  out.missingBad = bad(rMissing.why)
  // recycleOne 直接返回的是裸原因（内层 recycleFailWhy 不再加后缀），后缀由 deletePaths 包装层加。
  out.missingHuman = /未找到|路径过长/.test(rMissing.why)
  out.missingHasNoSuffix = !/已保留原文件/.test(rMissing.why) // 内层不该带后缀，否则包装后重复

  // 现场②：超长路径（>260 字符，确定性）。构造深层路径但不落盘。
  let deep = tmp
  for (let i = 0; i < 12; i++) deep = path.join(deep, 'd'.repeat(24))
  const longFile = path.join(deep, 'long.txt')
  out.longLen = longFile.length
  // 通过 deletePaths 走 260 字符前置闸，这条路不调 PS、不落盘，完全确定。
  const rLong = deletePaths([{ path: longFile, name: 'long.txt', bytes: 1 }], { mode: 'recycle', root: tmp })
  out.longFailed = rLong.failed.length === 1
  out.longWhy = rLong.failed[0]?.why || ''
  out.longBad = bad(out.longWhy)
  out.longHuman = /260|路径过长/.test(out.longWhy)

  // 现场③：被占用的失败形态。桩只塞「裸原因」——和真 recycleFailWhy 的返回同形态——
  //   让 deletePaths 包装层去加「已保留原文件，未删除」，这样才能验这句只出现一次。
  //   桩若塞最终形态文本，包装层改坏也照过（断言面比缺陷面窄）。
  const occupied = path.join(tmp, 'occupied.txt')
  fs.writeFileSync(occupied, 'OCCUPIED')
  const rOccupied = deletePaths([{ path: occupied, name: 'occupied.txt', bytes: 8 }], {
    mode: 'recycle', root: tmp,
    probe: { binCount: () => ({ ok: true, size: 0, count: 0 }), capacityMB: () => null, recycle: () => ({ ok: false, why: '文件正被其它程序占用' }) },
  })
  out.occupiedFailed = rOccupied.failed.length === 1
  out.occupiedWhy = rOccupied.failed[0]?.why || ''
  out.occupiedBad = bad(out.occupiedWhy)
  out.occupiedStillThere = fs.existsSync(occupied) && fs.readFileSync(occupied, 'utf8') === 'OCCUPIED'
  // 「已保留原文件」必须恰好一次（内层裸原因 + 外层统一后缀），重复就说明两层都加了。
  out.occupiedKeptCount = (out.occupiedWhy.match(/已保留原文件/g) || []).length
  // 现场①（真 recycleFailWhy → 真包装）也验后缀只一次——真路径不受桩影响，
  // 这正是「不会这么重复」那句判断错的地方：真实现里两层都会加。
  out.missingKeptCount = (out.missingWhy.match(/已保留原文件/g) || []).length
} catch (e) {
  out.fatal = String(e?.stack || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  console.log('C585_JSON=' + JSON.stringify(out))
  process.exit(0)
}
