import { slashRequest, toolRequest } from './host-request.mjs';
import { executeRequest } from './host-delivery.mjs';
import { sanitizeWhy } from './diag.mjs';
export function createHostEntries(readTuning, ports) {
    return {
        async slash(raw) {
            const decision = slashRequest(raw);
            if (!decision.ok)
                return { kind: 'error', text: decision.text };
            const reply = await executeRequest(decision.request, Object.freeze(readTuning()), ports);
            return { kind: reply.ok ? 'success' : 'error', text: reply.text };
        },
        async tool(args, signal) {
            try {
                const decision = toolRequest(args);
                if (!decision.ok)
                    return decision;
                return await executeRequest(decision.request, Object.freeze(readTuning()), ports, signal);
            }
            catch (error) {
                return { ok: false, text: `工具执行异常：${sanitizeWhy(error instanceof Error ? error.message : String(error))}；可以先用 --fast 或换一个 BV 再试`, code: 'INTERNAL_ERROR', retryable: true, after: 5000 };
            }
        }
    };
}
export function bootHost(p) {
    try {
        p.ensureCache();
    }
    catch (error) {
        p.warn(`[dsh-bili-watch] 缓存目录初始化失败，继续用 ${p.previewCache()}：${error instanceof Error ? error.message : String(error)}`);
    }
    try {
        const r = p.clean();
        if (r.removed)
            p.info(`[dsh-bili-watch] 自动清理缓存 ${r.removed} 个文件 / ${(r.bytes / 1048576).toFixed(1)} MB`);
        if (r.failed?.length)
            p.warn(`[dsh-bili-watch] 自动清理缓存有 ${r.failed.length} 个文件没删掉：${r.failed.slice(0, 3).map(f => f.name).join('、')}${r.failed.length > 3 ? ' 等' : ''}`);
    }
    catch { }
    p.scheduleMigration();
}
