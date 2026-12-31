// C223：验「rate < 2 时 AI 能看到的那层真的带 ⚠」。
// 不 import look.mjs（会起命令层），把它 rate 计算到分支之间那段源码**原样切出来**在 vm 里真跑，
// 桩 track 收集调用方实际交给它的字符串。判据另验工具层 --quiet + filter(⚠) 的回灌链路。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'
import { acquireText } from '../../lib/text-acquisition.mjs'
import { asrCoverageNotice } from '../../lib/asr-coverage.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(root, 'tools', 'look.mjs'), 'utf8')
const idx = readFileSync(join(root, 'index.js'), 'utf8')

// Execute the production observation callback and the real scheduler: deleting the observation or
// placing it after a successful early return must now break this fixture.
const snippet = src.match(/\b(observeSpeech\(a\) \{[\s\S]*?^    \}),/m)?.[1] ?? ''
const anchorOk = !!snippet
const run = async (name, chars, dur) => {
  const captured = [], order = []
  const observer = vm.runInNewContext('({' + snippet + '})', {
    v:{dur}, track:x=>captured.push(x), asrCoverageNotice
  })
  await acquireText({
    authorized:false, caption:async()=>({ok:false,text:''}), missCaption(){},
    prepareSpeech:()=>({fast:false,legacy:false,ready:true,duration:dur,limits:{asrMemMB:0,asrMaxSec:300}, freeMB:2048}),
    speechPlan(){}, speech:async()=>({ok:true,chars}),
    observeSpeech(a){order.push('observe');observer.observeSpeech(a)},
    deliverSpeech(){order.push('accepted')}, missSpeech(){order.push('rejected')},
    screen:async()=>null, noText(){},
  })
  return {
    name, chars, dur, order, trackLines: captured,
    hasWarn: captured.some((s) => s.includes('⚠')),
    hasReason: captured.some((s) => s.includes('覆盖不足')),
  }
}

const cases = await Promise.all([run('low', 30, 60), run('high', 300, 60), run('zeroDur', 30, 0)])

console.log(JSON.stringify({
  anchorOk,
  callCount: (src.match(/asrCoverageNotice\(/g) || []).length,
  importOk: src.includes("import { asrCoverageNotice } from '../lib/asr-coverage.mjs'"),
  placementOk: cases.every(c => c.order.join('/') === 'observe/' + (c.name === 'high' ? 'accepted' : 'rejected')),
  quietOk: /push\('--quiet'\)/.test(idx),
  filterOk: /filter\(\(l\) => l\.includes\('⚠'\)\)/.test(idx),
  snippet,
  cases,
}))
