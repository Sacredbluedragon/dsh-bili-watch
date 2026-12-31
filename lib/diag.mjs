/// <reference path="./diagnostic-node.d.ts" />
import { URL } from "node:url";
import { TextDecoder } from "node:util";
/**
 * 诊断字段的统一脱敏与限长规则（2026-12-19 A 批方案 B 第 1 段）。
 *
 * 这是纯函数模块：不做 IO，不读环境，不碰任何入口状态。CLI/面板日志、失败回执和错误文本
 * 共同走这里；正常业务输出（成功响应、/status 正常路径字段、maskAbs）不经过这里。
 *
 * 规则顺序固定为「先处理敏感值，再遮绝对路径/URL，最后限长」：先限长会把一个路径或凭据
 * 截成半截，既拦不住原文又可能把路径前缀留下。
 *
 * 预算集中定义：why 最长 1000、stderr 最长 4000；
 * argv 限 64 项、共 4096 字符，普通日志行限 1000。stack、
 * diag 和 trackTail 也各有上限；调整预算只改下面的常量。
 */
export const DIAG_BUDGETS = Object.freeze({
    why: 1000,
    stderr: 4000,
    argvItems: 64,
    argvChars: 4096,
    logLine: 1000,
    diagUrl: 500,
    diagBody: 1000,
    stack: 4000,
    trackTailItems: 15,
    trackTailItem: 1000,
    trackTailChars: 4000,
});
const TRUNC_MARK = '…[truncated]';
// 参数名按小写比较。--key / --cred 在 argv 里是敏感开关，值和路径整段替换。
const SENSITIVE_FLAGS = new Set([
    'key', 'cred', 'password', 'passwd', 'passphrase', 'token', 'cookie', 'cookie-file',
    'cookie_file', 'authorization', 'access-token', 'access_token', 'refresh-token',
    'refresh_token', 'sessdata', 'bili-jct', 'bili_jct', 'buvid3', 'buvid4',
    'dedeuserid', 'csrf', 'api-key', 'api_key', 'secret',
]);
const SECRET_NAMES = [
    'sessdata', 'bili_jct', 'buvid3', 'buvid4', 'dedeuserid', 'dedeuserid__ckmd5',
    'refresh[-_]?token', 'access[-_]?token', 'access[-_]?key', 'api[-_]?key', 'api_key',
    'authorization', 'cookie', 'set-cookie', 'token', 'password', 'passwd', 'passphrase',
    'secret', 'csrf', 'key', 'cred',
];
const SECRET_NAME_RE = `(?:${SECRET_NAMES.join('|')})`;
const URL_RE = /https?:\/\/[^\s"'`<>()（）\[\]{}，。；;、]+/gi;
const BEARER_RE = /(\bBearer\s+)[A-Za-z0-9._~+\/=-]+/gi;
const HEADER_RE = new RegExp(`((?:^|[\\s;（(])(?:${SECRET_NAME_RE})\\s*:\\s*)([^\\r\\n]+)`, 'gi');
const FLAG_VALUE_RE = new RegExp(`(--(?:${SECRET_NAME_RE.replace(/-/g, '[-_]')})(?:=|\\s+))("[^"]*"|'[^']*'|[^\\s,;，；）)]+)`, 'gi');
const KV_RE = new RegExp(`\\b(${SECRET_NAME_RE})(\\s*=\\s*)([^&\\s;,'"\`<>）)]+)`, 'gi');
// 带引号的值（含引号内空格、另一种引号、反斜杠转义）单独匹配：保留键名与引号结构，只替换值；
// 未闭合/畸形引号不匹配，避免吞掉后文结构。
const QUOTED_KV_RE = new RegExp(String.raw `\b(${SECRET_NAME_RE})(\s*=\s*)(?:"((?:[^"\\\r\n]|\\.)*)"|'((?:[^'\\\r\n]|\\.)*)')`, 'gi');
function redactQuotedKv(s) {
    return s.replace(QUOTED_KV_RE, (_, name, sep, dq, sq) => {
        const q = dq !== undefined ? '"' : "'";
        return `${name}${sep}${q}[redacted]${q}`;
    });
}
const JSON_SECRET_RE = new RegExp(`("(?:${SECRET_NAME_RE})"\\s*:\\s*")[^"]*(")`, 'gi');
const WIN_PATH_RE = /[A-Za-z]:[\\/](?:[^\s"'`<>|:，。；;（）()]| (?=[A-Za-z0-9_.-]))+/g;
const POSIX_PATH_RE = /(?<![A-Za-z0-9:])\/(?:[^\s"'`<>|:，。；;（）()/\\]+\/)+[^\s"'`<>|:，。；;（）()/\\]*/g;
const CRED_BASENAME_RE = /(^|[._-])(cred|credential|credentials|login[-_]?key|cookie|token|secret|key)([._-]|$)/i;
function stripControls(s) {
    return String(s ?? '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}
/** 按字符裁切；保留头（why / stack / 字段）或尾（stderr / 异常尾部）。 */
export function clipText(value, max, { tail = false, marker = TRUNC_MARK } = {}) {
    const s = String(value ?? '');
    const limit = Math.max(0, Number(max) || 0);
    if (s.length <= limit)
        return s;
    if (limit === 0)
        return '';
    if (limit <= marker.length)
        return tail ? s.slice(-limit) : s.slice(0, limit);
    const keep = limit - marker.length;
    return tail ? marker + s.slice(-keep) : s.slice(0, keep) + marker;
}
function safeUrl(raw) {
    const s = String(raw || '');
    try {
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:')
            return s.replace(/\?[^#]*/, '').replace(/#.*$/, '');
        u.username = '';
        u.password = '';
        u.search = '';
        u.hash = '';
        return u.toString();
    }
    catch {
        // 不是完整合法 URL：退化成纯文本规则，至少剥掉 userinfo / query / fragment。
        return s
            .replace(/^(https?:\/\/)[^/@]*@/i, '$1')
            .replace(/\?[^#]*/, '')
            .replace(/#.*$/, '');
    }
}
function safeBasename(path) {
    const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
}
/**
 * 从 argv / 错误文本里收集本次已知的敏感值，供同一记录的其他字段（stderr、diag、
 * trackTail）逐字替换。只看显式敏感开关/字段名，不把普通参数当凭据去猜。
 * 返回值是字符串数组；调用方可将它传给所有脱敏函数。
 */
export function collectSecretValues(input) {
    const out = new Set();
    const add = (v) => {
        if (typeof v !== 'string')
            return;
        const s = v.trim();
        if (s && s !== '[redacted]')
            out.add(s);
    };
    const scanText = (s) => {
        if (typeof s !== 'string' || !s)
            return;
        const flagRe = new RegExp(`(?:^|\\s)--?(?:${[...SENSITIVE_FLAGS].map((x) => x.replace(/[-_]/g, '[-_]')).join('|')})(?:=|\\s+)(?:"([^"]*)"|'([^']*)'|([^\\s,;，；）)]+))`, 'gi');
        for (const m of s.matchAll(flagRe))
            add(m[1] ?? m[2] ?? m[3]);
        const kvRe = new RegExp(`(?:^|[\\s,;{（(])(?:${SECRET_NAMES.map((x) => x.replace(/[-_]/g, '[-_]')).join('|')})(?:\\s*[=:]\\s*)(?:"([^"]*)"|'([^']*)'|([^&\\s,;'<>）)]+))`, 'gi');
        for (const m of s.matchAll(kvRe))
            add(m[1] ?? m[2] ?? m[3]);
    };
    if (Array.isArray(input)) {
        for (let i = 0; i < input.length; i++) {
            const a = input[i];
            if (typeof a !== 'string')
                continue;
            const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
            if (m && SENSITIVE_FLAGS.has(m[1].toLowerCase())) {
                if (m[2] !== undefined)
                    add(m[2]);
                else if (i + 1 < input.length && typeof input[i + 1] === 'string' && !input[i + 1].startsWith('--'))
                    add(input[i + 1]);
            }
            else {
                scanText(a);
            }
        }
    }
    else if (typeof input === 'string')
        scanText(input);
    else if (input && typeof input === 'object') {
        for (const v of Object.values(input)) {
            if (typeof v === 'string')
                scanText(v);
            else if (v && typeof v === 'object')
                for (const x of collectSecretValues(v))
                    add(x);
        }
    }
    return [...out].sort((a, b) => b.length - a.length);
}
function maskSecrets(s, secrets) {
    let out = s;
    for (const sec of secrets || []) {
        if (!sec)
            continue;
        if (out.includes(sec))
            out = out.split(sec).join('[redacted]');
    }
    return out;
}
function maskOnePath(path) {
    const p = String(path || '');
    const base = safeBasename(p);
    if (!base)
        return '$ABS/[redacted]';
    if (CRED_BASENAME_RE.test(base))
        return '$ABS/[redacted]';
    return '$ABS/' + base;
}
function maskPaths(s) {
    return s
        .replace(WIN_PATH_RE, maskOnePath)
        .replace(POSIX_PATH_RE, maskOnePath);
}
/**
 * 对任意诊断文本做脱敏（不改长度、不裁切）。适用于错误文本、stderr、日志字段值。
 * 顺序：URL / 凭据参数与 token / JSON 凭据字段 / 绝对路径。
 */
export function sanitizeDiagText(value, secrets = []) {
    let s = stripControls(value);
    // 已知敏感值（来自同一 argv/记录）先逐字替换，避免裸值随错误尾巴或日志文本漏出。
    s = maskSecrets(s, secrets);
    // 带引号 KV 先于 URL 占位：URL 里未编码的 token="..." 会让 URL_RE 只能吃到键名，
    // 随后 safeUrl 去掉 query，值会孤立在 URL 占位符之外而漏网。先脱敏值不影响 URL 结构。
    s = redactQuotedKv(s);
    const urls = [];
    // URL 先换成占位，避免 URL 内含 / 路径被 POSIX 路径规则拆坏；最终再把安全 URL 还原。
    s = s.replace(URL_RE, (m) => {
        const safe = safeUrl(m);
        urls.push(safe);
        return `\uE000URL${urls.length - 1}\uE001`;
    });
    s = s.replace(FLAG_VALUE_RE, '$1[redacted]');
    s = s.replace(HEADER_RE, '$1[redacted]');
    s = s.replace(BEARER_RE, '$1[redacted]');
    s = s.replace(JSON_SECRET_RE, '$1[redacted]$2');
    s = redactQuotedKv(s);
    s = s.replace(KV_RE, '$1$2[redacted]');
    // 单独的 --cred/--key 在文本里可能后面紧跟裸值（没有 =）：FLAG_VALUE_RE 已覆盖；
    // 其余裸 token 只有带已知名字或作为 argv 值时才能识别，不在普通文本里猜。
    s = maskPaths(s);
    s = s.replace(/\uE000URL(\d+)\uE001/g, (_, i) => urls[Number(i)] ?? '[redacted]');
    return s;
}
/** 错误原因（why）：脱敏后从头保留，预算 why ≤ 1000。 */
export function sanitizeWhy(value, max = DIAG_BUDGETS.why, secrets = []) {
    return clipText(sanitizeDiagText(value, secrets), max);
}
/** 异常尾部 / stderr 日志字段：脱敏后从尾保留，预算 stderr 尾 ≤ 4000。 */
export function sanitizeStderr(value, max = DIAG_BUDGETS.stderr, secrets = []) {
    return clipText(sanitizeDiagText(value, secrets), max, { tail: true });
}
/** 普通文本日志单行：CRLF / LF / 孤立 CR 都归一为空格，脱敏并限制 ≤ 1000 字符。 */
export function sanitizeLogLine(value, max = DIAG_BUDGETS.logLine, secrets = []) {
    return clipText(sanitizeDiagText(String(value ?? '').replace(/\r\n|\r|\n/g, ' '), secrets), max);
}
/**
 * 将流按逻辑行解码、脱敏并交付给回调。
 * 每个实例独立持有 TextDecoder 与未完成行缓冲，绝不跨流共享。
 * 固定顺序：先拼出完整逻辑行 → 共享规则 sanitizeLogLine 脱敏 → 按 max 限长 → onLine。
 * 行界为 \n 或 \r\n；行内孤立 \r 交由 sanitizeLogLine 归一为空格，不额外切行。
 * callers 只负责逐行业务写入/序列化；如需长度预算覆盖，传 max/secrets。
 */
export function createStreamLineSanitizer(onLine, { max = DIAG_BUDGETS.logLine, secrets = [] } = {}) {
    if (typeof onLine !== 'function')
        throw new TypeError('onLine must be a function');
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    const emit = (line) => {
        onLine(sanitizeLogLine(line, max, secrets));
    };
    const drain = (text) => {
        if (!text)
            return;
        buffer += text;
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
            let line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            if (line.endsWith('\r'))
                line = line.slice(0, -1);
            emit(line);
        }
    };
    return {
        push(chunk) {
            drain(typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true }));
        },
        end() {
            drain(decoder.decode());
            if (buffer) {
                const tail = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
                buffer = '';
                emit(tail);
            }
        },
    };
}
/** 上游 URL 诊断字段：去凭据、query、fragment，脱敏后再限长。 */
export function sanitizeDiagUrl(value, max = DIAG_BUDGETS.diagUrl, secrets = []) {
    const raw = stripControls(value).trim();
    if (!raw)
        return '';
    if (/^https?:\/\//i.test(raw))
        return clipText(sanitizeDiagText(safeUrl(raw), secrets), max);
    return clipText(sanitizeDiagText(raw, secrets), max);
}
/** diag.body：只保留脱敏后的诊断摘要，限长；不保留原始响应全文。 */
export function sanitizeDiagBody(value, max = DIAG_BUDGETS.diagBody, secrets = []) {
    return clipText(sanitizeDiagText(value, secrets), max);
}
/** 异常栈：保留模块名与行号，脱敏并限长。 */
export function sanitizeStack(value, max = DIAG_BUDGETS.stack, secrets = []) {
    return clipText(sanitizeDiagText(value, secrets), max);
}
/** trackTail：数组形态不变；最多 15 项、每项 ≤ 1000 且总字符 ≤ 4000（从尾部保留）。 */
export function sanitizeTrackTail(value, { maxItems = DIAG_BUDGETS.trackTailItems, maxItem = DIAG_BUDGETS.trackTailItem, maxTotal = DIAG_BUDGETS.trackTailChars, } = {}, secrets = []) {
    if (!Array.isArray(value))
        return value;
    const lines = value.slice(-maxItems).map((x) => sanitizeLogLine(x, maxItem, secrets));
    let total = 0;
    const out = [];
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        const add = line.length + (out.length ? 1 : 0);
        if (total + add > maxTotal)
            break;
        out.push(line);
        total += add;
    }
    return out.reverse();
}
/**
 * argv：字段仍是数组，最多 64 项且 JSON 序列化 ≤ 4096 字符。
 * 敏感开关（--key / --cred 等）的下一个裸值整段替换 [redacted]；等号形态只保留参数名。
 * 其余参数仍按诊断文本规则处理（绝对路径/URL/内嵌凭据值）。
 */
export function sanitizeArgv(argv, { maxItems = DIAG_BUDGETS.argvItems, maxChars = DIAG_BUDGETS.argvChars, } = {}, secrets = []) {
    const knownSecrets = [...new Set([...collectSecretValues(argv), ...(secrets || [])])].sort((a, b) => b.length - a.length);
    if (argv === null || argv === undefined)
        return argv;
    if (!Array.isArray(argv))
        return typeof argv === 'string' ? sanitizeDiagText(argv, knownSecrets) : argv;
    let src = argv.slice(0, Math.max(0, maxItems));
    let out = [];
    let waiting = false;
    for (const raw of src) {
        if (waiting) {
            if (typeof raw === 'string' && !raw.startsWith('--')) {
                out.push('[redacted]');
                waiting = false;
                continue;
            }
            waiting = false;
        }
        if (typeof raw !== 'string') {
            out.push(raw);
            continue;
        }
        const m = /^--([^=]+)(=)?(.*)$/.exec(raw);
        if (m && SENSITIVE_FLAGS.has(m[1].toLowerCase())) {
            if (m[2])
                out.push(`--${m[1]}=[redacted]`);
            else {
                out.push(`--${m[1]}`);
                waiting = true;
            }
            continue;
        }
        out.push(sanitizeDiagText(raw, knownSecrets));
    }
    // 序列化上限：优先丢尾部参数，保留命令/目标等前项；单元素仍超限时裁切字符串。
    while (out.length > 1 && JSON.stringify(out).length > maxChars)
        out.pop();
    if (out.length === 1 && JSON.stringify(out).length > maxChars && typeof out[0] === 'string') {
        const marker = TRUNC_MARK;
        let s = out[0];
        let lo = 0, hi = s.length;
        while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (JSON.stringify([s.slice(0, mid) + marker]).length <= maxChars)
                lo = mid;
            else
                hi = mid - 1;
        }
        out = [clipText(s, Math.max(0, lo + marker.length), { marker })];
        while (JSON.stringify(out).length > maxChars)
            out[0] = out[0].slice(0, -1);
    }
    return out;
}
/** 登录路由专用：保留既有凭证字段名剥离与 160 字符短日志口径，同时套公共脱敏。 */
export function sanitizeLoginLogMessage(value, max = 160) {
    const raw = stripControls(value);
    const known = collectSecretValues(raw);
    const safe = sanitizeDiagText(raw, known);
    return clipText(safe.replace(/sessdata|bili_jct|buvid3|buvid4|cookie/gi, '[redacted]'), max);
}
/** 解析后的 HTTP 失败响应：只处理所有 `why` 字符串字段，保持其余字段/类型/结构不变。 */
export function sanitizeWhyFields(value, seen = new WeakSet()) {
    if (Array.isArray(value))
        return value.map((x) => sanitizeWhyFields(x, seen));
    if (!value || typeof value !== 'object')
        return value;
    if (seen.has(value))
        return value;
    seen.add(value);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (k === 'why' && typeof v === 'string')
            out[k] = sanitizeWhy(v);
        else
            out[k] = sanitizeWhyFields(v, seen);
    }
    return out;
}
/** 给 diag 对象字段做同一套处理（字段名/类型保持）。 */
export function sanitizeDiagObject(diag, secrets = []) {
    if (!diag || typeof diag !== 'object' || Array.isArray(diag))
        return diag;
    const out = { ...diag };
    if ('url' in out)
        out.url = sanitizeDiagUrl(out.url, DIAG_BUDGETS.diagUrl, secrets);
    if ('status' in out)
        out.status = Number(out.status) || 0;
    if ('body' in out)
        out.body = sanitizeDiagBody(out.body, DIAG_BUDGETS.diagBody, secrets);
    if ('at' in out)
        out.at = clipText(sanitizeDiagText(out.at, secrets), 100);
    for (const [k, v] of Object.entries(out)) {
        if (k === 'url' || k === 'status' || k === 'body' || k === 'at')
            continue;
        if (typeof v === 'string')
            out[k] = clipText(sanitizeDiagText(v, secrets), DIAG_BUDGETS.logLine);
    }
    return out;
}
/**
 * 任意结构化日志字段值：保持对象/数组/类型形态，递归脱敏字符串；
 * 字符串字段不设业务级总长，但每个值按 4000 截断（数组/对象由调用方预算覆盖）。
 */
export function sanitizeLogValue(value, key = '', secrets = []) {
    if (key === 'argv')
        return sanitizeArgv(value, {}, secrets);
    if (key === 'stderr')
        return sanitizeStderr(value, DIAG_BUDGETS.stderr, secrets);
    if (key === 'diag')
        return sanitizeDiagObject(value, secrets);
    if (key === 'trackTail')
        return sanitizeTrackTail(value, {}, secrets);
    if (key === 'stack')
        return sanitizeStack(value, DIAG_BUDGETS.stack, secrets);
    if (typeof value === 'string')
        return clipText(sanitizeDiagText(value, secrets), DIAG_BUDGETS.stderr, { tail: false });
    if (Array.isArray(value))
        return value.map((x) => sanitizeLogValue(x, '', secrets));
    if (value && typeof value === 'object') {
        const o = {};
        for (const [k, v] of Object.entries(value))
            o[k] = sanitizeLogValue(v, k, secrets);
        return o;
    }
    return value;
}
