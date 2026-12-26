// node tools/fixtures/host-export-probe.mjs [仓根] [old]；每例在独立进程、新工作目录及缓存中运行。
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { withHost, root } from './host-entry-probe.mjs'
const self = fileURLToPath(import.meta.url)
const repo = path.resolve(process.argv[2] || root), old = process.argv[3] === 'old'
const cues = [{ from:0,to:1.25,content:'合成字幕甲' },{ from:1.25,to:3,content:'独立字幕乙' }]
const BV = 'BV1mock00001'
if (process.argv[4]) {
  const entry = process.argv[4], name = process.argv[5]
  await withHost(async ({ call, tmp, work }) => {
    const { startMockBili } = await import(pathToFileURL(path.join(repo,'tools/fixtures/bili-mock.mjs')))
    const mock = await startMockBili({ subtitleRawCues:cues })
    try {
      const fence = path.join(tmp,'local-only.mjs')
      fs.writeFileSync(fence, "const original=globalThis.fetch;globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url??i);if(u.hostname!=='127.0.0.1'||u.port!==process.env.BW_MOCK_PORT)throw Error('not local mock');return original(i,o)}")
      process.env.BW_MOCK_PORT = String(mock.port)
      process.env.NODE_OPTIONS = ['--import',pathToFileURL(fence).href,'--import',pathToFileURL(path.join(repo,'tools/fixtures/bili-mock-preload.mjs')).href].join(' ')
      assert.deepEqual(fs.readdirSync(work), [])
      const input = entry==='tool'?{command:'sub',bv:BV,format:'json',out:name}:'sub '+BV+' --format json --out='+name
      const { result, calls } = await call(entry,input)
      const files=fs.readdirSync(work), hits=mock.hits()
      const ok = entry==='tool'?result.ok:result.kind==='success'
      const log={entry,name,work:path.basename(tmp)+'/work',files,calls,hits:hits.map(h=>h.host+h.path),ok}
      assert(hits.every(h=>!h.cookie || !/(sessdata|bili_jct)/i.test(h.cookie)), 'no actual login')
      if(name.startsWith('..')) {
        assert.equal(ok,false);assert.match(result.text,/相对路径/);assert.equal(calls.length,0)
        assert.deepEqual(files,[]);assert(!fs.existsSync(path.resolve(work,name)));assert.equal(hits.length,0)
      } else if(old && entry==='tool' && name.startsWith('--')) {
        assert.equal(ok,false);assert.match(result.text,/--out/);assert.equal(calls.length,1);assert.equal(calls[0].code,2);assert.deepEqual(files,[])
      } else {
        assert.equal(ok,true,result.text);assert.match(result.text,/写入/);assert(result.text.includes(name))
        assert.equal(calls.length,1);assert.equal(calls[0].code,0);assert.deepEqual(files,[name])
        assert(hits.some(h=>h.host==='subtitle.json' && h.path==='/'),JSON.stringify(log.hits))
        const bytes=fs.readFileSync(path.join(work,name)), j=JSON.parse(bytes)
        assert.equal(j.lan,'zh');assert.equal(j.timeline.source,'official-subtitle');assert.deepEqual(j.cues,cues)
        log.bytes=bytes.length;log.sha256=createHash('sha256').update(bytes).digest('hex');log.payload=j
      }
      console.log(JSON.stringify(log))
    } finally { await mock.close() }
  },{repo,runCli:true})
} else {
  const rows=[]
  for(const name of ['--notes.json','notes.json','../blocked.json']) for(const entry of ['slash','tool']){
    const r=spawnSync(process.execPath,[self,repo,old?'old':'fixed',entry,name],{encoding:'utf8',timeout:30000,windowsHide:true})
    assert.equal(r.status,0,name+' '+entry+': '+r.stderr+' '+r.stdout)
    rows.push(JSON.parse(r.stdout.trim().split('\n').at(-1)))
  }
  const hashes=rows.filter(r=>r.ok).map(r=>r.sha256)
  assert.equal(hashes.length,old?3:4);assert.equal(new Set(hashes).size,1)
  console.log(JSON.stringify(rows,null,2))
}
