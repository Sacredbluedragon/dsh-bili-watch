import process from 'node:process';
import nodeConsole from 'node:console';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { argv, flag, opt, say } from './cli-io.mjs';
import { cacheDir } from './cache-path.mjs';
import { lockState } from './locks.mjs';
import { rootScopes, genScopeLockState } from './clean-scopes.mjs';
import { genUnitScope, bvUnitScope, removeBvUnits, removeGenUnits } from './cache-scoped.mjs';
import { removeOwned, removeAllOwned } from './cache-execute.mjs';
import { fullClearRootIdentity } from './cache-facts.mjs';
import { manualGate, manualPreview, manualExecution } from './manual-root.mjs';
import { cleanupReceipt } from './recycle.mjs';
import { printCleanupDetails, printKeptFiles, cleanLockDecision, cleanSelection, resolveCliCleanMode } from './cli-clean.mjs';
const console = nodeConsole;
function resolveCleanDeleteMode(deps) {
    const choices = ['permanent', 'recycle', 'smart'].filter(k => flag(k));
    return resolveCliCleanMode(join(deps, 'cache-config.json'), ...choices);
}
function reportCleanScope() {
    say('本次只清当前缓存根；旧版缓存若仍在，请在面板「旧缓存」区查看并按需清理，命令行不会动它。');
}
export function prepareClean(deps) {
    const forceUnknown = flag('force-unknown');
    const dryRun = flag('dry-run');
    const all = flag('all');
    // 批次4 第二笔：--scope gen-xxx[/frames/<step>s] 显式点选通用 URL 单元，独立通道。
    // 无 scope 时下面常规 clean 照旧（无范围 clean 不扩张，红线3）。
    const scopeRaw = opt('scope');
    const { error, bvScope, extraNames } = cleanSelection(argv, scopeRaw, all, forceUnknown);
    const fail = (error) => {
        reportCleanScope();
        return { ok: false, error };
    };
    if (error)
        return fail(error);
    const dm = resolveCleanDeleteMode(deps);
    if ('error' in dm)
        return fail(dm.error);
    return { ok: true, forceUnknown, dryRun, all, scopeRaw, bvScope, extraNames, mode: dm.mode };
}
export async function cmdClean(plan, lockTtlMs) {
    // 原参数和模式在初始化根、写测、日志钩子之前已判定，不在执行阶段另做选择。
    reportCleanScope();
    const { forceUnknown, dryRun, all, scopeRaw, bvScope, extraNames, mode } = plan;
    if (scopeRaw) {
        const modeHere = mode;
        const scoped = bvScope ? bvUnitScope(cacheDir(), scopeRaw, { mode: modeHere, extraNames })
            : genUnitScope(cacheDir(), scopeRaw, { mode: modeHere });
        if (!('label' in scoped)) {
            console.error(`✗ ${scoped.why}（没有删除任何文件）`);
            process.exitCode = 1;
        }
        else {
            const decision = bvScope ? { action: 'proceed', why: '' } : cleanLockDecision(genScopeLockState(cacheDir(), scoped.tokens, lockTtlMs()), forceUnknown);
            if (decision.action === 'refuse-live' || decision.action === 'refuse-unknown') {
                console.error(`✗ ${decision.why}`);
                process.exitCode = 1;
            }
            else {
                const clear = bvScope ? removeBvUnits : removeGenUnits;
                const cleared = clear(cacheDir(), { tokens: scoped.tokens, extraTokens: 'extraTokens' in scoped && Array.isArray(scoped.extraTokens) ? scoped.extraTokens : [], dryRun,
                    mode: modeHere, ttlMs: lockTtlMs() });
                if (dryRun) {
                    console.log(`[dry-run] scope ${scoped.label}：本次将删除 ${cleared.plan.length} 项 / ${cleared.files} 个文件 / ${cleared.bytes} 字节（方式 ${modeHere}）：`);
                    for (const it of cleared.plan)
                        console.log(`[dry-run]   ${it.name}（${it.files} 个文件 / ${it.bytes} 字节）`);
                    // 补充4：整单元预览把源、ASR、帧批次、用户自放内容分开点名，不让总数兜。
                    const unitEntry = cleared.plan.find(it => 'scope' in it && it.scope === 'unit') || cleared.plan.find(it => 'contents' in it && it.contents);
                    if (unitEntry && 'contents' in unitEntry && unitEntry.contents) {
                        const c = unitEntry.contents;
                        if (c.sources?.length)
                            console.log(`[dry-run]   含下载源（--keep-source 保下来的也在内）：${c.sources.join('、')}`);
                        if (c.asr?.length)
                            console.log(`[dry-run]   含转写结果：${c.asr.join('、')}`);
                        if (c.speechDiagnostics?.length)
                            console.log(`[dry-run]   含零字诊断音频（不是转写正文）：${c.speechDiagnostics.join('、')}`);
                        if (c.frames?.length)
                            console.log(`[dry-run]   含帧批次：${c.frames.join('、')}`);
                    }
                    for (const file of cleared.planned || [])
                        console.log(`[dry-run]   将删除 ${file.name}（${file.bytes} 字节）`);
                    console.log('[dry-run] 预演结束：没有删除任何内容。实际运行会重新核对指定范围。');
                    printKeptFiles(cleared, { log: console.log, error: console.error });
                    for (const item of cleared.skipped)
                        console.error(`⚠ ${item.name}：${item.why}`);
                }
                else {
                    const receipt = cleanupReceipt(cleared, { removedFiles: cleared.removedFiles });
                    console.log(`已清理 scope ${scoped.label}（${receipt.removedFiles} 个文件 / ${receipt.bytes} 字节；方式 ${modeHere}）`);
                    printCleanupDetails(receipt, { log: console.log, error: console.error });
                }
                if (cleared.failed.length || cleared.skipped.some((item) => ['changed', 'locked', 'unreadable'].includes(item.kind ?? '')))
                    process.exitCode = 1;
            }
        }
    }
    else {
        // 无 scope：全根锁检查（原口径不变）。
        const ls = lockState(cacheDir(), lockTtlMs(), { scopes: rootScopes(cacheDir(), 'cli-root') });
        const decision = cleanLockDecision(ls, forceUnknown);
        if (decision.action === 'refuse-live' || decision.action === 'refuse-unknown') {
            const report = manualGate(all, decision.action === 'refuse-live', ls.state === 'unknown', false, true);
            console.error(`✗ ${decision.why}；${report.manualRootSummary}`);
            process.exitCode = 1;
        }
        else if (existsSync(cacheDir())) {
            // 清前后各打一行带 reason：让「忽略了什么」可查，不许只说「已强制清理」
            if (ls.state === 'unknown')
                say(`强制清理：将忽略 ${ls.reason}（--force-unknown）`);
            // 空间全清（--all）在删除调用之前验本次有效根身份；拿不到/标记失效
            //   一律拒绝并要求重预览，不返回默认根。普通清理与纯函数夹具契约不变。
            if (all) {
                const id = fullClearRootIdentity();
                if (!id.ok) {
                    console.error(id.why + '；' + manualGate(true, false, false, true, true).manualRootSummary);
                    process.exit(1);
                }
            }
            const cleared = all
                ? removeAllOwned(cacheDir(), { dryRun, mode })
                : removeOwned(cacheDir(), { dryRun, mode, ttlMs: lockTtlMs() });
            if (dryRun) {
                const report = manualPreview(cleared, all);
                console.log(`[dry-run] ${report.manualRootSummary}（方式 ${mode}）：`);
                if ('refused' in cleared && cleared.refused)
                    console.error(cleared.refused);
                for (const item of cleared.failed)
                    console.error(`⚠ ${item.name}：${item.why}`);
                for (const it of cleared.plan)
                    console.log(`[dry-run]   ${it.name}（${it.files} 个文件 / ${it.bytes} 字节）`);
                const skippedEmpty = cleared.skipped.filter((s) => s.kind === 'empty');
                const skippedOther = cleared.skipped.filter((s) => s.kind !== 'empty');
                if (skippedOther.length) {
                    console.log('[dry-run] 跳过（不会删）：' + skippedOther.map((s) => `${s.name}（${s.why}）`).join('；'));
                }
                if (skippedEmpty.length) {
                    console.log('[dry-run] 空目录：' + skippedEmpty.map((s) => `${s.name}（${s.why}）`).join('；'));
                }
                if ('note' in report && report.note)
                    console.log('[dry-run] ' + report.note);
                console.log('[dry-run] 预演结束：没有删除任何内容；去掉 --dry-run 才会真正执行。');
            }
            else {
                const report = manualExecution(cleared, all, false);
                const removedFiles = (report.manualRoot.facts?.phase === 'run' ? report.manualRoot.facts.actual.files : undefined) ?? (all && 'removedFiles' in cleared ? cleared.removedFiles : cleared.files);
                if (ls.state === 'unknown')
                    say(`强制清理完成：已忽略 ${ls.reason}，实际清理 ${removedFiles} 个文件`);
                const receipt = cleanupReceipt(cleared, { removedFiles, ...(cleared.removedItems === undefined ? {} : { removedItems: cleared.removedItems }) });
                console.log(`${report.manualRootSummary}（${cacheDir()}；${receipt.bytes} 字节；${(receipt.bytes / 1048576).toFixed(1)} MB；方式 ${mode}）`);
                if ('refused' in cleared && cleared.refused)
                    console.error(cleared.refused);
                printCleanupDetails(receipt, { log: console.log, error: console.error });
                if ('note' in report && report.note)
                    console.log(report.note);
                if (report.cliFailed)
                    process.exitCode = 1;
            }
        }
        else {
            console.log(`没有可清的内容（${cacheDir()} 不存在）`);
        }
    }
}
