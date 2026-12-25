/**
 * F2b — scheme-mode contract snapshot tests.
 *
 * For a small set of representative patterns, render against a 2-color and
 * an 8-color scheme and verify the relationship between outputs:
 *
 *   - minimal-2 patterns must produce BYTE-IDENTICAL output for both
 *     schemes (deliberate constraint preserved — they only ever read bg/fg
 *     via getRole, so extra palette slots are visible to the resolver but
 *     unused by the pattern).
 *
 *   - semantic-with-fg-pool patterns must NOT produce byte-identical
 *     output (a wider fg pool legitimately changes the rendered result).
 *
 * "Byte-identical" is checked via a SHA-256 hash of the canvas's raw pixel
 * buffer — explicit hashes are not stored on disk; we only need the
 * relational property between the two schemes.
 */

import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { patternsByName } from '../src/patterns/index.js';

// Polyfill Path2D for guilloche under node-canvas (no-op stub; not used by
// the patterns selected here, but kept defensive in case the set grows).
class StubPath2D {
  moveTo() {}
  lineTo() {}
  bezierCurveTo() {}
  quadraticCurveTo() {}
  closePath() {}
}
if (typeof (globalThis as { Path2D?: unknown }).Path2D === 'undefined') {
  (globalThis as { Path2D?: unknown }).Path2D = StubPath2D;
}

const SCHEME_2: ColorScheme = {
  id: 'builtin:test-2',
  name: 'Test 2',
  palette: ['#101820', '#f4d35e'],
};

const SCHEME_8: ColorScheme = {
  id: 'builtin:test-8',
  name: 'Test 8',
  palette: [
    '#101820', // bg
    '#f4d35e',
    '#ee964b',
    '#f95738',
    '#0d3b66',
    '#5fa8d3',
    '#62b6cb',
    '#cae9ff',
  ],
};

function hashRender(pattern: PatternGenerator, scheme: ColorScheme, seed = 1234): string {
  const canvas = createCanvas(96, 96);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width: 96,
    height: 96,
    rand: createRandom(seed),
    colorScheme: scheme,
    zoom: 1,
  };
  pattern.generate(ctx, opts);
  const buf = canvas.toBuffer('raw');
  return createHash('sha256').update(buf).digest('hex');
}

function getPattern(name: string): PatternGenerator {
  const p = patternsByName.get(name);
  if (!p) throw new Error(`pattern not registered: ${name}`);
  return p;
}

describe('F2b — minimal-2 patterns are byte-identical across palette widths', () => {
  // These patterns are tagged `// scheme-mode: minimal-2` and use ONLY
  // getRole(scheme, 'bg') and getRole(scheme, 'fg'). They MUST NOT vary
  // with extra palette slots.
  const minimal2 = ['solid-color', 'beta-flash'];
  for (const name of minimal2) {
    it(`${name} matches between 2-color and 8-color schemes`, () => {
      const pattern = getPattern(name);
      const h2 = hashRender(pattern, SCHEME_2);
      const h8 = hashRender(pattern, SCHEME_8);
      expect(h8).toBe(h2);
    });
  }
});

describe('F2b — semantic patterns with an fg pool diverge across palette widths', () => {
  // These patterns shuffle through `palette.slice(1)` so a wider fg pool
  // legitimately changes the rendered output. Use this set to lock in the
  // contract that semantic-mode output IS palette-width-sensitive.
  const semanticPool = ['wood-block', 'truchet', 'herringbone'];
  for (const name of semanticPool) {
    it(`${name} differs between 2-color and 8-color schemes`, () => {
      const pattern = getPattern(name);
      const h2 = hashRender(pattern, SCHEME_2);
      const h8 = hashRender(pattern, SCHEME_8);
      expect(h8).not.toBe(h2);
    });
  }
});
