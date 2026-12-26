// Check by default. Change only the option in the command cell, not its prose or line ending.
import { readFileSync, writeFileSync } from 'node:fs'
import { listLimitUsage } from '../../lib/list-input.mjs'

const args = process.argv.slice(2)
if (args.length && !(args.length === 1 && args[0] === '--write')) {
  throw Error('usage: node tools/fixtures/list-limit-readme.mjs [--write]')
}
const file = new URL('../../README.md', import.meta.url)
const original = readFileSync(file, 'utf8')
let next = original
const stale = []
for (const command of ['search', 'hot']) {
  const cell = new RegExp('^\\| `' + command + ' [^`\\r\\n]*` \\|', 'gm')
  const matches = [...next.matchAll(cell)]
  const flag = /\[--limit \d+\]/g
  if (matches.length !== 1 || [...matches[0][0].matchAll(flag)].length !== 1) {
    throw Error(`README: expected one ${command} command cell with one [--limit N] option`)
  }
  const updated = next.replace(cell, text => text.replace(flag, listLimitUsage(command)))
  if (next !== updated) stale.push(command)
  next = updated
}
if (stale.length) {
  if (!args.length) throw Error(`README: stale ${stale.join('/')} limit; run npm --prefix tools/fixtures run sync:list-doc`)
  writeFileSync(file, next)
}
console.log(stale.length ? `README updated: ${stale.join(', ')}` : 'README search/hot limit options match')
