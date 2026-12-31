import { guideNote } from './text-evidence.mjs';
// Explicit official subtitles: selected-page source, result/format policy and delivery plan.
// Automatic text uses its own acquisition cascade; do not infer its fallback from this result.
import { cueRows, captionDocument } from './cue-text.mjs';
function dataFormat(format) { return format === 'json' || format === 'srt' || format === 'md' || format === 'txt'; }
export async function explicitSubtitle(bv, options, io) {
    const v = await io.select();
    io.announce(v);
    // The same selected view supplies request identity, metadata, and all time links.
    const s = await io.fetch(v);
    if (!s.ok) {
        const target = v.p > 1 ? bv + ' --p ' + v.p : bv;
        const hints = /无字幕轨/.test(s.why)
            ? ['  该视频无 AI 字幕，可用 text 走本地转写：node look.mjs text ' + target]
            : ['  ' + (options.authenticated ? '换匿名再试：' : '有凭证可加 --cred：') + 'node look.mjs sub ' + target + (options.authenticated ? '' : ' --cred <凭证>'),
                '  无字幕轨时走：node look.mjs text ' + target + '（ASR → OCR）'];
        return { kind: 'failed', why: s.why, hints };
    }
    const cues = Array.isArray(s.cues) ? s.cues : [];
    const format = options.format;
    const document = captionDocument(cues, s.text);
    const usable = document.usable;
    const timeline = document.timeline;
    const guide = (format === 'json' || format === 'md') ? io.guide?.(v, s.text) : undefined;
    const jsonPayload = () => ({ video: io.videoMeta(bv, v), lan: s.lan ?? null, timeline, ...(guide ? { contentEvidence: guide } : {}) });
    if (usable === 0) {
        // Empty is a successful read, never a successful write. JSON alone carries an stdout receipt.
        const json = format === 'json' ? JSON.stringify({ ...jsonPayload(), cues: [], empty: true, written: false, reason: 'subtitle-track-empty' }, null, 2) : null;
        return { kind: 'empty', notice: options.out ? '⚠ 字幕轨为空（0 条可用文案）；本次未写指定输出文件，原有文件保持不动。' : '', json };
    }
    if (!dataFormat(format)) {
        return { kind: 'read', video: v, sourceText: s.text, text: document.read(options.noTime), tries: s.tries, lan: s.lan ?? null, ...(!document.timeline.exact ? { timingIncomplete: true } : {}) };
    }
    let text, annotation;
    switch (format) {
        case 'srt':
            if (!timeline.exact)
                return { kind: 'failed', why: '字幕时间码不完整或不可靠，SRT 无法表示；请改用 --format txt 或 --format md 导出正文（未写入目标）', hints: [] };
            text = cueRows(cues, 'srt').text;
            annotation = usable + ' 条，官方时间戳';
            break;
        case 'txt': {
            const r = cueRows(cues, 'plain');
            text = r.text;
            annotation = r.count + ' 行，纯文本';
            break;
        }
        case 'md': {
            const r = io.markdown(cues, { bv, p: v.p, title: v.title, up: v.owner, dur: v.dur, lan: s.lan ?? '', notes: [...(!timeline.exact ? ['时间轴：不完整，仅链接已知起点'] : []), ...(guide ? [guideNote(guide)] : [])] });
            text = r.text;
            annotation = r.count + (timeline.exact ? ' 条，时间戳可跳回原片' : ' 条，时间轴不完整');
            break;
        }
        case 'json': {
            const wire = document.wire();
            text = JSON.stringify({ ...jsonPayload(), cues: wire }, null, 2);
            annotation = wire.length + ' 条';
            break;
        }
    }
    // --out permission/value already validated by the entry output contract. No receipt until actual write.
    return { kind: 'data', format, text, target: options.out, annotation };
}
export function deliverExplicitSubtitle(bv, opts, r, io) {
    if (r.kind === 'failed') {
        io.say(`\n✗ 字幕取不到：${r.why}`);
        for (const hint of r.hints)
            io.say(hint);
        io.fail();
        return;
    }
    if (r.kind === 'empty') {
        if (r.notice)
            io.error(r.notice);
        if (r.json !== null)
            io.printText(r.json, { ...opts, dataOnly: true }, bv, 'sub-json');
        else
            io.say('\n✓ 字幕轨为空（0 条可用文案），不写空文件');
        return;
    }
    if (r.kind === 'data') {
        const kind = 'sub-' + r.format;
        io.dataText(r.text, opts, bv, kind, r.target, r.annotation);
        return;
    }
    if (r.timingIncomplete && !opts.noTime)
        io.error('⚠ 字幕时间轴不完整，仅显示已知起点');
    const c = io.credibility(r.video, r.sourceText);
    // Official source is stronger evidence than the optional rate/keyword hints.
    io.say(`\n字幕取到了：${r.sourceText.length} 字（第 ${r.tries} 次，lan=${r.lan ?? '?'}）`);
    if (c.sp.rate != null) {
        io.say(`  提示 · 语速 ${c.sp.rate} 字/秒${c.sp.ok ? '' : '（不在 2.0–8.5 常见口播区间，字幕本身仍可用）'}`);
    }
    io.say(c.ks.total === 0 ? '  提示 · 标题和 UP 名称中没有可比对的关键词' :
        `  提示 · 关键词重合 ${c.ks.hit}/${c.ks.total}${c.ks.hits.length ? `（${c.ks.hits.join('、')}）` : ''}${c.ks.hit === 0 ? '（零命中，可能标题与主题词不同）' : ''}`);
    io.say(guideNote(io.readingGuide(r.video, r.sourceText)));
    io.printText(r.text, opts, bv, 'sub', r.video.p);
}
