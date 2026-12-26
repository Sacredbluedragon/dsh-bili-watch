import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const root = mkdtempSync(join(tmpdir(), 'c570-'))
const recycle = await import(pathToFileURL(join(ROOT, 'lib/recycle.mjs')).href)
const { DELETE_MODES, normalizeDeleteMode, invalidDeleteModeOf, deletePaths } = recycle

const modes = DELETE_MODES.slice()
const normalized = ['permanent', 'recycle', 'smart', 'bogus', undefined, null].map(normalizeDeleteMode)
const invalidSmart = invalidDeleteModeOf({ deleteMode: 'smart' })

const failDir = join(root, 'fail')
mkdirSync(failDir, { recursive: true })
const failFile = join(failDir, 'keep.txt')
const ORIG = 'ORIGINAL-C570-BYTES'
writeFileSync(failFile, ORIG, 'utf8')
const before = readFileSync(failFile, 'utf8')
const failProbe = { recycle: () => ({ ok: false, why: 'fake: no recycle bin' }), binCount: () => ({ ok: true, size: 0 }) }
const failResult = deletePaths([{ path: failFile, name: 'keep.txt', bytes: Buffer.byteLength(ORIG) }], {
  mode: 'recycle', root: failDir, probe: failProbe,
})
const after = existsSync(failFile) ? readFileSync(failFile, 'utf8') : null

const okProbe = { recycle: () => ({ ok: true }), binCount: () => ({ ok: true, size: 0 }) }
const okDir = join(root, 'ok')
mkdirSync(okDir, { recursive: true })
const okFile = join(okDir, 'gone.txt')
writeFileSync(okFile, 'x', 'utf8')
const okResult = deletePaths([{ path: okFile, name: 'gone.txt', bytes: 1 }], { mode: 'recycle', root: okDir, probe: okProbe })
const receiptKeys = ['recycled', 'direct', 'failed', 'overflow'].filter((k) => k in okResult)

function rmDir(p) { try { rmSync(p, { recursive: true, force: true }) } catch {} }
rmDir(root)

console.log(JSON.stringify({
  modes, normalized, invalidSmart,
  fail: { removed: failResult.removed, failed: failResult.failed, hasFallbackKey: 'fallback' in failResult, stillThere: after === before, after },
  ok: { recycled: okResult.recycled, direct: okResult.direct, receiptKeys },
}))
