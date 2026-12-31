// C1954: test actual audio/video download branches. Only replace external process execution.
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { downloadGeneric } from '../../lib/nonbv-source.mjs'

async function main() {
  const out = { fatal: null, a1: {} }
  const root = mkdtempSync(join(tmpdir(),'c1954-dl-')), previous = cp.execFileSync
  const calls = []
  try {
    cp.execFileSync = (_bin,args) => {
      if (args[0] === '--version') return 'fixture'
      calls.push(args)
      const tpl = args[args.indexOf('-o')+1]
      writeFileSync(tpl.replace('%(ext)s',args.includes('--audio-format') ? 'wav' : 'mp4'), 'fixture')
      return ''
    }
    syncBuiltinESMExports()
    const inputs = ['ffmpeg', 'ffmpeg.exe', 'ffmpeg-7', '/opt/custom/ffmpeg-special.exe']
    for (const kind of ['video', 'audio']) {
      for (const input of inputs) {
        calls.length = 0
        const r = await downloadGeneric({depsDir:root,findFfmpeg:ff=>ff},kind,'https://example.invalid/x',join(root,kind,String(inputs.indexOf(input))),input)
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
  finally {
    cp.execFileSync = previous; syncBuiltinESMExports()
    rmSync(root,{recursive:true,force:true})
  }
  console.log('FFI_GAP_JSON=' + JSON.stringify(out))
}

await main()
