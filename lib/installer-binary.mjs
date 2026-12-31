export function verifyExecutable(exe, args, p) {
    if (!p.exists(exe))
        return { ok: false, rc: null, note: '未找到可执行文件' };
    const r = p.run(exe, args, { timeout: 10000 });
    if (r.code === 0)
        return { ok: true, rc: 0, version: p.clean(r.out.split(/\r?\n/)[0] || '', 200) };
    return { ok: false, rc: r.code, note: p.clean(r.err || `退出码 ${r.code}`, 200) };
}
function detail(e) { return e instanceof Error ? e.message : String(e); }
function probeFailure(message, probe, phase) {
    return Object.assign(new Error(message), { installDetails: { ytdlp: probe, phase } });
}
export async function installYtdlp(t, p) {
    const label = t.win ? 'yt-dlp.exe' : 'yt-dlp';
    const installedLabel = t.win ? 'deps\\yt-dlp.exe' : 'deps/yt-dlp';
    if (p.exists(t.exe) && !t.force) {
        if (t.dry) {
            p.skip(installedLabel);
            return { status: 'skipped', note: 'dry-run：未执行安装复检' };
        }
        const v = p.verify(t.exe, ['--version']);
        if (v.ok) {
            p.skip(installedLabel);
            return { status: 'skipped', note: '已存在并通过 --version 复检', ytdlp: v };
        }
        p.step(`已有 ${t.exe} 无法通过 --version 复检（${v.note || v.rc}），重新下载`);
    }
    p.step(label);
    const asset = t.mac ? 'yt-dlp_macos' : label;
    const url = `${t.githubProxy}https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
    if (t.dry) {
        await p.download(url, t.exe, asset, 'ytdlp');
        return { status: 'skipped', note: 'dry-run：未执行安装复检' };
    }
    // Keep the existing target until the fetched candidate runs. Transfer keeps the
    // old target's .part/progress identity; the new executable has its real suffix.
    const stage = p.stage();
    let published = false, hadOld = false, keepStage = false;
    try {
        await p.download(url, t.exe, asset, 'ytdlp', stage.candidate);
        if (!t.win)
            p.chmod(stage.candidate, 0o755);
        const acquired = p.verify(stage.candidate, ['--version']);
        if (!acquired.ok) {
            p.error(`✗ yt-dlp 文件已获得但 --version 跑不起来（${acquired.note || acquired.rc}）；未替换 ${t.exe}`);
            throw probeFailure('yt-dlp 装上了但跑不起来（候选复检失败，未替换目标）', acquired, 'staged');
        }
        hadOld = p.exists(t.exe);
        if (hadOld)
            p.copy(t.exe, stage.backup);
        p.rename(stage.candidate, t.exe);
        published = true;
        const v = p.verify(t.exe, ['--version']);
        if (!v.ok) {
            p.error(`✗ yt-dlp 已放到 ${t.exe}，但 --version 跑不起来（${v.note || v.rc}）`);
            throw probeFailure('yt-dlp 装上了但跑不起来', v, 'published');
        }
        p.print(`    ✓ ${t.exe}`);
        return { status: 'ok', note: '已下载并通过 --version 复检', ytdlp: v };
    }
    catch (error) {
        if (published) {
            try {
                if (hadOld) {
                    p.rename(stage.backup, t.exe);
                    p.log('yt-dlp 最终复检失败，已恢复旧目标');
                }
                else {
                    p.remove(t.exe);
                    p.log('yt-dlp 最终复检失败，已清理本次目标');
                }
            }
            catch (restoreError) {
                keepStage = true;
                const message = `yt-dlp 安装失败：${detail(error)}；恢复失败（${detail(restoreError)}），保留恢复目录 ${stage.dir}`;
                p.warn(`    ! ${message}`);
                throw new Error(message);
            }
        }
        throw error;
    }
    finally {
        if (!keepStage) {
            try {
                p.removeStage(stage.dir);
            }
            catch (e) {
                const message = `清理 yt-dlp 临时物失败：${stage.dir}（${detail(e)}）`;
                p.warn(`    ! ${message}`);
                p.log(message);
            }
        }
    }
}
export function recordBinaryVersions(dry, ffmpeg, ytdlp, out, p) {
    if (dry) {
        p.print('    [dry-run] 记录 ffmpeg -version 首行 与 yt-dlp --version 到 deps/last-bin.json');
        return;
    }
    const snapshot = (v) => v.ok ? v.version || '<空>' : v.rc === null ? '<未获取>' : '<获取失败>';
    const rec = { ffmpeg: snapshot(p.verify(ffmpeg, ['-version'])), ytDlp: snapshot(p.verify(ytdlp, ['--version'])), at: p.now() };
    try {
        p.save(rec);
        p.print(`    ✓ 二进制版本记录 -> ${out}`);
    }
    catch (e) {
        p.print(`    ! 版本记录写不进 ${out}：${detail(e)}`);
    }
}
