// 0.4.9 C219 / A6：拼图的格位索引写了却不说在哪。
// 抽成纯函数，判据能直接 import 真跑（真写盘 + existsSync），不必为了验证去真起 ffmpeg 拼图。
//
// 2026-12-14（1643 单）：修「索引覆盖图片」。
//   原实现 `String(out).replace(/\.jpg$/, '.manifest.json')` 只认小写 `.jpg`。
//   用户给 `--out x.png` / `x.JPG` / `x.jpeg` / `x.webp` / 无后缀时替换不生效，
//   返回的就是图片本身那个路径，于是 writeSheetManifest 把 JSON 写进刚生成好的图片，
//   图片被覆盖成几十字节 JSON，命令还照报成功（「拼图:」行已先打过，索引写失败又被空 catch 吞掉）。
//
// 修法（只修路径推导，不扩大格式支持）：
//   索引一律落在「图片同目录 + 图片主名 + .manifest.json」。
//   剥后缀只剥**一个**已知图片扩展名（.jpg/.jpeg/.png，大小写不敏感），其它原样当主名 ——
//   ffmpeg 按输出文件名后缀决定格式，主名之外多剥会改掉用户给的名字。
//
//   为什么不需要「推导结果等于图片路径就抛错」这道闸：构造上不可能重合。
//     · 后缀在 IMAGE_EXTS 内 → 剥掉后拼 `.manifest.json`，与原来的后缀不同，必不相等；
//     · 后缀不在表内（.webp/.bmp/无后缀/其它）→ 主名就是原串，拼上 `.manifest.json` 后必不相等。
//   写一段永远不触发的 throw 只是负担（判据也无法真验它），故不写。
//
// 保持现有索引命名，以便既有消费者继续识别产物；
// 在改动文件之前，按下列三层防护检查路径别名和索引归属。
//   ① ffmpeg 启动前预检（sheetOutAliasConflictOf）：out/mp 符号链接、out↔mp 硬链接、
//      out 或 mp 与第三文件硬链接（nlink>1）一律拒绝，图片/索引/别名目标字节都不动；
//   ② manifestConflictOf 补 mp 的符号链接与 nlink>1 检查（纯函数直接调 writeSheetManifest 也拦住）；
//   ③ 旧版无签名默认索引：默认落点已有无法确认归属的索引时，cmdSheet 在抽帧/ffmpeg 前整体拒绝
//      （不更新图也不覆盖索引），不猜旧插件索引与用户文件的归属。
//   命名为什么不改：默认拼图索引 `<BV>-p1-3x3.manifest.json` 已有消费者（lib/keys.mjs:80
//   的凭证表按这个形状认产物），改成带图片后缀会让旧产物认不出来。
//   但「同名不冲突」是假的，实测三种毁数据路径：
//     ① `--out x.png` 与 `--out x.jpg` 争同一个 `x.manifest.json`，后写的覆盖先写的；
//     ② 图与索引互为**硬链接**（`x.jpg` 与 `x.manifest.json` 同 inode）时，写索引等于
//        把图片内容改成 JSON，而「拼图:」那行早就打过了，命令报成功；
//     ③ 目标位置已有用户自己的陌生文件，照写不误。
//   三道保护都在写盘前做完，任一不过就抛错让调用方按「索引没写成」处理（图片不动）：
//     A. 物理别名：索引与图片 stat 的 dev+ino 相同 → 拒绝（写入会毁图片）；
//     B. 陌生已有文件：索引已存在且不是本插件写的（无 signature）→ 拒绝；
//     C. 同图复跑：索引已存在且 signature 相符 → 允许覆盖（这是我们自己的旧产物）。
/// <reference path="./artifact-node.d.ts" />
import { existsSync, lstatSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, basename, resolve } from 'node:path';
/** 会被剥掉的图片后缀（大小写不敏感）。不在表内的后缀原样留在主名里，不会造成覆盖。 */
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png'];
/**
 * 索引文件的归属签名。写进索引里，用来区分「我们自己上一次写的」与「用户自己的文件」。
 * 值要足够特别，避免撞上用户的业务 JSON。
 */
const SIGNATURE = 'bili-watch/sheet-manifest';
/**
 * 由图片落点推导索引落点。
 *
 * @param {string} out 成图路径
 * @returns {string} 索引路径，恒不等于 out
 */
export function manifestPathOf(out) {
    const s = String(out);
    const ext = extname(s);
    const base = IMAGE_EXTS.includes(ext.toLowerCase()) ? s.slice(0, s.length - ext.length) : s;
    return `${base}.manifest.json`;
}
/** 两个路径是不是同一个物理文件（硬链接 / 同一路径两种写法）。不存在时返回 false。 */
function samePhysicalFile(a, b) {
    try {
        const sa = statSync(a);
        const sb = statSync(b);
        return sa.dev === sb.dev && sa.ino === sb.ino;
    }
    catch {
        return false;
    }
}
/** 路径本身是不是符号链接 / junction（lstat 不跟随链接）。不存在或查不了返回 false。 */
function isSymlinkAt(p) {
    try {
        return lstatSync(p).isSymbolicLink();
    }
    catch {
        return false;
    }
}
/** 已有普通文件的硬链接数（同一个物理文件的路径数）；不存在 / 不是文件返回 0。 */
function hardlinkCount(p) {
    try {
        const st = statSync(p);
        return st.isFile() ? Number(st.nlink) || 0 : 0;
    }
    catch {
        return 0;
    }
}
/**
 * 1946 续修：**启动 ffmpeg 之前**的物理别名预检。
 *
 * 必须在成图写入之前调用——等 ffmpeg 写完再查就晚了：它原地写 to out，
 *   若 out 与索引（或任何别处文件）是同一个物理文件，哈希就已经变了。
 * 查三类：
 *   · out / mp 是符号链接：写入会穿过链接改到别处文件；
 *   · out 与 mp 是同一个物理文件（互为硬链接）：写索引会把图片改成 JSON；
 *   · out 或 mp 的硬链接数 > 1：写它等于连带改写另一个名字（第三文件）。
 * 返回冲突原因串；null = 可以启动 ffmpeg。不猜归属，只看物理事实。
 *
 * @param {string} out 成图路径
 * @param {string} [mp] 索引路径，缺省由 manifestPathOf(out) 推导
 * @returns {string|null}
 */
export function sheetOutAliasConflictOf(out, mp = manifestPathOf(out)) {
    if (isSymlinkAt(out)) {
        return `图片目标是符号链接：${out}；写入会穿过链接改到别处文件，已拒绝（未运行 ffmpeg）`;
    }
    if (isSymlinkAt(mp)) {
        return `索引位置是符号链接：${mp}；写索引会穿过链接改到别处文件，已拒绝（未运行 ffmpeg）`;
    }
    if (existsSync(out) && existsSync(mp) && samePhysicalFile(out, mp)) {
        return `索引位置与图片是同一个物理文件（硬链接或同一路径）：${mp}；写索引会毁掉图片，已拒绝（未运行 ffmpeg）`;
    }
    const outLinks = hardlinkCount(out);
    if (outLinks > 1) {
        return `图片目标与另一个文件是同一个物理文件（硬链接，链接数 ${outLinks}）：${out}；写入会连带改写那份文件，已拒绝（未运行 ffmpeg）`;
    }
    const mpLinks = hardlinkCount(mp);
    if (mpLinks > 1) {
        return `索引位置与另一个文件是同一个物理文件（硬链接，链接数 ${mpLinks}）：${mp}；写索引会把那份文件改成 JSON，已拒绝（未运行 ffmpeg）`;
    }
    return null;
}
/** 已有文件是不是我们自己写的索引（有 signature）。读不出 / 无签名 → 不是。 */
function readOurManifest(p) {
    try {
        const j = JSON.parse(readFileSync(p, 'utf8'));
        if (j && typeof j === 'object' && 'signature' in j && j.signature === SIGNATURE) {
            return { signature: SIGNATURE, out: 'out' in j ? j.out : undefined };
        }
        return null;
    }
    catch {
        return null;
    }
}
/** 规范化路径用于归属比较：同一张图换个写法（大小写、分隔符）不算另一张。 */
function normPath(p) {
    try {
        return resolve(String(p)).toLowerCase();
    }
    catch {
        return String(p).toLowerCase();
    }
}
/**
 * 写索引前的冲突检查。**必须返回原因字符串而不是静默放行**——
 * 调用方据此 warn，用户才知道为什么没索引。
 *
 * @param {string} out 成图路径
 * @param {string} mp 索引路径
 * @returns {string|null} 冲突原因；null = 可以写
 */
export function manifestConflictOf(out, mp) {
    // A. 物理别名：索引位置已经指向图片本身（硬链接 / junction / 同路径大小写差异）。
    //    这条最狠——writeFileSync 会把图片内容整个换成 JSON，而命令还报成功。
    if (existsSync(out) && existsSync(mp) && samePhysicalFile(out, mp)) {
        return `索引位置与图片是同一个物理文件（硬链接或同一路径）：${mp}；写索引会毁掉图片，已放弃写索引`;
    }
    if (isSymlinkAt(mp)) {
        return `索引位置是符号链接：${mp}；写索引会穿过链接改到别处文件，已放弃写索引`;
    }
    const mpLinks = hardlinkCount(mp);
    if (mpLinks > 1) {
        // 1946 续修：mp 与第三文件互为硬链接时，即使签名/out 对得上也不能写——
        //   writeFileSync 会穿过同一 inode 把第三文件一起改成 JSON（Sol 复核 reviewLinkedOwnedIndex 复现）。
        return `索引位置与另一个文件是同一个物理文件（硬链接，链接数 ${mpLinks}）：${mp}；写索引会把那份文件改成 JSON，已放弃写索引`;
    }
    if (!existsSync(mp))
        return null;
    // B. 陌生已有文件：目标位置有东西，但不是我们写的索引。
    //    不覆盖用户自己的文件是底线——哪怕它名字长得像索引。
    const prior = readOurManifest(mp);
    if (!prior) {
        // 说清占位的是什么——目录（常见：用户恰好建了个同名目录）和普通文件
        //   对用户来说是两种完全不同的排查动作，一句「已有别的文件」不够。
        let what = '别的文件';
        try {
            if (statSync(mp).isDirectory())
                what = '一个同名目录';
        }
        catch { }
        return `索引位置已被${what}占住，不是本插件写的索引，没有覆盖：${mp}；`
            + '要写索引请换个 --out 名字或先移走它';
    }
    // C. 同一索引被两张不同的图争用（x.png 与 x.jpg 都推导到 x.manifest.json）。
    //    归属看索引里记的 out：只有「同一张图」才允许安全更新。
    //    不同图 → 拒绝后来的那个，否则先写的索引被静默顶掉，按旧索引读字会读到别人的格位。
    if (prior.out && normPath(prior.out) !== normPath(out)) {
        return `索引位置已被另一张图占用：${mp}（属于 ${prior.out}）；`
            + `换一个 --out 名字（例如 ${basename(String(out))} 改成带区分度的名字）再试，或先移走那份索引`;
    }
    return null;
}
/**
 * 写索引。**调用方必须先确认成图已经成功落盘**，这里不再判断。
 *
 * 写之前先过 manifestConflictOf 的三道保护（物理别名 / 陌生已有文件），
 *   冲突就抛错，绝不覆盖；同图复跑（已有索引带我们的 signature）允许安全更新。
 *
 * @param {string} out 成图路径
 * @param {object} data 索引内容
 * @returns {string} 索引路径
 */
export function writeSheetManifest(out, data) {
    const p = manifestPathOf(out);
    const conflict = manifestConflictOf(out, p);
    if (conflict)
        throw new Error(conflict);
    writeFileSync(p, JSON.stringify({ ...data, out: String(out), signature: SIGNATURE }, null, 2) + '\n', 'utf8');
    return p;
}
export function manifestLine(p) {
    return `格位索引: ${p}`;
}
