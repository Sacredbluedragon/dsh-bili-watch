export function memberMap(entries) {
    const result = new Map();
    for (const entry of entries)
        for (const file of entry.members)
            result.set(file.name, file.bytes);
    return result;
}
export function memberTotals(members) {
    return { files: members.size, bytes: [...members.values()].reduce((total, size) => total + Number(size || 0), 0) };
}
export function scopedSummary(scope, owned, extra, kept, fp) {
    const kinds = {
        asr: [], frames: [], sources: [], foreign: extra.map(file => file.name),
    };
    for (const file of owned) {
        const names = kinds[file.kind];
        if (names)
            names.push(file.name);
        else
            kinds[file.kind] = [file.name];
    }
    const contents = kinds;
    if (kept.length) {
        contents.kept = kept.map(file => file.name);
        contents.keptDetails = kept;
    }
    return { name: scope.name, scope: scope.scope, fp, contents,
        files: owned.length, bytes: owned.reduce((total, file) => total + file.bytes, 0),
        members: owned.map(({ name, bytes }) => ({ name, bytes })) };
}
export const panelEntryToken = (entry) => `${entry?.name || ''}|${entry?.fp || ''}`;
function extrasInSelection(preview, entries) {
    if (preview.family === 'bv') {
        const allowed = new Set(entries.flatMap(entry => entry.contents?.foreign || []));
        return (preview.foreign || []).filter(file => allowed.has(file.name));
    }
    const prefixes = entries.map(entry => entry.name + '/');
    return (preview.foreign || []).filter(file => prefixes.some(prefix => file.name.startsWith(prefix)));
}
export function scopeSelection(preview, tokens, extraPick, sourcePick) {
    const selected = new Set(tokens);
    const entries = preview.entries.filter(entry => selected.has(panelEntryToken(entry)));
    const planned = memberMap(entries);
    const extras = extrasInSelection(preview, entries);
    const extraTokens = [];
    for (const file of extras) {
        if (!extraPick.includes(file.token))
            continue;
        planned.set(file.name, file.bytes);
        extraTokens.push(file.token);
    }
    const sources = new Set();
    const sourceTokens = [];
    const sourceReasons = new Map();
    for (const src of preview.sources || []) {
        const count = src.deps.length;
        if (!count) {
            sourceReasons.set(src.token, '没有可一同清理的依赖批次');
        }
        else if (src.deps.some(dep => dep.cause !== 'ok')) {
            sourceReasons.set(src.token, '有依赖批次无法纳入清理');
        }
        else if (!src.deps.every(dep => entries.some(entry => dep.name === entry.name || dep.name.startsWith(entry.name + '/')) &&
            !extras.some(file => file.name.startsWith(dep.name + '/') && !planned.has(file.name)))) {
            sourceReasons.set(src.token, `请先选齐 ${count} 个依赖批次及其中的额外文件`);
        }
        else {
            sources.add(src.token);
            sourceReasons.set(src.token, `依赖 ${count} 个批次`);
            if (!sourcePick.includes(src.token))
                continue;
            planned.set(src.name, src.bytes);
            sourceTokens.push(src.token);
        }
    }
    return { extras, extraTokens, sources, sourceTokens, sourceReasons, ...memberTotals(planned) };
}
