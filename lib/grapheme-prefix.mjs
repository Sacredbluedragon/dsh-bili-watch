const bvTextKey = /^BV[A-Za-z0-9]{10}$/;
export const isBvTextKey = (key) => bvTextKey.test(key);
let segmenter;
// Keep the limit in code points; segment the original, not a clipped prefix.
export function graphemePrefix(s, limit) {
    if (limit <= 0 || !s)
        return '';
    let end = 0;
    for (const { segment, index } of (segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })).segment(s)) {
        for (const _ of segment)
            if (--limit < 0)
                return s.slice(0, end);
        end = index + segment.length;
        if (limit === 0)
            break;
    }
    return s.slice(0, end);
}
