/// <reference path="./cache-scope-node.d.ts" />
import {randomUUID} from 'node:crypto'
import {cachePreview} from './cache-facts.mjs'
import {manualPreview} from './manual-root.mjs'
import {invalidDeleteModeOf,normalizeDeleteMode,type DeleteMode} from './recycle.mjs'
const fullClearPreviews = new Map<string,{dir:string;mode:DeleteMode;tokens:Set<string>;expires:number}>()
const FULL_CLEAR_PREVIEW_TTL = 15 * 60 * 1000
const FULL_CLEAR_PREVIEW_LIMIT = 16

export function fullClearPreview(dir:string, mode:DeleteMode, logsDir:string) {
  const data = cachePreview(dir, { logsDir })
  // X-12 P1-F2：枚举失败/被拒的预览不签发凭据——确认框拿不到 previewId 就走
  //   「凭据缺失或已失效」拒绝，不给「将删除 0 个文件」的可继续清空假象。
  const { manualRoot, manualRootSummary } = manualPreview({ ...data, mode }, true, true)
  const report = { manualRoot, manualRootSummary }
  if (data.enumerateError || data.refused) return { ...data, mode, ...report }
  const now = Date.now()
  for (const [id, preview] of fullClearPreviews) if (preview.expires <= now) fullClearPreviews.delete(id)
  const previewId = randomUUID()
  fullClearPreviews.set(previewId, { dir, mode, tokens: new Set(data.tokens), expires: now + FULL_CLEAR_PREVIEW_TTL })
  if (fullClearPreviews.size > FULL_CLEAR_PREVIEW_LIMIT) { const first=fullClearPreviews.keys().next().value; if(first!==undefined) fullClearPreviews.delete(first) }
  return { ...data, mode, previewId, ...report }
}

export function fullClearConfirmationProblem(body:{tokens?:unknown;previewId?:unknown;mode?:unknown}|null|undefined, mode:DeleteMode, dir:string) {
  if (!Array.isArray(body?.tokens)) return '确认清单缺失或格式不对'
  const preview = typeof body.previewId==="string" ? fullClearPreviews.get(body.previewId) : undefined
  if (!preview || preview.expires <= Date.now()) return '清理预览凭据缺失或已失效'
  if (preview.dir !== dir) return '当前缓存位置与预览不一致'
  if (preview.mode !== mode) {
    const label = (value:DeleteMode) => value === 'recycle' ? '移入回收站' : '永久删除'
    return `删除方式在预览后由「${label(preview.mode)}」变为「${label(mode)}」`
  }
  if (body.mode !== undefined && (invalidDeleteModeOf({ deleteMode: body.mode }) !== null ||
    normalizeDeleteMode(body.mode) !== mode)) return '请求中的删除方式与当前配置不一致'
  if (!body.tokens.every((token) => typeof token==="string" && preview.tokens.has(token))) return '确认清单与本次预览不一致'
  return null
}

