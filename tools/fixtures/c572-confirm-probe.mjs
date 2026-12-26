import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const lc = await import(pathToFileURL(join(ROOT, 'lib/legacy-cache.mjs')).href)
const { confirmToken, verifyConfirmToken, itemId } = lc

const t = mkdtempSync(join(tmpdirSafe(), 'c572-'))
function tmpdirSafe() { return process.env.TMPDIR || process.env.TEMP || '/tmp' }
const whole = join(t, 'cache')
mkdirSync(whole, { recursive: true })
const mark = { version: 1, createdAt: '2026-10-27T04:39:01.743Z' }
writeFileSync(join(whole, '.bili-watch-root'), JSON.stringify(mark))
const payload = join(whole, 'data.txt')
const ORIG = 'A'.repeat(2048)
writeFileSync(payload, ORIG, 'utf8')

const item = { id: itemId(whole), path: whole, name: 'cache', kind: 'whole', bytes: 2048, files: 1 }
const tokenPreview = confirmToken(item, 'permanent')
const tokenRecycle = confirmToken(item, 'recycle')

const out = {
  tokenIssued: typeof tokenPreview === 'string' && tokenPreview.length > 0,
  tokenModeBound: tokenPreview !== tokenRecycle, // 方式不同 token 不同
  verifySame: verifyConfirmToken(item, 'permanent', tokenPreview),
  verifyWrongMode: verifyConfirmToken(item, 'recycle', tokenPreview), // 换方式应失败
  verifyGhost: verifyConfirmToken(item, 'permanent', 'deadbeefdeadbeef'),
}

// 等长改写：路径不变、字节数不变、内容全换 → 旧 token 必须失效
const REPLACED = 'B'.repeat(2048)
writeFileSync(payload, REPLACED, 'utf8')
out.sameLength = { bytesBefore: Buffer.byteLength(ORIG), bytesAfter: Buffer.byteLength(REPLACED) }
out.verifyAfterEqualLengthRewrite = verifyConfirmToken(item, 'permanent', tokenPreview)
out.newTokenAfterRewrite = confirmToken(item, 'permanent')
out.tokenChanged = out.newTokenAfterRewrite !== tokenPreview

// 链接跳出范围的现场（payload 换成指向外部的 junction）→ 链接不扩大范围 → token=null、验证 false
rmSync(payload, { force: true })
const outside = join(t, 'outside')
mkdirSync(outside)
writeFileSync(join(outside, 'secret.txt'), 'OUTSIDE', 'utf8')
symlinkSync(outside, payload, 'junction')
out.unreadableToken = confirmToken(item, 'permanent') // 含链接 → subtreeFp 返回 null
out.verifyUnreadable = verifyConfirmToken(item, 'permanent', tokenPreview) // null 不得放行

rmSync(t, { recursive: true, force: true })
console.log(JSON.stringify(out))
