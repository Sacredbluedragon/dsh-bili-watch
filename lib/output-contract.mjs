// 命令输出契约。
//
// 唯一事实源：每个「命令 × 源路由」在这里声明成功格式、默认格式、失败回执能力、
//   --out 的产物类型与成功格式配对、失败回执写文件的许可，以及校验/告警规则。
// 入口（tools/look.mjs）在开工前求值一次；告警、用法校验、分派和失败出口都消费
//   同一份 plan，不在命令里各留一套判断。
//
// 本模块是纯函数：不读环境、不碰盘、不 import 状态模块。
// 路径算法（默认落点、目录/后缀/黑名单）仍在 lib/default-out.mjs 与 cli-io.mjs。
export const OUTPUT_FLAG_NAMES = Object.freeze(['format', 'out']);
export const FAILURE_FORMATS = Object.freeze(['json', 'md']);
export const OUTPUT_FORMATS = Object.freeze(['text', 'json', 'md']);
export const OUT_KINDS = Object.freeze(['ignore', 'none', 'dir', 'file-data', 'file-image', 'reject']);
const fixed = (outKind = 'ignore') => ({
    success: null,
    defaultFormat: 'text',
    fail: ['json', 'md'],
    out: { kind: outKind, pair: null },
    allowFailureWrite: false,
    formatCode: 2,
    pairCode: 2,
});
// login / help / clean 不接入统一失败回执协议（fail=[]），被忽略的 --format 只走忽略告警。
const fixedNoFail = (outKind = 'ignore') => ({ ...fixed(outKind), fail: [] });
const dataRule = ({ success, pair, formatCode, pairCode, allowFailureWrite = false, outKind = 'file-data' }) => ({
    success,
    defaultFormat: 'text',
    fail: ['json', 'md'],
    out: { kind: outKind, pair },
    allowFailureWrite,
    formatCode,
    pairCode,
});
// C07 规则表。route 只有 bilibili / generic / local 三种；commands 不吃的路由在校验入口归一。
const listRoute = () => ({ bilibili: dataRule({
        success: ['text', 'json'], pair: ['json'], formatCode: 1, pairCode: 1, allowFailureWrite: true,
    }) });
const listExportRules = { comments: listRoute(), danmaku: listRoute() };
export function isListExportCommand(cmd) {
    return typeof cmd === 'string' && Object.hasOwn(listExportRules, cmd);
}
const RULES = {
    login: { bilibili: fixedNoFail('ignore') },
    help: { bilibili: fixedNoFail('ignore') },
    search: { bilibili: fixed('ignore') },
    hot: { bilibili: fixed('ignore') },
    peek: { bilibili: fixed('ignore') },
    view: { bilibili: fixed('ignore'), generic: fixed('ignore') },
    sub: {
        bilibili: dataRule({
            success: ['text', 'srt', 'json', 'md', 'txt'],
            pair: ['srt', 'json', 'md', 'txt'],
            formatCode: 1, pairCode: 1, allowFailureWrite: true,
        }),
    },
    ...listExportRules,
    asr: {
        bilibili: fixed('ignore'),
        generic: dataRule({
            success: ['text', 'json', 'md'],
            pair: ['json', 'md'],
            formatCode: 2, pairCode: 2, allowFailureWrite: false,
        }),
    },
    frames: {
        bilibili: {
            success: ['text', 'json'],
            defaultFormat: 'text',
            fail: ['json', 'md'],
            out: { kind: 'dir', pair: null },
            allowFailureWrite: false,
            formatCode: 2, pairCode: 2,
        },
        generic: {
            success: null,
            defaultFormat: 'text',
            fail: ['json', 'md'],
            out: { kind: 'reject', pair: null },
            allowFailureWrite: false,
            formatCode: 2, pairCode: 2,
        },
    },
    sheet: {
        bilibili: dataRule({
            success: ['text', 'json'], pair: null,
            formatCode: 2, pairCode: 2, outKind: 'file-image',
        }),
    },
    substrip: {
        bilibili: dataRule({
            success: ['text', 'json'], pair: null,
            formatCode: 2, pairCode: 2, outKind: 'file-image',
        }),
    },
    ocr: {
        bilibili: dataRule({
            success: ['text', 'json'], pair: null,
            formatCode: 2, pairCode: 2, allowFailureWrite: true, outKind: 'file-data',
        }),
    },
    text: {
        bilibili: dataRule({
            success: ['text', 'json', 'md'], pair: ['json', 'md'],
            formatCode: 1, pairCode: 1, allowFailureWrite: true,
        }),
        generic: dataRule({
            success: ['text', 'json', 'md'], pair: ['json', 'md'],
            formatCode: 1, pairCode: 2, allowFailureWrite: false,
        }),
    },
    local: {
        local: dataRule({
            success: ['text', 'json'], pair: ['json'],
            formatCode: 1, pairCode: 1, allowFailureWrite: false,
        }),
    },
    clean: { bilibili: fixedNoFail('ignore') },
    doctor: {
        bilibili: dataRule({
            success: ['text', 'json'], pair: null, outKind: 'ignore',
            formatCode: 2, pairCode: 2,
        }),
    },
};
/** 规则表只读副本（测试用；业务代码请走 evaluateOutputPlan）。 */
export const OUTPUT_RULES = RULES;
/** 与 cli-io 的 opt() 同口径（--x=v 优先；否则 --x 后一个不以 -- 开头的词）。 */
export function rawFlagValue(argv, name) {
    const list = Array.isArray(argv) ? argv : [];
    const eq = list.find((a) => typeof a === 'string' && a.startsWith(`--${name}=`));
    if (eq)
        return eq.slice(name.length + 3);
    const i = list.indexOf(`--${name}`);
    return i >= 0 && list[i + 1] && !String(list[i + 1]).startsWith('--') ? list[i + 1] : undefined;
}
function hasFlagToken(argv, name) {
    const list = Array.isArray(argv) ? argv : [];
    return list.some((a) => typeof a === 'string' && (a === `--${name}` || a.startsWith(`--${name}=`)));
}
/**
 * 把命令的源路由归一成契约里的路由名。
 * 只有 view / asr / frames / text 支持通用 URL；其它命令即便拿了 URL 也仍按 B 站规则
 *   （随后由 runGeneric 的既有分支报「仅支持 B 站」）；local 命令恒为 local。
 */
export function ruleRouteOf(cmd, sourceRoute = '') {
    if (cmd === 'local')
        return 'local';
    if (cmd === 'view' || cmd === 'asr' || cmd === 'frames' || cmd === 'text') {
        return sourceRoute === 'generic' ? 'generic' : 'bilibili';
    }
    return 'bilibili';
}
export function ruleFor(cmd, route = 'bilibili') {
    const table = RULES[cmd];
    if (!table)
        return null;
    return table[route] || table.bilibili || table.local || null;
}
function ruleOutKind(rule) { return rule?.out?.kind || 'ignore'; }
function rulePair(rule) { return rule?.out?.pair ?? null; }
/**
 * 命令是否有「单文件形态」的 --out（产物是文件：数据文件或成图）。
 * 给 default-out 的兼容名单与入口形态闸共用；角标说明：asr 只有通用路由才有文件 out。
 */
export function hasFileOut(cmd) {
    const table = RULES[cmd];
    if (!table)
        return false;
    return Object.values(table).some((r) => ['file-data', 'file-image'].includes(ruleOutKind(r)));
}
/** 成图命令名单（产物必须是图片）：由规则表派生，default-out 不再维护第二份。 */
export function pictureOutCommands() {
    return Object.keys(RULES).filter((cmd) => Object.values(RULES[cmd]).some((r) => ruleOutKind(r) === 'file-image'));
}
/** 单文件 --out 命令名单（含数据文件与成图）：由规则表派生。 */
export function singleFileOutCommands() {
    return Object.keys(RULES).filter((cmd) => hasFileOut(cmd));
}
function labelOfFormat(fmt) {
    return fmt === 'json' ? 'JSON' : fmt === 'md' ? 'Markdown' : fmt;
}
function domainText(list) { return list.join('|'); }
/**
 * 求值入口的「命令 × 路由 × argv」输出计划。
 *
 * 返回对象（一次求值，供告警/校验/分派/失败出口共用）：
 *   known / rule / successFormats / defaultFormat / format / formatRaw / formatGiven
 *   failureFormat            显式 --format 且属于失败回执格式时的小写值，否则 ''
 *   outRaw / outGiven / outKind / pairFormats / outPresent
 *   allowFailureWrite / failureWrite
 *   errors: [{ kind:'format'|'pair', code:1|2, message }]（入口可按优先级决定是否采用）
 *   warnings: string[]（真正被忽略的参数/固定文本路由的提示）
 */
export function evaluateOutputPlan({ cmd, route = 'bilibili', argv = [] } = {}) {
    const c = cmd === '--help' ? 'help' : cmd;
    const formatRawValue = rawFlagValue(argv, 'format');
    const formatGiven = hasFlagToken(argv, 'format');
    const formatRaw = formatGiven ? String(formatRawValue ?? '') : '';
    const formatLower = formatRaw.toLowerCase();
    const outRawValue = rawFlagValue(argv, 'out');
    const outGiven = hasFlagToken(argv, 'out');
    const outRaw = outGiven ? String(outRawValue ?? '').trim() : '';
    const outPresent = outGiven && outRaw !== '';
    const rule = ruleFor(c ?? '', route);
    const table = RULES[c ?? ''];
    const known = Boolean(rule);
    const failFormats = rule?.fail || ['json', 'md'];
    const successFormats = rule?.success ?? null;
    const defaultFormat = rule?.defaultFormat || 'text';
    const outKind = ruleOutKind(rule);
    const pairFormats = rulePair(rule);
    const failureFormat = failFormats.includes(formatLower) ? formatLower : '';
    let effectiveFormat = defaultFormat;
    const errors = [];
    let formatErr = null;
    if (successFormats && formatLower !== '') {
        if (successFormats.includes(formatLower))
            effectiveFormat = formatLower;
        else {
            effectiveFormat = '';
            formatErr = {
                kind: 'format', code: rule?.formatCode ?? 2,
                message: `不支持 --format ${formatLower}；${c} 可选 ${domainText(successFormats)}`,
            };
        }
    }
    // sub 保持既有优先级「先配对后格式值」；其余命令先格式值后配对。
    //   配对判定用 effectiveFormat（非法格式时为 ''，同样触发缺失合法配对）。
    let pairErr = null;
    const pairNeeded = known && outPresent && successFormats && pairFormats !== null;
    if (pairNeeded && (c === 'sub' ? (Boolean(formatErr) || !pairFormats.includes(effectiveFormat)) : (!formatErr && !pairFormats.includes(effectiveFormat)))) {
        const genericPair = route === 'generic' && (c === 'text' || c === 'asr');
        let message;
        if (genericPair)
            message = `通用 URL 的 ${c} 使用 --out 时必须配合 --format ${pairFormats.join('|')}（纯文本只输出到标准输出）`;
        else if (c === 'sub')
            message = `使用 --out 时需指定 --format（${pairFormats.join('|')}）；纯文本结果会直接打印到标准输出`;
        else if (isListExportCommand(c))
            message = `--out 需配合 --format ${pairFormats.join('|')}；纯文本会直接打印到标准输出，不落盘`;
        else if (c === 'text')
            message = `--out 需配合 --format（${pairFormats.join('|')}）；纯文本会直接打印到标准输出`;
        else if (c === 'local')
            message = `local 的 --out 必须配 --format ${pairFormats.join('|')}（纯文本直接看 stdout，不必落盘）`;
        else
            message = `--out 需配合 --format ${pairFormats.join('|')}；纯文本结果不会写入文件`;
        pairErr = { kind: 'pair', code: genericPair ? 2 : (rule?.pairCode ?? 1), message };
    }
    if (c === 'sub') {
        if (pairErr)
            errors.push(pairErr);
        if (formatErr)
            errors.push(formatErr);
    }
    else {
        if (formatErr)
            errors.push(formatErr);
        if (pairErr)
            errors.push(pairErr);
    }
    const warnings = [];
    if (known && successFormats === null && formatGiven && formatLower) {
        if (failureFormat) {
            warnings.push(`--format ${formatLower}：成功仍输出纯文本，只有走统一失败出口时才返回 ${labelOfFormat(formatLower)} 回执`);
        }
        else if (failFormats.length) {
            warnings.push(`不接受 --format ${formatLower}；成功仍输出纯文本（只有走统一失败出口时才返回 ${failFormats.join(' / ')} 回执，已按忽略处理）`);
        }
        else {
            warnings.push(`本命令没有统一失败出口，不接受 --format ${formatLower}（成功仍为固定文本，已按忽略处理）`);
        }
    }
    if (known && outKind === 'ignore' && outGiven) {
        warnings.push('本命令不接受 --out（不用于写文件，已按忽略处理；路径仍会经过安全检查）');
    }
    const failureWrite = Boolean(known && rule?.allowFailureWrite && outPresent && failureFormat &&
        successFormats && successFormats.includes(failureFormat) &&
        (pairFormats === null || pairFormats.includes(failureFormat)));
    return {
        known,
        cmd: c,
        route: known && table?.[route] ? route : (route === 'generic' ? 'bilibili' : route),
        rule,
        successFormats,
        defaultFormat,
        failFormats,
        formatRaw,
        formatGiven,
        format: effectiveFormat || defaultFormat,
        formatValid: successFormats ? Boolean(effectiveFormat) : true,
        failureFormat,
        outRaw,
        outGiven,
        outPresent,
        outKind,
        pairFormats,
        allowFailureWrite: Boolean(rule?.allowFailureWrite),
        failureWrite,
        errors,
        warnings,
    };
}
/** 命令可声明的成功格式并集（文档/宿主机描述辅助）。 */
export function successFormatsOf(cmd) {
    const table = RULES[cmd === '--help' ? 'help' : cmd];
    if (!table)
        return [];
    const set = new Set();
    for (const r of Object.values(table))
        for (const f of (r.success || []))
            set.add(f);
    return [...set];
}
/** 把命令的规则压成一行文字（HELP/工具描述/README 校验的派生源）。 */
export function describeCommand(cmd) {
    const table = RULES[cmd === '--help' ? 'help' : cmd];
    if (!table)
        return null;
    return Object.fromEntries(Object.entries(table).map(([route, r]) => [route, {
            success: r.success ? [...r.success] : null,
            defaultFormat: r.defaultFormat,
            failFormats: [...r.fail],
            outKind: ruleOutKind(r),
            outPair: r.out.pair ? [...r.out.pair] : null,
            allowFailureWrite: r.allowFailureWrite,
        }]));
}
function routeLabel(route) { return route === 'generic' ? '通用 URL' : route === 'local' ? '本地' : 'B 站'; }
function routeTagOf(cmd, route, table) {
    return Object.keys(table).length > 1 && route !== 'bilibili' ? `（${routeLabel(route)}）` : '';
}
function fixedRouteLabel(cmd, route, table) {
    return Object.keys(table).length > 1 ? `${cmd}（${routeLabel(route)}）` : cmd;
}
function allFailureFormats() {
    const set = new Set();
    for (const table of Object.values(RULES))
        for (const r of Object.values(table))
            for (const f of (r.fail || []))
                set.add(f);
    return [...set];
}
/** 生成 HELP 的格式段（按规则表派生，不手写第二份）。 */
export function helpFormatSection() {
    const lines = [];
    const failDomain = allFailureFormats();
    lines.push('  --format：大小写不敏感（规范化为小写；`--format=值` 与 `--format 值` 等价）。');
    lines.push(`            只改变成功输出的形态；是否产生失败回执另看该路由是否声明了失败回执格式（${failDomain.length ? failDomain.join(' / ') : '无'}）。`);
    const fixedNoFail = [];
    const fixedWithFail = [];
    for (const cmd of Object.keys(RULES)) {
        const table = RULES[cmd];
        for (const [route, r] of Object.entries(table)) {
            if (r.success === null) {
                const label = fixedRouteLabel(cmd, route, table);
                if (r.fail.length)
                    fixedWithFail.push(label);
                else
                    fixedNoFail.push(label);
                if (cmd === 'help')
                    continue;
                const failText = r.fail.length ? `${r.fail.join('|')} 仅作统一失败回执` : '无统一失败回执';
                const rejectText = ruleOutKind(r) === 'reject' ? '；--out 仍拒（通用 URL 不写目录）' : '';
                lines.push(`  ${label}：成功为文本，不接受 --format（${failText}）${rejectText}。`);
                continue;
            }
            const tag = routeTagOf(cmd, route, table);
            const label = `${cmd}${tag}`;
            let line = `  ${label}：成功 ${r.success.join('|')}（默认 ${r.defaultFormat}）`;
            if (ruleOutKind(r) === 'file-data')
                line += `；--out 为文件${rulePair(r) ? `（需配 ${r.out.pair?.join('|')}）` : ''}`;
            else if (ruleOutKind(r) === 'file-image')
                line += '；--out 为图片文件（后缀限 .jpg/.jpeg/.png/.webp/.bmp）';
            else if (ruleOutKind(r) === 'dir')
                line += '；--out 为输出目录';
            if (r.fail.length)
                line += `；失败回执 ${r.fail.join('|')}`;
            lines.push(line + '。');
        }
    }
    if (fixedNoFail.length)
        lines.push(`  固定文本且无统一失败出口（${fixedNoFail.join(' / ')}）：--format 按忽略告警。`);
    if (fixedWithFail.length)
        lines.push(`  固定文本路由（${fixedWithFail.join(' / ')}）不因 --format 改变成功输出；失败回执只在走统一失败出口时产生，其余 --format 值按忽略告警。`);
    return lines.join('\n');
}
export function ocrJsonTarget(format, explicitOut) {
    return format.toLowerCase() === 'json' && /\.json$/i.test(explicitOut) ? explicitOut : '';
}
const ocrFileHint = "BV ocr 显式 --format json 且 --out 以 .json 结尾（大小写不敏感）时，有正文才将同一份成功 JSON 写入目标；零字保留旧文件。.txt 仍写正文并另存同名 JSON 副本。";
/** 生成 HELP 的 --out 段（按规则表派生）。 */
export function helpOutSection() {
    const lines = [
        '  --out：以下由规则表派生（单文件命令只接受文件路径，不接受目录或以分隔符结尾；frames 的 --out 是目录）。',
        '         显式 --out 落在不经缓存边界的路径；系统目录仍一律拒绝。',
    ];
    const fileRules = [];
    const imageRules = [];
    const dirRules = [];
    const rejectRules = [];
    const ignoreRules = [];
    for (const cmd of Object.keys(RULES)) {
        const table = RULES[cmd];
        for (const [route, r] of Object.entries(table)) {
            const k = ruleOutKind(r);
            const tag = routeTagOf(cmd, route, table);
            if (k === 'ignore' || k === 'none') {
                ignoreRules.push(`${cmd}${tag}`);
                continue;
            }
            if (k === 'file-data') {
                const p = rulePair(r);
                fileRules.push(`${cmd}${tag}${p ? ` 配 ${p.join('|')}` : ' 任意成功格式'}`);
            }
            else if (k === 'file-image')
                imageRules.push(`${cmd}${tag}`);
            else if (k === 'dir')
                dirRules.push(`${cmd}${tag}`);
            else if (k === 'reject')
                rejectRules.push(`${cmd}${tag}`);
        }
    }
    if (fileRules.length)
        lines.push(`         --out 为数据文件：${fileRules.join('；')}。数据文件不套图片后缀表（例如 ocr 的 --out 可用任意后缀，如 .zzz 合法）。`);
    lines.push("         " + ocrFileHint);
    if (imageRules.length)
        lines.push(`         ${imageRules.join(' / ')} 的 --out 是图片文件，只允许 .jpg/.jpeg/.png/.webp/.bmp（无后缀/其它后缀拒绝）。`);
    if (dirRules.length)
        lines.push(`         ${dirRules.join(' / ')} 的 --out 是输出目录；已存在的普通文件拒绝。`);
    if (rejectRules.length)
        lines.push(`         ${rejectRules.join(' / ')} 拒绝 --out。`);
    if (ignoreRules.length)
        lines.push(`         不具备文件产物能力的路由（${ignoreRules.join(' / ')}）--out 不用于写文件（路径仍过黑名单检查）。`);
    const failureWriteRules = [];
    for (const cmd of Object.keys(RULES)) {
        const table = RULES[cmd];
        for (const [route, r] of Object.entries(table)) {
            if (!r.allowFailureWrite)
                continue;
            const inter = (r.success || []).filter((f) => r.fail.includes(f) && (r.out.pair === null || r.out.pair.includes(f)));
            if (inter.length)
                failureWriteRules.push(`${cmd}${routeTagOf(cmd, route, table)}（${inter.join('|')}）`);
        }
    }
    lines.push(`         失败回执写文件：只限 ${failureWriteRules.length ? failureWriteRules.join(' / ') : '无'} 的原有源失败及外层异常，且 --out 已通过检查、`);
    lines.push('            --format 显式属于该路由的成功格式与失败回执格式交集（如 comments 坏源 md 不再覆盖文件）；');
    lines.push('           拒绝、缺参、命令自行返回与通用 asr 失败均不写文件。成功写失败不会向同一目标补写错误。');
    lines.push('         显式 --out 指向的已有文件可能被成功产物或允许的失败回执覆盖；失败回执写入先写同目录临时文件再替换，写失败保留旧文件并回退 stdout（此原子替换/保留旧文件承诺只适用于失败回执，成功产物不承诺原子替换）。');
    return lines.join('\n');
}
/** 命令的参数后缀（HELP 示例与缺参提示共用；由规则表派生）。 */
export function usageSuffix(cmd, route = 'bilibili') {
    const r = ruleFor(cmd, route);
    if (!r || r.success === null)
        return '';
    let s = ` [--format ${r.success.join('|')}]`;
    if (['file-data', 'file-image'].includes(ruleOutKind(r))) {
        const p = rulePair(r);
        s += ` [--out 文件${p ? `（配 ${p.join('|')}）` : ''}]`;
    }
    else if (ruleOutKind(r) === 'dir')
        s += ' [--out 目录]';
    return s;
}
/** 宿主工具 schema 的格式描述（index.js 用；与规则表同源）。 */
export function toolFormatDescription(cmd) {
    const table = RULES[cmd];
    if (!table)
        return '不支持 --format';
    const parts = [];
    const fails = new Set();
    for (const [route, r] of Object.entries(table)) {
        for (const f of (r.fail || []))
            fails.add(f);
        if (r.success === null)
            continue;
        const tag = route === 'generic' ? '通用 URL ' : route === 'local' ? '本地 ' : '';
        parts.push(`${tag}成功 ${r.success.join('|')}（默认 ${r.defaultFormat}）`);
    }
    const failText = fails.size ? [...fails].join('|') : '无';
    if (!parts.length) {
        return fails.size
            ? `固定文本输出：不接受 --format 改变成功输出（${failText} 只用于统一失败回执）`
            : '固定文本输出：不接受 --format 改变成功输出（无统一失败回执）';
    }
    return parts.join('；') + `；格式大小写不敏感；失败回执支持 ${failText}（仅显式给出时）`;
}
/** 宿主工具 schema 的 out 描述（index.js 用；与规则表同源）。 */
export function toolOutDescription(cmd) {
    const table = RULES[cmd];
    if (!table)
        return '不支持 --out';
    const parts = [];
    for (const [route, r] of Object.entries(table)) {
        const k = ruleOutKind(r);
        if (k === 'ignore' || k === 'none')
            continue;
        const p = rulePair(r);
        const tag = route === 'generic' ? '通用 URL：' : '';
        if (k === 'file-data')
            parts.push(`${tag}文件路径（${p ? `配合 --format ${p.join('|')}` : '任意成功格式均可'}；不得是目录或以分隔符结尾）`);
        else if (k === 'file-image')
            parts.push(`${tag}图片文件（后缀 .jpg/.jpeg/.png/.webp/.bmp；不得是目录）`);
        else if (k === 'dir')
            parts.push(`${tag}输出目录（不接受已存在的普通文件）`);
        else if (k === 'reject')
            parts.push(`${tag}拒绝 --out`);
    }
    if (cmd === 'ocr')
        parts.push(ocrFileHint);
    return parts.length ? parts.join('；') : '本命令不写文件（--out 不生效，仍检查路径黑名单）';
}
/** index.js 斜杠命令提示用（规则派生短句）。 */
export function slashOutputHint() {
    const parts = [];
    for (const cmd of Object.keys(RULES)) {
        const table = RULES[cmd];
        for (const [route, r] of Object.entries(table)) {
            const k = ruleOutKind(r);
            if (!['file-data', 'file-image', 'dir', 'reject'].includes(k))
                continue;
            const tag = routeTagOf(cmd, route, table);
            if (k === 'file-data') {
                const p = rulePair(r);
                parts.push(`${cmd}${tag} 配 ${p ? p.join('|') : '任意成功格式'}`);
            }
            else if (k === 'file-image')
                parts.push(`${cmd}${tag} 须图片后缀`);
            else if (k === 'dir')
                parts.push(`${cmd}${tag} 为目录`);
            else if (k === 'reject')
                parts.push(`${cmd}${tag} 拒绝 --out`);
        }
    }
    const failDomain = allFailureFormats();
    return '输出参数：--format 控制成功输出格式（大小写不敏感；各命令可选值见说明；失败回执仅显式 ' + (failDomain.join('|') || '无') + '）；' +
        '--out：' + parts.join('，') + '；不写文件的路由忽略；显式文件失败回执只覆盖既有白名单路由的源失败/外层异常';
}
