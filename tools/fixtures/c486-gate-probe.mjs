// 真跑隔离副本中的 release/sync。只测受控失败，绝不运行正式发布、全量闸或真实 npm/Git。
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, basename, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ps51Host, spawnPs51 } from './ps51-fixture-env.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const NAME = 'dsh-bili-watch-fixture'
const OLD = '0.4.16', NEW = '0.4.17'
const R = {}
let base

const json = (x) => JSON.stringify(x, null, 2) + '\n'
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))
const mkdir = (p) => { mkdirSync(p, { recursive: true }); return p }
const assert = (ok, why) => { if (!ok) throw new Error(why) }
const inside = (p) => {
  const rel = relative(base, realpathSync.native(p))
  return rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}
// ! is literal with cmd delayed expansion off (checked below; normal Codex temp can contain !).
const safeCmdPath = (p) => !/["%^&|<>\r\n]/.test(p)
const redact = (s) => String(s)
  .replaceAll(base || '\u0000', '[fixture]')
  .replaceAll((base || '\u0000').replace(/\\/g, '/'), '[fixture]')
  .replace(/(?:[A-Za-z]:\\|[A-Za-z]:\/|\\\\)[^\r\n<>"|]+/g, '[path]')
const tail = (s, n = 10) => redact(s).split(/\r?\n/).filter(Boolean).slice(-n).join(' | ')
const stage = (r, n = 10) => ({ rc: r.rc, signal: r.signal, outTail: tail(r.stdout, n), stderr: tail(r.stderr, n), events: r.events })

function snapshot(root, dir = root) {
  assert(dir === root || inside(dir), 'snapshot directory escaped its fixture')
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n)
    const st = lstatSync(p)
    assert(!st.isSymbolicLink() && inside(p), 'fixture tree contains a link/escape')
    const rel = relative(root, p).split(sep).join('/')
    return st.isDirectory() ? [{ dir: rel }, ...snapshot(root, p)] : [{ file: rel, sha: sha(p), mtime: st.mtimeMs }]
  })
}

// Copy only audited, nonlocal inputs. No release tree, untracked logs, credentials, .git, or .leak-ids.
const repoOnly = [
  'tools/verify.mjs', 'tools/verify-todo.mjs', 'tools/verify-params.mjs', 'tools/check-run.mjs',
  'tools/verify-self.mjs', 'tools/fixtures/copy-texts.md', 'scripts/check-release-leak.mjs',
  'scripts/check-public-text.mjs', 'scripts/check-boundaries.mjs', 'scripts/_identity.mjs', 'scripts/_rules.mjs',
]
// verify-self --smoke uses an exact nonexistent ID. The main module still loads its
// top-level helpers (including three 127.0.0.1 mocks) before it reports no match.
const smokeInputs = [
  'tools/cli-io.mjs', 'scripts/fetch-deps.mjs',
  'tools/fixtures/gate-scan.mjs', 'tools/fixtures/gate-module-graph.mjs',
  'tools/fixtures/fetch-deps-probe-tail.txt', 'tools/fixtures/guard-probe-tail.mjs',
  'tools/fixtures/bili-mock.mjs', 'tools/fixtures/bili-mock-worker.mjs',
  'tools/fixtures/c237-scan.mjs', 'tools/fixtures/c237-guards.mjs', 'tools/fixtures/c239-scan.mjs',
]
function copyInput(d, rel) {
  const src = join(ROOT, rel)
  assert(lstatSync(src).isFile() && !lstatSync(src).isSymbolicLink(), 'invalid fixture input: ' + rel)
  const dst = join(d, rel)
  mkdir(dirname(dst))
  copyFileSync(src, dst)
  assert(sha(src) === sha(dst), 'fixture input changed while copied: ' + rel)
}
function makeDev(name, mode = 'smoke') {
  const d = mkdir(join(base, name))
  // Use a deterministic package, independent of a concurrent development version or README edit.
  writeFileSync(join(d, 'package.json'), json({
    name: NAME, version: OLD, private: true, type: 'module',
    files: ['index.js', 'auto-trigger.js', 'README.md'],
    bin: { 'fixture-gate': './index.js' }, license: 'MIT',
    repository: { type: 'git', url: 'https://example.invalid/repo' },
    homepage: 'https://example.invalid', bugs: { url: 'https://example.invalid/issues' },
    keywords: ['fixture'], author: 'fixture', peerDependencies: {},
  }))
  writeFileSync(join(d, 'index.js'), 'export const fixture = 1\n')
  writeFileSync(join(d, 'auto-trigger.js'), 'export const manual = 1\n')
  writeFileSync(join(d, 'README.md'), '# Fixture package\n')
  for (const p of [...repoOnly, 'scripts/release.ps1', 'scripts/sync-release.ps1']) copyInput(d, p)
  if (mode === 'full-stub') {
    // Target production receives the original argv; the bridge permits these two files only.
    writeFileSync(join(d, 'tools', 'verify-self.mjs'), 'console.log("[fixture-stub] meta (not run)")\n')
    writeFileSync(join(d, 'tools', 'verify.mjs'), 'console.log("[fixture-stub] timing (not run)")\n')
  } else if (mode === 'truncated') {
    const main = join(d, 'tools', 'verify.mjs')
    writeFileSync(main, readFileSync(main).subarray(0, 50000))
  } else if (mode === 'smoke') {
    for (const p of smokeInputs) copyInput(d, p)
    for (const p of readdirSync(join(ROOT, 'lib')).filter((n) => n.endsWith('.mjs')).sort()) copyInput(d, 'lib/' + p)
  }
  return d
}

// Only fake registry metadata and fake pack summaries are ever available. Real Node can only
// run the exact stub/smoke entry and argv for this phase. Git/other npm calls fail closed.
const bridge = [
  "const fs = require('node:fs'); const cp = require('node:child_process'); const path = require('node:path');",
  "const [kind, ...args] = process.argv.slice(2); const e = process.env;",
  "const log = (event) => fs.appendFileSync(e.BW_GATE_TRACE, event + '\\n');",
  "const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);",
  "if (kind === 'npm' && e.BW_GATE_VERSIONS && same(args, ['view', e.BW_GATE_NAME, 'versions', '--json'])) {",
  "  log('npm:view:fake'); console.log(e.BW_GATE_VERSIONS); process.exit(0);",
  "}",
  "if (kind === 'npm' && e.BW_GATE_PACK === '1' && same(args, ['pack', '--dry-run'])) {",
  "  log('npm:pack-dry-run:fake'); console.log('package size: 1 kB\\ntotal files: 4'); process.exit(0);",
  "}",
  "if (kind === 'node' && args.length) {",
  "  const [script, ...tail] = args; const cfg = JSON.parse(e.BW_GATE_NODE);",
  "  const entry = cfg.find((item) => item.file.toLowerCase() === path.resolve(script).toLowerCase() && same(item.args, tail));",
  "  if (entry) {",
  "    log('node:' + entry.label);",
  "    const p = cp.spawnSync(process.execPath, [entry.file, ...tail], { stdio: 'inherit', timeout: 8000, windowsHide: true });",
  "    process.exit(p.status ?? 125);",
  "  }",
  "}",
  "log('blocked:' + kind); console.error('[fixture] external call blocked'); process.exit(125);",
].join('\n') + '\n'

const launchText = [
  'param([string]$Script, [string]$Source, [string]$Release, [string]$Version, [string]$Mode)',
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  // A native cmd /c in the real scripts must not run a caller's registry AutoRun command.
  'foreach ($hive in @("HKCU:", "HKLM:")) {',
  '  $key = "$hive\\Software\\Microsoft\\Command Processor"',
  '  if ((Test-Path -LiteralPath $key) -and ((Get-Item -LiteralPath $key).GetValueNames() -contains "AutoRun")) {',
  '    throw "Fixture blocked: cmd AutoRun present"',
  '  }',
  '  if ((Test-Path -LiteralPath $key) -and ((Get-Item -LiteralPath $key).GetValue("DelayedExpansion", 0) -ne 0)) {',
  '    throw "Fixture blocked: cmd delayed expansion enabled"',
  '  }',
  '}',
  'foreach ($tool in @("npm", "node", "git")) {',
  '  $resolved = @(& (Join-Path $env:SystemRoot "System32\\where.exe") $tool)',
  '  if ($LASTEXITCODE -ne 0 -or $resolved.Count -ne 1 -or $resolved[0] -ne (Join-Path $env:BW_GATE_BIN "$tool.cmd")) {',
  '    throw "Fixture blocked: unexpected $tool resolution"',
  '  }',
  '}',
  'if ((Get-Command powershell.exe).Source -ne $env:BW_GATE_PS) { throw "Fixture blocked: unexpected PS5.1 resolution" }',
  'if ((Get-Command cmd.exe).Source -ne $env:ComSpec) { throw "Fixture blocked: unexpected cmd resolution" }',
  'if (-not (Get-Command Get-FileHash -ErrorAction SilentlyContinue)) { throw "Fixture blocked: Get-FileHash unavailable" }',
  'Write-Output "FIXTURE_PREFLIGHT_OK"',
  '$pass = @{ Source = $Source; Release = $Release; Version = $Version }',
  'if ($Mode -ne "sync") {',
  '  $pass.SkipPublish = $true; $pass.SkipGit = $true; $pass.ReleaseApiBase = "http://127.0.0.1:1"',
  '  if ($Mode -eq "dry") { $pass.DryRun = $true }',
  '}',
  '$global:LASTEXITCODE = 0',
  '& $Script @pass',
  'exit $LASTEXITCODE',
].join('\n') + '\n'

function setup() {
  const temp = realpathSync.native(tmpdir())
  base = mkdtempSync(join(temp, 'c486gate-'))
  assert(safeCmdPath(base) && safeCmdPath(process.execPath), 'unsafe command path for fixture')
  assert(/^[a-z]:\\/i.test(base) && dirname(realpathSync.native(base)) === temp, 'fixture root is not a local temp child')
  const bin = mkdir(join(base, 'bin'))
  const psScript = join(base, 'launch.ps1')
  const bridgeScript = join(base, 'bridge.cjs')
  writeFileSync(bridgeScript, bridge)
  writeFileSync(psScript, launchText)
  for (const name of ['npm', 'node', 'git', 'gh', 'curl']) {
    writeFileSync(join(bin, name + '.cmd'),
      '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"' + process.execPath + '" "' + bridgeScript + '" ' + name + ' %*\r\nexit /b %errorlevel%\r\n', 'utf8')
  }
  // Allowlist (not a merge): no caller PATH, Node preloads, real npm/Git config, tokens or proxies.
  const { systemRoot, system32, exe } = ps51Host()
  const profile = mkdir(join(base, 'profile'))
  const tmp = mkdir(join(base, 'tmp'))
  const env = {
    SystemRoot: systemRoot, WINDIR: systemRoot, ComSpec: join(system32, 'cmd.exe'),
    PATH: [bin, system32, dirname(exe)].join(';'), PATHEXT: '.COM;.EXE;.BAT;.CMD',
    NoDefaultCurrentDirectoryInExePath: '1', TEMP: tmp, TMP: tmp, USERPROFILE: profile, HOME: profile,
    APPDATA: profile, LOCALAPPDATA: profile, USERNAME: 'bw-fixture-user', USER: 'bw-fixture-user',
    BW_GATE_BIN: bin, BW_GATE_PS: exe, BW_GATE_NAME: NAME,
  }
  return { psScript, env }
}

function play({ psScript, env }, label, src, rel, mode, version, options = {}) {
  const exec = join(src, 'scripts', mode === 'sync' ? 'sync-release.ps1' : 'release.ps1')
  for (const p of [src, rel, exec, psScript]) assert(inside(p) && !lstatSync(p).isSymbolicLink(), 'launch target outside fixture')
  assert(src !== rel && dirname(src) === base && dirname(rel) === base, 'isolation root split invalid')
  assert(![src, rel].some((d) => existsSync(join(d, '.git')) || existsSync(join(d, '.leak-ids'))),
    'repository metadata or local identity unexpectedly present')
  const trace = join(base, label + '.trace')
  const nodes = (options.nodes ?? []).map(([file, args, nodeLabel]) => ({
    file: join(src, 'tools', file), args, label: nodeLabel,
  }))
  const r = spawnPs51(['-ExecutionPolicy', 'Bypass', '-File', psScript, '-Script', exec,
    '-Source', src, '-Release', rel, '-Version', version, '-Mode', mode], {
    cwd: base, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024,
    env: { ...env, BW_GATE_TRACE: trace, BW_GATE_NODE: JSON.stringify(nodes),
      BW_GATE_VERSIONS: options.versions ? JSON.stringify(options.versions) : '',
      BW_GATE_PACK: options.pack ? '1' : '0' },
  })
  const stdout = r.stdout || ''
  const stderr = (r.stderr || '') + (r.error ? '\n' + r.error.message : '')
  const events = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split(/\r?\n/) : []
  const scopeMatched = stdout.includes('源=' + src) && stdout.includes('发布树=' + rel)
  const preflight = stdout.includes('FIXTURE_PREFLIGHT_OK')
  return { rc: r.status, signal: r.signal, stdout, stderr, events, scopeMatched, preflight,
    healthy: preflight && scopeMatched && !r.error && !r.signal && !events.some((e) => e.startsWith('blocked:')) }
}

try {
  const argv = process.argv.slice(2)
  assert(!argv.length || same(argv, ['--pre-sync-missing-manual']), 'unexpected fixture arguments')
  const ctx = setup()
  const srcA = makeDev('srcA'), srcB = makeDev('srcB', 'full-stub'), srcC = makeDev('srcC', 'truncated')
  const srcD = makeDev('srcD', 'scan-only')
  const relA = mkdir(join(base, 'relA')), relB = mkdir(join(base, 'relB'))
  const relC = mkdir(join(base, 'relC')), relD = mkdir(join(base, 'relD'))
  const smoke = ['verify-self.mjs', ['--smoke'], 'meta-smoke']
  const nodeStubs = [['verify-self.mjs', [], 'meta-stub'], ['verify.mjs', ['--only', 'C313', 'C314', 'C316'], 'timing-stub']]
  const target = (p) => join(p, 'package.json')

  // C486: unlisted version -> change synthetic package only -> true missing maintained file failure.
  {
    const before = readJson(target(srcB)).version
    const relBefore = snapshot(relC)
    const r = play(ctx, 'c486', srcB, relC, 'write', NEW, { versions: [OLD], nodes: nodeStubs })
    const after = readJson(target(srcB)).version
    const expectedMissing = /\[FAIL\] 发布树缺 auto-trigger\.js/.test(r.stdout)
      && /\[FAIL\] sync-release\.ps1 失败（rc=1）/.test(r.stdout)
    R.c486 = { ...stage(r, 18), before, after, wroteVersion: after === NEW,
      sawMeta: /\[meta\] 源版本 -> 0\.4\.17（已读回复核）/.test(r.stdout),
      sawNotPublished: /\[ok\] 版本 0\.4\.17 未发布过/.test(r.stdout),
      expectedMissing, scopeMatched: r.scopeMatched, preflight: r.preflight,
      releaseUnchanged: same(relBefore, snapshot(relC)), isolated: r.healthy && same(r.events, [
        'node:meta-stub', 'node:timing-stub', 'npm:view:fake',
      ]) }
  }

  // C487 / C488 gate 4: manual files missing; true sync fails before any target file or directory write.
  {
    const before = snapshot(relD)
    const rootMtime = lstatSync(relD).mtimeMs
    const r = play(ctx, 'c487', srcD, relD, 'sync', NEW)
    const after = snapshot(relD)
    const rootUnchanged = rootMtime === lstatSync(relD).mtimeMs
    const reachedWritePhase = /^\[(?:copy(?:-repo)?|stale|meta)\]/m.test(r.stdout)
    R.c487 = { ...stage(r), beforeCount: before.length, afterCount: after.length,
      rootUnchanged, reachedWritePhase,
      zeroWrite: before.length === 0 && same(before, after) && rootUnchanged && !reachedWritePhase,
      sawFail: /\[FAIL\] 发布树缺 auto-trigger\.js/.test(r.stdout),
      scopeMatched: r.scopeMatched, preflight: r.preflight, isolated: r.healthy && r.events.length === 0 }
  }

  {
    const before = sha(target(srcA))
    const r = play(ctx, 'gate1', srcA, relA, 'dry', NEW, { versions: [OLD, NEW], nodes: [smoke] })
    R.gate1 = { ...stage(r), saw: /\[FAIL\] 版本 0\.4\.17 已经在 npm 上发布过了/.test(r.stdout),
      unchanged: before === sha(target(srcA)) && snapshot(relA).length === 0,
      scopeMatched: r.scopeMatched, preflight: r.preflight,
      isolated: r.healthy && same(r.events, ['node:meta-smoke', 'npm:view:fake']) }
  }

  {
    const manual = argv.length ? ['README.md'] : ['auto-trigger.js', 'README.md']
    for (const f of manual) copyFileSync(join(srcA, f), join(relB, f))
    const pre = play(ctx, 'pre-sync', srcA, relB, 'sync', OLD, { pack: true })
    const prep = { ...stage(pre), scopeMatched: pre.scopeMatched, preflight: pre.preflight }
    const synchronized = pre.healthy && pre.rc === 0 && same(pre.events, ['npm:pack-dry-run:fake'])
      && existsSync(join(relB, 'index.js')) && existsSync(target(relB))
      && sha(join(srcA, 'index.js')) === sha(join(relB, 'index.js')) && readJson(target(relB)).version === OLD
    // Do not read/mutate a missing target or hide why pre-sync failed. Gate 3 is independent.
    if (!synchronized) {
      R.gate2 = { rc: null, preRc: pre.rc, pre: prep, stoppedAt: 'pre-sync', sawDrift: false, sawFail: false }
    } else {
      const index = join(relB, 'index.js')
      appendFileSync(index, '\n// fixture drift\n')
      const mutated = sha(index) !== sha(join(srcA, 'index.js'))
      const before = snapshot(relB)
      const r = play(ctx, 'gate2', srcA, relB, 'dry', OLD, { versions: [], nodes: [smoke] })
      R.gate2 = { ...stage(r), preRc: pre.rc, pre: prep, synchronized, mutated,
        sawDrift: /发布树与 dev 不一致/.test(r.stdout) && /index\.js\s+md5 dev=[0-9a-f]{8} rel=[0-9a-f]{8}/.test(r.stdout),
        sawFail: /\[FAIL\] DryRun：闸门不放行/.test(r.stdout),
        driftRetained: same(before, snapshot(relB)),
        scopeMatched: r.scopeMatched, preflight: r.preflight,
        isolated: r.healthy && same(r.events, ['node:meta-smoke', 'npm:view:fake']) }
    }
  }
  {
    const r = play(ctx, 'gate3', srcC, relA, 'dry', NEW, { versions: [OLD], nodes: [smoke] })
    R.gate3 = { ...stage(r), saw: /疑似被截断/.test(r.stdout) && /\[FAIL\] 元判据闸未过/.test(r.stdout),
      scopeMatched: r.scopeMatched, preflight: r.preflight,
      isolated: r.healthy && same(r.events, ['node:meta-smoke']) }
  }

  // Keep independent safety/result predicates here so a parser of GATE_JSON cannot count an
  // unexpected stage, linked target, or stub execution order as a passing gate.
  R.ok = R.c486.rc === 2 && R.c486.before === OLD && R.c486.wroteVersion && R.c486.sawMeta
    && R.c486.sawNotPublished && R.c486.expectedMissing && R.c486.releaseUnchanged && R.c486.isolated
    && R.c487.rc === 1 && R.c487.sawFail && R.c487.zeroWrite && R.c487.isolated
    && R.gate1.rc === 2 && R.gate1.saw && R.gate1.unchanged && R.gate1.isolated
    && R.gate2.rc === 2 && R.gate2.preRc === 0 && R.gate2.mutated && R.gate2.sawDrift && R.gate2.sawFail
    && R.gate2.driftRetained && R.gate2.isolated && R.gate3.rc === 2 && R.gate3.saw && R.gate3.isolated
} catch (e) {
  R.fatal = redact(e.message)
  R.ok = false
} finally {
  if (base) {
    try {
      const resolved = realpathSync.native(base)
      if (resolved !== base || dirname(resolved) !== realpathSync.native(tmpdir()) || !basename(resolved).startsWith('c486gate-')) {
        throw new Error('fixture cleanup target no longer matches its resolved root')
      }
      rmSync(resolved, { recursive: true, force: true })
    } catch (e) { R.cleanup = redact(e.message); R.ok = false }
  }
}
process.stdout.write('GATE_JSON=' + JSON.stringify(R) + '\n')
if (!R.ok) process.exitCode = 1
