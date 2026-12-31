/** Installer-only creation selection. Running/managed target paths remain owned by py-env-plan. */
import { pyEnvPlan, resolveProjRoot } from './py-env-plan.mjs';
import { DEPS_CONFIG_NAME, parseDepsConfig } from './config.mjs';
export function pythonInstallPlan(context, ports) {
    let cfg = {};
    try {
        const value = parseDepsConfig(ports.read(ports.join(context.deps, DEPS_CONFIG_NAME)));
        if (value.proj)
            cfg = { proj: String(value.proj) };
    }
    catch { /* absent/unreadable old config: existing fallback */ }
    const proj = resolveProjRoot({ deps: context.deps, env: context.env, cfg });
    return pyEnvPlan({ deps: context.deps, proj, pluginRoot: context.root, win: context.win, exists: ports.exists });
}
/** where.exe writes localized codepage text to pipes on Windows. Enumerate
 * cwd and PATH directly so Chinese/space-containing candidates remain Unicode. */
export function windowsPythonCandidates(cmd, context, p) {
    const paths = [context.cwd, ...(context.env.PATH || context.env.Path || '').split(';')];
    const exts = (context.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
    const result = [];
    const seen = new Set();
    for (const raw of paths) {
        const dir = raw.trim().replace(/^"(.*)"$/, '$1');
        if (!dir)
            continue;
        for (const ext of exts) {
            const path = p.resolve(p.join(dir, cmd + ext));
            const key = path.toLowerCase();
            if (!seen.has(key) && p.isFile(path)) {
                seen.add(key);
                result.push(path);
            }
        }
    }
    return result;
}
/** Only successful creation choices are memoized; system fallback is a separate choice. */
export function createPythonSelector(context, p) {
    const pyOk = (v) => /^3\.(1[0-4])$/.test(v.trim());
    const windowsStub = (s) => context.win && /[\\/]WindowsApps[\\/]/i.test(s);
    const probeEnv = () => ({ PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' });
    const probe = (exe, code, lead = []) => {
        const r = p.run(exe, [...lead, '-B', '-X', 'utf8', '-c', code], probeEnv());
        return r.code === 0 ? r.out.trim() : '';
    };
    const version = (exe) => probe(exe, "import sys;print('%d.%d'%sys.version_info[:2])");
    const executable = (exe, lead = []) => probe(exe, 'import sys;print(sys.executable)', lead);
    const actual = (exe) => {
        if (!exe || windowsStub(exe) || !p.exists(exe))
            return '';
        const path = p.resolve(exe);
        return p.exists(path) ? path : '';
    };
    function uvPath() {
        const cands = [...p.whichAll('uv')];
        if (context.env.USERPROFILE)
            cands.push(p.join(context.env.USERPROFILE, '.local', 'bin', 'uv.exe'));
        if (context.env.LOCALAPPDATA)
            cands.push(p.join(context.env.LOCALAPPDATA, 'Programs', 'uv', 'uv.exe'));
        cands.push(p.join(context.home, '.local', 'bin', 'uv'), '/usr/local/bin/uv', '/opt/homebrew/bin/uv');
        for (const candidate of cands)
            if (candidate && p.exists(candidate))
                return p.resolve(candidate);
        return '';
    }
    function systemInterpreter() {
        let sawStub = false;
        const candidate = (exe, want) => {
            if (windowsStub(exe)) {
                sawStub = true;
                p.print(`    跳过应用商店的 python 存根：${exe}`);
                return;
            }
            const real = actual(exe);
            if (!real)
                return;
            const v = version(real);
            if (!pyOk(v) || want && v !== want)
                return;
            return { exe: real, version: v };
        };
        if (context.win) {
            const launcher = p.whichAll('py')[0];
            if (launcher) {
                for (const v of ['3.13', '3.12', '3.11', '3.10', '3.14']) {
                    const found = executable(launcher, [`-${v}`]);
                    const verified = candidate(found, v);
                    if (verified)
                        return verified;
                }
            }
        }
        for (const c of context.win ? ['python', 'python3'] : ['python3', 'python']) {
            for (const exe of p.whichAll(c)) {
                if (windowsStub(exe)) {
                    candidate(exe);
                    continue;
                }
                // Resolve wrappers to the precise executable; validate that actual path as well.
                if (!pyOk(version(exe)))
                    continue;
                const verified = candidate(executable(exe));
                if (verified)
                    return verified;
            }
        }
        if (sawStub)
            throw new Error('只找到 Windows 应用商店的 Python 存根（WindowsApps\\python.exe），它不是真的解释器。请装 uv 或 Python 3.12，或用 --python 指定解释器路径。');
        throw new Error('找不到 Python 3.10–3.14。请装 uv 或 Python 3.12，或用 --python 指定解释器路径。');
    }
    let chosen;
    function plan() {
        if (chosen)
            return chosen;
        if (context.explicit) {
            const exe = p.resolve(context.explicit);
            if (!p.exists(exe))
                throw new Error(`指定的 Python 不存在：${context.explicit}`);
            const v = windowsStub(exe) ? '' : version(exe);
            if (!v)
                throw new Error(`指定的 Python 跑不起来：${context.explicit}`);
            if (!pyOk(v))
                throw new Error(`指定的 Python 是 ${v}，需要 3.10–3.14`);
            return chosen = { mode: 'python', version: v, uv: '', exe, desc: `--python 指定的 Python ${v}（${exe}）` };
        }
        const uv = uvPath();
        if (uv) {
            for (const v of ['3.12', '3.13']) {
                // Neither preview nor ordinary selection may download an interpreter/cache entry.
                const r = p.run(uv, ['python', 'find', v], { UV_PYTHON_DOWNLOADS: 'never', UV_NO_CACHE: '1' });
                const exe = r.code === 0 ? actual(r.out.trim()) : '';
                if (exe && version(exe) === v)
                    return chosen = { mode: 'uv', version: v, uv, exe, desc: `uv 的 Python ${v}（${uv}；解释器：${exe}）` };
            }
            return chosen = { mode: 'uv', version: '3.12', uv, exe: '', desc: 'uv（Python 3.12，本机没有时按需下载）' };
        }
        const found = systemInterpreter();
        return chosen = { mode: 'python', ...found, uv: '', desc: `系统 Python（${found.exe}；${found.version}）` };
    }
    return { plan, systemPython: () => systemInterpreter().exe, availableUv: uvPath };
}
