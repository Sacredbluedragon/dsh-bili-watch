/// <reference path="./recognition-execution-node.d.ts" />
import { setInterval, clearInterval, setTimeout, clearTimeout } from 'node:timers';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { completeBody, cachedSpeech } from './bv-asr.mjs';
export function makeAsrInvocation({ script, wav, outPath, model, device, timeoutMs, label, hfHome, parentEnv }) {
    return {
        args: [script, wav, '-o', outPath, '--model', model, '--device', device, '--json'],
        options: {
            timeoutMs,
            label,
            maxBuffer: 8 * 1024 * 1024,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
                ...parentEnv,
                // Python accepts both the CLI and environment device; keep them equal.
                BILI_ASR_DEVICE: device,
                HF_HOME: hfHome,
                HF_ENDPOINT: parentEnv.HF_ENDPOINT || 'https://hf-mirror.com',
                HF_HUB_DISABLE_XET: '1',
                PYTHONUTF8: '1',
                PYTHONIOENCODING: 'utf-8',
                OMP_NUM_THREADS: '2',
                MKL_NUM_THREADS: '2',
                OPENBLAS_NUM_THREADS: '2',
            },
        },
    };
}
function unrefTimer(t) { if (t && typeof t === 'object' && 'unref' in t && typeof t.unref === 'function')
    t.unref(); }
export function createVisibleRunner(io) {
    return async function runVisible(bin, args, opts = {}) {
        const { timeoutMs = 0, heartbeatMs = 15000, label = '进程', totalFrames = 0, maxBuffer = 8 * 1024 * 1024, ...spawnOpts } = opts;
        return new Promise(resolve => {
            let child;
            try {
                child = io.spawn(bin, args, { ...spawnOpts, stdio: ['ignore', 'pipe', 'pipe'] });
            }
            catch (error) {
                resolve({ stdout: '', stderr: '', status: null, signal: null, error });
                return;
            }
            let stdout = '', stderr = '', outBytes = 0, errBytes = 0, errLines = 0;
            let error = null, timedOut = false, done = false;
            let lastAct = Date.now();
            const t0 = lastAct;
            const onData = (isErr, s) => {
                if (isErr) {
                    errBytes += s.length;
                    errLines += (s.match(/\n/g) || []).length || (s ? 1 : 0);
                    try {
                        io.stderr(io.safeError(s));
                    }
                    catch { }
                    if (errBytes <= maxBuffer)
                        stderr += s;
                }
                else {
                    outBytes += s.length;
                    if (outBytes <= maxBuffer)
                        stdout += s;
                }
                lastAct = Date.now();
            };
            child.stdout?.setEncoding('utf8');
            child.stdout?.on('data', d => onData(false, d));
            child.stderr?.setEncoding('utf8');
            child.stderr?.on('data', d => onData(true, d));
            const hb = setInterval(() => {
                if (done)
                    return;
                const now = Date.now(), idle = Math.round((now - lastAct) / 1000);
                if (idle < Math.round(heartbeatMs / 1000))
                    return;
                const elapsed = Math.round((now - t0) / 1000), capSec = Math.round(timeoutMs / 1000);
                const line = totalFrames > 0
                    ? `[track] ${label}心跳：已 ${elapsed}s / 上限 ${capSec}s · 共 ${totalFrames} 张待识别 · 距上次输出 ${idle}s（脚本跑完才一次性回传，进程存活）`
                    : `[track] ${label}心跳：已 ${elapsed}s / 上限 ${capSec}s · 距上次输出 ${idle}s · 累计 stdout ${outBytes} 字 / stderr ${errLines} 行（进程存活）`;
                try {
                    io.stderr(line + '\n');
                }
                catch { }
            }, heartbeatMs);
            unrefTimer(hb);
            let killTimer = null;
            const timeout = timeoutMs > 0 ? setTimeout(() => {
                timedOut = true;
                try {
                    child.kill();
                }
                catch { }
                killTimer = setTimeout(() => { try {
                    child.kill('SIGKILL');
                }
                catch { } }, 3000);
                unrefTimer(killTimer);
            }, timeoutMs) : null;
            unrefTimer(timeout);
            child.on('error', e => { if (!error)
                error = e; });
            child.on('close', (status, signal) => {
                if (done)
                    return;
                done = true;
                clearInterval(hb);
                if (timeout !== null)
                    clearTimeout(timeout);
                if (killTimer !== null)
                    clearTimeout(killTimer);
                // A timeout is terminal even if the worker subsequently writes a full result.
                if (timedOut && !error)
                    error = Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' });
                // Do not let truncation turn a partial JSON stream into a successful body.
                if (outBytes > maxBuffer && !error)
                    error = Object.assign(new Error('stdout exceeded maxBuffer'), { code: 'ENOBUFS' });
                resolve({ stdout, stderr, status, signal, error });
            });
        });
    };
}
export function pyEnvNote(pyExe) {
    try {
        const t = readFileSync(join(dirname(pyExe), '..', 'pyvenv.cfg'), 'utf8');
        const m = /^version\s*=\s*(\d+)\.(\d+)/m.exec(t);
        if (!m || Number(m[1]) !== 3 || Number(m[2]) < 14)
            return '';
        return '；另外：这个环境是用 Python ' + m[1] + '.' + m[2] + ' 建的——3.14 上 onnxruntime 已有 wheel，但 faster_whisper 的依赖链偶尔还是装不全。跑 node scripts/fetch-deps.mjs asr --force 会用 3.13 重建';
    }
    catch {
        return '';
    }
}
const ASR_CRASH_HINT = {
    C0000005: '访问违例，多为 cuDNN/cuBLAS 版本不匹配或显存越界',
    C0000135: '缺 DLL，多半缺 VC++ 运行库或 ctranslate2 依赖',
    C0000142: 'DLL 初始化失败', C0000409: '栈溢出 / 安全 cookie 校验失败',
    C00000FD: '栈溢出', C000001D: '非法指令，CPU 不支持该指令集'
};
function asrExitReason(status) {
    if (status == null)
        return '未取得退出码';
    const n = Number(status);
    if (!Number.isFinite(n))
        return String(status);
    if (n < 0 || n > 0xffff) {
        const hex = (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
        return '进程崩溃 0x' + hex + (ASR_CRASH_HINT[hex] ? '，' + ASR_CRASH_HINT[hex] : '');
    }
    const byCode = { 2: '找不到音频文件', 3: '导入 faster_whisper 失败', 4: '加载模型失败', 5: '转写失败' };
    return byCode[n] ? byCode[n] + '（exit ' + n + '）' : 'exit ' + n;
}
function record(x) { return x && typeof x === 'object' ? x : {}; }
export function asrFailureReason(r, timeoutMs, python) {
    const envNote = pyEnvNote(python);
    const tail = String(r.stderr || r.stdout || '').trim().split(/\r?\n/).filter(l => l.trim()).slice(-3).join(' | ').slice(-300);
    if (r.error) {
        const e = record(r.error), c = String(e.code || '');
        const what = c === 'ETIMEDOUT' ? '转写超时（超过 ' + Math.round(timeoutMs / 1000) + ' 秒被中止）'
            : c === 'ENOBUFS' ? '转写输出超过缓冲区上限'
                : '转写进程起不来（' + (c || String(e.message || r.error)) + '）';
        return what + (tail ? '；最后诊断：' + tail : '；进程没来得及输出任何诊断') + envNote;
    }
    const reason = r.signal ? '进程被信号 ' + r.signal + ' 终止' : asrExitReason(r.status);
    return '转写失败（' + reason + '）' + (tail ? '；最后诊断：' + tail : '；进程在输出任何诊断前就退出了，多为依赖 DLL 加载失败（见 README「本地转写」一节）') + envNote;
}
const normalizeSpeech = (s) => String(s || '').replace(/[\s，。、！？；：,.!?;:"'（）()【】]/g, '');
export function verifyAsr(payload) {
    const p = record(payload), segs = Array.isArray(p.segments) ? p.segments.map(record) : [], vad = record(p.vad);
    const text = typeof p.text === 'string' ? p.text.trim() : '', reasons = [];
    let suspect = false;
    const speechSec = vad.ok && typeof vad.sec === 'number' && Number.isFinite(vad.sec) ? vad.sec : null;
    if (speechSec !== null && speechSec < 0.5 && text) {
        suspect = true;
        reasons.push(`VAD 只测到 ${speechSec}s 人声，却转出 ${text.length} 字`);
    }
    const byText = new Map();
    for (const s of segs) {
        const k = normalizeSpeech(s.text);
        if (!k || k.length < 6)
            continue;
        const list = byText.get(k) ?? [];
        list.push(s);
        byText.set(k, list);
    }
    const dupInfo = [];
    let dupSegs = 0;
    for (const [k, list] of byText) {
        if (list.length < 2)
            continue;
        let indep = 0;
        for (let i = 1; i < list.length; i++) {
            if (Number(list[i].start) - Number(list[i - 1].end) >= 2)
                indep++;
        }
        if (!indep)
            continue;
        dupSegs += list.length;
        dupInfo.push(`「${k.slice(0, 14)}」出现在 ${list.map(x => x.start + 's').join(' / ')}`);
    }
    if (dupInfo.length && dupSegs * 2 >= segs.length) {
        suspect = true;
        reasons.push('同一段文本反复出现在隔开的时间窗（' + dupInfo.slice(0, 2).join('；') + '）');
    }
    const ns = segs.filter(s => Number(s.no_speech_prob) > 0.5).length;
    if (segs.length && ns * 2 >= segs.length)
        reasons.push(ns + '/' + segs.length + ' 段 no_speech_prob>0.5');
    return { suspect, reasons, segments: segs.length, speechSec };
}
// No cache publication here. A completed legacy file proves body only, not JSON cues.
export function interpretSpeech(r, readBody, end, verify = verifyAsr) {
    if (r.error || r.status !== 0)
        return { text: '', verify: null, cues: null, structured: false };
    try {
        const line = String(r.stdout || '').trim().split('\n').pop();
        if (line?.startsWith('{')) {
            const payload = JSON.parse(line), p = record(payload), text = typeof p.text === 'string' ? p.text.trim() : '';
            if (text) {
                const checked = verify(payload);
                const raw = Array.isArray(p.segments) ? p.segments.map(record).filter(s => typeof s.text === 'string' && s.text.trim()).map(s => ({ from: s.start, to: s.end, content: String(s.text).trim() })) : [];
                const receipt = cachedSpeech(text, raw);
                return { text, verify: checked, cues: receipt.ok ? (receipt.cues ?? null) : null, structured: true };
            }
            // A genuine structured zero remains zero; a previous or contradictory body cannot change that.
            if (typeof p.text === 'string')
                return { text: '', verify: null, cues: null, structured: false };
        }
    }
    catch { }
    const body = readBody();
    return { text: body === null ? '' : completeBody(body, end) ?? '', verify: null, cues: null, structured: false };
}
