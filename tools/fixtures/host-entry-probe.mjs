// 注册真实插件及 DSH defineTool。仅宿主的服务注册面由 fakeCtx 提供。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { pathToFileURL, fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export async function toolArgvs(inputs) {
  return withHost(async ({ call }) => {
    const output = []
    for (const args of inputs) {
      const { calls, result } = await call('tool', args)
      assert.equal(result.ok, true, result.text); assert.equal(calls.length, 1)
      output.push(calls[0].argv)
    }
    return output
  })
}
export async function withHost(fn, { repo = root, runCli = false, transport = null } = {}) {
  const tempParent = path.resolve(os.tmpdir())
  const tmp = fs.mkdtempSync(path.join(tempParent, 'bw-entries-'))
  const prior = { ...process.env }, cwd = process.cwd(), spawn = cp.spawn, launches = []
  let dispose
  try {
    for (const k of Object.keys(process.env)) if (/^(?:BILI_WATCH_|BW_|DSH_|NODE_OPTIONS$|.*_PROXY$)/i.test(k)) { if(k !== 'NODE_OPTIONS' || !process.env.DOT_GATE_ALLOW)delete process.env[k] }
    for (const [key, sub] of Object.entries({ HOME:'user', USERPROFILE:'user', APPDATA:'roaming', LOCALAPPDATA:'local', DSH_HOME:'dsh', BILI_WATCH_DEPS:'deps', BILI_WATCH_CACHE:'cache', BILI_WATCH_PROJ:'proj', HF_HOME:'hf', TMP:'tmp', TEMP:'tmp' })) {
      process.env[key] = path.join(tmp, sub)
      fs.mkdirSync(process.env[key], { recursive: true })
    }
    const work = path.join(tmp, 'work'); fs.mkdirSync(work); process.chdir(work)
    cp.spawn = function(cmd, args, opts) {
      assert.equal(cmd, process.execPath)
      assert.equal(path.resolve(args[0]), path.join(repo, 'lib', 'hosted-v1-look.mjs'))
      const launch = { argv:args.slice(1) }; launches.push(launch)
      if (typeof runCli === 'function' ? runCli(launch.argv) : runCli) {
        const child = spawn(cmd, args, opts)
        launch.pid = child.pid
        child.once('close', code => { launch.code = code })
        return child
      }
      if(transport)return transport(launch.argv,{cmd,args,opts,spawn,launch})
      // 字段矩阵只验实际发往子进程的参数，不执行媒体命令。落盘探针不用此分支。
      const fake = new EventEmitter()
      fake.stdout = new PassThrough(); fake.stderr = new PassThrough()
      queueMicrotask(() => { fake.stdout.end('A'.repeat(30000)); fake.stderr.end(); fake.emit('close', 0) })
      return fake
    }
    syncBuiltinESMExports()
    const href = p => pathToFileURL(path.join(repo, p)).href
    const { fakeCtx } = await import(href('tools/fixtures/fake-ctx.mjs'))
    const mod = await import(href('index.js'))
    let slash, tool, route
    const ctx = fakeCtx({ base:{
      commands:{register(def) { slash = def }}, get:n => n === 'tools' ? {register(t) { if(t.name==='bili_watch') tool=t }} : null,
      logger:{info(){},warn(){},error(){}}, effect:f => { f(); return () => {} }, webServer:{register(def){route=def;return ()=>{}}}, on(){},
    } })
    dispose = mod.apply(ctx)
    assert.equal(typeof slash?.handler, 'function'); assert.equal(typeof tool?.execute, 'function')
    const call = async (entry, input, execCtx) => {
      const n = launches.length
      const result = entry === 'tool' ? await tool.execute(input, execCtx) : await slash.handler({rawInput:input})
      return { result, calls:launches.slice(n) }
    }
    return await fn({ tool, call, work, tmp, repo, launches, route })
  } finally {
    try { dispose?.() } finally {
      cp.spawn = spawn; syncBuiltinESMExports(); process.chdir(cwd)
      for (const k of Object.keys(process.env)) if (!Object.hasOwn(prior,k)) delete process.env[k]
      Object.assign(process.env,prior)
      assert.equal(path.dirname(path.resolve(tmp)),tempParent); assert(path.basename(tmp).startsWith('bw-entries-'))
      fs.rmSync(tmp,{recursive:true,force:true})
    }
  }
}
