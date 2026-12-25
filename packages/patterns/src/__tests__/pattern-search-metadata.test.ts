import { describe, expect, it } from 'vitest';
import { getPatternKind } from '@takazudo/zudo-patterns-sdk';
import { PATTERN_NAMES } from '../names.js';
import { patternRegistry } from '../index.js';
import { PATTERN_SEARCH_METADATA } from '../search-metadata.js';

describe('PATTERN_SEARCH_METADATA kind parity', () => {
  it('contains every registered pattern exactly once', () => {
    const ids = PATTERN_SEARCH_METADATA.map((entry) => entry.id);
    expect(ids).toHaveLength(2954);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids)).toEqual(new Set(patternRegistry.map((pattern) => pattern.name)));
  });

  // Both artifacts are written by one run of
  // scripts/gen.mjs; core's id-only projection is
  // what the generator-free edge Worker validates against, so a hand-edit or a
  // half-run regeneration has to be red somewhere.
  it('agrees with the id-only projection core exposes to generator-free hosts', () => {
    expect([...PATTERN_NAMES]).toEqual(PATTERN_SEARCH_METADATA.map((entry) => entry.id));
  });

  it('matches canonical Static / Animated classification for the full registry', () => {
    const kindById = new Map(
      PATTERN_SEARCH_METADATA.map((entry) => [entry.id, entry.kind]),
    );

    for (const pattern of patternRegistry) {
      expect(kindById.get(pattern.name), pattern.name).toBe(getPatternKind(pattern));
    }
  });
});
