// 工具入口（bili_watch）的入参契约：字段清单 + 纯校验。
//
// 为什么需要单独一层：
//   DSH 的 defineTool 把 parameters 隐式编译为 open object root（无 additionalProperties:false），
//   未知键会穿过外层 schema 校验；数值字段也没有 minimum/maximum 约束。只靠 schema 会把
//   未知键、越界数字、错误命令静默送进子进程。本模块是 execute 的第一道检查，也是
//   verify-params / fixtures 共用的唯一字段表，避免「schema 一份、校验一份、测试一份」。
//
// 入口契约（与 CLI / 斜杠不同，不照抄）：
//   · 未知键：工具层直接拒绝（CLI 仍只提示并忽略；斜杠解析层也拒绝未知）。
//   · command：只允许 TOOL_COMMAND_NAMES（login / clean 虽在斜杠可达，不在工具公开面）。
//   · 需要值的字段：类型不符、空串（format/out/order 的显式空值按未提供）、非整数/越界都拒绝。
//   · 已知但命令不接受的字段：工具层拒绝（CLI 仍是只警告忽略；斜杠层也拒绝）。
//   · 全局/兼容：step/p/asr-max/format/out 全局可传；view --cred 保留兼容；
//     comments --head 仅宿主回复层可传，不进 CLI argv。
import { FLAGS, acceptedFlagsFor, flagValueError } from './params.mjs';
import { TOOL_COMMAND_NAMES, toolTarget } from './host-commands.mjs';
// 公开字段选择与模型专用文案在同一 TS 声明，执行校验读同一个投影。
import { TOOL_HOST_FIELDS, TOOL_FIELD_FLAGS } from './tool-schema.mjs';
export { TOOL_HOST_FIELDS, TOOL_FIELD_FLAGS } from './tool-schema.mjs';
export const TOOL_ARG_NAMES = Object.freeze([
    ...Object.keys(TOOL_HOST_FIELDS),
    ...Object.keys(TOOL_FIELD_FLAGS),
]);
// 未暴露给 bili_watch 工具的 FLAGS 显式分类（契约-15 的全集对账也读这一份）。
export const TOOL_UNEXPOSED_FLAG_CLASSES = Object.freeze({
    'login-only': ['check', 'poll', 'key'],
    'generic-download': ['keep-source'],
    'clean-or-preview-only': ['all', 'permanent', 'recycle', 'smart', 'dry-run', 'force-unknown', 'scope', 'scope-extra'],
    'sheet-only': ['dur', 'cues'],
    'local-only': ['frames'],
    'meta-internal': ['help', 'quiet'],
});
function typeLabel(flag) {
    const kind = FLAGS[flag]?.kind;
    if (kind === 'bool')
        return 'boolean';
    if (kind === 'num')
        return 'number';
    return 'string';
}
/**
 * 校验工具入参；返回已解码的目标与第二位置；失败只返回 error，不交半个计划。
 * 纯函数，不读环境/不碰 IO。
 */
export function decodeToolArgs(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return { error: '工具参数必须是一个对象' };
    const args = raw;
    const errors = [];
    const keys = Object.keys(args);
    const unknown = keys.filter((k) => !TOOL_ARG_NAMES.includes(k));
    if (unknown.length)
        errors.push(`不支持的工具参数：${unknown.join('、')}（可用：${TOOL_ARG_NAMES.join('、')}）`);
    const command = args.command;
    if (command === undefined) {
        errors.push('缺少 command 参数');
        return { error: errors.join('；') };
    }
    if (typeof command !== 'string') {
        errors.push('command 必须是字符串');
        return { error: errors.join('；') };
    }
    if (!TOOL_COMMAND_NAMES.includes(command)) {
        errors.push(`工具不支持 command=${command}（可用：${TOOL_COMMAND_NAMES.join(' / ')}）`);
        return { error: errors.join('；') };
    }
    const has = (k) => Object.prototype.hasOwnProperty.call(args, k) && args[k] !== undefined;
    const target = toolTarget(command, args);
    errors.push(...target.errors);
    // ── FLAGS 映射字段 ────────────────────────────────────────────
    const accepted = acceptedFlagsFor(command, { entry: 'tool' });
    for (const [field, flag] of Object.entries(TOOL_FIELD_FLAGS)) {
        if (!has(field))
            continue;
        const value = args[field];
        const f = FLAGS[flag];
        const want = f.kind === 'bool' ? 'boolean' : f.kind === 'num' ? 'number' : 'string';
        const typeOk = want === 'boolean' ? typeof value === 'boolean'
            : want === 'number' ? typeof value === 'number' && Number.isFinite(value)
                : typeof value === 'string';
        if (!typeOk) {
            errors.push(`${field} 类型不正确：需要 ${typeLabel(flag)}`);
            continue;
        }
        if (f.kind !== 'bool') {
            const bad = flagValueError(flag, String(value));
            if (bad)
                errors.push(`${field}（--${flag}）：${bad.replace(/^--[a-z-]+\s*/, '')}`);
        }
        if (!accepted.has(flag))
            errors.push(`command=${command} 不接受参数 ${field}（--${flag}）`);
    }
    return errors.length ? { error: errors.join('；') } : { bv: target.bv, count: target.count };
}
// 仅处理已通过工具校验的字段：字符串先 trim，允许留空的字段在工具端表示未传。
export function* toolOptionEntries(args) {
    for (const [field, flag] of Object.entries(TOOL_FIELD_FLAGS)) {
        if (!Object.hasOwn(args, field) || args[field] === undefined)
            continue;
        const raw = args[field];
        const value = typeof raw === 'string' ? raw.trim() : raw;
        const spec = FLAGS[flag];
        if (value === '' && 'blank' in spec && spec.blank)
            continue;
        yield [flag, value];
    }
}
