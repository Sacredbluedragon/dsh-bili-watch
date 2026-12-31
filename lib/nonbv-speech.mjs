import { unitDirForTag, cacheDir, mkdirSync, pid, join, ASR_END, existsSync, readFileSync, rmSync, writeFileSync, renameSync, env } from './nonbv-io.mjs';
import { messageOf, sameLocalSource } from './nonbv-types.mjs';
import { localSourceVersion } from './nonbv-source.mjs';
import { publishableSpeech } from './bv-asr.mjs';
import { interpretSpeech, makeAsrInvocation } from './recognition-execution.mjs';
export async function transcribeLocal(rt, wav, tag, { model = 'small', timeoutMs = rt.tuning().asrTimeoutSec * 1000, srcPath = '', sourceVersion = null, fresh = false } = {}) {
    if (!rt.readinessFor('asr').ok)
        return { ok: false, why: rt.asrNotReadyWhy() };
    // 本地 wav 的身份由提取前的源版本决定。通用 URL 继续用 URL tag 作缓存身份。
    const sourceStillMatches = () => !srcPath || sameLocalSource(sourceVersion, localSourceVersion(srcPath));
    const sourceSuffix = sourceVersion ? `-${sourceVersion.srcSize}-${sourceVersion.srcMtimeMs}` : '';
    // 1712 批次B：本地对象 → 持久单元 <root>/<localTag>/；通用 URL → 临时任务 <root>/_tasks/<gen-tag>/。
    //   两路 ASR 来源不同，绝不合并到根下共享 asr/。
    const dir = unitDirForTag(cacheDir(), tag);
    mkdirSync(dir, { recursive: true });
    // T35-E/B：同一本地文件同一模型的转写互斥（别的进程正在转它就不重跑），wav 由调用方管理不在此锁范围
    const lock = await rt.tryLock(dir, `.${tag}.lock`);
    if (!lock)
        return { ok: false, why: `另一个进程正在转写 ${tag}（锁被占用），稍后再试` };
    const cacheTxtTmp = join(dir, `${tag}-${pid()}.asr.tmp`);
    try {
        // ADD-4：同 B 站 ASR——缓存键带脚本内容指纹，_bili-asr.py 一改旧缓存就不再命中
        const cacheTxt = sourceStillMatches() ? join(dir, `${tag}-${model}-${rt.asrScriptTag()}${sourceSuffix}.txt`) : null;
        if (cacheTxt && !fresh && existsSync(cacheTxt)) {
            const t = readFileSync(cacheTxt, 'utf8').trim();
            if (t && t.endsWith(ASR_END)) {
                if (sourceStillMatches()) {
                    const clean = t.replace(/\n?<!--end-->\s*$/, '').trim();
                    return { ok: true, text: clean, chars: clean.length, cached: true };
                }
            }
            else {
                try {
                    rmSync(cacheTxt, { force: true });
                }
                catch { }
            }
        }
        // 与 transcribe 同口径：runVisible 异步流读并把 stderr 全攒回来，-o 零字时诊断不丢，
        //   且 ASR 脚本自己 flush 的 [asr] 诊断与静默心跳都能在等待期实时看见。
        const invocation = makeAsrInvocation({
            script: rt.asrScript, wav, outPath: cacheTxtTmp, model, device: rt.tuning().asrDevice,
            timeoutMs, label: '本地转写', hfHome: rt.hfHome, parentEnv: env(),
        });
        const r = await rt.runVisible(rt.asrPython, invocation.args, invocation.options);
        // N-03：与 transcribeLocal 同一份措辞（见 asrFailWhy），别让两条链路口径分叉
        if (r.error || r.status !== 0) {
            return { ok: false, why: rt.asrFailWhy(r, timeoutMs) };
        }
        const { text, verify, structured } = interpretSpeech(r, () => existsSync(cacheTxtTmp) ? readFileSync(cacheTxtTmp, 'utf8') : null, ASR_END, rt.verifyAsr);
        if (structured && publishableSpeech(text, verify) && cacheTxt && sourceStillMatches()) {
            try {
                writeFileSync(cacheTxtTmp, text + '\n' + ASR_END + '\n', 'utf8');
                if (sourceStillMatches())
                    renameSync(cacheTxtTmp, cacheTxt);
            }
            catch { }
        }
        if (!text) {
            return { ok: false, why: `转写零字（stderr 末尾：${String(r.stderr || '').split(String.fromCharCode(10)).filter(Boolean).slice(-6).join(' | ').slice(-1200)}）` };
        }
        return { ok: true, text, chars: text.length, verify };
    }
    catch (e) {
        return { ok: false, why: `转写失败：${messageOf(e, true).slice(-200)}` };
    }
    finally {
        try {
            rmSync(cacheTxtTmp, { force: true });
        }
        catch { }
        rt.unlock(lock);
    }
}
