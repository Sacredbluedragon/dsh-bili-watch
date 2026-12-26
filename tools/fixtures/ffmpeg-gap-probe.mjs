// 本次五组缺口探针（A1）：从 look.mjs 截取两个下载函数，注入假依赖真跑，
// 输出一行 JSON（前缀 FFI_GAP_JSON=），判据由 verify.mjs 计算。
// 覆盖：yt-dlp 的 --ffmpeg-location 只传真文件路径，裸命令名（ffmpeg / ffmpeg.exe / ffmpeg-7）不传；音视频两处。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isBareCommand } from '../../lib/ffmpeg-policy.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')

async function main() {
  const out = { fatal: null, a1: {} }
  try {
    const src = readFileSync(join(ROOT, 'tools/look.mjs'), 'utf8')
    const cut = (name) => {
      const i = src.indexOf(`async function ${name}(`)
      if (i < 0) throw new Error(`look.mjs 找不到 ${name}`)
      const j = src.indexOf('\nasync function ', i + 10)
      return src.slice(i, j < 0 ? src.length : j)
    }
    const make = (calls) => new Function(
      'findYtDlp', 'findFfmpeg', 'mkdirSync', 'readdirSync', 'join', 'runExecFileSync', 'classifyYtDlpError', 'isBareCommand',
      `${cut('downloadGenericVideo')}\n${cut('downloadGenericAudio')}\nreturn { downloadGenericVideo, downloadGenericAudio }`,
    )(
      () => 'yt-dlp',
      (ff) => ff,
      () => {},
      (d) => [String(d).includes('audio') ? 'audio.wav' : 'video.mp4'],
      join,
      (bin, args) => { calls.push(args); return '' },
      (s) => String(s),
      isBareCommand,
    )
    const inputs = ['ffmpeg', 'ffmpeg.exe', 'ffmpeg-7', '/opt/custom/ffmpeg-special.exe']
    for (const kind of ['video', 'audio']) {
      for (const input of inputs) {
        const calls = []
        const v = make(calls)
        const fn = kind === 'video' ? v.downloadGenericVideo : v.downloadGenericAudio
        const r = await fn('https://example.com/x', `/tmp/out-${kind}`, input)
        const args = calls[calls.length - 1] || []
        const at = args.indexOf('--ffmpeg-location')
        out.a1[`${kind}:${input}`] = {
          ok: r && r.ok === true,
          hasLoc: at >= 0,
          loc: at >= 0 ? args[at + 1] : null,
          args,
        }
      }
    }
  } catch (e) {
    out.fatal = String((e && e.stack) || e)
  }
  console.log('FFI_GAP_JSON=' + JSON.stringify(out))
}

await main()
