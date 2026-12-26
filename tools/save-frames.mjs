#!/usr/bin/env node
/**
 * 把一次抽帧列出的图片保存到指定目录（独立入口，不碰 look.mjs 的参数契约）。
 *
 * 用法：
 *   node tools/save-frames.mjs --result <抽帧结果.json> --pick 0,2 --to <目录>
 *
 * 输入只认这次任务列出的结果（result.json 来自 `frames --format json`），picks 只能指向其中项。
 * 只复制、不重抽。目标落在缓存内会被拒绝并提示另选。
 * 结果里有 fileHashes 时逐项核对内容，被替换过的项提示重新选择；老结果无哈希会诚实标记无法确认。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { saveFrames } from '../lib/save-frames.mjs'
import { checkOutDir } from './cli-io.mjs'
import { guardExportBoundary } from '../lib/export-boundary.mjs'
import { cacheDir, initCachePath } from '../lib/cache-path.mjs'
import { resolveDepsDir } from '../lib/plugin-paths.mjs'
import { readJsonOrBackup } from '../lib/config.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEPS = resolveDepsDir({ pluginRoot: join(HERE, '..') })

// 与 look.mjs 的 cacheWant 同一口径：环境变量 → deps-config.json 配置。
// 配置感知必须走这里，不能用 defaultCacheRoot() 常量推导——用户配过自定义缓存根时，
// 常量根会把「目标在缓存内」判断成「在缓存外」，成果真落进缓存、clean 一跑就没。
function depsCache() {
  const { value } = readJsonOrBackup(join(DEPS, 'deps-config.json'), {})
  return (value && typeof value === 'object' && !Array.isArray(value)) ? value.cache : null
}

function parse(argv) {
  const get = (n) => {
    const i = argv.indexOf(`--${n}`)
    return i >= 0 ? argv[i + 1] : null
  }
  return {
    resultPath: get('result'),
    pick: get('pick'),
    to: get('to'),
    hasCache: argv.includes('--cache'),
  }
}

function main() {
  const a = parse(process.argv.slice(2))
  // --cache 已被移除：用户参数不能解除真实缓存保护，显式传了就报错，不静默忽略。
  if (a.hasCache) {
    console.error('✗ --cache 已移除：保存入口只按现有配置解析真实缓存根，不能由参数覆盖。请去掉 --cache 重试。')
    process.exitCode = 1
    return
  }
  let result
  if (a.resultPath) {
    const rp = resolve(a.resultPath)
    let text
    try {
      text = readFileSync(rp, 'utf8')
    } catch (e) {
      console.error(`✗ 读不到结果文件：${rp}（${e?.code || e?.message || String(e)}）`)
      process.exitCode = 1
      return
    }
    try {
      result = JSON.parse(text)
    } catch (e) {
      console.error(`✗ 结果文件不是合法 JSON：${rp}（${e?.message || String(e)}）`)
      process.exitCode = 1
      return
    }
  } else {
    console.error('✗ 缺输入：给 --result <抽帧结果.json>（来自 frames --format json）')
    process.exitCode = 1
    return
  }

  if (!a.to) {
    console.error('✗ 缺目标目录：--to <缓存外的目录>')
    process.exitCode = 1
    return
  }
  // 与现有 --out 同一份黑名单，避免保存到系统目录。
  try {
    checkOutDir(a.to)
  } catch (e) {
    console.error(`✗ 目标目录不可用：${e.message}`)
    process.exitCode = 1
    return
  }

  if (a.pick === null || String(a.pick).trim() === '') {
    console.error('✗ 缺 --pick：显式选择要保存哪几张（序号 0 起或文件名，逗号分隔），例如 --pick 0,2')
    process.exitCode = 1
    return
  }
  const picks = String(a.pick)
    .split(',')
    .map((s) => s.trim())
    .map((s) => (/^\d+$/.test(s) ? Number(s) : s))
    .filter((s) => s !== '')
  if (!picks.length) {
    console.error('✗ --pick 为空：显式选择要保存哪几张（序号 0 起或文件名）')
    process.exitCode = 1
    return
  }

  // 只按现有配置解析真实缓存根：initCachePath 之后读 cacheDir()，不能拿常量根兜。
  initCachePath(() => process.env.BILI_WATCH_CACHE || depsCache())
  const cacheRoot = resolve(cacheDir())
  // 1712 批次D：另存入口叫「缓存外」，但原代码只过系统黑名单、从不检查是否真在缓存外。
  //   --to 指向启用缓存根内时写前硬拦，避免存完被 clean 顺手删掉。
  try {
    guardExportBoundary(resolve(a.to), cacheRoot)
  } catch (e) {
    console.error(`✗ 目标目录不可用：${e.message}`)
    process.exitCode = 1
    return
  }
  const r = saveFrames({ result, picks, to: resolve(a.to), cacheRoot })

  if (r.saved?.length) {
    console.log(`已保存 ${r.saved.length} 张（均为复制，原件未动）：`)
    for (const s of r.saved) {
      const tag = s.verified === true ? '（内容与抽帧时一致）'
        : s.verified === false ? '（旧结果无哈希，无法确认是否还是你看的那张）' : ''
      console.log(`  ${s.name}  ${s.bytes} B  ← ${s.src}${tag}\n    → ${s.dst}`)
    }
  }
  // 逐项回执：哪些成功、哪些需要重新选择。
  if (r.needsRepick?.length) {
    console.error(`需要重新选择 ${r.needsRepick.length} 项：`)
    for (const n of r.needsRepick) console.error(`  ${n.name}：${n.why}`)
  }
  if (r.unverifiable?.length) {
    console.error(`无法确认内容（旧结果无哈希）：${r.unverifiable.join(', ')}；如需确认请重新抽帧另存`)
  }
  if (!r.ok) {
    console.error(`✗ 保存失败：${r.why || '没有文件保存成功'}`)
    process.exitCode = 1
    return
  }
  if (r.needsRepick?.length) process.exitCode = 1
}

main()
