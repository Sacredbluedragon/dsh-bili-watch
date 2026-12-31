/// <reference path="./cache-scope-node.d.ts" />
import { lstatSync, readdirSync, rmdirSync } from 'node:fs';
import { join, relative, basename, dirname } from 'node:path';
import { isOwnedEntry, isOurCacheRoot, sourceProvenState, probeSharedSourceDependencies, sharedSourceProtected } from './cache-facts.mjs';
import { PROVEN_FIXED_NAMES } from './keys.mjs';
import { readManifest, ledgerFilesOf } from './frames.mjs';
import { frameMembers } from './frame-members.mjs';
import { verifyBatch } from './batch-retire.mjs';
import { SPEECH_BOOK, speechMember } from './bv-asr.mjs';
import { deletePaths, cleanupReceipt } from './recycle.mjs';
function walkEntries(dir) {
    const out = [];
    const walk = (d) => {
        let list = [];
        try {
            list = readdirSync(d, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of list) {
            const p = join(d, e.name);
            if (e.isDirectory()) {
                if (isOwnedEntry(dir, p))
                    walk(p);
            }
            else {
                if (!isOwnedEntry(dir, p))
                    continue;
                try {
                    // E6-07（2026-10-30，P1）：lstat 不是 stat。rmSync 删符号链接只删链接本身，
                    //   按 stat 取的是目标大小——「按总量清理」会拿一个虚高的体积去凑阈值，
                    //   实际删掉几百字节却以为腾出了几 MB。与 dirStat 同口径。
                    const st = lstatSync(p);
                    out.push({ path: p, size: st.size, mtime: st.mtimeMs });
                }
                catch { }
            }
        }
    };
    walk(dir);
    return out;
}
export function executeAutoCleanup(root, cfg, ls) {
    const parallel = { staleLocks: ls.staleLocks, truncated: ls.truncated, truncatedDirs: ls.truncatedDirs };
    const { days, maxMb } = cfg;
    const now = Date.now();
    const cutoff = now - days * 86400000;
    const limit = maxMb * 1024 * 1024;
    // local 批次候选枚举通道。
    //   walkEntries 到 frames/ 层过 dirIsProvablyOurs 全树判据——混入一个未登记文件整棵不递归，
    //   local 成员回收不能靠它兜。这里在它之外单独发现「符合 local 身份与布局」的候选，
    //   只发现、不授权：每个成员仍送 verdictOf 逐成员过 shaVerified/时间/锁/依赖判定。
    //   旧目录（无版本段）是未认证历史数据，不参与自动清理。
    const walkLocalBatchCandidates = (root) => {
        const out = [];
        let dirs;
        const frames = join(root, 'frames');
        try {
            // 固定拼出的 frames 层也要检查，直接 readdir 会跟随目录联接。
            if (!lstatSync(frames).isDirectory())
                return out;
            dirs = readdirSync(frames, { withFileTypes: true });
        }
        catch {
            return out;
        }
        for (const d of dirs) {
            if (!d.isDirectory())
                continue;
            // 只认带版本段的新落点 `<tag>-<Ns>-v2`；旧版裸写目录 `<tag>-<Ns>/` 不在这里发现。
            if (!/-\d+s-v\d+$/.test(d.name))
                continue;
            const dir = join(frames, d.name);
            const mf = readManifest(dir);
            if (!mf || mf.ok !== true || !mf.tag || mf.step == null)
                continue; // 身份：可信 manifest + tag
            let files;
            try {
                files = readdirSync(dir, { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const f of files) {
                if (!f.isFile())
                    continue;
                const p = join(dir, f.name);
                try {
                    const st = lstatSync(p);
                    out.push({ path: p, size: st.size, mtime: st.mtimeMs });
                }
                catch { }
            }
        }
        return out;
    };
    // BV 批次成员发现通道：
    //   walkEntries 在 BV 目录混入无证文件（notes.txt / 同形无证帧）时过 isOwnedEntry →
    //   dirIsProvablyOurs 整棵 false、不递归，批次全部文件不进 entries，期限淘汰看不到。
    //   这里在它之外单独发现「带可信 manifest 的 BV 批次」，把批次目录内文件加进候选。
    //   只发现、不授权：每个文件仍送 verdictOf 过生产者成员规则（H2）与逐文件 sha256
    //   凭证/时间/锁判定；manifest/meta 由 PROVEN_FIXED_NAMES 保护，无证混入文件落
    //   batch-not-removable / batch-kept-member 保留并记入回执。与 local 通道同一形状。
    const walkBvBatchCandidates = (root) => {
        const out = [];
        let bvs;
        try {
            bvs = readdirSync(root, { withFileTypes: true });
        }
        catch {
            return out;
        }
        for (const b of bvs) {
            if (!b.isDirectory() || !/^BV[0-9A-Za-z]{10}(_|$)/i.test(b.name))
                continue;
            const frames = join(root, b.name, 'frames');
            let pns;
            try {
                if (!lstatSync(frames).isDirectory())
                    continue;
                pns = readdirSync(frames, { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const pn of pns) {
                if (!pn.isDirectory())
                    continue;
                const pnDir = join(frames, pn.name);
                let tags;
                try {
                    tags = readdirSync(pnDir, { withFileTypes: true });
                }
                catch {
                    continue;
                }
                for (const tag of tags) {
                    if (!tag.isDirectory())
                        continue;
                    const dir = join(pnDir, tag.name);
                    const mf = readManifest(dir);
                    if (!mf || mf.ok !== true || !Array.isArray(mf.files) || !mf.files.length ||
                        typeof mf.at !== "number" || !Number.isSafeInteger(mf.at) || mf.at <= 0)
                        continue; // 身份：可信 manifest 才算批次
                    let files;
                    try {
                        files = readdirSync(dir, { withFileTypes: true });
                    }
                    catch {
                        continue;
                    }
                    for (const f of files) {
                        if (!f.isFile())
                            continue;
                        const p = join(dir, f.name);
                        try {
                            const st = lstatSync(p);
                            out.push({ path: p, size: st.size, mtime: st.mtimeMs });
                        }
                        catch { }
                    }
                }
            }
        }
        return out;
    };
    const entries = walkEntries(root);
    const seenPaths = new Set(entries.map((e) => e.path));
    for (const cand of walkLocalBatchCandidates(root)) {
        if (seenPaths.has(cand.path))
            continue; // 干净目录可能已被 walkEntries 收进，去重
        entries.push(cand);
        seenPaths.add(cand.path);
    }
    for (const cand of walkBvBatchCandidates(root)) {
        if (seenPaths.has(cand.path))
            continue; // 整棵可证的干净批次已由 walkEntries 收进，去重
        entries.push(cand);
        seenPaths.add(cand.path);
    }
    // C236b：自动清理跟 deleteMode 走，与手动清除 / clean --all 同一套策略。
    // 接批次成员级核验 ——
    //   有可信 manifest.json 的批次：按 manifest.at 算保留期、只删 verifyBatch.removable
    //   （凭证充分成员），未登记/无凭证成员原字节保留，manifest/meta 凭证先于成员摘出。
    //   生产帧批次的生成时间不可核时整批保留；非批次对象仍用自身 mtime。
    // 两处缺口一起改——
    //  ① 源依赖范围在删除前核实并带进第二轮；② 容量按实际移出量续挑，不预先截断。
    const failed = [];
    const expired = []; // 过期项（mtime/at < cutoff），必删
    const fresh = []; // 未过期项，容量不足时按生成时间从旧到新作候选
    // 容量按「自动管理范围」计，不是全部候选条目：
    //   managedFixed     = 受管但不可删：时间不可核批次、凭证文件、被依赖保护的共享源。
    //   managedRemovable = 受管且可删：进了 expired/fresh 队列的成员。
    //   批次内混入物/未登记成员/无可靠绑定成员不计入任何受管账面——它们在 protectedNames 里
    //   继续报原因与实际占用，但不挤占正常缓存的容量预算（这正是 1540 实测的失真根因）。
    //   remainingOverLimit 报受管余超；判停用可消除超额 overflow，不靠 total 降到 limit。
    let managedFixed = 0;
    let managedRemovable = 0;
    // 2026-12-10（核对点 5）：期限分类与容量排序必须同源。有可信 manifest 的批次 born=manifest.at，
    //   容量候选若仍按文件 mtime 排，就会出现「期限按 at 判、淘汰顺序按 mtime」的口径混用。
    //   这里按 entry 记下实际采用的 born，排序时取同一份，不再各算各的。
    const bornOf = new Map();
    const protectedNames = []; // 件C：verifyBatch 判定要保留的成员（未登记/无凭证/锁）
    const protectedFrames = []; // A节返修：时间不可核的 BV 批次帧（提前声明，循环里就要 push）
    const batchVerdicts = []; // 件C：回执带出的批次级核验结果
    // 批次目录为 <BV 或 BV_标题>/frames/pN/<批次>，兼容根下 frames/pN/<批次>。
    const batchDirOf = (e) => {
        const parts = relative(root, e.path).replace(/\\/g, '/').split('/');
        const frames = parts.indexOf('frames'); // 目录标题也可能以 _frames 结尾。
        if (frames < 0 || !parts[frames + 1] || !parts[frames + 2])
            return null;
        // local 落在根下 frames/<tag>-<Ns>[-v2]/<文件>，目录定位保留新旧两种形状。
        if (frames === 0 && parts.length === 3 && /-\d+s(?:-v\d+)?$/.test(parts[1])) {
            return join(root, ...parts.slice(0, 2));
        }
        return join(root, ...parts.slice(0, frames + 3));
    };
    // local 批次路径判据：与 batchDirOf 的 local 分支同一形状，独立成函数供 verdictOf 复用。
    //   不动 isRealBvBatchEntry 那条 BV 正则——local 走不进 BV 的整批保留分支是设计意图。
    // 版本段 `-v2` 与 batchDirOf 的 local 分支同一形状。
    const isLocalBatchEntry = (e) => /^frames\/[^/]+-\d+s(?:-v\d+)?\/[^/]+$/.test(relative(root, e.path).replace(/\\/g, '/'));
    // 真实 BV 帧批次路径
    //   cache/<BV>/frames/pN/<tag>/<file> 内，拿不到可信 manifest（时间不可核/核验失败）
    //   的帧不得落回逐文件期限队列或容量删除队列——按 1021「时间不可核保留并说明」整批保留。
    //   local 目录（frames/<tag>-<Ns>/）、顶层杂项、无 BV 归属的散帧都匹配不上这条精确形状，
    //   继续走原策略，不为它们开免死牌。
    // 目录名口径与 lib/work-unit.mjs 的 BV_DIR_RE / cache-own.mjs 的 isOwnBvDir 一致：
    //   BV id 后可带 `_标题`（look.mjs:2921 确认旧 BV_标题 目录原地复用），帧名仍是纯 BV id。
    const isRealBvBatchEntry = (e) => /^BV[0-9A-Za-z]{10}(?:_[^/]*)?\/frames\/[^/]+\/[^/]+\/[^/]+$/.test(relative(root, e.path).replace(/\\/g, '/'));
    const batchCache = new Map();
    // 1708：时间不可核批次的归属依据缓存。只认原始写入凭证 ledgerFilesOf().shaVerified
    //   （登记名 + 目录绑定 + 字节数 + sha256 全核过），与 verifyBatch 的 hasProof 同源；
    //   不看文件名、不看 mtime、不看残留 meta。同一批次只读一次 meta.json。
    const unknownOwnedCache = new Map();
    const unknownOwnedOf = (dir) => {
        if (!dir)
            return new Set();
        if (unknownOwnedCache.has(dir))
            return unknownOwnedCache.get(dir);
        let owned = new Set();
        try {
            owned = ledgerFilesOf(dir)?.shaVerified || new Set();
        }
        catch { }
        unknownOwnedCache.set(dir, owned);
        return owned;
    };
    // 按 manifest 登记名单推断生产者成员规则，不再一律默认 frameMembers('bv')：
    //   peek 批次登记名全为 peek-<NN>.jpg；at 批次全为 f_<m>m<ss>s.jpg（时刻集合来自 manifest.times）。
    //   判据只取 manifest.files / manifest.times 这两份绑定凭证，目录名与单个帧名只提供发现线索、
    //   不参与授权——伪造 manifest 但没有 boundFiles 真 sha256 仍过不了 verifyBatch 的逐成员凭证闸。
    const producerMembersOf = (mf) => {
        const files = Array.isArray(mf?.files) ? mf.files.filter((n) => typeof n === 'string') : [];
        if (!files.length)
            return null;
        if (files.every((n) => /^peek-\d+\.jpg$/i.test(n)))
            return () => frameMembers('peek');
        if (files.every((n) => /^f_\d+m\d+s\.jpg$/i.test(n)) && Array.isArray(mf.times) && mf.times.length) {
            const times = mf.times;
            if (!times.every((n) => typeof n === 'number'))
                return null;
            return () => frameMembers('at', { times });
        }
        return null; // 标准 BV 帧及其他生产者：保持现行为（verifyBatch 默认 frameMembers('bv')）
    };
    const verdictOf = (dir, e) => {
        if (!dir)
            return null;
        if (batchCache.has(dir))
            return batchCache.get(dir);
        const mf = readManifest(dir);
        // at 是写清单时的 Unix 毫秒；用同一轮的 now 核时间资格和保留期。
        const trusted = mf && mf.ok === true && Array.isArray(mf.files) && mf.files.length > 0 &&
            typeof mf.at === "number" && Number.isSafeInteger(mf.at) && mf.at > 0 && mf.at <= now;
        let v = null;
        if (trusted) {
            const files = Array.isArray(mf.files) ? mf.files : [];
            const bv = typeof mf.bv === "string" && mf.bv || String(files.find((n) => /^BV[0-9A-Za-z]+/i.test(String(n))) || '').match(/^(BV[0-9A-Za-z]+)/i)?.[1];
            if (bv) {
                try {
                    const membersOf = producerMembersOf(mf);
                    v = verifyBatch(dir, {
                        bv,
                        ...(membersOf ? { membersOf } : {}),
                        readManifest: () => mf,
                        ledgerFilesOf: (d) => ledgerFilesOf(d),
                        lockVerdict: () => ls,
                    });
                }
                catch { }
            }
            else if (e && isLocalBatchEntry(e) && typeof mf.tag === "string" && mf.tag) {
                // local 批次 manifest 只写 tag 不写 bv，
                //   推不出 bv 不代表没成员判据——注入 local 识别器（与写侧 frameMembers 同一份），
                //   占位 bv 只过硬约束、不参与成员推导、不写任何持久化状态。
                //   这样 local 帧走和 BV 同一套 verifyBatch 成员级闸：登记+sha256 凭证充分才 removable。
                try {
                    const localMembers = frameMembers('local', { tag: mf.tag });
                    v = verifyBatch(dir, {
                        bv: '__local__',
                        readManifest: () => mf,
                        membersOf: () => localMembers,
                        ledgerFilesOf: (d) => ledgerFilesOf(d),
                        lockVerdict: () => ls,
                    });
                }
                catch { }
            }
        }
        // 真实 BV 批次路径 或 local 批次路径内、无可信清单 → 时间未知，整批保留并报原因，
        // 不落回 mtime/容量队列（fef3928 曾在此退化成按 mtime 删帧，与 1021 相反）。
        // local 自己一条判定，不改 BV 的精确正则（别动 isRealBvBatchEntry）。
        if (!v && e && (isRealBvBatchEntry(e) || isLocalBatchEntry(e))) {
            v = { manifestAt: null, removable: [], keep: [], missing: [], keptNoEvidence: [], unknownBatch: true };
        }
        batchCache.set(dir, v);
        return v;
    };
    // 1610：pnOf 与共享源核实提前到分类循环之前——分类时要按「受管不可删」把源计入账面，
    //   不能在下面算完 total 才发现源身份。核实必须在删除前做（帧还在时 sourceHasProvenBatchSibling 才认得出）。
    const pnOf = (e) => {
        const rel = relative(root, e.path).replace(/\\/g, '/');
        const m = /^(.*\/)?frames\/([^/]+)\//.exec(rel);
        if (!m)
            return null;
        const pnDir = join(root, m[1] || '', 'frames', m[2]);
        return { pnDir, rel };
    };
    const sharedSourceRels = new Set(); // proven / legacy：认得出的共享源，照旧走受管 + 第二轮删判定
    const sourceStateByRel = new Map(); // rel -> 四态，供 mismatch/unproven 拦截与回执查证
    const isSharedSource = (e) => {
        const p = pnOf(e);
        return p && sharedSourceRels.has(p.rel) ? p : null;
    };
    const scopeOf = new Map(); // pnDir -> scope
    for (const e of entries) {
        const p = pnOf(e);
        if (!p)
            continue;
        if (p.rel.endsWith('/source.mp4')) {
            // 1713 源专项 / 1823 边界：四态共用同一份身份依据（pN 目录 meta.json.writes）。
            //   proven   = 本插件真写入且版本吻合 → 认得出，帧清空/重启都仍计入受管；
            //   legacy   = 无版本记录但兄弟批次仍可证 → 旧证沿用，判据一点不改；
            //   mismatch = 有记录但失配（同名换源）→ 不认领，禁止回退兄弟帧名；
            //   unproven = 无记录也无兄弟背书（缺证孤立源）→ 保留、占盘、不进预算、不删。
            // 只在「认不认得出」分叉；删不删的条件（依赖 + 自身到期/容量）完全沿用第二轮原逻辑。
            const st = sourceProvenState(p.pnDir, 1);
            sourceStateByRel.set(p.rel, st);
            if (st === 'proven' || st === 'legacy')
                sharedSourceRels.add(p.rel);
        }
        if (!scopeOf.has(p.pnDir))
            scopeOf.set(p.pnDir, probeSharedSourceDependencies(p.pnDir, cutoff));
    }
    for (const e of entries) {
        const bdir = batchDirOf(e);
        // 1713/1823：mismatch（同名换源失配）/ unproven（缺证孤立源）——一律不认领为已证源。
        //   保留、报实际占用（protectedNames → protectedBatchBytes），但不进 managedFixed
        //   （不冒充受管预算、不报受管余超），也不进 expired/fresh 队列（不删）。
        //   mismatch 一票否决：即便兄弟批次还有帧名，也不许回退认领这份替换件。
        const sp = pnOf(e);
        if (sp && sp.rel.endsWith('/source.mp4') && !sharedSourceRels.has(sp.rel)) {
            const st = sourceStateByRel.get(sp.rel);
            if (st === 'mismatch' || st === 'unproven') {
                protectedNames.push({ name: relative(root, e.path), why: `source-${st}-retained` });
                continue;
            }
        }
        // 1610：共享源计入受管但不可删的账面——它是依赖方，判停不能靠它的字节（源被保护时删不掉）。
        //   仍进 expired/fresh 队列供第二轮按依赖+自身资格判定是否移出。
        if (isSharedSource(e)) {
            managedFixed += e.size;
            bornOf.set(e, e.mtime);
            if (e.mtime < cutoff)
                expired.push(e);
            else
                fresh.push(e);
            continue;
        }
        const v = verdictOf(bdir, e);
        // 1713 源专项：frames/pN 直属的固定名凭证文件（meta.json 等，含 writes 版本凭据）。
        //   batchDirOf 把它们误当「批次目录」（parts.slice 截到文件名本身）→ verdictOf 读不到
        //   manifest → v=null → 掉到下面 1852 当普通可删项、按 mtime 删。凭据是归属判定的根，
        //   1713「凭证新旧/进程重启都不改变」要求它永不删。只认 pN 直属一级（frames/pN/<basename>）：
        //   批次内帧（frames/pN/<tag>/<file>）与顶层 <BV>/meta.json 都不匹配，判据不受影响。
        const pnCred = pnOf(e);
        if (pnCred && PROVEN_FIXED_NAMES.has(basename(pnCred.rel)) &&
            /^frames\/[^/]+\/[^/]+$/.test(pnCred.rel.slice(pnCred.rel.lastIndexOf('frames/')))) {
            managedFixed += e.size;
            continue;
        }
        let born = e.mtime;
        if (v && typeof v.manifestAt === "number" && Number.isFinite(v.manifestAt))
            born = v.manifestAt;
        if (v && "unknownBatch" in v) {
            // 时间不可核的真实 BV/local 帧批次：整批保留并报原因，不落期限队列，也不落容量候选队列。
            // 凭证文件（meta.json 等）本就不在删除队列，不必记 protectedNames。
            if (bdir && batchVerdicts.length < 32 && !batchVerdicts.some((x) => x.dir === relative(root, bdir))) {
                batchVerdicts.push({ dir: relative(root, bdir), unknownBatch: true,
                    why: 'time-unverifiable-batch-retained', removable: [], keep: [],
                    unregistered: [], unproven: [], missing: [], keptNoEvidence: [] });
            }
            const base = basename(relative(root, e.path));
            if (!PROVEN_FIXED_NAMES.has(base)) {
                protectedNames.push({ name: relative(root, e.path), why: 'time-unverifiable-batch-retained' });
                protectedFrames.push(relative(root, e.path));
            }
            // 1708：归属与时间分开判。时间不可核只决定「不可删、报原因」，不等于整批都有归属。
            //   只有受管凭证文件与原始写入凭证核过的成员（ledger shaVerified）才计入预算；
            //   混入物（notes.txt）、未登记假帧名、只靠名字/残留 meta 的项排除，不挤正常缓存。
            if (PROVEN_FIXED_NAMES.has(base) || unknownOwnedOf(bdir).has(base))
                managedFixed += e.size;
            continue;
        }
        if (v) {
            // 注意：v 到这里只可能是「有可信 manifest」的核验结果（verdictOf 已核）；
            // 无 manifest 的真实 BV 批次帧在上面 unknownBatch 分支已整批保留并 continue，不会走到这里。
            const dir = bdir;
            // 批次级核验结果对每个批次只记一次，且必须在任何 continue 之前——
            // 否则该批只有 keep/凭证成员时（未登记帧被夹入），verdict 永远不进回执，
            // keptNoEvidence 恒为 0、回执看不到「为何保留未删成员」（应报原因与占用）。
            if (dir && batchVerdicts.length < 32 && !batchVerdicts.some((x) => x.dir === relative(root, dir))) {
                batchVerdicts.push({ dir: relative(root, dir), removable: v.removable, keep: v.keep,
                    unregistered: v.unregisteredMembers, unproven: v.unprovenMembers,
                    missing: v.missing, keptNoEvidence: v.keptNoEvidence });
            }
            const base = basename(relative(root, e.path));
            if (PROVEN_FIXED_NAMES.has(base)) {
                managedFixed += e.size;
                continue;
            } // 凭证文件计入受管、永不删
            if (v.keep.includes(base)) {
                // 1610：未登记/无可靠绑定成员——报原因与占用，但不计入受管预算（不挤正常缓存）。
                protectedNames.push({ name: relative(root, e.path), why: 'batch-kept-member' });
                continue;
            }
            if (!v.removable.includes(base)) {
                // 1610：混入物（notes.txt 等）——同上，只报不算。
                protectedNames.push({ name: relative(root, e.path), why: 'batch-not-removable' });
                continue;
            }
        }
        // The part ledger attests several independent speech publications. Reclaim the
        // evidence only after its last member is gone, not merely because its own mtime is older.
        if (basename(e.path) === SPEECH_BOOK) {
            const d = dirname(e.path), parent = dirname(d), bv = basename(dirname(parent)).slice(0, 12);
            if (basename(parent) === 'asr' && /^p[1-9]\d*$/.test(basename(d))) {
                let used = true;
                try {
                    used = readdirSync(d).some(n => speechMember(n, bv, basename(d)));
                }
                catch { }
                if (used) {
                    managedFixed += e.size;
                    continue;
                }
            }
        }
        // 到这里是批次可删成员或非批次对象：计入受管且可删。
        managedRemovable += e.size;
        bornOf.set(e, born);
        if (born < cutoff)
            expired.push(e);
        else
            fresh.push(e);
    }
    const toEntry = (e) => ({ path: e.path, name: relative(root, e.path),
        rel: relative(root, e.path).replace(/\\/g, '/'), files: 1, bytes: e.size });
    // 候选队列：过期项无条件删；容量不足时再按实际生成时间（born=有可信 manifest 者用 at，
    //   否则 mtime）从旧到新追加未过期候选（不预截断到阈值）。核对点 5：期限与容量同源。
    // fresh 必须排序：容量按「最旧优先」淘汰，walkEntries 的 readdir 顺序不保证时间序。
    // 1610：容量口径改成受管总量——受管可删（managedRemovable）+ 受管不可删（managedFixed）。
    //   批次混入物/未登记/无凭证成员既不在队列也不在这里，只以 protectedBatchBytes 报实际占用。
    //   共享源在分类循环里计入 managedFixed（受管不可删）：进队列供第二轮判，但不产生可消除超额。
    //   remainingOverLimit 报「受管余超」= managedTotal - limit，被保护的源不会被移出、留在账上。
    // 一份受管总量、一套判停：overflow = max(0, total-limit)，每次移出与 total 同扣，
    //   正值判断与 total>limit 完全等价，不另设 managedFixed>=limit 的整体停清分支。
    //   fresh 只在 overflow>0 时入队；移出一段减一段，减到 0 即停（达标即停）。
    let total = managedFixed + managedRemovable; // 受管总量，用于 remainingOverLimit 与队列准入
    // 混入物/未登记/无凭证成员不计入 total，不会虚高挤掉正常帧；受管不可删项（保护源、
    //   时间不可核批次）照实计入，remainingOverLimit 如实报受管余超，与 protectedBytes 分口径。
    let overflow = Math.max(0, total - limit);
    fresh.sort((a, b) => (bornOf.get(a) ?? a.mtime) - (bornOf.get(b) ?? b.mtime));
    const capStart = expired.length; // 队列前段=过期项（必删），后段=容量候选（受 overflow 停）
    const queue = [...expired];
    if (overflow > 0)
        queue.push(...fresh);
    let removed = 0;
    let bytes = 0;
    let protectedBytes = 0;
    const protectedSources = [];
    const changed = [];
    let directFiles = 0;
    let recycledFiles = 0;
    const overflowTotal = { count: 0, bytes: 0 };
    const doDelete = (e) => {
        const r = deletePaths([toEntry(e)], { mode: cfg.deleteMode, root: root });
        removed += r.removed;
        bytes += r.bytes;
        directFiles += r.direct.length;
        recycledFiles += r.recycled.length;
        for (const name of r.gone)
            changed.push({ kind: 'changed', name, why: '处置前已消失' });
        for (const f of r.failed)
            failed.push(f);
        overflowTotal.count += r.overflow.count || 0;
        overflowTotal.bytes += r.overflow.bytes || 0;
        // 1610：受管账面与可消除超额都按实际移出扣减（回收站跳过没删成的，bytes 不减、账面不变）。
        total -= r.bytes;
        overflow -= r.bytes;
    };
    // 第一轮：只处理非源文件。帧一律按自身 mtime 淘汰（expired 必删、fresh 仅在容量不足时
    //   作候选），不再因所属 pN 有新鲜 meta 就整组豁免——新鲜成员只代表有依赖，不构成帧的免死牌。
    //   源一律跳过——必须在批次帧删完之后，第二轮按处置前范围 + 删后实际残留 + 源自身资格判能否放源。
    for (let i = 0; i < queue.length; i++) {
        // 1610：达标即停按 overflow（可消除超额）而非 total——受管账面含不可删项时 total 降不到
        //   limit，旧判停会把 fresh 全删。overflow 由实际移出扣减，减到 0 就停。
        if (i >= capStart && overflow <= 0)
            break;
        const e = queue[i];
        if (isSharedSource(e))
            continue; // 源留到第二轮统一判定
        doDelete(e);
    }
    // 第二轮：共享源按三件事合判，全部满足才删——
    //   ① 依赖范围删后已清空（sharedSourceProtected 带处置前 scope 判 identity/活锁/读失败）；
    //   ② 源自身已过期（mtime < cutoff），或仍需靠它回收容量（它在容量候选段且总量仍超限）；
    //   ③ 未被第一轮保护过（seenSources 去重）。
    // 关键：不能只靠 sharedSourceProtected——批次删空后它对「源新鲜」样本也会说 free，
    //   但源自身未过期就不是淘汰对象，不能被容量或依赖判定误伤（组合4）。
    const seenSources = new Set();
    const capStartIdx = capStart;
    for (let i = 0; i < queue.length; i++) {
        const e = queue[i];
        const s = isSharedSource(e);
        if (!s || seenSources.has(s.rel))
            continue;
        seenSources.add(s.rel);
        const verdict = sharedSourceProtected(s.pnDir, scopeOf.get(s.pnDir) ?? null, cutoff);
        if (verdict.protected) {
            protectedBytes += verdict.bytes;
            protectedSources.push({ name: s.rel, why: verdict.why, bytes: verdict.bytes });
            continue;
        }
        // ② 源自身资格：过期项(i<capStart)必删；未过期项只在容量候选段且总量仍超限时删。
        const selfExpired = i < capStartIdx;
        // 1610：源为容量而删看 overflow（仍有可消除超额），不看 total（含不可删项会虚高）。
        const neededForCapacity = i >= capStartIdx && overflow > 0;
        if (!selfExpired && !neededForCapacity) {
            protectedBytes += e.size;
            protectedSources.push({ name: s.rel, why: 'fresh-kept', bytes: e.size });
            continue;
        }
        doDelete(e); // 删完按实际移出量更新总量
    }
    // 放不进回收站的重要文件跳过不删，绝不静默降级成直删；面板标黄一行报数。
    const lastSkippedOverflow = overflowTotal.count ? overflowTotal : null;
    // 清单 1-7：只删文件会留一堆空目录；删完后自底向上清白名单内空目录
    pruneEmptyDirs(root);
    // protectedBytes（因依赖保护保留）与实际剩余超额是不同口径，分开报，不合并。
    const remainingOverLimit = Math.max(0, total - limit);
    // 件C：回执带出批次级核验结果，供面板/判据查证（未登记/无凭证成员为何保留、占用多少）。
    const keptNoEvidence = batchVerdicts.reduce((n, v) => n + (v.keptNoEvidence?.length || 0), 0);
    const protectedBatchBytes = protectedNames.reduce((n, p) => {
        const e = entries.find((x) => relative(root, x.path) === p.name);
        return n + (e?.size || 0);
    }, 0);
    // 1713 源专项：四态只读快照随回执带出，供面板/判据查证「认得出/失配/无证」各自为何。
    const sourceStates = [...sourceStateByRel].map(([rel, state]) => ({ rel, state }));
    const receiptFacts = { bytes, failed, directFiles, recycledFiles, overflow: overflowTotal, skipped: changed,
        remainingOverLimit, protectedBytes, protectedSources, protectedBatchBytes, protectedNames, sourceStates };
    const receipt = cleanupReceipt(receiptFacts, { removedFiles: removed });
    return { removed, bytes, failed, skippedOverflow: lastSkippedOverflow, deleteMode: cfg.deleteMode, receipt,
        protectedBytes, protectedSources, protectedFrames, remainingOverLimit,
        batchVerdicts, protectedNames, keptNoEvidence, protectedBatchBytes, sourceStates, ...parallel };
}
/** 清理后把插件自己名下（白名单 / BV_*）的空目录也删掉，根目录本身与别人的目录不动。 */
function pruneEmptyDirs(root) {
    // 追加一：不是我们的根，连空目录也别清（clean 会在任何目录里找 frames/asr）
    if (!isOurCacheRoot(root))
        return;
    const dirs = [];
    const collect = (d) => {
        let list = [];
        try {
            list = readdirSync(d, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of list) {
            if (!e.isDirectory())
                continue;
            const p = join(d, e.name);
            if (isOwnedEntry(root, p)) {
                collect(p);
                dirs.push(p);
            }
        }
    };
    collect(root);
    for (const d of dirs.reverse()) {
        try {
            rmdirSync(d); // 只删空目录；非空 / 权限问题抛错被吞
        }
        catch { }
    }
}
