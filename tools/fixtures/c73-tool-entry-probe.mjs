// 真 apply / 真 SDK 编译、真实 execute 到受控的子进程端口；不跑媒体、不访问网络。
import assert from 'node:assert/strict'
import {withHost} from './host-entry-probe.mjs'
const report = await withHost(async ({tool, call, launches}) => {
  assert.equal(tool.name,'bili_watch')
  assert.equal(tool.parameters.type,'object')
  assert.deepEqual(tool.parameters.required,['command'])
  assert.ok(tool.parameters.properties.command.enum.includes('sub'))
  assert.ok(Object.hasOwn(tool.parameters.properties,'p'))
  const bv='BV1mock00001'
  const yes=await call('tool',{command:'sub',bv,p:2})
  assert.equal(yes.result.ok,true,yes.result.text)
  assert.deepEqual(yes.calls.map(c=>c.argv),[['sub',bv,'--quiet','--p','2']])
  assert.ok(yes.result.text.includes('A'),'子进程输出没有回到执行结果')
  const before=launches.length
  // SDK 类型已合法，命令域拒绝计数字段（真宿主已覆盖该路径）。
  const no=await call('tool',{command:'view',bv,num:2})
  assert.equal(no.result.ok,false)
  assert.equal(launches.length,before)
  assert.equal(no.calls.length,0)
  return {registered:true,valid:true,rejected:true}
})
console.log(JSON.stringify(report))
