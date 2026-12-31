// 调生成件真实写入；在第一个写操作处嵌套第二次真实写入，确定性地重现交叠，不靠调度运气。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join,resolve,dirname,basename} from 'node:path'
import {writeTextArtifact} from '../../lib/text-artifact.mjs'
const parent=resolve(tmpdir())
const room=fs.mkdtempSync(join(parent,'bw-w33-'))
const target=join(room,'body.txt'), sentinel=join(room,'foreign.tmp')
const open=fs.openSync, write=fs.writeSync
let active=false, nested=false, failure=false, short=false
const paths=[]
const read=()=>fs.readFileSync(target,'utf8')
const put=body=>writeTextArtifact({target,body,defaultDerived:false})
try {
  fs.writeFileSync(target,'原件')
  fs.writeFileSync(sentinel,'外部暂存不得触碰')
  fs.openSync=function(path,flags,...rest){
    if(typeof path==='string' && path.startsWith(target+'.') && path.endsWith('.tmp') && flags !== 'r' && flags !== 0) {
      assert.equal(flags,'wx')
      paths.push(path)
    }
    return open.call(this,path,flags,...rest)
  }
  fs.writeSync=function(fd,bytes,offset,length,...rest){
    if(active && !nested){
      nested=true
      const n=write.call(this,fd,bytes,offset,Math.min(length,3),...rest)
      assert.equal(read(),'原件','第一路半写时目标被提前破坏')
      put('第二路完整正文')
      assert.equal(read(),'第二路完整正文')
      return n
    }
    if(failure){
      if(!short){short=true;return write.call(this,fd,bytes,offset,Math.min(length,3),...rest)}
      throw Object.assign(new Error('W33 injected disk full'),{code:'ENOSPC'})
    }
    return write.call(this,fd,bytes,offset,length,...rest)
  }
  syncBuiltinESMExports()
  active=true
  assert.throws(()=>put('第一路完整正文'),/输出目标在写入期间已改变/)
  active=false
  assert.equal(read(),'第二路完整正文')
  assert.equal(paths.length,2)
  assert.notEqual(paths[0],paths[1])
  failure=true
  assert.throws(()=>put('第三路完整正文'),/W33 injected disk full/)
  failure=false
  assert.equal(read(),'第二路完整正文')
  assert.equal(paths.length,3)
  assert.equal(new Set(paths).size,3)
  assert.deepEqual(fs.readdirSync(room).sort(),['body.txt','foreign.tmp'])
  assert.equal(fs.readFileSync(sentinel,'utf8'),'外部暂存不得触碰')
  console.log(JSON.stringify({overlap:true,partialFailure:true}))
} finally {
  fs.openSync=open;fs.writeSync=write;syncBuiltinESMExports()
  assert.equal(dirname(resolve(room)),parent)
  assert.ok(basename(room).startsWith('bw-w33-'))
  fs.rmSync(room,{recursive:true,force:true})
}
