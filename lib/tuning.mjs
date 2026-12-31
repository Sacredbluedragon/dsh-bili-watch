/**
 * 参数分层（2026-10-28 阶段B）：面板可调的数值全部并进 deps\deps-config.json，
 * 不新开第四份配置文件。优先级 CLI flag > deps-config.json > 这里的常量默认。
 *
 * 2026-10-31：这份表原来在 index.js 与 tools/look.mjs 各写一遍，靠 `C17` 断言逐键比对
 *   绑在一起。两份表 + 一条「必须一致」的断言，等于用守卫替代单一来源——真有人只改一边，
 *   C17 会红，但红的时候已经有人改错了一版。现在物理上只有一份，两个进程各自 import。
 *
 * 本模块是**纯**的：不读盘、不碰 CACHE、不写模块级状态。读盘由调用方做（index.js 的 depsCfg()、
 * tools/look.mjs 的 readDepsCfg()），传进来的 cfg 对象就是全部输入。
 */
export const TUNING_DEFS = {
    asrMaxSec: { def: 1800, min: 300, max: 3600 },
    maxFrames: { def: 500, min: 100, max: 1000 },
    asrTimeoutSec: { def: 900, min: 300, max: 3600 },
    ffmpegTimeoutSec: { def: 300, min: 60, max: 1800 },
    cmdTimeoutSec: { def: 180, min: 60, max: 900 },
    // 高级设置放开，能调的都给调：下面 8 项原来是硬编码。
    // 全部整数（tuneOne 会 Math.floor，别写小数）。
    asrMemMB: { def: 1536, min: 512, max: 16384 }, // 跑本地转写要多少可用内存（MB），不够就跳
    lockTtlMin: { def: 30, min: 5, max: 240 }, // 残留锁多久算过期（分钟）
    unitLimit: { def: 5000, min: 1000, max: 20000 }, // 单个内容单元（字幕段/评论）字符上限
    textLimit: { def: 6000, min: 200, max: 10000 }, // 文本层默认给多少字
    toolTextCap: { def: 6000, min: 500, max: 12000 }, // 工具层单次回给模型的总字数（调大会挤占对话上下文）
    toolHead: { def: 2000, min: 200, max: 5000 }, // 工具层默认 head 字数
    dmBucketSec: { def: 30, min: 5, max: 120 }, // 弹幕热区按多少秒一桶
    dmTop: { def: 5, min: 1, max: 20 }, // 弹幕热区取前几桶
    // 2026-10-28 补的 3 项：都是「撞上了只能报 bug、自己没法自救」的。
    // 语速用 ×10 整数存（20 = 2.0 字/秒），因为 tuneOne 会 Math.floor，不能写小数。
    downloadMaxMB: { def: 512, min: 64, max: 4096 }, // 单个视频/音频下载上限（4K 素材会撞）
    subRateMin10: { def: 20, min: 5, max: 60 }, // 字幕语速下限×10，低于判「可疑」
    subRateMax10: { def: 85, min: 30, max: 200 }, // 字幕语速上限×10，高于判「可疑」
    textBrief: { def: 2000, min: 100, max: 3000 }, // 超长文本只给开头多少字（其余落盘）
    // ASR 推理设备。枚举项不走数值钳制（tuneOne 先看 kind）。
    //   只有 auto / cpu 两态：auto = 有可用 CUDA 就用、失败回落 CPU（_bili-asr.py 里实现）。
    //   不暴露 cuda 是因为「强制 cuda」在没有 GPU 的机器上只会多一次失败日志，没有收益。
    asrDevice: { def: 'auto', kind: 'enum', values: ['auto', 'cpu'] },
    // C233：sheet 视觉 token 预算。一张 9 格拼图约 6300 token，12000 是「两张拼图」的余量。
    //   只走配置（deps-config.json），不暴露 CLI flag；超预算只给一行提示、不阻断。
    sheetTokenBudget: { def: 12000, min: 100, max: 200000 },
};
function isKey(key) {
    return Object.hasOwn(TUNING_DEFS, key);
}
export const TUNING_KEYS = Object.keys(TUNING_DEFS).filter(isKey);
function rule(key) { return TUNING_DEFS[key]; }
function readField(value, key) {
    return value == null ? undefined : Reflect.get(Object(value), key);
}
function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
// Boundary for dynamically enumerating a typed table. Verify each key's type
// and enum membership before the compiler trusts the object from entries.
function isValue(key, value) {
    const d = rule(key);
    return d.kind === 'enum' ? d.values.some(v => v === value) : typeof value === 'number';
}
function isValues(input) {
    return TUNING_KEYS.every(k => Object.hasOwn(input, k) && isValue(k, input[k]));
}
function completeValues(entries) {
    const out = Object.fromEntries(entries);
    if (!isValues(out))
        throw new Error('Incomplete tuning values');
    return out;
}
export const tuningDefaults = () => completeValues(TUNING_KEYS.map(k => [k, TUNING_DEFS[k].def]));
export const tuningRanges = () => Object.fromEntries(TUNING_KEYS.map(k => {
    const d = rule(k);
    return [k, d.kind === 'enum' ? d.values : [d.min, d.max]];
}));
export function evalTuning(key, raw) {
    if (!isKey(key))
        return { ok: false, kind: 'unknown', why: '未定义的调参项' };
    const d = rule(key);
    if (d.kind === 'enum') {
        // JSON objects may shadow conversion methods, including inside arrays.
        let s;
        try {
            s = String(raw ?? '').trim().toLowerCase();
        }
        catch {
            s = undefined;
        } // A failed conversion cannot name any string member.
        const value = d.values.find(v => v === s);
        if (value !== undefined)
            return { ok: true, val: value };
        return { ok: false, kind: 'enum', why: `只能是 ${d.values.join(' / ')}` };
    }
    if (raw === '')
        return { ok: false, kind: 'non-numeric', why: `需要 ${d.min}–${d.max} 的数字` };
    let n;
    try {
        n = Number(raw);
    }
    catch {
        n = NaN;
    } // Same validation and diagnostic as other non-numeric input.
    if (!Number.isFinite(n))
        return { ok: false, kind: 'non-numeric', why: `需要 ${d.min}–${d.max} 的数字` };
    if (n < d.min || n > d.max)
        return { ok: false, kind: 'out-of-range', why: `超出范围 ${d.min}–${d.max}` };
    return { ok: true, val: Math.floor(n) };
}
export function tuneOne(key, raw) {
    const r = evalTuning(key, raw);
    return r.ok ? r.val : TUNING_DEFS[key].def;
}
export function normalizeTuning(cfg) {
    return completeValues(TUNING_KEYS.map(k => [k, tuneOne(k, readField(cfg, k))]));
}
function isPatch(input) {
    return Object.entries(input).every(([k, v]) => isKey(k) && (v === null || isValue(k, v)));
}
export function validateTuningPatch(body) {
    const bad = [];
    const entries = [];
    if (isObject(body)) {
        for (const k of TUNING_KEYS) {
            if (!Object.hasOwn(body, k))
                continue;
            const v = readField(body, k);
            if (v === null) {
                entries.push([k, null]);
                continue;
            }
            const r = evalTuning(k, v);
            if (!r.ok) {
                const d = rule(k);
                bad.push(d.kind === 'enum' ? `${k} 的值无效，只能是 ${d.values.join(' / ')}` : `${k} ${r.why}（收到非合法数值）`);
            }
            else
                entries.push([k, r.val]);
        }
    }
    const patch = Object.fromEntries(entries);
    if (!isPatch(patch))
        throw new Error('Invalid tuning patch');
    return { ok: bad.length === 0, bad, patch };
}
export function tuningFallbackProblems(cfg) {
    const out = [];
    if (!isObject(cfg))
        return out;
    for (const k of TUNING_KEYS) {
        if (!Object.hasOwn(cfg, k))
            continue;
        const raw = readField(cfg, k);
        if (raw === undefined || raw === null)
            continue;
        const r = evalTuning(k, raw);
        if (r.ok)
            continue;
        const d = rule(k);
        const label = r.kind === 'non-numeric' ? '非数字' : r.kind === 'out-of-range' ? '超出范围' : '不在允许值内';
        out.push({
            key: k,
            kind: r.kind === 'enum' ? 'enum' : r.kind === 'out-of-range' ? 'out-of-range' : 'non-numeric',
            def: TUNING_DEFS[k].def,
            why: r.why,
            message: `调参项 ${k} 配置无效（${label}：${r.why}）`.replace('（超出范围：超出范围 ', '（超出范围 ') + `，本次已回退默认值 ${d.def}；请修改 deps-config.json 中的 ${k}，或在设置页保存有效值后恢复（未替你改写配置）`
        });
    }
    return out;
}
// Cover one longest transcription, with the historical 120-second margin.
export const lockTtlMsOf = (t) => Math.max(t.lockTtlMin * 60 * 1000, (t.asrTimeoutSec + 120) * 1000);
/** CLI settings are captured once at launch; only the existing hosted text
 * protocol overlays the two values that the host accepted earlier. */
export function resolveInvocationTuning(cfg, flagMs) {
    const out = normalizeTuning(cfg);
    if (flagMs != null && flagMs !== '') {
        const ms = Number(flagMs);
        if (Number.isFinite(ms) && ms > 0)
            out.asrMaxSec = Math.max(1, Math.round(ms / 1000));
    }
    return Object.freeze(out);
}
const HOSTED_TUNING_KEYS = ['asrTimeoutSec', 'toolTextCap'];
export function encodeHostedTuning(tuning) {
    return JSON.stringify(Object.fromEntries(HOSTED_TUNING_KEYS.map(k => [k, tuning?.[k]])));
}
export function hostedTuningKey(key) {
    return HOSTED_TUNING_KEYS.some(k => k === key);
}
export function decodeHostedTuning(serialized, local) {
    if (serialized === undefined)
        return null;
    let value;
    try {
        value = JSON.parse(serialized);
    }
    catch {
        return null;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    if (Object.keys(value).length !== HOSTED_TUNING_KEYS.length)
        return null;
    const result = { ...local };
    for (const key of HOSTED_TUNING_KEYS) {
        const v = Object.getOwnPropertyDescriptor(value, key)?.value;
        if (typeof v !== 'number' || !Number.isInteger(v) || !evalTuning(key, v).ok)
            return null;
        result[key] = v;
    }
    return Object.freeze(result);
}
