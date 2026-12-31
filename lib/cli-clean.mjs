function field(value, key) { return value !== null && typeof value === 'object' ? value[key] : undefined; }
export function printCleanupDetails(receipt, io) {
    // 保留项按 keptKind 分组，与 printKeptFiles 同口径（同一句谎不能从一个入口消失又从另一个入口冒出来）。
    const kept = receipt.retained.filter((item) => item.kind === 'kept');
    printKeptFiles({ keptFiles: kept.map((item) => item.name),
        keptReasons: kept.map((item) => ({ name: item.name, kind: item.keptKind || 'extra', why: item.why })) }, io);
    for (const item of receipt.retained) {
        if (item.kind === 'kept')
            continue;
        if (item.kind === 'locked' || item.kind === 'unreadable')
            io.error(`⚠ ${item.name}：${item.why}`);
        else
            io.log(`保留：${item.name}（${item.why}）`);
    }
    for (const item of (Array.isArray(receipt.emptyRemoved) ? receipt.emptyRemoved : [])) {
        io.log(`已移除空目录：${field(item, 'name')}（${field(item, 'why')}）`);
    }
    for (const item of (Array.isArray(receipt.empty) ? receipt.empty : [])) {
        io.log(`未清理空目录：${item.name}（${item.why}）`);
    }
    for (const item of receipt.changed)
        io.error(`⚠ ${item.name}：${item.why}`);
    if (field(receipt.overflow, 'count'))
        io.log(`⚠ 因回收站空间不足跳过 ${field(receipt.overflow, 'count')} 项 / ${field(receipt.overflow, 'bytes')} 字节（原位置保留）`);
    if (receipt.recycledFiles)
        io.log(`已移入回收站 ${receipt.recycledFiles} 个文件（可从回收站还原）`);
    if (receipt.directFiles)
        io.log(`已永久删除 ${receipt.directFiles} 个文件（不可恢复）`);
    if (receipt.failed.length)
        io.error('✗ 清理失败：' + receipt.failed.map((item) => `${field(item, 'name')}（${field(item, 'why')}）`).join('；'));
}
/**
 * 按 keptKind 分组打印保留项。
 *
 * 原来一行 `保留自行放入或未证文件：<名字>` 把四种完全不同的东西混成一句：
 *   · source     共享源 source.mp4 —— 有身份凭据，只是还没到可删条件（依赖批次还在）；
 *   · credential 分 P 的 meta.json —— 共享源的身份凭据；
 *   · ledger     单元 meta.json —— 账本；
 *   · extra      用户自己放进来的文件 —— 真的没凭证，要清得点名。
 * 对用户来说，前三种「点不动」是设计，第四种「点不动」才需要他操作。
 * 混成一句的后果是实测里发生的事：用户照 README 把共享源复制进 --scope-extra，被拒。
 * 所以按 kind 分组，每组给一句「这类为什么留着、想清该怎么办」。
 * 判据用结构化 kind，不匹配 why 的中文文案——改一个字就会让分组错位。
 *
 * 清理入口的权限不同，不能把面板能执行的动作提示给仅使用 --scope 的 CLI 用户。
 * 面板勾选清理共享源时，必须同时选择依赖该源的帧批次；
 * 面板整视频清理也可明确选择不保留共享源。
 *   · `clean --scope` 的任何层级都不删共享源——CLI 没有 sourceTokens 通道，
 *     CLI 需使用普通 `clean`（整根按归属清理）；先清帧批次也不会让 `--scope` 获得删除源的权限。
 *   · pN/meta.json 与单元 meta.json 在 `clean --scope` 下留、在普通 `clean` 下清，
 *     「插件自己不删」只对自动清理成立，对手动清理不成立。
 */
const KEPT_GROUPS = [
    { kind: 'source', title: '保留共享源视频（下次抽帧不用重下）',
        hint: '`clean --scope` 任何层级都不删共享源。要清它只有三条路——普通 clean（会连整个单元一起清）；面板「清空此视频全部缓存」并取消勾选「保留共享源视频」；面板按勾选范围清理时，把依赖它的帧批次一起选上，再单独勾「共享源」那一行。' },
    { kind: 'credential', title: '保留分 P 身份凭据 meta.json',
        hint: '它是这份共享源的归属凭据。`clean --scope` 不动它，普通 clean 会连它一起清；面板整视频保留源时会连它一起留。' },
    { kind: 'ledger', title: '保留单元账本',
        hint: '记录这个 BV 下过哪些产物。`clean --scope` 不动它，普通 clean 与面板整视频会连它一起清。' },
    { kind: 'extra', title: '保留自行放入或未证文件（默认不动）',
        hint: '要清：BV 范围内用 --scope-extra "缓存根相对路径" 逐项点名，面板里可勾选。' },
];
export function printKeptFiles(cleared, io) {
    const names = Array.isArray(cleared.keptFiles) ? cleared.keptFiles : [];
    if (!names.length)
        return;
    const reasons = new Map((Array.isArray(cleared.keptReasons) ? cleared.keptReasons : [])
        .filter((item) => item && typeof item.name === 'string')
        .map((item) => [item.name, { kind: item.kind || 'extra', why: item.why || '' }]));
    const buckets = KEPT_GROUPS.map((group) => ({ ...group, items: [] }));
    for (const name of names) {
        const reason = reasons.get(name) || { kind: 'extra', why: '' };
        const bucket = buckets.find((group) => group.kind === reason.kind) || buckets[buckets.length - 1];
        bucket.items.push({ name, why: reason.why });
    }
    for (const bucket of buckets) {
        if (!bucket.items.length)
            continue;
        io.log(`${bucket.title}：`);
        for (const item of bucket.items)
            io.log(`  ${item.name}${item.why ? `（${item.why}）` : ''}`);
        io.log(`  ↳ ${bucket.hint}`);
    }
}
export function cleanLockDecision(ls, forceUnknown) {
    const held = ls.live || { lockPath: ls.lockPath, owner: ls.owner };
    const readWhy = ls.state === 'unknown'
        ? ` 另有目录读不出来（${ls.code}：${ls.path}），--force-unknown 也不能绕过正在运行的任务。`
        : '';
    const action = cleanLockAction(ls, forceUnknown);
    if (action === 'refuse-live') {
        return {
            action: 'refuse-live',
            why: `正在被占用：检测到正在运行的抽帧/转写任务（锁 ${held.lockPath}，pid ${held.owner?.pid}），已取消清理。等任务跑完再清。${readWhy}`,
            data: { locked: true, ...(ls.state === 'unknown' ? { unknown: true, reason: ls.reason, code: ls.code } : {}) },
        };
    }
    if (action === 'refuse-unknown') {
        return {
            action: 'refuse-unknown',
            why: `缓存目录中有条目无法读取（${ls.code}），已拒绝。确认要清可加 --force-unknown`,
            data: { unknown: true, reason: ls.reason },
        };
    }
    return { action: 'proceed', why: '', data: {} };
}
import { readJsonOrBackup } from './config.mjs';
import { resolveCleanMode, cleanModeFailure, cleanLockAction } from './clean-policy.mjs';
// CLI's flag semantics are not HTTP request override semantics. Config validity
// and smart compatibility stay solely in recycle.
export function resolveCliCleanMode(file, ...choices) {
    let cfg = {}, problem = null;
    try {
        const got = readJsonOrBackup(file, {});
        cfg = got.value;
        problem = got.problem || null;
    }
    catch (e) {
        problem = { kind: 'read', error: String(e?.message || e) };
    }
    const decision = resolveCleanMode(cfg, problem, ...choices);
    return decision.ok ? { mode: decision.mode } : { error: '✗ ' + cleanModeFailure(decision, file) };
}
export function cleanSelection(argv, scopeRaw, all, forceUnknown) {
    const scopeFlags = argv.filter(arg => arg === '--scope' || arg.startsWith('--scope='));
    const bvScope = Boolean(scopeRaw && !/^gen-/i.test(scopeRaw.trim()));
    const extraNames = argv.flatMap((arg, i) => {
        const next = argv[i + 1];
        return arg === '--scope-extra' ? [next && !next.startsWith('--') ? next : ''] : arg.startsWith('--scope-extra=') ? [arg.slice('--scope-extra='.length)] : [];
    });
    let error = '';
    if (scopeFlags.length && (scopeFlags.length !== 1 || !scopeRaw?.trim()))
        error = '✗ 请给一个明确的 --scope 范围（没有删除任何文件）';
    else if (extraNames.length && (!bvScope || extraNames.some(name => !name.trim())))
        error = '✗ --scope-extra 必须与 BV 范围同用，每次提供一个缓存根相对文件路径（没有删除任何文件）';
    else if (scopeRaw && all)
        error = '✗ --scope 与 --all 不能同时使用：--scope 只清指定单元/批次，--all 清到只剩标记，请只给一个。';
    else if (bvScope && forceUnknown)
        error = '✗ BV 点选清理遇到读不全会保留，请去掉 --force-unknown 后重试（没有删除任何文件）';
    return { error, bvScope, extraNames };
}
