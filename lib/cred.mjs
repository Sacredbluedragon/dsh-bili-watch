/// <reference path="./cred-node.d.ts" />
/** 现役凭证规则；调用者拥有文案、时间预算与登录授权。 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import process from 'node:process';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from './config.mjs';
export const CRED_FIELDS = ['sessdata', 'bili_jct', 'buvid3', 'buvid4'];
const record = (v) => v !== null && (typeof v === 'object' || typeof v === 'function');
const field = (v, k) => record(v) ? v[k] : undefined;
const failedMessage = (e) => String(field(e, 'message') || e);
export function missingCredFields(obj) {
    return CRED_FIELDS.filter(k => !field(obj, k));
}
export function credPaths(deps) {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh');
    return { shared: join(home, 'bili-watch', 'credential.json'), legacy: join(deps, 'credential.json') };
}
export function readCred(path) {
    let raw;
    try {
        raw = readFileSync(path, 'utf8');
    }
    catch (e) {
        return { ok: false, why: field(e, 'code') === 'ENOENT' ? 'enoent' : 'unreadable', message: failedMessage(e) };
    }
    let j;
    try {
        j = JSON.parse(raw);
    }
    catch (e) {
        return { ok: false, why: 'bad-json', message: failedMessage(e) };
    }
    const missing = missingCredFields(j);
    // 原规则只判字段 truthiness，不升级成字符串验证；未识别的字段和值保持原样。
    if (missing.length || !record(j))
        return { ok: false, why: 'incomplete', missing, value: j };
    return { ok: true, value: j };
}
function chooseCredential({ shared, legacy }) {
    if (existsSync(shared))
        return { kind: 'shared', path: shared };
    if (existsSync(legacy))
        return { kind: 'legacy', path: legacy };
    return { kind: 'none', path: shared };
}
/** 执行侧仅在旧文件完整且无 shared 时迁移，原子写失败继续使用原内容。 */
export function adoptLegacyCred(paths) {
    const choice = chooseCredential(paths);
    if (choice.kind === 'shared')
        return { path: choice.path, cred: null, moved: false, sharedExists: true };
    if (choice.kind === 'none')
        return { path: choice.path, cred: null, moved: false, sharedExists: false };
    const r = readCred(choice.path);
    if (!r.ok)
        return { path: choice.path, cred: null, moved: false, sharedExists: false, problem: r.why, missing: r.missing, message: r.message };
    try {
        mkdirSync(dirname(paths.shared), { recursive: true });
        writeJsonAtomic(paths.shared, r.value, 2, { mode: 0o600 });
        return { path: paths.shared, cred: r.value, moved: true, sharedExists: false };
    }
    catch (e) {
        return { path: choice.path, cred: r.value, moved: false, sharedExists: false, problem: 'write-failed', message: failedMessage(e) };
    }
}
/** doctor 只观察同一选份规则；预测迁移落点但从不执行写盘。 */
export function runtimeCredPick(paths) {
    const choice = chooseCredential(paths);
    if (choice.kind === 'none')
        return { ok: false, path: choice.path, why: 'enoent' };
    const r = readCred(choice.path);
    if (!r.ok)
        return { ok: false, path: choice.path, why: r.why, missing: r.missing };
    if (choice.kind === 'legacy')
        return { ok: true, path: paths.shared, migrated: true };
    return { ok: true, path: choice.path };
}
export function pickLoginCookies(list) {
    const jar = {};
    const want = { SESSDATA: 'sessdata', bili_jct: 'bili_jct', DedeUserID: 'dedeuserid', buvid3: 'buvid3', buvid4: 'buvid4' };
    for (const raw of list ?? []) {
        const first = String(raw).split(';')[0] || '';
        const i = first.indexOf('=');
        if (i <= 0)
            continue;
        const k = first.slice(0, i).trim(), v = first.slice(i + 1).trim();
        const mapped = want[k];
        if (mapped && v)
            jar[mapped] = v;
    }
    return jar;
}
/** 只补缺字段，保留先前实现的宽松 truthiness、超时和错误吞吐边界。 */
export async function fillBuvids(jar, { timeoutMs, ua, spi }) {
    if (jar.buvid3 && jar.buvid4)
        return jar;
    try {
        const r = await fetch(spi, { headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(timeoutMs) });
        const j = await r.json();
        const data = field(j, 'data'), b3 = field(data, 'b_3'), b4 = field(data, 'b_4');
        if (!jar.buvid3 && b3)
            jar.buvid3 = b3;
        if (!jar.buvid4 && b4)
            jar.buvid4 = b4;
    }
    catch { }
    return jar;
}
