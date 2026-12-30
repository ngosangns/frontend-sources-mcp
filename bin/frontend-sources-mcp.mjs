#!/usr/bin/env node
// Starts the MCP server, installing dependencies and building first when a pull or cleanup left them missing or stale.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const newest = (path) => {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(stat.mtimeMs, ...readdirSync(path).map((entry) => newest(join(path, entry))));
};
const depsInstalled = () => {
  try {
    const stamp = statSync(join(root, 'node_modules/.package-lock.json')).mtimeMs;
    if (statSync(join(root, 'package-lock.json')).mtimeMs > stamp) return false;
    return [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]
      .every((name) => existsSync(join(root, 'node_modules', name, 'package.json')));
  } catch {
    return false;
  }
};
const distFresh = () => {
  if (!existsSync(join(root, 'dist/cli.js'))) return false;
  const built = newest(join(root, 'dist'));
  const sources = Math.max(newest(join(root, 'src')), statSync(join(root, 'package.json')).mtimeMs, statSync(join(root, 'tsconfig.json')).mtimeMs);
  return built >= sources;
};

const run = (args) => {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npm, args, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(`frontend-sources-mcp: npm ${args.join(' ')} failed with exit code ${result.status}`);
    process.exit(result.status ?? 1);
  }
};

const setup = () => {
  if (!depsInstalled()) run(['ci', '--no-audit', '--no-fund', '--prefer-offline']);
  if (!distFresh()) run(['run', 'build']);
};

if (!depsInstalled() || !distFresh()) {
  const lock = join(root, '.cache', 'setup.lock');
  mkdirSync(dirname(lock), { recursive: true });
  const started = Date.now();
  let held = false;
  while (!held) {
    try {
      mkdirSync(lock);
      held = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10 * 60_000) rmSync(lock, { recursive: true, force: true });
      } catch {}
      if (Date.now() - started > 10 * 60_000) {
        console.error('frontend-sources-mcp: timed out waiting for another setup to finish');
        process.exit(1);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
  try {
    setup();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

await import(pathToFileURL(join(root, 'dist/cli.js')).href);
