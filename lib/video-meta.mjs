export function videoMeta(bv, v) {
    return {
        bv,
        title: v.title,
        up: v.owner,
        dur: v.dur,
        p: v.p,
        pages: v.pages,
    };
}
