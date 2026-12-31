/// <reference path="./text-delivery-node.d.ts" />
// 0.4.9 C231 / A3 默认输出目录（最小版）。
//
// 只做「配置项 + sheet/ocr/substrip 三条命令的默认目录 + --out 仍可覆盖」。
// 面板设置页保持原样。不动删除面、不动 lib/cache-own.mjs、不改 --out 黑名单。
//
// 兼容口径（1712 批次C 更新）：**纯函数不传 unitDir 时，返回的路径与改动前逐字节相同**；
//   CLI 层（artifactOut）传入 unitDir 后，未配置的默认落点从 <cache>/sheets 挪到 <BV单元>/sheets。
//   显式 --out / BILI_WATCH_OUT / defaultOut 三条优先级完全不变。
//   纯函数层保持老公式，是为了让 API 层单测（C231 交叉核）不跟 CLI 层的有意破坏一起翻。
//
// 优先级：CLI --out > 环境变量 BILI_WATCH_OUT > deps-config.json 的 defaultOut > unitDir||cacheDir 的 sheets。
// 纯函数：不读盘、不建目录、不 import 任何状态模块；调用方负责 mkdir 与 checkOutDir 黑名单。
import { extname, join, resolve, sep as sep0 } from 'node:path';
import { isWin } from './platform.mjs';
import process from 'node:process';
// C07（2026-12-20）：命令名单与 out 产物类型改由 lib/output-contract.mjs 唯一派生，
//   本模块只保留路径算法（默认落点/尾分隔符/图片后缀提示）。
import { pictureOutCommands, singleFileOutCommands } from './output-contract.mjs';
export const DEFAULT_OUT_KEY = 'defaultOut';
/** 返回配置里的默认输出目录（绝对路径），没配 / 空白 → 空串。 */
export function defaultOutValue(cfg = {}, env = process.env) {
    // 空串/纯空白的环境变量不能压掉有效配置。
    //   原来写 `env?.BILI_WATCH_OUT ?? cfg?.[DEFAULT_OUT_KEY]`——空串不是 null/undefined，
    //   `??` 不回落，于是 `set BILI_WATCH_OUT=` 之后配好的 defaultOut 被静默压掉，
    //   产物落回 BV 缓存单元（可被 clean 连带删除），全程无提示。
    //   改成逐级取「第一个非空白字符串」：有效 --out > 非空白 env > 非空白 cfg > 原默认位置（空串）。
    //   三处消费者（pictureOutPath / textOutPath / hasExternalOut）都只经这一个函数取值，
    //   所以图片落点、文本落点与导出边界判断天然同一口径，不各写一份。
    for (const raw of [env?.BILI_WATCH_OUT, cfg?.[DEFAULT_OUT_KEY]]) {
        if (typeof raw === 'string' && raw.trim())
            return resolve(raw.trim());
    }
    return '';
}
/**
 * 成图类产物（sheet / substrip 的 jpg）的完整落点。
 * @param {{cfg?:object, env?:object, cacheDir:string, unitDir?:string, filename:string, explicitOut?:string}} o
 * @returns {string} 绝对或相对路径；未配置且未传 --out 时 = join(unitDir||cacheDir,'sheets',filename)
 */
export function pictureOutPath({ cfg = {}, env = process.env, cacheDir = '', unitDir = '', filename = '', explicitOut = '' } = {}) {
    const explicit = typeof explicitOut === 'string' ? explicitOut.trim() : '';
    if (explicit)
        return resolve(explicit);
    const dir = defaultOutValue(cfg, env);
    // 1712 批次C：unitDir 由 CLI 的 artifactOut 传 BV 单元目录；不传时逐字节等同老公式。
    const base = unitDir || cacheDir;
    return dir ? join(dir, filename) : join(base, 'sheets', filename);
}
/** 文本类产物（ocr 的识别结果）的落点；未配置且未传 --out 时返回空串，让 printText 走原路径。 */
export function textOutPath({ cfg = {}, env = process.env, filename = '', explicitOut = '' } = {}) {
    const explicit = typeof explicitOut === 'string' ? explicitOut.trim() : '';
    if (explicit)
        return resolve(explicit);
    const dir = defaultOutValue(cfg, env);
    return dir ? join(dir, filename) : '';
}
/**
 * 判断落点是否为「用户点名的外部导出」（--out / env / cfg），而非工具自己的工作单元产物。
 * 与优先级链同源：只有走 explicit 或 defaultOutValue 分支才算导出；都没配时产物落 <BV单元>/sheets
 * 或 printText 原路径（在缓存内），那是工作单元，导出边界闸不该拦它。
 */
export function hasExternalOut({ cfg = {}, env = process.env, explicitOut = '' } = {}) {
    const explicit = typeof explicitOut === 'string' ? explicitOut.trim() : '';
    return !!(explicit || defaultOutValue(cfg, env));
}
/**
 * 「单文件产物」命令：--out 指的是**文件路径**，不是目录。
 * frames 不在此列 —— 它的 --out 是输出目录（grabFrames 的 outDir）。
 * C07：名单从 lib/output-contract.mjs 的规则表派生（原手写名单已删），
 *   现在同时包含数据文件命令（sub/comments/danmaku/text/local/通用 asr）。
 */
export const SINGLE_FILE_OUT_COMMANDS = Object.freeze(singleFileOutCommands());
/**
 * 产物**必须是图片**的命令（1643/1946）。
 *
 * 与 SINGLE_FILE_OUT_COMMANDS 不是一回事：ocr 的 --out 是**文本**产物（textArtifactOut），
 *   `.json` / `.md` / `.txt` 都是合法落点，绝不能套图片后缀白名单。
 * 只有真正把 ffmpeg 拼出来的图写到 --out 的命令才在这里。
 */
export const PICTURE_OUT_COMMANDS = Object.freeze(pictureOutCommands());
/**
 * sheet / substrip 的 --out 允许的图片后缀（大小写不敏感）。
 *
 * 为什么要有白名单而不是「交给 ffmpeg 自己判」：实测 `--out x.mp4` 会成功产出一帧 h264，
 *   命令报成功——拼图命令产出视频，语义是错的，而且用户拿到的不是他要的图。
 *   `--out x.zzz` / 无后缀则是 ffmpeg 自己失败，但**失败回执会写进 --out**，
 *   把用户原有的文件毁掉（1946 实测 rejectedPreserved=false）。
 *   两条路都只有「启动 ffmpeg 之前就拒绝」能挡住，事后补救都不行。
 *
 * 只列实测真能出图的格式（本机 ffmpeg 逐个验过 codec 可解码）：
 *   .jpg / .jpeg（mjpeg）、.png、.webp、.bmp。
 *   不列 .gif / .tif 等未实测的——白名单等于承诺，没验过的不往里加。
 */
export const PICTURE_OUT_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];
/** 可用后缀的展示串（拒绝文案用，与 PICTURE_OUT_EXTS 同源）。 */
export const PICTURE_OUT_EXTS_TEXT = PICTURE_OUT_EXTS.join(' / ');
/**
 * 拼图类命令的 --out 后缀闸：后缀不在 PICTURE_OUT_EXTS 里就返回一句可读拒绝原因。
 *
 * 位置必须在**启动 ffmpeg 之前**：一旦让它跑起来，`x.zzz` 这种会先被 ffmpeg 截断/创建，
 *   再失败，事后无论怎么写回执都已经动了用户的文件。
 *
 * 判据：
 *   · 没给 --out → 放行（走默认落点，文件名是我们自己拼的 .jpg）；
 *   · 非拼图命令（ocr/sub/...）→ 放行（它们的产物不是图片）；
 *   · 后缀在表内（大小写不敏感）→ 放行；
 *   · 无后缀 / 后缀不在表内 → 拒绝。
 *
 * 纯函数：不读盘，只看字符串。
 *
 * @param {string} cmd 命令名
 * @param {string} explicitOut 用户给的 --out 原值
 * @returns {string|null} 拒绝原因
 */
export function pictureOutExtHint(cmd, explicitOut = '') {
    const raw = typeof explicitOut === 'string' ? explicitOut.trim() : '';
    if (!raw)
        return null;
    if (!PICTURE_OUT_COMMANDS.includes(cmd))
        return null;
    const ext = extname(raw).toLowerCase();
    if (ext && PICTURE_OUT_EXTS.includes(ext))
        return null;
    const shown = ext ? `\`${ext}\`` : '没有后缀';
    const why = ext
        ? (ext === '.mp4' || ext === '.mkv' || ext === '.avi' || ext === '.webm' || ext === '.mov'
            ? `${cmd} 是拼图命令，产物是图片，不是视频`
            : `${cmd} 是拼图命令，产物必须是图片`)
        : `${cmd} 是拼图命令，产物必须是图片，需要带后缀`;
    return `${why}：--out ${raw} ${shown}。可用后缀：${PICTURE_OUT_EXTS_TEXT}；`
        + '想让它落到默认位置就去掉 --out。';
}
/**
 * 路径是否以「本平台的分隔符」结尾。
 *
 * 为什么不能一律 `/` 和 `\` 都算：POSIX 上反斜杠是**合法的文件名字符**，
 * `--out out\` 在 Linux/macOS 上指的是一个名叫 `out\` 的普通文件，不是目录。
 * 把它当目录拒绝，等于凭空禁掉一个合法文件名。
 * Windows 两种都认（Win32 层 `\` 与 `/` 等价）。
 *
 * sep 可注入，供跨平台测试在不改本机行为的前提下验两种口径。
 * @param {string} p
 * @param {string} [sep] 默认按当前平台
 */
export function hasTailSeparator(p, sep = sep0) {
    const s = String(p || '');
    if (!s)
        return false;
    const own = s.endsWith(sep);
    if (isWin() && sep === sep0) {
        // Windows：两种分隔符都算（但只在本机真是 Windows、且没注入别的 sep 时才放宽）
        return own || s.endsWith('/') || s.endsWith('\\');
    }
    return own;
}
/**
 * 单文件产物命令的 --out 给了「目录形态」时，尽早返回一句可读提示；否则返回 null。
 *
 * 为什么要在跑起来之前拦：这类命令的 --out 会一路走到 ffmpeg 的 `-frames:v 1 <out>`，
 * 而 ffmpeg 对已存在目录报的是
 *   `Unable to choose an output format for '<dir>'` / `Error opening output files: Invalid argument`
 * —— 既没说清是 --out 用错了，也已经白白下载 + 抽帧跑完一遍。不存在的目录带尾分隔符时更糟：
 * `resolve()` 把尾斜杠吃掉，产物落到一个**名字像目录**的普通文件上。
 *
 * 判据：
 *   · 已存在的目录 → 提示（相对路径已由调用方按 cwd 解析）；
 *   · 未存在但带尾分隔符 `/` `\` → 提示（那是「我要写进这个目录」的写法）；
 *   · 未存在且无尾分隔符 → 合法无扩展名文件，照常放行；
 *   · 空串 → 不算错（走默认落点）。
 * 只提示、不自动拼文件名 —— 自动拼等于替用户猜一个他没写的名字，产物落点就不可预期了。
 *
 * 纯函数：isDir 由调用方注入（默认恒 false），本模块仍不读盘、不 import 状态模块。
 *
 * @param {string} cmd 命令名
 * @param {string} explicitOut 用户给的 --out 原值
 * @param {{isDir?:(p:string)=>boolean}} o
 * @returns {string|null} 拒绝原因
 */
export function singleFileOutHint(cmd, explicitOut = '', { isDir = () => false, sep = undefined } = {}) {
    const raw = typeof explicitOut === 'string' ? explicitOut.trim() : '';
    if (!raw)
        return null;
    if (!SINGLE_FILE_OUT_COMMANDS.includes(cmd))
        return null;
    const tailSep = hasTailSeparator(raw, sep);
    let isDirectory = false;
    try {
        isDirectory = !!isDir(raw);
    }
    catch {
        isDirectory = false;
    }
    if (!isDirectory && !tailSep)
        return null;
    const what = isDirectory ? '是个已存在的目录' : '以路径分隔符结尾（看着像目录）';
    const example = PICTURE_OUT_COMMANDS.includes(cmd) ? '<目录>/<文件名>.jpg' : '<目录>/<文件名>';
    return `${cmd} 的 --out 要的是文件路径，不是目录：${raw} ${what}。`
        + `请把文件名一起写上（工具不会替你拼文件名），例如 --out ${example}；`
        + '想让它落到默认位置就去掉 --out。';
}
