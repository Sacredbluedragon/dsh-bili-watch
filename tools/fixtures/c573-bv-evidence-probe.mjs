// C573：逐项提取的「三者互证」——真实历史格式有据，空meta/裸frames/单件产物/混入用户文件都无据。
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const { classify, plan, discover, clear } = await import(pathToFileURL(join(ROOT, 'lib/legacy-cache.mjs')).href)

const t = mkdtempSync(join(tmpdir(), 'c573-'))
const realMeta = (bv) => JSON.stringify({
  bv, createdAt: '2026-10-27T04:39:01.743Z', updatedAt: '2026-10-28T01:00:00.000Z',
  files: [{ name: 'sub.txt', bytes: 100 }, { name: 'sub.json', bytes: 200 }],
})

// 场景一：无标记目录里混了 6 种 BV 目录，只有前两种有据
const d = join(t, 'mixed')
mkdirSync(d, { recursive: true })
const mkBV = (n) => { const p = join(d, n); mkdirSync(p, { recursive: true }); return p }

const goodMeta = mkBV('BV1goodmeta01')
writeFileSync(join(goodMeta, 'meta.json'), realMeta('BV1goodmeta01'))
writeFileSync(join(goodMeta, 'sub.txt'), 'x'.repeat(100))

const goodManifest = mkBV('BV1goodmanif01')
writeFileSync(join(goodManifest, 'manifest.json'), JSON.stringify({
  ok: true, bv: 'BV1goodmanif01', p: 1, files: ['f_0m0s.jpg', 'f_1m0s.jpg'], frames: 2, at: Date.now(),
}))
writeFileSync(join(goodManifest, 'f_0m0s.jpg'), 'x')

const emptyMeta = mkBV('BV1emptymeta01') // 空 {} meta —— 无据
writeFileSync(join(emptyMeta, 'meta.json'), '{}')
writeFileSync(join(emptyMeta, 'user-note.txt'), 'USER-KEEP-1')

const noFiles = mkBV('BV1nofiles001') // 有 bv+时间但 files 空 —— 无据
writeFileSync(join(noFiles, 'meta.json'), JSON.stringify({ bv: 'BV1nofiles001', createdAt: '2026-10-27T04:39:01.743Z', files: [] }))
writeFileSync(join(noFiles, 'user-note.txt'), 'USER-KEEP-2')

const badTime = mkBV('BV1badtime001') // 有 bv+files 但时间非法 —— 无据
writeFileSync(join(badTime, 'meta.json'), JSON.stringify({ bv: 'BV1badtime001', createdAt: 'not-a-date', files: [{ name: 'x', bytes: 1 }] }))
writeFileSync(join(badTime, 'user-note.txt'), 'USER-KEEP-3')

const noBv = mkBV('BV1nobvfield1') // 有 files+时间但无 bv —— 无据
writeFileSync(join(noBv, 'meta.json'), JSON.stringify({ createdAt: '2026-10-27T04:39:01.743Z', files: [{ name: 'x', bytes: 1 }] }))
writeFileSync(join(noBv, 'user-note.txt'), 'USER-KEEP-4')

// 用户普通文件（非 BV 名）——不列
writeFileSync(join(d, 'my-photos.txt'), 'USER-KEEP-5')
// 只有名字像缓存的 frames/ 空目录——不构成 BV 有据项（OWN_CACHE_DIRS 仍按名字列 frames，这里不建）
const c = classify(d)
const names = (c.items || []).map((x) => x.name).sort()
const expected = ['BV1goodmanif01', 'BV1goodmeta01'].sort()

const out = {
  kind: c.kind,
  names,
  exact: JSON.stringify(names) === JSON.stringify(expected),
  noBogus: !names.some((n) => n.includes('empty') || n.includes('nofiles') || n.includes('badtime') || n.includes('nobv')),
  userFileExcluded: !names.includes('my-photos.txt'),
}

// 场景二：混入普通文件的反例——plan 只入有据项，clear 不动用户文件
const home = join(t, 'home')
const bw = join(home, 'bili-watch')
mkdirSync(bw, { recursive: true })
const topBV = join(bw, 'BV1toptop001')
mkdirSync(topBV, { recursive: true })
writeFileSync(join(topBV, 'meta.json'), realMeta('BV1toptop001'))
writeFileSync(join(topBV, 'sub.txt'), 'x'.repeat(100))
const topUser = join(bw, 'BV1user0001') // BV 名但无有效 meta
mkdirSync(topUser, { recursive: true })
writeFileSync(join(topUser, 'meta.json'), '{}')
writeFileSync(join(topUser, 'personal.txt'), 'USER-KEEP-TOP')
writeFileSync(join(bw, 'my-notes.txt'), 'USER-KEEP-TOP2')

const pl = plan(discover({ home, currentRoot: null }))
const itemNames = (pl.items || []).map((x) => x.name).sort()
out.planNames = itemNames
out.planExact = JSON.stringify(itemNames) === JSON.stringify(['BV1toptop001'])
const r = clear(pl, { mode: 'permanent', root: home })
out.clear = {
  removed: r.removed,
  goodGone: !existsSync(join(topBV, 'sub.txt')),
  userBvStill: existsSync(join(topUser, 'personal.txt')),
  userFileStill: existsSync(join(bw, 'my-notes.txt')),
}

rmSync(t, { recursive: true, force: true })
console.log(JSON.stringify(out))
