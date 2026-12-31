// C226 / C238：在临时镜像树里跑真正的 check-boundaries.mjs，不碰生产树。
// 三对双向证据：干净 → 造坏（rc=1 且点名）→ 删掉坏行（rc=0）。
//
// C238：造坏输入不再手写 token 构造串。全部来自 c239-scan.mjs::collect() 从生产仓库
// 现抽的真实调用行（相对路径 / 行号 / 行文本），与守卫 walk 同口径。C266 会逐条比对
// cases[].lineText 确实是生产原文，防止有人把样本又改回手写。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { collect, TOKENS } from './c239-scan.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')
const guard = join(REPO, 'scripts', 'check-boundaries.mjs')
const root = mkdtempSync(join(tmpdir(), 'c226-'))
const P = (rel, text) => {
  const abs = join(root, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, text, 'utf8')
  return abs
}
const run = () => {
  const r = spawnSync(process.execPath, [guard, '--root', root], { encoding: 'utf8', timeout: 20000 })
  return { rc: r.status, out: `${r.stdout || ''}${r.stderr || ''}`.trim() }
}

const { rows } = collect(REPO)
// 干净树只取「整行恰好命中一类禁词」的真实行，按**原相对路径**写回去：
// 这些路径本来就在对应白名单里，守卫必须放行。行文本原样，不拼接、不改写。
const single = rows.filter((r) => TOKENS.filter((t) => r.text.includes(t)).length === 1)
const dump = spawnSync(process.execPath, [guard, '--dump-legacy'], { encoding: 'utf8', timeout: 30000 })
if (dump.status !== 0) throw new Error(`C226 cannot read guard allow files (rc=${dump.status})`)
const { allowFiles } = JSON.parse(dump.stdout)
const sample = TOKENS.map((t) => {
  // 首个命中可能正是被 C226 拦下的新违规，不能拿它给干净组当白名单样本。
  const sampleRel = t === 'rmSync(' ? 'index.js' : t === 'process.platform' ? 'lib/platform.mjs' : 'lib/exec.mjs'
  const row = single.find((r) => r.token === t && r.rel === sampleRel && allowFiles[t]?.includes(r.rel))
  if (!row) throw new Error(`C226 needs a real allowlisted source line for ${t}`)
  return row
})
const cleanByFile = new Map()
for (const r of sample) {
  if (!cleanByFile.has(r.rel)) cleanByFile.set(r.rel, [])
  cleanByFile.get(r.rel).push(r.text)
}
for (const [rel, lines] of cleanByFile) P(rel, lines.join('\n') + '\n')
for (const rel of ['lib/exec.mts','lib/exec.mjs','lib/platform.mts','lib/platform.mjs']) P(rel,readFileSync(join(REPO,rel),'utf8'))
// 一个不含禁词的普通文件，作镜像树的干净基线
P('tools/ok.mjs', 'export const ok = 1\n')
const clean = run()

// 造坏：把同一批生产原文写到白名单外的路径，token 也从现抽行取，不手写。
// probe/ 前缀既避开白名单，也避开上面干净树的原路径，造坏不会覆盖干净样本。
const BAD_RELS = {
  'rmSync(': 'probe/lib/media.mjs',
  'process.platform': 'probe/tools/look.mjs',
  'spawn(': 'probe/index.js',
  'execFileSync(': 'probe/index.js',
}
const cases = sample.map((r) => {
  const rel = BAD_RELS[r.token]
  const abs = P(rel, r.text + '\n')
  const bad = run()
  rmSync(abs, { force: true })
  const restored = run()
  return {
    name: r.token, rel, token: r.token, lineText: r.text,
    source: `${r.rel}:${r.line}`,
    badRc: bad.rc, badOut: bad.out,
    named: bad.out.includes(rel) && bad.out.includes(r.token),
    restoreRc: restored.rc,
  }
})

// The actual reviewed source and its actual compiler product travel together. Mutations
// are data in a fresh private tree, never evaluated or executed. Keep adjacent declaration
// and call on one line as well as separately, so a type is not a blanket exemption.
const actualPairs = ['lib/bv-frames.mts', 'lib/bv-frames.mjs', 'lib/platform-node.d.ts','lib/exec.mts','lib/exec.mjs','lib/platform.mts','lib/platform.mjs', 'scripts/release-log.mjs','lib/held-storage.mts','lib/held-storage.mjs','lib/text-artifact.mts','lib/text-artifact.mjs','lib/bv-speech-execution.mts','lib/bv-speech-execution.mjs','lib/artifact-node.d.ts']
const original = new Map(actualPairs.map(rel => [rel, readFileSync(join(REPO, rel), 'utf8')]))
for (const [rel, bytes] of original) P(rel, bytes)
const pairClean = run()
if (pairClean.rc !== 0) throw Error(`real reviewed pair/declaration/script must pass: ${pairClean.out}`)
const variants = [
  ['owned source extra', 'lib/text-artifact.mts', x=>x+"\nunlinkSync('not-owned')\n", 'unreviewed unlink'],
  ['held compiled extra', 'lib/held-storage.mjs', x=>x+"\nunlinkSync('not-owned')\n", 'unreviewed unlink'],
  ['held source context drift', 'lib/held-storage.mts', x=>x+"\n// changed ownership context\n", 'source/generated proof drift'],
  ['export declaration adjacent unlink', 'lib/artifact-node.d.ts', x=>x.replace('export function unlinkSync(path: string): void', "export function unlinkSync(path: string): void;unlinkSync('not-owned')"), 'unreviewed unlink'],
  ['speech source extra', 'lib/bv-speech-execution.mts', x=>x+"\nrmSync('not-owned')\n",'[rmSync(]'],
  ['speech emission drift', 'lib/bv-speech-execution.mjs', x=>x+"\n// drift\n",'source/generated proof drift'],
  ['same-module extra', 'lib/bv-frames.mts', x => x + "\nrmSync('unowned')\n", '[rmSync(]'],
  ['duplicate reviewed site', 'lib/bv-frames.mts', x => x + "\nrmSync(join(dir,'manifest.json'),{force:true})\n", '[rmSync(]'],
  ['source drift', 'lib/bv-frames.mts', x => x + '\n// unexpected source change\n', 'source/generated proof drift'],
  ['generated drift', 'lib/bv-frames.mjs', x => x + '\n// unexpected generated change\n', 'source/generated proof drift'],
  ['generated extra call', 'lib/bv-frames.mjs', x => x + "\nrmSync('unowned')\n", '[rmSync(]'],
  ['missing generated', 'lib/bv-frames.mjs', null, 'missing generated pair member'],
  ['missing source', 'lib/bv-frames.mts', null, 'missing generated pair member'],
  ['next to declaration', 'lib/artifact-node.d.ts', x => x + "\nrmSync('unowned')\n", '[rmSync(]'],
  ['same line declaration', 'lib/artifact-node.d.ts', x => x.replace('export function rmSync(path:string, options?:{force?:boolean;recursive?:boolean}):void', "export function rmSync(path:string, options?:{force?:boolean;recursive?:boolean}):void;rmSync('unowned')"), '[rmSync(]'],
  ['exec original authorized file extra','lib/exec.mjs',x=>x+"\nspawn('unreviewed')\n",'[spawn(]'],
  ['platform original authorized file extra','lib/platform.mjs',x=>x+"\nprocess.platform\n",'[process.platform]'],
  ['script extra call', 'scripts/release-log.mjs', x => x + "\nspawn('unreviewed')\n", '[spawn(]'],
]
const preciseCases = variants.map(([name, rel, mutate, expect]) => {
  const abs = join(root, rel), bytes = original.get(rel)
  if (mutate) P(rel, mutate(bytes)); else rmSync(abs, { force: true })
  const bad = run()
  P(rel, bytes)
  const restored = run()
  return { name, rel, badRc:bad.rc, badOut:bad.out, named:bad.out.includes(rel)&&bad.out.includes(expect), restoreRc:restored.rc }
})
rmSync(root, { recursive: true, force: true })
console.log(JSON.stringify({ cleanRc: clean.rc, cleanOut: clean.out, cases, pairCleanRc: pairClean.rc, preciseCases }))
