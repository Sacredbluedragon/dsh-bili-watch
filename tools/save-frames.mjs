#!/usr/bin/env node
/**
 * 把一次抽帧列出的图片保存到指定目录（独立入口，不碰 look.mjs 的参数契约）。
 *
 * 用法：
 *   node tools/save-frames.mjs --result <抽帧结果.json> --pick 0,2 --to <目录>
 *
 * 输入只认这次任务列出的结果（result.json 来自 `frames --format json`），picks 只能指向其中项。
 * 只复制、不重抽。目标落在缓存内会被拒绝并提示另选。
 * 结果里有 fileHashes 时逐项核对内容，被替换过的项提示重新选择；老结果无哈希会诚实标记无法确认。
 */
/// <reference path="../lib/h-entry-node.d.ts" />
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSaveSelection, cacheSetting } from '../lib/save-selection.mjs';
import { cacheDir, initCachePath } from '../lib/cache-path.mjs';
import { resolveDepsDir } from '../lib/plugin-paths.mjs';
import { readJsonOrBackup } from '../lib/config.mjs';
const HERE = dirname(fileURLToPath(import.meta.url));
const DEPS = resolveDepsDir({ pluginRoot: join(HERE, '..') });
const rc = runSaveSelection(process.argv.slice(2), {
    resolve, read: path => readFileSync(path, 'utf8'),
    cacheRoot: () => {
        initCachePath(() => cacheSetting(process.env.BILI_WATCH_CACHE, () => readJsonOrBackup(join(DEPS, 'deps-config.json'), {}).value));
        return resolve(cacheDir());
    },
    say: line => console.log(line),
    warn: line => console.error(line),
});
if (rc)
    process.exitCode = rc;
