// Reproduce checked TS pair evidence without modifying lib or installing dependencies.
// Usage: node tools/fixtures/boundary-pair-proof.mjs <tsc path> <new empty output dir>
// Exact reviewed call entries are intentionally never regenerated automatically.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '../..')
const [tsc, out] = process.argv.slice(2)
if (!tsc || !out || process.argv.length !== 4) throw Error('provide locked tsc and a NEW independent output directory')
const compiler = JSON.parse(fs.readFileSync(path.resolve(tsc, '../../package.json'), 'utf8'))
const expected = JSON.parse(fs.readFileSync(path.join(here, 'package.json'),'utf8')).devDependencies.typescript
if (compiler.version !== expected) throw Error(`expected TypeScript ${expected}, got ${compiler.version}`)
fs.mkdirSync(out)
const config = path.join(here, 'tsconfig.json')
const input = JSON.parse(fs.readFileSync(config,'utf8')).files
const names = input.map(f => path.basename(f, '.mts')+'.mjs').sort()
const build = spawnSync(process.execPath, [tsc, '-p', config, '--outDir', out], { encoding:'utf8' })
if (build.status !== 0) throw Error(build.stdout+build.stderr)
if (JSON.stringify(fs.readdirSync(out).sort()) !== JSON.stringify(names)) throw Error('unexpected outputs')
for (const name of names) {
  const dest = path.join(root,'lib',name)
  if (!fs.readFileSync(dest).equals(fs.readFileSync(path.join(out,name)))) throw Error(`generated drift: lib/${name}`)
}
const script = fs.readFileSync(path.join(root,'scripts/check-boundaries.mjs'),'utf8')
const match = /^const PAIRS = (\{[\s\S]*?^\})$/m.exec(script)
if (!match) throw Error('missing explicit pair register')
const pairs = JSON.parse(match[1]), actual = {}
const sha = name => createHash('sha256').update(fs.readFileSync(path.join(root,'lib',name))).digest('hex')
for (const base of Object.keys(pairs)) {
  if (!names.includes(base+'.mjs')) throw Error(`pair not in strict output: ${base}`)
  actual[base] = [sha(base+'.mts'),sha(base+'.mjs')]
}
console.log(JSON.stringify({ compiler: compiler.version, outputs:names.length, actual, matches:JSON.stringify(actual)===JSON.stringify(pairs) },null,2))
if (JSON.stringify(actual)!==JSON.stringify(pairs)) process.exitCode=1
