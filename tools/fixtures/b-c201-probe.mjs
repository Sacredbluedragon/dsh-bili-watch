import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'


const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(ROOT, 'index.js'), 'utf8')
const schemaText = src.slice(src.indexOf('    parameters: {'), src.indexOf('    output: {'))
import { toolArgvs } from './host-entry-probe.mjs'

const [argvEmpty, argvCred] = await toolArgvs([{command:'view',bv:'BV1mock00001'},{command:'view',bv:'BV1mock00001',cred:'creds.json'}])
console.log(JSON.stringify({
  schemaCred: /\bcred:\s*\{/.test(schemaText),
  argvEmpty,
  argvCred,
}))
