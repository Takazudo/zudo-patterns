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
  ['removed patterns: self-test', ['--test', 'scripts/__tests__/check-removed-patterns.test.mjs']],
  ['removed patterns', ['scripts/check-removed-patterns.mjs']],
  ['generated files', ['--test', 'scripts/__tests__/gen.test.mjs']],
  ['parameter key sets: self-test', ['scripts/__tests__/lint-param-keysets.test.mjs']],
  ['parameter key sets', ['scripts/lint-param-keysets.mjs']],
  ['animated patterns', ['scripts/lint-animated-patterns.mjs']],
  ['granularity center root: self-test', ['--test', 'scripts/__tests__/lint-granularity-center-root.test.mjs']],
  ['granularity center root', ['scripts/lint-granularity-center-root.mjs']],
  ['GLSL reserved words: self-test', ['--test', 'scripts/__tests__/check-glsl-reserved-words.test.mjs']],
  ['GLSL reserved words', ['scripts/check-glsl-reserved-words.mjs']],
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
