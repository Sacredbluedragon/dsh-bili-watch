/// <reference path="./artifact-node.d.ts" />
/// <reference path="./bili-api-node.d.ts" />
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
// One instance belongs to one CLI process/DEPS. The login-status host intentionally
// uses its bare headers; comments also intentionally omit the device cookie.
function anonBuvid3(deps) {
    const f = join(deps, '.anon-buvid3');
    try {
        const v = readFileSync(f, 'utf8').trim();
        if (/^[0-9A-F]{32}infoc$/i.test(v))
            return v;
    }
    catch { }
    const v = randomBytes(16).toString('hex').toUpperCase() + 'infoc';
    try {
        mkdirSync(deps, { recursive: true });
        writeFileSync(f, v, 'utf8');
    }
    catch { }
    return v;
}
export function lazyAnonHeaders(deps, { ua, ref }) {
    let cookie = '';
    return { 'User-Agent': ua, Referer: ref, get Cookie() {
            if (!cookie)
                cookie = `buvid3=${anonBuvid3(deps)}; LIVE_BUVID=AUTO2017312312312312; PVID=1`;
            return cookie;
        } };
}
