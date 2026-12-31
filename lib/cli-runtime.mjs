/** Snapshot selection and diagnostic effects shared by command entry points.
 * The process entry owns its lifetime, query marker and output streams. */
import { basename, join } from 'node:path';
import { readDepsConfig, DEPS_CONFIG_NAME } from './config.mjs';
import { resolveInvocationTuning, decodeHostedTuning, hostedTuningKey, tuningFallbackProblems } from './tuning.mjs';
import { doctorOutput } from './doctor.mjs';
import { runExecFileSync } from './exec.mjs';
import { classifyProbeFailure, PROBE_STATUS, statusText } from './ffmpeg-policy.mjs';
import { PYTHON_PROBE_ENV } from './py-env-plan.mjs';
export function invocationSnapshot(deps, flagAsr, hosted, env, io) {
    const { value, problem } = readDepsConfig(join(deps, DEPS_CONFIG_NAME));
    if (problem) {
        const note = problem.kind === 'parse' ? (problem.backup ? ', backed up as ' + basename(problem.backup) : ', backup failed') : '';
        const what = problem.kind === 'read' ? 'read failed' : 'parse failed';
        io.writeError('[bili-watch] deps-config.json ' + what + note + ', using deps dir: ' + problem.error + '\n');
    }
    const localTuning = resolveInvocationTuning(value, flagAsr);
    const serialized = env.BILI_WATCH_REQUEST_V1;
    delete env.BILI_WATCH_REQUEST_V1;
    const invocationTuning = hosted ? (decodeHostedTuning(serialized, localTuning) ?? io.invalidHosted()) : localTuning;
    try {
        const parts = tuningFallbackProblems(value).map(p => {
            if (invocationTuning !== localTuning && hostedTuningKey(p.key))
                return '配置项 ' + p.key + ' 在子进程启动时无效；本次使用宿主受理时的值 ' + invocationTuning[p.key];
            return p.message;
        }).filter(Boolean);
        if (parts.length)
            io.writeError('[bili-watch] ' + parts.join('；') + '\n');
    }
    catch { }
    return { depsCfgSnapshot: value, localTuning, invocationTuning };
}
export function runCliDoctor(env, pluginRoot, cfg, fmt) {
    // Probe real binaries without downloads, local model inference or bytecode writes.
    const probe = (bin, args) => {
        try {
            runExecFileSync(bin, args, { timeout: 5000, stdio: 'ignore' });
            return PROBE_STATUS.OK;
        }
        catch (e) {
            return classifyProbeFailure(e);
        }
    };
    const checkImport = (py, code) => {
        try {
            runExecFileSync(py, ['-B', '-c', code], { timeout: 15000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ...PYTHON_PROBE_ENV }, windowsHide: true });
            return { ok: true };
        }
        catch (e) {
            const status = classifyProbeFailure(e);
            return { ok: false, status, why: statusText(status) };
        }
    };
    return doctorOutput({ env, pluginRoot, cfg, probe, checkImport }, fmt);
}
