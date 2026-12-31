// C547（E04-02）：多 P 默认产物按分 P 命名——同一 BV 的 P1/P2 三种产物并存不覆盖。
// 纪律：命名规则从产品 printText 函数体真跑得出（vm 抠真源码），夹具不另写一份 -pN 正则；
//   keys.mjs 归属用真 lib 函数验，不抄常量。显式 --out/textOut 遵守原契约。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixtureDelivery } from './text-delivery-fixture-io.mjs'
import { PROVEN_NAME_RE } from '../../lib/keys.mjs'
import { textJsonPath, textJsonPayload, textJsonLine } from '../../lib/text-json.mjs'
// E04-02 二次返修：printText 函数体现在调 partSuffix；注入产品真函数（单一来源，夹具不另写规则）。
import { partSuffix } from '../../lib/text-naming.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(root, 'tools', 'look.mjs'), 'utf8')
const BV = 'BVE04p000001'
const P1 = '[00:00] 第一分P独有AAA\n[00:03] 第一分P第二句AAA'
const P2 = '[00:00] 第二分P独有BBB\n[00:03] 第二分P第二句BBB'

function runPart(text,part,kind='sub',opts={}){
 const {store,printText}=fixtureDelivery()
 let error='';try{printText(text,opts,BV,kind,part)}catch(e){error=String(e)}
 const files=Object.fromEntries(Object.entries(store.files).map(([p,v])=>[p.split('/').pop(),v]))
 return {error,files,logs:store.logs,names:Object.keys(files).sort()}
}
const r1 = runPart(P1, 1)
const r2 = runPart(P2, 2)
const r2b = runPart(P2, 2, 'sub', { textOut: '<CUSTOM>/my-out.txt' })
// 用真 keys.mjs 函数判归属，不抄常量
const claim = (n) => PROVEN_NAME_RE.test(n)
const uniq = (arr) => new Set(arr).size === arr.length

console.log(JSON.stringify({
  bodyFound: src.includes('createTextDelivery(')&&src.includes('textDelivery().printText('),
  r1: { error: r1.error, names: r1.names, files: r1.files },
  r2: { error: r2.error, names: r2.names, files: r2.files },
  r2b: { error: r2b.error, names: r2b.names, hasCustom: !!r2b.files['my-out.txt'] },
  claim: {
    p1txt: claim('sub.txt'), p2txt: claim('sub-p2.txt'), p2wrap: claim('sub-p2.wrapped.txt'), p2json: claim('sub-p2.json'),
    notes: claim('notes.txt'), subnotes: claim('sub-notes.txt'), p1dash: claim('sub-p1.txt'), p2notes: claim('sub-p2-notes.txt'),
    // 1700 退回：旧写法 -p[2-9]\d* 首位锁 2-9，漏认 P10 以上。补 P10/P19/P100/P1000 认领
    //   与 p0/p1/p02 负例，只测命名与认领这一层（不真跑 P10 的 sub 命令）。
    p10txt: claim('sub-p10.txt'), p10wrap: claim('sub-p10.wrapped.txt'), p10json: claim('sub-p10.json'),
    p19txt: claim('sub-p19.txt'), p100txt: claim('sub-p100.txt'), p1000txt: claim('sub-p1000.txt'),
    p0dash: claim('sub-p0.txt'), p02dash: claim('sub-p02.txt'),
  },
  uniq,
}))
