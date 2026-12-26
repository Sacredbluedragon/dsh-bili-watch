// C07 通用成功夹具的 lib/exec.mjs 替身：与真实模块同两个导出。
// 仅当 C07_FAKE_YTDLP=1 且调用的是 yt-dlp 时模拟 --version / -J / 下载产物；
// 其余（ffmpeg、ASR 子进程等）原样交给 node:child_process。
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

function fakeYtDlp(args) {
  // --version 是 findYtDlp() 的可用性探测，必须在下载失败模拟之前放行；
  // 否则 C07_FAKE_YTDLP_FAIL=1 会被误报成「未安装 yt-dlp」。
  if (args.includes('--version')) return ''
  if (process.env.C07_FAKE_YTDLP_FAIL === '1') {
    const e = new Error('ERROR: 模拟下载失败')
    e.stderr = 'ERROR: 模拟下载失败'
    throw e
  }
  if (args.includes('-J')) {
    return JSON.stringify({
      title: process.env.C07_FAKE_TITLE || '夹具通用视频',
      duration: 5,
      uploader: '夹具UP',
      description: '夹具简介',
      view_count: 100,
      like_count: 5,
      upload_date: '20261220',
    })
  }
  const oi = args.indexOf('-o')
  if (oi >= 0) {
    const tpl = String(args[oi + 1] || '')
    const dir = dirname(tpl)
    mkdirSync(dir, { recursive: true })
    const isAudio = tpl.includes('audio.')
    const dest = join(dir, isAudio ? 'audio.wav' : 'video.mp4')
    const src = isAudio ? process.env.C07_FAKE_WAV : process.env.C07_FAKE_MP4
    if (src) copyFileSync(src, dest)
    else writeFileSync(dest, isAudio ? 'RIFF-FAKE-WAV' : 'FAKE-MP4')
    return ''
  }
  return ''
}

export function runExecFileSync(bin, args, opts) {
  if (process.env.C07_FAKE_YTDLP === '1' && /yt-dlp/i.test(String(bin))) return fakeYtDlp(args)
  return execFileSync(bin, args, opts)
}

export function runSpawn(cmd, args, opts) {
  return spawn(cmd, args, opts)
}
