// Standalone real CLI checks. Does not run the original linked gate items.
// Run from a disposable source tree: BILI_WATCH_FFMPEG=<existing binary> node tools/fixtures/text-frame-identity-probe.mjs <mode>
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import cp from 'node:child_process'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { SPECIAL_ROOT_NAME } from '../../lib/special-root.mjs'
import { NEXT_STEP_PREFIX } from '../../lib/consts.mjs'
import { startMockBili } from './bili-mock.mjs'

const bv = 'BV1mock00001'
const sha = data => createHash('sha256').update(data).digest('hex')
const root = fileURLToPath(new URL('../../', import.meta.url))
const mode = process.argv[2] || ''
const modes = ['legacy', 'bad-plain', 'c427-business', 'batch-order', 'no-tool', 'bad-ocr', 'cid-switch', 'explicit-switch', 'member-swap']
const save = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8')
const entry = join(root, 'tools', 'look.mjs')

if (process.env.BW_FRAME_ID_PRELOAD === '1') {
  const port = Number(process.env.BW_MOCK_PORT)
  assert(Number.isInteger(port) && port > 0)
  const loopback = 'http://127.0.0.1:' + port
  const cid = Number(process.env.BW_FRAME_ID_CID || '790')
  const originalFetch = globalThis.fetch
  const trace = event => appendFileSync(process.env.BW_FRAME_ID_TRACE, JSON.stringify(event) + '\n')
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input?.url ?? input)
    if (url.origin !== loopback) throw new Error('fixture blocked non-loopback request')
    if (url.pathname === '/media/fixture.mp4') {
      const src = process.env.BW_FRAME_ID_MEDIA
      const data = src ? readFileSync(src) : Buffer.alloc(0)
      trace({ kind: 'media', bytes: data.length, sha256: src ? sha(data) : null, status: src ? 200 : 503 })
      return src ? new Response(data, { headers: { 'content-type': 'video/mp4' } }) : new Response('fixture media unavailable', { status: 503 })
    }
    const response = await originalFetch(input, { ...init, redirect: 'error' })
    if (url.pathname === '/api.bilibili.com/x/web-interface/view') {
      const view = await response.json()
      view.data.pages.push({ cid, page: 2, duration: 6 })
      return Response.json(view)
    }
    return response
  }
  // Change a genuine readable JPEG AFTER grab has returned its receipt, before
  // text asks for pixels. Never use a broken JPEG as the byte-identity oracle.
  if(process.env.BW_FRAME_ID_SWAP==='1'){
    globalThis.__switchFixtureMember=b=>{
      const p=join(b.dir,b.files[0]),old=readFileSync(p)
      writeFileSync(p,Buffer.concat([old,Buffer.from('fixture different bytes')]))
      trace({kind:'swapped',file:p})
    }
    registerHooks({load(url,ctx,next){
      const res=next(url,ctx)
      if(!url.endsWith('/lib/bv-text.mjs'))return res
      const src=String(res.source),anchor='rf = io.decode(b);'
      assert.equal(src.split(anchor).length,2)
      return {...res,source:src.replace(anchor,'globalThis.__switchFixtureMember(b); '+anchor)}
    }})
  }
  await import('./bili-mock-preload.mjs')
  // Observe native decode invocations, not a fake decoder; forward untouched.
  const execFileSync = cp.execFileSync
  cp.execFileSync = function (...call) {
    const [, args] = call
    if (!args?.includes('rawvideo')) return execFileSync.apply(this, call)
    const file = args[args.indexOf('-i') + 1]
    try {
      const pixels = execFileSync.apply(this, call)
      trace({ kind: 'pixel-decode', file, outcome: 'returned', bytes: Buffer.byteLength(pixels) })
      return pixels
    } catch (error) {
      trace({ kind: 'pixel-decode', file, outcome: 'rejected', status: error.status ?? null })
      throw error
    }
  }
  syncBuiltinESMExports()
} else {
  assert(modes.includes(mode), 'Choose exactly one mode: ' + modes.join(', '))
  const work = mkdtempSync(join(tmpdir(), 'bw-frame-identity-'))
  assert.equal(dirname(work), resolve(tmpdir()))
  const cache = join(work, SPECIAL_ROOT_NAME)
  const deps = join(work, 'empty deps')
  const report = { mode, observations: [] }
  let mock
  try {
    for (const dir of [cache, deps, 'home', 'tmp', 'models'].map(d => join(work, basename(d)))) {
      mkdirSync(dir, { recursive: true })
    }
    save(join(cache, '.bili-watch-root'), { version: 1, createdAt: new Date().toISOString() })
    const ff = process.env.BILI_WATCH_FFMPEG || ''
    const needsFf = mode !== 'no-tool' && mode !== 'legacy'
    if (needsFf) assert(ff, 'BILI_WATCH_FFMPEG must point to existing FFmpeg')
    const proj = mode === 'bad-ocr' ? process.env.BW_FRAME_FIXTURE_OCR_PROJ : deps
    if (mode === 'bad-ocr') assert(proj, 'BW_FRAME_FIXTURE_OCR_PROJ must point to a pre-existing OCR environment root')
    mock = await startMockBili({ subtitleOff: true })

    const run = (name, args, { media = '', cid = 790 } = {}) => {
      mock.clearHits()
      const trace = join(work, name + '.jsonl')
      writeFileSync(trace, '')
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        !/^(?:bili_watch_.+|bw_mock_.+|bw_frame_id_.+|path|pythonhome|pythonpath|hf_home|huggingface_hub_cache|hf_hub_cache|xdg_cache_home)$/i.test(key)))
      const home = join(work, 'home'), temp = join(work, 'tmp'), models = join(work, 'models')
      Object.assign(env, {
        HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, DSH_HOME: home,
        TMP: temp, TEMP: temp, TMPDIR: temp, XDG_CACHE_HOME: models, HF_HOME: models, HF_HUB_OFFLINE: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        BILI_WATCH_CACHE: cache, BILI_WATCH_DEPS: deps, BILI_WATCH_PROJ: proj,
        BILI_WATCH_FFMPEG: needsFf ? ff : '',
        PATH: needsFf && ff === 'ffmpeg' ? process.env.PATH : deps,
        BW_MOCK_PORT: String(mock.port), BW_FRAME_ID_PRELOAD: '1', BW_FRAME_ID_CID: String(cid),
        BW_FRAME_ID_SWAP: mode==="member-swap"&&name==="changed-after-grab"?"1":"0", BW_FRAME_ID_TRACE: trace, BW_FRAME_ID_MEDIA: media,
      })
      const started = performance.now()
      const r = spawnSync(process.execPath, ['--import', import.meta.url, entry, ...args], {
        cwd: root, env, encoding: 'utf8', timeout: 45000, windowsHide: true,
      })
      const hits = mock.hits()
      const events = readFileSync(trace, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
      const record = {
        name, args, status: r.status, ms: Math.round(performance.now() - started),
        stdout: r.stdout, stderr: r.stderr, error: r.error?.message,
        api: hits.map(({ path, query }) => ({ path, query })),
        cid: hits.filter(h => h.path === '/x/player/playurl').map(h => new URLSearchParams(h.query).get('cid')),
        media: events.filter(e => e.kind === 'media'), decodes: events.filter(e => e.kind === 'pixel-decode'),
      }
      report.observations.push(record)
      assert.equal(r.error, undefined, name + ': unexpected launch failure')
      return record
    }
    const raw = (name, args, fixture) => run(name, ['text', bv, '--fast', ...args], fixture)
    const textArgs = (p, step) => ['--p', String(p), '--step', String(step)]
    const formatted = (name, p, step) => raw(name, [...textArgs(p, step), '--format', 'json'])
    const plain = (name, p, step) => raw(name, [...textArgs(p, step), '--quiet'])
    const batch = (p, step) => join(cache, bv, 'frames', 'p' + p, step + 's')
    const file = n => bv + '-' + ('' + n).padStart(2, '0') + '.jpg'
    const recover = (p, step, fresh = false) => 'node tools/look.mjs frames ' + bv + ' --p ' + p + ' --step ' + step + (fresh ? ' --fresh' : '')
    const readImg = (p, step, n = 1) => 'read_image ' + join(batch(p, step), file(n))
    const seed = (p, step, bytes, { identity = true, cid = p === 1 ? 789 : 790 } = {}) => {
      const dir = batch(p, step)
      mkdirSync(dir, { recursive: true })
      const files = bytes.map((_, i) => file(i + 1))
      for (const [i, data] of bytes.entries()) writeFileSync(join(dir, files[i]), data)
      const proved = identity ? { cid, sourceHash: sha('synthetic signed source ' + cid), frameHashes: bytes.map(sha) } : {}
      save(join(dir, 'manifest.json'), {
        ok: true, bv, p, step, scene: false, sceneTh: null,
        frames: files.length, files, times: null, at: new Date().toISOString(), ...proved,
      })
      return dir
    }
    const failJson = r => {
      assert.equal(r.status, 1)
      const j = JSON.parse(r.stdout)
      assert.equal(j.ok, false)
      assert.notEqual(j.source, 'ocr')
      assert.equal(j.reason, 'no-subtitle-no-asr-no-ocr')
      assert.equal(j.text, null)
      return j
    }
    const guidance = r => {
      assert.equal(r.status, 1)
      const notePrefix = '[bili-watch] 指引：'
      const lines = r.stderr.split(/\r?\n/)
      const next = lines.filter(l => l.startsWith(NEXT_STEP_PREFIX)), notes = lines.filter(l => l.startsWith(notePrefix))
      assert.equal(next.length, 1)
      assert.equal(notes.length, 1)
      assert(lines.indexOf(next[0]) < lines.indexOf(notes[0]))
      assert(!r.stdout.includes(NEXT_STEP_PREFIX) && !r.stdout.includes(notePrefix))
      return { next: next[0].slice(NEXT_STEP_PREFIX.length), note: notes[0] }
    }
    const noMedia = r => {
      assert.deepEqual(r.cid, [])
      assert.deepEqual(r.media, [])
    }
    const ffRun = (name, args) => {
      const started = performance.now()
      const r = spawnSync(ff, ['-nostdin', '-v', 'error', ...args], {
        cwd: work, encoding: 'utf8', timeout: 15000, windowsHide: true,
      })
      report.observations.push({ name, status: r.status, stdout: r.stdout, stderr: r.stderr, ms: Math.round(performance.now() - started) })
      assert.equal(r.status, 0, name + ': ' + r.stderr)
    }
    const makeMedia = color => {
      const path = join(work, color + '.mp4')
      ffRun('synthesize-' + color, ['-y', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=64x48:r=4:d=6', '-c:v', 'mpeg4', path])
      return path
    }
    const bad = Buffer.from('not JPEG data\n', 'utf8')
    if (mode === 'legacy') {
      const dir = seed(2, 2, [bad, bad], { identity: false })
      const r = formatted('legacy-no-identity', 2, 2)
      const j = failJson(r)
      assert.equal(j.nextStep, recover(2, 2))
      assert.match(j.note, /本次未生成可读帧/)
      assert.doesNotMatch(j.note, /试遍都解不开|确认可打开/)
      assert.deepEqual(r.decodes, [])
      noMedia(r)
      assert.equal(sha(readFileSync(join(dir, file(1)))), sha(bad))
    } else if (mode === 'bad-plain') {
      seed(2, 2, [bad, bad])
      const r = plain('two-signed-bad', 2, 2)
      const out = guidance(r)
      assert.equal(out.next, recover(2, 2, true))
      assert.match(out.note, /2 张缓存帧.*试遍都解不开/)
      assert.doesNotMatch(out.note, /确认可打开/)
      assert.equal(r.stdout, '')
      noMedia(r)
      assert.deepEqual(r.decodes.map(e => [basename(e.file), e.outcome]), [[file(1), 'rejected'], [file(2), 'rejected']])
    } else if (mode === 'no-tool') {
      seed(1, 5, [bad, bad, bad])
      const r = formatted('three-signed-no-ffmpeg', 1, 5)
      const j = failJson(r)
      assert.match(j.note, /已有 3 张缓存帧.*缺 ffmpeg.*尚未解码验证/)
      assert.equal(j.nextStep, 'node scripts/fetch-deps.mjs ffmpeg')
      assert.doesNotMatch(j.note, /read_image/)
      assert.deepEqual(r.decodes, [])
      noMedia(r)
    } else if (mode === 'bad-ocr') {
      seed(1, 5, [Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0)])
      const r = formatted('three-signed-ocr-bad', 1, 5)
      const j = failJson(r)
      assert.match(j.note, /这批图片 OCR 识别未拿到文字.*3 张图片试遍都解不开/)
      assert.equal(j.nextStep, recover(1, 5, true))
      assert.deepEqual(r.decodes.map(e => [basename(e.file), e.outcome]), [1, 2, 3].map(n => [file(n), 'rejected']))
      noMedia(r)
    } else if (mode === 'batch-order') {
      const media = makeMedia('blue')
      const good = join(work, 'first.jpg')
      ffRun('synthesize-one-jpeg', ['-y', '-i', media, '-frames:v', '1', '-threads:v', '1', good])
      const jpg = readFileSync(good)
      seed(2, 2, [bad, jpg])
      seed(2, 3, [jpg, jpg, jpg])
      const consistent = plain('smaller-matching-batch', 2, 2)
      const a = guidance(consistent)
      assert.equal(a.next, readImg(2, 2, 2))
      assert.match(a.note, /已有 2 张缓存帧.*已用 ffmpeg 解出像素/)
      assert.deepEqual(consistent.decodes.map(e => [basename(e.file), e.outcome]), [[file(1), 'rejected'], [file(2), 'returned']])
      noMedia(consistent)
      const mismatch = formatted('only-mismatched-batches', 2, 4)
      const j = failJson(mismatch)
      assert.equal(j.nextStep, readImg(2, 3))
      assert.match(j.note, /已有 3 张缓存帧.*已用 ffmpeg 解出像素.*step\/scene 与本次请求不一致/)
      noMedia(mismatch)
    } else if (mode === 'member-swap') {
      const media=makeMedia('blue')
      const changed=raw('changed-after-grab',textArgs(2,2),{media})
      assert.equal(guidance(changed).next,readImg(2,2,2))
      assert.deepEqual(changed.decodes.map(e=>[basename(e.file),e.outcome]),[[file(2),'returned']])
      const existing=plain('changed-on-disk',2,2)
      assert.equal(guidance(existing).next,readImg(2,2,2))
      assert.deepEqual(existing.decodes.map(e=>[basename(e.file),e.outcome]),[[file(2),'returned']]);noMedia(existing)
      const victim=join(batch(2,2),file(1)),bytes=readFileSync(victim)
      writeFileSync(victim,bytes.subarray(0,-Buffer.byteLength('fixture different bytes')))
      const restored=plain('restored-proof',2,2)
      assert.equal(guidance(restored).next,readImg(2,2))
      assert(restored.decodes[0]?.bytes>0);noMedia(restored)
    } else if (mode === 'explicit-switch') {
      // B's regression: the same directory can hit old JPGs; changing step can issue
      // the correct playurl while decoding the wrong shared source.mp4.
      const blue = makeMedia('blue'), red = makeMedia('red')
      const frameCall = (name, step, cid, media) => run(name, ['frames', bv, ...textArgs(2, step), '--format', 'json'], { cid, media })
      const getFrames = r => {
        assert.equal(r.status, 0, r.name + ': expected successful frame command')
        const j = JSON.parse(r.stdout)
        assert(j.ok && j.video.p === 2)
        assert.equal(j.fileHashes.length, j.files.length)
        for (const [i, name] of j.files.entries()) assert.equal(j.fileHashes[i], sha(readFileSync(join(j.dir, name))))
        return j
      }
      const old = frameCall('old-p2-cid790', 2, 790, blue)
      const a = getFrames(old)
      assert.deepEqual(old.cid, ['790'])
      assert.equal(old.media[0].sha256, sha(readFileSync(blue)))
      const oldSource = join(dirname(batch(2, 2)), 'source.mp4')
      assert.equal(sha(readFileSync(oldSource)), sha(readFileSync(blue)))
      const same = frameCall('new-p2-cid791-same-step', 2, 791, red)
      const b = getFrames(same)
      assert.deepEqual(same.cid, ['791'])
      assert.equal(same.media.length, 1)
      assert.equal(same.media[0].sha256, sha(readFileSync(red)))
      assert.equal(b.cached, false)
      assert.notDeepEqual(a.fileHashes, b.fileHashes, 'new selected CID falsely reused old JPG bytes')
      const warm = frameCall('new-p2-warm', 2, 791, red)
      assert.deepEqual(getFrames(warm).fileHashes, b.fileHashes)
      assert.equal(JSON.parse(warm.stdout).cached, true)
      noMedia(warm)
      const changed = frameCall('new-p2-different-step', 3, 791, red)
      const c = getFrames(changed)
      // Baseline may issue the selected-CID playurl and then decode old source.
      // Require both a true red-media transfer and a correctly bound receipt.
      assert.deepEqual(changed.cid, ['791'])
      assert.equal(changed.media.length, 1)
      assert.equal(changed.media[0].sha256, sha(readFileSync(red)))
      assert.equal(c.fileHashes[0], b.fileHashes[0], 'new step decoded an unrelated source')
      assert.equal(sha(readFileSync(oldSource)), sha(readFileSync(blue)), 'old shared source was overwritten')
      for (const step of [2, 3]) {
        const m = JSON.parse(readFileSync(join(batch(2, step), 'manifest.json'), 'utf8'))
        assert.equal(m.cid, 791)
        assert.equal(m.sourceHash, sha(readFileSync(red)))
      }
    } else {
      const media = makeMedia('blue')
      const cold = raw('cold-p2', textArgs(2, 2), { media })
      assert.equal(guidance(cold).next, readImg(2, 2))
      assert.match(guidance(cold).note, /已用 ffmpeg 解出像素/)
      assert.match(cold.stdout, /转入抽帧/)
      assert.match(cold.stdout, /帧: 3 张/)
      assert.deepEqual(cold.cid, ['790'])
      assert.equal(cold.media.length, 1)
      assert(cold.decodes[0].bytes > 0)
      if (mode === 'c427-business') {
        const explicit = run('explicit-warm-frames', ['frames', bv, ...textArgs(2, 2), '--format', 'json'])
        const f = JSON.parse(explicit.stdout)
        assert.equal(explicit.status, 0)
        assert(f.ok && f.video.p === 2 && f.dir === batch(2, 2) && f.frames === 3 && f.cached)
        assert(f.prose.some(line => line.startsWith('成本：')))
        noMedia(explicit)
        writeFileSync(join(batch(2, 2), file(1)), bad)
        const warm = plain('warm-bad-first', 2, 2)
        const b = guidance(warm)
        assert.equal(b.next, readImg(2, 2, 2))
        assert.match(b.note, /已用 ffmpeg 解出像素/)
        assert.equal(warm.stdout, '')
        assert.doesNotMatch(warm.stderr, /转入抽帧/)
        noMedia(warm)
        const changeStep = plain('change-step-same-cid', 2, 3)
        assert.equal(guidance(changeStep).next, readImg(2, 3))
        assert.equal(changeStep.stdout, '')
        assert(existsSync(join(batch(2, 3), file(1))))
        noMedia(changeStep)
      } else {
        const previous = readFileSync(join(batch(2, 2), file(1)))
        const oldSource = join(dirname(batch(2, 2)), 'source.mp4')
        assert.equal(sha(readFileSync(oldSource)), sha(readFileSync(media)))
        const red = makeMedia('red')
        const switched = raw('new-cid-step3', [...textArgs(2, 3), '--quiet'], { cid: 791, media: red })
        assert.equal(guidance(switched).next, readImg(2, 3))
        assert.deepEqual(switched.cid, ['791'])
        assert.equal(switched.media.length, 1)
        assert.equal(switched.media[0].sha256, sha(readFileSync(red)))
        assert.notEqual(sha(readFileSync(join(batch(2, 3), file(1)))), sha(previous))
        assert.equal(sha(readFileSync(oldSource)), sha(readFileSync(media)))
        assert.equal(sha(readFileSync(join(batch(2, 2), file(1)))), sha(previous))
        const manifest = JSON.parse(readFileSync(join(batch(2, 3), 'manifest.json'), 'utf8'))
        assert.equal(manifest.cid, 791)
        assert.equal(manifest.sourceHash, sha(readFileSync(red)))
      }
    }
    report.ok = true
  } catch (error) {
    report.ok = false
    report.error = String(error.stack || error)
    process.exitCode = 1
  } finally {
    if (mock) await mock.close()
    console.log(JSON.stringify(report, null, 2))
    rmSync(work, { recursive: true, force: true })
  }
}
