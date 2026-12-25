#!/usr/bin/env node
/** Runs every static guard and reports all failures, not only the first one. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** [label, arguments for node] */
const GUARDS = [
  ['toolchain pins', ['scripts/check-toolchain-pins.mjs']],
  ['import rewrites', ['--test', 'scripts/__tests__/import-rewrite.test.mjs']],
];

const failed = [];
for (const [label, args] of GUARDS) {
  const script = args.find((arg) => arg.endsWith('.mjs'));
  if (!existsSync(path.join(root, script))) throw new Error(`Guard script is missing: ${script}`);
  console.log(`\n--- ${label} ---`);
  const { status } = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (status !== 0) failed.push(label);
}

if (failed.length > 0) {
  console.error(`\nGuards failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log(`\nAll ${GUARDS.length} guards passed.`);
