import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { slugsOf, unannouncedRemovals } from '../check-removed-patterns.mjs';

test('reads the slugs of the generated file', () => {
  const source = readFileSync(new URL('../../packages/patterns/src/names.ts', import.meta.url), 'utf8');
  const slugs = slugsOf(source);
  assert.equal(slugs.length, source.split('\n').filter((line) => line.startsWith('  ')).length);
  assert.ok(slugs.includes('truchet'));
  assert.throws(() => slugsOf('export const PATTERN_NAMES = [];'));
});

test('finds a pattern that was lost', () => {
  assert.deepEqual(unannouncedRemovals(['a', 'b'], ['b', 'c'], []), ['a']);
  assert.deepEqual(unannouncedRemovals(['a', 'b'], ['c', 'b', 'a'], []), []);
});

test('accepts only a breaking commit that names the slug', () => {
  const lost = (message) => unannouncedRemovals(['dots', 'dots-large'], ['dots'], [message]);
  assert.deepEqual(lost('feat!: remove `dots-large`'), []);
  assert.deepEqual(lost('refactor: tidy\n\nBREAKING CHANGE: remove `dots-large`'), []);
  assert.deepEqual(lost('fix: remove `dots-large`'), ['dots-large']);
  assert.deepEqual(lost('feat!: remove `dots`'), ['dots-large']);
  assert.deepEqual(lost('feat!: another break'), ['dots-large']);
});
