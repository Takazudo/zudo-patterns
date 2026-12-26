import { describe, expect, it } from 'vitest';
import { patternRegistry } from '../patterns/index.js';
import { PATTERN_CREATED_DATES } from '../dates.js';

describe('PATTERN_CREATED_DATES registry parity (#4184)', () => {
  it('has exactly one entry per registered pattern — no missing, no dangling', () => {
    const manifestIds = new Set(Object.keys(PATTERN_CREATED_DATES));
    const registryIds = new Set(patternRegistry.map((pattern) => pattern.name));
    // Two-way: a missing entry means the manifest is stale (run `pnpm gen`);
    // a dangling entry means a pattern was renamed/removed without regenerating.
    expect(manifestIds, 'manifest is stale — run `pnpm gen`').toEqual(registryIds);
  });

  it('every date is a valid YYYY-MM-DD string on or after the repo\'s first pattern commit', () => {
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    for (const [id, date] of Object.entries(PATTERN_CREATED_DATES)) {
      expect(date, id).toMatch(dateRe);
      expect(Number.isNaN(new Date(date).getTime()), id).toBe(false);
      expect(date >= '2026-03-24', id).toBe(true);
    }
  });
});

it('publishes independent dates without changing the lookup contract', async () => {
  const { PATTERN_SEARCH_METADATA } = await import('../search-metadata.js');
  const { getPatternCreatedDate, getPatternUpdatedDate } = await import('../dates.js');
  for (const row of PATTERN_SEARCH_METADATA) {
    expect(row.createdDate).toBe(getPatternCreatedDate(row.id) ?? null);
    expect(row.updatedDate).toBe(getPatternUpdatedDate(row.id) ?? null);
  }
  expect(getPatternUpdatedDate('toString')).toBeUndefined();
  expect(getPatternUpdatedDate('swiss-cross')).toBe('2026-12-26');
  expect(getPatternUpdatedDate('layer-cake-architects')).toBe('2026-12-27');
});
