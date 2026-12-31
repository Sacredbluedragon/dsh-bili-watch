import { basename, extname, digest, runExecFileSync, ffprobeCandidates, statSync, env, isWin, join, existsSync, mkdirSync, readdirSync, isBareCommand } from './nonbv-io.mjs';
import { messageOf } from './nonbv-types.mjs';
export const genericTag = (url) => 'gen-' + digest('sha256', url).slice(0, 10);
export function localTag(absPath) {
    const h = digest('sha1', absPath.toLowerCase()).slice(0, 12);
    const base = basename(absPath, extname(absPath)).toLowerCase().slice(0, 20).replace(/[^\w\u4e00-\u9fa5-]/g, '_');
    return `local-${base}-${h}`;
}
export function probeDur(rt, file, ffmpeg = '') {
    // 显式 BILI_WATCH_FFPROBE 非空时只试这一份、失败不回落；为空才按 ffmpeg 同目录 → 受管 → PATH。
    // 文件存在不算成功：每个候选都真跑一次取时长，全部失败返回 null（缺省降级）。
    const bin = rt.findFfmpeg(ffmpeg) || '';
    const cands = ffprobeCandidates({
        explicit: env().BILI_WATCH_FFPROBE || '',
        ffmpegPath: bin,
        depsDir: rt.depsDir,
        win: isWin(),
    });
    for (const c of cands) {
        try {
            const out = runExecFileSync(c.bin, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], {
                timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
            });
            const n = parseFloat(String(out).trim());
            if (!isNaN(n))
                return Math.round(n * 10) / 10;
        }
        catch { /* 该候选不可用：按候选顺序试下一个 */ }
    }
    return null;
}
export function localSourceVersion(path) {
    try {
        const st = statSync(path);
        // 统一用整毫秒，便于在 Windows 上读回通过 utimes 设置的修改时间。
        if (st.isFile())
            return { srcSize: st.size, srcMtimeMs: Math.floor(st.mtimeMs) };
    }
    catch { }
    return null;
}
function classifyYtDlpError(errText) {
    const t = String(errText || '');
    if (/Unable to download|Temporary failure in name resolution|Could not resolve|Connection (refused|timed out)|network is unreachable|ERR_CONNECTION|fetch failed|No such host/i.test(t)) {
        return '网络问题：检查网络连接后重试，或稍后再试';
    }
    if (/HTTP Error 403|403: Forbidden|Access Denied|Private video|This video is.*private|login required|Sign in to confirm/i.test(t)) {
        return '403 拒绝访问：视频可能已删除、设为私有，或需要登录/地区权限';
    }
    if (/Requested format is not available|no (supported )?(video|audio) formats|format.*not.*available/i.test(t)) {
        return '格式不支持：该视频没有可下载的音视频格式';
    }
    if (/not available in your country|geo-?blocked|region.*(lock|restrict)|this content.*(region|country)/i.test(t)) {
        return '地区限制：该视频在你所在地区不可观看';
    }
    if (/has been (removed|deleted)|Video unavailable/i.test(t)) {
        return '视频已被删除或设为私有';
    }
    return '下载失败：' + t.slice(-160);
}
export function findYtDlp(rt) {
    const localExe = isWin() ? 'yt-dlp.exe' : 'yt-dlp';
    const cands = [env().BILI_WATCH_YTDLP, join(rt.depsDir, localExe), 'yt-dlp'].filter(Boolean);
    for (const c of cands) {
        if (!c)
            continue;
        if (c !== 'yt-dlp' && !existsSync(c))
            continue;
        try {
            runExecFileSync(c, ['--version'], { stdio: 'ignore', timeout: 300000 });
            return c;
        }
        catch { }
    }
    return null;
}
// yt-dlp -J：取通用视频元数据（不进下载）
export async function fetchGenericMeta(rt, url) {
    const bin = findYtDlp(rt);
    if (!bin)
        return { ok: false, error: '未安装 yt-dlp（跑 node scripts/fetch-deps.mjs ytdlp）' };
    try {
        // 这里**不能**用 ffExec：那是 ffmpeg 专用包装，失败时会把消息拼成「ffmpeg 失败：…」，
        //   而这条是 yt-dlp，下面 classifyYtDlpError 靠原始 stderr 做网络/403/地区限制分类。
        //   （N-04 批量替换时误伤，验收指出「口径不统一」，此处改回直传。）
        const out = runExecFileSync(bin, ['-J', '--no-playlist', url], { maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
        const j = JSON.parse(String(out));
        return {
            ok: true,
            title: j.title || '(无标题)',
            duration: j.duration || 0,
            uploader: j.uploader || j.channel || '(未知 UP)',
            description: j.description || '',
            view_count: j.view_count || 0,
            like_count: j.like_count || 0,
            upload_date: j.upload_date || '',
        };
    }
    catch (e) {
        // 9-14：错误分层——网络/403/格式不支持/地区限制各有不同中文提示
        return { ok: false, error: classifyYtDlpError(messageOf(e, true)) };
    }
}
// Downloading is an explicit choice of media kind. Tool success is not success without a produced path.
export async function downloadGeneric(rt, kind, url, outDir, ffmpeg = '') {
    const bin = findYtDlp(rt);
    if (!bin)
        return { ok: false, error: '未安装 yt-dlp（跑 node scripts/fetch-deps.mjs ytdlp）' };
    try {
        mkdirSync(outDir, { recursive: true });
        const ff = rt.findFfmpeg(ffmpeg);
        const args = [];
        if (ff && !isBareCommand(ff))
            args.push('--ffmpeg-location', ff);
        if (kind === 'video')
            args.push('-f', 'bv*[height<=480]+ba/b[height<=480]/best', '--merge-output-format', 'mp4');
        else
            args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'wav');
        args.push('--no-playlist', '-o', join(outDir, kind + '.%(ext)s'), url);
        runExecFileSync(bin, args, { maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 600000 });
        const files = readdirSync(outDir).filter(f => f.startsWith(kind + '.'));
        const chosen = kind === 'audio' ? (files.find(f => f.endsWith('.wav')) || files[0]) : files[0];
        if (!chosen)
            return { ok: false, error: kind === 'audio' ? '下载没产出音轨文件（可能视频本身无声）' : '下载没产出文件' };
        return { ok: true, path: join(outDir, chosen) };
    }
    catch (e) {
        return { ok: false, error: classifyYtDlpError(messageOf(e, true)) };
    }
}
