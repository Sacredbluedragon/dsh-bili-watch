// Keep the CLI, filesystem, and FFmpeg real. Only media transport and scheduling are controlled.
import cp from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'

const { C724_SOURCE, C724_MEDIA, C724_LOG, C724_MARK, C724_PHASE } = process.env
const sourceLock = path.join(path.dirname(C724_SOURCE), '.source.lock')
const log = (row) => fs.appendFileSync(C724_LOG, JSON.stringify(row) + '\n')
function mark(phase, pause = false) {
  fs.writeFileSync(C724_MARK + '.tmp', JSON.stringify({ pid: process.pid, phase }))
  fs.renameSync(C724_MARK + '.tmp', C724_MARK)
  if (!pause) return
  const sleep = new Int32Array(new SharedArrayBuffer(4))
  const deadline = Date.now() + 20000
  while (!fs.existsSync(C724_MARK + '.resume')) {
    if (Date.now() >= deadline) throw new Error('C724 等待同步点放行超时')
    Atomics.wait(sleep, 0, 0, 15)
  }
}
const mockFetch = globalThis.fetch
globalThis.fetch = async (input, opts) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input))
  log({ event: 'fetch', path: url.pathname })
  if (url.pathname === '/video.bin' && url.hostname === '127.0.0.1') {
    if (C724_PHASE === 'download') mark('download', true)
    if (C724_PHASE === 'contend') mark('download-after-contend', true)
    const bytes = fs.readFileSync(C724_MEDIA)
    return new Response(bytes, { headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) } })
  }
  return mockFetch(input, opts)
}
if (C724_PHASE === 'contend') {
  const write = fs.writeFileSync
  let observed = false
  fs.writeFileSync = (file, ...args) => {
    try {
      return write(file, ...args)
    } catch (error) {
      if (file === sourceLock && error.code === 'EEXIST') {
        log({ event: 'source-contended' })
        if (!observed) {
          observed = true
          mark('contend')
        }
      }
      throw error
    }
  }
}
const exec = cp.execFileSync
let sourceReads = 0
cp.execFileSync = (bin, args, opts) => {
  const input = args[args.indexOf('-i') + 1]
  if (input && path.resolve(input) === C724_SOURCE) {
    log({ event: 'source-decode', exists: fs.existsSync(C724_SOURCE), sourceLockExists: fs.existsSync(sourceLock) })
    if (++sourceReads === 1 && C724_PHASE === 'decode') mark('decode', true)
  }
  return exec(bin, args, opts)
}
syncBuiltinESMExports()
