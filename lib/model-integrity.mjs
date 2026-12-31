/**
 * 转写模型完整性判定（issue #11 问题 2；候选 #33：#33 的目标 repo / refs/main /
 * 当前快照 / 必要文件可读性）。
 *
 * 背景：HF 缓存目录存在 ≠ 模型可用。Windows 上 hf_hub 建不了符号链接，会直接把
 * 真文件写进 snapshots/<hash>/，而 blobs/ 是空的。所以：
 *   · 只查 blobs/*.incomplete → 本机正常安装会被误判成残片；
 *   · 只查快照子目录里有没有 model.bin → 下了一半的文件会被误判成完整；
 *   · 扫所有 models--* 或所有 revision 取最优 → 别的仓库 / 过期版本会替当前
 *     目标快照报成功。
 *
 * 现在只认「已选 HF_HOME 下，Systran/faster-whisper-small 的 refs/main 当前指向的
 * snapshot」：四件必要文件（model.bin、config.json、tokenizer.json、vocabulary.txt）
 * 必须都在、都是可打开读取的普通文件，且 model.bin 不低于下限。只验证可读与体积，不读内容、不哈希、不加载模型。
 *
 * 体积下限只有这一份定义。运行时（index.js 的 /status）、下载脚本
 * （scripts/fetch-deps.mjs 的 --force 清残片）与自检夹具都从这里取值，
 * 不在别处再抄一个数字。
 */
import { existsSync, readdirSync, statSync, readFileSync, openSync, fstatSync, closeSync, lstatSync, realpathSync, } from './model-native.mjs';
import { join, sep } from './model-native.mjs';
/** 插件实际使用的转写模型仓库与 HF 缓存目录名。 */
export const MODEL_REPO = 'Systran/faster-whisper-small';
export const MODEL_REPO_DIR = 'models--Systran--faster-whisper-small';
/** model.bin 的最小可用体积（字节）。真值 483,546,902 B，留约 17% 余量。 */
export const MODEL_MIN_BYTES = 400_000_000;
/** 面板文案里的「应为」体积，按 MiB 口径显示（真值约 461 MiB）。只用于显示，不参与判定。 */
export const MODEL_EXPECTED_MB = 461;
/** 不完整时统一给用户的重跑命令。 */
export const MODEL_FORCE_CMD = 'fetch-deps model --force';
/** 当前目标快照必需的文件（顺序即 detail 里的列举顺序）。 */
export const MODEL_REQUIRED_FILES = ['model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt'];
const REQUIRED_FILES = MODEL_REQUIRED_FILES;
const RANK = { complete: 5, partial: 4, unreadable: 3, empty: 2, missing: 1 };
const toMB = (bytes) => (bytes / 1024 / 1024).toFixed(1);
const codeOf = (e) => {
    const item = e !== null && typeof e === 'object' ? e : undefined;
    return String(item?.code || item?.name || 'UNKNOWN');
};
/**
 * 模型候选根目录的唯一顺序表（工具 CLI 与宿主面板都从这里取，不许各自维护第二份）。
 * deps 在前、项目目录在后——与 tools/look.mjs 的候选顺序同口径。
 * @param {string} deps
 * @param {string} proj
 * @returns {[string, string]}
 */
export function modelHomeCands(deps, proj) {
    return [join(deps, '.hf-home'), join(proj, '.hf-home')];
}
/**
 * 按运行时口径选「该顺序下实际会选中的目录」：存在性取第一个，都不存在取最后一个。
 * 与 tools/look.mjs 的 pick 同语义，但只用于模型这一用途；面板状态必须用它对准
 * 运行时真正会用的那份，不能按完整度取最优（那样会出现「面板绿、运行时用残缺」）。
 * @param {string[]} homes
 * @returns {string}
 */
export function pickModelHome(homes) {
    const list = Array.isArray(homes) ? homes : [];
    return list.find((p) => existsSync(p)) ?? list[list.length - 1] ?? '';
}
/**
 * 检查一个普通文件当前能否打开读取，并取大小。
 * 不读内容、不哈希；用 open+fstat 确认权限与类型（只在 open 之后 fstat）。
 * @param {string} file
 * @returns {{ok:true, size:number}|{ok:false, state:'partial'|'unreadable', reason:string, missing?:string[]}}
 */
function inspectRegularFile(file) {
    const name = file.split(/[\\/]/).pop() || file;
    let fd;
    try {
        fd = openSync(file, 'r');
        const st = fstatSync(fd);
        if (!st.isFile()) {
            return { ok: false, state: 'partial', reason: `${name} 不是普通文件` };
        }
        return { ok: true, size: st.size };
    }
    catch (e) {
        const code = codeOf(e);
        if (code === 'ENOENT' || code === 'ENOTDIR') {
            return { ok: false, state: 'partial', reason: `缺 ${name}`, missing: [name] };
        }
        if (code === 'EISDIR') {
            return { ok: false, state: 'partial', reason: `${name} 不是普通文件` };
        }
        return { ok: false, state: 'unreadable', reason: `${name} 不可读（${code}）` };
    }
    finally {
        if (fd !== undefined) {
            try {
                closeSync(fd);
            }
            catch { }
        }
    }
}
/**
 * --force 清理半截快照前的防线：目标 snapshot 必须是受管目标仓库 snapshots 下
 * 的真实目录（不是符号链接/junction），并确认 realpath 仍在该仓库内。
 * @param {string} home
 * @param {string} snap
 */
function isManagedSnapshotDir(home, snap) {
    try {
        const root = join(home, 'hub', MODEL_REPO_DIR, 'snapshots');
        const realRoot = realpathSync(root) + sep;
        const realSnap = realpathSync(snap);
        return lstatSync(snap).isDirectory() && realSnap.startsWith(realRoot);
    }
    catch {
        return false;
    }
}
/**
 * 扫一个 HF_HOME。只认目标仓库当前 refs/main 指向的快照；返回的状态里带着
 * 「为什么」，读不出来时不许压成「没有」。
 * @param {string} home
 * @returns {{state:string, home:string, snapshotDir:string, bytes:number, missing:string[], reason:string, tooSmall:boolean, removableSnapshot:boolean, repo:string, ref:string}}
 */
function inspectHome(home) {
    const base = {
        state: 'missing',
        home,
        snapshotDir: '',
        bytes: 0,
        missing: [],
        reason: '',
        tooSmall: false,
        removableSnapshot: false,
        repo: MODEL_REPO,
        ref: '',
    };
    if (!home || !existsSync(home))
        return base;
    const hub = join(home, 'hub');
    if (!existsSync(hub))
        return { ...base, state: 'empty' };
    const repoDir = join(hub, MODEL_REPO_DIR);
    let repoStat;
    try {
        repoStat = statSync(repoDir);
    }
    catch (e) {
        const code = codeOf(e);
        if (code === 'ENOENT' || code === 'ENOTDIR') {
            return { ...base, state: 'empty', reason: `未找到目标仓库 ${MODEL_REPO}` };
        }
        return { ...base, state: 'unreadable', reason: `读取目标仓库失败（${code}）` };
    }
    if (!repoStat.isDirectory()) {
        return { ...base, state: 'partial', reason: '目标仓库不是目录' };
    }
    // 当前 revision 只能由 refs/main 指出；缺失/损坏/指向不存在都不能拿别的
    // revision 或别的仓库来顶。
    const refFile = join(repoDir, 'refs', 'main');
    let refText;
    try {
        refText = readFileSync(refFile, 'utf8');
    }
    catch (e) {
        const code = codeOf(e);
        if (code === 'ENOENT' || code === 'ENOTDIR') {
            return { ...base, state: 'partial', reason: '缺少 refs/main' };
        }
        return { ...base, state: 'unreadable', reason: `读取 refs/main 失败（${code}）` };
    }
    const rev = String(refText || '').trim();
    const validRef = Boolean(rev) && !/[\s/\\\0]/.test(rev) && rev !== '.' && rev !== '..';
    if (!validRef) {
        return { ...base, state: 'partial', reason: 'refs/main 内容无效' };
    }
    const snap = join(repoDir, 'snapshots', rev);
    let snapStat;
    try {
        snapStat = statSync(snap);
    }
    catch (e) {
        const code = codeOf(e);
        if (code === 'ENOENT' || code === 'ENOTDIR') {
            return {
                ...base,
                state: 'partial',
                snapshotDir: snap,
                ref: rev,
                reason: `refs/main 指向不存在的快照 ${rev}`,
            };
        }
        return {
            ...base,
            state: 'unreadable',
            snapshotDir: snap,
            ref: rev,
            reason: `读取快照失败（${code}）`,
        };
    }
    if (!snapStat.isDirectory()) {
        return {
            ...base,
            state: 'partial',
            snapshotDir: snap,
            ref: rev,
            reason: '快照不是目录',
        };
    }
    let present;
    try {
        present = readdirSync(snap);
    }
    catch (e) {
        return {
            ...base,
            state: 'unreadable',
            snapshotDir: snap,
            ref: rev,
            reason: `读取快照失败（${codeOf(e)}）`,
        };
    }
    const missing = REQUIRED_FILES.filter((f) => !present.includes(f));
    if (missing.length) {
        return {
            ...base,
            state: 'partial',
            snapshotDir: snap,
            ref: rev,
            missing,
            reason: `缺 ${missing.join(' / ')}`,
        };
    }
    // 四件都要真正可读；model.bin 还要是普通文件并达标。open+fstat 不读取内容，
    // 兼容 snapshot 里指向 blobs/ 的符号链接（open 跟随到实体文件）。
    let modelBytes = 0;
    for (const f of REQUIRED_FILES) {
        const check = inspectRegularFile(join(snap, f));
        if (!check.ok) {
            return {
                ...base,
                state: check.state,
                snapshotDir: snap,
                ref: rev,
                reason: check.reason,
                ...(check.missing ? { missing: check.missing } : {}),
            };
        }
        if (f === 'model.bin')
            modelBytes = check.size;
    }
    if (modelBytes < MODEL_MIN_BYTES) {
        return {
            ...base,
            state: 'partial',
            snapshotDir: snap,
            ref: rev,
            bytes: modelBytes,
            reason: '体积不足',
            tooSmall: true,
            removableSnapshot: isManagedSnapshotDir(home, snap),
        };
    }
    return {
        ...base,
        state: 'complete',
        snapshotDir: snap,
        ref: rev,
        bytes: modelBytes,
    };
}
/**
 * 扫全部候选落点（deps/.hf-home 与项目目录下的 .hf-home），任一完整即完整；
 * 否则挑「信息最具体」的那个原因说给用户。
 * 每个 home 都只按目标仓库当前 refs/main 快照判。
 * @param {string[]} homes
 */
export function inspectModelHomes(homes) {
    const perHome = (Array.isArray(homes) ? homes : []).map((h) => inspectHome(h));
    let best = perHome[0] || inspectHome('');
    for (const s of perHome.slice(1)) {
        if (RANK[s.state] > RANK[best.state])
            best = s;
        if (best.state === 'complete')
            break;
    }
    return { ...best, perHome };
}
/**
 * /status 里 model 这一行的全部字段。面板文案也在这里生成，
 * 保证「下限」与「应为 X MB」与判定用的是同一份常量。
 * @param {string[]} homes
 * @param {{mask?: (p:string)=>string, dirStat?: (p:string)=>{bytes:number}}} [deps]
 */
/** Observe the explicitly planned home, never the highest-ranked alternative.
 *  Other complete copies are useful diagnostics, not evidence that this plan is ready. */
export function inspectSelectedModel(homes, selected, includeOtherWhenComplete = true) {
    const candidates = Array.isArray(homes) ? homes : [];
    const index = candidates.indexOf(selected);
    const observation = inspectHome(selected);
    const otherIndex = observation.state === 'complete' && !includeOtherWhenComplete ? -1
        : candidates.findIndex(h => Boolean(h && h !== selected && inspectHome(h).state === 'complete'));
    return { observation, index, otherIndex, otherHome: candidates[otherIndex] ?? '' };
}
export function modelRow(homes, deps = {}) {
    const mask = deps.mask || ((p) => String(p || ''));
    const dirStat = deps.dirStat || (() => ({ bytes: 0 }));
    // 与运行时同口径：先按存在性取「该顺序下实际会选中的目录」，只对这一份判状态。
    // 不再按完整度取最优——否则面板会拿另一份的完整状态把当前用的残缺目录盖成绿。
    const chosen = deps.selected ?? pickModelHome(homes);
    const { observation: s, otherHome } = inspectSelectedModel(homes, chosen, false);
    const home = s.home || '';
    let detail;
    switch (s.state) {
        case 'complete':
            detail = mask(home);
            break;
        case 'partial':
            detail = s.reason === '体积不足'
                ? `模型不完整：\`model.bin\` 只有 ${toMB(s.bytes)} MB（应为 ${MODEL_EXPECTED_MB} MB），重跑 \`${MODEL_FORCE_CMD}\``
                : (s.reason.startsWith('缺 ')
                    ? `模型不完整：快照里${s.reason}，重跑 \`${MODEL_FORCE_CMD}\``
                    : `模型不完整：${s.reason}，重跑 \`${MODEL_FORCE_CMD}\``);
            break;
        case 'empty':
            detail = s.reason
                ? `模型不完整：${s.reason}，重跑 \`${MODEL_FORCE_CMD}\``
                : `模型目录在但没有可用的快照，重跑 \`${MODEL_FORCE_CMD}\``;
            break;
        case 'unreadable':
            detail = `模型目录读不出来（${s.reason}），无法确认完整性，重跑 \`${MODEL_FORCE_CMD}\``;
            break;
        default:
            detail = '没找到模型目录，本地转写不可用';
    }
    // 另一落点完整时给独立提示，但绝不把它算进当前目录的 ok——运行时用的是上面选中的那份。
    if (otherHome) {
        detail += '；另有一份完整模型在 ' + mask(otherHome) + '（当前不会用它，本行状态仍指实际会用的那份）';
    }
    let size = 0;
    if (home && existsSync(home)) {
        try {
            size = dirStat(home).bytes;
        }
        catch { }
    }
    return {
        ok: s.state === 'complete',
        detail,
        path: mask(home),
        size,
        state: s.state,
        snapshotDir: s.snapshotDir,
    };
}
