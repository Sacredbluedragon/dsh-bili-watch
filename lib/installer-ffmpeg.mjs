import { sanitizeLogLine } from './diag.mjs';
const message = (e) => e instanceof Error ? e.message : String(e);
const ffprobeCopyNote = (copyError, probeOk) => probeOk
    ? `可选组件 ffprobe 更新失败（未覆盖）：${copyError}；残留旧件仍可用`
    : `可选组件 ffprobe 复制失败：${copyError}`;
const probeValue = (p, optional) => ({ ...p, optional });
function reportOptional(p, v) {
    if (!v.ok) {
        const s = `可选组件 ffprobe 不可用（${v.note || '未找到'}）；Windows 上保留 ffmpeg`;
        p.warn(`    ! ${s}`);
        p.log(s);
    }
}
function finish(p, t, v, q) {
    p.print(`    ✓ ${t.exe}（${v.version || '（未打出横幅，但退出码为 0）'}）`);
    return { status: 'ok', note: '已下载并通过安装复检', ffmpeg: v, ffprobe: probeValue(q, t.win) };
}
function failVersion(t, p, which, v, phase) {
    const where = phase === 'published' ? '文件已放到' : '候选文件已放到';
    p.error(`✗ ${where} ${which === 'ffmpeg' ? t.exe : t.probe}，但 ${which} -version 跑不起来（rc=${v.rc}）`);
    p.error('这不是「没装上」：文件在，但系统不让它执行。' + (t.win ? '查杀软与组策略，确认 win64 架构。' : '查 mount 的 noexec、SELinux、架构是否对得上。'));
    throw Object.assign(new Error(`${which} 装上了但跑不起来（${phase === 'staged' ? '候选复检失败，未替换目标' : '最终复检失败'}）`), { installDetails: { [which]: { ...v, ...(which === 'ffprobe' ? { optional: t.win } : {}) }, phase } });
}
function cleanup(p, path, recursive = false) {
    try {
        p.remove(path, recursive);
    }
    catch (e) {
        const s = `清理 ffmpeg 临时物失败：${path}（${message(e)}）`;
        p.warn(`    ! ${s}`);
        p.log(s);
    }
}
function find(p, dir, name, depth = 0) {
    if (depth > 3)
        return '';
    let entries;
    try {
        entries = p.entries(dir);
    }
    catch {
        return '';
    }
    for (const e of entries)
        if (e.file && e.name === name)
            return p.join(dir, e.name);
    for (const e of entries)
        if (e.directory) {
            const r = find(p, p.join(dir, e.name), name, depth + 1);
            if (r)
                return r;
        }
    return '';
}
function publish(p, candidate, dest, backup, items) {
    const item = { dest, backup, hadOld: p.exists(dest), published: false };
    items.push(item);
    if (item.hadOld)
        p.copy(dest, backup);
    p.rename(candidate, dest);
    item.published = true;
    return item;
}
function restore(p, item) {
    if (!item.published)
        return;
    if (item.hadOld)
        p.rename(item.backup, item.dest);
    else
        p.remove(item.dest);
    item.published = false;
    p.log(`ffmpeg 安装复检失败，已${item.hadOld ? '恢复旧目标' : '清理本次目标'}：${item.dest}`);
}
function checkList(p, t, archive, tar) {
    const list = p.run(tar, [t.win ? '-tf' : '-tJf', archive]);
    if (list.code !== 0 || !list.out) {
        if (!t.win && /xz.*not found|Cannot exec|xz: /i.test(list.err)) {
            p.error('✗ 本机 tar 解不了 .tar.xz（缺 xz 解压器），不是下载的问题');
            p.error('  先装：sudo apt install xz-utils（Debian/Ubuntu） / sudo dnf install xz（Fedora）');
        }
        else {
            p.error(`✗ 下载到的不是有效的 ${t.win ? '.zip' : '.tar.xz'}（不是有效归档）。前 200 字节：`);
            try {
                p.error(sanitizeLogLine(p.preview(archive)));
            }
            catch { }
        }
        throw new Error('ffmpeg 未安装（归档校验失败）');
    }
    const rows = list.out.split(/\r?\n/).filter(Boolean);
    const names = t.win ? ['ffmpeg.exe'] : ['ffmpeg', 'ffprobe'];
    const missing = names.filter(n => !rows.some(r => r.split('/').at(-1) === n));
    if (missing.length) {
        p.error(`✗ 归档里没有 ${missing.join(' ')}（下到的可能不是官方静态包）。归档前 10 项：`);
        p.error(rows.slice(0, 10).join('\n'));
        throw new Error('ffmpeg 未安装（归档结构不对）');
    }
    if (rows.some(r => /^(?:[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(r)))
        throw new Error('ffmpeg 归档含越界路径');
}
export async function installFfmpeg(t, p) {
    const main = 'ffmpeg' + (t.win ? '.exe' : ''), companion = 'ffprobe' + (t.win ? '.exe' : '');
    const skipLabel = t.win ? 'deps\\ffmpeg.exe' : 'deps/ffmpeg';
    if (!t.force && p.exists(t.exe) && (t.win || p.exists(t.probe))) {
        if (t.dry) {
            p.print(`    [dry-run] 安装前检查 ${t.exe} -version，通过则跳过`);
            return { status: 'skipped', note: 'dry-run：未执行安装复检' };
        }
        const v = p.verify(t.exe, ['-version']), q = p.verify(t.probe, ['-version']);
        if (v.ok && (t.win || q.ok)) {
            if (t.win)
                reportOptional(p, q);
            p.skip(skipLabel);
            return { status: 'skipped', note: !p.exists(t.probe) && t.win ? 'ffmpeg 已存在并通过安装复检；可选组件 ffprobe 未找到' : '已存在并通过安装复检', ffmpeg: v, ffprobe: probeValue(q, t.win) };
        }
        p.step(`已有 ${t.exe} 无法通过复检（ffmpeg=${v.ok ? 'ok' : v.note}，ffprobe=${q.ok ? 'ok' : q.note}），重新安装`);
    }
    if (t.mac) {
        p.step('ffmpeg：macOS 请用系统包管理器安装');
        p.print('    brew install ffmpeg');
        p.print(`    装好后 look.mjs 会从 PATH 找到它（也可以自己放到 ${t.deps}/ffmpeg）。`);
        if (t.dry)
            return { status: 'guide', note: 'dry-run：macOS 仅提供指引' };
        throw Object.assign(new Error('macOS 未安装 ffmpeg：请自行执行 brew install ffmpeg（安装器只给指引，不视为成功）'), { installStatus: 'guide', installDetails: { ffmpeg: { ok: false, note: '未安装；macOS 仅提供指引' }, ffprobe: { ok: null, optional: true, note: '不适用' } } });
    }
    const arch = t.arch === 'x64' ? 'amd64' : t.arch === 'arm64' ? 'arm64' : '';
    if (!t.win && !arch) {
        p.error(`✗ 静态包只提供 amd64 / arm64，本机是 ${t.arch}`);
        p.error('  请用系统包管理器装：Debian/Ubuntu: sudo apt install ffmpeg');
        throw new Error('ffmpeg 未安装（架构不在静态包覆盖范围）');
    }
    const url = t.win ? t.ghProxy + 'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip' : t.linuxUrl || `https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-${arch}-static.tar.xz`;
    const file = t.win ? 'ffmpeg.zip' : 'ffmpeg.tar.xz', label = t.win ? 'ffmpeg-master-latest-win64-gpl.zip' : 'ffmpeg 静态包';
    p.step(t.win ? 'ffmpeg（Windows 静态构建，BtbN GPL）' : `ffmpeg（静态包，约 40 MB）：${sanitizeLogLine(url)}`);
    if (t.dry) {
        await p.download(url, p.join(t.tempPrefix, file), label, 'ffmpeg');
        return { status: 'skipped', note: 'dry-run：未执行安装复检' };
    }
    const tmp = p.mkdirTemp(t.tempPrefix + '-'), archive = p.join(tmp, file), unpack = p.join(tmp, 'unpack');
    let stage = '', keepStage = false;
    const items = [];
    try {
        try {
            await p.download(url, archive, label, 'ffmpeg');
        }
        catch (e) {
            if (t.win) {
                p.warn('ffmpeg 下载失败。可选替代路径：');
                p.print(`  1) 把 ffmpeg.exe 和 ffprobe.exe 放进 ${t.deps} 后重跑`);
                p.print('  2) 已有 ffmpeg 时设环境变量 BILI_WATCH_FFMPEG = <ffmpeg.exe 路径>');
                p.print('  3) 换镜像重试：--mirror cn（走 gh-proxy）');
            }
            else {
                p.error(`✗ 下载 ffmpeg 失败：${sanitizeLogLine(url)}`);
                p.error('  离线/被墙可换源：BILI_WATCH_FFMPEG_URL=<镜像地址> node scripts/fetch-deps.mjs ffmpeg');
                p.error('  或直接用系统包管理器：sudo apt install ffmpeg（Debian/Ubuntu）');
            }
            throw new Error(`ffmpeg 未安装（下载失败）：${sanitizeLogLine(message(e))}`, { cause: e });
        }
        const tar = p.tarBin();
        checkList(p, t, archive, tar);
        p.mkdir(unpack);
        const x = await p.runLogged(tar, [t.win ? '-xf' : '-xJf', archive, '-C', unpack]);
        if (x.code !== 0)
            throw new Error(`解压 ${file} 失败：${x.err || x.outLog?.trim() || x.code}`);
        const found = find(p, unpack, main);
        if (!found)
            throw new Error(`解压后没找到 ${main}`);
        const probeSource = t.win ? find(p, unpack, companion) : p.join(p.dirname(found), companion);
        if (!t.win && !p.exists(probeSource))
            throw new Error('解压后没找到同目录 ffprobe');
        stage = p.mkdirTemp(p.join(t.deps, '.ffmpeg-stage-'));
        const next = p.join(stage, main), nextProbe = p.join(stage, companion);
        p.copy(found, next);
        if (!t.win)
            p.chmod(next, 0o755);
        const before = p.verify(next, ['-version']);
        if (!before.ok)
            failVersion(t, p, 'ffmpeg', before, 'staged');
        let probeError = '';
        if (probeSource) {
            try {
                p.copy(probeSource, nextProbe);
                if (!t.win)
                    p.chmod(nextProbe, 0o755);
                const v = p.verify(nextProbe, ['-version']);
                if (!v.ok) {
                    if (!t.win)
                        failVersion(t, p, 'ffprobe', v, 'staged');
                    throw new Error(v.note);
                }
            }
            catch (e) {
                if (!t.win)
                    throw e;
                probeError = message(e);
            }
        }
        publish(p, next, t.exe, p.join(stage, 'previous-' + main), items);
        const final = p.verify(t.exe, ['-version']);
        if (!final.ok)
            failVersion(t, p, 'ffmpeg', final, 'published');
        if (probeSource && !probeError) {
            try {
                const item = publish(p, nextProbe, t.probe, p.join(stage, 'previous-' + companion), items);
                const v = p.verify(t.probe, ['-version']);
                if (!v.ok) {
                    if (!t.win)
                        failVersion(t, p, 'ffprobe', v, 'published');
                    restore(p, item);
                    throw new Error(v.note);
                }
            }
            catch (e) {
                if (!t.win || items.some(i => i.dest === t.probe && i.published))
                    throw e;
                probeError = message(e);
            }
        }
        const q = p.verify(t.probe, ['-version']);
        if (!t.win && !q.ok)
            failVersion(t, p, 'ffprobe', q, 'published');
        if (t.win) {
            reportOptional(p, q);
            if (probeError) {
                const why = ffprobeCopyNote(probeError, q.ok);
                p.warn(`    ! ${why}`);
                p.log(why);
            }
        }
        return finish(p, t, final, q);
    }
    catch (e) {
        const errors = [];
        for (const i of items.reverse()) {
            try {
                restore(p, i);
            }
            catch (r) {
                errors.push(message(r));
            }
        }
        if (errors.length) {
            keepStage = true;
            throw new Error(`${message(e)}；恢复失败（${errors.join('；')}），保留恢复目录 ${stage}`);
        }
        throw e;
    }
    finally {
        if (stage && !keepStage)
            cleanup(p, stage, true);
        cleanup(p, tmp, true);
        p.partClear();
    }
}
