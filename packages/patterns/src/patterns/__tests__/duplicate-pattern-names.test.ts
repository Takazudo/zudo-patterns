/**
 * Tests for the registry-time duplicate pattern name guard (Registry
 * duplicate-id guards, pgen#3598).
 *
 * The rule: every `PatternGenerator.name` in `patternRegistry` must be
 * unique. `patternsByName` is built with `new Map(...)`, which silently
 * last-wins on a duplicate key — the earlier pattern would vanish from
 * lookup while still appearing (twice) in the `patternRegistry` array. The
 * assertion runs at module-init time so a collision surfaces immediately on
 * import rather than as a silently shadowed pattern.
 */

import { describe, it, expect } from 'vitest';
import type { PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { assertUniquePatternNames, patternRegistry } from '../index.js';

function makePattern(name: string): PatternGenerator {
  return {
    name,
    displayName: name,
    description: '',
    generate(_ctx: CanvasRenderingContext2D, _opts: PatternOptions) {},
  };
}

describe('assertUniquePatternNames', () => {
  it('throws when two patterns share a name', () => {
    const patterns = [makePattern('dup-pattern'), makePattern('dup-pattern')];
    expect(() => assertUniquePatternNames(patterns)).toThrow(
      /Duplicate pattern name "dup-pattern"/,
    );
  });

  it('does not throw when all names are unique', () => {
    const patterns = [makePattern('a'), makePattern('b'), makePattern('c')];
    expect(() => assertUniquePatternNames(patterns)).not.toThrow();
  });

  it('does not throw for an empty registry', () => {
    expect(() => assertUniquePatternNames([])).not.toThrow();
  });
});

describe('patternRegistry (integration)', () => {
  it('has no duplicate pattern names', () => {
    // The assertion already ran at module-init time; importing the registry
    // module without an error means it passed. This test re-runs it explicitly
    // so a future regression appears as a test failure rather than an import
    // error that crashes the entire test suite.
    expect(() => assertUniquePatternNames(patternRegistry)).not.toThrow();
  });
});
