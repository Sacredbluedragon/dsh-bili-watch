import { sanitizeLoginLogMessage } from './diag.mjs';
import { tuningDefaults, tuningRanges } from './tuning.mjs';
import { saveSettings } from './settings.mjs';
export function panelActions(p) {
    return {
        readConfig: ({ send }) => send(200, { ok: true, data: { tuning: p.tuning(), defaults: tuningDefaults(), ranges: tuningRanges() } }),
        saveConfig: ({ body, send }) => { const reply = saveSettings(body, p.deleteModes, p.settings); send(reply.code, reply.body); },
        pick: async ({ send }) => {
            try {
                const dir = await p.chooseFolder();
                if (!dir)
                    return send(200, { ok: false, why: '已取消' });
                const w = p.saveFolder(dir);
                if (!w.ok)
                    return send(500, { ok: false, why: `保存失败：${w.why || '未知错误'}` });
                return send(200, { ok: true, data: { dir, restart: true } });
            }
            catch (error) {
                return send(500, { ok: false, why: error instanceof Error ? error.message : String(error) });
            }
        },
        download: async ({ body, send }) => { const result = await p.download(body); send(result.status, result.body); },
        delete: ({ body, send }) => send(200, { ok: true, data: p.delete(body) }),
        loginQr: async ({ send }) => { const r = await p.loginQr(); send(r.ok ? 200 : 502, r); },
        loginCheck: async ({ send }) => {
            let r;
            try {
                r = await p.loginCheck();
            }
            catch (error) {
                const name = error instanceof Error ? error.name : 'Error';
                const safe = sanitizeLoginLogMessage(error instanceof Error ? error.message : String(error));
                try {
                    p.warn(`[dsh-bili-watch] 检查登录状态失败（${name}）：${safe}`);
                }
                catch { }
                r = { ok: false, state: 'unknown', why: '暂时无法确认：本地检查过程出错' };
            }
            send(200, r);
        },
        loginPoll: async ({ body, send }) => {
            let r;
            try {
                r = await p.loginPoll(String(body.key ?? ''));
            }
            catch {
                r = { ok: false, state: 'error', why: '轮询失败：网络或响应异常' };
            }
            if (r.state === 'ok')
                p.recordLoginSuccess();
            send(200, r);
        }
    };
}
