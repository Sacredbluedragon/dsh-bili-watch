import { inspectSelectedModel } from './model-integrity.mjs';
import { accessSync, constants, existsSync, readFileSync, statfsSync, basename, join, homedir, resolveDepsDir, depsLockFile, depsLockVerdict, isWin, ffmpegCandidates, ffprobeCandidates, sourceText, statusText, classifyProbeFailure, PROBE_STATUS, credPaths, readCred, runtimeCredPick, previewCacheDir, isSpecialRootName, MODEL_MIN_BYTES, pyEnvPlan, resolveProjRoot, ASR_IMPORT_CODE, pythonEnvReadiness, discover, legacyHome, defaults, truncateLine, ageDaysOf, venvNvidiaPresent, dirBytes } from './doctor-platform.mjs';
import { binaryCurrent, ffmpegVersionCurrent, ffmpegVersionProblem, pythonCurrent, modelCurrent, localCurrent, dependencyStatus, operationText } from './dependency-status.mjs';
function recordOf(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
export const DOCTOR_IDS = ['ffmpeg', 'ffprobe', 'asr', 'credential', 'cache', 'deps', 'model'];
const FIX = {
    ffmpeg: 'node scripts/fetch-deps.mjs ffmpeg',
    ffprobe: 'node scripts/fetch-deps.mjs ffmpeg',
    asr: 'node scripts/fetch-deps.mjs asr',
    credential: 'node look.mjs login',
    cache: 'BILI_WATCH_CACHE=<可写目录> node look.mjs doctor',
    deps: 'node scripts/fetch-deps.mjs lockcheck',
};
const MODEL_FIX = 'node scripts/fetch-deps.mjs model --force';
const mb = (n) => (n / 1024 / 1024).toFixed(0) + ' MB';
const item = (id, ok, detail, fix = id === 'model' ? MODEL_FIX : FIX[id]) => ({ id, ok: Boolean(ok), detail: String(detail), fix: String(fix) });
/** 单次探测归一成 PROBE_STATUS：布尔/状态串/{status}/异常都收进来。 */
function probeStatus(bin, args, probe) {
    try {
        const r = probe(bin, args);
        if (r === true)
            return PROBE_STATUS.OK;
        if (r === false)
            return PROBE_STATUS.MISSING;
        if (typeof r === 'string')
            return r;
        if (r && typeof r === 'object' && 'status' in r && typeof r.status === 'string')
            return r.status;
        return PROBE_STATUS.ERROR;
    }
    catch (e) {
        return classifyProbeFailure(e);
    }
}
/** 按候选顺序试 -version，第一个跑通的就是这次会用的那份。probe 返回布尔、状态串或 {status}，抛错按失败分类。 */
function probeFirst(cands, probe) {
    const attempts = [];
    for (const c of cands) {
        const bin = c.bin;
        if (!bin)
            continue;
        const status = probeStatus(bin, ['-version'], probe);
        attempts.push({ bin, source: c && typeof c === 'object' ? c.source : '', status });
        if (status === PROBE_STATUS.OK)
            return { hit: c, attempts };
    }
    return { hit: null, attempts };
}
const probeAttemptsText = (attempts) => attempts.map((a) => `${sourceText(a.source)} ${statusText(a.status)}`).join('、');
// 超时 / 探测异常是「未证实」：不等于没装，不能按缺失报红。
const probeUnproven = (attempts) => attempts.some((a) => a.status === PROBE_STATUS.TIMEOUT || a.status === PROBE_STATUS.ERROR);
/** 凭证写入距今天数（updatedAt 优先，其次文件 mtime），只用于展示，不参与凭证有效性判定。 */
/** probe 返回布尔、状态串或 {status} 时由 probeStatus 归一，只有明确的成功状态才算成功（非空失败串不能靠 Boolean 变 true）。 */
/**
 * @param {{env?: object, pluginRoot?: string, home?: string, cfg?: object,
 *   probe: (bin:string,args:string[])=>boolean|string|{status:string},
 *   checkImport?: (py:string, code:string)=>(boolean|{ok:boolean, why?:string})}} ctx
 *   checkImport 可选：lib 不自带执行器，ASR 的包导入检查由入口注入（缺省时不判 import）。
 *   返回非 true、抛错、超时一律按导入失败处理，不能靠 Boolean 变成功。
 * @returns {{ok: boolean, items: Array<{id:string,ok:boolean,detail:string,fix:string}>, available: number, total: number}}
 */
export function doctorReport(ctx = {}) {
    const env = ctx.env || defaults().env;
    const probe = ctx.probe;
    if (typeof probe !== 'function')
        throw new Error('doctorReport 需要 probe(bin, args)：lib 不自带执行器');
    const pluginRoot = ctx.pluginRoot || defaults().root;
    const home = ctx.home || homedir();
    const cfg = ctx.cfg || {};
    const now = Number(ctx.now) || Date.now();
    // 三个路径入口全用「纯算、不建目录」的形态；resolveDepsDir 的 mkdirPref 默认 false。
    const deps = resolveDepsDir({ pluginRoot, env, home });
    const proj = resolveProjRoot({ deps, env, cfg });
    // 候选顺序与选中项统一从 lib/py-env-plan.mjs 取，不在 doctor 里再拼一份路径顺序。
    const plan = pyEnvPlan({ deps, proj, pluginRoot, win: isWin() });
    const items = [];
    // ① ffmpeg：候选顺序与运行时同源 —— 共享 lib/ffmpeg-policy.mjs（环境变量 → deps-config.json → 受管目录 → PATH）。
    //    env 非空时只试 env（与运行时一致，不再用 config 顶替）；受管目录也列进来，自检与运行时会用的那份对齐。
    const ffmpegProbe = probeFirst(ffmpegCandidates({ env: env.BILI_WATCH_FFMPEG || '', config: cfg.ffmpeg || '', depsDir: deps, win: isWin() }), probe);
    const ffmpegHit = ffmpegProbe.hit;
    const ffmpegBin = ffmpegHit ? ffmpegHit.bin : '';
    const ffmpegCurrent = ffmpegVersionCurrent(Boolean(ffmpegBin), ffmpegProbe.attempts);
    const ffmpegProblem = ffmpegVersionProblem(ffmpegCurrent);
    items.push(item('ffmpeg', Boolean(ffmpegBin), ffmpegBin
        ? `找到可用二进制（${sourceText(ffmpegHit?.source || '')}，-version 跑通）`
        : ffmpegProblem
            ? `${ffmpegProblem}（${probeAttemptsText(ffmpegProbe.attempts)}）；请检查指定路径、执行权限或二进制`
            : ffmpegCurrent.capability === 'unknown'
                ? `未能证实 ffmpeg 是否可用（${probeAttemptsText(ffmpegProbe.attempts)}）；超时或探测异常不等于没装，可稍后重跑 doctor 确认`
                : '找不到可用 ffmpeg：环境变量 / deps-config.json / 受管目录 / PATH 都没跑通 -version'));
    // ② ffprobe：显式 BILI_WATCH_FFPROBE 只认这一份（不回落 —— 用户点名的那份跑不通，
    //    拿别处的 ffprobe 报 ✓ 等于把配置错误藏起来）；没指定才按兄弟 / 受管目录 / PATH 找。
    const explicitProbe = env.BILI_WATCH_FFPROBE || '';
    const ffprobeProbe = probeFirst(ffprobeCandidates({ explicit: explicitProbe, ffmpegPath: ffmpegBin, depsDir: deps, win: isWin() }), probe);
    const ffprobeHit = ffprobeProbe.hit;
    const ffprobeBin = ffprobeHit ? ffprobeHit.bin : '';
    items.push(item('ffprobe', Boolean(ffprobeBin), ffprobeBin
        ? `找到可用二进制（${sourceText(ffprobeHit?.source || '')}，-version 跑通）`
        : explicitProbe
            ? `BILI_WATCH_FFPROBE 指定的那份跑不通 -version（显式指定不回落到别处${probeUnproven(ffprobeProbe.attempts) ? `；${probeAttemptsText(ffprobeProbe.attempts)}` : ''}）`
            : probeUnproven(ffprobeProbe.attempts)
                ? `未能证实 ffprobe 是否可用（${probeAttemptsText(ffprobeProbe.attempts)}）；超时或探测异常不等于没装，可稍后重跑 doctor 确认`
                : '找不到可用 ffprobe：ffmpeg 同目录 / 受管目录 / PATH 都没跑通 -version'));
    // ③ ASR：python 解释器能跑 + _bili-asr.py 在 + faster_whisper 可导入 + 选中的模型完整且体积达标，缺一即 ✗。
    //    运行环境与模型按 pyEnvPlan 选中的那份判（与运行时、面板同源）；
    //    另一落点完整只能作提示，不能把当前不会用的那份翻绿。
    const asrPyInfo = plan.asr.python;
    const asrPy = asrPyInfo.found ? asrPyInfo.selected : '';
    const asrScriptInfo = plan.asr.script;
    const asrScript = asrScriptInfo.found ? asrScriptInfo.selected : '';
    const pyStatus = asrPy ? probeStatus(asrPy, ['--version'], probe) : '';
    const pyOk = pyStatus === PROBE_STATUS.OK;
    const pyText = pyOk
        ? '能跑'
        : !asrPy
            ? '未找到（DEPS / PROJ 都没有）'
            : pyStatus === PROBE_STATUS.TIMEOUT
                ? '探测超时（未证实）'
                : pyStatus === PROBE_STATUS.ERROR
                    ? '启动失败或探测异常（未证实）'
                    : '跑不起来或没装';
    // 导入检查经注入回调做（lib 不自带执行器，C415 守着 doctor 里不能出现子进程 API）。
    //   缺 Python / 脚本时不探测，按缺件报；Python+脚本在但模型不齐时仍探测 import，方便分开指出缺什么。
    let importOk = null;
    let importWhy = '';
    let importProbe = null;
    if (typeof ctx.checkImport === 'function' && asrPy && pyOk && asrScript) {
        try {
            const r = ctx.checkImport(asrPy, ASR_IMPORT_CODE);
            if (r === true) {
                importOk = true;
                importProbe = true;
            }
            else if (r === false) {
                importOk = false;
                importProbe = false;
            }
            else if (r && typeof r === 'object') {
                importOk = r.ok === true;
                importWhy = String(r.why || '');
                importProbe = importOk ? true : { ok: false, status: r.status || '', why: importWhy };
            }
            else {
                importOk = false;
                importProbe = false;
            }
        }
        catch {
            importOk = false;
            importWhy = '探测异常';
            importProbe = { ok: false, status: PROBE_STATUS.ERROR, why: '探测异常' };
        }
    }
    // 模型：只判 plan.model.selected 这一份（运行时实际会用的）；另一落点完整只提示。
    const { observation: model, index: modelSelIdx, otherIndex: otherModelIdx } = inspectSelectedModel(plan.model.homes, plan.model.selected);
    const modelOk = model.state === 'complete' && model.bytes >= MODEL_MIN_BYTES;
    const readiness = pythonEnvReadiness({
        kind: 'asr',
        pythonFound: Boolean(asrPy),
        pythonStatus: pyStatus,
        scriptFound: Boolean(asrScript),
        importProbe,
        modelState: modelOk ? 'complete' : model.state,
        requireModel: true,
    });
    const otherModelLabel = otherModelIdx === 0 ? 'DEPS' : otherModelIdx === 1 ? 'PROJ' : '';
    const modelOtherNote = otherModelLabel
        ? `；另有一份完整模型在 ${otherModelLabel} 的 .hf-home，运行时不会用它（当前按 ${modelSelIdx === 0 ? 'DEPS' : 'PROJ'} 判）`
        : '';
    const importClause = importOk === null
        ? []
        : [importOk
                ? 'faster_whisper 可导入'
                : readiness.import.state === 'unproven'
                    ? `faster_whisper 导入未能证实${importWhy ? `（${importWhy}）` : ''}`
                    : `faster_whisper 导入失败${importWhy ? `（${importWhy}）` : ''}`];
    const asrOk = readiness.ok;
    const asrDetail = [
        `python ${pyText}`,
        `_bili-asr.py ${asrScript ? '在' : '不在'}`,
        ...importClause,
        `模型 ${model.state === 'complete' ? `${mb(model.bytes)} ≥ ${mb(MODEL_MIN_BYTES)} 下限` : `不完整（${model.state}${model.reason ? '：' + model.reason : ''}）${modelOtherNote}`}`,
    ].join(' / ');
    // 模型缺件与开发环境缺件是两种修法，按最具体的那一件给 fix。
    items.push(item('asr', asrOk, asrDetail, asrScript && pyOk && readiness.import.state !== 'failed' && !modelOk ? MODEL_FIX : FIX.asr));
    // ④ B 站凭证：credPaths() 实际返回 shared / legacy 两处（不是三处，按真实接口核），
    //    第三处是环境直给 SESSDATA —— 只作展示，不参与判定（运行时不读它，不能算「已登录」）。
    //
    // 0.4.21（A）：ok 只反映「运行时实际会读的那份凭证能不能读、四字段齐不齐」，年龄不再参与。
    //   · 以前遍历两处、任一「齐字段且没过 30 天」就判绿，两个错：
    //     1)「shared 残缺 + legacy 完整」被判绿，可运行时因为 shared 存在（残缺）只用 shared，
    //        实际匿名——判据和运行时用了两份口径，这就是典型现场；
    //     2) 一份 31 天前写、四字段齐、login --check 实测有效的凭证被判红，
    //        detail 还写「凭证不可用或已过 30 天」，和「四字段齐」自相矛盾。
    //   · 现在用 runtimeCredPick 判 ok，与 adoptLegacyCred 同一套选份规则、纯只读不迁移。
    //   · 年龄退化成纯展示（「上次写入 N 天前」），不再进 ok；是否仍有效只能真发一次请求确认。
    const cp = credPaths(deps);
    const pick = runtimeCredPick(cp);
    const credOk = pick.ok === true;
    const credNotes = [];
    for (const [label, path] of [['shared', cp.shared], ['legacy', cp.legacy]]) {
        const r = readCred(path);
        if (!r.ok) {
            credNotes.push(`${label}=${r.why}`);
            continue;
        }
        let age = null;
        try {
            age = ageDaysOf(path, r.value);
        }
        catch {
            age = null;
        }
        credNotes.push(`${label}=四字段齐${age == null ? '' : `（上次写入 ${age} 天前）`}`);
    }
    if (env.SESSDATA)
        credNotes.push('env.SESSDATA=已设（仅提示，运行时不读）');
    // 0.4.21（2119 收口）：只陈述实际读到的那份文件，不宣称「已迁移」。
    //   runtimeCredPick 在「shared 缺失 + legacy 完整」时返回 migrated:true、path 指向 shared
    //   （那是 adoptLegacyCred 迁移后的落点），但 doctor 纯只读、并不写盘——此时实际读的是 legacy。
    //   migrated 语义留给别的消费者参考，这里只据它还原真实来源。
    const source = !pick.ok ? (pick.path === cp.legacy ? 'legacy' : 'shared') : (pick.migrated ? 'legacy' : 'shared');
    const pickedNote = pick.ok
        ? `读取 ${source}，字段齐全`
        : `凭证不可读或缺字段（读取 ${source}：${pick.why || 'incomplete'}）`;
    items.push(item('credential', credOk, `${pickedNote}；${credNotes.join(' / ')}；是否仍有效需真发一次请求确认`));
    // ⑤ 缓存目录：不建、不写探针。目录不存在 ≠ 可用（要说清「doctor 不创建」）。
    const cacheRaw = env.BILI_WATCH_CACHE || cfg.cache || '';
    const cache = previewCacheDir(cacheRaw);
    const cacheExists = existsSync(cache);
    let writable = false;
    let freeBytes = null;
    if (cacheExists) {
        try {
            accessSync(cache, constants.W_OK);
            writable = true;
        }
        catch { /* 只读或权限不足 */ }
        try {
            const s = statfsSync(cache);
            freeBytes = s.bavail * s.bsize;
        }
        catch {
            freeBytes = null;
        }
    }
    const freeText = freeBytes == null ? '剩余空间读不出来' : `剩余 ${(freeBytes / 1024 / 1024 / 1024).toFixed(1)} GiB`;
    const rootNote = cacheRaw && !isSpecialRootName(cacheRaw)
        ? `；注意：你配置的缓存位置末段不是专用根名，实际写入 ${basename(cache)} 子目录，原目录原地保留不会被清理`
        : '';
    // 2026-12-03 C+D：旧缓存可见性——与 /status 共用 discover()，不另写一套扫描。
    //   doctor 是用户主动跑的自检（不是 8 秒轮询），读一次旧缓存树可接受；
    //   只报档位与数量，路径不进 detail（本文件纪律），也不在这里清理。
    let legacyNote = '';
    try {
        // home 不能复用上面那个 ctx.home：CLI 直跑时没传，会落到用户主目录而不是插件家目录。
        //   用错根去 discover 会扫到 0 个候选，这句提示永远不出现。
        //   旧缓存的根必须与面板 /status 同一口径，见 legacyHome()。
        const d = discover({ home: legacyHome(), currentRoot: previewCacheDir(cacheRaw) });
        // discover 现在按语义分字段：found 只放有正向证据的旧缓存，unreadable 放查不清楚的位置；
        //   普通目录（含顶层搜索容器）哪都不进。不再从 candidates 里靠 kind 猜哪档该显示。
        const hits = d.found || [];
        const whole = hits.filter((c) => c.kind === 'whole').length;
        const partial = hits.filter((c) => c.kind === 'partial').length;
        const unreadable = (d.unreadable || []).length;
        const found = whole + partial;
        if (found) {
            legacyNote = `；发现 ${found} 处旧缓存（可整根清 ${whole}、仅部分有据 ${partial}），可在面板「旧缓存」区查看并清理`;
        }
        if (unreadable) {
            legacyNote += `；另有 ${unreadable} 处位置本次未能检查完整，可在面板查看原因`;
        }
    }
    catch { }
    items.push(item('cache', cacheExists && writable, (!cacheExists ? `目录尚不存在（doctor 不创建）：${freeText}` : `${writable ? '可写' : '不可写'}，${freeText}；Windows PowerShell 用 $env:BILI_WATCH_CACHE="<可写目录>"`) + rootNote + legacyNote));
    // ⑥ deps：落点由 resolveDepsDir() 同步决定（同一份判据，不另抄一份）；
    //    锁三态走 lib/deps-lock.mjs 的共用判据（pid 探活 + 6h TTL 连续判完），
    //    活锁不算故障；死 pid / 过期 / 损坏都是残留故障，三种措辞必须能分开。
    const lock = depsLockFile({ env, home });
    let curLock = {};
    let lockParseOk = true;
    const hasLock = existsSync(lock);
    if (hasLock) {
        try {
            curLock = recordOf(JSON.parse(readFileSync(lock, 'utf8')));
        }
        catch {
            lockParseOk = false;
        }
    }
    const lockOwner = lockParseOk && typeof curLock.pid === 'number'
        ? { pid: curLock.pid, ...(typeof curLock.startedAt === 'number' ? { startedAt: curLock.startedAt } : {}) }
        : null;
    const verdict = hasLock ? depsLockVerdict(lockOwner, { now }) : null;
    let lockDetail;
    let lockBad = false;
    if (!verdict) {
        lockDetail = '无 .fetch-deps.lock';
    }
    else if (verdict.state === 'live') {
        const since = typeof curLock.startedAt === 'number' && Number.isFinite(curLock.startedAt) ? new Date(curLock.startedAt).toLocaleString() : '未知时间';
        lockDetail = `有正在下载的锁（pid=${curLock.pid}，开始于 ${since}）`;
    }
    else if (verdict.state === 'corrupt') {
        lockDetail = '锁文件损坏（读不出来或没有合法 pid）';
        lockBad = true;
    }
    else if (verdict.why === 'dead-pid') {
        const pidText = typeof curLock.pid === 'number' && Number.isInteger(curLock.pid) && curLock.pid > 0 ? curLock.pid : '?';
        lockDetail = `残留锁（持有进程 ${pidText} 已不在）`;
        lockBad = true;
    }
    else {
        lockDetail = '残留锁（超过 6 小时上限）';
        lockBad = true;
    }
    // uv 缓存：路径纯算（env.UV_CACHE_DIR → Windows %LOCALAPPDATA%\uv\cache → POSIX ~/.cache/uv），
    //   不起 uv 子进程；缓存大小只说明「下过」，不等于装进 venv，两个数分开报。
    const uvCacheDir = env.UV_CACHE_DIR
        || (isWin() ? join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'uv', 'cache') : join(homedir(), '.cache', 'uv'));
    const uvOrigin = env.UV_CACHE_DIR ? 'UV_CACHE_DIR 指定' : (isWin() ? '默认 %LOCALAPPDATA%\\uv\\cache' : '默认 ~/.cache/uv');
    const uvDetail = existsSync(uvCacheDir)
        ? `uv 缓存（${uvOrigin}）：${mb(dirBytes(uvCacheDir))}（缓存有内容不等于装进 venv；路径按环境变量或默认位置纯算，未调用 uv 探测）`
        : `uv 缓存目录不存在（${uvOrigin}；路径纯算，未调用 uv 探测）`;
    // venv 侧：nvidia 目录在不在 .venv-asr 的 site-packages（与缓存侧分开，避免「白下了」被遮住）。
    const nvidiaPresent = venvNvidiaPresent(join(deps, '.venv-asr')) || venvNvidiaPresent(join(proj, '.venv-asr'));
    const nvidiaDetail = `venv nvidia 目录 ${nvidiaPresent ? '在' : '不在'}（.venv-asr site-packages）`;
    // 下载日志末行：路径与 scripts/fetch-deps.mjs 的 OUT_LOG_FILE 同口径（join(DEPS, 'download.out.log')）。
    //   文件不存在说「不存在」，不许说「为空」；末行按字节安全截断，不切半个汉字。
    const outLog = join(deps, 'download.out.log');
    let logDetail = '下载日志读不出来';
    if (!existsSync(outLog)) {
        logDetail = '下载日志不存在';
    }
    else {
        let raw = null;
        try {
            raw = readFileSync(outLog);
        }
        catch {
            logDetail = '下载日志读不出来';
        }
        if (raw != null) {
            const lines = raw.toString('utf8').split(/\r?\n/).filter((l) => l.trim() !== '');
            logDetail = lines.length === 0 ? '下载日志为空' : `下载日志末行：「${truncateLine(lines[lines.length - 1] ?? '')}」`;
        }
    }
    const depsOk = existsSync(deps) && !lockBad;
    items.push(item('deps', depsOk, [
        `${existsSync(deps) ? 'deps 目录在' : 'deps 目录不存在'}；${lockDetail}`,
        uvDetail,
        nvidiaDetail,
        logDetail,
    ].join('；')));
    // ⑦ model：单列一项，让「装了一半」不被 asr 那项的 python 探针掩盖。
    //   判据与作为 asr 前置的那份同源：只判运行时实际会选中的那一份（plan.model.selected）；
    //   另一落点完整只作提示（modelOtherNote），不参与 ok。
    // partial 的 reason 已经写了「缺 A / B」时不再重复拼一遍；其它状态/原因仍补 missing 明细。
    const modelMissingClause = model.missing?.length && !String(model.reason || '').startsWith('缺 ')
        ? `，缺 ${model.missing.join(' / ')}`
        : '';
    const modelDetail = model.state === 'complete'
        ? `模型完整：${mb(model.bytes)} ≥ ${mb(MODEL_MIN_BYTES)} 下限`
        : `模型不完整（${model.state}${model.reason ? '：' + model.reason : ''}${modelMissingClause}）${modelOtherNote}`;
    items.push(item('model', modelOk, modelDetail, MODEL_FIX));
    // Read the existing operation receipts only; no new state is written by doctor.
    const readRecord = (file) => {
        try {
            const v = JSON.parse(readFileSync(join(deps, file), 'utf8'));
            return recordOf(v);
        }
        catch {
            return {};
        }
    };
    const installs = recordOf(readRecord('.install-result.json').steps);
    const fails = readRecord('.download-fail.json');
    const observations = {
        ffmpeg: ffmpegCurrent,
        ffprobe: binaryCurrent(Boolean(ffprobeBin), ffprobeProbe.attempts),
        asr: pythonCurrent(readiness),
        model: modelCurrent(model.state),
        credential: localCurrent(credOk, 'local_fields'),
        cache: localCurrent(cacheExists && writable, 'local_check'),
        deps: localCurrent(depsOk, 'local_check'),
    };
    for (const i of items)
        i.status = dependencyStatus(observations[i.id], installs[i.id], fails[i.id]);
    const available = items.filter((i) => i.ok).length;
    return { ok: available === items.length, available, total: items.length, items };
}
/** 人读输出：每项一行结论 + 一行修复命令，最后给合计。纯函数，判据可以直接比。 */
export function doctorProse(report) {
    const lines = [];
    for (const it of report.items) {
        const unknown = it.status?.current.capability === 'unknown';
        lines.push(`${unknown ? '?' : it.ok ? '✓' : '✗'} ${it.id}：${it.detail}`);
        if (unknown)
            lines.push('    未能确认当前可用性，可稍后重跑 doctor；不等于缺失');
        else
            lines.push(`    修复：${it.fix}`);
        const previous = operationText(it.status?.lastOperation ?? null);
        if (previous)
            lines.push(`    ${previous}`);
    }
    lines.push(`合计 ${report.available}/${report.total} 项环境检查通过（doctor 不联网 / 不改文件 / 不写缓存）；各命令按需使用依赖，某项缺不代表所有命令都不可用`);
    return lines;
}
export function doctorOutput(ctx, format) {
    const report = doctorReport(ctx);
    return { lines: format === 'json' ? [JSON.stringify(report, null, 2)] : doctorProse(report), exitCode: report.ok ? 0 : 1 };
}
