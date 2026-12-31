import { toolParameters } from '../../lib/tool-schema.mjs'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FLAGS } from '../../lib/params.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(ROOT, 'index.js'), 'utf8')
if(!/parameters:\s*toolParameters\(\)/.test(src))throw Error('actual registration no longer calls toolParameters')
const schema=toolParameters()
const schemaSource=readFileSync(join(ROOT,'lib/tool-schema.mjs'),'utf8')
const orderUsesSharedEnum=/order:\s*\['order',/.test(schemaSource)&&/const f = FLAGS\[flag\]/.test(schemaSource)&&/enum:\s*\[\.\.\.f\.values\]/.test(schemaSource)
import { toolArgvs } from './host-entry-probe.mjs'

const [argvEmpty, argvOrder] = await toolArgvs([{command:'search',keyword:'demo'},{command:'search',keyword:'demo',order:'pubdate'}])
console.log(JSON.stringify({
  schemaOrder: 'order' in schema,
  orderEnumShared: orderUsesSharedEnum,
  orderEnumValues: schema.order?.enum || [],
  argvEmpty,
  argvOrder,
}))
