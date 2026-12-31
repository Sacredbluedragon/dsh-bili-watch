/// <reference path="./lib/host-native-node.d.ts" />
import { createHostState } from './lib/host-state.mjs';
import { createDownloadStore, downloadProgress, beforeRecheck } from './lib/host-download-store.mjs';
import { createRuntimeProbes, SnapshotFence } from './lib/host-runtime-probes.mjs';
import { createDepsMigration } from './lib/deps-migration.mjs';
import { createHostEntries, bootHost } from './lib/host-entry.mjs';
import { registerPanelRoute as mountPanelRoute } from './lib/host-http.mjs';
import { panelStatus } from './lib/host-panel-status.mjs';
import { panelActions } from './lib/host-panel-actions.mjs';
import { createHostRunner } from './lib/host-run.mjs';
import { createHostResultStore } from './lib/host-result-store.mjs';
import { renderSDKHostResult } from './lib/host-delivery.mjs';
import { realpathSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { requestDownload, stepsForTarget, claimDownload } from './lib/download-action.mjs';
import { startHostDownload } from './lib/host-download.mjs';
import { dependencyPanelSnapshot } from './lib/dependency-panel.mjs';
import { runSpawn, runExecFileSync } from './lib/exec.mjs';
import { SLASH_COMMAND_NAMES } from './lib/host-commands.mjs';
import { isWin, cudaRuntimeSupported } from './lib/platform.mjs';
import { isBareCommand, selectFfmpegAsync, statusOfExecResult } from './lib/ffmpeg-policy.mjs';
import { resolveProjRoot, pyEnvPlan, OCR_IMPORT_CODE } from './lib/py-env-plan.mjs';
import { searchOrderHelp } from './lib/list-input.mjs';
import { FLAGS } from './lib/params.mjs';
import { toolParameters } from './lib/tool-schema.mjs';
import { slashOutputHint } from './lib/output-contract.mjs';
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeSync, writeFileSync } from 'node:fs';
import { appendBoundedLog } from './lib/log-tail.mjs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirStat } from './lib/cache-facts.mjs';
import { DELETE_MODES } from './lib/recycle.mjs';
import { modelRow, MODEL_EXPECTED_MB } from './lib/model-integrity.mjs';
import { inspectManagedModel, removeManagedModel, otherModelCopies, listKeptModelEntries } from './lib/model-delete.mjs';
import { UA, REF } from './lib/consts.mjs';
import { sanitizeLogLine, sanitizeWhy, sanitizeDiagText } from './lib/diag.mjs';
import { depsPaths, readPluginVersion, resolveDepsDir, DEPS_LOCK_NAME, depsLockFile } from './lib/plugin-paths.mjs';
import { inspectDepsLockFile } from './lib/deps-lock.mjs';
import { downloadGate } from './lib/download-action.mjs';
import { credentialResidue } from './lib/dep-actions.mjs';
import { requestDelete, deleteGate, deleteBusyWhy as targetBusyWhy } from './lib/delete-protocol.mjs';
import { performDelete, deleteResidue } from './lib/delete-targets.mjs';
import { managedCuda } from './lib/delete-cuda-install.mjs';
import { writeJsonAtomic } from './lib/config.mjs';
import { archiveStatusSummary, cacheDir, initDiagnostic, defaultLogsRoot, videoDir } from './lib/cache-path.mjs';
import { randomUUID } from 'node:crypto';
import { getSystemErrorName } from 'node:util';
import { setTimeout } from 'node:timers';
import { execPath, env, pid, versions, kill } from 'node:process';
import { warn, error } from 'node:console';
import { adoptLegacyCred, fillBuvids, missingCredFields, pickLoginCookies, readCred } from './lib/cred.mjs';
import { jget as biliJget, headersFor as biliHeadersFor } from './lib/bili-api.mjs';
import { createHostLogin, checkHostLogin } from './lib/login-host.mjs';
import QRCode from 'qrcode';
import { installAutoHint } from './lib/auto-hint.mjs';
import { createHostCache } from './lib/host-cache.mjs';
const record = (e) => e && typeof e === 'object' ? e : null;
const errorFacts = (e) => { const v = record(e); return v ? { code: v.code, status: v.status, killed: v.killed === true, signal: v.signal, stderr: v.stderr, message: e instanceof Error ? e.message : v.message } : null; };
function asSignal(x) {
    if (x && typeof x === 'object' && 'aborted' in x && typeof x.aborted === 'boolean' && 'addEventListener' in x && typeof x.addEventListener === 'function' && 'removeEventListener' in x && typeof x.removeEventListener === 'function')
        return x;
    return null;
}
let defineTool = null;
try {
    const peerName = '@deepseek-ai/dsh-tools';
    const peer = await import(peerName);
    const define = record(peer)?.defineTool;
    if (typeof define === 'function')
        defineTool = define;
}
catch {
    defineTool = null;
}
let createUserMessage = null;
let boundContextSummary = null;
try {
    const peerName = '@deepseek-ai/dsh-llm';
    const peer = await import(peerName);
    const create = record(peer)?.createUserMessage, summarize = record(peer)?.boundContextSummary;
    if (typeof create === 'function')
        createUserMessage = create;
    if (typeof summarize === 'function')
        boundContextSummary = summarize;
}
catch {
    createUserMessage = null;
    boundContextSummary = null;
}
const HERE = dirname(fileURLToPath(import.meta.url));
const LOOK = join(HERE, 'lib', 'hosted-v1-look.mjs');
function copyTreeSync(src, dst) {
    const st = statSync(src);
    if (st.isDirectory()) {
        mkdirSync(dst, { recursive: true });
        for (const e of readdirSync(src, { withFileTypes: true }))
            copyTreeSync(join(src, e.name), join(dst, e.name));
    }
    else if (st.isFile()) {
        copyFileSync(src, dst);
    }
}
function migrationInventory(root) {
    const entries = new Map();
    const walk = (dir, prefix) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const key = prefix ? prefix + '/' + entry.name : entry.name, path = join(dir, entry.name), st = lstatSync(path);
            const kind = st.isDirectory() ? 'dir' : st.isFile() ? 'file' : st.isSymbolicLink() ? 'symlink' : 'other';
            let reachable = true;
            if (kind === 'symlink') {
                try {
                    statSync(path);
                }
                catch {
                    reachable = false;
                }
            }
            entries.set(key, { kind, size: st.size, reachable });
            if (kind === 'dir')
                walk(path, key);
        }
    };
    walk(root, '');
    return entries;
}
const { pref: DEPS_PREF, local: DEPS_LOCAL, movedMark: DEPS_MOVED_MARK } = depsPaths({ pluginRoot: HERE });
const state = createHostState(resolveDepsDir({ pluginRoot: HERE, mkdirPref: true }), {
    env: () => env, invalidate: () => invalidateDepsProbeCaches(), warn: m => pushWarn(m),
    warnRequest: m => warn('[bili-watch] ' + m),
});
const { snapshot: depsPathSnapshot, rebind: rebindDeps, depsCfg, syncDepsCfgChange, readTuning, writeTuning, tuningFallbackWarnings, uiCfg, writeUiCfg, cacheCfg, writeCacheCfg, writeDepsCfg, problemText: cfgProblemText } = state;
const DEPS_LOCK_FILE = depsLockFile();
function readDepsLock() {
    try {
        return record(JSON.parse(readFileSync(DEPS_LOCK_FILE, 'utf8')));
    }
    catch {
        return null;
    }
}
function acquireDepsLock(dir, target = 'deps-migration') {
    if (target !== 'deps-migration') {
        try {
            mkdirSync(dir, { recursive: true });
        }
        catch { }
    }
    try {
        mkdirSync(dirname(DEPS_LOCK_FILE), { recursive: true });
    }
    catch { }
    const mine = { pid: pid, startedAt: Date.now(), target };
    for (let i = 0; i < 3; i++) {
        try {
            writeFileSync(DEPS_LOCK_FILE, JSON.stringify(mine), { flag: 'wx' });
            return mine;
        }
        catch { }
        const info = inspectDepsLockFile(DEPS_LOCK_FILE);
        if (info.state === 'live' || info.state === 'pending' || info.state === 'unreadable')
            return null;
        if (info.state === 'absent')
            continue;
        try {
            const again = inspectDepsLockFile(DEPS_LOCK_FILE);
            if (again.state === info.state && (again.state === 'stale' || again.state === 'corrupt')) {
                rmSync(DEPS_LOCK_FILE, { force: true });
            }
        }
        catch { }
    }
    return null;
}
function releaseDepsLock(lock) {
    const mine = record(lock);
    // release only the matching tuple.
    if (!mine)
        return;
    try {
        const cur = readDepsLock();
        if (cur && cur.pid === mine.pid && cur.startedAt === mine.startedAt && cur.target === mine.target) {
            rmSync(DEPS_LOCK_FILE, { force: true });
        }
    }
    catch { }
}
const samePath = (a, b) => relative(resolve(a), resolve(b)) === '';
const nested = (a, b) => { const rel = relative(resolve(a), resolve(b)); return !rel || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel)); };
const migration = createDepsMigration({
    src: DEPS_LOCAL, dst: DEPS_PREF, mark: DEPS_MOVED_MARK, lockFile: DEPS_LOCK_FILE, lockName: DEPS_LOCK_NAME,
    active: () => state.snapshot().dir, selected: () => resolveDepsDir({ pluginRoot: HERE }), same: samePath, overlaps: (a, b) => nested(a, b) || nested(b, a),
    exists: p => { try {
        lstatSync(p);
        return true;
    }
    catch (e) {
        if (record(e)?.code === "ENOENT")
            return false;
        throw e;
    } },
    acquire: acquireDepsLock, release: releaseDepsLock, defer: (fn, ms) => setTimeout(fn, ms).unref(),
    inventory: migrationInventory, newDir: p => { mkdirSync(dirname(p), { recursive: true }); mkdirSync(p); }, copy: copyTreeSync,
    rename: renameSync, remove: p => rmSync(p, { recursive: true, force: true }),
    writeMark: (p, from) => writeFileSync(p, JSON.stringify({ at: new Date().toISOString(), from }), 'utf8'), bind: rebindDeps
});
const { schedule: scheduleDepsMigration, snapshot: depsMigrationSnapshot } = migration;
const cfgWarnings = [];
const pushWarn = (msg) => { if (msg && !cfgWarnings.includes(msg))
    cfgWarnings.push(msg); };
let toolsWarning = null;
const cache = createHostCache(state, pushWarn, () => env);
const maskAbs = cache.maskAbs;
function projDir() { return resolveProjRoot({ deps: state.snapshot().dir, env: env, cfg: depsCfg() }); }
function resolveCredPath() {
    return adoptLegacyCred({ shared: state.snapshot().sharedCred, legacy: state.snapshot().legacyCred }).path;
}
function pyEnv() { return pyEnvPlan({ deps: state.snapshot().dir, proj: projDir(), pluginRoot: HERE, win: isWin() }); }
function venvAsr() { return pyEnv().asr.python.candidates; }
function venvOcr() { return pyEnv().ocr.python.candidates; }
const runtimeProbes = createRuntimeProbes({
    execFileP, isWin, cudaRuntimeSupported, existsSync, statSync, dirname, join, readdirSync,
    readEntries: p => readdirSync(p, { withFileTypes: true }), dirStat
});
const dependencyFence = new SnapshotFence(runtimeProbes.epoch, syncDepsCfgChange);
async function resolveFfmpegInfo(opts = {}) {
    const raw = depsCfg().ffmpeg;
    const input = { env: env.BILI_WATCH_FFMPEG ?? "", config: typeof raw === "string" ? raw : "", depsDir: state.snapshot().dir, win: isWin() };
    return runtimeProbes.ffmpegInfo(JSON.stringify(input), opts.fresh === true, () => selectFfmpegAsync(input, { probe: async (candidate) => statusOfExecResult(await execFileP(candidate.bin, ['-version'], { timeout: 1200, windowsHide: true })) }));
}
function invalidateFfmpegPolicy() { runtimeProbes.invalidateFfmpeg(); }
function invalidateDepsProbeCaches() { runtimeProbes.invalidate(); }
async function resolveFfmpeg() {
    const info = await resolveFfmpegInfo();
    return info.selected ? info.selected.bin : '';
}
const SCRIPTS = join(HERE, 'scripts');
const { readDownloadFails, readInstallResults, persistInstallFails } = createDownloadStore(() => state.snapshot().dir);
const ESTIMATES = {
    ffmpeg: '约 94 MB',
    ytdlp: '约 17 MB',
    asr: '约 294 MB（venv）',
    ocr: '约 263 MB（venv）',
    model: `约 ${MODEL_EXPECTED_MB} MB`,
    cuda: isWin() ? '约 1.4 GB（下载）/ 约 2 GB（装完）' : '约 2.2 GB（pip 三个 wheel，Linux 版更大）',
};
const QR_GEN = 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate?source=main-fe-header';
const QR_POLL = (key) => 'https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=' + encodeURIComponent(key) + '&source=main-fe-header';
const SPI = 'https://api.bilibili.com/x/frontend/finger/spi';
const name = 'dsh-bili-watch';
const inject = ['commands', 'webServer', 'agents'];
const PLUGIN_VERSION = String(readPluginVersion(HERE));
const runLook = createHostRunner({
    script: LOOK, interpreter: { path: execPath, electron: Boolean(versions?.electron) },
    env: env, windows: isWin, spawn: runSpawn, execSync: runExecFileSync,
    kill: (pid, signal) => kill(pid, signal), error: message => error(message),
    readTuning, runsFile: () => join(defaultLogsRoot(), 'runs.jsonl'), videoDir, version: PLUGIN_VERSION,
});
const { persist: persistHostOutput, writeLastRun, readLastRun } = createHostResultStore({
    cacheDir, videoDir, lastRunFile: () => state.snapshot().lastRun, writeAtomic: writeJsonAtomic,
});
const LOGIN_NAV = 'https://api.bilibili.com/x/web-interface/nav';
const LOGIN_ANON_HEADERS = { 'User-Agent': UA, Referer: REF };
async function loginCheckOnce({ jgetImpl = biliJget, headersImpl = biliHeadersFor } = {}) {
    return checkHostLogin(() => readCred(resolveCredPath()), cred => jgetImpl(LOGIN_NAV, { headers: headersImpl(cred, { ua: UA, ref: REF, anon: LOGIN_ANON_HEADERS }) }));
}
const hostLogin = createHostLogin({
    generate: async () => {
        const r = await fetch(QR_GEN, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
        return r.json();
    },
    render: url => QRCode.toString(url, { type: 'svg', margin: 1, width: 220, errorCorrectionLevel: 'M' }),
    poll: async (key) => {
        const res = await fetch(QR_POLL(key), { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(8000) });
        const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
        let body = {};
        try {
            body = await res.json();
        }
        catch { }
        return { body, cookies };
    },
    prepare: cookies => fillBuvids(pickLoginCookies(cookies), { timeoutMs: 8000, ua: UA, spi: SPI }),
    save: jar => {
        mkdirSync(dirname(state.snapshot().sharedCred), { recursive: true });
        writeJsonAtomic(state.snapshot().sharedCred, {
            sessdata: jar.sessdata,
            bili_jct: jar.bili_jct || '',
            buvid3: jar.buvid3 || '',
            buvid4: jar.buvid4 || '',
            mid: jar.dedeuserid || '',
            note: '扫码登录（插件面板），只用于读取 AI 字幕',
            updatedAt: new Date().toISOString(),
        }, 2, { mode: 0o600 });
    },
});
async function loginQr() { return hostLogin.qr(); }
async function loginPollOnce(key) { return hostLogin.poll(key); }
function credState(p) {
    if (!existsSync(p))
        return { exists: false, state: 'missing', updatedAt: null, ageDays: null };
    try {
        const j = JSON.parse(readFileSync(p, 'utf8'));
        const raw = record(j)?.updatedAt;
        const t = typeof raw === 'string' && raw ? raw : new Date(statSync(p).mtimeMs).toISOString();
        const ageDays = Math.max(0, Math.floor((Date.now() - new Date(t).getTime()) / 86400000));
        const missing = missingCredFields(j);
        if (missing.length)
            return { exists: true, state: 'incomplete', missing, updatedAt: t, ageDays };
        return { exists: true, state: 'ok', updatedAt: t, ageDays };
    }
    catch {
        return { exists: true, state: 'unknown', updatedAt: null, ageDays: null };
    }
}
function pickFolderDialog() {
    return new Promise((resolve, reject) => {
        if (!isWin())
            return reject(new Error('folder picker is Windows only; set the path manually'));
        const outFile = join(tmpdir(), `bili-watch-pick-${Date.now()}.txt`);
        const script = [
            'Add-Type -AssemblyName System.Windows.Forms',
            '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
            '$d.Description = "bili-watch cache folder"',
            'if ($d.ShowDialog() -eq "OK") { [IO.File]::WriteAllText(\'' + outFile + '\', $d.SelectedPath, (New-Object Text.UTF8Encoding($false))) }',
        ].join('; ');
        const ps = runSpawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: false });
        let err = '';
        ps.stderr.on('data', (c) => { err += c; });
        ps.on('close', (code) => {
            let picked = '';
            try {
                if (existsSync(outFile))
                    picked = readFileSync(outFile, 'utf8').trim();
            }
            catch { }
            try {
                rmSync(outFile, { force: true });
            }
            catch { }
            if (code !== 0)
                return reject(new Error(err.trim() || ('powershell exit ' + code)));
            resolve(picked || null);
        });
        ps.on('error', reject);
    });
}
function execFileP(file, args, opts) {
    return new Promise((resolveP) => {
        try {
            execFile(file, args, opts, (err, stdout) => resolveP({ ok: !err, stdout: String(stdout ?? ''), err }));
        }
        catch (e) {
            resolveP({ ok: false, stdout: '', err: errorFacts(e) });
        }
    });
}
function ytdlpVersion(opts = {}) { return runtimeProbes.ytdlpVersion(state.snapshot().dir, opts.fresh === true); }
function gpuStatus(fresh) { return runtimeProbes.gpuStatus(pyEnv(), { ...env }, Boolean(fresh)); }
function resetGpuCache() { runtimeProbes.resetGpu(); }
function cudaLibsBytes() { return runtimeProbes.cudaLibsBytes(pyEnv()); }
function venvOnlyPip(py) { return runtimeProbes.venvOnlyPip(py); }
function pyProbe(py, code, opts = {}) { return runtimeProbes.pyProbe(py, code, opts.fresh === true); }
function dropImportCacheUnder(pys) { return runtimeProbes.dropImport(pys); }
function pysForTarget(target) {
    const out = [];
    if (target === 'asr' || target === 'all')
        out.push(venvAsr().find((p) => existsSync(p)));
    if (target === 'ocr' || target === 'all')
        out.push(venvOcr().find((p) => existsSync(p)));
    return out.filter((p) => typeof p === "string");
}
function credResidueNow() {
    return credentialResidue({ shared: state.snapshot().sharedCred, legacy: state.snapshot().legacyCred });
}
function activeDownloadText(dl) {
    const keys = dl instanceof Map ? Array.from(dl.keys()) : (Array.isArray(dl) ? dl.slice() : (dl ? [String(dl)] : []));
    if (!keys.length)
        return '';
    const key = keys.includes('all') ? 'all' : keys[0];
    const meta = dl instanceof Map && key !== undefined ? record(dl.get(key)) : null;
    const label = key === 'all' ? '一键装全部' : key;
    const who = meta
        ? `pid=${meta.pid ?? '?'}，目标 ${label}，开始于 ${meta.at ? new Date(Number(meta.at)).toLocaleString() : '未知时间'}`
        : `目标 ${label}`;
    return `已有下载在跑（${who}），等它结束再试`;
}
const migrationBusyWhy = (ctx = {}) => migration.busy(ctx.lock);
function downloadBusyWhy(ctx = {}) {
    const mig = migrationBusyWhy(ctx);
    if (mig)
        return mig;
    const active = activeDownloadText(ctx.downloading === undefined ? DOWNLOADING : ctx.downloading);
    if (active)
        return active;
    return ctx.lock ? lockBusyText(ctx.lock, DEPS_LOCK_FILE) : '';
}
function deleteContext(ctx = {}) {
    return { migration: migrationBusyWhy(ctx), download: () => activeDownloadText(ctx.downloading ?? DOWNLOADING) || (ctx.lock ? lockBusyText(ctx.lock, DEPS_LOCK_FILE) : '') };
}
const deleteBusyWhy = (id, ctx) => targetBusyWhy(id, deleteContext(ctx));
const deleteResidueOf = (row, { credRes }) => deleteResidue(deleteIO, row, credRes);
function readBusyLock() { return downloadLockBusy(false); }
function readDownloading() { return new Map(DOWNLOADING); }
function credentialObservation() {
    const path = existsSync(state.snapshot().sharedCred) || !existsSync(state.snapshot().legacyCred) ? state.snapshot().sharedCred : state.snapshot().legacyCred;
    return { path, credential: credState(path) };
}
function panelDependencies(fresh = false, observeCredential = credentialObservation, observeLock = readBusyLock) {
    return dependencyFence.read(fresh, (fresh, retry) => {
        const epoch = runtimeProbes.epoch();
        const guard = (fn) => (...args) => {
            if (epoch !== runtimeProbes.epoch())
                throw Error('依赖环境已改变');
            return fn(...args);
        };
        return dependencyPanelSnapshot({ DEPS: state.snapshot().dir, OCR_IMPORT_CODE, ESTIMATES, resolveFfmpegInfo: guard(resolveFfmpegInfo), isBareCommand, statSync, existsSync, join, isWin, maskAbs, pyEnv: guard(pyEnv), modelRow, dirStat, pyProbe: guard(pyProbe), ytdlpVersion: guard(ytdlpVersion), venvOnlyPip, gpuStatus: guard(gpuStatus), cudaLibsBytes: guard(cudaLibsBytes), credentialObservation: retry ? credentialObservation : observeCredential, readDownloadFails, readInstallResults, readBusyLock: retry ? readBusyLock : observeLock, readDownloading, credResidueNow, deleteResidueOf, downloadGate, deleteGate, downloadBusyWhy, deleteBusyWhy, sanitizeWhy, sanitizeDiagText }, { fresh });
    });
}
async function depRows() { return (await panelDependencies()).deps; }
const DOWNLOADING = new Map();
const downloadRuns = new Map();
function lockBusyText(cur, lockPath) {
    if (!cur)
        return '';
    if (cur.state === 'pending') {
        return `安装锁文件刚出现但内容还没写完整，可能有另一个安装进程刚启动；请稍后重试（锁文件：${lockPath}）`;
    }
    if (cur.state === 'unreadable') {
        return `安装锁文件存在但读不出来（${cur.code || 'UNKNOWN'}），无法确认是否被占用；请检查文件权限后重试（锁文件：${lockPath}）`;
    }
    if (!Number.isFinite(cur.pid))
        return '';
    const since = Number.isFinite(cur.startedAt) ? new Date(Number(cur.startedAt)).toLocaleString() : '未知时间';
    return `已经有一个安装进程在跑（pid=${cur.pid}，目标 ${cur.target || '?'}，开始于 ${since}）；锁文件：${lockPath}`;
}
function downloadLockBusy(logCorrupt = true) {
    const info = inspectDepsLockFile(DEPS_LOCK_FILE);
    if (info.state === 'live' && info.cur)
        return { pid: info.cur.pid, ...(info.cur.startedAt === undefined ? {} : { startedAt: info.cur.startedAt }), ...(info.cur.target === undefined ? {} : { target: String(info.cur.target) }) };
    if (info.state === 'pending')
        return { state: 'pending', why: info.why, target: '', pid: null, startedAt: null };
    if (info.state === 'unreadable')
        return { state: 'unreadable', ...(info.code === undefined ? {} : { code: info.code }), why: info.why, target: '', pid: null, startedAt: null };
    if (info.state === 'corrupt' && logCorrupt) {
        try {
            appendBoundedLog(state.snapshot().downloadLog, `[${new Date().toISOString()}] ${sanitizeLogLine(`跨进程锁损坏（corrupt：${info.why}），按不占用处理；锁文件：${DEPS_LOCK_FILE}`)}`);
        }
        catch { }
    }
    return null;
}
function runDownload(target, ids = stepsForTarget(target)) {
    const script = join(SCRIPTS, 'fetch-deps.mjs');
    const claim = claimDownload(target, DOWNLOADING, downloadRuns, {
        scriptPresent: existsSync(script), cudaSupported: cudaRuntimeSupported(), pid: pid, now: Date.now, id: randomUUID,
        locked: () => migrationBusyWhy() || lockBusyText(downloadLockBusy(), DEPS_LOCK_FILE),
    });
    if (!claim.started)
        return claim;
    const { runId, at: startedAt } = claim;
    const cmd = execPath, detached = !isWin(), runAsNode = '1';
    const startPaths = state.snapshot();
    const ownStore = createDownloadStore(() => startPaths.dir);
    const recheckCurrent = () => { if (state.snapshot() !== startPaths)
        throw Error("依赖根已重绑，未能确认本次安装结果"); };
    const outLog = join(startPaths.dir, 'download.out.log');
    return startHostDownload({ target, ids, runId, startedAt, command: cmd, detached,
        electron: Boolean(versions?.electron), runAsNode: true, lockPath: DEPS_LOCK_FILE, log: startPaths.downloadLog, outLog }, DOWNLOADING, downloadRuns, {
        launch: () => runSpawn(cmd, [script, target], {
            windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached,
            env: { ...env, ELECTRON_RUN_AS_NODE: runAsNode, BILI_WATCH_INSTALL_RUN_ID: runId, BILI_WATCH_INSTALL_STEPS: ids.join(',') },
        }),
        openOutput: () => { const fd = openSync(outLog, 'a'); return { write: line => writeSync(fd, line), close: () => closeSync(fd) }; },
        log: msg => appendBoundedLog(startPaths.downloadLog, `[${new Date().toISOString()}] ${msg}`),
        invalidate: () => invalidateDepsProbeCaches(),
        readInstall: ownStore.readInstallResults,
        persist: (v, tail, steps) => ownStore.persistInstallFails(target, tail, v, steps, ids),
        probe: {
            prepare: () => beforeRecheck(target, { resetGpu: resetGpuCache, resetFfmpeg: invalidateFfmpegPolicy }),
            rows: async () => { recheckCurrent(); const rows = await depRows(); recheckCurrent(); return rows; }, drop: () => { recheckCurrent(); return dropImportCacheUnder(pysForTarget(target)); },
            log: n => appendBoundedLog(startPaths.downloadLog, `[${new Date().toISOString()}] ${sanitizeLogLine(target + ' 复查失败，已清 ' + n + ' 条探针缓存后重探')}`),
        },
        ytdlpVersion: async () => { recheckCurrent(); const v = await ytdlpVersion({ fresh: true }); recheckCurrent(); return v; },
        defer: fn => setImmediate(fn), errno: code => getSystemErrorName(code),
    });
}
const deleteIO = {
    lstat: lstatSync, unlink: unlinkSync, safe: s => sanitizeWhy(s, 300), mask: s => sanitizeDiagText(s),
    ytdlp: () => join(state.snapshot().dir, isWin() ? 'yt-dlp.exe' : 'yt-dlp'),
    credentials: () => ({ shared: state.snapshot().sharedCred, legacy: state.snapshot().legacyCred }),
    model: () => pyEnv().model, inspectModel: inspectManagedModel, otherModels: otherModelCopies,
    kept: listKeptModelEntries, removeModel: removeManagedModel,
    cuda: () => managedCuda(pyEnv(), { stat: lstatSync, names: readdirSync, join, parent: dirname, real: realpathSync.native, win: isWin() }),
    uninstall: (py, args) => runExecFileSync(py, args, { timeout: 120000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    resetGpu: resetGpuCache,
};
const deleteBatchIO = {
    busy: () => deleteContext({ lock: downloadLockBusy() }),
    acquire: () => acquireDepsLock(state.snapshot().dir, 'deps-delete'), release: releaseDepsLock,
    perform: id => performDelete(deleteIO, id), invalidate: invalidateDepsProbeCaches, safe: deleteIO.safe,
};
const hostPorts = {
    heldRoot: cache.heldRoot, persist: persistHostOutput,
    run: (argv, tuning, signal) => runLook(argv, { signal: asSignal(signal), tuning }), lastRun: writeLastRun
};
const hostEntries = createHostEntries(() => readTuning(true), hostPorts);
function bootCache(ctx) {
    bootHost({
        ensureCache: cache.ensureCache, previewCache: cache.previewCache,
        clean: () => cache.recordClean(cache.autoCleanCache({ force: true })), scheduleMigration: scheduleDepsMigration,
        warn: message => ctx.logger?.warn?.(message), info: message => ctx.logger?.info?.(message),
    });
}
function registerSlashCommand(ctx) {
    ctx.commands.register({
        definitionId: 'dsh-bili-watch',
        name: 'bili',
        description: '看 B 站视频内容：字幕 → 本地转写 → 抽帧 OCR，输出最可信的一份文本',
        input: {
            hint: `<${SLASH_COMMAND_NAMES.map((name) => (name === 'search' ? 'search 关键词' : name)).join('|')}> [BV] [--p N] [--step 2] [--days 3] [--order pubdate|click] [--cred 凭证路径] [--fast] [--scene] [--grid ${FLAGS.grid.def}] [--at 12:30] [--format 值] [--out 路径] [--limit N] [--head N] [--full] [--verify] [--ffmpeg 路径] [--fresh] [--ocr] [--poll] [--check] [--mark-seen] [--no-time] [--asr-max 60000] [--key 轮询码]（${slashOutputHint()}）`,
        },
        handler: invocation => hostEntries.slash(invocation?.rawInput),
    });
}
function registerAutoHint(ctx) {
    installAutoHint(ctx, { enabled: () => uiCfg().autoHint !== false, createMessage: createUserMessage, summarize: boundContextSummary, name });
}
function registerTool(ctx) {
    const toolsSvc = (() => { try {
        return ctx.get?.('tools');
    }
    catch {
        return null;
    } })();
    if (defineTool && toolsSvc?.register) {
        toolsSvc.register(defineTool({
            name: 'bili_watch',
            description: '用户给出 B 站视频链接 / BV 号，要我看、总结、判断这条视频讲了什么、有没有坑、值不值得看时使用。只读获取 B 站视频材料；字幕等请求可能使用本机已有登录凭证，不保证匿名。优先级：字幕 → 本地 ASR 转写 → 抽帧 OCR。command=peek：只拿标题/简介/热评 + 实际取得的至多 5 帧（单 P 可先试 B 站 videoshot 官方截帧接口，成功时不下视频；取不到才回落下载 360p 视频约每分钟 1 MB + 抽帧约 2 秒），用来先判断是口播还是画面，再决定走 text 还是 ocr；command=text 会按优先级自动降级并返回最可信的一份文本（推荐）；view=元数据与热评；comments=评论区；asr=强制本地转写；frames=抽帧（可加 ocr=true 顺带识别画面文字）；ocr=抽帧并识别画面文字；sub=只要字幕；search=按关键词搜视频（配 days 可只留最近 N 天发布的，' + searchOrderHelp + '）；hot=综合热门榜（B 站按热度排的前 N 条）；danmaku=弹幕热区（观众在哪一段反应最集中，判断名场面在哪）；sheet=按所选网格把 N 帧拼成一张图（看图省 token）；substrip=把底部字幕逐段竖拼成一张图（硬字幕视频最省）；local=本地视频/音频文件（路径传给 bv 字段，先尝试本地转写；带 ocr=true 时转写尝试后抽帧并识别画面文字；工具层没有只抽帧开关，也不访问 B 站网络）。多 P 视频用 p 指定第几个分P（优先于视频链接的 p；两者皆无时 P1）。拿到文本后由你负责理解与总结。',
            parameters: toolParameters(),
            output: {
                schema: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                        ok: { type: 'boolean', description: '执行是否成功' },
                        text: { type: 'string', description: '输出文本' },
                    },
                },
                render: (args, value) => {
                    return [{ type: 'text', text: renderSDKHostResult(args, value) }];
                },
            },
            execute: (args, execCtx) => hostEntries.tool(args, execCtx?.signal || null),
        }));
    }
    else {
        toolsWarning = '[dsh-bili-watch] 未找到 @deepseek-ai/dsh-tools，bili_watch 工具未注册（/bili 命令与插件面板不受影响）';
        warn(toolsWarning);
    }
}
function registerPanelRoute(ctx) {
    const actions = panelActions({
        tuning: readTuning, deleteModes: DELETE_MODES,
        settings: { readUi: uiCfg, writeUi: writeUiCfg, readCache: cacheCfg, writeCache: writeCacheCfg,
            readDeps: depsCfg, writeDefaultOut: value => writeDepsCfg({ defaultOut: value }), writeTuning, readTuning },
        chooseFolder: pickFolderDialog, saveFolder: dir => writeDepsCfg({ cache: dir }),
        download: body => requestDownload(body, async () => (await panelDependencies(true)).deps, runDownload, sanitizeWhy),
        delete: body => requestDelete(body, deleteBatchIO), loginQr, loginCheck: loginCheckOnce, loginPoll: loginPollOnce,
        recordLoginSuccess: () => writeLastRun('login', 0), warn: message => ctx.logger?.warn?.(message),
    });
    const statusPorts = {
        cache: { clean: cache.autoCleanCache, lastRealClean: cache.lastRealClean, recordClean: cache.recordClean, stats: cache.cacheStat,
            config: cacheCfg, dir: cacheDir, mask: maskAbs, defaultOut: () => String(depsCfg()?.defaultOut || ''),
            archive: archiveStatusSummary, diagnostics: initDiagnostic },
        version: PLUGIN_VERSION, overflow: cache.overflow, overflowSource: cache.overflowSource,
        dependencies: async (fresh) => {
            try {
                syncDepsCfgChange();
            }
            catch { }
            const path = resolveCredPath(), credentialRead = { path, credential: credState(path) }, busyRead = downloadLockBusy();
            return panelDependencies(fresh, () => credentialRead, () => busyRead);
        },
        downloadRuns: () => Object.fromEntries(downloadRuns),
        downloadProgress: () => downloadProgress(state.snapshot().dir, { owner: readBusyLock }),
        legacyCache: cache.legacyStatus, tuning: readTuning, lastRun: readLastRun, ui: uiCfg,
        warnings: () => [...cfgWarnings, toolsWarning, migration.snapshot().warning, ...tuningFallbackWarnings(), ...cache.cacheLocationWarning()],
    };
    return mountPanelRoute({
        register: def => ctx.webServer.register(def), effect: (fn, label) => ctx.effect(fn, label),
        info: message => ctx.logger?.info?.(message),
    }, {
        ...actions,
        status: async ({ url, send }) => send(200, await panelStatus(statusPorts, url.searchParams.get('fresh') === '1')),
        ...cache.routes(ctx),
    });
}
function apply(ctx) {
    bootCache(ctx);
    registerSlashCommand(ctx);
    registerAutoHint(ctx);
    registerTool(ctx);
    return registerPanelRoute(ctx);
}
export { apply, depsMigrationSnapshot, depsPathSnapshot, inject, name, rebindDeps, scheduleDepsMigration };
