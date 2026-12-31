// Real plugin registration through installed DSH defineTool; mock only host service and child launch.
import { withHost, root } from './host-entry-probe.mjs'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
const repo=path.resolve(process.argv[2]||root)
const schema=await withHost(async ({tool,call,launches,work})=>{
  const schema=tool.parameters
  assert.equal(schema.type,'object')
  assert.deepEqual(schema.required,['command'])
  assert.equal(schema.additionalProperties,undefined) // dependency compiles to open object; runtime guard required.
  if (process.argv.includes('--matrix')) {
    const bv='BV1mock00001'
    const bad=[
      [{command:'sub',bv,p:0},'sub '+bv+' --p=0'],
      [{command:'sub',bv,p:1.5},'sub '+bv+' --p=1.5'],
      [{command:'sub',bv,step:-1},'sub '+bv+' --step=-1'],
      [{command:'search',keyword:'demo',order:'unexpected'},'search demo --order unexpected'],
      [{command:'sub',bv,out:'../fail'},'sub '+bv+' --out ../fail'],
      [{command:'sub',bv,scopeExtra:'blocked'},'sub '+bv+' --scope-extra blocked'],
      [{command:'sub',bv,quiet:true},'sub '+bv+' --quiet'],
      [{command:'sub',bv,fresh:true},'sub '+bv+' --fresh'],
      [{command:'sheet',bv,grid:''},'sheet '+bv+' --grid='],
    ]
    for(const [toolInput,slashInput] of bad){
      for(const [entry,input] of [['tool',toolInput],['slash',slashInput]]){
        const before=launches.length
        try {
          const {result}=await call(entry,input)
          assert.equal(entry==='tool'?result.ok:result.kind==='success',false,JSON.stringify(input))
        } catch(e) {
          if (entry!=='tool'||e.code==='ERR_ASSERTION') throw e
          assert.match(String(e.message),/must be|invalid type|expected/i, '不得吞掉非 SDK schema 校验异常')
        }
        assert.equal(launches.length,before,JSON.stringify(input))
      }
    }
    assert(!Object.hasOwn(schema.properties,'scopeExtra'))
    assert(!Object.hasOwn(schema.properties,'quiet'))
    assert(!schema.properties.command.enum.includes('clean'))
  }
  return schema
},{repo})
console.log(JSON.stringify(schema))
