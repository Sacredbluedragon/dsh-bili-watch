// Developer-only: compile away from lib, compare by default, never install on demand.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const lib = path.resolve(here, '../../lib');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function run() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--write')) {
    throw Error('usage: node tools/fixtures/manual-root-build.mjs [--write]');
  }
  const write = args[0] === '--write';
  const version = readJson(path.join(here, 'package.json')).devDependencies.typescript;
  const ts = path.join(here, 'node_modules', 'typescript');
  if (!fs.existsSync(path.join(ts, 'package.json')) || readJson(path.join(ts, 'package.json')).version !== version) {
    throw Error(`TypeScript ${version} required: npm ci --prefix tools/fixtures --include=dev --ignore-scripts`);
  }

  const config = path.join(here, 'tsconfig.json');
  // Explicit registration also detects a deleted source; a glob could silently forget it.
  const outputs = readJson(config).files.map(src => {
    if (!/^\.\.\/\.\.\/lib\/[\w-]+\.mts$/.test(src)) throw Error(`expected a flat lib/*.mts source: ${src}`);
    return path.basename(src, '.mts') + '.mjs';
  }).sort();
  const tmpBase = fs.realpathSync(os.tmpdir());
  const tmp = fs.mkdtempSync(path.join(tmpBase, 'dsh-ts-build-'));
  try {
    const build = spawnSync(process.execPath, [path.join(ts, 'bin', 'tsc'), '-p', config, '--outDir', tmp],
      { cwd: here, stdio: 'inherit' });
    if (build.error) throw build.error;
    if (build.status !== 0) throw Error(`TypeScript compilation failed (${build.status ?? build.signal})`);
    const emitted = fs.readdirSync(tmp).sort();
    if (!outputs.length || JSON.stringify(outputs) !== JSON.stringify(emitted)) {
      throw Error('unexpected compiler output; register every generated module in tsconfig.json files');
    }

    const changed = [];
    for (const name of outputs) {
      const dest = path.join(lib, name);
      const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw Error(`not a regular file: lib/${name}`);
      const bytes = fs.readFileSync(path.join(tmp, name));
      if (!stat || !fs.readFileSync(dest).equals(bytes)) changed.push({ name, dest, bytes, missing: !stat });
    }
    if (changed.length && !write) {
      throw Error(changed.map(x => `${x.missing ? 'missing' : 'stale'} lib/${x.name}`).join(', ') +
        '; rebuild with npm --prefix tools/fixtures run build:ts');
    }
    for (const x of changed) fs.writeFileSync(x.dest, x.bytes);
    console.log(`TypeScript ${version}: ${outputs.length} generated module(s) match; ${changed.length} written`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
try { run(); } catch (err) { console.error(err.message); process.exitCode = 1; }
