#!/usr/bin/env node
/**
 * Builds both packages with a version and packs them once. The same files are
 * then installed and tested, attached to the GitHub release and sent to npm.
 *
 *   node scripts/release/pack.mjs --version <version> --out <folder>
 *
 * The version is written into package.json for the build and taken out again.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PACKAGES, REPOSITORY_URL, integrityOf, option, report, root, run, tarballNames } from './lib.mjs';

const version = option('version');
const out = option('out') && path.resolve(option('out'));
if (!/^\d+\.\d+\.\d+$/.test(version ?? '') || !out) throw new Error('Usage: pack.mjs --version <version> --out <folder>');
mkdirSync(out, { recursive: true });
if (readdirSync(out).length > 0) throw new Error(`${out} is not empty`);

const manifests = PACKAGES.map(({ folder }) => path.join(root, folder, 'package.json'));
const originals = manifests.map((file) => readFileSync(file, 'utf8'));
const exec = (program, ...args) => execFileSync(program, args, { cwd: root, stdio: 'inherit' });
try {
  manifests.forEach((file, index) => {
    const text = originals[index].replace(/^( {2}"version": )"[^"]*"/m, `$1"${version}"`);
    if (JSON.parse(text).version !== version) throw new Error(`${file} has no version line`);
    writeFileSync(file, text);
  });
  exec('pnpm', 'build');
  exec(process.execPath, 'scripts/pack-check.mjs', '--out', out);
} finally {
  manifests.forEach((file, index) => writeFileSync(file, originals[index]));
}

const expected = tarballNames(version);
const packed = readdirSync(out).sort();
if (packed.join() !== [...expected].sort().join()) throw new Error(`Packed ${packed.join(', ')}, expected ${expected.join(', ')}`);
PACKAGES.forEach(({ name, folder }, index) => {
  const file = path.join(out, expected[index]);
  const manifest = JSON.parse(run('tar', ['-xzOf', file, 'package/package.json']));
  // npm compares this address with the repository that publishes.
  const { url, directory } = manifest.repository ?? {};
  if (manifest.name !== name || manifest.version !== version || url !== REPOSITORY_URL || directory !== folder) {
    throw new Error(`${expected[index]} has a wrong name, version or repository`);
  }
  report(`\`${expected[index]}\` ${integrityOf(file)}`);
});
