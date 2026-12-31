import { PROBE_STATUS } from './ffmpeg-status.mjs';
function current(capability, scope, reason, evidence) {
    return { capability, scope, reason, evidence };
}
export function binaryCurrent(hit, attempts) {
    const unknown = attempts.find(a => a.status === 'timeout' || a.status === 'error');
    return current(hit ? 'available' : unknown ? 'unknown' : 'unavailable', 'version', hit ? 'ok' : unknown?.status ?? 'no_usable_candidate', 'probe');
}
function isFfmpegHardFailure(status) {
    return status === 'nonzero' || status === 'not_executable';
}
export function ffmpegVersionCurrent(hit, attempts) {
    const base = binaryCurrent(hit, attempts);
    if (base.capability !== 'unavailable')
        return base;
    const rejected = attempts.find(a => isFfmpegHardFailure(a.status));
    return rejected ? { ...base, reason: rejected.status } : base;
}
export function ffmpegVersionProblem(fact) {
    return fact.capability === 'unavailable' && isFfmpegHardFailure(fact.reason) ? '找到候选但不能运行' : '';
}
export function pythonCurrent(readiness, cached = false) {
    const stage = readiness.stage;
    const state = readiness.ok ? 'available' : stage.endsWith('_unproven') ? 'unknown' : 'unavailable';
    return current(state, readiness.requireModel ? 'python_and_model' : 'python_environment', stage, cached ? 'cached_probe' : 'probe');
}
export function modelCurrent(state) {
    return current(state === 'complete' ? 'available' : state === 'unreadable' ? 'unknown' : 'unavailable', 'model_files', state, 'local_check');
}
export function localCurrent(ok, scope, state = '') {
    return current(state === 'not_applicable' ? 'not_applicable' : state === 'unknown' || state === 'not_detected' ? 'unknown' : ok ? 'available' : 'unavailable', scope, state || (ok ? 'ok' : 'not_ready'), 'local_check');
}
function record(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
function atOf(v) {
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}
function installStatus(v) {
    return v === 'ok' || v === 'skipped' || v === 'failed' || v === 'guide' ? v : 'unknown';
}
/** Failure record wins ties (e.g. install wrote packages but load failed). Time unknown cannot prove precedence. */
export function lastOperation(install, fail) {
    const i = record(install), f = record(fail);
    const instAt = atOf(i?.at), failAt = atOf(f?.at);
    if (i && f && (instAt === null || failAt === null))
        return { status: 'unknown', at: null, source: 'install_receipt' };
    if (f && (!i || (failAt ?? 0) >= (instAt ?? 0)))
        return { status: 'failed', at: failAt, source: 'failure_record' };
    return i ? { status: installStatus(i.status), at: instAt, source: 'install_receipt' } : null;
}
export function dependencyStatus(observation, install = null, fail = null) {
    return { current: observation, lastOperation: lastOperation(install, fail) };
}
export function operationText(operation) {
    if (operation === null)
        return '';
    const labels = { ok: '安装复检成功', skipped: '安装步骤跳过', failed: '安装失败', guide: '仅提供安装指引', unknown: '结果未知' };
    return '最近操作记录：' + labels[operation.status] + '（不代表当前可用性）';
}
/**
 * 就绪阶段（面板、doctor、CLI 共用的唯一判定口径）。
 * Python/脚本/依赖导入/模型各阶段分开，未知与缺失/失败分开。
 */
export const PY_READY_STAGE = Object.freeze({
    READY: 'ready',
    PYTHON_MISSING: 'python_missing',
    PYTHON_UNAVAILABLE: 'python_unavailable',
    PYTHON_UNPROVEN: 'python_unproven',
    SCRIPT_MISSING: 'script_missing',
    IMPORT_FAILED: 'import_failed',
    IMPORT_UNPROVEN: 'import_unproven',
    MODEL_MISSING: 'model_missing',
    MODEL_INCOMPLETE: 'model_incomplete',
    MODEL_UNPROVEN: 'model_unproven',
});
const UNPROVEN_STATUS = new Set([PROBE_STATUS.TIMEOUT, PROBE_STATUS.ERROR]);
const PYTHON_UNAVAILABLE_STATUS = new Set([PROBE_STATUS.MISSING, PROBE_STATUS.NOT_EXECUTABLE]);
/**
 * 把一次导入探针结果归一成 {state, status, why}：
 *   skipped（没探测）/ ok / failed（有明确失败证据，如退出码非零）/ unproven（超时、探测异常，不能判失败）。
 * 兼容 doctor 注入回调的旧形态：true/false/{ok,why}；非 true 的字符串等一律不当成功。
 */
export function importProbeOutcome(result) {
    if (result === undefined || result === null)
        return { state: 'skipped', status: '', why: '' };
    if (result === true)
        return { state: 'ok', status: PROBE_STATUS.OK, why: '' };
    if (typeof result === 'object' && result !== null) {
        const status = String(('status' in result && result.status) || '');
        const why = String(('why' in result && result.why) || '');
        if ('ok' in result && result.ok === true)
            return { state: 'ok', status: status || PROBE_STATUS.OK, why };
        if (UNPROVEN_STATUS.has(status))
            return { state: 'unproven', status, why };
        return { state: 'failed', status, why };
    }
    return { state: 'failed', status: '', why: String(result ?? '') };
}
export function pythonEnvReadiness({ kind = 'asr', pythonFound = false, pythonStatus = '', scriptFound = false, importProbe = null, modelState = '', requireModel = kind !== 'ocr', } = {}) {
    const pyStatus = String(pythonStatus || '');
    const imp = importProbeOutcome(importProbe);
    const state = String(modelState || '');
    let stage = PY_READY_STAGE.READY;
    let ok = true;
    if (!pythonFound) {
        stage = PY_READY_STAGE.PYTHON_MISSING;
        ok = false;
    }
    else if (UNPROVEN_STATUS.has(pyStatus)) {
        stage = PY_READY_STAGE.PYTHON_UNPROVEN;
        ok = false;
    }
    else if (PYTHON_UNAVAILABLE_STATUS.has(pyStatus) || (pyStatus && pyStatus !== PROBE_STATUS.OK)) {
        stage = PY_READY_STAGE.PYTHON_UNAVAILABLE;
        ok = false;
    }
    else if (!scriptFound) {
        stage = PY_READY_STAGE.SCRIPT_MISSING;
        ok = false;
    }
    else if (imp.state === 'unproven') {
        stage = PY_READY_STAGE.IMPORT_UNPROVEN;
        ok = false;
    }
    else if (imp.state === 'failed') {
        stage = PY_READY_STAGE.IMPORT_FAILED;
        ok = false;
    }
    else if (requireModel) {
        if (state === 'complete') {
            stage = PY_READY_STAGE.READY;
        }
        else if (state === 'missing' || state === 'empty') {
            stage = PY_READY_STAGE.MODEL_MISSING;
            ok = false;
        }
        else if (state === 'partial') {
            stage = PY_READY_STAGE.MODEL_INCOMPLETE;
            ok = false;
        }
        else {
            // unreadable 或调用方没给状态：不能断言模型缺失/不完整，按未证实处理。
            stage = PY_READY_STAGE.MODEL_UNPROVEN;
            ok = false;
        }
    }
    return {
        ok,
        kind,
        stage,
        pythonFound: Boolean(pythonFound),
        pythonStatus: pyStatus,
        scriptFound: Boolean(scriptFound),
        import: imp,
        modelState: state,
        requireModel: Boolean(requireModel),
    };
}
