import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { captureHeldRoot } from './held-storage.mjs';
import { executeAutoCleanup } from './cache-auto.mjs';
import { fullClearPreview as issueFullClearPreview, fullClearConfirmationProblem as checkFullClearConfirmation } from './cache-confirm.mjs';
import { cacheDir, cacheInitOutcome, initCachePath, defaultLogsRoot, previewCacheDir } from './cache-path.mjs';
import { dirStat, cacheBreakdown, isOurCacheRoot, fullClearRootIdentity } from './cache-facts.mjs';
import { removeOwned, removeAllOwned } from './cache-execute.mjs';
import { genUnitPreview, bvUnitPreview, otherUnitPreview, removeGenUnits, removeBvUnits, removeOtherUnits } from './cache-scoped.mjs';
import { lockState } from './locks.mjs';
import { rootScopes, scopesFromEntryNames, genScopeLockState } from './clean-scopes.mjs';
import { legacyHome, discover, plan, clear, captureLegacyItem, legacyItemStillMatches, itemId } from './legacy-cache.mjs';
import { lockTtlMsOf } from './tuning.mjs';
import { readJsonOrBackup as readJsonOrBackupRaw } from './config.mjs';
import { cleanupReceipt, invalidDeleteModeOf } from './recycle.mjs';
import { resolveCleanMode, cleanModeFailure, cleanLockAction } from './clean-policy.mjs';
import { manualGate, manualExecution } from './manual-root.mjs';
import { sanitizeWhyFields } from './diag.mjs';
import { isWin } from './platform.mjs';
import { runSpawn } from './exec.mjs';
import { isSpecialRootName } from './special-root.mjs';
const errorText = (e) => e instanceof Error ? e.message : String(e);
const record = (e) => e && typeof e === 'object' ? e : {};
export function createHostCache(state, pushWarn, env) {
    const { readTuning, depsCfg, cacheCfg, writeCacheCfg, problemText: cfgProblemText } = state;
    const lockTtlMs = () => lockTtlMsOf(readTuning());
    const genScopeLockStateForPanel = (root, tokens) => genScopeLockState(root, tokens, lockTtlMs());
    const cacheWant = () => env().BILI_WATCH_CACHE || depsCfg().cache;
    let heldRoot; // captured once at host cache initialization; never re-adopt on delivery failure
    function ensureCache() {
        const o = cacheInitOutcome(initCachePath(cacheWant));
        if (o.kind === 'failed')
            pushWarn(`缓存初始化失败，本次不使用缓存目录：${maskAbs(o.detail)}`);
        else if (o.kind === 'fallback')
            pushWarn(`缓存目录不可写，已回退到 ${maskAbs(o.detail)}`);
        if (heldRoot === undefined && o.dir)
            heldRoot = captureHeldRoot(o.dir);
        return o.dir;
    }
    let legacyViewAt = 0;
    let legacyViewVal = null;
    function legacyViewThrottled(force = false) {
        const now = Date.now();
        if (!force && now - legacyViewAt < 10 * 60 * 1000 && legacyViewVal)
            return legacyViewVal;
        legacyViewAt = now;
        try {
            let currentRoot = null;
            try {
                currentRoot = ensureCache();
            }
            catch { }
            const configured = [];
            const custom = depsCfg()?.cache;
            if (typeof custom === 'string' && custom)
                configured.push(custom);
            const discovered = discover({ home: legacyHome(), currentRoot, configuredRoots: configured });
            legacyViewVal = { discovered, planned: plan(discovered, { lockTtlMs: lockTtlMs() }) };
        }
        catch (e) {
            legacyViewVal = { discovered: { home: "", currentRoot: null, found: [], unreadable: [], kept: [] },
                planned: { items: [], skipped: [], totalBytes: 0, totalFiles: 0, totalItems: 0 },
                checkFailed: true,
                problem: errorText(e) }; // 诊断侧，仅供日志/独立字段，不进用户可见文案
        }
        return legacyViewVal;
    }
    const legacyPreviews = new Map();
    const LEGACY_PREVIEW_TTL = 15 * 60 * 1000;
    const LEGACY_PREVIEW_LIMIT = 16;
    function legacyStatus(mode = null) {
        const v = legacyViewThrottled(mode !== null);
        const skippedRaw = [...(v.planned?.skipped || [])];
        let clearable = v.planned?.items || [];
        if (mode !== null) {
            const now = Date.now();
            for (const [id, preview] of legacyPreviews)
                if (preview.expires <= now)
                    legacyPreviews.delete(id);
            const id = randomUUID();
            const items = new Map();
            for (const it of clearable) {
                const snapshot = captureLegacyItem(it);
                if (snapshot)
                    items.set(it.id, { ...snapshot, confirmToken: `${id}.${randomUUID()}` });
                else
                    skippedRaw.push({ path: it.path, name: it.name, kind: 'unreadable', reason: '本次检查不完整，无法核对清理清单，已保留' });
            }
            legacyPreviews.set(id, { items, mode, expires: now + LEGACY_PREVIEW_TTL });
            if (legacyPreviews.size > LEGACY_PREVIEW_LIMIT) {
                const first = legacyPreviews.keys().next().value;
                if (first !== undefined)
                    legacyPreviews.delete(first);
            }
            clearable = [...items.values()];
        }
        const inUse = new Set(skippedRaw.filter((s) => s.kind === 'locked').map((s) => resolve(s.path)));
        const found = (v.discovered?.found || []).map((c) => ({
            id: itemId(c.path), path: maskAbs(c.path), kind: c.kind, reason: c.reason,
            bytes: c.bytes, files: c.files, inUse: inUse.has(resolve(c.path)),
        }));
        const unreadable = (v.discovered?.unreadable || []).map((u) => ({
            id: itemId(u.path), path: maskAbs(u.path), reason: u.reason,
        }));
        const checkFailed = v.checkFailed === true;
        return {
            found,
            unreadable,
            checkFailed,
            facts: {
                found: found.length > 0,
                clean: !checkFailed && found.length === 0 && unreadable.length === 0,
                incomplete: checkFailed || unreadable.length > 0 || skippedRaw.some((s) => s.kind === 'unreadable'),
            },
            clearable: clearable.map((it) => ({
                id: it.id, name: it.name, kind: it.kind, bytes: it.bytes, files: it.files, why: ("why" in it ? it.why : undefined),
                ...(mode !== null && "confirmToken" in it ? { confirmToken: it.confirmToken, path: maskAbs(it.path), members: it.members.map((file) => file.name) } : {}),
            })),
            skipped: skippedRaw.map((s) => ({ id: itemId(s.path), name: maskAbs(s.name), reason: s.reason, kind: s.kind || 'design' })),
            totalBytes: clearable.reduce((n, item) => n + item.bytes, 0),
            totalItems: clearable.length,
            currentRoot: maskAbs(v.discovered?.currentRoot || ''),
            note: '占用是该目录实际字节数，不等于清理时可释放量；只有列入「可清理」的项会删，其余保留。',
        };
    }
    const CACHE_STAT_TTL_MS = 30 * 1000;
    let cacheStatAt = 0;
    let cacheStatVal = null;
    function cacheStat() {
        if (cacheStatVal && Date.now() - cacheStatAt < CACHE_STAT_TTL_MS)
            return cacheStatVal;
        cacheStatVal = dirStat(cacheDir());
        cacheStatAt = Date.now();
        return cacheStatVal;
    }
    function invalidateCacheStat() {
        cacheStatVal = null;
        cacheStatAt = 0;
    }
    function clearDeleteModeOf(body, { field = 'mode', allowOverride = true } = {}) {
        const cfgRaw = readJsonOrBackupRaw(state.snapshot().cacheCfg, {});
        if (cfgRaw.problem)
            pushWarn(cfgProblemText(state.snapshot().cacheCfg, cfgRaw.problem));
        const decision = resolveCleanMode(cfgRaw.value, cfgRaw.problem, allowOverride ? body?.[field] : undefined);
        return decision.ok ? { bad: false, mode: decision.mode } : { bad: true, why: cleanModeFailure(decision, 'cache-config.json') };
    }
    function fullClearPreview(mode) {
        return issueFullClearPreview(cacheDir(), mode, defaultLogsRoot());
    }
    function fullClearConfirmationProblem(body, mode) {
        return checkFullClearConfirmation(body, mode, cacheDir());
    }
    let lastCleanAt = 0;
    let lastRealClean = null;
    let lastSkippedOverflow = null;
    let lastSkippedOverflowSource = null;
    function cleanupProbeOf(ctx) {
        try {
            const probe = ctx.biliWatchRecycleProbe;
            return probe && typeof probe === 'object' ? { probe } : {};
        }
        catch {
            return {};
        }
    }
    function recordClean(r) {
        if (r?.skipReason?.state !== 'throttled')
            lastRealClean = r;
        return r;
    }
    function autoCleanCache(opts = {}) {
        const cfg = cacheCfg();
        if (!cfg.autoClean)
            return { removed: 0, bytes: 0, skipped: true, failed: [], skipReason: { state: 'disabled', at: Date.now() } };
        const cacheCfgRaw = readJsonOrBackupRaw(state.snapshot().cacheCfg, {});
        if (cacheCfgRaw.problem)
            pushWarn(cfgProblemText(state.snapshot().cacheCfg, cacheCfgRaw.problem));
        const badMode = invalidDeleteModeOf(cacheCfgRaw.value, cacheCfgRaw.problem);
        if (badMode)
            return { removed: 0, bytes: 0, skipped: true, failed: [],
                skipReason: { state: 'bad-delete-mode', at: Date.now(), value: badMode.value } };
        if (!opts.force && Date.now() - lastCleanAt < 10 * 60 * 1000)
            return { removed: 0, bytes: 0, skipped: true, failed: [], skipReason: { state: 'throttled', at: Date.now() } };
        if (!existsSync(cacheDir()))
            return { removed: 0, bytes: 0, skipped: true, failed: [], skipReason: { state: 'missing-root', at: Date.now() } };
        if (!isOurCacheRoot(cacheDir()))
            return { removed: 0, bytes: 0, skipped: true, noMark: true, failed: [], skipReason: { state: 'noMark', at: Date.now() } };
        const ls = lockState(cacheDir(), lockTtlMs(), { scopes: rootScopes(cacheDir(), 'auto-root') });
        const parallel = { staleLocks: ls.staleLocks, truncated: ls.truncated, truncatedDirs: ls.truncatedDirs };
        if (ls.state === 'locked') {
            return { removed: 0, bytes: 0, skipped: true, locked: true, failed: [], ...parallel,
                skipReason: { state: 'locked', at: Date.now(), lockPath: ls.lockPath, owner: ls.owner } };
        }
        if (ls.state === 'unknown') {
            return { removed: 0, bytes: 0, skipped: true, unknown: true, failed: [], ...parallel,
                skipReason: { state: 'unknown', at: Date.now(), reason: ls.reason, code: ls.code, path: ls.path } };
        }
        const result = executeAutoCleanup(cacheDir(), cfg, ls);
        lastSkippedOverflow = result.skippedOverflow;
        lastSkippedOverflowSource = result.skippedOverflow ? 'auto' : null;
        lastCleanAt = Date.now();
        if (result.removed)
            invalidateCacheStat();
        return result;
    }
    function maskAbs(p) { return String(p || ''); }
    function cacheLocationWarning() {
        const wantDir = cacheWant();
        if (!wantDir || isSpecialRootName(wantDir))
            return [];
        let dir;
        try {
            dir = cacheDir();
        }
        catch {
            return [];
        }
        return [`你配置的缓存位置 ${maskAbs(wantDir)} 不是专用根，实际写入 ${maskAbs(dir)}；原目录原地保留，不会被清理。`];
    }
    function routes(ctx) {
        const openDir = (() => { try {
            return typeof ctx.biliWatchOpenDir === 'function' ? ctx.biliWatchOpenDir : null;
        }
        catch {
            return null;
        } })();
        return {
            preview: async ({ body, url, send }) => {
                const dm = clearDeleteModeOf();
                if (dm.bad)
                    return send(400, { ok: false, why: dm.why });
                if (url.searchParams.get('summary') === '1') {
                    const breakdown = cacheBreakdown(cacheDir(), { logsDir: defaultLogsRoot() });
                    return send(200, { ok: true, data: { breakdown } });
                }
                return send(200, { ok: true, data: fullClearPreview(dm.mode) });
            },
            scoped: async ({ body, url, send }, family, action) => {
                const bv = family === 'bv';
                const [preview, clear] = {
                    bv: [bvUnitPreview, removeBvUnits],
                    gen: [genUnitPreview, removeGenUnits],
                    other: [otherUnitPreview, removeOtherUnits],
                }[family];
                const dm = clearDeleteModeOf(body, { field: 'deleteMode', allowOverride: action === 'preview' || !bv || body?.videoAction === undefined });
                if (dm.bad)
                    return send(400, { ok: false, why: dm.why });
                const mode = dm.mode;
                if (action === 'preview' || (body?.confirmed !== true && Number(body?.confirmed) !== 1)) {
                    const data = { ...preview(cacheDir(), { mode }), ...(action === 'clear' ? { needConfirm: true } : {}) };
                    return send(200, { ok: true, data: { ...data, mode } });
                }
                if (!Array.isArray(body?.tokens) || (body.extraTokens !== undefined && !Array.isArray(body.extraTokens)) ||
                    (body.sourceTokens !== undefined && !Array.isArray(body.sourceTokens))) {
                    return send(200, { ok: false, why: '确认清单缺失或格式不对，已停止清理（没有删除任何文件）。请重新预览点选', data: { removed: 0, needRepreview: true } });
                }
                if (!body.tokens.length) {
                    return send(200, { ok: false, why: '没有选择单元或帧批次', data: { removed: 0 } });
                }
                const ls = family === 'gen' ? genScopeLockStateForPanel(cacheDir(), body.tokens) : { state: 'free', live: undefined, outsideLive: undefined, code: undefined, reason: undefined };
                const outsideLive = "outsideLive" in ls ? ls.outsideLive : undefined;
                const outsideNote = outsideLive ? `；检测到单元外有活动任务锁（${outsideLive}），与本次清理范围无关，未处理` : '';
                if (cleanLockAction(ls, false) === 'refuse-live') {
                    return send(200, { ok: false, why: '正在被占用：所选单元/批次有活动任务锁，已取消清理。等任务结束再清' + outsideNote, data: { removed: 0, locked: true, outsideLive } });
                }
                if (cleanLockAction(ls, false) === 'refuse-unknown') {
                    return send(200, { ok: false, why: `所选范围有目录读不出来（${ls.code}），已拒绝清理` + outsideNote, data: { removed: 0, unknown: true, reason: ls.reason, outsideLive } });
                }
                const cleared = clear(cacheDir(), { mode, tokens: body.tokens, ...(Array.isArray(body.extraTokens) ? { extraTokens: body.extraTokens } : {}), ttlMs: lockTtlMs(),
                    ...(bv ? { ...(Array.isArray(body.sourceTokens) ? { sourceTokens: body.sourceTokens } : {}), videoAction: body.videoAction } : {}),
                    ...cleanupProbeOf(ctx) });
                const changedCount = (cleared.skipped || []).filter((s) => s?.kind === 'changed').length;
                return send(200, sanitizeWhyFields({
                    ok: cleared.failed.length === 0,
                    why: (cleared.failed.length ? '部分删除失败' : undefined),
                    data: { removed: cleared.removedFiles, bytes: cleared.bytes, items: cleared.items,
                        skipped: cleared.skipped, failed: cleared.failed, mode, overflow: cleared.overflow, keptFiles: cleared.keptFiles,
                        ...(bv ? { removedPaths: [...cleared.direct, ...cleared.recycled], recycled: cleared.recycled, direct: cleared.direct,
                            sources: cleared.sources, sourceReport: cleared.sourceReport } : {}),
                        outsideLive, outsideNote,
                        needRepreview: changedCount > 0, receipt: cleanupReceipt(cleared, { removedFiles: cleared.removedFiles }) },
                }));
            },
            clear: async ({ body, url, send }) => {
                if ((body.days !== undefined && (typeof body.days !== 'number' || !Number.isFinite(body.days) || body.days <= 0)) ||
                    (body.maxMb !== undefined && (typeof body.maxMb !== 'number' || !Number.isFinite(body.maxMb) || body.maxMb <= 0)) ||
                    (body.autoClean !== undefined && typeof body.autoClean !== 'boolean')) {
                    return send(400, { ok: false, why: '清理规则参数非法（days/maxMb 需为正数 number，autoClean 需为布尔值），未执行清理' });
                }
                const all = body?.all === true || Number(body?.all) === 1;
                const confirmed = body?.confirmed === true || Number(body?.confirmed) === 1;
                const dm = clearDeleteModeOf(body, { allowOverride: !all });
                if (dm.bad)
                    return send(400, { ok: false, why: dm.why });
                const mode = dm.mode;
                if (all && confirmed) {
                    const problem = fullClearConfirmationProblem(body, mode);
                    if (problem)
                        return send(200, {
                            ok: false,
                            why: `${problem}，没有删除任何文件。请重新预览后再确认`,
                            data: { removed: 0, bytes: 0, skipped: [], failed: [], needRepreview: true, ...manualGate(true, false, false, true) },
                        });
                }
                const includeUnknown = body?.includeUnknown === true || Number(body?.includeUnknown) === 1;
                const cfgPatch = {};
                if (typeof body.days === "number" && Number.isFinite(body.days))
                    cfgPatch.days = Math.max(1, Math.floor(body.days));
                if (typeof body.maxMb === "number" && Number.isFinite(body.maxMb))
                    cfgPatch.maxMb = Math.max(100, Math.floor(body.maxMb));
                if (typeof body?.autoClean === 'boolean')
                    cfgPatch.autoClean = body.autoClean;
                if (Object.keys(cfgPatch).length) {
                    const wc = writeCacheCfg(cfgPatch);
                    if (!wc.ok)
                        return send(500, { ok: false, why: `清理规则保存失败：${wc.why || '未知错误'}` });
                }
                if (all && !confirmed) {
                    return send(200, {
                        ok: true,
                        data: { needConfirm: true, ...fullClearPreview(mode) },
                    });
                }
                const confirmedTokens = Array.isArray(body?.tokens) ? body.tokens : null;
                const clearScopes = confirmedTokens && confirmedTokens.length
                    ? scopesFromEntryNames(cacheDir(), confirmedTokens)
                    : rootScopes(cacheDir(), 'clear-root');
                const clearTtlMs = lockTtlMs();
                const ls = lockState(cacheDir(), clearTtlMs, { scopes: clearScopes });
                const forceUnknown = body?.forceUnknown === true || Number(body?.forceUnknown) === 1;
                if (cleanLockAction(ls, forceUnknown) === 'refuse-live') {
                    const held = ls.live || { lockPath: ls.lockPath, owner: ls.owner };
                    const readWhy = ls.state === 'unknown'
                        ? ` 另有目录读不出来（${ls.code}：${maskAbs(ls.path)}），forceUnknown=1 也不能绕过正在运行的任务。`
                        : '';
                    return send(200, {
                        ok: false,
                        why: `正在被占用：检测到正在运行的抽帧/转写任务（锁 ${maskAbs(held?.lockPath)}，pid ${held?.owner?.pid}），已取消清理。等任务跑完再清。${readWhy}`,
                        data: { removed: 0, bytes: 0, skipped: [], failed: [], locked: true, ...manualGate(all, true, ls.state === 'unknown', false),
                            ...(ls.state === 'unknown' ? { unknown: true, reason: ls.reason, code: ls.code } : {}) },
                    });
                }
                const unknownWhy = `缓存根有目录读不出来（${ls.code}），已拒绝。确认要清可加 forceUnknown=1`;
                if (cleanLockAction(ls, forceUnknown) === 'refuse-unknown') {
                    return send(200, {
                        ok: false, why: unknownWhy,
                        data: { removed: 0, bytes: 0, skipped: [], failed: [], unknown: true, ...manualGate(all, false, true, false), reason: ls.reason },
                    });
                }
                if (ls.state === 'unknown') {
                    try {
                        ctx.logger?.warn?.(`[dsh-bili-watch] 强制清理：我将忽略 ${ls.reason}（forceUnknown=1）`);
                    }
                    catch { }
                }
                let cleared;
                if (all) {
                    const id = fullClearRootIdentity();
                    if (!id.ok) {
                        return send(200, {
                            ok: false, why: id.why,
                            data: { removed: 0, bytes: 0, skipped: [], failed: [], needRepreview: true, ...manualGate(true, false, false, true) },
                        });
                    }
                    cleared = removeAllOwned(cacheDir(), { mode, includeUnknown, ttlMs: clearTtlMs,
                        ...(confirmedTokens ? { tokens: confirmedTokens } : {}), ...cleanupProbeOf(ctx) });
                }
                else {
                    cleared = removeOwned(cacheDir(), { mode, ttlMs: clearTtlMs, ...cleanupProbeOf(ctx) });
                }
                const report = manualExecution(cleared, all, true);
                const { partial, why, changedCount, clearState, needRepreview, locked, unreadable, manualRoot, manualRootSummary } = report;
                const removedFiles = (manualRoot.facts?.phase === "run" ? manualRoot.facts.actual.files : undefined) ?? ("removedFiles" in cleared ? cleared.removedFiles : cleared.files);
                if (cleared.overflow?.count) {
                    lastSkippedOverflow = { count: cleared.overflow.count, bytes: cleared.overflow.bytes };
                    lastSkippedOverflowSource = 'manual';
                }
                if (ls.state === 'unknown') {
                    try {
                        ctx.logger?.warn?.(`[dsh-bili-watch] 强制清理完成：已忽略 ${ls.reason}，实际清理 ${removedFiles} 个文件`);
                    }
                    catch { }
                }
                invalidateCacheStat();
                return send(200, sanitizeWhyFields({
                    ok: !partial,
                    why,
                    data: { manualRoot, manualRootSummary, removed: removedFiles, ...(all ? { plannedFiles: ("plannedFiles" in cleared ? cleared.plannedFiles : 0) } : {}),
                        bytes: cleared.bytes, skipped: cleared.skipped, failed: cleared.failed,
                        mode, items: ("items" in cleared ? cleared.items : cleared.plan?.length ?? 0),
                        ...(all && confirmed ? { clearState, changedCount, needRepreview } : {}),
                        ...(locked ? { locked: true } : {}), ...(unreadable ? { unknown: true } : {}),
                        skippedOverflow: cleared.overflow || { count: 0, bytes: 0 },
                        direct: cleared.direct || [],
                        receipt: cleanupReceipt(cleared, { removedFiles, ...(cleared.removedItems === undefined ? {} : { removedItems: cleared.removedItems }),
                            needRepreview: all && (locked || unreadable) }) },
                }));
            },
            legacyPreview: async ({ body, url, send }) => {
                const dm = clearDeleteModeOf(body);
                if (dm.bad)
                    return send(400, { ok: false, why: dm.why });
                return send(200, { ok: true, data: legacyStatus(dm.mode) });
            },
            legacyClear: async ({ body, url, send }) => {
                const confirmed = body?.confirmed === true || Number(body?.confirmed) === 1;
                if (!confirmed) {
                    return send(200, { ok: false,
                        why: '旧缓存清理只接受确认后的清单（confirmed），请走预览接口重新确认',
                        data: { removed: 0, needRepreview: true } });
                }
                const dm = clearDeleteModeOf(body);
                if (dm.bad)
                    return send(400, { ok: false, why: dm.why });
                const mode = dm.mode;
                if (body && Object.prototype.hasOwnProperty.call(body, 'confirmItems')) {
                    return send(200, { ok: false,
                        why: '确认清单字段名已收敛为 items，confirmItems 不再接受。请重新预览后按 items 提交',
                        data: { removed: 0, needRepreview: true } });
                }
                const confirmedItems = Array.isArray(body?.items) ? body.items.map(record) : null;
                if (!confirmedItems?.length) {
                    return send(200, { ok: false,
                        why: '确认清单缺失，已停止（没删任何文件）。请重新预览确认',
                        data: { removed: 0, needRepreview: true } });
                }
                const v = legacyViewThrottled(true); // 新检查只负责拒绝失去资格的对象。
                const fresh = v.planned?.items || [];
                const targets = [];
                const stale = [];
                const seen = new Set();
                const previewId = typeof confirmedItems[0]?.confirmToken === 'string' ? confirmedItems[0].confirmToken.split('.')[0] : null;
                const saved = previewId == null ? undefined : legacyPreviews.get(previewId);
                const preview = saved && saved.mode === mode && saved.expires > Date.now() ? saved : null;
                for (const ci of confirmedItems) {
                    if (seen.has(ci?.id))
                        continue;
                    seen.add(ci?.id);
                    const hit = fresh.find((f) => f.id === ci?.id);
                    const hasTok = typeof ci?.confirmToken === 'string' && ci.confirmToken.length > 0;
                    const match = typeof ci.id === "string" ? preview?.items.get(ci.id) : undefined;
                    const item = hasTok && match?.confirmToken === ci.confirmToken ? match : null;
                    if (item && legacyItemStillMatches(item, hit))
                        targets.push(item);
                    else {
                        const blocked = item && (v.planned?.skipped || []).find((s) => s.path === item.lockRoot || s.path === item.path);
                        stale.push({ kind: blocked?.kind || 'changed', name: item?.name || String(ci?.name || ci?.id || ''),
                            why: !hasTok ? '这次没有确认凭据，已保留，请重新预览'
                                : !item ? '这次的确认凭据用不了（可能是旧预览），已保留，请重新预览'
                                    : blocked?.reason ? `${blocked.reason}。请重新预览`
                                        : '预览后内容已变化（同长改写也算）或清理资格已失效，已保留，请重新预览' });
                    }
                }
                if (!targets.length) {
                    return send(200, { ok: false,
                        why: '这些条目这次都没能核实，一个都没删。请重新预览确认',
                        data: { removed: 0, needRepreview: true, skipped: stale,
                            receipt: cleanupReceipt({ skipped: stale }, { removedFiles: 0, removedItems: 0, needRepreview: true }) } });
                }
                const r = clear({ items: targets }, {
                    mode, root: legacyHome(), lockTtlMs: lockTtlMs(),
                    ...cleanupProbeOf(ctx),
                });
                legacyViewAt = 0; // 清完让旧缓存视图失效，下一次 /status 看到真实结果
                invalidateCacheStat();
                const partial = r.failed.length > 0 || (r.overflow?.count || 0) > 0;
                const skippedNote = r.failed.length ? `；${r.failed.length} 项删不掉` : '';
                try {
                    ctx.logger?.info?.(`[dsh-bili-watch] 旧缓存清理：删 ${r.removed} 项 / ${r.bytes} 字节${skippedNote}`);
                }
                catch { }
                const skipped = [...stale, ...r.changed];
                return send(200, sanitizeWhyFields({ ok: !partial && !(skipped.length && r.removed === 0),
                    why: partial ? `部分失败：${r.failed.length} 项删不掉${r.overflow?.count ? `，回收站空间不足跳过 ${r.overflow.count} 项` : ''}` : undefined,
                    data: { removed: r.removed, bytes: r.bytes, failed: r.failed, skipped, needRepreview: skipped.length > 0, mode,
                        receipt: cleanupReceipt({ ...r, skipped }, { removedFiles: r.removedFiles, removedItems: r.removed, needRepreview: skipped.length > 0 }),
                        recycled: r.recycled || [], direct: r.direct || [], overflow: r.overflow || { count: 0, bytes: 0 } } }));
            },
            open: async ({ body, url, send }) => {
                const v = legacyViewThrottled(true);
                const cur = v.discovered?.currentRoot;
                const which = String(body?.which || 'current');
                let target = null;
                if (which === 'current')
                    target = cur;
                else if (which.startsWith('id:')) {
                    const want = which.slice('id:'.length);
                    const known = [...(v.discovered?.found || []), ...(v.discovered?.unreadable || [])];
                    const hit = known.find((c) => itemId(c.path) === want);
                    if (hit)
                        target = hit.path;
                    else
                        return send(410, { ok: false, why: '你点开的旧缓存位置已不在列表中（可能已刷新或清理），请重新查看后再打开' });
                }
                else if (which.startsWith('candidate:')) {
                    const n = Number(which.slice('candidate:'.length));
                    const c = (v.discovered?.found || [])[n];
                    if (c)
                        target = c.path;
                }
                if (!target || !existsSync(target)) {
                    return send(400, { ok: false, why: '只能打开当前缓存目录或面板列出的旧缓存目录，路径无效' });
                }
                try {
                    if (openDir)
                        openDir(target);
                    else if (isWin())
                        runSpawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref?.();
                    else
                        runSpawn('open', [target], { detached: true, stdio: 'ignore' }).unref?.();
                    return send(200, { ok: true, data: { opened: maskAbs(target) } });
                }
                catch (e) {
                    return send(500, { ok: false, why: `打开目录失败：${errorText(e)}` });
                }
            },
        };
    }
    return { routes, ensureCache, heldRoot: () => heldRoot, previewCache: () => previewCacheDir(cacheWant()), autoCleanCache, recordClean, lastRealClean: () => lastRealClean, cacheStat, overflow: () => lastSkippedOverflow, overflowSource: () => lastSkippedOverflowSource, legacyStatus, cacheLocationWarning, maskAbs };
}
