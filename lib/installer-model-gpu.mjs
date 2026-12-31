/** Recognition installer: optional CUDA and managed model effects.
 * Session policy and managed Python paths come from their existing owners. */
import { join, sep } from './model-native.mjs';
import { ASR_IMPORT_CODE } from './py-env-plan.mjs';
import { inspectModelHomes, MODEL_REPO_DIR, MODEL_REPO } from './model-integrity.mjs';
const CUDA_WHEELS = [
    ['cuBLAS', 'nvidia-cublas-cu12'],
    ['cuDNN', 'nvidia-cudnn-cu12'],
    ['nvrtc', 'nvidia-cuda-nvrtc-cu12'],
];
const CUDA_PACKAGES = CUDA_WHEELS.map(([, pkg]) => pkg);
const errorRecord = (e) => typeof e === 'object' && e !== null ? e : {};
const unsupported = '不适用：macOS 不支持本插件的 CUDA 运行库安装途径（仅 Windows / Linux 支持）；ASR 使用 CPU，其他依赖不受影响';
export function createOptionalRecognitionInstaller(cfg, p) {
    const label = CUDA_WHEELS.map(([name]) => name).join(' + ') + '，约 ' + (cfg.win ? '1.4' : '2.2') + ' GB';
    function asrGpuPolicy() {
        if (cfg.gpu === 'yes')
            return 'install';
        if (cfg.gpu === 'no')
            return 'disabled';
        if (cfg.inAll)
            return 'all';
        return p.isTTY() ? 'ask' : 'headless';
    }
    // Explicit CUDA is allowed on supported platforms even when automatic hardware
    // detection is inconclusive; the managed interpreter and load probe must pass.
    async function installCudaLibs(py = '') {
        try {
            return await installCudaLibsCore(py);
        }
        catch (e) {
            if (!cfg.cudaSupported || cfg.dry)
                throw e;
            const info = errorRecord(e);
            let base = 'CPU 转写环境当前未证实，请刷新依赖状态';
            // The GPU wheels may have changed the existing venv. Check script + import again.
            try {
                const plan = p.plan(), asrPy = py || plan.install.asrPython;
                if (p.exists(plan.asr.script.selected) && p.exists(asrPy) && p.run(asrPy, ['-I', '-B', '-X', 'utf8', '-c', ASR_IMPORT_CODE]).code === 0)
                    base = '基础 ASR 环境已复检，CPU 可用（模型另行检查）';
            }
            catch { }
            throw Object.assign(new Error(`${base}；GPU 步骤失败：${String(info.message ?? e)}；处理原因后可重试 GPU 运行库：node scripts/fetch-deps.mjs cuda`), { installDetails: info.installDetails });
        }
    }
    async function installCudaLibsCore(py) {
        if (!cfg.cudaSupported)
            throw new Error(unsupported);
        const plan = p.plan(), asrPy = py || plan.install.asrPython;
        p.step(`GPU 运行库（${label}）`);
        if (!p.exists(asrPy))
            throw new Error(`还没装 ASR 环境（${asrPy} 不存在）—— GPU 运行库要装进 .venv-asr，先跑 node scripts/fetch-deps.mjs asr`);
        if (cfg.dry) {
            p.print(`    [dry-run] "${asrPy}" -m pip install ${CUDA_PACKAGES.join(' ')} -i ${cfg.pyIndex}`);
            return { status: 'ok', note: 'dry-run：未执行安装复检' };
        }
        const installed = await p.pipInstall(asrPy, ['install', ...CUDA_PACKAGES]);
        if (installed.code !== 0) {
            const detail = p.commandFailureDetail(installed);
            throw new Error(`GPU 运行库安装命令失败（退出码 ${installed.code}）${detail ? '：' + detail : ''}`);
        }
        // Same observable DLL-load probe as /status; not a claim of executed GPU inference.
        const probe = plan.asr.script.selected;
        if (!p.exists(probe)) {
            p.print(`    ! 找不到 ${probe}，没法自检运行库。当前 GPU 加载状态未证实`);
            throw Object.assign(new Error('GPU 安装命令已完成，但未找到自检脚本，加载状态未证实'), { installDetails: { probe: { ok: null, note: '未找到自检脚本' } } });
        }
        const r = p.run(asrPy, [probe, '--probe-gpu']);
        if (r.code === 0) {
            p.print(`    ✓ ${cfg.win ? 'cublas64_12.dll' : 'libcublas.so.12'} 能加载：ASR 可尝试 GPU（显存不足自动回落 CPU）`);
            return { status: 'ok', note: 'GPU 运行库已安装并加载通过', probe: { ok: true, rc: 0 } };
        }
        p.print('    ! 运行库装了但探测没通过（缺驱动 / 卡不可见 / CUDA 版本不匹配）；需重新检查基础 ASR');
        const detail = p.cleanResultText(r.err || `退出码 ${r.code}`, 200);
        throw Object.assign(new Error(`GPU 安装命令已完成，但加载探测未通过：${detail}`), { installDetails: { probe: { ok: false, rc: r.code, note: detail } } });
    }
    // Automatic download requires usable driver and memory evidence; do not
    // infer eligibility from an unreadable/malformed query.
    function probeNvidia() {
        const env = p.env();
        const smi = p.which('nvidia-smi') || (cfg.win ? [
            join(env.ProgramFiles || 'C:\\Program Files', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'),
            join(env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe')
        ].find(path => p.exists(path)) : '');
        if (!smi)
            return { ok: false, why: '没找到 nvidia-smi（未装 NVIDIA 驱动，或不是 NVIDIA 卡）' };
        const r = p.run(smi, ['--query-gpu=driver_version,memory.total', '--format=csv,noheader']);
        if (r.code !== 0 || !r.out)
            return { ok: false, why: 'nvidia-smi 查询失败（驱动异常）' };
        const [drv = '', memory = ''] = (r.out.split(/\r?\n/)[0] ?? '').split(/,\s*/);
        const drvNum = Number(drv.match(/^(\d+)\./)?.[1] ?? 0);
        const memMb = Number(memory.match(/^(\d+)\s*(?:MiB|MB)?$/i)?.[1] ?? 0);
        if (!drvNum || !memMb)
            return { ok: false, why: 'nvidia-smi 驱动或显存信息无法确认' };
        if (drvNum < 525)
            return { ok: false, why: `驱动 ${drv} 太旧（CUDA 12 要 525+），装了运行库也用不了` };
        if (memMb < 2048)
            return { ok: false, why: `显存 ${memMb} MB 太小（small 模型约需 1 GB），装了容易 OOM` };
        return { ok: true, why: '' };
    }
    async function applyAsrGpu(py, baseStatus) {
        if (!cfg.cudaSupported) {
            p.print('    不装 GPU 运行库：macOS 不支持本插件的 CUDA 运行库安装途径（ASR 走 CPU，其他依赖不受影响）');
            return { status: baseStatus, note: cfg.dry ? 'dry-run：未执行安装复检' : 'ASR 环境可用（不安装 GPU 运行库）' };
        }
        const policy = asrGpuPolicy();
        const skipReason = policy === 'disabled' ? '--gpu no' : policy === 'all' ? 'all 的默认 ask 策略' : policy === 'headless' ? '非交互环境的 ask 策略' : '';
        if (cfg.dry) {
            const action = policy === 'install' ? 'NVIDIA 硬件符合驱动和显存条件时直接安装，不询问' : policy === 'ask' ? 'NVIDIA 硬件符合驱动和显存条件时询问，同意才安装' : `${skipReason}：跳过安装，不询问`;
            p.print(`    [dry-run] GPU 运行库（${label}）：${action}`);
            return { status: baseStatus, note: 'dry-run：未执行安装复检' };
        }
        // Preserve the hardware diagnostic even for skipped policies.
        const nv = probeNvidia();
        if (!nv.ok) {
            p.print(`    不装 GPU 运行库：${nv.why}；ASR 走 CPU`);
            return { status: baseStatus, note: `ASR 环境已复检通过；未安装 GPU 运行库（${nv.why}）` };
        }
        let install = policy === 'install';
        if (policy === 'ask') {
            p.print(`    检测到 NVIDIA 显卡。要不要装 CUDA 运行库（${label}）？`);
            p.print('      安装并通过加载复检后，可尝试 GPU 转写；跳过则继续使用 CPU。');
            install = /^(y|yes|是)$/i.test((await p.ask('    装 GPU 运行库？[y/N] ')).trim());
        }
        if (!install) {
            const reason = skipReason || '按你的选择';
            p.print(`    ${reason}：跳过 GPU 运行库，ASR 走 CPU`);
            return { status: baseStatus, note: `ASR 环境已复检通过；跳过 GPU 运行库（${reason}）` };
        }
        p.print(`    检测到 NVIDIA 显卡，补装 CUDA 12 运行库（${label}）…`);
        const gpu = await installCudaLibs(py);
        return { ...gpu, note: 'ASR 环境已复检通过；' + gpu.note };
    }
    async function ensureModel() {
        const plan = p.plan(), asrPy = plan.install.asrPython, hfHome = plan.install.modelHome;
        // Installation verifies this managed target, not a complete alternate PROJ cache.
        const before = inspectModelHomes([hfHome]);
        if (!cfg.force && before.state === 'complete') {
            p.skip(cfg.win ? 'deps\\.hf-home' : 'deps/.hf-home');
            return { status: 'skipped', note: '模型快照完整并通过复检' };
        }
        if (!cfg.dry && !p.exists(asrPy))
            throw new Error('模型要用 ASR 环境里的 huggingface_hub。先跑 asr。');
        // --force only removes the undersized current managed snapshot, never other
        // missing/unreadable revisions, other repositories or shared blobs.
        if (cfg.force) {
            const snapRoot = join(hfHome, 'hub', MODEL_REPO_DIR, 'snapshots') + sep;
            const inManagedTarget = Boolean(before.snapshotDir) && before.snapshotDir.startsWith(snapRoot);
            if (before.home === hfHome && before.tooSmall && before.removableSnapshot && inManagedTarget) {
                if (cfg.dry)
                    p.print(`    [dry-run] 会先删掉半截快照 ${before.snapshotDir}，再重新下载`);
                else {
                    p.removeSnapshot(before.snapshotDir);
                    p.log(`清掉半截快照 ${before.snapshotDir}（${before.reason}）`);
                }
            }
        }
        p.step('faster-whisper-small 模型（约 464 MB）');
        if (cfg.dry) {
            p.print(`    [dry-run] HF_HOME="${hfHome}" HF_ENDPOINT=${cfg.hfEndpoint} HF_HUB_DISABLE_XET=1 "${asrPy}" -c "snapshot_download('${MODEL_REPO}')"`);
            return { status: 'ok', note: 'dry-run：未执行安装复检' };
        }
        const env = { ...p.env(), HF_HOME: hfHome, HF_HUB_DISABLE_XET: '1' };
        if (!env.HF_ENDPOINT)
            env.HF_ENDPOINT = cfg.hfEndpoint;
        p.log(`下载模型 ${MODEL_REPO}（${cfg.proxy ? `代理 ${cfg.proxySafe}` : '直连'}，HF_ENDPOINT=${env.HF_ENDPOINT}，HF_HOME=${hfHome}）`);
        // Twenty-minute bound retained; command output is the current logged increment.
        const r = await p.runLogged(asrPy, ['-c', `from huggingface_hub import snapshot_download; print(snapshot_download('${MODEL_REPO}'))`], { env, timeout: 1_200_000 });
        if (r.code !== 0) {
            const raw = [r.outLog || '', r.err || ''].filter(Boolean).join('\n');
            const tail = raw.split(/\r?\n/).map(s => s.trimEnd()).filter(s => s.trim()).slice(-12);
            p.log(`模型下载失败（退出码 ${r.code}，HF_ENDPOINT=${env.HF_ENDPOINT}）：${tail.slice(-3).join(' / ')}`);
            const detail = p.commandFailureDetail(r);
            throw new Error(`模型下载失败（rc=${r.code}）：${detail || (tail.length ? '未取得可显示的具体原因；详见 deps/download.out.log' : '命令没打出任何输出（进程可能被系统杀掉）')}`);
        }
        const after = inspectModelHomes([hfHome]);
        if (after.state !== 'complete')
            throw new Error(`模型下载命令退出 0，但受管快照仍不完整（${after.state}${after.reason ? '：' + after.reason : ''}）`);
        p.print(`    ✓ ${hfHome}`);
        return { status: 'ok', note: '模型快照已下载并通过复检' };
    }
    return { applyAsrGpu, installCudaLibs, ensureModel };
}
