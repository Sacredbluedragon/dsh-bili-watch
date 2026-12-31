import {toolParameters} from '../../lib/tool-schema.mjs'
import {FLAGS} from '../../lib/params.mjs'
import {slashRequest} from '../../lib/host-request.mjs'
// C204：从 index.js 真实消费点求值（schema enum、斜杠 hint、未知命令用法），
// 不用直接拿同一导出值互比：表达式取自源码，绑定值来自 lib/host-commands.mjs。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SLASH_COMMAND_NAMES, TOOL_COMMAND_NAMES } from '../../lib/host-commands.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const src = readFileSync(join(ROOT, 'index.js'), 'utf8')
const evalExpr = (expr, bindings) => new Function(...Object.keys(bindings), `return (${expr})`)(...Object.values(bindings))

const schemaExpr = /command: \{\s*type: 'string',\s*required: true,\s*enum: (\[[^\n]*\]),/.exec(readFileSync(join(ROOT,'lib/tool-schema.mjs'),'utf8'))?.[1]
if(!/parameters:\s*toolParameters\(\)/.test(src))throw Error('actual registration no longer calls toolParameters')
const hintExpr = /input: \{\s*hint: (`[^`]*`),/.exec(src)?.[1]
const requestSrc=readFileSync(join(ROOT,'lib/host-request.mjs'),'utf8')
const usageTpl=requestSrc.split('\n').find(l=>l.includes('用法：/bili <')&&l.includes('SLASH_COMMAND_NAMES'))
const lookupCond=requestSrc.split('\n').find(l=>l.includes('!command')&&l.includes('SLASH_COMMAND_NAMES')&&l.includes('.includes(command)'))
const actual=command=>slashRequest(command+' D:/offline/file.mp4')
const commandEnum = toolParameters().command.enum
const hint = hintExpr ? evalExpr(hintExpr, { FLAGS, SLASH_COMMAND_NAMES, slashOutputHint: () => '' }) : ''
const COMMANDS = hint ? hint.slice(1, hint.indexOf('>')).split('|').map((s) => s.split(' ')[0]) : []
const usageText = actual('help').text || ''
const usageCommands = (usageText.match(/<([^>]+)>/) || [])[1]?.split('|') ?? []
const whitelist = command => !actual(command).ok

console.log(JSON.stringify({
  commandEnum,
  COMMANDS,
  usageCommands,
  enumHasLocal: commandEnum.includes('local'),
  whiteHasLocal: COMMANDS.includes('local'),
  usageHasLocal: usageCommands.includes('local'),
  hintCount: COMMANDS.length,
  usageCount: usageCommands.length,
  slashOnlyNoHelpDoctor: COMMANDS.every((n) => n !== 'help' && n !== 'doctor'),
  schemaUsesHost: schemaExpr === '[...TOOL_COMMAND_NAMES]',
  hintUsesHost: /SLASH_COMMAND_NAMES\.map\(/.test(hintExpr || ''),
  usageUsesHost: /SLASH_COMMAND_NAMES\.join\('\|'\)/.test(usageTpl || ''),
  lookupUsesHost: !!lookupCond,
  localAccepted: whitelist ? whitelist('local', SLASH_COMMAND_NAMES) === false : false,
  helpRejected: whitelist ? whitelist('help', SLASH_COMMAND_NAMES) === true : false,
}))
