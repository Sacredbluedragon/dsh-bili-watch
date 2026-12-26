import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// An ASCII launcher also loads in Windows PowerShell 5.1. Set the encoding
// inside this child before release.ps1 writes to either redirected stream.
const launcher = `param(
  [Parameter(Mandatory=$true)][string]$Script,
  [Parameter(Mandatory=$true)][string]$Source,
  [Parameter(Mandatory=$true)][string]$Release,
  [Parameter(Mandatory=$true)][string]$ReleaseApiBase,
  [string]$ResumeBodyFile,
  [Parameter(Mandatory=$true)][int]$ResumeTimeoutSec
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($ReleaseApiBase -cnotmatch '^http://127\\.0\\.0\\.1:[1-9][0-9]{0,4}$') { throw 'Fixture API must be an explicit IPv4 loopback URL.' }
# Neither engine may consult the real system proxy for this fixture.
[Net.WebRequest]::DefaultWebProxy = $null
if ($PSVersionTable.PSVersion.Major -ge 7) { [Net.Http.HttpClient]::DefaultProxy = [Net.WebProxy]::new() }
$call = @{
  Source = $Source
  Release = $Release
  ResumeGit = $true
  ReleaseApiBase = $ReleaseApiBase
  ResumeTimeoutSec = $ResumeTimeoutSec
}
if ($PSBoundParameters.ContainsKey('ResumeBodyFile')) { $call.ResumeBodyFile = $ResumeBodyFile }
& $Script @call
exit $LASTEXITCODE
`

export function createResumePowerShellRunner(tmp) {
  const file = join(tmp, 'resume-utf8.ps1')
  writeFileSync(file, launcher, { encoding: 'ascii', flag: 'wx' })
  return (exe, { script, source, release, apiBase, bodyFile, timeoutSec }, { timeout = 90000, cwd, env }) => {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file,
      '-Script', script, '-Source', source, '-Release', release, '-ReleaseApiBase', apiBase,
      '-ResumeTimeoutSec', String(timeoutSec)]
    if (bodyFile != null) args.push('-ResumeBodyFile', bodyFile)
    // Capture bytes, then decode once. An encoding violation must not turn
    // into U+FFFD or be silently retried in another code page.
    const r = spawnSync(exe, args, { cwd, env, timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true })
    if (r.error) throw r.error
    const decoder = new TextDecoder('utf-8', { fatal: true })
    return { status: r.status, signal: r.signal, stdout: decoder.decode(r.stdout), stderr: decoder.decode(r.stderr) }
  }
}
