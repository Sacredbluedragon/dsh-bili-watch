/// <reference path="./model-node.d.ts" />
// Node-only system boundary: no policy, no IO at import time.
export { existsSync, readdirSync, statSync, readFileSync, openSync, fstatSync, closeSync, lstatSync, realpathSync } from 'node:fs';
export { join, sep } from 'node:path';
import process from 'node:process';
export const currentEnv = () => process.env;
