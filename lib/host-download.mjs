/** One admitted host download. Existing download-action owns admission, the current
 * receipt and the terminal verdict. This module owns the child-to-verdict lifecycle.
 * Native platform, I/O and cache probes are supplied by the host, not imported globally. */
import { finishDownload, installStepsForRun, recheckDownload } from './download-action.mjs';
import { createStreamLineSanitizer, sanitizeLogLine, sanitizeWhy } from './diag.mjs';
const record = (v) => v !== null && typeof v === 'object' ? v : {};
function launchWhy(error) {
    const e = record(error);
    const known = { ENOENT: '找不到安装器或解释器', EACCES: '没有执行权限', EPERM: '系统拒绝执行' };
    const code = typeof e.code === 'string' ? e.code : '';
    return '启动失败：' + (Object.hasOwn(known, code) ? known[code] + '（' + code + '）' : sanitizeWhy(String(e.message || ''), 240) || '未取得具体原因');
}
export function startHostDownload(c, busy, runs, p) {
    const { target, runId, ids } = c;
    const current = () => runs.get(target)?.runId === runId && runs.get(target)?.state === 'running';
    const log = (s) => { try {
        p.log(sanitizeLogLine(s));
    }
    catch { /* diagnostics are best effort */ } };
    const invalidate = () => { try {
        p.invalidate();
    }
    catch { /* cache invalidation is best effort */ } };
    log('开始下载 ' + target);
    let output = null, outputComplete = true;
    try {
        output = p.openOutput();
    }
    catch {
        outputComplete = false;
    }
    let terminal = false, closing = false;
    let emitted = false, lockLine = '';
    const tail = [];
    const streams = [];
    const receive = (safe) => {
        if (terminal || !current())
            return;
        emitted = true;
        if (!lockLine && safe.includes('已经有一个安装进程在跑'))
            lockLine = safe.trim();
        if (safe.trim()) {
            tail.push(safe.trimEnd());
            if (tail.length > 8)
                tail.shift();
        }
        try {
            output?.write(safe + '\n');
        }
        catch {
            outputComplete = false;
        }
    };
    const closeOutput = () => {
        const o = output;
        output = null;
        try {
            o?.close();
        }
        catch {
            outputComplete = false;
        }
    };
    const finish = (v, steps = {}, recordDependency = true) => {
        if (terminal)
            return;
        terminal = true;
        closeOutput();
        const note = sanitizeWhy(v.note, 600), safe = { ok: v.ok, note };
        if (!finishDownload(target, runId, busy, runs, safe, () => {
            if (!recordDependency)
                return; // Lock admission failed before any dependency was attempted.
            try {
                p.persist(safe, tail.join('\n'), steps);
            }
            catch {
                log(target + ' 本次失败记录写入未确认');
            }
        }))
            return;
        log(target + ' 结束，' + note + (v.ok ? '（成功）' : '（失败）') + (outputComplete ? '（详细输出见 deps\\download.out.log）' : '（详细输出文件未能完整写入）'));
    };
    const flush = () => { for (const s of streams) {
        try {
            s.end();
        }
        catch { }
    } };
    const launchError = (e) => {
        if (terminal || closing)
            return;
        closing = true;
        flush();
        const why = launchWhy(e);
        if (current()) {
            log('启动失败 ' + target + '：' + why);
            invalidate();
        }
        finish({ ok: false, note: why });
    };
    let child;
    try {
        child = p.launch();
    }
    catch (e) {
        const why = launchWhy(e);
        launchError(e);
        return { started: false, target, runId, why };
    }
    log(target + ' 进程已拉起：pid=' + (child.pid ?? '?') + ' detached=' + c.detached +
        ' shell=' + c.command + ' electron=' + c.electron + ' runAsNode=' + c.runAsNode);
    // Attach the error listener before the output handlers. A live child's control
    // error is not proof of termination; only the close event is that evidence.
    child.on('error', e => {
        if (terminal || closing || !current())
            return;
        if (child.pid) {
            log(target + ' 进程事件：' + sanitizeWhy(String(record(e).message || '原因未知'), 240));
            return;
        }
        launchError(e);
    });
    for (const stream of [child.stdout, child.stderr]) {
        if (!stream)
            continue;
        const lines = createStreamLineSanitizer(receive);
        streams.push(lines);
        stream.on('data', chunk => { if (!terminal && !closing && current())
            lines.push(chunk); });
    }
    child.on('close', (code, signal) => {
        if (terminal || closing)
            return;
        if (!current()) {
            closing = true;
            closeOutput();
            return;
        }
        if (!child.pid && !signal) {
            let cause = {};
            if (typeof code === 'number' && Number.isInteger(code) && code < 0) {
                try {
                    cause = { code: p.errno(code) };
                }
                catch { }
            }
            // A close-first native event can be followed by the more specific error.
            p.defer(() => launchError(cause));
            return;
        }
        closing = true;
        flush();
        closeOutput();
        // Never infer this run's output from a shared append file (another host or
        // prior run can append/rotate it). Keep only this child's sanitized evidence.
        const verdictCtx = { outLogAvailable: outputComplete, emptyOutput: !emitted, shell: c.command,
            lockBusy: code === 3 && !signal ? '本次未开始安装：' + (lockLine || '安装锁未获准，无法确认占用方') + '；不是依赖损坏，稍后刷新、等锁释放再重试；锁文件：' + c.lockPath : '' };
        invalidate();
        let steps = {};
        try {
            steps = installStepsForRun(p.readInstall(), target, c.startedAt, runId, ids);
        }
        catch { /* missing receipt fails closed */ }
        const ctx = { ...verdictCtx, ids, install: { steps } };
        // Keep the target occupied throughout asynchronous recheck. A rejected probe
        // still publishes an explicit terminal receipt, with no false success.
        // Panel yt-dlp availability measures file presence, not a running version.
        // The single-install outcome needs both the current install receipt and a
        // fresh host version observation; do not rewrite the independent status row.
        const probes = { ...p.probe, rows: async () => {
                const version = target === 'ytdlp' ? await p.ytdlpVersion() : null;
                const rows = await p.probe.rows();
                return version === null || version.trim() ? rows : rows.map(row => row.id === 'ytdlp' ? { ...row, ok: false } : row);
            } };
        void recheckDownload(target, code, signal, ctx, probes).then(v => finish(v, steps, !verdictCtx.lockBusy), () => finish({ ok: false, note: '安装进程已结束，未能确认结果' }, steps));
    });
    try {
        child.unref();
    }
    catch { /* actual child still running: do not clear active receipt */ }
    return { started: true, target, runId, log: c.log, ...(outputComplete ? { outLog: c.outLog } : {}) };
}
