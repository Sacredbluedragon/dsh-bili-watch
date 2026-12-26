// 仅开发夹具：PowerShell 7 启动的 Node 可能把 PS7 的 PSModulePath 传给 PS5.1。
// 固定测试子进程使用系统自带模块；不改父进程、用户/系统配置或真实发版脚本。
import { existsSync } from 'node:fs'
import { dirname, join, win32 } from 'node:path'
import { spawnSync } from 'node:child_process'

export function ps51Host() {
  if (process.platform !== 'win32') throw new Error('Windows PowerShell 5.1 fixture requires Windows')
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  if (!win32.isAbsolute(systemRoot)) throw new Error('Windows SystemRoot is not absolute')
  const system32 = join(systemRoot, 'System32')
  const exe = join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const modules = join(dirname(exe), 'Modules')
  if (!existsSync(exe) || !existsSync(join(modules, 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Utility.psd1'))) {
    throw new Error('Windows PowerShell 5.1 executable or built-in Utility module missing')
  }
  return { systemRoot, system32, exe, modules }
}

export function spawnPs51(args, options = {}) {
  const { exe, modules } = ps51Host()
  const env = Object.fromEntries(Object.entries(options.env ?? process.env)
    .filter(([key]) => key.toLowerCase() !== 'psmodulepath'))
  env.PSModulePath = modules
  return spawnSync(exe, ['-NoProfile', '-NonInteractive', ...args], {
    windowsHide: true, ...options, env,
  })
}
