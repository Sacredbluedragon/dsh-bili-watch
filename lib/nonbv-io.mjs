/// <reference path="./platform-node.d.ts" />
// Non-BV TS business uses these existing I/O authorities; no decisions are made here.
import { writeFileSync, mkdirSync, mkdtempSync, existsSync, rmSync, readdirSync, readFileSync, statSync, lstatSync, renameSync, copyFileSync, constants } from 'node:fs';
import { join, dirname, basename, resolve, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { isWin } from './platform.mjs';
import { runExecFileSync } from './exec.mjs';
import { ffExec } from './media.mjs';
import { ffprobeCandidates, isBareCommand } from './ffmpeg-policy.mjs';
import { cacheDir } from './cache-path.mjs';
import { unitDirForTag, genTaskDir, genSourceDir, genFramesDir, genRunId } from './work-unit.mjs';
import { setKeepSource, trackSource, releaseSource, trackSourceLock, releaseSourceLock } from './source-cleanup.mjs';
import { makeLocks } from './locks.mjs';
import { framesDir, ensureDir, framesBatchComplete, waitManifest, readManifest, listJpgs, ledgerFilesOf, unprovenOverwrites } from './frames.mjs';
import { writeJsonAtomic } from './config.mjs';
import { ASR_CACHE_END as ASR_END } from './consts.mjs';
export { writeFileSync, mkdirSync, mkdtempSync, existsSync, rmSync, readdirSync, readFileSync, statSync, lstatSync, renameSync, copyFileSync, constants as fsConstants, join, dirname, basename, resolve, extname, isWin, runExecFileSync, ffExec, ffprobeCandidates, isBareCommand, cacheDir, unitDirForTag, genTaskDir, genSourceDir, genFramesDir, genRunId, setKeepSource, trackSource, releaseSource, trackSourceLock, releaseSourceLock, makeLocks, framesDir, ensureDir, framesBatchComplete, waitManifest, readManifest, listJpgs, ledgerFilesOf, unprovenOverwrites, writeJsonAtomic, ASR_END };
export const digest = (algorithm, value) => createHash(algorithm).update(value).digest('hex');
export const pid = () => process.pid;
export const env = () => process.env;
