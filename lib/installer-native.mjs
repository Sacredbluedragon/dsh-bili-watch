export function createSyncRunner(spawn, env) {
    return (cmd, args, opts = {}) => {
        const r = spawn(cmd, args, {
            encoding: opts.fd == null ? 'utf8' : undefined, windowsHide: true, env: opts.env || env(), cwd: opts.cwd,
            timeout: opts.timeout ?? 0, maxBuffer: 64 * 1024 * 1024, ...(opts.fd == null ? {} : { stdio: ['ignore', opts.fd, opts.fd] }),
        });
        let err = r.stderr ? String(r.stderr).trim() : '';
        if (r.error) {
            const msg = r.error.code === 'ETIMEDOUT' ? `命令超时（${opts.timeout ?? 0} ms，进程已被终止）` : `命令启动/执行失败（${r.error.code || r.error.message}）`;
            err = err ? `${err}\n${msg}` : msg;
        }
        return { code: r.status ?? -1, out: r.stdout ? String(r.stdout).trim() : '', err, ...(r.error ? { error: r.error } : {}) };
    };
}
export function createToolSelector(win, env, p) {
    function whichAll(cmd) {
        const r = p.run(win ? 'where' : 'which', [cmd]);
        return r.code === 0 ? r.out.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [];
    }
    function which(cmd) { return whichAll(cmd)[0] || ''; }
    function wininetProxy() {
        if (!win)
            return '';
        try {
            const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
            const en = p.run('reg', ['query', key, '/v', 'ProxyEnable']);
            if (en.code !== 0 || !/0x1\b/.test(en.out))
                return '';
            const sv = p.run('reg', ['query', key, '/v', 'ProxyServer']);
            return sv.code === 0 ? (sv.out.match(/ProxyServer\s+REG_SZ\s+(.+)/)?.[1] || '').trim() : '';
        }
        catch {
            return '';
        }
    }
    const system = (name) => p.join(env.SystemRoot || 'C:\\Windows', 'System32', name);
    function curlBin() { if (!win)
        return 'curl'; const sys = system('curl.exe'); return p.exists(sys) ? sys : 'curl.exe'; }
    function tarBin() { if (!win)
        return 'tar'; const sys = system('tar.exe'); if (p.exists(sys))
        return sys; throw new Error(`找不到 ${sys}（Windows 10 1803+ 自带 bsdtar）。请手动解压 ffmpeg.zip 或用系统包管理器装 ffmpeg。`); }
    return { whichAll, which, wininetProxy, curlBin, tarBin };
}
export function curlArguments(proxy) {
    const a = ['-L', '--fail', '--proto', '=https', '--proto-redir', '=https', '--retry', '3', '--connect-timeout', '20'];
    if (proxy)
        a.push('--proxy', proxy);
    return a;
}
export function createInstallReporter(target, p) {
    function event(e) {
        if (e.kind === 'start')
            p.log('开始：' + e.id);
        else if (e.kind === 'done')
            p.log('完成：' + e.id);
        else if (e.kind === 'failed') {
            p.log('失败：' + e.id + ' —— ' + e.note);
            p.warn('「' + e.id + '」失败：' + e.note);
        }
    }
    function finish(result) {
        p.print('');
        if (result.exitCode !== 0) {
            p.warn(`有 ${result.failed} 项失败，看上面每项的原因；已完成的项不受影响。`);
            p.log(`==== 结束：${result.failed} 项失败（Target=${target}）`);
            return result.exitCode;
        }
        p.recordVersions();
        p.print('完成。验证：node tools/look.mjs view <BV号>');
        p.log(`==== 结束：全部完成（Target=${target}）`);
        return 0;
    }
    return { event, finish };
}
