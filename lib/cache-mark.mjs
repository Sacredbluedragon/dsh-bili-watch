/// <reference path="./artifact-node.d.ts" />
/**
 * lib/cache-mark.mjs —— 缓存根标记的**唯一合法性判据**
 *
 * 为什么单独一个模块：三处（`lib/cache-own.mjs isOurCacheRoot`、`lib/cache-path.mjs
 * occupiedForeignDirReason`/`adoptCacheDir`、`lib/legacy-cache.mjs` 整根资格）原来各写一行
 * `existsSync(join(dir, CACHE_MARK))`，只判文件在不在、不读内容。结果是：任何人在任何目录
 * 放一个叫 `.bili-watch-root` 的文件（内容随便），那个目录就会被认成缓存根、被全清整棵删掉。
 * 判据必须只有一份，否则「面板认、CLI 不认」的分叉会重演。
 *
 * 判据：根自身的 `.bili-watch-root` 是**可读普通文件、链接不跟随**；
 * UTF-8 JSON 对象，`version` 为数字 1，`createdAt` 是符合既有 ISO 时间判据的可解析字符串。
 * 兼容正常及带 `fallback:true` 的根、允许额外字段。
 *
 * 依赖只有 `./consts.mjs`（CACHE_MARK）。本模块不 import 任何消费方，避免循环依赖：
 * legacy-cache.mjs 已经 import cache-own.mjs，所以判据绝不能定义在 cache-own 里。
 */
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CACHE_MARK } from './consts.mjs';
/** createdAt 必须是形如 2026-...T... 且 Date.parse 认得的 ISO 时间（原样搬自 legacy-cache.mjs:162）。 */
export function isIsoTime(s) {
    return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s));
}
/**
 * 标记内容是否合法：UTF-8 JSON 对象、version 数字 1、createdAt 合法 ISO 时间。
 * 允许额外字段（含 fallback:true）——判据只看这两条硬性要求，不搞文件名白名单。
 */
export function validCacheMarkMeta(meta) {
    return !!meta && typeof meta === 'object' && !Array.isArray(meta)
        && 'version' in meta && meta.version === 1 && 'createdAt' in meta && isIsoTime(meta.createdAt);
}
/**
 * dir 的根标记是否合法：普通文件（链接不跟随）、可读、内容合法。
 * 坏标记 / 未知版本 / 无法读取 / 链接形态一律 false —— 保留目录原物、不认领、不洗白。
 */
export function isValidCacheMark(dir) {
    const mark = join(dir, CACHE_MARK);
    try {
        // lstat 而非 existsSync：符号链接（哪怕是有效链接指向合法 JSON）不认。
        const st = lstatSync(mark);
        if (!st.isFile())
            return false;
    }
    catch {
        return false;
    }
    let meta;
    try {
        meta = JSON.parse(readFileSync(mark, 'utf8'));
    }
    catch {
        return false;
    }
    return validCacheMarkMeta(meta);
}
/** 标记文件是否存在（不管内容/形态）——仅供"空目录可初始化"判定用，不授予根身份。 */
export function cacheMarkExists(dir) {
    return existsSync(join(dir, CACHE_MARK));
}
