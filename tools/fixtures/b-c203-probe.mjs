import { toolParameters } from '../../lib/tool-schema.mjs'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'


const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(ROOT, 'index.js'), 'utf8')
if(!/parameters:\s*toolParameters\(\)/.test(src))throw Error('actual registration no longer calls toolParameters')
const schema=toolParameters()
import { toolArgvs } from './host-entry-probe.mjs'

const keys = ['at', 'ffmpeg', 'asrMax', 'markSeen', 'noTime']
const cases = {
  at: { at: '12:30' }, ffmpeg: { ffmpeg: 'deps/ffmpeg.exe' },
  asrMax: { asrMax: 1800000 }, markSeen: { markSeen: true }, noTime: { noTime: true },
}
const commands = ['sheet','frames','asr','text','sub']
const [argvEmpty, ...each] = await toolArgvs([{command:'sub',bv:'BV1mock00001'},
  ...keys.map((k,i)=>({command:commands[i],bv:'BV1mock00001',...cases[k]}))])
console.log(JSON.stringify({
  schemaKeys: keys.map((k) => [k, k in schema]),
  argvCases: Object.fromEntries(keys.map((k,i) => [k, each[i]])),
  argvEmpty,
}))
