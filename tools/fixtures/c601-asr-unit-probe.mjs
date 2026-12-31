/**
 * C601 取证夹具：两路 ASR / 本地对象 / 通用 URL 的写入落点收归到工作单元，
 * 且来源不同、绝不合并进根下共享 asr/。
 *
 * 行为层：真 import lib/work-unit.mjs 的落点函数，造现场真算路径。
 * 接线层：真读 tools/look.mjs，确认旧落点写法消失、四处调用了新函数
 *   （把调用改回 join(cacheDir(),'asr') 会让本判据转红，即扰动有牙）。
 */
import { mkdtempSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const LOOK = join(ROOT, 'tools', 'look.mjs')
const WU = join(ROOT, 'lib', 'work-unit.mjs')
const wu = await import(pathToFileURL(WU).href)

const out = {}
try {
  const tmp = mkdtempSync(join(tmpdir(), 'bw-c601-'))
  const root = join(tmp, 'cache')
  mkdirSync(root, { recursive: true })

  // ① B站音轨：纯 BV 新建 → <root>/<BV>/asr
  const bv = 'BV1xx411c7mD'
  const fresh = wu.asrUnitDir(root, bv)
  out.bvAsrFresh = fresh === join(root, bv, 'asr')

  // 已有 BV_标题 目录 → 原地复用 <root>/BV_标题/asr，不建纯 BV 兄弟目录
  const titled = join(root, `${bv}_ some title`)
  mkdirSync(titled, { recursive: true })
  const reused = wu.asrUnitDir(root, bv)
  out.bvAsrReuseTitled = reused === join(titled, 'asr')

  // ② 本地对象持久单元 <root>/<localTag>
  const local = wu.unitDirForTag(root, 'local-myvideo-a1b2c3d4e5f6')
  out.localUnit = local === join(root, 'local-myvideo-a1b2c3d4e5f6')

  // ③ 通用 URL 临时任务范围 <root>/_tasks/<gen-tag>
  const gen = wu.unitDirForTag(root, 'gen-abcdef1234')
  out.genTask = gen === join(root, '_tasks', 'gen-abcdef1234')

  // ④ 三路来源互不合并
  out.noMerge = fresh !== local && local !== gen && fresh !== gen && !fresh.includes('_tasks')
  out.rootAsrUntouched = !existsSync(join(root, 'asr'))

  // 接线层：look.mjs 旧落点写法消失，新函数调用到位
  const look = readFileSync(LOOK, 'utf8')
  const generic=readFileSync(join(ROOT,'lib','generic-media.mjs'),'utf8')
  const src=[look,generic,...['local-media','nonbv-speech','nonbv-frames','nonbv-io'].map(n=>readFileSync(join(ROOT,'lib',n+'.mjs'),'utf8'))].join('\n')
  out.oldAsrGone = !/join\(cacheDir\(\),\s*['"]asr['"]\)/.test(src)
  out.oldFramesDlGone = !/['"]frames-dl['"]/.test(src)
  out.oldAudioDlGone = !/['"]audio-dl['"]/.test(src)
  out.importsNewFns = /asrUnitDir/.test(src) && /genTaskDir/.test(src) && /unitDirForTag/.test(src)
    && /genSourceDir/.test(src) && /genFramesDir/.test(src) && /genRunId/.test(src)
  out.callsAsrUnit = /asrUnitDir\(cacheDir\(\),\s*bv\)/.test(src)
  out.callsUnitForTag = (src.match(/unitDirForTag\(cacheDir\(\),\s*tag\)/g) || []).length >= 2
  // 1850（生命周期分离）：源落本次独占的 source/<runId>/，两处下载分支都要登记它；
  //   帧落可复用的 frames/<step>s/ 并作为 outDir 传给 grabFramesLocal；不再登记单元根。
  out.callsGenSource = /trackSource\(genSourceDir\(cacheDir\(\),\s*tag,\s*genRunId\(\)\)\)/.test(generic) && (generic.match(/const outDir = openGenericSource\(rt,\s*tag,\s*opts\)/g)||[]).length===2
  // 返修后帧目录名与 manifest step 同源：先 resolveStep 得 useStep，framesOut 与 grabFramesLocal 共用它。
  out.callsGenFrames = /grabFramesLocal\([^)]*outDir:\s*framesOut/.test(src)
    && /genFramesDir\(cacheDir\(\),\s*tag,\s*useStep\)/.test(src)
    && /const useStep = resolveStep\(opts\.step, 0\)/.test(src)
  out.noRootTrack = !/trackSource\(genTaskDir\(/.test(src)
} catch (e) {
  out.error = String((e && e.stack) || e)
}
process.stdout.write(`${JSON.stringify(out)}\n`)
