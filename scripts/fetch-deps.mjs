#!/usr/bin/env node
/** Optional-dependency installer. This file binds Node/OS effects only.
 * User syntax: node scripts/fetch-deps.mjs --help
 * Session, target selection and the installation lifecycle are in installer-flow. */
/// <reference path="../lib/h-entry-node.d.ts" />
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstatSync, appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as net from 'node:net';
import { createInterface } from 'node:readline';
import { resolveDepsDir, depsPaths, depsLockFile } from '../lib/plugin-paths.mjs';
import { inspectDepsLockFile } from '../lib/deps-lock.mjs';
import { createSyncRunner } from '../lib/installer-native.mjs';
import { removeInstallArtifact } from '../lib/recycle.mjs';
import { appendBoundedLog } from '../lib/log-tail.mjs';
import { isMac, isWin, cudaRuntimeSupported } from '../lib/platform.mjs';
import { runInstaller } from '../lib/installer-flow.mjs';
/// Natively supplied JSON read; validate only the fields the release predicate needs.
function readOwner(path) {
    const owner = JSON.parse(read(path));
    if (typeof owner !== 'object' || owner === null)
        return null;
    return { ...('pid' in owner && typeof owner.pid === 'number' ? { pid: owner.pid } : {}),
        ...('startedAt' in owner && typeof owner.startedAt === 'number' ? { startedAt: owner.startedAt } : {}) };
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const run = createSyncRunner(spawnSync, () => process.env);
const mkdir = (path) => mkdirSync(path, { recursive: true });
const read = (path) => readFileSync(path, 'utf8');
const write = (path, text) => writeFileSync(path, text, 'utf8');
const remove = (path, recursive = false) => removeInstallArtifact(path, { recursive });
// This socket is strictly an installer mirror reachability probe.
function reachable(host) {
    return new Promise(ok => {
        const s = new net.Socket();
        let done = false;
        const finish = (v) => { if (done)
            return; done = true; try {
            s.destroy();
        }
        catch { } ; ok(v); };
        s.setTimeout(1500);
        s.once('connect', () => finish(true));
        s.once('error', () => finish(false));
        s.once('timeout', () => finish(false));
        s.connect(443, host);
    });
}
function ask(prompt) {
    return new Promise(ok => {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        rl.question(prompt, a => { rl.close(); ok(a || ''); });
    });
}
const code = await runInstaller(process.argv.slice(2), {
    root, home: homedir(), temp: tmpdir(), cwd: process.cwd(), env: process.env,
    win: isWin(), mac: isMac(), cudaSupported: cudaRuntimeSupported(), arch: process.arch, pid: process.pid,
}, {
    resolve, join, dirname, basename, exists: existsSync, mkdir,
    deps: mkdirPref => ({ chosen: resolveDepsDir({ pluginRoot: root, mkdirPref }), ...depsPaths({ pluginRoot: root }) }),
    lockFile: () => depsLockFile(),
}, {
    read, write, readRecovery: path => {
        const st = lstatSync(path);
        if (!st.isFile() || st.isSymbolicLink())
            throw Error(`不是普通恢复标记：${path}`);
        return read(path);
    },
    writeExclusive: (path, text) => writeFileSync(path, text, { encoding: 'utf8', flag: 'wx' }),
    appendBounded: appendBoundedLog, append: (path, line) => appendFileSync(path, line, 'utf8'),
    outLogSize: path => { try {
        return statSync(path).size;
    }
    catch {
        return 0;
    } },
    readOutLogFrom: (path, offset) => { try {
        const buf = readFileSync(path);
        return buf.subarray(Math.min(Math.max(0, offset), buf.length)).toString('utf8');
    }
    catch {
        return '';
    } },
    entries: dir => readdirSync(dir, { withFileTypes: true }).map(e => ({ name: e.name, file: e.isFile(), directory: e.isDirectory() })),
    mkdirTemp: mkdtempSync, mkdirOne: path => mkdirSync(path),
    kind: path => { try {
        const st = lstatSync(path);
        return st.isDirectory() && !st.isSymbolicLink() ? 'directory' : 'other';
    }
    catch (e) {
        if (typeof e === 'object' && e !== null && 'code' in e && e.code === 'ENOENT')
            return 'missing';
        throw e;
    } },
    scriptReady: path => { try {
        const st = lstatSync(path);
        return st.isFile() && st.size > 0;
    }
    catch {
        return false;
    } },
    isFile: path => { try {
        return statSync(path).isFile();
    }
    catch {
        return false;
    } },
    copy: copyFileSync, rename: renameSync, chmod: chmodSync, remove,
    preview: path => readFileSync(path).subarray(0, 200).toString('utf8').replace(/[^\x20-\x7e\n]/g, '.'),
    hash: path => createHash('sha256').update(readFileSync(path)).digest('hex'), size: path => statSync(path).size,
}, {
    run, spawn: (cmd, args, opts) => {
        const { spawn } = process.getBuiltinModule('node:child_process');
        const child = spawn(cmd, args, { windowsHide: true, env: opts.env || process.env, cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        return { pid: child.pid, kill: signal => child.kill(signal), streams: [child.stdout, child.stderr].filter((stream) => stream !== null).map(stream => ({
                onData: (f) => stream.on('data', f), onEnd: (f) => { stream.once('end', f); stream.once('close', f); stream.once('error', f); },
            })), onError: f => child.on('error', f), onClose: f => child.on('close', f) };
    },
    schedule: (f, ms) => { const timer = setTimeout(f, ms); return { cancel: () => clearTimeout(timer), unref: () => timer.unref?.() }; },
    onExit: f => process.on('exit', f), now: Date.now, isoNow: () => new Date().toISOString(), wait: ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    unique: () => `${process.pid}-${Date.now()}-${randomUUID()}`,
    reachable, isTTY: () => !!process.stdin.isTTY, ask,
    inspectLock: inspectDepsLockFile, readOwner,
}, { print: line => console.log(line), warn: line => console.warn(line), error: line => console.error(line) });
if (code !== 0)
    process.exit(code);
