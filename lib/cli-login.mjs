/** CLI login owns a resumable local challenge, not a global account session. */
import { classifyLoginError, classifyLoginResponse } from './login-check.mjs';
import { classifyQrPoll, parseQrChallenge } from './login-protocol.mjs';
const field = (v, k) => v !== null && typeof v === 'object' ? v[k] : undefined;
export async function runCliLogin(opts, io) {
    const fail = (text) => { io.err(text); return 1; };
    if (opts.check) {
        const cred = io.cred();
        if (!cred)
            return fail(`✗ 还没登录（${io.credPath} 不存在），先跑 node look.mjs login`);
        let j;
        try {
            j = await io.check(cred);
        }
        catch (e) {
            return fail(`? 暂时无法确认登录状态：${classifyLoginError(e).why}。请稍后重试；不要据此重新扫码`);
        }
        const verdict = classifyLoginResponse(j);
        if (verdict.state === 'ok') {
            const d = field(j, 'data'), lv = field(field(d, 'level_info'), 'current_level') ?? field(d, 'level') ?? null;
            io.out(`✓ 凭证有效：${field(d, 'uname')}（mid=${field(d, 'mid')}${lv === null ? '' : `，Lv${lv}`}）`);
            return 0;
        }
        if (verdict.state === 'expired')
            return fail(`✗ 凭证已失效：code=${verdict.code}（重新跑 node look.mjs login）`);
        if (field(j, 'code') === -352)
            return fail('? 暂时无法确认登录状态：收到受限响应（code=-352）；请稍后重试，不要据此重新扫码');
        const value = field(j, 'code'), code = typeof value === 'number' ? value : '无';
        return fail(`? 暂时无法确认登录状态：未取得预期的接口数据或响应形状不认识（code=${code}）；请稍后重试，不要据此重新扫码`);
    }
    if (opts.poll) {
        const explicit = typeof opts.key === 'string' && opts.key !== '';
        const localKey = () => { try {
            return field(io.readKey(), 'qrcode_key');
        }
        catch {
            return undefined;
        } };
        const key = explicit ? opts.key : localKey();
        if (typeof key !== 'string' || !key)
            return fail('✗ 没有待轮询的二维码，先跑 node look.mjs login');
        // By-file resume is bound to the current local challenge. Explicit --key remains
        // an independently authorized login. It may not delete a different local key.
        const superseded = () => !explicit && localKey() !== key;
        const removeOwn = () => { try {
            if (localKey() === key)
                io.removeKey();
        }
        catch { /* old cleanup is best effort */ } };
        const replaced = () => fail('✗ 本次本地二维码已被取代或移除，请重新运行 login --poll');
        io.out('等手机确认中（每 3 秒一次，最多 5 分钟）…');
        let last = '';
        for (let i = 0; i < 100; i++) {
            if (superseded())
                return replaced();
            let reply;
            try {
                reply = await io.poll(key);
            }
            catch {
                return fail('? 暂时无法确认扫码进度：网络请求失败；请稍后重试 login --poll');
            }
            if (superseded())
                return replaced();
            const state = classifyQrPoll(reply.body);
            if (state === 'confirmed') {
                let jar;
                try {
                    jar = await io.prepare(reply.cookies);
                }
                catch {
                    return fail('? 暂时无法确认扫码进度：登录响应异常；请稍后重试 login --poll');
                }
                if (superseded())
                    return replaced();
                if (jar.sessdata) {
                    try {
                        io.saveCred({ sessdata: jar.sessdata, bili_jct: jar.bili_jct || '', buvid3: jar.buvid3 || '', buvid4: jar.buvid4 || '', mid: jar.dedeuserid || '', note: '扫码登录（look.mjs login），只用于读取 AI 字幕' });
                    }
                    catch {
                        return fail('✗ 凭证写入失败');
                    }
                    removeOwn();
                    io.out(`\n✓ 登录成功，凭证已写入 ${io.credPath}`);
                    io.out('  现在 node look.mjs sub <BV> 就会用登录态抓 AI 字幕');
                    return 0;
                }
            }
            if (state === 'expired') {
                removeOwn();
                return fail('\n✗ 二维码已过期，重新跑 node look.mjs login');
            }
            const visible = state === 'confirmed' ? 'unknown' : state;
            if (visible !== last) {
                io.out(visible === 'scanned' ? '  已扫码，等手机点确认…' : visible === 'waiting' ? '  等待扫码…' : '  暂时无法确认扫码进度，继续等待…');
                last = visible;
            }
            await io.sleep(3000);
        }
        removeOwn();
        return fail('\n✗ 超时（5 分钟），重新跑 node look.mjs login');
    }
    let challenge;
    try {
        challenge = parseQrChallenge(await io.generate());
    }
    catch {
        return fail('✗ 生成二维码失败：网络或响应异常');
    }
    if (!challenge)
        return fail('✗ 生成二维码失败：返回里没有有效 url 或 key');
    try {
        await io.render(challenge.url);
    }
    catch {
        return fail('✗ 二维码渲染失败');
    }
    io.out(`链接: ${challenge.url}`);
    io.out(`二维码 key: ${challenge.key}`);
    io.out('手机 B站 → 我的 → 扫一扫；扫完运行: node look.mjs login --poll');
    try {
        io.saveKey({ qrcode_key: challenge.key, url: challenge.url });
    }
    catch {
        return fail('✗ 登录信息写入失败');
    }
    return 0;
}
