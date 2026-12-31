import { linkedPage } from './video-page.mjs';
import { HOST_COMMANDS } from './host-commands.mjs';
const bvPattern = /BV[0-9A-Za-z]{10}/i;
const exactBv = /^BV[0-9A-Za-z]{10}$/i;
const badPage = '这不是视频页：请贴 https://www.bilibili.com/video/BVxxx 这样的视频链接，或直接给 BV 号。';
function stripTailPunct(url) { return url.replace(/[。，、；：！？）】》”’"']+$/u, ''); }
// Select a single target before interpreting its path. No recursion on unrecognized URLs.
// First URL in a share wins over a BV mentioned only in its title. Only the selected page may supply p.
export function sourceInput(raw) {
    const s = raw.trim();
    if (!s)
        return { type: 'empty' };
    if (exactBv.test(s))
        return { type: 'bilibili', bv: s };
    const id = /^av(\d+)$/i.exec(s)?.[1];
    if (id)
        return { type: 'aid', aid: id, failure: `av 号 ${s} 转换失败。请贴完整链接 https://www.bilibili.com/video/av${id}，或直接给 BV 号。` };
    const url = stripTailPunct(/https?:\/\/\S+/i.exec(s)?.[0] ?? '');
    if (!url) {
        const bv = bvPattern.exec(s)?.[0];
        if (bv)
            return { type: 'bilibili', bv };
        return { type: 'error', message: `无法识别输入：${s}。请贴 B 站 BV 号/链接，或任意 http(s) 视频 URL。` };
    }
    const short = /^https?:\/\/b23\.tv\/([A-Za-z0-9]*)/i.exec(url);
    if (short)
        return { type: 'short', code: short[1] ?? '' };
    const parts = /^https?:\/\/([^/?#]+)(\/[^?#]*)?(?:[?#].*)?$/i.exec(url);
    if (!parts) {
        return { type: 'error', message: `无法识别输入：${s}。请贴 B 站 BV 号/链接，或任意 http(s) 视频 URL。` };
    }
    const host = parts[1].toLowerCase(), path = parts[2] || '/';
    if (/^media\.bilibili\.com/.test(host) || /\/bangumi\//i.test(path) || /\/play\/ep\d+/i.test(path)) {
        return { type: 'error', message: '这是番剧/影视（bangumi/ep）链接：本工具只看普通 UP 投稿视频，暂不支持番剧。请贴 UP 投稿视频的 BV 号或 /video/BV 链接。' };
    }
    if (/^space\.bilibili\.com/.test(host)) {
        return { type: 'error', message: '这不是视频页（UP 空间）：请进具体视频后复制地址，或直接贴视频的 BV 号。' };
    }
    if (/^live\.bilibili\.com/.test(host)) {
        return { type: 'error', message: '这不是视频页（直播间）：本工具只看已发布的普通视频，不看直播。' };
    }
    if (/^search\.bilibili\.com/.test(host) || /^\/search/i.test(path)) {
        return { type: 'error', message: '这不是视频页（搜索结果页）：请挑中具体视频后复制地址，或直接贴视频的 BV 号。' };
    }
    if (/(\.|^)bilibili\.com$/.test(host)) {
        const bv = /\/video\/(BV[0-9A-Za-z]{10})/i.exec(path)?.[1];
        if (bv)
            return { type: 'bilibili', bv, pageHint: linkedPage(url, bv) };
        const aid = /\/video\/av(\d+)/i.exec(path)?.[1];
        return aid ? { type: 'aid', aid, pageHint: linkedPage(url, 'av' + aid), failure: badPage } : { type: 'error', message: badPage };
    }
    const embed = /[?&]bvid=([^&#]+)/.exec(url)?.[1];
    if (embed && exactBv.test(embed))
        return { type: 'bilibili', bv: embed };
    if (bvPattern.test(url)) {
        return { type: 'error', message: '这不是视频页：链接里虽然像有 BV 号，但它出现在别的网站地址里，不是 B 站视频。请贴 https://www.bilibili.com/video/BVxxx 或单独的 BV 号。' };
    }
    return { type: 'generic', url };
}
// Keyword/path never become a source, even if they look like a URL. In particular,
// do not resolve surprising extras on a maintenance command before (or instead of) refusing it.
export function cliTarget(cmd, raw) {
    const role = HOST_COMMANDS.find(c => c.name === cmd)?.target;
    const input = raw ?? '';
    if (role === 'source' || role === 'source-and-count') {
        const source = sourceInput(input);
        return { source, route: source.type === 'aid' || source.type === 'short' ? 'bilibili' : source.type, missingTarget: source.type === 'empty' };
    }
    if ((role === 'none' || cmd === 'doctor') && cmd !== 'hot' && input) {
        return { source: { type: 'error', message: /^https?:|^av\d+$|BV[0-9A-Za-z]{10}/i.test(input)
                    ? `${cmd} 不接受视频目标：${input}。请移除多余的位置参数。` : `无法识别输入：${input}。请贴 B 站 BV 号/链接，或任意 http(s) 视频 URL。` }, route: 'none', missingTarget: false };
    }
    return { source: { type: 'empty' }, route: 'none', missingTarget: role === 'keyword' && !input.trim() };
}
function object(x) { return x !== null && typeof x === 'object'; }
async function aidToBvid(aid, io) {
    try {
        const j = await io.aidView(aid);
        const bv = object(j) && object(j.data) ? j.data.bvid : null;
        return typeof bv === 'string' && /^BV[0-9A-Za-z]{10}$/.test(bv) ? bv : null;
    }
    catch {
        return null;
    }
}
function shortTarget(raw) {
    const text = raw.trim();
    if (exactBv.test(text) || /^av\d+$/i.test(text)) {
        const parsed = sourceInput(text);
        return parsed.type === 'aid' || parsed.type === 'bilibili' ? parsed : null;
    }
    const url = text.startsWith('//') ? 'https:' + text : text;
    if (!/^https?:\/\/(?:[a-z0-9-]+\.)*bilibili\.com\/video\/(?:BV[0-9A-Za-z]{10}|av\d+)\/?(?:[?#][^\s\\<>"']*)?$/i.test(url))
        return null;
    const parsed = sourceInput(url);
    return parsed.type === 'aid' || parsed.type === 'bilibili' ? parsed : null;
}
// Read a whole target or the URL explicitly designated as this document's identity.
// Do not scan links, recommendation cards, script data or arbitrary prose for a BV.
function declaredTargets(body) {
    const whole = shortTarget(body);
    if (whole)
        return [whole];
    const raw = body.trim().replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim();
    const head = /^(?:<!doctype\s+html\s*>\s*)?(?:<html\b[^>]*>\s*)?<head\b[^>]*>([\s\S]*?)<\/head\s*>/i.exec(raw)?.[1];
    if (head === undefined)
        return [];
    const found = [];
    const safe = head.replace(/<(script|style|title|textarea|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
    for (const tag of safe.match(/<(?:[^'"<>]|"[^"]*"|'[^']*')+>/g) ?? []) {
        const start = /^<(link|meta)\s+/i.exec(tag);
        if (!start)
            continue;
        const a = Object.create(null);
        for (const m of tag.slice(start[0].length).matchAll(/([^\s=\/>'"]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)) {
            const key = m[1].toLowerCase();
            if (key in a) {
                a[key] = '';
                continue;
            }
            a[key] = m[2] ?? m[3] ?? m[4] ?? '';
        }
        const link = start[1].toLowerCase() === 'link';
        if (link ? a.rel?.toLowerCase().split(/\s+/).includes('canonical') : a.property?.toLowerCase() === 'og:url')
            found.push(shortTarget((link ? a.href : a.content)?.replace(/&amp;/gi, '&') ?? ''));
    }
    return found;
}
async function expandB23(code, io) {
    if (!code)
        return { error: 'unknown' };
    let ips;
    try {
        ips = (await io.addresses()).filter(ip => /^\d+\.\d+\.\d+\.\d+$/.test(ip) && !/^31\.13\./.test(ip)).slice(0, 3);
    }
    catch {
        ips = [];
    }
    if (!ips.length)
        return { error: 'dns' };
    let netErr = false;
    for (const ip of ips) {
        let hop;
        try {
            hop = await io.readShort(code, ip);
        }
        catch {
            netErr = true;
            continue;
        }
        const { location, body } = hop;
        const declared = declaredTargets(body);
        const targets = location ? [shortTarget(location), ...declared] : declared;
        if (targets.length) {
            // Malformed redirect or contradictory authoritative metadata: never salvage a title/recommendation.
            if (targets.some(t => !t))
                return { error: 'unknown' };
            let chosen, pageHint;
            const aids = new Map();
            for (const target of targets) {
                if (!target)
                    return { error: 'unknown' };
                if (target.type === 'aid' && !aids.has(target.aid))
                    aids.set(target.aid, await aidToBvid(target.aid, io));
                const id = target.type === 'aid' ? aids.get(target.aid) : target.bv;
                if (!id || (chosen !== undefined && chosen !== id) ||
                    (pageHint !== undefined && target.pageHint !== undefined && pageHint !== target.pageHint))
                    return { error: 'unknown' };
                chosen = id;
                pageHint ??= target.pageHint;
            }
            if (chosen)
                return { bv: chosen, pageHint };
        }
        try {
            const j = JSON.parse(body);
            if (object(j) && typeof j.code === 'number' && j.code !== 0)
                return { error: 'not-found', code: j.code };
        }
        catch { /* non-JSON: try the next eligible address */ }
    }
    return { error: netErr ? 'network' : 'unknown' };
}
export async function resolveSource(source, io) {
    if (source.type === 'aid') {
        const bv = await aidToBvid(source.aid, io);
        return bv ? { type: 'bilibili', bv, pageHint: source.pageHint } : { type: 'error', message: source.failure };
    }
    if (source.type !== 'short')
        return source;
    const r = await expandB23(source.code, io);
    if ('bv' in r)
        return { type: 'bilibili', bv: r.bv, pageHint: r.pageHint };
    const why = r.error;
    const msg = why === 'not-found'
        ? `b23.tv 短链展开失败：这个短码不存在（b23.tv 返回 code=${r.code}，不是跳转）。先确认链接有没有复制完整；也可以贴浏览器地址栏里的完整链接或 BV 号。`
        : why === 'dns'
            ? 'b23.tv 短链展开失败：本机与公共 DNS 都没解析出 b23.tv 的地址（内网 DNS 会把它答成 31.13.x.x 这类错误地址）。请贴完整链接或 BV 号。'
            : why === 'network'
                ? 'b23.tv 短链展开失败：域名解析到了，但连接超时或被拦。请稍后重试，或直接贴完整链接 / BV 号。'
                : 'b23.tv 短链展开失败：没拿到跳转，原因不明。请贴完整链接或 BV 号。';
    return { type: 'error', message: msg };
}
