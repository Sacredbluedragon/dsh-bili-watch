// The complete user selection, boundary decision and receipt. IO lives in narrow ports.
import { saveFrames } from './save-frames.mjs';
import { checkOutDir, guardExportBoundary } from './export-boundary.mjs';
function field(v, k) { return v == null ? undefined : Reflect.get(Object(v), k); }
function errorMessage(e) { return field(e, 'message'); }
function errorText(e, withCode) {
    return String((withCode && field(e, 'code')) || errorMessage(e) || String(e));
}
// Preserve short-circuit config reading and unknown values: cache-path owns fallback and normalization.
export function cacheSetting(env, readConfig) {
    if (env)
        return env;
    const value = readConfig();
    return value && typeof value === 'object' && !Array.isArray(value) ? field(value, 'cache') : null;
}
function parse(argv) {
    const get = (n) => {
        const i = argv.indexOf(`--${n}`);
        return i >= 0 ? argv[i + 1] : null;
    };
    return {
        resultPath: get('result'),
        pick: get('pick'),
        to: get('to'),
        hasCache: argv.includes('--cache'),
    };
}
export function runSaveSelection(argv, ports) {
    const a = parse(argv);
    // --cache 已被移除：用户参数不能解除真实缓存保护，显式传了就报错，不静默忽略。
    if (a.hasCache) {
        ports.warn('✗ --cache 已移除：保存入口只按现有配置解析真实缓存根，不能由参数覆盖。请去掉 --cache 重试。');
        return 1;
    }
    let result;
    if (a.resultPath) {
        const rp = ports.resolve(a.resultPath);
        let text;
        try {
            text = ports.read(rp);
        }
        catch (e) {
            ports.warn(`✗ 读不到结果文件：${rp}（${errorText(e, true)}）`);
            return 1;
        }
        try {
            result = JSON.parse(text);
        }
        catch (e) {
            ports.warn(`✗ 结果文件不是合法 JSON：${rp}（${errorText(e, false)}）`);
            return 1;
        }
    }
    else {
        ports.warn('✗ 缺输入：给 --result <抽帧结果.json>（来自 frames --format json）');
        return 1;
    }
    if (!a.to) {
        ports.warn('✗ 缺目标目录：--to <缓存外的目录>');
        return 1;
    }
    // 与现有 --out 同一份黑名单，避免保存到系统目录。
    try {
        checkOutDir(a.to);
    }
    catch (e) {
        ports.warn(`✗ 目标目录不可用：${errorMessage(e)}`);
        return 1;
    }
    if (a.pick === null || String(a.pick).trim() === '') {
        ports.warn('✗ 缺 --pick：显式选择要保存哪几张（序号 0 起或文件名，逗号分隔），例如 --pick 0,2');
        return 1;
    }
    const picks = String(a.pick)
        .split(',')
        .map((s) => s.trim())
        .map((s) => (/^\d+$/.test(s) ? Number(s) : s))
        .filter((s) => s !== '');
    if (!picks.length) {
        ports.warn('✗ --pick 为空：显式选择要保存哪几张（序号 0 起或文件名）');
        return 1;
    }
    // 只按现有配置解析真实缓存根：initCachePath 之后读 cacheDir()，不能拿常量根兜。
    const cacheRoot = ports.cacheRoot();
    // 1712 批次D：另存入口叫「缓存外」，但原代码只过系统黑名单、从不检查是否真在缓存外。
    //   --to 指向启用缓存根内时写前硬拦，避免存完被 clean 顺手删掉。
    try {
        guardExportBoundary(ports.resolve(a.to), cacheRoot);
    }
    catch (e) {
        ports.warn(`✗ 目标目录不可用：${errorMessage(e)}`);
        return 1;
    }
    const r = saveFrames({ result, picks, to: ports.resolve(a.to), cacheRoot });
    if (r.saved?.length) {
        ports.say(`已保存 ${r.saved.length} 张（均为复制，原件未动）：`);
        for (const s of r.saved) {
            const tag = s.verified === true ? '（内容与抽帧时一致）'
                : s.verified === false ? '（旧结果无哈希，无法确认是否还是你看的那张）' : '';
            ports.say(`  ${s.name}  ${s.bytes} B  ← ${s.src}${tag}\n    → ${s.dst}`);
        }
    }
    // 逐项回执：哪些成功、哪些需要重新选择。
    if (r.needsRepick?.length) {
        ports.warn(`需要重新选择 ${r.needsRepick.length} 项：`);
        for (const n of r.needsRepick)
            ports.warn(`  ${n.name}：${n.why}`);
    }
    if (r.unverifiable?.length) {
        ports.warn(`无法确认内容（旧结果无哈希）：${r.unverifiable.join(', ')}；如需确认请重新抽帧另存`);
    }
    if (!r.ok) {
        ports.warn(`✗ 保存失败：${r.why || '没有文件保存成功'}`);
        return 1;
    }
    return r.needsRepick?.length ? 1 : 0;
}
