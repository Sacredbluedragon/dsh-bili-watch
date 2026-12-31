/// <reference path="./artifact-node.d.ts" />
/**
 * lib/special-root.mjs —— 专用缓存父目录名的唯一来源。
 *
 * 删除面的空间边界只认这个名字：缓存根的真实路径 basename 等于它，才算
 * 「本次已启用、可按空间边界清理」的专用根。旧的 <home>/bili-watch/cache、
 * 用户自配目录的上级、同名资料目录都过不了这道闸。
 *
 * 名字集中在这一处：将来要改只动下面一行，判据侧与边界函数不动。
 * 诊断标记名也由它派生，不另写死前缀。
 */
import { basename } from 'node:path'

export const SPECIAL_ROOT_NAME = 'bili_watch_71675f71'

/** 专用根的诊断标记文件名，由单一来源派生。 */
export const SPECIAL_ROOT_MARK = `${SPECIAL_ROOT_NAME}_root`

/** 路径末段是不是专用名（大小写不敏感，允许路径尚不存在）。
 *  给 doctor / 面板在纯字符串层判断「当前缓存位置能不能被清理」，不碰 realpath。 */
export function isSpecialRootName(p:unknown) {
  return basename(String(p || '')).toLowerCase() === SPECIAL_ROOT_NAME.toLowerCase()
}
