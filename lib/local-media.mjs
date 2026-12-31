import { messageOf, sameLocalSource } from './nonbv-types.mjs';
import { basename, resolve, existsSync, statSync, unitDirForTag, cacheDir, mkdirSync, join, pid, ffExec, rmSync, dirname, writeFileSync } from './nonbv-io.mjs';
import { localTag, localSourceVersion, probeDur } from './nonbv-source.mjs';
import { transcribeLocal } from './nonbv-speech.mjs';
import { grabFramesLocal } from './nonbv-frames.mjs';
import { ocrOutcome } from './text-acquisition.mjs';
export async function cmdLocal(rt, filePath, opts = {}) {
    // C07：--format / --out 的值域与配对已由入口输出计划统一校验（rc1 保留）；
    //   没有文件路径时入口跳过校验，这里仍保留原「缺文件路径」提示（rc1）。
    const _fmt = String(opts.format || '').toLowerCase();
    rt.setQuiet(_fmt === 'json' || rt.isQuiet());
    if (!filePath) {
        rt.error('✗ 缺文件路径：node look.mjs local "<文件路径>"');
        rt.fail();
        return;
    }
    const abs = resolve(filePath);
    if (!existsSync(abs)) {
        const ex = `✗ 文件不存在：${abs}`;
        rt.emitFailureJson(ex, { format: (_fmt === 'json' || _fmt === 'md') ? _fmt : '' });
        rt.error(ex);
        rt.fail();
        return;
    }
    const tag = localTag(abs);
    rt.reportUnit(tag);
    const dur = probeDur(rt, abs, opts.ffmpeg);
    const size = statSync(abs).size;
    rt.say(`本地文件: ${basename(abs)}  时长 ${dur != null ? rt.fmtSec(dur) : '未知'}  大小 ${(size / 1048576).toFixed(1)} MB`);
    const missDeps = [];
    if (!rt.findFfmpeg(opts.ffmpeg))
        missDeps.push('ffmpeg'); // W-27：同上，local 也要认 --ffmpeg
    const asrR = rt.readinessFor('asr');
    const ocrR = rt.readinessFor('ocr');
    if (!asrR.ok)
        missDeps.push('asr');
    if (!ocrR.ok)
        missDeps.push('ocr');
    if (missDeps.length)
        rt.track(`[track] ⚠ 本机缺：${missDeps.join('、')}（缺的自动跳过；装依赖跑 node scripts/fetch-deps.mjs）`);
    const out = {
        source: 'local',
        file: { path: abs, name: basename(abs), size, dur },
        timeline: { exact: false, source: 'asr' },
        text: '',
        note: '本地文件无官方字幕轨，text 由 ASR 转写，时间轴为估算值',
    };
    // ① ASR 转写（从本地文件抽 wav）
    if (!asrR.ok) {
        rt.track(`[track] 转写: skip（环境不可用：${rt.readyStageText[asrR.stage] || '环境不可用'}）`);
    }
    else {
        // 文案里的分钟数与实际超时都从同一份 tuning 配置算，避免改了配置文案还停在旧数字。
        const asrSec = rt.tuning().asrTimeoutSec;
        rt.track(`[track] 转写: 开始（faster-whisper，最多等 ${Math.round(asrSec / 60)} 分钟）…`);
        // 1712 批次B：本地文件的 wav 与缓存落在它自己的持久单元 <root>/<localTag>/，
        //   不再写根下共享 asr/（与 transcribeLocal 的 dir 同源）。
        const asrDir = unitDirForTag(cacheDir(), tag);
        mkdirSync(asrDir, { recursive: true });
        const wav = join(asrDir, `${tag}-${pid()}.wav`);
        const bin = rt.findFfmpeg(opts.ffmpeg); // W-27
        try {
            if (!bin)
                throw new Error('找不到 ffmpeg：' + rt.ffmpegHint);
            const sourceBeforeWav = localSourceVersion(abs);
            ffExec(bin, ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '2', '-i', abs, '-vn', '-ac', '1', '-ar', '16000', wav], {
                timeout: rt.tuning().cmdTimeoutSec * 1000, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8',
            });
            if (!existsSync(wav))
                throw new Error('ffmpeg 没产出 wav');
            const sourceVersion = sameLocalSource(sourceBeforeWav, localSourceVersion(abs)) ? sourceBeforeWav : null;
            const a = await transcribeLocal(rt, wav, tag, { timeoutMs: asrSec * 1000, srcPath: abs, sourceVersion, fresh: !!opts.fresh });
            try {
                rmSync(wav, { force: true });
            }
            catch { }
            if (a.ok) {
                out.text = a.text;
                rt.track(`[track] 转写: ok ${a.chars} 字${a.cached ? '（缓存命中）' : ''}`);
            }
            else {
                rt.track(`[track] 转写: miss（${a.why}）`);
            }
        }
        catch (e) {
            try {
                rmSync(wav, { force: true });
            }
            catch { }
            rt.track(`[track] 转写: fail（${messageOf(e)}）`);
        }
    }
    // ② 抽帧 + OCR（可选）
    if (opts.ocr || opts.frames) {
        if (!rt.findFfmpeg(opts.ffmpeg)) { // W-27
            rt.track('[track] 抽帧: skip（缺 ffmpeg）');
        }
        else {
            // 保留 local 的默认抽帧步长。--out 由本命令用于 JSON 输出。
            try {
                await grabFramesLocal(rt, 'local', abs, tag, dur, {
                    step: opts.step, ffmpeg: opts.ffmpeg, fresh: !!opts.fresh,
                    onFrames: async ({ dir, frames, files, cached }) => {
                        out.frames = { dir, count: frames };
                        rt.track(`[track] 抽帧: ok（${dir}，${frames} 帧${cached ? '（缓存命中）' : ''}）`);
                        if (opts.ocr && ocrR.ok) {
                            rt.track('[track] OCR: 开始…');
                            const rOcr = ocrOutcome(await rt.runOcr(dir, { files }));
                            out.ocr = rOcr.text ? [rOcr.text] : [];
                            rt.track(`[track] OCR: ${rOcr.kind === 'readable' ? 'ok' : rOcr.kind === 'blank' ? '（空）' : '⚠ ' + rOcr.why}`);
                        }
                        else if (opts.ocr) {
                            rt.track(`[track] OCR: skip（${rt.ocrStatusHead(ocrR)}：${rt.readyStageText[ocrR.stage] || '环境不可用'}）`);
                        }
                    },
                });
            }
            catch (e) {
                rt.track(`[track] 抽帧: fail（${messageOf(e)}）`);
            }
        }
    }
    // X-19（2026-10-29）：全部分支都失败时不能 rc=0——自动化链会把它当成功（与 B3「四级链全 miss rc=1」同口径）。
    //   判据：没拿到正文、没 OCR 文本、也没抽帧，就是这次什么都没产出。
    //   只抽帧（--frames 不带 --ocr）不算失败：用户要的就是帧。
    if (!out.text && !(out.ocr && out.ocr.length) && !out.frames) {
        rt.error(`✗ 本地转写没拿到任何文字${missDeps.length ? `（本机缺 ${missDeps.join('、')}）` : ''}；要看画面加 --ocr（CLI 也可用 --frames 仅抽帧）`);
        rt.fail();
    }
    // 输出
    if (_fmt === 'json') {
        const body = JSON.stringify(out, null, 2);
        // local has no failure-file write authority. A real failure remains rc1
        // and returns diagnostic JSON on stdout, never overwriting an export.
        if (opts.out && rt.hasFailure()) {
            rt.writeStdout(body + '\n');
            return;
        }
        // 独立 CLI 保留原有成功提示；宿主以私有事件确认，不解析提示文字。
        if (opts.out) {
            const target = resolve(opts.out);
            try {
                mkdirSync(dirname(target), { recursive: true });
                rt.clearFailureTarget();
                writeFileSync(target, body, 'utf8');
                rt.notifyWritten('local', target);
                rt.error(`✓ 已写入 ${target}`);
            }
            catch (e) {
                rt.error(`✗ 写文件失败（${target}）：${messageOf(e)}`);
                rt.fail();
            }
            return;
        }
        rt.printText(body, { dataOnly: true }, tag, 'local-json');
    }
    else {
        rt.say(`\n${out.text}`);
        if (out.frames)
            rt.say(`\n帧目录: ${out.frames.dir}（${out.frames.count} 帧）`);
        if (out.ocr)
            rt.say(`\nOCR:\n${out.ocr.join('\n')}`);
    }
}
