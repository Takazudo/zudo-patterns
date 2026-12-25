import { describe, expect, it } from 'vitest';
import { patternRegistry } from '../index.js';

// Limits surfaced in the pgen "note" panel (epic pgen#2613): the panel shows each
// pattern's displayName (title) and description (explanation). These caps come
// from the product spec — title ≤ 100, explanation ≤ 300 — and are enforced
// here so future patterns/edits can't silently break the panel layout.
const TITLE_MAX = 100;
const EXPLANATION_MAX = 300;

describe('pattern metadata limits (note panel — #2613)', () => {
  for (const p of patternRegistry) {
    it(`${p.name}: displayName is non-empty and ≤ ${TITLE_MAX} chars`, () => {
      expect(typeof p.displayName).toBe('string');
      expect(p.displayName.trim().length).toBeGreaterThan(0);
      expect(p.displayName.length).toBeLessThanOrEqual(TITLE_MAX);
    });

    it(`${p.name}: description is non-empty, trimmed, ≤ ${EXPLANATION_MAX} chars, and not just the title`, () => {
      expect(typeof p.description).toBe('string');
      expect(p.description.length).toBeGreaterThan(0);
      expect(p.description.length).toBeLessThanOrEqual(EXPLANATION_MAX);
      expect(p.description).toBe(p.description.trim());
      expect(p.description.toLowerCase()).not.toBe(p.displayName.toLowerCase());
    });
  }

  it('descriptions are unique across the registry (no copy-paste sameness)', () => {
    const seen = new Map<string, string>();
    const dupes: string[] = [];
    for (const p of patternRegistry) {
      const key = p.description.trim().toLowerCase();
      const prev = seen.get(key);
      if (prev) {
        dupes.push(`"${p.description}" shared by ${prev} and ${p.name}`);
      } else {
        seen.set(key, p.name);
      }
    }
    expect(dupes).toEqual([]);
  });
});
