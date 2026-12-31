import { setKeepSource, trackSource, trackSourceLock, releaseSourceLock, releaseSource, genSourceDir, genRunId, genFramesDir, genTaskDir, cacheDir } from './nonbv-io.mjs';
import { findYtDlp, fetchGenericMeta, downloadGeneric, genericTag } from './nonbv-source.mjs';
import { transcribeLocal } from './nonbv-speech.mjs';
import { grabFramesLocal } from './nonbv-frames.mjs';
import { resolveStep } from './frame-sampling.mjs';
export const supportsGenericCommand = (cmd) => ['view', 'text', 'asr', 'frames'].includes(cmd);
// Own only the transient download session. Persistent ASR/frame caches are separate.
function openGenericSource(rt, tag, opts) {
    setKeepSource(Boolean(opts.keepSource));
    const dir = trackSource(genSourceDir(cacheDir(), tag, genRunId()));
    trackSourceLock(dir, Math.max(rt.lockTtlMs(), 15 * 60 * 1000));
    return dir;
}
export async function runGeneric(rt, cmd, src, opts = {}) {
    // --out 仅支持 B 站 frames；通用 URL 在查 yt-dlp / 元数据 / 下载前就拒绝，避免白跑。
    if (cmd === 'frames' && String(opts?.out || '').trim()) {
        rt.error('✗ 通用 URL 的 frames 不支持 --out：--out 仅支持 B 站 frames；通用 URL 请保留缓存（--keep-source）或另行导出。本次未下载、未抽帧。');
        return rt.exit(2);
    }
    const url = src.url;
    const tag = genericTag(url);
    rt.reportUnit(tag);
    if (!supportsGenericCommand(cmd)) {
        rt.error(`✗ ${cmd}：仅支持 B 站。通用 URL 可用 view / text / asr / frames。`);
        return rt.exit(1);
    }
    const yt = findYtDlp(rt);
    if (!yt) {
        rt.error('✗ 未安装 yt-dlp，通用入口不可用。跑 node scripts/fetch-deps.mjs ytdlp');
        return rt.exit(1);
    }
    if (cmd === 'view') {
        const meta = await fetchGenericMeta(rt, url);
        if (!meta.ok) {
            rt.error(`✗ ${meta.error}`);
            return rt.exit(1);
        }
        rt.log(`视频: ${meta.title}`);
        rt.log(`UP: ${meta.uploader}  时长 ${rt.fmtSec(meta.duration)}  播放 ${meta.view_count ? meta.view_count.toLocaleString() : '?'}`);
        if (meta.like_count)
            rt.log(`点赞: ${meta.like_count.toLocaleString()}`);
        if (meta.upload_date)
            rt.log(`发布: ${meta.upload_date}`);
        if (meta.description)
            rt.log(`\n简介: ${meta.description.replace(/\s+/g, ' ').slice(0, 500)}`);
        return;
    }
    if (cmd === 'frames') {
        const outDir = openGenericSource(rt, tag, opts);
        // 目录名与 manifest step 同源——先解析一次 useStep，两处共用。
        const useStep = resolveStep(opts.step, 0);
        const framesOut = genFramesDir(cacheDir(), tag, useStep);
        rt.log('下载视频…');
        const dl = await downloadGeneric(rt, 'video', url, outDir, opts.ffmpeg);
        if (!dl.ok) {
            releaseSourceLock(outDir);
            rt.error(`✗ ${dl.error}`);
            return rt.exit(1);
        }
        rt.log(`视频: ${dl.path}`);
        rt.log('抽帧…');
        const r = await grabFramesLocal(rt, 'generic', dl.path, tag, 0, { step: useStep, ffmpeg: opts.ffmpeg, outDir: framesOut });
        rt.log(`目录: ${r.dir}`);
        if (r.cached)
            rt.log(`  复用上次抽好的 ${r.frames ?? ''} 帧（清全部加 clean）`);
        rt.log(`帧: ${r.frames} 张`);
        releaseSource(outDir);
        return;
    }
    if (cmd === 'text' || cmd === 'asr') {
        const outDir = openGenericSource(rt, tag, opts);
        // N05-B2（2026-10-27 改）：--format json/md 时这三行进度走 rt.say()（QUIET 时落 stderr），
        //   否则 JSON 前面先冒出「下载音轨…」，调用方 JSON.parse 直接抛。stdout 只留数据。
        const fmt = String(opts?.format || '').toLowerCase();
        if (fmt === 'json' || fmt === 'md')
            rt.setQuiet(true);
        rt.say('下载音轨…');
        const dl = await downloadGeneric(rt, 'audio', url, outDir, opts.ffmpeg);
        if (!dl.ok) {
            releaseSourceLock(outDir);
            rt.error(`✗ ${dl.error}`);
            return rt.exit(1);
        }
        rt.say(`音轨: ${dl.path}`);
        const meta = await fetchGenericMeta(rt, url);
        if (meta.ok)
            rt.say(`转写 ${meta.title}（${rt.fmtSec(meta.duration)}）…`);
        // 2026-10-29（N-02）：通用 URL 的 text 原来用 cmdTimeoutSec（180s），
        //   而 B 站本地转写用 asrTimeoutSec（900s）—— whisper 慢于实时，≥12 分钟的
        //   YouTube 链接必被杀。转写成本不随命令名改变，统一用 asrTimeoutSec。
        const r = await transcribeLocal(rt, dl.path, tag, { timeoutMs: rt.tuning().asrTimeoutSec * 1000 });
        if (!r.ok) {
            releaseSourceLock(outDir);
            rt.error(`✗ ${r.why}`);
            return rt.exit(1);
        }
        // T37e-C：把调用者传进来的 opts（含 format/out）透传；format=json/md 时先 emitText，别再 printText 吐散文
        const kind = cmd === 'text' ? 'text' : 'asr';
        const genPayload = {
            video: meta.ok ? { title: meta.title, up: meta.uploader, dur: meta.duration } : null,
            source: kind,
            timeline: { exact: false, source: 'generic-asr' },
            text: r.text,
            chars: r.chars,
            cached: !!r.cached,
        };
        if (rt.emitText(opts, genPayload)) {
            releaseSource(outDir);
            return;
        }
        rt.log(`\n转写 ${r.chars} 字：${r.cached ? '（缓存命中）' : ''}`);
        rt.printText(r.text, { ...opts, _noFrameCheck: true }, tag, kind, opts?.p, genTaskDir(cacheDir(), tag));
        releaseSource(outDir);
        return;
    }
}
