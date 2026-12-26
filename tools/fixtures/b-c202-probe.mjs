import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FLAGS } from '../../lib/params.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(ROOT, 'index.js'), 'utf8')
const schemaText = src.slice(src.indexOf('    parameters: {'), src.indexOf('    output: {'))
const orderBlock = /order:\s*\{([\s\S]*?)\n      \},/.exec(schemaText)?.[1] || ''
const orderUsesSharedEnum = /enum:\s*FLAGS\.order\.values\b/.test(orderBlock)
const orderEnumLiteral = /enum:\s*\[([^\]]*)\]/.exec(orderBlock)?.[1] || ''
import { toolArgvs } from './host-entry-probe.mjs'

const [argvEmpty, argvOrder] = await toolArgvs([{command:'search',keyword:'demo'},{command:'search',keyword:'demo',order:'pubdate'}])
console.log(JSON.stringify({
  schemaOrder: /\border:\s*\{/.test(schemaText),
  orderEnumShared: orderUsesSharedEnum,
  orderEnumValues: orderUsesSharedEnum ? FLAGS.order.values : orderEnumLiteral.match(/'([^']+)'/g)?.map((x) => x.slice(1, -1)) || [],
  argvEmpty,
  argvOrder,
}))
