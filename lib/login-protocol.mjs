const field = (v, key) => v !== null && typeof v === 'object' ? v[key] : undefined;
export function parseQrChallenge(body) {
    const data = field(body, 'data'), url = field(data, 'url'), key = field(data, 'qrcode_key');
    return typeof url === 'string' && url !== '' && typeof key === 'string' && key !== '' ? { url, key } : null;
}
export function classifyQrPoll(body) {
    // Accept the historical waiting/scanned/expired numeric-string map keys;
    // confirmation has always required numeric zero.
    switch (field(field(body, 'data'), 'code')) {
        case 0: return 'confirmed';
        case 86101:
        case '86101': return 'waiting';
        case 86090:
        case '86090': return 'scanned';
        case 86038:
        case '86038': return 'expired';
        default: return 'unknown';
    }
}
const whyOf = (j, fallback) => {
    const why = field(j, 'why');
    return typeof why === 'string' && why ? why : fallback;
};
const succeeds = (j) => {
    const ok = field(j, 'ok');
    // Compatibility for the historical state-only reader. Explicit
    // negative/invalid ok never means a successful local write.
    return ok === undefined || ok === true;
};
export function pollStep(j) {
    const state = field(j, 'state');
    if (state === 'ok' && succeeds(j))
        return { act: 'ok', state, why: '' };
    if (state === 'expired' || state === 'error')
        return { act: 'stop', state, why: whyOf(j, '') };
    if (state === 'waiting' || state === 'scanned')
        return { act: 'wait', state, why: '' };
    return { act: 'retry', state: 'unknown', why: whyOf(j, '后端没有返回状态') };
}
export function checkStep(j) {
    const state = field(j, 'state');
    if (state === 'ok' && succeeds(j))
        return { state, why: whyOf(j, '凭证有效') };
    if (state === 'expired')
        return { state, why: whyOf(j, '凭证已失效') };
    return { state: 'unknown', why: whyOf(j, '暂时无法确认：未取得预期的接口数据') };
}
