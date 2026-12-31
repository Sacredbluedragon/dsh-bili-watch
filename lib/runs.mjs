/// <reference path="./diagnostic-node.d.ts" />
/**
 * 追加一行 JSON 到 jsonl（带轮转）。两处调用（index.js 的面板侧、tools/look.mjs 的 CLI 侧）
 * 原来各写一份一模一样的 18 行，只有「文件在哪」不同——那部分留在调用方（runsFile()，
 * 因为 index.js 走 ensureCache()、look.mjs 走 CACHE，是后来才合并的状态）。
 *
 * 2026-10-31：逻辑收在这里，收路径参数，不碰任何模块级状态。
 *
 * 轮转规则（原注释保留）：超 5 MB 或 2000 行就换成 `.1`——诊断日志不能无限涨。
 * 全程 try 包住、失败不上抛：写日志失败不该让一次看视频的调用失败。
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectSecretValues, sanitizeArgv, sanitizeLogValue, sanitizeStderr } from './diag.mjs';
export function appendJsonLine(file, entry) {
    try {
        mkdirSync(dirname(file), { recursive: true });
        try {
            const st = statSync(file);
            const lines = Math.max(1, readFileSync(file, 'utf8').split('\n').length - 1);
            if (st.size > 5 * 1024 * 1024 || lines > 2000) {
                const bak = file + '.1';
                try {
                    rmSync(bak, { force: true });
                }
                catch { }
                try {
                    renameSync(file, bak);
                }
                catch { }
            }
        }
        catch { }
        appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
    }
    catch { }
}
export function logRun(file, fields = {}, { extra = null, videoDirOf = null } = {}) {
    try {
        const filePath = typeof file === 'function' ? file() : file;
        // ⚠ 这里必须是「只兜 undefined」，不能写成 `?? 0`。
        //   基线两入口都是解构默认 `code = 0`（`git show 2654000~1:index.js` 第 493 行），
        //   解构默认**只对 undefined 生效**：喂 null 时 code 保持 null → ok=false（失败）。
        //   换成 `?? 0` 后 null 被兜成 0 → ok=true（成功），而子进程被信号杀死时
        //   Node 的 close 事件给的 code 恰恰是 null（实跑：SIGKILL → code=null, signal='SIGKILL'）。
        //   于是「被杀掉的一次运行」被记成成功，last-error.json 也不写 ——
        //   用户事后排查「这条视频坏在哪」时最需要的那份现场文件没了。
        //   2026-10-31 三审抓出并修。
        const code = fields.code === undefined ? 0 : fields.code;
        // 先从本次 argv 收集显式敏感值（--key/--cred 等），再让 stderr/diag/trackTail 共用，
        // 防止同一凭据在错误尾巴或诊断摘要里以裸值复现。
        const secretValues = collectSecretValues(fields.argv);
        const extraSecrets = extra ? collectSecretValues(extra) : [];
        const knownSecrets = [...new Set([...secretValues, ...extraSecrets])].sort((a, b) => b.length - a.length);
        const entry = {
            at: new Date().toISOString(),
            command: fields.command,
            bv: String(fields.bv || ''),
            // 同上：基线是解构默认（只兜 undefined），`?? []` / `?? 0` 会把 null 也改掉。
            // argv / ms 传 null 实际不可达（两个入口都不这么传），但按基线语义对齐，别留半截。
            // A 批：argv 仍保持数组形态，只对敏感值/绝对路径做脱敏，并按 64 项、4096 字符封顶。
            argv: fields.argv === undefined ? [] : sanitizeArgv(fields.argv, {}, knownSecrets),
            code,
            signal: fields.signal === undefined ? null : fields.signal,
            ms: fields.ms === undefined ? 0 : fields.ms,
            version: fields.version ?? '',
            ok: code === 0,
        };
        if (!entry.ok) {
            // A 批：先脱敏再按异常尾部保留，预算 4000 字符；原有尾截断含义不变。
            entry.stderr = sanitizeStderr(fields.stderr || '', undefined, knownSecrets);
            if (extra) {
                // 诊断扩展字段（CLI 的 diag/trackTail 等）逐字段处理；字段名与类型保持不变。
                const cleaned = {};
                for (const [k, v] of Object.entries(extra))
                    cleaned[k] = sanitizeLogValue(v, k, knownSecrets);
                Object.assign(entry, cleaned);
            }
            // 按视频一份 last-error.json：事后直接定位「这条视频坏在哪」
            if (videoDirOf && /^BV[0-9A-Za-z]{10}$/.test(entry.bv)) {
                const d = videoDirOf(entry.bv);
                if (d)
                    writeFileSync(join(d, 'last-error.json'), JSON.stringify(entry, null, 2) + '\n', 'utf8');
            }
        }
        appendJsonLine(filePath, entry);
        return entry;
    }
    catch {
        return null;
    }
}
