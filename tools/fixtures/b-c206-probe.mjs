// C206 夹具：把 client.js 的清理回显容量函数与 fmtBytes 原样抠出来真跑，
// 验「不足 1024 显 B、其余按量级」，并核清理回显只走 size、下载/依赖仍用 fmtBytes（不误伤）。
// 量级算法由源码里的 fmtBytes 真跑，夹具不复刻 Math 或数字字面量。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(ROOT, 'client.js'), 'utf8')
// 锚定 (bytes) 形参，避开第 88 行同名的 row.size 那处 size。
const mSize = /const size = \(bytes\) => ([^\n]+)/.exec(src)
if (!mSize) throw new Error('size 抽取点变了')
const mFmt = /const fmtBytes = \(b\) => \{\n([\s\S]*?)\n    \}/.exec(src)
if (!mFmt) throw new Error('fmtBytes 抽取点变了')
const fmtBytes = new Function(`return (b) => {\n${mFmt[1]}\n}`)()
const size = new Function('fmt', `return (bytes) => (${mSize[1]})`)(fmtBytes)
console.log(JSON.stringify({
  small: size(0),
  half: size(512),
  kb: size(524288),
  one: size(1048576),
  big: size(1073741824),
  cleanCallSites: (src.match(/size\(r\.bytes\)/g) || []).length,
  cleanUsesSize: /\$\{size\(r\.bytes\)\}/.test(src),
  cleanUsesFmtBytes: /fmtBytes\(r\.bytes\)/.test(src),
  fmtBytesStillUsed: ['fmtBytes(dl.bytes)', 'fmtBytes(d.size)']
    .every((s) => src.includes(s)),
  // 旧占用行读 cache.bytes（不含 _logs），已删，反向钉住防止两个口径并排。
  oldCacheRowGone: !src.includes('fmtBytes(cache.bytes)'),
  fmtBytesCallSites: (src.match(/fmtBytes\(/g) || []).length,
}))
