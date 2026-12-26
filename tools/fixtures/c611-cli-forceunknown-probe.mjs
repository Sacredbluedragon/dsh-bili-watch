/**
 * C611 取证夹具：CLI clean 的 --force-unknown 判定（真抠 look.mjs 的 cleanLockDecision 函数体跑）。
 *
 * 喂 lockState 的四种真实返回形态，验「活锁+读不全并存 + forceUnknown」仍拒绝且两条 why 都写，
 * 对齐面板 /cache/clear 的 `|| ls.live`。stdout 一行纯 JSON。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const src = readFileSync(join(ROOT, 'tools', 'look.mjs'), 'utf8')

const re = /(?:^|\n)[ \t]*function[ \t]+cleanLockDecision[ \t]*\(/
const m = re.exec(src)
if (!m) { process.stdout.write(`${JSON.stringify({ error: '找不到 cleanLockDecision 函数' })}\n`); process.exit(0) }
const i = m.index + m[0].indexOf('function')
const j = src.indexOf('\n}', i)
const fnSrc = src.slice(i, j + 2)
const decision = new Function(`${fnSrc}\nreturn cleanLockDecision`)()

const live = { lockPath: '/cache/BV1aaaaaaaaa/frames/p1/2s/.lock', owner: { pid: 12345 } }
const cases = {
  // 活锁 + 读不全 + forceUnknown=1 → 必须拒绝，且两条 why 都写
  liveAndUnknownForce: decision({ state: 'unknown', code: 'EACCES', path: '/cache/dirty', reason: 'EACCES at /cache/dirty', live }, true),
  // 单纯活锁（state=locked）→ 拒绝
  liveOnly: decision({ state: 'locked', ...live }, false),
  // 只有读不全 + forceUnknown=0 → 拒绝
  unknownNoForce: decision({ state: 'unknown', code: 'EACCES', path: '/cache/dirty', reason: 'EACCES at /cache/dirty', live: null }, false),
  // 只有读不全 + forceUnknown=1 → 放行（forceUnknown 的本意）
  unknownForce: decision({ state: 'unknown', code: 'EACCES', path: '/cache/dirty', reason: 'EACCES at /cache/dirty', live: null }, true),
  // 全空闲 → 放行
  free: decision({ state: 'free', live: null }, false),
}

const out = {
  liveAndUnknownForce: {
    action: cases.liveAndUnknownForce.action,
    hasLiveWhy: cases.liveAndUnknownForce.why.includes('正在被占用'),
    hasReadWhy: cases.liveAndUnknownForce.why.includes('另有目录读不出来') && cases.liveAndUnknownForce.why.includes('不能绕过'),
    dataHasBoth: cases.liveAndUnknownForce.data.locked === true && cases.liveAndUnknownForce.data.unknown === true,
  },
  liveOnly: { action: cases.liveOnly.action },
  unknownNoForce: { action: cases.unknownNoForce.action },
  unknownForce: { action: cases.unknownForce.action },
  free: { action: cases.free.action },
}
process.stdout.write(`${JSON.stringify(out)}\n`)
