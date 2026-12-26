// Only the external media processes are simulated. The CLI owns locks, cache paths and credentials.
import cp from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'

const { C721_FFMPEG, C721_YTDLP, C721_MARKER, C721_REVISION, C721_FRAMES, C721_PAUSE, C721_WATCH_LOCK } = process.env
const exec = cp.execFileSync

function pauseAt(phase, marker = C721_MARKER, requested = phase) {
  if (C721_PAUSE !== requested) return
  fs.writeFileSync(marker + '.tmp', JSON.stringify({ pid: process.pid, phase }))
  fs.renameSync(marker + '.tmp', marker)
  const deadline = Date.now() + 15_000
  const sleep = new Int32Array(new SharedArrayBuffer(4))
  while (!fs.existsSync(marker + '.resume')) {
    if (Date.now() >= deadline) throw new Error('C721 等待确认路由超时')
    Atomics.wait(sleep, 0, 0, 15)
  }
}

let readIncompleteLock = false
if (C721_PAUSE === 'lock-incomplete') {
  const read = fs.readFileSync
  fs.readFileSync = (file, ...args) => {
    const body = read(file, ...args)
    if (file === C721_WATCH_LOCK && body.length === 0 && !readIncompleteLock) {
      readIncompleteLock = true
      pauseAt('lock-incomplete')
    }
    return body
  }
}

if (C721_PAUSE === 'lock-busy' || C721_PAUSE === 'lock-incomplete') {
  const write = fs.writeFileSync
  let observed = false
  fs.writeFileSync = (file, ...args) => {
    try {
      return write(file, ...args)
    } catch (error) {
      if (!observed && file === C721_WATCH_LOCK && error.code === 'EEXIST') {
        if (C721_PAUSE === 'lock-busy') {
          observed = true
          pauseAt('lock-busy')
        } else if (readIncompleteLock) {
          observed = true
          pauseAt('lock-retry', C721_MARKER + '.retry', 'lock-incomplete')
        }
      }
      throw error
    }
  }
}

cp.execFileSync = (bin, args, opts) => {
  if (bin === C721_YTDLP) {
    if (args[0] === '--version') return ''
    const output = args[args.indexOf('-o') + 1]
    if (!output?.endsWith('video.%(ext)s')) throw new Error('C721 未识别的 yt-dlp 参数')
    pauseAt('download')
    fs.writeFileSync(output.replace('%(ext)s', 'mp4'), 'C721 synthetic media')
    return ''
  }
  if (bin === C721_FFMPEG) {
    if (args[0] === '-version') return ''
    const output = args.at(-1)
    if (!output?.endsWith('%02d.jpg')) throw new Error('C721 未识别的 ffmpeg 参数：' + path.basename(output))
    pauseAt('frames')
    for (let i = 1; i <= Number(C721_FRAMES); i++) {
      fs.writeFileSync(output.replace('%02d', String(i).padStart(2, '0')), `C721 ${C721_REVISION} frame ${i}`)
    }
    return ''
  }
  return exec(bin, args, opts)
}
syncBuiltinESMExports()
