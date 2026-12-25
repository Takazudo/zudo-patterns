#!/usr/bin/env node
/**
 * Copies the SDK modules and the patterns from a pgen checkout into this
 * workspace and rewrites them to the package names used here.
 *
 *   node scripts/import-from-pgen.mjs <path-to-pgen-checkout> [--only sdk|patterns]
 *
 * It is for the time in which patterns are still added to pgen. A run replaces
 * the imported files, so it can be repeated on a newer commit without edits by
 * hand. The generated files are written at the end.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importPatterns } from './lib/import-patterns.mjs';
import { importSdk } from './lib/import-sdk.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const onlyIndex = args.indexOf('--only');
const only = onlyIndex === -1 ? null : args.splice(onlyIndex, 2)[1];
const [checkout] = args;

if (!checkout || !existsSync(path.join(checkout, 'packages/generators/src/patterns'))) {
  console.error('Usage: node scripts/import-from-pgen.mjs <path-to-pgen-checkout> [--only sdk|patterns]');
  process.exit(1);
}

const parts = { sdk: importSdk, patterns: importPatterns };
if (only !== null && !(only in parts)) {
  console.error(`Unknown part "${only}". Known parts: ${Object.keys(parts).join(', ')}`);
  process.exit(1);
}

for (const [name, run] of Object.entries(parts)) {
  if (only !== null && only !== name) continue;
  const report = await run({ pgen: path.resolve(checkout), root });
  console.log(`${name}: ${report}`);
}
execFileSync(process.execPath, ['--max-old-space-size=6144', path.join(root, 'scripts/gen.mjs')], { stdio: 'inherit' });
