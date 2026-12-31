// Only --out has a shell-free quoted value grammar. Other option values and
// positional source/search/path spans retain their original parser rules.
import { HOST_COMMANDS } from './host-commands.mjs';
const quoteHint = '--out 路径不明确：有空格请用一对英文双引号包住完整目标，例如 --out "目录/文件 名.json" 或 --out="目录/文件 名.json"。';
export function readSlashOutputValue(input, start, firstEnd) {
    const initial = input.slice(start, firstEnd);
    if (input.charAt(start) === '"') {
        const close = input.indexOf('"', start + 1);
        if (close < 0 || (close + 1 < input.length && !/\s/.test(input.charAt(close + 1))))
            return { value: '', end: firstEnd, quoted: true, error: quoteHint };
        return { value: input.slice(start + 1, close), end: close + 1, quoted: true, error: '' };
    }
    if (initial.includes('"'))
        return { value: '', end: firstEnd, quoted: false, error: quoteHint };
    return { value: initial, end: firstEnd, quoted: false, error: '' };
}
const standaloneSource = (s) => /^(?:https?:\/\/\S+|BV[0-9A-Za-z]{10}|av\d+)$/i.test(s);
export function ambiguousBareOutput(command, input, words, outs, hasOutput = outs.length > 0) {
    const role = HOST_COMMANDS.find(c => c.slash && c.name === command)?.target;
    if (role !== 'source' && role !== 'source-and-count' && role !== 'path')
        return '';
    // With an explicit export, a standalone source followed by a competing
    // standalone source is not an ignorable title. In particular a BV-shaped
    // filename word must not override a later explicit P2 URL.
    if (hasOutput && role !== 'path' && words[0] && standaloneSource(words[0].text) && words.slice(1).some(w => standaloneSource(w.text)))
        return '输出目标或视频目标不明确：请用英文双引号包住完整 --out 路径，只指定一个视频链接（含所需分P）。';
    for (const out of outs) {
        const before = words.filter(w => w.end <= out.optionStart);
        const after = words.filter(w => w.start >= out.end);
        const first = after[0];
        // A subsequent option begins a fresh span; only adjacent positional
        // words could equally have been a continuation of this unquoted file.
        if (!first || !/^[\s]*$/.test(input.slice(out.end, first.start)))
            continue;
        if (before.length) {
            return quoteHint;
        }
        if (role === 'path') {
            if (after.length === 1)
                continue;
            const last = after.at(-1);
            const span = input.slice(first.start, last.end);
            if (/^"[^"]+"$/.test(span))
                continue;
            // Could be either the rest of --out, or a multiword input path.
            return quoteHint;
        }
        if (standaloneSource(first.text))
            continue;
        if (role === 'source' && first.text.startsWith('【') && after.filter(w => standaloneSource(w.text)).length === 1 && after.some(w => /^https?:\/\//i.test(w.text)))
            continue;
        return quoteHint;
    }
    return '';
}
