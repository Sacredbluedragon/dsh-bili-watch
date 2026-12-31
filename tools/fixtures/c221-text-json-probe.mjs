// C221/A·B7：printText 三个落盘路径（text / sub / asr）另落 json。
// 三层取证：① 真 lib 纯函数 + 真写盘；② printText 函数体原样切出在 vm 里跑三遍，
// 桩掉写盘收集「散文文件 / 围栏文件 / json 文件 / stdout」；③ 静态守卫。
// 散文不变不是靠夹具自述：vm 里逐字节比对 `${kind}.txt` 与传入全文，并验围栏自校验仍通过。
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixtureDelivery } from './text-delivery-fixture-io.mjs'
import { fencedDisplay } from '../../lib/text-delivery.mjs'
import { textJsonPath, textJsonPayload, writeTextJson, textJsonLine } from '../../lib/text-json.mjs'
// E04-02 二次返修：printText 函数体新增 partSuffix 调用，注入产品真函数。
import { partSuffix } from '../../lib/text-naming.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(root, 'tools', 'look.mjs'), 'utf8')
const BV = 'BV19dJQ6sE9F'
const FULL = '第一行台词\n[01:23] 第二行台词\n末行台词'

// ── ① 真 lib ────────────────────────────────────────────────────────────────
const tmp = mkdtempSync(join(tmpdir(), 'c221-'))
const txtPath = join(tmp, 'text.txt')
writeFileSync(txtPath, FULL, 'utf8')
const plain = textJsonPayload({ bv: BV, kind: 'text', text: FULL })
const withCues = textJsonPayload({ bv: BV, kind: 'sub', text: FULL, cues: [{ sec: 1, content: '一句' }] })
const jp = writeTextJson(txtPath, plain)
let onDisk = null
try { onDisk = JSON.parse(readFileSync(jp, 'utf8')) } catch {}
const lib = {
  pathOk: textJsonPath('/x/y/asr.txt') === '/x/y/asr.json' && jp === textJsonPath(txtPath),
  keys: Object.keys(plain).sort().join(','),
  textOk: plain.text === FULL && plain.chars === FULL.length,
  timelineNull: plain.timeline === null,
  sourceOk: plain.source === 'text' && plain.video === BV,
  cuesOnlyWhenPresent: !('cues' in plain) && withCues.cues.length === 1,
  diskParseOk: !!onDisk,
  diskTextOk: onDisk?.text === FULL && onDisk?.chars === FULL.length,
  diskProseIntact: readFileSync(txtPath, 'utf8') === FULL,
  line: textJsonLine(jp),
}

// ── ② actual generated delivery, all three complete representations ──
const vmOut = {}
for (const kind of ['text','sub','asr']) {
 const {store,printText}=fixtureDelivery()
 let error=''
 try{printText(FULL,{},BV,kind)}catch(e){error=String(e)}
 const txt='<TMP>/vid/'+kind+'.txt', wrapped='<TMP>/vid/'+kind+'.wrapped.txt',json='<TMP>/vid/'+kind+'.json'
 let j=null;try{j=JSON.parse(store.files[json])}catch{}
 vmOut[kind]={
 error,proseIntact:store.files[txt]===FULL,wrappedIntact:store.files[wrapped]===fencedDisplay(FULL,kind,BV)+'\n',
 jsonParseOk:!!j,jsonKeys:j?Object.keys(j).sort().join(','):'',jsonTextOk:j?.text===FULL&&j?.chars===FULL.length,
 jsonSourceOk:j?.source===kind&&j?.video===BV&&j?.timeline===null,
 callTextOk:store.writes.filter(w=>w.target===json).length===1&&JSON.parse(store.writes.find(w=>w.target===json).body).text===FULL,
 stdoutLine:store.logs.find(l=>l.startsWith('结构化: '))||'',stdoutLineOk:store.logs.includes('结构化: '+json),
 proseStillPrinted:store.logs.some(l=>l.includes('第一行台词'))
 }
}
rmSync(tmp, { recursive: true, force: true })

// Verify production wiring and non-duplicated generated decision, not former JS spellings.
const source=readFileSync(join(root,'lib','text-delivery.mts'),'utf8')
const stat={
 bodyFound:src.includes('createTextDelivery(')&&src.includes('textDelivery().printText('),
 proseWriteIntact:source.includes("base+'.txt'")&&source.includes(',full,'),
 wrappedWriteIntact:source.includes("base+'.wrapped.txt'")&&source.includes("disp(full)+'\\n'"),
 hasWriteJson:source.includes('put(textJsonPath(file),json,true,'),
 hasLine:source.includes('io.log(textJsonLine(jsonPath))'),
 hasPayload:source.includes('textJsonPayload({bv,kind,text:full,')
}
console.log(JSON.stringify({ lib, vmOut, stat }))
