// 1354 第一批取证夹具：四写手改道新日志根。
//   2026-12-03 C+D：migrateLegacyCache 整体删除后，原来的「migrate.log 止写」子进程
//   场景（runMigrateChild / runMigrateWithBvChild）连同 C516 判据一并移除；
//   本夹具只保留四写手静态改道取证，供 C515 使用。
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')

function main() {
  const base = mkdtempSync(join(tmpdir(), 'c515-'))
  try {
    // 四写手改道：源码静态确认都用 defaultLogsRoot
    const idxSrc = readFileSync(join(ROOT, 'index.js'), 'utf8')
    const lookSrc = readFileSync(join(ROOT, 'tools', 'look.mjs'), 'utf8')
    const cpHit = /runsFile\s*=\s*\(\)\s*=>\s*join\(defaultLogsRoot\(\),\s*'runs\.jsonl'\)/.test(idxSrc)
    const lookHit = /runsFile\s*=\s*\(\)\s*=>\s*join\(defaultLogsRoot\(\),\s*'runs\.jsonl'\)/.test(lookSrc)
    const crashHit = /const dir\s*=\s*defaultLogsRoot\(\)/.test(lookSrc)
    const cpImport = /defaultLogsRoot/.test(idxSrc) && /defaultLogsRoot/.test(lookSrc)
    const out = {
      writers: { indexRuns: cpHit, lookRuns: lookHit, lookCrash: crashHit, bothImport: cpImport },
    }
    process.stdout.write('C515_JSON=' + JSON.stringify(out) + '\n')
  } finally { rmSync(base, { recursive: true, force: true }) }
}

main()
