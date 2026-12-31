// 只接纳已选中作品的普通视频页；不负责找目标，不从正文/片段/短码猜页。
// URL/URLSearchParams 是 Node 的 WHATWG API；编译时只使用 DOM 的标准 URL 类型。
/// <reference lib="dom" />
export function linkedPage(selectedUrl, selectedId) {
    let url;
    // WHATWG URL 会吞掉部分空白、归一化反斜线和点段。歧义文本不能借此变成合法视频页。
    if (!/^https?:\/\/[^/?#\s\\]+\/video\/(?:BV[0-9A-Za-z]{10}|av\d+)\/?(?:[?#][^\s\\]*)?$/i.test(selectedUrl))
        return;
    try {
        url = new URL(selectedUrl);
    }
    catch {
        return;
    }
    if (url.username || url.password || url.port || !/(^|\.)bilibili\.com$/i.test(url.hostname))
        return;
    const path = /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/i.exec(url.pathname);
    if (!path || path[1].slice(2) !== selectedId.slice(2) || path[1].slice(0, 2).toLowerCase() !== selectedId.slice(0, 2).toLowerCase())
        return;
    const pp = url.searchParams.getAll('p');
    if (pp.length !== 1 || !/^[1-9]\d*$/.test(pp[0]))
        return;
    const n = Number(pp[0]);
    return Number.isSafeInteger(n) ? n : undefined;
}
// 显式参数（含 1）先于链接，显式值沿用 CLI 原有校验，不替无效值兜底。
export function selectedPage(explicit, linkHint) {
    return explicit !== undefined ? Number(explicit) : linkHint ?? 1;
}
