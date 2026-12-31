// C205: direct current shared implementation and two actual production call sites.
import { dayUtc } from '../../lib/list-display.mjs'
import { readFileSync } from 'node:fs'
const body = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const shared = body('../../lib/list-display.mjs')
const search = body('../../lib/search.mjs')
const look = body('../look.mjs')
const all = [shared, search, look].join('\n')
console.log(JSON.stringify({
  normal:dayUtc(1762500000), zero:dayUtc(0), missing:dayUtc(undefined),
  callSites:(all.match(/const day = dayUtc\(it\.pubdate\)/g)||[]).length,
  defCount:(all.match(/toISOString\(\)\.slice\(0, 10\)/g)||[]).length,
}))