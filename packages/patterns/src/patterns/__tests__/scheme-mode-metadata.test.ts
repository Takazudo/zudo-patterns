/**
 * schemeMode metadata guard (pgen#4364, epic pgen#4362 GPU Palette Parity).
 *
 * `PatternGenerator.schemeMode` (packages/sdk/src/types.ts) is populated from
 * each pattern's own `// scheme-mode: cyclic` source comment — a load-bearing
 * tag (documented in docs/pattern-spec.md; see also
 * _setup.ts's setupPatternColors)
 * that predates this field and has no other machine-checked home. This test
 * re-derives the tag from source for EVERY registered pattern and fails the
 * moment a declared field and its own comment disagree, so the two can never
 * silently drift apart as patterns are added, renamed, or retagged.
 *
 * Only the `'cyclic'` vs. everything-else distinction matters here — many
 * other free-text `// scheme-mode: <word>` tags exist in source (semantic,
 * indexed, gradient, blended, monochrome, ...) describing HOW a pattern
 * spends its palette slots, but `schemeMode` itself is binary: absent means
 * the default `'indexed'`.
 *
 * This is a pure source-text/registry-metadata check — no pattern is
 * rendered, so it stays fast even across ~2,500 registered variants.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { patternRegistry } from '../index.js';

const PATTERNS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Recursively lists `*.ts` pattern source files under `dir` (skips `__tests__/`, `.d.ts`, `index.ts`). */
function listPatternSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listPatternSourceFiles(full));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') && entry.name !== 'index.ts') {
      out.push(full);
    }
  }
  return out;
}

/**
 * Resolves, for every `PatternGenerator` object literal found in source, the
 * registered pattern id (its `name` field — a string literal or a same-file
 * UPPER_CASE constant) and whether that file carries a
 * `// scheme-mode: cyclic` tag anywhere. Mirrors the id-resolution approach in
 * scripts/gen.mjs (the `name` field nearest before each
 * `displayName` field) rather than a proximity-to-comment heuristic — a
 * pattern's own name/displayName pair is the only reliable anchor, and every
 * pattern source file carries at most one `scheme-mode:` tag and defines
 * exactly one `PatternGenerator` (verified while authoring this test).
 */
function collectSchemeModeTagsById(): Map<string, boolean> {
  const idIsCyclic = new Map<string, boolean>();

  for (const file of listPatternSourceFiles(PATTERNS_DIR)) {
    const source = readFileSync(file, 'utf8');
    const hasCyclicTag = /\/\/\s*scheme-mode:\s*cyclic\b/.test(source);

    const constants = Object.fromEntries(
      [...source.matchAll(/const ([A-Z][A-Z0-9_]*?) = '([^']+)';/g)].map(([, key, value]) => [key, value]),
    );
    const names = [...source.matchAll(/\bname:\s*(?:'([^']+)'|([A-Z][A-Z0-9_]*))/g)].map((match) => ({
      index: match.index ?? -1,
      id: match[1] ?? constants[match[2] ?? ''],
    }));
    const displayNames = [...source.matchAll(/\bdisplayName:\s*(?:'([^']+)'|"([^"]+)")/g)];

    for (const displayNameMatch of displayNames) {
      const displayIndex = displayNameMatch.index ?? 0;
      const nameMatch = [...names].reverse().find((entry) => entry.index < displayIndex);
      const id = nameMatch?.id;
      if (!id) continue; // not a PatternGenerator object (e.g. a data/test-hooks export)
      idIsCyclic.set(id, hasCyclicTag);
    }
  }

  return idIsCyclic;
}

describe('schemeMode metadata parity (#4364)', () => {
  const sourceTags = collectSchemeModeTagsById();

  it('resolves a source scheme-mode tag for every registered pattern (coverage check)', () => {
    const missing = patternRegistry.filter((pattern) => !sourceTags.has(pattern.name)).map((p) => p.name);
    expect(missing, 'patterns unresolvable from source — id-resolution parser gap, investigate').toEqual([]);
  });

  it('schemeMode matches the source comment tag for every registered pattern', () => {
    const mismatches = patternRegistry
      .filter((pattern) => sourceTags.has(pattern.name))
      .filter((pattern) => (pattern.schemeMode === 'cyclic') !== sourceTags.get(pattern.name))
      .map((pattern) => ({
        name: pattern.name,
        schemeMode: pattern.schemeMode ?? '(absent -> indexed)',
        sourceTagIsCyclic: sourceTags.get(pattern.name),
      }));
    expect(mismatches, 'schemeMode field and source comment tag disagree').toEqual([]);
  });

  it('finds exactly the 45 known scheme-mode: cyclic patterns, all declaring schemeMode: cyclic', () => {
    const cyclicIds = [...sourceTags.entries()]
      .filter(([, isCyclic]) => isCyclic)
      .map(([id]) => id)
      .sort();
    expect(cyclicIds).toHaveLength(45);
    for (const id of cyclicIds) {
      const pattern = patternRegistry.find((p) => p.name === id);
      expect(pattern?.schemeMode, id).toBe('cyclic');
    }
  });
});
