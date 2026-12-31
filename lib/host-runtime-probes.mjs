import { ProbeCache, PROBE_TTL_MS, IMPORT_FAILURE_TTL_MS, interpretImport, importResult, observeGpu, versionResult } from './host-probes.mjs';
import { classifyCudaState, CUDA_STATES } from './cuda-dep.mjs';
const GPU_PROBE_TIMEOUT_MS = 10000;
function probeWhy(r, timeoutMs = GPU_PROBE_TIMEOUT_MS) {
    const e = r?.err;
    if (!e)
        return '没有返回';
    if (e.killed)
        return `超时 ${timeoutMs}ms 被中止（killed=true）`;
    const out = [];
    if (e.code != null)
        out.push(`code=${e.code}`);
    if (e.signal)
        out.push(`signal=${e.signal}`);
    const se = String(e.stderr ?? '').replace(/\s+/g, ' ').trim();
    const so = String(r.stdout ?? '').replace(/\s+/g, ' ').trim();
    const tail = (se || so).slice(-120);
    if (tail)
        out.push(tail);
    return out.length ? out.join(' ') : String(e.message ?? e).slice(0, 120);
}
export function createRuntimeProbes(native) {
    const { execFileP, isWin, cudaRuntimeSupported, existsSync, statSync, dirname, join, readdirSync, readEntries, dirStat } = native;
    const ffmpeg = new ProbeCache(Date.now, v => ({ ...v, cached: true }), true);
    const ytdlp = new ProbeCache(Date.now, v => v, true);
    const python = new ProbeCache(Date.now, v => ({ ...v, cached: true }));
    const gpu = new ProbeCache(Date.now, v => ({ ...v, cached: true }), true);
    // The scope is a generation captured before an observation starts; snapshots from
    // invalidated scopes never return old facts or populate the replacement's cache.
    let epoch = 0, scopeEpoch = 0;
    const invalidate = () => { epoch++; scopeEpoch++; ffmpeg.invalidate(); ytdlp.invalidate(); python.invalidate(); gpu.invalidate(); };
    const invalidateFfmpeg = () => { scopeEpoch++; ffmpeg.invalidate(); };
    const resetGpu = () => { scopeEpoch++; gpu.invalidate(); };
    const dropImport = (pys) => { scopeEpoch++; const set = new Set(pys.filter(Boolean)); return python.invalidateWhere(k => set.has(JSON.parse(k)[0])); };
    function pyProbe(py, code, fresh = false) {
        if (!py)
            return Promise.resolve({ ok: false, why: '没有 python 环境', status: 'missing' });
        let stamp = 0;
        try {
            stamp = statSync(py).mtimeMs;
        }
        catch { }
        const key = JSON.stringify([py, stamp, code, epoch]);
        return python.probe(key, fresh, async () => {
            const r = await execFileP(py, ['-B', '-c', code], { timeout: 15000, encoding: 'utf8', windowsHide: true });
            return importResult(interpretImport(r, () => probeWhy(r, 15000)));
        });
    }
    async function ytdlpVersion(deps, fresh = false) {
        const file = join(deps, isWin() ? 'yt-dlp.exe' : 'yt-dlp');
        let key;
        try {
            const st = statSync(file);
            key = JSON.stringify([file, st.size, st.mtimeMs, epoch]);
        }
        catch {
            ytdlp.invalidate();
            return '';
        }
        return ytdlp.probe(key, fresh, async () => {
            const r = versionResult(await execFileP(file, ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true }));
            return r.value ? r : { ...r, ttl: IMPORT_FAILURE_TTL_MS };
        });
    }
    function ffmpegInfo(key, fresh, run) {
        return ffmpeg.probe(JSON.stringify([epoch, key]), fresh, async (seq) => ({ value: { ...await run(), probeSeq: seq }, ttl: PROBE_TTL_MS }));
    }
    function gpuStatus(plan, env, fresh) {
        const key = JSON.stringify([epoch, plan.asr.python.selected, plan.asr.script.selected, env.PATH, env.SystemRoot, env.windir]);
        return gpu.probe(key, fresh, async () => {
            try {
                const observed = observeGpu(await gpuProbe(plan, env).probeGpu());
                return observed.ttl === null ? { ...observed, ttl: IMPORT_FAILURE_TTL_MS } : observed;
            }
            catch (e) {
                const obs = { platformSupported: cudaRuntimeSupported(), smiState: cudaRuntimeSupported() ? 'error' : 'skipped', deviceCount: 0, dllReady: false, dllState: cudaRuntimeSupported() ? 'untrusted' : 'skipped', cudaLibs: false, noCard: false, unknown: false,
                    note: 'GPU 探测异常，无法确认显卡/运行库状态' };
                obs.state = classifyCudaState(obs);
                obs.unknown = obs.state === CUDA_STATES.UNKNOWN;
                return { value: obs, ttl: IMPORT_FAILURE_TTL_MS };
            }
        });
    }
    function gpuProbe(plan, env) {
        function nvidiaSmiCands() {
            const out = ['nvidia-smi'];
            if (isWin()) {
                const root = env.SystemRoot || env.windir || 'C:\\Windows';
                out.push(join(root, 'System32', 'nvidia-smi.exe'));
            }
            else {
                out.push('/usr/bin/nvidia-smi', '/usr/local/nvidia/bin/nvidia-smi');
            }
            return out;
        }
        async function probeNvidiaSmi() {
            let last = { ok: false, stdout: '', err: { code: 'ENOENT' } };
            for (const cand of nvidiaSmiCands()) {
                const r = await execFileP(cand, ['-L'], { timeout: GPU_PROBE_TIMEOUT_MS, encoding: 'utf8', windowsHide: true });
                if (r.ok)
                    return r;
                last = r;
                // 只有「这个候选不存在」才值得换下一个路径。超时/权限/驱动报错是确定的观察，
                //   换个路径重试只会把 8 秒轮询拖成两三倍超时。
                if (r.err?.code !== 'ENOENT')
                    return r;
            }
            return last;
        }
        /** ASR 环境里 pip 装的 nvidia 运行库占多少字节（0 = 没装）。
         *  抽成函数有两个用处：depRows 用它算可删体积，probeGpu 用它区分「没卡」与「smi 被藏了」。
         *  刻意不跑 python（只 walk 目录），所以随便调都不会阻塞事件循环。 */
        function cudaLibsBytes() {
            try {
                const py = (plan.asr.python.found ? plan.asr.python.selected : '') || '';
                if (!py)
                    return 0;
                const venvRoot = dirname(dirname(py));
                // 2026-10-31（issue #5 同族）：原来只认 Windows 布局 <venv>\Lib\site-packages，
                //   Linux 的 site-packages 在 <venv>/lib/pythonX.Y/site-packages，这里原来恒 0。
                if (isWin())
                    return dirStat(join(venvRoot, 'Lib', 'site-packages', 'nvidia')).bytes;
                const libDir = join(venvRoot, 'lib');
                if (!existsSync(libDir))
                    return 0;
                let total = 0;
                for (const e of readdirSync(libDir)) {
                    if (!e.startsWith('python'))
                        continue;
                    total += dirStat(join(libDir, e, 'site-packages', 'nvidia')).bytes;
                }
                return total;
            }
            catch {
                return 0;
            }
        }
        async function probeGpu() {
            // 平台判定优先：macOS 整体不适用（含 Apple Silicon 与宿主架构转译场景），
            //   不跑 nvidia-smi / Python 探测，也不影响 CPU、ASR 或其他依赖。
            if (!cudaRuntimeSupported()) {
                return {
                    val: {
                        platformSupported: false, smiState: 'skipped', deviceCount: 0,
                        dllReady: false, dllState: 'skipped', cudaLibs: false,
                        noCard: false, unknown: false, state: CUDA_STATES.NOT_APPLICABLE,
                        note: 'macOS 不支持本插件的 CUDA 运行库安装途径；ASR 使用 CPU，其他依赖不受影响',
                    },
                    confident: true,
                };
            }
            const notes = [];
            let confident = true; // 探测过程没被超时/异常打断，结论可信 → 才允许写缓存
            let deviceCount = 0;
            let smiState = 'ok';
            let dllState = 'not_run';
            let cudaLibsFound = false;
            const smi = await probeNvidiaSmi();
            if (smi.ok) {
                deviceCount = smi.stdout.split('\n').filter((l) => /^\s*GPU\s+\d+:/.test(l)).length;
                if (deviceCount === 0)
                    notes.push('nvidia-smi 没有列出 NVIDIA 显卡');
            }
            else if (smi.err?.code === 'ENOENT') {
                // 所有候选路径都没有 nvidia-smi。这仍然不等于「没有卡」：
                //   PATH 被裁剪、System32 被移出搜索路径、驱动装在非标准位置，都会得到 ENOENT。
                //   不把它当物理无卡证明：没有运行库时记「未检出」；已有运行库时继续探加载能力。
                smiState = 'missing';
                const libs = cudaLibsBytes();
                if (libs > 0) {
                    cudaLibsFound = true;
                    notes.push(`找不到 nvidia-smi（PATH 与常见绝对路径都没有），但 venv 里已有运行库 ${Math.round(libs / 1048576)} MiB；无法确认显卡，已按 CPU 处理`);
                }
                else {
                    const obs = {
                        platformSupported: true, smiState, deviceCount: 0, dllReady: false, dllState: 'skipped',
                        cudaLibs: false, noCard: false, unknown: false,
                        note: '未找到 nvidia-smi（PATH 与常见绝对路径都没有）；无法确认 NVIDIA 显卡状态，不计缺',
                    };
                    obs.state = classifyCudaState(obs);
                    obs.unknown = obs.state === CUDA_STATES.UNKNOWN;
                    return { val: obs, confident: true };
                }
            }
            else {
                smiState = 'error';
                confident = false;
                notes.push(`nvidia-smi 探测失败：${probeWhy(smi)}`);
            }
            const py = (plan.asr.python.found ? plan.asr.python.selected : '') || '';
            let dllReady = false;
            if (py) {
                const spec = await execFileP(py, ['-B', '-c', 'import importlib.util as u, sys; sys.exit(0 if u.find_spec("nvidia") else 1)'], { timeout: GPU_PROBE_TIMEOUT_MS, encoding: 'utf8' });
                if (spec.ok)
                    cudaLibsFound = true;
                if (!spec.ok && spec.err?.killed) {
                    confident = false;
                    dllState = 'untrusted';
                    notes.push(`venv 里查 nvidia 包超时：${probeWhy(spec)}`);
                }
                // 判据由新模块选中的 ASR 脚本自己答（与运行时同源，先 DEPS 后 PROJ）：
                // 两个平台统一走 --probe-gpu。缺脚本并不等于缺运行库/无卡：探测无法执行 = 观察不可信
                // 交给共享逻辑判为未知并保留诊断；即使显卡可见，也不能由此推断运行库缺失。
                const asrScript = plan.asr.script;
                const asrPy = asrScript.selected;
                if (!asrScript.found) {
                    dllState = 'untrusted';
                    notes.push(`ASR 脚本不存在（${asrPy}），无法探测运行库`);
                }
                else {
                    const dll = await execFileP(py, ['-B', asrPy, '--probe-gpu'], { timeout: GPU_PROBE_TIMEOUT_MS, encoding: 'utf8' });
                    dllReady = dll.ok;
                    if (dllReady) {
                        dllState = 'ok';
                    }
                    else if (dll.err?.killed || dll.err?.signal || typeof dll.err?.code === 'string') {
                        // 超时、被信号打断或解释器/脚本起不来：探测不可信，不能据此说缺库，保留诊断后归 unknown。
                        confident = false;
                        dllState = 'untrusted';
                        notes.push(`运行库加载探测异常：${probeWhy(dll)}`);
                    }
                    else {
                        dllState = 'failed';
                        // nvidia-smi 本身不可信时不写「加载失败」（避免把探测异常说成缺库/无卡）。
                        if (smiState === 'ok') {
                            notes.push(`${isWin() ? 'cublas64_12.dll' : 'libcublas.so.12'} 加载失败：${probeWhy(dll)}`);
                        }
                    }
                }
            }
            else {
                notes.push('ASR 环境还没装，装完才能判断 GPU 运行库');
            }
            const obs = {
                platformSupported: true, smiState, deviceCount, dllReady, dllState,
                cudaLibs: cudaLibsFound, noCard: false, unknown: false, note: notes.join('；'),
            };
            obs.state = classifyCudaState(obs);
            obs.unknown = obs.state === CUDA_STATES.UNKNOWN;
            return { val: obs, confident };
        }
        return { probeGpu, cudaLibsBytes };
    }
    function venvOnlyPip(py) {
        if (!py)
            return false;
        const root = dirname(dirname(py)); // Windows <venv>\Scripts\python.exe / POSIX <venv>/bin/python
        let sps = [];
        if (isWin())
            sps = [join(root, 'Lib', 'site-packages')];
        else {
            const lib = join(root, 'lib');
            try {
                sps = readEntries(lib)
                    .filter((e) => e.isDirectory() && /^python\d/.test(e.name))
                    .map((e) => join(lib, e.name, 'site-packages'));
            }
            catch { }
        }
        for (const sp of sps) {
            let names = [];
            try {
                names = readdirSync(sp);
            }
            catch {
                continue;
            }
            const pkgs = names.filter((n) => /\.dist-info$|\.egg-info$/.test(n) || existsSync(join(sp, n, '__init__.py')));
            if (pkgs.length === 0)
                return false; // 连 pip 都没有：不是「只装了 pip」
            return pkgs.every((n) => /^pip[-.]/i.test(n));
        }
        return false;
    }
    return { epoch: () => scopeEpoch, invalidate, invalidateFfmpeg, resetGpu, dropImport, pyProbe, ytdlpVersion, ffmpegInfo, gpuStatus, venvOnlyPip, cudaLibsBytes: (plan) => gpuProbe(plan, {}).cudaLibsBytes() };
}
export class SnapshotFence {
    epoch;
    synchronize;
    latest = null;
    constructor(epoch, synchronize) {
        this.epoch = epoch;
        this.synchronize = synchronize;
    }
    async read(fresh, run) {
        let retry = false;
        for (let attempt = 0; attempt < 4; attempt++) {
            this.synchronize();
            const epoch = this.epoch();
            let f = this.latest;
            if (!f || f.epoch !== epoch || (!retry && (!f.pending || (fresh && !f.fresh)))) {
                const next = { epoch, fresh: !retry && fresh, pending: true, promise: Promise.resolve().then(() => run(!retry && fresh, retry)) };
                next.promise = next.promise.finally(() => { next.pending = false; });
                this.latest = next;
                f = next;
            }
            let value;
            try {
                value = await f.promise;
            }
            catch (e) {
                this.synchronize();
                if (epoch === this.epoch() && f === this.latest)
                    throw e;
                retry = true;
                continue;
            }
            this.synchronize();
            if (epoch === this.epoch() && f === this.latest)
                return value;
            retry = true;
        }
        throw Error('依赖环境正在变化，请稍后刷新');
    }
}
