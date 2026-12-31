import { makeDeleteResult } from './delete-protocol.mjs';
const detail = (e, k) => e && typeof e === 'object' && k in e ? String(e[k] || '') : '';
const reason = (e) => detail(e, 'message') || String(e);
function fileFact(io, path, what) {
    try {
        const st = io.lstat(path);
        if (st.isFile() || st.isSymbolicLink())
            return { kind: 'file', why: '' };
        return { kind: 'protected', why: what === 'yt-dlp' ? 'yt-dlp 路径不是可删除的普通文件或链接（目录保留未动）' : st.isDirectory() ? '凭证路径是目录，保留未动（不递归删）' : '凭证路径不是普通文件或链接，保留未动' };
    }
    catch (e) {
        const code = detail(e, 'code');
        return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'absent', why: '本来就不存在' } : { kind: 'error', why: io.safe('无法检查' + what + '位置（' + (code || detail(e, 'name') || 'UNKNOWN') + '）') };
    }
}
function loc(spot, state, why = '') { return { ...spot, state, existedBefore: state !== 'absent', why }; }
function rem({ id, label, path, managed, why }) { return { id, label, path, managed, why }; }
function removeFile(io, path, spot, what) {
    const seen = fileFact(io, path, what);
    if (seen.kind === 'absent')
        return loc(spot, 'absent');
    if (seen.kind === 'protected')
        return loc(spot, 'kept', seen.why);
    if (seen.kind === 'error')
        return loc(spot, 'failed', seen.why);
    try {
        io.unlink(path);
    }
    catch (e) {
        return loc(spot, 'failed', io.safe(reason(e)));
    }
    const after = fileFact(io, path, what);
    return after.kind === 'absent' ? loc(spot, 'deleted') : loc(spot, 'failed', after.kind === 'error' ? after.why : '删除后文件仍然存在');
}
export function credentialSpots(paths) {
    return [{ id: 'shared', label: '共享位置', managed: true, path: paths.shared }, { id: 'legacy', label: '旧依赖目录位置', managed: true, path: paths.legacy }];
}
export function deleteCredentials(io, paths) {
    const locations = credentialSpots(paths).map(s => removeFile(io, s.path, { ...s, path: io.mask(s.path) }, '凭证'));
    const remaining = locations.filter(l => l.state === 'failed' || l.state === 'kept').map(rem);
    const changed = locations.some(l => l.state === 'deleted');
    const status = remaining.length ? (changed ? 'partial' : 'failed') : (changed ? 'deleted' : 'skipped');
    const why = status === 'partial' ? '部分位置未能删除' : status === 'failed' ? remaining[0]?.why || '删除失败' : status === 'skipped' ? '两处凭证均不存在，没有可清除的残留' : '';
    return makeDeleteResult('credential', status, why, locations, remaining);
}
function deleteYtdlp(io) {
    const path = io.ytdlp(), l = removeFile(io, path, { id: 'ytdlp-bin', label: '插件依赖目录里的 yt-dlp', managed: true, path: io.mask(path) }, 'yt-dlp');
    const status = l.state === 'deleted' ? 'deleted' : l.state === 'failed' ? 'failed' : 'skipped';
    return makeDeleteResult('ytdlp', status, l.state === 'absent' ? '本来就不存在' : l.why, [l], l.state === 'failed' ? [rem(l)] : []);
}
function modelView(io) {
    const { homes, installHome } = io.model(), seen = io.inspectModel(installHome);
    const other = io.otherModels(homes, installHome).map(c => ({ id: 'other-home', label: '其它候选模型位置', managed: false, path: io.mask(c.path), why: '不在受管安装目录内，本次不删除' }));
    return { home: installHome, seen, other };
}
function attachKept(r, list, io) {
    const kept = list.slice(0, 20).map(k => ({ id: 'kept-entry', label: k.kind === 'dir' ? '受管目录内保留未动的目录' : '受管目录内保留未动的条目', managed: false, path: io.mask(k.path), why: '不属于受管模型仓库（混放/容器/锁残留），保留未动' }));
    if (list.length > 20)
        kept.push({ id: 'kept-more', label: '另外 ' + (list.length - 20) + ' 项保留未动', managed: false, path: '', why: '仅列前 20 项' });
    if (kept.length)
        r.kept = kept;
    return r;
}
function deleteModel(io) {
    const { home, seen, other } = modelView(io);
    const spot = { id: 'model-home', label: '受管模型仓库', managed: true, path: io.mask(seen.path) };
    if (seen.state !== 'managed') {
        const absent = seen.state === 'absent';
        const why = absent ? '受管模型仓库本来就不存在' + (other.length ? '，但其它候选位置仍有模型文件' : '') : io.safe('受管模型仓库未删除：' + (seen.why || seen.state));
        let kept = [];
        try {
            kept = io.kept(home);
        }
        catch { }
        return attachKept(makeDeleteResult('model', 'skipped', why, [loc(spot, absent ? 'absent' : 'kept', absent ? '' : io.safe(seen.why))], other), kept, io);
    }
    try {
        const result = io.removeModel(home);
        if (!result.removed) {
            const protect = result.state === 'protected' || result.state === 'not-dir', raw = result.why || '受管模型仓库未能删除', why = io.safe('受管模型仓库未删除：' + raw);
            return attachKept(makeDeleteResult('model', protect ? 'skipped' : 'failed', why, [loc(spot, protect ? 'kept' : 'failed', protect ? io.safe(raw) : why)], protect ? other : [{ ...spot, why: io.safe(raw) }, ...other]), result.kept, io);
        }
        const why = (result.completeBefore === false ? '受管模型仓库已删除（原本不完整）' : other.length ? '受管模型仓库已删除' : '') + (other.length ? '，但其它候选位置仍有模型文件' : '');
        return attachKept(makeDeleteResult('model', other.length ? 'partial' : 'deleted', why, [loc(spot, 'deleted')], other), result.kept, io);
    }
    catch (e) {
        const why = io.safe(reason(e));
        return makeDeleteResult('model', 'failed', why, [loc(spot, 'failed', why)], [{ ...spot, why }, ...other]);
    }
}
function deleteCuda(io) {
    const spot = { id: 'nvidia-libs', label: 'ASR 环境中的 GPU 运行库', managed: true, path: '' };
    const before = io.cuda();
    if (!before.python || before.bytes <= 0)
        return makeDeleteResult('cuda', 'skipped', before.why, [loc(spot, 'absent')]);
    let error = '';
    try {
        io.uninstall(before.python, ['-m', 'pip', 'uninstall', '-y', 'nvidia-cublas-cu12', 'nvidia-cudnn-cu12', 'nvidia-cuda-nvrtc-cu12']);
    }
    catch (e) {
        error = io.safe(detail(e, 'stderr') || reason(e)) || '卸载失败';
    }
    finally {
        try {
            io.resetGpu();
        }
        catch { }
    }
    const after = io.cuda();
    if (error || after.bytes > 0 || after.python !== before.python) {
        const why = error || (after.python !== before.python ? '删除后无法确认原受管 ASR 环境' : 'pip 卸载已返回，但 site-packages 下仍有 nvidia 运行库残留');
        return makeDeleteResult('cuda', 'failed', why, [loc(spot, 'failed', why)], after.bytes > 0 || after.python !== before.python ? [{ ...spot, why }] : []);
    }
    return makeDeleteResult('cuda', 'deleted', '', [loc(spot, 'deleted')]);
}
export function performDelete(io, id) {
    switch (id) {
        case 'ytdlp': return deleteYtdlp(io);
        case 'credential': return deleteCredentials(io, io.credentials());
        case 'model': return deleteModel(io);
        case 'cuda': return deleteCuda(io);
    }
}
export function deleteResidue(io, row, cred) {
    switch (row.id) {
        case 'ytdlp': {
            const f = fileFact(io, io.ytdlp(), 'yt-dlp');
            return { present: f.kind === 'file', absentWhy: f.why };
        }
        case 'model': {
            const { seen, other } = modelView(io);
            return { present: seen.state === 'managed', absentWhy: seen.state === 'managed' ? '' : seen.state === 'absent' ? (other.length ? '受管模型仓库不存在；另一候选位置仍有模型（不在本面板删除范围）：' + other.map(c => c.path).join('；') : '受管模型仓库本来就不存在') : '受管模型仓库未删除：' + seen.why };
        }
        case 'cuda': {
            const c = io.cuda();
            return { present: !!c.python && c.bytes > 0, absentWhy: c.why };
        }
        case 'credential': return { present: cred.present, absentWhy: '两处凭证均不存在，没有可清除的残留' };
        default: return { present: false, absentWhy: row.removableWhy || '不在插件目录内，不能从这里删' };
    }
}
