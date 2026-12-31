import { SLASH_COMMAND_NAMES, slashTarget } from './host-commands.mjs';
import { readSlashOutputValue, ambiguousBareOutput } from './slash-output.mjs';
import { COMMANDS, boolValueOf, flagKindOf, orderError, flagValueError, unacceptedFlagNames, cliOptionArgv } from './params.mjs';
import { decodeToolArgs, toolOptionEntries } from './tool-args.mjs';
const fail = (text) => ({ ok: false, text });
const outError = '--out 只接受工作区内的相对路径（不能用绝对路径、盘符、~ 或 ..）';
const unsafeOutput = (value) => /^([/\\]|[A-Za-z]:|~)|\.\./.test(value);
const SLASH_FLAGS = Object.freeze([
    // 带值（num / enum / path，形态见 FLAGS）
    'step', 'p', 'cred', 'days', 'limit', 'order', 'grid', 'out', 'ffmpeg', 'head', 'format', 'at', 'asr-max', 'key',
    // 布尔
    'full', 'verify', 'fresh', 'ocr', 'poll', 'check', 'fast', 'scene', 'mark-seen', 'no-time',
]);
const SLASH_KIND = new Map(SLASH_FLAGS.map((n) => [n, flagKindOf(n)]));
// 提示与实际支持同源：能进 KNOWN_FLAGS 的，parseCommandLine 一定收；反之一定不提示成「你是想用 X」。
const KNOWN_FLAGS = Object.freeze(SLASH_FLAGS.map((n) => `--${n}`));
export function parseCommandLine(raw) {
    const input = String(raw ?? '');
    const tokens = Array.from(input.matchAll(/\S+/g));
    const command = tokens.shift()?.[0] || '';
    const words = [];
    const opts = Object.create(null);
    const equalsValues = new Set();
    const unknownFlags = [];
    const missingValues = [];
    let badOut = false;
    let outError = '';
    let effectiveBareOut = null;
    while (tokens.length) {
        const match = tokens.shift();
        const t = match[0];
        if (!t.startsWith('--')) {
            // 非选项 token 都当位置参数收着：BV / 搜索词 / 评论条数都可能出现在选项前后
            words.push({ text: t, start: match.index, end: match.index + t.length });
            continue;
        }
        const eq = t.indexOf('=');
        const name = (eq >= 0 ? t.slice(0, eq) : t).slice(2);
        const kind = SLASH_KIND.get(name);
        if (!kind) {
            // 未知 flag 不再静默吞，收集后给拼写提示（与终端 look.mjs 对齐）
            unknownFlags.push(`--${name}`);
            continue;
        }
        if (kind === 'bool') {
            const on = eq >= 0 ? boolValueOf(t.slice(eq + 1)) : true;
            // 与 CLI 的 flagFromArgv 一致，重复布尔选项取首次出现的值。
            if (!(name in opts))
                opts[name] = on;
            continue;
        }
        let value, valueStart, valueEnd, bareOut = null;
        if (eq >= 0) {
            value = t.slice(eq + 1);
            valueStart = match.index + eq + 1;
            valueEnd = match.index + t.length;
        }
        else if (tokens.length && !tokens[0][0].startsWith('--')) {
            const v = tokens.shift();
            value = v[0];
            valueStart = v.index;
            valueEnd = v.index + value.length;
        }
        else {
            missingValues.push('--' + name);
            continue;
        }
        if (name === 'out') {
            const decoded = readSlashOutputValue(input, valueStart, valueEnd);
            if (decoded.error)
                outError = decoded.error;
            else {
                value = decoded.value;
                while (tokens.length && tokens[0].index < decoded.end)
                    tokens.shift();
                if (!decoded.quoted && value)
                    bareOut = { optionStart: match.index, end: decoded.end };
            }
        }
        // 斜杠命令层与工具层同一口径：--out 只允许工作区内的相对路径
        if (name === 'out' && unsafeOutput(value)) {
            badOut = true;
            continue;
        }
        // 与 CLI 的 optFromArgv 一致，首个等号值优先，否则取首个空格值。
        if (!(name in opts) || (eq >= 0 && !equalsValues.has(name))) {
            opts[name] = value;
            if (name === 'out')
                effectiveBareOut = bareOut;
        }
        if (eq >= 0)
            equalsValues.add(name);
    }
    const { bv = '', count = '', targetError = '' } = slashTarget(command, input, words);
    return { command, bv, count, opts, badOut, unknownFlags, missingValues, targetError: outError || ambiguousBareOutput(command, input, words, effectiveBareOut ? [effectiveBareOut] : [], Boolean(opts.out)) || targetError };
}
// 斜杠入口的 G06 严格校验：值域（与 CLI/工具共用 flagValueError）+ 命令接受度。
// 未知 flag / 缺值仍由 lookup 报（parseCommandLine 已收集），这里只管已解析出来的已知参数。
// 与 CLI 的 warn-only 不同：斜杠入口在 spawn 之前直接拒绝，别把无效参数交给子进程。
function slashArgsError(command, opts) {
    const errors = [];
    for (const [name, value] of Object.entries(opts)) {
        if (SLASH_KIND.get(name) === 'bool')
            continue;
        const bad = flagValueError(name, value);
        if (bad)
            errors.push(bad);
    }
    const unaccepted = unacceptedFlagNames(command, Object.keys(opts).filter((n) => SLASH_KIND.has(n)), { entry: 'slash' });
    if (unaccepted.length)
        errors.push(`command=${command} 不接受参数 ${unaccepted.map((n) => `--${n}`).join('、')}`);
    return errors.join('；');
}
// 编辑距离（Levenshtein 简化）：给未知 flag 找最像的已知 flag，距离 ≤2 才提示「你是想用 X 吗」
function suggestFlag(unknown) {
    let best = null;
    let bestDist = Infinity;
    for (const k of KNOWN_FLAGS) {
        const a = unknown.replace(/^--/, '');
        const b = k.replace(/^--/, '');
        if (!a || !b)
            continue;
        const m = a.length;
        const n = b.length;
        const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
        for (let j = 0; j <= n; j++)
            dp[0][j] = j;
        for (let i = 1; i <= m; i++)
            for (let j = 1; j <= n; j++)
                dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (dp[m][n] < bestDist) {
            bestDist = dp[m][n];
            best = k;
        }
    }
    // 自指不算建议：表里不再有 CLI 专属词之后，这条仍然要防「未知参数 X，你是想用 X 吗」。
    if (bestDist <= 2 && best && best !== unknown)
        return `未知参数 ${unknown}，你是想用 ${best} 吗`;
    return `未知参数 ${unknown}`;
}
function plan(entry, command, bv, count, options, extra) {
    if (!command || !SLASH_COMMAND_NAMES.includes(command))
        return fail('用法：/bili <' + SLASH_COMMAND_NAMES.join('|') + '> <BV> [--step 2] [--cred 凭证路径]');
    return { ok: true, request: { entry, command, bv, options, argv: command === 'clean' ? ['clean'] : [command, ...(bv ? [bv] : []), ...(count ? [count] : []), ...extra] } };
}
export function slashRequest(raw) {
    const rawInput = String(raw ?? '').trim();
    const { command, bv, count, opts, badOut, unknownFlags, missingValues, targetError } = parseCommandLine(rawInput);
    const orderBad = orderError(opts.order);
    if (orderBad)
        return fail(orderBad);
    if (command === 'clean' && rawInput !== 'clean')
        return fail('未执行清理。/bili clean 只支持无参数的全局普通清理。请在面板选择清理范围，或在命令行使用 bili-watch clean 加参数。');
    const slashBad = slashArgsError(command, opts);
    if (slashBad)
        return fail(slashBad);
    if (targetError && !unknownFlags.length && !missingValues.length && !badOut)
        return fail(targetError);
    if (badOut)
        return fail(outError);
    if (unknownFlags.length)
        return fail(unknownFlags.map(flag => command === 'sheet' && COMMANDS.sheet.accepts.some(n => '--' + n === flag)
            ? '斜杠 sheet 不支持 ' + flag + '；请在命令行使用 bili-watch sheet。本次未执行。' : suggestFlag(flag)).join('；'));
    if (missingValues.length)
        return fail(missingValues.map(m => m + ' 需要一个值（写成 ' + m + ' 值 或 ' + m + '=值）').join('；'));
    return plan('slash', command, bv, count, opts, cliOptionArgv(command, Object.entries(opts)));
}
export function toolRequest(raw) {
    const input = decodeToolArgs(raw);
    if ('error' in input)
        return fail(input.error);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return fail('工具参数必须是一个对象');
    const options = raw;
    const command = options.command;
    if (typeof command !== 'string')
        return fail('command 必须是字符串');
    if (typeof options.out === 'string' && unsafeOutput(options.out.trim()))
        return fail(outError);
    return plan('tool', command, input.bv, input.count, options, ['--quiet', ...cliOptionArgv(command, toolOptionEntries(options))]);
}
