/** Installer-session policy: receives CLI/environment facts, never probes or writes on import. */
import { DOWNLOADABLE_IDS, installPlan } from './download-action.mjs';
export function parseOption(argv, name, def = '') {
    const i = argv.indexOf(`--${name}`);
    if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--'))
        return argv[i + 1];
    const eq = argv.find(a => a.startsWith(`--${name}=`));
    return eq ? eq.slice(name.length + 3) : def;
}
const targets = ['all', ...DOWNLOADABLE_IDS, 'where', 'lockcheck'];
const flags = new Set(['force', 'dry-run', 'verify-hash', 'no-proxy']);
const values = new Set(['target', 'mirror', 'gpu', 'python', 'proxy', 'hold']);
const usage = [
    '用法：node scripts/fetch-deps.mjs [目标 | --target <目标>] [选项]',
    '目标：' + targets.join(' | ') + '。省略目标时沿用 all；单装示例：node scripts/fetch-deps.mjs ytdlp',
    '  -h, --help          只显示帮助，不安装。错误参数优先报错。',
    '  --dry-run           预演；--force 强制重装；--verify-hash 打印下载件 SHA256',
    '  --mirror auto|cn|global   --gpu ask|yes|no   --python <解释器路径>',
    '  --proxy <地址>      设置代理；--no-proxy 优先，禁用环境代理',
    '  带值选项可写成 --名称=值。where 只打印路径；lockcheck 检查锁，--hold <毫秒> 指定持有时间。',
];
export function parseSession(argv, env, cudaSupported) {
    const bad = (reason) => ({ ok: false, messages: [reason, '用 -h 或 --help 查看用法。'] });
    let help = false;
    const chosen = [], seen = new Set(), options = new Map(), separated = new Set();
    let mirror = 'auto', gpu = 'ask';
    for (let i = 0; i < argv.length; i++) {
        const raw = argv[i];
        if (raw === '-h' || raw === '--help') {
            help = true;
            continue;
        }
        if (!raw.startsWith('-')) {
            chosen.push(raw);
            continue;
        }
        const eq = raw.indexOf('='), key = (eq < 0 ? raw : raw.slice(0, eq)).slice(2);
        if (!raw.startsWith('--') || (!flags.has(key) && !values.has(key)))
            return bad('未知选项（第 ' + (i + 1) + ' 个参数）');
        if (flags.has(key)) {
            if (eq >= 0)
                return bad('--' + key + ' 不接受参数值');
            seen.add(key);
            continue;
        }
        const v = eq < 0 ? argv[++i] : raw.slice(eq + 1);
        if (v === undefined || !v.trim() || (eq < 0 && v.startsWith('-')))
            return bad('--' + key + ' 缺少参数值');
        if (key === 'target') {
            chosen.push(v);
            continue;
        }
        // The original option helper preferred the first spaced value, then the first '='.
        const take = !options.has(key) || (eq < 0 && !separated.has(key));
        if (key === 'mirror') {
            if (v !== 'auto' && v !== 'cn' && v !== 'global')
                return bad('--mirror 只认 auto / cn / global');
            if (take)
                mirror = v;
        }
        else if (key === 'gpu') {
            if (v !== 'ask' && v !== 'yes' && v !== 'no')
                return bad('--gpu 只认 ask / yes / no');
            if (take)
                gpu = v;
        }
        else if (key === 'hold' && (!Number.isSafeInteger(Number(v)) || Number(v) < 0 || Number(v) > 2147483647))
            return bad('--hold 需要非负毫秒数（上限 2147483647）');
        if (take)
            options.set(key, v);
        if (eq < 0)
            separated.add(key);
    }
    if (chosen.some(t => !targets.includes(t)))
        return bad('无效目标；可选：' + targets.join(' | '));
    if (new Set(chosen).size > 1)
        return bad('目标冲突：一次只能指定一个目标');
    if (help)
        return { ok: true, help: true, messages: [...usage] };
    const target = chosen[0] ?? 'all';
    const opt = (key, def = '') => options.get(key) ?? def;
    const has = (key) => seen.has(key);
    const value = env.BILI_WATCH_INSTALL_RUN_ID;
    const installRunId = value && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value : undefined;
    const steps = installPlan(target, installRunId ? env.BILI_WATCH_INSTALL_STEPS : undefined);
    if (target === 'cuda' && !cudaSupported)
        return { ok: false, messages: ['不适用：macOS 不支持本插件的 CUDA 运行库安装途径（仅 Windows / Linux 支持）；未执行任何安装，ASR 使用 CPU，其他依赖不受影响。'] };
    const noProxy = has('no-proxy');
    return { ok: true, session: { target, force: has('force'), dry: has('dry-run'), verifyHash: has('verify-hash'), noProxy, proxyArg: opt('proxy'), mirror, gpu, pythonArg: opt('python'), inAll: target === 'all', installRunId, steps, holdMs: Number(opt('hold')) || 0, clearProxyKeys: noProxy ? Object.keys(env).filter(key => /^(?:https?_proxy|all_proxy|bili_watch_proxy|pip_proxy)$/i.test(key)) : [] } };
}
/** Paths have already been resolved using the original native path policy. */
export function depsSource(chosen, envPath, local, pref, prefExists) {
    return envPath && chosen === envPath ? 'BILI_WATCH_DEPS' : chosen === local ? '包内（插件目录下的 deps 已有内容，包外还没有）' : chosen === pref ? prefExists() ? '包外（$DSH_HOME/bili-watch/deps，已存在）' : '包外（$DSH_HOME/bili-watch/deps，新建）' : '（未知来源）';
}
export function formatProxy(raw) {
    let s = String(raw || '').trim();
    if (!s)
        return '';
    if (/(?:^|;)\s*https?\s*=/.test(s)) {
        const map = {};
        for (const part of s.split(';')) {
            const m = part.match(/^\s*(https?)\s*=\s*(\S+)\s*$/);
            if (m)
                map[m[1].toLowerCase()] = m[2];
        }
        s = map.https || map.http || '';
        if (!s)
            return '';
    }
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s))
        s = `http://${s}`;
    return s.replace(/\/+$/, '');
}
/** Keep request values intact; only the diagnostic view is redacted. */
export function redactProxyUserinfo(raw) {
    const s = String(raw || '');
    const m = s.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/?#]*@)?([^/?#]*)([/?#].*)?$/);
    return !m || !m[2] ? s : `${m[1]}***@${m[3]}${m[4] || ''}`;
}
export function resolveProxy(noProxy, proxyArg, env, wininetProxy) {
    if (noProxy)
        return '';
    if (proxyArg) {
        const p = formatProxy(proxyArg);
        if (!p)
            throw new Error(`代理地址看不懂（示例：--proxy http://127.0.0.1:7890）`);
        return p;
    }
    if (env.BILI_WATCH_PROXY) {
        const p = formatProxy(env.BILI_WATCH_PROXY);
        if (p)
            return p;
    }
    for (const n of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) {
        const p = formatProxy(env[n]);
        if (p)
            return p;
    }
    return formatProxy(wininetProxy());
}
export function proxyEnvironment(proxy, env) {
    if (!proxy)
        return {};
    return { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, ...(!env.NO_PROXY && !env.no_proxy ? { NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1' } : {}) };
}
export function initialMirror(mirror, env, dry, proxy) {
    const useCN = mirror === 'cn' || (mirror === 'auto' && env.BILI_WATCH_MIRROR === 'cn');
    return { useCN, probe: !useCN && mirror === 'auto' && !env.BILI_WATCH_MIRROR && !dry && !proxy };
}
export function mirrorEndpoints(mirror, useCN) {
    return { GH_PROXY: useCN ? 'https://gh-proxy.com/' : '', PY_INDEX: useCN ? 'https://pypi.tuna.tsinghua.edu.cn/simple' : 'https://pypi.org/simple', HF_ENDPOINT: mirror === 'global' ? 'https://huggingface.co' : 'https://hf-mirror.com' };
}
