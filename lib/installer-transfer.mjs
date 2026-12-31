/** Installer transfer orchestration: native spawning, clocks and filesystem remain explicit ports. */
import { createStreamLineSanitizer, sanitizeLogLine } from './diag.mjs';
import { stepRecord } from './download-action.mjs';
const errorText = (e) => typeof e === 'object' && e !== null && 'message' in e ? String(e.message) : String(e);
function failureText(e) {
    if (typeof e === 'object' && e !== null && 'code' in e && e.code)
        return String(e.code);
    return errorText(e);
}
export function createLoggedRunner(dry, p) {
    return async function runLogged(cmd, args, opts = {}) {
        if (dry)
            return p.run(cmd, args, opts);
        const offset = p.outLogSize(), timeout = Number(opts.timeout) || 0;
        return new Promise(resolve => {
            let child;
            try {
                child = p.spawn(cmd, args, opts);
            }
            catch (e) {
                resolve({ code: -1, out: '', err: `命令启动/执行失败（${failureText(e)}）`, error: { message: errorText(e) }, outLog: p.readOutLogFrom(offset) });
                return;
            }
            let settled = false, closed = false, timedOut = false;
            let spawnErr = null, exitCode = null, timer = null, streamsPending = 0;
            const finish = () => {
                if (settled || !closed || streamsPending > 0)
                    return;
                settled = true;
                timer?.cancel();
                let err = '', error = null;
                if (timedOut) {
                    err = `命令超时（${timeout} ms，进程已被终止）`;
                    error = Object.assign(new Error(err), { code: 'ETIMEDOUT' });
                }
                else if (spawnErr) {
                    err = `命令启动/执行失败（${spawnErr.code || spawnErr.message}）`;
                    error = spawnErr;
                }
                resolve({ code: exitCode ?? -1, out: '', err, error, outLog: p.readOutLogFrom(offset) });
            };
            if (timeout > 0)
                timer = p.schedule(() => {
                    timedOut = true;
                    try {
                        child.kill('SIGTERM');
                    }
                    catch { }
                    p.schedule(() => { try {
                        child.kill('SIGKILL');
                    }
                    catch { } }, 1000).unref();
                }, timeout);
            for (const stream of child.streams) {
                streamsPending++;
                let done = false;
                const lines = createStreamLineSanitizer(safe => { try {
                    p.appendOutLog(safe + '\n');
                }
                catch { } });
                stream.onData(chunk => lines.push(chunk));
                stream.onEnd(() => { if (done)
                    return; done = true; lines.end(); streamsPending--; finish(); });
            }
            child.onError(e => { spawnErr = spawnErr || e; if (child.pid == null) {
                closed = true;
                finish();
            } });
            child.onClose(code => { exitCode = code; closed = true; finish(); });
        });
    };
}
export function createDownload(cfg, p) {
    const mb = (n) => `${Math.round((n / 1024 / 1024) * 10) / 10} MB`;
    return async function download(url, out, label, depId = '', stagedDestination) {
        const tmp = `${out}.part`, urlSafe = sanitizeLogLine(url);
        if (cfg.dry) {
            const px = cfg.proxy ? ` --proxy "${cfg.proxySafe}"` : '';
            p.print(`    [dry-run] curl -L --fail --proto =https --proto-redir =https${px} -C - -o "${tmp}" "${urlSafe}"`);
            return;
        }
        const via = cfg.proxy ? `代理 ${cfg.proxySafe}` : '直连';
        p.log(`下载 ${label}（${via}）：${urlSafe}`);
        p.part({ dep: depId, part: tmp, out, label, url, at: p.now(), pid: p.pid });
        const curl = p.curlBin();
        let r;
        if (p.exists(tmp)) {
            p.print(`    发现上次没下完的 .part（${mb(p.size(tmp))}），续传 ${label} ...`);
            r = await p.runLogged(curl, [...p.curlBase(), '-C', '-', '-o', tmp, url], { timeout: 0 });
            if (r.code !== 0) {
                p.print('    续传失败（服务器可能不支持 Range），删掉从头重下');
                p.log(`续传失败（curl 退出码 ${r.code}），删掉 .part 从头重下 ${label}`);
                try {
                    p.remove(tmp);
                }
                catch { }
                r = await p.runLogged(curl, [...p.curlBase(), '-o', tmp, url], { timeout: 0 });
            }
        }
        else {
            p.print(`    下载 ${label} ...`);
            r = await p.runLogged(curl, [...p.curlBase(), '-o', tmp, url], { timeout: 0 });
        }
        if (r.code !== 0 || !p.exists(tmp)) {
            try {
                if (p.exists(tmp))
                    p.remove(tmp);
            }
            catch { }
            let hint = `curl 退出码 ${r.code}`;
            if (r.error)
                hint += `（${r.error.message}）`;
            if (r.code === 35 || /SEC_E_NO_CREDENTIALS|schannel/i.test(r.err || r.outLog || ''))
                hint += '；本机 curl 这一路不可用（TLS/Schannel 握手失败，不是网络断）：换一个 curl（如 Git for Windows 自带的 curl.exe）、设 --proxy 走代理，或改用 Python 侧下载（pip / huggingface_hub 走 HTTP(S)_PROXY）';
            else if (!cfg.proxy)
                hint += '；如果这台机器要走代理，试 --proxy 或检查 --no-proxy';
            p.log(`下载失败 ${label}（${hint}）：${urlSafe}`);
            p.part(null);
            throw new Error(`下载失败：${urlSafe}（${sanitizeLogLine(hint)}）`);
        }
        const size = p.size(tmp), destination = stagedDestination ?? out;
        try {
            try {
                p.remove(destination);
            }
            catch { }
            p.copy(tmp, destination);
            try {
                p.remove(tmp);
            }
            catch { }
        }
        finally {
            p.part(null);
        }
        p.log(`下载完成 ${label}（${mb(size)}）-> ${destination}`);
        if (cfg.verifyHash)
            p.print(`    SHA256(${label}) = ${p.hash(destination)}`);
    };
}
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export function createReceipt(cfg, p) {
    const cleanResultText = (v, max = 400) => sanitizeLogLine(String(v ?? '')).split(cfg.deps).join('<deps>').split(cfg.root).join('<plugin>').slice(0, max);
    function commandFailureDetail(r) {
        const candidates = String(r.outLog || '').split(/\r?\n/).slice(-12).map(line => cleanResultText(line, 200).trim());
        candidates.push(cleanResultText(r.err || '', 200).trim());
        return candidates.reverse().find(line => line && !line.includes('[redacted]')) || '';
    }
    function clean(v) {
        if (typeof v === 'string')
            return cleanResultText(v);
        if (Array.isArray(v))
            return v.map(clean);
        if (v && typeof v === 'object') {
            const o = {};
            for (const [k, vv] of Object.entries(v))
                if (vv !== undefined)
                    o[k] = clean(vv);
            return o;
        }
        return v;
    }
    function readStore() {
        try {
            const j = JSON.parse(p.read(cfg.file));
            if (isRecord(j))
                return { ...j, steps: isRecord(j.steps) ? j.steps : {} };
        }
        catch { }
        return { steps: {} };
    }
    function persist(id, res) {
        if (cfg.dry)
            return;
        const cleaned = clean(res || {});
        // Inputs are the existing step result protocol, sanitized recursively without changing its shape.
        const fields = isRecord(cleaned) ? cleaned : {};
        const step = stepRecord(cfg.target, cfg.runId, p.now(), fields);
        const cur = readStore();
        cur.at = step.at;
        cur.lastTarget = cfg.target;
        cur.steps = { ...(isRecord(cur.steps) ? cur.steps : {}), [id]: step };
        const tmp = `${cfg.file}.${cfg.pid}.tmp`;
        try {
            p.write(tmp, JSON.stringify(cur));
            p.rename(tmp, cfg.file);
        }
        catch (e) {
            try {
                p.remove(tmp);
            }
            catch { }
            let lastErr = e;
            try {
                p.write(cfg.file, JSON.stringify(cur));
            }
            catch (e2) {
                lastErr = e2;
            }
            const msg = `安装回执写入失败（${cfg.file}）：${errorText(lastErr)}；宿主将无法确认本次安装结果`;
            p.warn(`    ! ${msg}`);
            try {
                p.log(msg);
            }
            catch { }
        }
    }
    return { cleanResultText, commandFailureDetail, persist };
}
