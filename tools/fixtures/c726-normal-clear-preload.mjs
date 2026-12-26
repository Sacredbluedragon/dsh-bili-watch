// Pause the independent producer at its real manifest write or batch-lock contention.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

const { C726_BATCH, C726_MARKER, C726_PHASE } = process.env
const write = fs.writeFileSync
const lock = join(C726_BATCH, '.lock')
const manifest = join(C726_BATCH, 'manifest.json')
let observed = false

function pause(phase) {
  if (observed || C726_PHASE !== phase) return
  observed = true
  write(C726_MARKER + '.tmp', JSON.stringify({ pid: process.pid, phase }))
  fs.renameSync(C726_MARKER + '.tmp', C726_MARKER)
  const sleep = new Int32Array(new SharedArrayBuffer(4))
  const deadline = Date.now() + 12_000
  while (!fs.existsSync(C726_MARKER + '.resume')) {
    if (Date.now() >= deadline) process.exit(96)
    Atomics.wait(sleep, 0, 0, 10)
  }
}

fs.writeFileSync = (file, ...args) => {
  if (file === manifest) pause('manifest')
  try {
    return write(file, ...args)
  } catch (error) {
    if (file === lock && args[1]?.flag === 'wx' && error.code === 'EEXIST') pause('lock-busy')
    throw error
  }
}
syncBuiltinESMExports()
