import {resolve} from 'node:path'
import {writeTextArtifact} from '../../lib/text-artifact.mjs'
import {rawFlagValue} from '../../lib/output-contract.mjs'
import {writtenNotice} from '../../lib/written-path.mjs'
import {heldTextId, HELD_EXIT} from '../../lib/held-text.mjs'
const mode=process.env.D2_CASE
const args=process.argv.slice(2), command=args[0], bv=args[1]
const target=resolve(rawFlagValue(args,'out'))
const name=command==='ocr'?'ocr':'subtitle'
const body='[source: fixture]\n'+String.fromCharCode(96).repeat(3)+'\n'+('第二集正文🐉\n'.repeat(100))+'第二集末句\n'+String.fromCharCode(96).repeat(3)+'\n'
const packet={source:name,bv,part:2,form:command+'-wrapped',body}
packet.id=heldTextId(packet,body)
const send=message=>new Promise((ok,fail)=>process.send(message,e=>e?fail(e):ok()))
const stdout=text=>new Promise(ok=>process.stdout.write(text,ok))
const stderr=text=>new Promise(ok=>process.stderr.write(text,ok))
await send({biliWatchUnit:bv})
const isCombined=!['json','sub','text','forged-path'].includes(mode)
const data=mode==='json'?JSON.stringify({ok:true,source:'ocr',video:null,offline:false,prose:['实际OCR正文']}):'真实写入完整正文'
const artifact=writeTextArtifact({target,body:data,defaultDerived:false})
if(mode!=='missing-v1' && mode!=='forged-path'){
 await send(writtenNotice(command,mode==='wrong-v1'?target+'.wrong':artifact.path))
 if(mode==='duplicate-v1')await send(writtenNotice(command,artifact.path))
}
if(isCombined && mode!=='missing-r1'){
 const pkt=mode==='wrong-r1'?{...packet,part:1}:packet
 await send({biliWatchHeldV1:pkt})
 if(mode==='duplicate-r1')await send({biliWatchHeldV1:pkt})
}
if(mode==='json'){
 await stdout(JSON.stringify({ok:true,source:'ocr',video:null,offline:false,prose:['实际OCR正文']})+'\n')
 await stderr('⚠ 真实本轮告警\n')
}else await stderr('✓ 已写入 '+target+'\n')
process.disconnect()
process.exit(isCombined?HELD_EXIT:0)