import assert from 'node:assert/strict'
// C548（E04-02 二次返修）：默认输出目录下 OCR 产物 P1/P2 并存不覆盖——真 CLI 取证。
//   与 C547（VM 抠 printText）互补：这里起真 `node tools/look.mjs ocr --p N` 子进程，
//   printText / cmdOcr / textOutPath / textJsonPayload 全是产品真代码，只在测试侧用
//   module loader 拦 lib/exec.mjs 的 runSpawn/runExecFileSync，让 ffmpeg/OCR 进程受控返回，
//   其余（B站接口、缓存、配置）都用临时目录里的真实现 + 产品自带 bili-mock-preload。
//   BV 号固定 BV+10 字符，与 c548-mock-server.mjs 的 VIEW.bvid 一致。
//   目的：C547 的 textOut 为空串，走不到「配了 defaultOut 时 cmdOcr 的文件名」分支——
//   本判据专打那条分支：旧写法 `${bv}-ocr.txt` 会让 P2 覆盖 P1。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Worker } from 'node:worker_threads'

const HERE = dirname(fileURLToPath(import.meta.url))
const TREE = join(HERE, '..', '..')
const LOOK = process.env.BW_D1_PARENT_LOOK || join(TREE, 'tools', 'look.mjs')
const PRELOAD = pathToFileURL(join(TREE, 'tools', 'fixtures', 'bili-mock-preload.mjs')).href
const HOOK = pathToFileURL(join(TREE, 'tools', 'fixtures', 'd1-ocr-output-hook.mjs')).href
const WORKER = new URL('./c548-mock-server.mjs', import.meta.url)

const tmp = mkdtempSync(join(tmpdir(), 'c548-'))
const home = join(tmp, 'home')
const deps = join(tmp, 'deps')
const cache = join(tmp, 'cache')
const outDir = join(tmp, 'out')
for (const d of [home, deps, cache, outDir]) mkdirSync(d, { recursive: true })
// 配 defaultOut：走 lib/default-out.mjs 的 dir 分支（不是 --out，也不是 cacheDir/sheets）
writeFileSync(join(deps, 'deps-config.json'), JSON.stringify({ defaultOut: outDir }) + '\n', 'utf8')
// ocrReady() 用 existsSync 查 OCR_PY / OCR_SCRIPT，exec-hook 拦不到——造一个空壳
// python.exe 让存在性检查通过；进程本身被 exec-hook 的 runSpawn 拦掉，不会真执行。
const fakePy = join(deps, '.venv-ocr', 'Scripts', 'python.exe')
mkdirSync(dirname(fakePy), { recursive: true })
writeFileSync(fakePy, '')

const worker = new Worker(WORKER)
const { port, bv } = await new Promise((resolve, reject) => {
  worker.once('message', resolve)
  worker.once('error', reject)
})

function run(p, extra = [], blank = false, mode='normal', command='ocr', target=bv) {
  const env = { ...process.env }
  for (const k of ['BILI_WATCH_CACHE', 'BILI_WATCH_PROJ', 'BILI_WATCH_DEPS', 'DSH_HOME', 'BILI_WATCH_FFMPEG', 'BILI_WATCH_OUT']) delete env[k]
  Object.assign(env, {
    BW_MOCK_PORT: String(port), DSH_HOME: home, BW_D1_BLANK: blank?'1':'0', BW_D1_MODE:mode,
    BILI_WATCH_DEPS: deps, BILI_WATCH_CACHE: cache,
  })
  const args = [command,target,...(p==null?[]:['--p',String(p)]),...extra]
  const r = spawnSync(process.execPath, ['--import', PRELOAD, '--import', HOOK, LOOK, ...args], {
    cwd: dirname(dirname(LOOK)), env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  })
  return { args: args.join(' '), status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

function snapshot() {
  const files = {}
  for (const f of readdirSync(outDir).sort()) {
    const full = join(outDir, f)
    if (statSync(full).isFile()) files[f] = readFileSync(full, 'utf8')
  }
  return files
}


const result={entry:LOOK,bv}
try{
 const explicit=join(tmp,'中文 空格','指定稿.txt')
 mkdirSync(dirname(explicit),{recursive:true})
 writeFileSync(explicit,'USER-OLD')
 result.blank=run(2,['--out',explicit],true)
 result.blankFile=readFileSync(explicit,'utf8')
 result.blankSidecar=existsSync(explicit.replace(/\.txt$/,'.json'))
 result.success=run(2,['--out',explicit])
 result.successFile=readFileSync(explicit,'utf8')
 result.inline=run(2,['--format','json'])
 try{result.inlineParsed=JSON.parse(result.inline.stdout)}catch{}
 result.firstDefault=run(1)
 const defaultFile=join(outDir,bv+'-ocr.txt')
 writeFileSync(defaultFile,'USER-EDITED')
 result.divert=run(1)
 result.editedFile=readFileSync(defaultFile,'utf8')
 result.defaultFiles=snapshot()
 const denied=join(tmp,'拒写','missing.txt')
 writeFileSync(dirname(denied),'NOT-DIRECTORY')
 result.denied=run(1,['--out',denied])
 result.deniedParent=readFileSync(dirname(denied),'utf8')
 result.deniedFile=existsSync(denied)
 const structured=join(tmp,'中文 空格','结构化.json')
 result.structured=run(2,['--format','json','--out',structured])
 result.structuredBytes=readFileSync(structured,'utf8')
 assert.equal(result.structured.status,0)
 assert.equal(result.structured.stdout,result.structuredBytes)
 assert.equal(JSON.parse(result.structured.stdout).video.p,2)
 const linked='https://www.bilibili.com/video/'+bv+'?p=2'
 result.urlPage=run(null,['--format','json'],false,'normal','ocr',linked)
 result.explicitPage=run(1,['--format','json'],false,'normal','ocr',linked)
 assert.equal(JSON.parse(result.urlPage.stdout).video.p,2)
 assert.equal(JSON.parse(result.explicitPage.stdout).video.p,1)
 result.matrix={}
 for(const mode of ['crash','unknown','failed','partial','blank']){
   for(const command of ['ocr','frames']){
     const r=run(2,['--format','json',...(command==='frames'?['--ocr']:[])],mode==='blank',mode,command)
     result.matrix[command+'-'+mode]=r
     const j=JSON.parse(r.stdout)
     const expectedFailure=mode==='crash'||(command==='ocr'&&['unknown','failed'].includes(mode))
     assert.equal(r.status,expectedFailure?1:0,command+' '+mode)
     assert.equal(j.ok,!expectedFailure,command+' '+mode)
     if(mode==='partial')assert.match(r.stderr,/部分失败/)
     if(mode==='blank')assert.equal(command==='ocr'?j.text:j.ocr,'')
   }
 }
 if(process.env.BW_D1_CANDIDATE==='1'){
   result.disconnected=run(2,['--format','json'],false,'disconnect')
   assert.equal(result.disconnected.status,1)
   assert.equal(JSON.parse(result.disconnected.stdout).ok,false)
   assert.match(result.disconnected.stderr,/D OCR domain disconnected/)
 }
 result.recovered=run(2,['--format','json'])
 assert.equal(result.recovered.status,0)
 assert.match(JSON.parse(result.recovered.stdout).text,/BBB/)
 console.log(JSON.stringify(result))
}catch(e){console.log(JSON.stringify(result));throw e}finally{await worker.terminate()}
