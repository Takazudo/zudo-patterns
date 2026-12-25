#!/usr/bin/env node
/**
 * Writes the slugs of the patterns that a pull request adds or changes to the
 * step output `slugs`, separated by spaces.
 *
 *   node .github/scripts/changed-patterns.mjs <base commit>
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import path from 'node:path';

/** One sheet takes seconds. An import of thousands of patterns draws a sample. */
const LIMIT = 60;
const FOLDER = 'packages/patterns/src/patterns';

const base = process.argv[2];
if (!base) throw new Error('Usage: changed-patterns.mjs <base commit>');

const slugs = new Set();
const diff = execFileSync('git', ['diff', '--name-only', '--diff-filter=d', `${base}...HEAD`, '--', FOLDER], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
for (const file of diff.split('\n')) {
  if (path.posix.dirname(file) !== FOLDER || !/^[a-z0-9][a-z0-9-]*\.(ts|frag)$/.test(path.posix.basename(file))) continue;
  const slug = path.posix.basename(file).replace(/\.(ts|frag)$/, '');
  // index.ts is the generated registry and changes with every new pattern.
  if (slug !== 'index' && existsSync(path.join(FOLDER, `${slug}.ts`))) slugs.add(slug);
}

const all = [...slugs].sort();
const drawn = all.slice(0, LIMIT);
const text =
  all.length > LIMIT
    ? `${all.length} patterns changed. Sheets are drawn for the first ${LIMIT}.`
    : `${all.length} patterns changed.`;
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n${drawn.join(', ')}\n`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `slugs=${drawn.join(' ')}\n`);
