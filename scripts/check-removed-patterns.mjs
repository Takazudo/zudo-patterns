#!/usr/bin/env node
/**
 * Fails when a pattern of the last release is gone and no breaking commit since
 * then names its slug in backticks. Apps store slugs, so losing one breaks them.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, levelOf, root, run } from './release/lib.mjs';

const NAMES = 'packages/patterns/src/names.ts';

export function slugsOf(source) {
  const slugs = [...source.matchAll(/^\s*["']([a-z0-9-]+)["'],?$/gm)].map((match) => match[1]);
  if (slugs.length === 0) throw new Error(`No pattern names found in ${NAMES}`);
  return slugs;
}

/** The slugs of `before` that are missing in `after` and that no breaking message names. */
export function unannouncedRemovals(before, after, messages) {
  const present = new Set(after);
  const breaking = messages.filter((message) => levelOf(message) === 'major');
  return before.filter((slug) => !present.has(slug) && !breaking.some((message) => message.includes(`\`${slug}\``)));
}

function main() {
  if (run('git', ['rev-parse', '--is-shallow-repository']) === 'true') {
    throw new Error('This clone has no full history. Run: git fetch --unshallow --tags');
  }
  const tag = run('git', ['tag', '--list', 'v*', '--merged', 'HEAD'])
    .split('\n')
    .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
    .sort(compareVersions)
    .at(-1);
  if (!tag) {
    console.log('There is no release yet, so no pattern can be missing.');
    return;
  }
  const before = slugsOf(run('git', ['show', `${tag}:${NAMES}`]));
  const after = slugsOf(readFileSync(path.join(root, NAMES), 'utf8'));
  const messages = run('git', ['log', '--format=%B%x00', `${tag}..HEAD`]).split('\0').map((message) => message.trim());
  const lost = unannouncedRemovals(before, after, messages);
  if (lost.length > 0) {
    console.error(`${lost.length} patterns of ${tag} are gone: ${lost.join(', ')}`);
    console.error('Restore them. To remove one on purpose, name it in a breaking commit: BREAKING CHANGE: remove `the-slug`');
    process.exit(1);
  }
  console.log(`Every pattern of ${tag} is still there or its removal is announced.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
