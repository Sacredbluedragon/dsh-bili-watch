/**
 * Scoped cache preview, confirmation and receipt — one ownership/action boundary.
 * Keep ordinary/auto/full clear and physical deletion in their existing authorities.
 */
/// <reference path="./cache-scope-node.d.ts" />
import { existsSync, lstatSync, readdirSync, openSync, readSync, closeSync, realpathSync, readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { join, relative, basename, dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SPEECH_BOOK, speechMember, sameSpeechBinding, publishedSpeechMember } from './bv-asr.mjs';
import { scopedSummary, memberMap, memberTotals } from './cache-preview.mjs';
import { ASR_CACHE_END, CACHE_MARK, PROVEN_TOOL_TXT_RE } from './consts.mjs';
import { priorExport } from './legacy-bv-output.mjs';
import { isHeldArtifactName } from './held-text.mjs';
import { FRAME_SHAPE_SRC, frameMembers } from './frame-members.mjs';
import { deletePaths, pruneDeletedDirs } from './recycle.mjs';
import { atDirTag, BV_BATCH_RE, BV_DIR_RE, BV_PART_RE, GEN_BATCH_DIR_RE, bvDirCandidates, genBatchName, genUnitOf, listGenUnits } from './work-unit.mjs';
import { bvScopeLockState } from './clean-scopes.mjs';
import { classifyLock, inspectSourceDownloadLock, lockState, makeLocks, pidAlive, readLock, SOURCE_CLEAR_LOCK_PURPOSE, SOURCE_DOWNLOAD_LOCK } from './locks.mjs';
import { activeRootMismatch, fullClearRootIdentity, isOurCacheRoot, isDedicatedRoot, entryInsideDedicatedRoot, sharedSourceDeletionDecision, contentFp, entryToken } from './cache-facts.mjs';
import { withBvFrameLocks } from './cache-bv-locks.mjs';
import { LOCAL_UNIT, genDirectoryIdentity, oldSpeechPart } from './cache-identity.mjs';
export { LOCAL_UNIT, genDirectoryIdentity, oldSpeechPart } from './cache-identity.mjs';
// 点选确认只消费本进程中预览冻结的文件清单。
const genPreviews = new Map();
const GEN_PREVIEW_TTL = 15 * 60 * 1000;
const GEN_PREVIEW_LIMIT = 16;
const scopeLocalName = (root, path) => relative(root.real, path).replace(/\\/g, '/');
// 缓存根相对路径 → 「<BV>/<pN>」，只认 `<BV>/frames/pN/<leaf>` 这一个形状。
//   用来认出「这一份 meta.json 是不是某个分 P 的凭据」，不能用 basename：
//   `<BV>/notes/p1/meta.json` 的 basename 同样是 p1，但它是用户自己放的，不是我们的凭据。
const partLocalName = (name) => {
    const pieces = String(name || '').split('/');
    return pieces.length === 4 && pieces[1] === 'frames' && BV_PART_RE.test(pieces[2])
        ? pieces[0] + '/' + pieces[2] : null;
};
const AT_FRAME_SHAPE = new RegExp(`^${FRAME_SHAPE_SRC.atTime}$`, 'i');
function genFileVersion(root, path, withContent = true) {
    try {
        const name = relative(root.real, path);
        if (realpathSync.native(path) !== join(root.real, name))
            return null;
        const statKey = (st) => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('|');
        const st = lstatSync(path, { bigint: true });
        if (!st.isFile())
            return null;
        const key = statKey(st);
        if (!withContent)
            return { key, bytes: Number(st.size) };
        const sha = contentFp(path, 64);
        if (sha === null || statKey(lstatSync(path, { bigint: true })) !== key)
            return null;
        return { key: key + '|' + sha, sha, bytes: Number(st.size) };
    }
    catch {
        return null;
    }
}
/**
 * 分 P 直属 meta.json 是不是「这份源的身份凭据」——只在同 P 真有源、且该源在账本里有写入记录时成立。
 *
 * 不能凭目录给同名文件认定归属。无源时用户自行放置的 meta.json 也可能同名，
 *   一律保护等于把用户自己的笔记当成我们的凭据，还让 --scope-extra 删不掉它。
 *
 * 判据三层，逐层短路：
 *   1. pN/source.mp4 必须存在且是普通文件（没有源就谈不上「源的凭据」）；
 *   2. pN/meta.json 必须是我们的 v2 账本（ledgerVersion===2 且 writes 是对象）；
 *   3. writes[resolve(source.mp4)] 必须有 bytes+sha256，且当前 size 与记录相符。
 *
 * **刻意不调 ownsWrite**：它要 readFileSync 整份源算 sha256，列一个视频就要读几百 MB。
 *   这里只核 size——被替换的源 size 多半就变了；size 恰好相同的情形留给删除侧
 *   （sharedSourceDeletionDecision / sourceProvenState）按原保守判据处理，不在这里扩权。
 *   缺失、异常、旧版账本一律返回 false：维持原来的 extra 身份，不新增自动删除，也不扩展身份体系。
 */
function partOwnsSource(pnDir) {
    const mp4 = join(pnDir, 'source.mp4');
    let st;
    try {
        st = lstatSync(mp4);
    }
    catch {
        return false;
    }
    if (!st.isFile())
        return false;
    let meta;
    try {
        meta = JSON.parse(readFileSync(join(pnDir, 'meta.json'), 'utf8'));
    }
    catch {
        return false;
    }
    if (!meta || meta.ledgerVersion !== 2 || !meta.writes || typeof meta.writes !== 'object')
        return false;
    const rec = meta.writes[resolve(mp4)];
    if (!rec || typeof rec.bytes !== 'number' || typeof rec.sha256 !== 'string')
        return false;
    return st.size === rec.bytes;
}
function genHasAsrEnd(path) {
    let fd;
    try {
        fd = openSync(path, 'r');
        const tail = Buffer.alloc(64);
        const size = lstatSync(path).size;
        const n = readSync(fd, tail, 0, tail.length, Math.max(0, size - tail.length));
        return tail.subarray(0, n).toString('utf8').trimEnd().endsWith(ASR_CACHE_END);
    }
    catch {
        return false;
    }
    finally {
        if (fd !== undefined)
            closeSync(fd);
    }
}
function genJson(file) {
    try {
        return file ? JSON.parse(readFileSync(file.path, 'utf8')) : null;
    }
    catch {
        return null;
    }
}
function lockCanBeReclaimed(owner, sourceDownload = false) {
    const c = classifyLock(owner);
    // 源下载锁由清理方接管：死 pid / 过期 / 坏锁都可回收；活锁仍不列入（路由 lockState 也会拒绝）。
    // 其余任务锁保持原口径：只收已退出持有者的 dead-pid 锁。
    return sourceDownload ? c.state !== 'live' : c.why === 'dead-pid';
}
function sourceDownloadLockReclaimable(path, ttlMs) {
    const s = inspectSourceDownloadLock(path, ttlMs);
    return s.state === 'stale' || s.state === 'corrupt';
}
function genListFiles(root, dir, records, skipped, family, dirs, ttlMs) {
    let entries;
    try {
        entries = readdirSync(dir, { withFileTypes: true });
    }
    catch {
        skipped.push({ kind: 'unreadable', name: scopeLocalName(root, dir), why: '目录读不全，已保留' });
        return;
    }
    for (const entry of entries) {
        const path = join(dir, entry.name);
        const name = scopeLocalName(root, path);
        // 结果目录只取平铺的工具回答，避开 _misc 的状态文件和其他内容。
        if (family === 'other' && name.startsWith('_') &&
            (!entry.isFile() || !PROVEN_TOOL_TXT_RE.test(entry.name)))
            continue;
        if (entry.name === CACHE_MARK)
            continue;
        // 批次锁与共享源锁由清理方接管并释放。其余任务锁只收已经退出的持有者。
        const taskLock = entry.name.endsWith('.lock');
        const sourceDownload = family === 'gen' && entry.name === SOURCE_DOWNLOAD_LOCK;
        if (taskLock && (!entry.isFile() || entry.name === '.lock' || entry.name === '.source.lock' ||
            !entry.name.startsWith('.')))
            continue;
        if (sourceDownload) {
            // 源下载锁：只有 stale / 超过写入宽限的 corrupt 可回收；live 排除（由 guard 挡），
            // pending（刚建好还在写）与 unreadable（临时读失败）也保守排除，不能当坏锁收走。
            if (!sourceDownloadLockReclaimable(path, ttlMs)) {
                const s = inspectSourceDownloadLock(path, ttlMs);
                if (s.state !== 'absent') {
                    skipped.push({ kind: s.state === 'live' ? 'locked' : 'unreadable', name,
                        why: s.state === 'live' ? '源下载任务正在运行，已保留'
                            : s.state === 'pending' ? '源下载锁刚创建、仍在写入，已保留'
                                : s.state === 'unreadable' ? '源下载锁存在但读不出来，已保留' : '源下载锁已变化，已保留' });
                }
                continue;
            }
        }
        else if (taskLock && !lockCanBeReclaimed(readLock(path), false))
            continue;
        if (entry.isDirectory() && genDirectoryIdentity(path, path)) {
            genListFiles(root, path, records, skipped, family, dirs, ttlMs);
            continue;
        }
        const pieces = name.split('/');
        if (family === 'bv' && entry.isFile() && pieces.length === 4 && pieces[1] === 'frames' &&
            BV_PART_RE.test(pieces[2]) && entry.name === 'source.mp4') {
            // 共享源无需归属匹配。预览和清理核对同一物理文件、长度及纳秒时间，避免读完整视频。
            const version = genFileVersion(root, path, false);
            if (version)
                records.set(name, { name, path, ...version, protected: true, sharedSource: true, family, keptKind: 'source',
                    keptWhy: '下次抽帧不用重下；只保护它不被 clean --scope 删掉（任何层级都不删）。要清：不带 --scope 的普通 clean（连整个单元一起清），或面板「清空此视频全部缓存」取消勾选「保留共享源视频」，或面板按项勾选这个源（需同时勾选它的依赖批次）' });
            else
                skipped.push({ kind: 'unreadable', name, why: '共享源身份读不出来，已保留' });
            continue;
        }
        const version = entry.isFile() ? genFileVersion(root, path) : null;
        if (version)
            records.set(name, { name, path, ...version, taskLock, sourceDownload, family });
        else
            skipped.push({ kind: entry.isFile() || entry.isDirectory() ? 'unreadable' : 'design', name,
                why: '无法核实普通文件或物理位置，已保留' });
    }
    dirs?.push(dir);
}
function scopedLedger(meta) {
    if (meta?.ledgerVersion !== 2 || !Array.isArray(meta.files) ||
        (meta.boundFiles !== undefined && !Array.isArray(meta.boundFiles)))
        return null;
    const rows = meta.files;
    return { meta: meta, registered: new Set(rows.map((row) => row?.name)),
        bound: new Map((meta.boundFiles || []).filter((row) => typeof row?.name === 'string').map((row) => [row.name, row])) };
}
function matchesBinding(file, binding, dir, meta) {
    return typeof binding?.dir === 'string' && (resolve(binding.dir) === dir || (meta && priorExport(dir, basename(file.path), meta))) &&
        binding.bytes === file.bytes && binding.sha256 === file.sha;
}
function classifyScopedBatch(batch, records, skipped, contract) {
    const files = [...records.values()].filter((record) => dirname(record.path) === batch.path);
    const manifestFile = records.get(batch.name + '/manifest.json');
    const metaFile = records.get(batch.name + '/meta.json');
    const manifest = genJson(manifestFile);
    const ledger = scopedLedger(genJson(metaFile));
    const { validManifest, acceptsFrame, canBind = true } = contract(manifest);
    const listed = new Set(validManifest && Array.isArray(manifest?.files) ? manifest.files : []);
    const frames = files.filter((file) => acceptsFrame(basename(file.path)));
    for (const frame of frames) {
        const name = basename(frame.path);
        const binding = ledger?.bound.get(name);
        if (binding) {
            if (canBind && ledger.registered.has(name) && matchesBinding(frame, binding, batch.path)) {
                frame.kind = 'frames';
            }
        }
        else if ((!metaFile || ledger) && listed.has(name)) {
            // 旧版逐名清单能指向实际产物。只有数量的清单不授予成员归属。
            frame.kind = 'frames';
        }
    }
    const usesCredentials = (name) => acceptsFrame(name) || ledger?.registered.has(name);
    for (const file of [validManifest && manifestFile, ledger && metaFile]) {
        if (!file)
            continue;
        if (files.every((item) => !usesCredentials(basename(item.path)) || item.kind === 'frames')) {
            file.kind = 'frames';
            file.credentialFor = { dir: batch.path, usesCredentials };
        }
        else {
            file.protected = true;
            skipped.push({ kind: 'design', name: file.name, why: '仍有未证帧，保留批次凭证' });
        }
    }
}
// 通用 URL 的正文、边界副本和 JSON 由 printText 在实际落点登记。
// 兼容曾经和 _tasks 并列存放的 gen- 目录。仅当登记的内容全部可删才清理其账本。
function classifyTextOutputs(unit, records) {
    classifyTextLedger(unit.name, unit.path, records, basename(unit.path));
    // 重跑遇到用户改过的正文时，改道副本由 safe-output 目录自己的账本登记。
    classifyTextLedger(unit.name + '/safe-output', join(unit.path, 'safe-output'), records);
}
function classifyTextLedger(prefix, dir, records, tag) {
    const metaFile = records.get(prefix + '/meta.json');
    const meta = genJson(metaFile);
    const ledger = scopedLedger(meta);
    if (!ledger || (tag && meta?.bv !== tag))
        return;
    for (const name of ledger.registered) {
        const file = records.get(prefix + '/' + name);
        if (file && dirname(file.path) === dir && matchesBinding(file, ledger.bound.get(name), dir))
            file.kind = 'artifacts';
    }
    const usesCredentials = (name) => ledger.registered.has(name);
    if ([...records.values()].some((file) => dirname(file.path) === dir &&
        usesCredentials(basename(file.path)) && !file.kind)) {
        metaFile.protected = true;
        return;
    }
    metaFile.kind = 'artifacts';
    metaFile.credentialFor = { dir, usesCredentials };
}
// 转写临时文件用生产进程的 PID 命名。本地 WAV 在取得转写锁前就已写入。
function classifyTranscriptionTemp(unit, file) {
    if (dirname(file.path) !== unit.path)
        return;
    const tag = basename(unit.path);
    const leaf = basename(file.path);
    if (file.taskLock && leaf === '.' + tag + '.lock')
        file.kind = 'artifacts';
    if (!leaf.startsWith(tag + '-'))
        return;
    const temp = /^(\d+)\.(?:asr\.tmp|wav)$/.exec(leaf.slice(tag.length + 1));
    if (!temp)
        return;
    if (pidAlive(Number(temp[1])))
        file.protected = true;
    else
        file.kind = 'artifacts';
}
function genClassifyUnit(unit, records, skipped) {
    classifyTextOutputs(unit, records);
    const knownSources = new Set(unit.members.sources.map((it) => it.path));
    const sourceName = /^(?:video\.(?:mp4|webm|mkv|mov|m4v|flv|3gp|ts|avi)|audio\.(?:wav|m4a|aac|opus|ogg|webm|mp3|flac))(?:\.part)?$/i;
    const asrTail = /^-small-(?:[a-f0-9]{8}|noscript)\.txt$/i;
    for (const file of records.values()) {
        classifyTranscriptionTemp(unit, file);
        const leaf = basename(file.path);
        if (dirname(file.path) === unit.path && PROVEN_TOOL_TXT_RE.test(leaf) && !isHeldArtifactName(leaf))
            file.kind = 'artifacts';
        if (dirname(file.path) === unit.path && leaf.startsWith(unit.tag) &&
            asrTail.test(leaf.slice(unit.tag.length)) && genHasAsrEnd(file.path))
            file.kind = 'asr';
        if (knownSources.has(dirname(file.path)) && sourceName.test(leaf))
            file.kind = 'sources';
        if (knownSources.has(dirname(file.path)) && file.taskLock && leaf === '.source-download.lock')
            file.kind = 'artifacts';
    }
    for (const batch of unit.members.frames) {
        classifyScopedBatch(batch, records, skipped, (manifest) => genBatchContract(unit, batch, manifest));
    }
}
function genBatchContract(unit, batch, manifest) {
    return {
        validManifest: manifest?.ok === true && manifest.tag === unit.tag && Number.isFinite(manifest.step) &&
            manifest.step > 0 && genBatchName(manifest.step) === basename(batch.path),
        acceptsFrame: frameMembers('local', { tag: unit.tag }).accept,
    };
}
function bvBatchContract(unit, part, batch, manifest) {
    const tag = basename(batch.path);
    const matches = manifest?.ok === true && manifest.bv === unit.bv && manifest.p === Number(part.leaf.slice(1));
    if (tag === 'peek')
        return { validManifest: matches, acceptsFrame: frameMembers('peek').accept };
    if (tag.startsWith('at-')) {
        const times = manifest?.times;
        const validManifest = matches && Array.isArray(times) && times.length > 0 &&
            times.every((time) => Number.isFinite(time) && time >= 0) &&
            (tag === atDirTag(times) || tag === `at-${times.length}p`);
        const names = validManifest ? new Set(frameMembers('at', { times }).names(0)) : null;
        return { validManifest, acceptsFrame: (name) => names ? names.has(name) : AT_FRAME_SHAPE.test(name),
            canBind: validManifest };
    }
    return { validManifest: matches && (manifest.times == null) && Number.isFinite(manifest.step) &&
            manifest.step > 0 && tag === `${manifest.scene === true ? 'scene-' : ''}${manifest.step}s`,
        acceptsFrame: frameMembers('bv', { bv: unit.bv }).accept };
}
function bvSubdirs(root, parent, pattern) {
    if (!genDirectoryIdentity(parent, parent))
        return [];
    let entries;
    try {
        entries = readdirSync(parent, { withFileTypes: true });
    }
    catch {
        return [];
    }
    return entries.filter((entry) => entry.isDirectory() && pattern.test(entry.name)).map((entry) => {
        const path = join(parent, entry.name);
        return { leaf: entry.name, name: scopeLocalName(root, path), path };
    });
}
// BV 字幕写端只会改道到 safe-output 或它的数字落点（从 2 起）。
// 复用本次 scope 已核过物理位置的文件清单；不扫描其他目录，也不凭文件名认领。
function classifyBvSafeText(unit, records) {
    const prefix = unit.name + '/safe-output/';
    for (const receipt of records.values()) {
        if (!receipt.name.startsWith(prefix) ||
            !/^(?:(?:[2-9]|[1-9]\d+)\/)?meta\.json$/.test(receipt.name.slice(prefix.length)))
            continue;
        const ledger = scopedLedger(genJson(receipt));
        if (!ledger)
            continue;
        const dir = dirname(receipt.path);
        for (const row of ledger.meta.files) {
            const leaf = row?.name;
            if (typeof leaf !== 'string' || !/^text(?:-p(?:[2-9]|[1-9]\d+))?(?:\.txt|\.wrapped\.txt|\.json)$/.test(leaf))
                continue;
            const file = records.get(receipt.name.slice(0, -'meta.json'.length) + leaf);
            const binding = ledger.bound.get(leaf);
            if (!file || dirname(file.path) !== dir || binding?.dir !== dir ||
                row.bytes !== file.bytes || !matchesBinding(file, binding, dir))
                continue;
            file.kind = 'artifacts';
            file.safeTextLedger = receipt;
        }
    }
}
function bvScopes(root, unit, records, skipped) {
    classifyBvSafeText(unit, records);
    const rootMeta = genJson(records.get(unit.name + '/meta.json'));
    const scopes = [{ ...unit, scope: 'unit', title: typeof rootMeta?.title === 'string' ? rootMeta.title : '' }];
    const ledgers = new Map([[unit.path, scopedLedger(rootMeta)]]);
    const sheetDir = join(unit.path, 'sheets');
    ledgers.set(sheetDir, scopedLedger(genJson(records.get(unit.name + '/sheets/meta.json'))));
    const asrDir = join(unit.path, 'asr');
    const oldBook = genJson(records.get(unit.name + '/asr/meta.json'));
    const speechDirs = new Map(bvSubdirs(root, asrDir, BV_PART_RE).map(d => [d.path, { ...d, book: genJson(records.get(d.name + '/' + SPEECH_BOOK)) }]));
    const speechParts = new Map();
    const artifactPart = new RegExp(`^${unit.bv}-(p[1-9]\\d*)(?:[-.]|$)`);
    for (const file of records.values()) {
        const leaf = basename(file.path);
        const dir = dirname(file.path);
        if (ledgers.has(dir)) {
            const ledger = ledgers.get(dir);
            if (leaf === 'meta.json' && (ledger || (dir === unit.path && rootMeta?.bv === unit.bv))) {
                file.protected = true;
                file.keptKind = 'ledger';
                // 此元数据只在显式整单元清理时随单元删除。
                // 分范围的 `--scope` 保留它；普通 clean 与面板整视频清理会处理它。
                file.keptWhy = '`--scope` 不动它；普通 clean 与面板整视频会连它一起清';
                skipped.push({ kind: 'design', name: file.name, why: '保留视频元数据与其他产物的账本' });
            }
            else if (ledger?.registered.has(leaf) && matchesBinding(file, ledger.bound.get(leaf), dir, ledger.meta)) {
                file.kind = 'artifacts';
                file.part = isHeldArtifactName(leaf) && leaf.split('.')[1] === unit.bv ? leaf.split('.')[2] : artifactPart.exec(leaf)?.[1];
            }
        }
        else if (speechDirs.has(dir)) {
            const d = speechDirs.get(dir);
            file.part = d.leaf;
            if (speechMember(leaf, unit.bv, d.leaf))
                speechParts.set(d.leaf, dir);
            if (leaf === SPEECH_BOOK && publishedSpeechMember(dir, leaf, unit.bv, d.leaf)) {
                file.protected = true;
                file.keptKind = 'ledger';
                file.keptWhy = '分 P 清理保留写入账本；普通清理可随已证目录移除';
            }
            else if (speechMember(leaf, unit.bv, d.leaf) && sameSpeechBinding(d.book, dir, leaf, file.bytes, file.sha)) {
                file.kind = leaf.endsWith('.zero.wav') ? 'speechDiagnostics' : 'asr';
                file.speechReceipt = SPEECH_BOOK;
            }
        }
        else if (dir === asrDir) {
            const part = oldSpeechPart(unit.bv, leaf);
            if (part) {
                file.part = part;
                if (!speechParts.has(part))
                    speechParts.set(part, asrDir);
                if (sameSpeechBinding(oldBook, dir, leaf, file.bytes, file.sha)) {
                    file.kind = 'asr';
                    file.speechReceipt = 'meta.json';
                }
            }
        }
    }
    for (const part of bvSubdirs(root, join(unit.path, 'frames'), BV_PART_RE)) {
        speechParts.delete(part.leaf);
        // 分 P 直属的 meta.json 只有在「同 P 有源 + 有该源的写入记录」时才是身份凭据。
        //   无源时，同名 meta.json 可能是用户文件，不应认作插件写入凭据，
        //   否则 --scope-extra 会把它当作插件凭据保护起来。
        //   判据与 sourceProvenState 同源：读 meta.writes[resolve(source.mp4)] 且 ownsWrite 通过，
        //   也就是「这份源确实是我写的」。缺失、异常、旧版、被替换一律不保护，维持原来的 extra 身份。
        //   不新增自动删除，也不扩展身份体系，更不为列出视频去全盘读源（只读 pN 下这一份 meta）。
        const partMeta = records.get(part.name + '/meta.json');
        if (partMeta && dirname(partMeta.path) === part.path && !partMeta.protected && partOwnsSource(part.path)) {
            partMeta.protected = true;
            partMeta.keptKind = 'credential';
            partMeta.keptWhy = '这份源的归属凭据；删了之后源认不出是谁下的';
            skipped.push({ kind: 'design', name: partMeta.name, why: '保留共享源的身份凭据' });
        }
        scopes.push({ ...part, scope: 'part', includes: (file) => file.part === part.leaf });
        for (const batch of bvSubdirs(root, part.path, BV_BATCH_RE)) {
            classifyScopedBatch(batch, records, skipped, (manifest) => bvBatchContract(unit, part, batch, manifest));
            scopes.push({ ...batch, scope: 'batch' });
        }
    }
    for (const [leaf, anchor] of speechParts) {
        // Keep the user's existing part selector; its real identity is not a made-up frames directory.
        scopes.push({ name: unit.name + '/frames/' + leaf, leaf, path: anchor, anchorName: scopeLocalName(root, anchor),
            scope: 'part', includes: file => file.part === leaf });
    }
    return scopes;
}
const LOCAL_BATCH = /^local-[\w\u4e00-\u9fa5-]*-[a-f0-9]{12}-\d+(?:\.\d+)?s-v2$/;
function otherUnits(root) {
    const top = bvSubdirs(root, root.real, /^(?:_search|_hot|_misc|local-.*|gen-[a-f0-9]{10})$/);
    const batches = bvSubdirs(root, join(root.real, 'frames'), LOCAL_BATCH);
    return [...top.filter(({ name }) => !name.startsWith('local-') || LOCAL_UNIT.test(name)), ...batches];
}
function otherScopes(unit, records, skipped) {
    if (unit.name.startsWith('frames/')) {
        classifyScopedBatch(unit, records, skipped, (manifest) => ({
            validManifest: manifest?.ok === true && LOCAL_UNIT.test(manifest.tag) &&
                unit.leaf === `${manifest.tag}-${manifest.step}s-v2`,
            acceptsFrame: frameMembers('local', { tag: unit.leaf.replace(/-[\d.]+s-v2$/, '') }).accept,
        }));
        return [{ ...unit, scope: 'batch' }];
    }
    const local = LOCAL_UNIT.test(unit.name);
    if (unit.name.startsWith('gen-'))
        classifyTextOutputs(unit, records);
    for (const file of records.values()) {
        if (local)
            classifyTranscriptionTemp(unit, file);
        const leaf = basename(file.path);
        if (dirname(file.path) === unit.path && PROVEN_TOOL_TXT_RE.test(leaf) && !isHeldArtifactName(leaf))
            file.kind = 'artifacts';
        else if (local && leaf.startsWith(unit.name + '-') && leaf.endsWith('.txt') && genHasAsrEnd(file.path))
            file.kind = 'asr';
    }
    return [{ ...unit, scope: 'unit' }];
}
function scopedEntrySummary(scope, owned, extra, kept, fp) {
    // kept remains strings for CLI; keptDetails carries physical paths and bytes for panel.
    const details = kept.map((file) => {
        let bytes = file.bytes;
        if (bytes === undefined) {
            try {
                bytes = lstatSync(file.path).size;
            }
            catch {
                bytes = 0;
            }
        }
        return { name: file.name, path: file.path, bytes: Number(bytes) || 0 };
    });
    return scopedSummary(scope, owned, extra, details, fp);
}
/** CLI 已指定批次时，先用原布局规则定位，再读取该批次的正文。面板仍预览所有可选项。 */
function scopedBatchOf(root, unit, family, { part: partName, tag }) {
    if (family === 'gen') {
        const batch = unit.members.frames.find((entry) => basename(entry.path) === tag);
        return batch && { batch, contract: (manifest) => genBatchContract(unit, batch, manifest) };
    }
    const part = bvSubdirs(root, join(unit.path, 'frames'), BV_PART_RE).find((entry) => entry.leaf === partName);
    if (!part)
        return null;
    const batch = bvSubdirs(root, part.path, BV_BATCH_RE).find((entry) => entry.leaf === tag);
    return batch && { batch, contract: (manifest) => bvBatchContract(unit, part, batch, manifest) };
}
function readScopedPreview(dir, family, opts = {}) {
    const root = genDirectoryIdentity(dir);
    if (!root || !isOurCacheRoot(root.real))
        return { entries: [], foreign: [], skipped: [] };
    if (family === 'other' && !activeDedicatedRoot(root.real)) {
        return { entries: [], foreign: [], skipped: [{ name: dir, why: '无法确认当前专用缓存根，请重新打开面板' }] };
    }
    const now = Date.now();
    for (const [id, preview] of genPreviews)
        if (preview.expires <= now)
            genPreviews.delete(id);
    const fp = (family === 'bv' ? 'b2-' : 'g2-') + randomUUID();
    const preview = { family, root, mode: opts.mode, expires: now + GEN_PREVIEW_TTL,
        scopes: new Map(), extras: new Map(), sources: new Map(), batches: new Map() };
    const entries = [], foreign = [], skipped = [], sources = [];
    const units = family === 'other' ? otherUnits(root) : family === 'bv' ? bvSubdirs(root, root.real, BV_DIR_RE) : opts.unitName
        ? [genUnitOf(join(root.real, '_tasks'), basename(opts.unitName))].filter(Boolean) : listGenUnits(root.real);
    for (const unit of units) {
        if (opts.unitName && opts.unitName !== unit.name)
            continue;
        if (!genDirectoryIdentity(unit.path, join(root.real, ...unit.name.split('/'))))
            continue;
        if (family === 'bv')
            unit.bv = unit.name.slice(0, 12);
        const target = opts.batch ? scopedBatchOf(root, unit, family, opts.batch) : null;
        if (opts.batch && (!target || !genDirectoryIdentity(target.batch.path, join(root.real, ...target.batch.name.split('/')))))
            continue;
        const records = new Map();
        const unitSkipped = [];
        genListFiles(root, target?.batch.path || unit.path, records, unitSkipped, family, undefined, opts.ttlMs);
        const scanProblem = unitSkipped[0]?.why;
        let scopes;
        if (target) {
            classifyScopedBatch(target.batch, records, unitSkipped, target.contract);
            scopes = [{ ...target.batch, scope: 'batch' }];
        }
        else if (family === 'bv') {
            scopes = bvScopes(root, unit, records, unitSkipped);
        }
        else if (family === 'other') {
            scopes = otherScopes(unit, records, unitSkipped);
        }
        else {
            genClassifyUnit(unit, records, unitSkipped);
            scopes = [{ ...unit, scope: 'unit' }, ...unit.members.frames.map((batch) => ({ ...batch, scope: 'batch' }))];
        }
        skipped.push(...unitSkipped);
        const files = [...records.values()];
        // B-2：共享源（protected + sharedSource）进独立候选列表，不进 foreign/extra。
        //   只是候选，默认仍保留；只有 confirm 阶段逐项点选且依赖全在删除集才放行。
        const unitSources = [];
        for (const file of files) {
            if (file.sharedSource && family === 'bv') {
                // token 以 '|'+fp 结尾，confirm 阶段 token.split('|').at(-1) 才能取回 preview key
                const token = 's' + preview.sources.size + '|' + fp;
                const pnDir = dirname(file.path);
                const deps = sourceDependencies(pnDir, root);
                // pn 与 partLocalName 必须使用同一个物理键（`<实际目录名>/<pN>`）。
                //   旧版用 unit.bv + basename(pnDir)，旧标题目录 `BVxxx_标题` 下两者对不上，
                //   凭据计数漏掉两份 meta.json，面板待清理数字比执行端多算 2 个。纯 BV 目录两者相同。
                const entry = { name: file.name, bytes: file.bytes, key: file.key,
                    pn: partLocalName(file.name), token, deps: deps.map(({ name, batch, cause }) => ({ name, batch, cause })) };
                preview.sources.set(token, { file, entry, part: genDirectoryIdentity(pnDir, pnDir), deps });
                unitSources.push(entry);
                sources.push(entry);
                continue;
            }
            if (file.kind || file.protected)
                continue;
            const token = fp + ':' + preview.extras.size;
            preview.extras.set(token, file);
            foreign.push({ name: file.name, bytes: file.bytes, token });
        }
        for (const scope of scopes) {
            const identity = genDirectoryIdentity(scope.path, join(root.real, ...(scope.anchorName || scope.name).split('/')));
            if (scope.scope === 'batch') {
                preview.batches.set(scope.path, { path: scope.path, name: scope.name, identity });
            }
            if (!identity)
                continue;
            const inTree = (name) => name === scope.name || name.startsWith(scope.name + '/');
            const inside = files.filter((file) => inTree(file.name) || scope.includes?.(file));
            const owned = inside.filter((file) => file.kind);
            const extra = inside.filter((file) => !file.kind && !file.protected);
            const kept = inside.filter((file) => file.protected);
            const blocked = family === 'bv' && unitSkipped.find((item) => item.kind === 'unreadable' &&
                (inTree(item.name) || (scope.scope === 'part' && (item.name === unit.name + '/asr' ||
                    item.name === unit.name + '/meta.json' || item.name === unit.name + '/sheets/meta.json' ||
                    item.name.startsWith(`${unit.name}/asr/${unit.bv}-${scope.leaf}-`)))));
            if (!owned.length && !extra.length && !kept.length && !blocked)
                continue;
            const summary = scopedEntrySummary(scope, owned, extra, kept, fp);
            const choice = { summary, owned, identity, extra: new Set(extra), kept, blocked };
            if (family === 'bv' && scope.scope === 'unit' && !opts.unitName && isDedicatedRoot(root.real)) {
                // 同一批文件既可按原有归属点选，也可由用户单独确认清空这个物理目录。
                summary.video = { bv: unit.bv, title: scope.title, dir: identity.real,
                    blocked: scanProblem,
                    files: files.length, bytes: files.reduce((n, file) => n + file.bytes, 0),
                    sourceFiles: unitSources.length, sourceBytes: unitSources.reduce((n, file) => n + file.bytes, 0) };
                // 整视频清理选择保留共享源时，同一分 P 的身份凭据 meta.json 也保留，
                //   面板的待清理计数必须同步减掉它，否则显示的数字与磁盘不符。
                //   判据与 clearVideo 里那条剔除逻辑同源（partOwnsSource + 同 P 有保留的源）。
                //
                // 不能只用末级目录名识别分 P。`<BV>/notes/p1/meta.json` 与
                //   `<BV>/frames/p1/meta.json` 的 basename 都是 p1，前者会被算成共享源的凭据，
                //   于是 sourceCredentialFiles 多出一份、面板待清理数少算一份，而磁盘上它照旧被删。
                //   凭据只有一个形状：`<BV>/frames/<pN>/meta.json` 且该 pN 真有一份被保留的源。
                const keptPns = new Set(unitSources.map((entry) => entry.pn));
                const creds = files.filter((file) => basename(file.name) === 'meta.json' &&
                    keptPns.has(partLocalName(file.name)) && partOwnsSource(dirname(file.path)));
                summary.video.sourceCredentialFiles = creds.length;
                summary.video.sourceCredentialBytes = creds.reduce((n, file) => n + file.bytes, 0);
                choice.videoFiles = records;
            }
            preview.scopes.set(entryToken(summary), choice);
            entries.push(summary);
        }
    }
    genPreviews.set(fp, preview);
    if (genPreviews.size > GEN_PREVIEW_LIMIT)
        genPreviews.delete(genPreviews.keys().next().value);
    return { entries, foreign, skipped, sources };
}
/** 预览和确认共用冻结清单。旧版整树确认凭据需要重新预览。 */
export function genUnitPreview(dir, opts = {}) {
    return scopedPreview(dir, 'gen', opts);
}
export function otherUnitPreview(dir, opts = {}) {
    return scopedPreview(dir, 'other', opts);
}
export function bvUnitPreview(dir, opts = {}) {
    return scopedPreview(dir, 'bv', opts);
}
function scopedPreview(dir, family, opts) {
    const { entries, foreign, skipped, sources } = readScopedPreview(dir, family, opts);
    const totals = memberTotals(memberMap(entries));
    return { count: entries.length, ...totals,
        tokens: entries.map(entryToken), entries, foreign, skipped, sources };
}
export function genUnitScope(dir, scopeTag, opts = {}) {
    const fail = (why) => ({ ok: false, why, tokens: [] });
    const tag = String(scopeTag || '').trim();
    const [unit, frames, batch, ...rest] = tag.split('/');
    if (!/^gen-[\da-z]+$/i.test(unit) || (frames !== undefined &&
        (frames !== 'frames' || !batch || !GEN_BATCH_DIR_RE.test(batch) || rest.length))) {
        return fail('scope 必须是 gen- 单元名或 gen-xxx/frames/<step>s 帧批次');
    }
    if (!isOurCacheRoot(dir))
        return fail('不是一个带标记的缓存根，拒绝按 scope 清理');
    const preview = genUnitPreview(dir, { ...opts, unitName: '_tasks/' + unit, ...(batch ? { batch: { tag: batch } } : {}) });
    const entry = preview.entries.find((item) => item.name === '_tasks/' + tag);
    if (!entry)
        return fail('找不到可预览的通用 URL 单元或帧批次');
    return { ok: true, tokens: [entryToken(entry)], label: tag, entry };
}
export function bvUnitScope(dir, scopeTag, opts = {}) {
    const fail = (why) => ({ ok: false, why, tokens: [] });
    const tag = String(scopeTag || '').trim();
    const explicit = tag.startsWith('./');
    const [unit, frames, part, batch, ...rest] = (explicit ? tag.slice(2) : tag).split('/');
    if (!BV_DIR_RE.test(unit) || unit.includes('\\') || rest.length ||
        (frames !== undefined && (frames !== 'frames' || !BV_PART_RE.test(part || ''))) ||
        (batch !== undefined && !BV_BATCH_RE.test(batch)))
        return fail('scope 必须是 BV 目录名、BV/frames/pN 或 BV/frames/pN/<批次>');
    if (!isOurCacheRoot(dir))
        return fail('不是一个带标记的缓存根，拒绝按 scope 清理');
    let unitName = unit;
    if (!explicit && unit.length === 12) {
        const candidates = bvDirCandidates(dir, unit);
        if (candidates.length > 1)
            return fail(`同一 BV 有多个物理目录，请明确选择：${candidates.map((c) => './' + c.name).join('、')}`);
        unitName = candidates[0]?.name || unit;
    }
    const name = [unitName, frames, part, batch].filter((piece) => piece !== undefined).join('/');
    const preview = bvUnitPreview(dir, { ...opts, unitName, ...(batch ? { batch: { part, tag: batch } } : {}) });
    const entry = preview.entries.find((item) => item.name === name);
    if (!entry)
        return fail('找不到可预览的 BV 单元、分 P 或帧批次');
    const allowed = new Set(entry.contents.foreign);
    const available = new Map(preview.foreign.filter((file) => allowed.has(file.name)).map((file) => [file.name, file.token]));
    const extras = [...new Set(opts.extraNames || [])];
    const invalid = extras.find((item) => !available.has(item));
    if (invalid !== undefined)
        return fail(`额外文件不在本次所选范围的可选清单：${invalid}`);
    return { ok: true, tokens: [entryToken(entry)], extraTokens: extras.map((item) => available.get(item)), label: name, entry };
}
export function removeGenUnits(dir, opts = {}) {
    return removeScopedUnits(dir, 'gen', opts);
}
export function removeOtherUnits(dir, opts = {}) {
    return removeScopedUnits(dir, 'other', opts);
}
export function removeBvUnits(dir, opts = {}) {
    return removeScopedUnits(dir, 'bv', opts);
}
// 整视频只接受一个已预览的物理单元。批次锁和共享源锁复用普通清理，
// 用户授权的是该目录内的文件，含原本按归属清理时会留下的元数据和自放文件。
function clearVideo(root, scope, opts, result) {
    const { identity, summary, videoFiles } = scope;
    const { name } = summary;
    const changed = () => ({ kind: 'changed', name, why: '视频缓存已变化或无法核实，请重新预览' });
    const current = () => genDirectoryIdentity(identity.real, identity.real)?.key === identity.key;
    const dirs = [];
    const remove = (ownedLocks) => {
        if (!current())
            return changed();
        const state = bvScopeLockState(root.real, name, opts.ttlMs, { ownedLocks });
        if (state.state !== 'free' || ('live' in state && state.live)) {
            return { kind: ('live' in state && state.live) ? 'locked' : 'unreadable', name, why: '视频正在使用或锁状态读不全，请稍后重试' };
        }
        const records = new Map();
        const skipped = [];
        genListFiles(root, identity.real, records, skipped, 'bv', dirs, opts.ttlMs);
        if (skipped.length)
            return skipped[0];
        if (records.size !== videoFiles.size)
            return changed();
        const files = [];
        const keptSourceDirs = new Set();
        for (const file of records.values()) {
            if (videoFiles.get(file.name)?.key !== file.key)
                return changed();
            if (opts.videoAction === 'keep-source' && file.sharedSource) {
                result.keptFiles.push(file.name);
                // 这条路径不走下面的 applyKept（clearVideo 直接 return），保留原因在这里补齐，
                //   否则「按选择保留」的共享源会掉进 extra 组被说成「自行放入或未证文件」。
                result.keptReasons ??= [];
                result.keptReasons.push({ name: file.name, kind: 'source', why: '按选择保留（面板里取消勾选「保留共享源视频」就会删）' });
                keptSourceDirs.add(dirname(file.name));
            }
            else
                files.push({ ...file, rel: file.name });
        }
        // 只留源、不留身份记录会影响后续复用：
        //   源留下、meta.json 被删，sourceProvenState 从 proven 掉成 unproven，
        //   之后这份源认不出是谁下的。所以「保留所选源」必须连同该 P 的凭据一起保留。
        //   判据与 bvScopes 同源（partOwnsSource），只在同 P 真有源且有写入记录时成立；
        //   用户自放的同名 meta.json 不受影响，照旧跟着删。
        //   反向也明确：videoAction==='clear' 时源与凭据都在 files 里，一起清掉。
        if (keptSourceDirs.size) {
            for (let i = files.length - 1; i >= 0; i--) {
                const file = files[i];
                if (basename(file.name) !== 'meta.json' || !keptSourceDirs.has(dirname(file.name)))
                    continue;
                if (!partOwnsSource(dirname(file.path)))
                    continue;
                files.splice(i, 1);
                result.keptFiles.push(file.name);
                result.keptReasons ??= [];
                result.keptReasons.push({ name: file.name, kind: 'credential', why: '这份源的归属凭据，源还在就必须留着' });
            }
        }
        // 不另把单元名作为一条汇总保留项加入 skipped；
        //   单元汇总会额外计入一项，而 N 个真实文件已逐项进了 keptFiles，导致回执里同批文件
        //   被数两遍（实测 4 个文件报 5 项），面板数与磁盘对不上。逐项原因 keptReasons 已经写全，
        //   这条汇总没有任何独立信息，删掉后 retained 才是真实文件数。
        result.files = result.plannedFiles = files.length;
        const bytes = files.reduce((n, file) => n + file.bytes, 0);
        result.plan.push({ name, files: files.length, bytes });
        if (result.dryRun) {
            result.bytes = bytes;
            return;
        }
        const removed = deletePaths(files, { mode: result.mode, root: root.real, probe: opts.probe,
            beforeRemove: (file) => {
                if (current() && stillMatchesPreview(root, file))
                    return true;
                result.skipped.push({ ...changed(), name: file.name });
                return false;
            } });
        recordScopeRemoval(result, removed, 'bv');
    };
    if (summary.video.blocked)
        result.skipped.push({ kind: 'unreadable', name, why: summary.video.blocked });
    else if (!current())
        result.skipped.push(changed());
    else {
        const retained = withBvFrameLocks(root.real, identity.real, name, opts.ttlMs, remove, { wholeVideo: true });
        if (retained)
            result.skipped.push(retained);
        else if (!result.dryRun && current())
            pruneDeletedDirs(dirs.filter((dir) => entryInsideDedicatedRoot(identity.real, dir)));
    }
    return result;
}
function stillMatchesPreview(root, file) {
    if (genFileVersion(root, file.path, !file.sharedSource)?.key !== file.key)
        return false;
    if (file.speechReceipt) {
        const dir = dirname(file.path), book = join(dir, file.speechReceipt);
        if (!genFileVersion(root, book, false) || !sameSpeechBinding(genJson({ path: book }), dir, basename(file.path), file.bytes, file.sha))
            return false;
    }
    if (file.safeTextLedger && genFileVersion(root, file.safeTextLedger.path)?.key !== file.safeTextLedger.key)
        return false;
    // 通用 URL 源目录里的文件：同类目录的源下载锁若处于 live/pending/unreadable，
    // 这份文件也不能删（即使调用方绕过外层 guard 传入了冻结 token）。
    if (file.family === 'gen') {
        const lockPath = join(dirname(file.path), SOURCE_DOWNLOAD_LOCK);
        if (existsSync(lockPath)) {
            const s = inspectSourceDownloadLock(lockPath, undefined);
            if (s.state === 'live' || s.state === 'pending' || s.state === 'unreadable')
                return false;
        }
    }
    if (!file.taskLock)
        return true;
    // 只有 gen 家族的 `.source-download.lock` 才按源锁口径回收；BV 同名的用户文件仍按任务锁 dead-pid。
    if (file.sourceDownload)
        return sourceDownloadLockReclaimable(file.path, undefined);
    return lockCanBeReclaimed(readLock(file.path), false);
}
function activeDedicatedRoot(dir) {
    return fullClearRootIdentity().ok && !activeRootMismatch(dir) && isDedicatedRoot(dir);
}
function removeScopedUnits(dir, family, opts) {
    const mode = opts.mode === 'recycle' || opts.mode === 'smart' ? 'recycle' : 'permanent';
    const dryRun = opts.dryRun === true;
    const result = { items: 0, files: 0, removedFiles: 0, plannedFiles: 0, bytes: 0, skipped: [], failed: [],
        dryRun, plan: [], mode, overflow: { count: 0, bytes: 0 }, recycled: [], direct: [], keptFiles: [],
        sources: [], sourceReport: [] };
    const stale = () => {
        result.skipped.push({ kind: 'changed', name: '(确认清单)', why: '无法核实预览的对象或删除方式，请重新预览' });
        return result;
    };
    const root = genDirectoryIdentity(dir);
    if (!root || !isOurCacheRoot(root.real) || !Array.isArray(opts.tokens) ||
        (opts.extraTokens !== undefined && !Array.isArray(opts.extraTokens)) ||
        (opts.sourceTokens !== undefined && !Array.isArray(opts.sourceTokens)))
        return stale();
    if (!opts.tokens.length)
        return result;
    const selected = [];
    const requestTime = Date.now();
    for (const token of new Set(opts.tokens)) {
        const preview = typeof token === 'string' ? genPreviews.get(token.split('|').at(-1)) : null;
        const scope = preview?.scopes.get(token);
        if (!preview || !scope || preview.family !== family || preview.expires <= requestTime || preview.root.key !== root.key ||
            (preview.mode && preview.mode !== mode))
            return stale();
        selected.push({ preview, scope });
    }
    if (family === 'bv' && selected.some(({ preview }) => preview !== selected[0].preview))
        return stale();
    if (family === 'other' && !activeDedicatedRoot(root.real))
        return stale();
    if (opts.videoAction !== undefined) {
        const { scope } = selected[0];
        if (family !== 'bv' || !['clear', 'keep-source'].includes(opts.videoAction) ||
            selected.length !== 1 || !scope.videoFiles || opts.extraTokens?.length || opts.sourceTokens?.length ||
            !activeDedicatedRoot(root.real))
            return stale();
        return clearVideo(root, scope, opts, result);
    }
    const extraSelection = new Map();
    for (const token of new Set(opts.extraTokens || [])) {
        const choice = selected.find(({ preview, scope }) => scope.extra.has(preview.extras.get(token)));
        if (!choice)
            return stale();
        extraSelection.set(token, choice.preview.extras.get(token));
    }
    // B-2：源 token 必须与所选 scope 来自同一份 preview，否则 stale。
    const sourceSelection = [];
    for (const token of new Set(opts.sourceTokens || [])) {
        const preview = typeof token === 'string' ? genPreviews.get(token.split('|').at(-1)) : null;
        const source = preview?.sources.get(token);
        if (!preview || !source || preview.family !== 'bv' || preview.expires <= requestTime ||
            preview.root.key !== root.key || (preview.mode && preview.mode !== mode) ||
            !selected.some((s) => s.preview === preview))
            return stale();
        sourceSelection.push(source);
    }
    const picked = new Map();
    const kept = new Set();
    // 保留原因表：name -> { kind, why }。keptFiles 只有一个字符串数组，
    //   但「保留」至少有四种互不相同的原因（共享源、身份凭据、单元账本、用户自放文件），
    //   CLI 和回执要能分开说，不能让一句「自行放入或未证文件」把四种混成一句谎。
    //   kind 是结构化分类（source / credential / ledger / extra），下游按它分组；
    //   不要去猜 why 的中文文案——那是展示层的东西，改一个字就会让分组错位。
    //   这里只记录原因，不参与任何删除判定。
    const keptReasons = new Map();
    const keep = (file, why, kind = 'extra') => {
        kept.add(file.name);
        if (!keptReasons.has(file.name))
            keptReasons.set(file.name, { kind, why: why });
    };
    const planScopes = new Map();
    const clearedScopes = [];
    const heldBatchLocks = new Map();
    const batchStatus = new Map();
    const bvScopeAvailable = (scope) => {
        const name = scope.summary.name;
        const ls = bvScopeLockState(root.real, name, opts.ttlMs, { ownedLocks: heldBatchLocks });
        if (('live' in ls && ls.live) || ls.state === 'locked') {
            result.skipped.push({ kind: 'locked', name, why: '所选范围有活动任务锁，等任务结束再清理' });
            return false;
        }
        if (scope.blocked || ls.state !== 'free') {
            result.skipped.push({ kind: 'unreadable', name, why: '所选范围读不全，已保留，请重新预览' });
            return false;
        }
        return true;
    };
    for (const { scope, preview } of selected) {
        const scopeName = scope.summary.name;
        if (genDirectoryIdentity(scope.identity.real, scope.identity.real)?.key !== scope.identity.key) {
            result.skipped.push({ kind: 'changed', name: scopeName, why: '所选目录已变化，请重新预览' });
            continue;
        }
        if (family === 'bv' && !bvScopeAvailable(scope))
            continue;
        if (family === 'other') {
            const ls = lockState(root.real, opts.ttlMs, { scopes: [{ root: scope.identity.real, maxDepth: 2 }] });
            if (ls.state !== 'free') {
                result.skipped.push({ kind: ('live' in ls && ls.live) ? 'locked' : 'unreadable', name: scopeName, why: '正在使用或读取不全，请稍后再试' });
                continue;
            }
        }
        result.plan.push(scope.summary);
        clearedScopes.push(scope);
        if (sourceSelection.length)
            planScopes.set(scopeName, scope);
        const add = (file) => {
            // 帧和凭证按预览时的生产批次归锁。批次直接点选的额外项也沿用该批次的锁。
            const batch = file.kind === 'frames' ? preview.batches.get(dirname(file.path))
                : scope.summary.scope === 'batch' ? preview.batches.get(scope.identity.real) : undefined;
            const previous = picked.get(file.name);
            if (previous) {
                if (previous.file.key !== file.key ||
                    (batch && previous.batch && batch.identity?.key !== previous.batch.identity?.key))
                    previous.conflicting = true;
                previous.batch ??= batch;
                return;
            }
            picked.set(file.name, { file, scope, batch });
        };
        for (const file of scope.owned)
            add(file);
        for (const file of scope.kept)
            keep(file, file.keptWhy, file.keptKind);
        for (const [token, file] of preview.extras) {
            if (!scope.extra.has(file))
                continue;
            if (extraSelection.has(token))
                add(file);
            else
                keep(file, '自放或未证文件；可加 --scope-extra 点名', 'extra');
        }
    }
    const sourceCandidates = [];
    const memberOutcomes = new Map();
    const batches = new Map();
    if (sourceSelection.length)
        for (const { file } of picked.values()) {
            const dir = dirname(file.path);
            if (!batches.has(dir))
                batches.set(dir, new Map());
            batches.get(dir).set(basename(file.path), file);
        }
    const coveringScopes = (name) => {
        const part = name.slice(0, name.lastIndexOf('/'));
        return [name, part, name.split('/')[0]].map((key) => planScopes.get(key)).filter((scope) => Boolean(scope));
    };
    const reportSourceRetention = (report, counterexamples) => {
        const causeKind = { lock: 'locked', unknown: 'unreadable', unreadable: 'unreadable', changed: 'changed' };
        const causeWhy = { lock: '有活动任务锁，等任务结束', unknown: '状态读不全',
            unreadable: '无法读取', changed: '预览后已变化或无法核实，请重新预览', retained: '还有未清理成员',
            isolated: '找不到依赖批次', 'not-selected': '未选中', failed: '有成员处置失败',
            overflow: '有成员因回收站空间不足而保留', 'source-overflow': '共享源超过回收站剩余容量' };
        report.reason = counterexamples[0].cause;
        const firstWhy = counterexamples[0];
        keep({ name: report.name }, firstWhy.cause === 'source-overflow' ? causeWhy[firstWhy.cause]
            : `依赖批次 ${firstWhy.batch || report.pn} ${causeWhy[firstWhy.cause] || firstWhy.cause}`, 'source');
        for (const { batch, cause } of counterexamples) {
            const why = cause === 'source-overflow' ? causeWhy[cause] : `依赖范围 ${batch || report.pn} ${causeWhy[cause] || cause}`;
            result.skipped.push({ kind: causeKind[cause] || 'design', name: report.name, why: `共享源已保留：${why}` });
        }
    };
    // canDelete 记录预演资格。真正的源处置还要等同 P 的成员和凭证处理完。
    for (const source of sourceSelection) {
        const { file, entry } = source;
        result.sources.push({ name: entry.name, pn: entry.pn, token: entry.token });
        const decision = checkSharedSource(root, source, opts.ttlMs, (dep, entries) => {
            if (!coveringScopes(dep.name).length)
                return 'not-selected';
            const members = batches.get(dep.identity.real);
            return entries.every((it) => it.isFile() && members?.has(it.name)) ? 'ok' : 'retained';
        });
        const report = { name: entry.name, pn: entry.pn, ...decision, removed: false, reason: null };
        result.sourceReport.push(report);
        if (decision.canDelete) {
            sourceCandidates.push({ file, source, report });
        }
        else {
            reportSourceRetention(report, decision.counterexamples);
        }
    }
    const blockSource = (report, counterexamples) => {
        report.executionCounterexamples = counterexamples;
        reportSourceRetention(report, counterexamples);
        return false;
    };
    const checkSourceBeforeRemove = ({ source, report }, lock) => {
        const decision = checkSharedSource(root, source, opts.ttlMs, (dep, entries) => {
            const status = batchStatus.get(dep.identity.real);
            if (status && status !== 'ready')
                return status;
            const covered = coveringScopes(dep.name).some(({ identity }) => genDirectoryIdentity(identity.real, identity.real)?.key === identity.key);
            if (!covered)
                return 'changed';
            const members = batches.get(dep.identity.real);
            for (const file of members?.values() || []) {
                if (file.credentialFor)
                    continue;
                const outcome = memberOutcomes.get(file.name);
                if (outcome !== 'removed')
                    return outcome === 'failed' || outcome === 'overflow' ? outcome : 'changed';
            }
            for (const it of entries) {
                const file = members?.get(it.name);
                if (!it.isFile() || !file?.credentialFor || genFileVersion(root, file.path)?.key !== file.key)
                    return 'changed';
            }
            return 'ok';
        }, new Map([[lock.f, lock]]));
        if (!decision.canDelete)
            return blockSource(report, decision.counterexamples);
        const owner = readLock(lock.f);
        if (owner?.pid === process.pid && owner.owner === lock.owner)
            return true;
        return blockSource(report, [{ name: report.name, batch: report.pn, cause: 'unreadable' }]);
    };
    const keptFiles = () => [...kept].filter((name) => !picked.has(name));
    // 回执侧只多一份「为什么留下」，不改 keptFiles 的字符串数组契约（面板与 CLI 都按名字集合消费它）。
    const applyKept = (names) => {
        result.keptFiles = names;
        result.keptReasons = names.filter((name) => keptReasons.has(name))
            .map((name) => ({ name, ...keptReasons.get(name) }));
        return result;
    };
    const files = [...picked.values()].sort((a, b) => Number(Boolean(a.file.credentialFor)) - Number(Boolean(b.file.credentialFor)));
    const applyLocks = new Map();
    const batchLocks = makeLocks({ ttlMs: opts.ttlMs });
    let heldSourceLock;
    const releaseSourceLock = () => {
        if (heldSourceLock)
            batchLocks.unlock(heldSourceLock);
        heldSourceLock = undefined;
    };
    const releaseBatchLocks = () => {
        for (const lock of heldBatchLocks.values())
            batchLocks.unlock(lock);
        heldBatchLocks.clear();
    };
    const batchLockStatus = ({ path, name, identity }) => {
        if (!identity || genDirectoryIdentity(path, path)?.key !== identity.key)
            return 'changed';
        // BV 仍核对该批次及同 P 的下载锁。晚启动的兄弟批次由各自的锁保护。
        if (family === 'bv') {
            const ls = bvScopeLockState(root.real, name, opts.ttlMs);
            if (('live' in ls && ls.live) || ls.state === 'locked')
                return 'lock';
            if (ls.state !== 'free')
                return 'unreadable';
        }
        const lock = batchLocks.tryLockSync(path, '.lock', { existingDir: true, processLifetime: true });
        if (!lock)
            return classifyLock(readLock(join(path, '.lock')), opts.ttlMs).state === 'live' ? 'lock' : 'unreadable';
        heldBatchLocks.set(lock.f, lock);
        return 'ready';
    };
    const batchAvailable = (batch) => {
        if (batchStatus.has(batch.path))
            return batchStatus.get(batch.path) === 'ready';
        const status = batchLockStatus(batch);
        batchStatus.set(batch.path, status);
        if (status === 'ready')
            return true;
        const report = {
            lock: { kind: 'locked', why: '所选批次有活动任务锁，等任务结束再清理' },
            changed: { kind: 'changed', why: '所选批次目录已变化，请重新预览' },
            unreadable: { kind: 'unreadable', why: '无法取得所选批次的锁，已保留，请重新预览' },
        };
        result.skipped.push({ ...report[status], name: batch.name });
        return false;
    };
    const checked = ({ file, scope, batch, conflicting }, applying) => {
        // 容量预检之后再抢锁；同批从最后的身份核对到凭证处置结束都持锁。
        if (applying && batch && !batchAvailable(batch))
            return false;
        if (conflicting || genDirectoryIdentity(root.real, root.real)?.key !== root.key ||
            genDirectoryIdentity(scope.identity.real, scope.identity.real)?.key !== scope.identity.key ||
            (!batch && (file.kind === 'frames' || scope.summary.scope === 'batch')) ||
            (batch && (!batch.identity || genDirectoryIdentity(batch.path, batch.path)?.key !== batch.identity.key)) ||
            !stillMatchesPreview(root, file)) {
            result.skipped.push({ kind: 'changed', name: file.name, why: '文件已变化或无法核实，已保留，请重新预览' });
            return false;
        }
        if (applying && !batch && family === 'bv') {
            if (!applyLocks.has(scope))
                applyLocks.set(scope, bvScopeAvailable(scope));
            if (!applyLocks.get(scope))
                return false;
        }
        if (applying && file.credentialFor) {
            const { dir: batchDir, usesCredentials } = file.credentialFor;
            try {
                if (!readdirSync(batchDir).some(usesCredentials))
                    return true;
            }
            catch { }
            result.skipped.push({ kind: 'design', name: file.name, why: '仍有依赖文件或无法检查，保留凭证' });
            return false;
        }
        return true;
    };
    // 同一个执行器按成员 → 凭证 → 源推进，回收容量按实际成功移出的字节连续扣减。
    const candidates = [...(dryRun ? files.filter((entry) => checked(entry, false)) : files), ...sourceCandidates];
    result.files = result.plannedFiles = candidates.length;
    if (dryRun) {
        result.items = result.plan.length;
        result.bytes = candidates.reduce((bytes, { file }) => bytes + file.bytes, 0);
        result.planned = candidates.map(({ file }) => ({ name: file.name, bytes: file.bytes }));
        applyKept(keptFiles().filter((name) => !sourceCandidates.some(({ file }) => file.name === name)));
        return result;
    }
    const onResult = sourceCandidates.length ? ({ selection }, outcome) => {
        const { file } = selection;
        const report = 'report' in selection ? selection.report : undefined;
        if (!report) {
            memberOutcomes.set(file.name, outcome);
            return;
        }
        releaseSourceLock();
        if (outcome === 'removed') {
            report.removed = true;
            kept.delete(file.name);
        }
        else if (outcome === 'overflow') {
            reportSourceRetention(report, [{ batch: report.pn, cause: 'source-overflow' }]);
        }
        else if (outcome === 'failed' || outcome === 'gone') {
            report.reason = outcome === 'gone' ? 'changed' : 'failed';
            if (outcome === 'gone')
                kept.delete(file.name);
            else
                keep({ name: file.name }, '处置失败，原样保留', 'source');
        }
    } : undefined;
    let removed;
    try {
        removed = deletePaths(candidates.map((entry) => ({ ...entry.file, rel: entry.file.name, selection: entry })), { mode, root: root.real, probe: opts.probe, ...(onResult ? { onResult } : {}), beforeRemove: ({ selection }) => {
                if (!('source' in selection))
                    return checked(selection, true);
                // 与读端的批次 → P 锁顺序相容。源阶段不持批次锁，不等待 P 锁。
                releaseBatchLocks();
                const { part } = selection.source;
                const { report } = selection;
                const blocked = (cause) => blockSource(report, [{ name: report.name, batch: report.pn, cause }]);
                if (!part || genDirectoryIdentity(part.real, part.real)?.key !== part.key)
                    return blocked('changed');
                heldSourceLock = batchLocks.tryLockSync(part.real, '.source.lock', {
                    existingDir: true, processLifetime: true, purpose: SOURCE_CLEAR_LOCK_PURPOSE,
                });
                if (!heldSourceLock) {
                    const owner = readLock(join(part.real, '.source.lock'));
                    return blocked(classifyLock(owner, opts.ttlMs).state === 'live' ? 'lock' : 'unreadable');
                }
                return checkSourceBeforeRemove(selection, heldSourceLock);
            } });
    }
    finally {
        releaseSourceLock();
        releaseBatchLocks();
    }
    if (family === 'gen') {
        // 只收实际移出的成员在所选范围内的父目录。事后再遍历整树会把正在抽帧的
        // 兄弟批次刚创建的空暂存目录也收走；其批次锁并不位于暂存目录内。
        const limits = new Set(clearedScopes.filter(({ identity: id }) => genDirectoryIdentity(id.real, id.real)?.key === id.key).map((scope) => scope.summary.name));
        const dirs = new Set();
        for (const name of [...removed.direct, ...removed.recycled]) {
            const parts = name.split('/').slice(0, -1);
            let rel = '', covered = false;
            for (const part of parts) {
                rel = rel ? rel + '/' + part : part;
                covered ||= limits.has(rel);
                if (covered)
                    dirs.add(join(root.real, rel));
            }
        }
        for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
            if (genDirectoryIdentity(dir, dir))
                pruneDeletedDirs([dir]);
        }
    }
    applyKept(keptFiles());
    recordScopeRemoval(result, removed, family);
    return result;
}
function recordScopeRemoval(result, removed, family) {
    result.items = result.removedFiles = removed.removed;
    result.bytes = removed.bytes;
    result.failed = removed.failed;
    result.recycled = removed.recycled;
    result.direct = removed.direct;
    result.overflow = removed.overflow;
    if (family !== 'gen')
        for (const name of removed.gone) {
            result.skipped.push({ kind: 'changed', name, why: '核对后文件已变化，请重新预览' });
        }
}
function sourceDependencies(pnDir, root) {
    let entries;
    try {
        entries = readdirSync(pnDir, { withFileTypes: true });
    }
    catch {
        return [{ name: scopeLocalName(root, pnDir), batch: basename(pnDir), cause: 'unreadable' }];
    }
    const deps = [];
    for (const e of entries) {
        if (!(e.isDirectory() || e.isSymbolicLink()) || !BV_BATCH_RE.test(e.name))
            continue;
        const path = join(pnDir, e.name);
        const identity = genDirectoryIdentity(path, path);
        deps.push({ name: scopeLocalName(root, path), batch: e.name, identity, cause: identity ? 'ok' : 'unreadable' });
    }
    return deps;
}
function checkSharedSource(root, source, ttlMs, batchCause, ownedLocks) {
    const { file, entry, part, deps } = source;
    const sourceCause = (cause) => sharedSourceDeletionDecision([{ name: file.name, batch: entry.pn, cause }]);
    if (genDirectoryIdentity(root.real, root.real)?.key !== root.key ||
        !part || genDirectoryIdentity(part.real, part.real)?.key !== part.key)
        return sourceCause('changed');
    const sourceChanged = genFileVersion(root, file.path, false)?.key !== file.key;
    const ls = bvScopeLockState(root.real, scopeLocalName(root, part.real), ttlMs, { ownedLocks });
    if (('live' in ls && ls.live) || ls.state === 'locked')
        return sourceCause('lock');
    if (ls.state !== 'free' || ('truncated' in ls && ls.truncated))
        return sourceCause('unknown');
    if (!deps.length)
        return sourceCause('isolated');
    const current = new Map(sourceDependencies(part.real, root).map((dep) => [dep.name, dep]));
    if (current.has(scopeLocalName(root, part.real)))
        return sourceCause('unreadable');
    const checked = deps.map((dep) => {
        const now = current.get(dep.name);
        current.delete(dep.name);
        if (dep.cause !== 'ok' || now?.cause === 'unreadable')
            return { ...dep, cause: 'unreadable' };
        if (now?.identity?.key !== dep.identity.key)
            return { ...dep, cause: 'changed' };
        const batchDir = dep.identity.real;
        let entries;
        try {
            entries = readdirSync(batchDir, { withFileTypes: true });
        }
        catch {
            return { ...dep, cause: 'unreadable' };
        }
        // 锁已按整个 P 核过；标记与普通锁文件不依赖源。目录和链接不能冒充这两类文件。
        const members = entries.filter((it) => !(it.isFile() && (it.name === CACHE_MARK || it.name.endsWith('.lock'))));
        return { ...dep, cause: batchCause(dep, members) };
    });
    for (const dep of current.values())
        checked.push({ ...dep, cause: dep.cause === 'ok' ? 'changed' : dep.cause });
    if (sourceChanged)
        checked.push({ name: file.name, batch: entry.pn, cause: 'changed' });
    return sharedSourceDeletionDecision(checked);
}
function dirEntries(dir) { return readdirSync(dir, { withFileTypes: true }); }
