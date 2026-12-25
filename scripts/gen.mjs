#!/usr/bin/env node
/**
 * Writes every generated file. With --check it writes nothing and fails when a
 * committed file is stale.
 *
 * A step gets the current text of all files through `read` and returns
 * [path, content] pairs. A later step reads what an earlier one returned, so
 * --check sees the same input as a real run.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run as dates } from './lib/gen/dates.mjs';
import { run as loaders } from './lib/gen/loaders.mjs';
import { run as metadata } from './lib/gen/metadata.mjs';
import { run as patternIndex } from './lib/gen/pattern-index.mjs';
import { run as viewportSafety } from './lib/gen/viewport-safety.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');

/** @type {Array<{ name: string, run: (context: { root: string, read: (file: string) => Promise<string> }) => Promise<Array<[string, string]>> }>} */
const STEPS = [
  { name: 'pattern index', run: patternIndex },
  { name: 'metadata', run: metadata },
  { name: 'loaders', run: loaders },
  { name: 'viewport safety', run: viewportSafety },
  { name: 'dates', run: dates },
];

const fresh = new Map();
const read = async (file) => fresh.get(file) ?? readFile(path.join(root, file), 'utf8');
const stale = [];

for (const step of STEPS) {
  for (const [file, content] of await step.run({ root, read })) {
    const committed = await readFile(path.join(root, file), 'utf8').catch(() => null);
    fresh.set(file, content);
    if (committed === content) continue;
    stale.push(file);
    if (check) continue;
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
}

if (check && stale.length > 0) {
  console.error(`Stale generated files:\n${stale.map((file) => `  ${file}`).join('\n')}`);
  console.error('Run `pnpm gen` and commit the result.');
  process.exit(1);
}
console.log(
  check
    ? `${fresh.size} generated files are up to date.`
    : `${stale.length} of ${fresh.size} generated files changed.`,
);
