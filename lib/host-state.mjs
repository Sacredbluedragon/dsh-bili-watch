import { join, basename } from 'node:path';
import { readFileSync } from 'node:fs';
import { credPaths } from './cred.mjs';
import { readDepsConfig, readJsonOrBackup, writeJsonAtomic, DEPS_CONFIG_NAME } from './config.mjs';
import { effectiveUi, DEFAULT_UI_CFG, effectiveCache, mergeCacheSettings } from './settings.mjs';
import { normalizeDeleteMode } from './recycle.mjs';
import { normalizeTuning, tuningFallbackProblems } from './tuning.mjs';
import { ProbeConfigSignature } from './host-probes.mjs';
const errText = (e) => e instanceof Error ? e.message : String(e);
export function dependencyPaths(dir) {
    const cred = credPaths(dir);
    return Object.freeze({ dir, lastRun: join(dir, 'last-run.json'), cacheCfg: join(dir, 'cache-config.json'),
        uiCfg: join(dir, 'ui-config.json'), downloadLog: join(dir, 'download.log'),
        sharedCred: cred.shared, legacyCred: cred.legacy });
}
export function createHostState(initialDir, io) {
    let paths = dependencyPaths(initialDir);
    const signature = new ProbeConfigSignature();
    const snapshot = () => paths;
    const rebind = (dir) => { paths = dependencyPaths(dir); io.invalidate(); signature.remember(null); };
    function problemText(p, problem) {
        const name = basename(p), err = problem.error;
        if (problem.kind === 'read')
            return `${name} 读取失败：${err}，本次按默认值继续，不会删除任何文件`;
        return `${name} 解析失败（${err}），原文件保留未动，本次按默认值继续、不会删除任何文件；请修改其中的 deleteMode`;
    }
    function noteProblem(p, problem) { if (problem)
        io.warn(problemText(p, problem)); }
    function readRaw(p, fallback) {
        const result = readJsonOrBackup(p, fallback);
        noteProblem(p, result.problem);
        return result;
    }
    function depsCfgFile(p) { const result = readDepsConfig(p); noteProblem(p, result.problem); return result.value; }
    function depsCfg() { return depsCfgFile(join(paths.dir, DEPS_CONFIG_NAME)); }
    function depsCfgSignature() {
        const env = io.env();
        let raw = '';
        try {
            raw = readFileSync(join(paths.dir, DEPS_CONFIG_NAME), 'utf8');
        }
        catch { }
        return JSON.stringify([paths.dir, env.BILI_WATCH_PROJ, env.BILI_WATCH_FFMPEG, env.BILI_WATCH_FFPROBE, env.PATH, env.PATHEXT, env.SystemRoot, env.windir, raw]);
    }
    const syncDepsCfgChange = () => signature.observe(depsCfgSignature(), io.invalidate);
    function readTuning(forRequest = false) {
        const cfg = depsCfg();
        if (forRequest) {
            const problems = tuningFallbackProblems({ asrTimeoutSec: cfg.asrTimeoutSec, toolTextCap: cfg.toolTextCap });
            if (problems.length)
                io.warnRequest(problems.map(p => p.message).join('；'));
        }
        return normalizeTuning(cfg);
    }
    function writeTuning(next) {
        try {
            writeJsonAtomic(join(paths.dir, DEPS_CONFIG_NAME), next);
            return { ok: true };
        }
        catch (e) {
            return { ok: false, why: errText(e) };
        }
    }
    function tuningFallbackWarnings() { try {
        return tuningFallbackProblems(depsCfg()).map(p => p.message);
    }
    catch {
        return [];
    } }
    function uiCfg() { return effectiveUi(readRaw(paths.uiCfg, DEFAULT_UI_CFG).value); }
    function writeUiCfg(patch) { const next = { ...uiCfg(), ...patch }; writeJsonAtomic(paths.uiCfg, next); return next; }
    function cacheCfg() { return effectiveCache(readRaw(paths.cacheCfg, {}).value, normalizeDeleteMode); }
    function writeCacheCfg(patch) {
        const next = mergeCacheSettings(cacheCfg(), patch, normalizeDeleteMode);
        try {
            writeJsonAtomic(paths.cacheCfg, next, 0);
            return { ok: true };
        }
        catch (e) {
            return { ok: false, why: errText(e) };
        }
    }
    function writeDepsCfg(patch) {
        const p = join(paths.dir, DEPS_CONFIG_NAME), next = { ...depsCfgFile(p), ...patch };
        try {
            writeJsonAtomic(p, next);
            io.invalidate();
            signature.remember(depsCfgSignature());
            return { ok: true, data: next };
        }
        catch (e) {
            return { ok: false, why: errText(e) };
        }
    }
    return { snapshot, rebind, depsCfg, syncDepsCfgChange, readTuning, writeTuning, tuningFallbackWarnings,
        uiCfg, writeUiCfg, cacheCfg, writeCacheCfg, writeDepsCfg, problemText, noteProblem };
}
