import { NEXT_STEP_PREFIX } from './consts.mjs';
import { cutCp } from './keys.mjs';
import { describeUnconfirmedExport, extractWrittenPath } from './written-path.mjs';
import { projectSuccessfulOutput } from './host-diagnostics.mjs';
import { heldNoticeLines, localFailurePreview } from './host-budget.mjs';
import { deliverHeld } from './held-storage.mjs';
import { collectSecretValues, sanitizeDiagText, sanitizeWhy, DIAG_BUDGETS } from './diag.mjs';
export function splitNextStep(command, err) {
    if (command !== 'text')
        return { nextStep: [], restErr: String(err || '') };
    const nextStep = [];
    const rest = [];
    for (const line of String(err || '').split(/\r?\n/)) {
        if (line.trim().startsWith(NEXT_STEP_PREFIX))
            nextStep.push(line.trim());
        else
            rest.push(line);
    }
    return { nextStep, restErr: rest.join('\n').trim() };
}
/** A complete child JSON representation is not a confirmed export. Keep the
 * failure in the same command-json object; diagnostics use its prose slot. */
function failureDocument(command, out) {
    try {
        const payload = JSON.parse(out);
        if (!payload || typeof payload !== 'object' || Array.isArray(payload))
            return null;
        const shape = payload;
        const ordinary = command === 'ocr' && shape.source === 'ocr' && typeof shape.ok === 'boolean' && Array.isArray(shape.prose) && shape.prose.every((v) => typeof v === 'string');
        // The CLI's typed failure envelope is source:error, not source:ocr.
        const exception = shape.source === 'error' && shape.ok === false && shape.text === null && shape.empty === true && typeof shape.reason === 'string' && typeof shape.why === 'string';
        const blocked = command === 'danmaku' && shape.source === 'danmaku' && shape.ok === false && shape.reason === 'danmaku-blocked-or-empty' && shape.count === 0 && Array.isArray(shape.items) && !shape.items.length && typeof shape.bv === 'string' && typeof shape.cid === 'number' && !!shape.video && typeof shape.video === 'object';
        if (!ordinary && !exception && !blocked)
            return null;
        return payload;
    }
    catch {
        return null;
    }
}
function commandFailureJson(command, out, diagnostic, secrets) {
    const payload = failureDocument(command, out);
    if (!payload)
        return null;
    // Preserve fields and their types. Sanitize string values before serialization,
    // never sanitize or clip the serialized syntax.
    const body = JSON.parse(JSON.stringify(payload, (_key, value) => typeof value === 'string' ? sanitizeDiagText(value, secrets) : value));
    const document = body.source === 'error' ? { ...body, ok: false, why: [body.why, diagnostic].filter(Boolean).join(String.fromCharCode(10)) } : body.source === 'danmaku' ? { ...body, note: diagnostic } : { ...body, ok: false, prose: [...body.prose, diagnostic] };
    return { command, document, diagnostic };
}
function boundedFailureJson(f, cap) {
    const pretty = JSON.stringify(f.document, null, 2);
    if (pretty.length <= cap)
        return pretty;
    const compact = JSON.stringify(f.document);
    if (compact.length <= cap)
        return compact;
    // Large failed output must not claim persistence or become half JSON.
    // Keep useful metadata when it fits and explicitly mark omissions.
    const notice = '本次' + (f.command === 'danmaku' ? '弹幕' : 'OCR') + '未确认成功；部分正文/诊断字段因预算省略，本次失败输出未落盘。';
    const make = (message) => {
        if (f.document.source === 'error' || f.command === 'danmaku')
            return { ok: false, source: 'error', timeline: { exact: false, source: 'error' }, text: null, empty: true, reason: f.document.reason, why: notice + String.fromCharCode(10) + message };
        return { ok: false, source: 'ocr', prose: [notice, message] };
    };
    const useful = JSON.stringify({ ...make(f.diagnostic), video: f.document.video, chars: f.document.chars, offline: f.document.offline });
    if (useful.length <= cap)
        return useful;
    const reduced = JSON.stringify(make(f.diagnostic));
    if (reduced.length <= cap)
        return reduced;
    const chars = Array.from(f.diagnostic);
    let lo = 0, hi = chars.length;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (JSON.stringify(make(chars.slice(0, mid).join(''))).length <= cap)
            lo = mid;
        else
            hi = mid - 1;
    }
    return JSON.stringify(make(chars.slice(0, lo).join('')));
}
export function projectCompletion(r, request) {
    const { command, argv: args } = request;
    const extra = args;
    const secrets = collectSecretValues(args);
    const failed = r.code !== 0;
    const err = String(r.err || '').trim();
    let out = String(r.out || '').trim();
    // 已迁移命令（含非导出调用）绝不回读人话；sub/text 等旧出口仍保留原语义。
    const outWrittenPath = failed ? null : (r.listExport || r.bvTextExport || command === 'local') ? r.exportPath : extractWrittenPath(err);
    // Keep success-body diagnostics in the existing typed slot when possible.
    // Failures and explicit file receipts retain the established rendering.
    let warnLines = [];
    if (!failed)
        ({ out, warnLines } = projectSuccessfulOutput(command, extra, out, err));
    // OCR --format json is the existing command-json object, even with --out.
    // Put the verified V1 path in its normal prose array, not outside the JSON.
    // For sub/text explicit data files stdout may be empty; retain text receipt.
    let structuredExport = false;
    if (outWrittenPath && r.bvTextExport && command === 'ocr' && extra.some((x, i) => x === '--format' && /^json$/i.test(extra[i + 1] ?? ''))) {
        try {
            const payload = JSON.parse(out);
            if (payload && typeof payload === 'object' && 'ok' in payload && payload.ok === true && 'source' in payload && payload.source === 'ocr' && 'prose' in payload && Array.isArray(payload.prose) && payload.prose.every((x) => typeof x === 'string')) {
                const confirmed = '结果已写入 ' + outWrittenPath;
                if (!payload.prose.includes(confirmed))
                    payload.prose.push(confirmed);
                out = JSON.stringify(payload, null, 2);
                structuredExport = true;
            }
        }
        catch { }
    }
    const parts = [];
    if (r.code === -3 || r.code === -2)
        parts.push(`（${command} 宿主调用${r.code === -3 ? '取消' : '超时'}）`);
    else if (failed)
        parts.push(r.code === -5 ? `（${command} 导出未确认）` : `（${command} 失败，退出码 ${r.code ?? '?'}）`);
    // text 失败回退：可执行下一步单独前置；其余 stderr 诊断保留原顺序，成功分支顺序不变。
    // 仅在迁移命令的失败呈现中去掉误导性的成功口吻；原始 stderr、CLI 和日志均不改。
    const diagnostic = failed && (r.listExport || r.bvTextExport || command === 'local') ? describeUnconfirmedExport(err) : err;
    const { nextStep, restErr } = splitNextStep(command, diagnostic);
    if (nextStep.length)
        parts.push(...nextStep);
    // Recognize complete error objects only in these two commands' JSON mode.
    if (failed && (command === 'ocr' || command === 'danmaku') && extra.some((x, i) => x === '--format' && /^json$/i.test(extra[i + 1] ?? ''))) {
        const message = sanitizeWhy([...parts, restErr].filter(Boolean).join('\n'), undefined, secrets);
        const failureJson = commandFailureJson(command, out, message, secrets);
        if (failureJson)
            return { ok: false, unit: r.unit, text: JSON.stringify(failureJson.document, null, 2), failureJson };
    }
    // 失败时先给 stderr（诊断），再给 stdout（可能是半截数据）；成功时反过来（T31-3）
    if (failed ? restErr : out)
        parts.push(failed ? restErr : out);
    if (failed && out)
        parts.push(out);
    if (outWrittenPath && !structuredExport && (r.listExport || r.bvTextExport || !parts.length))
        parts.push(`结果已写入 ${outWrittenPath}`);
    if (!parts.length) {
        if (failed) {
            parts.push(`（${command} 没有输出，退出码 ${r.code ?? '?'}；完整日志见视频缓存目录下的 last-error.json）`);
        }
        else {
            parts.push(`（${command} 没有输出，退出码 ${r.code ?? '?'}）`);
        }
    }
    if (warnLines.length)
        parts.push('警告：' + warnLines.join('；'));
    // A 批第 2 段：工具失败的文本回包会拼子进程 stdout/stderr 与错误退出码，统一脱敏/限长；
    // 成功分支的正文与警告保持原样（正常成功输出不改）。
    if (failed && command === 'text' && r.verifiedFrame) {
        // 单独交付受信 IPC 结果；stderr/stdout（包括长诊断和格式化输出）仍完整走原脱敏。
        const head = parts.shift();
        const guide = secrets.some(secret => r.verifiedFrame?.includes(secret)) ? '' : NEXT_STEP_PREFIX + 'read_image ' + r.verifiedFrame;
        return { ok: false, text: [head, guide, sanitizeWhy(parts.join('\n'), undefined, secrets)].filter(Boolean).join('\n'), unit: r.unit };
    }
    // Keep actual child stderr separate from diagnostic stdout for local failure
    // presentation. The ordinary sanitized failure text remains the fallback.
    if (failed && command === 'local') {
        const clean = (value) => sanitizeDiagText(value, secrets);
        return { ok: false, text: sanitizeWhy(parts.join('\n'), undefined, secrets), unit: r.unit,
            localFailure: { status: clean(parts[0] || ''), stderr: clean(restErr), body: clean(out) } };
    }
    const text = parts.join('\n');
    return failed ? { ok: false, text: sanitizeWhy(text, undefined, secrets), unit: r.unit } : { ok: true, text, unit: r.unit, held: r.held, ...(r.emptySubtitle ? { emptySubtitle: true } : {}), warnLines, heldNotices: r.held ? [...new Set([...(outWrittenPath && r.bvTextExport ? ['结果已写入 ' + outWrittenPath] : []), ...heldNoticeLines(String(r.out || ''), String(r.err || '')).map(line => sanitizeDiagText(line, secrets))])] : [] };
}
export const SDK_FAILURE_PREFIX = '⚠ 本次调用失败（ok=false），下面是错误信息，不是视频内容。' + String.fromCharCode(10);
export function renderSDKHostResult(args, value) {
    const result = value && typeof value === 'object' ? value : {};
    const input = args && typeof args === 'object' ? args : {};
    const text = String(result.text ?? '');
    if (result.ok !== false)
        return text;
    // The actual model-facing render must not surround valid machine JSON
    // with prose. The envelope and object both remain explicitly failed.
    if ((input.command === 'ocr' || input.command === 'danmaku') && typeof input.format === 'string' && /^json$/i.test(input.format) && failureDocument(input.command, text)?.ok === false)
        return text;
    return SDK_FAILURE_PREFIX + text;
}
export function trimForModel(text, tag, bv, jsonMode, opts, persist) {
    const s = String(text ?? '');
    // A8（2026-10-27）：--full 时工具层不要再截回默认头长——
    //   full 走 20000 固定上限；用户给的 --head N 优先于默认头长；默认头长与默认总字数都从 readTuning() 取（缺省值见 lib/tuning.mjs 的 TUNING_DEFS，不在这里写死）。
    const full = !!opts.full;
    const cap = full ? 20000 : opts.tuning.toolTextCap;
    const head = (typeof opts.head === 'number' && Number.isFinite(opts.head) && opts.head > 0)
        ? Math.floor(opts.head)
        : (full ? 20000 : opts.tuning.toolHead);
    // noPersist：错误 / 用法输出不落缓存（0.4.15 修单件一 A）。主动不落盘时仍按 cap 截断，
    //   不许把超长错误文本原样塞回模型；与「真写盘失败」分开：失败是 best-effort 原样返回，
    //   noPersist 是明确选择，返回文案里不许再出现「全文已存：<路径>」，也不假装存过。
    const noPersist = opts.noPersist === true;
    let f = '';
    let persistFailed = false;
    if (!noPersist) {
        try {
            f = persist(tag, bv, opts.unit, s);
        }
        catch {
            persistFailed = true;
        }
    }
    if (persistFailed)
        return s; // 落盘失败：原样返回，不截断（保护是 best-effort，正确性优先）
    if (s.length <= cap)
        return s;
    // 先剥掉 look.mjs 加的 [source: …] 标签再判：它本身以 [ 开头，会被误判成 JSON 数组（2026-10-26 回归）
    const bare = s.replace(/^\[source:[^\]]*\]\s*/, '');
    // 已成功返回的显式散文/数据文本以调用者选的格式为准：[掌声] 或 {注释} 不是 JSON。
    // 未给格式、未知格式、失败/用法继续沿用旧识别；不为判型再解析一遍整份大数据。
    const knownText = !noPersist && typeof opts.format === 'string' && /^(?:txt|md|srt|text)$/i.test(opts.format);
    const looksJson = jsonMode || (!knownText && /^\s*[{[]/.test(bare));
    let verifiedJson = false;
    if (looksJson && !noPersist) {
        try {
            JSON.parse(s);
            verifiedJson = true;
        }
        catch { }
    }
    if (looksJson && (noPersist || verifiedJson)) {
        if (noPersist) {
            // 不落盘的 JSON 类超长错误：不承诺存在可读文件，只给缩小输出的下一步。
            return `（全文 ${s.length} 字，超限，本次错误/用法输出未落盘；未返回完整 JSON，不能按完整 JSON 解析。可换更细的分段命令缩小输出范围，或加 --head 限制行数。）`;
        }
        // B11：JSON 类输出超长整体落盘、不回半截（半截 JSON 不能 JSON.parse）
        return `（全文 ${s.length} 字，超限，JSON 已整体落盘；不要按下面内容尝试 JSON.parse，用 read 打开文件看完整结果。已存：${f}）`;
    }
    // S1（0.4.15 件2）：head 必须夹紧进 cap。按 0.4.14 件1「尾行必须进预算」口径——
    //   尾段算在 head 之外（是追加的尾行），但计入 cap 总预算：正文上限 = cap - 尾段实际码点长度。
    //   不写死模块级常量：尾段含动态的全文位数 / head 位数 / 落盘绝对路径，写死 155 会低估仍超 cap，
    //   也违背件1「不许在调用点手写 cap-N」；不改签名：尾段依赖本函数内生成的 f 与夹紧后的 head，
    //   调用方无从提供，改签名只会把内聚逻辑外泄。
    const warningHint = !noPersist && opts.warnLines?.length ? '本次诊断 ' + opts.warnLines.length + ' 条，预览可能省略，请读全文。\n' : '';
    const tailOf = noPersist
        ? (n) => `\n\n…（全文 ${s.length} 字，只回了前 ${n} 字；本次错误/用法输出未落盘）\n可换更细的分段命令缩小输出范围，或加 --head 限制行数。`
        : (n) => `\n\n…（全文 ${s.length} 字，只回了前 ${n} 字${f ? '；全文已存：' + f : ''}）\n${warningHint}要看完整版：用 read 工具打开上面的文件（别再跑一遍命令）；或换更细的 command 分段取。`;
    // 先用请求 head 量尾段（偏保守）得正文预算；因 digits(effHead) ≤ digits(head)，
    //   尾段只会更短，故一次夹紧后「正文 + 尾段」必 ≤ cap。
    const headBudget = cap - [...tailOf(head)].length;
    // 做不到的边界：cap 连尾段都装不下时（如 C385 桩的 cap=100、尾段约 200 字），
    //   夹紧只会把正文砍成 0 且仍超 cap，无意义；此时退回原行为，不制造空正文。
    const effHead = headBudget > 0 ? Math.min(head, headBudget) : head;
    return `${cutCp(s, effHead)}${tailOf(effHead)}`;
}
function deliverLookup(result, request, tuning, ports) {
    const { command, bv, entry, options } = request;
    if (command === 'clean')
        return { ok: result.ok, text: result.text };
    const full = options.full === true;
    const requested = Number(options.head);
    const head = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : null;
    if (!result.ok && result.failureJson)
        return { ok: false, text: boundedFailureJson(result.failureJson, full ? 20000 : tuning.toolTextCap) };
    if (!result.ok && result.localFailure) {
        const preview = localFailurePreview(result.localFailure, full ? 20000 : tuning.toolTextCap, head || (full ? 20000 : tuning.toolHead), DIAG_BUDGETS.why, entry === 'tool' ? SDK_FAILURE_PREFIX.length : 0);
        if (preview !== null)
            return { ok: false, text: preview };
    }
    if (result.ok && result.held) {
        const cap = full ? 20000 : tuning.toolTextCap;
        return deliverHeld(ports.heldRoot(), result.held, result.unit, result.heldNotices ?? [], cap, head || (full ? 20000 : tuning.toolHead));
    }
    // SDK hot historically keeps failure outputs and the _hot tag. Slash clean already
    // returns at its own edge: it must not recreate a file inside a freshly cleaned cache.
    const toolHot = entry === 'tool' && command === 'hot';
    const format = entry === 'tool' && !result.ok ? undefined : options.format;
    const opts = { full, head, format, tuning, warnLines: result.warnLines };
    if (!toolHot)
        Object.assign(opts, { unit: result.unit, noPersist: result.ok !== true || result.emptySubtitle === true });
    return { ok: result.ok, text: trimForModel(result.text, command, toolHot ? '_hot' : bv, false, opts, ports.persist) };
}
export async function executeRequest(request, tuning, ports, signal = null) {
    const terminal = await ports.run(request.argv, tuning, signal);
    if (request.command !== 'login')
        ports.lastRun(request.command, terminal.code, terminal.ms);
    return deliverLookup(projectCompletion(terminal, request), request, tuning, ports);
}
